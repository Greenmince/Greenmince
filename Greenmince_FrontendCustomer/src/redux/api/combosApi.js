import { baseApi } from './baseApi.js';

export const combosApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getPublicComboOffers: builder.query({
      query: ({ page = 1, limit = 12, deliveryDate, slot } = {}) => ({
        url: '/combo-offers/',
        params: {
          page,
          limit,
          ...(deliveryDate ? { deliveryDate } : {}),
          ...(slot ? { slot } : {}),
        },
      }),
      keepUnusedDataFor: 30,
    }),
    getPublicComboOffer: builder.query({
      query: ({ comboId, deliveryDate, slot }) => ({
        url: `/combo-offers/${comboId}`,
        params: { ...(deliveryDate ? { deliveryDate } : {}), ...(slot ? { slot } : {}) },
      }),
      keepUnusedDataFor: 30,
    }),
    getPublicComboAvailability: builder.query({
      query: ({ comboId, deliveryDate, slot }) => ({
        url: `/combo-offers/${comboId}/availability`,
        params: { ...(deliveryDate ? { deliveryDate } : {}), ...(slot ? { slot } : {}) },
      }),
      keepUnusedDataFor: 15,
    }),
  }),
  overrideExisting: false,
});

export const {
  useGetPublicComboOffersQuery,
  useGetPublicComboOfferQuery,
  useGetPublicComboAvailabilityQuery,
} = combosApi;
