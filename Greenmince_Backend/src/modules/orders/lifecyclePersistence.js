import {
  ONLINE_PAYMENT_EVENT_TYPES,
  PURCHASE_EVENT_TYPES,
} from '../../constants/order.constants.js';

const grants = new WeakMap();

const MODEL_OPERATIONS = Object.freeze({
  PurchaseSnapshotBucket: new Set(['purchase_creation']),
  Order: new Set([
    'purchase_creation',
    'online_acceptance',
    'payment_reconciliation',
    'payment_uncertain',
    'fulfillment_parent_derivation',
    'cancellation',
    'delivery_exception',
    'purchase_resolution',
    'purchase_expiry_queue',
  ]),
  Fulfillment: new Set([
    'purchase_creation',
    'planned_activation',
    'operational_lifecycle',
    'production_commitment',
    'cancellation',
    'delivery_exception',
    'delivery_details_correction',
    'purchase_resolution',
  ]),
  Payment: new Set([
    'purchase_creation',
    'trusted_capture',
    'payment_reconciliation',
    'payment_uncertain',
    'purchase_resolution',
  ]),
  PurchaseSubmission: new Set(['purchase_creation', 'trusted_capture', 'purchase_resolution']),
  PaymentEvent: new Set(ONLINE_PAYMENT_EVENT_TYPES),
  PurchaseEvent: new Set(PURCHASE_EVENT_TYPES),
  CancellationConfirmation: new Set(['cancellation_confirmation_consume']),
  FulfillmentEvent: new Set(['delivery_exception', 'delivery_details_correction']),
  FinancialAdjustment: new Set(['financial_adjustment']),
  RefundObligation: new Set(['refund_obligation']),
});

const SAVE_FIELDS = Object.freeze({
  Order: {
    online_acceptance: new Set([
      'status',
      'paymentState',
      'acceptedAt',
      'activeCustomerId',
      'timestamps',
      'updatedAt',
      '__v',
    ]),
    payment_reconciliation: new Set([
      'paymentState',
      'financialRevision',
      'timestamps',
      'updatedAt',
      '__v',
    ]),
    payment_uncertain: new Set(['paymentState', 'timestamps', 'updatedAt', '__v']),
    purchase_resolution: new Set([
      'status',
      'paymentState',
      'activeCustomerId',
      'timestamps',
      'updatedAt',
      '__v',
    ]),
    purchase_expiry_queue: new Set([
      'expiryQueueState',
      'expiryQueueNextAttemptAt',
      'expiryQueueAttemptCount',
      'expiryQueueDeferralClass',
      'expiryQueueReasonCode',
      'expiryQueueDeferredAt',
      'updatedAt',
      '__v',
    ]),
    fulfillment_parent_derivation: new Set(['status', 'timestamps', 'updatedAt', '__v']),
    cancellation: new Set([
      'status',
      'timestamps',
      'cancellationRevision',
      'financialRevision',
      'updatedAt',
      '__v',
    ]),
    delivery_exception: new Set([
      'status',
      'paymentState',
      'financialRevision',
      'timestamps',
      'updatedAt',
      '__v',
    ]),
  },
  Payment: {
    trusted_capture: new Set([
      'status',
      'capturedAt',
      'verifiedAt',
      'verifiedAmountPaise',
      'verifiedCurrency',
      'verificationEvidenceDigest',
      'updatedAt',
      '__v',
    ]),
    payment_reconciliation: new Set([
      'status',
      'capturedAt',
      'verifiedAt',
      'verifiedAmountPaise',
      'verifiedCurrency',
      'verificationEvidenceDigest',
      'updatedAt',
      '__v',
    ]),
    payment_uncertain: new Set(['status', 'updatedAt', '__v']),
    purchase_resolution: new Set(['status', 'updatedAt', '__v']),
  },
  PurchaseSubmission: {
    purchase_creation: new Set(),
    trusted_capture: new Set(['outcome', 'cartConsumption', 'updatedAt', '__v']),
    purchase_resolution: new Set(['outcome', 'cartConsumption', 'updatedAt', '__v']),
  },
  CancellationConfirmation: {
    cancellation_confirmation_consume: new Set([
      'state',
      'consumedAt',
      'cancellationId',
      'updatedAt',
      '__v',
    ]),
  },
  FulfillmentEvent: {
    delivery_exception: new Set([
      'operationId',
      'operationDigest',
      'fulfillmentId',
      'orderId',
      'actorId',
      'actorRole',
      'eventType',
      'previousStatus',
      'resultingStatus',
      'expectedVersion',
      'resultingVersion',
      'reasonCode',
      'note',
      'customerSafeReason',
      'attemptNumber',
      'safeToRetry',
      'occurredAt',
      'financialReconciliation',
      'responsibility',
      'financialTreatment',
      'adjustmentPaise',
    ]),
    delivery_details_correction: new Set([
      'operationId',
      'operationDigest',
      'fulfillmentId',
      'orderId',
      'actorId',
      'actorRole',
      'eventType',
      'previousStatus',
      'resultingStatus',
      'expectedVersion',
      'resultingVersion',
      'reasonCode',
      'note',
      'occurredAt',
      'deliveryDetailsBefore',
      'deliveryDetailsAfter',
    ]),
  },
  FinancialAdjustment: { financial_adjustment: new Set() },
  RefundObligation: { refund_obligation: new Set() },
});

