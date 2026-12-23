import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const models = vi.hoisted(() => ({
  media: {
    create: vi.fn(),
    find: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteOne: vi.fn(),
    updateOne: vi.fn(),
  },
  category: { exists: vi.fn() },
  product: { exists: vi.fn() },
  audit: { create: vi.fn() },
}));
vi.mock('../../../src/models/CatalogMedia.js', () => ({ default: models.media }));
vi.mock('../../../src/models/Category.js', () => ({ default: models.category }));
vi.mock('../../../src/models/Product.js', () => ({ default: models.product }));
vi.mock('../../../src/models/AuditLog.js', () => ({ default: models.audit }));
vi.mock('../../../src/utils/catalog/catalogTransactions.js', () => ({
  withCatalogTransaction: vi.fn((work) => work({})),
}));

import { createCatalogMediaService } from '../../../src/modules/catalog/catalogMedia.service.js';
import { createLocalMediaStorage } from '../../../src/services/media/localMediaStorage.service.js';

let root;
let storage;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'greenmince-media-test-'));
  storage = createLocalMediaStorage(root);
  vi.clearAllMocks();
  models.media.find.mockReturnValue({ sort: () => ({ limit: async () => [] }) });
  models.media.create.mockImplementation(async ([input]) => [{ ...input }]);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function png() {
  return sharp({
    create: { width: 24, height: 18, channels: 3, background: { r: 36, g: 75, b: 50 } },
  })
    .png()
    .toBuffer();
}

describe('local catalog media upload', () => {
  it('decodes a real image, strips source metadata through re-encoding, and stores a staged WebP', async () => {
    const service = createCatalogMediaService({
      configuration: { MEDIA_STORAGE_ROOT: root, MEDIA_MAX_UPLOAD_BYTES: 5 * 1024 * 1024 },
      storage,
    });
    const buffer = await png();
    const result = await service.stageUpload({
      file: { buffer, size: buffer.length, mimetype: 'image/png', originalname: 'carrot.png' },
      administratorId: '64a000000000000000000001',
    });
    expect(result).toMatchObject({ width: 24, height: 18, format: 'webp' });
    expect(result.assetId).toMatch(/^gm_[0-9a-f-]{36}$/iu);
    expect(models.media.create).toHaveBeenCalledWith([
      expect.objectContaining({
        assetId: result.assetId,
        status: 'staged',
        contentType: 'image/webp',
        storageKey: `temporary/${result.assetId}.webp`,
      }),
    ]);
    const stored = await readFile(join(root, 'temporary', `${result.assetId}.webp`));
    expect((await sharp(stored).metadata()).format).toBe('webp');
  });

  it.each([
    ['jpeg', 'image/jpeg', 'sample.jpg'],
    ['png', 'image/png', 'sample.png'],
    ['webp', 'image/webp', 'sample.webp'],
  ])('accepts valid %s input and emits a metadata-free WebP', async (format, mimetype, name) => {
    const service = createCatalogMediaService({
      configuration: { MEDIA_STORAGE_ROOT: root, MEDIA_MAX_UPLOAD_BYTES: 5 * 1024 * 1024 },
      storage,
    });
    const buffer = await sharp({
      create: { width: 31, height: 19, channels: 3, background: { r: 36, g: 75, b: 50 } },
    })
      .toFormat(format)
      .toBuffer();

    const result = await service.stageUpload({
      file: { buffer, size: buffer.length, mimetype, originalname: name },
      administratorId: '64a000000000000000000001',
    });
    const stored = await readFile(join(root, 'temporary', `${result.assetId}.webp`));
    const metadata = await sharp(stored).metadata();

    expect(result).toMatchObject({ width: 31, height: 19, format: 'webp' });
    expect(metadata.format).toBe('webp');
    expect(metadata.exif).toBeUndefined();
    expect(metadata.icc).toBeUndefined();
  });

  it('applies EXIF orientation before storing the normalized image', async () => {
    const service = createCatalogMediaService({
      configuration: { MEDIA_STORAGE_ROOT: root, MEDIA_MAX_UPLOAD_BYTES: 5 * 1024 * 1024 },
      storage,
    });
    const buffer = await sharp({
      create: { width: 31, height: 19, channels: 3, background: { r: 36, g: 75, b: 50 } },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();

    const result = await service.stageUpload({
      file: { buffer, size: buffer.length, mimetype: 'image/jpeg', originalname: 'oriented.jpg' },
      administratorId: '64a000000000000000000001',
    });

    expect(result).toMatchObject({ width: 19, height: 31, format: 'webp' });
  });

  it('rejects disguised non-image content and oversized files', async () => {
    const service = createCatalogMediaService({
      configuration: { MEDIA_STORAGE_ROOT: root, MEDIA_MAX_UPLOAD_BYTES: 5 * 1024 * 1024 },
      storage,
    });
    await expect(
      service.stageUpload({
        file: {
          buffer: Buffer.from('MZ executable bytes'),
          size: 18,
          mimetype: 'image/png',
          originalname: 'disguised.png',
        },
        administratorId: '64a000000000000000000001',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_IMAGE_CONTENT', statusCode: 400 });
    await expect(
      service.stageUpload({
        file: { buffer: Buffer.alloc(1), size: 5 * 1024 * 1024 + 1, mimetype: 'image/png' },
        administratorId: '64a000000000000000000001',
      }),
    ).rejects.toMatchObject({ code: 'IMAGE_TOO_LARGE', statusCode: 413 });
    expect(models.media.create).not.toHaveBeenCalled();
  });

  it('requires the declared MIME type and filename extension to match decoded bytes', async () => {
    const service = createCatalogMediaService({
      configuration: { MEDIA_STORAGE_ROOT: root, MEDIA_MAX_UPLOAD_BYTES: 5 * 1024 * 1024 },
      storage,
    });
    const buffer = await png();
    await expect(
      service.stageUpload({
        file: { buffer, size: buffer.length, mimetype: 'image/jpeg', originalname: 'image.jpg' },
        administratorId: '64a000000000000000000001',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_IMAGE_CONTENT', statusCode: 400 });
    await expect(
      service.stageUpload({
        file: { buffer, size: buffer.length, mimetype: 'image/png', originalname: 'image.jpg' },
        administratorId: '64a000000000000000000001',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_IMAGE_CONTENT', statusCode: 400 });
  });

  it('rejects path traversal in storage keys and does not access outside the configured root', async () => {
    await expect(storage.read('../outside.webp')).rejects.toMatchObject({
      code: 'MEDIA_STORAGE_FAILURE',
    });
    await expect(storage.read('..\\outside.webp')).rejects.toMatchObject({
      code: 'MEDIA_STORAGE_FAILURE',
    });
  });

  it('does not overwrite an existing storage object when an opaque ID collides', async () => {
    await storage.write('temporary/fixed.webp', Buffer.from('original'));
    await expect(
      storage.copy('temporary/fixed.webp', 'catalog/products/x--id/fixed.webp'),
    ).resolves.toBeUndefined();
    await expect(
      storage.copy('temporary/fixed.webp', 'catalog/products/x--id/fixed.webp'),
    ).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(
      readFile(join(root, 'catalog', 'products', 'x--id', 'fixed.webp'), 'utf8'),
    ).resolves.toBe('original');
  });
});
