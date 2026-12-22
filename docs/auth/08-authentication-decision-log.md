# Authentication decision log

Status: owner-approved architecture including Step 20.7 policy changes. Customer and administrator authentication and self-profile APIs are implemented. Step 20.8 automated QA has completed with coverage targets and deployment limitations recorded; manual provider, browser and production deployment checks remain. This is not a production-readiness statement. See [architecture](01-authentication-architecture.md), [flows](02-authentication-flows.md), [database](03-authentication-database-design.md), [API](04-authentication-api-contracts.md), [security](05-authentication-security.md), [testing](06-authentication-testing-strategy.md), and [roadmap](07-authentication-implementation-plan.md).

## Confirmed project-owner requirements

- Customer registration uses name, email, Indian mobile and password, then exactly five-minute email OTP verification. No SMS OTP or verification links; no normal session before required verification.
- Customer Google login/registration uses verified identity claims and stable subject. No password/mobile required at Google registration; no automatic account linking by email. Verified `email` and `emailNormalized` are immutable.
- No customer device tracking. Customer and admin contexts, cookies, audiences and authorization remain separate.
- Customer session absolute maximum is 30 days; administrator session is exactly 24 hours from login. Refresh cannot extend either absolute deadline. Access JWT is at most 15 minutes and capped by session expiry.
- Six digit OTP, 300 second validity, five incorrect attempts/challenge, ten failed attempts/email/hour, five OTP send attempts/email/hour, 60 second resend cooldown; pending registration/recovery 30 minutes; reset grant 15 minutes. The per-email OTP-send bucket is charged before account eligibility lookup, so unknown and ineligible recovery requests consume the same allowance without sending mail; the cooldown applies to resend operations.
- Administrator registration and login use email/password plus email verification. Registration is restricted to exact normalized addresses in `ADMIN_ALLOWED_EMAILS`; it is checked before pending state/email and again before activation. The role is assigned only server-side. Existing customer accounts are never promoted, and duplicate email accounts are prohibited.
- Administrator email OTP password recovery is approved for the initial release. Password change requires current password. Credential changes revoke applicable sessions.
- Excluded from initial release: TOTP/authenticator MFA, recovery codes, invitations, administrator hierarchy/permission management, and Google authentication for administrators. MFA is a future enhancement, not an active requirement or activation gate.
- Customer profile allows name/mobile; administrator profile allows name only. Email is immutable; mobile verification is cleared when the mobile changes.
- Production admin frontend is `https://admin.greenmince.com`; customer frontend `https://greenmince.com`; API `https://api.greenmince.com`; optional `www` redirect. These are planned, not configured domains.
- Client will own domain registration, Cloudflare, hosting, Atlas, SMTP, Google configuration, administration, credentials and billing, and must manage allowlisted admin emails without developer intervention after handover.

## Approved technical recommendations

- HS256, pinned algorithm, strong distinct purpose-specific keys, issuer/audience and active/previous key IDs; JWT contains minimal claims. Separate Mongo session authority and strict refresh rotation/reuse behavior.
- Nodemailer and google-auth-library are approved and already used by customer authentication. Step 20.7 adds no dependency.
- MongoDB persistent fixed-window rate counters; no Redis solely for authentication. Transactions and conditional writes use `authStateVersion` fencing; `credentialVersion` invalidates old credentials.
- Exact admin allowlist is an application registration gate only; it is not identity proof or an access perimeter.
- Removing an address from `ADMIN_ALLOWED_EMAILS` prevents new/pending registration at authorization checks but does not suspend an existing administrator or block that account's login. Active access removal requires account suspension/session revocation and, in production, the client-managed Cloudflare Access policy; these are separate actions.
- Production Cloudflare Access must deny by default for administrator frontend and API, validate trusted signed Access identity at origin, match it to verified Greenmince admin email, prevent direct-origin bypass, and leave public customer access unaffected. Revoking Cloudflare access must trigger application-session revocation operationally. No Cloudflare integration is implemented in Step 20.7.
- Administrator email OTP recovery is mailbox-bound and vulnerable to mailbox compromise/phishing; this limitation is accepted for initial release. Cloudflare access is defense in depth and does not replace app authentication.

