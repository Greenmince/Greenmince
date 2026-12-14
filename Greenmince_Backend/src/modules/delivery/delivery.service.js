import { randomUUID } from 'node:crypto';
import AuditLog from '../../models/AuditLog.js';
import CustomerAddressBook from '../../models/CustomerAddressBook.js';
import DeliveryConfiguration from '../../models/DeliveryConfiguration.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import { AppError } from '../../utils/AppError.js';
import { addressCreateSchema } from '../../validations/addresses/customerAddresses.validation.js';
import { deliveryConfigurationSchema } from '../../validations/delivery/delivery.validation.js';

const CONFIGURATION_KEY = 'primary';
const AUDIT_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
const PROVIDER_TIMEOUT_MS = 3000;
const failure = (message, status, code) => new AppError(message, status, code);
const conflict = () =>
  failure(
    'Delivery configuration changed; reload and retry.',
    409,
    'DELIVERY_CONFIGURATION_CONFLICT',
  );
const addressNotFound = () => failure('Address not found.', 404, 'RESOURCE_NOT_FOUND');

export function createUnavailableDistanceProvider() {
  return {
    async getRoadDistance() {
      return { status: 'unavailable' };
    },
  };
}

function storedConfiguration(doc) {
  if (!doc) return undefined;
  const value = doc.toObject ? doc.toObject() : doc;
  const { country: _country, ...hubAddress } = value.hubAddress ?? {};
  return {
    hubName: value.hubName,
    hubAddress,
    latitude: value.latitude,
    longitude: value.longitude,
    deliveryEnabled: value.deliveryEnabled,
    supportedPinCodes: value.supportedPinCodes,
    maximumDeliveryDistanceMeters: value.maximumDeliveryDistanceMeters,
    pricingSlabs: value.pricingSlabs,
  };
}

