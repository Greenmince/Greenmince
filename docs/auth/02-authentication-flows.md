# Authentication flows

Owner-approved workflow contract. Customer email/Google authentication, recovery, password management, explicit account linking, sessions and logout are implemented in Steps 20.3–20.6. Step 20.7 implements administrator email/password flows and customer/admin self-profile APIs. This remains subject to verification and is not a production-readiness statement. Canonical challenge purposes and fields are in [database design](03-authentication-database-design.md); HTTP contracts are in [API contracts](04-authentication-api-contracts.md).

## Stable CSRF and context selection

```mermaid
sequenceDiagram
  actor Browser
  participant API
  participant DB
  Browser->>API: GET /auth/csrf?context=preauth
  API->>DB: Find/create 30-minute pre_auth_context
  API-->>Browser: HttpOnly context cookie + deterministic CSRF token, no-store
  Browser->>API: GET /auth/csrf?context=session (after login)
  API->>DB: Validate session + context + csrfVersion
  API-->>Browser: Same session-bound token for every tab
```

Two explicit values: `context=preauth` requires corresponding preauth cookie and reads only `pre_auth_context`; `context=session` requires selected customer/admin context and checks access or refresh cookie to find an active session. Never fall back between customer/admin or preauth/session. Password recovery always selects `preauth`, even if an authenticated cookie also exists. Deterministic token is base64url HMAC-SHA-256 over domain-separated canonical tuple: `preauth|context|contextId` or `session|context|sessionId|csrfVersion`, using dedicated `AUTH_CSRF_SECRET`. Token is not persisted. Repeated bootstrap/page reload returns same valid token; routine refresh leaves `csrfVersion` unchanged. Context/session expiry/revocation invalidates on verification. Increment csrfVersion or revoke context to invalidate early; rotating CSRF secret invalidates all tokens. Session-wide, not per-tab revocation.

## Email registration and OTP

Browser gets preauth context first. Strict input is name/email/mobile/password. Hash password; bind a credential digest to normalized email, display email, name, mobile, password hash, registration ID/revision and context. Create independent 30-minute pending registration; no unique pending-email index, so an attacker cannot reserve another person's email. OTP child purpose `registration_otp` binds exact pending ID/revision/context. Verification requires challenge ID, context cookie, CSRF and OTP. Never replace by email/challenge ID. Multiple browser attempts coexist, bounded by persistent quotas. Resend preserves credentials/revision, invalidates old OTP first, and never changes payload. Issue replacement only if its entire five-minute validity fits before parent expiry; otherwise require fresh registration context. Delivery delay never changes `issuedAt`; SMTP failure never restores old code.

Canonical email OTP purposes are `registration_otp`, `password_reset_otp`, `google_email_verification_otp`, `admin_email_verification_otp`, `admin_password_reset_otp`; non-OTP purposes are `pre_auth_context`, `recovery_parent`, `pending_google_identity`, `google_nonce`, `account_link`, `reset_authorization`, `recent_reauthentication`. No csrf or email-change purpose. OTP is six digits, HMAC-SHA-256 purpose/challenge-bound, five attempts/challenge, exactly 300 seconds from backend issue. `now >= expiresAt` fails. Parent expiry never extends. Five sends/email/hour; ten incorrect/email/hour across purposes; 60-second resend cooldown; Mongo fixed-window counters persist across restarts. Concurrent resend/verify conditional update has one winner. No session until required proof.

Verification transaction consumes exact pending record/challenge under state, context, revision, parent expiry and `expiresAt > now`, inserts unique normalized email and session after concurrency fencing. Unique user index is final defense. One concurrent verification wins. Set cookies only after commit. Failed or unknown commit is resolved using Mongo driver transaction labels and durable state, never by blind credential issuance.

## Login and security-state fence

Login validates normalized email/password and keeps existing-password validation distinct. Use cached dummy bcrypt hash for unknown user. After verification capture credentialVersion/authStateVersion/status. Session transaction conditionally updates same user document with expected versions/status, increments authStateVersion and inserts session/refresh. If reset/change/suspension/method mutation wins first, login CAS fails; reread and reverify latest credentials or fail. If login commits first, security mutation retries/conflicts and revokes new session before commit. Read-only user lookup + session insert is insufficient. authStateVersion fences writes, not existing sessions; credentialVersion/revocation enforce them.

## Google authentication

```mermaid
sequenceDiagram
  actor Browser
  participant Google
  participant API
  participant DB
  Browser->>API: POST /auth/google/challenge
  API-->>Browser: nonce + challenge
  Browser->>Google: Sign in using nonce
  Google-->>Browser: signed ID token
  Browser->>API: POST /auth/google {challengeId,idToken}
  API->>API: Verify signature, iss, aud, exp, nonce, sub, email, email_verified, hd
  API->>DB: Resolve subject/email
  alt authoritative Gmail/trusted Workspace or existing subject
    API-->>Browser: session cookies + CSRF
  else third-party/non-authoritative email
    API->>DB: Save minimal verified identity in 30-minute pending challenge
    API-->>Browser: 202 challenge ID + expiry; no session
    API->>Browser: Automatically email google_email_verification_otp
  end
```

