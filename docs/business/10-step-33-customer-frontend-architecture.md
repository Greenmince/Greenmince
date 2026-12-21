# Step 33 — Customer frontend architecture, requirements and design plan

**Status:** Step 33.2 foundation implemented and verified locally. This document records the approved customer application boundary and implementation order; it does not claim provider or production readiness.

## 1. Repository and backend readiness

The planning baseline is PR #13 merged and local `feature/customer-frontend` at `e30f71be6140a7d4f90bbb252be490f3da41687f`. The project root requires Node `22.23.3` (`.nvmrc`). The customer app belongs only in `Greenmince_FrontendCustomer`; administrator work is Step 34. At review time that directory was empty (no app files). Root `.gitignore` excludes dependencies, build output, coverage and secrets, and allows synthetic `.env.example` files.

OpenAPI 3.1 inventories 177 explicit runtime operations: 76 customer/public operations (including health/readiness) and 101 administrator operations. The inventory is not complete endpoint schema documentation; request, response, validation and some concurrency details must be checked against the integration guide and actual route/validation/controller/service sources as each feature is built. Customer catalog, scheduling, cart, account, address, checkout, purchase and cancellation route foundations exist. This does not mean live provider workflows are ready. Checkout is online-only and provider-readiness fail-closed; road-distance serviceability fails closed without its authoritative provider. Google identity has a backend boundary but live browser/provider acceptance is deferred. Business notifications, live email delivery confirmation, production media hosting and deployment/browser verification are deferred. Do not infer successful payment, refund, serviceability or delivery from a UI action.

PR #13 is recorded as merged at `e30f71b`. Remaining backend coverage targets, AUD-26-04, OpenAPI standards validation, the 101 administrator contracts and deferred production integrations remain outstanding. Do not repeat or reinterpret the Step 20–32 backend architecture review as frontend implementation evidence.

## 2. Scope

Build one mobile-first customer React SPA, with public catalog and commerce discovery, customer authentication/account, cart, address, checkout and purchase self-service. The browser is a presentation and workflow coordinator. The backend decides identity, eligibility, dates, ordering windows, capacity, prices, fees, payment state, cancellation and refunds. Do not build admin functions, shared packages, COD, provider substitutes or business policy content in this application.

Initial release should include public discovery and honest account/cart/checkout/purchase states against available APIs. Features whose provider is deferred can have explanatory unavailable/pending UI, but cannot claim success. Legal/policy pages need owner-provided approved content before publication.

## 3. Technology architecture

Use Node 22.23.3, JavaScript ES modules, React 19, Vite, Tailwind CSS 4, Redux Toolkit 2 with RTK Query, React Router, Zod 4, Lucide React, Vitest, React Testing Library, Playwright, ESLint and Prettier. Actual foundation versions and lockfile are recorded below. Dependency versions are point-in-time choices and must be checked for compatibility when updated.

Use feature modules and a small shared UI layer. RTK Query owns remote server state and cache; Redux slices only own durable-in-memory UI/workflow state that is not already represented by a query (for example, cart drawer visibility or a short-lived checkout step). Do not mirror API entities into slices or persist auth/cart/purchase data to browser storage. Use React Router nested layouts, route guards based on initialized in-memory auth state, and route-level lazy loading for heavier authenticated and checkout screens. Zod schemas improve client form feedback but never replace backend validation.

## 4. Routes and navigation

Suggested route map (route guards are described after the table):

| Route                                                    | Page / purpose                                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `/`                                                      | Homepage, delivery-area prompt, category/meal discovery, featured current offers           |
| `/categories` and `/categories/:slug`                    | Category index and product browse/filter                                                   |
| `/products/:slug`                                        | Product details, variants, dietary/availability details                                    |
| `/menus/daily`                                           | Daily meal menu and date/period availability                                               |
| `/weekly-meals` and `/weekly-meals/:packageId`           | Weekly package browse/detail and eligibility/review                                        |
| `/special-days` and `/special-days/:specialDayId`        | Seasonal/special-day browse/detail                                                         |
| `/special-items`                                         | Special item browse, backed by catalog categories/products where configured                |
| `/combo-offers` and `/combo-offers/:comboId`             | Combo browse/detail/availability and selection                                             |
| `/cart`                                                  | Cart review and correction                                                                 |
| `/account/register`, `/account/verify-email`             | Registration and OTP verification                                                          |
| `/account/login`                                         | Email/password and conditional Google entry                                                |
| `/account/forgot-password`, `/account/reset-password`    | Recovery request and reset flow                                                            |
| `/account` and `/account/profile`                        | Account summary/profile                                                                    |
| `/account/security`                                      | Password changes/set and Google link/re-auth controls when supported                       |
| `/account/addresses` and `/account/addresses/:addressId` | Saved address list/edit/default and delivery estimate                                      |
| `/checkout/review`                                       | Fresh cart/address/delivery review and explicit confirmation                               |
| `/checkout/payment`                                      | Online payment continuation/status only when a real provider path exists                   |
| `/checkout/pending`                                      | Pending purchase recovery and authoritative current state                                  |
| `/purchases/confirmation/:orderId`                       | Accepted/pending outcome from backend, never inferred from redirect                        |
| `/purchases`                                             | Cursor-paginated history and active purchases                                              |
| `/purchases/:orderId`                                    | Historical snapshot, payment and fulfillment detail/tracking, cancellation options         |
| `/about`, `/contact`, `/support`                         | Owner-approved company/help content and contact routes                                     |
| `/policies/:policy`                                      | Owner-approved privacy, terms, delivery, cancellation/refund and other applicable policies |
| `*`                                                      | Not-found; application-level error boundary has retry/reload affordance                    |

Public routes: homepage, catalog, menus/offers, about/support and approved policy pages. Authenticated routes: account, addresses, cart, checkout and purchase history/detail. Registration, verification, login, recovery are public but conditional on backend auth configuration. Checkout requires an initialized, valid customer session and backend readiness; a guard redirects to login while preserving only a safe local return path. A session may expire between route render and request: clear private state and require login. Not-found/error pages are always reachable. Google entry/link controls remain hidden or explicitly unavailable unless provider readiness is established. Do not add address auto-completion as if Maps were live.

Primary desktop navigation: wordmark placeholder, category/meal/weekly/special discovery, search affordance only if catalog search contract is supported, delivery-area/serviceability entry, account and cart count. Mobile: compact header with menu, account/cart actions; accessible drawer or bottom navigation for browse, offers, cart and account. Keep route state and focus understandable on navigation. Labels and visual grouping are subject to design approval.

## 5. Experience and visual direction

Use a fresh, local-market direction: clear food photography, warm neutral surfaces, restrained produce-inspired accents, strong contrast, and plain language suitable for Trivandrum customers. This is a direction, not approved brand identity. Do not choose final colours, logos, font, image library, photography or illustration style before owner review.

Homepage order: delivery location/serviceability prompt with honest unknown state; concise value proposition; category shortcuts; daily meal/menu entry; weekly meal packages; special day/item and combo offer sections; currently eligible catalog highlights; delivery/how-it-works explanation based only on approved facts; support/footer links. Avoid fabricated testimonials, ratings, delivery guarantees, prices or scarcity.

Catalog cards show safe product name/image, short description, dietary marker (veg/non-veg/egg/unspecified only when backend says so), selling variant/unit, server price in INR, availability/order window and a clear details/add action. Variant selection is explicit; do not imply one price applies to all variants. Use availability reason and evaluated timestamps from the API. Daily/weekly order windows use backend business dates and `Asia/Kolkata`; display Gregorian `YYYY-MM-DD` as a calendar date without timezone shifting. Breakfast/lunch/dinner and Morning/Noon/Evening are separate concepts. Show ordering closed, weekend unavailable, temporary unavailable, capacity conflict and stale data distinctly. Never make a local clock calculation authoritative.

Weekly packages have their own complete-week eligibility/cutoff and independently configured commercial value. Do not treat them as five daily purchases, allow skips, or invent combined package pricing. Special Days and seasonal merchandising are not assumed to enable arbitrary advance booking; current configured offering and returned eligibility govern. Special Items are catalog merchandising, not a separate invented API. Combo selection is explicit; combo price is independent and component prices are not invented. Product variant and unit are explicit. Availability is advisory and shared capacity can be consumed across slots/offering types; checkout may conflict. Never reserve in the UI or promise an available quantity.

Cart should be reachable from every page, announce count changes accessibly and remain usable at narrow widths. It can contain multiple dates/slots; group lines so the customer can understand each fulfillment while preserving separate daily, weekly-package and combo commercial values. Surface expiry/generation, stale version, changed price, unavailable lines, commercial acknowledgement and reschedule previews as explicit review steps. Never silently remove or transform a line.

Checkout progression: confirm cart/version and commercial changes; select an explicit owned saved address; request fresh delivery estimate; show unknown/unavailable as such; obtain required acknowledgment; request fresh checkout review; show authoritative totals and limitations; require explicit confirmation; submit once with stable idempotency identity; distinguish pending payment, accepted purchase and verified payment. Only show payment controls when a real provider path is available. Purchase detail separates purchase/payment state from each fulfillment status and preserves historical snapshots. Cancellation always previews backend terms and then requires a separate explicit confirmation.

Use skeletons only where layout stability helps. Every page needs loading, empty, error, retry, unavailable and stale/conflict states appropriate to its operation. Do not retry a failed mutation invisibly. Forms associate labels, descriptions and field errors, preserve safe inputs on correctable failures, and announce submission/result. Dialogs trap/restore focus, support Escape when safe, name the action and state its consequence. Provide a non-dialog alternative for high-impact confirmation where practical.

