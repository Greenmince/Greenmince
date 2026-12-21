import { beforeEach, describe, expect, it, vi } from 'vitest';
import { baseQueryWithSession, baseApi } from '../../../src/redux/api/baseApi.js';
import { catalogApi } from '../../../src/redux/api/catalogApi.js';
import { store } from '../../../src/redux/store/store.js';
import { sessionAuthenticated } from '../../../src/redux/slices/sessionSlice.js';
import { clearCsrfToken, setCsrfToken } from '../../../src/redux/api/session.js';

const response = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
const envelope = (data) => ({ success: true, data });
const api = {
  getState: () => ({ session: { status: 'authenticated' } }),
  dispatch: vi.fn(),
  signal: new AbortController().signal,
  endpoint: 'test',
  type: 'query',
  forced: false,
};

describe('customer API infrastructure', () => {
  beforeEach(() => {
    clearCsrfToken();
    vi.restoreAllMocks();
  });

  it('sends credentials and bootstraps CSRF before an unsafe request', async () => {
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        if (request.url.includes('/auth/csrf'))
          return response(200, envelope({ csrfToken: 'preauth-csrf' }));
        return response(200, envelope({ saved: true }));
      }),
    );
    const result = await baseQueryWithSession(
      { url: '/example', method: 'POST', body: {} },
      { ...api, type: 'mutation' },
    );
    expect(result.data).toEqual({ saved: true });
    expect(requests).toHaveLength(2);
    expect(requests[0].credentials).toBe('include');
    expect(requests[1].headers.get('X-CSRF-Token')).toBe('preauth-csrf');
  });

  it('coordinates concurrent refresh and replays safe reads once', async () => {
    setCsrfToken('session-csrf', 'session');
    const seen = new Map();
    const fetchMock = vi.fn(async (request) => {
      const url = new URL(request.url);
      const key = `${url.pathname}${url.search}`;
      seen.set(key, (seen.get(key) ?? 0) + 1);
      if (url.pathname.endsWith('/auth/csrf'))
        return response(200, envelope({ csrfToken: 'session-csrf-2' }));
      if (url.pathname.endsWith('/auth/refresh'))
        return response(200, envelope({ csrfToken: 'session-csrf-3' }));
      if (seen.get(key) === 1)
        return response(401, { success: false, code: 'SESSION_EXPIRED', message: 'Expired' });
      return response(200, envelope({ path: url.pathname }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const results = await Promise.all([
      baseQueryWithSession('/one', api),
      baseQueryWithSession('/two', api),
    ]);
    expect(results.map((item) => item.data.path)).toEqual(['/api/v1/one', '/api/v1/two']);
    expect([...seen.entries()].filter(([path]) => path.endsWith('/auth/refresh'))).toHaveLength(1);
    expect(seen.get('/api/v1/one')).toBe(2);
    expect(seen.get('/api/v1/two')).toBe(2);
  });

  it('never replays an unsafe mutation after an ambiguous unauthorized result', async () => {
    setCsrfToken('session-csrf', 'session');
    const requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        if (request.url.endsWith('/auth/csrf'))
          return response(200, envelope({ csrfToken: 'session-csrf-2' }));
        if (request.url.endsWith('/auth/refresh'))
          return response(200, envelope({ csrfToken: 'session-csrf-3' }));
        return response(401, { success: false, code: 'SESSION_EXPIRED', message: 'Expired' });
      }),
    );
    const result = await baseQueryWithSession(
      { url: '/purchases', method: 'POST', body: {} },
      { ...api, type: 'mutation' },
    );
    expect(result.error.code).toBe('SESSION_EXPIRED');
    expect(requests.filter((request) => request.url.endsWith('/purchases'))).toHaveLength(1);
  });

  it('does not refresh or replay after a network failure', async () => {
    setCsrfToken('session-csrf', 'session');
    const fetchMock = vi.fn(async () => {
      throw new TypeError('offline');
    });
    vi.stubGlobal('fetch', fetchMock);
    const result = await baseQueryWithSession('/private', api);
    expect(result.error.status).toBe('FETCH_ERROR');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('ends the session and clears private cache state when refresh is rejected', async () => {
    setCsrfToken('session-csrf', 'session');
    const requests = [];
    const dispatch = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        if (request.url.endsWith('/auth/csrf'))
          return response(200, envelope({ csrfToken: 'session-csrf-2' }));
        return response(401, { success: false, code: 'SESSION_EXPIRED', message: 'Expired' });
      }),
    );
    const result = await baseQueryWithSession('/private', { ...api, dispatch });
    expect(result.error.code).toBe('SESSION_EXPIRED');
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session/sessionUnauthenticated' }),
    );
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'api/resetApiState' }));
    expect(requests.filter((request) => request.url.endsWith('/private'))).toHaveLength(1);
  });

  it('initializes an authenticated session only from the backend session and user response', async () => {
    const user = { id: 'customer-1', name: 'Customer' };
    const requests = [];
    store.dispatch(baseApi.util.resetApiState());
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        requests.push(request);
        if (request.url.endsWith('/auth/csrf?context=session')) {
          return response(200, envelope({ csrfToken: 'session-csrf' }));
        }
        return response(200, envelope({ user }));
      }),
    );
    const result = await store.dispatch(baseApi.endpoints.initializeSession.initiate());
    expect(result.data).toEqual(user);
    expect(store.getState().session).toMatchObject({ status: 'authenticated', user });
    expect(requests.map((request) => new URL(request.url).pathname)).toEqual([
      '/api/v1/auth/csrf',
      '/api/v1/users/me',
    ]);
  });

  it('keeps public category discovery independent when session CSRF bootstrap returns 404', async () => {
    const categories = [{ id: 'category-1', slug: 'cut-vegetables', name: 'Fresh-cut Vegetables' }];
    const requests = [];
    store.dispatch(baseApi.util.resetApiState());
    vi.stubGlobal(
      'fetch',
      vi.fn(async (request) => {
        const url = new URL(request.url);
        requests.push({ method: request.method, url });
        if (url.pathname.endsWith('/auth/csrf')) {
          return response(404, {
            success: false,
            code: 'ROUTE_NOT_FOUND',
            message: 'Route not found',
          });
        }
        if (url.pathname.endsWith('/catalog/categories')) {
          return response(200, envelope(categories));
        }
        return response(404, { success: false, code: 'ROUTE_NOT_FOUND' });
      }),
    );

    const [sessionResult, categoryResult] = await Promise.all([
      store.dispatch(baseApi.endpoints.initializeSession.initiate()),
      store.dispatch(catalogApi.endpoints.getPublicCategories.initiate()),
    ]);

    expect(sessionResult.data).toBeNull();
    expect(categoryResult.data).toEqual(categories);
    expect(requests.map(({ method, url }) => [method, `${url.pathname}${url.search}`])).toEqual(
      expect.arrayContaining([
        ['GET', '/api/v1/auth/csrf?context=session'],
        ['GET', '/api/v1/catalog/categories'],
      ]),
    );
    expect(requests.every(({ method }) => method === 'GET')).toBe(true);
    expect(requests.some(({ url }) => url.pathname === '/api/v1/users/me')).toBe(false);
  });

  it('clears customer session and RTK Query cache when logout finishes', async () => {
    setCsrfToken('session-csrf', 'session');
    store.dispatch(sessionAuthenticated({ id: 'customer-1' }));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response(200, envelope({ loggedOut: true }))),
    );
    const result = await store.dispatch(baseApi.endpoints.logout.initiate());
    expect(result.data).toEqual({ loggedOut: true });
    expect(store.getState().session.status).toBe('unauthenticated');
    expect(store.getState().api.queries).toEqual({});
  });
});
