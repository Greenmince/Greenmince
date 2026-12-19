# Step 31 — External integrations and core readiness

## Scope and status

Step 31 adds the non-live operational foundation for bounded reservation expiry. The process runner invokes the existing checkout expiry processor; it does not introduce a second expiry authority, a queue, a database model, or an API endpoint. Step 31 is not complete: live provider integration and controlled acceptance remain deferred. Step 30 was owner-confirmed successfully merged through PR #11; its exact final regression inventory, numerical coverage, and merged-main workflow results are not asserted here.

The approved sequence remains core backend, necessary non-live integration infrastructure, initial Step 32 integration/security/performance hardening, customer frontend, administrator frontend, then controlled testing of deferred live integrations. Step 27 remains deferred. Coverage targets remain 90% statements, 85% branches, 90% functions, and 90% lines. AUD-26-04 remains open.

## Existing integration inventory

| Integration           | Current foundation                                                                                                                                                                                              | Readiness and deferral                                                                                                                                                     |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redis / BullMQ        | No Redis client, BullMQ dependency, queue, or worker framework. `src/config/redis.js` is empty.                                                                                                                 | Not required for the single designated scheduler process. Do not add solely to satisfy a technology checklist. Reassess only with concrete multi-process deployment needs. |
| Authentication email  | Nodemailer SMTP transport and authentication templates in `src/services/auth/email.service.js`; validated SMTP settings in `src/config/auth/authConfig.js`.                                                     | Authentication OTP/security email is distinct from business purchase notifications. No durable business notification outbox or delivery worker exists.                     |
| Payments              | `src/modules/orders/checkout.service.js` has trusted capture and reconciliation workflows; payment models and lifecycle persistence protect durable state.                                                      | No Razorpay adapter or live request/webhook handling. Checkout defaults to provider-not-ready and remains fail-closed. Step 27 deferral stands.                            |
| Maps / serviceability | `src/modules/delivery/delivery.service.js` accepts an injected route-distance provider, validates responses, aborts after three seconds, and fails closed. Production app construction defaults to unavailable. | No Google Routes adapter, Maps frontend, or live call. Road distance remains authoritative; no straight-line fallback.                                                     |
| Google Sign-In        | `google-auth-library` and `src/services/auth/googleIdentity.service.js` verify identity claims; auth policy protects linking and verified email.                                                                | Fake-based tests exist; live identity and browser integration remain controlled later work.                                                                                |
| Media                 | Product/category models have bounded image metadata and asset references. `src/config/cloudinary.js` is empty.                                                                                                  | No media provider or upload endpoint. Any later upload must authorize the actor, validate file type/size, bind asset ownership, and define deletion/cleanup.               |
| Real-time             | No Socket.IO dependency or transport.                                                                                                                                                                           | REST and frontend query refresh/polling are sufficient for initial workflows; no current requirement warrants a real-time service.                                         |
| Observability         | Pino, `pino-http`, request IDs, safe centralized errors, credential redaction, `/api/v1/health`, `/api/v1/ready`, and process/database lifecycle handling.                                                      | No Sentry or external telemetry. Health/readiness do not expose worker state. Staging monitoring and alerting remain Step 32/deployment work.                              |

No new dependency is introduced by Step 31.2.

## Reservation-expiry runner

`src/modules/orders/reservationExpiryRunner.js` is a focused in-process scheduler around `checkoutService.processDuePurchases({ batchSize })`. Defaults are a 60,000 ms interval and batch size 100, matching the processor's maximum. Configuration is validated; interval is bounded to 1–86,400,000 ms and batch size to 1–100. Scheduling is completion-based: the next one-shot timer is installed only when the current invocation settles. A full batch does not cause an immediate drain loop.

The runner is single-use. Repeated `start()` while running and after stopping is harmless and returns false; the first start launches one immediate bounded cycle. Repeated `stop()` is safe, clears a pending timer, prevents future cycles, and returns the active invocation promise so shutdown can await it. Timer and monotonic-clock dependencies are injectable for deterministic tests. The timer is unreferenced so it does not independently keep an otherwise stopping process alive.

The runner logs nonempty processed-purchase outcome counts and duration, and logs a safe error name and duration when a cycle rejects. It does not log order IDs, customer data, raw errors, payment payloads, or credentials. A failed cycle does not change eligibility or retry a financial operation itself; it schedules the next ordinary interval unless shutdown has begun. Durable per-purchase deferral and retry state remains in checkout processing.

