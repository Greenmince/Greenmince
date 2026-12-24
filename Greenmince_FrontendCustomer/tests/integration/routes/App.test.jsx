import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../src/App.jsx';
import ApplicationErrorBoundary from '../../../src/components/common/ApplicationErrorBoundary.jsx';
import { store } from '../../../src/redux/store/store.js';
import {
  sessionAuthenticated,
  sessionUnauthenticated,
  sessionUnknown,
} from '../../../src/redux/slices/sessionSlice.js';
import { baseApi } from '../../../src/redux/api/baseApi.js';

function renderAt(path) {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </Provider>,
  );
}

describe('application routes', () => {
  beforeEach(() => {
    store.dispatch(baseApi.util.resetApiState());
    store.dispatch(sessionUnauthenticated());
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ success: false, message: 'Unauthenticated' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        }),
    );
  });

  it('renders the customer homepage and accessible shell', () => {
    renderAt('/');
    expect(
      screen.getByRole('heading', { name: 'Freshness for your everyday table.' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Bottom navigation' })).getByRole('link', {
        name: 'Shop',
      }),
    ).toHaveAttribute('href', '/shop');
  });

  it('shows the not-found page for an unknown route', () => {
    renderAt('/does-not-exist');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('redirects unauthenticated customers away from a protected route', async () => {
    renderAt('/account/private');
    expect(
      await screen.findByRole('heading', { name: 'Welcome back' }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('protects direct cart navigation and redirects guests straight to login', async () => {
    renderAt('/cart');
    expect(
      await screen.findByRole('heading', { name: 'Welcome back' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Shopping cart' })).not.toBeInTheDocument();
  });

  it('protects saved-address navigation and makes no private address request as a guest', async () => {
    renderAt('/account/addresses');
    expect(
      await screen.findByRole('heading', { name: 'Welcome back' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(
      vi
        .mocked(globalThis.fetch)
        .mock.calls.some(([request]) => request.url.endsWith('/users/me/addresses')),
    ).toBe(false);
  });

  it('sends guest header and mobile cart links directly to login with a safe cart return path', async () => {
    const user = userEvent.setup();
    renderAt('/');
    const cartLinks = screen.getAllByRole('link', { name: 'Cart' });
    expect(cartLinks).toHaveLength(2);
    expect(cartLinks.every((link) => link.getAttribute('href') === '/account/login')).toBe(true);
    await user.click(cartLinks[0]);
    expect(
      await screen.findByRole('heading', { name: 'Welcome back' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Shopping cart' })).not.toBeInTheDocument();
  });

  it('keeps the cart route on its restoration state until authentication resolves', async () => {
    store.dispatch(sessionUnknown());
    renderAt('/cart');
    expect(screen.queryByRole('heading', { name: 'Welcome back' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Shopping cart' })).not.toBeInTheDocument();
    store.dispatch(sessionUnauthenticated());
    expect(
      await screen.findByRole('heading', { name: 'Welcome back' }, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it('shows the authenticated server cart and removes its contents immediately when the session ends', async () => {
    store.dispatch(
      sessionAuthenticated({ id: 'cart-owner', name: 'Customer', email: 'owner@example.test' }),
    );
    vi.mocked(globalThis.fetch).mockImplementation(async (request) => {
      if (request.url.endsWith('/users/me/cart'))
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              cartId: 'private-cart',
              version: 1,
              lines: [
                {
                  lineId: '33333333-3333-4333-8333-333333333333',
                  type: 'daily',
                  productId: '111111111111111111111111',
                  variantId: '22222222-2222-4222-8222-222222222222',
                  slot: 'morning',
                  deliveryDate: '2030-03-04',
                  quantity: 1,
                  acknowledged: {
                    name: 'Private customer greens',
                    variantName: 'One pack',
                    pricePaise: 500,
                  },
                  currentAmountPaise: 500,
                  issues: [],
                },
              ],
              acknowledgedSubtotalPaise: 500,
              delivery: { currentDeliveryChargesPaise: null },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      return new Response(JSON.stringify({ success: false, message: 'Unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    });
    renderAt('/cart');
    expect(
      await screen.findByText('Private customer greens', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    store.dispatch(sessionUnauthenticated());
    expect(
      await screen.findByRole('heading', { name: 'Welcome back' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Private customer greens')).not.toBeInTheDocument();
    expect(screen.queryByTestId('cart-count')).not.toBeInTheDocument();
  });

  it('replaces the visible server cart when the authenticated customer changes', async () => {
    store.dispatch(
      sessionAuthenticated({ id: 'first-owner', name: 'First', email: 'first@example.test' }),
    );
    let cartRequest = 0;
    vi.mocked(globalThis.fetch).mockImplementation(async (request) => {
      if (request.url.endsWith('/users/me/cart')) {
        cartRequest += 1;
        const name = cartRequest === 1 ? 'First customer selection' : 'Second customer selection';
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              cartId: `cart-${cartRequest}`,
              version: 1,
              lines: [
                {
                  lineId:
                    cartRequest === 1
                      ? '33333333-3333-4333-8333-333333333333'
                      : '44444444-4444-4444-8444-444444444444',
                  type: 'daily',
                  productId: '111111111111111111111111',
                  variantId: '22222222-2222-4222-8222-222222222222',
                  slot: 'morning',
                  deliveryDate: '2030-03-04',
                  quantity: 1,
                  acknowledged: { name, variantName: 'One pack', pricePaise: 500 },
                  currentAmountPaise: 500,
                  issues: [],
                },
              ],
              acknowledgedSubtotalPaise: 500,
              delivery: { currentDeliveryChargesPaise: null },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ success: false, message: 'Unavailable' }), {
        status: 503,
        headers: { 'content-type': 'application/json' },
      });
    });
    renderAt('/cart');
    expect(
      await screen.findByText('First customer selection', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    store.dispatch(
      sessionAuthenticated({ id: 'second-owner', name: 'Second', email: 'second@example.test' }),
    );
    expect(
      await screen.findByText('Second customer selection', {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByText('First customer selection')).not.toBeInTheDocument();
    expect(cartRequest).toBe(2);
  });

  it('shows a safe fallback when a route rendering error is caught', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function BrokenView() {
      throw new Error('private render detail');
    }
    render(
      <ApplicationErrorBoundary>
        <BrokenView />
      </ApplicationErrorBoundary>,
    );
    expect(
      screen.getByRole('heading', { name: 'This page could not be displayed' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('private render detail')).not.toBeInTheDocument();
  });
});
