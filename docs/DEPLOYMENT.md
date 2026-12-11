# Deployment

FarmPay currently targets **Stellar testnet** only. Mainnet deployment needs an audit and a real USDC issuer, and it's out of scope until both are done.

## Contract

```bash
cd contracts/escrow
stellar contract build
stellar contract deploy \
  --wasm target/wasm32v1-none/release/farmpay_escrow.wasm \
  --source <deployer-identity> \
  --network testnet \
  -- --token <USDC_TOKEN_CONTRACT_ID>
```

The constructor takes the escrow token. `create_order` gained a `dispute_window` argument on 30 October 2026, so a contract deployed before that is not compatible with this backend or frontend: redeploy (`./setup.sh` does it) and point `ESCROW_CONTRACT_ID` at the new one. Orders on an old deployment can still be completed there. The contract has no admin and no upgrade path, so a new version means a new deployment. Orders on an older deployment can still be completed there.

To get the token contract ID for a classic Stellar asset:

```bash
stellar contract id asset --asset USDC:<ISSUER> --network testnet
```

For local development, `./setup.sh` issues a test USDC asset and deploys against it. See [GETTING_STARTED.md](GETTING_STARTED.md).

## Backend

```bash
cd backend
npm ci
npm run build
npm start
```

Environment variables:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4000` | HTTP port |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban RPC endpoint |
| `STELLAR_NETWORK_PASSPHRASE` | testnet passphrase | Network the transactions are built for |
| `ESCROW_CONTRACT_ID` | — | Deployed escrow contract (required for order endpoints) |
| `CORS_ORIGIN` | — (any origin) | Comma-separated browser origins allowed to call the API, e.g. `https://farmpay.example`. **Set this when deploying.** The server warns at startup if it is empty |
| `RPC_TIMEOUT_MS` | `10000` | How long to wait for one Stellar RPC call (minimum 1000). Reads are tried once more after a short pause; submitting a transaction is never retried. Past the limit the API answers `504 RPC_TIMEOUT` |
| `RATE_LIMIT_MAX` | `60` | Requests one client may make per window on the order and transaction routes (`/api/health` is never limited). `0` turns the limit off. Over it, the API answers `429 RATE_LIMITED` with a `Retry-After` header |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | Length of that window |
| `TRUST_PROXY` | `0` | Number of reverse proxies in front of the API. Leave at `0` if clients connect directly. **Set it behind a proxy or load balancer**, otherwise every client shares the proxy's address and one limit; set too high, clients can dodge the limit by forging `X-Forwarded-For` |
| `LOG_REQUESTS` | `true` | One JSON log line per request; `false` silences it |
| `INDEX_DB_PATH` | `./data/index.sqlite` | Where the order index is stored (see below). Put it on persistent storage |
| `INDEX_POLL_MS` | `5000` | How often the index looks for new events (minimum 1000) |
| `INDEX_START_LEDGER` | latest ledger | First run only: replay events from this ledger. Normally unnecessary |

### The order index

`GET /api/orders?party=` answers "which orders is this account part of?", which the contract cannot do on its own. The backend keeps a local copy of every order in a SQLite file and keeps it current by watching the contract's events.

