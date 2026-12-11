import { EscrowError } from './stellar/escrow.js'

/** What an order is for. Kept off-chain, by this server; the contract only knows parties, money and deadlines. */
export interface OrderDetails {
  crop?: string
  /** A positive decimal, kept as text so it is shown as typed. */
  quantity?: string
  unit?: string
  notes?: string
}

export const DETAIL_LIMITS = { crop: 60, unit: 20, notes: 500 } as const
const QUANTITY = /^\d{1,9}(\.\d{1,3})?$/
const FIELDS = ['crop', 'quantity', 'unit', 'notes']

const invalid = (message: string) => new EscrowError('INVALID_DETAILS', message)

/**
 * Checks the optional `details` of a request. Blank fields are dropped, and `undefined` is returned
 * when nothing is left, so an empty form stores nothing.
 */
export function parseDetails(value: unknown): OrderDetails | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid('details must be an object')

  const details: OrderDetails = {}
  for (const [key, raw] of Object.entries(value)) {
    if (!FIELDS.includes(key)) throw invalid(`details can only have ${FIELDS.join(', ')}`)
    if (typeof raw !== 'string') throw invalid(`details.${key} must be text`)
    const text = raw.trim()
    if (text) details[key as keyof OrderDetails] = text
  }

  for (const [key, max] of Object.entries(DETAIL_LIMITS)) {
    if ((details[key as keyof typeof DETAIL_LIMITS]?.length ?? 0) > max) {
      throw invalid(`details.${key} must be at most ${max} characters`)
    }
  }
  if (details.quantity !== undefined && (!QUANTITY.test(details.quantity) || Number(details.quantity) <= 0)) {
    throw invalid('details.quantity must be a positive number with up to 3 decimals')
  }
  if (details.unit !== undefined && details.quantity === undefined) {
    throw invalid('details.unit needs a details.quantity')
  }
  return Object.keys(details).length > 0 ? details : undefined
}
