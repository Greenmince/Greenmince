# Greenmince authentication architecture

Status: owner-approved architecture reflecting Steps 20.2–20.7; Step 20.8 automated QA is complete with documented coverage and deployment limitations. Customer email/password, Google authentication, recovery, password management, sessions, administrator email/password authentication and self-profile APIs are implemented. Nodemailer and `google-auth-library` are installed and used by the customer flows. This is not a production-readiness statement. See [decision log](08-authentication-decision-log.md), [flows](02-authentication-flows.md), [database design](03-authentication-database-design.md), [API contracts](04-authentication-api-contracts.md), [security](05-authentication-security.md), [testing](06-authentication-testing-strategy.md), and [implementation plan](07-authentication-implementation-plan.md).

## Scope and established requirements

Backend-first JavaScript ES modules on Node.js 22, Express 5, MongoDB/Mongoose and Zod. Customer email/password registration uses full name, email, mobile and password, with email OTP through Nodemailer and no normal session before verified ownership. SMS verification and email links are out of scope. Google customer sign-in uses verified claims and stable `sub`; it does not require password or mobile. Email/password and Google belong to one permanent account. Existing password customers may explicitly link Google after proving account control. A verified Greenmince email never changes, including through Google sign-in or APIs. Google-only users may set a password through verified-email recovery. Customer device tracking is prohibited. Administrator sessions end no later than 24 hours after login; refresh never extends that deadline. Public registration never creates or assigns admins.

## Foundation inspected

The backend uses Express 5, `createApp()` separated from startup/database connection, Zod environment validation, MongoDB/Mongoose, cookie-parser, Helmet, explicit CORS, request IDs, centralized `AppError`/error/not-found handling, `sendSuccess`, Pino logging, a general in-memory API limiter, Vitest/Supertest and CI quality checks. `User.js` and `AuditLog.js` are shared models. Auth-specific models, utilities, strict schemas and customer auth route/controller/middleware/service/email modules now exist. Vitest discovers unit, integration, security and concurrency tests. CI provisions a disposable replica set.

## Layer organization

Feature files use layer-first folders. Auth paths:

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

Routes compose authentication, CSRF and rate-limit middleware; controllers orchestrate HTTP; modules/services implement use cases; strict request Zod schemas live only in validations; models enforce persistence invariants; external mail and Google verification are adapters in services; shared AppError, logging, response, request-ID and database facilities remain shared. Add only files needed by a batch. `User.js` and `AuditLog.js` remain shared model exceptions: domain features need user references, and audit records span security, orders, payments and administration. No file moves are proposed.

## Identity and session model

One user has immutable normalized verified email plus zero or more methods: bcrypt password hash and/or Google subject. A separate verified flag/status exists; method presence is not a single provider enum. Mobile is not unique/proof until separately verified; recommended checkout policy requires Google-registered customers to add a mobile number before checkout. Customer and administrator are distinct authorization contexts/audiences and cookies; admin provisioning is controlled and audited.

Owner-approved configuration: customer absolute session life 30 days; admin 24 hours; access JWT 15 minutes capped by remaining session; pinned HS256 with purpose-specific keys and bounded key IDs; opaque refresh, strict rotation/reuse detection; Mongo session authority; HttpOnly cookies; independent sessions without device tracking; verified-registration auto-login; six-digit OTP/300 seconds, five attempts/challenge, ten failed/email/hour, 60-second cooldown, five sends/email/hour; 30-minute registration/recovery parents; reset authorization 15 minutes; Google nonce and recent reauth five minutes. Admin registration/login is email/password with verified email and exact allowlist. MFA, invitations, hierarchy, permissions hierarchy and Google admin login are excluded.

JWT uses explicitly pinned HS256 and bounded configured key IDs: active `AUTH_JWT_KEY_ID`/`AUTH_JWT_SECRET`, optional previous key ID/secret only during rotation; verify against this allowlist and retire previous after 15 minutes. Tokens include issuer, context-specific audience, `sub`, `jti`, session ID, credentialVersion and timestamps only. Verify current account role/status and session on protected requests. Refresh lifetime is always the remaining absolute session lifetime; no independent TTL can extend it. `authRefreshTokens` alone identifies the current refresh token. `credentialVersion` invalidates stale credentials; separate `authStateVersion` fences session creation against concurrent security changes.

## Browser boundary and external services

CSRF tokens are stable across tabs and repeated bootstrap: derive deterministic base64url HMAC-SHA-256 from dedicated `AUTH_CSRF_SECRET` and a domain-separated tuple `(context, sessionId, csrfVersion)` or `(context, preAuthContextId)`; do not store token. Browser holds token in memory and can bootstrap it again after reload. Routine refresh leaves `csrfVersion` unchanged. Session/preauth state and expiry are checked on every verification; revocation/expiry invalidates token. CSRF secret rotation invalidates outstanding tokens and requires bootstrap. Explicit auth context selection prevents customer/admin fallback. Cookie names/paths and other attributes are specified in API contracts; access cookie covers all `/api/v1` protected features.

