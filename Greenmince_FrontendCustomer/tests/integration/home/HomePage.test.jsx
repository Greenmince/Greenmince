import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import HomePage from '../../../src/pages/home/HomePage.jsx';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import sessionReducer from '../../../src/redux/slices/sessionSlice.js';
import { clearCsrfToken } from '../../../src/redux/api/session.js';

const envelope = (data, pagination) => ({
  success: true,
  data,
  ...(pagination ? { pagination } : {}),
});
const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const product = {
  id: 'tomato-1',
  name: 'Local tomatoes',
  shortDescription: 'Customer catalogue description',
  dietaryClassification: 'vegan',
  catalogAvailability: 'available',
  images: [],
  variants: [
    {
      id: 'tomato-500g',
      name: '500 g',
      quantity: { amount: '500', unit: 'g' },
      pricePaise: 4500,
      catalogAvailability: 'available',
      orderingAvailability: { eligible: true, deliveryDate: '2030-01-04' },
    },
    {
      id: 'tomato-1kg',
      name: '1 kg',
      quantity: { amount: '1', unit: 'kg' },
      pricePaise: 8200,
      catalogAvailability: 'available',
      orderingAvailability: { eligible: false, message: 'Unavailable for this schedule' },
    },
  ],
};

function successfulRoutes(overrides = {}) {
  const responses = {
    '/catalog/categories': envelope([
      { id: 'produce', slug: 'produce', name: 'Produce', image: null },
    ]),
    '/catalog/products': envelope([{ ...product }], { page: 1, limit: 8, total: 1, pages: 1 }),
    '/scheduling/status': envelope({
      effectiveOrdering: {
        state: 'closed',
        orderableNow: false,
        message: 'The current window is closed.',
      },
      newOrderAcceptance: 'accepting',
      targetDeliveryDate: '2030-01-04',
    }),
    '/scheduling/menu': envelope({
      deliveryDate: '2030-01-04',
      timeZone: 'Asia/Kolkata',
      mealPeriods: {
        breakfast: { visible: true, eligible: false, message: 'Breakfast is unavailable.' },
        lunch: { visible: false, eligible: false, offerings: [] },
        dinner: { visible: false, eligible: false, offerings: [] },
      },
    }),
    '/weekly-packages/': envelope([]),
    '/combo-offers/': envelope([], { page: 1, limit: 4, total: 0, pages: 0 }),
    '/special-days/': envelope([]),
    ...overrides,
  };
  return vi.fn(async (request) => {
    const url = new URL(request.url);
    const key = url.pathname.replace('/api/v1', '');
    const body = responses[key];
    if (!body)
      return jsonResponse({ success: false, code: 'NOT_FOUND', message: 'Not found' }, 404);
    if (body instanceof Response) return body;
    if (typeof body === 'function') {
      const response = body(url, request);
      return response instanceof Response ? response : jsonResponse(response);
    }
    return jsonResponse(body);
  });
}

function createTestStore() {
  return configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer, session: sessionReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
  });
}

function renderHomepage(store) {
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>
    </Provider>,
  );
}