Responsive breakpoints should follow content and touch needs, not a fixed device list. Use consistent spacing tokens on a 4px/8px rhythm and a small typography scale with clear page/section/body/metadata hierarchy; exact values require visual review. Define semantic design tokens for surface, text, border, focus, status and spacing, then map them to Tailwind utilities. Images should use content-appropriate fixed ratios (catalog cards 4:3; hero/editorial ratios chosen per content), dimensions to avoid layout shifts, responsive sources where hosted assets support them, lazy loading below the fold, and descriptive alt text or empty alt for decorative images. Use a neutral branded fallback; never broken-image icons or unrelated stock food.

## 6. Customer API operation map

The following map is based on the 177-operation OpenAPI inventory. Counts sum to 76 including health/readiness. It groups every customer/public operation by tag/feature; endpoint schemas remain incomplete, so implementers must verify exact bodies, response fields, status codes and headers in the guide and backend source. The operation IDs below provide an auditable inventory without duplicating the full specification.

| Group (count)                        | Operations and frontend role                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public platform (2)                  | `getApiV1Health`, `getApiV1Ready`: operational diagnostics only; not homepage content or proof of provider readiness. Usually not needed in customer UI.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Catalog (3)                          | `getApiV1CatalogCategories`, `getApiV1CatalogProducts`, `getApiV1CatalogProductsSlug`: homepage/category/product browse and detail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Scheduling (3)                       | `getApiV1SchedulingStatus`, `getApiV1SchedulingMenu`, `getApiV1SchedulingAvailabilityProductIdVariantId`: current window/menu and variant availability. Refresh on focus/boundary; advisory only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Weekly packages (3)                  | `getApiV1WeeklyPackages`, `getApiV1WeeklyPackagesPackageId`, `postApiV1WeeklyPackagesPackageIdEligibility`: browse, detail and pre-add eligibility.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Special days (2)                     | `getApiV1SpecialDays`, `getApiV1SpecialDaysSpecialDayId`: seasonal offer browse/detail.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Combo offers (3)                     | `getApiV1ComboOffers`, `getApiV1ComboOffersComboId`, `getApiV1ComboOffersComboIdAvailability`: browse/detail/current availability.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Customer authentication/session (24) | `getApiV1AuthCsrf`; `postApiV1AuthRegister`, `postApiV1AuthRegisterResend`, `postApiV1AuthRegisterVerify`, `postApiV1AuthLogin`; `postApiV1AuthPasswordForgot`, `postApiV1AuthPasswordResetResend`, `postApiV1AuthPasswordResetVerify`, `postApiV1AuthPasswordReset`; `postApiV1AuthGoogleChallenge`, `postApiV1AuthGoogle`, `postApiV1AuthGoogleEmailVerify`, `postApiV1AuthGoogleEmailResend`; `postApiV1AuthGoogleReauthChallenge`, `postApiV1AuthGoogleReauthVerify`, `postApiV1AuthGoogleLinkChallenge`, `postApiV1AuthGoogleLink`, `postApiV1AuthGoogleLinkReauthPassword`, `deleteApiV1AuthGoogleLink`; `putApiV1AuthPassword`, `putApiV1AuthPasswordSet`; `postApiV1AuthRefresh`, `postApiV1AuthLogout`, `postApiV1AuthLogoutAll`. Registration/login/recovery/security UI plus session infrastructure; Google operations conditional on provider readiness. |
| Customer account (2)                 | `getApiV1UsersMe`, `patchApiV1UsersMe`: private account summary/profile. Email remains immutable after verification.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Addresses/delivery (7)               | `getApiV1UsersMeAddresses`, `postApiV1UsersMeAddresses`, `getApiV1UsersMeAddressesAddressId`, `patchApiV1UsersMeAddressesAddressId`, `deleteApiV1UsersMeAddressesAddressId`, `putApiV1UsersMeAddressesAddressIdDefault`, `postApiV1UsersMeAddressesAddressIdDeliveryEstimate`: account address CRUD/default and serviceability estimate; provider-dependent estimate fails closed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Cart (19)                            | `getApiV1UsersMeCart`, `deleteApiV1UsersMeCart`, `postApiV1UsersMeCartActivity`, `postApiV1UsersMeCartDaily`, `postApiV1UsersMeCartWeeklyReview`, `postApiV1UsersMeCartWeekly`, `postApiV1UsersMeCartCombosReview`, `postApiV1UsersMeCartCombos`, `patchApiV1UsersMeCartLinesLineId`, `deleteApiV1UsersMeCartLinesLineId`, `postApiV1UsersMeCartCommercialReview`, `postApiV1UsersMeCartCommercialAcknowledgments`, `postApiV1UsersMeCartReschedulePreview`, `postApiV1UsersMeCartReschedule`, `putApiV1UsersMeCartAddress`, `deleteApiV1UsersMeCartAddress`, `postApiV1UsersMeCartDeliveryEstimate`, `postApiV1UsersMeCartDeliveryAcknowledgment`, `postApiV1UsersMeCartReadiness`: cart reads/mutations, reviews, acknowledgements, address/delivery coordination and recovery. Mutations are versioned/idempotent only as their individual contracts specify.     |
| Checkout and purchases (6)           | `postApiV1UsersMeCheckoutReview`, `postApiV1UsersMePurchases`, `getApiV1UsersMePurchases`, `getApiV1UsersMePurchasesActive`, `getApiV1UsersMePurchasesByNumberOrderNumber`, `getApiV1UsersMePurchasesOrderId`: fresh review, submit, pending/active recovery, cursor history, owned lookup/detail. Submission/payment provider-dependent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Cancellation (2)                     | `postApiV1UsersMePurchasesOrderIdCancellationsPreview`, `postApiV1UsersMePurchasesOrderIdCancellations`: preview then explicit confirmation, never infer refund completion.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

These groups total 76: 2+3+3+3+2+3+24+2+7+19+6+2. Direct customer page operations are catalog, scheduling, offer, profile, address, cart, purchase and cancellation groups. Auth/session operations support the boundary rather than page content; refresh and logout-all coordinate session state. Health/readiness are operational. Google, delivery estimates and purchase submission/payment are conditional on the documented provider/configuration boundary. The endpoint inventory does not claim every operation is usable under every auth/provider configuration.

## 7. API, authentication and state architecture

Configure one validated `VITE_API_BASE_URL` per build (local default from guide is `http://localhost:5000`; production origin is deployment-owned). Public `VITE_*` values are public and contain no secrets. Use RTK Query `fetchBaseQuery` with `credentials: 'include'`, JSON defaults, exact `Origin` supplied by the browser, and `X-CSRF-Token` on mutations. Do not set an Origin header in browser code; browsers control it. Bootstrap by obtaining pre-auth CSRF for public auth actions; for session initialization obtain session-context CSRF and call `/users/me`. Represent `unknown/loading`, `authenticated` and `anonymous` explicitly. No private request is assumed authorized from stale UI state.

Keep the CSRF token only in memory. Cookie tokens are HttpOnly and never enter JS, Redux persistence, local/session storage, URLs, logs or analytics. A session-context CSRF token can be reacquired after login; mutations use current CSRF and exact Origin. Use a shared single-flight refresh coordinator for concurrent 401/expired-access responses. A failed safe read may retry once after successful refresh. Never automatically replay mutations; only a separately reviewed operation with an explicit idempotency contract may use the same retained key. Refresh failure/revocation/context error clears customer auth and all private RTK Query state, then routes to login. Logout clears private cache even if the request outcome is uncertain; logout-all revokes server sessions. Customer and administrator app/session state are separate.

Success/error envelope parsing follows the integration guide (`success`, `message`, optional `data`/`pagination`; errors include stable `code`, optional `requestId`; 204 has no body). Preserve request IDs for safe user support display/diagnostics. Never render raw errors/stacks or backend content as HTML. Map known validation/business errors to field/form feedback; unknown errors get a generic safe message and request ID. Cancellation signals propagate through query requests. RTK Query handles stale response/cache behavior; do not manually write older responses over newer versioned data. Private account/cart/purchase data is no-store from a frontend perspective: no persistence, service-worker caching or shared cache. Invalidate only affected feature tags after successful mutations; conflicts trigger a fresh read and customer review, not optimistic acceptance.

Follow each endpoint's actual headers: cart ETag/`If-Match`, supported idempotency, version-bound mutations and exposed CORS headers. Generate a fresh high-entropy idempotency key for a new logical mutation/purchase, retain it only in memory through uncertain acknowledgement/recovery, and reuse it only for that same operation. Do not reuse across a changed payload or new purchase. Opaque cursor pagination is tied to exact filters; reset cursors on filter changes. No page-number assumptions. Business dates are date-only; instants are ISO UTC. Money remains integer paise in state and API calls, formatted as INR only at presentation. Never calculate authoritative totals, fees, refunds or net received in the browser.

Use modest cache lifetimes/refetch-on-focus for public catalog and scheduling; refresh status near backend-provided ordering boundaries and before consequential actions. Avoid polling without a user need; active pending purchase recovery may use bounded user-visible refresh. Stale data is labeled. Request cancellation, route changes and query keys prevent old results from appearing as current selections.

## 8. Business workflow invariants

