# Step 30 — Reports and analytics

## Owner decisions and milestone context

Approved decisions recorded for Step 30:

- **R30-01:** repeat customer means at least two accepted purchases by the selected period end and at least one accepted purchase during the selected period; later purchases cannot change an earlier period's classification. Implemented in Step 30.3–30.4.
- **R30-02:** bounded synchronous CSV exports are approved for Steps 30.3–30.4.
- **R30-03:** XLSX and PDF are deferred.
- **R30-04:** asynchronous workers and export persistence, ownership, expiry, and retention are deferred.
- **R30-05:** historical category reporting is deferred; current catalog categories are not substitutes for absent immutable historical attribution.
- **R30-06:** delivery timeliness is deferred until authoritative completion-time and delivery-window semantics are established.
- **R30-07:** existing financial and operational authorities are preserved; unavailable amounts remain unknown.
- **R30-08:** coverage targets remain 90% statements, 85% branches, 90% functions, and 90% lines; remaining numerical coverage work belongs to Step 32.

Step 29 received owner-confirmed functional acceptance after PR #10 and its feature, pull request, and merged-main GitHub Actions checks passed. No exact final Step 29 numerical coverage or test inventory is asserted here. The project owner confirmed Step 30 was successfully merged through PR #11. The exact final corrected regression inventory, numerical coverage, and merged-main workflow result are not independently supplied and are not asserted here. Step 27 live payments, statutory billing, and refunds remain deferred; Step 31 provider integrations remain partially deferred; Step 32 integration, performance, and numerical coverage review remain pending; AUD-26-04 remains open.

## Step 30.2 API contracts

All three endpoints require existing administrator authentication and send `Cache-Control: private, no-store` and `Pragma: no-cache`. Query schemas are strict. Responses include normalized filters and `asOf`. Each request reads its collections in one MongoDB snapshot transaction. Product pages use independent snapshots per request; the cursor binds report type and normalized filters, but does not claim cross-page snapshot isolation.

### Dashboard

`GET /api/v1/admin/reports/dashboard` accepts optional paired `from` and `to` IST business dates. With neither supplied it uses the current IST day. Ranges are inclusive and capped at 31 dates.

Purchase metrics use `Order.createdAt` converted to an Asia/Kolkata business date; fulfillment workload uses `Fulfillment.deliveryDate`. Current purchase and payment state buckets are as observed at `asOf`, not reconstructed historical end-of-day states. Purchase counts are parent records. Fulfillment counts are separate obligations. Accepted means online payment state `captured` and current parent state in `confirmed`, `in_progress`, `completed`, `partially_completed`, `cancelled`, or `closed_unfulfilled`; terminal purchases remain accepted when their accepted payment authority remains captured. Pending, failed, expired, and unpaid work is not accepted.

Commercial values come from immutable order financial snapshots and durable `FinancialAdjustment` records. Original merchandise, delivery fees, and commercial total are separate. Unknown delivery fees and totals remain `null`; adjustments above original commercial value fail closed. Capture evidence comes from captured/reconciliation Payment records with verified amounts and from verified `late_capture_reconciliation` PaymentEvents, deduplicated by order/payment identity. Captures are not conditioned on commercial acceptance. Pending refund values come only from `pending_execution` obligations. Completed refunds and net received remain explicitly unavailable.

Fulfillment output reports all current state counts, accepted operational obligations by state, and explicit unpaid Planned and Voided counts. Out for Delivery remains distinct from Delivered. Fulfillment totals are never presented as purchase totals.

### Sales

`GET /api/v1/admin/reports/sales` requires `from` and `to`, accepts `groupBy=day|week` (default `day`), and caps ranges at 31 inclusive dates. Weekly groups begin Monday and are clipped to the selected range. Zero-activity groups are returned.

The report separates four time bases:

