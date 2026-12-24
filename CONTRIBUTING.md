# Contributing to Lumigift

Thank you for your interest in contributing! Lumigift is an open-source project built on the Stellar blockchain, and we welcome contributions of all kinds.

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Onboarding Video Walkthrough](#onboarding-video-walkthrough)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Docker Development Setup](#docker-development-setup)
- [Database Setup](#database-setup)
- [Running Tests](#running-tests)
- [Architecture Overview](#architecture-overview)
- [Development Workflow](#development-workflow)
- [npm Scripts Reference](#npm-scripts-reference)
- [Common Pitfalls](#common-pitfalls)
- [Troubleshooting Setup Failures](#troubleshooting-setup-failures)
- [Commit Convention](#commit-convention)
- [Pull Request Process](#pull-request-process)
- [Branch Protection Rules](#branch-protection-rules)
- [Dependency Updates](#dependency-updates)
- [Smart Contract Contributions](#smart-contract-contributions)
- [Reporting Bugs](#reporting-bugs)

---

## Code of Conduct

This project follows our [Code of Conduct](CODE_OF_CONDUCT.md). By participating, you agree to uphold it.

---

## Onboarding Video Walkthrough

> 🎬 **New to Lumigift?** Watch the contributor onboarding video before diving into the text below.

A screen-recorded walkthrough is available to help first-time contributors get up and running quickly. The video covers the full path from cloning the repo to opening your first PR:

| Step | What is covered |
| ---- | --------------- |
| 1    | Fork & clone the repository |
| 2    | Docker environment setup    |
| 3    | Running the test suite      |
| 4    | Creating and submitting a PR |

**Watch the walkthrough:**

- 🎥 **YouTube:** _[Lumigift Contributor Onboarding Walkthrough](https://www.youtube.com/watch?v=PLACEHOLDER)_ *(link will be updated once the video is published)*
- 🎥 **Loom (mirror):** _[Lumigift Contributor Onboarding — Loom](https://www.loom.com/share/PLACEHOLDER)_ *(link will be updated once the video is published)*

> **Accessibility:** The video will include closed captions and a full transcript. The transcript is available at [`docs/contributor-onboarding-transcript.md`](docs/contributor-onboarding-transcript.md) for anyone who prefers reading or cannot access the video.

> **Keeping it current:** The video and transcript are reviewed and re-recorded whenever the setup steps change significantly (e.g. Node.js major version bumps, Docker Compose config changes). If you notice the video is out of date, please open an issue or PR.

---

## Getting Started

### Prerequisites

| Tool                    | Version                                       |
| ----------------------- | --------------------------------------------- |
| Node.js                 | ≥ 20                                          |
| npm                     | ≥ 10                                          |
| Docker & Docker Compose | Docker + Compose v2 (for Postgres and Redis)  |
| Rust                    | stable (for contract work)                    |
| Stellar CLI             | latest                                        |
| gitleaks                | ≥ 8 (required for pre-commit secret scanning) |

Install gitleaks before your first commit:

```bash
# macOS
brew install gitleaks

# Linux (replace VERSION with latest from https://github.com/gitleaks/gitleaks/releases)
VERSION=v8.30.1
curl -sSL "https://github.com/gitleaks/gitleaks/releases/download/${VERSION}/gitleaks_${VERSION#v}_linux_x64.tar.gz" \
  | tar -xz -C /usr/local/bin gitleaks

# Windows (via Chocolatey)
choco install gitleaks
```

### Setup

```bash
# 1. Fork the repository on GitHub, then clone your fork
git clone https://github.com/<your-username>/lumigift.git
cd lumigift

# 2. Add the upstream remote so you can stay in sync
git remote add upstream https://github.com/lumigift/lumigift.git

# 3. Install dependencies
npm install

# 4. Copy environment variables
cp .env.example .env.local
# Fill in the required values (see Environment Variables below)

# 5. Start Postgres and Redis (see Docker Development Setup), then the dev server
docker compose -f docker-compose.dev.yml up -d postgres redis
npm run dev
```

Then follow [Database Setup](#database-setup) to apply migrations and seed the test database.

Open [http://localhost:3000](http://localhost:3000).

---

## Environment Variables

All local configuration lives in `.env.local` (git-ignored). Copy `.env.example` and fill in the values below. Never commit real secrets — the pre-commit hook will block them.

| Variable | Purpose | Local default / notes |
| -------- | ------- | --------------------- |
| `NEXT_PUBLIC_STELLAR_NETWORK` | Stellar network to target | `testnet` |
| `STELLAR_HORIZON_URL` | Horizon endpoint | `https://horizon-testnet.stellar.org` |
| `STELLAR_SOROBAN_RPC_URL` | Soroban RPC endpoint | `https://soroban-testnet.stellar.org` |
| `ESCROW_CONTRACT_ID` | Deployed escrow contract ID | Deploy your own to testnet (see below) |
| `PAYSTACK_SECRET_KEY` | Paystack API secret | Use your **test** key (`sk_test_...`) |
| `PAYSTACK_PUBLIC_KEY` | Paystack public key | Use your **test** key (`pk_test_...`) |
| `REDIS_URL` | Redis connection string | `redis://localhost:6379` |
| `DATABASE_URL` | Postgres connection string | Provided by Docker Compose |

> `.env.example` is the source of truth. If you add a new variable, document it there and in this table.

---

## Docker Development Setup

Use the **dev** compose file. The root `docker-compose.yml` is the hardened production configuration: it refuses to start unless secrets such as `POSTGRES_PASSWORD`, `NEXTAUTH_SECRET` and `DATABASE_URL` are injected from a managed secret store, so `docker compose up --build -d` will fail on a laptop.

```bash
# Build and start app + Postgres + Redis (foreground; append -- -d to detach)
npm run docker:up:dev

# Tail logs for the app
docker compose -f docker-compose.dev.yml logs -f app

# Check that postgres and redis report "healthy"
docker compose -f docker-compose.dev.yml ps

# Stop the dev stack
docker compose -f docker-compose.dev.yml down
```

> `npm run docker:down` runs against the root production file. Use the explicit `-f docker-compose.dev.yml` form above to stop the dev stack.

This starts:

- **app**: Next.js dev server on [http://localhost:3000](http://localhost:3000)
- **postgres**: on `localhost:5432`, user `lumigift`, password `lumigift_dev_password`, database `lumigift`
- **redis**: on `localhost:6379`

Compose reads `.env` (not `.env.local`) for `${VAR}` interpolation. If the containerised app needs a value such as a Stellar or Paystack key, put it in the git-ignored root `.env` as well.

**Running the app on your host instead** (faster hot reload): start only the backing services, then run the dev server. Do not run both the `app` container and `npm run dev`, because both bind port 3000.

```bash
docker compose -f docker-compose.dev.yml up -d postgres redis
npm run dev
```

In this mode, `.env.local` must use `localhost` hosts. The `postgres` and `redis` hostnames only resolve inside the Compose network:

```env
DATABASE_URL=postgresql://lumigift:lumigift_dev_password@localhost:5432/lumigift
REDIS_URL=redis://localhost:6379
```

---

## Database Setup

### Migrations

`migrations/*.sql` is mounted into the Postgres init directory. Migrations run automatically, in filename order, the first time the `postgres-data` volume is created.

If you pull new migration files into an existing volume, apply only the new file:

```bash
docker compose -f docker-compose.dev.yml exec -T postgres \
  psql -U lumigift -d lumigift -v ON_ERROR_STOP=1 -f /docker-entrypoint-initdb.d/<new-file>.sql
```

To wipe local data and re-run every migration from scratch (**destructive**: deletes local Postgres and Redis data):

```bash
docker compose -f docker-compose.dev.yml down -v
npm run docker:up:dev
```

### Test database seed

Integration tests (and CI) use a separate database, `lumigift_test`, which the dev container does **not** create. Create it once, then seed it:

```bash
# Ignore the "already exists" error on re-runs
docker compose -f docker-compose.dev.yml exec -T postgres \
  psql -U lumigift -d lumigift -c 'CREATE DATABASE lumigift_test;'

TEST_DATABASE_URL=postgresql://lumigift:lumigift_dev_password@localhost:5432/lumigift_test \
  npm run db:seed:test
```

Always set `TEST_DATABASE_URL` explicitly. The seed script's built-in default uses password `lumigift`, which does not match the dev container. The seed creates its own minimal tables (`IF NOT EXISTS`) and only touches rows whose IDs start with `seed-`, so it is safe to re-run.

---

## Running Tests

Run the full suite before opening a PR. The contract steps need Rust and the Stellar CLI (see [Prerequisites](#prerequisites)); run `rustup target add wasm32-unknown-unknown` once first.

```bash
npm run lint                                   # ESLint
npm run type-check                             # TypeScript check
npm test                                       # Jest unit tests
npm test -- --testPathPattern="integration"    # Integration tests (needs the seeded lumigift_test DB)
npm run contract:build                         # Build Soroban WASM
npm run contract:test                          # Rust contract tests (cargo test --locked)
```

CI runs the same commands (see `.github/workflows/ci.yml`). A PR cannot be merged until all of them pass. CI's integration job uses `TEST_DATABASE_URL=postgresql://lumigift:lumigift@localhost:5432/lumigift_test`, so it does not need the dev container's password.

---

## Architecture Overview

Lumigift is a Next.js application backed by a Soroban smart contract on Stellar. The full diagram and component responsibilities are documented in [`docs/architecture.md`](docs/architecture.md). The gift state machine (every status, transition, and edge case) is documented in [`docs/architecture/gift-lifecycle.md`](docs/architecture/gift-lifecycle.md).

At a high level:

| Component | Responsibility |
| --------- | -------------- |
| `src/app/` | Next.js App Router — pages and API routes. Thin layer: validates input, delegates to services. |
| `src/server/services/` | Core domain logic (gift creation, claiming, scheduling). Server-only. |
| `src/server/middleware/` | Auth and rate limiting for API routes. |
| `src/lib/` | Third-party integrations — Stellar, Paystack, SMS. |
| `src/components/` | React UI components. |
| `contracts/escrow/` | Soroban escrow contract (Rust) that holds funds until claim conditions are met. |

---

## Development Workflow

```bash
npm run dev          # Start Next.js dev server
npm run lint         # ESLint
npm run type-check   # TypeScript check
npm run format       # Prettier
npm test             # Jest unit tests
npm run contract:build  # Build Soroban WASM
npm run contract:test   # Run Rust contract tests
```

### npm Scripts Reference

Every script in `package.json`. Tools marked *external* must be installed separately.

**Testing and quality**

- `dev`: start the Next.js dev server on port 3000
- `build`: production build (`next build`)
- `start`: serve the production build (`next start`)
- `lint`: ESLint over the project
- `lint:fix`: ESLint with auto-fix
- `type-check`: TypeScript check (`tsc --noEmit`)
- `format`: Prettier, writes changes to every file in the repo
- `format:check`: Prettier, check only (used in CI)
- `test`: Jest unit tests
- `test:watch`: Jest in watch mode
- `test:coverage`: Jest with a coverage report
- `mutation`: Stryker mutation testing
- `e2e`: Playwright end-to-end tests
- `test:visual`: Playwright visual regression tests
- `test:visual:update`: re-record visual regression snapshots (only when a visual change is intended)

**Database and seeds**

- `db:seed:test`: seed the test database at `TEST_DATABASE_URL`. See [Test database seed](#test-database-seed)
- `db:seed:staging`: seed a staging database via `scripts/seed-staging.ts`. Not for local use

**Smart contract (Soroban)**

- `contract:build`: build the escrow WASM (`stellar contract build`). Needs the Stellar CLI
- `contract:test`: Rust contract tests (`cargo test --locked` in `contracts/`)
- `contract:audit`: `cargo audit --deny warnings` on the contracts
- `contract:deploy`: deploy the escrow contract. Set `STELLAR_NETWORK=testnet`, then copy the printed ID into `STELLAR_ESCROW_CONTRACT_ID`
- `contract:smoke`: smoke-test a deployed contract (`scripts/smoke-test-contract.ts`)
- `contract:bindings`: build the contract, then generate TypeScript bindings

**Docker**

- `docker:up:dev`: start the dev stack (`docker-compose.dev.yml`): app, Postgres, Redis
- `docker:up`: start the production-style stack from `docker-compose.yml`. Needs managed secrets. Do not use locally
- `docker:down`: `docker-compose down` on the root (production) file. To stop the dev stack, use `docker compose -f docker-compose.dev.yml down`
- `docker:build`: build images for the root compose file
- `docker:logs`: follow logs for the root compose file
- `docker:check`: Docker security check (`scripts/docker-security-check.sh`)
- `docker:lint`: Hadolint on `Dockerfile` and `Dockerfile.dev` (*external*: `hadolint`)
- `docker:lint:ci`: Hadolint, failing on warnings (CI setting) (*external*: `hadolint`)
- `docker:scan`: Trivy scan of `lumigift-app:latest` (*external*: `trivy`)
- `docker:sbom`: generate SBOMs for `lumigift-app:latest` (*external*: `syft`)

**Security and compliance**

- `secrets:validate`: validate production secrets (`scripts/validate-production-secrets.ts`)
- `security:validate`: validate security exception entries (`scripts/validate-security-exceptions.ts`)
- `security:scan`: run all security scans (`scripts/run-all-scans.ts`)
- `security:scan:npm`: `npm audit` at critical level
- `security:scan:cargo`: `cargo audit` on the contracts
- `security:scan:terraform`: Trivy config scan of `infra/terraform` (*external*: `trivy`)
- `security:scan:docker`: Trivy scan of the `lumigift-app:latest` image (*external*: `trivy`)
- `license:check`: fail if production dependencies use GPL, AGPL or LGPL licences

**Storybook (currently broken)**

- `storybook`: Storybook dev server on port 6006. Fails as-is because Storybook is not in `devDependencies`
- `storybook:build`: build Storybook. Fails for the same reason

**Lifecycle**

- `prepare`: runs automatically after `npm install` to set up the Husky git hooks

### Secret scanning

The pre-commit hook runs [gitleaks](https://github.com/gitleaks/gitleaks) on staged files before every commit. If it finds a potential secret, the commit is blocked and the match is shown (value redacted).

**If you get a false positive** (e.g. a test fixture or placeholder value), add an allowlist entry to `.gitleaks.toml` and commit that change first:

```toml
[[rules.allowlist]]
description = "Explain why this is not a real secret"
paths = ["path/to/file"]
regexes = ["the-matching-pattern"]
```

Never disable the hook entirely or use `--no-verify` to bypass it. If you believe the detection is wrong, open an issue or update the allowlist instead.

**Policy:**

- **Pre-commit** blocks the commit if gitleaks is missing or finds a match.
- **CI** (`ci.yml`, `secret-scan` job) runs gitleaks over every PR's commit range and on pushes to `main`/`develop`. A failing scan must block merge. This requires the `Secret Scan (gitleaks)` check to be marked as required in branch protection for `main`.
- **Allowlist changes** in `.gitleaks.toml` are reviewed as security-sensitive changes. Each entry needs a description of why the value is not a secret, and a path or regex scoped as narrowly as possible.
- **If a real secret is committed** (even if it was never pushed, assume it is compromised): rotate it at the provider immediately, then remove it from history. Do not rely on deleting it in a later commit.

**To run the scan manually** against all staged changes:

```bash
gitleaks protect --staged --config=.gitleaks.toml --redact
```

**To scan the full repo history:**

```bash
gitleaks detect --config=.gitleaks.toml --redact
```

---

## Common Pitfalls

### Stellar Testnet

- **Unfunded accounts fail silently.** A new testnet account must be funded via [Friendbot](https://laboratory.stellar.org/#account-creator) before it can submit transactions.
- **Testnet resets.** Stellar periodically resets testnet, wiping accounts and contracts. If your `ESCROW_CONTRACT_ID` suddenly stops working, redeploy the contract and update `.env.local`.
- **Wrong network.** Double-check `NEXT_PUBLIC_STELLAR_NETWORK=testnet` and that your Horizon/Soroban URLs point at testnet, not mainnet.

### Paystack Sandbox

- **Use test keys only.** Keys must start with `sk_test_` / `pk_test_`. Live keys will hit real money — never put them in `.env.local`.
- **Webhooks need a public URL.** Paystack cannot reach `localhost`. Use a tunnel (e.g. `ngrok http 3000`) and set the webhook URL in your Paystack dashboard.
- **Test cards.** Use Paystack's [documented test cards](https://paystack.com/docs/payments/test-payments/) — real cards will be declined in test mode.

### Local Redis

- **Connection refused.** If you see `ECONNREFUSED 127.0.0.1:6379`, Redis isn't running. Start it with `docker compose up -d redis` or `redis-server`.
- **Stale keys between runs.** Rate-limit and OTP keys persist across restarts. Flush with `docker compose exec redis redis-cli FLUSHALL` when testing auth flows.
- **Port conflicts.** If you already run Redis locally, either stop it or change the published port in `docker-compose.yml` and update `REDIS_URL`.

---

## Troubleshooting Setup Failures

The five failures new contributors hit most often. For the full list, see [`docs/troubleshooting.md`](docs/troubleshooting.md) and [`docs/local-dev-setup.md`](docs/local-dev-setup.md).

### 1. `docker compose up` fails with "must be supplied from managed secret store"

You started the production file. Use `npm run docker:up:dev` instead. The dev file has safe placeholder defaults.

### 2. Docker commands fail, or a port is already in use (3000, 5432, 6379)

- `docker info` failing means the daemon is not running. Start Docker Desktop, or on WSL 2 enable its WSL integration.
- To find what holds a port: `lsof -nP -iTCP:5432 -sTCP:LISTEN` (swap in 6379 or 3000). Stop that process, or change the host port in `docker-compose.dev.yml` and the matching URL in `.env.local`.

### 3. `ECONNREFUSED 127.0.0.1:5432`, or `database "lumigift_test" does not exist`

Postgres is not running or not yet healthy. Run `docker compose -f docker-compose.dev.yml ps` and wait for `healthy`. If the error comes from seeding or integration tests, create the database first: see [Test database seed](#test-database-seed).

### 4. `ECONNREFUSED 127.0.0.1:6379` (Redis)

The Redis container is not running. Start it with `docker compose -f docker-compose.dev.yml up -d redis`. OTP and rate-limit keys persist between runs. To clear them in development only: `docker compose -f docker-compose.dev.yml exec redis redis-cli FLUSHALL`.

### 5. Stellar `op_no_trust`, `tx_insufficient_balance`, or a missing account

Your testnet account is unfunded, has no USDC trustline, or the testnet was reset. Follow [`docs/local-dev-setup.md` §4](docs/local-dev-setup.md#4-create-a-stellar-testnet-account) to fund the account and add the trustline. If the testnet was reset, redeploy with `npm run contract:deploy` and update `STELLAR_ESCROW_CONTRACT_ID` in `.env.local`.

---

## Project Structure

```
src/
├── app/            # Next.js App Router (pages + API routes)
├── server/         # Server-only business logic
│   ├── services/   # Core domain logic
│   ├── middleware/ # Auth, rate limiting
│   └── config/     # Server config
├── components/     # React UI components
├── lib/            # Third-party integrations (Stellar, Paystack, SMS)
├── types/          # TypeScript types and Zod schemas
└── styles/         # Vanilla CSS design system
contracts/
└── escrow/         # Soroban smart contract (Rust)
```

---

## Commit Convention

We use [Conventional Commits](https://www.conventionalcommits.org/) to enable automated changelog generation:

```
<type>(<scope>): <short description>

Types: feat | fix | docs | style | refactor | perf | test | chore | ci | revert
```

Examples:

- `feat(gift): add media upload to gift creation`
- `fix(contract): prevent double-claim race condition`
- `docs: update contributing guide`

### Commit Types and Changelog Mapping

| Type       | Description                         | Appears in Changelog |
| ---------- | ----------------------------------- | -------------------- |
| `feat`     | New feature                         | ✅ Added             |
| `fix`      | Bug fix                             | ✅ Fixed             |
| `docs`     | Documentation only                  | ❌                   |
| `style`    | Code style (formatting, whitespace) | ❌                   |
| `refactor` | Code refactoring                    | ❌                   |
| `perf`     | Performance improvement             | ✅ Changed           |
| `test`     | Adding or updating tests            | ❌                   |
| `chore`    | Maintenance tasks                   | ❌                   |
| `ci`       | CI/CD changes                       | ❌                   |
| `revert`   | Revert previous commit              | ✅ Fixed             |

**Breaking changes:** Add `BREAKING CHANGE:` in the commit body or append `!` after the type:

```
feat(api)!: remove deprecated v1 endpoints

BREAKING CHANGE: The /api/v1/legacy endpoints have been removed. Use /api/v2 instead.
```

---

## Changelog Updates

We maintain [CHANGELOG.md](CHANGELOG.md) following the [Keep a Changelog](https://keepachangelog.com/) format.

### When to Update the Changelog

- **Automated:** Changelog entries are generated from conventional commit messages during release
- **Manual:** For complex features or breaking changes, add detailed context to the `[Unreleased]` section

### Changelog Sections

Changes are grouped under these categories:

- **Added** — New features (`feat` commits)
- **Changed** — Changes to existing functionality (`perf`, major `refactor`)
- **Deprecated** — Features marked for removal
- **Removed** — Deleted features (breaking changes)
- **Fixed** — Bug fixes (`fix` commits)
- **Security** — Security improvements or vulnerability fixes

### Release Process

1. All changes accumulate in the `[Unreleased]` section
2. On release, the maintainer:
   - Renames `[Unreleased]` to `[X.Y.Z] - YYYY-MM-DD`
   - Creates a new empty `[Unreleased]` section
   - Updates comparison links at the bottom
   - Tags the release in Git

### Example Entry

```markdown
## [1.2.0] - 2024-12-20

### Added

- Gift scheduling for future delivery dates (#45)
- Email notifications for gift events (#52)

### Fixed

- Race condition in concurrent gift claims (#48)
- Incorrect timezone handling in unlock scheduler (#51)

### Security

- Implement rate limiting on OTP endpoints (#50)
```

---

## Pull Request Process

1. Sync your fork and create a branch from `develop`:
   ```bash
   git fetch upstream
   git checkout -b feat/your-feature upstream/develop
   ```
2. Make your changes with tests where applicable
3. Ensure all checks pass locally: `npm run lint && npm run type-check && npm test`
4. Push to your fork and open a PR against `develop` (not `main`)
5. Fill in the PR template — describe the change, link the issue, and note any manual testing
6. Request a review — PRs require at least one approval (two for security-sensitive contract changes)
7. Address review feedback by pushing new commits; keep the branch up to date with `develop`

---

## Branch Protection Rules

Both `main` and `develop` are protected branches. The rules below are enforced via GitHub repository settings and cannot be bypassed by any contributor, including maintainers.

### `main`

| Rule                              | Setting                                                                   |
| --------------------------------- | ------------------------------------------------------------------------- |
| Required approving reviews        | 1                                                                         |
| Dismiss stale reviews on new push | ✅                                                                        |
| Require status checks to pass     | `lint-and-type-check`, `test`, `build`, `contract-test`, `contract-build` |
| Require branches to be up to date | ✅                                                                        |
| Direct pushes                     | ❌ Disabled                                                               |
| Force pushes                      | ❌ Disabled                                                               |
| Branch deletion                   | ❌ Disabled                                                               |

### `develop`

| Rule                              | Setting                                                                   |
| --------------------------------- | ------------------------------------------------------------------------- |
| Required approving reviews        | —                                                                         |
| Require status checks to pass     | `lint-and-type-check`, `test`, `build`, `contract-test`, `contract-build` |
| Require branches to be up to date | ✅                                                                        |
| Direct pushes                     | ❌ Disabled                                                               |
| Force pushes                      | ❌ Disabled                                                               |
| Branch deletion                   | ✅ Allowed                                                                |

### Why these rules?

- **No direct pushes** — all changes must go through a PR so CI runs and history stays clean.
- **Required CI checks** — a PR cannot be merged until every workflow job in `ci.yml` passes.
- **1 approval on `main`** — production code gets a second pair of eyes before it ships.
- **Force-push disabled** — prevents rewriting shared history and breaking other contributors' local branches.
- **Deletion disabled on `main`** — the production branch cannot be accidentally removed.

---

## Dependency Updates

Dependabot (`.github/dependabot.yml`) opens routine update PRs weekly for npm, Cargo (`contracts/`), GitHub Actions, and Terraform (`infra/terraform/`).

| Update type | Behaviour |
| ----------- | --------- |
| Patch (`x.y.Z`) — npm or Cargo | PR opens and is auto-merged (squash) once the required CI checks pass (`.github/workflows/dependabot-auto-merge.yml`) |
| Minor or major — any ecosystem | PR opens and waits for human review; never auto-merged |
| Patch — GitHub Actions or Terraform | PR opens for human review; never auto-merged |
| Security advisory (any semver level) | Dependabot security update PR opens immediately, outside the weekly schedule. It is reviewed by a human and is not auto-merged unless it is a patch update to npm or Cargo |

Auto-merge depends on branch protection on `main`. The required checks (`lint-and-type-check`, `test`, `build`, `contract-test`, `contract-build`) must be configured there, or `gh pr merge --auto` will merge without waiting for CI. Maintainers should verify this setting after any change to branch protection.

If a Dependabot PR is blocked, fix the failing check on the PR branch or close the PR and let the next scheduled run reopen it. Do not add `--no-verify` or skip CI to force a merge.

---

## Smart Contract Contributions

The Soroban escrow contract lives in `contracts/escrow/`. Before making changes:

1. Read the [Soroban documentation](https://developers.stellar.org/docs/build/smart-contracts)
2. Write tests in `contracts/escrow/src/lib.rs`
3. Run `npm run contract:test` to verify
4. Document any new public functions with Rust doc comments

Security-sensitive contract changes require two approvals.

---

## Reporting Bugs

Use the [Bug Report template](.github/ISSUE_TEMPLATE/bug_report.md). For security vulnerabilities, please email **security@lumigift.com** instead of opening a public issue.