- Ordinary food ordering is next-day. Server uses `Asia/Kolkata` business dates and authoritative regular/meal windows. Breakfast closes at its earlier boundary; lunch/dinner have their own period and delivery slots. Weekend meal service is unavailable by default unless the server returns an applicable administrator exception; exceptions do not override cutoffs.
- Weekly packages have their own complete-week eligibility/cutoff and independently configured commercial value. Do not treat them as five daily purchases, allow skips, or invent combined package pricing.
- Special Days and seasonal merchandising are not assumed to enable arbitrary advance booking; current configured offering and returned eligibility govern. Special Items are catalog merchandising, not a separate invented API. Combo selection is explicit; combo price is independent and component prices are not invented.
- Product variant and unit are explicit. Availability is advisory and shared capacity can be consumed across slots/offering types; checkout may conflict. Never reserve in the UI or promise an available quantity.
- One cart can contain distinct delivery dates/slots and daily, weekly and combo commercial lines. Respect cart expiry and generation. A stale ETag/version causes refresh and explicit reconciliation. Commercial changes require review and acknowledgement; rescheduling uses preview then confirmation.
- Saved address maximum is five. Use an explicitly selected owned address for checkout; delivery quotes expire and can be unknown. Never substitute a default after the customer explicitly clears selection. Road distance is provider-derived, not straight-line.
- Fresh checkout review is not a reservation. Require explicit purchase confirmation and idempotency. Online payment only; pending reservation recovery is separate from payment capture. Never show a successful payment based only on redirect/UI. No COD.
- Purchase, payment and fulfillment statuses are distinct. History/detail use immutable purchase snapshots, never current catalog values. Cursor history remains opaque. Cancellation requires preview and confirmation; ordinary/exceptional boundaries come from API. Weekly package date-splitting is not offered. Refund obligation, executed refund, unknown outcome and confirmed zero are distinct; null/unknown is never rendered as zero.

## 9. Deferred integrations

Razorpay requests/webhooks/capture and actual refund execution are deferred. Keep payment entry unavailable or pending until an approved real adapter and browser flow exist; test doubles are isolated and cannot simulate production success. Statutory invoice/billing contracts are outstanding; do not invent invoice/legal claims. Google Maps/road-distance is absent and customer estimates fail closed; no fake success or straight-line fallback. Google sign-in UI is conditional; backend identity boundary does not prove live provider/browser readiness or authorize auto-link by email. Email transport/templates exist for auth but live email delivery and durable business notifications are not proven. Cloudinary and production media hosting are absent; use approved asset references/fallbacks only. No real-time push transport exists; use bounded REST refetch. Browser cross-origin, production CORS/proxy/cookie and deployment verification remains outstanding. Do not connect external providers in frontend foundation.

## 10. Security, accessibility, SEO and performance

Treat all API/catalog/user text as untrusted text. Avoid unsafe HTML, unsafe URL schemes and arbitrary remote image URLs; enforce image source policy in the rendering component. Do not log credentials, OTPs, tokens, personal addresses, payment data or private API payloads. Keep analytics/error reporting out until privacy and vendor decisions exist; safe diagnostics may include request ID, route class and error code. No secrets in Vite variables. CSRF, exact-origin credentialed CORS and cookie behavior must be verified in controlled browser/staging work. Clear private caches at logout, expiry, revocation and account switch.

Target WCAG 2.2 AA: semantic landmarks/headings, keyboard-complete controls, visible focus, focus restoration and route announcements, labeled inputs and inline errors, live status announcements, non-colour-only dietary/order states, contrast, reduced-motion preference, touch targets, zoom/reflow and accessible tables/dialogs. Never communicate availability only with colour. Use `prefers-reduced-motion` and avoid essential animation.

Lazy-load route chunks where it reduces initial payload; do not add a state/persistence framework. Use responsive images, intrinsic dimensions, below-fold lazy loading and avoid oversized hero assets. Prevent duplicate requests with RTK Query query identity and correct cache tags; do not over-cache changing availability/private responses. Public category/product pages can set route title, description, canonical URL and social metadata. A Vite SPA has limited crawler rendering and share-preview reliability; begin with metadata and semantic HTML. Add SSR/prerender infrastructure only if owner-approved search/discovery requirements justify added operational complexity. Measure real bundle, interaction and accessibility outcomes during implementation; do not claim performance scores in this plan.

## 11. Proposed directory structure

```text
Greenmince_FrontendCustomer/
  index.html
  public/                         # approved static icons/manifest only
  src/
    app/                          # bootstrap, router, providers, error boundary
    app/store.js                  # configureStore and reducer/middleware wiring
    api/                          # base query, CSRF/session refresh coordination, tags
    features/
      auth/                       # auth screens, forms, schemas, session slice/hooks
      catalog/                    # category/product queries, browse/detail UI
      scheduling/                 # menus, ordering-window display
      offers/                     # weekly, special-day and combo experiences
      cart/                       # cart query/mutations and review UI
      account/                    # profile/security
      addresses/                  # saved addresses and estimate UI
      checkout/                   # review, confirmation and pending recovery
      purchases/                  # history, detail, fulfillment and cancellation
    pages/                        # route-level page composition, not business logic
    layouts/                      # public, account and checkout shells
    components/ui/                # small accessible primitives used across features
    assets/                       # approved local assets only
    styles/                       # Tailwind entry and semantic token definitions
    lib/                          # date-only, INR formatting, safe route helpers
    test/                         # setup and shared test utilities
  .env.example                    # synthetic public API URL only
  eslint.config.js
  prettier.config.js
  vite.config.js
  playwright.config.js
  package.json
  package-lock.json
```

Create directories as real features arrive, not as empty placeholders. Keep RTK Query API definitions near feature ownership or a small shared API module; do not add generic repositories. Tests should live near feature code or in the test tree according to the foundation convention, and Playwright specs should cover supported user workflows without live services.

## 12. Testing and CI strategy

Vitest + React Testing Library cover accessible component behavior, routing/guards, validation, loading/error/empty states, cache invalidation, CSRF/session coordination, refresh single-flight, logout cache clearing, safe retries and stale-version recovery. Mock HTTP at the network boundary with synthetic fixtures; never encode fake success for live payment/serviceability. Playwright uses a controlled local frontend plus contract-shaped mock API for isolated UI flows, with separate controlled staging checks for real cookie/CORS/provider behavior. Add scenarios for keyboard and narrow viewport behavior. Avoid running backend suites as frontend validation.

CI should use Node 22.23.3 and lockfile-based `npm ci`; run ESLint, Prettier check, Vitest, production build, and Playwright browser suite according to available isolated browser setup. Keep provider credentials absent. Later establish coverage thresholds based on approved frontend policy rather than fabricating numbers now. Dependency changes require owner approval under repository rules. Do not treat mock-browser evidence as production integration verification.

## 13. Implementation roadmap and acceptance

| Batch                                                    | Scope, dependencies and acceptance                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **33.2 Foundation + API infrastructure**                 | Create Vite/React app and approved dependencies; env validation, build/lint/format/test config, router shell, Redux/RTK Query, envelope parsing, credential/CSRF/session bootstrap, single-flight refresh, safe error mapping and private cache clearing. Acceptance: clean install/build/checks; mocked tests prove cookie credentials, CSRF, refresh coordination and safe failure; no token persistence or admin routes. |
| **33.3 Design system + layouts**                         | Approved token direction, accessible primitives, responsive public/account/checkout shells, navigation and error/not-found pages. Acceptance: keyboard/focus/reflow/reduced-motion/contrast checks and approved visual direction. Can follow 33.2 before feature screens.                                                                                                                                                   |
| **33.4 Auth + customer accounts**                        | Registration/OTP, login, recovery, profile/security and conditional Google controls. Depends on 33.2 and approved auth specs. Acceptance: backend contract-aligned forms, verified-email immutability, expiry/revocation handling, no persistent token/session data, provider honest state.                                                                                                                                 |
| **33.5 Catalog + homepage**                              | Public homepage, categories, products, variants, dietary/availability and menu discovery. Depends on 33.2/33.3 and current source contract review. Acceptance: real API data only, responsive cards, date/window states and accessible empty/error handling.                                                                                                                                                                |
| **33.6 Menus + packages + offers**                       | Daily menus, weekly eligibility, special days/items and combos with current offer data. Depends on catalog and scheduling; keep independent commercial values. Acceptance: server eligibility is shown as authoritative, no fabricated future booking or prices.                                                                                                                                                            |
| **33.7 Cart**                                            | Cart initialization, daily/weekly/combo add/review, versions, commercial acknowledgement, expiry/generation and reschedule preview. Depends on auth and discovery. Acceptance: stale conflicts recover by reread/reconfirmation; mixed slots and line types preserved; no silent mutation/retry.                                                                                                                            |
| **33.8 Addresses + delivery**                            | Five-address account management, explicit selection, estimates and expiry/unavailable states. Depends on account/cart. Acceptance: ownership enforced by API, unknown is not zero, no Maps substitute.                                                                                                                                                                                                                      |
| **33.9 Checkout + payment interface**                    | Fresh review, explicit confirm, idempotent submission, pending recovery; provider controls only when approved/live. Depends on 33.7/33.8 and provider readiness. Acceptance: no duplicate purchase on retry, review is not described as reservation, online-only status and unknown payment remain honest.                                                                                                                  |
| **33.10 Purchases + tracking + cancellation**            | Cursor history, active/detail historical snapshots, fulfillment status and preview/confirm cancellation. Depends on checkout API contract. Acceptance: purchase/payment/fulfillment separate, immutable snapshots, refund unknown distinct from zero, no unverified refund claim.                                                                                                                                           |
| **33.11 Security + accessibility + performance closure** | Cross-feature privacy/cache audit, WCAG 2.2 AA review, bundle/request/image review and staging browser verification plan/evidence. Runs alongside earlier work; close genuine issues before merge. Acceptance: documented results and deferred-provider limitations, without claiming unavailable integration success.                                                                                                      |
| **33.12 Regression + merge readiness**                   | One integrated frontend regression/build/CI and documentation/status review; resolve defects, summarize actual outcomes, then owner-controlled merge. Acceptance: green configured checks, no secrets/provider dependence, all scoped routes and degraded states covered, no automatic commit/push/merge.                                                                                                                   |

Stages 33.2–33.3 can be one foundation/design batch; 33.5–33.6 can be one discovery batch; 33.7–33.8 can be one cart/address batch where dependencies are clear. Keep checkout and purchase semantics testable. 33.11 is cross-cutting and should not postpone accessibility/security work until the end.

