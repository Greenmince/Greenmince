import { act, fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { MemoryRouter, useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/config/env.js', () => ({
  apiBaseUrl: 'http://localhost:5000',
  googleClientId: '123456789-synthetic.apps.googleusercontent.com',
}));

import GoogleSignInButton from '../../../src/components/auth/GoogleSignInButton.jsx';
import SignInPage from '../../../src/pages/auth/SignInPage.jsx';
import { AuthFlowProvider } from '../../../src/features/auth/authFlow.jsx';
import { useLoginCustomerMutation } from '../../../src/redux/api/authApi.js';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import { clearCsrfToken, getCsrfToken } from '../../../src/redux/api/session.js';
import { store } from '../../../src/redux/store/store.js';
import { sessionUnauthenticated } from '../../../src/redux/slices/sessionSlice.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const success = (data) => ({ success: true, message: 'ok', data });

function LoginHarness() {
  const [login, result] = useLoginCustomerMutation();
  return (
    <button
      type="button"
      disabled={result.isLoading}
      onClick={async () => {
        await login({
          email: 'customer@example.test',
          password: 'private-password-value',
        }).unwrap();
      }}
    >
      Sign in
    </button>
  );
}

function GoogleHarness() {
  return <GoogleSignInButton onSignedIn={() => {}} onVerification={() => {}} />;
}

function LocationPath() {
  const location = useLocation();
  return <output aria-label="Current path">{location.pathname}</output>;
}

