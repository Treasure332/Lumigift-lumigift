# SQL Injection Audit — Issue #87 / Issue #688

**Date:** 2026-04-29 (initial), updated for #688
**Auditor:** Automated scan + manual review
**Status:** ✅ No user-controlled SQL injection found. Dynamic SQL composition fixed (#688). Second-engineer sign-off pending.

## Scope

All files in `src/` and `scripts/` that call a database query method (`query`, `execute`, `queryRaw`, `executeRaw`) on the `pg` pool or a client, plus all `migrations/`.

## Methodology

1. Enumerated every query call site with static search (`query(`, `execute(`).
2. For each call site, checked whether the SQL text is a constant string and whether user-supplied values reach it only through `$n` placeholders.
3. Read every multi-line template literal and every `+` concatenation that feeds a query call.

The 2026-04-29 pass checked only that values were bound with `$n`. It did not check whether the SQL *text* was assembled from variables, so it missed the dynamic WHERE builders listed below. The #688 pass closed that gap.

## Findings (#688 re-audit)

| File | Issue | Risk | Resolution |
| --- | --- | --- | --- |
| `src/server/services/transaction-history.service.ts` | `LIMIT ${limit} OFFSET ${offset}` and `LIMIT ${limit + 1}` spliced into SQL text; status and cursor predicates spliced as fragments | Low (values are clamped numbers and the status is a bound value, but interpolation is one refactor away from injection) | Converted to `$n` placeholders. Optional predicates use `($n::text IS NULL OR col = $n::text)`, so the SQL text is constant. The count query now gets its own two-element params array. |
| `src/server/services/gift.db.ts` — `findGiftsBySenderCursor` | `WHERE ${conditions.join(" AND ")}` built from fragments | Low (fragments are constants) | Converted to a constant query with nullable status and cursor params. |
| `src/server/services/gift.db.ts` — `findGiftsBySenderOffset` | `WHERE ${where}` in count and page queries | Low | Converted to a constant query with a nullable status param. |
| `src/server/services/audit.service.ts` — `queryAuditLogs` | `${whereClause}` built from fragments, with positional params tracked by a counter | Low | Converted to a shared constant `AUDIT_FILTER_CLAUSE` with five nullable params. `buildAuditLogFilters` was removed. |
| `src/server/services/audit.service.ts` — `queryAuditLogsStream` | Same as above, in the export stream | Low | Same as above. |

Every other query call site was already parameterized. Examples: `auth.ts`, `register/route.ts`, `notifications/route.ts`, `privacy.service.ts`, `referral.service.ts`, `invitation.service.ts`, `stellar-submission.service.ts`, `event-indexer.service.ts`, `csp-report/route.ts`, `ttl-keeper.service.ts`. The ttl-keeper query is a constant template with no interpolation.

Constant string concatenation (for example `"SELECT " + COLUMNS` in `occasion.service.ts`) is not user-controlled and is allowed by the rule.

## Static DDL and seed scripts

`scripts/seed-test-db.ts` and `scripts/seed-staging.ts` run `CREATE TABLE` / `CREATE INDEX` and `DELETE ... WHERE id LIKE 'seed-%'` as constant template literals. They contain no interpolated values. Seed values are bound with `$n`.

## Test files

`src/app/api/v1/payments/__tests__/webhook.integration.test.ts` and `src/app/api/v1/cron/__tests__/cron.integration.test.ts` use constant template-literal SQL with `$n` placeholders for any values. They contain no interpolation.

## Preventive Controls

### ESLint rule `lumigift/no-interpolated-sql` (issue #688)

Defined in `eslint-rules/lumigift-sql.mjs` and enabled in `eslint.config.js` as `error`.

It flags a `query`, `queryRaw`, `execute`, or `executeRaw` call whose first argument builds SQL text from a value that is not a constant:

- `query(\`... ${x}\`)` (template with a non-constant expression)
- `query("..." + x)` (concatenation with a non-constant operand)
- `const q = \`... ${x}\`; query(q)` (a `const` whose initializer is dynamic, traced one level through scope analysis)

It allows string literals, constant template strings, `const` identifiers bound to constants, and `$n` placeholders with a params array.

Limitation: SQL passed in as a function parameter is not traced.

This replaces the earlier selector that only inspected the first argument and was defined as `CallExpression[callee.property.name='query'] > TemplateLiteral:first-child`. That selector matched every template literal in the first position, including constant ones, and missed concatenation and variables.

The existing `sql` tagged-template rule is unchanged.

### CI enforcement

The `lint-and-type-check` job in `.github/workflows/ci.yml` runs `npm run lint`. **Open item:** `package.json` pins `next` 16.3.4, and the `lint` script is `next lint`. Next.js 16 removed the `next lint` command, so the CI lint step may not be executing ESLint at all. This was not verified because `node_modules` is not installed in this workspace. Before this gate can be trusted, the lint script must be changed to invoke ESLint directly (for example `eslint .`) and a CI run must show the rule firing on a deliberately bad query.

## Sign-off

- [ ] Re-audit findings reviewed by a second engineer (name, date): ______________________
- [ ] CI run confirms `lumigift/no-interpolated-sql` is active and reports zero violations

## Recommendations

1. Maintain the parameterized query pattern for all future database calls.
2. Keep the `lumigift/no-interpolated-sql` rule in CI with zero violations allowed, and confirm the lint command actually runs ESLint (see CI enforcement above).
3. Use `($n::type IS NULL OR col = $n::type)` for optional filters, not string-built WHERE clauses. With `pg`'s unnamed prepared statements, the planner evaluates these predicates per execution, so the NULL-check branch does not add a runtime cost to index use.
4. Consider adopting a query builder (e.g., Kysely) in the future to make parameterization the only possible path.
