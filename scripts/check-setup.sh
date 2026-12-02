#!/bin/bash
# Checks what ./setup.sh tells a new contributor, without touching the network, your Stellar
# accounts or your backend/.env: it runs a copy of the script against stand-in commands that can
# be told to fail. Needs only bash.
#
#   ./scripts/check-setup.sh

set -uo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

failed=0
total=0
pass() { total=$((total + 1)); echo "ok    $1"; }
fail() { total=$((total + 1)); failed=$((failed + 1)); echo "FAIL  $1"; [ -n "${2:-}" ] && echo "$2" | sed 's/^/        /'; }

# A fresh copy of the repository layout the script touches, plus stand-in commands in bin/.
fresh() {
  rm -rf "$WORK/repo" "$WORK/bin" "$WORK/calls" "$WORK/keys"
  mkdir -p "$WORK/repo/backend" "$WORK/repo/frontend" "$WORK/repo/contracts/escrow" "$WORK/bin" "$WORK/keys"
  cp "$ROOT/setup.sh" "$WORK/repo/"
  cp "$ROOT/backend/.env.example" "$WORK/repo/backend/"
  : > "$WORK/calls"

  # The real node, told to report FAKE_NODE_VERSION as its version.
  cat > "$WORK/fake-version.cjs" <<'JS'
const fake = process.env.FAKE_NODE_VERSION
if (fake) Object.defineProperty(process, 'versions', { value: { ...process.versions, node: fake } })
JS
  printf '#!/bin/bash\nexec "%s" -r "%s/fake-version.cjs" "$@"\n' "$(command -v node)" "$WORK" > "$WORK/bin/node"
  for tool in npm cargo; do
    printf '#!/bin/bash\necho "%s $*" >> "%s/calls"\n[ "${FAIL_AT:-}" = "%s" ] && { echo "%s: something went wrong" >&2; exit 1; }\nexit 0\n' "$tool" "$WORK" "$tool" "$tool" > "$WORK/bin/$tool"
  done
  cat > "$WORK/bin/rustup" <<'SH'
#!/bin/bash
echo "wasm32v1-none"
SH
  cat > "$WORK/bin/stellar" <<SH
#!/bin/bash
echo "stellar \$*" >> "$WORK/calls"
case "\$1 \$2" in
  "keys address")
    [ -e "$WORK/keys/\$3" ] || exit 1
    echo "G\${3^^}ADDRESS" ;;
  "keys generate") touch "$WORK/keys/\$3" ;;
  "contract build") [ "\${FAIL_AT:-}" = build ] && { echo "error: could not compile" >&2; exit 1; } ;;
  "contract asset")
    # A re-run: the token already exists, so deploying it again fails.
    [ -n "\${TOKEN_EXISTS:-}" ] && { echo "error: contract already exists" >&2; exit 1; }
    echo "CTOKEN" ;;
  "contract id") echo "CTOKEN" ;;
  "contract deploy")
    [ "\${FAIL_AT:-}" = deploy ] && { echo "error: insufficient balance" >&2; exit 1; }
    echo "CESCROW" ;;
esac
[ "\$1 \$2" = "keys generate" ] && [ "\${FAIL_AT:-}" = fund ] && { rm -f "$WORK/keys/\$3"; echo "error: friendbot returned 429" >&2; exit 1; }
exit 0
SH
  chmod +x "$WORK/bin/"*
}

# run_setup [VAR=value ...]: runs the copy, leaving the output in $OUT and the exit code in $CODE.
run_setup() {
  OUT=$(cd "$WORK/repo" && env PATH="$WORK/bin:$PATH" "$@" bash setup.sh 2>&1)
  CODE=$?
}
contains() { grep -qF -- "$1" <<<"$OUT"; }
called() { grep -qF -- "$1" "$WORK/calls"; }

# ---------- Node version ----------
for version in 20.11.0 22.5.0 22.9.0 22.12.9; do
  fresh
  run_setup FAKE_NODE_VERSION=$version
  if [ $CODE -ne 0 ] && contains "22.13 or newer" && contains "$version" && [ ! -s "$WORK/calls" ]; then
    pass "Node $version is refused, naming the version it found, before anything is installed"
  else
    fail "Node $version is refused clearly" "exit $CODE, calls: $(cat "$WORK/calls")
$OUT"
  fi
done
for version in 22.13.0 22.14.1 24.0.0 26.1.0; do
  fresh
  run_setup FAKE_NODE_VERSION=$version
  if [ $CODE -eq 0 ]; then pass "Node $version is accepted"; else fail "Node $version is accepted" "$OUT"; fi
done

# ---------- other missing tools ----------
fresh
rm "$WORK/bin/rustup"
# Without rustup on PATH the script has to say so, rather than stop after a "command not found".
run_setup PATH="$WORK/bin:/usr/bin:/bin"
if [ $CODE -ne 0 ] && contains "rustup is required"; then pass "a missing rustup is named"; else fail "a missing rustup is named" "exit $CODE
$OUT"; fi

# ---------- a failing step says which one, and what the command printed ----------
for step in "deploy|Deploying the escrow contract|insufficient balance" \
            "build|Building the contract|could not compile" \
            "cargo|The contract's tests|cargo: something went wrong" \
            "npm|npm dependencies|npm: something went wrong" \
            "fund|testnet faucet may be busy|friendbot returned 429"; do
  IFS='|' read -r fail_at what detail <<<"$step"
  fresh
  run_setup FAIL_AT=$fail_at
  if [ $CODE -ne 0 ] && contains "$what" && contains "$detail" && contains "safe to repeat"; then
    pass "when '$fail_at' fails, the step and the command's own error are shown"
  else
    fail "when '$fail_at' fails, the step and the command's own error are shown" "exit $CODE
$OUT"
  fi
done

# ---------- the working path ----------
fresh
run_setup
if [ $CODE -eq 0 ] && contains "Escrow contract: CESCROW" && grep -q '^ESCROW_CONTRACT_ID=CESCROW$' "$WORK/repo/backend/.env"; then
  pass "a full run writes the contract id to backend/.env"
else
  fail "a full run writes the contract id to backend/.env" "exit $CODE
$OUT"
fi
if contains "Test USDC token: CTOKEN" && contains "Testnet identities ready"; then pass "it reports each stage"; else fail "it reports each stage" "$OUT"; fi

fresh
printf 'PORT=5000\nCORS_ORIGIN=https://example.test\nESCROW_CONTRACT_ID=COLD\n' > "$WORK/repo/backend/.env"
run_setup
if [ $CODE -eq 0 ] && grep -q '^ESCROW_CONTRACT_ID=CESCROW$' "$WORK/repo/backend/.env" \
   && grep -q '^PORT=5000$' "$WORK/repo/backend/.env" && grep -q '^CORS_ORIGIN=https://example.test$' "$WORK/repo/backend/.env"; then
  pass "an existing backend/.env keeps its other settings"
else
  fail "an existing backend/.env keeps its other settings" "$(cat "$WORK/repo/backend/.env")"
fi

fresh
run_setup
first_keys=$(grep -c 'keys generate' "$WORK/calls")
: > "$WORK/calls"
run_setup TOKEN_EXISTS=1
if [ $CODE -eq 0 ] && ! called "keys generate" && [ "$first_keys" = 5 ] && contains "Test USDC token: CTOKEN"; then
  pass "running it again reuses the accounts and the existing token"
else
  fail "running it again reuses the accounts and the existing token" "exit $CODE, first run made $first_keys accounts
$OUT"
fi

echo
echo "$((total - failed))/$total checks passed"
exit $((failed > 0))
