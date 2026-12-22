import { afterEach, describe, expect, it, vi } from 'vitest';
import { configureStore } from '@reduxjs/toolkit';
import { adminAuthApi } from '../../src/features/auth/authApi.js';
import { profileApi } from '../../src/features/auth/profileApi.js';
import { baseApi } from '../../src/state/baseApi.js';
import {
  clearPrivateContext,
  getCsrf,
  setCsrf,
  stashCredential,
} from '../../src/state/privateContext.js';
import sessionReducer from '../../src/state/sessionSlice.js';

function createStore() {
  return configureStore({
    reducer: {
      adminSession: sessionReducer,
      [baseApi.reducerPath]: baseApi.reducer,
    },
    middleware: (getDefault) => getDefault().concat(baseApi.middleware),
    preloadedState: {
      adminSession: { status: 'unauthenticated', user: null },
    },
  });
}

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify({ success: true, data }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

describe('administrator auth transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    clearPrivateContext();
  });

  it('bootstraps preauth CSRF and signs in without putting credentials in the RTK mutation arg', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        calls.push({
          path: url.pathname,
          method: request.method,
          body: request.body ? await new Response(request.body).text() : '',
        });
        if (url.pathname.endsWith('/admin/auth/csrf'))
          return json({
            csrfToken: 'synthetic-preauth-csrf',
            expiresAt: '2099-01-01T00:00:00.000Z',
          });
        return json({
          user: { id: 'admin-1', name: 'Ada', email: 'ada@example.invalid' },
          csrfToken: 'synthetic-session-csrf',
        });
      }),
    );
    const store = createStore();
    const key = stashCredential({ email: 'ada@example.invalid', password: 'never-in-redux' });
    await store.dispatch(adminAuthApi.endpoints.login.initiate(key)).unwrap();

    expect(calls.map((call) => call.path)).toEqual([
      '/api/v1/admin/auth/csrf',
      '/api/v1/admin/auth/login',
    ]);
    expect(JSON.parse(calls[1].body)).toEqual({
      email: 'ada@example.invalid',
      password: 'never-in-redux',
    });
    expect(JSON.stringify(store.getState())).not.toContain('never-in-redux');
    expect(store.getState().adminSession.status).toBe('authenticated');
    expect(getCsrf()).toBe('synthetic-session-csrf');
  });

  it('registers an administrator, verifies the six-digit email code, and establishes session context', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        const body = request.body ? JSON.parse(await new Response(request.body).text()) : null;
        calls.push({ path: url.pathname, method: request.method, body });
        if (url.pathname.endsWith('/admin/auth/csrf')) return json({ csrfToken: 'preauth-csrf' });
        if (url.pathname.endsWith('/admin/auth/register'))
          return json({ challengeId: 'synthetic-registration-challenge' });
        return json({
          user: { id: 'admin-new', name: 'Mina', email: 'mina@example.invalid' },
          csrfToken: 'session-csrf',
        });
      }),
    );
    const store = createStore();
    const registrationKey = stashCredential({
      name: 'Mina',
      email: 'mina@example.invalid',
      password: 'new-administrator-password',
    });
    const registration = await store
      .dispatch(adminAuthApi.endpoints.registerAdmin.initiate(registrationKey))
      .unwrap();
    expect(registration.challengeId).toBe('synthetic-registration-challenge');
    const verifyKey = stashCredential({ challengeId: registration.challengeId, otp: '012345' });
    await store.dispatch(adminAuthApi.endpoints.verifyRegistration.initiate(verifyKey)).unwrap();
    expect(calls.map((call) => call.path)).toEqual([
      '/api/v1/admin/auth/csrf',
      '/api/v1/admin/auth/register',
      '/api/v1/admin/auth/register/verify',
    ]);
    expect(store.getState().adminSession).toMatchObject({
      status: 'authenticated',
      user: { id: 'admin-new' },
    });
    expect(JSON.stringify(store.getState())).not.toContain('new-administrator-password');
    expect(JSON.stringify(store.getState())).not.toContain('012345');
  });

  it('maps server rate limits with Retry-After without retrying auth mutations', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        calls.push({ url: request.url, method: request.method });
        if (request.url.includes('/admin/auth/csrf')) return json({ csrfToken: 'preauth' });
        return new Response(
          JSON.stringify({
            success: false,
            error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Try later.' },
          }),
          { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '17' } },
        );
      }),
    );
    const store = createStore();
    const key = stashCredential({ email: 'ada@example.invalid' });
    await expect(
      store.dispatch(adminAuthApi.endpoints.forgotPassword.initiate(key)).unwrap(),
    ).rejects.toMatchObject({
      code: 'RATE_LIMIT_EXCEEDED',
      retryAfter: '17',
    });
    expect(calls).toHaveLength(2);
  });

  it('keeps administrator password reset in preauth context and returns to fresh preauth state', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        calls.push({ path: new URL(request.url).pathname, method: request.method });
        return json({ csrfToken: 'fresh-admin-preauth' });
      }),
    );
    const store = createStore();
    const key = stashCredential({ newPassword: 'valid-long-admin-password' });
    await store.dispatch(adminAuthApi.endpoints.resetPassword.initiate(key)).unwrap();
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    await vi.waitFor(() => expect(getCsrf()).toBe('fresh-admin-preauth'));
    expect(calls.map(({ path }) => path)).toEqual([
      '/api/v1/admin/auth/csrf',
      '/api/v1/admin/auth/password/reset',
      '/api/v1/admin/auth/csrf',
    ]);
    expect(store.getState().adminSession.status).toBe('unauthenticated');
  });

  it('restores an administrator session through the administrator refresh endpoint', async () => {
    const calls = [];
    let profileCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        calls.push({
          path: url.pathname,
          method: request.method,
          csrf: request.headers.get('x-csrf-token'),
        });
        if (url.pathname.endsWith('/admin/auth/csrf')) return json({ csrfToken: 'session-csrf' });
        if (url.pathname.endsWith('/admin/auth/refresh'))
          return json({ refreshed: true, csrfToken: 'rotated-csrf' });
        profileCount += 1;
        if (profileCount === 1)
          return new Response(
            JSON.stringify({ success: false, error: { code: 'ACCESS_TOKEN_EXPIRED' } }),
            { status: 401 },
          );
        return json({ user: { id: 'admin-2', name: 'Sam', email: 'sam@example.invalid' } });
      }),
    );
    const store = createStore();
    await store.dispatch(baseApi.endpoints.initializeSession.initiate()).unwrap();
    expect(store.getState().adminSession).toMatchObject({
      status: 'authenticated',
      user: { id: 'admin-2' },
    });
    const refresh = calls.find((call) => call.path.endsWith('/admin/auth/refresh'));
    expect(refresh).toBeDefined();
    expect(refresh.csrf).toBe('session-csrf');
  });

  it('coordinates concurrent expired safe reads through one refresh', async () => {
    let initialReads = 0;
    let releaseInitialReads;
    const initialReadGate = new Promise((resolve) => {
      releaseInitialReads = resolve;
    });
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        calls.push({ path: url.pathname, method: request.method });
        if (url.pathname.endsWith('/admin/auth/csrf')) return json({ csrfToken: 'session-csrf' });
        if (url.pathname.endsWith('/admin/auth/refresh'))
          return json({ refreshed: true, csrfToken: 'rotated-csrf' });
        if (initialReads < 2) {
          initialReads += 1;
          if (initialReads === 2) releaseInitialReads();
          await initialReadGate;
          return new Response(
            JSON.stringify({ success: false, error: { code: 'ACCESS_TOKEN_EXPIRED' } }),
            { status: 401 },
          );
        }
        return json({ user: { id: 'admin-3', name: 'Lee', email: 'lee@example.invalid' } });
      }),
    );
    const probes = baseApi.injectEndpoints({
      endpoints: (builder) => ({
        refreshProbeOne: builder.query({ query: () => '/admin/users/me' }),
        refreshProbeTwo: builder.query({ query: () => '/admin/users/me' }),
      }),
    });
    const store = configureStore({
      reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
      middleware: (getDefault) => getDefault().concat(baseApi.middleware),
      preloadedState: { adminSession: { status: 'authenticated', user: { id: 'admin-3' } } },
    });
    setCsrf('expired-session-csrf', 'session');
    await Promise.all([
      store.dispatch(probes.endpoints.refreshProbeOne.initiate()).unwrap(),
      store.dispatch(probes.endpoints.refreshProbeTwo.initiate()).unwrap(),
    ]);
    expect(calls.filter((call) => call.path.endsWith('/admin/auth/refresh'))).toHaveLength(1);
    expect(calls.filter((call) => call.path.endsWith('/admin/users/me'))).toHaveLength(4);
  });

  it('loads and updates only the administrator profile, then clears it on logout', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        calls.push({
          path: url.pathname,
          method: request.method,
          body: request.body ? await new Response(request.body).text() : '',
        });
        return json({
          user: { id: 'admin-profile', name: 'New Name', email: 'admin@example.invalid' },
          loggedOut: true,
        });
      }),
    );
    const store = configureStore({
      reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
      middleware: (getDefault) => getDefault().concat(baseApi.middleware),
      preloadedState: { adminSession: { status: 'authenticated', user: { id: 'admin-profile' } } },
    });
    setCsrf('admin-session-csrf', 'session');
    await store.dispatch(profileApi.endpoints.getAdminProfile.initiate()).unwrap();
    await store
      .dispatch(profileApi.endpoints.updateAdminProfile.initiate({ name: 'New Name' }))
      .unwrap();
    expect(calls[1]).toMatchObject({ path: '/api/v1/admin/users/me', method: 'PATCH' });
    expect(JSON.parse(calls[1].body)).toEqual({ name: 'New Name' });
    await store.dispatch(baseApi.endpoints.logout.initiate()).unwrap();
    expect(calls.at(-1)).toMatchObject({ path: '/api/v1/admin/auth/logout', method: 'POST' });
    expect(store.getState().adminSession.status).toBe('unauthenticated');
    expect(getCsrf()).toBeNull();
  });

  it('keeps logout-all in the administrator context and invalidates cached private data', async () => {
    const calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        calls.push({ path: new URL(request.url).pathname, method: request.method });
        return json({ user: { id: 'admin-profile' }, loggedOutEverywhere: true });
      }),
    );
    const store = configureStore({
      reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
      middleware: (getDefault) => getDefault().concat(baseApi.middleware),
      preloadedState: { adminSession: { status: 'authenticated', user: { id: 'admin-profile' } } },
    });
    setCsrf('admin-session-csrf', 'session');
    await store.dispatch(adminAuthApi.endpoints.logoutAll.initiate()).unwrap();
    expect(calls).toEqual([{ path: '/api/v1/admin/auth/logout-all', method: 'POST' }]);
    expect(store.getState().adminSession.status).toBe('unauthenticated');
    expect(getCsrf()).toBeNull();
  });

  it('drops a stale profile response that arrives after logout', async () => {
    let releaseProfile;
    const profileGate = new Promise((resolve) => {
      releaseProfile = resolve;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        if (new URL(request.url).pathname.endsWith('/admin/users/me')) {
          await profileGate;
          return json({
            user: { id: 'admin-stale', name: 'Stale', email: 'stale@example.invalid' },
          });
        }
        return json({ loggedOut: true });
      }),
    );
    const store = configureStore({
      reducer: { adminSession: sessionReducer, [baseApi.reducerPath]: baseApi.reducer },
      middleware: (getDefault) => getDefault().concat(baseApi.middleware),
      preloadedState: { adminSession: { status: 'authenticated', user: { id: 'admin-stale' } } },
    });
    setCsrf('admin-session-csrf', 'session');
    const pendingProfile = store.dispatch(profileApi.endpoints.getAdminProfile.initiate()).unwrap();
    await store.dispatch(baseApi.endpoints.logout.initiate()).unwrap();
    releaseProfile();
    await expect(pendingProfile).rejects.toBeTruthy();
    expect(store.getState().adminSession.status).toBe('unauthenticated');
    expect(JSON.stringify(store.getState()[baseApi.reducerPath])).not.toContain('admin-stale');
  });
});