## 14. Owner decisions and unresolved requirements

Before user-visible design implementation, approve (1) brand palette/logo/font/photography and overall visual direction; (2) navigation labels and initial release priorities; (3) which approved support/contact and policy content is supplied and by whom; (4) whether public catalog SEO requires prerender/SSR beyond SPA metadata; and (5) whether Google sign-in is included in initial release or shown unavailable until controlled readiness. Before 33.9, confirm owner/provider readiness and browser journey for Razorpay; do not implement a fake path while undecided. Statutory billing/invoice requirements, actual refund provider/operations, road-distance provider and production media hosting need their own approved contracts and controlled verification. Business notification content/thresholds remain backend/product decisions. Exact API shapes should be resolved from backend route schemas when each feature begins because OpenAPI coverage is inventory-level. No open-ended legal, delivery, refund, statutory or company claims may be authored by frontend developers.

The architecture proposal is conditional on the listed backend contracts and provider readiness; it is not a promise of launch capability. Step 33.2 implementation is recorded below.

## 15. Step 33.2 implementation record

### Approved design decisions

- Direction: hybrid premium natural fresh-food identity and modern e-commerce shopping experience; mobile-first, light mode and WCAG 2.2 AA target.
- Use the existing Greenmince logo and colours. Existing logo assets and exact colour values were not supplied; the foundation uses clearly provisional neutral tokens. The logo/colours, typography and customer-facing design remain Step 33.3 work.
- English initially, with structure suitable for future Malayalam localization. No reference sites were specified.
- Product photography will be AI-generated in a separate visual-design/catalog batch. No imagery was generated or downloaded in Step 33.2.

### Installed dependency versions

Versions are those recorded in `Greenmince_FrontendCustomer/package-lock.json` on this batch:

| Package                       | Version | Package                     | Version |
| ----------------------------- | ------: | --------------------------- | ------: |
| React / React DOM             |  19.3.1 | Vite                        |   8.4.4 |
| `@vitejs/plugin-react`        |   6.3.1 | Tailwind CSS / Vite plugin  |   4.3.5 |
| Redux Toolkit                 |  2.16.0 | React Redux                 |   9.3.2 |
| React Router                  |   8.5.5 | Zod                         |   4.6.7 |
| Lucide React                  | 0.577.0 | Vitest                      |   5.1.2 |
| Testing Library React         |  16.3.3 | Testing Library user-event  | 14.6.15 |
| Testing Library jest-dom      |   8.0.0 | jsdom                       |  31.3.0 |
| ESLint                        | 10.17.0 | Prettier                    |  3.10.3 |
| `@eslint/js`                  |  10.0.1 | `eslint-plugin-react-hooks` |   7.1.1 |
| `eslint-plugin-react-refresh` |   0.5.8 | `globals`                   | 17.15.0 |

No TypeScript, Axios, component library, Playwright package or browser download was added. The root `.gitignore` already ignores all `node_modules`, `.env`/local environment files except `.env.example`, and `dist`/build/coverage output, so it was not changed.

### Implemented foundation and behavior

Application files are under `Greenmince_FrontendCustomer`: Vite/React entry and shell, Redux store, RTK Query base API and envelope normalization, in-memory CSRF/session coordinator, auth session slice, route guard, accessible loading/error feedback and application render-error boundary, provisional Tailwind/global tokens, environment validation, and Vitest setup/tests. Current routes are `/`, `/account/login`, `/account/private` (guarded) and the not-found route; no future feature placeholders were created. The homepage is a minimal shell demonstration, not the approved final homepage.

RTK Query uses browser credentials and the backend `/api/v1` prefix. CSRF bootstrap uses the documented customer `GET /auth/csrf?context=session|preauth`; the cookie stays browser-managed and returned CSRF values stay in module memory. Session initialization checks session CSRF then `GET /users/me`; only that backend response creates authenticated state. Login/refresh response CSRF values replace the current in-memory token. A shared refresh promise coordinates concurrent 401 responses. Only safe reads are retried once after successful refresh; POST/other mutations are never automatically replayed. Refresh failure clears session state and RTK Query cache. Logout clears in-memory CSRF and private query cache even when its acknowledgement fails. Request errors are normalized to safe message, status, code and request ID. The browser controls `Origin`; frontend code does not spoof it.

`VITE_API_BASE_URL` is validated as credential-free HTTPS, or HTTP to loopback only. Production mode requires an explicit value; non-production mode defaults only to `http://localhost:5000`. `.env.example` contains that non-secret local URL. The documented backend default port is 5000 and the local customer Vite origin is expected to be `http://localhost:5173` (confirm exact CORS allowlist in controlled browser work). No backend `.env` was read.

### Local commands and verification

From `Greenmince_FrontendCustomer`:

```sh
npm ci
npm run dev
npm run build
npm run preview
npm run lint
npm run format:check
npm test
npm run test:watch
```

Vite’s expected local URL is `http://localhost:5173`; the application does not require a running backend to render, but session initialization will remain unauthenticated when the local API is absent. Tests use mocked `fetch` responses and do not connect to backend, databases, or providers. Vitest is configured to use threads and serial file scheduling for this Windows environment.

Actual Step 33.2 verification: Node `v22.23.3`, npm `10.9.9`; `npm ci` completed from the retained lockfile; `npm ls --depth=0` passed; ESLint passed; Prettier check passed; Vitest passed **18 tests across 4 files**; production Vite build passed; `npm audit --audit-level=high` reported **0 vulnerabilities**. An initial default Vitest fork-pool attempt was blocked by sandbox `spawn EPERM`; the configured thread pool ran the complete suite successfully. No backend regression suite or live provider/browser check was run. Final checks and exact working-tree scope are in the Step 33.2 completion report; this record does not claim a deployed-browser result.

### Remaining requirements and deviations

The foundation uses current stable package majors (including Vite 8, React Router 8, Vitest 5 and ESLint 10) rather than the earlier version examples in the proposal; all built successfully under the repository’s Node 22.23.3. No application business API operations beyond session initialization, CSRF, refresh and logout are implemented. Full authentication screens, design system and brand assets remain future work. The Step 32 coverage targets, AUD-26-04, OpenAPI standards validation, remaining administrator API contracts and deferred production integrations remain outstanding as recorded above. Razorpay, Maps/road-distance, Google sign-in, live email, Cloudinary, notifications, billing/refund execution and browser/deployment verification remain deferred.

## 16. Step 33.2.A folder standardization

The approved long-term tree is feature-organized and layered. Only folders that own existing code are created now; future catalog, product, meals, offers, cart, checkout, payment and order folders remain absent until implementation introduces those features.

### Actual current tree

```text
Greenmince_FrontendCustomer/
  index.html
  .env.example
  package.json
  package-lock.json
  vite.config.js
  eslint.config.js
  prettier.config.js
  src/
    App.jsx
    main.jsx
    assets/brand/greenmince-logo.png
    components/
      common/ (ApplicationErrorBoundary, Feedback, SessionBootstrap)
      layout/ (SiteHeader, SiteFooter)
    config/ (env.js)
    layouts/ (CustomerLayout)
    pages/
      account/CustomerAreaPage.jsx
      auth/SignInPage.jsx
      errors/NotFoundPage.jsx
      home/HomePage.jsx
    redux/
      api/ (baseApi, error, session)
      slices/sessionSlice.js
      store/store.js
    routes/ (AppRoutes, ProtectedRoute)
    styles/global.css
  tests/
    setup/setup.js
    unit/api/error.test.js
    unit/config/env.test.js
    integration/api/baseApi.test.js
    integration/routes/App.test.jsx
```

### Structural conventions

- Redux is consolidated under `src/redux/`: exactly one configured store at `store/store.js`, the session slice at `slices/`, and the single RTK Query base API plus API helpers under `api/`. Future feature APIs should inject endpoints into this shared API instance.
- Feature-specific reusable components belong under `src/components/<feature>/`; shared primitives go under `common/`; header/footer/navigation pieces go under `layout/`. Route-level screens use `src/pages/<feature>/<PascalCaseName>Page.jsx`; shared shells live in `src/layouts/`, while route definitions and guards live in `src/routes/`.
- Tests are outside `src/`: setup is in `tests/setup/`, isolated configuration/API helper tests in `tests/unit/`, and connected API/session and routing tests in `tests/integration/`. Test support directories are created only when shared fixtures, mocks or helpers are introduced. No Playwright package or empty E2E suite is present.
- React components and pages use PascalCase filenames. Hooks, utilities, feature directories, slices and API modules use camelCase. Future validation modules use the `.validation.js` suffix; tests use `.test.js` or `.test.jsx`.
- Relative ESM imports remain in use because no source alias existed. Vite, Vitest and editor alias configuration were not added. New directories should be created only when a feature needs them; do not add empty target-tree folders, placeholder files or duplicate API/state abstractions.

### Files moved and responsibilities

