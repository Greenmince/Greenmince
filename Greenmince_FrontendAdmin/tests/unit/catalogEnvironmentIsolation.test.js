import { describe, expect, it } from 'vitest';
import { apiBaseUrl } from '../../src/config/env.js';

describe('catalog verification configuration isolation', () => {
  it('uses the explicit synthetic API origin and disables dotenv loading', () => {
    expect(process.env.GREENMINCE_DISABLE_DOTENV).toBe('true');
    expect(apiBaseUrl).toBe('http://localhost:5000');
  });
});
