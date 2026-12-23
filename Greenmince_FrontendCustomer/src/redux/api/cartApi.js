import { baseApi } from './baseApi.js';

export function cartIfMatch(cart) {
  if (cart?.cartId && Number.isSafeInteger(cart.version)) return `"${cart.cartId}:${cart.version}"`;
  if (Number.isSafeInteger(cart?.emptyPreconditionIssuedAt))
    return `"absent:${cart.emptyPreconditionIssuedAt}"`;
  return null;
}

export function createCartIdempotencyKey() {
  return globalThis.crypto?.randomUUID?.().replaceAll('-', '');
}

function versionedHeaders(cart, idempotencyKey) {
  const ifMatch = cartIfMatch(cart);
  if (!ifMatch) throw new Error('The current cart version is unavailable. Refresh the cart.');
  return {
    'If-Match': ifMatch,
    ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
  };
}

export const cartApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    recordCustomerCartActivity: builder.mutation({
      query: ({ cart, idempotencyKey }) => ({
        url: '/users/me/cart/activity',
        method: 'POST',
        body: {},
        headers: versionedHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    addDailyCartLine: builder.mutation({
      query: ({ cart, idempotencyKey, ...body }) => {
        delete body.customerId;
        return {
          url: '/users/me/cart/daily',
          method: 'POST',
          body,
          headers: versionedHeaders(cart, idempotencyKey),
        };
      },
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    reviewWeeklyCartSelection: builder.mutation({
      query: ({ packageId, bookingSunday, selections }) => ({
        url: '/users/me/cart/weekly/review',
        method: 'POST',
        body: { packageId, bookingSunday, selections },
      }),
    }),
    addWeeklyCartLine: builder.mutation({
      query: ({ cart, idempotencyKey, ...body }) => {
        delete body.customerId;
        return {
          url: '/users/me/cart/weekly',
          method: 'POST',
          body,
          headers: versionedHeaders(cart, idempotencyKey),
        };
      },
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    reviewComboCartSelection: builder.mutation({
      query: ({ comboId, slot }) => ({
        url: '/users/me/cart/combos/review',
        method: 'POST',
        body: { comboId, slot },
      }),
    }),
    addComboCartLine: builder.mutation({
      query: ({ cart, idempotencyKey, ...body }) => {
        delete body.customerId;
        return {
          url: '/users/me/cart/combos',
          method: 'POST',
          body,
          headers: versionedHeaders(cart, idempotencyKey),
        };
      },
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    patchCustomerCartLine: builder.mutation({
      query: ({ cart, idempotencyKey, lineId, ...body }) => {
        delete body.customerId;
        return {
          url: `/users/me/cart/lines/${encodeURIComponent(lineId)}`,
          method: 'PATCH',
          body,
          headers: versionedHeaders(cart, idempotencyKey),
        };
      },
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    removeCustomerCartLine: builder.mutation({
      query: ({ cart, idempotencyKey, lineId }) => ({
        url: `/users/me/cart/lines/${encodeURIComponent(lineId)}`,
        method: 'DELETE',
        body: {},
        headers: versionedHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    clearCustomerCart: builder.mutation({
      query: ({ cart, idempotencyKey }) => ({
        url: '/users/me/cart',
        method: 'DELETE',
        body: {},
        headers: versionedHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    reviewCustomerCartCommercials: builder.mutation({
      query: ({ cart, lineIds }) => ({
        url: '/users/me/cart/commercial-review',
        method: 'POST',
        body: { lineIds },
        headers: versionedHeaders(cart),
      }),
    }),
    acknowledgeCustomerCartCommercials: builder.mutation({
      query: ({ cart, idempotencyKey, acknowledgments }) => ({
        url: '/users/me/cart/commercial-acknowledgments',
        method: 'POST',
        body: { acknowledgments },
        headers: versionedHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    previewCustomerCartReschedule: builder.mutation({
      query: ({ cart, selections }) => ({
        url: '/users/me/cart/reschedule/preview',
        method: 'POST',
        body: { selections },
        headers: versionedHeaders(cart),
      }),
    }),
    confirmCustomerCartReschedule: builder.mutation({
      query: ({ cart, idempotencyKey, selections }) => ({
        url: '/users/me/cart/reschedule',
        method: 'POST',
        body: { selections },
        headers: versionedHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
  }),
  overrideExisting: false,
});

export const {
  useRecordCustomerCartActivityMutation,
  useAddDailyCartLineMutation,
  useReviewWeeklyCartSelectionMutation,
  useAddWeeklyCartLineMutation,
  useReviewComboCartSelectionMutation,
  useAddComboCartLineMutation,
  usePatchCustomerCartLineMutation,
  useRemoveCustomerCartLineMutation,
  useClearCustomerCartMutation,
  useReviewCustomerCartCommercialsMutation,
  useAcknowledgeCustomerCartCommercialsMutation,
  usePreviewCustomerCartRescheduleMutation,
  useConfirmCustomerCartRescheduleMutation,
} = cartApi;
