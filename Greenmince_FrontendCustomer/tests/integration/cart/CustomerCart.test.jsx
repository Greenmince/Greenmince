import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CartAddButton from '../../../src/components/cart/CartAddButton.jsx';
import DailyMealCartAction from '../../../src/components/cart/DailyMealCartAction.jsx';
import ComboCartAction from '../../../src/components/cart/ComboCartAction.jsx';
import SpecialDayCartAction from '../../../src/components/cart/SpecialDayCartAction.jsx';
import SpecialDayCard from '../../../src/components/specialDays/SpecialDayCard.jsx';
import CartPage from '../../../src/pages/cart/CartPage.jsx';
import { WeeklyPackageDetailsPage } from '../../../src/pages/discovery/DiscoveryPages.jsx';
import SignInPage from '../../../src/pages/auth/SignInPage.jsx';
import { AuthFlowProvider } from '../../../src/features/auth/authFlow.jsx';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import { cartApi, useAddDailyCartLineMutation } from '../../../src/redux/api/cartApi.js';
import sessionReducer, {
  sessionAuthenticated,
  sessionUnauthenticated,
} from '../../../src/redux/slices/sessionSlice.js';
import { clearCsrfToken, setCsrfToken } from '../../../src/redux/api/session.js';

const envelope = (data) => ({ success: true, data });
const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function createStore(authenticated = true) {
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer, session: sessionReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
  });
  if (authenticated) store.dispatch(sessionAuthenticated({ id: 'customer-1', name: 'Customer' }));
  else store.dispatch(sessionUnauthenticated());
  return store;
}

function AddDailyHarness() {
  const [addDaily] = useAddDailyCartLineMutation();
  return (
    <CartAddButton
      description="Seasonal Greens, 1 pack, next delivery, Morning (7:00 AM – 9:00 AM)"
      onAdd={(cart, idempotencyKey) =>
        addDaily({
          customerId: 'customer-1',
          cart,
          idempotencyKey,
          productId: '11111111-1111-4111-8111-111111111111',
          variantId: '22222222-2222-4222-8222-222222222222',
          slot: 'morning',
          quantity: 1,
          commercialRevision: 'a'.repeat(64),
        }).unwrap()
      }
    />
  );
}

function LocationView() {
  const location = useLocation();
  return (
    <p aria-label="Current path">
      {location.pathname}
      {location.search}
      {location.state?.from ? `|${location.state.from}` : ''}
    </p>
  );
}

function renderGuestAction(path, element, routePath) {
  const pathname = path.split('?', 1)[0];
  return render(
    <Provider store={createStore(false)}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={routePath || pathname} element={element} />
          <Route path="/account/login" element={<LocationView />} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  clearCsrfToken();
  vi.unstubAllGlobals();
});

