# Scheduling and Ordering Implementation Plan

**Status:** Revised after owner decisions and implementation of Steps 22.2.1, 22.3.1, 22.4.1, 22.5.1, and 23.1. Catalog extensions, the automatic ordering engine, persisted menus and controls, weekend exceptions, administrator management APIs, public scheduling reads, catalog integration, and weekly meal packages are implemented. Step 23.2 is the next batch after owner review.

Authoritative business rules are in [`docs/business/01-greenmince-business-requirements.md`](../business/01-greenmince-business-requirements.md). Existing implementation findings and compatibility are in [`docs/business/02-existing-backend-gap-analysis.md`](../business/02-existing-backend-gap-analysis.md).

## Current repository position

At baseline `1fff417e6f9957a1072f2e63379421186afa8c9c`, `MenuSchedule.js` and `OrderingControl.js` were empty placeholders. Step 22.2.1 added catalog controls and hierarchy fencing. Step 22.3.1 added the pure Asia/Kolkata time and eligibility engine. Step 22.4.1 implemented menu/control persistence, transactional admin management, effective menu resolution, default-open operational resolution, and engine integration. Cart/order/address/payment commerce remains unimplemented. Existing catalog concurrency tests are embedded in `tests/integration/catalog/catalogMasters.integration.test.js`; scheduling race coverage is in `tests/integration/scheduling/schedulingAdmin.integration.test.js`. The tracked CI workflow is `.github/workflows/backend-ci.yml`; it already runs install integrity, lint, formatting, coverage tests against guarded disposable replica-set infrastructure, and a high-severity dependency audit. CI is not changed by this roadmap.

## Step 22.2 — Catalog extensions (implemented in Step 22.2.1)

Implemented outcome: administrator-managed two-level category hierarchy; independent category visibility/order acceptance; primary and promotional product placements; controlled presentation and bounded merchandising metadata; product dietary classifications and appropriate batter/ready-to-eat types; four fixed ordering policies and constrained slots; independent product/variant temporary acceptance; additive safe public projections; audit, optimistic concurrency, and category-reference fencing. Existing routes, identifiers, variant UUIDs, prices, and ingredient composition contracts are retained. Legacy missing dietary fields remain readable as unknown; activation of an inactive legacy product requires explicit supported dietary data. See the gap analysis for exact files, tests, and limitations.

## Step 22.3 — Ordering windows, delivery slots, and availability engine (implemented in Step 22.3.1)

Implemented pure Asia/Kolkata time utilities, next-day delivery validation, 15:00 inclusive ordering open, midnight exclusive close, breakfast/morning 21:00 cutoff, fixed meal-policy slots, configurable regular slot intersections, weekday meal evaluation by delivery date, exact date/meal weekend exceptions, and resolved operational/menu/catalog inputs. The evaluator returns safe reason codes/messages, UTC boundaries, current/configured slots, visibility/static lifecycle facts, selected-slot validation, and advisory status. Missing required operational or meal-menu information fails closed. Homepage status calculation includes 30-minute warnings and suppresses meal-order closing warnings until meal eligibility is positively resolved. The pure evaluator itself is not exposed directly over HTTP and has no database or capacity side effects; Step 22.5.1 adds the read-only public composition layer. Boundary coverage is in `tests/unit/scheduling/orderingEligibility.test.js`.

## Step 22.4 — Daily menus, recurring availability, and administrator controls (implemented in Step 22.4.1)

Implement optional recurring weekday meal templates and date-specific overrides with a 90-day planning horizon. Menus reference products and variant IDs; regular non-meal products recur by catalog eligibility and do not need daily menu rows. Use Draft, Published, and Withdrawn lifecycle. Published edits are audited and version-protected and apply only to future purchases. A withdrawn date override must not fall back to a recurring template, and an unpublished draft cannot replace the effective published offering. Weekend exceptions are explicit by delivery date and meal period. Menus never override automatic order deadlines or independently open order acceptance.

Implemented: `MenuSchedule` stores revisions for optional recurring weekday templates and date/meal overrides; a partial unique index prevents duplicate effective selections. Effective precedence is published date override, blocking published withdrawal, then published recurring template. Drafts never replace published selections, and empty menus cannot be published. Date menu writes are limited to tomorrow through today + 90 days; reads may inspect current or historical dates. Menu list ranges are capped at 31 dates.

Implemented: sparse `OrderingControl` records store independent kitchen/new-order/meal-period state, scoped date and slot closures, date-targeted category/product/variant closures, and exact weekend exceptions. A successful authoritative read resolves absent global overrides to documented open defaults; reads do not initialize or write the neutral `SchedulingFence`. All scheduling mutations transactionally write the stable fence, while menu publication also fences Product, Category/Ingredient, and hierarchy references. Manual closures and withdrawals are audited with internal reasons; reopening cannot override another closure or automatic cutoff. Accepted orders are not changed by these operations.