function configurationProjection(doc) {
  if (!doc) return { configured: false, version: 0 };
  const parsed = deliveryConfigurationSchema.safeParse(storedConfiguration(doc));
  return {
    configured: true,
    configurationValid: parsed.success,
    ...(parsed.success
      ? {
          hubId: doc.hubId,
          ...parsed.data,
          hubAddress: { ...parsed.data.hubAddress, country: 'India' },
        }
      : {}),
    version: doc.__v,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function auditSnapshot(doc) {
  return {
    version: doc.__v,
    hubId: doc.hubId,
    ...storedConfiguration(doc),
    hubAddress: { ...storedConfiguration(doc).hubAddress, country: 'India' },
  };
}

function policyResult(configuration, pinCode, distanceMeters) {
  const common = {
    isHypothetical: true,
    verificationStatus: 'hypothetical',
    distanceMeters,
    maximumDeliveryDistanceMeters: configuration.maximumDeliveryDistanceMeters,
    advisory: true,
  };
  if (!configuration.deliveryEnabled)
    return { ...common, status: 'not_serviceable', reasonCode: 'DELIVERY_DISABLED' };
  if (!configuration.supportedPinCodes.includes(pinCode))
    return { ...common, status: 'not_serviceable', reasonCode: 'PIN_CODE_NOT_SUPPORTED' };
  if (distanceMeters > configuration.maximumDeliveryDistanceMeters)
    return { ...common, status: 'not_serviceable', reasonCode: 'DELIVERY_DISTANCE_EXCEEDED' };
  const slab = configuration.pricingSlabs.find((item) => distanceMeters <= item.upToDistanceMeters);
  if (!slab)
    return {
      ...common,
      status: 'verification_unavailable',
      reasonCode: 'DELIVERY_CONFIGURATION_INVALID',
    };
  return {
    ...common,
    status: 'serviceable',
    reasonCode: null,
    feePaise: slab.feePaise,
    currency: 'INR',
    feeBasis: 'per_physical_fulfillment_group',
  };
}

async function boundedProviderCall(provider, hub, destination) {
  let timer;
  const controller = new AbortController();
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ status: 'unavailable' });
      }, PROVIDER_TIMEOUT_MS);
    });
    const result = await Promise.race([
      provider.getRoadDistance({
        hub: { latitude: hub.latitude, longitude: hub.longitude },
        destination: { latitude: destination.latitude, longitude: destination.longitude },
        signal: controller.signal,
      }),
      timeout,
    ]);
    if (!result || typeof result !== 'object') return { status: 'invalid' };
    if (result.status === 'unavailable' || result.status === 'no_route') return result;
    if (
      result.status !== 'ok' ||
      !Number.isSafeInteger(result.distanceMeters) ||
      result.distanceMeters < 0 ||
      typeof result.provider !== 'string' ||
      !/^[A-Za-z0-9_.-]{1,40}$/.test(result.provider)
    ) {
      return { status: 'invalid' };
    }
    return { status: 'ok', distanceMeters: result.distanceMeters };
  } catch {
    return { status: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}

function evaluationBase({ addressId, addressBookVersion, configurationVersion, evaluatedAt }) {
  return {
    addressId,
    addressBookVersion,
    deliveryConfigurationVersion: configurationVersion,
    evaluatedAt,
    advisory: true,
  };
}

export function createDeliveryService({
  configurationModel = DeliveryConfiguration,
  addressBookModel = CustomerAddressBook,
  auditModel = AuditLog,
  transaction = withCatalogTransaction,
  distanceProvider = createUnavailableDistanceProvider(),
  clock = () => new Date(),
} = {}) {
  async function readConfiguration() {
    return configurationModel.findOne({ configurationKey: CONFIGURATION_KEY });
  }

  return {
    async getConfiguration() {
      return configurationProjection(await readConfiguration());
    },

    async replaceConfiguration(input, expectedVersion, request) {
      const parsed = deliveryConfigurationSchema.parse(input);
      let created = false;
      const result = await transaction(async (session) => {
        const current = await configurationModel
          .findOne({ configurationKey: CONFIGURATION_KEY })
          .session(session);
        if ((current?.__v ?? 0) !== expectedVersion) throw conflict();
        const previousSnapshot = current ? auditSnapshot(current) : undefined;
        const now = clock();
        let saved;
        if (!current) {
          created = true;
          [saved] = await configurationModel.create(
            [
              {
                configurationKey: CONFIGURATION_KEY,
                hubId: randomUUID(),
                ...parsed,
                hubAddress: { ...parsed.hubAddress, country: 'India' },
                createdBy: request.auth.user._id,
                updatedBy: request.auth.user._id,
                createdAt: now,
                updatedAt: now,
              },
            ],
            { session },
          );
          // A newly inserted Mongoose document starts at __v 0; reserve that
          // representation for an absent singleton and persist first-write v1.
          const versioned = await configurationModel.updateOne(
            { _id: saved._id, __v: 0 },
            { $inc: { __v: 1 } },
            { session },
          );
          if (versioned.matchedCount !== 1) throw conflict();
          saved = await configurationModel.findById(saved._id).session(session);
        } else {
          current.set({
            ...parsed,
            hubAddress: { ...parsed.hubAddress, country: 'India' },
            updatedBy: request.auth.user._id,
            updatedAt: now,
          });
          await current.save({ session });
          saved = current;
        }
        const eventAt = clock();
        const record = {
          actorId: request.auth.user._id,
          eventName: created
            ? 'admin.delivery.configuration.created'
            : 'admin.delivery.configuration.updated',
          targetType: 'delivery_configuration',
          targetId: saved.hubId,
          result: 'success',
          requestId: request.id,
          occurredAt: eventAt,
          purgeAt: new Date(eventAt.getTime() + AUDIT_RETENTION_MS),
          metadata: {
            context: 'admin',
            count: saved.__v,
            ...(previousSnapshot ? { deliveryConfigurationBefore: previousSnapshot } : {}),
            deliveryConfigurationAfter: auditSnapshot(saved),
          },
        };
        await auditModel.create([record], { session });
        return saved;
      }).catch((error) => {
        if (error?.code === 11000 || error?.name === 'VersionError') throw conflict();
        throw error;
      });
      return { ...configurationProjection(result), created };
    },

    preview(input) {
      const { proposedConfiguration, hypothetical } = input;
      return {
        ...policyResult(proposedConfiguration, hypothetical.pinCode, hypothetical.distanceMeters),
        hypotheticalInput: { pinCode: hypothetical.pinCode },
      };
    },

    async estimateAddress(customerId, addressId) {
      const [book, configuration] = await Promise.all([
        addressBookModel.findOne({ customerId }),
        readConfiguration(),
      ]);
      const address = book?.addresses.find((item) => item.addressId === addressId);
      if (!address) throw addressNotFound();
      const addressBookVersion = book.__v;
      const configurationVersion = configuration?.__v ?? 0;
      const evaluatedAt = clock();
      const base = evaluationBase({
        addressId,
        addressBookVersion,
        configurationVersion,
        evaluatedAt,
      });
      const unavailable = (
        reasonCode,
        status = 'verification_unavailable',
        verificationStatus = 'not_performed',
        maximumDeliveryDistanceMeters,
      ) => ({
        ...base,
        status,
        verificationStatus,
        reasonCode,
        ...(maximumDeliveryDistanceMeters !== undefined ? { maximumDeliveryDistanceMeters } : {}),
      });

      if (!configuration) return unavailable('DELIVERY_NOT_CONFIGURED');
      const parsedConfiguration = deliveryConfigurationSchema.safeParse(
        storedConfiguration(configuration),
      );
      if (!parsedConfiguration.success) return unavailable('DELIVERY_CONFIGURATION_INVALID');
      const policy = parsedConfiguration.data;
      if (!policy.deliveryEnabled)
        return unavailable(
          'DELIVERY_DISABLED',
          'not_serviceable',
          'not_performed',
          policy.maximumDeliveryDistanceMeters,
        );
      if (!policy.supportedPinCodes.includes(address.pinCode))
        return unavailable(
          'PIN_CODE_NOT_SUPPORTED',
          'not_serviceable',
          'not_performed',
          policy.maximumDeliveryDistanceMeters,
        );
      const validatedAddress = addressCreateSchema.safeParse({
        type: address.type,
        recipientName: address.recipientName,
        recipientMobile: address.recipientMobile,
        houseBuilding: address.houseBuilding,
        street: address.street,
        area: address.area,
        landmark: address.landmark,
        city: address.city,
        pinCode: address.pinCode,
        state: address.state,
        latitude: address.latitude,
        longitude: address.longitude,
        deliveryInstructions: address.deliveryInstructions,
      });
      if (!validatedAddress.success || address.country !== 'India')
        return unavailable('DELIVERY_ADDRESS_INVALID');

      const providerResult = await boundedProviderCall(distanceProvider, policy, address);
      const [currentBook, currentConfiguration] = await Promise.all([
        addressBookModel.findOne({ customerId }),
        readConfiguration(),
      ]);
      const currentAddress = currentBook?.addresses.find((item) => item.addressId === addressId);
      if (
        !currentAddress ||
        currentBook.__v !== addressBookVersion ||
        (currentConfiguration?.__v ?? 0) !== configurationVersion
      )
        return unavailable('DELIVERY_EVALUATION_STALE', 'verification_unavailable', 'stale');

      if (providerResult.status === 'unavailable')
        return unavailable(
          'DISTANCE_PROVIDER_UNAVAILABLE',
          'verification_unavailable',
          'unavailable',
        );
      if (providerResult.status === 'no_route')
        return unavailable(
          'DELIVERY_ROUTE_NOT_FOUND',
          'not_serviceable',
          'verified',
          policy.maximumDeliveryDistanceMeters,
        );
      if (providerResult.status !== 'ok')
        return unavailable(
          'DISTANCE_PROVIDER_INVALID_RESULT',
          'verification_unavailable',
          'unavailable',
        );
      if (providerResult.distanceMeters > policy.maximumDeliveryDistanceMeters) {
        return {
          ...base,
          status: 'not_serviceable',
          verificationStatus: 'verified',
          reasonCode: 'DELIVERY_DISTANCE_EXCEEDED',
          distanceMeters: providerResult.distanceMeters,
          maximumDeliveryDistanceMeters: policy.maximumDeliveryDistanceMeters,
        };
      }
      const slab = policy.pricingSlabs.find(
        (item) => providerResult.distanceMeters <= item.upToDistanceMeters,
      );
      if (!slab) return unavailable('DELIVERY_CONFIGURATION_INVALID');
      return {
        ...base,
        status: 'serviceable',
        verificationStatus: 'verified',
        reasonCode: null,
        distanceMeters: providerResult.distanceMeters,
        maximumDeliveryDistanceMeters: policy.maximumDeliveryDistanceMeters,
        feePaise: slab.feePaise,
        currency: 'INR',
        feeBasis: 'per_physical_fulfillment_group',
      };
    },
  };
}
