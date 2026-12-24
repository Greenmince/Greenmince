import { describe, expect, it } from 'vitest';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { AdminLayout } from '../../src/components/layout/AdminLayout.jsx';
import { baseApi } from '../../src/state/baseApi.js';
import sessionReducer from '../../src/state/sessionSlice.js';

describe('administrator responsive layout', () => {
  it('opens and closes the narrow-screen navigation drawer accessibly', async () => {
    const user = userEvent.setup();
    const store = configureStore({
      reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
      middleware: (getDefault) => getDefault().concat(baseApi.middleware),
      preloadedState: { adminSession: { status: 'authenticated', user: { name: 'Ari' } } },
    });
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/']}>
          <Routes>
            <Route element={<AdminLayout />}>
              <Route index element={<h1>Dashboard workspace</h1>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </Provider>,
    );
    const openButton = screen.getByRole('button', { name: 'Open navigation' });
    await user.click(openButton);
    expect(openButton).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('complementary', { name: 'Administrator navigation' })).toHaveClass(
      'sidebar-open',
    );
    expect(screen.getByRole('navigation', { name: 'Primary administrator' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Categories' })).toHaveAccessibleName('Categories');
    expect(screen.getByRole('link', { name: 'Products' })).toHaveAccessibleName('Products');
    expect(screen.getByRole('link', { name: 'Ingredients & Composition' })).toHaveAccessibleName(
      'Ingredients & Composition',
    );
    const navigation = screen.getByRole('navigation', { name: 'Primary administrator' });
    const catalogLabels = [...navigation.querySelectorAll('a')]
      .map((link) => link.textContent.trim())
      .filter((label) => ['Ingredients & Composition', 'Categories', 'Products'].includes(label));
    expect(catalogLabels).toEqual(['Ingredients & Composition', 'Categories', 'Products']);
    await user.keyboard('{Escape}');
    expect(openButton).toHaveAttribute('aria-expanded', 'false');
    expect(openButton).toHaveFocus();
  });
});
