import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import User from '../../../src/models/User.js';
import {
  clearTestDatabase,
  connectTestDatabase,
  disconnectTestDatabase,
  assertRequiredAuthDatabase,
} from '../../fixtures/auth/testDatabase.js';

assertRequiredAuthDatabase();
const suite = process.env.AUTH_TEST_MONGODB_URI ? describe : describe.skip;

suite('auth state version serialization fence', () => {
  let user;
  beforeAll(async () => {
    await connectTestDatabase();
    await clearTestDatabase();
    const passwordHash = await bcrypt.hash('a sufficiently long synthetic password', 4);
    user = await User.create({
      name: 'Fence User',
      email: 'fence@example.in',
      emailNormalized: 'fence@example.in',
      emailVerifiedAt: new Date(),
      role: 'customer',
      status: 'active',
      credentialVersion: 0,
      authStateVersion: 7,
      authMethods: { password: { hash: passwordHash } },
    });
  });
  afterAll(async () => {
    if (mongoose.connection.readyState === 1) await clearTestDatabase();
    await disconnectTestDatabase();
  });

  it('serializes competing session-creation/security-change fence writes to one winner', async () => {
    const contenders = await Promise.all(
      [0, 1].map(() =>
        User.findOneAndUpdate(
          { _id: user._id, status: 'active', credentialVersion: 0, authStateVersion: 7 },
          { $inc: { authStateVersion: 1 } },
          { returnDocument: 'after' },
        ),
      ),
    );
    expect(contenders.filter(Boolean)).toHaveLength(1);
    expect((await User.findById(user._id)).authStateVersion).toBe(8);
  });
});
