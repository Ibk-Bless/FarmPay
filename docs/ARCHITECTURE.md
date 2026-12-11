# Architecture

FarmPay is a Soroban escrow on Stellar that guarantees payment for farm deliveries. The buyer pre-funds each order in USDC. Funds go to the farmer on confirmation or after a review window, and the farmer's cooperative arbitrates disputes.

## Components

```
┌──────────────────────┐   unsigned tx (xdr)   ┌──────────────────────┐
│  Frontend (React)    │ ◀──────────────────── │  Backend (Express)   │
│  + user's wallet     │ ── signed tx ───────▶ │  routes/orders.ts    │
│    signs every write │                       │  stellar/escrow.ts   │
└──────────────────────┘                       └──────────┬───────────┘
                                                          │ Soroban RPC
                                                          ▼
                                   ┌─────────────────────────────────────┐
                                   │  Stellar                            │
                                   │  ┌───────────────┐  ┌────────────┐  │
                                   │  │ FarmPay escrow│─▶│ USDC token │  │
                                   │  │ contract      │  │ (SAC)      │  │
                                   │  └───────────────┘  └────────────┘  │
                                   └─────────────────────────────────────┘
```

### Escrow contract (`contracts/escrow`)
The source of truth for every order. It holds the USDC, enforces the state machine and decides who may act and when. It has no admin key, so neither FarmPay nor anyone else can move funds outside the rules. Full specification: [contracts/escrow/README.md](../contracts/escrow/README.md).

### Backend (`backend`)
A thin, keyless layer between the app and the network:
- **Builds** each action as a simulated, unsigned transaction. Simulation catches invalid actions before the user signs anything.
- **Reads** orders straight from the contract.
- **Indexes** every order into a local SQLite file by watching the contract's events, so it can answer "which orders is this account part of?" (`GET /api/orders?party=`). The orders in it are a rebuildable cache: see [The order index](DEPLOYMENT.md#the-order-index).
- **Relays** signed transactions, but only single calls to the configured escrow contract. It then waits for the result.

### Frontend (`frontend`)
React app for the three roles: buyer, farmer and cooperative. It shows order state and sends each action to the user's wallet for signing.

## Interactive demo

`npm run dev:demo` (or `build:demo`) builds the same frontend against `frontend/src/demo/` instead of the backend and Freighter:

- `demoApi.ts` implements the API client's interface in the browser. It applies the contract's rules and returns the real API's error codes, so the UI behaves as it does on testnet. State lives in `sessionStorage`
- `DemoProvider.tsx` replaces the wallet: "connecting" is choosing a role
- a controllable clock (`lib/clock.ts`) lets visitors skip ahead to see deadlines pass

It is selected by `VITE_DEMO` at build time and the real build contains none of it (CI checks). If you change a contract rule, change `checkAction` in `demoApi.ts` too.

## Order lifecycle

```
Funded ──accept──▶ Accepted ──deliver──▶ Delivered ──confirm / claim──▶ Released
  │                   │                     │
  │ cancel            │ cancel (late)       └──dispute──▶ Disputed ──resolve (in time)──▶ Resolved
  ▼                   ▼                                         └──expire (after the deadline, 50/50)──▶ Resolved
  ▼                   ▼
Refunded           Refunded
```

| Step | Who signs | What moves |
|---|---|---|
| Create | Buyer | USDC from the buyer to the contract |
| Accept | Farmer | — |
| Mark delivered | Farmer | — (the review window starts) |
| Confirm | Buyer | USDC from the contract to the farmer |
| Claim (after window) | Anyone | USDC from the contract to the farmer |
| Dispute | Buyer | — |
| Resolve | Cooperative | Split between the farmer and the buyer (before the dispute deadline) |
| Settle by default | Anyone | Even split, once the dispute deadline has passed |
| Cancel | Buyer | USDC from the contract back to the buyer |

## Trust model

| Party | Can | Cannot |
|---|---|---|
| Buyer | Confirm, dispute within the window, cancel before acceptance or after a missed deadline | Take funds back once the farmer has delivered |
| Farmer | Accept, mark delivered, claim after the window | Get paid without delivering (the buyer can dispute) |
| Cooperative | Split the funds of a **disputed** order, before its deadline | Touch undisputed orders, pay out more than the order amount, or rule after the deadline |
| Anyone | Release payment after the review window, settle an expired dispute | Choose the outcome: both are fixed by the contract |
| FarmPay | Build and relay transactions | Sign for anyone, or move any funds |

The relay rule (`POST /api/transactions` only forwards a single call to the escrow contract) is checked in CI against payments, account merges, multi-operation transactions, calls to other contracts, contract creation and fee-bump wrappers: `backend/scripts/check-relay-rules.mjs`.

The main trust assumption is the cooperative's judgement in disputes. Both parties see the arbiter's address before any money moves.

## Design decisions

- **The review window starts at delivery, not at creation.** Otherwise auto-release could pay out before anything has been delivered.
- **Disputes end in a split, not a winner-takes-all ruling.** Partial deliveries are the most common real dispute.
- **Storage lives as long as the order.** Each order's TTL is set from its next deadline, and the contract instance is topped up on every state change, so neither is archived while someone still needs to act. See [Storage lifetime](../contracts/escrow/README.md#storage-lifetime).
- **One token per deployment.** The contract is deployed with USDC as its token, so it never has to choose or whitelist assets.
- **Money and order state live only on-chain.** The SQLite database is mostly a cache: it exists because a contract can't list orders by account. The exception is what an order is for (crop, quantity, notes), which doesn't belong on-chain and is stored only there, so it needs backing up. Those details are not part of the signed agreement, and the app labels them that way.
