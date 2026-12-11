import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { CheckCircle, Circle, Copy, XCircle } from 'lucide-react'
import AppHeader from '../components/AppHeader'
import { api, errorMessage, type Order, type OrderAction, type OrderDetails, type OrderStatus } from '../lib/api'
import { formatDate, formatUsdc, shortAddress, timeLeft } from '../lib/format'
import { useNow } from '../lib/clock'
import { useWallet } from '../wallet/context'
import { STEP_LABELS, useTransaction } from '../wallet/useTransaction'
import TxReceipt from '../components/TxReceipt'
import { usePolling } from '../lib/usePolling'

const STATUS_TEXT: Record<OrderStatus, string> = {
  Funded: 'Funds are locked. Waiting for the farmer to accept.',
  Accepted: 'The farmer accepted. Waiting for delivery.',
  Delivered: 'The farmer marked the order delivered. The buyer can confirm or dispute during the review window.',
  Disputed: 'The buyer opened a dispute. Waiting for the cooperative to decide the split before the deadline below.',
  Released: 'Complete. The farmer was paid in full.',
  Refunded: 'Cancelled. The buyer was refunded in full.',
  Resolved: 'Dispute resolved. The cooperative split the funds between farmer and buyer.',
}

/** How often an open order is checked for changes made by the other parties. */
const POLL_MS = 15_000

const HAPPY_PATH: OrderStatus[] = ['Funded', 'Accepted', 'Delivered', 'Released']

