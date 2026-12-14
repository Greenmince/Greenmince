import { describe, expect, it, vi } from 'vitest';
import {
  createDeliveryService,
  createUnavailableDistanceProvider,
} from '../../../src/modules/delivery/delivery.service.js';
import {
  deliveryConfigurationSchema,
  deliveryPreviewSchema,
} from '../../../src/validations/delivery/delivery.validation.js';

const hub = {
  hubName: 'Central Kitchen',
  hubAddress: {
    houseBuilding: 'Kitchen 1',
    area: 'Kowdiar',
    city: 'Thiruvananthapuram',
    pinCode: '695003',
    state: 'Kerala',
  },
  latitude: 8.5241,
  longitude: 76.9366,
  deliveryEnabled: true,
  supportedPinCodes: ['695004'],
  maximumDeliveryDistanceMeters: 10_000,
  pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 0 }],
};

function config(overrides = {}) {
  return deliveryConfigurationSchema.parse({ ...hub, ...overrides });
}

function preview(policy, distanceMeters, pinCode = '695004') {
  const input = deliveryPreviewSchema.parse({
    proposedConfiguration: policy,
    hypothetical: { pinCode, distanceMeters },
  });
  return createDeliveryService().preview(input);
}

describe('delivery configuration validation', () => {
  it('accepts free, fixed-charge, and multiple strictly ordered slab policies', () => {
    expect(
      config({ pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 0 }] }).pricingSlabs,
    ).toHaveLength(1);
    expect(
      config({ pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 1_500 }] }).pricingSlabs[0]
        .feePaise,
    ).toBe(1_500);
    expect(
      config({
        maximumDeliveryDistanceMeters: 10_000,
        pricingSlabs: [
          { upToDistanceMeters: 5_000, feePaise: 0 },
          { upToDistanceMeters: 6_000, feePaise: 1_500 },
          { upToDistanceMeters: 10_000, feePaise: 4_000 },
        ],
      }).pricingSlabs,
    ).toHaveLength(3);
  });

  it('rejects duplicate, descending, over-limit, incomplete and mismatched pricing boundaries', () => {
    for (const pricingSlabs of [
      [
        { upToDistanceMeters: 5_000, feePaise: 0 },
        { upToDistanceMeters: 5_000, feePaise: 3 },
      ],
      [
        { upToDistanceMeters: 6_000, feePaise: 0 },
        { upToDistanceMeters: 5_000, feePaise: 3 },
      ],
      [{ upToDistanceMeters: 9_999, feePaise: 0 }],
      [{ upToDistanceMeters: 10_001, feePaise: 0 }],
      [{ upToDistanceMeters: 5_000, feePaise: 0 }],
    ])
      expect(deliveryConfigurationSchema.safeParse({ ...hub, pricingSlabs }).success).toBe(false);
  });

  it('rejects unsafe distances, fees, PINs, duplicate PINs, and invalid coordinates', () => {
    for (const patch of [
      { maximumDeliveryDistanceMeters: 0 },
      { maximumDeliveryDistanceMeters: 100_001 },
      { pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: -1 }] },
      { pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 1.5 }] },
      { pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 10_000_001 }] },
      { supportedPinCodes: ['012345'] },
      { supportedPinCodes: ['695004', '695004'] },
      { latitude: 90.1 },
      { longitude: '76.9' },
      { hubAddress: { ...hub.hubAddress, country: 'India' } },
    ])
      expect(deliveryConfigurationSchema.safeParse({ ...hub, ...patch }).success).toBe(false);
    expect(
      deliveryConfigurationSchema.safeParse({
        ...hub,
        deliveryEnabled: true,
        supportedPinCodes: [],
      }).success,
    ).toBe(false);
    expect(
      deliveryConfigurationSchema.safeParse({
        ...hub,
        deliveryEnabled: false,
        supportedPinCodes: [],
      }).success,
    ).toBe(true);
    const fiveHundredPins = Array.from({ length: 500 }, (_, index) => String(100_000 + index));
    expect(
      deliveryConfigurationSchema.safeParse({ ...hub, supportedPinCodes: fiveHundredPins }).success,
    ).toBe(true);
    expect(
      deliveryConfigurationSchema.safeParse({
        ...hub,
        supportedPinCodes: [...fiveHundredPins, '100500'],
      }).success,
    ).toBe(false);
  });
});

