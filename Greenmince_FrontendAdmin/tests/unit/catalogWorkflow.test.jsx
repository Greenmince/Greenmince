import { configureStore } from '@reduxjs/toolkit';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CatalogPage } from '../../src/features/catalog/CatalogPages.jsx';
import { baseApi } from '../../src/state/baseApi.js';
import sessionReducer from '../../src/state/sessionSlice.js';
import { clearPrivateContext } from '../../src/state/privateContext.js';

const categoryId = '0123456789abcdef01234567';
const productId = 'fedcba987654321001234567';
const ingredientId = 'abcdef0123456789abcdef01';
const variantId = '2b8c3874-33a4-4a53-9677-62db29136f91';

function response(data, { status = 200, message = 'ok', pagination } = {}) {
  return new Response(
    status === 204
      ? null
      : JSON.stringify({ success: true, message, data, ...(pagination ? { pagination } : {}) }),
    { status, headers: { 'content-type': 'application/json' } },
  );
}

function setup(path, fetchMock) {
  vi.stubGlobal('fetch', fetchMock);
  const store = configureStore({
    reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
    middleware: (getDefault) => getDefault().concat(baseApi.middleware),
    preloadedState: { adminSession: { status: 'authenticated', user: { id: 'admin-id' } } },
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/catalog/categories" element={<CatalogPage kind="categories" />} />
          <Route path="/catalog/ingredients" element={<CatalogPage kind="ingredients" />} />
          <Route path="/catalog/products" element={<CatalogPage kind="products" />} />
          <Route path="/catalog/products/new" element={<CatalogPage kind="product-new" />} />
          <Route path="/catalog/products/:id" element={<CatalogPage kind="product-detail" />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

function requestFrom(input, init) {
  return input instanceof Request ? input : new Request(String(input), init);
}

afterEach(() => {
  clearPrivateContext();
  vi.unstubAllGlobals();
});

describe('rendered administrator catalog workflows', () => {
  it('uses full-width composition panels and supports multiple ingredient rows per size', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (url.pathname.endsWith('/admin/categories') || url.pathname.endsWith('/admin/ingredients'))
        return response([], { pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 } });
      return response({});
    });
    setup('/catalog/products/new', fetchMock);

    const composition = await screen.findByText('Raw ingredients for this size');
    expect(composition.closest('fieldset')).toHaveClass('catalog-composition-fieldset');
    expect(document.querySelectorAll('.catalog-composition-row')).toHaveLength(1);
    await user.click(screen.getByRole('button', { name: 'Add ingredient' }));
    expect(document.querySelectorAll('.catalog-composition-row')).toHaveLength(2);
    const remove = screen.getByRole('button', { name: 'Remove ingredient 2' });
    expect(remove).toHaveAttribute('title', 'Remove ingredient');
    await user.click(remove);
    expect(document.querySelectorAll('.catalog-composition-row')).toHaveLength(1);
  });

  it('hides one-page pagination and only requests another page after navigation', async () => {
    const user = userEvent.setup();
    const requestedPages = [];
    let totalPages = 1;
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (url.pathname.endsWith('/admin/categories')) {
        const page = Number(url.searchParams.get('page') ?? 1);
        requestedPages.push(page);
        return response(
          [{ id: categoryId, name: `Category ${page}`, status: 'active', version: 0 }],
          { pagination: { page, limit: 20, totalItems: totalPages * 20, totalPages } },
        );
      }
      return response([]);
    });
    setup('/catalog/categories', fetchMock);
    expect(await screen.findByRole('row', { name: /Category 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Catalog pages' })).not.toBeInTheDocument();

    totalPages = 2;
    await user.selectOptions(screen.getByLabelText('Status'), 'inactive');
    const next = await screen.findByRole('button', { name: 'Next page' });
    expect(next).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled();
    const callsBeforeHover = requestedPages.length;
    await user.hover(next);
    fireEvent.scroll(window);
    expect(requestedPages).toHaveLength(callsBeforeHover);
    await user.click(next);
    expect(await screen.findByRole('row', { name: /Category 2/ })).toBeInTheDocument();
    expect(requestedPages).toContain(2);
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
  });

  it('uploads a category image, attaches it with the returned version, and retrieves the saved image', async () => {
    const user = userEvent.setup();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:catalog-preview');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    class FormDataRequestStub {
      constructor(input, init = {}) {
        this.url = String(input);
        this.method = init.method ?? 'GET';
        this.headers = new Headers(init.headers);
        this.body = init.body;
      }
    }
    vi.stubGlobal('Request', FormDataRequestStub);
    const calls = [];
    const image = {
      assetId: 'gm_eaa11234-5678-4234-8123-123456789abc',
      altText: 'Fresh fruit',
      width: 40,
      height: 30,
      format: 'webp',
      url: '/api/v1/catalog/media/gm_eaa11234-5678-4234-8123-123456789abc',
    };
    let category;
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      calls.push({ method: request.method, path: url.pathname, headers: request.headers });
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (request.method === 'POST' && url.pathname.endsWith('/admin/catalog/media')) {
        return response(
          { ...image, previewUrl: `/api/v1/admin/catalog/media/${image.assetId}` },
          { status: 201 },
        );
      }
      if (request.method === 'POST' && url.pathname.endsWith('/admin/categories')) {
        category = {
          id: categoryId,
          name: 'Cut Fruits',
          status: 'active',
          customerVisible: true,
          version: 0,
        };
        return response(category, { status: 201 });
      }
      if (request.method === 'POST' && url.pathname.endsWith('/attachment')) {
        category = { ...category, image, version: 1 };
        return response({ resourceId: categoryId, version: 1, image });
      }
      return response(category ? [category] : [], {
        pagination: {
          page: 1,
          limit: 20,
          totalItems: category ? 1 : 0,
          totalPages: category ? 1 : 0,
        },
      });
    });
    setup('/catalog/categories', fetchMock);
    await user.click(await screen.findByRole('button', { name: 'Add category' }));
    await user.upload(
      screen.getByLabelText('Choose category image'),
      new File([new Uint8Array([1, 2, 3])], 'fruit.png', { type: 'image/png' }),
    );
    expect(await screen.findByAltText('Category image preview')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Name (required)'), 'Cut Fruits');
    await user.click(screen.getByRole('button', { name: 'Save category' }));
    expect(await screen.findByText(/Category created: Cut Fruits/)).toBeInTheDocument();
    expect(calls.find((call) => call.path.endsWith('/attachment'))?.headers.get('if-match')).toBe(
      '"0"',
    );
    expect(await screen.findByRole('img', { name: 'Fresh fruit' })).toBeInTheDocument();
  });

  it('shows a route-unavailable upload message and retains the backend support reference', async () => {
    const user = userEvent.setup();
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:failed-upload');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    class FormDataRequestStub {
      constructor(input, init = {}) {
        this.url = String(input);
        this.method = init.method ?? 'GET';
        this.headers = new Headers(init.headers);
        this.body = init.body;
      }
    }
    vi.stubGlobal('Request', FormDataRequestStub);
    const requestId = 'e3833bae-43a6-4956-82df-8bc66ab0a1f6';
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (request.method === 'POST' && url.pathname.endsWith('/admin/catalog/media')) {
        return new Response(
          JSON.stringify({
            success: false,
            message: 'Route not found',
            code: 'ROUTE_NOT_FOUND',
            requestId,
          }),
          { status: 404, headers: { 'content-type': 'application/json' } },
        );
      }
      return response([], { pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    });
    setup('/catalog/categories', fetchMock);
    await user.click(await screen.findByRole('button', { name: 'Add category' }));
    await user.upload(
      screen.getByLabelText('Choose category image'),
      new File([new Uint8Array([1, 2, 3])], 'fruit.png', { type: 'image/png' }),
    );

    expect(
      await screen.findByText(
        'Image upload is currently unavailable. Please try again or contact support.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`Support reference: ${requestId}`, { exact: false }),
    ).toBeInTheDocument();
  });

  it.each([
    ['/catalog/categories', 'categories', '/admin/categories'],
    ['/catalog/products', 'products', '/admin/products'],
    ['/catalog/ingredients', 'ingredients', '/admin/ingredients'],
  ])('clearing %s search restores its unfiltered first page', async (path, label, endpoint) => {
    const user = userEvent.setup();
    const calls = [];
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      calls.push(url);
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      return response([], {
        pagination: {
          page: Number(url.searchParams.get('page') ?? 1),
          limit: 20,
          totalItems: 0,
          totalPages: 0,
        },
      });
    });
    setup(path, fetchMock);
    const search = await screen.findByRole('searchbox', { name: `Search ${label}` });
    await user.type(search, 'carrot');
    await screen.findByText(/No matching records/);
    await user.click(await screen.findByRole('button', { name: `Clear ${label} search` }));
    expect(await screen.findByRole('heading', { name: `No ${label} yet` })).toBeInTheDocument();

    const listCalls = calls.filter((url) => url.pathname.endsWith(endpoint));
    expect(listCalls.some((url) => url.searchParams.get('search') === 'carrot')).toBe(true);
    const clearedCall = listCalls.at(-1);
    expect(clearedCall.searchParams.has('search')).toBe(false);
    expect(clearedCall.searchParams.get('page')).toBe('1');
  });

  it('creates an active visible category with one save action', async () => {
    const user = userEvent.setup();
    const calls = [];
    let category = null;
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      calls.push({
        method: request.method,
        path: url.pathname,
        body: request.method === 'GET' ? null : await request.clone().json(),
        headers: request.headers,
      });
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (request.method === 'POST' && url.pathname.endsWith('/admin/categories')) {
        category = {
          id: categoryId,
          name: calls.at(-1).body.name,
          slug: 'cut-fruits',
          status: calls.at(-1).body.status,
          customerVisible: true,
          featured: false,
          version: 0,
        };
        return response(category, { status: 201, message: 'Category created' });
      }
      if (
        request.method === 'PATCH' &&
        url.pathname.endsWith(`/admin/categories/${categoryId}/status`)
      ) {
        category = { ...category, status: calls.at(-1).body.status, version: category.version + 1 };
        return response(category, { message: 'Category status updated' });
      }
      if (url.pathname.endsWith('/admin/categories')) {
        return response(category ? [category] : [], {
          pagination: {
            page: 1,
            limit: 20,
            totalItems: category ? 1 : 0,
            totalPages: category ? 1 : 0,
          },
        });
      }
      return response(category ?? {}, { message: 'Category retrieved' });
    });
    vi.stubGlobal(
      'confirm',
      vi.fn(() => {
        throw new Error('native confirmation must not run');
      }),
    );
    setup('/catalog/categories', fetchMock);

    await user.click(await screen.findByRole('button', { name: 'Add category' }));
    await user.type(screen.getByLabelText('Name (required)'), 'Cut-Fruits');
    await user.type(screen.getByLabelText('Description (optional)'), 'Fresh Cut-Fruits');
    await user.click(screen.getByRole('button', { name: 'Save category' }));

    expect(await screen.findByText(/Category created: Cut-Fruits \(active\)/)).toBeInTheDocument();
    expect(category.status).toBe('active');
    const createCall = calls.find((call) => call.method === 'POST');
    expect(createCall.body).toMatchObject({
      name: 'Cut-Fruits',
      description: 'Fresh Cut-Fruits',
      parentId: null,
      status: 'active',
      customerVisible: true,
    });
    expect(calls.some((call) => call.path.endsWith('/status'))).toBe(false);
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('keeps duplicate errors actionable in the category form and includes a safe request reference', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (request.method === 'POST') {
        return new Response(
          JSON.stringify({
            success: false,
            code: 'DUPLICATE_RESOURCE',
            message: 'A catalog resource with that name or slug already exists.',
            requestId: 'req-synthetic-42',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        );
      }
      return response([], { pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    });
    setup('/catalog/categories', fetchMock);
    await user.click(await screen.findByRole('button', { name: 'Add category' }));
    await user.type(screen.getByLabelText('Name (required)'), 'Cut Vegetables');
    await user.click(screen.getByRole('button', { name: 'Save category' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a different name');
    expect(screen.getByRole('alert')).toHaveTextContent('req-synthetic-42');
    expect(screen.getByLabelText('Name (required)')).toHaveValue('Cut Vegetables');
  });

  it('preserves category edits and requires deliberate use of the refetched version after a stale write', async () => {
    const user = userEvent.setup();
    let serverVersion = 1;
    const calls = [];
    const category = {
      id: categoryId,
      name: 'Cut Vegetables',
      slug: 'cut-vegetables',
      status: 'inactive',
      customerVisible: true,
      featured: false,
      orderAcceptanceEnabled: true,
      version: 0,
    };
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      const body = request.method === 'GET' ? null : await request.clone().json();
      calls.push({ method: request.method, path: url.pathname, body, headers: request.headers });
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (url.pathname.endsWith(`/admin/categories/${categoryId}`) && request.method === 'GET') {
        return response({ ...category, version: serverVersion });
      }
      if (url.pathname.endsWith(`/admin/categories/${categoryId}`) && request.method === 'PATCH') {
        if (request.headers.get('if-match') !== `"${serverVersion}"`) {
          serverVersion = 2;
          return new Response(
            JSON.stringify({
              success: false,
              code: 'CATALOG_CONFLICT',
              message: 'Catalog resource changed; reload and retry.',
              requestId: 'req-stale',
            }),
            { status: 409, headers: { 'content-type': 'application/json' } },
          );
        }
        return response(
          { ...category, name: body.name, version: serverVersion + 1 },
          { message: 'Category updated' },
        );
      }
      return response([category], {
        pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
      });
    });
    setup('/catalog/categories', fetchMock);

    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const nameField = await screen.findByLabelText('Name (required)');
    await user.clear(nameField);
    await user.type(nameField, 'Cut Vegetable Mix');
    await user.click(screen.getByRole('button', { name: 'Save category' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Another administrator changed this record',
    );
    const reconcile = await screen.findByRole('button', {
      name: /Keep my edits and use server version 2/,
    });
    expect(nameField).toHaveValue('Cut Vegetable Mix');
    await user.click(reconcile);
    await user.click(screen.getByRole('button', { name: 'Save category' }));
    expect(await screen.findByText(/Category updated: Cut Vegetable Mix/)).toBeInTheDocument();
    const writes = calls.filter((call) => call.method === 'PATCH');
    expect(writes.map((call) => call.headers.get('if-match'))).toEqual(['"0"', '"2"']);
    expect(writes.map((call) => call.body.name)).toEqual([
      'Cut Vegetable Mix',
      'Cut Vegetable Mix',
    ]);
  });

  it('creates a product from the rendered form, sends supported fields, and opens the returned product', async () => {
    const user = userEvent.setup();
    const calls = [];
    const product = {
      id: productId,
      slug: 'cut-carrot',
      name: 'Cut Carrot',
      type: 'prepared_ingredient',
      categoryId,
      status: 'inactive',
      dietaryClassification: 'vegetarian',
      version: 0,
      variants: [],
    };
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      const body = ['GET', 'HEAD'].includes(request.method) ? null : await request.clone().json();
      calls.push({ method: request.method, path: url.pathname, body });
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (url.pathname.endsWith('/admin/categories'))
        return response(
          [
            {
              id: categoryId,
              name: 'Cut Vegetables',
              slug: 'cut-vegetables',
              status: 'active',
              version: 1,
            },
          ],
          { pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 } },
        );
      if (request.method === 'POST' && url.pathname.endsWith('/admin/products'))
        return response(product, { status: 201, message: 'Product created' });
      if (url.pathname.endsWith(`/admin/products/${productId}`))
        return response(product, { message: 'Product retrieved' });
      return response([], { pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    });
    setup('/catalog/products/new', fetchMock);

    await user.type(await screen.findByLabelText('Product name (required)'), 'Cut Carrot');
    await user.selectOptions(screen.getByLabelText('Primary category'), categoryId);
    await user.selectOptions(screen.getByLabelText('Product type'), 'prepared_ingredient');
    await user.selectOptions(
      screen.getByRole('combobox', { name: /Dietary classification/ }),
      'vegetarian',
    );
    await user.click(screen.getByRole('button', { name: 'Save draft' }));

    expect(await screen.findByRole('heading', { name: 'Cut Carrot' })).toBeInTheDocument();
    expect(
      await screen.findByText(
        'Draft Cut Carrot was saved. Add or complete variants and composition before publishing.',
      ),
    ).toBeInTheDocument();
    const createCall = calls.find(
      (call) => call.method === 'POST' && call.path.endsWith('/admin/products'),
    );
    expect(createCall.body).toMatchObject({
      name: 'Cut Carrot',
      categoryId,
      type: 'prepared_ingredient',
      dietaryClassification: 'vegetarian',
    });
    expect(createCall.body.status).toBeUndefined();
    expect(createCall.body.slug).toBeUndefined();
    expect(createCall.body.allergenStatus).toBeUndefined();
    expect(createCall.body.images).toBeUndefined();
    expect(createCall.body.variants).toBeUndefined();
  });

  it('publishes a product and size from one rendered form with exact INR conversion and an idempotency key', async () => {
    const user = userEvent.setup();
    const calls = [];
    const ingredient = { id: ingredientId, name: 'Carrot', dimension: 'mass', status: 'active' };
    const secondIngredientId = 'abcdef0123456789abcdef02';
    const secondIngredient = {
      id: secondIngredientId,
      name: 'Cabbage',
      dimension: 'mass',
      status: 'active',
    };
    const product = {
      id: productId,
      name: 'Cut Carrot',
      slug: 'cut-carrot',
      type: 'prepared_ingredient',
      status: 'active',
      version: 0,
      variants: [{ id: variantId, name: '250 g', status: 'active', pricePaise: 3500 }],
    };
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      calls.push({
        request,
        path: url.pathname,
        body: request.method === 'GET' ? null : await request.clone().json(),
      });
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (url.pathname.endsWith('/admin/categories'))
        return response([{ id: categoryId, name: 'Cut Vegetables' }], {
          pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
        });
      if (url.pathname.endsWith('/admin/ingredients'))
        return response([ingredient, secondIngredient], {
          pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
        });
      if (url.pathname.endsWith('/admin/products/publish'))
        return response(product, { status: 201, message: 'Product published' });
      if (url.pathname.endsWith(`/admin/products/${productId}`))
        return response(product, { message: 'Product retrieved' });
      return response([], { pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    });
    setup('/catalog/products/new', fetchMock);
    await user.type(await screen.findByLabelText('Product name (required)'), 'Cut Carrot');
    await user.selectOptions(screen.getByLabelText('Primary category'), categoryId);
    await user.selectOptions(screen.getByLabelText('Product type'), 'prepared_ingredient');
    await user.selectOptions(
      screen.getByRole('combobox', { name: /Dietary classification/ }),
      'vegan',
    );
    await user.selectOptions(screen.getByLabelText('Allergen declaration'), 'declared');
    await user.type(screen.getByLabelText('Pack amount'), '250');
    await user.type(screen.getByLabelText('Price (INR)'), '35.00');
    await user.selectOptions(screen.getByLabelText('Ingredient'), ingredientId);
    await user.type(screen.getByLabelText('Raw ingredient amount'), '275');
    await user.click(screen.getByRole('button', { name: 'Add ingredient' }));
    const ingredientSelectors = screen.getAllByLabelText('Ingredient');
    await user.selectOptions(ingredientSelectors[1], secondIngredientId);
    await user.type(screen.getAllByLabelText('Raw ingredient amount')[1], '30');
    await user.click(screen.getByRole('button', { name: 'Publish product' }));

    expect(await screen.findByRole('heading', { name: 'Cut Carrot' })).toBeInTheDocument();
    expect(await screen.findByText('Product Cut Carrot was published.')).toBeInTheDocument();
    const publication = calls.find((call) => call.path.endsWith('/admin/products/publish'));
    expect(publication.request.headers.get('idempotency-key')).toMatch(/^[A-Za-z0-9-]{36}$/u);
    expect(publication.body).toMatchObject({
      name: 'Cut Carrot',
      dietaryClassification: 'vegan',
      allergenInformation: { status: 'declared', items: [] },
      variants: [
        {
          name: '250 g',
          pricePaise: 3500,
          composition: [
            { ingredientId, amount: '275', unit: 'g' },
            { ingredientId: secondIngredientId, amount: '30', unit: 'g' },
          ],
        },
      ],
    });
  });

  it('surfaces backend field names for validation failures instead of a generic network message', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (request.method === 'POST')
        return new Response(
          JSON.stringify({
            success: false,
            code: 'VALIDATION_ERROR',
            message: 'Invalid catalog request: categoryId, type.',
            requestId: 'req-validation',
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      return response([{ id: categoryId, name: 'Cut Vegetables', status: 'active' }], {
        pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
      });
    });
    setup('/catalog/products/new', fetchMock);
    await user.type(await screen.findByLabelText('Product name (required)'), 'Cut Carrot');
    await user.selectOptions(screen.getByLabelText('Primary category'), categoryId);
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Invalid catalog request: categoryId, type.',
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Review these fields: categoryId, type.');
    expect(screen.getByLabelText('Product name (required)')).toHaveValue('Cut Carrot');
  });

  it('keeps values after a network failure and warns that the mutation outcome is uncertain without retrying', async () => {
    const user = userEvent.setup();
    let createCalls = 0;
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (request.method === 'POST' && url.pathname.endsWith('/admin/categories')) {
        createCalls += 1;
        throw new TypeError('synthetic transport failure');
      }
      return response([], { pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    });
    setup('/catalog/categories', fetchMock);
    await user.click(await screen.findByRole('button', { name: 'Add category' }));
    await user.type(screen.getByLabelText('Name (required)'), 'Cut Vegetables');
    await user.click(screen.getByRole('button', { name: 'Save category' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('request outcome is unknown');
    expect(screen.getByLabelText('Name (required)')).toHaveValue('Cut Vegetables');
    expect(createCalls).toBe(1);
  });

  it('creates an ingredient draft with the backend-supported dimension and shows the returned status', async () => {
    const user = userEvent.setup();
    let ingredient = null;
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (request.method === 'POST' && url.pathname.endsWith('/admin/ingredients')) {
        const body = await request.clone().json();
        ingredient = {
          id: ingredientId,
          name: body.name,
          dimension: body.dimension,
          baseUnit: 'mg',
          status: 'inactive',
          version: 0,
        };
        return response(ingredient, { status: 201, message: 'Ingredient created' });
      }
      if (url.pathname.endsWith('/admin/ingredients')) {
        return response(ingredient ? [ingredient] : [], {
          pagination: {
            page: 1,
            limit: 20,
            totalItems: ingredient ? 1 : 0,
            totalPages: ingredient ? 1 : 0,
          },
        });
      }
      return response(ingredient ?? {});
    });
    setup('/catalog/ingredients', fetchMock);
    await user.click(await screen.findByRole('button', { name: 'Add ingredient' }));
    await user.type(screen.getByLabelText('Name (required)'), 'Carrot');
    await user.selectOptions(screen.getByLabelText(/Measurement dimension/), 'mass');
    await user.click(screen.getByRole('button', { name: 'Save ingredient' }));
    expect(await screen.findByText(/Ingredient created: Carrot \(inactive\)/)).toBeInTheDocument();
    expect(screen.getByText('mg')).toBeInTheDocument();
    expect(ingredient).toMatchObject({
      name: 'Carrot',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'inactive',
    });
  });

  it('sends a versioned 250 g variant with exact paise and canonical ingredient composition', async () => {
    const user = userEvent.setup();
    const calls = [];
    let product = {
      id: productId,
      slug: 'cut-carrot',
      name: 'Cut Carrot',
      type: 'prepared_ingredient',
      categoryId,
      status: 'inactive',
      dietaryClassification: 'vegetarian',
      version: 3,
      variants: [],
    };
    const ingredient = {
      id: ingredientId,
      name: 'Carrot',
      dimension: 'mass',
      baseUnit: 'mg',
      status: 'active',
      version: 1,
    };
    const fetchMock = vi.fn(async (input, init) => {
      const request = requestFrom(input, init);
      const url = new URL(request.url);
      const body = ['GET', 'HEAD'].includes(request.method) ? null : await request.clone().json();
      calls.push({ method: request.method, path: url.pathname, body, headers: request.headers });
      if (url.pathname.endsWith('/auth/csrf')) return response({ csrfToken: 'test-csrf' });
      if (url.pathname.endsWith('/admin/ingredients'))
        return response([ingredient], {
          pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
        });
      if (
        request.method === 'POST' &&
        url.pathname.endsWith(`/admin/products/${productId}/variants`)
      ) {
        product = {
          ...product,
          version: 4,
          variants: [
            {
              id: variantId,
              name: body.name,
              quantity: { amount: body.amount, unit: body.unit },
              pricePaise: body.pricePaise,
              status: 'inactive',
              composition: [{ ingredientId, quantityBaseUnits: 250000 }],
            },
          ],
        };
        return response(product, { status: 201, message: 'Variant created' });
      }
      if (url.pathname.endsWith(`/admin/products/${productId}`))
        return response(product, { message: 'Product retrieved' });
      return response([], { pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    });
    setup(`/catalog/products/${productId}`, fetchMock);

    await user.click(await screen.findByRole('button', { name: 'Add variant' }));
    await user.type(screen.getByLabelText('Variant name'), '250 g');
    await user.type(screen.getByLabelText('Quantity'), '250');
    await user.selectOptions(screen.getByLabelText('Unit'), 'g');
    await user.type(screen.getByLabelText(/Price \(INR\)/), '35.00');
    await user.click(screen.getByRole('button', { name: 'Add ingredient' }));
    await user.selectOptions(screen.getByLabelText('Ingredient'), ingredientId);
    await user.type(screen.getByLabelText('Amount in canonical units'), '250000');
    await user.click(screen.getByRole('button', { name: 'Save variant' }));

    expect(await screen.findByText('₹35.00')).toBeInTheDocument();
    const variantCall = calls.find(
      (call) => call.method === 'POST' && call.path.endsWith('/variants'),
    );
    expect(variantCall.body).toMatchObject({
      name: '250 g',
      amount: '250',
      unit: 'g',
      pricePaise: 3500,
      composition: [{ ingredientId, amount: '250000', unit: 'mg' }],
    });
    expect(variantCall.headers.get('if-match')).toBe('"3"');
    expect(await screen.findByText(/version 4/)).toBeInTheDocument();
  });
});