describe('unified customer cart', () => {
  it('passively retrieves the authenticated cart without creating or mutating it', async () => {
    const fetchMock = vi.fn(async (request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname === '/api/v1/users/me/addresses')
        return json(
          envelope({
            addresses: [],
            addressCount: 0,
            maximumAddresses: 5,
            defaultAddressId: null,
            version: 0,
          }),
        );
      expect(pathname).toBe('/api/v1/users/me/cart');
      expect(request.headers.get('X-Cart-Activity')).toBe('passive');
      return json(
        envelope({
          cartId: null,
          version: null,
          emptyPreconditionIssuedAt: 1900000000000,
          lines: [],
          acknowledgedSubtotalPaise: 0,
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const store = createStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/cart']}>
          <CartPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(await screen.findByText('Your cart is empty')).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.filter(([request]) => new URL(request.url).pathname.endsWith('/cart')),
    ).toHaveLength(1);
    expect(fetchMock.mock.calls.every(([request]) => request.method === 'GET')).toBe(true);
  });

  it('records explicit cart activity only after the customer requests it', async () => {
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        requests.push({ url, request });
        if (url.pathname.endsWith('/cart'))
          return json(
            envelope({
              cartId: 'cart-active',
              version: 2,
              lines: [
                {
                  lineId: 'line-active',
                  type: 'daily',
                  productId: 'product-1',
                  variantId: 'variant-1',
                  deliveryDate: '2030-03-04',
                  slot: 'morning',
                  quantity: 1,
                  acknowledged: { name: 'Greens', variantName: 'One pack', pricePaise: 5000 },
                  issues: [],
                },
              ],
              acknowledgedSubtotalPaise: 5000,
            }),
          );
        if (url.pathname.endsWith('/cart/activity'))
          return json(envelope({ cartId: 'cart-active', version: 3, lines: [] }));
        if (url.pathname.includes('/scheduling/availability/'))
          return json(envelope({ eligibleSlots: ['morning'] }));
        return json(envelope({ csrfToken: 'synthetic-csrf' }));
      }),
    );
    const store = createStore();
    const user = userEvent.setup();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/cart']}>
          <CartPage />
        </MemoryRouter>
      </Provider>,
    );
    await screen.findByRole('heading', { name: 'Greens' });
    expect(requests.some(({ url }) => url.pathname.endsWith('/cart/activity'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Keep cart active' }));
    await waitFor(() =>
      expect(requests.some(({ url }) => url.pathname.endsWith('/cart/activity'))).toBe(true),
    );
    const activityRequest = requests.find(({ url }) =>
      url.pathname.endsWith('/cart/activity'),
    ).request;
    expect(activityRequest.method).toBe('POST');
    expect(activityRequest.headers.get('If-Match')).toBe('"cart-active:2"');
    expect(activityRequest.headers.get('Idempotency-Key')).toMatch(/^[a-f\d]{32}$/u);
    expect(await activityRequest.clone().json()).toEqual({});
  });

  it('replaces the displayed private cart when the authenticated customer changes', async () => {
    let cartReads = 0;
    const fetchMock = vi.fn(async (request) => {
      if (new URL(request.url).pathname.endsWith('/cart')) {
        cartReads += 1;
        const name = cartReads === 1 ? 'Customer one package' : 'Customer two package';
        return json(
          envelope({
            cartId: `cart-${cartReads}`,
            version: 1,
            lines: [
              {
                lineId: `line-${cartReads}`,
                type: 'weekly',
                packageId: `package-${cartReads}`,
                mealPeriod: 'lunch',
                deliveryWeek: '2030-03-03',
                quantity: 1,
                selections: [],
                acknowledged: { name, pricePaise: 10000 },
                issues: [],
              },
            ],
            acknowledgedSubtotalPaise: 10000,
          }),
        );
      }
      return json(envelope({}));
    });
    vi.stubGlobal('fetch', fetchMock);
    const store = createStore();
    const rendered = render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/cart']}>
          <CartPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(
      await screen.findByRole('heading', { name: 'Customer one package' }),
    ).toBeInTheDocument();
    store.dispatch(sessionAuthenticated({ id: 'customer-2', name: 'Second customer' }));
    expect(
      await screen.findByRole('heading', { name: 'Customer two package' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Customer one package' })).not.toBeInTheDocument();
    expect(cartReads).toBe(2);
    rendered.unmount();
  });

  it('renders server lines and keeps package/combo component semantics inside one commercial line', async () => {
    const fetchMock = vi.fn(async (request) => {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/cart'))
        return json(
          envelope({
            cartId: 'cart-1',
            version: 4,
            lines: [
              {
                lineId: 'line-1',
                type: 'combo',
                comboId: 'combo-1',
                deliveryDate: '2030-03-04',
                slot: 'evening',
                quantity: 2,
                acknowledged: { name: 'Family combo', pricePaise: 24500 },
                components: [{ name: 'Rice', variantName: '1 kg', quantity: 2 }],
                issues: [],
              },
            ],
            acknowledgedSubtotalPaise: 49000,
          }),
        );
      return json(envelope({ eligibleSlots: ['evening'] }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const store = createStore();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/cart']}>
          <CartPage />
        </MemoryRouter>
      </Provider>,
    );
    expect(await screen.findByText('Family combo')).toBeInTheDocument();
    expect(screen.getByText(/Combo offer/)).toBeInTheDocument();
    expect(screen.getByText(/Rice/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getAllByText(/Evening \(4:30 PM – 6:30 PM IST\)/)).toHaveLength(2),
    );
    expect(screen.getByText('₹245')).toBeInTheDocument();
  });

  it('requires an explicit confirmation and sends the backend daily-line contract with If-Match and an idempotency key', async () => {
    const calls = [];
    const fetchMock = vi.fn(async (request) => {
      const url = new URL(request.url);
      calls.push({ url, request });
      if (url.pathname.endsWith('/cart'))
        return json(
          envelope({
            cartId: 'cart-2',
            version: 7,
            lines: [],
            emptyPreconditionIssuedAt: 1900000000000,
          }),
        );
      if (url.pathname.endsWith('/cart/daily'))
        return json(
          envelope({
            cartId: 'cart-2',
            version: 8,
            lines: [],
            acknowledgedSubtotalPaise: 12500,
          }),
        );
      return json(envelope({ csrfToken: 'synthetic-csrf', expiresAt: '2030-01-01T00:00:00.000Z' }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const store = createStore();
    const user = userEvent.setup();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/products/seasonal-greens']}>
          <AddDailyHarness />
        </MemoryRouter>
      </Provider>,
    );
    const addButton = await screen.findByRole('button', { name: 'Add to cart' });
    await waitFor(() => expect(addButton).toBeEnabled());
    await user.click(addButton);
    expect(screen.getByRole('dialog', { name: 'Confirm cart selection' })).toBeInTheDocument();
    expect(calls.some(({ url }) => url.pathname.endsWith('/cart/daily'))).toBe(false);
    await user.click(screen.getByRole('button', { name: 'Confirm and add' }));
    await waitFor(() =>
      expect(calls.some(({ url }) => url.pathname.endsWith('/cart/daily'))).toBe(true),
    );
    const mutation = calls.find(({ url }) => url.pathname.endsWith('/cart/daily')).request;
    const payload = await mutation.clone().json();
    expect(payload).toEqual({
      productId: '11111111-1111-4111-8111-111111111111',
      variantId: '22222222-2222-4222-8222-222222222222',
      slot: 'morning',
      quantity: 1,
      commercialRevision: 'a'.repeat(64),
    });
    expect(mutation.headers.get('If-Match')).toBe('"cart-2:7"');
    expect(mutation.headers.get('Idempotency-Key')).toMatch(/^[a-f\d]{32}$/u);
    expect(await screen.findByRole('status')).toHaveTextContent('server confirmed');
  });

  it('keeps public browsing available while directing a protected action to sign-in with a safe return path', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const store = createStore(false);
    const user = userEvent.setup();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/products/greens?variant=one']}>
          <Routes>
            <Route path="/products/:slug" element={<CartAddButton onAdd={vi.fn()} />} />
            <Route path="/account/login" element={<LocationView />} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    await user.click(screen.getByRole('button', { name: 'Add to cart' }));
    expect(screen.getByText('/account/login|/products/greens?variant=one')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires login before a Daily Meal add and sends no cart request as a guest', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderGuestAction(
      '/meals?period=lunch',
      <>
        <DailyMealCartAction
          product={{ id: '11111111-1111-4111-8111-111111111111', name: 'Lunch bowl' }}
          variant={{ id: '22222222-2222-4222-8222-222222222222', name: 'Regular' }}
          deliveryDate="2030-03-04"
          eligibleSlots={['noon']}
          commercialRevision={'a'.repeat(64)}
          initialSlot="noon"
        />
        <LocationView />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Add to cart' }));
    expect(screen.getByLabelText('Current path')).toHaveTextContent(
      '/account/login|/meals?period=lunch',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires login before the protected Weekly Package cart review', async () => {
    const packageId = '10101010-1010-4010-8010-101010101010';
    const dates = ['2030-03-04', '2030-03-05', '2030-03-06', '2030-03-07', '2030-03-08'];
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        requests.push(url.pathname);
        if (url.pathname === `/api/v1/weekly-packages/${packageId}`)
          return json(
            envelope({
              package: {
                id: packageId,
                name: 'Lunch package',
                status: 'active',
                available: true,
                mealPeriod: 'lunch',
              },
              packageEligible: true,
              bookingSunday: '2030-03-03',
              fixedSlot: 'noon',
              pricePaise: 12000,
              days: dates.map((deliveryDate) => ({
                deliveryDate,
                dayOfWeek: 'Monday',
                meals: [
                  {
                    product: { id: 'product-id', name: 'Lunch bowl' },
                    variant: { id: 'variant-id', name: 'Regular', pricePaise: 2400 },
                    eligible: true,
                  },
                ],
              })),
            }),
          );
        return json(envelope({}), 404);
      }),
    );
    const user = userEvent.setup();
    renderGuestAction(
      `/weekly-packages/${packageId}`,
      <>
        <WeeklyPackageDetailsPage />
        <LocationView />
      </>,
      '/weekly-packages/:packageId',
    );
    const controls = await screen.findAllByLabelText('Meal and variant');
    for (const control of controls)
      await user.selectOptions(
        control,
        JSON.stringify({ productId: 'product-id', variantId: 'variant-id' }),
      );
    await user.click(screen.getByRole('button', { name: 'Review package for cart' }));
    expect(screen.getByLabelText('Current path')).toHaveTextContent(
      `/account/login|/weekly-packages/${packageId}`,
    );
    expect(requests.some((path) => path.endsWith('/users/me/cart/weekly/review'))).toBe(false);
    expect(requests.some((path) => path.endsWith('/users/me/cart'))).toBe(false);
  });

  it('requires login before the protected Combo Offer review', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderGuestAction(
      '/combo-offers?slot=noon',
      <>
        <ComboCartAction
          evaluation={{
            combo: { id: '33333333-3333-4333-8333-333333333333', name: 'Lunch combo' },
            eligibleSlots: ['noon'],
          }}
        />
        <LocationView />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Review current combo selection' }));
    expect(screen.getByLabelText('Current path')).toHaveTextContent(
      '/account/login|/combo-offers?slot=noon',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires login before a Special Day offering add after public eligibility is checked', async () => {
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        requests.push(url.pathname);
        if (url.pathname.includes('/scheduling/availability/'))
          return json(
            envelope({
              eligible: true,
              eligibleSlots: ['noon'],
              commercialRevision: 'b'.repeat(64),
            }),
          );
        return json(envelope({}), 404);
      }),
    );
    const user = userEvent.setup();
    renderGuestAction(
      '/special-days/event-1',
      <>
        <SpecialDayCartAction
          event={{
            id: 'event-1',
            name: 'Seasonal day',
            orderable: true,
            eligibleDeliveryDate: '2030-03-04',
            deliveryDates: ['2030-03-04'],
          }}
          offering={{
            orderable: true,
            product: {
              id: '11111111-1111-4111-8111-111111111111',
              name: 'Rice',
              orderingPolicy: 'lunch',
            },
            variant: { id: '22222222-2222-4222-8222-222222222222', name: 'Regular' },
          }}
        />
        <LocationView />
      </>,
    );
    await user.click(await screen.findByRole('button', { name: 'Add to cart' }));
    expect(screen.getByLabelText('Current path')).toHaveTextContent(
      '/account/login|/special-days/event-1',
    );
    expect(requests.some((path) => path.endsWith('/users/me/cart'))).toBe(false);
    expect(requests.some((path) => path.endsWith('/users/me/cart/daily'))).toBe(false);
  });

  it('returns after login without replaying the guest add intent', async () => {
    const requests = [];
    const addIntent = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        if (request.url.endsWith('/auth/csrf?context=preauth'))
          return json(envelope({ csrfToken: 'guest-login-csrf' }));
        if (request.url.endsWith('/auth/login'))
          return json(
            envelope({
              user: { id: 'customer-1', name: 'Customer', email: 'customer@example.test' },
              csrfToken: 'session-after-login',
            }),
          );
        if (request.url.endsWith('/users/me/cart'))
          return json(envelope({ cartId: 'cart-after-login', version: 1, lines: [] }));
        return json(envelope({}), 404);
      }),
    );
    const user = userEvent.setup();
    render(
      <Provider store={createStore(false)}>
        <MemoryRouter initialEntries={['/products/greens?variant=one']}>
          <AuthFlowProvider>
            <Routes>
              <Route
                path="/products/greens"
                element={
                  <>
                    <CartAddButton onAdd={addIntent} />
                    <LocationView />
                  </>
                }
              />
              <Route path="/account/login" element={<SignInPage />} />
            </Routes>
          </AuthFlowProvider>
        </MemoryRouter>
      </Provider>,
    );
    await user.click(screen.getByRole('button', { name: 'Add to cart' }));
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
    expect(requests.some((request) => request.url.endsWith('/users/me/cart'))).toBe(false);
    await user.type(screen.getByLabelText('Email address'), 'customer@example.test');
    await user.type(screen.getByLabelText('Password'), 'existing short password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByLabelText('Current path')).toHaveTextContent(
      '/products/greens?variant=one',
    );
    await waitFor(() =>
      expect(requests.some((request) => request.url.endsWith('/users/me/cart'))).toBe(true),
    );
    expect(requests.some((request) => request.url.endsWith('/cart/daily'))).toBe(false);
    expect(addIntent).not.toHaveBeenCalled();
  });

  it('maps a returned Special Day offering to the supported ordinary daily selection payload', async () => {
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        requests.push({ url, request });
        if (url.pathname.endsWith('/cart'))
          return json(envelope({ cartId: 'cart-event', version: 3, lines: [] }));
        if (url.pathname.includes('/scheduling/availability/'))
          return json(
            envelope({
              eligible: true,
              eligibleSlots: ['noon'],
              deliveryDate: '2030-03-04',
              commercialRevision: 'b'.repeat(64),
            }),
          );
        if (url.pathname.endsWith('/cart/daily'))
          return json(envelope({ cartId: 'cart-event', version: 4, lines: [] }));
        return json(envelope({ csrfToken: 'synthetic-csrf' }));
      }),
    );
    const store = createStore();
    const user = userEvent.setup();
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/special-days/event-1']}>
          <SpecialDayCartAction
            event={{
              id: 'event-1',
              name: 'Harvest day',
              orderable: true,
              eligibleDeliveryDate: '2030-03-04',
              deliveryDates: ['2030-03-04'],
            }}
            offering={{
              orderable: true,
              product: {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'Harvest rice',
                orderingPolicy: 'lunch',
              },
              variant: { id: '22222222-2222-4222-8222-222222222222', name: 'Family pack' },
            }}
          />
        </MemoryRouter>
      </Provider>,
    );
    const addButton = await screen.findByRole('button', { name: 'Add to cart' });
    await waitFor(() => expect(addButton).toBeEnabled());
    await user.click(addButton);
    await screen.findByRole('dialog', { name: 'Confirm cart selection' });
    await user.click(screen.getByRole('button', { name: 'Confirm and add' }));
    await waitFor(() =>
      expect(requests.some(({ url }) => url.pathname.endsWith('/cart/daily'))).toBe(true),
    );
    const request = requests.find(({ url }) => url.pathname.endsWith('/cart/daily')).request;
    expect(await request.clone().json()).toMatchObject({
      productId: '11111111-1111-4111-8111-111111111111',
      variantId: '22222222-2222-4222-8222-222222222222',
      slot: 'noon',
      quantity: 1,
      commercialRevision: 'b'.repeat(64),
    });
    expect(await request.clone().json()).not.toHaveProperty('eventId');
  });

  it('does not expose an event purchase action outside the event returned eligible delivery date', () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    render(
      <SpecialDayCard
        showCartActions
        evaluation={{
          event: {
            id: 'event-2',
            name: 'Seasonal collection',
            orderable: true,
            deliveryDates: ['2030-03-05'],
            eligibleDeliveryDate: '2030-03-04',
          },
          offerings: [
            {
              orderable: true,
              product: { id: 'product-1', name: 'Rice' },
              variant: { id: 'variant-1', name: 'Bag' },
            },
          ],
        }}
      />,
    );
    expect(
      screen.queryByRole('button', { name: 'Choose this event offering' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add to cart' })).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('preserves weekly package and combo requests as independent commercial lines', async () => {
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        return json(envelope({ cartId: 'cart-3', version: 9, lines: [] }));
      }),
    );
    setCsrfToken('synthetic-csrf', 'session');
    const store = createStore();
    const cart = { cartId: 'cart-3', version: 8 };
    const selections = [
      {
        deliveryDate: '2030-03-04',
        productId: '11111111-1111-4111-8111-111111111111',
        variantId: '22222222-2222-4222-8222-222222222222',
        commercialRevision: 'c'.repeat(64),
      },
      {
        deliveryDate: '2030-03-05',
        productId: '11111111-1111-4111-8111-111111111111',
        variantId: '22222222-2222-4222-8222-222222222222',
        commercialRevision: 'c'.repeat(64),
      },
      {
        deliveryDate: '2030-03-06',
        productId: '11111111-1111-4111-8111-111111111111',
        variantId: '22222222-2222-4222-8222-222222222222',
        commercialRevision: 'c'.repeat(64),
      },
      {
        deliveryDate: '2030-03-07',
        productId: '11111111-1111-4111-8111-111111111111',
        variantId: '22222222-2222-4222-8222-222222222222',
        commercialRevision: 'c'.repeat(64),
      },
      {
        deliveryDate: '2030-03-08',
        productId: '11111111-1111-4111-8111-111111111111',
        variantId: '22222222-2222-4222-8222-222222222222',
        commercialRevision: 'c'.repeat(64),
      },
    ];
    await store
      .dispatch(
        cartApi.endpoints.addWeeklyCartLine.initiate({
          customerId: 'customer-1',
          cart,
          idempotencyKey: 'weekly-key-00000001',
          packageId: '33333333-3333-4333-8333-333333333333',
          bookingSunday: '2030-03-03',
          selections,
          quantity: 2,
          packageRevision: 'd'.repeat(64),
        }),
      )
      .unwrap();
    await store
      .dispatch(
        cartApi.endpoints.addComboCartLine.initiate({
          customerId: 'customer-1',
          cart: { cartId: 'cart-3', version: 9 },
          idempotencyKey: 'combo-key-0000000001',
          comboId: '44444444-4444-4444-8444-444444444444',
          slot: 'evening',
          quantity: 1,
          commercialRevision: 'e'.repeat(64),
        }),
      )
      .unwrap();
    const weeklyRequest = requests.find((request) =>
      new URL(request.url).pathname.endsWith('/cart/weekly'),
    );
    const comboRequest = requests.find((request) =>
      new URL(request.url).pathname.endsWith('/cart/combos'),
    );
    expect(await weeklyRequest.clone().json()).toMatchObject({
      packageId: '33333333-3333-4333-8333-333333333333',
      selections,
      quantity: 2,
    });
    expect(await comboRequest.clone().json()).toEqual({
      comboId: '44444444-4444-4444-8444-444444444444',
      slot: 'evening',
      quantity: 1,
      commercialRevision: 'e'.repeat(64),
    });
    expect(weeklyRequest.headers.get('If-Match')).toBe('"cart-3:8"');
    expect(comboRequest.headers.get('If-Match')).toBe('"cart-3:9"');
  });
});
