// Typed client for the FarmPay backend (docs/API.md).

import { ApiError } from './errors'
import { demoApi } from '../demo/demoApi'
import { isDemo } from './mode'

export { ApiError }

export type OrderStatus =
  | 'Funded'
  | 'Accepted'
  | 'Delivered'
  | 'Disputed'
  | 'Released'
  | 'Refunded'
  | 'Resolved'

/** What an order is for. Optional, and kept by the FarmPay server rather than on-chain. */
export interface OrderDetails {
  crop?: string
  quantity?: string
  unit?: string
  notes?: string
}

export interface Order {
  id: string
  buyer: string
  farmer: string
  arbiter: string
  amount: string
  deliveryDeadline: number
  reviewWindow: number
  reviewDeadline: number
  disputeWindow: number
  disputeDeadline: number
  status: OrderStatus
  /** Only when reading a single order, and only if the buyer added any. */
  details?: OrderDetails
}

export interface CreateOrderInput {
  buyer: string
  farmer: string
  arbiter: string
  amount: string
  deliveryDeadline: string
  reviewWindowHours: number
  /** How long the cooperative has to rule on a dispute (1 to 30; the API defaults to 7). */
  disputeWindowDays?: number
  /** Checked when building; send the same again with the signed transaction to have them stored. */
  details?: OrderDetails
}

export type OrderRole = 'buyer' | 'farmer' | 'arbiter'

/** An order as listed for one account: tagged with the part that account plays in it. */
export type ListedOrder = Order & { role: OrderRole }

export interface OrderList {
  orders: ListedOrder[]
  /** How recent the list is; the index is normally a few seconds behind the chain. */
  indexedLedger: number
  /** False while the server is still doing its first read of the chain, so an empty list may only mean "loading". */
  synced: boolean
}

/** One of a farmer's orders, as shown on their public delivery history. */
export interface HistoryOrder {
  id: string
  buyer: string
  amount: string
  status: OrderStatus
  deliveryDeadline: number
  /** What the farmer was paid for it; null while it is open, or for a settled dispute whose split is unknown. */
  farmerAmount: string | null
}

export interface FarmerHistory {
  farmer: string
  summary: {
    orders: number
    open: number
    released: number
    refunded: number
    resolved: number
    /** USDC received in total, leaving out settled disputes whose split is unknown. */
    earned: string
    settlementsUnknown: number
  }
  /** The latest orders, newest first. */
  orders: HistoryOrder[]
  indexedLedger: number
  synced: boolean
}

export type OrderAction = 'accept' | 'cancel' | 'deliver' | 'confirm' | 'claim' | 'dispute' | 'resolve' | 'expire'

export interface BuiltTransaction {
  xdr: string
}

export interface SubmitResult {
  hash: string
  orderId?: string
  /** Present when details were sent: false if the order was created but they could not be stored. */
  detailsSaved?: boolean
}


async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      headers: { 'content-type': 'application/json', ...init?.headers },
    })
  } catch {
    throw new ApiError('NETWORK', 'Could not reach the FarmPay server')
  }

  // The body may be empty or not JSON at all (a proxy error page, or a host that serves
  // index.html for unknown paths), so never assume it parses.
  const text = await res.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    body = undefined
  }
  const error = (body as { error?: { code?: string; message?: string } } | undefined)?.error

  if (!res.ok) {
    if (error?.code) throw new ApiError(error.code, error.message ?? error.code)
    throw new ApiError(res.status >= 500 ? 'SERVER_ERROR' : 'HTTP_ERROR', `Request failed (${res.status})`)
  }
  if (body === undefined || body === null || typeof body !== 'object') {
    throw new ApiError('BAD_RESPONSE', 'The server sent an unexpected response')
  }
  return body as T
}

const realApi = {
  getOrder: (id: string) => request<Order>(`/orders/${encodeURIComponent(id)}`),

  listOrders: (party: string) => request<OrderList>(`/orders?party=${encodeURIComponent(party)}`),

  /** How a farmer's orders ended and what they were paid. Public: needs no wallet. */
  getFarmerHistory: (farmer: string) => request<FarmerHistory>(`/farmers/${encodeURIComponent(farmer)}/history`),

  /** The USDC an account holds, as a decimal string. */
  getBalance: (account: string) =>
    request<{ balance: string }>(`/accounts/${encodeURIComponent(account)}/balance`).then((r) => r.balance),

  buildCreateOrder: (input: CreateOrderInput) =>
    request<BuiltTransaction>('/orders', { method: 'POST', body: JSON.stringify(input) }),

  buildAction: (id: string, action: OrderAction, body: Record<string, string> = {}) =>
    request<BuiltTransaction>(`/orders/${encodeURIComponent(id)}/${action}`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  submit: (signedXdr: string, details?: OrderDetails) =>
    request<SubmitResult>('/transactions', { method: 'POST', body: JSON.stringify({ signedXdr, details }) }),
}

// The demo build swaps in an in-browser implementation with the same shape (src/demo/).
export const api: typeof realApi = isDemo ? demoApi : realApi

// User-facing messages for the API's error codes.
const MESSAGES: Record<string, string> = {
  INDEX_UNAVAILABLE: "The list of orders isn't available right now. Please try again in a moment.",
  RPC_TIMEOUT: 'The Stellar network is slow to answer right now. Nothing was changed. Please try again in a moment.',
  RATE_LIMITED: 'Too many requests in a short time. Please wait a moment and try again.',
  NETWORK: "Can't reach the FarmPay server. Check your connection and try again.",
  SERVER_ERROR: 'The FarmPay server had a problem. Please try again in a moment.',
  BAD_RESPONSE: 'The FarmPay server sent an unexpected response. Please try again, or contact the people running this site.',
  INVALID_STATUS: 'This action is not available for the order in its current state.',
  TOO_EARLY: 'Too early: the deadline for this action has not passed yet.',
  TOO_LATE: 'Too late: the review window has closed.',
  INVALID_PARTIES: 'Buyer, farmer and cooperative must be three different accounts.',
  INVALID_DEADLINE: 'The delivery deadline must be in the future.',
  INVALID_AMOUNT: 'Enter a positive USDC amount with up to 7 decimals.',
  INVALID_SPLIT: "The farmer's share must be between 0 and the order amount.",
  INVALID_ADDRESS: 'Enter a valid Stellar account address (starts with G).',
  ACCOUNT_NOT_FOUND: 'Your account is not funded on testnet yet.',
  ORDER_NOT_FOUND: 'No order with this number exists.',
  UNAUTHORIZED: 'Your account is not allowed to take this action.',
  INSUFFICIENT_USDC: "There isn't enough USDC in the paying account for this. Check your balance, or try a smaller amount.",
  NO_USDC_TRUSTLINE:
    "An account in this order can't hold USDC yet. It needs a USDC trustline, which can be added in its wallet. Then try again.",
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return MESSAGES[err.code] ?? err.message
  if (err instanceof Error) return err.message
  return String(err)
}