The `/api/v1/admin/scheduling` router adds 15 endpoints with existing admin auth, trusted Origin, CSRF, strict validation, ETags/If-Match for versioned mutations, atomic audit, and private no-store responses. Effective menu and operational snapshots feed the Step 22.3 engine through `schedulingAdmin.service.js`; the result remains advisory and does not reserve capacity.

## Step 22.5 — Public availability APIs, consolidated verification, and Git delivery (implemented in Step 22.5.1)

Implemented three anonymous public scheduling endpoints: status, effective next-day meal menu, and single product/variant availability. Existing catalog categories, list and detail routes now apply effective menu visibility before pagination and expose per-variant advisory eligibility. Public reads are no-store and coordinate menu/control views with a stable-fence version check; GET requests do not write that fence. Admin endpoint count and mutation security remain unchanged. Focused route and real replica-set tests cover anonymous reads, privacy projections, weekend isolation, default read-only behavior and sparse closure insertion during a coordinated read. Final suite and quality-check outcomes are recorded in the business gap analysis. The tracked `.github/workflows/backend-ci.yml` was not changed. Git delivery is not part of this implementation task.

## Step 23 — Weekly meal plans, Special Days, Special Items, and combos

Step 23.1 weekly package work is implemented on the current feature branch. The model/API contract, date semantics, verification results and remaining technical limitation are in [`03-weekly-packages-architecture.md`](./03-weekly-packages-architecture.md). It adds five administrator and three public endpoints (92 cumulative business endpoints). Focused weekly units pass; the replica-set scheduling integration file passes 15 tests; the complete coverage suite passes 351 tests across 35 files with no failures or skips. Coverage is 83.74% statements, 74.93% branches, 90.80% functions and 86.49% lines. This completes the weekly-package scope only; Special Days and Combo Offers were not started.

Implement one-time separate weekly breakfast, lunch, and dinner packages. Booking is Sunday for the upcoming Monday–Friday: breakfast follows the Sunday 21:00 cutoff and lunch/dinner follow the Sunday midnight cutoff. Customers choose an eligible dietary meal independently for each weekday. Require full online advance payment; do not offer automatic renewal, self-service skip, or rescheduling initially. Sell only when all five delivery dates are eligible. Unexpected closures require explicit administrator resolution and customer communication. Each purchase expands to five dated fulfillment obligations; payment value remains at the commercial purchase, not each fulfillment.

Special Days use next-day ordering initially; festival advance booking remains deferred. Special items may have configured date/period availability. Combo offers reference real variants and component quantities, use independent configured combo prices, expand for procurement and immutable acceptance snapshots, and initially require all components to share an eligible slot. Limited-order tags are informational unless actual per-variant/per-delivery-date capacity is configured. Cart additions do not reserve capacity; eventual acceptance must conditionally claim capacity atomically, shared across slots. No discounts or reservations are added without approved policy.

## Step 24 — Addresses and serviceability

Support at most five saved addresses, one default, checkout selection, and immutable accepted-address snapshots. Initial contract is one selected address per commercial purchase. Validate serviceability before acceptance. Delivery charges are configurable per physical fulfillment. Service-area boundaries and exact fee policy remain open; do not invent either.

## Step 25 — Multi-slot cart

Ordinary line identity is product/variant + delivery date + selected slot; quantity is mutable line data and is not part of identity. A variant may occur in multiple lines when date or slot differs. Weekly-plan and combo references have explicit identities. Revalidate cart changes and checkout for deadlines, midnight rollover, price reconfirmation, catalog/menu/control changes, component eligibility, and capacity. Never silently change a customer’s date, slot, quantity, or confirmed price. Cart additions do not reserve capacity. During closed windows, browsing remains available; retaining carts and permitting removal/reduction while prohibiting additions/increases/checkout is a recommendation pending cart-stage confirmation.

## Step 26 — Checkout, orders, fulfillments, limited capacity, and COD

Accept one idempotent commercial purchase with multiple dated/slot fulfillments, grouping lines by selected address, delivery date, and slot. At the transactional acceptance boundary coordinate catalog, menu, price, operational controls, product/combo components, and capacity; create immutable product, variant, quantity, composition, price, address, and fulfillment snapshots atomically. Use a stable coordination authority for controls that may be absent before a concurrent closure insert. Keep payment attempts linked to the purchase and fulfillment status independent. COD, cancellation eligibility, partial fulfillment/refund rules, capacity release, and payment expiry remain unapproved; do not infer policies.

