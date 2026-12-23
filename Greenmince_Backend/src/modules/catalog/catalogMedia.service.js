import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import CatalogMedia from '../../models/CatalogMedia.js';
import Category from '../../models/Category.js';
import Product from '../../models/Product.js';
import AuditLog from '../../models/AuditLog.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import { AppError } from '../../utils/AppError.js';
import { createLocalMediaStorage } from '../../services/media/localMediaStorage.service.js';

const badImage = () =>
  new AppError('Choose a valid JPEG, PNG, or WebP image.', 400, 'INVALID_IMAGE_CONTENT');
const notFound = () =>
  new AppError('Media or catalog resource not found.', 404, 'RESOURCE_NOT_FOUND');
const conflict = () =>
  new AppError('Catalog resource changed; reload and retry.', 409, 'CATALOG_CONFLICT');
const safeAssetId = (value) => /^gm_[0-9a-f-]{36}$/iu.test(value);
const safeFilenamePart = (value) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '')
    .slice(0, 80) || 'catalog-item';

function toImage(asset) {
  return {
    assetId: asset.assetId,
    altText: asset.altText ?? '',
    width: asset.width,
    height: asset.height,
    format: 'webp',
    url: `/api/v1/catalog/media/${asset.assetId}`,
  };
}

function auditEvent(resourceType, event) {
  return `catalog.${resourceType}.${event}`;
}

