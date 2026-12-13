// Tests the off-chain order details: what is accepted, and when it is stored. Details are not
// covered by the buyer's signature, so the rules about when they are saved are what protect them.
// Fake escrow service, real in-memory index; nothing touches the network.

import assert from 'node:assert/strict'
import { after, beforeEach, describe, it } from 'node:test'
import { Keypair } from '@stellar/stellar-sdk'
import { createApp } from '../dist/app.js'
import { OrderIndex } from '../dist/indexer/orderIndex.js'
import { parseDetails } from '../dist/orderDetails.js'

const account = () => Keypair.random().publicKey()
const DETAILS = { crop: 'Maize', quantity: '12.5', unit: 'bags', notes: 'Dry, in sacks' }

class FakeEscrow {
  contractId = 'C-ONE'
  calls = []
  result = { hash: 'h', returnValue: 7n, first: true }
  async getOrder(id) {
    return { id: String(id), status: 'Funded' }
  }
  async buildCreateOrder() {
    this.calls.push('build')
    return 'xdr'
  }
  async submit() {
    this.calls.push('submit')
    return this.result
  }
}

async function serve(escrow, indexer) {
  const server = createApp({ escrow, indexer, logRequests: false }).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  const base = `http://localhost:${server.address().port}/api`
  const call = async (path, body) => {
    const res = await fetch(base + path, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
  return { call, close: () => new Promise((resolve) => server.close(resolve)) }
}

const newOrder = (details) => ({
  buyer: account(), farmer: account(), arbiter: account(), amount: '10',
  deliveryDeadline: new Date(Date.now() + 86_400_000).toISOString(), reviewWindowHours: 24, details,
})

describe('parseDetails', () => {
  it('trims, drops blank fields, and stores nothing for an empty form', () => {
    assert.deepEqual(parseDetails({ crop: '  Maize ', notes: '   ' }), { crop: 'Maize' })
    assert.equal(parseDetails({ crop: '', quantity: '', unit: '', notes: '' }), undefined)
    assert.equal(parseDetails({}), undefined)
    assert.equal(parseDetails(undefined), undefined)
  })

  it('accepts every field at its limit', () => {
    const full = { crop: 'c'.repeat(60), quantity: '999999999.999', unit: 'u'.repeat(20), notes: 'n'.repeat(500) }
    assert.deepEqual(parseDetails(full), full)
  })

  for (const [why, value] of [
    ['not an object', 'maize'],
    ['a list', ['maize']],
    ['an unknown field', { colour: 'yellow' }],
    ['a number instead of text', { quantity: 5 }],
    ['a crop that is too long', { crop: 'c'.repeat(61) }],
    ['a unit that is too long', { quantity: '1', unit: 'u'.repeat(21) }],
    ['notes that are too long', { notes: 'n'.repeat(501) }],
    ['a quantity of zero', { quantity: '0' }],
    ['a negative quantity', { quantity: '-1' }],
    ['a quantity that is not a number', { quantity: 'many' }],
    ['too many decimals', { quantity: '1.2345' }],
    ['a unit with no quantity', { unit: 'bags' }],
  ]) {
    it(`rejects ${why}`, () => {
      assert.throws(() => parseDetails(value), { code: 'INVALID_DETAILS', status: 400 })
    })
  }
})

describe('order details over the API', () => {
  let escrow, index, app
  beforeEach(async () => {
    await app?.close()
    escrow = new FakeEscrow()
    index = new OrderIndex()
    app = await serve(escrow, { index })
  })
  after(() => app?.close())

  it('saves them when the order is created, and returns them with the order', async () => {
    const sent = await app.call('/transactions', { signedXdr: 'signed', details: DETAILS })
    assert.deepEqual(sent.body, { hash: 'h', orderId: '7', detailsSaved: true })
    assert.deepEqual((await app.call('/orders/7')).body.details, DETAILS)
  })

  it('leaves `details` out of an order that has none', async () => {
    assert.equal('details' in (await app.call('/orders/7')).body, false)
  })

  it('stores nothing at build time, before the order exists', async () => {
    assert.equal((await app.call('/orders', newOrder(DETAILS))).status, 200)
    assert.equal(index.details('C-ONE', '7'), undefined)
  })

  it('refuses bad details before building or submitting anything', async () => {
    for (const [path, body] of [
      ['/orders', newOrder({ quantity: '0' })],
      ['/transactions', { signedXdr: 'signed', details: { quantity: '0' } }],
    ]) {
      const res = await app.call(path, body)
      assert.deepEqual([res.status, res.body.error.code], [400, 'INVALID_DETAILS'], path)
    }
    assert.deepEqual(escrow.calls, [])
  })

  it('ignores details sent with a transaction the network already had', async () => {
    escrow.result = { ...escrow.result, first: false }
    const res = await app.call('/transactions', { signedXdr: 'replayed', details: { notes: 'not the buyer' } })
    assert.equal(res.body.detailsSaved, false)
    assert.equal(index.details('C-ONE', '7'), undefined)
  })

  it('never overwrites details that are already there', async () => {
    await app.call('/transactions', { signedXdr: 'signed', details: DETAILS })
    await app.call('/transactions', { signedXdr: 'signed', details: { crop: 'Something else' } })
    assert.deepEqual(index.details('C-ONE', '7'), DETAILS)
  })

  it('ignores details on a transaction that creates no order', async () => {
    escrow.result = { hash: 'h', returnValue: undefined, first: true }
    const res = await app.call('/transactions', { signedXdr: 'signed', details: DETAILS })
    assert.deepEqual(res.body, { hash: 'h' })
  })

  it('shows them on the account\'s order list, and leaves orders without any alone', async () => {
    const buyer = account()
    const order = (id) => ({ id, buyer, farmer: account(), arbiter: account(), amount: '10', status: 'Funded' })
    index.upsert(order('7'))
    index.upsert(order('8'))
    await app.call('/transactions', { signedXdr: 'signed', details: DETAILS })
    const { body } = await app.call(`/orders?party=${buyer}`)
    assert.deepEqual(body.orders.map((o) => [o.id, o.details]), [['8', undefined], ['7', DETAILS]])
  })

  it('does not show one contract\'s details on another contract\'s order of the same number', async () => {
    index.useContract('C-ONE')
    await app.call('/transactions', { signedXdr: 'signed', details: DETAILS })
    index.useContract('C-TWO')
    escrow.contractId = 'C-TWO'
    assert.equal((await app.call('/orders/7')).body.details, undefined)
    // ...and they are still there if the server goes back: they cannot be rebuilt from the chain.
    index.useContract('C-ONE')
    escrow.contractId = 'C-ONE'
    assert.deepEqual((await app.call('/orders/7')).body.details, DETAILS)
  })

  it('still reports the created order if saving the details fails', async () => {
    index.saveDetails = () => {
      throw new Error('disk full')
    }
    const logged = console.error
    console.error = () => {}
    try {
      const res = await app.call('/transactions', { signedXdr: 'signed', details: DETAILS })
      assert.deepEqual([res.status, res.body.orderId, res.body.detailsSaved], [200, '7', false])
    } finally {
      console.error = logged
    }
  })

  it('says so, before submitting, when there is nowhere to keep them', async () => {
    const bare = await serve(escrow)
    try {
      const res = await bare.call('/transactions', { signedXdr: 'signed', details: DETAILS })
      assert.deepEqual([res.status, res.body.error.code], [503, 'INDEX_UNAVAILABLE'])
      assert.deepEqual(escrow.calls, [])
    } finally {
      await bare.close()
    }
  })
})
