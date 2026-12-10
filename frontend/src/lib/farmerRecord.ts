import type { FarmerHistory } from './api'

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** One line on how a farmer's orders have gone, for a buyer deciding whether to trust them. */
export function describeRecord({ orders, released, resolved, refunded, open }: FarmerHistory['summary']): string {
  if (orders === 0) return 'No orders have been placed with this farmer yet.'
  const parts = [`${released} delivered and paid`]
  if (resolved > 0) parts.push(plural(resolved, 'settled dispute', 'settled disputes'))
  if (refunded > 0) parts.push(`${refunded} refunded`)
  if (open > 0) parts.push(`${open} in progress`)
  return `${parts.join(', ')} (of ${plural(orders, 'order', 'orders')}).`
}
