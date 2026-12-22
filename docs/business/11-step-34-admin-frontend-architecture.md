# Step 34.1 — Administrator frontend architecture

## Scope

`Greenmince_FrontendAdmin` is an independent React application for administrator authentication, profile maintenance, and the dashboard shell. This batch integrates the 15 completed administrator authentication/profile operations. Operational modules whose APIs or screens are outside this batch are labeled as forthcoming; the dashboard does not fabricate order, sales, or inventory information.

## Runtime and structure

The application uses the repository's Node 22/npm 10 requirements and the established React, Vite, Redux Toolkit/RTK Query, React Router, Tailwind CSS, Zod, Lucide, Vitest, Testing Library, ESLint, and Prettier stack. One Redux store and one RTK Query base API are used. Authentication and profile endpoints are injected as feature endpoints. RTK Query owns server profile state; Redux holds only the minimal administrator session projection.

The app is arranged by responsibility: `src/state` (store, API boundary, session slice, private transient context), `src/features/auth` (auth API and forms/policy), `src/components/common` and `src/components/layout`, `src/pages`, `src/routing`, `src/config`, and `src/styles`. Tests live under `tests/unit`. No customer auth API, Google sign-in, customer password composition rule, or customer session context is reused.

## Authentication boundary

All calls use credentialed browser requests to `/api/v1`, and admin calls use only `/admin/auth` and `/admin/users/me`. CSRF bootstrap explicitly selects `preauth` or `session`; the reset submission stays in preauth context. Cookies remain HttpOnly and are never read by JavaScript. CSRF values and request credentials stay in module memory. Mutations pass an opaque one-use key through RTK Query; a private transient map supplies and deletes the sensitive form payload inside the endpoint query function. Redux actions and query args therefore do not carry passwords, OTPs, recovery identifiers, or email addresses from auth forms.

Registration and recovery challenge IDs also stay in that transient map. Navigation carries only an opaque in-memory flow key, never the raw challenge ID; leaving the verification page clears the key. Reloading an unfinished flow asks the administrator to restart it.

Session restoration checks the administrator profile and coordinates one in-process refresh promise, plus the browser Web Locks API across tabs when available. After a 401, refresh rechecks the admin profile inside the lock, bootstraps admin session CSRF when needed, and invokes only the admin refresh endpoint. Only GET/HEAD requests can be replayed, once, following refresh. Refresh does not set client-side session duration or claim to extend the backend's fixed 24-hour absolute deadline. Failed refresh clears CSRF, session projection, and RTK Query private caches. Logout, all-session logout, password changes, and reset clear private state. Successful reset establishes a fresh preauthentication CSRF context before returning the user to sign-in.

Registration remains subject to the backend's exact normalized email allowlist. Login, recovery, and OTP routes display generic eligibility feedback where the API contract requires it. Rate-limit responses surface the backend `Retry-After` header. The OTP control accepts exactly six ASCII digits, enforces the documented 60-second resend cooldown, and uses backend challenge responses/errors for expiry; the frontend does not invent an OTP lifetime. Admin new passwords require at least 15 Unicode code points and no more than 72 UTF-8 bytes, with no composition rule. Existing-password verification is not subjected to the new-password rule.

Backend authorization remains authoritative. Client-side route protection is only a navigation boundary. Cloudflare Access is not simulated or represented as deployed.

## Dashboard and accessibility

The light interface uses Greenmince forest, ivory, sage, paper, charcoal, and border colors, with Plus Jakarta Sans. Desktop has a persistent sidebar and top navigation. Narrow layouts use a dismissible navigation drawer, with labeled controls, active route indication, keyboard focus outlines, and reduced-motion support. The authenticated landing page contains a truthful welcome state and account link. Unimplemented modules are visibly marked and lead to an explicit coming-soon message.

## Local configuration and manual verification

The approved same-machine development arrangement is:

| Application            | Browser URL             | Process/source                                                  |
| ---------------------- | ----------------------- | --------------------------------------------------------------- |
| Customer frontend      | `http://localhost:5173` | Customer frontend in its existing owner-managed worktree        |
| Administrator frontend | `http://localhost:5174` | `Greenmince_FrontendAdmin`, Vite strict-port development server |
| Shared backend         | `http://localhost:5000` | Backend started from the original Greenmince worktree           |

There is one shared backend process. No second backend process or duplicate backend environment file is needed. The admin Vite configuration binds to loopback and uses strict port 5174; the approved browser origin and CORS entry are `http://localhost:5174`. `VITE_API_BASE_URL` is public frontend configuration and contains only the API origin, with no trailing slash. The frontend `.env.example` contains `http://localhost:5000`; no actual environment file is included in this repository change.

Backend configuration names and accepted formats were confirmed from source:

