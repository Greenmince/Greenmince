import jwt from 'jsonwebtoken';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createEnabledAuthConfiguration } from '../../fixtures/auth/enabledConfiguration.js';
import {
  AUTH_COOKIE,
  clearCustomerCookies,
  createPreauthCsrfToken,
  createSessionCsrfToken,
  requireSingleCookie,
  setCustomerCookies,
  signAccessToken,
  verifyAccessToken,
} from '../../../src/utils/auth/authTokens.js';
import { deriveCsrfToken } from '../../../src/utils/auth/crypto.js';

const configuration = createEnabledAuthConfiguration().auth;
const user = { _id: '665000000000000000000001', credentialVersion: 3 };

function createSession(now = new Date('2026-01-01T00:00:00Z')) {
  return {
    sessionId: 's'.repeat(43),
    context: 'customer',
    csrfVersion: 0,
    absoluteExpiresAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
  };
}

describe('auth JWT, cookie and CSRF primitives', () => {
  afterEach(() => vi.useRealTimers());

  it('pins HS256, issuer, audience, context and claims and caps token lifetime', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const session = createSession(now);
    const token = signAccessToken({ user, session, configuration, now });
    const claims = verifyAccessToken(token, configuration, 'customer', now);
    expect(claims).toMatchObject({ sub: user._id, sid: session.sessionId, ctx: 'customer', cv: 3 });
    expect(claims.exp - claims.iat).toBe(900);
    expect(() => verifyAccessToken(token, configuration, 'admin', now)).toThrow();
    expect(() =>
      verifyAccessToken(`${token.slice(0, -1)}x`, configuration, 'customer', now),
    ).toThrow();
    const header = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT', kid: 'test-current' }),
    ).toString('base64url');
    expect(() =>
      verifyAccessToken(`${header}.${token.split('.')[1]}.`, configuration, 'customer', now),
    ).toThrow();
  });

  it('rejects expired, wrong-issuer, wrong-audience and malformed claim tokens', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const session = createSession(now);
    const token = signAccessToken({ user, session, configuration, now });
    expect(() =>
      verifyAccessToken(token, configuration, 'customer', new Date(now.getTime() + 901000)),
    ).toThrow();
    const base = {
      sub: user._id,
      sid: session.sessionId,
      ctx: 'customer',
      cv: 3,
      iat: 1767225600,
      exp: 1767226500,
    };
    const wrongIssuer = jwt.sign(base, configuration.jwtSecret, {
      algorithm: 'HS256',
      issuer: 'other',
      audience: configuration.customerAudience,
      keyid: configuration.jwtKeyId,
      jwtid: 'j'.repeat(32),
    });
    const wrongAudience = jwt.sign(base, configuration.jwtSecret, {
      algorithm: 'HS256',
      issuer: configuration.jwtIssuer,
      audience: configuration.adminAudience,
      keyid: configuration.jwtKeyId,
      jwtid: 'j'.repeat(32),
    });
    const malformed = jwt.sign({ ...base, cv: -1 }, configuration.jwtSecret, {
      algorithm: 'HS256',
      issuer: configuration.jwtIssuer,
      audience: configuration.customerAudience,
      keyid: configuration.jwtKeyId,
      jwtid: 'j'.repeat(32),
    });
    expect(() => verifyAccessToken(wrongIssuer, configuration, 'customer', now)).toThrow();
    expect(() => verifyAccessToken(wrongAudience, configuration, 'customer', now)).toThrow();
    expect(() => verifyAccessToken(malformed, configuration, 'customer', now)).toThrow();
  });

  it('keeps derived CSRF tokens stable across tabs and refresh, and changes them with binding state', () => {
    const session = createSession();
    const firstTab = createSessionCsrfToken(session, configuration);
    const secondTab = createSessionCsrfToken({ ...session }, configuration);
    expect(secondTab).toBe(firstTab);
    expect(createSessionCsrfToken({ ...session, csrfVersion: 1 }, configuration)).not.toBe(
      firstTab,
    );
    expect(createPreauthCsrfToken('context-a', configuration)).toBe(
      createPreauthCsrfToken('context-a', configuration),
    );
    expect(createPreauthCsrfToken('context-b', configuration)).not.toBe(
      createPreauthCsrfToken('context-a', configuration),
    );
    expect(
      deriveCsrfToken({
        secret: configuration.csrfSecret,
        context: 'admin',
        sessionId: session.sessionId,
        csrfVersion: 0,
      }),
    ).not.toBe(firstTab);
  });

  it('sets host-only context cookies at approved paths and clears with matching attributes', () => {
    const calls = [];
    const response = {
      cookie: (...args) => calls.push(['set', ...args]),
      clearCookie: (...args) => calls.push(['clear', ...args]),
    };
    const session = createSession();
    setCustomerCookies(response, {
      accessToken: 'access',
      refreshToken: 'refresh',
      session,
      configuration,
    });
    clearCustomerCookies(response, configuration);
    expect(calls[0][1]).toBe(AUTH_COOKIE.customerAccess.name);
    expect(calls[0][2]).toBe('access');
    expect(calls[0][3]).toMatchObject({
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/api/v1',
    });
    expect(calls[0][3]).not.toHaveProperty('domain');
    expect(calls[1][1]).toBe(AUTH_COOKIE.customerRefresh.name);
    expect(calls[1][3].path).toBe('/api/v1/auth');
    expect(calls.slice(2).map((call) => call[2].path)).toEqual([
      '/api/v1',
      '/api/v1/auth',
      '/api/v1/auth',
      '/api/v1/auth/password/reset',
      '/api/v1/auth',
    ]);
  });

  it('caps the access cookie expiry at the configured token lifetime and absolute session deadline', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const calls = [];
    const response = { cookie: (...args) => calls.push(args) };
    const session = createSession(new Date('2026-01-01T00:00:00Z'));
    session.absoluteExpiresAt = new Date('2026-01-01T00:00:20Z');
    setCustomerCookies(response, {
      accessToken: 'access',
      refreshToken: 'refresh',
      session,
      configuration: { ...configuration, accessTokenTtlSeconds: 900 },
    });
    expect(calls[0][2].expires).toEqual(session.absoluteExpiresAt);
    expect(calls[0][2].maxAge).toBe(20000);
  });

  it('rejects duplicate cookie names instead of choosing an ambiguous value', () => {
    expect(() =>
      requireSingleCookie(
        { headers: { cookie: 'gm_customer_access=a; gm_customer_access=b' } },
        AUTH_COOKIE.customerAccess.name,
      ),
    ).toThrow();
    expect(
      requireSingleCookie(
        { headers: { cookie: 'gm_customer_access=a' } },
        AUTH_COOKIE.customerAccess.name,
      ),
    ).toBe('a');
  });
});
