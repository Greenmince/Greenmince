import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const queryMocks = vi.hoisted(() => ({ categories: vi.fn(), products: vi.fn(), product: vi.fn() }));
vi.mock('../../../src/redux/api/catalogApi.js', () => ({
  useGetPublicCategoriesQuery: queryMocks.categories,
  useGetPublicProductsQuery: queryMocks.products,
  useGetPublicProductQuery: queryMocks.product,
}));

import ShopPage from '../../../src/pages/shop/ShopPage.jsx';
import ProductDetailsPage from '../../../src/pages/shop/ProductDetailsPage.jsx';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import sessionReducer from '../../../src/redux/slices/sessionSlice.js';

const product = {
  id: 'p-1',
  slug: 'garden-greens',
  name: 'Garden greens',
  shortDescription: 'Returned description',
  category: { id: 'c-1', slug: 'greens', name: 'Greens' },
  catalogAvailability: 'available',
  images: [],
  variants: [
    {
      id: 'small',
      name: 'Small',
      quantity: { amount: '250', unit: 'g' },
      pricePaise: 4599,
      catalogAvailability: 'available',
      orderingAvailability: { eligible: true, deliveryDate: '2030-01-04' },
    },
    {
      id: 'large',
      name: 'Large',
      quantity: { amount: '500', unit: 'g' },
      pricePaise: 8000,
      catalogAvailability: 'temporarily_unavailable',
    },
  ],
};

function renderRoute(path, element = <ShopPage />) {
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer, session: sessionReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/shop" element={element} />
          <Route path="/categories/:slug" element={element} />
          <Route path="/products/:slug" element={<ProductDetailsPage />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

describe('customer shop and product details', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        if (url.pathname.endsWith('/scheduling/status')) {
          return new Response(
            JSON.stringify({ success: true, data: { targetDeliveryDate: '2030-01-04' } }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(
          JSON.stringify({ success: true, data: { eligible: false, eligibleSlots: [] } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
    queryMocks.categories.mockReturnValue({
      data: [{ id: 'c-1', slug: 'greens', name: 'Greens' }],
    });
    queryMocks.products.mockReturnValue({
      data: { items: [product], pagination: { page: 1, totalItems: 1, totalPages: 1 } },
      isLoading: false,
      isFetching: false,
      isError: false,
    });
    queryMocks.product.mockReturnValue({ data: product, isLoading: false, isError: false });
  });

  it('renders real listing data and category selection from the URL without authentication', () => {
    renderRoute('/categories/greens?search=garden&type=ingredient_kit&sort=name');
    expect(screen.getByRole('heading', { name: 'Greens' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Garden greens' })).toHaveAttribute(
      'href',
      '/products/garden-greens',
    );
    expect(queryMocks.products).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'greens',
        search: 'garden',
        type: 'ingredient_kit',
        sort: 'name',
      }),
      expect.anything(),
    );
  });

  it('uses descending direction for the recently added sort unless direction is explicit', () => {
    renderRoute('/shop?sort=createdAt');
    expect(queryMocks.products).toHaveBeenCalledWith(
      expect.objectContaining({ sort: 'createdAt', direction: 'desc' }),
      expect.anything(),
    );
  });

  it('debounces search URL updates and exposes supported filter and sorting controls', async () => {
    const user = userEvent.setup();
    renderRoute('/shop');
    await user.selectOptions(screen.getByLabelText('Product type'), 'meal');
    await waitFor(() =>
      expect(queryMocks.products).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'meal', page: 1 }),
        expect.anything(),
      ),
    );
    await user.type(screen.getByRole('searchbox', { name: 'Search products' }), 'greens');
    expect(screen.getByRole('searchbox', { name: 'Search products' })).toHaveValue('greens');
    await waitFor(() =>
      expect(queryMocks.products).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: 'greens', page: 1 }),
        expect.anything(),
      ),
    );
  });

  it('shows a genuine empty state and empty product count', () => {
    queryMocks.products.mockReturnValue({
      data: { items: [], pagination: { page: 1, totalItems: 0, totalPages: 0 } },
      isLoading: false,
      isFetching: false,
      isError: false,
    });
    renderRoute('/shop?search=missing');
    expect(screen.getByRole('heading', { name: 'No search results' })).toBeInTheDocument();
    expect(screen.getByText('0 products')).toBeInTheDocument();
  });

  it('uses backend pagination to request the next page', async () => {
    const user = userEvent.setup();
    queryMocks.products.mockReturnValue({
      data: {
        items: [product],
        pagination: { page: 1, totalItems: 25, totalPages: 3 },
      },
      isLoading: false,
      isFetching: false,
      isError: false,
    });
    renderRoute('/shop');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(queryMocks.products).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 12 }),
        expect.anything(),
      ),
    );
  });

  it('selects and reconciles variants while formatting integer paise', async () => {
    const user = userEvent.setup();
    renderRoute('/products/garden-greens');
    expect(screen.getAllByText('₹45.99')).toHaveLength(2);
    expect(screen.getByText(/Eligible for 2030-01-04/)).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Large/ }));
    expect(screen.getAllByText('₹80')).toHaveLength(2);
    expect(screen.getAllByText('Temporarily unavailable')).toHaveLength(2);
  });

  it('rejects invalid slugs before issuing a product request', () => {
    renderRoute('/products/INVALID%20SLUG');
    expect(screen.getByRole('heading', { name: 'Product not found' })).toBeInTheDocument();
    expect(queryMocks.product).toHaveBeenCalledWith(
      'INVALID SLUG',
      expect.objectContaining({ skip: true }),
    );
  });
});
