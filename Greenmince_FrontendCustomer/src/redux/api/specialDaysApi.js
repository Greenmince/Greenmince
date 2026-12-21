import { baseApi } from './baseApi.js';

export const specialDaysApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getPublicSpecialDays: builder.query({
      query: () => '/special-days/',
      keepUnusedDataFor: 30,
    }),
  }),
  overrideExisting: false,
});

export const { useGetPublicSpecialDaysQuery } = specialDaysApi;
