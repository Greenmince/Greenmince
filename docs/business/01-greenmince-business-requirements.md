# Greenmince Business Requirements

**Status:** Authoritative revised business requirements for ordering and delivery planning. This document records confirmed requirements and explicitly labels owner decisions that remain open. It does not assert that planned capabilities are implemented.

**Business timezone:** `Asia/Kolkata` for all order-window, delivery-date, cutoff, and customer availability decisions. Server time is authoritative.

## Step 24 owner-approved address and delivery decisions (supersedes earlier assumptions)

Homepage, catalog, scheduling and promotional browsing remain public and do not require a location. Initial delivery-location selection is optional; choosing a location requires customer authentication. Customers need not save an address to browse. Future checkout requires an explicitly selected saved address with complete manual details and customer-confirmed map coordinates. Anonymous location selection is not part of the approved journey.

Customers may save at most five Indian addresses, with exactly one default when any exist. The first address is default; deleting the default deterministically selects the oldest remaining address. Address choice and serviceability are separate. No address is considered serviceable merely because it was saved.

Delivery coverage, hub coordinates, supported PIN codes, maximum distance, availability and distance-based pricing are dynamic administrator configuration implemented in Step 24.2.1. No production values are configured or approved. Earlier fixed five-kilometre free and ten-kilometre maximum assumptions, hardcoded prices and straight-line distance as authoritative commercial distance are superseded. Future authoritative distance uses Google Maps road distance through a provider-independent backend boundary. Live Google Maps integration is deferred until frontend development; no provider outage may be treated as free or serviceable.

Delivery charges apply per physical fulfillment group (delivery date, slot and selected address). Weekly packages use one address across five delivery groups. Accepted purchases retain immutable address and commercial snapshots. Address edits/deletion, hub or pricing changes must not silently alter accepted purchases; future cart selections require revalidation and explicit customer reconfirmation where affected.

## Step 24.2.1 backend delivery foundation status

The backend now supports one administrator-configured delivery hub, enabled PIN-code policy, maximum road-distance policy and inclusive upper-bound pricing slabs. No production hub/PIN/distance/fee values are configured by this implementation. Administrator preview accepts explicitly hypothetical distances only; customer estimates obtain distance only through the server-side provider boundary. Until an authoritative provider is configured, customer estimates fail closed as verification unavailable. Customer estimates are advisory and do not reserve capacity or guarantee purchase acceptance. Live Google Maps/Routes, checkout, accepted delivery charges, order snapshots and fulfillment remain unimplemented.

## 1. Product and category scope

The catalog is administrator-managed and extensible. The offerings below are initial examples and default selling quantities, not schema enums or a closed product list. Administrators must be able to create categories, products, variants, and selling quantities without source-code changes.

| Offering family | Initial examples and variants                                                                      | Initial selling quantity |
| --------------- | -------------------------------------------------------------------------------------------------- | ------------------------ |
| Meals           | Breakfast, lunch, dinner; vegetarian and non-vegetarian options; daily and weekly purchase choices | Administrator-configured |
| Cut fruits      | Mixed cut fruits                                                                                   | 150 g                    |
| Cut vegetables  | Individual cut vegetables                                                                          | 250 g                    |
| Cut vegetables  | Grated coconut, ginger, peeled garlic                                                              | 100 g                    |
| Batters         | Idli batter, dosa batter                                                                           | 500 ml                   |
| Salads          | Vegetable, chicken, egg salads                                                                     | 150 g                    |
| Thoran          | Cabbage, beetroot, padavalam, beans, other varieties                                               | 250 g                    |
| Mezhukku        | Potato, pavakka, payar, kovakka, chenna, other varieties                                           | 250 g                    |
| Mixed cuts      | Sambar, aviyal, kuruma, theeyal, erisseri, other curry preparation mixes                           | 250 g                    |

Thoran and Mezhukku are ready-to-cook products. A single prepared vegetable can use the existing prepared-ingredient type; a mixture can use ingredient-kit according to its composition. Product types describe stable product characteristics, not ordering policy or category names.

