import { baseApi } from './baseApi.js';

export const weeklyPackagesApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getPublicWeeklyPackages: builder.query({
      query: () => '/weekly-packages/',
      keepUnusedDataFor: 60,
    }),
  }),
  overrideExisting: false,
});

export const { useGetPublicWeeklyPackagesQuery } = weeklyPackagesApi;
