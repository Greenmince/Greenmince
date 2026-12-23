import { baseApi } from './baseApi.js';

export const cartReadApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getCustomerCart: builder.query({
      query: () => ({
        url: '/users/me/cart',
        headers: { 'X-Cart-Activity': 'passive' },
      }),
      keepUnusedDataFor: 0,
      providesTags: (_result, _error, { customerId }) => [{ type: 'CustomerCart', id: customerId }],
    }),
  }),
  overrideExisting: false,
});

export const { useGetCustomerCartQuery } = cartReadApi;
