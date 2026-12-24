import { configureStore } from '@reduxjs/toolkit';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { MemoryRouter, Route, Routes } from 'react-router';
import sessionReducer from '../../src/state/sessionSlice.js';

const sessionQuery = vi.hoisted(() => ({ isLoading: false, isUninitialized: false }));
vi.mock('../../src/state/baseApi.js', () => ({
  useInitializeSessionQuery: () => sessionQuery,
}));

import { GuestOnlyRoute } from '../../src/routing/GuestOnlyRoute.jsx';

function renderLogin(status, entry = '/login') {
  const store = configureStore({
    reducer: { adminSession: sessionReducer },
    preloadedState: {
      adminSession: { status, user: status === 'authenticated' ? { id: 'admin' } : null },
    },
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route element={<GuestOnlyRoute />}>
            <Route path="/login" element={<h1>Administrator sign in</h1>} />
          </Route>
          <Route path="/" element={<h1>Administrator dashboard</h1>} />
          <Route path="/catalog/products" element={<h1>Products</h1>} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

describe('administrator guest-only login route', () => {
  it('keeps login available when session restoration resolves unauthenticated', () => {
    sessionQuery.isLoading = false;
    sessionQuery.isUninitialized = false;
    renderLogin('unauthenticated');
    expect(screen.getByRole('heading', { name: 'Administrator sign in' })).toBeInTheDocument();
  });

  it('waits for session restoration before rendering login', () => {
    sessionQuery.isLoading = true;
    sessionQuery.isUninitialized = false;
    renderLogin('unknown');
    expect(
      screen.queryByRole('heading', { name: 'Administrator sign in' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });

  it('redirects an authenticated administrator away from login', () => {
    sessionQuery.isLoading = false;
    renderLogin('authenticated');
    expect(screen.getByRole('heading', { name: 'Administrator dashboard' })).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Administrator sign in' }),
    ).not.toBeInTheDocument();
  });

  it('returns to a safe protected destination after authentication', () => {
    sessionQuery.isLoading = false;
    renderLogin('authenticated', { pathname: '/login', state: { from: '/catalog/products' } });
    expect(screen.getByRole('heading', { name: 'Products' })).toBeInTheDocument();
  });

  it('falls back to the dashboard for an external return destination', () => {
    sessionQuery.isLoading = false;
    renderLogin('authenticated', {
      pathname: '/login',
      state: { from: 'https://attacker.invalid' },
    });
    expect(screen.getByRole('heading', { name: 'Administrator dashboard' })).toBeInTheDocument();
  });
});
