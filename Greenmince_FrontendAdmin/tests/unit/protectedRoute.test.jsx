import { describe, expect, it, vi } from 'vitest';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import sessionReducer from '../../src/state/sessionSlice.js';

vi.mock('../../src/state/baseApi.js', () => ({
  useInitializeSessionQuery: () => ({ isLoading: false }),
}));

import { ProtectedRoute } from '../../src/routing/ProtectedRoute.jsx';

function renderProtected(status) {
  const store = configureStore({
    reducer: { adminSession: sessionReducer },
    preloadedState: { adminSession: { status, user: null } },
  });
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={['/orders']}>
        <Routes>
          <Route element={<ProtectedRoute />}>
            <Route path="/orders" element={<h1>Protected operations</h1>} />
          </Route>
          <Route path="/login" element={<h1>Administrator sign in</h1>} />
        </Routes>
      </MemoryRouter>
    </Provider>,
  );
}

describe('administrator protected routes', () => {
  it('redirects unauthenticated administrators to sign-in', () => {
    renderProtected('unauthenticated');
    expect(screen.getByRole('heading', { name: 'Administrator sign in' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Protected operations' })).not.toBeInTheDocument();
  });

  it('shows private routes only for an authenticated administrator session', () => {
    renderProtected('authenticated');
    expect(screen.getByRole('heading', { name: 'Protected operations' })).toBeInTheDocument();
  });
});
