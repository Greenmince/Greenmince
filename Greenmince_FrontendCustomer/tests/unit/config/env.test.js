import { describe, expect, it } from 'vitest';
import { parseApiBaseUrl } from '../../../src/config/env.js';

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