export default function OrderDetail() {
  const { orderId = '' } = useParams()
  // An order just created arrives here with the hash of its transaction.
  const arrival = useLocation().state as { txHash?: string; detailsLost?: boolean } | null
  const created = arrival?.txHash
  const { address, wrongNetwork } = useWallet()
  const { run, step, busy, error } = useTransaction()

  const [order, setOrder] = useState<Order | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const now = useNow()
  const [reason, setReason] = useState('')
  const [farmerAmount, setFarmerAmount] = useState('')
  const [copied, setCopied] = useState(false)
  const [actedHash, setActedHash] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setOrder(await api.getOrder(orderId))
      setLoadError(null)
    } catch (err) {
      setLoadError(errorMessage(err))
    }
  }, [orderId])

  useEffect(() => {
    load()
  }, [load])

  // Pick up the other party's actions without a reload. A failed background refresh is ignored:
  // the order on screen is still the last one we know, and the next poll tries again.
  const finished = order?.status === 'Released' || order?.status === 'Refunded' || order?.status === 'Resolved'
  usePolling(
    () => {
      if (busy) return // our own transaction is running and will reload when it ends
      api.getOrder(orderId).then(setOrder, () => {})
    },
    POLL_MS,
    order !== null && !finished,
  )


  // The button that was clicked is disabled (and often removed) while the transaction runs, so
  // keyboard focus would fall back to the top of the page. Return it to the actions section.
  const actionsHeading = useRef<HTMLHeadingElement>(null)

  async function act(action: OrderAction, body: Record<string, string> = {}) {
    setActedHash(null)
    const result = await run(() => api.buildAction(orderId, action, body))
    if (result) {
      setActedHash(result.hash)
      setReason('')
      setFarmerAmount('')
    }
    // Reload either way: after a failure the order may still have changed (another party acted
    // first, or the transaction went through but its confirmation was lost), so show the truth.
    await load()
    actionsHeading.current?.focus()
  }

  function copyLink() {
    navigator.clipboard.writeText(window.location.href).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  }

  if (loadError) {
    return (
      <Shell>
        <p role="alert" className="text-red-700 bg-red-50 border border-red-200 rounded-lg p-4">{loadError}</p>
        <button
          onClick={load}
          className="mt-4 border-2 border-gray-300 text-gray-700 px-5 py-2.5 rounded-lg font-semibold hover:bg-gray-50 transition"
        >
          Try again
        </button>
      </Shell>
    )
  }
  if (!order) {
    return (
      <Shell>
        <p className="text-gray-500">Loading order #{orderId}…</p>
      </Shell>
    )
  }

  const nowSeconds = now / 1000
  const role = address === order.buyer ? 'buyer' : address === order.farmer ? 'farmer' : address === order.arbiter ? 'arbiter' : null
  const reviewOpen = order.status === 'Delivered' && nowSeconds <= order.reviewDeadline
  const reviewOver = order.status === 'Delivered' && nowSeconds > order.reviewDeadline
  const deliveryLate = order.status === 'Accepted' && nowSeconds > order.deliveryDeadline
  // The cooperative can only rule up to the dispute deadline; after it anyone can settle by default.
  const disputeOpen = order.status === 'Disputed' && nowSeconds <= order.disputeDeadline
  const disputeOver = order.status === 'Disputed' && nowSeconds > order.disputeDeadline
  const disabled = busy || wrongNetwork

  const actions: ReactNode[] = []
  if (role === 'farmer' && order.status === 'Funded') {
    actions.push(<ActionButton key="accept" onClick={() => act('accept')} disabled={disabled}>Accept order</ActionButton>)
  }
  if (role === 'farmer' && order.status === 'Accepted') {
    actions.push(<ActionButton key="deliver" onClick={() => act('deliver')} disabled={disabled}>Mark as delivered</ActionButton>)
  }
  if (role === 'buyer' && (order.status === 'Funded' || deliveryLate)) {
    actions.push(
      <ActionButton key="cancel" variant="secondary" onClick={() => act('cancel')} disabled={disabled}>
        Cancel and refund {formatUsdc(order.amount)}
      </ActionButton>,
    )
  }
  if (role === 'buyer' && order.status === 'Delivered') {
    actions.push(
      <ActionButton key="confirm" onClick={() => act('confirm')} disabled={disabled}>
        Confirm delivery and pay farmer
      </ActionButton>,
    )
  }
  if (address && reviewOver) {
    actions.push(
      <ActionButton key="claim" onClick={() => act('claim', role === 'farmer' ? {} : { caller: address })} disabled={disabled}>
        Release payment to farmer
      </ActionButton>,
    )
  }

  if (address && disputeOver) {
    actions.push(
      <ActionButton key="expire" onClick={() => act('expire', { caller: address })} disabled={disabled}>
        Settle by default (even split)
      </ActionButton>,
    )
  }

  return (
    <Shell>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-sm text-gray-500">Order #{order.id}</p>
          {/* A very long amount may break anywhere rather than push the page sideways. */}
          <h1 className="text-2xl sm:text-3xl font-bold text-gray-900 [overflow-wrap:anywhere]">{formatUsdc(order.amount)}</h1>
        </div>
        <button onClick={copyLink} className="inline-flex items-center gap-2 text-sm text-gray-600 hover:text-green-800">
          <Copy className="h-4 w-4" />
          {copied ? 'Link copied' : 'Copy link'}
          <span className="sr-only" role="status">{copied ? 'Link copied to the clipboard' : ''}</span>
        </button>
      </div>

      <StatusTrack status={order.status} />
      <p role="status" className="mt-4 text-gray-700">
        {disputeOver
          ? 'The cooperative did not rule in time. Anyone can now settle the dispute: the funds are split evenly between farmer and buyer.'
          : STATUS_TEXT[order.status]}
      </p>

      {arrival?.detailsLost && (
        <p role="alert" className="mt-4 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
          Your order was created and the funds are locked, but its description could not be saved.
        </p>
      )}
      {order.details && <Details details={order.details} />}

      <dl className="mt-6 grid sm:grid-cols-2 gap-4 bg-white border border-gray-200 rounded-xl p-6 text-sm">
        <Party label="Buyer" value={order.buyer} you={role === 'buyer'} />
        <Party label="Farmer" value={order.farmer} you={role === 'farmer'} />
        <Party label="Cooperative (arbiter)" value={order.arbiter} you={role === 'arbiter'} />
        <div>
          <dt className="text-gray-500">Deliver by</dt>
          <dd className="text-gray-900">{formatDate(order.deliveryDeadline)}</dd>
        </div>
        <div>
          <dt className="text-gray-500">Review window</dt>
          <dd className="text-gray-900">
            {order.reviewDeadline === 0
              ? `${order.reviewWindow / 3600} hours, starting at delivery`
              : `Until ${formatDate(order.reviewDeadline)}`}
            {reviewOpen && <span className="ml-2 text-green-700 font-medium">({timeLeft(order.reviewDeadline, now)} left)</span>}
          </dd>
        </div>
        <div>
          <dt className="text-gray-500">Dispute window</dt>
          <dd className="text-gray-900">
            {order.status === 'Disputed'
              ? `The cooperative must rule by ${formatDate(order.disputeDeadline)}`
              : `${order.disputeWindow / 86400} days for the cooperative to rule, if a dispute is opened`}
            {disputeOpen && <span className="ml-2 text-green-700 font-medium">({timeLeft(order.disputeDeadline, now)} left)</span>}
            {disputeOver && <span className="ml-2 text-amber-800 font-medium">(passed)</span>}
          </dd>
        </div>
      </dl>

      <section className="mt-6 bg-white border border-gray-200 rounded-xl p-6">
        <h2
          ref={actionsHeading}
          tabIndex={-1}
          className="font-semibold text-gray-900 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-green-700"
        >
          Your actions
        </h2>
        {!address ? (
          <p className="text-gray-600 mt-2 text-sm">Connect your wallet to act on this order.</p>
        ) : (
          <>
            {!role && !reviewOver && !disputeOver && (
              <p className="text-gray-600 mt-2 text-sm">Your connected account is not part of this order.</p>
            )}
            {actions.length > 0 && <div className="mt-4 flex flex-wrap gap-3">{actions}</div>}

            {role === 'buyer' && reviewOpen && (
              <div className="mt-6 border-t border-gray-100 pt-5">
                <label htmlFor="reason" className="block text-sm font-medium text-gray-700 mb-1">
                  Something wrong with the delivery? Open a dispute
                </label>
                <textarea id="reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. 200kg short of the agreed quantity"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-gray-900 text-sm focus:outline-none focus:ring-2 focus:ring-green-500" />
                <div className="mt-3">
                  <ActionButton variant="danger" onClick={() => act('dispute', { reason })} disabled={disabled || !reason.trim()}>
                    Open dispute
                  </ActionButton>
                </div>
              </div>
            )}

            {role === 'arbiter' && disputeOpen && (
              <div className="mt-4">
                <label htmlFor="split" className="block text-sm font-medium text-gray-700 mb-1">
                  Farmer's share (USDC, out of {formatUsdc(order.amount)})
                </label>
                <input id="split" inputMode="decimal" value={farmerAmount} onChange={(e) => setFarmerAmount(e.target.value.trim())}
                  placeholder="e.g. 800"
                  className="w-full sm:w-64 border border-gray-300 rounded-lg px-3 py-2 text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500" />
                {farmerAmount && Number(farmerAmount) <= Number(order.amount) && (
                  <p className="text-xs text-gray-500 mt-1">
                    The buyer is refunded {(Number(order.amount) - Number(farmerAmount)).toFixed(2)} USDC.
                  </p>
                )}
                <div className="mt-3">
                  <ActionButton onClick={() => act('resolve', { farmerAmount })} disabled={disabled || !farmerAmount}>
                    Resolve dispute
                  </ActionButton>
                </div>
              </div>
            )}

            {role && actions.length === 0 && !(role === 'buyer' && reviewOpen) && !(role === 'arbiter' && disputeOpen) && (
              <p className="text-gray-600 mt-2 text-sm">Nothing for you to do right now.</p>
            )}
          </>
        )}

        {wrongNetwork && (
          <p className="mt-4 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
            Switch Freighter to Testnet to sign.
          </p>
        )}
        {/* Always rendered so screen readers announce progress as its text changes. */}
        <div role="status" className={busy ? 'mt-4 text-sm text-gray-600' : undefined}>
          {busy ? STEP_LABELS[step] : null}
        </div>
        {!busy && !error && (actedHash ?? created) && <TxReceipt hash={(actedHash ?? created)!} />}
        {error && (
          <p role="alert" className="mt-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
            {error}
          </p>
        )}
      </section>
    </Shell>
  )
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-50">
      <AppHeader />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-10">{children}</main>
    </div>
  )
}