## Step 27 — Payments, Razorpay, refunds, and billing

Add provider adapters, payment attempts, verified idempotent callbacks, reconciliation, refunds, and billing records. Weekly packages require full online advance payment. Ordinary COD and exact behavior when a payment attempt crosses an ordering deadline remain unresolved. Never let a late payment silently turn an expired cart into an accepted order.

## Step 28 — Administrator order and delivery operations

Implement independent fulfillment lifecycle and admin workflows for preparation, packing, dispatch, delivery, exception resolution, and customer communication. Preserve accepted records after later closures. Apply explicit admin resolution to affected obligations; implement cancellation and partial fulfillment only under approved policies.

## Step 29 — Procurement and kitchen reports

Aggregate ingredients and quantities from immutable accepted compositions, including weekly meal obligations and combo expansion. Provide date/slot preparation, packing, and delivery reports. Do not count one weekly-plan payment once per fulfillment.

## Step 30 onward — Analytics, exports, notifications, integrations, and frontend

Report separately by placement, payment, and fulfillment date. Include order totals, payments/refunds/billing, customer records, product/category/dietary filters, quantity aggregation, weekly fulfillment needs, procurement, preparation, packing, and delivery. Add authorized CSV/Excel/PDF exports where appropriate. Notifications, external integrations, and customer/admin frontend remain later approved scopes. Initial frontend freshness uses background refresh, focus refetch, and ordering-boundary refresh; server revalidation is always mandatory.

## Later owner decisions

Do not invent ordinary COD, exact delivery charges or serviceability boundaries, weekly mixed-diet pricing, partial refunds, payment expiry, cancellation eligibility, capacity release, regulatory labeling, or detailed closed-cart behavior. Special-event advance booking remains deferred. Menu changes after weekly purchase and procurement composition snapshot timing are also policy inputs for Step 23. The recommended primary-category hide behavior—hiding the primary path while allowing an independently visible promotional placement to remain discoverable—is implemented as an interpretation in Step 22.2.1 and requires owner verification.

# Step 23.2 implementation status: Special Days and delivery-date seasonal eligibility are implemented; event collections reuse catalog projections and ordinary scheduling checks and do not enable advance booking. Weekly package archive replacement now uses a partial unique index on nonarchived definitions. See `03-weekly-packages-architecture.md` and `04-special-days-seasonal-availability-architecture.md`. Verification results are recorded in the implementation report for this batch.

# Step 23.3 implementation status: Combo Offers use existing products/variants, independent configured prices and common next-day slot evaluation. Variant/date capacity is sparse audited configuration only; no capacity is consumed or represented as remaining stock. Step 23.2 persisted regression gaps were added for large Special Day batches, event audit/concurrency, seasonal paths, weekly seasonal completeness and package index replacement. See `05-combos-and-capacity-configuration-architecture.md`; remaining scenario gaps are recorded there for Step 23.4.

# Step 23.4 final integration status: The Combo Offer pagination correctness defect and Special Day product-reference lookup/error-status defects were corrected. Final public discovery uses bounded keyset scans, exact totals and safe structural filtering. The persisted cross-module route scenario and full backend coverage suite pass: 367 tests across 37 files. Current coverage is 83.78% statements, 74.95% branches, 90.02% functions and 86.27% lines. The remaining coverage shortfalls and untested matrix cases are listed in `05-combos-and-capacity-configuration-architecture.md`. No Step 24 work has started.

## Superseding owner decision — payment model

Greenmince permanently accepts online-prepaid advance bookings only. Historical Step 26 references to COD or ordinary delivery collection are superseded. Full payment verification is required before purchase acceptance; online provider readiness must fail closed. Razorpay, webhooks and external refunds remain deferred until the approved later frontend and provider stages. Purchase expiry and reservation release remain in Step 26.5.

## Online-only checkout regression note

Weekly package eligibility no longer excludes COD because all new purchases use online prepayment. Existing package configuration, date completeness, scheduling windows, capacity attribution and accepted snapshot behavior remain in place. The final guarded backend regression passed 645 tests across 50 files with zero failures/skips in 1,828.21 seconds; aggregate statements/branches/functions/lines coverage was 85.36/78.10/91.02/87.35%. Remote CI was not run, and no scheduling quantity limit was changed.

Final regression update: after adding the concurrent financial-resolution race, the guarded suite passed 646 tests across 50 files with zero failures/skips in 1,865.31 seconds. Aggregate statements/branches/functions/lines coverage was 85.37/78.11/91.02/87.36%. This supersedes the earlier 645-test result above.
