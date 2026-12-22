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
  }),
  overrideExisting: false,
});

export const { useGetHomepageOrderingStatusQuery, useGetNextDayMealMenuQuery } = schedulingApi;
