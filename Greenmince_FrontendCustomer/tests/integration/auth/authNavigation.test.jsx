import { useEffect, useState } from 'react';
import { Provider } from 'react-redux';
import { MemoryRouter, useLocation } from 'react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthFlowProvider } from '../../../src/features/auth/authFlow.jsx';
import { useAuthFlow } from '../../../src/features/auth/authFlowContext.js';
import SignInPage from '../../../src/pages/auth/SignInPage.jsx';
import ForgotPasswordPage from '../../../src/pages/auth/ForgotPasswordPage.jsx';
import VerifyPage from '../../../src/pages/auth/VerifyPage.jsx';
import ResetPasswordPage from '../../../src/pages/auth/ResetPasswordPage.jsx';
import { AuthFlowContext } from '../../../src/features/auth/authFlowContext.js';
import CustomerAreaPage from '../../../src/pages/account/CustomerAreaPage.jsx';
import { baseApi } from '../../../src/redux/api/baseApi.js';
import { clearCsrfToken } from '../../../src/redux/api/session.js';
import {
  sessionAuthenticated,
  sessionUnauthenticated,
} from '../../../src/redux/slices/sessionSlice.js';
import { store } from '../../../src/redux/store/store.js';

function LocationPath() {
  const location = useLocation();
  return <output aria-label="Current path">{location.pathname + location.search}</output>;
}

function VerifyHarness({ flow }) {
  const { setFlow } = useAuthFlow();
  useEffect(() => setFlow(flow), [flow, setFlow]);
  return <VerifyPage />;
}

function renderFlow(element, initialEntry = '/account/login') {
  return render(
    <Provider store={store}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AuthFlowProvider>
          {element}
          <LocationPath />
        </AuthFlowProvider>
      </MemoryRouter>
    </Provider>,
  );
}

function ResetLoginRoutes() {
  const location = useLocation();
  if (location.pathname === '/account/recovery/reset') return <ResetPasswordPage />;
  if (location.pathname === '/account/login') return <SignInPage />;
  return <output>Unexpected authentication route</output>;
}