- **Orders in it are a cache, not a source of truth.** Delete the file and they are rebuilt from the chain: it re-reads unfinished orders, then reads order 1, 2, 3 and so on until there isn't one.
- **Back it up: order details are only here.** The crop, quantity and notes a buyer adds to an order are not on-chain, so deleting the file loses them (and the dispute splits older than the RPC's events). Orders and money are unaffected.
- **It survives downtime.** The RPC only keeps events for about 7 days. Because every start re-reads unfinished orders directly, a server that was down for longer loses nothing.
- **Events only trigger a re-read.** When an event says an order changed, the order is read again from the contract, so a duplicate or out-of-order event is harmless.
- **One thing is taken from events, not re-read:** how a disputed order was split (`dispute_resolved`), because the contract does not store it. It feeds `GET /api/farmers/:address/history`. A dispute settled before the index followed events, or by a contract deployed before that event existed, shows an unknown split there (and is counted separately) rather than a wrong one. Redeploy the contract (`./setup.sh`) to get the event.
- **It belongs to one contract.** Order ids restart at 1 on every deployment, so when `ESCROW_CONTRACT_ID` changes, the stored orders are dropped and rebuilt from the new contract. (An index created before this was recorded is rebuilt once.)
- **A wrong contract is reported.** Before reading orders, the index checks that the contract answers like a FarmPay escrow. If it doesn't (a mistyped id, another contract, or one removed by a testnet reset), nothing is dropped, `/api/health` shows `synced: false` with a `lastError` naming `ESCROW_CONTRACT_ID`, and it tries again with a growing delay.
- **Failures are contained.** A network problem is retried with a growing delay (up to a minute); an order the contract refuses to read for a lasting reason (for example its storage expired) is logged and skipped so it can't block the rest.
- **Check on it** with `GET /api/health`: `index.synced`, `index.indexedLedger` and `index.orders`.

It uses Node's built-in SQLite, so it needs **Node 22.13 or newer** and adds no dependency. Node prints one `ExperimentalWarning` about it at startup (pass `--no-warnings` to hide it). Use a single backend instance per database file.

### Logs and request ids

Every response carries an `X-Request-Id` header, and each request writes one JSON line when it finishes:

```json
{"time":"2026-10-20T07:16:26.575Z","requestId":"7c36a0fc-…","method":"POST","path":"/api/orders/1/accept","status":409,"ms":812.4}
```

Ask users to quote the `X-Request-Id` from a failed request, and search the logs for it. Request bodies and query strings are never logged, and `/api/health` is skipped so health checks don't flood the log. Unexpected `500` errors are logged with the same id.

CORS only controls which websites a *browser* will let read the API's responses; it doesn't stop other clients such as `curl`. Rate limiting is tracked separately in [#12](https://github.com/Ibk-Bless/FarmPay/issues/12).

On `SIGTERM` or `SIGINT` the server stops accepting connections and finishes in-flight requests (up to 10 seconds) before exiting, so a deploy does not cut a transaction off mid-submit.

The backend holds no secret keys. It builds unsigned transactions and relays signed ones. It only accepts transactions that make a single call to `ESCROW_CONTRACT_ID`.

## Frontend

```bash
cd frontend
npm ci
npm run build
```

Serve `frontend/dist/` from any static host. Route `/api` to the backend, either through a reverse proxy or your host's rewrite rules.

### Security headers

Have your host send the headers in [`frontend/security-headers.conf`](../frontend/security-headers.conf). The Docker image already does. If your host can't set response headers, it can't stop other sites from framing the app.

| Header | What it does |
|---|---|
| `Content-Security-Policy` | Only the app's own origin may supply scripts, styles, images and API responses, and no site may put the app in a frame (`frame-ancestors 'none'`), which blocks clickjacking |
| `X-Frame-Options: DENY` | The same framing rule for older browsers |
| `X-Content-Type-Options: nosniff` | Files are only treated as the type the server says they are |
| `Referrer-Policy: no-referrer` | Sites the app links to don't learn which page the visitor came from |

If you serve the API from another origin or add a third-party script or font, add it to the policy. HTTPS is handled in front of the app, so set `Strict-Transport-Security` there once the site is HTTPS only.

## Docker

`docker compose up --build` runs the backend and the frontend without installing Node, and serves the app on http://localhost:3000. The frontend container (nginx) serves the built app and forwards `/api` to the backend, so the browser talks to one address.

```bash
ESCROW_CONTRACT_ID=C... docker compose up --build
```

Put settings in a `.env` file next to `docker-compose.yml` instead if you prefer; `./setup.sh` writes `backend/.env`, so `cp backend/.env .env` reuses the contract it deployed. Compose passes these through (defaults as in the table above): `ESCROW_CONTRACT_ID`, `STELLAR_RPC_URL`, `STELLAR_NETWORK_PASSPHRASE`, `CORS_ORIGIN` (default `http://localhost:3000`), `TRUST_PROXY` (default `1`, because nginx sits in front), `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_SECONDS`, `RPC_TIMEOUT_MS`, `INDEX_POLL_MS`, `INDEX_START_LEDGER`.

- The order index lives in the `index` volume, so it survives restarts. `docker compose down -v` deletes it: orders are rebuilt from the chain, but the [order details](API.md#order-details) buyers added are lost, so back the volume up.
- The backend runs as an unprivileged user and has a health check on `/api/health`; the frontend only starts once it is healthy.
- `STELLAR_NETWORK_PASSPHRASE` is also baked into the frontend at build time, so rebuild (`--build`) after changing it. Behind your own TLS-terminating proxy, publish the frontend's port 8080 and set `CORS_ORIGIN` to your public address.
- CI builds the images, checks that the proxied API answers, and checks that every kind of response carries the [security headers](#security-headers).

### Hosting the interactive demo

The demo needs no backend. It is a static site that uses hash routes, so it works on any static host without rewrite rules. For a project page on GitHub Pages (served under `/FarmPay/`):

```bash
cd frontend
VITE_BASE=/FarmPay/ npm run build:demo     # output in frontend/dist/
```

#### Publishing it automatically on GitHub Pages

`.github/workflows/pages.yml` builds the demo and publishes it to `https://<owner>.github.io/<repository>/` on every push to `main`. **It does nothing until you opt in**, so it never fails or publishes by accident:

1. **Settings → Pages → Build and deployment → Source:** choose **GitHub Actions**
2. **Settings → Secrets and variables → Actions → Variables:** add `DEPLOY_DEMO` with the value `true`
3. Push to `main`, or run the **Publish demo** workflow from the Actions tab

To stop publishing, delete the `DEPLOY_DEMO` variable (the site stays up until you unpublish it under Settings → Pages).

What the workflow can do: the build job only reads the repository. Only the deploy job has write access, and only to Pages (`pages: write`, plus `id-token: write`, which Pages uses to prove the deployment came from this repository). Both actions it uses are pinned to full commit hashes. The published site contains only the simulated demo: there is no backend, no wallet and no key in it.

The `pages` test project (`frontend/e2e-pages`) builds the demo exactly as the workflow does and serves it under `/<repository>/`, so a broken asset path fails CI instead of publishing a blank page.

**Order matters (real app).** Single-page apps usually need a catch-all rule that serves `index.html` for unknown paths. Put the `/api` rule *before* that catch-all, or `/api/*` will return the app's HTML instead of JSON. The app handles this without crashing, showing "The FarmPay server sent an unexpected response", but nothing will work until the rule order is fixed. You can check with:

```bash
curl -s https://your-site.example/api/health   # should print {"status":"ok",...}, not HTML
```