function Party({ label, value, you }: { label: string; value: string; you: boolean }) {
  return (
    <div>
      <dt className="text-gray-500">{label}</dt>
      <dd className="font-mono text-gray-900" title={value}>
        {shortAddress(value)}
        {you && <span className="ml-2 font-sans text-xs font-medium bg-green-100 text-green-800 px-2 py-0.5 rounded">you</span>}
      </dd>
    </div>
  )
}

function StatusTrack({ status }: { status: OrderStatus }) {
  // Refunded / Disputed / Resolved branch off the happy path after the last state reached.
  const branch: Partial<Record<OrderStatus, { after: OrderStatus; ok: boolean }>> = {
    Refunded: { after: 'Funded', ok: false },
    Disputed: { after: 'Delivered', ok: false },
    Resolved: { after: 'Delivered', ok: true },
  }
  const detour = branch[status]
  const reached = HAPPY_PATH.indexOf(detour ? detour.after : status)
  const steps = detour ? [...HAPPY_PATH.slice(0, reached + 1), status] : HAPPY_PATH

  // A column on a phone: wrapped across lines, the connectors would be left dangling.
  return (
    <ol className="mt-6 flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 text-sm">
      {steps.map((s, i) => {
        const done = detour ? true : i <= reached
        const icon =
          s === status && detour && !detour.ok ? <XCircle className="h-5 w-5 text-amber-500" />
          : done ? <CheckCircle className="h-5 w-5 text-green-700" />
          : <Circle className="h-5 w-5 text-gray-300" />
        return (
          <li key={s} className="flex items-center gap-2">
            {i > 0 && <span className="hidden sm:block w-6 h-px bg-gray-300" />}
            {icon}
            <span className={done ? 'text-gray-900 font-medium' : 'text-gray-500'}>{s}</span>
          </li>
        )
      })}
    </ol>
  )
}

