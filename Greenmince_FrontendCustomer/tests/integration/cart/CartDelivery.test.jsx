import { configureStore } from '@reduxjs/toolkit';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CartDeliverySection from '../../../src/components/cart/CartDeliverySection.jsx';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import { clearCsrfToken, setCsrfToken } from '../../../src/redux/api/session.js';
import sessionReducer, { sessionAuthenticated } from '../../../src/redux/slices/sessionSlice.js';

const envelope = (data) => ({ success: true, data });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const address = {
  addressId: '11111111-1111-4111-8111-111111111111',
  type: 'home',
  recipientName: 'Synthetic Recipient',
  recipientMobile: '+919876543210',
  houseBuilding: 'Sample House',
  street: null,
  area: 'Sample Area',
  landmark: null,
  city: 'Kochi',
  pinCode: '682001',
  state: 'Kerala',
  country: 'India',
  latitude: 9.93,
  longitude: 76.26,
  deliveryInstructions: null,
  isDefault: true,
};
const cart = (overrides = {}) => ({
  cartId: 'cart-synthetic',
  version: 7,
  emptyPreconditionIssuedAt: null,
  lines: [],
  address: {
    selectionMode: 'automatic',
    status: 'selected',
    addressId: address.addressId,
    address,
    addressBookVersion: 1,
  },
  delivery: {
    status: 'verification_required',
    verification: 'required',
    groups: [],
    groupCount: 0,
    currentDeliveryChargesPaise: null,
    acknowledgedDeliveryChargesPaise: null,
    chargeAcknowledgmentRequired: false,
  },
  ...overrides,
});

function renderPanel(cartData = cart()) {
  const store = configureStore({
    reducer: { [baseApi.reducerPath]: baseApi.reducer, session: sessionReducer },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(baseApi.middleware),
  });
  store.dispatch(sessionAuthenticated({ id: 'customer-cart-test', name: 'Customer' }));
  return render(
    <Provider store={store}>
      <MemoryRouter>
        <CartDeliverySection customerId="customer-cart-test" cart={cartData} />
      </MemoryRouter>
    </Provider>,
  );
}

beforeEach(() => {
  clearCsrfToken();
  setCsrfToken('synthetic-cart-csrf', 'session');
  vi.unstubAllGlobals();
});