- `CORS_ORIGINS` is a comma-separated list of exact HTTP(S) origins. Each entry is trimmed and normalized to its origin; paths, credentials, query/fragment, wildcard `*`, and non-HTTP(S) protocols are rejected. The CORS middleware allows only an exact configured Origin. Add `http://localhost:5174` alongside the customer origin `http://localhost:5173` for this local arrangement.
- `ADMIN_ALLOWED_EMAILS` is a comma-separated list of exact email addresses. Entries are trimmed and lowercased; they must be valid, unique addresses and cannot contain `*`. Registration input is normalized before an exact allowlist membership check.
- `AUTH_COOKIE_SECURE` is the supported boolean setting for cookie Secure behavior. Its source default is false; enabled production auth requires it to be true.

The owner reports that all 22 manual checks passed:

1. Administrator registration succeeded.
2. The dashboard was accessible.
3. Logout worked.
4. Login with the correct password worked.
5. Refreshing the page preserved the administrator session.
6. Unauthenticated dashboard access redirected to login.
7. Profile information displayed.
8. Profile editing worked.
9. Password change worked.
10. The new password worked after logout.
11. Forgot-password and recovery OTP worked.
12. Password reset worked.
13. Login after reset worked without a page refresh.
14. Logout from all sessions worked.
15. Both applications worked in the same browser.
16. Customer and administrator accounts remained signed in simultaneously.
17. Administrator logout did not log out the customer.
18. Customer logout did not log out the administrator.
19. Desktop sidebar navigation worked.
20. Mobile navigation drawer worked.
21. Account menu worked.
22. Responsive layout looked correct.

The owner also reported these initial integration observations. Normal Chrome initially showed a CORS response containing the customer origin for an administrator CSRF request. Standalone curl requests showed correct dynamic CORS headers for both configured origins, and an Incognito registration progressed past CSRF bootstrap. Administrator registration then returned `CONFLICT` with “This email address is already registered.” The owner found and manually removed an existing user document associated with the attempted email in the development database; registration succeeded afterward. The later same-browser checks above confirmed customer/administrator session isolation.

The original browser-specific CORS root cause was not conclusively established, and no backend CORS runtime correction was made. Potential orphaned records associated with the manually removed user document have not been independently assessed. That manual database deletion is an incident observation, not an approved account-management workflow. No database connection or record inspection/cleanup was performed for this closeout.

## Source-confirmed identity architecture

Backend source evidence:

- [`User.js`](../../Greenmince_Backend/src/models/User.js) explicitly sets the Mongoose collection to `users`. Customer and administrator accounts share this one identity collection. The `role` field classifies the account as customer/admin; `status` separately represents lifecycle state. The model also has a unique index named `users_email_normalized_unique` on `emailNormalized`, so normalized email uniqueness applies across both roles, not separately per account class. Both email fields are protected as immutable after creation, with additional query-mutation safeguards.
- [`auth.service.js`](../../Greenmince_Backend/src/modules/auth/auth.service.js) checks `ADMIN_ALLOWED_EMAILS` against the normalized input before starting admin registration and again at activation. Both stages call `User.exists({ emailNormalized })`; an existing user of either role produces HTTP 409 `CONFLICT` and “This email address is already registered.”
- [`authConfig.js`](../../Greenmince_Backend/src/config/auth/authConfig.js) parses the comma-separated admin allowlist, trims entries, validates exact addresses, rejects duplicates/wildcards, and lowercases the configured values.
- [`env.js`](../../Greenmince_Backend/src/config/env.js) validates `CORS_ORIGINS` as a comma-separated set of origins; [`cors.js`](../../Greenmince_Backend/src/middleware/cors.js) checks the request Origin against that exact set and enables credentialed CORS.
- [`authConfig.js`](../../Greenmince_Backend/src/config/auth/authConfig.js) reads `AUTH_COOKIE_SECURE`, defaulting to false and rejecting production auth configuration unless it is enabled.

## Recorded automated verification

The local Step 34.1 verification results previously recorded are preserved: 20 administrator tests passed across 6 files; all 10 shared change-scope tests passed; ESLint passed; Prettier passed; dependency verification passed; and the offline high-severity audit reported zero vulnerabilities. The production build passed with synthetic configuration. Git diff whitespace verification passed. All 15 completed administrator authentication/profile operations are integrated. These are local results; no claim is made that the administrator GitHub workflow has passed remotely.

## CI

`.github/workflows/admin-frontend-ci.yml` exposes the stable `Administrator Frontend Quality Checks` gate. Change detection classifies administrator-only, customer-only, backend, shared API contract, workflow, and conservative unknown-root changes. A required administrator check cannot silently skip after a required scope, detection error, failure, or cancellation. Verification runs `npm ci`, `npm ls --depth=0`, lint, Prettier check, Vitest, a build with a synthetic invalid-domain API origin, and a high-severity npm audit. After integration, an owner should mark `Administrator Frontend Quality Checks` as a required status check for the protected main branch alongside existing gates; branch protection is not changed by this batch.

## Deferred work and limitations

Catalog, scheduling/menu, weekly package, special day, combo, capacity, order, fulfillment, kitchen, delivery, payment, and report operations/screens remain deferred. The batch does not configure Cloudflare, production hosting, or GitHub branch protection. The owner has now reported successful local browser verification against the shared backend, while the initial CORS diagnosis and possible orphaned records remain unresolved as described above.
