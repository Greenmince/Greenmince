import { baseApi } from './baseApi.js';

export const catalogApi = baseApi.injectEndpoints({
  endpoints: (builder) => ({
    getPublicCategories: builder.query({
      query: () => '/catalog/categories',
      keepUnusedDataFor: 60,
    }),
    getPublicProducts: builder.query({
      query: ({
        page = 1,
        limit = 8,
        sort = 'displayOrder',
        direction = 'asc',
        ...filters
      } = {}) => ({
        url: '/catalog/products',
        params: { page, limit, sort, direction, ...filters },
      }),
      keepUnusedDataFor: 30,
    }),
    getPublicProduct: builder.query({
      query: (slug) => `/catalog/products/${encodeURIComponent(slug)}`,
      keepUnusedDataFor: 30,
    }),
  }),
  overrideExisting: false,
});

export const { useGetPublicCategoriesQuery, useGetPublicProductsQuery, useGetPublicProductQuery } =
  catalogApi;