## Authorities and consistency

`processDuePurchases` remains the sole expiry processor. It selects bounded durable candidates using existing queue timestamps and the legacy indexed branch, then checks allocation deadlines, payment/event evidence, and purchase state. The established resolution transaction owns lifecycle transitions, exact capacity release, planned-fulfillment voiding, cart-protection release, and append-only history. Elapsed time alone never authorizes release. Uncertain provider attempts, capture/reconciliation evidence, or capacity/source drift remain protected or durably deferred according to the existing service rules. Trusted capture can still finalize while the reservation remains held.

The runner never edits purchase eligibility timestamps, purchases, payments, capacity, carts, fulfillments, refunds, or provider reconciliation state. Durable MongoDB state remains authoritative when processing is delayed, retried, duplicated, or interrupted.

## Startup, shutdown, and health

The runner is created only from the checkout service instance constructed by `createApp()` through its optional `onCheckoutService` lifecycle callback. Ordinary `createApp()` use does not start a timer. The server starts the runner after MongoDB connection succeeds and the HTTP server has begun listening. If checkout processing is not exposed by the supplied service, no runner is created. No payment or distance provider is activated by this wiring.

At shutdown, the server marks itself not ready, stops the runner immediately, closes HTTP acceptance, awaits the in-flight runner cycle, and only then disconnects MongoDB. This wait is covered by the existing shutdown deadline. At deadline, the server retains its existing forced-close/exit policy; a Promise timeout does not cancel a database operation. If the process is forcibly terminated, MongoDB connection cleanup may not finish, but the durable expiry queue makes later recovery possible. `/health` and `/ready` contracts are unchanged; a transient cycle failure does not make the HTTP API unavailable.

## Process topology and limitations

Local overlap prevention is only within one runner instance. The processor does not claim candidates with a distributed lease. Its transactional lifecycle/version checks, operation identities, and unique durable event constraints protect important business transitions against duplicate resolution; existing integration coverage exercises idempotent resolution, concurrent expiry rechecks, and expiry-versus-finalization behavior. This is not evidence that arbitrary multi-process scheduling has been fully validated.

Initial deployment assumes exactly one designated scheduler-enabled backend process. Before enabling scheduled processing on multiple replicas, explicitly verify cross-process contention, retry/defer effects, graceful termination, and operational ownership. This batch intentionally adds no Redis lock, lease, model, or queue.

## Verification evidence

The focused runner tests cover explicit start, initial bounded work, completion-based scheduling, repeated starts, empty and nonempty results, contained rejection and later recovery, timer cleanup, in-flight stop, repeated stop, single-use lifecycle, and invalid configuration. Server lifecycle tests verify that the runner starts only after listen and is awaited before database disconnection. Persisted expiry tests in `tests/integration/cart/cartBusiness.integration.test.js` cover invocation of the actual checkout processor, safe repeated execution without duplicate release/events, and continued protection of uncertain payment. Persisted integration tests are intended for the repository's existing isolated replica-set GitHub Actions workflow and are not run against a local or production database for this change.

The existing `processDuePurchases` implementation and its checkout/capacity rules are unchanged. Existing persisted coverage additionally exercises durable deferral/backoff, uncertain payment, exact capacity release, idempotent replays, and transaction races.

## Remaining integrations and owner decisions

- Business lifecycle notifications remain a required later capability. Transactional SMTP OTP delivery is not a substitute. Notification persistence/delivery must follow authoritative purchase, payment, fulfillment, cancellation, and refund state, be idempotent, and run outside database transactions. No event/outbox should become a duplicate business authority.
- The required notification categories are purchase acceptance, payment outcomes, dispatch, delivery completion, significant delays, delivery failure, cancellation, and refund outcomes. Define “significant delivery delay” thresholds and precise payment/refund notification eligibility before implementing those triggers. Never notify success for unsupported or unverified financial outcomes.
- Razorpay initiation/webhooks, financial reconciliation against live provider records, actual refund execution, and statutory billing remain Step 27/deferred controlled integration work.
- Google Maps JavaScript/Places/address selection, restricted browser/server credentials, trusted road-distance adapter, quota/cost handling, provider terms, and live route verification remain deferred.
- Google identity live verification, Cloudinary/media upload authorization and cleanup, Socket.IO, Sentry, and asynchronous exports remain deferred for their respective product/deployment requirements.
- Step 32 must review integration/security/performance behavior, coverage targets, query and worker observability, and staging requirements. No external telemetry is sent by this work.
