import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import sessionReducer from '../../../src/redux/slices/sessionSlice.js';
import { clearCsrfToken } from '../../../src/redux/api/session.js';
import {
  ComboOffersPage,
  ComboOfferDetailsPage,
  DailyMealsPage,
  SpecialDayDetailsPage,
  WeeklyPackageDetailsPage,
  WeeklyPackagesPage,
} from '../../../src/pages/discovery/DiscoveryPages.jsx';

const response = (data, extra = {}) => ({ success: true, data, ...extra });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const createStore = () =>
  configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer, session: sessionReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
  });
const renderPage = (path, element, route = '*') =>
  (() => {
    const store = createStore();
    const result = render(
      <Provider store={store}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={element} />
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    return { ...result, store };
  })();

beforeEach(() => {
  clearCsrfToken();
  vi.unstubAllGlobals();
});

describe('customer discovery routes', () => {
  it('uses URL-backed meal period/date controls and requests the supported menu query', async () => {
    const fetchMock = vi.fn(async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/v1/scheduling/status') {
        return json(response({ targetDeliveryDate: '2030-01-04' }));
      }
      if (url.pathname === '/api/v1/scheduling/availability/p1/v1') {
        return json(
          response({
            eligible: true,
            eligibleSlots: ['morning'],
            commercialRevision: 'a'.repeat(64),
          }),
        );
      }
      expect(url.pathname).toBe('/api/v1/scheduling/menu');
      expect(url.searchParams.get('deliveryDate')).toBe('2030-01-04');
      return json(
        response({
          deliveryDate: '2030-01-04',
          evaluatedAt: '2030-01-03T10:00:00.000Z',
          mealPeriods: {
            breakfast: {
              deliveryDate: '2030-01-04',
              offerings: [
                {
                  product: { id: 'p1', name: 'Breakfast bowl', images: [] },
                  variant: { id: 'v1', name: 'One portion', pricePaise: 12500 },
                  availability: { eligible: true },
                },
              ],
            },
            lunch: { offerings: [] },
            dinner: { offerings: [] },
          },
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage('/meals?period=breakfast&deliveryDate=2030-01-04', <DailyMealsPage />);
    expect(await screen.findByRole('heading', { name: 'Breakfast bowl' })).toBeInTheDocument();
    expect(screen.getByText('₹125')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Meal period' })).toHaveValue('breakfast');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('lists weekly packages and exposes the actual package detail route', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          response([
            {
              package: {
                id: '10101010-1010-4010-8010-101010101010',
                name: 'Weekday meals',
                status: 'active',
                available: true,
                mealPeriod: 'lunch',
              },
              pricePaise: 20000,
              packageEligible: false,
              bookingState: 'closed',
              fixedSlot: 'noon',
              deliveryDates: [],
              days: [],
            },
          ]),
        ),
      ),
    );
    renderPage('/weekly-packages', <WeeklyPackagesPage />);
    expect(await screen.findByRole('link', { name: 'View package schedule' })).toHaveAttribute(
      'href',
      '/weekly-packages/10101010-1010-4010-8010-101010101010',
    );
  });

  it('sends only the five returned daily selections to the read-only eligibility operation', async () => {
    const packageId = '10101010-1010-4010-8010-101010101010';
    const dates = ['2030-01-07', '2030-01-08', '2030-01-09', '2030-01-10', '2030-01-11'];
    const packageData = {
      package: {
        id: packageId,
        name: 'Weekday meals',
        status: 'active',
        available: true,
        mealPeriod: 'lunch',
      },
      pricePaise: 20000,
      packageEligible: true,
      bookingSunday: '2030-01-06',
      fixedSlot: 'noon',
      days: dates.map((deliveryDate) => ({
        deliveryDate,
        meals: [
          {
            product: { id: 'product-id', name: `Meal ${deliveryDate}`, orderingPolicy: 'lunch' },
            variant: { id: 'variant-id', name: 'Regular', pricePaise: 5000 },
            eligible: true,
          },
        ],
      })),
    };
    let submitted;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        if (url.pathname === `/api/v1/weekly-packages/${packageId}`)
          return json(response(packageData));
        if (url.pathname === '/api/v1/auth/csrf')
          return json(response({ csrfToken: 'synthetic-csrf', expiresAt: Date.now() + 60000 }));
        if (url.pathname === `/api/v1/weekly-packages/${packageId}/eligibility`) {
          submitted = JSON.parse(await request.text());
          return json(response({ selection: { eligible: true, selections: [] } }));
        }
        return json({ success: false, message: 'Not found' }, 404);
      }),
    );
    const user = userEvent.setup();
    renderPage(
      `/weekly-packages/${packageId}`,
      <WeeklyPackageDetailsPage />,
      '/weekly-packages/:packageId',
    );
    const controls = await screen.findAllByLabelText('Meal and variant');
    for (let index = 0; index < 5; index += 1) {
      await user.selectOptions(
        controls[index],
        JSON.stringify({ productId: 'product-id', variantId: 'variant-id' }),
      );
    }
    await user.click(screen.getByRole('button', { name: 'Check selected meals' }));
    await waitFor(() => expect(submitted?.selections).toHaveLength(5));
    expect(submitted.bookingSunday).toBe('2030-01-06');
    expect(submitted.selections.map((item) => item.deliveryDate)).toEqual(dates);
    expect(
      await screen.findByText(/The backend currently reports this selection as eligible/u),
    ).toBeInTheDocument();
  });

  it('keeps combo pagination controls and labels an empty public result honestly', async () => {
    const fetchMock = vi.fn(async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/v1/scheduling/status') {
        return json(response({ businessDate: '2030-01-01', targetDeliveryDate: '2030-01-02' }));
      }
      return json(
        response([], { pagination: { page: 2, limit: 12, totalItems: 0, totalPages: 0 } }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage('/combo-offers?page=2&slot=noon', <ComboOffersPage />);
    expect(await screen.findByText('No combo offers are listed right now')).toBeInTheDocument();
    const comboRequest = fetchMock.mock.calls.find(
      ([request]) =>
        new URL(request.url).pathname.endsWith('/combo-offers/') &&
        new URL(request.url).searchParams.get('slot') === 'noon',
    );
    expect(new URL(comboRequest[0].url).searchParams.get('slot')).toBe('noon');
    expect(new URL(comboRequest[0].url).searchParams.has('deliveryDate')).toBe(false);
    expect(screen.getByRole('combobox', { name: 'Filter by delivery slot' })).toHaveValue('noon');
    expect(screen.getByRole('option', { name: 'Noon (12:00 PM – 2:00 PM IST)' })).toHaveValue(
      'noon',
    );
  });

  it.each([
    ['past date', '2030-01-01', false],
    ['same-day date', '2030-01-02', false],
    ['backend next delivery date', '2030-01-03', true],
    ['unsupported later date', '2030-01-04', false],
    ['invalid date-only value', '2030-02-30', false],
  ])(
    'only sends the backend-supported date for %s',
    async (_caseName, requestedDate, supported) => {
      const fetchMock = vi.fn(async (request) => {
        const url = new URL(request.url);
        if (url.pathname === '/api/v1/scheduling/status') {
          return json(response({ businessDate: '2030-01-02', targetDeliveryDate: '2030-01-03' }));
        }
        return json(response([]));
      });
      vi.stubGlobal('fetch', fetchMock);
      renderPage(`/combo-offers?deliveryDate=${requestedDate}`, <ComboOffersPage />);
      await screen.findByText('No combo offers are listed right now');
      await waitFor(() =>
        expect(
          fetchMock.mock.calls.some(([request]) => {
            const url = new URL(request.url);
            return (
              url.pathname.endsWith('/combo-offers/') &&
              url.searchParams.get('deliveryDate') === (supported ? requestedDate : null)
            );
          }),
        ).toBe(true),
      );
      const comboRequest = fetchMock.mock.calls.find(
        ([request]) =>
          new URL(request.url).pathname.endsWith('/combo-offers/') &&
          new URL(request.url).searchParams.has('deliveryDate') === supported,
      );
      expect(new URL(comboRequest[0].url).searchParams.get('deliveryDate')).toBe(
        supported ? requestedDate : null,
      );
      if (!supported) {
        expect(await screen.findByText(/was not sent to the Combo Offers API/)).toBeInTheDocument();
      }
    },
  );

  it('keeps a date filter only while it matches the polled IST business target', async () => {
    let statusReads = 0;
    const fetchMock = vi.fn(async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/v1/scheduling/status') {
        statusReads += 1;
        return json(
          response({
            businessDate: statusReads === 1 ? '2030-01-02' : '2030-01-03',
            targetDeliveryDate: statusReads === 1 ? '2030-01-03' : '2030-01-04',
          }),
        );
      }
      return json(response([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    const { store } = renderPage('/combo-offers?deliveryDate=2030-01-03', <ComboOffersPage />);
    await screen.findByText('No combo offers are listed right now');
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([request]) =>
            new URL(request.url).pathname.endsWith('/combo-offers/') &&
            new URL(request.url).searchParams.get('deliveryDate') === '2030-01-03',
        ),
      ).toBe(true),
    );
    const initial = fetchMock.mock.calls.find(
      ([request]) =>
        new URL(request.url).pathname.endsWith('/combo-offers/') &&
        new URL(request.url).searchParams.get('deliveryDate') === '2030-01-03',
    );
    expect(new URL(initial[0].url).searchParams.get('deliveryDate')).toBe('2030-01-03');

    const callsBeforeRollover = fetchMock.mock.calls.length;
    await store
      .dispatch(
        baseApi.endpoints.getHomepageOrderingStatus.initiate(undefined, { forceRefetch: true }),
      )
      .unwrap();
    await waitFor(() => expect(statusReads).toBeGreaterThanOrEqual(2));
    expect(
      await screen.findByText(/no longer the next supported business date/),
    ).toBeInTheDocument();
    const requestsAfterRollover = fetchMock.mock.calls
      .slice(callsBeforeRollover)
      .filter(([request]) => new URL(request.url).pathname.endsWith('/combo-offers/'));
    expect(
      requestsAfterRollover.every(
        ([request]) => !new URL(request.url).searchParams.has('deliveryDate'),
      ),
    ).toBe(true);
  });

  it('does not send an unsupported delivery-slot identifier from the URL', async () => {
    const fetchMock = vi.fn(async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/api/v1/scheduling/status') {
        return json(response({ businessDate: '2030-01-02', targetDeliveryDate: '2030-01-03' }));
      }
      return json(response([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    renderPage('/combo-offers?slot=late_night', <ComboOffersPage />);
    await screen.findByText('No combo offers are listed right now');
    const comboRequest = fetchMock.mock.calls.find(([request]) =>
      new URL(request.url).pathname.endsWith('/combo-offers/'),
    );
    expect(new URL(comboRequest[0].url).searchParams.has('slot')).toBe(false);
    expect(
      await screen.findByText(/unsupported and was not sent to the Combo Offers API/),
    ).toBeInTheDocument();
  });

  it('keeps a combo as one returned purchase selection and calls availability for a chosen slot', async () => {
    const comboId = '20202020-2020-4020-8020-202020202020';
    const evaluation = {
      combo: { id: comboId, name: 'Family combo', pricePaise: 5250 },
      components: [
        {
          product: { id: 'rice-id', name: 'Rice' },
          variant: { id: 'rice-v', name: '1 kg' },
          quantity: 2,
        },
      ],
      deliveryDate: '2030-01-04',
      eligibleSlots: ['noon'],
      deliveryWindows: {
        noon: { startsAt: '2030-01-04T06:30:00.000Z', endsAt: '2030-01-04T08:30:00.000Z' },
      },
      eligible: true,
    };
    const fetchMock = vi.fn(async (request) => {
      const url = new URL(request.url);
      if (url.pathname === `/api/v1/combo-offers/${comboId}/availability`)
        return json(response(evaluation));
      return json(response(evaluation));
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderPage(`/combo-offers/${comboId}`, <ComboOfferDetailsPage />, '/combo-offers/:comboId');
    expect(await screen.findByText('2 ×')).toBeInTheDocument();
    expect(screen.getByText('₹52.5')).toBeInTheDocument();
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Filter by common delivery slot' }),
      'noon',
    );
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([request]) =>
          new URL(request.url).pathname.endsWith('/availability'),
        ),
      ).toBe(true),
    );
    expect(screen.getAllByText(/Noon \(12:00 PM – 2:00 PM IST\)/).length).toBeGreaterThan(0);
  });

  it('shows Special Day visibility, configured delivery dates and variant prices as separate values', async () => {
    const specialDayId = '30303030-3030-4030-8030-303030303030';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          response({
            event: {
              id: specialDayId,
              name: 'Seasonal occasion',
              visibilityStartAt: '2030-01-01T00:00:00.000Z',
              visibilityEndAt: '2030-02-01T00:00:00.000Z',
              deliveryDates: ['2030-01-04'],
              eligibleDeliveryDate: '2030-01-04',
              orderable: true,
            },
            offerings: [
              {
                product: { id: 'fruit-id', name: 'Fruit box' },
                variant: { id: 'fruit-v', name: 'Small', pricePaise: 7500 },
                eligible: true,
                orderable: true,
              },
            ],
          }),
        ),
      ),
    );
    renderPage(
      `/special-days/${specialDayId}`,
      <SpecialDayDetailsPage />,
      '/special-days/:specialDayId',
    );
    expect(await screen.findByText('Fruit box — Small · ₹75 · eligible')).toBeInTheDocument();
    expect(
      screen.getByText('Configured delivery dates (date-only)').parentElement,
    ).toHaveTextContent('4 Jan 2030');
    expect(screen.getByText('Visible from').parentElement).toHaveTextContent('1 Jan 2030');
    expect(screen.getByText('Next eligible delivery date: 4 Jan 2030')).toBeInTheDocument();
  });

  it('rejects invalid Special Day identifiers before issuing a request', async () => {
    const fetchMock = vi.fn(async () =>
      json({ success: false, code: 'RESOURCE_NOT_FOUND', message: 'Special Day not found.' }, 404),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage(
      '/special-days/not-a-uuid',
      <SpecialDayDetailsPage />,
      '/special-days/:specialDayId',
    );
    expect(
      await screen.findByRole('heading', { name: 'Invalid Special Day identifier' }),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