function ActionButton({
  children,
  onClick,
  disabled,
  variant = 'primary',
}: {
  children: ReactNode
  onClick: () => void
  disabled?: boolean
  variant?: 'primary' | 'secondary' | 'danger'
}) {
  const styles = {
    primary: 'bg-green-700 text-white hover:bg-green-800',
    secondary: 'border-2 border-gray-300 text-gray-700 hover:bg-gray-50',
    danger: 'bg-red-600 text-white hover:bg-red-700',
  }[variant]
  return (
    <button onClick={onClick} disabled={disabled}
      className={`${styles} w-full sm:w-auto px-5 py-2.5 rounded-lg font-semibold transition disabled:opacity-50 disabled:cursor-not-allowed`}>
      {children}
    </button>
  )
}

/** What the buyer said the order is for. Not part of the on-chain agreement, and labelled so. */
function Details({ details }: { details: OrderDetails }) {
  const { crop, quantity, unit, notes } = details
  const what = [quantity, unit, crop].filter(Boolean).join(' ')
  return (
    <section aria-labelledby="details-heading" className="mt-6 bg-white border border-gray-200 rounded-xl p-6">
      <h2 id="details-heading" className="font-semibold text-gray-900">What this order is for</h2>
      {what && <p className="mt-2 text-gray-900 [overflow-wrap:anywhere]">{quantity && !crop ? `Quantity: ${what}` : what}</p>}
      {notes && <p className="mt-2 text-gray-700 whitespace-pre-wrap [overflow-wrap:anywhere]">{notes}</p>}
      <p className="mt-3 text-xs text-gray-500">Added by the buyer. It is not stored on the blockchain.</p>
    </section>
  )
}
