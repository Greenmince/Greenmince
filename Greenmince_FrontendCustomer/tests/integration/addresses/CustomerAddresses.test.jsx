import { configureStore } from '@reduxjs/toolkit';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CustomerAddressesPage from '../../../src/pages/account/CustomerAddressesPage.jsx';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import { clearCsrfToken, setCsrfToken } from '../../../src/redux/api/session.js';
import sessionReducer, { sessionAuthenticated } from '../../../src/redux/slices/sessionSlice.js';

const envelope = (data) => ({ success: true, data });
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const address = {
  addressId: '11111111-1111-4111-8111-111111111111',
  type: 'home',
  recipientName: 'Test Recipient',
  recipientMobile: '+919876543210',
  houseBuilding: 'Test House',
  street: null,
  area: 'Sample Locality',
  landmark: null,
  city: 'Kochi',
  pinCode: '682001',
  state: 'Kerala',
  country: 'India',
  latitude: 9.9312,
  longitude: 76.2673,
  deliveryInstructions: null,
  isDefault: true,
};

function createStore() {
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer, session: sessionReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
  });
  store.dispatch(sessionAuthenticated({ id: 'customer-address-test', name: 'Customer' }));
  return store;
}

function renderPage(path = '/account/addresses') {
  return render(
    <Provider store={createStore()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/account/addresses" element={<CustomerAddressesPage />} />
          <Route path="/cart" element={<h1>Shopping cart</h1>} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  clearCsrfToken();
  setCsrfToken('synthetic-address-csrf', 'session');
  vi.unstubAllGlobals();
});

describe('saved customer addresses', () => {
  it('shows the empty state and blocks a sixth address from the authoritative list', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          envelope({
            addresses: [],
            addressCount: 0,
            maximumAddresses: 5,
            defaultAddressId: null,
            version: 0,
          }),
        ),
      ),
    );
    renderPage();
    expect(await screen.findByText('No saved addresses yet')).toBeInTheDocument();
    expect(screen.getByText(/0 of 5 addresses saved/)).toBeInTheDocument();
  });

  it('creates an address with exact backend fields and the current address-book If-Match', async () => {
    const calls = [];
    let creationBody;
    let book = {
      addresses: [],
      addressCount: 0,
      maximumAddresses: 5,
      defaultAddressId: null,
      version: 0,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        calls.push({ url, request });
        if (request.method === 'POST') {
          creationBody = await request.clone().json();
          book = {
            addresses: [{ ...address, recipientName: creationBody.recipientName }],
            addressCount: 1,
            maximumAddresses: 5,
            defaultAddressId: address.addressId,
            version: 1,
          };
          return json(envelope(book), 201, { etag: '"1"' });
        }
        return json(envelope(book), 200, { etag: `"${book.version}"` });
      }),
    );
    const user = userEvent.setup();
    renderPage('/account/addresses?returnTo=cart');
    await user.click(await screen.findByRole('button', { name: 'Add address' }));
    await user.type(screen.getByLabelText('Recipient name (required)'), 'Synthetic Recipient');
    await user.type(screen.getByLabelText('Contact number (required)'), '9876543210');
    await user.type(screen.getByLabelText('House or building (required)'), 'Sample House');
    await user.type(screen.getByLabelText('Locality or area (required)'), 'Sample Area');
    await user.type(screen.getByLabelText('City or town (required)'), 'Kochi');
    await user.type(screen.getByLabelText('PIN code (required)'), '682001');
    await user.selectOptions(screen.getByLabelText('State (required)'), 'Kerala');
    await user.type(screen.getByLabelText('Confirmed latitude (required)'), '9.93');
    await user.type(screen.getByLabelText('Confirmed longitude (required)'), '76.26');
    await user.click(screen.getByRole('checkbox', { name: 'Make this my default saved address' }));
    await user.click(screen.getByRole('button', { name: 'Save address' }));
    expect(await screen.findByRole('heading', { name: 'Shopping cart' })).toBeInTheDocument();
    expect(calls.some(({ request }) => request.method === 'POST')).toBe(true);
    expect(
      calls.find(({ request }) => request.method === 'POST').request.headers.get('If-Match'),
    ).toBe('"0"');
    expect(creationBody).toEqual({
      type: 'home',
      recipientName: 'Synthetic Recipient',
      recipientMobile: '9876543210',
      houseBuilding: 'Sample House',
      street: '',
      area: 'Sample Area',
      landmark: '',
      city: 'Kochi',
      pinCode: '682001',
      state: 'Kerala',
      latitude: 9.93,
      longitude: 76.26,
      deliveryInstructions: '',
      makeDefault: true,
    });
  });

  it('retrieves details before editing, sends a versioned PATCH and preserves default state', async () => {
    const calls = [];
    let patchBody;
    let book = {
      addresses: [address],
      addressCount: 1,
      maximumAddresses: 5,
      defaultAddressId: address.addressId,
      version: 4,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        calls.push({ url, request });
        if (request.method === 'GET' && url.pathname.endsWith(address.addressId))
          return json(envelope({ ...address, version: 4 }));
        if (request.method === 'PATCH') {
          patchBody = await request.clone().json();
          book = { ...book, version: 5, addresses: [{ ...address, city: patchBody.city }] };
          return json(envelope(book), 200, { etag: '"5"' });
        }
        return json(envelope(book), 200, { etag: `"${book.version}"` });
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const card = await screen.findByRole('article');
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    const city = await screen.findByLabelText('City or town (required)');
    await user.clear(city);
    await user.type(city, 'Thrissur');
    await user.click(screen.getByRole('button', { name: 'Save address' }));
    await waitFor(() => expect(calls.some(({ request }) => request.method === 'PATCH')).toBe(true));
    expect(
      calls.find(({ request }) => request.method === 'PATCH').request.headers.get('If-Match'),
    ).toBe('"4"');
    expect(patchBody).toMatchObject({
      city: 'Thrissur',
      latitude: address.latitude,
      longitude: address.longitude,
    });
    expect(await screen.findByText(/server confirmed the address was saved/i)).toBeInTheDocument();
  });

  it('requires accessible removal confirmation and uses the current version', async () => {
    const calls = [];
    let book = {
      addresses: [address],
      addressCount: 1,
      maximumAddresses: 5,
      defaultAddressId: address.addressId,
      version: 2,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        calls.push(request);
        if (request.method === 'DELETE') {
          expect(request.headers.get('If-Match')).toBe('"2"');
          expect(await request.clone().json()).toEqual({});
          book = {
            addresses: [],
            addressCount: 0,
            maximumAddresses: 5,
            defaultAddressId: null,
            version: 3,
          };
          return json(envelope(book), 200, { etag: '"3"' });
        }
        return json(envelope(book));
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const card = await screen.findByRole('article');
    await user.click(within(card).getByRole('button', { name: 'Remove' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Remove this address?' });
    expect(within(dialog).getByText(/Historical purchases remain unchanged/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Remove address' }));
    expect(await screen.findByText('No saved addresses yet')).toBeInTheDocument();
    expect(calls.some((request) => request.method === 'DELETE')).toBe(true);
  });

  it('sets a server-owned default with the address-book version without changing cart selection', async () => {
    const secondary = {
      ...address,
      addressId: '22222222-2222-4222-8222-222222222222',
      type: 'work',
      isDefault: false,
    };
    let defaultRequest;
    let book = {
      addresses: [address, secondary],
      addressCount: 2,
      maximumAddresses: 5,
      defaultAddressId: address.addressId,
      version: 6,
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        if (request.method === 'PUT') {
          defaultRequest = request;
          book = {
            ...book,
            version: 7,
            defaultAddressId: secondary.addressId,
            addresses: [
              { ...address, isDefault: false },
              { ...secondary, isDefault: true },
            ],
          };
        }
        return json(envelope(book), 200, { etag: `"${book.version}"` });
      }),
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findAllByRole('article');
    const card = screen.getAllByRole('article')[1];
    await user.click(within(card).getByRole('button', { name: 'Set as default' }));
    await waitFor(() => expect(defaultRequest).toBeDefined());
    expect(defaultRequest.url.endsWith(`/users/me/addresses/${secondary.addressId}/default`)).toBe(
      true,
    );
    expect(defaultRequest.headers.get('If-Match')).toBe('"6"');
    expect(defaultRequest.method).toBe('PUT');
    expect(await defaultRequest.clone().json()).toEqual({});
    expect(await screen.findByText(/Cart selection is unchanged/)).toBeInTheDocument();
  });

  it('uses the server maximum to prevent another create request at five saved addresses', async () => {
    const addresses = Array.from({ length: 5 }, (_, index) => ({
      ...address,
      addressId: `${index + 1}1111111-1111-4111-8111-111111111111`,
      recipientName: `Synthetic recipient ${index + 1}`,
      isDefault: index === 0,
    }));
    const fetchMock = vi.fn(async () =>
      json(
        envelope({
          addresses,
          addressCount: 5,
          maximumAddresses: 5,
          defaultAddressId: addresses[0].addressId,
          version: 5,
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderPage();
    expect(
      await screen.findByRole('button', { name: 'Maximum of five addresses reached' }),
    ).toBeDisabled();
    expect(screen.getByText(/5 of 5 addresses saved/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.every(([request]) => request.method === 'GET')).toBe(true);
  });

  it('keeps address-level estimates preliminary and renders only backend-confirmed distance and fee', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        calls.push({ url, request });
        if (url.pathname.endsWith('/delivery-estimate'))
          return json(
            envelope({
              addressId: address.addressId,
              addressBookVersion: 1,
              deliveryConfigurationVersion: 1,
              evaluatedAt: '2026-12-23T00:00:00.000Z',
              status: 'serviceable',
              verificationStatus: 'verified',
              distanceMeters: 2400,
              feePaise: 3500,
              feeBasis: 'per_physical_fulfillment_group',
              advisory: true,
            }),
          );
        return json(
          envelope({
            addresses: [address],
            addressCount: 1,
            maximumAddresses: 5,
            defaultAddressId: address.addressId,
            version: 1,
          }),
        );
      }),
    );
    const user = userEvent.setup();
    renderPage();
    const card = await screen.findByRole('article');
    await user.click(within(card).getByRole('button', { name: 'Check delivery' }));
    expect(
      await screen.findByText(
        /preliminary address estimate: 2400 m by verified road; ₹35.00 per physical delivery group/i,
      ),
    ).toBeInTheDocument();
    const estimateRequest = calls.find(({ url }) =>
      url.pathname.endsWith('/delivery-estimate'),
    ).request;
    expect(estimateRequest.method).toBe('POST');
    expect(estimateRequest.headers.has('If-Match')).toBe(false);
    expect(estimateRequest.headers.has('Idempotency-Key')).toBe(false);
    expect(await estimateRequest.clone().json()).toEqual({});
  });
});