| Previous location                                | Current location                                                                                                                        | Responsibility                                                                                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `src/app/store.js`                               | `src/redux/store/store.js`                                                                                                              | The sole Redux store.                                                                                                               |
| `src/api/baseApi.js`                             | `src/redux/api/baseApi.js`                                                                                                              | Shared RTK Query instance and session-aware base query.                                                                             |
| `src/api/error.js`                               | `src/redux/api/error.js`                                                                                                                | API envelope/error normalization.                                                                                                   |
| `src/api/session.js`                             | `src/redux/api/session.js`                                                                                                              | In-memory CSRF and refresh coordination state.                                                                                      |
| `src/features/auth/sessionSlice.js`              | `src/redux/slices/sessionSlice.js`                                                                                                      | Customer session status/user state.                                                                                                 |
| `src/app/ProtectedRoute.jsx`                     | `src/routes/ProtectedRoute.jsx`                                                                                                         | Protected-route guard.                                                                                                              |
| `src/app/ApplicationErrorBoundary.jsx`           | `src/components/common/ApplicationErrorBoundary.jsx`                                                                                    | Render failure boundary.                                                                                                            |
| `src/app/SessionBootstrap.jsx`                   | `src/components/common/SessionBootstrap.jsx`                                                                                            | Session initialization query.                                                                                                       |
| `src/components/Feedback.jsx`                    | `src/components/common/Feedback.jsx`                                                                                                    | Shared loading/error feedback.                                                                                                      |
| `src/styles.css`                                 | `src/styles/global.css`                                                                                                                 | Global styles and provisional tokens.                                                                                               |
| `src/app/App.jsx`                                | `src/App.jsx` and `src/routes/AppRoutes.jsx`                                                                                            | Root app entry and route/page composition.                                                                                          |
| Inline shell and page functions in old `App.jsx` | `src/layouts/CustomerLayout.jsx`, `src/components/layout/SiteHeader.jsx`, `SiteFooter.jsx`, and `src/pages/{home,auth,account,errors}/` | Existing shell, homepage foundation, sign-in entry, protected customer entry and not-found screen, now separated by responsibility. |
| `src/app/App.test.jsx`                           | `tests/integration/routes/App.test.jsx`                                                                                                 | Routing, guard and render-error tests.                                                                                              |
| `src/api/baseApi.test.js`                        | `tests/integration/api/baseApi.test.js`                                                                                                 | Credential, CSRF, refresh, session and logout workflow tests.                                                                       |
| `src/api/error.test.js`                          | `tests/unit/api/error.test.js`                                                                                                          | API helper tests.                                                                                                                   |
| `src/config/env.test.js`                         | `tests/unit/config/env.test.js`                                                                                                         | Environment URL validation tests.                                                                                                   |
| `src/test/setup.js`                              | `tests/setup/setup.js`                                                                                                                  | Testing Library matchers setup.                                                                                                     |

No dependencies were added or removed. No backend, admin, CI or business policy files were changed. The owner-provided logo and design reference were preserved byte-for-byte. Their SHA-256 values before and after this refactor were respectively `7DC2B2E290C9DD60523F4B9A8A25254263DE0C4BB4DA42E9C8A45E868CFF46FE` and `DCAC8BE4D80190526626828609B7065D3515EB1D086D725444887F4D5F7D5E04`.

Verification after the moves: dependency-tree validation, whole-frontend ESLint and Prettier checks passed; **18 tests across 4 files** were discovered and passed; the production build passed. Direct source-root test search found no remaining test files under `src/`. Source inspection confirmed exactly one `configureStore` call and one shared `createApi` instance. Import paths were updated and the production build confirms they resolve. Git whitespace and direct untracked-file whitespace checks passed. The existing Windows-compatible Vitest thread pool remains configured. Subsequent Step 33 implementation batches must follow this folder and naming standard.

## 17. Step 33.3.A design system and homepage

### Approved visual system and assets

The owner-approved reference is `docs/design/customer/greenmince-ui-design-v1.png`; the existing official logo remains `Greenmince_FrontendCustomer/src/assets/brand/greenmince-logo.png`. Both files were visually reviewed and preserved byte-for-byte. The implementation follows the reference's premium, editorial, photography-first hierarchy while presenting only features supported by current customer APIs. No mockup screenshot, generated food image, stock photograph or replacement logo was added.

`src/styles/global.css` defines the approved tokens: forest `#244B32`, page `#F7F6EF`, surface `#FFFDF8`, sage `#E9EDE0`, gold `#B59A61`, ink `#242A23`, border `#DEDCD1`, success `#166534`, warning `#B45309` and error `#B91C1C`. Playfair Display Variable and Plus Jakarta Sans Variable are bundled from `@fontsource-variable/playfair-display` and `@fontsource-variable/plus-jakarta-sans`; the CSS retains Georgia/system fallbacks. Tailwind v4 utilities use the same tokens. Focus outlines, skip navigation, reduced-motion behavior, mobile safe-area padding and 44px-class controls are included. The original logo is displayed without recolouring or distortion.

### Implemented pages, layout and components

`src/pages/home/HomePage.jsx` composes the editorial hero, live ordering status, customer-visible categories, a bounded product highlight/search region, daily meals, weekly packages, combo offers and Special Days. Feature sections and cards are separated under `src/components/home/` and `src/components/product/`. Shared buttons, fields, section headings, containers, status indicators, loading, empty/error feedback and safe food-image fallbacks are under `src/components/common/`.

`src/components/layout/SiteHeader.jsx`, `SiteFooter.jsx`, and `BottomNavigation.jsx` provide the original logo, desktop discovery links, compact mobile menu, search/account entry, footer links and mobile Home/Shop/Cart/Account navigation. Cart is explicitly unavailable in this batch and is not an interactive control. The existing sign-in entry, protected account route, session bootstrap, not-found page and render-error boundary remain intact. The homepage does not expose dead product-detail or checkout controls.

### Public API integration and freshness

Feature API modules inject endpoints into the existing `src/redux/api/baseApi.js` instance; the application still has exactly one Redux store and one `createApi` instance. The homepage uses these actual public GET operations:

| Feature         | Operation                                                                     | UI use and cache behavior                                                                                                                                      |
| --------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Catalog         | `GET /api/v1/catalog/categories`                                              | Customer-visible category cards; in-memory RTK Query cache for 60 seconds.                                                                                     |
| Catalog         | `GET /api/v1/catalog/products?page=1&limit=8&sort=displayOrder&direction=asc` | At most eight product highlights; category filtering uses the contract's `category` slug and search uses `search`. Cache retained for 30 seconds.              |
| Scheduling      | `GET /api/v1/scheduling/status`                                               | Server-computed ordering state and target date. Refetches on focus/reconnect and polls every 60 seconds while subscribed; unused cache is dropped immediately. |
| Scheduling      | `GET /api/v1/scheduling/menu`                                                 | The backend-selected next-day meal menu and breakfast/lunch/dinner eligibility. Cache retained for 30 seconds; date and timezone remain backend supplied.      |
| Weekly packages | `GET /api/v1/weekly-packages/`                                                | Current package evaluations, price and cutoff eligibility from the service; cache retained for 60 seconds.                                                     |
| Combos          | `GET /api/v1/combo-offers/?page=1&limit=4`                                    | Bounded current combo evaluations and their own returned commercial values/eligibility; cache retained for 30 seconds.                                         |
| Special Days    | `GET /api/v1/special-days/`                                                   | Published customer-visible event evaluations; cache retained for 30 seconds.                                                                                   |

All requests continue through RTK Query's credentialed fetch base query and existing session/CSRF/error handling. No product, category, offer or menu response is copied into ordinary Redux slices. Backend `success/data/pagination` envelopes are unwrapped centrally; paginated results retain `items` and pagination metadata. Public catalogue responses are backend no-store; the short caches above are memory-only and do not persist. Ordering status uses its own 60-second polling rather than polling every homepage query. The browser does not calculate cutoffs, dates, delivery slots, capacity, eligibility or commercial values. Product and offer prices display only valid integer-paise values formatted as INR.

### Media limitation and required photography

The current public catalog and offer contracts provide asset metadata/IDs but no customer-consumable, same-origin image URL. `SafeFoodImage` accepts only a safe API-origin URL and otherwise renders a labelled local CSS placeholder; it does not invent a provider URL or load third-party images. This also preserves the deferred Cloudinary integration boundary.

The owner-approved AI photography planned for Step 33.3.B should include: (1) one wide hero composition with a separate mobile crop (landscape about 3:2 or 16:10); (2) customer-visible category images after the live category names are reviewed (4:3); (3) photography for each approved catalog product or meaningful variant (4:3); and (4) combo/Special Day banners only where the published backend offering has no usable image. Exact subjects and counts depend on real customer-visible catalog and owner selection. The reference PNG itself is not production photography.

### Verification and remaining work

Homepage/API integration tests use deterministic mocked HTTP responses and verify server-backed ordering status, dynamic categories/products, category query selection, paise-to-INR rendering, variant changes, daily menu, returned package/combo values, empty offers, error/retry behavior and the existing route/session boundaries. Root-level Testing Library cleanup now unmounts trees after each test. The final suite reports 26 passing tests across 6 files. ESLint, Prettier, dependency-tree validation, production build and `npm audit --audit-level=high` passed; audit found zero vulnerabilities. Git whitespace checks passed. No backend tests, browser server, external provider or live database were used. No browser-rendered viewport/visual check was available in this batch; responsive behavior is supported by mobile-first layout classes and component tests, but the owner should review actual rendering before approval.

The reference and logo remain owner assets; final photography selection and image delivery/resolution contract remain necessary. Product detail navigation, cart, authentication screens, checkout, payment and account workflows are not complete here. Playwright/browser verification remains deferred. Step 32 coverage targets, AUD-26-04, OpenAPI standards validation, remaining administrator API contracts and deferred production integrations remain outstanding; this batch does not change their status.

## 18. Step 33.3.B homepage and navigation refinement

### Supplied hero asset inspection

The earlier `hero-fresh-food.webp` file recorded during the initial homepage refinement was a design mockup and was not used. The standalone owner-supplied asset `Greenmince_FrontendCustomer/src/assets/images/home/hero-fresh-food-photo.png` is a PNG with alpha transparency, **1448 × 1086 pixels**, and **2,452,449 bytes**. It depicts a produce basket on transparency and is suitable for the hero panel. The source PNG remains preserved byte-for-byte. Step 33.3.D created `Greenmince_FrontendCustomer/src/assets/images/home/hero-fresh-food-photo.webp`, a **1600 × 1200** WebP at **343,642 bytes**, retaining transparency.

