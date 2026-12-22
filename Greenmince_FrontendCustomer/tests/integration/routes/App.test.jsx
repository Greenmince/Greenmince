import { Provider } from 'react-redux';
import { MemoryRouter } from 'react-router';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../../src/App.jsx';
import ApplicationErrorBoundary from '../../../src/components/common/ApplicationErrorBoundary.jsx';
import { store } from '../../../src/redux/store/store.js';
import { sessionUnauthenticated } from '../../../src/redux/slices/sessionSlice.js';
import { baseApi } from '../../../src/redux/api/baseApi.js';

function renderAt(path) {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </Provider>,
  );
}

describe('application routes', () => {
  beforeEach(() => {
    store.dispatch(baseApi.util.resetApiState());
    store.dispatch(sessionUnauthenticated());
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ success: false, message: 'Unauthenticated' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
  });

  it('renders the customer homepage and accessible shell', () => {
    renderAt('/');
    expect(
      screen.getByRole('heading', { name: 'Freshness for your everyday table.' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Bottom navigation' })).getByRole('link', {
        name: 'Shop',
      }),
    ).toHaveAttribute('href', '/shop');
  });

  it('shows the not-found page for an unknown route', () => {
    renderAt('/does-not-exist');
    expect(screen.getByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('redirects unauthenticated customers away from a protected route', async () => {
    renderAt('/account/private');
    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeInTheDocument();
  });

  it('shows a safe fallback when a route rendering error is caught', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    function BrokenView() {
      throw new Error('private render detail');
    }
    render(
      <ApplicationErrorBoundary>
        <BrokenView />
      </ApplicationErrorBoundary>,
    );
    expect(
      screen.getByRole('heading', { name: 'This page could not be displayed' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('private render detail')).not.toBeInTheDocument();
  });
});
