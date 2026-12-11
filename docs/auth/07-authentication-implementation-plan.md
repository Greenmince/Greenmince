# Authentication implementation roadmap

This roadmap reflects owner-approved Step 20.7 decisions. Each batch includes relevant tests; no partial authentication endpoints should be exposed. See the [architecture](01-authentication-architecture.md), [API contracts](04-authentication-api-contracts.md), [security](05-authentication-security.md), and [testing strategy](06-authentication-testing-strategy.md).

## Steps 20.2–20.6 — Customer foundation and authentication

Persistence/configuration, validation, crypto/password primitives, sessions, CSRF, refresh rotation, persistent rate limits, customer email registration, password login/recovery/change, Google registration/login, additional email verification, explicit link/unlink and customer logout are implemented. Preserve strict context separation, immutable email, 300-second OTP expiry, absolute session deadlines and tested concurrency invariants.

## Step 20.7 — Administrator authentication and user profiles

Implement exact-email-allowlisted administrator email/password registration and email OTP verification, administrator login, context-specific CSRF/cookies/sessions/refresh/logout, email OTP recovery, current-password change, and customer/admin self-profile APIs. No invitation system, administrator Google login, TOTP/MFA/recovery codes, role hierarchy, permission management or new dependency.

Acceptance: allowlist parsed strictly and checked before pending state/email and again at account activation; server-only admin role assignment; no promotion or duplicate identity; strict browser/context/purpose binding; same OTP/rate/expiry policy; atomic user/session/challenge transitions; exact 24-hour admin absolute lifetime; cross-context rejection; recovery revokes sessions; profile allowlists and mobile verification reset; integration, security and concurrency regression tests.

Production exposure remains blocked pending client-owned Cloudflare Access configuration for both admin frontend and API, signed identity validation, verified-email matching, origin-bypass prevention, HTTPS/exact origins, and tested revocation/isolation behavior. Cloudflare is not configured in this batch.

## Step 20.8 — Hardening and release review

Cross-feature regression, concurrency, failure injection, abuse, privacy and credential leakage tests, followed by independent security review. The reported Step 20.8 baseline is 228 passing tests, 26 passing files and no skipped tests in its database-enabled run. Its reported coverage is below the recommended 90% statements/85% branches/90% functions/90% lines targets; remaining gaps are carried into integration and release verification. This report is historical and must not replace rerunning checks for a candidate commit.

## Step 20.9 — Local verification and GitHub preparation

Use isolated local replica-set infrastructure, synthetic configuration and mocked SMTP/Google adapters for automated tests. Real SMTP and Google configuration, provider calls, live Atlas, browser-provider testing, Cloudflare and production domains are explicitly deferred. These do not block the development pull request if all required local quality checks pass; they remain mandatory before their corresponding integration acceptance or production release. Do not substitute placeholders for real credentials or weaken authentication to enable manual testing.

### Mandatory Backend Integration and External Service Configuration phase

Track each item as pending until verified, and record evidence in the integration/release review:

- **Before authentication integration acceptance:** configure actual SMTP credentials; verify registration/recovery OTP and security notification delivery; configure Google Web application client IDs and exact authorized JavaScript origins; verify Google registration/login, additional email ownership verification, account linking/unlinking, cookies, CSRF, CORS and session behavior in a browser; complete the remaining security-sensitive test gaps; verify administrator access removal and application-session revocation.
- **Before database integration acceptance:** provision an isolated Atlas staging database; verify replica-set transaction support, required indexes, least-privilege database permissions, connectivity, backup and restore, and safe migration procedures. Never use production Atlas for destructive tests.
- **Before production release:** purchase/configure client-owned domains and subdomains; configure HTTPS, exact CORS origins, trusted reverse-proxy behavior and production secrets; configure Cloudflare Access; cryptographically validate Access identity, match it to the verified administrator email, prevent direct-origin bypass, protect administrator API paths, verify customer/admin isolation, and document client-managed Access removal plus Cloudflare/application session revocation.
- **Before each relevant feature's integration acceptance:** configure and verify product image storage, payment gateway sandbox/production, background jobs/queues, real-time communication, notifications, and error monitoring/observability. These are future feature integrations and are not part of this authentication batch.

Cloudflare production architecture remains `greenmince.com` (customer), `admin.greenmince.com` (restricted administrator), and `api.greenmince.com` (API). Cloudflare Access must deny by default and protect both administrator frontend and API. The client owns and manages approved administrator email policies after handover; routine access management must not require developer involvement. `ADMIN_ALLOWED_EMAILS` authorizes registration only and is not a suspension or identity-verification mechanism. MFA remains intentionally deferred.

No production-readiness claim is appropriate until the applicable owner/reviewer approvals and deployment gates pass.

## Dependencies and client-owned setup

No dependency is added for Step 20.7. Nodemailer and google-auth-library already support customer flows. Client ultimately owns domain, Cloudflare, approved email policy, hosting, Atlas, SMTP, Google configuration, administration, credentials and billing. Keep secrets out of source and `.env.example`; use synthetic local test values. Email OTP recovery for administrators is mailbox-dependent and remains a known risk while MFA is deferred.