## Rejected approaches

No unrestricted admin registration; no request-Origin, subdomain, role field or arbitrary header as admin proof; no customer-to-admin promotion; no invitation flow; no administrator Google sign-in; no automatic Google linking; no email-change bypass; no device tracking; no TOTP/MFA or recovery-code implementation in Step 20.7; no claims that frontend-only Cloudflare protection secures API/origin.

## Future enhancements and deployment blockers

- MFA may be reconsidered after owner approval, separate design review and dependency approval. It is not a Step 20.7 blocker.
- Before production administrator exposure: purchase/configure client-owned domain; configure Cloudflare Access deny-by-default policies and client-managed approved-email list; protect both admin frontend and admin API; validate signed identity at origin; block direct-origin bypass; match verified email; configure HTTPS, exact origins and secure cookies; document Cloudflare and application-session revocation; test customer/admin isolation and recovery.
- SMTP account and secrets, Google OAuth client IDs, production origins, hosting and Atlas settings are deployment configuration. No live service was used for this implementation.

## Residual risks

Email OTP recovery depends on mailbox security. Lack of MFA increases phishing and credential-stuffing impact. Cloudflare/application revocation can have propagation delay and needs an operational procedure. CSRF, HTTP-only cookies, rate limits, JWTs and Cloudflare each reduce specific risks but do not make the system completely secure. Independent security review remains required.

## Step 20.9 deferred integration requirements

These requirements are **pending**, not completed by local automated verification, and do not block the development PR when the local quality gate passes. Revisit them at the specified milestone:

- **Authentication integration acceptance:** configure actual SMTP credentials and verify registration/recovery OTP and security notification delivery; configure Google Web application client IDs and exact authorized JavaScript origins; verify Google registration/login, additional email verification, linking/unlinking, cookies, CSRF, CORS and sessions in a browser; complete remaining security-sensitive test gaps; verify administrator access removal and application-session revocation.
- **Database integration acceptance:** configure an isolated Atlas staging database; verify transaction support, indexes, database permissions, connectivity, and safe migration, backup and restore procedures.
- **Relevant feature integration acceptance:** configure and verify product image storage, payment gateway sandbox/production, background jobs/queues, real-time communication, notifications and error monitoring as those features are developed.
- **Production release:** purchase/configure client-owned domains, HTTPS, exact CORS origins, trusted proxy behavior and production secrets; configure Cloudflare Access deny-by-default for administrator frontend and APIs; validate signed identity, match verified identity to administrator email, prevent origin bypass, verify user isolation, and coordinate Cloudflare/application-session revocation. Complete client ownership/handover so approved-email management does not depend on the developer.

Planned hostnames remain `greenmince.com`, `admin.greenmince.com`, and `api.greenmince.com`. Cloudflare is not configured. `ADMIN_ALLOWED_EMAILS` authorizes registration only and does not suspend an active account. MFA remains intentionally deferred.

## Step 33.4.G.2 — customer new-password policy revision

The earlier owner-approved customer rule was at least 15 Unicode code points, at most 72 UTF-8 bytes and no composition requirements. The owner explicitly superseded it for customer new passwords to improve registration and password-change usability. The revised customer rule is at least eight Unicode code points, at most 72 UTF-8 bytes, and at least one Unicode uppercase (`Lu`) letter, lowercase (`Ll`) letter, decimal digit (`Nd`), and punctuation or symbol (`P`/`S`). Whitespace does not count as punctuation/symbol. Passwords remain untrimmed and unnormalized. Unicode characters are allowed.

The admin policy stays at least 15 Unicode code points and at most 72 UTF-8 bytes, with no composition requirements in the existing implementation. Customer and admin validators and hashing-policy selection are separate. Existing login and current-password verification retain the bcrypt byte-bound only and existing hashes are not changed. This revision does not claim that a complex eight-character password is necessarily stronger than a longer passphrase or that it follows current NIST single-factor guidance. Compromised-password screening remains a possible future hardening item, not an implemented control. Bcrypt cost and all other auth controls are unchanged.
