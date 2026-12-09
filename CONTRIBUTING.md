# Contributing to FarmPay

Thank you for your interest in contributing to FarmPay! This document provides guidelines and instructions for contributing.

## Code of Conduct

Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## How to Contribute

### Picking an issue

1. Browse issues labelled [`good first issue`](https://github.com/Ibk-Bless/FarmPay/labels/good%20first%20issue) (small, well-defined) or [`help wanted`](https://github.com/Ibk-Bless/FarmPay/labels/help%20wanted) (larger pieces of the roadmap). The `area:` labels show which part of the code an issue touches.
2. Comment on the issue to say you're taking it, and wait to be assigned before starting, so two people don't build the same thing.
3. If you can't continue, say so in the issue so it can be reassigned. Issues with no update for 7 days may be unassigned.

Every issue lists acceptance criteria. A pull request is ready to merge when it meets them and CI passes.

### Reporting bugs and suggesting features

Use the [issue templates](https://github.com/Ibk-Bless/FarmPay/issues/new/choose). For security problems, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

### Pull Requests

1. **Fork the repository**
2. **Create a feature branch**
   ```bash
   git checkout -b feature/your-feature-name
   ```
3. **Make your changes**
   - Write clear, commented code
   - Follow existing code style
   - Add tests for new functionality
   - Update documentation
4. **Check your changes.** CI runs the same checks on every pull request.
   ```bash
   cd contracts/escrow && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
   cd backend && npm run build          # backend type-check
   cd frontend && npm run lint && npm run build && npm run test:e2e
   ```
5. **Commit with clear messages**
   ```bash
   git commit -m "feat: add delivery confirmation notification"
   ```
6. **Push to your fork**
   ```bash
   git push origin feature/your-feature-name
   ```
7. **Open a Pull Request**
   - Reference any related issues
   - Describe what changed and why
   - Include screenshots for UI changes

## Development Setup

See [GETTING_STARTED.md](docs/GETTING_STARTED.md) for detailed setup instructions.

If you change `setup.sh`, run `./scripts/check-setup.sh`. It runs a copy of the script against stand-in commands, so it needs no network and never touches your Stellar accounts or `backend/.env`, and CI runs it too.

## Code Style

### TypeScript/JavaScript
- Use TypeScript for type safety
- Follow ESLint configuration
- Use meaningful variable names
- Add JSDoc comments for public functions

### Rust
- Follow Rust standard style (rustfmt)
- Add doc comments for public functions
- Write comprehensive tests

### React
- Use functional components with hooks
- Keep components small and focused
- Use TypeScript for props
- Follow accessibility best practices

### Working on the frontend

`cd frontend && npm run dev:demo` runs the app with a simulated contract, so you can work on the UI without a backend, a wallet or testnet accounts. If your change affects order rules or what the API returns, mirror it in `frontend/src/demo/demoApi.ts`; the `e2e-demo/` tests cover the demo.

### Accessibility

Every page and state is scanned with axe-core against WCAG 2.1 AA in `frontend/e2e/accessibility.spec.ts`, and `frontend/e2e/keyboard.spec.ts` covers what a scanner can't: focus after actions, screen-reader announcements and focus indicators. CI fails on any violation. The rules you'll hit most:

- **Contrast:** text needs 4.5:1. Use `bg-green-700` or darker under white text (not `green-600`), and `text-gray-500` or darker for secondary text on light backgrounds (not `gray-400`).
- **Links inside a sentence** must be underlined, not just coloured.
- **Every form field needs a visible `<label>`.**
- **Announce changes.** Errors use `role="alert"`; status text and progress messages use `role="status"` and must stay in the page (change their text rather than mounting them), or screen readers won't announce them.
- **Don't strand keyboard focus.** A button that is disabled or removed after a click drops focus to the top of the page. Return it somewhere sensible (see `actionsHeading` in `OrderDetail.tsx`).
- Every control must show a focus indicator; the keyboard spec checks this.

If you add a page or a new state, add it to the list in that spec.

## Commit Message Format

Use conventional commits:

- `feat:` - New feature
- `fix:` - Bug fix
- `docs:` - Documentation changes
- `style:` - Code style changes (formatting)
- `refactor:` - Code refactoring
- `test:` - Adding or updating tests
- `chore:` - Maintenance tasks

Examples:
```
feat: add Freighter wallet connection
fix: reject claim before review deadline in UI
docs: document resolve endpoint body
```

## Testing

- **Contract:** every change to `contracts/escrow/src/lib.rs` needs a test in `src/test.rs`. Run them with `cargo test`.
- **Frontend:** end-to-end tests in `frontend/e2e` run the app in a real browser with a fake Freighter wallet and a mocked API, so they need no backend or testnet. Run them with `npm run test:e2e` (first time: `npx playwright install chromium`). UI changes should come with a test.
- **Backend:** `npm test` (in `backend/`) builds and runs the tests in `backend/test/` with Node's built-in test runner: the router against a fake escrow service (which contract method each action builds, who signs, the validation errors) and the amount, error-mapping and order-decoding helpers. The error-mapping test also reads the contract's `Error` enum, so adding a contract error without mapping it fails CI. `simulation-errors.test.mjs` checks that an `Error(Contract, #N)` is read by the numbering of the contract that raised it (the escrow's #6 is not the USDC token's #6); it replays events captured from a real testnet failure (`test/fixtures/`), so capture a new one the same way if the escrow starts calling something other than the token. Add a case there when you change a route or a helper. There is no Vitest yet ([#10](https://github.com/Ibk-Bless/FarmPay/issues/10) is about the frontend helpers). Also run the checks in `backend/scripts/` after changing the API (CI runs all of them): `check-input-validation.sh` sends 34 malformed requests and fails on any 5xx; `check-relay-rules.mjs` verifies that only a single call to the escrow contract can be relayed; `check-rpc-failures.mjs` starts a fake Stellar RPC and verifies network failures produce clear errors; `check-indexer.mjs` tests the order index with a fake chain (run it as `node --no-warnings scripts/check-indexer.mjs`); `check-rate-limit.mjs` verifies the request limit; `check-balance.mjs` checks the balance endpoint against a fake token contract. Check other API changes against testnet. [docs/GETTING_STARTED.md](docs/GETTING_STARTED.md#try-the-flow-from-the-command-line) shows how.

## Documentation

- Update `contracts/escrow/README.md` for any contract behaviour change, since it is the specification
- Update `docs/API.md` for API changes
- Update `docs/ARCHITECTURE.md` for architectural changes

## Review Process

1. Maintainers will review your PR
2. Address any requested changes
3. Once approved, maintainers will merge

## Areas We Need Help

See the unchecked items in the [README roadmap](README.md#roadmap). The biggest open areas are:

- **Frontend:** buyer and farmer dashboards, mobile layout, and support for more wallets
- **Backend:** what builds on the order index (notifications, exports), and more test coverage
- **CI:** GitHub Actions for the contract, backend and frontend
- **Design:** a mobile-first farmer experience

## Questions?

Ask in the related issue, or open a new one.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.

---

Thank you for helping make FarmPay better for farmers worldwide! 🌾
