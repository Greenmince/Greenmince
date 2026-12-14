import { z } from 'zod';
import {
  indianPinCodeSchema,
  indianStateSchema,
  latitudeSchema,
  longitudeSchema,
} from '../addresses/customerAddresses.validation.js';

const trimmed = (maximum) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1).max(maximum));
const optionalTrimmed = (maximum) =>
  z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().max(maximum))
    .optional();
const boundedInteger = (minimum, maximum) =>
  z.number().finite().int().safe().min(minimum).max(maximum);

export const deliveryHubAddressSchema = z
  .object({
    houseBuilding: trimmed(150),
    street: optionalTrimmed(150),
    area: trimmed(100),
    landmark: optionalTrimmed(150),
    city: trimmed(100),
    pinCode: indianPinCodeSchema,
    state: indianStateSchema,
  })
  .strict();

export const deliveryPricingSlabSchema = z
  .object({
    upToDistanceMeters: boundedInteger(1, 100_000),
    feePaise: boundedInteger(0, 10_000_000),
  })
  .strict();

export const deliveryConfigurationSchema = z
  .object({
    hubName: trimmed(100),
    hubAddress: deliveryHubAddressSchema,
    latitude: latitudeSchema,
    longitude: longitudeSchema,
    deliveryEnabled: z.boolean(),
    supportedPinCodes: z.array(indianPinCodeSchema).max(500),
    maximumDeliveryDistanceMeters: boundedInteger(1, 100_000),
    pricingSlabs: z.array(deliveryPricingSlabSchema).min(1).max(50),
  })
  .strict()
  .superRefine((configuration, context) => {
    if (configuration.deliveryEnabled && configuration.supportedPinCodes.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['supportedPinCodes'],
        message: 'Enabled delivery requires at least one supported PIN code.',
      });
    }

    if (new Set(configuration.supportedPinCodes).size !== configuration.supportedPinCodes.length) {
      context.addIssue({
        code: 'custom',
        path: ['supportedPinCodes'],
        message: 'Supported PIN codes must be unique.',
      });
    }

    let previousBoundary = 0;
    configuration.pricingSlabs.forEach((slab, index) => {
      if (slab.upToDistanceMeters <= previousBoundary) {
        context.addIssue({
          code: 'custom',
          path: ['pricingSlabs', index, 'upToDistanceMeters'],
          message: 'Pricing slab boundaries must be strictly increasing.',
        });
      }
      if (slab.upToDistanceMeters > configuration.maximumDeliveryDistanceMeters) {
        context.addIssue({
          code: 'custom',
          path: ['pricingSlabs', index, 'upToDistanceMeters'],
          message: 'Pricing slab boundaries cannot exceed the maximum delivery distance.',
        });
      }
      previousBoundary = slab.upToDistanceMeters;
    });

    if (
      configuration.pricingSlabs.at(-1)?.upToDistanceMeters !==
      configuration.maximumDeliveryDistanceMeters
    ) {
      context.addIssue({
        code: 'custom',
        path: ['pricingSlabs'],
        message: 'The final pricing slab must end at the maximum delivery distance.',
      });
    }
  });

export const deliveryPreviewSchema = z
  .object({
    proposedConfiguration: deliveryConfigurationSchema,
    hypothetical: z
      .object({
        pinCode: indianPinCodeSchema,
        distanceMeters: boundedInteger(0, Number.MAX_SAFE_INTEGER),
      })
      .strict(),
  })
  .strict();

export const emptyDeliveryRequestSchema = z.object({}).strict();
