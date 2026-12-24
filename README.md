# Lumigift

> **Time-locked cash gifts on the Stellar blockchain.**  
> Send money that stays completely hidden until a surprise unlock date.

[![CI](https://github.com/joekeyz8/Lumigift-lumigift/actions/workflows/ci.yml/badge.svg)](https://github.com/joekeyz8/Lumigift-lumigift/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/joekeyz8/Lumigift-lumigift/graph/badge.svg?token=CODECOV_TOKEN)](https://codecov.io/gh/joekeyz8/Lumigift-lumigift)
[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg)](LICENSE)
[![Built on Stellar](https://img.shields.io/badge/Built%20on-Stellar-blue)](https://stellar.org)
[![Soroban](https://img.shields.io/badge/Smart%20Contracts-Soroban-blueviolet)](https://developers.stellar.org/docs/build/smart-contracts)
[![Status](https://img.shields.io/badge/status-page-green)](https://status.lumigift.app)
[![Storybook](https://img.shields.io/badge/Storybook-live-ff4785)](https://joekeyz8.github.io/Lumigift-lumigift/)
=======

> **Service Status:** Check real-time uptime and incident history at [status.lumigift.app](https://status.lumigift.app)

---

## What is Lumigift?

Lumigift is a full-stack gifting platform that enables users to send cash gifts that remain completely hidden until a predetermined unlock date and time. By using the Stellar blockchain, Lumigift transforms digital money transfers into memorable experiences filled with mystery and anticipation.

**Who is it for?**

- Nigerians sending to Nigerians for birthdays, anniversaries, and holidays where surprise is key
- Valentine's Day, graduations, and surprise celebrations where the _timing_ of the gift is as important as the gift itself

---

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        Next.js App                          │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────┐  │
│  │  Public Pages│  │  API Routes  │  │  Server Services │  │
│  │  /send       │  │  /api/gifts  │  │  gift.service    │  │
│  │  /dashboard  │  │  /api/auth   │  │  claim.service   │  │
│  │  /auth/login │  │  /api/cron   │  │  scheduler       │  │
│  └──────────────┘  └──────────────┘  └──────────────────┘  │
└─────────────────────────────────────────────────────────────┘
         │                    │                    │
         ▼                    ▼                    ▼
   Paystack / Stripe    PostgreSQL DB         Stellar Network
   (NGN on-ramp)        (gift records)        (USDC + Soroban)
                                                    │
                                          ┌─────────────────┐
                                          │  Escrow Contract │
                                          │  (Soroban/Rust)  │
                                          │  Time-locked USDC│
                                          └─────────────────┘
```

### Tech Stack

| Layer       | Technology                                       |
| ----------- | ------------------------------------------------ |
| Frontend    | Next.js 16 (App Router), TypeScript, Vanilla CSS |
| Backend     | Next.js Route Handlers, server services layer    |
| Blockchain  | Stellar, Soroban smart contracts (Rust)          |
| Stablecoin  | USDC on Stellar                                  |
| Payments    | Paystack (NGN), Stripe (international)           |
| SMS/OTP     | Termii                                           |
| Database    | PostgreSQL                                       |
| Cache/Queue | Redis                                            |

---

## Project Structure

```
src/
├── app/                    # Next.js App Router
│   ├── page.tsx            # Landing page
│   ├── send/               # Gift creation flow
│   ├── dashboard/          # Sender dashboard
│   ├── auth/login/         # Phone OTP login
│   └── api/                # Route handlers
│       ├── gifts/          # Gift CRUD + claim
│       ├── auth/           # OTP + NextAuth
│       ├── payments/       # Paystack callback
│       └── cron/           # Unlock scheduler
├── server/
│   ├── services/           # Core business logic
│   ├── middleware/         # Auth, rate limiting
│   └── config/             # Server configuration
├── components/
│   ├── ui/                 # Button, Input, Badge
│   ├── gift/               # GiftCard, CreateGiftForm
│   └── layout/             # Navbar
├── lib/                    # Stellar SDK, Paystack, SMS
├── types/                  # TypeScript types + Zod schemas
└── styles/                 # Vanilla CSS design system
contracts/
└── escrow/                 # Soroban escrow contract (Rust)
scripts/
└── deploy-contract.ts      # Contract deployment script
```

---

## Getting Started

> **New contributor?** Start with the [Contributor Onboarding Guide](CONTRIBUTING.md) — it covers repo setup, environment variables, Docker dev setup, running tests, the architecture, and your first PR workflow.

### Prerequisites

- **Docker & Docker Compose** (recommended for quick setup)
  - [Docker Desktop](https://www.docker.com/products/docker-desktop/) for Windows/Mac
  - Docker Engine + Docker Compose for Linux
- **OR** Manual setup:
  - Node.js ≥ 20
  - npm ≥ 10
  - PostgreSQL ≥ 14
  - Redis ≥ 7
- Rust + `wasm32-unknown-unknown` target (for contract work)
- [Stellar CLI](https://developers.stellar.org/docs/tools/developer-tools/cli/stellar-cli)

### Quick Start with Docker (Recommended)

The easiest way to get started is using Docker, which automatically sets up PostgreSQL, Redis, and the Next.js app:

```bash
# Clone the repository
git clone https://github.com/joekeyz8/Lumigift-lumigift.git
cd lumigift

# Copy environment file and configure
cp .env.local.example .env.local
# Edit .env.local with your API keys and secrets

# Start all services (app, postgres, redis)
docker-compose up

# The app will be available at http://localhost:3000
```

**What's included:**

- ✅ Next.js app running on port 3000
- ✅ PostgreSQL database on port 5432 (auto-initialized with migrations)
- ✅ Redis cache/queue on port 6379
- ✅ Automatic health checks and service dependencies
- ✅ Hot reload for development (mount your code as volume)

**Useful Docker commands:**

```bash
# Start in detached mode (background)
docker-compose up -d

# View logs
docker-compose logs -f app

# Stop all services
docker-compose down

# Rebuild after code changes
docker-compose up --build

# Reset everything (including data)
docker-compose down -v

# Development mode with hot reload
docker-compose -f docker-compose.dev.yml up
```

**Production vs Development:**

- `docker-compose.yml` - Production build with multi-stage optimization
- `docker-compose.dev.yml` - Development mode with hot reload and volume mounts

### Manual Installation

If you prefer not to use Docker:

```bash
git clone https://github.com/joekeyz8/Lumigift-lumigift.git
cd lumigift
npm install

# Set up PostgreSQL
createdb lumigift
psql lumigift < migrations/0001_add_stellar_tx_hash.sql
psql lumigift < migrations/0002_add_device_tracking.sql
psql lumigift < migrations/0002_normalize_phone_e164.sql
psql lumigift < migrations/0003_hash_recipient_phone.sql
psql lumigift < migrations/0004_gift_invitations.sql
psql lumigift < migrations/0005_audit_logs.sql
psql lumigift < migrations/0006_add_user_roles.sql
psql lumigift < migrations/0007_notification_preferences.sql

# Set up Redis
redis-server

# Configure environment
cp .env.local.example .env.local
# Fill in your environment variables

# Start development server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

### API Reference

Interactive API documentation is generated from the OpenAPI spec
(`openapi.yaml`) and served by Swagger UI at
[http://localhost:3000/api/docs](http://localhost:3000/api/docs) in
development and staging. The same spec is published as a static Redoc
artifact by CI (`openapi-validate.yml`), which also validates the spec on
every pull request.

- **Swagger UI (dev/staging):** `/api/docs`
- **OpenAPI spec:** [`openapi.yaml`](openapi.yaml)
- **Static Redoc artifact:** downloaded from the `openapi-validate` workflow run

### Storybook (isolated component development)
=======

Lumigift uses [Storybook](https://storybook.js.org/) to develop and review UI
components in isolation. Stories exist for `Button`, `Input`, `Badge`,
`GiftCard`, `ClaimButton`, and `Dialog` under `src/components/**/*.stories.tsx`.

```bash
# Install Storybook dependencies (one-time)
npx storybook init

# Start the Storybook dev server on port 6006
npm run storybook

# Build the static Storybook bundle (used by CI)
npm run storybook:build
```

The static build output is written to `storybook-static/`.

### Published Storybook

The component library is published automatically on every merge to `main`:

- **Live site:** https://joekeyz8.github.io/Lumigift-lumigift/
- **Build:** `npm run storybook:build` → deployed to GitHub Pages by the
  `storybook` CI workflow
- **Visual regression:** every PR runs a Chromatic build that diffs each story
  against the `main` baseline and posts the result as a PR status check.
  Add the `CHROMATIC_PROJECT_TOKEN` secret to enable it.

All component stories must pass in the CI build before a PR can merge.

---

### Smart Contract

```bash
# Build the WASM
npm run contract:build

# Run Rust tests
npm run contract:test

# Deploy to testnet
STELLAR_NETWORK=testnet npm run contract:deploy
```

### Verifying the deployed contract

Every deployment publishes the SHA-256 hash of the deployed WASM binary to
`contracts/escrow/DEPLOY_MANIFEST.md` and to the corresponding GitHub release
notes, so anyone can confirm that the on-chain contract matches the audited
source.

To verify independently:

1. **Check out the release commit** (the commit recorded in
   `contracts/escrow/DEPLOY_MANIFEST.md`):

   ```bash
   git checkout <release-commit-sha>
   ```

2. **Rebuild the WASM from source** using the pinned toolchain:

   ```bash
   npm run contract:build
   ```

3. **Compute the SHA-256 hash** of the rebuilt binary:

   ```bash
   sha256sum contracts/escrow/target/wasm32-unknown-unknown/release/escrow.wasm
   ```

4. **Compare it with the published hash** in
   `contracts/escrow/DEPLOY_MANIFEST.md` (and the GitHub release notes). The
   two hashes must match exactly.

5. **Compare it with the on-chain WASM hash** for the deployed contract ID:

   ```bash
   stellar contract info hash --id <CONTRACT_ID> --network <testnet|mainnet>
   ```

   The hash returned by the network must match the hash from steps 3 and 4.
   If any of the three hashes differ, do not trust the deployment — open a
   security report as described in [Contributing](#contributing).

CI runs the same rebuild-and-compare check on every pull request, so a
mismatch between `DEPLOY_MANIFEST.md` and a fresh build from the same commit
fails the build.

---

## Benefits to the Stellar Ecosystem

- **Stablecoin Infrastructure** — USDC ensures gift value is preserved from creation to unlock
- **Soroban Smart Contracts** — Decentralized time-locking logic with no middleman
- **Low-Cost Transactions** — Stellar's near-zero fees mean more money reaches recipients
- **Real-World Utility** — Bridges blockchain to Nigerian bank accounts via Paystack
- **Financial Inclusion** — On/off-ramp experience connecting global stablecoin liquidity to local finance

---

## Mutation Testing

Lumigift uses [Stryker Mutator](https://stryker-mutator.io) to check that the tests
actually catch bugs, not just execute code. Line coverage can be high while assertions
are weak. Stryker injects small code changes (mutants), such as flipping `>` to `>=`
or removing a return, and reruns the Jest suite. A mutant the tests fail to catch is
a "survivor", and it marks a behavior no test pins down.

The **mutation score** is the share of mutants caught: `killed + timeout` divided by
`killed + timeout + survived + no coverage`.

### Threshold and scope

- **Scope:** all non-declaration files in `src/server/services/`.
- **Minimum score:** **70%** across that scope. This is a single aggregate score, not a
  per-file score. The CI job fails below 70%.
- **Why 70%:** it is a regression floor. Services that move money or gift state are
  held to it so test quality cannot drop silently. It is deliberately below the 90%
  "high" band so the gate is not blocked by a few equivalent mutants (changes that
  do not alter behavior).

### CI

The `Mutation Testing` workflow (`.github/workflows/mutation-testing.yml`) runs on PRs
that touch `src/**/*.ts`, `src/**/*.tsx` or `stryker.config.js`, and weekly on Mondays
at 02:00 UTC. It:

1. Runs Stryker and writes reports to `reports/mutation/`.
2. Posts or updates a single PR comment with the score and pass/fail status.
3. Fails the job if the score is below 70%.
4. Uploads `reports/mutation/` as the `mutation-report` artifact (30-day retention).

### Running locally

```bash
# Full run over src/server/services/ (slow, can take well over 10 minutes)
npm run mutation

# Faster iteration on one service
npx stryker run --mutate "src/server/services/gift.service.ts"
```

Open `reports/mutation/mutation.html` in a browser to see each surviving mutant
and the line it changed. Survivors are either fixed with a new test, or
documented in the PR description with a reason (for example, an equivalent mutant).

### Configuration

See `stryker.config.js`. Key settings:

| Option              | Value                                          |
| ------------------- | ---------------------------------------------- |
| `mutate`            | `src/server/services/*.ts` (excluding `*.d.ts`) |
| `thresholds.break`  | `70` — run fails below this score              |
| `thresholds.low`    | `70` — score is highlighted in red below this  |
| `thresholds.high`   | `90` — score is highlighted in green           |
| `coverageAnalysis`  | `perTest` — only tests covering a mutant run   |

---

## Status & Uptime Monitoring

Lumigift's uptime is monitored externally via the `/api/health/ready` endpoint (checked every minute). Incidents are escalated to the on-call engineer within 2 minutes.

- **Public status page:** [https://status.lumigift.app](https://status.lumigift.app)
- **Health endpoint:** `/api/health/ready`

Subscribe on the status page to receive incident notifications.

---

## Documentation

- **Local development setup** — [docs/local-dev-setup.md](docs/local-dev-setup.md), including the [Windows/WSL2 guide](docs/local-dev-setup.md#windows--wsl2-setup)
- **Incident response playbook** — [docs/ops/incident-response.md](docs/ops/incident-response.md)
- **Privacy & data retention** — [docs/privacy-data-retention.md](docs/privacy-data-retention.md), including the [NDPR subject access request (SAR) procedure](docs/privacy-data-retention.md#subject-access-request-sar-process)
- **Architecture decision records** — [docs/adr/README.md](docs/adr/README.md)
- **Gift lifecycle and state machine** — [docs/architecture/gift-lifecycle.md](docs/architecture/gift-lifecycle.md), including the state diagram and edge cases

---

## API Documentation

Auto-generated API reference docs are published to GitHub Pages on every push to `main`:

**📚 [https://joekeyz8.github.io/Lumigift-lumigift/](https://joekeyz8.github.io/Lumigift-lumigift/)**

The docs are generated with [TypeDoc](https://typedoc.org/) from `src/lib`, `src/server`, and `src/hooks` (app routes are excluded). CI fails if any exported symbol lacks a doc comment. To regenerate them locally:

```bash
npm run typedoc
```

## Software Bill of Materials (SBOM)

Every GitHub release publishes SBOMs for the production Docker image as release assets (see [Releases](https://github.com/joekeyz8/Lumigift-lumigift/releases)):

| Asset | Format |
|-------|--------|
| `lumigift-sbom.spdx.json` | SPDX 2.3 JSON |
| `lumigift-sbom.cdx.json` | CycloneDX JSON |
| `*.sigstore.json` | Keyless cosign signature bundle for the SBOM above |

To verify an SBOM was signed by this repository's release workflow:

```bash
cosign verify-blob \
  --bundle lumigift-sbom.spdx.json.sigstore.json \
  --certificate-identity-regexp "https://github.com/joekeyz8/Lumigift-lumigift/.github/workflows/release.yml@.*" \
  --certificate-oidc-issuer "https://token.actions.githubusercontent.com" \
  lumigift-sbom.spdx.json
```

The release pipeline fails if grype finds any CRITICAL vulnerability in the SBOM. To generate SBOMs locally, run `npm run docker:sbom` after building the image.

---

## Contributing

We welcome contributions! Please read the [Contributor Onboarding Guide](CONTRIBUTING.md) before opening a PR — it walks you through setup, architecture, testing, and the first-contribution workflow.

- Bug reports → [Bug Report template](.github/ISSUE_TEMPLATE/bug_report.md)
- Feature requests → [Feature Request template](.github/ISSUE_TEMPLATE/feature_request.md)
- Security issues → **security@lumigift.com** (do not open public issues)
- Windows/WSL2 contributors → see the [WSL2 setup guide](docs/local-dev-setup.md#windows--wsl2-setup)

---

## License

[MIT](LICENSE) © 2024 Lumigift
