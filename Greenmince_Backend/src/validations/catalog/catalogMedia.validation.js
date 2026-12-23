import { z } from 'zod';

const assetId = z.string().regex(/^gm_[0-9a-f-]{36}$/iu);
const resource = z.enum(['category', 'product']);
const resourceId = z.string().regex(/^[a-f\d]{24}$/iu);

export const catalogMediaPathSchema = z.object({ assetId }).strict();
export const catalogMediaAttachmentSchema = z
  .object({
    resourceType: resource,
    resourceId,
    altText: z.string().trim().max(240).optional(),
  })
  .strict();
export const catalogMediaRemovalSchema = z.object({ resourceType: resource, resourceId }).strict();
