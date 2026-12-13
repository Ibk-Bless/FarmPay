import type { OrderDetails } from './api'

/** "12 bags Maize": what an order is for, in a line. Undefined when the buyer did not say. */
export function summarizeDetails(details?: OrderDetails): string | undefined {
  if (!details) return undefined
  const { crop, quantity, unit } = details
  const what = [quantity, unit, crop].filter(Boolean).join(' ')
  if (what) return quantity && !crop ? `Quantity: ${what}` : what
  return details.notes ? 'See notes' : undefined
}
