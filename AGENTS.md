# Greenmince Development Guidelines

## Project scope and stack

Greenmince is a fresh-food ordering and delivery platform. The backend is the current scope; do not implement future customer or admin frontend work unless requested. Use Node.js 22, JavaScript ES modules, Express 5, MongoDB/Mongoose, Zod, Vitest, Supertest, ESLint and Prettier. Do not introduce TypeScript or change the stack without approval. Reuse the centralized shared models folder; keep JavaScript source under `Greenmince_Backend/src`.

## Architecture and organization

Use a modular monolith with layer-based folders and feature subfolders. Routes are canonical under `src/routes/`; Zod request schemas are canonical under `src/validations/`. Keep authentication-only files under the corresponding `auth/` subfolder:

```
src/routes/auth/                 src/controllers/auth/
src/modules/auth/                src/validations/auth/
src/models/auth/                 src/middleware/auth/
src/services/auth/               src/utils/auth/
src/config/auth/                 src/constants/auth/
scripts/auth/
tests/unit/auth/                 tests/integration/auth/
tests/security/auth/             tests/concurrency/auth/
tests/fixtures/auth/
```

For other features, apply the same layer-first convention (for example, `routes/orders/`, `controllers/orders/`, `modules/orders/`, `validations/orders/`). Do not create empty folders/files. Signup, login, OTP, Google authentication and recovery request schemas belong only in `src/validations/auth/`, never in controllers or business modules. Shared infrastructure stays in existing shared locations. `User.js` and `AuditLog.js` may remain shared root models because orders, addresses, payments, reporting and multiple features can reference users and audit records; authentication-specific supporting models may live in `src/models/auth/`. Do not move existing files without an approved task.

Layer responsibilities: routes compose middleware; validations parse strict untrusted input; controllers translate HTTP requests and responses; modules/services implement business workflows and rules; repositories are justified only for complex data access; models define constraints/indexes; middleware handles reusable HTTP/security boundaries; services adapt external systems; utils are focused helpers; config validates infrastructure settings; constants name stable values; scripts are operational tasks; workers handle deferred work. Keep controllers lightweight and propagate failures to centralized handling.

Prefer cohesive feature files over one file per function or endpoint. For authentication, group related routes, controller operations, middleware, business operations, email transport and request schemas into focused files under their respective `auth/` layer folders. Consolidate closely related schemas when practical. Reuse existing models and utilities; add a separate module only when it has a clear responsibility. Do not create placeholder files, one-controller-per-endpoint layouts, unnecessary wrappers/classes, or broad refactors.

Use patterns only where useful: controller/service separation, shared middleware, factories for controlled construction, adapters for providers, strategies only for genuinely interchangeable behavior, dependency injection where it improves tests/coupling, events/workers for deferred work, transactions for critical multi-document writes, explicit order/payment state transitions, and idempotency for retries. Avoid premature abstractions and file fragmentation.

## Engineering standards

- Keep JavaScript ES modules and use `async`/`await`. Meaningful `try`/`catch` is for translation, recovery or cleanup; do not swallow errors or add catches that only rethrow. Express 5 async errors flow to centralized middleware.
- Validate inputs at trust boundaries with strict Zod schemas. Reject unexpected fields; never accept client-controlled roles, prices, verification or account status.
- Expected operational failures use `AppError` with HTTP status and stable code. Preserve centralized not-found/error handling and standard response helpers; never expose internals, secrets or production stacks.
- Keep code focused and readable; apply SOLID where useful and favor DRY, KISS, YAGNI, early returns and meaningful comments.
- Preserve backward compatibility where required; avoid magic numbers, premature abstractions and duplicated business rules.
- Await asynchronous work; run independent work concurrently only when order is not required. Use `finally` for cleanup, meaningful catches for translation/recovery, Express 5 native async propagation, and prevent unhandled rejections.
- Translate database/provider errors centrally. Log once at the appropriate boundary; workers use bounded policy-driven retries and surface failures. Do not add repetitive rethrows or swallow exceptions.
- Version APIs under `/api/v1`. Store money as integer paise.
- Reuse `Greenmince_Backend/.env`; never read, print, commit, duplicate or expose its contents. Do not use production services/credentials in development or tests. Keep `.env.example` synthetic and credential-free.
- Obtain explicit approval before adding/removing/upgrading dependencies. Keep CI aligned with lockfile/runtime and quality checks.
- Never commit or push automatically; preserve history/remotes; do not reset, force-push, discard user work or modify unrelated files. Report every file changed.

## Authentication and privacy requirements

Verified Greenmince email addresses are immutable through strict validation, explicit update allowlists, service rules, model-level protection and tests; Mongoose immutability alone is insufficient. Never implement email-change APIs. Google identity must not overwrite stored email. Do not persist customer device IDs/names, user-agent, browser/OS, fingerprints, location or IP history in session records. Session IDs are permitted for rotation, expiry and revocation; limited-retention IP abuse controls must not become device tracking. Separate customer and administrator contexts. Public customer registration cannot create/assign administrators. Redact credentials, OTPs, tokens, passwords and sensitive claims from logs. Single-use authentication credentials require atomic consumption and replay/concurrency tests. Authentication changes require security regression testing, immediate-revocation checks and concurrency coverage. No unresolved critical/high-severity authentication defects may remain before merge; document residual risks.

Before authentication implementation, read the approved specifications in `docs/auth/`. Do not implement recommendations marked pending owner approval; report conflicts between documents and confirmed requirements. Keep auth files in corresponding `auth/` subfolders and all auth request schemas in `src/validations/auth/`. Both `email` and `emailNormalized` are immutable after verification. Every email OTP expires after exactly 300 seconds from backend issuance (`AUTH_OTP_TTL_SECONDS=300`); the backend checks expiry and a normal session is forbidden until required email verification succeeds. Never auto-link Google by matching email alone. Admin sessions have a fixed 24-hour absolute deadline and refresh cannot extend it. `AUTH_ENABLED=false` must make auth routes unavailable, never bypass authorization. Do not expose credentials outside their authorized transfer channel or store access/refresh tokens in persistent frontend storage. Test atomic single-use operations, security regressions and concurrency; ensure Vitest/CI discover those suites and use isolated replica-set MongoDB for transaction tests. Do not expose partial auth endpoints. No unresolved critical/high auth defects before merge; report actual test results.

## Testing and delivery

Add relevant success, invalid-input, failure, authorization, business-rule and race tests for code changes. Do not alter tests to conceal implementation failures. Independent QA checks layer responsibilities, safe errors, authz, resource cleanup, race/idempotency behavior and bounded retries. Use isolated test infrastructure and synthetic configuration; never test destructive operations against live Atlas or production integrations. Test auth adapter seams with fakes/mocks and ensure no unhandled async rejection. Run authorized lint, format, tests and dependency checks; report actual results and failures. Do not run file-mutating commands unless the task authorizes those changes.

CI validates changes; it does not deploy. Require `npm ci`, dependency integrity, lint, formatting, tests and high/critical audit checks without live credentials/services. Keep CI aligned with lockfile/runtime, review results before merge, and configure branch protection after successful CI.

## Workflow and completion report

Inspect repository state and relevant code before changes. Stop if the requested branch/state prerequisites fail. Implement only authorized scope, preserve existing behavior, verify changes and report objective, files changed, dependency changes, checks and real outcomes, blockers, assumptions/decisions and recommended next step. Ask when business rules are unclear. Stop after the requested task.
