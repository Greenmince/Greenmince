import { baseApi } from './baseApi.js';

export const combosApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getPublicComboOffers: builder.query({
      query: ({ page = 1, limit = 4 } = {}) => ({
        url: '/combo-offers/',
        params: { page, limit },
      }),
      keepUnusedDataFor: 30,
    }),
  }),
  overrideExisting: false,
});

export const { useGetPublicComboOffersQuery } = combosApi;
