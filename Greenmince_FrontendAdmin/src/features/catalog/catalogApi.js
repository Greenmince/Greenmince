import { baseApi } from '../../state/baseApi.js';

const tag = (type, id = 'LIST') => ({ type, id });
const etag = (resource) => `"${resource.version}"`;

export function normalizeCatalogListParams(params = {}) {
  const { search, ...filters } = params;
  if (typeof search !== 'string') return filters;
  const term = search.trim();
  return term ? { ...filters, search: term } : filters;
}

export const catalogApi = baseApi.injectEndpoints({
  endpoints: (build) => ({
    listCategories: build.query({
      query: (params = {}) => ({
        url: '/admin/categories',
        params: normalizeCatalogListParams(params),
      }),
      providesTags: (result) => [
        tag('Category'),
        ...(result?.items ?? []).map(({ id }) => tag('Category', id)),
      ],
    }),
    getCategory: build.query({
      query: (id) => `/admin/categories/${id}`,
      providesTags: (_r, _e, id) => [tag('Category', id)],
    }),
    createCategory: build.mutation({
      query: (body) => ({ url: '/admin/categories', method: 'POST', body }),
      invalidatesTags: [tag('Category')],
    }),
    updateCategory: build.mutation({
      query: ({ id, version, ...body }) => ({
        url: `/admin/categories/${id}`,
        method: 'PATCH',
        headers: { 'If-Match': etag({ version }) },
        body,
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Category'), tag('Category', id)],
    }),
    setCategoryStatus: build.mutation({
      query: ({ id, version, status }) => ({
        url: `/admin/categories/${id}/status`,
        method: 'PATCH',
        headers: { 'If-Match': etag({ version }) },
        body: { status },
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Category'), tag('Category', id)],
    }),
    archiveCategory: build.mutation({
      query: ({ id, version }) => ({
        url: `/admin/categories/${id}`,
        method: 'DELETE',
        headers: { 'If-Match': etag({ version }) },
      }),
      invalidatesTags: (_result, _error, { id }) => [tag('Category'), tag('Category', id)],
    }),
    listIngredients: build.query({
      query: (params = {}) => ({
        url: '/admin/ingredients',
        params: normalizeCatalogListParams(params),
      }),
      providesTags: (result) => [
        tag('Ingredient'),
        ...(result?.items ?? []).map(({ id }) => tag('Ingredient', id)),
      ],
    }),
    getIngredient: build.query({
      query: (id) => `/admin/ingredients/${id}`,
      providesTags: (_r, _e, id) => [tag('Ingredient', id)],
    }),
    createIngredient: build.mutation({
      query: (body) => ({ url: '/admin/ingredients', method: 'POST', body }),
      invalidatesTags: [tag('Ingredient')],
    }),
    updateIngredient: build.mutation({
      query: ({ id, version, ...body }) => ({
        url: `/admin/ingredients/${id}`,
        method: 'PATCH',
        headers: { 'If-Match': etag({ version }) },
        body,
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Ingredient'), tag('Ingredient', id)],
    }),
    setIngredientStatus: build.mutation({
      query: ({ id, version, status }) => ({
        url: `/admin/ingredients/${id}/status`,
        method: 'PATCH',
        headers: { 'If-Match': etag({ version }) },
        body: { status },
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Ingredient'), tag('Ingredient', id)],
    }),
    archiveIngredient: build.mutation({
      query: ({ id, version }) => ({
        url: `/admin/ingredients/${id}`,
        method: 'DELETE',
        headers: { 'If-Match': etag({ version }) },
      }),
      invalidatesTags: (_result, _error, { id }) => [tag('Ingredient'), tag('Ingredient', id)],
    }),
    listProducts: build.query({
      query: (params = {}) => ({
        url: '/admin/products',
        params: normalizeCatalogListParams(params),
      }),
      providesTags: (result) => [
        tag('Product'),
        ...(result?.items ?? []).map(({ id }) => tag('Product', id)),
      ],
    }),
    getProduct: build.query({
      query: (id) => `/admin/products/${id}`,
      providesTags: (_r, _e, id) => [tag('Product', id)],
    }),
    createProduct: build.mutation({
      query: (body) => ({ url: '/admin/products', method: 'POST', body }),
      invalidatesTags: [tag('Product')],
    }),
    publishProduct: build.mutation({
      query: ({ idempotencyKey, ...body }) => ({
        url: '/admin/products/publish',
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body,
      }),
      invalidatesTags: [tag('Product'), tag('Category')],
    }),
    updateProduct: build.mutation({
      query: ({ id, version, ...body }) => ({
        url: `/admin/products/${id}`,
        method: 'PATCH',
        headers: { 'If-Match': etag({ version }) },
        body,
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Product'), tag('Product', id)],
    }),
    setProductStatus: build.mutation({
      query: ({ id, version, status }) => ({
        url: `/admin/products/${id}/status`,
        method: 'PATCH',
        headers: { 'If-Match': etag({ version }) },
        body: { status },
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Product'), tag('Product', id)],
    }),
    archiveProduct: build.mutation({
      query: ({ id, version }) => ({
        url: `/admin/products/${id}`,
        method: 'DELETE',
        headers: { 'If-Match': etag({ version }) },
      }),
      invalidatesTags: (_result, _error, { id }) => [tag('Product'), tag('Product', id)],
    }),
    createVariant: build.mutation({
      query: ({ id, version, ...body }) => ({
        url: `/admin/products/${id}/variants`,
        method: 'POST',
        headers: { 'If-Match': etag({ version }) },
        body,
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Product', id), tag('Product')],
    }),
    updateVariant: build.mutation({
      query: ({ id, variantId, version, ...body }) => ({
        url: `/admin/products/${id}/variants/${variantId}`,
        method: 'PATCH',
        headers: { 'If-Match': etag({ version }) },
        body,
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Product', id), tag('Product')],
    }),
    setVariantStatus: build.mutation({
      query: ({ id, variantId, version, status }) => ({
        url: `/admin/products/${id}/variants/${variantId}/status`,
        method: 'PATCH',
        headers: { 'If-Match': etag({ version }) },
        body: { status },
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Product', id), tag('Product')],
    }),
    archiveVariant: build.mutation({
      query: ({ id, variantId, version }) => ({
        url: `/admin/products/${id}/variants/${variantId}`,
        method: 'DELETE',
        headers: { 'If-Match': etag({ version }) },
      }),
      invalidatesTags: (_r, _e, { id }) => [tag('Product', id), tag('Product')],
    }),
    uploadCatalogMedia: build.mutation({
      query: (formData) => ({ url: '/admin/catalog/media', method: 'POST', body: formData }),
    }),
    discardCatalogMedia: build.mutation({
      query: (assetId) => ({ url: `/admin/catalog/media/${assetId}`, method: 'DELETE' }),
    }),
    attachCatalogMedia: build.mutation({
      query: ({ assetId, resourceType, resourceId, version, altText }) => ({
        url: `/admin/catalog/media/${assetId}/attachment`,
        method: 'POST',
        headers: { 'If-Match': etag({ version }) },
        body: { resourceType, resourceId, ...(altText ? { altText } : {}) },
      }),
      invalidatesTags: (_result, _error, { resourceType, resourceId }) => [
        tag(resourceType === 'category' ? 'Category' : 'Product'),
        tag(resourceType === 'category' ? 'Category' : 'Product', resourceId),
      ],
    }),
    removeCatalogMedia: build.mutation({
      query: ({ assetId, resourceType, resourceId, version }) => ({
        url: `/admin/catalog/media/${assetId}/attachment`,
        method: 'DELETE',
        headers: { 'If-Match': etag({ version }) },
        body: { resourceType, resourceId },
      }),
      invalidatesTags: (_result, _error, { resourceType, resourceId }) => [
        tag(resourceType === 'category' ? 'Category' : 'Product'),
        tag(resourceType === 'category' ? 'Category' : 'Product', resourceId),
      ],
    }),
  }),
});

export const {
  useListCategoriesQuery,
  useGetCategoryQuery,
  useLazyGetCategoryQuery,
  useCreateCategoryMutation,
  useUpdateCategoryMutation,
  useSetCategoryStatusMutation,
  useArchiveCategoryMutation,
  useListIngredientsQuery,
  useGetIngredientQuery,
  useCreateIngredientMutation,
  useUpdateIngredientMutation,
  useSetIngredientStatusMutation,
  useArchiveIngredientMutation,
  useListProductsQuery,
  useGetProductQuery,
  useLazyGetProductQuery,
  useCreateProductMutation,
  usePublishProductMutation,
  useUpdateProductMutation,
  useSetProductStatusMutation,
  useArchiveProductMutation,
  useCreateVariantMutation,
  useUpdateVariantMutation,
  useSetVariantStatusMutation,
  useArchiveVariantMutation,
  useUploadCatalogMediaMutation,
  useDiscardCatalogMediaMutation,
  useAttachCatalogMediaMutation,
  useRemoveCatalogMediaMutation,
} = catalogApi;