export function createCatalogMediaService({ configuration, storage, isPubliclyVisible } = {}) {
  const mediaRoot =
    configuration?.MEDIA_STORAGE_ROOT ??
    fileURLToPath(new URL('../../../../Greenmince_Media/', import.meta.url));
  const mediaStorage = storage ?? createLocalMediaStorage(mediaRoot);
  const maxBytes = configuration?.MEDIA_MAX_UPLOAD_BYTES ?? 5 * 1024 * 1024;

  async function loadOwned(assetId, administratorId, session) {
    const asset = await CatalogMedia.findOne({ assetId, uploaderId: administratorId }).session(
      session,
    );
    if (!asset) throw notFound();
    return asset;
  }

  async function cleanupExpiredStaged(limit = 25, now = new Date()) {
    const candidates = await CatalogMedia.find({ status: 'staged', expiresAt: { $lte: now } })
      .sort({ expiresAt: 1 })
      .limit(limit);
    for (const candidate of candidates) {
      const asset = await CatalogMedia.findOneAndUpdate(
        { _id: candidate._id, status: 'staged', expiresAt: { $lte: now } },
        { $set: { status: 'deleting' } },
        { new: true },
      );
      if (!asset) continue;
      const referenced = await Promise.all([
        Category.exists({ 'image.assetId': asset.assetId }),
        Product.exists({ 'images.assetId': asset.assetId }),
      ]);
      if (referenced.some(Boolean)) {
        await CatalogMedia.updateOne(
          { _id: asset._id, status: 'deleting' },
          { $set: { status: 'staged' } },
        );
        continue;
      }
      try {
        await mediaStorage.remove(asset.storageKey);
        await CatalogMedia.deleteOne({ _id: asset._id, status: 'deleting' });
      } catch (error) {
        await CatalogMedia.updateOne(
          { _id: asset._id, status: 'deleting' },
          { $set: { status: 'staged' } },
        );
        throw error;
      }
    }
    return candidates.length;
  }

  return {
    async stageUpload({ file, administratorId, now = new Date() }) {
      if (!file?.buffer || !file.size) {
        throw new AppError('Choose one image file to upload.', 400, 'IMAGE_REQUIRED');
      }
      if (file.size > maxBytes) {
        throw new AppError(
          `Image exceeds the ${Math.ceil(maxBytes / (1024 * 1024))} MiB upload limit.`,
          413,
          'IMAGE_TOO_LARGE',
        );
      }
      let metadata;
      let output;
      try {
        const input = sharp(file.buffer, { failOn: 'error', limitInputPixels: 40_000_000 });
        metadata = await input.metadata();
        if (
          !['jpeg', 'png', 'webp'].includes(metadata.format) ||
          !metadata.width ||
          !metadata.height
        ) {
          throw badImage();
        }
        const expectedMime = {
          jpeg: 'image/jpeg',
          png: 'image/png',
          webp: 'image/webp',
        }[metadata.format];
        const extension = extname(file.originalname ?? '').toLowerCase();
        const validExtensions =
          metadata.format === 'jpeg' ? ['.jpg', '.jpeg'] : [`.${metadata.format}`];
        if (file.mimetype !== expectedMime || !validExtensions.includes(extension))
          throw badImage();
        if ((metadata.pages ?? 1) !== 1 || metadata.width > 12000 || metadata.height > 12000) {
          throw new AppError(
            'Image dimensions or animation are not supported.',
            400,
            'IMAGE_DIMENSIONS_UNSUPPORTED',
          );
        }
        const result = await sharp(file.buffer, { failOn: 'error', limitInputPixels: 40_000_000 })
          .rotate()
          .webp({ quality: 82, effort: 4 })
          .toBuffer({ resolveWithObject: true });
        output = result.data;
        metadata.width = result.info.width;
        metadata.height = result.info.height;
        if (output.byteLength > maxBytes) {
          throw new AppError(
            `Optimized image exceeds the ${Math.ceil(maxBytes / (1024 * 1024))} MiB upload limit.`,
            413,
            'IMAGE_TOO_LARGE',
          );
        }
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw badImage();
      }
      await cleanupExpiredStaged();
      const assetId = `gm_${randomUUID()}`;
      const storageKey = `temporary/${assetId}.webp`;
      await mediaStorage.write(storageKey, output);
      try {
        const [asset] = await CatalogMedia.create([
          {
            assetId,
            provider: 'local',
            storageKey,
            contentType: 'image/webp',
            sizeBytes: output.byteLength,
            width: metadata.width,
            height: metadata.height,
            uploaderId: administratorId,
            status: 'staged',
            expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000),
          },
        ]);
        return { ...toImage(asset), previewUrl: `/api/v1/admin/catalog/media/${assetId}` };
      } catch (error) {
        await mediaStorage.remove(storageKey);
        throw error;
      }
    },

    async getAdministratorMedia(assetId, administratorId) {
      if (!safeAssetId(assetId)) throw notFound();
      const asset = await CatalogMedia.findOne({
        assetId,
        $or: [{ uploaderId: administratorId }, { status: 'attached' }],
      });
      if (!asset) throw notFound();
      return { contentType: asset.contentType, bytes: await mediaStorage.read(asset.storageKey) };
    },

    async discardStaged({ assetId, administratorId }) {
      if (!safeAssetId(assetId)) throw notFound();
      const asset = await CatalogMedia.findOneAndUpdate(
        { assetId, uploaderId: administratorId, status: 'staged' },
        { $set: { status: 'deleting' } },
        { new: true },
      );
      if (!asset) throw notFound();
      const referenced = await Promise.all([
        Category.exists({ 'image.assetId': assetId }),
        Product.exists({ 'images.assetId': assetId }),
      ]);
      if (referenced.some(Boolean)) {
        await CatalogMedia.updateOne(
          { _id: asset._id, status: 'deleting' },
          { $set: { status: 'staged' } },
        );
        throw new AppError(
          'This image is still attached to a catalog item.',
          409,
          'MEDIA_ATTACHMENT_CONFLICT',
        );
      }
      try {
        await mediaStorage.remove(asset.storageKey);
        await CatalogMedia.deleteOne({ _id: asset._id, status: 'deleting' });
      } catch (error) {
        await CatalogMedia.updateOne(
          { _id: asset._id, status: 'deleting' },
          { $set: { status: 'staged' } },
        );
        throw error;
      }
    },

    async attach({
      assetId,
      resourceType,
      resourceId,
      expectedVersion,
      altText = '',
      request,
      administratorId,
    }) {
      if (!safeAssetId(assetId) || !mongoose.isValidObjectId(resourceId)) throw notFound();
      const asset = await loadOwned(assetId, administratorId);
      const alreadyAttached =
        asset.status === 'attached' &&
        String(asset.resourceId) === resourceId &&
        asset.resourceType === resourceType;
      if (asset.status !== 'staged' && !alreadyAttached) {
        throw new AppError(
          'This upload is no longer available to attach.',
          409,
          'MEDIA_ATTACHMENT_CONFLICT',
        );
      }
      const Model =
        resourceType === 'category' ? Category : resourceType === 'product' ? Product : null;
      if (!Model) throw new AppError('Choose a supported catalog item.', 400, 'VALIDATION_ERROR');
      const doc = await Model.findOne({ _id: resourceId, archivedAt: null });
      if (!doc) throw notFound();
      if (doc.__v !== expectedVersion) throw conflict();
      const folder =
        resourceType === 'category'
          ? `catalog/categories/${safeFilenamePart(doc.slug)}--${doc._id}`
          : `catalog/products/${safeFilenamePart(doc.slug)}--${doc._id}`;
      const finalKey = `${folder}/${asset.assetId}.webp`;
      if (!alreadyAttached) await mediaStorage.copy(asset.storageKey, finalKey);
      const image = {
        ...toImage(asset),
        altText: typeof altText === 'string' ? altText.trim() : '',
      };
      const savedImage = {
        assetId: image.assetId,
        altText: image.altText,
        width: image.width,
        height: image.height,
        format: image.format,
      };
      try {
        const result = await withCatalogTransaction(async (session) => {
          const currentAsset = await loadOwned(assetId, administratorId, session);
          const currentAssetAlreadyAttached =
            currentAsset.status === 'attached' &&
            currentAsset.resourceType === resourceType &&
            String(currentAsset.resourceId) === resourceId;
          if (currentAsset.status !== 'staged' && !currentAssetAlreadyAttached) {
            throw new AppError(
              'This upload is no longer available to attach.',
              409,
              'MEDIA_ATTACHMENT_CONFLICT',
            );
          }
          const current = await Model.findOne({ _id: resourceId, archivedAt: null }).session(
            session,
          );
          if (!current || current.__v !== expectedVersion) throw conflict();
          const previousIds =
            resourceType === 'category'
              ? [current.image?.assetId].filter(Boolean)
              : (current.images ?? [])
                  .slice(0, 1)
                  .map((entry) => entry.assetId)
                  .filter(Boolean);
          if (resourceType === 'category') current.image = savedImage;
          else current.images = [savedImage, ...(current.images ?? []).slice(1)];
          current.updatedBy = administratorId;
          await current.save({ session });
          const oldAssets = await CatalogMedia.find({
            assetId: { $in: previousIds, $ne: assetId },
            status: 'attached',
          }).session(session);
          for (const previous of oldAssets) {
            previous.status = 'staged';
            previous.resourceType = null;
            previous.resourceId = null;
            previous.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
            await previous.save({ session });
          }
          currentAsset.status = 'attached';
          currentAsset.resourceType = resourceType;
          currentAsset.resourceId = current._id;
          currentAsset.storageKey = finalKey;
          currentAsset.expiresAt = null;
          await currentAsset.save({ session });
          await AuditLog.create(
            [
              {
                actorId: administratorId,
                eventName: auditEvent(resourceType, 'updated'),
                targetType: resourceType,
                targetId: String(current._id),
                result: 'success',
                requestId: request.id,
                occurredAt: new Date(),
                purgeAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
                metadata: {
                  context: 'admin',
                  changedFields: [resourceType === 'category' ? 'image' : 'images'],
                },
              },
            ],
            { session },
          );
          return { resourceId: String(current._id), version: current.__v, image };
        });
        if (!alreadyAttached) await mediaStorage.remove(asset.storageKey);
        return result;
      } catch (error) {
        if (!alreadyAttached) {
          try {
            const committedAsset = await CatalogMedia.findOne({
              assetId,
              status: 'attached',
              resourceType,
              resourceId,
            }).select('_id');
            if (!committedAsset) await mediaStorage.remove(finalKey);
          } catch {
            // Keep the final file when commit outcome cannot be read; deleting it
            // here could break a transaction that committed but lost its response.
          }
        }
        throw error;
      }
    },

    async detach({ assetId, resourceType, resourceId, expectedVersion, request, administratorId }) {
      if (!safeAssetId(assetId) || !mongoose.isValidObjectId(resourceId)) throw notFound();
      const Model =
        resourceType === 'category' ? Category : resourceType === 'product' ? Product : null;
      if (!Model) throw new AppError('Choose a supported catalog item.', 400, 'VALIDATION_ERROR');
      return withCatalogTransaction(async (session) => {
        const current = await Model.findOne({ _id: resourceId, archivedAt: null }).session(session);
        const asset = await loadOwned(assetId, administratorId, session);
        if (
          !current ||
          current.__v !== expectedVersion ||
          asset.status !== 'attached' ||
          String(asset.resourceId) !== resourceId ||
          asset.resourceType !== resourceType
        )
          throw conflict();
        if (resourceType === 'category') {
          if (current.image?.assetId !== assetId) throw notFound();
          current.image = undefined;
        } else {
          const nextImages = (current.images ?? []).filter((entry) => entry.assetId !== assetId);
          if (nextImages.length === (current.images ?? []).length) throw notFound();
          current.images = nextImages;
        }
        current.updatedBy = administratorId;
        await current.save({ session });
        asset.status = 'staged';
        asset.resourceType = null;
        asset.resourceId = null;
        asset.expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
        await asset.save({ session });
        await AuditLog.create(
          [
            {
              actorId: administratorId,
              eventName: auditEvent(resourceType, 'updated'),
              targetType: resourceType,
              targetId: String(current._id),
              result: 'success',
              requestId: request.id,
              occurredAt: new Date(),
              purgeAt: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
              metadata: {
                context: 'admin',
                changedFields: [resourceType === 'category' ? 'image' : 'images'],
              },
            },
          ],
          { session },
        );
        return { resourceId: String(current._id), version: current.__v };
      });
    },

    async getPublicMedia(assetId) {
      if (!safeAssetId(assetId)) throw notFound();
      const asset = await CatalogMedia.findOne({ assetId, status: 'attached' });
      if (
        !asset ||
        !isPubliclyVisible ||
        !(await isPubliclyVisible(asset.resourceType, String(asset.resourceId), assetId))
      )
        throw notFound();
      return { contentType: asset.contentType, bytes: await mediaStorage.read(asset.storageKey) };
    },
  };
}