describe('customer authentication request privacy and Google challenge flow', () => {
  beforeEach(() => {
    clearCsrfToken();
    store.dispatch(baseApi.util.resetApiState());
    store.dispatch(sessionUnauthenticated());
    vi.stubGlobal('google', undefined);
  });

  it('keeps login credentials and returned CSRF tokens out of RTK Query state', async () => {
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        if (request.url.includes('/auth/csrf'))
          return jsonResponse(success({ csrfToken: 'preauth-csrf-value' }));
        return jsonResponse(
          success({
            user: { id: 'customer-1', name: 'Asha', email: 'customer@example.test' },
            csrfToken: 'session-csrf-value',
          }),
        );
      }),
    );
    render(
      <Provider store={store}>
        <LoginHarness />
      </Provider>,
    );
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Sign in' })));

    const stateDump = JSON.stringify(store.getState().api);
    expect(stateDump).not.toContain('private-password-value');
    expect(stateDump).not.toContain('customer@example.test');
    expect(stateDump).not.toContain('session-csrf-value');
    expect(stateDump).not.toContain('preauth-csrf-value');
    expect(getCsrfToken()).toBe('session-csrf-value');
    expect(store.getState().session.status).toBe('authenticated');
    expect(requests.map((request) => request.credentials)).toEqual(['include', 'include']);
    expect(requests[1].headers.get('X-CSRF-Token')).toBe('preauth-csrf-value');
  });

  it('gets a backend nonce before rendering the official GIS button and sends the credential only to the backend', async () => {
    let googleConfiguration;
    const renderButton = vi.fn();
    window.google = {
      accounts: {
        id: {
          initialize: vi.fn((configuration) => {
            googleConfiguration = configuration;
          }),
          renderButton,
          cancel: vi.fn(),
        },
      },
    };
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        const url = new URL(request.url);
        if (url.pathname.endsWith('/auth/csrf'))
          return jsonResponse(success({ csrfToken: 'preauth-csrf' }));
        if (url.pathname.endsWith('/auth/google/challenge')) {
          return jsonResponse(
            success({
              challengeId: 'c'.repeat(43),
              nonce: 'n'.repeat(43),
              expiresAt: new Date(Date.now() + 300000).toISOString(),
            }),
          );
        }
        return jsonResponse(
          success({ user: { id: 'google-customer', name: 'Asha' }, csrfToken: 'session-csrf' }),
        );
      }),
    );
    render(
      <Provider store={store}>
        <GoogleHarness />
      </Provider>,
    );

    await vi.waitFor(() => expect(googleConfiguration).toBeDefined(), { timeout: 5000 });
    expect(googleConfiguration.nonce).toBe('n'.repeat(43));
    expect(renderButton).toHaveBeenCalledOnce();
    await act(async () =>
      googleConfiguration.callback({ credential: 'synthetic-google-id-token' }),
    );

    const googleRequest = requests.find((request) =>
      new URL(request.url).pathname.endsWith('/auth/google'),
    );
    expect(await googleRequest.clone().json()).toEqual({
      challengeId: 'c'.repeat(43),
      idToken: 'synthetic-google-id-token',
    });
    const stateDump = JSON.stringify(store.getState().api);
    expect(stateDump).not.toContain('synthetic-google-id-token');
    expect(stateDump).not.toContain('n'.repeat(43));
    expect(stateDump).not.toContain('c'.repeat(43));
    expect(store.getState().session.status).toBe('authenticated');
  });

  it('clears a Google account conflict while switching to password login without remounting or refreshing', async () => {
    let googleConfiguration;
    const renderButton = vi.fn();
    window.google = {
      accounts: {
        id: {
          initialize: vi.fn((configuration) => {
            googleConfiguration = configuration;
          }),
          renderButton,
          cancel: vi.fn(),
        },
      },
    };
    const requests = [];
    let googleAttempts = 0;
    let resolveLateConflict;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        const url = new URL(request.url);
        if (url.pathname.endsWith('/auth/csrf')) {
          return jsonResponse(
            success({
              csrfToken: 'switch-preauth-csrf',
              expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
            }),
          );
        }
        if (url.pathname.endsWith('/auth/google/challenge')) {
          return jsonResponse(
            success({
              challengeId: `challenge-${requests.filter((item) => item.url.endsWith('/auth/google/challenge')).length}`,
              nonce: `nonce-${requests.length}`,
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
            }),
          );
        }
        if (url.pathname.endsWith('/auth/google')) {
          googleAttempts += 1;
          if (googleAttempts > 1) {
            return new Promise((resolve) => {
              resolveLateConflict = () =>
                resolve(
                  jsonResponse(
                    {
                      success: false,
                      code: 'ACCOUNT_LINK_REQUIRED',
                      message: 'Protected backend message.',
                    },
                    409,
                  ),
                );
            });
          }
          return jsonResponse(
            {
              success: false,
              code: 'ACCOUNT_LINK_REQUIRED',
              message: 'Protected backend message.',
            },
            409,
          );
        }
        if (url.pathname.endsWith('/auth/login')) {
          return jsonResponse(
            success({
              user: { id: 'existing-customer', name: 'Asha', email: 'customer@example.test' },
              csrfToken: 'switch-session-csrf',
            }),
          );
        }
        return jsonResponse(success({}));
      }),
    );
    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/account/login']}>
          <AuthFlowProvider>
            <SignInPage />
            <LocationPath />
          </AuthFlowProvider>
        </MemoryRouter>
      </Provider>,
    );
    await vi.waitFor(() => expect(googleConfiguration).toBeDefined(), { timeout: 5000 });
    await act(async () =>
      googleConfiguration.callback({ credential: 'synthetic-google-credential' }),
    );
    expect(await screen.findByText(/sign in using your email and password/i)).toBeInTheDocument();
    expect(store.getState().session.status).toBe('unauthenticated');
    await vi.waitFor(() =>
      expect(
        requests.filter((request) => request.url.endsWith('/auth/google/challenge')),
      ).toHaveLength(2),
    );
    await vi.waitFor(() => expect(renderButton).toHaveBeenCalledTimes(2));

    act(() => {
      void googleConfiguration.callback({ credential: 'obsolete-synthetic-google-credential' });
    });
    await vi.waitFor(() => expect(resolveLateConflict).toBeTypeOf('function'));

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'customer@example.test' },
    });
    expect(screen.queryByText(/sign in using your email and password/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'existing password value' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await vi.waitFor(() => expect(screen.getByLabelText('Current path')).toHaveTextContent('/'));
    await act(async () => resolveLateConflict());
    expect(screen.queryByText(/sign in using your email and password/i)).not.toBeInTheDocument();
    const passwordRequest = requests.find((request) => request.url.endsWith('/auth/login'));
    expect(await passwordRequest.json()).toEqual({
      email: 'customer@example.test',
      password: 'existing password value',
    });
    expect(passwordRequest.headers.get('X-CSRF-Token')).toBe('switch-preauth-csrf');
    expect(store.getState().session.status).toBe('authenticated');
    expect(window.location.pathname).not.toBe('/account/login');
  });
});
