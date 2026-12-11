import { describe, expect, it } from 'vitest';
import {
  validateTestDatabaseTopology,
  validateTestDatabaseUri,
} from '../../fixtures/auth/testDatabase.js';

describe('isolated auth database guard', () => {
  it('accepts only explicit local allowlisted test database URIs', () => {
    expect(
      validateTestDatabaseUri({
        nodeEnv: 'test',
        uri: 'mongodb://127.0.0.1:27017/greenmince_auth_test?replicaSet=greenmince-test',
      }),
    ).toContain('greenmince_auth_test');
  });
  it.each([
    ['mongodb+srv://host/greenmince_auth_test'],
    ['mongodb://atlas.example.com/greenmince_auth_test'],
    ['mongodb://127.0.0.1:27017/greenmince'],
    [undefined],
  ])('rejects unsafe target %s', (uri) =>
    expect(() => validateTestDatabaseUri({ nodeEnv: 'test', uri })).toThrow(),
  );
  it('requires test environment', () =>
    expect(() =>
      validateTestDatabaseUri({
        nodeEnv: 'development',
        uri: 'mongodb://127.0.0.1:27017/greenmince_auth_test',
      }),
    ).toThrow());
  it('requires the connected one-member replica-set primary to match the explicit loopback URI', () => {
    const uri = 'mongodb://127.0.0.1:27018/greenmince_auth_test?replicaSet=greenmince-test';
    expect(
      validateTestDatabaseTopology(
        {
          setName: 'greenmince-test',
          isWritablePrimary: true,
          me: '127.0.0.1:27018',
          hosts: ['127.0.0.1:27018'],
        },
        uri,
      ),
    ).toBe(true);
    expect(() =>
      validateTestDatabaseTopology(
        {
          setName: 'other-replica-set',
          isWritablePrimary: true,
          me: '127.0.0.1:27018',
          hosts: ['127.0.0.1:27018'],
        },
        uri,
      ),
    ).toThrow(/dedicated one-member/);
  });
  it.each([
    'mongodb://user:password@127.0.0.1:27018/greenmince_auth_test?replicaSet=greenmince-test',
    'mongodb://localhost:27018/greenmince_auth_test?replicaSet=greenmince-test',
    'mongodb://127.0.0.1:27018/greenmince_auth_test?replicaSet=greenmince-test&directConnection=true',
    'mongodb://127.0.0.1:27018/greenmince_auth_test?replicaSet=greenmince-test&replicaSet=other',
  ])('rejects URI options outside the approved local test target: %s', (uri) =>
    expect(() => validateTestDatabaseUri({ nodeEnv: 'test', uri })).toThrow(),
  );
});