### Navigation and layout refinement

The existing `SiteHeader` disclosure state now drives one non-modal mobile navigation panel. Its 48px button uses asymmetric 24px/15px rounded strokes and transitions to an X over 220ms; global reduced-motion rules remove the transition. The button exposes its changing accessible name, `aria-expanded` and `aria-controls`. The panel has a warm surface, forest icons, separated 48px-class link rows, bounded internal scrolling and open/closed opacity/transform states. Escape, outside pointer interaction and navigation close it; Escape and link activation restore focus to the button. Because the panel is non-modal, the rest of the page remains available to assistive technology and pointer/keyboard interaction; no focus trap or global scroll lock is used. Existing desktop destinations, customer account routing, honest non-interactive cart messaging and mobile bottom navigation remain.

Hero height and section vertical spacing have been reduced for mobile and desktop without changing the homepage section order. Hero and offering copy avoids internal terms such as “backend” and describes catalogue availability and ordering status in customer language. Product status distinguishes catalogue listing from schedule eligibility. The failed/empty API states remain visible and retain their retry actions. No public RTK Query endpoint, response meaning, cache freshness or session/authentication behavior changed.

### Remaining approved photography

The hero photograph is now integrated. Additional owner-approved standalone images should be provided as follows:

| Suggested filename              | Target folder                   | Intended section                                                        | Recommended size and aspect | Crop guidance                                                                                                                                                             |
| ------------------------------- | ------------------------------- | ----------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `category-<approved-slug>.webp` | `src/assets/images/categories/` | Each actual customer-visible category                                   | 800 × 600, 4:3              | One approved category subject per real category; keep the subject centered for card `object-fit: cover`. Do not derive a product ID or assume categories from the mockup. |
| `meal-<approved-name>.webp`     | `src/assets/images/meals/`      | Daily meal cards where actual menu offerings need photography           | 800 × 600, 4:3              | Photograph the approved meal composition, centered for responsive card crops. Final filenames and count depend on the actual published menu.                              |
| `offer-<approved-name>.webp`    | `src/assets/images/offers/`     | Published weekly, combo or Special Day offerings that lack usable media | 1200 × 800, 3:2             | One asset per owner-approved offering; keep key food subjects away from edges. Do not map files to invented database IDs or names.                                        |

Catalog images must ultimately use backend-managed media references and a documented public delivery contract. Current public image metadata does not provide a usable customer image URL; local files must not be guessed against catalog records. No empty category, meal or offer folders were added. The `placeholders` directory remains unnecessary because current reusable fallback presentation is CSS-based.

### Verification

The original supplied PNG, logo and design reference remain unmodified. Step 33.3.D renders the local WebP eagerly with high fetch priority, descriptive alternative text, intrinsic 1600 × 1200 dimensions and a CSS fallback for load errors. The image now sits directly on the page background with no surrounding card, border or fill; its transparent source is preserved, and an invisible 4:3 wrapper reserves space while `object-contain` preserves proportions on mobile and desktop. Focused tests cover image source, dimensions, priority, card-free presentation and the accessible error fallback. Verification passed: **32 tests across 8 files**, dependency-tree validation, ESLint, Prettier, production build and `npm audit --audit-level=high` (zero vulnerabilities); Git whitespace checks also passed. No browser or Playwright tooling is available, so rendered checks at 360px, 390px, 768px, 1024px or 1440px are not claimed; the owner should inspect those widths in the local preview. All earlier Step 32 outstanding items and deferred production integrations remain outstanding.

### Step 33.3.D.1 premium hero motion

The hero has CSS-only, one-mount entrance animations: eyebrow (600ms), heading (150ms delay / 850ms), description (400ms delay / 700ms), actions (550ms delay / 650ms), and image (100ms delay / 1300ms). Content moves upward by 0.6rem at most; the photo enters with a 0.75rem horizontal shift and 0.96-to-1 scale. These classes are independent of scheduling/API updates. The heading remains one semantic heading and uses natural responsive wrapping. Actions remain in the accessibility tree and become immediately visible when focused.

Owner-supplied `hero-floating-lime.jpg`, `hero-floating-chilli.jpg`, and `hero-floating-leaf.jpg` were inspected. They had white backgrounds, so preserved originals remain unchanged while local transparent WebP derivatives were made by removing the connected white background and resizing to display-appropriate dimensions: lime **420 × 398 / 32,632 bytes**, chilli **320 × 320 / 8,710 bytes**, leaf **256 × 256 / 9,564 bytes**. The three derivatives are decorative (`alt=""`, `aria-hidden`), pointer-inert, independently positioned and settle to rest within five seconds. At widths below 640px they are reduced to small accents. The transparent assets use CSS transform/opacity motion only; no animation dependency was added. Reduced-motion preference disables animation and makes all content immediately visible. Focused assertions cover hero heading and CTA destinations, the existing photo/fallback, preserved card-free frame and decorative image accessibility. Full frontend verification passed: **32 tests across 8 files**, dependency-tree validation, ESLint, Prettier, production build and high-severity audit (zero vulnerabilities); Git whitespace check passed. Browser rendering and motion were not available for visual inspection; layout and animation media rules were verified through source, but viewport and animation appearance still need owner browser review.

## 19. Step 33.3.C change-aware CI and quality gates

The repository retains separate, always-triggered workflows: `.github/workflows/backend-ci.yml` and `.github/workflows/customer-frontend-ci.yml`. Neither uses workflow-level path filters, so branch protection receives a conclusion for every push and pull request. Both use the dependency-free `.github/scripts/change-scope.mjs` detector with full checkout history. Pushes compare `before` to `after`; a first push compares the branch against `origin/main`; pull requests compare the base and head trees. `git diff --name-only -z --no-renames` represents renames as a deleted old path plus an added new path, and handles additions/deletions and multi-commit net changes. Missing refs, unsupported events, deleted refs or detector errors conservatively request both suites. Detector errors also make both gates fail after the requested suites run.

| Change                                                            | Backend regression | Customer frontend |
| ----------------------------------------------------------------- | -----------------: | ----------------: |
| Customer frontend source, configuration, tests or image assets    |               Skip |               Run |
| Backend tests or backend scripts                                  |                Run |              Skip |
| Backend runtime source                                            |                Run |               Run |
| Backend dependency/tooling configuration                          |                Run |               Run |
| `docs/api/**` shared contracts                                    |                Run |               Run |
| `.nvmrc`, `.gitignore`, or any workflow change                    |                Run |               Run |
| Business/design documentation under `docs/` (outside `docs/api/`) |               Skip |              Skip |
| Unknown root/shared input                                         |                Run |               Run |
| Manual `workflow_dispatch`                                        |                Run |               Run |

The `Backend Quality Checks` job remains the exact backend required-check name. It uses `always()` and validates change-detection outcome plus the backend job result: it passes for a legitimate skip or successful required verification, and fails for detection failure, required verification failure, skip or cancellation. `Customer Frontend Quality Checks` is the stable frontend gate with the same semantics. Verification jobs are uniquely named `Backend regression and coverage` and `Customer frontend checks`; no duplicate job names are used. The customer workflow runs `npm ci`, `npm ls --depth=0`, `npm run lint`, `npm run format:check`, `npm test`, `npm run build`, and `npm audit --audit-level=high` under `Greenmince_FrontendCustomer`, on Linux with Node from `.nvmrc` and npm caching keyed by its lockfile. The build uses the non-live `https://api.greenmince.example.invalid` value; tests do not start a backend or contact providers. No Playwright or coverage threshold was added.

Both detection jobs run `.github/scripts/change-scope.test.mjs` with Node’s built-in test runner before classifying paths. Tests cover frontend-only assets/source, backend tests, backend runtime, shared API contracts, workflow configuration, docs-only and mixed changes, first-push and missing-reference decisions, manual dispatch, legitimate skips, and failed/skipped/cancelled gate results. If that test or detector fails, both project suites are selected and the stable gate reports failure. Local change/gate assertions passed in-process; Windows sandbox process spawning prevented running Node’s test worker locally. GitHub-hosted Linux CI will execute the full helper test file.

The backend workflow preserves Node/npm setup, clean install, dependency validation, lint, Prettier, isolated MongoDB 7 replica-set startup, serialized full coverage suite and existing 60-second test/hook timeouts, high-severity audit, 7-day coverage artifact upload, cleanup and least-privilege read-only permissions. For manual full verification, dispatch both workflows; both detector jobs select their verification jobs. Future administrator checks should be added only after the administrator frontend exists, using a separate workflow and stable gate.

After successful remote workflow runs, the owner should verify `Backend Quality Checks` remains required in the `main` ruleset, then add `Customer Frontend Quality Checks` as a required check. Keep branch updates and required reviews unchanged. Do not add the internal verification job names as required checks. This implementation does not access or alter repository rulesets. Remote Actions execution and ruleset availability are not asserted locally. The owner’s approved incremental delivery is: finish and review a section, commit/push it, inspect both workflow gate conclusions and artifacts, then continue; no commit or push was performed for this CI batch.

## 20. Step 33.3.C.1 CI gate correction and checkout replay review

GitHub Actions #60 and Customer Frontend CI #1 showed the required gate jobs could not load the root quality-gate script: those jobs had fresh runners without a checkout and ran runner-default Node 24.24.0. Both gates now perform their own credential-free repository checkout, set Node from root `.nvmrc` (22.23.3), use their project working directory and invoke the shared script via `../.github/scripts/quality-gate.mjs`. The detector jobs also use project Node for the built-in helper tests. Gate inputs remain mapped to detector outputs and the verification job result; missing/invalid values fail.