- Accepted commercial activity: `Order.acceptedAt`; accepted purchase count, immutable original merchandise/delivery/commercial values, and once-per-purchase daily, weekly-package, and Combo line values.
- Verified captured payment evidence: `Payment.capturedAt`; captured/reconciliation payments require verified amount evidence. Payment events provide a consistency fallback/deduplicated source: normal `capture_verified` uses `occurredAt`, and verified exceptional late captures use `PaymentEvent.authoritativeAt`, each with `verifiedAt` and a safe integer amount. Missing capture timestamps are not replaced with creation, verification, or discovery times; the response carries a separate missing-timestamp count and unknown amount unless an authoritative capture event supplies the date.
- Financial adjustments: `FinancialAdjustment.occurredAt`; payable, merchandise, and delivery reductions are separate.
- Pending refund obligations: `RefundObligation.createdAt`; only current `pending_execution` obligations created in the period are counted. This is not a historical outstanding balance or completed refund series.

Weekly packages and Combos are counted once at their independent commercial line value. Delivery fees remain separate from merchandise sales. This is an operational report, not statutory accounting, settlement, or profit-and-loss output.

### Product performance

`GET /api/v1/admin/reports/products` requires `from` and `to`, accepts `groupBy=day|week`, canonical `slot`, exact ObjectId `productId`, UUID `variantId` (requires `productId`), `offeringType=daily|weekly|combo`, `limit` (default 20, max 100), and an opaque cursor. The cursor binds report type, normalized filters, and period/product/variant ascending ordering. It uses scheduled fulfillment delivery business dates and clips weekly output periods to the request.

Product and variant IDs define identity. Embedded and purchase-bucket snapshots are resolved through `expandPurchaseSnapshots` in explicit partial-date mode; selected references are validated while unrelated weekly bindings outside the selected dates remain valid. No current catalog reads are used. Historical labels are sorted unique sets, with the lexicographically smallest label selected for display. Categories are explicitly unavailable.

Quantities are source-level original accepted demand, cancellation quantity, other terminally removed quantity, remaining obligation, delivered quantity, and daily/weekly/Combo source totals. Weekly quantity is taken from each selected date's fulfillment source. Combo quantity belongs to component demand. Cancelled and closed-unfulfilled fulfillment statuses move un-cancelled remainder to `otherwiseRemovedQuantity`; they do not imply delivery. Retries are not counted as purchases or new sources. A product/variant with conflicting historical base units fails closed.

Daily line revenue and weekly date allocations are attributed only from immutable commercial line values and exact weekly date allocations. Cancellation reductions use immutable line cancellation quantities and the stored daily/weekly allocation. Delivery-event adjustments remain unallocated at the product level and mark affected groups partial. Combo component revenue is unavailable. Mixed groups return the known attributed subtotal with a `partial` state and explicit unavailable reasons; they do not represent that subtotal as complete revenue. Missing or inconsistent allocation data fails closed or is explicitly unavailable.

## Bounds, indexes, and consistency

The initial hard limits are 5,000 purchase candidates, 2,000 fulfillment candidates, 20,000 supporting records per source, 100,000 processed product items, 25,000 product groups, 64 MiB BSON per read and aggregate supporting set, and 10-second database operation limits. Reads use bounded Mongo cursors, deterministic sorting, and explicit resource errors. There is no successful partial aggregate or silent truncation. Paise and quantity totals use checked safe-integer operations.

Existing order creation-date/state indexes, the fulfillment date/slot/status operational index, order payment/adjustment/refund timelines, and purchase-owned snapshot bucket index are reused where they match query shapes. No new indexes were added. There is no verified explain-plan or benchmark evidence for the new cross-event date queries; in particular global capture-time filtering and adjustment/refund date grouping may need indexes after query-plan and volume review in Step 32. Limits and timeouts are safeguards, not measured performance claims.

Only reporting read paths and app registration were changed. No purchase-write schema, snapshot-write comparison, lifecycle authority, or financial model changed. Fixtures use the existing preparation and persistence workflow, and the persisted test validates its payment candidate against the model before seeding verified state.

## Security and privacy