## 2. Merchandising and category behavior

Administrators need Special Days and festival groupings (including Onam, Vishu, Diwali, and Christmas), Special Items, seasonal products, limited-order products, Combo Offers, Kids Zone, and future custom categories. These are merchandising use cases and may change over time.

Category hierarchy is limited to two levels. Each product has one required primary category and may have multiple additional promotional placements. Primary placement is not duplicated by promotional placement. Category presentation uses controlled styles such as regular, festive, promotional, kids, and seasonal; arbitrary HTML, CSS, scripts, and unrestricted remote asset URLs are prohibited. Category metadata supports bounded display ordering, featured state, descriptive merchandising fields, safe asset metadata, and independent customer visibility and order acceptance. Actual image upload and festival booking windows are outside this catalog batch.

Products and selling variants need order acceptance/temporary unavailability controls separate from active, inactive, and archived lifecycle. A temporarily unavailable active product remains visible unless another visibility rule hides it. Limited-order tags are descriptive; configured capacity is measured in selling packs or servings per variant and delivery date, shared across slots. Cart additions do not reserve capacity; future acceptance/reservation must enforce capacity transactionally.

Four fixed ordering policies are Regular, Breakfast, Lunch, and Dinner. A product may restrict delivery slots without expanding the slots allowed by its policy. Breakfast uses Morning only, Lunch Noon only, and Dinner Evening only. Regular products use a nonempty configured subset of Morning, Noon, and Evening. Do not infer policy from category names or slugs. Dietary classification supports vegetarian, non-vegetarian, egg, and unspecified; unspecified is for incomplete drafts. Separate dietary meal products; variants remain selling quantities.

## 3. Regular ordering and delivery

Regular purchases are only for the next calendar delivery date. Ordinary products cannot be scheduled for arbitrary future dates and cannot be ordered for same-day delivery. Weekly meal purchases are the explicitly separate multi-date capability. Special-event advance booking has no approved policy yet.

Every day, regular ordering opens at 15:00 inclusive and closes at midnight exclusive. At exactly midnight, ordering is closed; at exactly 15:00, it may open if eligible. No same-day or arbitrary future delivery date is accepted for ordinary products. At 21:00, Breakfast and Morning-slot selection close; other eligible products remain orderable until midnight. The backend uses server-authoritative `Asia/Kolkata` time.

Delivery slots are fixed initially:

| Slot    | Business-time range |
| ------- | ------------------- |
| Morning | 7:00 AM–9:00 AM     |
| Noon    | 12:00 PM–2:00 PM    |
| Evening | 4:30 PM–6:30 PM     |

Slots are delivery windows, not ordering windows. A product may reduce the otherwise eligible slot set. A selected slot is stored per purchase line/fulfillment; one cart/purchase may contain multiple slots.

## 4. Meal periods

Breakfast can be ordered from 3:00 PM inclusive until 9:00 PM exclusive. It is delivered the next morning from 7:00 AM to 9:00 AM. At exactly 9:00 PM it is closed, including for existing cart lines. Other eligible products remain orderable until midnight. The customer-facing state at and after the cutoff must identify breakfast as closed.

Lunch and dinner can be ordered from 3:00 PM inclusive until midnight exclusive. Lunch is delivered 12:00 PM–2:00 PM; dinner is delivered 4:30 PM–6:30 PM. All boundary comparisons are explicit: opening uses `now >= opensAt`; closing uses `now >= closesAt` to reject.

Meals are delivered Monday through Friday by default. Eligibility uses the delivery date's weekday. Sunday ordering for Monday and Thursday ordering for Friday are valid; Friday ordering for Saturday and Saturday ordering for Sunday are unavailable by default. Weekend meals are hidden by default; an administrator may enable a specific delivery date and meal period. An exception never bypasses clock windows or global controls.

Regular non-meal products may be delivered on all seven days unless explicitly disabled or otherwise ineligible.

## 5. Non-meal slot rules

