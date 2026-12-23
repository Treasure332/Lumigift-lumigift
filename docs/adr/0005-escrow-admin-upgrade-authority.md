# ADR 0005: Escrow Admin Storage and Upgrade Authority

**Status:** Accepted  
**Date:** 2026-09-28  
**Issue:** [#81 – Review admin storage and upgrade authority](https://github.com/joekeyz8/Lumigift-lumigift/issues/81)

---

## Context

The Lumigift escrow contract (`contracts/escrow/src/lib.rs`) is deployed once per gift on Stellar's Soroban platform. After deployment the contract must be upgradeable to allow security patches and feature additions without requiring a full redeployment and re-transfer of funds.

Soroban provides `env.deployer().update_current_contract_wasm(new_wasm_hash)` for in-place WASM upgrades. Any caller that can invoke this must be strictly controlled — an unauthorized upgrade could replace the escrow logic with a malicious contract and drain all locked funds.

---

## Decision

### Admin Storage

A dedicated `DataKey::Admin` key is stored in **instance storage** during `initialize`. The admin address is the first argument to `initialize` and is set by the platform backend at deployment time (typically a multisig or operations wallet).

```rust
env.storage().instance().set(&DataKey::Admin, &admin);
```

The admin address:
- Is **immutable** after initialization (no `set_admin` method exists).
- Is **separate** from the gift sender, so gift senders cannot perform upgrades.
- Is **distinct** from the recipient, preventing any claim-side manipulation.

### Upgrade Authority (M-of-N Multi-sig)

> **Amended by issue [#662](https://github.com/joekeyz8/Lumigift-lumigift/issues/662):** a single admin key can no longer upgrade the contract unilaterally. Upgrades now require an M-of-N Stellar multi-sig approval, initially **2-of-3**.

The upgrade authority is a set of N signer addresses with a threshold M. The signer set is stored in **instance storage** under `DataKey::UpgradeSigners` (a `Vec<Address>`) together with `DataKey::UpgradeThreshold` (a `u32`). Both are written during `initialize` by the platform deployer and are immutable afterwards.

The `upgrade(env, new_wasm_hash)` function:
1. Reads the stored signer set and threshold; if either is absent the contract is not initialized and `EscrowError::NotInitialized` is returned rather than panicking.
2. Validates the configuration (`M >= 1`, `M <= N`, `N >= 1`); an invalid configuration returns `EscrowError::InvalidUpgradeConfig`.
3. Requires authorization from at least M distinct signers. Each signer calls `signer.require_auth()`; the Soroban auth framework enforces this at the transaction level, so a transaction carrying fewer than M valid signer authorizations fails before the WASM hash is accepted.
4. Calls `env.deployer().update_current_contract_wasm(new_wasm_hash)` only after the threshold is satisfied.
5. Emits an `upgraded` event with the old contract address and new WASM hash for audit trails.

A single signer key — including the original admin key — is therefore insufficient to upgrade the contract.

### Signer Key Management

- The N signer public keys and the threshold M are **not committed to source**. They are stored in the platform vault (see `docs/ops/key-rotation-log.md`) and injected at deployment time by the deployer.
- Key holders are documented in the vault entry for the escrow deployment, not in this repository.
- Rotating a signer requires a new deployment; the signer set is immutable for the lifetime of an escrow contract.

### Authorization Model

| Role            | Can Initialize | Can Claim | Can Cancel | Can Upgrade |
|-----------------|:--------------:|:---------:|:----------:|:-----------:|
| Upgrade signer  | ❌              | ❌         | ❌          | ✅ (M-of-N)  |
| Admin           | ❌              | ❌         | ❌          | ✅ (M-of-N)  |
| Sender          | ✅ (auth check) | ❌         | ✅          | ❌           |
| Recipient       | ❌              | ✅         | ❌          | ❌           |
| Anyone          | ❌              | ❌         | ❌          | ❌           |

> `initialize` requires `sender.require_auth()` to prevent front-running attacks, not `admin.require_auth()`, because the admin is set by the platform deployer. The admin address is retained for bookkeeping but no longer grants unilateral upgrade rights; it must be one of the M approving signers.

---

## Consequences

### Positive
- Upgrade permissions require M-of-N approval (initially 2-of-3), so no single key can upgrade the contract unilaterally.
- Unauthorized or under-threshold upgrade attempts fail with a Soroban auth error (no funds at risk).
- The `upgraded` event provides an immutable on-chain audit trail.
- Signer set and threshold are stored in durable instance storage — they survive contract upgrades.
- Signer keys live in the vault, not in source, reducing the blast radius of a repository compromise.

### Negative / Risks
- If more than N − M signer keys are lost or compromised the contract cannot be patched (no recovery path).
- The signer set is immutable — if the operations team needs to rotate a signer key they must cancel and recreate the escrow.
- Multi-sig upgrades require coordination between M key holders, increasing upgrade latency.

### Mitigations
- The platform backend uses a Stellar multi-sig account (2-of-3) as the upgrade authority to reduce key-loss risk.
- All production signer key operations are logged in `docs/ops/key-rotation-log.md`; key holders are recorded in the vault.
- The `upgraded` event allows off-chain monitoring systems to alert on unexpected upgrades.
- The upgrade procedure is documented in `docs/contract-release-runbook.md`.

---

## Test Coverage

Upgrade authority is verified by two test modules:

1. **`mod upgrade_tests`** (existing):
   - `test_upgrade_restricted_to_admin` — admin can upgrade
   - `test_non_admin_cannot_upgrade` — arbitrary address is rejected

2. **`mod admin_authority_tests`** (added by this PR):
   - `test_sender_cannot_upgrade` — gift sender is not admin
   - `test_recipient_cannot_upgrade` — recipient is not admin
   - `test_upgrade_not_initialized_returns_error` — upgrade before init fails gracefully
   - `test_upgrade_emits_event` — event is published on successful upgrade

3. **`mod upgrade_multisig_tests`** (added by issue #662):
   - `test_single_signer_cannot_upgrade` — a single signer key is rejected
   - `test_two_of_three_signers_can_upgrade` — M-of-N approval succeeds
   - `test_duplicate_signer_counts_once` — the same signer cannot satisfy the threshold twice
   - `test_invalid_upgrade_config_rejected` — `M > N` or `M == 0` is rejected
   - `test_upgrade_not_initialized_returns_error` — upgrade before init fails gracefully

---

## References

- [Soroban Upgrading Contracts](https://developers.stellar.org/docs/build/smart-contracts/example-contracts/upgradeable-contract)
- [Soroban Authorization Framework](https://developers.stellar.org/docs/build/guides/authorization)
- `docs/ops/contract-migration.md`
