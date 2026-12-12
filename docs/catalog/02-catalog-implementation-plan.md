# Catalog Implementation Plan

## Step 21.2 - Category and ingredient foundation

Approved implementation files and responsibilities:

```text
Greenmince_Backend/src/
  app.js                                      # mounts admin catalog only when auth is enabled
  constants/catalog.constants.js             # product types, dimensions, units, limits and audit allowlists
  models/Category.js                          # category constraints, indexes, optimistic version
  models/Ingredient.js                        # canonical dimension, permanent usage marker and fence
  models/Product.js                           # products, food info, embedded variants/composition
  models/AuditLog.js                          # additive catalog event/target/metadata constraints
  routes/catalog/adminCatalog.routes.js       # administrator catalog endpoints and middleware
  controllers/catalog/catalogMasters.controller.js # HTTP translation and ETag/version response
  validations/catalog/catalogMasters.validation.js # strict Zod bodies, query, ID and If-Match
  modules/catalog/catalogMasters.service.js   # transactional create/update/lifecycle, references, audit
  utils/catalog/catalogRules.js               # stable normalization, slug, exact decimal conversion, search
  utils/catalog/catalogReferences.js          # product-write category/ingredient conditional fences
Greenmince_Backend/tests/
  unit/catalog/catalogRules.test.js            # normalization, measurement, validation, local model invariants
  integration/catalog/catalogMasters.integration.test.js # endpoint, audit, reference, auth and race coverage
```

Step 21.2 created no empty product/public route placeholders. Product persistence was included so actual references could guard category/ingredient lifecycle. Step 21.3 now supplies the product and public workflows below. Category image metadata exists in the model but cannot be set through the admin API; product/category image attachment waits for trusted provider integration.

### Implemented in this batch

- Category and ingredient schemas, strict indexes, Unicode normalized names, inactive creation defaults, immutable slug and canonical ingredient unit.
- Product schema with approved types, category reference, provider-neutral image asset metadata, food information, embedded variants and composition, exact quantity/base units, local sellability checks, limits and unique embedded IDs/SKUs/ingredient references.
- Product reference fences: shared category/ingredient helpers increment internal counters in the same transaction; ingredient references permanently set `hasBeenReferenced`. Step 21.3 product writes require active referenced masters when making a product or variant sellable.
- Six category and six ingredient administrator routes, strict validation, safe response projections, pagination/search/sort, lifecycle guards, version preconditions, admin-context session/role authorization, Origin/CSRF, and auth-disabled route omission.
- Catalog AuditLog allowlists are additive; successful master mutations and audit appends are transactional. Audit failure rolls back mutation.
- Model/unit and database-backed endpoint/security/concurrency tests use the current exact isolated replica-set guard without weakening it.

### Acceptance and verification

All 12 endpoints must pass CRUD/lifecycle/precondition, invalid input, projection, authorization, reference, audit rollback and concurrency tests. Confirm active-product category deactivation and archival guards; active sellable product ingredient deactivation and any non-archived ingredient reference archival guards. Archived detail remains reachable only through admin ID lookup; archived records are omitted from default lists and included with explicit `includeArchived=true`. Verify immutable slug/ingredient dimension and reference fences against persisted documents. Run project quality checks, focused catalog tests, the full sequential database-enabled coverage suite and offline registry audit as requested in the task. Report actual counts, skipped tests and coverage; no claim is made until measured.

## Step 21.3 - Product, variant and public catalog workflows (implemented)

Implemented product create/read/update/list/status/archive and individual variant create/update/status/archive operations; strict product validation; server UUID and collision-safe immutable slug creation; category assignment and product type transition policy; reference checks against real masters; price/quantity/composition validation; food/image projections; explicit admin/customer projections; product audit; and public category/product APIs. Product creation accepts up to five optional initial inactive variants; individual variant operations are the normal bounded mutation path.

Product mutations use the shared transaction runner and the Step 21.2 master fence helpers. Each transaction reloads by the original expected product version, fences old/current/new category and ingredient references in deterministic category-then-ingredient order, checks current master state and dimensions, sets permanent ingredient usage markers, saves with optimistic concurrency, and appends audit atomically. Retries retain the original client version. Variant audit target IDs are bounded `<productObjectId>_<variantUUID>` strings supported by the existing AuditLog schema.

Public eligibility is applied in the aggregation before pagination counts and page slicing: active non-archived product, active non-archived category, at least one eligible active non-archived variant, and valid active ingredient composition. Public reads expose no composition, SKU or admin audit/version/fence data. Customer food information is projected explicitly; unknown allergen declaration remains unknown and is not rendered as allergen-free. Future order creation snapshots product/variant and recipe values.

Implemented product-layer files and responsibilities:

```text
src/validations/catalog/catalogProducts.validation.js # strict admin/public product, variant and query contracts
src/modules/catalog/catalogProducts.service.js         # product/variant lifecycle, references, transactions and audit
src/controllers/catalog/catalogProducts.controller.js  # admin HTTP translation, ETags and success responses
src/modules/catalog/catalogPublic.service.js           # eligibility aggregation, pagination and public projection
src/controllers/catalog/catalogPublic.controller.js    # public read response translation
src/routes/catalog/publicCatalog.routes.js             # unauthenticated read-only catalog routes
src/routes/catalog/adminCatalog.routes.js              # product and variant routes under existing admin middleware
src/utils/catalog/catalogTransactions.js                # shared bounded MongoDB transaction runner
src/utils/catalog/catalogReferences.js                  # deterministic master reference fences
src/utils/catalog/catalogRules.js                       # shared slug, normalization and exact quantity rules
```