From 3:00 PM inclusive until 9:00 PM exclusive, regular non-meal products may use Morning, Noon, and Evening slots, subject to product restrictions and operations. From 9:00 PM inclusive until midnight exclusive, only Noon and Evening are eligible; Morning is unavailable. These are server-computed candidates. Checkout must revalidate the chosen slot and may not silently change it.

Special Days and Special Items use next-day ordering initially. Festival advance booking is deferred. Special items and combos inherit the intersection of their component date, ordering, and slot eligibility. A combo references real product variants and component quantities; initially all components must share one eligible delivery slot.

## 6. Weekly meal plans

Daily meal and weekly meal prices are administrator-configurable; Rs. 75 daily and Rs. 350 for a five-day package are illustrations only. A five-day plan creates five date-specific fulfillment obligations for the applicable Monday–Friday delivery dates. It is a plan purchase with explicit fulfillment records, not an ordinary product variant with quantity five. Initial recommendation: a one-time purchase; no automatic recurring billing.

Provide separate weekly Breakfast, Lunch, and Dinner packages, purchased once with no auto-renewal. Booking for the upcoming Monday–Friday occurs Sunday: weekly Breakfast follows the Sunday breakfast cutoff; weekly Lunch and Dinner follow the Sunday general cutoff. Customers select an eligible dietary meal independently for each weekday. Require full online advance payment. Do not provide self-service skips or rescheduling initially. Sell only when all five delivery dates are eligible. An unexpected closure requires explicit administrator resolution and customer communication. Weekly prices are administrator-configured; no mixed-diet package pricing is fixed here. A combined package is not approved for initial implementation.

## 7. Operational controls and precedence

Operational controls cover global kitchen operating state, global acceptance of new orders, breakfast/lunch/dinner service, dynamic categories, products, variants where a real need exists, specific delivery dates, weekend meal overrides, delivery slots, and limited-order availability. Distinct states have distinct meaning:

- **Kitchen operating state:** whether preparation/fulfillment can operate for a scope/date.
- **New-order acceptance:** whether new purchases may be accepted. Closing this does not cancel accepted purchases.
- **Publication state:** whether a category/product/variant is customer-visible in the catalog.
- **Temporary availability:** whether a published item can be selected for a particular date/time/slot.
- **Archival:** removal from future catalog use; accepted snapshots remain intact.
- **Fulfillment state:** progress of an already accepted date/slot obligation.

Controls include independent global kitchen operating and new-order acceptance switches; meal-period, category, product, and variant controls; date-specific slot closures; and planned future delivery-date closures with configurable scope. Warn 30 minutes before applicable opening and closing deadlines. Require a short reason for manual closures and audit every manual control change; keep internal reasons separate from customer messages. Manual enabling cannot extend automatic deadlines. Precedence is hard automatic deadline, global state, delivery-date closure/exception, lifecycle/visibility, primary category and ancestor restrictions, product/variant state, meal/slot and component restrictions, then capacity. Promotional category restrictions affect only that placement; they do not disable primary placement. A primary category or ancestor order closure applies regardless of promotional placement. Preserve accepted orders; affected fulfillments require explicit admin resolution.

## 8. Availability status contract

Backend-derived status may report kitchen open/closed, ordering opens at 3 PM, ordering closed, closing soon, breakfast closing soon/closed, morning slot unavailable, weekend meal unavailable, temporary product unavailability, limited-order information/capacity outcome, and special-event availability. Warn 30 minutes before applicable opening and closing deadlines. Responses use stable machine-readable reason codes, authoritative evaluated/open/close timestamps, and safe customer messages. Frontend freshness should use background refresh, refetch on focus, and ordering-boundary refresh; real-time notification is deferred. Backend revalidation remains mandatory. Regular windows are calculated on request; no cron job is needed to flip their state.

## 9. Prices, combos, and accepted records

