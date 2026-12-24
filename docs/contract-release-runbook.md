# Smart Contract Release & Migration Runbook

> Closes #114

This runbook covers building, auditing, deploying, verifying, and rolling back
the Lumigift escrow contract on Stellar Soroban. Follow it for every testnet
and mainnet release.

---

## Table of Contents

1. [Pre-release checklist](#1-pre-release-checklist)
2. [Build and provenance](#2-build-and-provenance)
3. [Testnet deployment](#3-testnet-deployment)
4. [Mainnet deployment](#4-mainnet-deployment)
5. [Post-deployment verification](#5-post-deployment-verification)
5a. [Smoke test](#5a-smoke-test)
6. [Recording IDs and hashes](#6-recording-ids-and-hashes)
6a. [Publishing and verifying the WASM hash](#6a-publishing-and-verifying-the-wasm-hash)
7. [In-place upgrade (no state migration)](#7-in-place-upgrade-no-state-migration)
7a. [Multi-sig upgrade approval](#7a-multi-sig-upgrade-approval)
8. [Breaking-change migration](#8-breaking-change-migration)
9. [Rollback](#9-rollback)
10. [Network configuration reference](#10-network-configuration-reference)

---

## 1. Pre-release checklist

Complete every item before proceeding to deployment. A second reviewer must
independently verify items marked **[independent review]**.

- [ ] All Rust tests pass: `npm run contract:test`
- [ ] All proptest fuzz tests pass: `cargo test fuzz_` (in `contracts/`)
- [ ] Resource budget benchmarks are within limits: `cargo bench --bench escrow_bench -- --noplot`
- [ ] **[independent review]** Contract source diff reviewed against previous release tag
- [ ] **[independent review]** No known CVEs in Rust dependencies: `cargo audit`
- [ ] WASM build is deterministic (same hash from clean build twice): see §2
- [ ] Testnet deployment record exists in `.contract-ids.json` (required for mainnet gate)
- [ ] `STELLAR_SERVER_SECRET_KEY` is set in the deployment environment (not committed)
- [ ] Deployment log entry planned in `deployments.log`

---

## 2. Build and provenance

Build the WASM artifact:

```bash
npm run contract:build
# Output: contracts/target/wasm32-unknown-unknown/release/lumigift_escrow.wasm
```

Record the SHA-256 hash of the WASM for provenance:

```bash
sha256sum contracts/target/wasm32-unknown-unknown/release/lumigift_escrow.wasm
```

Save the hash in the deployment record (see §6). Two engineers should build
independently from the same commit and confirm their hashes match before
proceeding to mainnet.

The Rust toolchain version is pinned in `rust-toolchain.toml`. Do not upgrade
the toolchain without a separate PR and review.

---

## 3. Testnet deployment

```bash
STELLAR_NETWORK=testnet npm run contract:deploy
```

The deployment script (`scripts/deploy-contract.ts`):

1. Verifies the WASM file exists.
2. Validates `STELLAR_SERVER_SECRET_KEY` format (56-char base32 starting with `S`).
3. Calls `stellar contract deploy` with the testnet RPC endpoint.
4. Verifies the contract is live by calling `get_state` (expects `EscrowError::NotInitialized`).
5. Writes the contract ID to `.contract-ids.json` under the `testnet` key.
6. Appends a timestamped entry to `deployments.log`.
7. Prints the Stellar Explorer URL.

Expected output (truncated):

```
🚀 Deploying escrow contract to testnet…
✅ Contract deployed: C...
🔍 Verifying deployment via get_state…
✅ Contract is live and responding on-chain.
📄 Contract ID written to .contract-ids.json
📋 Deployment logged to deployments.log
🔗 Stellar Explorer: https://stellar.expert/explorer/testnet/contract/C...
```

Set `STELLAR_ESCROW_CONTRACT_ID` to the returned contract ID in your testnet
environment and smoke-test the full gift creation → claim flow.

---

## 4. Mainnet deployment

> **High-risk operation.** Real funds are at stake. Do not proceed unless
> the testnet smoke test has passed and all pre-release checklist items are
> complete.

### 4a. Automated deployment via signed release workflow

Mainnet deployment is automated by `.github/workflows/deploy-contract-mainnet.yml`.
The workflow is the **only supported path** for mainnet deployments; do not run
`scripts/deploy-contract.ts` manually against mainnet.

**Trigger conditions**

- The workflow runs only on tags matching `v*` that are **signed** (verified
  with `git tag --verify` / GitHub's signature verification). Unsigned or
  lightweight tags are rejected before any job starts.
- The tag must point at a commit on the release branch that has passed CI.

**Approval gate (two maintainers)**

The `deploy` job targets the `mainnet-contract-deploy` GitHub Environment, which
is configured with **required reviewers = 2 maintainers**. Both reviewers must
approve the pending deployment in the Actions UI before the job proceeds. A
single approval is not sufficient and the deployment times out if not approved.

**Secrets handling**

- `STELLAR_SERVER_SECRET_KEY` is read from GitHub Secrets (or the vault-backed
  environment secret) and injected only into the deploy step's environment.
- The workflow never echoes, prints, or uploads the secret; `set -x` is
  disabled and the deploy script masks the value. Logs are reviewed to confirm
  no secret material appears.
- The secret is scoped to the `mainnet-contract-deploy` environment so it is
  unavailable to pull requests and other workflows.

**What the workflow does**

1. Checks out the signed tag and verifies the signature.
2. Builds the WASM and records its SHA-256.
3. Runs `npm run contract:deploy -- --confirm-mainnet` with
   `STELLAR_NETWORK=mainnet` (non-interactive; the environment approval replaces
   the interactive `YES` prompt).
4. Writes the deployed contract ID to `.contract-ids.json` and commits it back
   to the release branch with a `[skip ci]` marker.
5. Runs the post-deploy smoke test (`npm run contract:smoke`) automatically and
   fails the workflow if it does not pass.
6. Uploads the deployment record and smoke-test report as workflow artifacts.

**Post-deploy smoke test**

`contract:smoke` runs automatically after the contract ID is committed. A
failing smoke test marks the release as failed and blocks promotion; follow the
rollback procedure in §9 before re-attempting.

### 4b. Manual deployment (break-glass only)

Use this path only if the workflow is unavailable and with explicit sign-off
from two maintainers. Mainnet deployment has three automatic safety gates in
the script:

| Gate                               | What it checks                                |
| ---------------------------------- | --------------------------------------------- |
| `--confirm-mainnet` flag           | Explicit opt-in required                      |
| `.contract-ids.json` testnet entry | Testnet must have been deployed first         |
| Interactive `YES` prompt           | Final human confirmation with summary printed |

```bash
STELLAR_NETWORK=mainnet \
STELLAR_SERVER_SECRET_KEY=<admin-secret> \
npm run contract:deploy -- --confirm-mainnet
```

When prompted, type `YES` (exact) to proceed. Any other input cancels the
deployment.

After deployment:

1. Set `STELLAR_ESCROW_CONTRACT_ID=<new-mainnet-contract-id>` in all
   production environments and GitHub secrets.
2. Redeploy the Next.js application so it picks up the new contract ID.
3. Verify a live gift creation end-to-end (small amount, testnet USDC if
   applicable, or a controlled real transaction).

---

## 5. Post-deployment verification

Verify the contract is live and uninitialized:

```bash
stellar contract invoke \
  --network <testnet|mainnet> \
  --source <STELLAR_SERVER_SECRET_KEY> \
  --id <CONTRACT_ID> \
  -- get_state
```

Expected response: `EscrowError::NotInitialized` (error code 4). This confirms
the contract is live but has not been used yet.

Verify the WASM hash matches what you built:

```bash
stellar contract info \
  --network <testnet|mainnet> \
  --id <CONTRACT_ID>
```

Confirm the `wasm_hash` in the output matches the SHA-256 you recorded in §2.

Then run the automated smoke test (see §5a) to exercise the critical contract
paths end-to-end. A passing smoke test is required before any mainnet
promotion.

---

## 5a. Smoke test

`scripts/smoke-test-contract.ts` exercises the critical contract paths with
minimal amounts (1 USDC) on testnet. Run it after every testnet deployment and
again after any in-place upgrade, before promoting to mainnet.

### Required environment variables

| Variable                     | Value / purpose                                   |
| ---------------------------- | ------------------------------------------------- |
| `STELLAR_NETWORK`            | `testnet` (the smoke test refuses to run on mainnet) |
| `STELLAR_ESCROW_CONTRACT_ID` | Contract ID from `.contract-ids.json`             |
| `STELLAR_SERVER_SECRET_KEY`  | Funded testnet key (56-char base32 starting with `S`) |
| `STELLAR_RPC_URL`            | `https://soroban-testnet.stellar.org`             |

### Command

```bash
STELLAR_NETWORK=testnet \
STELLAR_ESCROW_CONTRACT_ID=<TESTNET_CONTRACT_ID> \
STELLAR_SERVER_SECRET_KEY=<testnet-secret> \
STELLAR_RPC_URL=https://soroban-testnet.stellar.org \
npm run contract:smoke-test
```

### Checks performed

1. **Initialize with 1 USDC** — calls `initialize` with a 1 USDC (10,000,000
   stroops) escrow and confirms the transaction succeeds.
2. **Status is `Locked`** — calls `get_status` and asserts the returned status
   is `Locked`.
3. **Cancel returns funds** — calls `cancel`, then verifies the sender's USDC
   balance is restored (funds returned).

### Expected output

```
🧪 Smoke test against testnet contract C...
✅ initialize: 1 USDC escrow created
✅ get_status: Locked
✅ cancel: funds returned to sender
📄 Report written to smoke-test-report.json
🎉 Smoke test passed
```

### Artifact

A machine-readable `smoke-test-report.json` is written to the repository root
containing the contract ID, network, timestamps, per-check results, and
transaction hashes. Attach it to the release record (§6).

### Failure handling

The script exits with a **non-zero exit code** if any check fails (wrong
status, missing funds, RPC error, or invalid configuration). A non-zero exit
**blocks mainnet promotion** — do not proceed to §4 until the smoke test
passes cleanly.

---

## 6. Recording IDs and hashes

After every deployment, update the deployment record:

**`.contract-ids.json`** (updated automatically by the deploy script):

```json
{
  "testnet": {
    "escrow": "C<TESTNET_CONTRACT_ID>",
    "deployedAt": "2026-09-28T15:00:00.000Z"
  },
  "mainnet": {
    "escrow": "C<MAINNET_CONTRACT_ID>",
    "deployedAt": "2026-09-28T16:00:00.000Z"
  }
}
```

**`deployments.log`** (appended automatically by the deploy script):

```
2026-09-28T16:00:00.000Z	network=mainnet	contract=C<MAINNET_CONTRACT_ID>
```

**Manual provenance record** (add to this table for every mainnet release):

| Date       | Network | Contract ID | WASM SHA-256 | Released by | Reviewed by |
| ---------- | ------- | ----------- | ------------ | ----------- | ----------- |
| 2026-09-28 | testnet | `C...`      | `abc123...`  | `@handle`   | `@handle`   |
| 2026-09-28 | mainnet | `C...`      | `abc123...`  | `@handle`   | `@handle`   |

Keep this table updated in `deployments.log` or a dedicated release note.

---

## 6a. Publishing and verifying the WASM hash

Users and auditors must be able to confirm that the deployed contract binary
matches the audited source. Every release publishes the WASM SHA-256 hash to
two well-known locations.

### Publishing

1. After the deploy script finishes, compute the hash of the deployed binary:

```bash
sha256sum contracts/target/wasm32-unknown-unknown/release/lumigift_escrow.wasm
```

2. Record the hash in `contracts/escrow/DEPLOY_MANIFEST.md` under the entry for
   the release tag and commit:

```markdown
| Release | Commit | Network | Contract ID | WASM SHA-256 |
| ------- | ------ | ------- | ----------- | ------------ |
| v1.4.0  | `abc1234` | mainnet | `C...` | `<64-hex-sha256>` |
```

3. Paste the same hash into the GitHub release notes for the tag, alongside the
   commit SHA and the contract ID.

The post-deploy script (`scripts/deploy-contract.ts`) computes the hash
automatically; the manual steps above are the fallback if a release is cut
outside CI.

### Independent verification

Anyone can verify the deployed binary without trusting the release pipeline:

1. Check out the release tag and rebuild from source:

```bash
git checkout <release-tag>
npm run contract:build
sha256sum contracts/target/wasm32-unknown-unknown/release/lumigift_escrow.wasm
```

2. Confirm the rebuilt hash matches the value in
   `contracts/escrow/DEPLOY_MANIFEST.md` and in the GitHub release notes.
3. Confirm the on-chain hash matches too:

```bash
stellar contract info --network <testnet|mainnet> --id <CONTRACT_ID>
```

All three hashes (rebuilt, manifest, on-chain `wasm_hash`) must be identical.
CI runs the same rebuild-and-compare check on every release PR, so a mismatch
fails the build before the tag is published.

---

## 7. In-place upgrade (no state migration)

Use this path when the contract logic changes but the storage layout is
unchanged. The contract address and all stored escrow state are preserved.

### Step 1 — Build the new WASM

```bash
npm run contract:build
sha256sum contracts/target/wasm32-unknown-unknown/release/lumigift_escrow.wasm
```

### Step 2 — Upload WASM to the network

```bash
stellar contract upload \
  --network <testnet|mainnet> \
  --source <STELLAR_SERVER_SECRET_KEY> \
  --wasm contracts/target/wasm32-unknown-unknown/release/lumigift_escrow.wasm
# Outputs: <NEW_WASM_HASH>
```

Record `<NEW_WASM_HASH>`.

### Step 3 — Call `upgrade` on the existing contract

`upgrade` requires M-of-N multi-sig approval from the upgrade authority
(initially M=2, N=3) — see §7a. A single key cannot upgrade the contract
unilaterally. Collect the required approvals first, then invoke:

```bash
stellar contract invoke \
  --network <testnet|mainnet> \
  --source <STELLAR_SERVER_SECRET_KEY> \
  --id <EXISTING_CONTRACT_ID> \
  -- upgrade \
  --new_wasm_hash <NEW_WASM_HASH>
```

Authorization: only the `admin` address set during `initialize` can call
`upgrade`, and the call is rejected unless the multi-sig threshold is met.
=======

### Step 4 — Verify

```bash
stellar contract info --network <testnet|mainnet> --id <EXISTING_CONTRACT_ID>
# Confirm wasm_hash == <NEW_WASM_HASH>
```

An `upgraded` event is emitted on-chain:

```
topic:  ("upgraded",)
data:   (old_contract_address, new_wasm_hash)
```

---

## 7a. Multi-sig upgrade approval

The upgrade authority is a Stellar multi-sig account configured with M-of-N
signers (initially **M=2, N=3**). No single key can upgrade the contract
unilaterally. The design is documented in
`docs/adr/0005-escrow-admin-upgrade-authority.md`.

### Key holders

Signer public keys are **not stored in source control**. They live in the team
vault (the shared secrets manager) under the `escrow-upgrade-authority` entry,
along with each holder's role and contact. To request an upgrade:

1. Open a PR that bumps the contract and includes the new WASM hash and the
   release notes entry (§6a).
2. Post the proposed `<NEW_WASM_HASH>` and the PR link in the upgrade approval
   channel and ping the key holders listed in the vault entry.
3. At least **M=2** of the **N=3** holders must approve by signing the upgrade
   transaction (or by co-signing the multi-sig account's transaction envelope).
4. Once M approvals are collected, submit the transaction. The contract's
   `upgrade` function validates the multi-sig authorization before accepting
   the new WASM hash; a single-key call is rejected.

### Rotating or replacing a key holder

Key rotation is itself a multi-sig operation: propose the new signer set,
collect M approvals, and update the vault entry in the same change. Never
commit signer keys, seeds, or vault exports to the repository.

### Testing

`contracts/escrow/src/lib.rs` includes tests covering single-key rejection and
M-of-N approval for `upgrade`. Run them with `npm run contract:test` before
every release.

---

## 8. Breaking-change migration

Use this path when a storage layout change requires a new contract address.
This involves deploying a fresh contract and re-initializing active escrows.

> Coordinate with the treasury team before executing — the platform wallet must
> hold sufficient USDC to re-fund all active escrows.

### Step 1 — Snapshot active escrows

```sql
SELECT stellar_contract_id, sender_address, recipient_address,
       amount_stroops, unlock_time
FROM gifts
WHERE claimed = false
  AND stellar_contract_id IS NOT NULL;
```

Export and store this snapshot securely.

### Step 2 — Deploy the new contract

```bash
STELLAR_NETWORK=mainnet npm run contract:deploy -- --confirm-mainnet
# Note the new CONTRACT_ID
```

### Step 3 — Re-initialize active escrows on the new contract

For each row in the snapshot:

1. Call `initialize` on the **new** contract with the original parameters
   (`sender_address`, `recipient_address`, `amount_stroops`, `unlock_time`).
2. Transfer the escrowed USDC from the platform wallet to the new contract.
3. Update `stellar_contract_id` in the database:

```sql
UPDATE gifts
SET stellar_contract_id = '<NEW_CONTRACT_ID>'
WHERE id = '<gift_id>';
```

### Step 4 — Drain the old contract

If the old contract version supports emergency withdrawal, call it to recover
remaining balances. Otherwise, let active escrows run to completion naturally
before decommissioning.

### Step 5 — Update environment variables

```bash
STELLAR_ESCROW_CONTRACT_ID=<NEW_CONTRACT_ID>
```

Update in all environments: `.env.local`, Vercel environment variables, and
GitHub secrets (`STELLAR_ESCROW_CONTRACT_ID`). Redeploy the Next.js application.

---

## 9. Rollback

The `upgrade` function replaces the contract's WASM in-place and is **not
automatically reversible**. Rollback is a manual, two-maintainer operation.

### 9a. When to roll back

Trigger a rollback if any of the following occur after a mainnet release:

1. Locate the previous WASM hash in the provenance record (§6).
2. Confirm the old WASM was uploaded to the network (it must have a valid hash).
3. Collect M-of-N multi-sig approvals as described in §7a, then call `upgrade`
   again with the previous WASM hash:

```bash
stellar contract invoke \
  --network mainnet \
  --source <STELLAR_SERVER_SECRET_KEY> \
  --id <CONTRACT_ID> \
  -- upgrade \
  --new_wasm_hash <PREVIOUS_WASM_HASH>
```

6. **Verify.** Confirm `wasm_hash` now equals `<PREVIOUS_WASM_HASH>` and that
   the `upgraded` event was emitted:

```bash
stellar contract info --network mainnet --id <CONTRACT_ID>
```

7. **Re-run the smoke test** (`npm run contract:smoke`) against mainnet and
   confirm it passes.
8. **Update records.** Append a rollback entry to `deployments.log` and update
   the provenance table (§6) with the rollback date, hash, and approvers.

### 9c. Rollback when no previous WASM hash exists

If the old WASM was never uploaded as a standalone hash, you cannot roll back
in place. Instead, redeploy the previous contract version and follow the
breaking-change migration procedure (§8) to point the application at the
restored contract.

**Always record the current WASM hash before upgrading** so rollback is
possible.

---

## 10. Network configuration reference

| Setting                   | Testnet                                                    | Mainnet                                                |
| ------------------------- | ---------------------------------------------------------- | ------------------------------------------------------ |
| RPC URL                   | `https://soroban-testnet.stellar.org`                      | `https://soroban-rpc.stellar.org`                      |
| Network passphrase        | `Test SDF Network ; September 2015`                        | `Public Global Stellar Network ; September 2015`       |
| Horizon URL               | `https://horizon-testnet.stellar.org`                      | `https://horizon.stellar.org`                          |
| Explorer                  | `https://stellar.expert/explorer/testnet/contract/<id>`    | `https://stellar.expert/explorer/public/contract/<id>` |
| USDC issuer               | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` | (Circle mainnet issuer)                                |
| `STELLAR_NETWORK` env var | `testnet`                                                  | `mainnet`                                              |

The `STELLAR_NETWORK` environment variable controls which network the deploy
script and application target. Always verify this is set correctly before
running any deployment command.
