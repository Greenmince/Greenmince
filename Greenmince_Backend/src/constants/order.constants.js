export const PARENT_ORDER_STATUSES = Object.freeze([
  'pending_payment',
  'confirmed',
  'in_progress',
  'completed',
  'partially_completed',
  'cancelled',
  'failed',
  'expired',
  'closed_unfulfilled',
]);

export const FULFILLMENT_STATUSES = Object.freeze([
  'planned',
  'scheduled',
  'preparing',
  'prepared',
  'packed',
  'out_for_delivery',
  'delivered',
  'delivery_failed',
  'cancelled',
  'closed_unfulfilled',
  'voided',
]);

export const FULFILLMENT_STATUS_LABELS = Object.freeze({
  planned: 'Planned',
  scheduled: 'Scheduled',
  preparing: 'Preparing',
  prepared: 'Prepared',
  packed: 'Packed',
  out_for_delivery: 'Out for Delivery',
  delivered: 'Delivered',
  delivery_failed: 'Delivery Failed',
  cancelled: 'Cancelled',
  closed_unfulfilled: 'Closed Unfulfilled',
  voided: 'Voided',
});

export const ORDER_PAYMENT_METHODS = Object.freeze(['online', 'cod']);
export const ORDER_SLOTS = Object.freeze(['morning', 'noon', 'evening']);
export const ORDER_BSON_MAX_BYTES = 8 * 1024 * 1024;
export const FULFILLMENT_BSON_MAX_BYTES = 2 * 1024 * 1024;
export const RECOVERY_BSON_MAX_BYTES = 1 * 1024 * 1024;
export const PURCHASE_EVENT_TYPES = Object.freeze([
  'purchase_pending',
  'purchase_accepted',
  'cart_consumption_exception',
  'payment_reconciliation_required',
  'purchase_failed',
  'purchase_expired',
  'purchase_expiry_deferred',
  'late_payment_reconciliation_required',
]);
export const ONLINE_PAYMENT_EVENT_TYPES = Object.freeze([
  'attempt_created',
  'capture_observed',
  'capture_verified',
  'failure_observed',
  'reconciliation_required',
  'purchase_resolved_unpaid',
  'late_capture_reconciliation',
]);
export const PAYMENT_RESERVATION_WINDOW_MS = 10 * 60_000;
export const MAX_ORDER_LINES = 100;
export const MAX_ORDER_FULFILLMENTS = 500;
export const MAX_FULFILLMENT_ITEMS = 2000;
export const MAX_FULFILLMENT_SOURCES = 2000;
