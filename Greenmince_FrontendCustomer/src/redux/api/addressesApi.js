import { baseApi } from './baseApi.js';
import { cartIfMatch, createCartIdempotencyKey } from './cartApi.js';

function addressHeaders(version) {
  if (!Number.isSafeInteger(version) || version < 0)
    throw new Error('The current address book version is unavailable. Refresh addresses.');
  return { 'If-Match': `"${version}"` };
}

function cartHeaders(cart, key = createCartIdempotencyKey()) {
  const ifMatch = requiredCartIfMatch(cart);
  if (!key) throw new Error('Secure request identifiers are unavailable in this browser.');
  return { 'If-Match': ifMatch, 'Idempotency-Key': key };
}

function requiredCartIfMatch(cart) {
  const value = cartIfMatch(cart);
  if (!value) throw new Error('The current cart version is unavailable. Refresh the cart.');
  return value;
}

const invalidatesPrivateDelivery = (_result, _error, arg) => [
  { type: 'CustomerAddressBook', id: arg.customerId },
  { type: 'CustomerCart', id: arg.customerId },
];

export const addressesApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getCustomerAddresses: builder.query({
      query: () => '/users/me/addresses',
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { customerId }) => [
        { type: 'CustomerAddressBook', id: customerId },
      ],
    }),
    getCustomerAddress: builder.query({
      query: ({ addressId }) => `/users/me/addresses/${encodeURIComponent(addressId)}`,
      providesTags: (_result, _error, arg) => [{ type: 'CustomerAddressBook', id: arg.customerId }],
    }),
    createCustomerAddress: builder.mutation({
      query: (arg) => {
        const { version, ...body } = arg;
        delete body.customerId;
        return {
          url: '/users/me/addresses',
          method: 'POST',
          body,
          headers: addressHeaders(version),
        };
      },
      invalidatesTags: invalidatesPrivateDelivery,
    }),
    updateCustomerAddress: builder.mutation({
      query: (arg) => {
        const { addressId, version, ...body } = arg;
        delete body.customerId;
        return {
          url: `/users/me/addresses/${encodeURIComponent(addressId)}`,
          method: 'PATCH',
          body,
          headers: addressHeaders(version),
        };
      },
      invalidatesTags: invalidatesPrivateDelivery,
    }),
    removeCustomerAddress: builder.mutation({
      query: ({ addressId, version }) => ({
        url: `/users/me/addresses/${encodeURIComponent(addressId)}`,
        method: 'DELETE',
        body: {},
        headers: addressHeaders(version),
      }),
      invalidatesTags: invalidatesPrivateDelivery,
    }),
    setCustomerDefaultAddress: builder.mutation({
      query: ({ addressId, version }) => ({
        url: `/users/me/addresses/${encodeURIComponent(addressId)}/default`,
        method: 'PUT',
        body: {},
        headers: addressHeaders(version),
      }),
      invalidatesTags: invalidatesPrivateDelivery,
    }),
    estimateCustomerAddressDelivery: builder.query({
      query: ({ addressId }) => ({
        url: `/users/me/addresses/${encodeURIComponent(addressId)}/delivery-estimate`,
        method: 'POST',
        body: {},
      }),
      keepUnusedDataFor: 0,
    }),
    selectCustomerCartAddress: builder.mutation({
      query: ({ cart, addressId, idempotencyKey }) => ({
        url: '/users/me/cart/address',
        method: 'PUT',
        body: { addressId },
        headers: cartHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    clearCustomerCartAddress: builder.mutation({
      query: ({ cart, idempotencyKey }) => ({
        url: '/users/me/cart/address',
        method: 'DELETE',
        body: {},
        headers: cartHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    estimateCustomerCartDelivery: builder.mutation({
      query: ({ cart, idempotencyKey }) => ({
        url: '/users/me/cart/delivery-estimate',
        method: 'POST',
        body: {},
        headers: cartHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    acknowledgeCustomerCartDelivery: builder.mutation({
      query: ({ cart, revision, idempotencyKey }) => ({
        url: '/users/me/cart/delivery-acknowledgment',
        method: 'POST',
        body: { revision },
        headers: cartHeaders(cart, idempotencyKey),
      }),
      invalidatesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
    getCustomerCartReadiness: builder.query({
      query: ({ cart }) => ({
        url: '/users/me/cart/readiness',
        method: 'POST',
        body: {},
        headers: { 'If-Match': requiredCartIfMatch(cart) },
      }),
      providesTags: (_result, _error, arg) => [{ type: 'CustomerCart', id: arg.customerId }],
    }),
  }),
  overrideExisting: false,
});

export const {
  useGetCustomerAddressesQuery,
  useGetCustomerAddressQuery,
  useCreateCustomerAddressMutation,
  useUpdateCustomerAddressMutation,
  useRemoveCustomerAddressMutation,
  useSetCustomerDefaultAddressMutation,
  useLazyEstimateCustomerAddressDeliveryQuery,
  useSelectCustomerCartAddressMutation,
  useClearCustomerCartAddressMutation,
  useEstimateCustomerCartDeliveryMutation,
  useAcknowledgeCustomerCartDeliveryMutation,
  useLazyGetCustomerCartReadinessQuery,
} = addressesApi;