describe('cart address and delivery workflow', () => {
  it('does not preselect the backend default and requires explicit cart selection', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        calls.push(request);
        if (request.method === 'PUT') {
          expect(request.url.endsWith('/users/me/cart/address')).toBe(true);
          expect(request.headers.get('If-Match')).toBe('"cart-synthetic:7"');
          expect(request.headers.get('Idempotency-Key')).toMatch(/^[a-f\d]{32}$/u);
          expect(await request.clone().json()).toEqual({ addressId: address.addressId });
        }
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
    renderPanel();
    const radio = await screen.findByRole('radio', { name: /home · Synthetic Recipient/i });
    expect(radio).not.toBeChecked();
    expect(screen.getByText(/not explicitly confirmed for this cart/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Estimate delivery charges' }),
    ).not.toBeInTheDocument();
    await user.click(radio);
    await user.click(screen.getByRole('button', { name: 'Confirm address for this cart' }));
    expect(await screen.findByText(/server confirmed this delivery address/i)).toBeInTheDocument();
    expect(calls.some((request) => request.method === 'PUT')).toBe(true);
  });

  it('clears only the selected cart address using a versioned idempotent DELETE', async () => {
    let deleteRequest;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        if (request.method === 'DELETE') deleteRequest = request;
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
    renderPanel(cart({ address: { ...cart().address, selectionMode: 'explicit' } }));
    await screen.findByRole('radio', { name: /home · Synthetic Recipient/i });
    await user.click(screen.getByRole('button', { name: 'Clear cart address' }));
    expect(await screen.findByText(/cart address was cleared/i)).toBeInTheDocument();
    expect(deleteRequest.url.endsWith('/users/me/cart/address')).toBe(true);
    expect(deleteRequest.headers.get('If-Match')).toBe('"cart-synthetic:7"');
    expect(deleteRequest.headers.get('Idempotency-Key')).toMatch(/^[a-f\d]{32}$/u);
    expect(await deleteRequest.clone().json()).toEqual({});
  });

  it('requests cart-specific delivery estimation only after explicit address selection', async () => {
    let estimateRequest;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        if (request.url.endsWith('/users/me/cart/delivery-estimate')) estimateRequest = request;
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
    const cartData = cart({
      address: { ...cart().address, selectionMode: 'explicit' },
      lines: [
        { lineId: 'line-synthetic', type: 'daily', deliveryDate: '2026-12-30', slot: 'morning' },
      ],
    });
    renderPanel(cartData);
    await user.click(await screen.findByRole('button', { name: 'Estimate delivery charges' }));
    await waitFor(() => expect(estimateRequest).toBeDefined());
    expect(estimateRequest.method).toBe('POST');
    expect(estimateRequest.headers.get('If-Match')).toBe('"cart-synthetic:7"');
    expect(estimateRequest.headers.get('Idempotency-Key')).toMatch(/^[a-f\d]{32}$/u);
    expect(await estimateRequest.clone().json()).toEqual({});
  });

  it('acknowledges only the server review revision and displays confirmed zero distinctly', async () => {
    let acknowledgment;
    const revision = 'a'.repeat(64);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        if (request.url.endsWith('/delivery-acknowledgment')) acknowledgment = request;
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
    renderPanel(
      cart({
        address: { ...cart().address, selectionMode: 'explicit' },
        delivery: {
          status: 'acknowledgment_required',
          verification: 'verified',
          groups: [
            {
              groupKey: 'group-synthetic',
              deliveryDate: '2026-12-30',
              slot: 'morning',
              lineIds: ['line-synthetic'],
              lineTypes: ['weekly'],
              feePaise: 0,
              status: 'verified',
            },
          ],
          groupCount: 1,
          currentDeliveryChargesPaise: 0,
          acknowledgedDeliveryChargesPaise: null,
          chargeAcknowledgmentRequired: true,
          currentReviewRevision: revision,
        },
      }),
    );
    expect(await screen.findByText(/Current server delivery charges: ₹0/)).toBeInTheDocument();
    expect(screen.getByText(/30 Dec 2026 · Morning/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm these delivery charges' }));
    await waitFor(() => expect(acknowledgment).toBeDefined());
    expect(acknowledgment.method).toBe('POST');
    expect(acknowledgment.headers.get('If-Match')).toBe('"cart-synthetic:7"');
    expect(await acknowledgment.clone().json()).toEqual({ revision });
  });

  it('refreshes readiness as a read-only POST with the cart version and no mutation key', async () => {
    let readinessRequest;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        if (request.url.endsWith('/users/me/cart/readiness')) readinessRequest = request;
        return json(
          envelope({
            addresses: [address],
            addressCount: 1,
            maximumAddresses: 5,
            defaultAddressId: address.addressId,
            version: 1,
            readiness: {
              state: 'advisory_ready',
              blockingIssues: [],
            },
          }),
        );
      }),
    );
    const user = userEvent.setup();
    renderPanel();
    await screen.findByRole('radio');
    await user.click(screen.getByRole('button', { name: 'Refresh delivery readiness' }));
    await waitFor(() => expect(readinessRequest).toBeDefined());
    expect(readinessRequest.method).toBe('POST');
    expect(readinessRequest.headers.get('If-Match')).toBe('"cart-synthetic:7"');
    expect(readinessRequest.headers.has('Idempotency-Key')).toBe(false);
    expect(await readinessRequest.clone().json()).toEqual({});
    expect(
      await screen.findByText(/advisory-ready; checkout is not enabled here/),
    ).toBeInTheDocument();
  });

  it('reports unavailable delivery as unknown and never shows a zero fee', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          envelope({
            addresses: [address],
            addressCount: 1,
            maximumAddresses: 5,
            defaultAddressId: address.addressId,
            version: 1,
          }),
        ),
      ),
    );
    renderPanel(
      cart({
        address: { ...cart().address, selectionMode: 'explicit' },
        delivery: {
          status: 'verification_unavailable',
          verification: 'unavailable',
          groups: [],
          groupCount: 0,
          currentDeliveryChargesPaise: null,
          acknowledgedDeliveryChargesPaise: null,
          chargeAcknowledgmentRequired: false,
        },
      }),
    );
    expect(
      await screen.findByText('Delivery fee not confirmed yet. Unknown charges are not zero.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/₹0/)).not.toBeInTheDocument();
  });
});