Use Nodemailer transport adapter; Gmail SMTP is proposed for development/low volume only. Use Google Identity Services in browser and google-auth-library backend verification with configured client IDs. Verify signature, accepted issuer, configured audience, expiry, nonce, stable `sub`, required `email` and `email_verified`; inspect `hd` only as a Workspace hint, never as a substitute for verifying email/tenant policy. Google-authoritative ownership is limited to Gmail addresses and verified Workspace identities under an explicitly configured trusted domain/claim policy. Google-verified third-party addresses may not be controlled by Google; require Greenmince email OTP before creating the verified account. Do not retain Google tokens. HTTPS, managed secrets, SMTP credentials and Google client configuration are production deployment requirements, not blockers for isolated implementation/tests.

## Configuration proposal

The approved configuration includes `AUTH_JWT_SECRET` (>=32 random bytes), `AUTH_JWT_ISSUER`, `AUTH_CUSTOMER_AUDIENCE`, `AUTH_ADMIN_AUDIENCE`, customer/admin absolute lifetimes, 15-minute access lifetime, JWT key ID and optional paired previous key, `AUTH_OTP_TTL_SECONDS=300`, dedicated OTP/refresh/CSRF/rate-limit keys, cookie security, preauth lifetime, bcrypt cost, and `AUTH_ENABLED` (false by default). Enabled auth also requires `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `AUTH_EMAIL_FROM`. Google remains disabled unless `AUTH_GOOGLE_ENABLED=true`, which requires comma-separated `AUTH_GOOGLE_CLIENT_IDS`; `AUTH_GOOGLE_TRUSTED_WORKSPACE_DOMAINS` is an optional comma-separated allowlist. Gmail is authoritative; a Workspace identity is authoritative only when verified `hd` matches an allowlisted domain. Refresh lifetime is the remaining absolute session lifetime. Cryptographic keys are purpose-specific and configured via secret injection. `.env.example` uses synthetic placeholders only.

The explicit `validateAuthConfiguration()` boundary keeps auth secrets and SMTP settings optional for health/readiness startup while auth is disabled. When enabled it pins HS256, uses distinct canonical base64url keys with at least 32 decoded bytes and rejects key reuse, invalid lifetimes, duplicate audiences, production non-Secure cookies and low deployed bcrypt cost. SMTP configuration is required only when auth is enabled. Routes are mounted only after enabled configuration validation; the flag is a route-availability gate, never an authorization bypass. `.env.example` contains synthetic placeholders only. Nodemailer sends authentication OTPs and security notifications outside database transactions; tests inject an email sender. Google ID tokens are verified with google-auth-library using a bounded provider transport timeout; tests inject the verifier. See [decision log](08-authentication-decision-log.md) and [implementation plan](07-authentication-implementation-plan.md).

## Step 20.7 administrator and deployment decision

The initial release supports administrator email/password registration only for exact normalized addresses in `ADMIN_ALLOWED_EMAILS`, followed by `admin_email_verification_otp`. The backend checks the allowlist before creating pending state or sending mail and rechecks before activation. It does not promote an existing customer or allow a request to set a role. No invitation system, admin hierarchy, Google admin sign-in, MFA/TOTP or recovery codes are included. This means admin accounts remain more exposed to phishing and password/mailbox compromise; administrator email OTP recovery is mailbox-dependent.

`ADMIN_ALLOWED_EMAILS` authorizes registration only. Removing an address blocks new registration and any still-pending registration at its next authorization check, but does not suspend or disable an already active administrator; existing account login remains governed by account status, role, password and verified email. Use the production Cloudflare Access policy and an explicit application session revocation procedure to remove an active administrator's access. Do not treat allowlist removal as account deactivation.

Customer `GET/PATCH /api/v1/users/me` permits safe profile reads and name/mobile updates. Admin `GET/PATCH /api/v1/admin/users/me` permits name only. Email remains immutable; changing customer mobile clears `mobileVerifiedAt`.

Production admin frontend `https://admin.greenmince.com` and API `https://api.greenmince.com` are future deployment examples; customer frontend is `https://greenmince.com`, with optional `www` redirect. Client owns domain, Cloudflare, hosting, Atlas, SMTP, Google settings, approved admin addresses, credentials and billing. Before production exposure Cloudflare Access must deny by default on frontend and API, verify signed identity at origin, match identity email to the account, prevent direct-origin bypass, leave customer APIs unaffected, and coordinate Cloudflare access removal with application-session revocation. This is not implemented/configured here. The local allowlist is not Cloudflare identity proof. Do not expose admin services unrestricted before deployment checks.

## Decisions and constraints

Steps 20.2–20.6 implement persistence and customer email/Google authentication, recovery, password management, sessions and logout. Step 20.7 implements administrator email/password workflows and self-profile endpoints. MFA is deferred by owner decision and is not an activation gate. This is not production approval; administrator frontend/API require Cloudflare Access and origin protection documented here and in the decision log.
