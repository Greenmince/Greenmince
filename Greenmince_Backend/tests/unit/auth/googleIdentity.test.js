import { describe, expect, it, vi } from 'vitest';
import { createGoogleIdentityVerifier } from '../../../src/services/auth/googleIdentity.service.js';

function verifierFor(payload) {
  const client = { verifyIdToken: vi.fn(async () => ({ getPayload: () => payload })) };
  const verify = createGoogleIdentityVerifier({ client, clock: () => 1_800_000_000_000 });
  return { verify, client };
}

const configuration = {
  enabled: true,
  clientIds: ['customer-client'],
  trustedWorkspaceDomains: ['greenmince.example'],
};

function claims(overrides = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: 'customer-client',
    azp: 'customer-client',
    exp: 1_800_000_100,
    iat: 1_800_000_000,
    nonce: 'N'.repeat(43),
    sub: 'google-subject-123',
    email: 'Person@gmail.com',
    email_verified: true,
    name: 'Person Example',
    ...overrides,
  };
}

describe('Google identity verification adapter', () => {
  it('uses the official verifier and returns only verified normalized identity fields', async () => {
    const { verify, client } = verifierFor(claims());
    await expect(verify('signed-id-token', undefined, configuration)).resolves.toEqual({
      subject: 'google-subject-123',
      email: 'Person@gmail.com',
      emailNormalized: 'person@gmail.com',
      name: 'Person Example',
      authoritativeEmail: true,
      nonce: 'N'.repeat(43),
    });
    expect(client.verifyIdToken).toHaveBeenCalledWith({
      idToken: 'signed-id-token',
      audience: ['customer-client'],
    });
  });

  it('accepts only configured, verified Workspace domains as authoritative', async () => {
    const trusted = verifierFor(
      claims({
        email: 'person@greenmince.example',
        hd: 'greenmince.example',
      }),
    );
    await expect(trusted.verify('signed', undefined, configuration)).resolves.toMatchObject({
      authoritativeEmail: true,
    });
    const untrusted = verifierFor(
      claims({
        email: 'person@other.example',
        hd: 'other.example',
      }),
    );
    await expect(untrusted.verify('signed', undefined, configuration)).resolves.toMatchObject({
      authoritativeEmail: false,
    });
  });

  it.each([
    ['issuer', { iss: 'https://attacker.invalid' }],
    ['audience', { aud: 'other-client' }],
    ['expiry', { exp: 1_799_999_999 }],
    ['nonce', { nonce: 'short' }],
    ['subject', { sub: '' }],
    ['unverified email', { email_verified: false }],
    ['missing email', { email: undefined }],
    ['missing name', { name: undefined }],
  ])('rejects invalid %s claims', async (_label, overrides) => {
    const { verify } = verifierFor(claims(overrides));
    await expect(verify('signed', undefined, configuration)).rejects.toThrow(
      'Google identity could not be verified.',
    );
  });

  it('rejects disabled configuration and oversized token inputs before provider verification', async () => {
    const { verify, client } = verifierFor(claims());
    await expect(verify('x'.repeat(8193), undefined, configuration)).rejects.toThrow();
    await expect(
      verify('signed', undefined, { ...configuration, enabled: false }),
    ).rejects.toThrow();
    expect(client.verifyIdToken).not.toHaveBeenCalled();
  });
});
