import { formatUsdc, parseUsdc } from '../stellar/escrow.js'
import type { FarmerOrder } from './orderIndex.js'

export interface HistorySummary {
  /** Every order the farmer has been given. */
  orders: number
  /** Orders still in progress. */
  open: number
  /** Orders that ended with the farmer paid in full. */
  released: number
  /** Orders the buyer got their money back for (cancelled, or never delivered). */
  refunded: number
  /** Orders that went to dispute and were settled. */
  resolved: number
  /** USDC the farmer has received in total, where known. */
  earned: string
  /** Settled disputes whose split is not known to this index, so `earned` leaves them out. */
  settlementsUnknown: number
}

export interface HistoryOrder {
  id: string
  buyer: string
  amount: string
  status: FarmerOrder['status']
  deliveryDeadline: number
  /** What the farmer was paid for this order: all of it, none of it, or the disputed split (null if unknown). */
  farmerAmount: string | null
}

/** What a farmer was paid for an order that has ended, or null if that is not known (yet). */
function paidToFarmer(order: FarmerOrder): string | null {
  switch (order.status) {
    case 'Released':
      return order.amount
    case 'Refunded':
      return '0'
    case 'Resolved':
      return order.settledToFarmer
    default:
      return null
  }
}

/** Summarises every order of one farmer (newest first) and lists the latest `limit` of them. */
export function farmerHistory(orders: FarmerOrder[], limit: number): { summary: HistorySummary; orders: HistoryOrder[] } {
  const summary: HistorySummary = { orders: orders.length, open: 0, released: 0, refunded: 0, resolved: 0, earned: '0', settlementsUnknown: 0 }
  let earned = 0n
  for (const order of orders) {
    const paid = paidToFarmer(order)
    if (order.status === 'Released') summary.released++
    else if (order.status === 'Refunded') summary.refunded++
    else if (order.status === 'Resolved') summary.resolved++
    else summary.open++
    if (paid !== null) earned += parseUsdc(paid)
    else if (order.status === 'Resolved') summary.settlementsUnknown++
  }
  summary.earned = formatUsdc(earned)
  return {
    summary,
    orders: orders.slice(0, limit).map((o) => ({
      id: o.id,
      buyer: o.buyer,
      amount: o.amount,
      status: o.status,
      deliveryDeadline: o.deliveryDeadline,
      farmerAmount: paidToFarmer(o),
    })),
  }
}