function success(data, status = 200) {
  return new Response(JSON.stringify({ success: true, data }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function stubAuthenticationFetch() {
  const requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (request) => {
      requests.push(request);
      if (request.url.endsWith('/auth/csrf?context=preauth')) {
        return success({ csrfToken: 'synthetic-preauth-csrf' });
      }
      if (request.url.endsWith('/auth/csrf?context=session')) {
        return success({ csrfToken: 'synthetic-session-csrf' });
      }
      if (request.url.endsWith('/auth/logout')) return success({ loggedOut: true });
      return success({
        user: { id: 'customer-test', name: 'Customer', email: 'customer@example.test' },
        csrfToken: 'synthetic-session-csrf',
      });
    }),
  );
  return requests;
}

describe('customer authentication destination and session navigation', () => {
  beforeEach(() => {
    clearCsrfToken();
    store.dispatch(baseApi.util.resetApiState());
    store.dispatch(sessionUnauthenticated());
  });

  it.each([
    ['/account/login', '/'],
    [
      { pathname: '/account/login', state: { from: '/account/private?tab=security' } },
      '/account/private?tab=security',
    ],
    [{ pathname: '/account/login', state: { from: '/cart' } }, '/cart'],
  ])('sends successful email login to its safe destination', async (entry, expectedPath) => {
    stubAuthenticationFetch();
    renderFlow(<SignInPage />, entry);
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'customer@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'existing short password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() =>
      expect(screen.getByLabelText('Current path')).toHaveTextContent(expectedPath),
    );
    expect(store.getState().session.status).toBe('authenticated');
  });

  it.each([
    ['registration', '/auth/register/verify'],
    ['google-email', '/auth/google/email/verify'],
    ['recovery', '/auth/password/reset/verify'],
  ])('uses explicit six-digit submission for the %s workflow', async (type, endpoint) => {
    const requests = stubAuthenticationFetch();
    renderFlow(
      <VerifyHarness
        flow={{
          type,
          challengeId: 'synthetic-otp-challenge',
          expiresAt: new Date(Date.now() + 300000).toISOString(),
          sentAt: Date.now(),
        }}
      />,
      '/account/verify',
    );
    fireEvent.change(await screen.findByLabelText('Verification code digit 1 of 6'), {
      target: { value: '001234' },
    });
    expect(requests.some((request) => request.url.endsWith(endpoint))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Verify code' }));
    await waitFor(() =>
      expect(requests.some((request) => request.url.endsWith(endpoint))).toBe(true),
    );
    const request = requests.find((item) => item.url.endsWith(endpoint));
    expect(await request.clone().json()).toEqual(
      type === 'registration'
        ? { challengeId: 'synthetic-otp-challenge', otp: '001234' }
        : type === 'google-email'
          ? { verificationChallengeId: 'synthetic-otp-challenge', otp: '001234' }
          : { recoveryChallengeId: 'synthetic-otp-challenge', otp: '001234' },
    );
  });

  it.each([
    ['registration', '/'],
    ['google-email', '/account/private'],
  ])('routes completed %s OTP to its safe destination', async (type, returnTo) => {
    stubAuthenticationFetch();
    const flow = {
      type,
      challengeId: 'synthetic-challenge-id-12345678901234567890',
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      sentAt: Date.now(),
      returnTo,
    };
    renderFlow(<VerifyHarness flow={flow} />, '/account/verify');
    const code = await screen.findByLabelText('Verification code digit 1 of 6');
    fireEvent.change(code, { target: { value: '001234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify code' }));

    const expectedPath = type === 'registration' ? '/' : '/account/private';
    await waitFor(() =>
      expect(screen.getByLabelText('Current path')).toHaveTextContent(expectedPath),
    );
    expect(store.getState().session.status).toBe('authenticated');
  });

  it('returns customers to the homepage after logout', async () => {
    store.dispatch(
      sessionAuthenticated({
        id: 'customer-test',
        name: 'Customer',
        email: 'customer@example.test',
        mobile: '+919876543210',
      }),
    );
    stubAuthenticationFetch();
    renderFlow(<CustomerAreaPage />, '/account/private');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(screen.getByLabelText('Current path')).toHaveTextContent('/'));
    expect(store.getState().session.status).toBe('unauthenticated');
  });

  it('starts password recovery with a fresh preauth CSRF context and only the email field', async () => {
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        if (request.url.endsWith('/auth/csrf?context=preauth')) {
          return success({
            csrfToken: 'recovery-preauth-csrf',
            expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
          });
        }
        if (request.url.endsWith('/auth/password/forgot')) {
          return success(
            {
              recoveryChallengeId: 'synthetic-recovery-challenge',
              expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
            },
            202,
          );
        }
        return success({});
      }),
    );
    renderFlow(<ForgotPasswordPage />, '/account/recovery');
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'customer@example.test' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() =>
      expect(screen.getByLabelText('Current path')).toHaveTextContent('/account/verify'),
    );
    const forgotRequest = requests.find((request) => request.url.endsWith('/auth/password/forgot'));
    expect(forgotRequest.method).toBe('POST');
    expect(await forgotRequest.json()).toEqual({ email: 'customer@example.test' });
    expect(forgotRequest.headers.get('X-CSRF-Token')).toBe('recovery-preauth-csrf');
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  });

  it('rebootstraps preauth after reset before immediate login in the same mounted app', async () => {
    const requests = [];
    let browserHasPreauthCookie = false;
    let csrfBootstrapCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        const url = new URL(request.url);
        if (url.pathname.endsWith('/auth/csrf') && url.searchParams.get('context') === 'preauth') {
          csrfBootstrapCount += 1;
          browserHasPreauthCookie = true;
          return success({
            csrfToken: `fresh-preauth-${csrfBootstrapCount}`,
            expiresAt: new Date(Date.now() + 1_800_000).toISOString(),
          });
        }
        if (url.pathname.endsWith('/auth/password/reset')) {
          expect(browserHasPreauthCookie).toBe(true);
          expect(request.headers.get('X-CSRF-Token')).toBe('fresh-preauth-1');
          browserHasPreauthCookie = false;
          return success({ passwordReset: true });
        }
        if (url.pathname.endsWith('/auth/login')) {
          if (
            !browserHasPreauthCookie ||
            request.headers.get('X-CSRF-Token') !== 'fresh-preauth-2'
          ) {
            return new Response(JSON.stringify({ success: false, code: 'AUTH_CONTEXT_INVALID' }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return success({
            user: { id: 'reset-customer', name: 'Customer', email: 'customer@example.test' },
            csrfToken: 'session-after-reset',
          });
        }
        return success({});
      }),
    );
    const recoveryFlow = {
      type: 'recovery',
      challengeId: 'synthetic-reset-grant',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      returnTo: '/',
    };
    function LifecycleHarness() {
      const [flow, setFlow] = useState(recoveryFlow);
      return (
        <AuthFlowContext.Provider value={{ flow, setFlow, clearFlow: () => setFlow(null) }}>
          <ResetLoginRoutes />
        </AuthFlowContext.Provider>
      );
    }

    render(
      <Provider store={store}>
        <MemoryRouter initialEntries={['/account/recovery/reset']}>
          <LifecycleHarness />
          <LocationPath />
        </MemoryRouter>
      </Provider>,
    );

    await screen.findByRole('heading', { name: 'Choose a new password' });
    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'New Greenmince pass 2026!' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'New Greenmince pass 2026!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update password' }));
    await screen.findByRole('heading', { name: 'Password updated' });
    const returnLink = await screen.findByRole('link', { name: 'Return to sign in' });
    expect(browserHasPreauthCookie).toBe(true);
    expect(csrfBootstrapCount).toBe(2);
    fireEvent.click(returnLink);

    await screen.findByRole('heading', { name: 'Welcome back' });
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'customer@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'New Greenmince pass 2026!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(screen.getByLabelText('Current path')).toHaveTextContent('/'));
    expect(csrfBootstrapCount).toBe(2);
    const resetRequest = requests.find((request) => request.url.endsWith('/auth/password/reset'));
    const loginRequest = requests.find((request) => request.url.endsWith('/auth/login'));
    expect(resetRequest.credentials).toBe('include');
    expect(loginRequest.credentials).toBe('include');
    expect(loginRequest.headers.get('X-CSRF-Token')).toBe('fresh-preauth-2');
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      '/api/v1/auth/csrf',
      '/api/v1/auth/password/reset',
      '/api/v1/auth/csrf',
      '/api/v1/auth/login',
    ]);
    expect(store.getState().session.status).toBe('authenticated');
  });
});
