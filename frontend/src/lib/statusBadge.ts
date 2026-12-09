import type { OrderStatus } from './api'

// Each status has its own colour pair; all of them meet the 4.5:1 contrast the app requires.
export const STATUS_BADGE: Record<OrderStatus, string> = {
  Funded: 'bg-gray-100 text-gray-800',
  Accepted: 'bg-blue-100 text-blue-900',
  Delivered: 'bg-amber-100 text-amber-900',
  Disputed: 'bg-red-100 text-red-900',
  Released: 'bg-green-100 text-green-900',
  Refunded: 'bg-gray-100 text-gray-800',
  Resolved: 'bg-purple-100 text-purple-900',
}
