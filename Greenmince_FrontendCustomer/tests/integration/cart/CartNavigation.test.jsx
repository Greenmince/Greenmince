import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CartBadgeLink from '../../../src/components/cart/CartBadgeLink.jsx';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import sessionReducer, {
  sessionAuthenticated,
  sessionUnauthenticated,
  sessionUnknown,
} from '../../../src/redux/slices/sessionSlice.js';

const json = (data) =>
  new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

function createStore(status = 'authenticated') {
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer, session: sessionReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
  });
  if (status === 'authenticated')
    store.dispatch(sessionAuthenticated({ id: 'customer-badge', name: 'Customer' }));
  else if (status === 'unauthenticated') store.dispatch(sessionUnauthenticated());
  else store.dispatch(sessionUnknown());
  return store;
}

function LocationView() {
  const location = useLocation();
  return (
    <output aria-label="Current location">{`${location.pathname}|${location.state?.from || ''}`}</output>
  );
}

function BadgePair() {
  return (
    <>
      <CartBadgeLink />
      <CartBadgeLink bottom />
      <LocationView />
    </>
  );
}

function renderBadges(store) {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<BadgePair />} />
          <Route path="/account/login" element={<LocationView />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => vi.unstubAllGlobals());

describe('customer cart navigation badge', () => {
  it.each([
    [1, '1'],
    [12, '12'],
    [100, '99+'],
  ])(
    'shows %s server-returned commercial lines as %s on header and mobile',
    async (lineCount, label) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          json({ cartId: 'cart-badge', version: 2, lines: Array(lineCount).fill({}) }),
        ),
      );
      renderBadges(createStore());
      const badges = await screen.findAllByTestId('cart-count');
      expect(badges).toHaveLength(2);
      expect(badges.map((badge) => badge.textContent)).toEqual([label, label]);
      expect(badges.every((badge) => badge.className.includes('absolute'))).toBe(true);
    },
  );

  it('hides zero, unknown and unauthenticated counts without fabricating zero', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json({ cartId: 'cart-empty', version: 1, lines: [] })),
    );
    const emptyView = renderBadges(createStore());
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Cart' })).toHaveLength(2));
    expect(screen.queryByTestId('cart-count')).not.toBeInTheDocument();
    emptyView.unmount();

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const unknownStore = createStore('unknown');
    renderBadges(unknownStore);
    expect(screen.queryByTestId('cart-count')).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the cart label beside its recognizable icon and sends guests straight to login', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderBadges(createStore('unauthenticated'));
    const link = screen.getAllByRole('link', { name: 'Cart' })[1];
    expect(link).toHaveAttribute('href', '/account/login');
    expect(link.querySelector('.lucide-shopping-cart')).toBeInTheDocument();
    expect(link).toHaveTextContent('Cart');
    await user.click(link);
    expect(screen.getByLabelText('Current location')).toHaveTextContent('/account/login|/cart');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
