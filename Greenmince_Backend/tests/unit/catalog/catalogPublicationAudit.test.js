import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import AuditLog from '../../../src/models/AuditLog.js';

describe('product publication audit event', () => {
  it('accepts the event written by the transactional publication service', async () => {
    const occurredAt = new Date();
    const audit = new AuditLog({
      actorId: new mongoose.Types.ObjectId(),
      eventName: 'catalog.product.published',
      targetType: 'product',
      targetId: 'published-test-product',
      result: 'success',
      occurredAt,
      purgeAt: new Date(occurredAt.getTime() + 365 * 24 * 60 * 60 * 1000),
      metadata: { context: 'admin', changedFields: ['name', 'variants'] },
    });

    await expect(audit.validate()).resolves.toBeUndefined();
  });
});
