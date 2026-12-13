# FarmPay API

Base URL: `http://localhost:4000/api` (development)

## Signing model

The API never holds user keys. Every write follows the same two steps:

1. **Build:** call an action endpoint. It returns an unsigned, simulated transaction (`xdr`) for the right party to sign.
2. **Submit:** the user signs the transaction in their wallet, and the client posts it to `POST /transactions`.

The order id is the id assigned by the escrow contract. Amounts are decimal strings in USDC, with up to 7 decimal places.

## Input limits

Requests that break a limit are rejected with a `400` before anything is sent to the network.

| Field | Rule |
|---|---|
| `amount`, `farmerAmount` | Decimal string, at most 7 decimals, at most the contract's 128-bit limit |
| `deliveryDeadline` | ISO 8601 date in the future |
| `reviewWindowHours` | Whole **number** (not a string) from 1 to 8,760 (one year) |
| `disputeWindowDays` | Optional whole **number** from 1 to 30 (default 7): how long the cooperative has to rule once a dispute is opened. After that, anyone can settle it with an even split |
| `reason` | Non-empty string, at most 500 characters (it is stored on-chain) |
| `details` | Optional object, see [Order details](#order-details). `crop` at most 60 characters, `quantity` a positive number **as a string** with up to 3 decimals, `unit` at most 20 characters (needs a `quantity`), `notes` at most 500. No other fields |
| `:orderId` | Positive integer within the contract's 64-bit limit |
| Request body | A JSON object, at most 100 KB |

## Request ids

Every response includes an `X-Request-Id` header (also exposed to browsers through CORS). Quote it when reporting a problem so the matching server log line can be found.

## Endpoints

### Health

**GET** `/health`

```json
{
  "status": "ok",
  "escrowContractId": "CCD4...",
  "index": { "synced": true, "indexedLedger": 5517707, "orders": 4 }
}
```

`index` is `null` when no contract is configured. `synced` is `false` until the order index has finished its first pass; `lastError` appears while it is retrying, after a network problem or because `ESCROW_CONTRACT_ID` is not a FarmPay escrow.

### Create order

**POST** `/orders`. Signed by the **buyer**.

```json
{
  "buyer": "GBKX...",
  "farmer": "GBJV...",
  "arbiter": "GBPD...",
  "amount": "1840.50",
  "deliveryDeadline": "2026-10-14T00:00:00Z",
  "reviewWindowHours": 72,
  "disputeWindowDays": 7
}
```

Response:

```json
{ "action": "create", "xdr": "AAAAAgAAAAB..." }
```

After submitting, the response from `POST /transactions` includes the new `orderId`.

#### Order details

An order can say what it is for. Add `details` (every field optional):

```json
"details": { "crop": "maize", "quantity": "200", "unit": "kg", "notes": "Dried, in 50kg sacks" }
```

Send it **twice**: with `POST /orders`, where it is only checked so a mistake shows before anything is signed, and again with `POST /transactions` next to the signed transaction, where it is stored once the order exists on-chain.

Details are kept by this server, not on-chain, and anyone who can read the order can read them. They are accepted only with the first submission of the transaction that created the order, and are never changed afterwards, so someone replaying that transaction later cannot add or replace them.

### List an account's orders

**GET** `/orders?party=<G...>&limit=100`

Every order the account takes part in (as buyer, farmer or cooperative), newest first, each tagged with the account's `role`. It is answered from the local [order index](DEPLOYMENT.md#the-order-index), not by scanning the chain, so it is fast and free.

```json
{
  "orders": [
    {
      "id": "4",
      "buyer": "GBKX...",
      "farmer": "GBJV...",
      "arbiter": "GBPD...",
      "amount": "42",
      "status": "Released",
      "role": "buyer",
      "deliveryDeadline": 1793600000,
      "reviewWindow": 259200,
      "reviewDeadline": 1793011000,
      "disputeWindow": 259200,
      "disputeDeadline": 0
    }
  ],
  "indexedLedger": 5517707,
  "synced": true
}
```

- `limit` is a whole number from 1 to 500 (default 100)
- An order the buyer [described](#order-details) also has a `details` object, the same one `GET /orders/:id` returns
- `synced: false` means the index is still doing its first pass, so an empty list may only mean "not loaded yet". `indexedLedger` says how recent the data is, typically a few seconds behind the chain
- Errors: `MISSING_FIELD` or `INVALID_ADDRESS` for `party`, `INVALID_LIMIT`, and `503 INDEX_UNAVAILABLE` if the index isn't running

### A farmer's delivery history

**GET** `/farmers/:address/history?limit=100`

How the orders a farmer was given ended and what they were paid, newest first. It is public data (every order is on the ledger anyway) and is answered from the local order index, so it needs no wallet.

```json
{
  "farmer": "GBJV...",
  "summary": {
    "orders": 12,
    "open": 2,
    "released": 7,
    "refunded": 2,
    "resolved": 1,
    "earned": "1840.5",
    "settlementsUnknown": 0
  },
  "orders": [
    {
      "id": "12",
      "buyer": "GBKX...",
      "amount": "250",
      "status": "Resolved",
      "deliveryDeadline": 1793600000,
      "farmerAmount": "62.5"
    }
  ],
  "indexedLedger": 5517707,
  "synced": true
}
```

- `summary` counts every order of the farmer; `limit` (1 to 500, default 100) only shortens `orders`
- `earned` is the USDC the farmer has received: the full amount of each `Released` order, nothing for a `Refunded` one, and their share of each settled dispute
- `farmerAmount` is what the farmer was paid for that order: `null` while it is still open. For a `Resolved` order it comes from the contract's `dispute_resolved` event (contracts deployed before that event existed never emit it). It is `null` too when the index never saw the event, for example if the order was settled before the index started following events; those orders are counted in `settlementsUnknown` and left out of `earned`, so `earned` is never an overstatement
- Errors: `INVALID_ADDRESS`, `INVALID_LIMIT`, and `503 INDEX_UNAVAILABLE` if the index isn't running

### Get an account's USDC balance

```
GET /api/accounts/:address/balance
```

```json
{ "balance": "1840.5" }
```

Read from the escrow's token contract, so it is always the token the escrow uses. An account that holds none, or has no trustline, gets `"0"`. Errors: `400 INVALID_ADDRESS`, `503 RPC_UNAVAILABLE` (a network failure is never reported as a balance of `0`).

### Get order

**GET** `/orders/:orderId`

Reads the order directly from the contract.

```json
{
  "id": "1",
  "buyer": "GBKX...",
  "farmer": "GBJV...",
  "arbiter": "GBPD...",
  "amount": "1840.5",
  "deliveryDeadline": 1792195200,
  "reviewWindow": 259200,
  "reviewDeadline": 1791628672,
  "disputeWindow": 604800,
  "disputeDeadline": 0,
  "status": "Delivered"
}
```

Timestamps are Unix seconds (ledger time). `reviewDeadline` is `0` until the farmer marks the order delivered, and `disputeDeadline` is `0` until a dispute is opened.

`status` is one of `Funded`, `Accepted`, `Delivered`, `Disputed`, `Released`, `Refunded` or `Resolved`.

If the buyer added [order details](#order-details), the response also has a `details` object.

### Order actions

**POST** `/orders/:orderId/:action`

Each action maps to one contract method. The signer comes from the order, so the client doesn't choose it.

| Action | Signer | Contract method | Allowed when | Body |
|---|---|---|---|---|
| `accept` | farmer | `accept_order` | `Funded` | — |
| `cancel` | buyer | `cancel_order` | `Funded`, or `Accepted` after the delivery deadline | — |
| `deliver` | farmer | `mark_delivered` | `Accepted` | — |
| `confirm` | buyer | `confirm_delivery` | `Delivered` | — |
| `claim` | farmer, or `caller` | `claim_payment` | `Delivered`, after the review deadline | `{ "caller": "G..." }` (optional) |
| `dispute` | buyer | `open_dispute` | `Delivered`, before the review deadline | `{ "reason": "Short by 200kg" }` |
| `resolve` | arbiter | `resolve_dispute` | `Disputed`, up to `disputeDeadline` | `{ "farmerAmount": "800" }` |
| `expire` | anyone (`caller`) | `expire_dispute` | `Disputed`, after `disputeDeadline` | `{ "caller": "G..." }` (optional) |

Response:

```json
{ "orderId": "1", "action": "confirm", "xdr": "AAAAAgAAAAB..." }
```

Each action is simulated against the contract before the transaction is returned. An action that isn't allowed in the current state fails at this point with an error, and the user never signs anything.

### Submit signed transaction

**POST** `/transactions`

```json
{ "signedXdr": "AAAAAgAAAAB..." }
```

When creating an order, `details` can be sent along (see [Order details](#order-details)). The response then has `detailsSaved`; `false` means the order was created but its details were not stored.

Response:

```json
{ "hash": "06ee39b6...", "orderId": "1" }
```

`orderId` is only present for `create_order`. The API only relays transactions that make a single call to the configured escrow contract.

## Errors

```json
{ "error": { "code": "TOO_EARLY", "message": "..." } }
```

| HTTP | Code | Cause |
|---|---|---|
| 400 | `INVALID_LIMIT`, `BAD_SIGNATURE`, `MISSING_FIELD`, `INVALID_JSON`, `INVALID_BODY`, `INVALID_REASON`, `INVALID_DETAILS`, `INVALID_ADDRESS`, `INVALID_AMOUNT`, `INVALID_DEADLINE`, `INVALID_ORDER_ID`, `INVALID_PARTIES`, `INVALID_SPLIT`, `INVALID_TRANSACTION` | Bad input, including a request body that is not valid JSON |
| 403 | `UNAUTHORIZED` | The signer isn't allowed to perform this action |
| 404 | `ORDER_NOT_FOUND`, `ACCOUNT_NOT_FOUND`, `NOT_FOUND` | Unknown order, unfunded account, or an unknown path or action. Unknown `/api` paths return this JSON format, not an HTML page |
| 504 | `RPC_TIMEOUT` | The Stellar RPC did not answer in time (`RPC_TIMEOUT_MS`), also after one automatic retry. Nothing was submitted, so it is safe to try again. If this happens while *submitting*, the answer is `SUBMIT_UNCERTAIN` instead, with the transaction hash |
| 429 | `RATE_LIMITED` | This client sent too many requests. Wait `Retry-After` seconds. Limits are set by the operator (see [DEPLOYMENT.md](DEPLOYMENT.md)); responses carry `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` |
| 413 | `PAYLOAD_TOO_LARGE` | Request body over 100 KB |
| 409 | `INVALID_STATUS`, `TOO_EARLY`, `TOO_LATE` | Action not allowed in the order's current state or at the current time |
| 409 | `INSUFFICIENT_USDC`, `NO_USDC_TRUSTLINE` | The USDC token refused a payment: the paying account holds less than the order amount, or an account in the order has no USDC trustline (so it can't hold USDC). The message says what to do |
| 409 | `TRANSACTION_EXPIRED`, `TRANSACTION_STALE`, `INSUFFICIENT_FUNDS`, `FEE_TOO_LOW` | The network refused a submitted transaction. The message says what to do (prepare it again, check the order, add XLM) |
| 502 | `SIMULATION_FAILED`, `SUBMIT_FAILED`, `TRANSACTION_FAILED` | The network or RPC refused or failed for another reason |
| 502 | `SUBMIT_UNCERTAIN` | The transaction was sent but the connection dropped, or the network did not answer in time, before it was confirmed. **Do not resubmit blindly**: check the order first; the message includes the transaction hash |
| 500 | `INTERNAL_ERROR` | An unexpected failure on the server. The details are in its log under the request's `X-Request-Id` |
| 503 | `INDEX_UNAVAILABLE`, `RPC_UNAVAILABLE`, `NETWORK_BUSY` | The Stellar RPC can't be reached, or the network is busy or already has this transaction. Safe to retry after a moment |

Contract error codes map one-to-one to the contract's `Error` enum. See [contracts/escrow/README.md](../contracts/escrow/README.md#errors).
