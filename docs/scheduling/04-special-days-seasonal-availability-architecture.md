# Special Days and seasonal availability

## Scope and policy

Special Days are administrator-curated promotional collections, not an ordering override. They support arbitrary occasion names and do not encode festival calendars. Their `visibilityStartAt` is inclusive and `visibilityEndAt` exclusive, stored as UTC instants. `deliveryDates` are validated `YYYY-MM-DD` Asia/Kolkata business dates. Visibility can precede delivery, but discovery is browse-only until a configured date is the ordinary next delivery date. No advance booking is provided.

Seasonal product eligibility is checked against the requested delivery date with inclusive `startDate` and `endDate`. Public catalog and daily scheduling use the normal next delivery date; weekly package evaluation applies the check separately to each of its five delivery dates. Seasonal fields do not change the daily order window, menus or slots. `specialItem` is a merchandising boolean only.

## Persistence and bounds

`SpecialDay` stores stable UUID `specialDayId`, immutable safe slug, name (1–100), description (0–2,000), optional provider-neutral banner (`assetId` 1–128 safe characters and alt text 1–200), one of `default|festive|seasonal|celebration`, UTC visibility instants, 1–31 unique business delivery dates, up to 100 product offerings and 500 total variant references (up to 50 per product), display ordering 0–1,000, `draft|published|archived`, temporary `available`, `archivedAt`, actor IDs, timestamps and optimistic `__v`.

Indexes: globally unique `specialDayId`; partial unique live slug (`archivedAt: null`); public visibility `(status, visibilityStartAt, visibilityEndAt)`; product-reference lookup. Lifecycle is draft to published to archived (draft may also archive); archive is terminal and soft. Product/variant refs are promotional references and do not block later catalog deactivation. They are checked on mutation and publication; public reads resolve live catalog data and omit later-hidden references.

Product adds `specialItem` (default false) and optional `seasonalAvailability` with inclusive valid business dates, at most 90 calendar days. Existing product mutation/version/audit path owns updates. No capacity or manually asserted sold-out state is introduced. Banner upload and remote URL ingestion are not implemented; metadata is safe/provider-neutral and is not an upload capability.

## Evaluation and endpoints

Administrator APIs: `GET/POST /api/v1/admin/special-days`, `GET/PATCH /api/v1/admin/special-days/:specialDayId`, and `GET /api/v1/admin/special-days/:specialDayId/preview`. Mutations use admin session, CSRF/origin policy, strict validation, expected-version/ETag, private no-store and transactional audit. Publication validates active product and variant references; preview reports publication readiness and current delivery-date offering evaluation.

Public APIs: `GET /api/v1/special-days` and `GET /api/v1/special-days/:specialDayId`; anonymous, no-store and advisory (`advisory: true`, `capacityReserved: false`). Future events are visible without future menu data and carry `ADVANCE_BOOKING_NOT_SUPPORTED`. Current-day eligibility relies on the ordinary next-day scheduling evaluator, so event membership cannot bypass published menu, category, product/variant, slot or operational restrictions. Package price/capacity, cart and checkout are outside scope.

Product seasonal filtering occurs before aggregation pagination/totals. Package day resolution passes each delivery date into catalog projections. Public read results are advisory, not atomic purchase acceptance. Event writes bump the shared scheduling fence; future acceptance must serialize/revalidate event version, catalog references and hierarchy, effective menus, controls, seasonal dates, prices and capacity before writing immutable purchase snapshots.

## Weekly package archive replacement correction

Weekly packages retain archived records and cannot reactivate. `archivedAt` is set on archive. A partial unique index on `mealPeriod` where `archivedAt: null` enforces one nonarchived definition per meal period while allowing a replacement with a new UUID.

Existing databases may have the old globally unique `mealPeriod_1` index. A controlled migration must first populate `archivedAt` for existing archived records, then remove that named old index and create `weekly_packages_one_nonarchived_per_period`. Startup index synchronization must not drop or replace indexes automatically; this migration is deliberately not run against persistent databases here.

## Technical choices to verify

- Promotional references disappear from public results if a product/variant later becomes hidden or inactive; they do not prevent legitimate catalog lifecycle changes.
- Event dates are explicit bounded dates rather than a recurring annual rule.
- Banner metadata does not provide image hosting or attachment authorization.
- Variant/date capacity-limit configuration is integrated as a shared advisory Limited Orders indicator, but no quantity is consumed and no remaining quantity, Sold Out state or checkout guarantee exists. Advance booking and atomic purchase consistency are not implemented.

## Final Step 23 verification

Persisted public-route integration covers a published Special Day sharing effective menus, live prices, seasonal eligibility and a variant/date limit with weekly packages and Combo Offers. Product-reference validation normalizes MongoDB ObjectIds before matching and uses numeric conflict status codes. The accumulated full suite passed 367 tests across 37 files; coverage and remaining eligibility-matrix gaps are documented in `05-combos-and-capacity-configuration-architecture.md`.
