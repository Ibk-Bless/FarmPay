import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import AppHeader from '../components/AppHeader'
import { api, errorMessage, type FarmerHistory, type HistoryOrder } from '../lib/api'
import { explorerAccountUrl } from '../lib/explorer'
import { formatDate, formatUsdc, shortAddress } from '../lib/format'
import { STATUS_BADGE } from '../lib/statusBadge'
import { NETWORK_PASSPHRASE } from '../wallet/context'

const POLL_WHILE_LOADING_MS = 2000

/** What the farmer was paid for one order, in words. */
function paidText(order: HistoryOrder): string {
  if (order.farmerAmount !== null) {
    return order.status === 'Refunded' ? 'Refunded to the buyer' : `Paid ${formatUsdc(order.farmerAmount)}`
  }
  return order.status === 'Resolved' ? 'Settled by dispute (split not recorded)' : 'In progress'
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4">
      <dt className="text-sm text-gray-600">{label}</dt>
      <dd className="mt-1 text-2xl font-bold text-gray-900">{value}</dd>
    </div>
  )
}

/** A farmer's track record, public and readable without a wallet: how their orders ended and what they were paid. */
export default function DeliveryProfile() {
  const { farmerId = '' } = useParams()
  const [data, setData] = useState<FarmerHistory | null>(null)
  const [error, setError] = useState<string | null>(null)
  const latestRequest = useRef(0)

  const load = useCallback(async () => {
    const request = ++latestRequest.current
    try {
      const history = await api.getFarmerHistory(farmerId)
      if (request === latestRequest.current) {
        setData(history)
        setError(null)
      }
    } catch (err) {
      if (request === latestRequest.current) setError(errorMessage(err))
    }
  }, [farmerId])

  useEffect(() => {
    latestRequest.current++
    setData(null)
    setError(null)
    load()
  }, [load])

  // While the server is still doing its first read of the chain, ask again until it has.
  useEffect(() => {
    if (!data || data.synced) return
    const timer = setTimeout(load, POLL_WHILE_LOADING_MS)
    return () => clearTimeout(timer)
  }, [data, load])

  const explorer = explorerAccountUrl(farmerId, NETWORK_PASSPHRASE)
  const summary = data?.summary

  return (
    <div className="min-h-screen bg-gray-50">
      <AppHeader />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
        <h1 className="text-3xl font-bold text-gray-900">Delivery history</h1>
        <p className="text-gray-600 mt-2">
          How the orders placed with this farmer ended, and what they were paid. It is read from the escrow
          contract, so it cannot be edited by anyone.
        </p>
        <p className="mt-4 text-sm text-gray-700">
          Farmer <span className="font-mono break-all">{farmerId}</span>
          {explorer && (
            <>
              {' · '}
              <a href={explorer} className="text-green-800 underline underline-offset-4" target="_blank" rel="noreferrer">
                View on Stellar Expert
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </>
          )}
        </p>

        {error ? (
          <div className="mt-8">
            <p role="alert" className="text-red-700 bg-red-50 border border-red-200 rounded-lg p-4">
              {error}
            </p>
            <button
              onClick={load}
              className="mt-4 border-2 border-gray-300 text-gray-700 px-5 py-2.5 rounded-lg font-semibold hover:bg-gray-50 transition"
            >
              Try again
            </button>
          </div>
        ) : !data || !summary || (!data.synced && summary.orders === 0) ? (
          <p role="status" className="mt-8 text-gray-600">
            Loading the delivery history…
          </p>
        ) : summary.orders === 0 ? (
          <div className="mt-8 bg-white border border-gray-200 rounded-xl p-8 text-center">
            <p className="text-gray-900 font-semibold">No orders yet</p>
            <p className="text-gray-600 mt-2">No order has been placed with this farmer.</p>
          </div>
        ) : (
          <>
            <dl className="mt-8 grid grid-cols-2 sm:grid-cols-3 gap-3">
              <Stat label="Paid out so far" value={formatUsdc(summary.earned)} />
              <Stat label="Orders" value={summary.orders} />
              <Stat label="Delivered and paid" value={summary.released} />
              <Stat label="Settled disputes" value={summary.resolved} />
              <Stat label="Refunded" value={summary.refunded} />
              <Stat label="In progress" value={summary.open} />
            </dl>
            {summary.settlementsUnknown > 0 && (
              <p className="mt-3 text-sm text-gray-700">
                {summary.settlementsUnknown === 1
                  ? 'One settled dispute is'
                  : `${summary.settlementsUnknown} settled disputes are`}{' '}
                not counted in the total, because how {summary.settlementsUnknown === 1 ? 'it was' : 'they were'} split is
                not known.
              </p>
            )}

            <section aria-labelledby="orders-heading" className="mt-10">
              <h2 id="orders-heading" className="text-lg font-semibold text-gray-900 mb-3">
                Orders{' '}
                <span className="text-gray-600 font-normal">
                  ({data.orders.length < summary.orders ? `latest ${data.orders.length} of ${summary.orders}` : summary.orders})
                </span>
              </h2>
              <ul className="space-y-3">
                {data.orders.map((order) => (
                  <li key={order.id} className="bg-white border border-gray-200 rounded-xl p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <Link
                          to={`/order/${order.id}`}
                          className="font-semibold text-gray-900 hover:text-green-800 underline decoration-gray-300 underline-offset-4"
                        >
                          Order #{order.id} · {formatUsdc(order.amount)}
                        </Link>
                        <p className="text-sm text-gray-600 mt-0.5">
                          Buyer {shortAddress(order.buyer)} · due {formatDate(order.deliveryDeadline)}
                        </p>
                      </div>
                      <span className={`shrink-0 text-xs font-medium px-2 py-1 rounded ${STATUS_BADGE[order.status]}`}>
                        {order.status}
                      </span>
                    </div>
                    <p className="mt-2 text-gray-800">{paidText(order)}</p>
                  </li>
                ))}
              </ul>
            </section>
          </>
        )}
      </main>
    </div>
  )
}
