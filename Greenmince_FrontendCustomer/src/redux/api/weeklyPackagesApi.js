import { baseApi } from './baseApi.js';

export const weeklyPackagesApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getPublicWeeklyPackages: builder.query({
      query: () => '/weekly-packages/',
      keepUnusedDataFor: 60,
    }),
    getPublicWeeklyPackage: builder.query({
      query: (packageId) => `/weekly-packages/${packageId}`,
      keepUnusedDataFor: 30,
    }),
    checkWeeklyPackageEligibility: builder.mutation({
      query: ({ packageId, ...body }) => ({
        url: `/weekly-packages/${packageId}/eligibility`,
        method: 'POST',
        body,
      }),
    }),
  }),
  overrideExisting: false,
});

export const {
  useGetPublicWeeklyPackagesQuery,
  useGetPublicWeeklyPackageQuery,
  useCheckWeeklyPackageEligibilityMutation,
} = weeklyPackagesApi;