Administrator authorization is mandatory. No report exposes customer snapshots, contact details, addresses, provider payloads, internal credentials, or private operational notes. Responses are private/no-store. Filters reject unknown fields and malformed or duplicate values. Database inconsistencies, arithmetic overflow, and configured resource bounds fail explicitly.

## Verification and deferred work

Step 30.2 focused reporting unit coverage passed 16 tests across three files. After Step 30.3–30.5 focused verification, the reporting unit suite passes **31 tests across four files**. The two persisted scenarios use workflow-persisted purchases and model-validated payment/cancellation/adjustment/refund evidence. They cover historical bucket-backed product snapshots, customer history calculations, delivery status and completion, all five JSON report routes and all five CSV report types through the real administrator router. Route checks assert admin success, anonymous/customer-context rejection, private/no-store headers, PII exclusion, financial CSV/JSON parity, and unchanged collection counts. The scenarios were syntax-checked but not run locally; they await the guarded GitHub Actions replica-set environment.

## Step 30.3–30.4 API contracts

The following additions use the same administrator-only router, strict Zod filters, private/no-store headers, Asia/Kolkata date bounds, and snapshot transaction pattern as Step 30.2.

### Customers

`GET /api/v1/admin/reports/customers` accepts optional paired `from` and `to`, defaulting to the current IST business date. Registration counts use current retained `User` records with `role=customer` and `User.createdAt`; inactive customer accounts remain counted. Deleted or unavailable historical accounts cannot be reconstructed. No customer identifiers or personal details are returned.

Purchasing uses the accepted online purchase predicate and `Order.acceptedAt`, never fulfillment or payment-attempt counts. Active purchasing customers have at least one accepted purchase in range. R30-01 repeat customers have at least two accepted purchases at or before the selected range end and at least one in range; later purchases are excluded. First-time purchasers have their earliest accepted purchase in range. First-time and repeat classifications can overlap. Repeat rate is repeats / active purchasers; frequency is accepted purchases / active purchasers. Ratios use six decimal places. Average adjusted commercial order value uses current durable `FinancialAdjustment` payable reductions on the accepted cohort, null when any cohort order value is unknown, and integer paise rounded half up. It is observed at `asOf`, not historically reconstructed.

Historical purchase lookup is batched for only active purchaser IDs and capped at 20,000 records; active purchases cap at 5,000 and relevant customer/account counts at 20,000. Exceeding any bound fails explicitly. The query uses existing customer history indexes, but their `createdAt` keys do not directly cover the `acceptedAt` predicate; query-plan and volume verification is deferred to Step 32.

### Deliveries

`GET /api/v1/admin/reports/deliveries` requires `from` and `to`, accepts `groupBy=day|week`, canonical `slot` and `status`, `limit` (default 20, max 100), and a cursor bound to report type, normalized filters, and ordering. Monday-start weeks are clipped to the requested dates. Groups use scheduled fulfillment date and canonical slot order. They report current lifecycle counts at `asOf`, including explicit accepted status counts and nonaccepted planned/voided counts. Parent purchase state establishes acceptance; planned and voided records are not accepted obligations. Fulfillment records, not transition events or retries, are the unit counted.

Unfiltered completion rate is delivered accepted obligations / all accepted obligations, including cancelled and closed-unfulfilled obligations and excluding planned and voided. A status-filtered report returns completion rate as null because its denominator would be misleading. This is a current cohort completion proportion, not timeliness or a finalized success rate. Customer address/contact and private delivery details are not projected.

### Synchronous CSV exports

`GET /api/v1/admin/reports/exports/:reportType.csv` supports exactly `dashboard`, `sales`, `products`, `customers`, and `deliveries`. It validates the same applicable filters as the JSON report and rejects `limit` and `cursor` for exports. Each export invokes the same calculation once in one snapshot; products and deliveries return all matching grouped rows from that calculation rather than fetching multiple JSON pages. Product/delivery pagination limits do not limit the export result; underlying report bounds still apply.