The CI #60 checkout failure is not resolved in this batch. `submit()` checks durable submission by customer/key and then order by customer/confirmation before separately requiring the confirmation to remain `issued`. A concurrent commit between those reads could leave the first lookups empty and make the confirmation lookup reject a matching replay. The reported test location is its post-settlement replay call, however, which should find a committed submission; the report does not expose the two initial attempt outcomes or persisted rows. The local guarded replica-set port and Docker are unavailable. Therefore the race is plausible from source but is not established as the cause of this specific failure. No checkout source or test assertions were changed. A narrow candidate for owner review, if reproduced, is to repeat same-customer/key/fingerprint durable submission recovery when the issued-confirmation lookup misses, while retaining the existing invalid-confirmation rejection when no matching record exists. The duplicate online purchase scenario and related persisted idempotency cases still require guarded GitHub CI verification.

## 21. Step 33.3.E homepage category discovery

The section uses the existing shared RTK Query `getApiV1CatalogCategories` operation (`GET /api/v1/catalog/categories`) and preserves the server array order. The public service returns an unpaginated array containing `id`, immutable `slug`, `name`, `parentId`, `description`, `image`, `presentationStyle`, `featured`, `promotionalLabel`, and `displayOrder`. It includes active, non-archived customer-visible categories referenced by visible products, and orders them by featured descending, display order ascending, then ID ascending. The homepage renders every returned category and passes its server-provided slug to the existing product-list `category` filter; it does not create another API slice, sort categories locally, or add a new route. Existing loading, retryable error, and empty states remain.

Category cards now use a 4:3 image region with subtle rounded corners, lazy image loading, modest hover/focus zoom, lightweight labels and global visible focus styling. The grid is two columns on mobile, three at small widths, four at medium widths, and six from `xl`; there is no client-side category count cap. Skeletons follow those grid breakpoints. Buttons preserve the existing selection behavior and do not claim that an unsupported category route exists.

The backend `PublicCategory.image` currently contains metadata only: `assetId`, optional `altText`, `width`, `height`, and `format`. There is no public image URL or media-resolution operation; the current safe media utility requires a same-origin `image.url`. At Step 33.3.E.2, owner-provided photos were prepared but left unmapped because identities were not verified. In Step 33.3.E.3, the owner explicitly approved the ten temporary slug mappings below; no database records were read or changed. The accessible per-category leaf fallback remains for unknown slugs, missing files, and media failures. Permanent administrator-managed image storage and retrieval will follow admin dashboard development; Cloudinary and AWS S3 remain undecided options.

Verification for this batch passed: **34 tests across 8 files**, dependency-tree validation, ESLint, Prettier, production build with a non-live API URL, `npm audit --audit-level=high` (zero vulnerabilities), and `git diff --check`. Coverage includes the eight-category response, response ordering, honest missing-media fallback, empty state, existing category selection/product filtering and category API errors. Browser tooling was unavailable; no visual checks at 360, 390, 768, 1024 or 1440px are claimed. The completed hero and its animations were not modified.

## 22. Step 33.3.E.2 local category photography preparation

Ten owner-supplied PNGs were verified as intact RGBA images with alpha transparency and visually matched their intended food themes. Originals are preserved at `docs/design/customer/source-assets/categories/` and are excluded from the frontend source/build. `category-kids-zone..png` has an extra period in its original name; its derivative uses the expected `category-kids-zone.webp` name. Four 1448 × 1086 sources were downscaled directly; six 1536 × 1024 sources were center-cropped to 4:3 (about 5.6% off each horizontal edge) and resized. All derivatives are WebP, 800 × 600, quality 84; file sizes exceed the preferred 50–100 KB target because the transparent photographic detail was retained at this quality. No source photographs were overwritten or materially retouched.

| Owner-supplied source PNG           | Source bytes | Prepared WebP                        | WebP bytes |
| ----------------------------------- | -----------: | ------------------------------------ | ---------: |
| `category-batters.png`              |    1,774,526 | `category-batters.webp`              |    106,514 |
| `category-breakfast.png`            |    2,666,063 | `category-breakfast.webp`            |    133,418 |
| `category-cut-fruits.png`           |    2,094,489 | `category-cut-fruits.webp`           |    127,300 |
| `category-cut-vegetables.png`       |    2,597,779 | `category-cut-vegetables.webp`       |    147,370 |
| `category-dinner.png`               |    2,489,114 | `category-dinner.webp`               |    122,296 |
| `category-kids-zone..png`           |    2,293,369 | `category-kids-zone.webp`            |    109,648 |
| `category-lunch.png`                |    2,637,795 | `category-lunch.webp`                |    130,296 |
| `category-prepared-ingredients.png` |    2,204,459 | `category-prepared-ingredients.webp` |    135,708 |
| `category-ready-to-cook.png`        |    2,672,253 | `category-ready-to-cook.webp`        |    133,610 |
| `category-salads.png`               |    2,736,641 | `category-salads.webp`               |    161,076 |

Total prepared WebP payload is **1,307,236 bytes** (about 1.31 MB). At Step 33.3.E.2 no category-to-image associations were added because repository fixtures could not establish the live category list. The owner subsequently approved the exact temporary associations recorded in Step 33.3.E.3; the approved convention should be used when creating corresponding categories in the future admin dashboard. The owner has approved local assets during frontend development and deferred permanent storage/retrieval until after admin dashboard development; the eventual Cloudinary or AWS S3 provider remains unselected.

Source PNG integrity and optimized WebP integrity, format, 800 × 600 dimensions and alpha were checked. Visual contact-sheet review confirmed the intended subjects. Full frontend verification for preparation passed: **34 tests across 8 files**, `npm ls --depth=0`, ESLint, Prettier, production build, high-severity audit with zero vulnerabilities and Git whitespace check. Browser tooling was unavailable; no viewport rendering is claimed. Step 33.3.E.3 adds the approved mapping and updates verification results below.

## 23. Step 33.3.E.3 approved category image mapping

`src/utils/categoryImages.js` centrally imports the ten optimized local WebPs and maps only these exact owner-approved slugs with a `Map`: `cut-vegetables`, `cut-fruits`, `prepared-ingredients`, `batters`, `salads`, `ready-to-cook`, `breakfast`, `lunch`, `dinner`, and `kids-zone`. Lookup rejects non-string and unknown values; `Map.get` cannot match inherited object properties. Category identity, labels, visibility, featured values, order, count and navigation still come from the public API. No category records or aliases were created.

`SafeFoodImage` now uses a valid same-origin backend image URL first when present, then the approved local image, then the accessible fallback. The current category contract exposes no URL, so local images are used for the ten mapped slugs. Unknown categories use the existing fallback. Failed backend media falls through to local media; a failed local image uses the fallback. Category photos are decorative within their text-labelled buttons (`alt=""`), lazy-loaded, shown against the existing muted-sage 4:3 image surface, and use the existing hover/focus zoom and reduced-motion behavior. The source PNGs remain outside the frontend source tree under `docs/design/customer/source-assets/categories/`; only explicitly imported optimized WebPs are emitted by the production build.

The exact associations are:

| API slug               | Local asset                          |
| ---------------------- | ------------------------------------ |
| `cut-vegetables`       | `category-cut-vegetables.webp`       |
| `cut-fruits`           | `category-cut-fruits.webp`           |
| `prepared-ingredients` | `category-prepared-ingredients.webp` |
| `batters`              | `category-batters.webp`              |
| `salads`               | `category-salads.webp`               |
| `ready-to-cook`        | `category-ready-to-cook.webp`        |
| `breakfast`            | `category-breakfast.webp`            |
| `lunch`                | `category-lunch.webp`                |
| `dinner`               | `category-dinner.webp`               |
| `kids-zone`            | `category-kids-zone.webp`            |

The permanent public media reference and upload flow remain deferred until after admin dashboard development. Cloudinary and AWS S3 remain options only; neither is selected. Final verification passed: **59 tests across 9 files**, dependency-tree validation, ESLint, Prettier, production build, `npm audit --audit-level=high` with zero vulnerabilities, and `git diff --check`. Vite emitted all ten optimized WebPs as hashed assets and emitted none of the archived original PNGs. Browser tooling was unavailable; no viewport/browser rendering is claimed. The exact category-to-image mapping is owner-approved and does not imply the corresponding live records were inspected.

## 24. Step 33.3.E.4 API integration diagnosis

Read-only source tracing confirms the runtime routes:

| Operation                          | Registered method and path              | Access                                                                 |
| ---------------------------------- | --------------------------------------- | ---------------------------------------------------------------------- |
| Health                             | `GET /api/v1/health`                    | Public                                                                 |
| Readiness                          | `GET /api/v1/ready`                     | Public, readiness conditions apply                                     |
| Customer CSRF bootstrap            | `GET /api/v1/auth/csrf?context=session` | Customer auth route must be mounted; exact allowlisted Origin required |
| Customer session/profile bootstrap | `GET /api/v1/users/me`                  | Customer session; mounted only when auth is enabled                    |
| Public categories                  | `GET /api/v1/catalog/categories`        | Public                                                                 |
| Public products                    | `GET /api/v1/catalog/products`          | Public                                                                 |

`src/app.js` mounts public catalog routes independently of authentication. It mounts `/api/v1/auth` and `/api/v1/users/me` routes only when both `configuration.AUTH_ENABLED` and `configuration.auth.enabled` are true. `auth.routes.js` registers `GET /csrf`, and its strict query contract accepts exactly `preauth` or `session`; the reported session context and complete path match source, OpenAPI and the integration guide. Therefore the reported `ROUTE_NOT_FOUND` is not evidence of a wrong frontend endpoint or context. It indicates the route is absent in the process answering on port 5000, consistent with auth disabled or a different/stale backend process. The process configuration was not inspected and the local service was not contacted.