function sessionIsActive(session) {
  return Boolean(session && typeof session.inTransaction === 'function' && session.inTransaction());
}

export function authorizeLifecycleWrite(target, { model, operation, session }) {
  if (!target || !MODEL_OPERATIONS[model]?.has(operation) || !sessionIsActive(session))
    throw new TypeError('Lifecycle persistence authorization is invalid.');
  grants.set(target, { model, operation, session });
}

export function consumeLifecycleWrite(target, { model, session, modifiedPaths = [] }) {
  const grant = grants.get(target);
  grants.delete(target);
  if (!grant || grant.model !== model || grant.session !== session || !sessionIsActive(session))
    throw new Error(`${model} lifecycle changes require an authorized domain transaction.`);
  const permitted = SAVE_FIELDS[model]?.[grant.operation];
  if (permitted && modifiedPaths.some((path) => !permitted.has(path)))
    throw new Error(`${model} lifecycle operation attempted an unauthorized field change.`);
  return grant.operation;
}

export function consumeLifecycleQuery(target, { model, session }) {
  return consumeLifecycleWrite(target, { model, session });
}

export function rejectProtectedDocumentWrite(model, operation) {
  throw new Error(`${model} ${operation} is protected; use its authorized domain service.`);
}

export function protectAppendOnlySchema(schema, modelName) {
  schema.pre('save', function protectExistingEvent() {
    if (!this.isNew) rejectProtectedDocumentWrite(modelName, 'events are append-only');
  });
  schema.pre('updateOne', { document: true, query: false }, function protectEventUpdate() {
    rejectProtectedDocumentWrite(modelName, 'events are append-only');
  });
  schema.pre('deleteOne', { document: true, query: false }, function protectEventDelete() {
    rejectProtectedDocumentWrite(modelName, 'events cannot be deleted');
  });
}

export function protectCheckoutEventSchema(schema, modelName) {
  protectAppendOnlySchema(schema, modelName);
  schema.pre('save', function authorizeCheckoutEvent() {
    const operation = consumeLifecycleWrite(this, { model: modelName, session: this.$session() });
    if (operation !== this.eventType) rejectProtectedDocumentWrite(modelName, this.eventType);
  });
  schema.pre('insertMany', function blockUnscopedCheckoutEvents() {
    rejectProtectedDocumentWrite(modelName, 'insertMany');
  });
}