describe('backend-integrated customer homepage', () => {
  beforeEach(() => {
    clearCsrfToken();
    vi.unstubAllGlobals();
  });

  it('renders editorial discovery and backend-provided ordering, category, product and menu data', async () => {
    vi.stubGlobal('fetch', successfulRoutes());
    renderHomepage(createTestStore());

    expect(
      screen.getByRole('heading', { name: 'Freshness for your everyday table.' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('The current window is closed.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /Produce/ })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Local tomatoes' })).toBeInTheDocument();
    expect(screen.getByText('₹45')).toBeInTheDocument();
    expect(screen.getByText('Vegan')).toBeInTheDocument();
    expect(screen.getByText(/Breakfast is unavailable/)).toBeInTheDocument();
    expect(screen.getByText('No weekly packages are listed right now')).toBeInTheDocument();
    expect(screen.getByText('No combo offers are listed right now')).toBeInTheDocument();
    expect(screen.getByText('No Special Days are listed right now')).toBeInTheDocument();
  });

  it('keeps every returned category in backend order and uses an honest media fallback', async () => {
    const categories = Array.from({ length: 8 }, (_, index) => ({
      id: `category-${index + 1}`,
      slug: `category-${index + 1}`,
      name: `Category ${index + 1}`,
      parentId: null,
      description: '',
      image: {
        assetId: `catalog/category-${index + 1}`,
        altText: `Category ${index + 1}`,
        width: 800,
        height: 600,
        format: 'webp',
      },
      presentationStyle: 'regular',
      featured: index === 1,
      promotionalLabel: '',
      displayOrder: index,
    }));
    vi.stubGlobal('fetch', successfulRoutes({ '/catalog/categories': envelope(categories) }));
    renderHomepage(createTestStore());

    const section = document.getElementById('shop-categories');
    const categoryButtons = await within(section).findAllByRole('button');
    expect(categoryButtons).toHaveLength(8);
    expect(categoryButtons.map((button) => button.textContent)).toEqual(
      categories.map((category) => expect.stringContaining(category.name)),
    );
    expect(
      within(categoryButtons[0]).getByRole('img', { name: 'Category 1 image unavailable' }),
    ).toBeInTheDocument();
  });

  it('renders the approved local photograph for an exact returned slug and keeps slug-based filtering', async () => {
    const fetchMock = successfulRoutes({
      '/catalog/categories': envelope([
        {
          id: 'category-fruit',
          slug: 'cut-fruits',
          name: 'Fresh-cut Fruits',
          parentId: null,
          description: '',
          image: {
            assetId: 'catalog/category-fruit',
            altText: 'Fresh-cut Fruits',
            width: 800,
            height: 600,
            format: 'webp',
          },
          presentationStyle: 'regular',
          featured: false,
          promotionalLabel: '',
          displayOrder: 1,
        },
      ]),
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderHomepage(createTestStore());

    const categorySection = document.getElementById('shop-categories');
    const category = await within(categorySection).findByRole('button', {
      name: 'Fresh-cut Fruits',
    });
    const image = category.querySelector('img');
    expect(image.getAttribute('src')).toContain('category-cut-fruits');
    expect(image).toHaveAttribute('alt', '');

    await user.click(category);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([request]) => new URL(request.url).searchParams.get('category') === 'cut-fruits',
        ),
      ).toBe(true);
    });
  });

  it('shows the empty category state when the public catalogue returns no categories', async () => {
    vi.stubGlobal('fetch', successfulRoutes({ '/catalog/categories': envelope([]) }));
    renderHomepage(createTestStore());

    expect(await screen.findByText('No categories are available right now')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Produce/ })).not.toBeInTheDocument();
  });

  it('requests a selected backend category and renders the selected variant value', async () => {
    const fetchMock = successfulRoutes();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderHomepage(createTestStore());

    await user.click((await screen.findAllByRole('button', { name: /Produce/ }))[0]);
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([request]) => new URL(request.url).searchParams.get('category') === 'produce',
        ),
      ).toBe(true);
    });
    const variants = await screen.findAllByRole('combobox', {
      name: 'Choose a variant for Local tomatoes',
    });
    const variant = variants.at(-1);
    await user.selectOptions(variant, 'tomato-1kg');
    expect(screen.getByText('₹82')).toBeInTheDocument();
    expect(screen.getByText('Unavailable for this schedule')).toBeInTheDocument();
  });

  it('uses bounded backend product pagination and exposes no cart mutation', async () => {
    const fetchMock = successfulRoutes({
      '/catalog/products': (url) => {
        const page = Number(url.searchParams.get('page') || 1);
        return envelope([{ ...product, id: `tomato-${page}`, name: `Tomatoes page ${page}` }], {
          page,
          limit: 8,
          totalItems: 9,
          totalPages: 2,
        });
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderHomepage(createTestStore());

    expect(await screen.findByRole('heading', { name: 'Tomatoes page 1' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('heading', { name: 'Tomatoes page 2' })).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(
        ([request]) => new URL(request.url).searchParams.get('page') === '2',
      ),
    ).toBe(true);
    await user.type(screen.getByRole('searchbox', { name: 'Search products' }), 'beans');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(([request]) => {
          const url = new URL(request.url);
          return url.searchParams.get('search') === 'beans' && url.searchParams.get('page') === '1';
        }),
      ).toBe(true);
    });
    expect(screen.queryByRole('button', { name: /add to cart/i })).not.toBeInTheDocument();
  });

  it('shows bounded section-level API errors and retry controls', async () => {
    vi.stubGlobal(
      'fetch',
      successfulRoutes({
        '/catalog/categories': jsonResponse(
          { success: false, code: 'TEMPORARY', message: 'Category service unavailable' },
          503,
        ),
      }),
    );
    renderHomepage(createTestStore());

    expect(await screen.findByText('Categories could not load')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('renders only returned package, combo and seasonal offer values and eligibility', async () => {
    vi.stubGlobal(
      'fetch',
      successfulRoutes({
        '/weekly-packages/': envelope([
          {
            package: {
              id: 'weekly-1',
              name: 'Family meals',
              description: 'Published weekly package',
              available: true,
              status: 'active',
              image: null,
            },
            pricePaise: 12900,
            packageEligible: false,
            bookingState: 'closed',
            deliveryDates: [],
          },
        ]),
        '/combo-offers/': envelope(
          [
            {
              combo: {
                id: 'combo-1',
                name: 'Kitchen combo',
                description: 'Published combination',
                pricePaise: 5200,
              },
              deliveryDate: '2030-01-04',
              components: [
                {
                  product: { id: 'rice', name: 'Rice' },
                  variant: { id: 'rice-1', name: 'One pack' },
                  quantity: 2,
                },
                {
                  product: { id: 'dal', name: 'Lentils' },
                  variant: { id: 'dal-1', name: 'One pack' },
                  quantity: 1,
                },
              ],
              eligibleSlots: ['noon'],
              eligible: false,
            },
          ],
          { page: 1, limit: 4, totalItems: 1, totalPages: 1 },
        ),
        '/special-days/': envelope([
          {
            event: {
              id: 'event-1',
              name: 'Seasonal day',
              description: 'Published seasonal offering',
              banner: null,
              deliveryDates: ['2030-01-04', '2030-01-05'],
              eligibleDeliveryDate: '2030-01-04',
              orderable: true,
            },
            offerings: [
              {
                product: { id: 'fruit', name: 'Seasonal fruit box' },
                variant: { id: 'fruit-1', name: 'Small box' },
                eligible: true,
                orderable: true,
              },
            ],
          },
        ]),
      }),
    );
    renderHomepage(createTestStore());

    expect(await screen.findByRole('heading', { name: 'Family meals' })).toBeInTheDocument();
    expect(screen.getByText('₹129')).toBeInTheDocument();
    expect(screen.getByText('Booking window closed')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Kitchen combo' })).toBeInTheDocument();
    expect(screen.getByText('₹52')).toBeInTheDocument();
    expect(screen.getByText('Not currently eligible')).toBeInTheDocument();
    expect(
      screen.getByText((content, element) => element.tagName === 'LI' && content.includes('Rice')),
    ).toBeInTheDocument();
    expect(screen.getByText(/Noon \(12:00 PM .* 2:00 PM IST\)/)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Seasonal day' })).toBeInTheDocument();
    expect(screen.getByText('Eligible for returned date')).toBeInTheDocument();
    expect(
      screen.getByText('Seasonal fruit box — Small box · Price unavailable · eligible'),
    ).toBeInTheDocument();
    expect(screen.getByText('4 Jan 2030')).toBeInTheDocument();
  });

  it('keeps combo and Special Days failures separate from their genuine empty states', async () => {
    vi.stubGlobal(
      'fetch',
      successfulRoutes({
        '/combo-offers/': jsonResponse(
          { success: false, code: 'COMBO_TEMPORARY', message: 'Combo availability unavailable' },
          503,
        ),
        '/special-days/': jsonResponse(
          { success: false, code: 'EVENT_TEMPORARY', message: 'Special Days unavailable' },
          503,
        ),
      }),
    );
    renderHomepage(createTestStore());

    expect(await screen.findByText('Combo offers could not load')).toBeInTheDocument();
    expect(screen.getByText('Special Days could not load')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(2);
    expect(screen.queryByText('No combo offers are listed right now')).not.toBeInTheDocument();
    expect(screen.queryByText('No Special Days are listed right now')).not.toBeInTheDocument();
  });

  it('renders returned meal offerings with schedule date and server eligibility only', async () => {
    const mealProduct = {
      id: 'meal-1',
      name: 'Vegetable breakfast bowl',
      shortDescription: 'Prepared meal from the published menu',
      dietaryClassification: 'vegetarian',
      images: [],
    };
    vi.stubGlobal(
      'fetch',
      successfulRoutes({
        '/scheduling/status': envelope({
          effectiveOrdering: {
            state: 'open',
            orderableNow: true,
            message: 'Ordering is open for the returned schedule.',
          },
          newOrderAcceptance: 'accepting',
          targetDeliveryDate: '2030-01-06',
        }),
        '/scheduling/menu': envelope({
          deliveryDate: '2030-01-06',
          timeZone: 'Asia/Kolkata',
          mealPeriods: {
            breakfast: {
              visible: true,
              eligible: true,
              deliveryDate: '2030-01-06',
              weekendExceptionEnabled: true,
              offerings: [
                {
                  product: mealProduct,
                  variant: {
                    id: 'meal-v1',
                    name: 'One serving',
                    quantity: { amount: '1', unit: 'portion' },
                    pricePaise: 7350,
                  },
                  availability: { eligible: true },
                },
              ],
            },
            lunch: {
              visible: false,
              eligible: false,
              message: 'Lunch is not published.',
              offerings: [],
            },
            dinner: { visible: false, eligible: false, offerings: [] },
          },
        }),
        '/scheduling/availability/meal-1/meal-v1': envelope({
          eligible: true,
          eligibleSlots: ['morning'],
          commercialRevision: 'a'.repeat(64),
        }),
      }),
    );
    renderHomepage(createTestStore());

    const mealHeading = await screen.findByRole('heading', { name: 'Vegetable breakfast bowl' });
    expect(mealHeading).toBeInTheDocument();
    expect(within(mealHeading.closest('article')).getByText(/6 Jan 2030/)).toBeInTheDocument();
    expect(await within(mealHeading.closest('article')).findByText('Eligible')).toBeInTheDocument();
    expect(screen.getByText(/Lunch: Lunch is not published/)).toBeInTheDocument();
    expect(screen.queryByText(/invented/i)).not.toBeInTheDocument();
  });

  it('shows backend weekly package dates, five returned schedule entries and booking state', async () => {
    vi.stubGlobal(
      'fetch',
      successfulRoutes({
        '/weekly-packages/': envelope([
          {
            package: {
              id: 'weekly-lunch-1',
              name: 'Weekday lunch plan',
              description: 'Published lunch package',
              mealPeriod: 'lunch',
              pricePaise: 124500,
              available: true,
              status: 'active',
            },
            pricePaise: 124500,
            packageEligible: true,
            bookingState: 'open',
            fixedSlot: 'noon',
            deliveryDates: ['2030-01-07', '2030-01-08', '2030-01-09', '2030-01-10', '2030-01-11'],
            days: ['2030-01-07', '2030-01-08', '2030-01-09', '2030-01-10', '2030-01-11'].map(
              (deliveryDate, index) => ({
                deliveryDate,
                meals: [{ product: { name: `Published lunch ${index + 1}` }, eligible: true }],
              }),
            ),
            dateAvailability: [],
          },
        ]),
      }),
    );
    renderHomepage(createTestStore());

    expect(await screen.findByRole('heading', { name: 'Weekday lunch plan' })).toBeInTheDocument();
    expect(screen.getByText('Eligible for current booking window')).toBeInTheDocument();
    expect(screen.getByText('Published lunch 1')).toBeInTheDocument();
    expect(screen.getByText('Published lunch 5')).toBeInTheDocument();
    expect(screen.getByText(/Configured delivery dates: 7 Jan 2030/)).toBeInTheDocument();
  });

  it('keeps category and product results separate from empty offering responses', async () => {
    vi.stubGlobal('fetch', successfulRoutes());
    renderHomepage(createTestStore());

    const categorySection = document.getElementById('shop-categories');
    expect(
      await within(categorySection).findByRole('button', { name: /Produce/ }),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: 'Weekly meal packages' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Cart.*later/i)).not.toBeInTheDocument();
  });
});
