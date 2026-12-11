import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import AppHeader from '../components/AppHeader'
import WalletButton from '../components/WalletButton'
import { api, type FarmerHistory, type OrderDetails } from '../lib/api'
import { describeRecord } from '../lib/farmerRecord'
import { useWallet } from '../wallet/context'
import { DEMO_ACCOUNTS } from '../demo/accounts'
import { isDemo } from '../lib/mode'
import { exceedsBalance } from '../lib/usdc'
import { formatUsdc } from '../lib/format'
import { STEP_LABELS, useTransaction } from '../wallet/useTransaction'

const ACCOUNT_PATTERN = /^G[A-Z2-7]{55}$/

const REVIEW_WINDOWS = [
  { hours: 24, label: '24 hours' },
  { hours: 48, label: '48 hours' },
  { hours: 72, label: '72 hours (recommended)' },
  { hours: 168, label: '7 days' },
]

const DISPUTE_WINDOWS = [
  { days: 1, label: '1 day' },
  { days: 3, label: '3 days' },
  { days: 7, label: '7 days (recommended)' },
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days' },
]

function defaultDeliveryDate(): string {
  const date = new Date(Date.now() + 7 * 86400 * 1000)
  return date.toISOString().slice(0, 10)
}

export default function OrderCreation() {
  const navigate = useNavigate()
  const { status, address, wrongNetwork } = useWallet()
  const { run, step, busy, error } = useTransaction()

  // The demo prefills its fake farmer and cooperative so a visitor can create an order in one click.
  const [farmer, setFarmer] = useState(isDemo ? DEMO_ACCOUNTS.farmer : '')
  const [arbiter, setArbiter] = useState(isDemo ? DEMO_ACCOUNTS.cooperative : '')
  const [amount, setAmount] = useState(isDemo ? '250' : '')
  const [deliveryDate, setDeliveryDate] = useState(defaultDeliveryDate)
  const [reviewWindowHours, setReviewWindowHours] = useState(72)
  const [disputeWindowDays, setDisputeWindowDays] = useState(7)
  const [formError, setFormError] = useState<string | null>(null)
  const [crop, setCrop] = useState('')
  const [quantity, setQuantity] = useState('')
  const [unit, setUnit] = useState('')
  const [notes, setNotes] = useState('')
  // The buyer's USDC, so a shortfall shows before signing. Only a hint: if it can't be read, say nothing.
  const [balance, setBalance] = useState<string | null>(null)
  useEffect(() => {
    setBalance(null)
    if (status !== 'connected' || !address) return
    let current = true
    api.getBalance(address).then(
      (value) => current && setBalance(value),
      () => {},
    )
    return () => {
      current = false
    }
  }, [status, address])

  // The farmer's track record, so the buyer is not paying a stranger blind. Only a hint: if it can't
  // be read (or the server is still loading), say nothing and let the order go ahead.
  const [record, setRecord] = useState<FarmerHistory | null>(null)
  useEffect(() => {
    setRecord(null)
    if (!ACCOUNT_PATTERN.test(farmer)) return
    let current = true
    api.getFarmerHistory(farmer).then(
      (value) => current && value.synced && setRecord(value),
      () => {},
    )
    return () => {
      current = false
    }
  }, [farmer])

  function validate(): string | null {
    if (!ACCOUNT_PATTERN.test(farmer)) return "Enter the farmer's Stellar address (starts with G)."
    if (!ACCOUNT_PATTERN.test(arbiter)) return "Enter the cooperative's Stellar address (starts with G)."
    if (new Set([address, farmer, arbiter]).size !== 3) {
      return 'You, the farmer and the cooperative must be three different accounts.'
    }
    if (!/^\d+(\.\d{1,7})?$/.test(amount) || Number(amount) <= 0) return 'Enter a positive USDC amount.'
    if (quantity.trim() && (!/^\d{1,9}(\.\d{1,3})?$/.test(quantity.trim()) || Number(quantity) <= 0)) {
      return 'Enter the quantity as a positive number, with up to 3 decimals.'
    }
    if (unit.trim() && !quantity.trim()) return 'Enter a quantity to go with the unit.'
    return null
  }

  const submitButton = useRef<HTMLButtonElement>(null)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!address) return
    const problem = validate()
    setFormError(problem)
    if (problem) return

    // Deadline is the end of the chosen day in the buyer's local time.
    const deadline = new Date(`${deliveryDate}T23:59:59`)
    const filled = Object.entries({ crop, quantity, unit, notes })
      .map(([key, value]) => [key, value.trim()])
      .filter(([, value]) => value)
    const details: OrderDetails | undefined = filled.length > 0 ? Object.fromEntries(filled) : undefined
    const result = await run(
      () =>
        api.buildCreateOrder({
          buyer: address,
          farmer,
          arbiter,
          amount,
          deliveryDeadline: deadline.toISOString(),
          reviewWindowHours,
          disputeWindowDays,
          details,
        }),
      details,
    )
    if (result?.orderId) {
      navigate(`/order/${result.orderId}`, { state: { txHash: result.hash, detailsLost: result.detailsSaved === false } })
    } else {
      // The submit button was disabled while running, which drops keyboard focus. Put it back
      // once the button is enabled again so the user can read the error and retry.
      requestAnimationFrame(() => submitButton.current?.focus())
    }
  }

  const input =
    'w-full border border-gray-300 rounded-lg px-3 py-2 text-gray-900 focus:outline-none focus:ring-2 focus:ring-green-500'

  return (
    <div className="min-h-screen bg-gray-50">
      <AppHeader />
      <main className="max-w-2xl mx-auto px-4 sm:px-6 py-10">
        <h1 className="text-3xl font-bold text-gray-900">Create an order</h1>
        <p className="text-gray-600 mt-2">
          The USDC moves into the escrow contract when you sign. The farmer sees it is funded before accepting.
        </p>

        {status !== 'connected' ? (
          <div className="mt-8 bg-white border border-gray-200 rounded-xl p-8 text-center">
            <p className="text-gray-700 mb-4">Connect the wallet that will pay for this order.</p>
            <div className="flex justify-center">
              <WalletButton />
            </div>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="mt-8 bg-white border border-gray-200 rounded-xl p-6 space-y-5">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="farmer">
                Farmer's address
              </label>
              <input id="farmer" className={`${input} font-mono text-sm`} placeholder="G…" value={farmer}
                aria-describedby="farmer-note" onChange={(e) => setFarmer(e.target.value.trim())} />
              <p id="farmer-note" role="status" className="mt-1 text-sm text-gray-600">
                {record && (
                  <>
                    {describeRecord(record.summary)}{' '}
                    {record.summary.orders > 0 && (
                      <Link to={`/farmer/${farmer}/profile`} className="text-green-800 underline underline-offset-4">
                        See their delivery history
                      </Link>
                    )}
                  </>
                )}
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="arbiter">
                Cooperative's address <span className="font-normal text-gray-500">(settles disputes)</span>
              </label>
              <input id="arbiter" className={`${input} font-mono text-sm`} placeholder="G…" value={arbiter}
                onChange={(e) => setArbiter(e.target.value.trim())} />
            </div>

            <fieldset className="space-y-3">
              <legend className="text-sm font-medium text-gray-700">
                What is the order for? <span className="font-normal text-gray-500">(optional)</span>
              </legend>
              <p id="details-note" className="text-xs text-gray-500">
                Saved by FarmPay, not on the blockchain. Anyone who opens the order can read it.
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="col-span-2">
                  <label className="block text-sm text-gray-700 mb-1" htmlFor="crop">Crop</label>
                  <input id="crop" className={input} maxLength={60} placeholder="Maize" value={crop}
                    aria-describedby="details-note" onChange={(e) => setCrop(e.target.value)} />
                </div>
                <div>
                  <label className="block text-sm text-gray-700 mb-1" htmlFor="quantity">Quantity</label>
                  <input id="quantity" className={input} inputMode="decimal" placeholder="200" value={quantity}
                    onChange={(e) => setQuantity(e.target.value)} />
                </div>
                <div>
                  <label className="block text-sm text-gray-700 mb-1" htmlFor="unit">Unit</label>
                  <input id="unit" className={input} maxLength={20} placeholder="kg" value={unit}
                    onChange={(e) => setUnit(e.target.value)} />
                </div>
              </div>
              <div>
                <label className="block text-sm text-gray-700 mb-1" htmlFor="notes">Notes</label>
                <textarea id="notes" rows={2} className={input} maxLength={500} placeholder="e.g. dried, in 50kg sacks"
                  value={notes} onChange={(e) => setNotes(e.target.value)} />
              </div>
            </fieldset>

            <div className="grid sm:grid-cols-2 gap-5">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="amount">
                  Amount (USDC)
                </label>
                <input id="amount" className={input} inputMode="decimal" placeholder="1840.50" value={amount}
                  aria-describedby="balance-note" onChange={(e) => setAmount(e.target.value.trim())} />
                <p id="balance-note" role="status" className={`mt-1 text-sm ${exceedsBalance(amount, balance) ? 'text-amber-800' : 'text-gray-500'}`}>
                  {balance !== null &&
                    (exceedsBalance(amount, balance)
                      ? `You have ${formatUsdc(balance)}, which is less than this order. Add USDC to your wallet first.`
                      : `You have ${formatUsdc(balance)}`)}
                </p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="deadline">
                  Deliver by
                </label>
                <input id="deadline" type="date" className={input} value={deliveryDate}
                  min={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => setDeliveryDate(e.target.value)} />
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="window">
                Review window after delivery
              </label>
              <select id="window" className={input} value={reviewWindowHours}
                onChange={(e) => setReviewWindowHours(Number(e.target.value))}>
                {REVIEW_WINDOWS.map((w) => (
                  <option key={w.hours} value={w.hours}>{w.label}</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">
                Time you have to confirm or dispute once the farmer marks the order delivered. After that, the
                farmer can claim the payment.
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="dispute-window">
                Time for the cooperative to decide a dispute
              </label>
              <select id="dispute-window" className={input} value={disputeWindowDays}
                onChange={(e) => setDisputeWindowDays(Number(e.target.value))}>
                {DISPUTE_WINDOWS.map((w) => (
                  <option key={w.days} value={w.days}>{w.label}</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">
                If you open a dispute and the cooperative has not ruled by then, anyone can settle it with an even
                split, so the money is never stuck.
              </p>
            </div>

            {wrongNetwork && (
              <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
                Your wallet is on a different network. Switch Freighter to Testnet before signing.
              </p>
            )}
            {(formError || error) && (
              <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">{formError ?? error}</p>
            )}

            <button ref={submitButton} type="submit" disabled={busy || wrongNetwork}
              className="w-full bg-green-700 text-white py-3 rounded-lg font-semibold hover:bg-green-800 transition disabled:opacity-50 disabled:cursor-not-allowed">
              {busy ? STEP_LABELS[step] : 'Lock funds and create order'}
            </button>
          </form>
        )}
      </main>
    </div>
  )
}
