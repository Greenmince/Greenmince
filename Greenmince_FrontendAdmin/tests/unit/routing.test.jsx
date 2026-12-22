import { describe, expect, it } from 'vitest';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen } from '@testing-library/react';
import { RouterProvider } from 'react-router/dom';
import { baseApi } from '../../src/state/baseApi.js';
import sessionReducer from '../../src/state/sessionSlice.js';

describe('administrator application routing', () => {
  it('provides a not-found page for unknown routes', async () => {
    window.history.pushState({}, '', '/unknown-page');
    const { router } = await import('../../src/routing/router.jsx');
    const store = configureStore({
      reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
      middleware: (getDefault) => getDefault().concat(baseApi.middleware),
    });
    render(
      <Provider store={store}>
        <RouterProvider router={router} />
      </Provider>,
    );
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });
});
