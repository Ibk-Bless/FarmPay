#!/bin/bash
# FarmPay local setup: installs dependencies, deploys the escrow contract to
# Stellar testnet with a test USDC token, and writes backend/.env.
#
# Creates funded testnet identities: fp-deployer, fp-issuer, fp-buyer, fp-farmer, fp-coop.
# The buyer receives 5,000 test USDC. Safe to re-run.

set -euo pipefail
cd "$(dirname "$0")"

GREEN='\033[0;32m'
RED='\033[0;31m'
NC='\033[0m'
ok() { echo -e "${GREEN}✓${NC} $1"; }
fail() { echo -e "${RED}✗${NC} $1"; exit 1; }

# The oldest Node the backend runs on: it uses the built-in SQLite (node:sqlite).
NODE_MIN="22.13"

# try "what this does" command...: runs a step, keeps its output out of the way when it works, and
# when it fails says which step it was and shows what the command printed. The command's output
# is left in $OUT, for steps that return a value.
OUT=
try() {
  local what=$1 err
  shift
  err=$(mktemp)
  if OUT=$("$@" 2>"$err"); then
    rm -f "$err"
    return 0
  fi
  echo -e "${RED}✗${NC} $what failed. The command said:"
  { cat "$err"; echo "$OUT"; } | grep -v '^$' | tail -n 15 | sed 's/^/    /'
  rm -f "$err"
  echo "  Fix that and run ./setup.sh again; it is safe to repeat."
  exit 1
}

echo "🌾 FarmPay setup"
echo

command -v node >/dev/null || fail "Node.js $NODE_MIN or newer is required: https://nodejs.org/"
NODE_VERSION=$(node -p 'process.versions.node')
# Compared as numbers, so that 22.9 is correctly older than 22.13.
if ! node -e '
  const [major, minor] = process.versions.node.split(".").map(Number)
  const [wantMajor, wantMinor] = process.argv[1].split(".").map(Number)
  process.exit(major > wantMajor || (major === wantMajor && minor >= wantMinor) ? 0 : 1)
' "$NODE_MIN"; then
  fail "Node.js $NODE_MIN or newer is required, and this is $NODE_VERSION (the backend uses Node's built-in SQLite). Install a newer one: https://nodejs.org/"
fi
command -v cargo >/dev/null || fail "Rust is required: https://rustup.rs/"
command -v rustup >/dev/null || fail "rustup is required to add the wasm32v1-none build target: https://rustup.rs/"
command -v stellar >/dev/null || fail "Stellar CLI is required: https://developers.stellar.org/docs/tools/cli"
rustup target list --installed | grep -q wasm32v1-none || try "Adding the wasm32v1-none build target" rustup target add wasm32v1-none
ok "Prerequisites found (Node.js $NODE_VERSION)"

try "Installing the frontend's npm dependencies" bash -c 'cd frontend && npm install --no-audit --no-fund'
try "Installing the backend's npm dependencies" bash -c 'cd backend && npm install --no-audit --no-fund'
ok "npm dependencies installed"

try "The contract's tests" bash -c 'cd contracts/escrow && cargo test --quiet'
try "Building the contract" bash -c 'cd contracts/escrow && stellar contract build'
ok "Contract tests pass and WASM built"

for key in fp-deployer fp-issuer fp-buyer fp-farmer fp-coop; do
  stellar keys address "$key" >/dev/null 2>&1 ||
    try "Creating and funding the testnet account $key (the testnet faucet may be busy; try again in a minute)" \
      stellar keys generate "$key" --network testnet --fund
done
ok "Testnet identities ready (stellar keys ls)"

ASSET="USDC:$(stellar keys address fp-issuer)"
for key in fp-buyer fp-farmer fp-coop; do
  try "Letting $key hold the test USDC" stellar tx new change-trust --source "$key" --line "$ASSET" --network testnet
done
try "Paying the buyer test USDC" stellar tx new payment --source fp-issuer --destination "$(stellar keys address fp-buyer)" \
  --asset "$ASSET" --amount 50000000000 --network testnet
# Deploying fails when the token already exists (a re-run); then its address is looked up instead.
if TOKEN=$(stellar contract asset deploy --asset "$ASSET" --source fp-deployer --network testnet 2>/dev/null); then :; else
  try "Finding the test USDC token" stellar contract id asset --asset "$ASSET" --network testnet
  TOKEN=$OUT
fi
ok "Test USDC token: $TOKEN (buyer funded with 5,000 USDC)"

try "Deploying the escrow contract" stellar contract deploy \
  --wasm contracts/escrow/target/wasm32v1-none/release/farmpay_escrow.wasm \
  --source fp-deployer --network testnet -- --token "$TOKEN"
ESCROW=$OUT
ok "Escrow contract: $ESCROW"

[ -f backend/.env ] || cp backend/.env.example backend/.env
sed -i.bak "s/^ESCROW_CONTRACT_ID=.*/ESCROW_CONTRACT_ID=$ESCROW/" backend/.env && rm backend/.env.bak
ok "backend/.env updated"

echo
echo "Next:"
echo "  cd backend && npm run dev      # API on http://localhost:4000"
echo "  cd frontend && npm run dev     # app on http://localhost:3000"
echo
echo "Try it in the browser: docs/GETTING_STARTED.md#try-it-in-the-browser"
