import { describe, expect, it } from 'vitest';
import {
  createAuthMiddleware,
  requireTrustedOrigin,
} from '../../../src/middleware/auth/auth.middleware.js';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import { AUTH_COOKIE, signAccessToken } from '../../../src/utils/auth/authTokens.js';

const configuration = createEnabledAuthConfiguration();

function request({ cookie = '', origin, csrfToken } = {}) {
  return {
    headers: { cookie },
    get(name) {
      if (name === 'Origin') return origin;
      if (name === 'X-CSRF-Token') return csrfToken;
      return undefined;
    },
  };
}

function invoke(middleware, req) {
  return new Promise((resolve) => {
    middleware(req, {}, (error) => {
      resolve(error);
    });
  });
}

function accessToken(context = 'customer', expired = false) {
  const now = new Date(Date.now() - (expired ? 60 * 60 * 1000 : 0));
  return signAccessToken({
    user: { _id: '665000000000000000000001', credentialVersion: 0 },
    session: {
      sessionId: 's'.repeat(43),
      context,
      csrfVersion: 0,
      absoluteExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
    configuration: configuration.auth,
    now,
  });
}

describe('authentication middleware security boundaries', () => {
  it('requires the exact configured Origin', async () => {
    const origin = requireTrustedOrigin(configuration);
    await expect(
      invoke(origin, request({ origin: 'http://localhost:3000' })),
    ).resolves.toBeUndefined();
    await expect(
      invoke(origin, request({ origin: 'http://localhost:3000.attacker.test' })),
    ).resolves.toMatchObject({
      code: 'CSRF_INVALID',
      statusCode: 403,
    });
    await expect(invoke(origin, request())).resolves.toMatchObject({ code: 'CSRF_INVALID' });
  });

  it('keeps customer and administrator access cookies context-isolated', async () => {
    const customer = createAuthMiddleware(configuration, 'customer');
    const admin = createAuthMiddleware(configuration, 'admin');
    const customerOnly = `${AUTH_COOKIE.customerAccess.name}=opaque`;
    const adminOnly = `${AUTH_COOKIE.adminAccess.name}=opaque`;

    await expect(
      invoke(customer.authenticate, request({ cookie: adminOnly })),
    ).resolves.toMatchObject({
      code: 'AUTHENTICATION_FAILED',
      statusCode: 401,
    });
    await expect(
      invoke(admin.authenticate, request({ cookie: customerOnly })),
    ).resolves.toMatchObject({
      code: 'AUTHENTICATION_FAILED',
      statusCode: 401,
    });
    await expect(invoke(customer.authenticate, request())).resolves.toMatchObject({
      code: 'AUTHENTICATION_FAILED',
      statusCode: 401,
    });
  });

  it('maps expired access tokens to the explicit refreshable error and rejects wrong-context tokens', async () => {
    const customer = createAuthMiddleware(configuration, 'customer');
    const expired = accessToken('customer', true);
    await expect(
      invoke(
        customer.authenticate,
        request({ cookie: `${AUTH_COOKIE.customerAccess.name}=${expired}` }),
      ),
    ).resolves.toMatchObject({ code: 'ACCESS_TOKEN_EXPIRED', statusCode: 401 });

    const adminToken = accessToken('admin');
    await expect(
      invoke(
        customer.authenticate,
        request({ cookie: `${AUTH_COOKIE.customerAccess.name}=${adminToken}` }),
      ),
    ).resolves.toMatchObject({ code: 'AUTHENTICATION_FAILED', statusCode: 401 });
  });

  it('rejects malformed pre-auth context and duplicate cookie ambiguity without a database lookup', async () => {
    const customer = createAuthMiddleware(configuration, 'customer');
    await expect(invoke(customer.preauth, request())).resolves.toMatchObject({
      code: 'AUTH_CONTEXT_INVALID',
      statusCode: 401,
    });
    await expect(
      invoke(customer.preauth, request({ cookie: `${AUTH_COOKIE.customerPreauth.name}=bad` })),
    ).resolves.toMatchObject({
      code: 'AUTH_CONTEXT_INVALID',
      statusCode: 401,
    });
    await expect(
      invoke(
        customer.unambiguousCookies,
        request({
          cookie: `${AUTH_COOKIE.customerAccess.name}=one; ${AUTH_COOKIE.customerAccess.name}=two`,
        }),
      ),
    ).resolves.toMatchObject({ code: 'AUTH_CONTEXT_INVALID', statusCode: 401 });
  });

  it('rejects an untrusted Origin before evaluating a pre-authentication CSRF token', async () => {
    const [origin, verifyCsrf] = createAuthMiddleware(configuration).csrf('preauth');
    const req = request({ origin: 'http://localhost:3000.evil.test' });
    const error = await invoke(origin, req);
    expect(error).toMatchObject({ code: 'CSRF_INVALID', statusCode: 403 });
    expect(req).not.toHaveProperty('authPreauth');
    expect(verifyCsrf).toBeTypeOf('function');
  });
});