Ordinary new purchases use current catalog variant prices. Any cart price change requires explicit customer reconfirmation; never silently replace a confirmed amount. Money is integer paise. Weekly package and combo prices are independently administrator-configured. Accepted order and fulfillment records snapshot immutable product/variant display identity, price, quantity, composition needed for downstream operations, combo expansion, delivery date/slot, and address. Catalog edits cannot change accepted records.

Combos reference real product variants with component quantities and an administrator-configured combo price. Limited capacity is per variant and delivery date, measured in packs/servings and shared across slots. A cart addition does not reserve capacity; future acceptance must enforce it atomically. Exact capacity release behavior is a later policy.

## 10. Cart, address, checkout, and fulfillment contract

Ordinary cart line identity distinguishes product/variant, explicit delivery date, and delivery slot; quantity is mutable line data, not part of line identity. Weekly package and combo references and their offering identities are explicit. The same variant may occur on multiple ordinary lines for different slots, while capacity aggregates across slots and offering types by product/variant/date. Cart selections survive expiry and temporary unavailability; customers may reduce or remove them while ordering is closed. Additions, increases and changes creating demand require current eligibility. Expired daily selections move only through explicit preview and confirmation to the currently applicable next-day date; expired packages require a new complete week and expired combos a fresh selection. Never silently change date, slot, quantity, composition, or acknowledged commercial details.

Customers may save at most five addresses, set one default, and use one owned saved address across a cart. Cart address selection is optional while shopping; an explicit cart selection takes priority, otherwise the default may be used unless the customer explicitly cleared selection. Checkout validates serviceability. Delivery charges are configured per physical fulfillment group (address/date/slot), including each weekly delivery date. Changes to address, group composition, configuration or amount require fresh verification/review. Cart quotes are advisory and cannot promise serviceability or final fees. Accepted purchase/fulfillment records retain immutable product, variant, composition, price, and address snapshots.

Model one commercial purchase with one or more date/slot fulfillment obligations. It supports ordinary next-day multi-slot purchases and weekly plans across dates. Payment attempts link to the commercial purchase; payment state and fulfillment state are independent. Define partial fulfillment/cancellation policies before exposing them. Order acceptance is idempotent. Limited-capacity checks and acceptance commit atomically; read-only availability is advisory and cannot reserve capacity.

## 11. Reporting and exports

Future admin reporting distinguishes placement date, payment date, and fulfillment delivery date. It includes daily order count/value, amounts received, pending payments, payment/refund and billing records, customer records, daily/weekly history, product/category filters, quantity aggregation, vegetarian/non-vegetarian/egg filtering, date/slot filtering, weekly meal fulfillment needs, ingredient procurement aggregation, kitchen preparation totals, packing, and delivery reports. Weekly-plan payment is counted once on the commercial purchase, not once for every fulfillment. Excel/CSV/PDF export formats are selected per report need and must preserve authorization and privacy controls.

## 12. Security and concurrency requirements

Existing authentication and catalog protections remain. Checkout acceptance must atomically coordinate against global closure, category/product/variant changes, menu/date/slot changes, limited-capacity claims, price and component changes, and payment attempts that cross a deadline. Reuse the catalog MongoDB transaction runner and reference-fencing approach where sound, adding fences for new mutable eligibility authorities. Read-only eligibility is not proof that an item remains acceptable at commit. Use idempotency and immutable accepted snapshots. Do not implement checkout, payment, or reservations as part of this specification task.

## 13. Later-stage policies deliberately left open

1. Special-event advance booking: Special Days use next-day ordering initially; festival advance booking is deferred.
2. Exact delivery charges and serviceability boundaries.
3. Ordinary COD, partial refunds, payment expiry, cancellation eligibility, and capacity release behavior.
4. Whether future combined weekly packages or custom weekly price tiers are desired.
5. Regulatory dietary/allergen labeling and review ownership.
6. Provider terms and permitted retention of routing-derived information, plus any business-approved delivery-quote lifetime. The cart uses a provisional short technical freshness cap; this is not an approved commercial quote lifetime.

Cart retention, reduction/removal while closed, explicit expiry handling and delivery grouping are approved and implemented. Final purchase acceptance remains Step 26.
