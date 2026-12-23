import { baseApi } from './baseApi.js';

export const schedulingApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getHomepageOrderingStatus: builder.query({
      query: () => '/scheduling/status',
      keepUnusedDataFor: 0,
    }),
    getNextDayMealMenu: builder.query({
      query: (deliveryDate) => ({
        url: '/scheduling/menu',
        ...(deliveryDate ? { params: { deliveryDate } } : {}),
      }),
      keepUnusedDataFor: 30,
    }),
    getPublicProductDeliveryAvailability: builder.query({
      query: ({ productId, variantId, deliveryDate }) => ({
        url: `/scheduling/availability/${encodeURIComponent(productId)}/${encodeURIComponent(variantId)}`,
        params: deliveryDate ? { deliveryDate } : {},
      }),
      keepUnusedDataFor: 0,
    }),
  }),
  overrideExisting: false,
});

export const {
  useGetHomepageOrderingStatusQuery,
  useGetNextDayMealMenuQuery,
  useGetPublicProductDeliveryAvailabilityQuery,
} = schedulingApi;
