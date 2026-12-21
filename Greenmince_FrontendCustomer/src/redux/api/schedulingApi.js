import { baseApi } from './baseApi.js';

export const schedulingApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getHomepageOrderingStatus: builder.query({
      query: () => '/scheduling/status',
      keepUnusedDataFor: 0,
    }),
    getNextDayMealMenu: builder.query({
      query: () => '/scheduling/menu',
      keepUnusedDataFor: 30,
    }),
  }),
  overrideExisting: false,
});

export const { useGetHomepageOrderingStatusQuery, useGetNextDayMealMenuQuery } = schedulingApi;