Initial product creation permits at most five optional variants to keep JSON bodies bounded; the approved product maximum remains 50 including archived variants, managed through individual variant operations. Product and public catalog behavior is covered by the database-backed catalog integration suite and strict Zod unit tests.

## Step 21.4 - Integration, security and regression verification (completed)

Verified all 25 catalog routes, administrator auth/CSRF and auth-disabled mounting, strict request validation, lifecycle protections, optimistic versions/ETags, transactional audits, public eligibility/projections, CI discovery and guarded database cleanup. Added four database-backed races: ingredient deactivation against product activation; ingredient deactivation against variant activation on an active parent; concurrent normalized-name product creation plus slug collision allocation; and same-version updates targeting different variants. Existing category deactivation/archive, ingredient archive/dimension and audit rollback cases remain covered.

Findings corrected in this step: admin catalog responses now use private no-store cache headers; CORS exposes ETag to already-allowed browser origins; public eligibility filters malformed canonical quantities and invalid selling price/quantity representations defensively; and product status/display-order listings have a matching compound index. No authentication behavior, CI, dependency, or test guard changes were required. The default Vitest forks pool remains affected by the known Windows EPERM issue; the established single-worker threads pool was used.

Verification completed: focused catalog and CORS tests passed 56/56 across four files. Full database-enabled coverage suite passed 281/281 across 29 files with zero skips. Coverage: 83.61% statements, 76.42% branches, 91.47% functions and 86.42% lines. `npm run lint`, `npm run format:check`, `npm ls`, `npm audit --audit-level=high --offline=false` (zero vulnerabilities) and `git diff --check` passed. The previous 275-test baseline is exceeded by the four new race tests, malformed persisted-composition regression and variant audit-target regression. Coverage targets of 90% statements, 85% branches and 90% lines remain aspirational and are not met. Verification used the exact guarded `greenmince_auth_test` database on a task-owned one-member loopback replica set; cleanup was restricted to that process/data path. These checks do not establish production-scale query performance or production readiness.

## Step 21.5 - Delivery preparation

Review final diff, status, dependency diff, test/CI outcome and branch/base. Prepare commit/PR summary only. Commit, push, PR and merge require later explicit owner authorization; none occurs automatically.

## Test database and safety

Reuse `tests/fixtures/auth/testDatabase.js` unchanged. It requires test mode, explicit `AUTH_TEST_MONGODB_URI`, loopback `127.0.0.1`, the exact `greenmince_auth_test` database and one-member `greenmince-test` replica set, validates live topology before cleanup, and drops only that database. Catalog suites call the same guard and must fail rather than skip when `REQUIRE_AUTH_DB_TESTS=true`. Run database suites sequentially because they share that database. Never use `MONGODB_URI`, Atlas, app databases or production services. Start a fresh disposable local replica set for verification and stop/remove only resources created for that run.

## Approved architectural decisions

1. Flat categories, one category/product reference, no lifecycle cascade; category/ingredient guards match the approved active/all-reference rules.
2. Product types are meal, ingredient kit, prepared ingredient and cut fruit. Meal includes cooked individual dishes and combinations. Meal periods belong to scheduling.
3. Every sellable variant of all product types needs composition; incomplete inactive drafts may omit it.
4. Variants are embedded and bounded at 50 including archived entries; composition is capped at 50 rows/variant. Individual variant endpoints avoid large product requests.
5. Canonical measurement is mg/uL/each; serving is an independent positive whole unit. Decimal strings convert through exact integer arithmetic. Bounds and field sizes are recorded in the architecture document.
6. All new categories, ingredients, products and variants start inactive. Status is never client-controlled on create.
7. Strong `If-Match: "<safe integer>"` is mandatory on every update/status/archive operation; missing 428, malformed 400, stale 409. Internal fences are independent from `__v`.
8. Master changes and catalog audit append are transactional. Audit failure aborts the change. No external I/O occurs in transactions.
9. Future product writes fence all affected master references in their own transaction and permanently mark ingredients as used. Reads alone do not prevent write skew.
10. Images require trusted provider asset identity; no arbitrary URL attachment/fetch or upload in this phase.
11. Food information is bounded and explicit. Unknown allergen status remains distinct from an administrator declaration; recipe contents do not infer allergen-free status.

## Step 21.3 - Product, variant and public catalog workflows (implemented)

Product service input rows use `{ingredientId, amount, unit}` and persist `{ingredientId, quantityBaseUnits}` after exact decimal-string conversion. Product quantity is `{amount, unit, baseQuantity, baseUnit}`; servings use integer serving units without mass conversion. Public aggregation joins category and referenced ingredient documents and applies eligibility before pagination. Product writes use targeted old/new reference plans and reuse `fenceCatalogReferences`, which orders unique master IDs deterministically. Audit appends share the business transaction; failure rolls back product changes, fences and usage markers.

Step 21.4 must run the full database-enabled suite and explicitly exercise category deactivation/archive against product activation/create/reassignment, ingredient deactivation/archive against activation/composition writes, and ingredient dimension mutation against first reference. Verify public aggregation eligibility using persisted malformed/ineligible records, plus audit rollback and reference-fence rollback. No dependency, CI, environment, provider or authentication behavior change was made in Step 21.3.
