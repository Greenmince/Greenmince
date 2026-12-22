import { describe, expect, it } from 'vitest';
import { parseApiBaseUrl, parseGoogleClientId } from '../../../src/config/env.js';

describe('public API URL configuration', () => {
  it('accepts loopback HTTP for local development and HTTPS for deployment', () => {
    expect(parseApiBaseUrl('http://localhost:5000/')).toBe('http://localhost:5000');
    expect(parseApiBaseUrl('https://api.example.test')).toBe('https://api.example.test');
  });

  it.each(['http://greenmince.com', 'https://user:password@example.test', 'not-a-url', ''])(
    'rejects unsafe value %s',
    (value) => {
      expect(() => parseApiBaseUrl(value)).toThrow();
    },
  );
});

describe('public Google client ID configuration', () => {
  it('accepts public web client IDs and treats missing or invalid values as disabled', () => {
    expect(parseGoogleClientId('123-web.apps.googleusercontent.com')).toBe(
      '123-web.apps.googleusercontent.com',
    );
    expect(parseGoogleClientId('')).toBeUndefined();
    expect(parseGoogleClientId('private-or-invalid')).toBeUndefined();
  });
});