Google Identity verification requires signature, accepted issuer, configured audience, expiration, nonce, stable subject, email, verified flag, name and relevant hosted-domain claim. Gmail/trusted verified Workspace may be authoritative under configured policy; third-party email requires Greenmince OTP. `hd` alone is not proof. Additional OTP is sent automatically; resend is explicit and cannot extend 30-minute parent. Browser submits only challenge ID/token/OTP, never profile claims. Pending identity binds verified subject/email/name, nonce reference and preauth context. Do not store Google tokens. Existing linked subject resolves same user despite changed provider email. A matching password account requires explicit account linking. Subject/email uniqueness conflicts are safe and race-resistant.

## Linking, unlinking and reauthentication

Link requires customer session, five-minute recent operation proof bound to user/session/credentialVersion/`link_google`, fresh Google proof, and matching normalized Greenmince email. Matching alone is insufficient; different email is rejected. Subject already linked elsewhere conflicts. Transaction enforces subject uniqueness and usable-method invariant. Unlink requires `unlink_google` proof and cannot remove final usable method. Link/unlink revoke all sessions and require login.

Password reauth verifies current password; Google reauth verifies currently linked subject with fresh nonce. Both issue single-use five-minute operation-bound authorization. Access JWT alone is not recent proof. Proof is bound to user/session/version/operation and invalidated by expiry, revocation or credentialVersion change. Google-only customer sets password only with fresh linked-Google proof and required email assurance. Password change uses current-password reauth. Credential changes revoke all sessions and require login.

## Password recovery

Forgot request always selects preauth context and returns identical 202 status/body with opaque 30-minute recovery challenge ID for registered/unregistered email. Unknown receives synthetic `recovery_parent` incapable of issuing a grant; eligible active user receives mail. OTP child `password_reset_otp` expires in 300 sec, cannot exceed parent; resend invalidates prior and cannot extend parent. Invalid/expired/exhausted attempts, unknown contexts and provider failures do not disclose account existence; timing and actual email delivery remain side channels.

Valid OTP is atomically consumed into separate reset authorization, expiring at min(15 minutes, parent remaining), bound to user/context/purpose/credentialVersion. Deliver only through scoped HttpOnly cookie. OTP verification creates no session. Synthetic contexts structurally cannot issue grants. Reset transaction consumes grant, changes bcrypt hash, increments credentialVersion/authStateVersion, invalidates recovery challenges and revokes all sessions. No auto-login; notify and return to login. Suspended/deactivated accounts cannot receive usable grants or reactivate through recovery. Google-only recovery requires current verified immutable mailbox and adequate original ownership assurance; lost mailbox has no bypass. Administrator recovery uses the approved email OTP policy and is mailbox-dependent; MFA is deferred and is not implemented.

## Session and refresh lifecycle

Customer absolute session 30 days; admin 24 hours from completed authentication. Access JWT 15 minutes, capped by remaining session. Refresh lifetime equals remaining absolute session time. `authRefreshTokens` is the sole current-token authority; atomic CAS permits one rotation. Known consumed-token reuse revokes that session; unknown token revokes none. No grace/replay storage. Concurrent refresh or lost response may force login. Frontend coordinates one refresh per context across tabs, retries eligible request once and never replays unsafe mutations. Session checks enforce revocation, current role/context and credentialVersion. Logout-current/all revokes transactionally; refresh cannot extend admin deadline.

## Administrator lifecycle and profile (Step 20.7 owner decision)

Admin states: `pending_activation` (email unverified), `active`, `suspended`, `deactivated`. Public registration is restricted to exact normalized email in `ADMIN_ALLOWED_EMAILS`; check before pending state/email and again before activation. Assign admin role server-side only, never promote an existing customer, and use admin context/purpose/browser-bound OTP. There is no invitation system, admin Google login, MFA/TOTP, recovery code, hierarchy or permission management in the initial release. Admin email OTP recovery is explicitly approved but remains vulnerable to mailbox compromise. Profile APIs select context explicitly: customer name/mobile only; admin name only. Reject immutable email/emailNormalized and all role/status/verification/internal security fields; changing mobile clears its prior verification timestamp. Historical orders/payments remain.

Production requires Cloudflare Access deny-by-default rules for `admin.greenmince.com` and admin API requests, signed Access identity validation at origin, match to verified account email, direct-origin bypass prevention, and coordinated app-session revocation when access is removed. The client controls Cloudflare and admin email policies after handover. This deployment work is not implemented in Step 20.7; do not expose admin endpoints to unrestricted internet traffic.

## State and failures

Challenges: `active -> consumed|invalidated|locked|expired`, no revival. Parent deadline immutable; resend replaces OTP child. Sessions: `active -> revoked|expired`. Refresh: `current -> consumed -> successor` or revoked. No transaction spans SMTP/Google calls. Retry `TransientTransactionError`; retry commit for `UnknownTransactionCommitResult` per Mongo driver semantics. If unresolved, inspect durable operation/challenge/token state; never report success or reissue credentials before outcome is known. TTL cleanup never determines logical validity.
