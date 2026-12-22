import { baseApi } from './baseApi.js';

export const specialDaysApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getPublicSpecialDays: builder.query({
      query: () => '/special-days/',
      keepUnusedDataFor: 30,
    }),
    getPublicSpecialDay: builder.query({
      query: (specialDayId) => `/special-days/${specialDayId}`,
      keepUnusedDataFor: 30,
    }),
  }),
  overrideExisting: false,
});

export const { useGetPublicSpecialDaysQuery, useGetPublicSpecialDayQuery } = specialDaysApi;