describe('hypothetical delivery policy evaluation', () => {
  it('evaluates zero, exact slab boundaries and one metre above each boundary', () => {
    const policy = config({
      maximumDeliveryDistanceMeters: 10_000,
      pricingSlabs: [
        { upToDistanceMeters: 5_000, feePaise: 0 },
        { upToDistanceMeters: 6_000, feePaise: 1_500 },
        { upToDistanceMeters: 10_000, feePaise: 4_000 },
      ],
    });
    expect(preview(policy, 0).feePaise).toBe(0);
    expect(preview(policy, 5_000).feePaise).toBe(0);
    expect(preview(policy, 5_001).feePaise).toBe(1_500);
    expect(preview(policy, 6_000).feePaise).toBe(1_500);
    expect(preview(policy, 6_001).feePaise).toBe(4_000);
    expect(preview(policy, 10_000).feePaise).toBe(4_000);
    expect(preview(policy, 10_001).reasonCode).toBe('DELIVERY_DISTANCE_EXCEEDED');
  });

  it('supports an illustrative five-kilometre policy without treating it as a default', () => {
    const fiveKm = config({
      maximumDeliveryDistanceMeters: 5_000,
      pricingSlabs: [{ upToDistanceMeters: 5_000, feePaise: 2_500 }],
    });
    expect(preview(fiveKm, 5_000).feePaise).toBe(2_500);
    expect(config().maximumDeliveryDistanceMeters).toBe(10_000);
  });

  it('marks results hypothetical and never calls a provider or mutates records', () => {
    const provider = { getRoadDistance: vi.fn() };
    const model = { findOne: vi.fn() };
    const service = createDeliveryService({
      distanceProvider: provider,
      configurationModel: model,
    });
    const input = deliveryPreviewSchema.parse({
      proposedConfiguration: config(),
      hypothetical: { pinCode: '695004', distanceMeters: 0 },
    });
    const result = service.preview(input);
    expect(result).toMatchObject({
      isHypothetical: true,
      verificationStatus: 'hypothetical',
      advisory: true,
      feePaise: 0,
    });
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
    expect(model.findOne).not.toHaveBeenCalled();
  });
});

