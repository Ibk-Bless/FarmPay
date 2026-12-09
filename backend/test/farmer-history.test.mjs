// Tests how a farmer's orders are turned into a track record. Money is summed as exact USDC
// amounts (7 decimals), never as floating point.

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { farmerHistory } from '../dist/indexer/history.js'

const order = (id, status, amount, settledToFarmer = null) => ({
  id: String(id), buyer: 'GBUYER', farmer: 'GFARMER', arbiter: 'GARBITER', amount, status,
  deliveryDeadline: 2_000_000_000, reviewWindow: 1, reviewDeadline: 0, disputeWindow: 1, disputeDeadline: 0, settledToFarmer,
})

describe('farmerHistory', () => {
  it('is empty for a farmer with no orders', () => {
    const { summary, orders } = farmerHistory([], 10)
    assert.deepEqual(summary, { orders: 0, open: 0, released: 0, refunded: 0, resolved: 0, earned: '0', settlementsUnknown: 0 })
    assert.deepEqual(orders, [])
  })

  it('counts every ending, and pays the farmer in full only for a release', () => {
    const { summary } = farmerHistory([
      order(5, 'Delivered', '50'), order(4, 'Accepted', '10'), order(3, 'Refunded', '30'),
      order(2, 'Released', '20'), order(1, 'Released', '0.5'),
    ], 10)
    assert.deepEqual(summary, { orders: 5, open: 2, released: 2, refunded: 1, resolved: 0, earned: '20.5', settlementsUnknown: 0 })
  })

  it('adds up fractions of a cent exactly', () => {
    const orders = [order(3, 'Released', '0.0000001'), order(2, 'Resolved', '1', '0.0000002'), order(1, 'Released', '0.0000004')]
    assert.equal(farmerHistory(orders, 10).summary.earned, '0.0000007')
  })

  it('takes a settled dispute from its recorded split, and says when that is unknown', () => {
    const { summary, orders } = farmerHistory([order(2, 'Resolved', '100', '30'), order(1, 'Resolved', '100')], 10)
    assert.deepEqual([summary.earned, summary.resolved, summary.settlementsUnknown], ['30', 2, 1])
    assert.deepEqual(orders.map((o) => o.farmerAmount), ['30', null])
  })

  it('a farmer who lost a whole dispute earned nothing from it, which is not unknown', () => {
    const { summary, orders } = farmerHistory([order(1, 'Resolved', '100', '0')], 10)
    assert.deepEqual([summary.earned, summary.settlementsUnknown, orders[0].farmerAmount], ['0', 0, '0'])
  })

  it('lists only the latest orders but summarises all of them', () => {
    const all = [order(3, 'Released', '3'), order(2, 'Released', '2'), order(1, 'Released', '1')]
    const { summary, orders } = farmerHistory(all, 2)
    assert.deepEqual(orders.map((o) => o.id), ['3', '2'])
    assert.deepEqual([summary.orders, summary.earned], [3, '6'])
  })

  it('shares nothing but what a public page needs', () => {
    const [entry] = farmerHistory([order(1, 'Released', '1')], 1).orders
    assert.deepEqual(Object.keys(entry).sort(), ['amount', 'buyer', 'deliveryDeadline', 'farmerAmount', 'id', 'status'])
  })
})
