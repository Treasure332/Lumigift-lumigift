# ADR-0012: Notification Delivery Strategy — Email (Resend), SMS (Termii), In-App

**Date:** 2026-12-21  
**Status:** Proposed  
**Issue:** [#676 — Write architecture decision record for notification delivery strategy](https://github.com/joekeyz8/Lumigift-lumigift/issues/676)

> **Numbering note:** the issue proposed `0008-notification-delivery.md`, but `0008` is already used by the WebAuthn passkey ADR (`0008-auth-webauthn-passkey.md`). This record takes the next free number, `0012`.

## Context

Lumigift sends three kinds of user-facing notifications:

- **SMS** (`src/lib/sms.ts`, provider Termii): phone-verification OTPs, gift invitations to unregistered recipients, new-device login alerts, gift claimed/funded alerts from the Stellar event indexer, and account-deletion notices. OTP and login-alert delivery is part of account access, so it is security-relevant. See [ADR-0006](0006-sms-termii.md).
- **Email** (`src/lib/email.ts`, provider Resend): gift received, unlock reminder, claim confirmation, account-deletion scheduled, data-export ready, and referral credit. Several of these are transactional or legal-adjacent (NDPR data export, deletion notice).
- **In-app**: there is no in-app notification channel in the codebase today. The only matches are the support widget and support-case routes, which are not notification delivery. `notification-preferences.service.ts` lists a `push` channel, but no push sender exists.

Dispatch is centralised in `src/server/services/notification.service.ts`. It wraps the SMS and email adapters with a dedup check (Redis, 24h TTL), up to 3 attempts with exponential backoff (100ms × 2^n), and returns a `DeliveryResult` instead of throwing. Notifications are sent per channel. There is no cross-channel fallback.

Forces at play:

- The primary user base is in Nigeria, so SMS coverage and local sender-ID support matter more than global reach.
- Gift notifications are not allowed to change gift state. Delivery failure must not corrupt escrow or claim flows.
- Security messages (OTP, new-device alerts) must always be deliverable; users cannot opt out of them (`MANDATORY_CATEGORIES` in `notification-preferences.service.ts`).
- The team is small. Fewer providers and one integration per channel are cheaper to operate.

## Decision

1. **Email via Resend** (`src/lib/email.ts`), sent from a single `FROM` address configured by `RESEND_FROM_EMAIL`.
2. **SMS via Termii** (`src/lib/sms.ts`), as recorded in ADR-0006.
3. **In-app: not implemented.** Any in-app channel is out of scope for this ADR and needs its own decision record when built.
4. **No cross-channel fallback.** A failed SMS does not automatically trigger an email, and vice versa. Each caller receives the `DeliveryResult` and decides what to do. This keeps message content and recipient-data handling predictable. It also means a sender-side failure can leave a user without a message, so callers must treat `status: "failed"` as a real outcome.
5. **Retry policy** (current behaviour, to be kept or tightened):
   - Provider adapter layer: `sms.ts` retries transient SMS failures (network error, 408, 429, 5xx) up to 3 times with 1s / 2s / 4s backoff, and opens an in-memory circuit breaker after 5 consecutive failures within 60s, with a 60s cooldown. `email.ts` has no adapter-level retry.
   - Dispatcher layer: `notification.service.ts` retries up to 3 attempts for any error, with 100ms / 200ms backoff.
   - Failed results are cached under the dedup key so a provider outage does not trigger repeated sends for the same request.

### Known issues with the current retry policy

These are facts from the code, not design choices. They should be fixed or explicitly accepted.

- **Stacked retries.** For SMS sends that go through `sendWithRetry`, one notification can make up to 9 HTTP calls to Termii (3 adapter × 3 dispatcher). Worst-case wait is several seconds plus the circuit breaker's own cooldown.
- **OTP regenerated on outer retry.** `sendOtp` generates and stores a new OTP on every call. A dispatcher retry after a timeout can send a second OTP, store it, and invalidate the first code the user may already have received. Fix: generate and store the OTP once, outside the retried call.
- **Unretried SMS paths.** `sendGiftClaimedAlert`, `sendGiftFundedAlert`, `sendAccountDeletionAlert`, and `sendExpiryGraceReminder` call `termiiClient.post` directly. They get only the dispatcher's retries and do not get the adapter's transient-only logic or the circuit breaker.
- **Circuit breaker is per process.** The breaker state is a module-level variable. With multiple app instances, each instance trips independently.
- **Non-transient errors are retried by the dispatcher.** A 400 from Termii (bad payload or sender ID) is retried three times at the outer layer, although the adapter correctly refuses to retry it.

## Delivery order

Per notification:

1. Dedup lookup in Redis. A hit returns the cached result with no provider call.
2. Dispatch to the channel's adapter (Termii for SMS, Resend for email).
3. On failure, retry per the policy above.
4. On final failure, cache the `failed` result and return it. The caller logs and decides.

No channel is attempted after another channel fails.

## Consequences

### Positive

- One provider per channel keeps credentials, rate limits, and failure modes easy to reason about.
- The dispatcher returns results instead of throwing, so notification failures cannot crash gift or claim flows.
- Dedup prevents duplicate messages when a request is retried upstream.
- Provider adapters are isolated in `src/lib/email.ts` and `src/lib/sms.ts`, so a provider change touches two files plus the dispatcher's import list.

### Negative

- A Resend or Termii outage affects the whole channel with no automatic failover.
- Stacked retries and the OTP regeneration issue above add latency and can confuse users who receive more than one code.
- No in-app channel means users who ignore SMS and email have no other place to find gift news.

### Neutral

- Rationale for choosing Resend over alternatives is not written down elsewhere in the repo. The reasons below are reconstructed from the code and from the criteria in ADR-0006 and should be confirmed by the maintainers.

## Alternatives Considered

### Email

| Option            | Reason Rejected                                                                                                                                                                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SendGrid          | Mature and capable, but Resend's SDK is already integrated and its API is simpler for the transactional templates in use. Switching has no functional benefit unless pricing or deliverability data says otherwise.                                                                         |
| Amazon SES        | Lowest per-message cost at scale, but requires more setup (domain verification, sandbox exit, bounce handling) and the team has no existing integration. Revisit if volume grows enough that cost becomes the constraint.                                                                |
| Postmark / Mailgun | Not evaluated in depth. Both are viable transactional providers; no current requirement favours them over Resend.                                                                                                                                                                      |
| Self-hosted SMTP  | Removes vendor trust but adds deliverability, IP reputation, and SPF/DKIM/DMARC maintenance work (see `docs/ops/email-setup.md`) that a small team should not own.                                                                                                                       |

### SMS

| Option                 | Reason Rejected                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Twilio                 | Mature API, but Nigerian route, sender-ID, and pricing must be confirmed for production traffic. See ADR-0006.                                                                                                                       |
| Termii (selected)      | Already integrated, targets Nigerian routes. Dependency and rate/reliability review remain open (ADR-0006).                                                                                                                          |
| Africa's Talking       | Regional alternative. Not selected because Termii is already integrated; re-evaluate in ADR-0006's migration process if Termii pricing or delivery degrades.                                                                         |
| Vonage                 | Strong international reach, but Nigerian local-route cost and sender-ID requirements need the same verification as Twilio.                                                                                                           |

### Channel strategy

| Option                                    | Reason Rejected                                                                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic SMS → email (or reverse) fallback | Improves reach but doubles the number of messages per event and can leak account-related content to a second channel the user did not opt into. Deferred until there is a measured delivery gap. |
| Single multi-channel provider (e.g. Twilio Notify) | Consolidates vendors, but adds a dependency for little gain at current volume, and it still needs the Nigerian route checks above.                              |

## Future migration path

- **Email provider change:** implement a new adapter with the same exported function signatures as `src/lib/email.ts`. Switch the import in `notification.service.ts`, keep the `provider` string accurate (`"resend"` is hard-coded in `sendNotification`), and run both providers in shadow mode for one billing cycle before cutover.
- **SMS provider change:** follow the criteria and comparison steps in ADR-0006 before changing anything. The adapter boundary in `src/lib/sms.ts` is the only place Termii is called directly, apart from the `sendNotification` provider label.
- **Adding in-app notifications:** a new channel enum value in `NotificationChannel`, a persistence table, and a new ADR covering read state and retention.
- **Fixing the retry policy:** resolve the known issues above before adding any new retry layer. Prefer a single retry owner (the dispatcher) with adapters that do not retry, and move the OTP generation out of the retried function.

## Cross-references

- Email adapter: `src/lib/email.ts`
- SMS adapter: `src/lib/sms.ts`
- Dispatcher: `src/server/services/notification.service.ts`
- Preferences and mandatory categories: `src/server/services/notification-preferences.service.ts`
- SMS provider decision: [ADR-0006](0006-sms-termii.md)
- SPF / DKIM / DMARC setup for sending domain: `docs/ops/email-setup.md`