All exports use a stable UTF-8 CSV schema: `reportType,periodFrom,periodTo,dateBasis,dimension,metric,value,unit,knowledge,asOf`. Summary metrics occupy metric/value rows; grouped reports add clipped period and grouping dimensions. Paise and source quantities remain numeric values with explicit units. Unknown null values are empty with `knowledge=unknown`; sales rows preserve separate Order acceptance, authoritative capture, adjustment occurrence, and refund-obligation creation date bases. Exports do not claim tax/settlement accounting. No BOM is emitted.

CSV strings are protected before CSV quoting when they begin with spreadsheet formula characters after leading whitespace/control/BOM characters. Typed numbers remain numeric, including negative values. Commas, quotes, line breaks and Unicode are escaped as RFC-style quoted cells. Exports are assembled fully before headers are sent, limited to 5,000 data rows and 5 MiB encoded UTF-8 bytes, and fail with structured errors rather than sending partial data. Filenames are server-generated from a supported report type and normalized date range. Responses are private/no-store attachments; no file is persisted.

## Step 30 resource bounds and performance

| Resource                                                                                                               |                    Limit |
| ---------------------------------------------------------------------------------------------------------------------- | -----------------------: |
| Candidate purchases                                                                                                    |           5,000 per read |
| Candidate fulfillments                                                                                                 |           2,000 per read |
| Supporting payments, events, adjustments, refund obligations, snapshot buckets, cancellations, or historical purchases |   20,000 per source read |
| Customer account count results                                                                                         |                   20,000 |
| Expanded product source items                                                                                          |                  100,000 |
| Aggregated product groups                                                                                              |                   25,000 |
| BSON data per read and combined checked supporting set                                                                 |                   64 MiB |
| Database operation timeout                                                                                             | 10 seconds per operation |
| CSV data rows                                                                                                          |                    5,000 |
| Encoded CSV response                                                                                                   |              5 MiB UTF-8 |

The 10-second setting is per database operation, not an end-to-end report deadline. Existing indexes for order creation/customer history, fulfillment scheduled date/slot/status, payment/order references, adjustment/refund order references and snapshot buckets are reused. The new customer history filter and global payment/adjustment/refund event-time series need explain-plan and production-volume review; no speculative indexes were added and no query performance is claimed as measured.

## Verification and deferred work

Focused reporting unit tests: **31 passed across four files**. Whole-backend ESLint and Prettier, changed-document formatting, integration syntax, `git diff --check`, `npm ls --depth=0`, and `npm audit --audit-level=high` passed; the audit reported zero vulnerabilities. Runtime registration is 177 handlers. Persisted integration scenarios are not run locally and were assigned to the guarded GitHub Actions workflow. Step 30 was later confirmed successfully merged by the owner through PR #11; no final corrected regression inventory, numerical coverage, or merged-main workflow result is asserted in this record.

### Run 42 focused failure correction

GitHub Actions run 42 exposed a test expectation date mismatch in the partial-week persisted scenario. The selected product/fulfillment date was Wednesday `2026-12-16`, while the fixture explicitly stored `Order.acceptedAt`, `Payment.capturedAt`, `Payment.verifiedAt`, `FinancialAdjustment.occurredAt`, and `RefundObligation.createdAt` as `2026-12-14T05:00:00.000Z`, which is IST business date `2026-12-14`. The sales assertion incorrectly queried only the fulfillment date and expected those financial event totals there. The sales report correctly returned its zero-activity group for December 16 because each series uses its own authoritative event date. The assertion now queries only the authoritative financial event date derived from `acceptedAt` and selects the group by exact `from`/`to`; product assertions continue using the scheduled fulfillment date. No reporting runtime code or date authority changed. The corrected persisted scenario has not been rerun remotely yet.

Remaining approved deferrals: XLSX/PDF, asynchronous exports and export ownership/retention, historical category attribution, delivery timeliness, Step 27 live payment/statutory billing/refund capabilities, partially deferred Step 31 integrations, Step 32 integration/performance/coverage hardening, and AUD-26-04.
