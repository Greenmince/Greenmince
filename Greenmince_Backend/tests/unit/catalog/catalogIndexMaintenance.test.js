import { describe, expect, it, vi } from 'vitest';
import {
  createCatalogIndexMaintenance,
  getDeclaredCatalogIndexes,
  parseCatalogIndexArguments,
} from '../../../src/modules/catalog/catalogIndexMaintenance.js';

function setup({ current = [], duplicates = [], namespaceMissing = false } = {}) {
  let existing = [...current];
  let missing = namespaceMissing;
  const createIndexes = vi.fn(async () => {
    existing = [
      {
        name: 'receipt_identity',
        key: { administratorId: 1, operation: 1, keyDigest: 1 },
        unique: true,
      },
      { name: 'expiresAt_1', key: { expiresAt: 1 }, expireAfterSeconds: 0 },
    ];
    missing = false;
  });
  const model = {
    modelName: 'CatalogRequestReceipt',
    collection: { name: 'catalog_request_receipts' },
    schema: {
      indexes: () => [
        [
          { administratorId: 1, operation: 1, keyDigest: 1 },
          { unique: true, name: 'receipt_identity' },
        ],
        [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
      ],
    },
    createIndexes,
  };
  const collection = {
    listIndexes: () => ({
      toArray: async () => {
        if (missing) throw Object.assign(new Error('missing'), { code: 26 });
        return existing;
      },
    }),
    aggregate: () => ({ toArray: async () => duplicates }),
  };
  return {
    model,
    createIndexes,
    maintenance: createCatalogIndexMaintenance({
      models: [model],
      database: { collection: () => collection },
    }),
  };
}

describe('catalog index maintenance', () => {
  it('selects only the source-declared media and receipt indexes', () => {
    const declarations = getDeclaredCatalogIndexes();
    expect(declarations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'assetId_1', unique: true, key: { assetId: 1 } }),
        expect.objectContaining({
          name: 'resourceType_1_resourceId_1_status_1',
          key: { resourceType: 1, resourceId: 1, status: 1 },
        }),
      ]),
    );
    expect(declarations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'catalog_request_receipt_identity', unique: true }),
        expect.objectContaining({ name: 'expiresAt_1', expireAfterSeconds: 0 }),
      ]),
    );
    expect(declarations).toHaveLength(4);
  });

  it('requires an explicit database and create authorization', () => {
    expect(parseCatalogIndexArguments(['--inspect', '--database=greenmince_dev'])).toEqual({
      database: 'greenmince_dev',
      create: false,
    });
    expect(() => parseCatalogIndexArguments(['--create', '--database=greenmince_dev'])).toThrow(
      /explicit --confirm-create/u,
    );
    expect(() =>
      parseCatalogIndexArguments(['--inspect', '--create', '--database=greenmince_dev']),
    ).toThrow(/exactly one/u);
    expect(() =>
      parseCatalogIndexArguments(['--create', '--confirm-create', '--database=bad/name']),
    ).toThrow(/exactly one/u);
  });

  it('reports missing declared indexes without creating them', async () => {
    const { maintenance, createIndexes } = setup({ namespaceMissing: true });
    const report = await maintenance.inspect();
    expect(report[0].missing.map(({ name }) => name)).toEqual(['receipt_identity', 'expiresAt_1']);
    expect(createIndexes).not.toHaveBeenCalled();
  });

  it('creates and verifies declared indexes after duplicate preflight', async () => {
    const { maintenance, createIndexes } = setup({ namespaceMissing: true });
    const report = await maintenance.create();
    expect(createIndexes).toHaveBeenCalledOnce();
    expect(report[0].missing).toEqual([]);
  });

  it('stops before creation when duplicate receipt identities exist', async () => {
    const { maintenance, createIndexes } = setup({
      namespaceMissing: true,
      duplicates: [{ _id: 'redacted' }],
    });
    await expect(maintenance.create()).rejects.toMatchObject({ code: 'CATALOG_INDEX_DUPLICATES' });
    expect(createIndexes).not.toHaveBeenCalled();
  });

  it('accepts compatible existing index definitions without creating them', async () => {
    const { maintenance, createIndexes } = setup({
      current: [
        {
          name: 'receipt_identity',
          key: { administratorId: 1, operation: 1, keyDigest: 1 },
          unique: true,
        },
        { name: 'expiresAt_1', key: { expiresAt: 1 }, expireAfterSeconds: 0 },
      ],
    });
    const report = await maintenance.inspect();
    expect(report[0].missing).toEqual([]);
    expect(report[0].incompatible).toEqual([]);
    expect(createIndexes).not.toHaveBeenCalled();
  });

  it('stops before creation for an incompatible same-name index', async () => {
    const { maintenance, createIndexes } = setup({
      current: [{ name: 'receipt_identity', key: { wrong: 1 }, unique: true }],
    });
    await expect(maintenance.create()).rejects.toMatchObject({ code: 'CATALOG_INDEX_CONFLICT' });
    expect(createIndexes).not.toHaveBeenCalled();
  });
});
