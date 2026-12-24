import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { baseApi } from '../../src/state/baseApi.js';
import { catalogApi, normalizeCatalogListParams } from '../../src/features/catalog/catalogApi.js';
import { clearPrivateContext } from '../../src/state/privateContext.js';
import sessionReducer from '../../src/state/sessionSlice.js';

const id = '0123456789abcdef01234567';
const variantId = '2b8c3874-33a4-4a53-9677-62db29136f91';

describe('administrator catalog transport contracts', () => {
  beforeEach(() => {
    clearPrivateContext();
  });

  it('sends all 22 operations through credentialed admin requests and versioned mutations', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input, init = {}) => {
        const request = input instanceof Request ? input : new Request(String(input), init);
        const url = new URL(request.url, 'http://localhost:5000');
        calls.push({ path: `${url.pathname}${url.search}`, method: request.method, init: request });
        if (url.pathname.endsWith('/auth/csrf')) {
          return new Response(
            JSON.stringify({ success: true, data: { csrfToken: 'synthetic-csrf' } }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          );
        }
        const isDelete = init.method === 'DELETE';
        return new Response(
          isDelete
            ? null
            : JSON.stringify({
                success: true,
                message: 'ok',
                data: [],
                pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 },
              }),
          { status: isDelete ? 204 : 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    const store = configureStore({
      reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
      middleware: (getDefault) => getDefault().concat(baseApi.middleware),
      preloadedState: { adminSession: { status: 'authenticated', user: { id } } },
    });
    const product = { id, version: 4 };
    const variant = { id, variantId, version: 4 };
    const operations = [
      ['createCategory', { name: 'Sample' }, 'POST', '/admin/categories'],
      ['listCategories', { page: 1, limit: 20 }, 'GET', '/admin/categories'],
      ['getCategory', id, 'GET', `/admin/categories/${id}`],
      ['updateCategory', { id, version: 4, name: 'Updated' }, 'PATCH', `/admin/categories/${id}`],
      [
        'setCategoryStatus',
        { id, version: 4, status: 'active' },
        'PATCH',
        `/admin/categories/${id}/status`,
      ],
      ['archiveCategory', { id, version: 4 }, 'DELETE', `/admin/categories/${id}`],
      ['createIngredient', { name: 'Sample', dimension: 'mass' }, 'POST', '/admin/ingredients'],
      ['listIngredients', { page: 1, limit: 20 }, 'GET', '/admin/ingredients'],
      ['getIngredient', id, 'GET', `/admin/ingredients/${id}`],
      [
        'updateIngredient',
        { id, version: 4, name: 'Updated' },
        'PATCH',
        `/admin/ingredients/${id}`,
      ],
      [
        'setIngredientStatus',
        { id, version: 4, status: 'active' },
        'PATCH',
        `/admin/ingredients/${id}/status`,
      ],
      ['archiveIngredient', { id, version: 4 }, 'DELETE', `/admin/ingredients/${id}`],
      [
        'createProduct',
        { name: 'Sample', categoryId: id, type: 'meal' },
        'POST',
        '/admin/products',
      ],
      ['listProducts', { page: 1, limit: 20 }, 'GET', '/admin/products'],
      ['getProduct', id, 'GET', `/admin/products/${id}`],
      ['updateProduct', { id, version: 4, name: 'Updated' }, 'PATCH', `/admin/products/${id}`],
      [
        'setProductStatus',
        { id, version: 4, status: 'active' },
        'PATCH',
        `/admin/products/${id}/status`,
      ],
      ['archiveProduct', { id, version: 4 }, 'DELETE', `/admin/products/${id}`],
      [
        'createVariant',
        { ...product, name: 'Small', amount: '1', unit: 'each', pricePaise: 100 },
        'POST',
        `/admin/products/${id}/variants`,
      ],
      [
        'updateVariant',
        { ...variant, name: 'Updated' },
        'PATCH',
        `/admin/products/${id}/variants/${variantId}`,
      ],
      [
        'setVariantStatus',
        { ...variant, status: 'active' },
        'PATCH',
        `/admin/products/${id}/variants/${variantId}/status`,
      ],
      ['archiveVariant', variant, 'DELETE', `/admin/products/${id}/variants/${variantId}`],
    ];

    for (const [endpointName, arg, method] of operations) {
      const request = store.dispatch(catalogApi.endpoints[endpointName].initiate(arg));
      await request.unwrap();
      if (method === 'GET') request.unsubscribe();
    }
    const resourceCalls = calls.filter((call) => !call.path.includes('/auth/csrf'));
    expect(resourceCalls).toHaveLength(22);
    for (let index = 0; index < operations.length; index += 1) {
      expect(resourceCalls[index].method).toBe(operations[index][2]);
      expect(resourceCalls[index].path.split('?')[0]).toBe(`/api/v1${operations[index][3]}`);
      expect(resourceCalls[index].init.credentials).toBe('include');
      if (['POST', 'PATCH', 'DELETE'].includes(resourceCalls[index].method)) {
        expect(new Headers(resourceCalls[index].init.headers).get('x-csrf-token')).toBe(
          'synthetic-csrf',
        );
      }
      if (['PATCH', 'DELETE'].includes(resourceCalls[index].method) || index === 18) {
        expect(new Headers(resourceCalls[index].init.headers).get('if-match')).toBe('"4"');
      }
    }
  });

  it('omits empty and whitespace-only search across every catalog list while preserving other filters', () => {
    expect(normalizeCatalogListParams({ search: '', page: 1, status: 'active' })).toEqual({
      page: 1,
      status: 'active',
    });
    expect(normalizeCatalogListParams({ search: '   ', page: 1, sort: 'displayOrder' })).toEqual({
      page: 1,
      sort: 'displayOrder',
    });
    expect(normalizeCatalogListParams({ search: '  carrot  ', page: 2 })).toEqual({
      page: 2,
      search: 'carrot',
    });
    expect(normalizeCatalogListParams({ search: undefined, page: 1 })).toEqual({ page: 1 });
  });
});