The session bootstrap query catches a failed CSRF request, clears in-memory CSRF/session state and returns unauthenticated data. `SessionBootstrap` renders its children immediately. The shared RTK Query base query does not bootstrap CSRF for safe GET requests. Category and product reads therefore proceed independently, without auth or CSRF requirements. Envelope unwrapping returns `data` as the category array; `CategorySection` reads that array, `CategoryCard` maps the exact approved returned slug, and `SafeFoodImage` falls back on unknown slugs or image failures. No response parser, mapping or Vite asset defect was found in source. A category not returned by the running backend cannot display a mapped photo, and current runtime category data was not fetched.

A synthetic integration regression now verifies the exact CSRF path/context and that a CSRF 404 does not prevent `GET /api/v1/catalog/categories`. Existing category integration tests verify response parsing, exact local photo rendering, slug-based product filtering, unknown-slug fallback, empty/error states, and arbitrary category counts. No backend or runtime category data was modified. Local owner verification can use `curl.exe -i -H "Origin: http://localhost:5173" "http://localhost:5000/api/v1/catalog/categories"`; verify the returned `data[*].slug` values match the approved map. If customer auth is intended to be enabled, inspect the backend process's effective flags privately and query `curl.exe -i -H "Origin: http://localhost:5173" "http://localhost:5000/api/v1/auth/csrf?context=session"`. Do not expose environment values. The production provider and checkout idempotency items remain unchanged.

Verification for this diagnosis passed: **60 tests across 9 files**, dependency-tree validation, ESLint, Prettier, production build, high-severity audit (zero vulnerabilities), and Git whitespace checks. No browser tool or live backend request was used.

## 25. Combined Steps 33.3.F–H product and meal discovery

The homepage now composes bounded product discovery, daily meal offerings, and weekly package evaluations after the hero and backend-driven categories. Product discovery uses public `GET /api/v1/catalog/products` with the documented `category`, `search`, `page`, `limit`, `sort`, and `direction` query parameters. The RTK Query envelope normalizer exposes the paginated response as `{ items, pagination }`; the homepage requests eight products at a time, preserves backend order, and exposes server pagination without fetching unbounded results. Product cards use the backend product ID, name, description, dietary classification, image metadata and variants. Variant selection is local to the card, keyed to product identity, and renders the selected backend quantity and integer-paise price. Availability remains advisory and backend supplied. No cart mutation or product-detail destination exists yet, so cards do not show a fake add action.

Daily meals use public `GET /api/v1/scheduling/menu` (optional `deliveryDate` is a date-only Asia/Kolkata business date). The response supplies `deliveryDate`, `timeZone`, and the breakfast/lunch/dinner `mealPeriods`, including published offerings, product/variant information, eligibility, visibility and messages. Only returned offerings render. Delivery dates are formatted as date-only values without UTC day shifts; the existing ordering status query remains the sole 60-second status poll, while menu refetch occurs on focus/reconnect and is not duplicated. No independent browser clock, weekend rule, cutoff or meal availability is used.

Weekly packages use public `GET /api/v1/weekly-packages/`. Each evaluation provides the package projection (`id`, `mealPeriod`, `name`, `description`, `pricePaise`, `status`, `available`), authoritative evaluation price, `packageEligible`, `bookingState`, `fixedSlot`, delivery dates, per-date availability and (for the unselected public evaluation) the returned `days` and meal data. Cards present only this response, including the exact schedule when five dates and five day entries are provided. They do not derive a week or price. The current public package projection does not expose a usable package image field; `SafeFoodImage` therefore renders its existing accessible fallback. Public products and meal offerings may carry backend image metadata but the current trusted media helper needs a supported URL; no arbitrary URL or local identity association is introduced.

Reusable feature components are `components/product/ProductCard.jsx` and `ProductGrid.jsx`, `components/meals/MealOfferingCard.jsx`, and `components/weeklyPackages/WeeklyPackageCard.jsx`. Existing shared safe-image, status, section, loading, empty and retry components are reused. Product pagination is limited to the documented page size of eight; meals and packages use their existing bounded public responses. Queries remain public and independent of session bootstrap. API data remains server state in the one shared RTK Query API instance.

The owner has prohibited production mock catalog content and temporary database records. Consequently, genuine empty and retryable error states remain visible until catalog and schedules are configured through the future admin dashboard. Synthetic data is confined to tests. No dedicated identity-approved product, individual meal, or weekly package photographs currently exist in the customer source assets. Future assets should include product/meal 4:3 WebP photographs at about 800×600 (identity-specific backend media should supersede local mapping), and a similarly composed package photograph only after a package-to-image contract exists. Existing category photography is not reused for products or packages. Permanent media upload/retrieval remains deferred until admin dashboard work; Cloudinary and AWS S3 remain unselected candidates.

Automated homepage integration coverage now exercises returned meal rendering and eligibility, date-safe presentation, five returned weekly schedule entries and booking state, and bounded product pagination. Full data-backed browser review remains deferred by owner decision until real catalog records exist. No browser tooling was available, and no live API, database, or external provider was contacted. Cart operations and dedicated product/package selection pages remain later implementation work. The open local auth/CSRF runtime diagnosis, backend coverage targets, remaining admin API documentation, checkout idempotency investigation, billing and provider integrations remain open.

## 26. Steps 33.3.I.1, 33.3.I.2 and 33.3.J combo, event and homepage completion

The public combo contract is `GET /api/v1/combo-offers/`, with validated optional `deliveryDate` (IST business date), `slot` (`morning`, `noon`, `evening`), `page` and `limit`. The runtime returns a paginated envelope. Each evaluation contains the combo projection (`id`, `slug`, `name`, `description`, independent `pricePaise`, presentation style and display order), returned components (product and variant projections plus component `quantity`), backend `deliveryDate`, `eligibleSlots`, structural slots, `eligible`, and advisory/capacity flags. The public combo projection has no image field; cards use the accessible safe fallback. Component quantities and variant identity are shown without component pricing; combo price is displayed only from the independent integer-paise combo price. The homepage remains bounded to page 1, limit 4, and exposes no unsupported purchase action.

The public Special Days contract is `GET /api/v1/special-days/` with no query parameters. Runtime returns currently visible, published events (up to 50) in `data`; `listPublic` applies visibility timestamps and backend ordering. Event fields include visibility timestamps, configured date-only `deliveryDates`, configured offerings and optional banner metadata. Evaluation provides associated product/variant offerings with item eligibility/orderability, `event.eligibleDeliveryDate`, and `event.orderable`. A frontend contract defect was corrected: the former section read `evaluation.orderable`, which is not part of the runtime response; the authoritative flag is `evaluation.event.orderable`. Cards now show returned configured delivery dates separately from the next eligible delivery date, and show only returned product/variant offerings. They do not infer delivery dates from visibility timestamps. No explicit seasonal availability range is returned by this event API, and none is fabricated. Banner metadata is handled by the existing same-origin safe image utility; unsupported asset IDs fall back accessibly.

Feature-specific `components/combos/ComboOfferCard.jsx` and `components/specialDays/SpecialDayCard.jsx` replace the previous generic offer card. The combo card shows returned component quantities and variants, and a native keyboard-operable details disclosure for components after the first three. The Special Day card similarly summarizes longer returned date and offering lists. Both reuse shared safe-image, status and date/price utilities. Empty API arrays remain empty states, and failures remain retryable errors. Homepage ordering, section container/grid patterns, category filtering, product pagination, search, variant controls, mobile navigation and existing header/footer links remain in place. No combo/event detail route or cart workflow is implemented.

The actual header/footer logo was `src/assets/brand/greenmince-logo.png`, a 2048×2048 RGB PNG with a white background, 1,510,306 bytes. A visual inspection was performed. Its 512×512 RGB WebP derivative is `src/assets/brand/greenmince-logo-optimized.webp`, 12,694 bytes, a **99.16%** size reduction. The proportions, artwork, colours, white background and composition are retained; the smaller square raster remains above 2× the 80px footer display size. Header and footer imports now use the derivative. The original remains byte-for-byte in its prior location. The separate `greenmince-logo1.png` (1254×1254, 668,418 bytes, black background) was not referenced by application source and is preserved unchanged because it is a distinct supplied artwork variant.

Recommended future editorial photography is a 1200×800 WebP for combo offers and 1200×800 WebP for Special Days/seasonal sections. These are section/editorial assets, not product identity media. Backend-managed media contracts are still needed to associate product photos with actual catalog identities. No category, hero or other supplied photography was modified. Cloudinary and S3 remain candidate permanent providers and no provider was selected.

Steps 33.3.I.1, I.2 and J are functionally implemented. Full populated-catalog visual verification is still deferred by owner decision; no live service or browser session was used. These homepage sections are ready for the customer authentication implementation sequence, while missing production media, local authentication/CSRF configuration, numerical backend coverage targets, administrator API documentation, checkout idempotency hardening, live payments/billing and external providers remain open. Step 33.4 can proceed without those homepage discovery sections requiring mock content.

Final Step 33.3.I–J verification passed: **67 tests across 10 files**, `npm ls --depth=0`, ESLint, Prettier and `npm audit --audit-level=high` (zero vulnerabilities). Production build passed with the safe `https://api.greenmince.example.invalid` API origin. The emitted logo derivative is 12,694 bytes; the 1,510,306-byte original logo PNG and the unreferenced alternate logo PNG are not emitted. The existing hero and ten approved category WebPs remain emitted; no test fixtures or high-resolution category source PNGs were bundled. The final JS output was 466.49 kB (145.62 kB gzip) and CSS 38.36 kB (10.23 kB gzip). No Lighthouse or Core Web Vitals measurement was performed. Git whitespace verification passed (only expected working-copy line-ending notices). Source-level responsive and keyboard-safe patterns were reviewed, but no browser viewport inspection or populated-catalog visual verification is claimed.