describe('customer road-distance evaluation', () => {
  const savedAddress = {
    addressId: 'd9df4a94-cce7-4d5f-813b-d45d2376f505',
    type: 'home',
    recipientName: 'Meera Nair',
    recipientMobile: '+919876543210',
    houseBuilding: 'House 1',
    street: '',
    area: 'Pattom',
    landmark: '',
    city: 'Thiruvananthapuram',
    pinCode: '695004',
    state: 'Kerala',
    country: 'India',
    latitude: 8.5,
    longitude: 76.9,
    deliveryInstructions: '',
  };
  const savedBook = { __v: 4, addresses: [savedAddress] };
  const savedConfiguration = {
    __v: 3,
    ...config(),
    hubId: '22ac2a84-13de-4f74-91ec-1db991aa168e',
    hubAddress: { ...config().hubAddress, country: 'India' },
  };
  const models = (configuration = savedConfiguration, book = savedBook) => ({
    configurationModel: { findOne: vi.fn(async () => configuration) },
    addressBookModel: { findOne: vi.fn(async () => book) },
  });

  it('uses an unavailable default provider and never invents a free route', async () => {
    const service = createDeliveryService({ ...models() });
    expect(await createUnavailableDistanceProvider().getRoadDistance()).toEqual({
      status: 'unavailable',
    });
    const result = await service.estimateAddress('customer', savedAddress.addressId);
    expect(result).toMatchObject({
      status: 'verification_unavailable',
      reasonCode: 'DISTANCE_PROVIDER_UNAVAILABLE',
    });
    expect(result).not.toHaveProperty('feePaise');
  });

  it('fails closed for missing and disabled policies without calling the provider', async () => {
    const provider = { getRoadDistance: vi.fn() };
    const missing = createDeliveryService({ ...models(null), distanceProvider: provider });
    expect(await missing.estimateAddress('customer', savedAddress.addressId)).toMatchObject({
      status: 'verification_unavailable',
      reasonCode: 'DELIVERY_NOT_CONFIGURED',
    });
    const disabledConfig = { ...savedConfiguration, deliveryEnabled: false };
    const disabled = createDeliveryService({
      ...models(disabledConfig),
      distanceProvider: provider,
    });
    expect(await disabled.estimateAddress('customer', savedAddress.addressId)).toMatchObject({
      status: 'not_serviceable',
      reasonCode: 'DELIVERY_DISABLED',
    });
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
  });

  it('rejects unsupported PIN codes before provider invocation', async () => {
    const provider = { getRoadDistance: vi.fn() };
    const service = createDeliveryService({
      ...models(savedConfiguration, {
        ...savedBook,
        addresses: [{ ...savedAddress, pinCode: '695005' }],
      }),
      distanceProvider: provider,
    });
    expect(await service.estimateAddress('customer', savedAddress.addressId)).toMatchObject({
      status: 'not_serviceable',
      reasonCode: 'PIN_CODE_NOT_SUPPORTED',
    });
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
  });

  it('fails closed without provider work when persisted configuration is malformed', async () => {
    const provider = { getRoadDistance: vi.fn() };
    const invalid = {
      ...savedConfiguration,
      pricingSlabs: [{ upToDistanceMeters: 9_999, feePaise: 0 }],
    };
    const service = createDeliveryService({ ...models(invalid), distanceProvider: provider });
    expect(await service.estimateAddress('customer', savedAddress.addressId)).toMatchObject({
      status: 'verification_unavailable',
      reasonCode: 'DELIVERY_CONFIGURATION_INVALID',
    });
    expect(provider.getRoadDistance).not.toHaveBeenCalled();
  });

  it('returns exact verified fee at maximum and rejects a route one metre beyond it', async () => {
    const maximumPolicy = {
      ...savedConfiguration,
      maximumDeliveryDistanceMeters: 10_000,
      pricingSlabs: [{ upToDistanceMeters: 10_000, feePaise: 0 }],
    };
    const atMaximum = createDeliveryService({
      ...models(maximumPolicy),
      distanceProvider: {
        getRoadDistance: async () => ({
          status: 'ok',
          distanceMeters: 10_000,
          provider: 'test.fake',
        }),
      },
    });
    expect(await atMaximum.estimateAddress('customer', savedAddress.addressId)).toMatchObject({
      status: 'serviceable',
      distanceMeters: 10_000,
      feePaise: 0,
      currency: 'INR',
    });
    const beyond = createDeliveryService({
      ...models(maximumPolicy),
      distanceProvider: {
        getRoadDistance: async () => ({
          status: 'ok',
          distanceMeters: 10_001,
          provider: 'test.fake',
        }),
      },
    });
    expect(await beyond.estimateAddress('customer', savedAddress.addressId)).toMatchObject({
      status: 'not_serviceable',
      reasonCode: 'DELIVERY_DISTANCE_EXCEEDED',
      distanceMeters: 10_001,
    });
  });

  it('never fabricates zero fees for provider outage, route failure, rejection or invalid distance', async () => {
    const outcomes = [
      { result: { status: 'unavailable' }, reasonCode: 'DISTANCE_PROVIDER_UNAVAILABLE' },
      { result: { status: 'no_route' }, reasonCode: 'DELIVERY_ROUTE_NOT_FOUND' },
      { reject: true, reasonCode: 'DISTANCE_PROVIDER_UNAVAILABLE' },
      {
        result: { status: 'ok', distanceMeters: 1.5, provider: 'test.fake' },
        reasonCode: 'DISTANCE_PROVIDER_INVALID_RESULT',
      },
      {
        result: { status: 'ok', distanceMeters: -1, provider: 'test.fake' },
        reasonCode: 'DISTANCE_PROVIDER_INVALID_RESULT',
      },
      {
        result: {
          status: 'ok',
          distanceMeters: Number.MAX_SAFE_INTEGER + 1,
          provider: 'test.fake',
        },
        reasonCode: 'DISTANCE_PROVIDER_INVALID_RESULT',
      },
      {
        result: { status: 'ok', distanceMeters: 1, provider: '../untrusted' },
        reasonCode: 'DISTANCE_PROVIDER_INVALID_RESULT',
      },
      {
        result: { status: 'ok', distanceMeters: Number.NaN, provider: 'test.fake' },
        reasonCode: 'DISTANCE_PROVIDER_INVALID_RESULT',
      },
    ];
    for (const outcome of outcomes) {
      const service = createDeliveryService({
        ...models(),
        distanceProvider: {
          getRoadDistance: async () => {
            if (outcome.reject) throw new Error('private provider detail');
            return outcome.result;
          },
        },
      });
      const result = await service.estimateAddress('customer', savedAddress.addressId);
      expect(result.reasonCode).toBe(outcome.reasonCode);
      expect(result).not.toHaveProperty('feePaise');
    }
  });

  it('returns stale evaluation when either address-book or policy version changes during provider work', async () => {
    let configReads = 0;
    const changedConfig = { ...savedConfiguration, __v: savedConfiguration.__v + 1 };
    const configurationModel = {
      findOne: vi.fn(async () => (++configReads === 1 ? savedConfiguration : changedConfig)),
    };
    const provider = {
      getRoadDistance: async () => ({ status: 'ok', distanceMeters: 500, provider: 'test.fake' }),
    };
    const service = createDeliveryService({
      ...models(),
      configurationModel,
      distanceProvider: provider,
    });
    expect(await service.estimateAddress('customer', savedAddress.addressId)).toMatchObject({
      status: 'verification_unavailable',
      reasonCode: 'DELIVERY_EVALUATION_STALE',
    });
  });

  it('bounds a provider that never resolves and returns unavailable without a fee', async () => {
    vi.useFakeTimers();
    try {
      const service = createDeliveryService({
        ...models(),
        distanceProvider: { getRoadDistance: () => new Promise(() => {}) },
      });
      const pending = service.estimateAddress('customer', savedAddress.addressId);
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(pending).resolves.toMatchObject({
        status: 'verification_unavailable',
        reasonCode: 'DISTANCE_PROVIDER_UNAVAILABLE',
      });
      const result = await pending;
      expect(result).not.toHaveProperty('feePaise');
    } finally {
      vi.useRealTimers();
    }
  });
});
