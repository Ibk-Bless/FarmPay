// A failed simulation says "Error(Contract, #N)", and N only means something for the contract that
// raised it. The escrow's #6 is TOO_EARLY; the USDC token's #6 is something else entirely. These
// tests run EscrowService against a fake Stellar RPC that answers with the events a real failure
// produced (test/fixtures/insufficient-usdc.json, captured from testnet), changed in one place at a
// time, to check that each error is read by the numbering of the contract that failed.
//
//   cd backend && npm test

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { after, before, describe, it } from 'node:test'
import {
  Account, Address, Keypair, Networks, Operation, SorobanDataBuilder, StrKey, TransactionBuilder, rpc, xdr,
} from '@stellar/stellar-sdk'
import { EscrowError, EscrowService, failingContract } from '../dist/stellar/escrow.js'

const real = JSON.parse(readFileSync(new URL('./fixtures/insufficient-usdc.json', import.meta.url), 'utf8'))
const contractBytes = (contractId) => Buffer.from(StrKey.decodeContract(contractId))

// The real events, with every occurrence of `from` replaced by `to` in their raw bytes. Both are
// fixed-size values (a 32-byte contract id, or the 4-byte error number inside an error value), so
// the events stay valid XDR.
const rewrite = (events, from, to) =>
  events.map((event) => {
    const bytes = Buffer.from(event, 'base64')
    for (let at = bytes.indexOf(from); at !== -1; at = bytes.indexOf(from, at + 1)) to.copy(bytes, at)
    return bytes.toString('base64')
  })

// scvError (2), error type "contract" (0), then the number: what `Error(Contract, #N)` is in XDR.
const errorValue = (n) => Buffer.from([0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, n])
const withErrorNumber = (events, n) => rewrite(events, errorValue(10), errorValue(n))
const raisedBy = (events, contractId) => rewrite(events, contractBytes(real.token), contractBytes(contractId))
const failure = (events, n) => ({ error: `HostError: Error(Contract, #${n})`, events })

// What the fake RPC answers to each simulateTransaction call, by the order of the calls.
let answers = []
let calls = 0
const fake = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    const { id } = JSON.parse(body)
    const answer = answers[Math.min(calls++, answers.length - 1)]
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id, result: { latestLedger: 100, ...answer } }))
  })
})
const answer = (...next) => {
  answers = next
  calls = 0
}

const buyer = Keypair.random().publicKey()
let service
let url
before(async () => {
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${fake.address().port}`
  service = new EscrowService(url, Networks.TESTNET, real.escrow, { timeoutMs: 5000 })
  // Only the simulation is under test, so the signer's account lookup is answered directly.
  service.server.getAccount = async () => new Account(buyer, '1')
})
after(() => new Promise((resolve) => fake.close(resolve)))

const create = () =>
  service.buildCreateOrder({
    buyer,
    farmer: Keypair.random().publicKey(),
    arbiter: Keypair.random().publicKey(),
    amount: 5_000_000n,
    deliveryDeadline: Math.floor(Date.now() / 1000) + 86_400,
    reviewWindow: 3_600,
    disputeWindow: 86_400,
  })
const failsWith = (code, status) =>
  assert.rejects(create, (err) => err instanceof EscrowError && err.code === code && err.status === status, `expected ${code}`)

describe('which contract failed', () => {
  // The events as the SDK hands them over, parsed from what the fake RPC sent.
  const parsedEvents = async (events) => {
    answer({ error: real.error, events })
    const probe = new TransactionBuilder(new Account(buyer, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.bumpSequence({ bumpTo: '2' }))
      .setTimeout(30)
      .build()
    return (await new rpc.Server(url, { allowHttp: true }).simulateTransaction(probe)).events
  }

  it('is the token, when the token raised the first error (the real capture)', async () => {
    assert.equal(failingContract(await parsedEvents(real.events)), contractBytes(real.token).toString('hex'))
  })

  it('is the escrow, when the escrow raised it', async () => {
    const events = await parsedEvents(raisedBy(real.events, real.escrow))
    assert.equal(failingContract(events), contractBytes(real.escrow).toString('hex'))
  })

  it('is unknown when there are no events', async () => {
    assert.equal(failingContract(await parsedEvents([])), undefined)
    assert.equal(failingContract(undefined), undefined)
  })
})

describe('an error number is read by the contract that raised it', () => {
  it('the token refusing for lack of USDC is INSUFFICIENT_USDC (the real capture)', async () => {
    answer({ error: real.error, events: real.events })
    await failsWith('INSUFFICIENT_USDC', 409)
  })

  it("a token error that shares a number with the escrow's is not mistaken for the escrow's", async () => {
    // Read as the escrow's, these would be ORDER_NOT_FOUND, INVALID_PARTIES, INVALID_STATUS,
    // TOO_EARLY, TOO_LATE and INVALID_SPLIT.
    for (const n of [1, 3, 5, 6, 7, 8]) {
      answer(failure(withErrorNumber(real.events, n), n))
      await failsWith('SIMULATION_FAILED', 502)
    }
  })

  it("the escrow's own errors keep their meaning", async () => {
    for (const [n, code, status] of [[6, 'TOO_EARLY', 409], [8, 'INVALID_SPLIT', 400], [4, 'INVALID_DEADLINE', 400]]) {
      answer(failure(withErrorNumber(raisedBy(real.events, real.escrow), n), n))
      await failsWith(code, status)
    }
  })

  it('without events the escrow numbering applies, as it always did', async () => {
    answer(failure([], 6))
    await failsWith('TOO_EARLY', 409)
    answer({ error: 'HostError: Error(Contract, #10)' })
    await failsWith('INSUFFICIENT_USDC', 409)
  })
})

describe('reads use the same rule', () => {
  it('a missing trustline on the balance read is a balance of 0', async () => {
    // First the escrow is asked for its token, then the token for the balance.
    const asksForToken = {
      minResourceFee: '100',
      transactionData: new SorobanDataBuilder().build().toXDR('base64'),
      results: [{ auth: [], xdr: xdr.ScVal.scvAddress(new Address(real.token).toScAddress()).toXDR('base64') }],
    }
    answer(asksForToken, failure(rewrite(real.events, errorValue(10), errorValue(13)), 13))
    assert.equal(await service.getBalance(Keypair.random().publicKey()), '0')
  })
})
