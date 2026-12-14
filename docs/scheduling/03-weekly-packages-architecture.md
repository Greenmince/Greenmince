# Weekly meal packages (Step 23.1)

## Configuration and lifecycle

`WeeklyMealPackage` stores one reusable configuration per meal period in `weeklyMealPackages`. Fields are `packageId` (immutable UUID), `mealPeriod` (immutable breakfast/lunch/dinner identity), `name` (1–100 characters), `description` (0–1,000 characters), `pricePaise` (positive safe integer, at most 10,000,000), `status` (`draft`, `active`, `archived`), `available` (temporary sellability), creator/updater IDs, timestamps and Mongoose `__v`. Unique indexes protect package UUID and meal-period identity. Packages cannot be physically deleted. New definitions default to draft and are hidden publicly. Drafts can be activated or archived; active packages can be temporarily disabled or archived; archived definitions cannot be reactivated.

The unique meal-period index is partial on `{ archivedAt: null }`: one nonarchived definition is allowed per period, archived definitions are retained and terminal, and a new replacement can use a new UUID. Existing databases with the former global `mealPeriod_1` unique index require the controlled index transition documented below before replacements are enabled.

Index transition for existing databases: mark existing archived rows with nonnull `archivedAt`, remove the old named `mealPeriod_1` unique index, then create `weekly_packages_one_nonarchived_per_period` with partial filter `{ archivedAt: null }`. No persistent migration or automatic startup index synchronization is performed by this feature.

Controlled rollout procedure: pause weekly-package create/archive writes; inspect indexes by name; confirm each historically archived row has `archivedAt`; and run a duplicate preflight grouped by `mealPeriod` for rows where `archivedAt` is null. Resolve conflicting live rows before proceeding. Backfill `archivedAt` only on records whose persisted lifecycle is already archived, using a reviewed migration timestamp and preserving their UUIDs. Create the new partial unique index while the old index remains, then verify its key, uniqueness and exact partial filter and repeat the duplicate preflight. Drop only the explicitly named old `mealPeriod_1` index, verify it is absent and the new index remains, then resume writes. If backfill or index creation fails, leave the old index in place and keep writes paused until the state is understood. If old-index retirement fails, both constraints may temporarily remain; do not enable replacements until the exact index state is reviewed. Do not use startup-wide `syncIndexes()` for this transition.

## Time and date contract

All calculations use trusted server time and `Asia/Kolkata`. Booking is Sunday 15:00 inclusive. Breakfast closes Sunday 21:00 exclusive; lunch and dinner close at Monday 00:00 exclusive. The delivery week is the Monday through Friday immediately after that booking Sunday. Eligibility requires the matching current booking week and rejects stale Sundays; it never rolls a submitted week forward.

Discovery uses the current Sunday for the current booking opportunity. Monday through Saturday it shows the next Sunday opportunity and its Monday-Friday dates. On Sunday after the breakfast cutoff, breakfast discovery advances to the next Sunday. Lunch/dinner remain associated with the current Sunday until midnight. Discovery does not assert that booking is open.

The fixed slots are morning, noon and evening, with the existing 07:00–09:00, 12:00–14:00 and 16:30–18:30 business windows. One actual menu product/variant is required per date.

## Eligibility and price

The dedicated weekly path calls the existing catalog, effective-menu, product/variant, category hierarchy and operational eligibility rules with a weekly-only evaluation mode. Daily scheduling continues to use the default daily mode and the next-day restriction. Effective date overrides, withdrawals, recurring fallback, lifecycle, visibility, category ancestors, item controls, date closures, slot closures, kitchen state and new-order suspension remain relevant. The configured package price is independent of daily variant prices; no discount, tax, delivery charge or payment collection is performed.

Package-level eligibility means every one of the five dates has at least one currently eligible published offering and the package and booking window allow booking. Selection eligibility additionally validates the exact five requested date/product/variant references. An unavailable selected choice is reported unavailable; no substitution occurs. Results are advisory, `capacityReserved: false`, and `paymentPolicy: online_advance_full_payment`.

## HTTP contracts

Administrator routes under `/api/v1/admin/weekly-packages`: `GET /`, `POST /`, `GET /:packageId`, `PATCH /:packageId`, `GET /:packageId/preview`. They use admin context, CSRF/origin middleware for mutations, strict validation, strong `If-Match` versions, ETags, private no-store and transactional audit with the scheduling fence.

Anonymous public routes under `/api/v1/weekly-packages`: `GET /`, `GET /:packageId`, and read-only `POST /:packageId/eligibility`. Public responses are no-store, ignore `If-None-Match`, expose safe public catalog projections, do not expose composition/SKU/admin reason fields, and do not create application records. The POST body identifies a booking Sunday and exactly five date/product/variant selections; price is server supplied.

## Coordination and future acceptance

Package mutations serialize through `SchedulingFence` and commit package plus audit atomically. Advisory reads compare the package version, `SchedulingFence`, and `CatalogHierarchyFence` before/after evaluation and retry once; unresolved coordination returns 503. Ingredient lifecycle reference fences are not sampled by this read path. This is acceptable only as advisory information: acceptance must revalidate ingredient state and all other mutable dependencies in its transaction.

Future acceptance must transactionally revalidate package status/version/price, booking deadline, all five menus and actual selected variants, catalog/category state, operational controls, capacity, payment terms and one address. It must snapshot package identity/version, accepted independent package price, all five dates, selected product/variant IDs, dietary/quantity and ingredient composition, delivery windows, address and commercial/payment details. It must atomically create a purchase and five fulfillment obligations; this step creates none of them. Checkout must ask the customer to reconfirm any package price change.

Payment collection, cart, checkout, fulfillment, capacity consumption, cancellation, refunds and auto-renewal are deferred. Special Days and Combo Offers are implemented in their separate architecture documents. Menu-change handling after an accepted purchase and composition snapshot timing remain policy decisions.

## Verification

Final cumulative verification after Steps 23.1–23.4 passed 367 tests across 37 files, with no failures or skips: 83.78% statements, 74.95% branches, 90.02% functions and 86.27% lines. Persisted tests cover weekly API authorization, CSRF/origin, transactional audit rollback, concurrent updates and replacements, public detail/selection eligibility, recurring five-day menus, seasonal date-specific eligibility and incomplete-week blocking. Backend lint/format, documentation formatting, `npm ls --depth=0`, high-severity audit and diff whitespace checks passed. No dependency or CI changes were made.
