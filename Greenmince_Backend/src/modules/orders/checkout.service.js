import {
  persistPurchaseDocuments,
  expandPurchaseSnapshots,
  customerPurchaseLineView,
} from './purchaseSnapshots.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import AuditLog from '../../models/AuditLog.js';
import CapacityAuthority from '../../models/CapacityAuthority.js';
import CapacityAllocation from '../../models/CapacityAllocation.js';
import Cart from '../../models/Cart.js';
import Category from '../../models/Category.js';
import CheckoutConfirmation from '../../models/CheckoutConfirmation.js';
import CatalogHierarchyFence from '../../models/CatalogHierarchyFence.js';
import CustomerAddressBook from '../../models/CustomerAddressBook.js';
import DeliveryConfiguration from '../../models/DeliveryConfiguration.js';
import Fulfillment from '../../models/Fulfillment.js';
import FulfillmentEvent from '../../models/FulfillmentEvent.js';
import Ingredient from '../../models/Ingredient.js';
import Order, { OrderSequence } from '../../models/Order.js';
import Payment from '../../models/Payment.js';
import PaymentEvent from '../../models/PaymentEvent.js';
import CodCollection from '../../models/CodCollection.js';
import PaymentPolicy from '../../models/PaymentPolicy.js';
import Product from '../../models/Product.js';
import PurchaseEvent from '../../models/PurchaseEvent.js';
import PurchaseSubmission from '../../models/PurchaseSubmission.js';
import SchedulingFence from '../../models/SchedulingFence.js';
import User from '../../models/User.js';
import VariantCapacityLimit from '../../models/VariantCapacityLimit.js';
import ComboOffer from '../../models/ComboOffer.js';
import WeeklyMealPackage from '../../models/WeeklyMealPackage.js';
import { Cancellation, FinancialAdjustment, RefundObligation } from '../../models/Cancellation.js';
import { USER_ROLE, USER_STATUS } from '../../constants/auth/auth.constants.js';
import { CANONICAL_UNIT_BY_DIMENSION } from '../../constants/catalog.constants.js';
import { AppError } from '../../utils/AppError.js';
import { fenceCatalogReferences } from '../../utils/catalog/catalogReferences.js';
import { getProductCommercialSnapshots } from '../../utils/catalog/commercialSnapshot.js';
import { ensureSchedulingFence } from '../../utils/scheduling/schedulingCoordination.js';
import { businessDateTimeToUtc, getBusinessDateTime } from '../../utils/scheduling/businessTime.js';
import {
  cartLineSelection,
  digestCartLine,
  digestCartValue,
} from '../../utils/cart/cartSelection.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import { capacitySourcesForFulfillments, prepareOrderFoundation } from './orderPreparation.js';
import { createCapacityAllocationService } from './capacityAllocation.service.js';
import { checkedAdd, checkedSubtract } from './orderCalculations.js';
import { authorizeLifecycleWrite } from './lifecyclePersistence.js';
import {
  PAYMENT_RESERVATION_WINDOW_MS,
  MAX_ORDER_FULFILLMENTS,
} from '../../constants/order.constants.js';
import {
  allocateOrderNumberInTransaction,
  ensureOrderCounter,
} from './orderPersistence.service.js';

const fail = (message, status, code, details) => new AppError(message, status, code, details);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DAY = 86_400_000;
const EXPIRY_RETRY_BASE_MS = 5 * 60_000;
const EXPIRY_RETRY_MAX_MS = 60 * 60_000;
const PERIOD_SLOT = Object.freeze({ breakfast: 'morning', lunch: 'noon', dinner: 'evening' });
const issue = (code, message, lineIds = []) => ({
  code,
  message,
  ...(lineIds.length ? { lineIds } : {}),
});
const errorFor = (code) =>
  fail('Checkout could not be confirmed. Review the listed items and try again.', 409, code);
const orderEventKey = (orderId, eventType) => digestCartValue({ orderId, eventType });
const uuidFromDigest = (digest) => {
  const bytes = Buffer.from(digest.slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
function encodeHistoryCursor(order) {
  return Buffer.from(
    JSON.stringify({ createdAt: order.createdAt.toISOString(), orderId: order.orderId }),
  ).toString('base64url');
}

function decodeHistoryCursor(cursor) {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const createdAt = new Date(parsed.createdAt);
    if (
      !parsed ||
      !(createdAt instanceof Date) ||
      !Number.isFinite(createdAt.getTime()) ||
      !UUID.test(parsed.orderId) ||
      Buffer.from(JSON.stringify(parsed)).toString('base64url') !== cursor
    )
      throw new Error('Invalid cursor');
    return { createdAt, orderId: parsed.orderId };
  } catch {
    throw fail('Purchase history cursor is invalid.', 400, 'INVALID_PURCHASE_CURSOR');
  }
}
const auditExpiry = (date) => new Date(date.getTime() + 365 * DAY);
const previousCalendarDate = (businessDate) => {
  const value = new Date(`${businessDate}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - 1);
  return value.toISOString().slice(0, 10);
};
const legacyCartHash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const addressRevision = (address) =>
  legacyCartHash(
    Object.fromEntries(
      Object.entries(address).filter(
        ([key]) => !['createdAt', 'updatedAt', 'isDefault'].includes(key),
      ),
    ),
  );

function groupsFor(lines, addressId) {
  const groups = new Map();
  const add = (deliveryDate, slot, lineId, type) => {
    const groupKey = legacyCartHash({ addressId: addressId ?? null, deliveryDate, slot });
    const group = groups.get(groupKey) ?? {
      groupKey,
      deliveryDate,
      slot,
      lineIds: [],
      lineTypes: [],
    };
    if (!group.lineIds.includes(lineId)) group.lineIds.push(lineId);
    if (!group.lineTypes.includes(type)) group.lineTypes.push(type);
    groups.set(groupKey, group);
  };
  for (const line of lines) {
    if (line.type === 'daily' || line.type === 'combo')
      add(line.deliveryDate, line.slot, line.lineId, line.type);
    else
      for (const selection of line.selections)
        add(selection.deliveryDate, PERIOD_SLOT[line.mealPeriod], line.lineId, line.type);
  }
  return [...groups.values()].sort(
    (a, b) => a.deliveryDate.localeCompare(b.deliveryDate) || a.slot.localeCompare(b.slot),
  );
}

function orderDeadline(line) {
  if (line.type === 'weekly') {
    const monday = line.deliveryWeek;
    return line.mealPeriod === 'breakfast'
      ? businessDateTimeToUtc(previousCalendarDate(monday), '21:00:00')
      : businessDateTimeToUtc(monday, '00:00:00');
  }
  return line.slot === 'morning'
    ? businessDateTimeToUtc(previousCalendarDate(line.deliveryDate), '21:00:00')
    : businessDateTimeToUtc(line.deliveryDate, '00:00:00');
}

function safeAddress(address) {
  return {
    addressId: address.addressId,
    type: address.type,
    recipientName: address.recipientName,
    recipientMobile: address.recipientMobile,
    houseBuilding: address.houseBuilding,
    street: address.street ?? '',
    area: address.area,
    landmark: address.landmark ?? '',
    city: address.city,
    pinCode: address.pinCode,
    state: address.state,
    country: address.country,
    latitude: address.latitude,
    longitude: address.longitude,
    deliveryInstructions: address.deliveryInstructions ?? '',
  };
}

function policyView(policy) {
  return policy
    ? {
        configured: policy.configured,
        onlineEnabled: policy.onlineEnabled,
        version: policy.__v,
      }
    : {
        configured: false,
        onlineEnabled: false,
        version: 0,
      };
}

function fulfilmentGroupSummary(groups) {
  return groups.map(({ deliveryDate, slot, lineIds, lineTypes }) => ({
    deliveryDate,
    slot,
    lineIds,
    lineTypes,
  }));
}

export function createCheckoutService({
  cartService,
  deliveryService,
  transaction = withCatalogTransaction,
  capacityService = createCapacityAllocationService(),
  clock = () => new Date(),
  onlineProviderReady = false,
  failureInjector = async () => {},
  beforePurchaseTransaction = async () => {},
  afterPurchaseAuthoritiesAcquired = async () => {},
  beforeFinalizationTransaction = async () => {},
  beforePurchaseResolutionTransaction = async () => {},
  financialConfiguration = () => ({
    taxTreatment: 'unresolved',
    taxConfigurationVersion: 'unresolved',
  }),
  models = {},
} = {}) {
  const M = {
    Cart: models.Cart ?? Cart,
    User: models.User ?? User,
    AddressBook: models.AddressBook ?? CustomerAddressBook,
    DeliveryConfiguration: models.DeliveryConfiguration ?? DeliveryConfiguration,
    PaymentPolicy: models.PaymentPolicy ?? PaymentPolicy,
    CheckoutConfirmation: models.CheckoutConfirmation ?? CheckoutConfirmation,
    PurchaseSubmission: models.PurchaseSubmission ?? PurchaseSubmission,
    Order: models.Order ?? Order,
    OrderSequence: models.OrderSequence ?? OrderSequence,
    Fulfillment: models.Fulfillment ?? Fulfillment,
    FulfillmentEvent: models.FulfillmentEvent ?? FulfillmentEvent,
    Payment: models.Payment ?? Payment,
    PaymentEvent: models.PaymentEvent ?? PaymentEvent,
    CodCollection: models.CodCollection ?? CodCollection,
    PurchaseEvent: models.PurchaseEvent ?? PurchaseEvent,
    Product: models.Product ?? Product,
    Ingredient: models.Ingredient ?? Ingredient,
    Category: models.Category ?? Category,
    ComboOffer: models.ComboOffer ?? ComboOffer,
    WeeklyMealPackage: models.WeeklyMealPackage ?? WeeklyMealPackage,
    CapacityAuthority: models.CapacityAuthority ?? CapacityAuthority,
    CapacityAllocation: models.CapacityAllocation ?? CapacityAllocation,
    CapacityLimit: models.CapacityLimit ?? VariantCapacityLimit,
    SchedulingFence: models.SchedulingFence ?? SchedulingFence,
    CatalogHierarchyFence: models.CatalogHierarchyFence ?? CatalogHierarchyFence,
    AuditLog: models.AuditLog ?? AuditLog,
    Cancellation: models.Cancellation ?? Cancellation,
    FinancialAdjustment: models.FinancialAdjustment ?? FinancialAdjustment,
    RefundObligation: models.RefundObligation ?? RefundObligation,
  };

  if (!cartService || !deliveryService)
    throw new TypeError('Checkout requires cart and delivery services.');

  async function appendCheckoutEvent(Model, session, values) {
    const event = new Model(values);
    authorizeLifecycleWrite(event, {
      model: Model.modelName,
      operation: values.eventType,
      session,
    });
    await event.save({ session });
  }

  async function productSnapshots(lines) {
    const references = [];
    for (const line of lines) {
      if (line.type === 'daily')
        references.push({ productId: String(line.productId), variantId: line.variantId });
      if (line.type === 'weekly')
        references.push(
          ...line.selections.map(({ productId, variantId }) => ({
            productId: String(productId),
            variantId,
          })),
        );
      if (line.type === 'combo')
        references.push(
          ...line.components.map(({ productId, variantId }) => ({
            productId: String(productId),
            variantId,
          })),
        );
    }
    const unique = [
      ...new Map(references.map((row) => [`${row.productId}:${row.variantId}`, row])).values(),
    ];
    const productIds = [...new Set(unique.map((row) => row.productId))];
    const products = await M.Product.find({ _id: { $in: productIds } }).lean();
    const productById = new Map(products.map((row) => [String(row._id), row]));
    const ingredients = [
      ...new Set(
        products.flatMap((row) =>
          row.variants.flatMap((variant) =>
            variant.composition.map((entry) => String(entry.ingredientId)),
          ),
        ),
      ),
    ];
    const ingredientDocs = await M.Ingredient.find({
      _id: { $in: ingredients },
      status: 'active',
      archivedAt: null,
    }).lean();
    const ingredientById = new Map(ingredientDocs.map((row) => [String(row._id), row]));
    const commercial = await getProductCommercialSnapshots(unique);
    const result = new Map();
    for (const reference of unique) {
      const product = productById.get(reference.productId);
      const variant = product?.variants.find((row) => row.id === reference.variantId);
      const current = commercial.get(`${reference.productId}:${reference.variantId}`);
      if (!product || !variant || !current) continue;
      const productIngredients = variant.composition.map((row) => {
        const ingredient = ingredientById.get(String(row.ingredientId));
        if (!ingredient) return null;
        return {
          ingredientId: String(ingredient._id),
          name: ingredient.name,
          baseUnit: ingredient.baseUnit ?? CANONICAL_UNIT_BY_DIMENSION[ingredient.dimension],
          quantityBaseUnits: row.quantityBaseUnits,
        };
      });
      if (productIngredients.some((row) => !row)) continue;
      result.set(`${reference.productId}:${reference.variantId}`, {
        pricePaise: current.pricePaise,
        revision: current.revision,
        materialRevision: current.materialRevision,
        snapshot: {
          productId: product._id,
          variantId: variant.id,
          productName: product.name,
          variantName: variant.name,
          sellingAmount: String(variant.quantity.amount),
          sellingUnit: variant.quantity.unit,
          sellingBaseQuantity: variant.quantity.baseQuantity,
          sellingBaseUnit: variant.quantity.baseUnit,
          dietaryClassification: product.dietaryClassification,
          allergenStatus: product.allergenInformation?.status === 'declared' ? 'known' : 'unknown',
          allergens:
            product.allergenInformation?.status === 'declared'
              ? product.allergenInformation.items
              : [],
          compositionRevision: current.materialRevision,
          ingredients: productIngredients,
        },
        productVersion: product.__v,
        categoryId: String(product.categoryId),
        ingredientIds: productIngredients.map((row) => row.ingredientId),
      });
    }
    return { snapshots: result, products: productById, ingredients: ingredientById };
  }

  async function buildReview(customerId, cartIdentity, paymentMethod) {
    if (paymentMethod !== 'online')
      throw fail('Only online prepaid purchases are supported.', 400, 'ONLINE_PAYMENT_REQUIRED');
    const now = clock();
    await ensureSchedulingFence();
    const [user, cart] = await Promise.all([
      M.User.findById(customerId)
        .select('name email mobile emailVerifiedAt role status authStateVersion purchaseFence')
        .lean(),
      M.Cart.findOne({ customerId }),
    ]);
    const issues = [];
    if (
      !user ||
      user.role !== USER_ROLE.CUSTOMER ||
      user.status !== USER_STATUS.ACTIVE ||
      !user.emailVerifiedAt
    )
      throw fail(
        'Customer account is not eligible to purchase.',
        403,
        'PURCHASE_ACCOUNT_INELIGIBLE',
      );
    if (!cart || cart.expiresAt <= now)
      return {
        issues: [
          issue('CART_EXPIRED', 'Your cart has expired. Review a current cart before purchasing.'),
        ],
        cart,
        now,
      };
    if (cartIdentity && (cart.cartId !== cartIdentity.cartId || cart.__v !== cartIdentity.version))
      throw fail('Cart changed. Refresh it and review again.', 409, 'CART_VERSION_CONFLICT');
    if (!cart.lines.length)
      return {
        issues: [issue('CART_EMPTY', 'Add at least one selection before checkout.')],
        cart,
        now,
      };
    if (cart.purchaseProtection)
      issues.push(issue('PURCHASE_ALREADY_PENDING', 'A purchase is already awaiting payment.'));

    const [readiness, policy, scheduleFence, hierarchyFence] = await Promise.all([
      cartService.readiness(customerId, { cartId: cart.cartId, version: cart.__v }),
      M.PaymentPolicy.findById('primary').lean(),
      M.SchedulingFence.findById('scheduling').lean(),
      M.CatalogHierarchyFence.findById('category-hierarchy').lean(),
    ]);
    if (!readiness.lines?.length)
      return {
        issues: [issue('CART_EMPTY', 'Add at least one selection before checkout.')],
        cart,
        now,
        readiness,
      };
    if (readiness.validationComplete === false)
      issues.push(
        issue(
          'REQUIRED_VALIDATION_UNAVAILABLE',
          'Some required purchase checks could not be completed. Try checkout again shortly.',
        ),
      );
    const lineIdsByCode = new Map();
    for (const line of readiness.lines) {
      for (const row of line.validation?.issues ?? []) {
        const ids = lineIdsByCode.get(row.code) ?? [];
        ids.push(line.lineId);
        lineIdsByCode.set(row.code, ids);
      }
    }
    for (const [code, ids] of lineIdsByCode)
      issues.push(
        issue(
          code,
          readiness.lines
            .find((line) => line.lineId === ids[0])
            ?.validation.issues.find((row) => row.code === code)?.message ??
            'Review this selection.',
          ids,
        ),
      );
    if (user.name.trim().length < 2 || !user.email?.trim())
      issues.push(
        issue('CUSTOMER_DETAILS_REQUIRED', 'Complete your customer name and verified email.'),
      );
    if (!readiness.address?.address)
      issues.push(
        issue(
          'ADDRESS_REQUIRED',
          'Select one owned saved delivery address with recipient details.',
        ),
      );

    const rawLines = cart.lines.map((line) =>
      line.toObject({ depopulate: true, transform: false }),
    );
    const productData = await productSnapshots(rawLines);
    const currentLineView = new Map(readiness.lines.map((line) => [line.lineId, line]));
    const purchaseLines = [];
    for (const line of rawLines) {
      const lineView = currentLineView.get(line.lineId);
      const currentPrice = lineView?.currentPricePaise;
      if (!Number.isSafeInteger(currentPrice) || currentPrice <= 0) {
        issues.push(
          issue('CURRENT_PRICE_UNAVAILABLE', 'Current price could not be verified.', [line.lineId]),
        );
        continue;
      }
      if (line.type === 'daily') {
        const current = productData.snapshots.get(`${line.productId}:${line.variantId}`);
        if (!current) {
          issues.push(
            issue('PRODUCT_OR_VARIANT_UNAVAILABLE', 'A selected selling option is unavailable.', [
              line.lineId,
            ]),
          );
          continue;
        }
        purchaseLines.push({
          lineId: line.lineId,
          type: 'daily',
          sourceId: String(line.productId),
          sourceRevision: current.revision,
          quantity: line.quantity,
          unitPricePaise: currentPrice,
          displayName: current.snapshot.productName,
          deliveryDate: line.deliveryDate,
          slot: line.slot,
          product: current.snapshot,
        });
      } else if (line.type === 'weekly') {
        const selections = line.selections.map((selection) => {
          const current = productData.snapshots.get(
            `${selection.productId}:${selection.variantId}`,
          );
          return (
            current && {
              deliveryDate: selection.deliveryDate,
              slot: PERIOD_SLOT[line.mealPeriod],
              unitsPerOffer: 1,
              product: current.snapshot,
            }
          );
        });
        if (selections.some((selection) => !selection)) {
          issues.push(
            issue(
              'WEEKLY_CONFIGURATION_UNAVAILABLE',
              'A weekly package selection is unavailable.',
              [line.lineId],
            ),
          );
          continue;
        }
        purchaseLines.push({
          lineId: line.lineId,
          type: 'weekly',
          sourceId: line.packageId,
          sourceRevision: line.commercial.revision,
          quantity: line.quantity,
          unitPricePaise: currentPrice,
          displayName: line.commercial.name,
          deliveryWeek: line.deliveryWeek,
          mealPeriod: line.mealPeriod,
          selections,
        });
      } else {
        const components = line.components.map((component) => {
          const current = productData.snapshots.get(
            `${component.productId}:${component.variantId}`,
          );
          return (
            current && {
              quantityPerOffer: component.quantity,
              product: current.snapshot,
            }
          );
        });
        if (components.some((component) => !component)) {
          issues.push(
            issue('COMBO_CONFIGURATION_UNAVAILABLE', 'A Combo Offer component is unavailable.', [
              line.lineId,
            ]),
          );
          continue;
        }
        purchaseLines.push({
          lineId: line.lineId,
          type: 'combo',
          sourceId: line.comboId,
          sourceRevision: line.commercial.revision,
          quantity: line.quantity,
          unitPricePaise: currentPrice,
          displayName: line.commercial.name,
          deliveryDate: line.deliveryDate,
          slot: line.slot,
          components,
        });
      }
    }
    if (!readiness.address?.address) return { issues, cart, now, readiness };

    const selectedAddressSource = readiness.address.address;
    const selectedAddress = safeAddress(selectedAddressSource);
    if (
      !selectedAddress.recipientName?.trim() ||
      !/^\+91[6-9]\d{9}$/u.test(selectedAddress.recipientMobile ?? '')
    )
      issues.push(
        issue(
          'RECIPIENT_DETAILS_REQUIRED',
          'The saved address needs a valid recipient name and mobile number.',
        ),
      );
    const deliveryConfig = await M.DeliveryConfiguration.findOne({
      configurationKey: 'primary',
    }).lean();
    const configurationVersion = deliveryConfig?.__v ?? 0;
    const configProjection = await deliveryService.getConfiguration();
    const configRevision = legacyCartHash({
      configured: configProjection.configured,
      valid: configProjection.configurationValid,
      version: configProjection.version ?? 0,
      deliveryEnabled: configProjection.deliveryEnabled,
      supportedPinCodes: configProjection.supportedPinCodes,
      maximumDeliveryDistanceMeters: configProjection.maximumDeliveryDistanceMeters,
      pricingSlabs: configProjection.pricingSlabs,
    });
    let delivery = null;
    try {
      delivery = await deliveryService.estimateAddress(customerId, selectedAddress.addressId);
    } catch (error) {
      if (error?.status !== 404 && error?.code !== 'RESOURCE_NOT_FOUND') throw error;
    }
    const groups = groupsFor(rawLines, selectedAddress.addressId);
    const groupSignature = legacyCartHash(
      groups.map(({ groupKey, deliveryDate, slot }) => ({ groupKey, deliveryDate, slot })),
    );
    if (delivery?.status !== 'serviceable' || delivery.verificationStatus !== 'verified') {
      issues.push(
        issue(
          'SERVICEABILITY_VERIFICATION_REQUIRED',
          'Delivery serviceability could not be freshly verified.',
        ),
      );
    }
    const feePaise = delivery?.status === 'serviceable' ? delivery.feePaise : null;
    const totalFee = Number.isSafeInteger(feePaise * groups.length)
      ? feePaise * groups.length
      : null;
    if (!Number.isSafeInteger(totalFee))
      issues.push(issue('DELIVERY_FEE_UNAVAILABLE', 'Verified delivery charges are unavailable.'));
    const currentAddressRevision = addressRevision(selectedAddressSource);
    const expectedAckRevision = legacyCartHash({
      addressId: selectedAddress.addressId,
      addressRevision: currentAddressRevision,
      configurationVersion,
      configurationRevision: configRevision,
      groupSignature,
      groups: groups.map(({ groupKey }) => ({ groupKey, feePaise })),
      totalFeePaise: totalFee,
    });
    const ack = cart.deliveryChargeAcknowledgment;
    if (
      !ack ||
      ack.revision !== expectedAckRevision ||
      ack.addressId !== selectedAddress.addressId ||
      ack.addressBookVersion !== readiness.address.addressBookVersion ||
      ack.addressRevision !== currentAddressRevision ||
      ack.configurationVersion !== configurationVersion ||
      ack.configurationRevision !== configRevision ||
      ack.groupSignature !== groupSignature ||
      ack.totalFeePaise !== totalFee
    )
      issues.push(
        issue(
          'DELIVERY_CHARGE_ACKNOWLEDGMENT_REQUIRED',
          'Review and acknowledge the freshly verified delivery charges.',
        ),
      );

    const addressBook = await M.AddressBook.findOne({ customerId }).lean();
    if (
      !addressBook ||
      addressBook.__v !== readiness.address.addressBookVersion ||
      !addressBook.addresses.some((row) => row.addressId === selectedAddress.addressId)
    )
      issues.push(
        issue(
          'ADDRESS_CHANGED',
          'The saved address changed during verification. Review checkout again.',
        ),
      );
    if ((delivery?.deliveryConfigurationVersion ?? configurationVersion) !== configurationVersion)
      issues.push(
        issue(
          'DELIVERY_CONFIGURATION_CHANGED',
          'Delivery configuration changed during verification. Review checkout again.',
        ),
      );

    const fees = Object.fromEntries(
      groups.map((group) => [`${group.deliveryDate}:${group.slot}`, feePaise]),
    );
    let prepared = null;
    if (purchaseLines.length === rawLines.length && purchaseLines.length > 0) {
      try {
        prepared = prepareOrderFoundation({
          lines: purchaseLines,
          address: selectedAddress,
          customer: { customerId, name: user.name, email: user.email, mobile: user.mobile },
          cartSelection: {
            operationId: randomUUID(),
            cartId: cart.cartId,
            version: cart.__v,
            selectionDigest: digestCartValue(rawLines.map(cartLineSelection)),
          },
          paymentMethod,
          deliveryFees: fees,
          deliveryFeeStatus: Number.isSafeInteger(feePaise) ? 'verified' : 'unknown',
          taxTreatment: financialConfiguration().taxTreatment,
          taxConfigurationVersion: financialConfiguration().taxConfigurationVersion,
          identitySeed: `${cart.cartId}:${cart.__v}:${digestCartValue(rawLines.map(cartLineSelection))}`,
        });
      } catch (error) {
        issues.push(
          issue(
            'FINANCIAL_CALCULATION_UNAVAILABLE',
            'The complete purchase total could not be calculated.',
          ),
        );
      }
    }
    if (!prepared?.financial.acceptanceReady)
      issues.push(
        issue(
          'FINANCIAL_PREREQUISITES_UNRESOLVED',
          'Verified financial and tax configuration is required before purchase acceptance.',
        ),
      );

    const taxConfig = financialConfiguration();
    const deadlines = rawLines.map(orderDeadline);
    const earliestDeadlineAt = new Date(Math.min(...deadlines.map((date) => date.getTime())));
    if (now >= earliestDeadlineAt)
      issues.push(
        issue(
          'ORDERING_CLOSED',
          'The ordering deadline has passed. Checkout review does not extend cutoffs.',
        ),
      );
    if (!policy?.configured)
      issues.push(
        issue('PAYMENT_POLICY_UNCONFIGURED', 'Payment methods are not currently configured.'),
      );
    else if (!policy.onlineEnabled || !onlineProviderReady)
      issues.push(
        issue(
          'ONLINE_PAYMENT_UNAVAILABLE',
          'Online payment is unavailable until the payment provider is ready.',
        ),
      );

    const demand = prepared ? prepared.demand.variantDemand : [];
    const capacityRows = demand.length
      ? await M.CapacityAuthority.find({
          $or: demand.map(({ productId, variantId, deliveryDate }) => ({
            productId,
            variantId,
            deliveryDate,
          })),
        }).lean()
      : [];
    const limitRows = demand.length
      ? await M.CapacityLimit.find({
          $or: demand.map(({ productId, variantId, deliveryDate }) => ({
            productId,
            variantId,
            deliveryDate,
          })),
        }).lean()
      : [];
    const capacityByKey = new Map(
      capacityRows.map((row) => [`${row.productId}:${row.variantId}:${row.deliveryDate}`, row]),
    );
    const limitsByKey = new Map(
      limitRows.map((row) => [`${row.productId}:${row.variantId}:${row.deliveryDate}`, row]),
    );
    const capacitySnapshot = [];
    for (const row of demand) {
      const key = `${row.productId}:${row.variantId}:${row.deliveryDate}`;
      const authority = capacityByKey.get(key);
      const limit = limitsByKey.get(key);
      const reserved = authority?.reservedQuantity ?? 0;
      const consumed = authority?.consumedQuantity ?? 0;
      const enabled = limit?.state === 'enabled';
      const max = limit?.maxQuantity ?? null;
      capacitySnapshot.push({
        key,
        // A sparse authority record is initialized when submission begins. Treat its
        // absent pre-review state as the initial persisted version.
        authorityVersion: authority?.__v ?? 0,
        reserved,
        consumed,
        limitVersion: limit?.__v ?? null,
        limitState: limit?.state ?? null,
        maxQuantity: max,
      });
      if (enabled && reserved + consumed + row.quantity > max)
        issues.push(
          issue(
            'CAPACITY_UNAVAILABLE',
            'One or more selected products no longer have sufficient production capacity.',
            rawLines
              .filter((line) =>
                line.type === 'daily'
                  ? `${line.productId}:${line.variantId}:${line.deliveryDate}` === key
                  : false,
              )
              .map((line) => line.lineId),
          ),
        );
    }

    const requiredProductIds = [...new Set([...productData.products.keys()])];
    const weeklyIds = [
      ...new Set(rawLines.filter((line) => line.type === 'weekly').map((line) => line.packageId)),
    ];
    const comboIds = [
      ...new Set(rawLines.filter((line) => line.type === 'combo').map((line) => line.comboId)),
    ];
    const [productsNow, packagesNow, combosNow, activeOrder] = await Promise.all([
      M.Product.find({ _id: { $in: requiredProductIds } })
        .select('_id __v categoryId')
        .lean(),
      M.WeeklyMealPackage.find({ packageId: { $in: weeklyIds } })
        .select('packageId __v')
        .lean(),
      M.ComboOffer.find({ comboId: { $in: comboIds } })
        .select('comboId __v')
        .lean(),
      M.Order.findOne({ activeCustomerId: customerId })
        .select('orderId status paymentState')
        .lean(),
    ]);
    if (activeOrder)
      issues.push(
        issue(
          'PURCHASE_ALREADY_PENDING',
          'Resolve the existing pending purchase before starting another.',
        ),
      );
    const sourceVersions = {
      products: productsNow.map((row) => [String(row._id), row.__v]),
      weeklyPackages: packagesNow.map((row) => [row.packageId, row.__v]),
      combos: combosNow.map((row) => [row.comboId, row.__v]),
      ingredients: [...productData.ingredients.values()].map((row) => [String(row._id), row.__v]),
    };
    for (const product of productsNow) {
      if (product.__v !== productData.products.get(String(product._id))?.__v)
        issues.push(
          issue('CATALOG_CHANGED_DURING_REVIEW', 'Catalog details changed during checkout review.'),
        );
    }
    const revisionSnapshot = {
      customerId: String(customerId),
      cartId: cart.cartId,
      cartVersion: cart.__v,
      authStateVersion: user.authStateVersion,
      cartSelectionDigest: digestCartValue(rawLines.map(cartLineSelection)),
      addressId: selectedAddress.addressId,
      addressBookVersion: addressBook?.__v ?? 0,
      addressRevision: currentAddressRevision,
      deliveryConfigurationVersion: configurationVersion,
      deliveryConfigurationRevision: configRevision,
      paymentPolicy: policyView(policy),
      paymentMethod,
      paymentEligibility: {
        onlineConfigured: Boolean(policy?.configured && policy.onlineEnabled),
        onlineProviderReady,
        onlineAvailable: Boolean(policy?.configured && policy.onlineEnabled && onlineProviderReady),
      },
      scheduleFenceVersion: scheduleFence?.version ?? 0,
      catalogFenceVersion: hierarchyFence?.version ?? 0,
      sourceVersions,
      capacitySnapshot,
      commercialLines: prepared?.order.termsSnapshot.lines ?? [],
      financial: prepared?.financial ?? null,
      groups: fulfilmentGroupSummary(groups),
      deliveryFeePaise: feePaise,
      deliveryTotalPaise: totalFee,
      taxConfiguration: taxConfig,
    };
    const contextDigest = digestCartValue(revisionSnapshot);
    const isServiceabilityCurrent =
      delivery?.status === 'serviceable' &&
      delivery.verificationStatus === 'verified' &&
      delivery.addressBookVersion === (addressBook?.__v ?? -1) &&
      delivery.deliveryConfigurationVersion === configurationVersion &&
      currentAddressRevision === readiness.address.addressRevision;
    if (
      !isServiceabilityCurrent &&
      !issues.some((row) => row.code === 'SERVICEABILITY_VERIFICATION_REQUIRED')
    )
      issues.push(
        issue(
          'SERVICEABILITY_STALE',
          'Address or delivery settings changed during serviceability verification.',
        ),
      );
    return {
      issues,
      cart,
      user,
      readiness,
      policy,
      addressBook,
      address: selectedAddress,
      deliveryConfiguration: deliveryConfig,
      delivery,
      feePaise,
      totalFeePaise: totalFee,
      groups,
      rawLines,
      purchaseLines,
      prepared,
      demand,
      capacitySnapshot,
      sourceVersions,
      scheduleFenceVersion: scheduleFence?.version ?? 0,
      catalogFenceVersion: hierarchyFence?.version ?? 0,
      earliestDeadlineAt,
      verificationExpiresAt:
        delivery?.evaluatedAt instanceof Date
          ? new Date(delivery.evaluatedAt.getTime() + 5 * 60_000)
          : null,
      contextDigest,
      selectionDigest: revisionSnapshot.cartSelectionDigest,
      paymentPolicy: policyView(policy),
      now,
    };
  }

  function sanitizedOrder(order, submission) {
    const outcome =
      order.paymentState === 'reconciliation_required'
        ? 'reconciliation_required'
        : order.status === 'pending_payment'
          ? 'pending_payment'
          : order.status;
    return {
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      version: order.__v,
      status: order.status,
      paymentState: order.paymentState,
      paymentMethod: order.paymentMethod,
      outcome,
      totalPaise: order.termsSnapshot.financial.totalPaise,
      currency: 'INR',
      createdAt: order.createdAt,
      acceptedAt: order.acceptedAt,
      ...(submission ? { cartConsumption: submission.cartConsumption } : {}),
    };
  }

  async function recoverSubmission(customerId, keyDigest, requestDigest) {
    const existing = await M.PurchaseSubmission.findOne({ customerId, keyDigest });
    if (!existing) return null;
    if (existing.requestDigest !== requestDigest)
      throw fail(
        'This purchase idempotency key was already used with different content.',
        409,
        'PURCHASE_IDEMPOTENCY_CONFLICT',
      );
    const order = await M.Order.findOne({ orderId: existing.orderId, customerId });
    if (!order)
      throw fail('Purchase outcome is being reconciled.', 503, 'PURCHASE_OUTCOME_UNRESOLVED');
    return sanitizedOrder(order, existing);
  }

  function matchesPurchasedSelection(cart, order) {
    const protection = cart.purchaseProtection;
    const selection = order.cartSelection;
    if (
      protection?.orderId !== order.orderId ||
      protection.cartId !== selection.cartId ||
      protection.originalVersion !== selection.version ||
      protection.lines.length !== selection.lineIds.length
    )
      return false;
    const protectedLines = new Map(protection.lines.map((row) => [row.lineId, row]));
    const currentLines = new Map(cart.lines.map((row) => [row.lineId, row]));
    const selected = [];
    for (const id of selection.lineIds) {
      const reference = protectedLines.get(id);
      const line = currentLines.get(id);
      if (!reference || !line || line.quantity !== reference.quantity) return false;
      const value = cartLineSelection(line);
      if (digestCartValue(value) !== reference.digest) return false;
      selected.push(value);
    }
    return digestCartValue(selected) === selection.selectionDigest;
  }

  async function consumeCartInTransaction(session, order) {
    const current = await M.Cart.findOne({ customerId: order.customerId }).session(session);
    if (!current) return 'original_missing';
    if (current.cartId !== order.cartSelection.cartId) return 'replacement_preserved';
    if (current.purchaseProtection?.orderId !== order.orderId) return 'original_missing';
    if (!matchesPurchasedSelection(current, order)) return 'reconciliation_required';
    if (current.expiresAt <= clock()) {
      current.purchaseProtection = null;
      await current.save({ session });
      return 'original_missing';
    }
    const expected = new Set(order.cartSelection.lineIds);
    current.lines = current.lines.filter((line) => !expected.has(line.lineId));
    current.purchaseProtection = null;
    await current.save({ session });
    return 'consumed';
  }

  async function writeAcceptanceRecords(
    session,
    { order, payment, customerId, eventType, now, requestId, cartConsumption, onEventPersisted },
  ) {
    const eventKey = orderEventKey(order.orderId, eventType);
    await appendCheckoutEvent(M.PurchaseEvent, session, {
      eventKey,
      orderId: order.orderId,
      customerId,
      eventType,
      occurredAt: now,
      details: { status: order.status, paymentMethod: order.paymentMethod },
    });
    if (onEventPersisted) await onEventPersisted();
    if (
      cartConsumption === 'reconciliation_required' ||
      cartConsumption === 'original_missing' ||
      cartConsumption === 'replacement_preserved'
    ) {
      await appendCheckoutEvent(M.PurchaseEvent, session, {
        eventKey: orderEventKey(order.orderId, 'cart_consumption_exception'),
        orderId: order.orderId,
        customerId,
        eventType: 'cart_consumption_exception',
        occurredAt: now,
        details: { outcome: cartConsumption },
      });
    }
    await M.AuditLog.create(
      [
        {
          actorId: customerId,
          eventName:
            eventType === 'purchase_accepted'
              ? 'order.purchase.accepted'
              : 'order.purchase.pending',
          targetType: 'order',
          targetId: order.orderId,
          result: 'success',
          requestId,
          occurredAt: now,
          purgeAt: auditExpiry(now),
          metadata: { context: 'customer', newState: order.status },
        },
      ],
      { session },
    );
    if (payment) return payment.paymentId;
    return null;
  }

  async function acquireSharedAuthorities(session, review, { orderId, paymentMethod }) {
    const userFence = await M.User.updateOne(
      {
        _id: review.user._id,
        role: USER_ROLE.CUSTOMER,
        status: USER_STATUS.ACTIVE,
        emailVerifiedAt: { $type: 'date' },
        authStateVersion: review.user.authStateVersion,
      },
      { $inc: { purchaseFence: 1 } },
      { session },
    );
    if (userFence.modifiedCount !== 1) throw errorFor('PURCHASE_ACCOUNT_CHANGED');
    const currentScheduleFence = await M.SchedulingFence.findById('scheduling')
      .session(session)
      .lean();
    if ((currentScheduleFence?.version ?? 0) !== review.scheduleFenceVersion)
      throw errorFor('CHECKOUT_SCHEDULING_CHANGED');
    const schedulingWrite = await M.SchedulingFence.updateOne(
      { _id: 'scheduling', version: review.scheduleFenceVersion },
      { $inc: { checkoutFence: 1 } },
      { session, runValidators: true },
    );
    if (schedulingWrite.matchedCount !== 1) throw errorFor('CHECKOUT_SCHEDULING_CHANGED');
    const hierarchy = await M.CatalogHierarchyFence.findById('category-hierarchy')
      .session(session)
      .lean();
    if ((hierarchy?.version ?? 0) !== review.catalogFenceVersion)
      throw errorFor('CHECKOUT_CATALOG_CHANGED');
    const hierarchyWrite = await M.CatalogHierarchyFence.updateOne(
      { _id: 'category-hierarchy', version: review.catalogFenceVersion },
      { $inc: { checkoutFence: 1 } },
      { upsert: true, session, runValidators: true, setDefaultsOnInsert: true },
    );
    if (hierarchyWrite.matchedCount !== 1 && hierarchyWrite.upsertedCount !== 1)
      throw errorFor('CHECKOUT_CATALOG_CHANGED');

    const productIds = [
      ...new Set(
        review.purchaseLines.flatMap((line) =>
          line.type === 'daily'
            ? [String(line.product.productId)]
            : line.type === 'weekly'
              ? line.selections.map((selection) => String(selection.product.productId))
              : line.components.map((component) => String(component.product.productId)),
        ),
      ),
    ];
    const products = await M.Product.find({ _id: { $in: productIds } })
      .session(session)
      .lean();
    const expectedVersions = new Map(review.sourceVersions.products);
    if (
      products.length !== productIds.length ||
      products.some((row) => row.__v !== expectedVersions.get(String(row._id)))
    )
      throw errorFor('CHECKOUT_CATALOG_CHANGED');
    const categoryIds = [...new Set(products.map((row) => String(row.categoryId)))];
    const ingredientIds = [
      ...new Set(
        products.flatMap((product) => {
          const variantIds = new Set(
            review.purchaseLines.flatMap((line) =>
              line.type === 'daily'
                ? [line.product.variantId]
                : line.type === 'weekly'
                  ? line.selections
                      .filter(
                        (selection) => String(selection.product.productId) === String(product._id),
                      )
                      .map((selection) => selection.product.variantId)
                  : line.components
                      .filter(
                        (component) => String(component.product.productId) === String(product._id),
                      )
                      .map((component) => component.product.variantId),
            ),
          );
          return product.variants
            .filter((variant) => variantIds.has(variant.id))
            .flatMap((variant) => variant.composition.map((entry) => String(entry.ingredientId)));
        }),
      ),
    ];
    await fenceCatalogReferences({
      categoryIds,
      ingredientIds,
      incrementHierarchyVersion: false,
      session,
    });
    const expectedIngredientVersions = new Map(review.sourceVersions.ingredients);
    const ingredientsNow = ingredientIds.length
      ? await M.Ingredient.find({ _id: { $in: ingredientIds } })
          .session(session)
          .lean()
      : [];
    if (ingredientsNow.some((row) => row.__v !== expectedIngredientVersions.get(String(row._id))))
      throw errorFor('CHECKOUT_INGREDIENTS_CHANGED');
    for (const [name, Model, rows, field] of [
      ['weeklyPackages', M.WeeklyMealPackage, review.sourceVersions.weeklyPackages, 'packageId'],
      ['combos', M.ComboOffer, review.sourceVersions.combos, 'comboId'],
    ]) {
      if (!rows.length) continue;
      const actual = await Model.find({ [field]: { $in: rows.map(([id]) => id) } })
        .session(session)
        .lean();
      const versions = new Map(rows);
      if (
        actual.length !== rows.length ||
        actual.some((row) => row.__v !== versions.get(row[field]))
      )
        throw errorFor(
          name === 'weeklyPackages' ? 'CHECKOUT_WEEKLY_CHANGED' : 'CHECKOUT_COMBO_CHANGED',
        );
    }

    const addressBook = await M.AddressBook.findOne({ customerId: review.user._id }).session(
      session,
    );
    if (
      !addressBook ||
      addressBook.__v !== review.addressBook.__v ||
      !addressBook.addresses.some((row) => row.addressId === review.address.addressId)
    )
      throw errorFor('CHECKOUT_ADDRESS_CHANGED');
    const addressFence = await M.AddressBook.updateOne(
      { _id: addressBook._id, __v: addressBook.__v },
      { $inc: { checkoutFence: 1 } },
      { session },
    );
    if (addressFence.modifiedCount !== 1) throw errorFor('CHECKOUT_ADDRESS_CHANGED');

    const configuration = await M.DeliveryConfiguration.findOne({
      configurationKey: 'primary',
    }).session(session);
    if (!configuration || configuration.__v !== review.deliveryConfiguration.__v)
      throw errorFor('CHECKOUT_DELIVERY_CONFIGURATION_CHANGED');
    const deliveryFence = await M.DeliveryConfiguration.updateOne(
      { _id: configuration._id, __v: configuration.__v },
      { $inc: { checkoutFence: 1 } },
      { session },
    );
    if (deliveryFence.modifiedCount !== 1)
      throw errorFor('CHECKOUT_DELIVERY_CONFIGURATION_CHANGED');

    const policy = await M.PaymentPolicy.findById('primary').session(session);
    if (!policy || !policy.configured || policy.__v !== review.policy.__v)
      throw errorFor('CHECKOUT_PAYMENT_POLICY_CHANGED');
    const policyFence = await M.PaymentPolicy.updateOne(
      { _id: 'primary', __v: policy.__v },
      { $inc: { checkoutFence: 1 } },
      { session },
    );
    if (policyFence.modifiedCount !== 1) throw errorFor('CHECKOUT_PAYMENT_POLICY_CHANGED');
    if (paymentMethod !== 'online') throw errorFor('ONLINE_PAYMENT_REQUIRED');
    if (!policy.onlineEnabled || !onlineProviderReady) throw errorFor('ONLINE_PAYMENT_UNAVAILABLE');
    if (await M.Order.exists({ activeCustomerId: review.user._id }).session(session))
      throw errorFor('PURCHASE_ALREADY_PENDING');

    const authorityRows = review.demand.length
      ? await M.CapacityAuthority.find({
          $or: review.demand.map(({ productId, variantId, deliveryDate }) => ({
            productId,
            variantId,
            deliveryDate,
          })),
        })
          .session(session)
          .lean()
      : [];
    const limitRows = review.demand.length
      ? await M.CapacityLimit.find({
          $or: review.demand.map(({ productId, variantId, deliveryDate }) => ({
            productId,
            variantId,
            deliveryDate,
          })),
        })
          .session(session)
          .lean()
      : [];
    const authorityByKey = new Map(
      authorityRows.map((row) => [`${row.productId}:${row.variantId}:${row.deliveryDate}`, row]),
    );
    const limitByKey = new Map(
      limitRows.map((row) => [`${row.productId}:${row.variantId}:${row.deliveryDate}`, row]),
    );
    for (const expected of review.capacitySnapshot) {
      const authority = authorityByKey.get(expected.key);
      const limit = limitByKey.get(expected.key);
      const sameDemand =
        !authority ||
        (authority.reservedQuantity === expected.reserved &&
          authority.consumedQuantity === expected.consumed &&
          authority.limitEnabled === (expected.limitState === 'enabled') &&
          authority.maxQuantity === expected.maxQuantity);
      const sameLimit = (limit?.__v ?? null) === expected.limitVersion;
      const sameAuthorityRevision =
        expected.authorityVersion === null
          ? Boolean(authority && sameDemand)
          : authority?.__v === expected.authorityVersion;
      if (!sameDemand || !sameLimit || !sameAuthorityRevision)
        throw errorFor('CHECKOUT_CAPACITY_CHANGED');
    }

    const currentCart = await M.Cart.findOne({ customerId: review.user._id }).session(session);
    if (
      !currentCart ||
      currentCart.cartId !== review.cart.cartId ||
      currentCart.__v !== review.cart.__v ||
      currentCart.expiresAt <= clock()
    )
      throw errorFor('CART_VERSION_CONFLICT');
    if (
      currentCart.purchaseProtection ||
      digestCartValue(currentCart.lines.map(cartLineSelection)) !== review.selectionDigest
    )
      throw errorFor('CART_SELECTION_CHANGED');
    if (clock() >= review.earliestDeadlineAt) throw errorFor('ORDERING_CLOSED');
    const confirmations = await M.CheckoutConfirmation.findOne({
      confirmationId: review.confirmationId,
      customerId: review.user._id,
      state: 'issued',
      expiresAt: { $gt: clock() },
      earliestDeadlineAt: { $gt: clock() },
    }).session(session);
    if (!confirmations || confirmations.contextDigest !== review.contextDigest)
      throw errorFor('CHECKOUT_CONFIRMATION_STALE');
    if (!orderId) throw new TypeError('Order identity is required for purchase coordination.');
    return { currentCart, policy };
  }

  async function persistPurchase(session, review, paymentMethod, confirmation, idempotencyDigest) {
    if (paymentMethod !== 'online') throw errorFor('ONLINE_PAYMENT_REQUIRED');
    const now = clock();
    if (now >= review.earliestDeadlineAt || now >= confirmation.expiresAt)
      throw errorFor('CHECKOUT_CONFIRMATION_EXPIRED');
    const orderId = randomUUID();
    const { currentCart } = await acquireSharedAuthorities(session, review, {
      orderId,
      paymentMethod,
    });
    await afterPurchaseAuthoritiesAcquired({ orderId, paymentMethod });
    const operationId = confirmation.confirmationId;
    const numbering = await allocateOrderNumberInTransaction(session, now);
    await failureInjector('after_order_number_allocation');
    const protectedLines = review.rawLines.map((line) => ({
      lineId: line.lineId,
      quantity: line.quantity,
      digest: digestCartLine(line),
    }));
    const deadline = new Date(now.getTime() + PAYMENT_RESERVATION_WINDOW_MS);
    const preparedOrder = {
      ...review.prepared.order,
      orderId,
      operationId,
      checkoutConfirmationId: confirmation.confirmationId,
      orderNumber: numbering.orderNumber,
      createdBusinessDate: numbering.businessDate,
      customerId: review.user._id,
      status: 'pending_payment',
      paymentMethod,
      paymentState: 'pending',
      expiryQueueNextAttemptAt: deadline,
      activeCustomerId: review.user._id,
      timestamps: [{ name: 'pending_payment', at: now }],
      createdAt: now,
      updatedAt: now,
    };
    const fulfillmentDocs = review.prepared.fulfillments.map(({ sources: _sources, ...row }) => ({
      ...row,
      orderId,
      customerId: review.user._id,
      status: 'planned',
      timestamps: [{ status: 'planned', at: now }],
      createdAt: now,
      updatedAt: now,
    }));
    const { order, fulfillments } = await persistPurchaseDocuments(
      session,
      preparedOrder,
      fulfillmentDocs,
      {
        OrderModel: M.Order,
        FulfillmentModel: M.Fulfillment,
        afterWrite: failureInjector,
      },
    );
    const fulfillmentSources = capacitySourcesForFulfillments(review.prepared.fulfillments);

    let reservation = null;
    reservation = await capacityService.reserveInTransaction({
      session,
      orderId,
      operationId: randomUUID(),
      inputDemand: review.demand,
      fulfillmentSources,
      reservationStartedAt: now,
      reservationExpiresAt: deadline,
    });
    await failureInjector('after_capacity_reservation');

    const paymentId = randomUUID();
    const payment = new M.Payment({
      paymentId,
      orderId,
      customerId: review.user._id,
      method: paymentMethod,
      status: 'pending',
      currency: 'INR',
      amountPaise: review.prepared.financial.totalPaise,
      attempt: 1,
      operationId,
      createdAt: now,
      updatedAt: now,
    });
    authorizeLifecycleWrite(payment, { model: 'Payment', operation: 'purchase_creation', session });
    await payment.save({ session });
    await appendCheckoutEvent(M.PaymentEvent, session, {
      paymentId,
      orderId,
      operationId: randomUUID(),
      eventType: 'attempt_created',
      amountPaise: review.prepared.financial.totalPaise,
      currency: 'INR',
      occurredAt: now,
      source: 'backend',
    });
    await failureInjector('after_payment_persistence');

    const cartConsumption = 'protected';
    currentCart.purchaseProtection = {
      orderId,
      cartId: currentCart.cartId,
      originalVersion: currentCart.__v,
      lines: protectedLines,
      protectedAt: now,
    };
    await currentCart.save({ session });
    await failureInjector('after_cart_protection');
    const submission = new M.PurchaseSubmission({
      customerId: review.user._id,
      keyDigest: idempotencyDigest.keyDigest,
      requestDigest: idempotencyDigest.requestDigest,
      confirmationId: confirmation.confirmationId,
      orderId,
      outcome: 'pending_payment',
      cartConsumption,
    });
    authorizeLifecycleWrite(submission, {
      model: 'PurchaseSubmission',
      operation: 'purchase_creation',
      session,
    });
    await submission.save({ session });
    await failureInjector('after_submission_identity');
    confirmation.state = 'consumed';
    confirmation.consumedAt = now;
    confirmation.orderId = orderId;
    await confirmation.save({ session });
    await failureInjector('after_confirmation_consumption');

    const eventType = 'purchase_pending';
    await appendCheckoutEvent(M.PurchaseEvent, session, {
      eventKey: orderEventKey(orderId, eventType),
      orderId,
      customerId: review.user._id,
      eventType,
      occurredAt: now,
      details: { orderNumber: order.orderNumber, status: order.status, paymentMethod },
    });
    await failureInjector('after_acceptance_event');
    await M.AuditLog.create(
      [
        {
          actorId: review.user._id,
          eventName: 'order.purchase.pending',
          targetType: 'order',
          targetId: orderId,
          result: 'success',
          occurredAt: now,
          purgeAt: auditExpiry(now),
          metadata: { context: 'customer', newState: order.status },
        },
      ],
      { session },
    );
    await failureInjector('after_audit_record');
    return { order, fulfillments, payment, submission, reservation };
  }

  async function updatePaymentPolicy(input, actorId, requestId) {
    return transaction(async (session) => {
      let policy = await M.PaymentPolicy.findById('primary').session(session);
      if ((policy?.__v ?? 0) !== input.expectedVersion)
        throw fail(
          'Payment policy changed; reload and retry.',
          409,
          'PAYMENT_POLICY_VERSION_CONFLICT',
        );
      const now = clock();
      if (!policy) {
        policy = new M.PaymentPolicy({
          _id: 'primary',
          configured: true,
          onlineEnabled: input.onlineEnabled,
          updatedBy: actorId,
          checkoutFence: 0,
          __v: 1,
          createdAt: now,
          updatedAt: now,
        });
        await policy.validate();
        await M.PaymentPolicy.collection.insertOne(policy.toObject({ transform: false }), {
          session,
        });
        policy = await M.PaymentPolicy.findById('primary').session(session);
      } else {
        const policyWrite = await M.PaymentPolicy.updateOne(
          { _id: 'primary', __v: input.expectedVersion },
          {
            $set: {
              configured: true,
              onlineEnabled: input.onlineEnabled,
              updatedBy: actorId,
              updatedAt: now,
            },
            $inc: { __v: 1 },
          },
          { session, runValidators: true },
        );
        if (policyWrite.modifiedCount !== 1)
          throw fail(
            'Payment policy changed; reload and retry.',
            409,
            'PAYMENT_POLICY_VERSION_CONFLICT',
          );
        policy = await M.PaymentPolicy.findById('primary').session(session);
      }
      await M.AuditLog.create(
        [
          {
            actorId,
            eventName: 'admin.payment_policy.updated',
            targetType: 'payment',
            targetId: 'primary',
            result: 'success',
            requestId,
            occurredAt: now,
            purgeAt: auditExpiry(now),
            metadata: { context: 'admin', count: policy.__v, newState: 'configured' },
          },
        ],
        { session },
      );
      return policyView(policy);
    });
  }

  async function confirmReview(customerId, expectedCart) {
    const paymentMethod = 'online';
    const review = await buildReview(customerId, expectedCart, paymentMethod);
    const safeIssues = [
      ...new Map(
        review.issues.map((row) => [`${row.code}:${row.lineIds?.join(',') ?? ''}`, row]),
      ).values(),
    ];
    const response = {
      state: safeIssues.length ? 'not_ready' : 'ready_for_confirmation',
      blockingIssues: safeIssues,
      informationalMessages: review.readiness?.readiness?.informationalWarnings ?? [],
      cart: review.cart
        ? { cartId: review.cart.cartId, version: review.cart.__v, expiresAt: review.cart.expiresAt }
        : null,
      paymentMethod,
      paymentEligibility: {
        onlineConfigured: Boolean(review.policy?.configured && review.policy.onlineEnabled),
        onlineProviderReady,
        onlineAvailable: Boolean(
          review.policy?.configured && review.policy.onlineEnabled && onlineProviderReady,
        ),
      },
      fulfillments: fulfilmentGroupSummary(review.groups ?? []),
      financial: review.prepared?.financial ?? null,
      capacityReserved: false,
      priceLocked: false,
      cutoffExtended: false,
    };
    if (safeIssues.length) return response;
    const token = randomBytes(32).toString('base64url');
    const issuedAt = clock();
    const validity = Math.min(
      5 * 60_000,
      Math.max(0, review.earliestDeadlineAt.getTime() - issuedAt.getTime()),
      review.verificationExpiresAt
        ? Math.max(0, review.verificationExpiresAt.getTime() - issuedAt.getTime())
        : 5 * 60_000,
    );
    if (validity <= 0)
      return {
        ...response,
        state: 'not_ready',
        blockingIssues: [issue('ORDERING_CLOSED', 'The ordering deadline has passed.')],
      };
    const expiresAt = new Date(issuedAt.getTime() + validity);
    const confirmationId = randomUUID();
    await M.CheckoutConfirmation.create({
      confirmationId,
      tokenDigest: createHash('sha256').update(token).digest('hex'),
      customerId,
      cartId: review.cart.cartId,
      cartVersion: review.cart.__v,
      selectionDigest: review.selectionDigest,
      contextDigest: review.contextDigest,
      paymentMethod,
      addressId: review.address.addressId,
      addressBookVersion: review.addressBook.__v,
      deliveryConfigurationVersion: review.deliveryConfiguration.__v,
      paymentPolicyVersion: review.policy.__v,
      earliestDeadlineAt: review.earliestDeadlineAt,
      issuedAt,
      expiresAt,
    });
    return {
      ...response,
      confirmation: { confirmationId, token, issuedAt, expiresAt },
    };
  }

  async function submit(customerId, idempotencyKey, input) {
    if (!UUID.test(input.confirmationId) || typeof input.confirmationToken !== 'string')
      throw fail('Checkout confirmation is invalid.', 400, 'CHECKOUT_CONFIRMATION_INVALID');
    const keyDigest = createHash('sha256')
      .update(`${String(customerId)}:${idempotencyKey}`)
      .digest('hex');
    const tokenDigest = createHash('sha256').update(input.confirmationToken).digest('hex');
    const requestDigest = digestCartValue({ confirmationId: input.confirmationId, tokenDigest });
    const prior = await recoverSubmission(customerId, keyDigest, requestDigest);
    if (prior) return prior;
    const priorOrder = await M.Order.findOne({
      customerId,
      checkoutConfirmationId: input.confirmationId,
    });
    if (priorOrder)
      return sanitizedOrder(
        priorOrder,
        await M.PurchaseSubmission.findOne({ orderId: priorOrder.orderId }),
      );
    const confirmation = await M.CheckoutConfirmation.findOne({
      confirmationId: input.confirmationId,
      customerId,
      tokenDigest,
      state: 'issued',
    });
    if (!confirmation)
      throw fail(
        'Checkout confirmation is invalid or already used.',
        409,
        'CHECKOUT_CONFIRMATION_INVALID',
      );
    const now = clock();
    if (now >= confirmation.expiresAt || now >= confirmation.earliestDeadlineAt)
      throw fail('Checkout confirmation has expired.', 409, 'CHECKOUT_CONFIRMATION_EXPIRED');
    const review = await buildReview(
      customerId,
      { cartId: confirmation.cartId, version: confirmation.cartVersion },
      confirmation.paymentMethod,
    );
    if (review.issues.length || review.contextDigest !== confirmation.contextDigest) {
      throw fail(
        'Checkout details changed. Review checkout again before submitting.',
        409,
        'CHECKOUT_CONFIRMATION_STALE',
        { issues: review.issues },
      );
    }
    review.confirmationId = confirmation.confirmationId;
    review.user = await M.User.findById(customerId)
      .select('name email mobile emailVerifiedAt role status authStateVersion purchaseFence')
      .lean();
    review.addressBook = await M.AddressBook.findOne({ customerId }).lean();
    review.deliveryConfiguration = await M.DeliveryConfiguration.findOne({
      configurationKey: 'primary',
    }).lean();
    review.policy = await M.PaymentPolicy.findById('primary').lean();
    const digestContext = { keyDigest, requestDigest };
    await capacityService.prepareAuthorities(review.demand);
    const date = getBusinessDateTime(clock()).businessDate;
    for (const offset of [-1, 0, 1]) {
      const dateOffset = new Date(`${date}T00:00:00.000Z`);
      dateOffset.setUTCDate(dateOffset.getUTCDate() + offset);
      await ensureOrderCounter(dateOffset.toISOString().slice(0, 10));
    }
    try {
      await beforePurchaseTransaction({ customerId, confirmationId: confirmation.confirmationId });
      const result = await transaction(async (session) => {
        if (clock() >= confirmation.expiresAt || clock() >= confirmation.earliestDeadlineAt)
          throw errorFor('CHECKOUT_CONFIRMATION_EXPIRED');
        return persistPurchase(
          session,
          review,
          confirmation.paymentMethod,
          confirmation,
          digestContext,
        );
      });
      return sanitizedOrder(result.order, result.submission);
    } catch (error) {
      if (error?.hasErrorLabel?.('UnknownTransactionCommitResult')) {
        const recovered = await recoverSubmission(customerId, keyDigest, requestDigest);
        if (recovered) return recovered;
        const committedOrder = await M.Order.findOne({
          customerId,
          checkoutConfirmationId: input.confirmationId,
        });
        if (committedOrder)
          return sanitizedOrder(
            committedOrder,
            await M.PurchaseSubmission.findOne({ orderId: committedOrder.orderId }),
          );
        throw fail(
          'Purchase outcome is being reconciled. Retrieve its status before retrying.',
          503,
          'PURCHASE_OUTCOME_UNRESOLVED',
        );
      }
      if (error?.code === 11000 || error?.name === 'VersionError') {
        const recovered = await recoverSubmission(customerId, keyDigest, requestDigest);
        if (recovered) return recovered;
        const sameConfirmation = await M.Order.findOne({
          customerId,
          checkoutConfirmationId: input.confirmationId,
        });
        if (sameConfirmation)
          return sanitizedOrder(
            sameConfirmation,
            await M.PurchaseSubmission.findOne({ orderId: sameConfirmation.orderId }),
          );
        if (error.code === 11000)
          throw fail(
            'Purchase was submitted concurrently. Retrieve its status before retrying.',
            409,
            'PURCHASE_SUBMISSION_CONFLICT',
          );
      }
      throw error;
    }
  }

  async function finalizeOnline(orderId, paymentId, evidence) {
    if (
      !UUID.test(orderId) ||
      !UUID.test(paymentId) ||
      !evidence ||
      evidence.verified !== true ||
      typeof evidence.currency !== 'string' ||
      !/^[A-Z]{3}$/u.test(evidence.currency) ||
      !Number.isSafeInteger(evidence.amountPaise) ||
      !(evidence.capturedAt instanceof Date) ||
      !Number.isFinite(evidence.capturedAt.getTime()) ||
      !(evidence.verifiedAt instanceof Date) ||
      !Number.isFinite(evidence.verifiedAt.getTime())
    )
      throw fail('Trusted payment evidence is invalid.', 400, 'PAYMENT_EVIDENCE_INVALID');
    const evidenceDigest = digestCartValue({
      orderId,
      paymentId,
      evidenceId: evidence.evidenceId ?? null,
      amountPaise: evidence.amountPaise,
      currency: evidence.currency,
      capturedAt: evidence.capturedAt,
      referenceDigest: evidence.referenceDigest ?? null,
    });
    try {
      await beforeFinalizationTransaction({ orderId, paymentId });
      return await transaction(async (session) => {
        const order = await M.Order.findOne({ orderId }).session(session);
        const payment = await M.Payment.findOne({ paymentId, orderId }).session(session);
        if (!order || !payment)
          throw fail('Purchase or payment not found.', 404, 'RESOURCE_NOT_FOUND');
        if (order.status === 'confirmed' && payment.verificationEvidenceDigest === evidenceDigest)
          return sanitizedOrder(
            order,
            await M.PurchaseSubmission.findOne({ orderId }).session(session),
          );
        if (['failed', 'expired'].includes(order.status)) {
          if (!UUID.test(evidence.evidenceId ?? ''))
            throw fail(
              'Late payment evidence identity is required for terminal purchases.',
              400,
              'PAYMENT_EVIDENCE_INVALID',
            );
          const existingEvidence = await M.PaymentEvent.findOne({ evidenceDigest }).session(
            session,
          );
          if (
            existingEvidence &&
            (existingEvidence.eventType !== 'late_capture_reconciliation' ||
              existingEvidence.orderId !== orderId ||
              existingEvidence.paymentId !== paymentId)
          )
            throw fail(
              'Payment evidence identity conflicts with existing evidence.',
              409,
              'PAYMENT_EVIDENCE_CONFLICT',
            );
          if (!existingEvidence) {
            const operationId = uuidFromDigest(evidenceDigest);
            const reservation = await M.CapacityAllocation.findOne({ orderId })
              .session(session)
              .lean();
            const now = clock();
            await appendCheckoutEvent(M.PaymentEvent, session, {
              paymentId,
              orderId,
              operationId,
              eventType: 'late_capture_reconciliation',
              amountPaise: evidence.amountPaise,
              currency: evidence.currency,
              occurredAt: evidence.capturedAt,
              verifiedAt: evidence.verifiedAt,
              source: 'trusted_provider_adapter',
              reasonCode: 'CAPTURE_AFTER_TERMINAL_PURCHASE',
              evidenceType: 'late_capture',
              evidenceDigest,
              authoritativeAt: evidence.capturedAt,
              discoveredAt: now,
              reservationDeadlineAt: reservation?.reservationExpiresAt,
              terminalPurchaseState: order.status,
            });
            await appendCheckoutEvent(M.PurchaseEvent, session, {
              eventKey: orderEventKey(orderId, `late_capture:${evidenceDigest}`),
              orderId,
              customerId: order.customerId,
              eventType: 'late_payment_reconciliation_required',
              occurredAt: now,
              details: {
                paymentId,
                evidenceDigest,
                amountPaise: evidence.amountPaise,
                currency: evidence.currency,
                terminalPurchaseState: order.status,
              },
            });
            await failureInjector('after_late_payment_reconciliation');
          }
          return {
            ...sanitizedOrder(
              order,
              await M.PurchaseSubmission.findOne({ orderId }).session(session),
            ),
            reconciliationRequired: true,
            accepted: false,
          };
        }
        if (
          order.status !== 'pending_payment' ||
          !['pending', 'reconciliation_required'].includes(order.paymentState) ||
          order.paymentMethod !== 'online' ||
          !['pending', 'reconciliation_required'].includes(payment.status) ||
          order.activeCustomerId?.toString() !== order.customerId.toString()
        )
          throw fail(
            'Purchase is not eligible for online finalization.',
            409,
            'PURCHASE_STATE_CONFLICT',
          );
        if (payment.amountPaise !== evidence.amountPaise || evidence.currency !== payment.currency)
          throw fail(
            'Captured amount or currency does not match the purchase.',
            409,
            'PAYMENT_CAPTURE_MISMATCH',
          );
        const allocations = await M.CapacityAllocation.find({ orderId }).session(session).lean();
        if (!allocations.length)
          throw fail(
            'Purchase capacity reservation is unavailable.',
            409,
            'CAPACITY_ALLOCATION_NOT_FOUND',
          );
        const fulfillments = await M.Fulfillment.find({ orderId }).session(session).lean();
        await expandPurchaseSnapshots(order.toObject(), fulfillments, session, {
          materialize: false,
        });
        await capacityService.convertReservationInTransaction({
          session,
          orderId,
          operationId: randomUUID(),
          capture: {
            verified: true,
            amountPaise: evidence.amountPaise,
            currency: 'INR',
            capturedAt: evidence.capturedAt,
          },
          expectedAmountPaise: payment.amountPaise,
        });
        await failureInjector('after_finalization_capacity_conversion');
        const now = clock();
        payment.status = 'captured';
        payment.capturedAt = evidence.capturedAt;
        payment.verifiedAt = evidence.verifiedAt;
        payment.verifiedAmountPaise = evidence.amountPaise;
        payment.verifiedCurrency = 'INR';
        payment.verificationEvidenceDigest = evidenceDigest;
        authorizeLifecycleWrite(payment, {
          model: 'Payment',
          operation: 'trusted_capture',
          session,
        });
        await payment.save({ session });
        await failureInjector('after_finalization_payment_state');
        order.status = 'confirmed';
        order.paymentState = 'captured';
        order.acceptedAt = now;
        order.activeCustomerId = null;
        order.timestamps.push({ name: 'confirmed', at: now });
        authorizeLifecycleWrite(order, { model: 'Order', operation: 'online_acceptance', session });
        await order.save({ session });
        await failureInjector('after_finalization_order_confirmation');
        for (const fulfillment of fulfillments) {
          if (fulfillment.status !== 'planned')
            throw fail(
              'Pending purchase fulfillment state is inconsistent.',
              409,
              'FULFILLMENT_STATE_CONFLICT',
            );
          const activation = M.Fulfillment.updateOne(
            { _id: fulfillment._id, orderId, status: 'planned', __v: fulfillment.__v },
            {
              $set: { status: 'scheduled', updatedAt: now },
              $push: { timestamps: { status: 'scheduled', at: now } },
              $inc: { __v: 1 },
            },
            { session, runValidators: true, timestamps: false },
          );
          authorizeLifecycleWrite(activation, {
            model: 'Fulfillment',
            operation: 'planned_activation',
            session,
          });
          const activated = await activation;
          if (activated.modifiedCount !== 1)
            throw fail(
              'Pending purchase fulfillment state changed during acceptance.',
              409,
              'FULFILLMENT_STATE_CONFLICT',
            );
        }
        await failureInjector('after_finalization_fulfillment_activation');
        const submission = await M.PurchaseSubmission.findOne({ orderId }).session(session);
        const cartConsumption = await consumeCartInTransaction(session, order);
        await failureInjector('after_finalization_cart_consumption');
        if (submission) {
          submission.outcome = 'accepted';
          submission.cartConsumption = cartConsumption;
          authorizeLifecycleWrite(submission, {
            model: 'PurchaseSubmission',
            operation: 'trusted_capture',
            session,
          });
          await submission.save({ session });
        }
        await appendCheckoutEvent(M.PaymentEvent, session, {
          paymentId,
          orderId,
          operationId: randomUUID(),
          eventType: 'capture_verified',
          amountPaise: evidence.amountPaise,
          currency: 'INR',
          occurredAt: evidence.capturedAt,
          verifiedAt: evidence.verifiedAt,
          source: 'trusted_provider_adapter',
        });
        await failureInjector('after_finalization_payment_event');
        await writeAcceptanceRecords(session, {
          order,
          payment,
          customerId: order.customerId,
          eventType: 'purchase_accepted',
          now,
          cartConsumption,
          onEventPersisted: () => failureInjector('after_finalization_acceptance_event'),
        });
        await failureInjector('after_finalization_audit_record');
        return sanitizedOrder(order, submission);
      });
    } catch (error) {
      if (error?.hasErrorLabel?.('UnknownTransactionCommitResult')) {
        const committed = await M.PaymentEvent.exists({
          orderId,
          paymentId,
          evidenceDigest,
          operationId: uuidFromDigest(evidenceDigest),
          eventType: 'late_capture_reconciliation',
        });
        if (!committed) throw error;
        const order = await M.Order.findOne({ orderId, status: { $in: ['failed', 'expired'] } });
        if (!order) throw error;
        return {
          ...sanitizedOrder(order, await M.PurchaseSubmission.findOne({ orderId })),
          accepted: false,
          reconciliationRequired: true,
          recoveredCommit: true,
          idempotent: true,
        };
      }
      if (
        ![
          'PAYMENT_RESERVATION_EXPIRED',
          'PAYMENT_CAPTURE_MISMATCH',
          'PURCHASE_SNAPSHOT_INCONSISTENT',
          'CAPACITY_ALLOCATION_NOT_FOUND',
          'CAPACITY_AUTHORITY_UNAVAILABLE',
          'CAPACITY_COUNTER_DRIFT',
          'CAPACITY_ALLOCATION_CONFLICT',
          'CAPACITY_RESERVATION_CONFLICT',
          'CAPACITY_COUNTER_INVALID',
          'CAPACITY_OPERATION_CONFLICT',
        ].includes(error?.code)
      )
        throw error;
      return transaction(async (session) => {
        const order = await M.Order.findOne({ orderId }).session(session);
        const payment = await M.Payment.findOne({ paymentId, orderId }).session(session);
        if (!order || !payment)
          throw fail('Purchase or payment not found.', 404, 'RESOURCE_NOT_FOUND');
        if (order.status === 'confirmed')
          return sanitizedOrder(
            order,
            await M.PurchaseSubmission.findOne({ orderId }).session(session),
          );
        const eventOperationId = uuidFromDigest(evidenceDigest);
        const duplicateEvidence = await M.PaymentEvent.findOne({
          operationId: eventOperationId,
        }).session(session);
        if (duplicateEvidence)
          return sanitizedOrder(
            order,
            await M.PurchaseSubmission.findOne({ orderId }).session(session),
          );
        const now = clock();
        payment.status = 'reconciliation_required';
        payment.capturedAt = evidence.capturedAt;
        payment.verifiedAt = evidence.verifiedAt;
        payment.verifiedAmountPaise = evidence.amountPaise;
        payment.verifiedCurrency = evidence.currency;
        payment.verificationEvidenceDigest = evidenceDigest;
        authorizeLifecycleWrite(payment, {
          model: 'Payment',
          operation: 'payment_reconciliation',
          session,
        });
        await payment.save({ session });
        order.paymentState = 'reconciliation_required';
        order.timestamps.push({ name: 'payment_reconciliation_required', at: now });
        authorizeLifecycleWrite(order, {
          model: 'Order',
          operation: 'payment_reconciliation',
          session,
        });
        await order.save({ session });
        await appendCheckoutEvent(M.PaymentEvent, session, {
          paymentId,
          orderId,
          operationId: eventOperationId,
          eventType: 'capture_observed',
          amountPaise: evidence.amountPaise,
          currency: evidence.currency,
          occurredAt: evidence.capturedAt,
          verifiedAt: evidence.verifiedAt,
          source: 'trusted_provider_adapter',
          reasonCode: error.code,
        });
        const eventKey = orderEventKey(orderId, 'payment_reconciliation_required');
        if (!(await M.PurchaseEvent.exists({ eventKey }).session(session)))
          await appendCheckoutEvent(M.PurchaseEvent, session, {
            eventKey,
            orderId,
            customerId: order.customerId,
            eventType: 'payment_reconciliation_required',
            occurredAt: now,
            details: { paymentId, reasonCode: error.code },
          });
        await M.AuditLog.create(
          [
            {
              actorId: null,
              eventName: 'order.payment.capture_exception',
              targetType: 'order',
              targetId: orderId,
              result: 'failure',
              occurredAt: now,
              purgeAt: auditExpiry(now),
              metadata: { reasonCode: error.code, newState: 'reconciliation_required' },
            },
          ],
          { session },
        );
        return sanitizedOrder(
          order,
          await M.PurchaseSubmission.findOne({ orderId }).session(session),
        );
      });
    }
  }

  async function markOnlineOutcomeUncertain(
    orderId,
    paymentId,
    operationId,
    { reasonCode = 'PAYMENT_OUTCOME_UNCERTAIN', auditActorId } = {},
  ) {
    if (!UUID.test(orderId) || !UUID.test(paymentId) || !UUID.test(operationId))
      throw fail('Payment reconciliation identity is invalid.', 400, 'PAYMENT_EVIDENCE_INVALID');
    return transaction(async (session) => {
      const order = await M.Order.findOne({ orderId }).session(session);
      const payment = await M.Payment.findOne({ paymentId, orderId }).session(session);
      if (!order || !payment)
        throw fail('Purchase or payment not found.', 404, 'RESOURCE_NOT_FOUND');
      const priorEvent = await M.PaymentEvent.findOne({ operationId }).session(session);
      if (priorEvent)
        return sanitizedOrder(
          order,
          await M.PurchaseSubmission.findOne({ orderId }).session(session),
        );
      if (order.paymentState === 'reconciliation_required')
        return sanitizedOrder(
          order,
          await M.PurchaseSubmission.findOne({ orderId }).session(session),
        );
      if (order.status !== 'pending_payment')
        return sanitizedOrder(
          order,
          await M.PurchaseSubmission.findOne({ orderId }).session(session),
        );
      order.paymentState = 'reconciliation_required';
      order.timestamps.push({ name: 'payment_reconciliation_required', at: clock() });
      authorizeLifecycleWrite(order, { model: 'Order', operation: 'payment_uncertain', session });
      await order.save({ session });
      payment.status = 'reconciliation_required';
      authorizeLifecycleWrite(payment, {
        model: 'Payment',
        operation: 'payment_uncertain',
        session,
      });
      await payment.save({ session });
      await appendCheckoutEvent(M.PaymentEvent, session, {
        paymentId,
        orderId,
        operationId,
        eventType: 'reconciliation_required',
        occurredAt: clock(),
        source: 'backend',
        reasonCode,
      });
      await appendCheckoutEvent(M.PurchaseEvent, session, {
        eventKey: orderEventKey(orderId, 'payment_reconciliation_required'),
        orderId,
        customerId: order.customerId,
        eventType: 'payment_reconciliation_required',
        occurredAt: clock(),
        details: { paymentId, reasonCode },
      });
      await M.AuditLog.create(
        [
          {
            actorId: auditActorId === undefined ? order.customerId : auditActorId,
            eventName: 'order.payment.reconciliation_required',
            targetType: 'order',
            targetId: orderId,
            result: 'success',
            occurredAt: clock(),
            purgeAt: auditExpiry(clock()),
            metadata: { newState: 'reconciliation_required', reasonCode },
          },
        ],
        { session },
      );
      return sanitizedOrder(
        order,
        await M.PurchaseSubmission.findOne({ orderId }).session(session),
      );
    });
  }

  async function resolveUnpaidPurchase({ orderId, paymentId, operationId, evidence }) {
    if (
      !UUID.test(orderId ?? '') ||
      !UUID.test(paymentId ?? '') ||
      !UUID.test(operationId ?? '') ||
      !evidence ||
      !UUID.test(evidence.evidenceId ?? '') ||
      !['definitive_no_capture', 'no_external_attempt'].includes(evidence.type) ||
      !(evidence.authoritativeAt instanceof Date) ||
      !Number.isFinite(evidence.authoritativeAt.getTime())
    )
      throw fail('Trusted unpaid resolution evidence is invalid.', 400, 'PAYMENT_EVIDENCE_INVALID');
    const inputDigest = digestCartValue({
      orderId,
      paymentId,
      operationId,
      evidenceId: evidence.evidenceId,
      type: evidence.type,
      providerAttemptId: evidence.providerAttemptId ?? null,
      authoritativeAt: evidence.authoritativeAt,
    });
    const prior = await M.PaymentEvent.findOne({ operationId }).lean();
    if (prior) {
      if (
        prior.orderId !== orderId ||
        prior.paymentId !== paymentId ||
        prior.evidenceDigest !== inputDigest ||
        prior.eventType !== 'purchase_resolved_unpaid'
      )
        throw fail('Resolution operation identity was reused.', 409, 'OPERATION_CONFLICT');
      const order = await M.Order.findOne({ orderId });
      if (!order) throw fail('Purchase not found.', 404, 'RESOURCE_NOT_FOUND');
      return {
        ...sanitizedOrder(
          order,
          await M.PurchaseSubmission.findOne({ orderId, customerId: order.customerId }),
        ),
        idempotent: true,
      };
    }
    try {
      await beforePurchaseResolutionTransaction({ orderId, paymentId, operationId });
      return await transaction(async (session) => {
        const existing = await M.PaymentEvent.findOne({ operationId }).session(session);
        if (existing) {
          if (
            existing.orderId !== orderId ||
            existing.paymentId !== paymentId ||
            existing.evidenceDigest !== inputDigest ||
            existing.eventType !== 'purchase_resolved_unpaid'
          )
            throw fail('Resolution operation identity was reused.', 409, 'OPERATION_CONFLICT');
          const existingOrder = await M.Order.findOne({ orderId }).session(session);
          return {
            ...sanitizedOrder(
              existingOrder,
              await M.PurchaseSubmission.findOne({ orderId }).session(session),
            ),
            idempotent: true,
          };
        }
        const order = await M.Order.findOne({ orderId }).session(session);
        const payment = await M.Payment.findOne({ paymentId, orderId }).session(session);
        if (!order || !payment)
          throw fail('Purchase or payment not found.', 404, 'RESOURCE_NOT_FOUND');
        if (
          order.status !== 'pending_payment' ||
          !['pending', 'reconciliation_required'].includes(order.paymentState) ||
          payment.method !== 'online' ||
          !['pending', 'reconciliation_required'].includes(payment.status)
        )
          throw fail(
            'Purchase is not eligible for unpaid resolution.',
            409,
            'PURCHASE_STATE_CONFLICT',
          );
        const allocations = await M.CapacityAllocation.find({ orderId }).session(session).lean();
        if (!allocations.length)
          throw fail(
            'Purchase reservations are unavailable.',
            409,
            'CAPACITY_ALLOCATION_NOT_FOUND',
          );
        const deadlines = allocations.map((row) => row.reservationExpiresAt?.getTime());
        if (
          deadlines.some((deadline) => !Number.isFinite(deadline)) ||
          new Set(deadlines).size !== 1
        )
          throw fail(
            'Purchase reservation deadlines do not reconcile.',
            409,
            'CAPACITY_SOURCE_DRIFT',
          );
        const reservationDeadlineAt = allocations[0].reservationExpiresAt;
        const decisionAt = clock();
        if (evidence.authoritativeAt > decisionAt)
          throw fail(
            'Payment evidence timestamp is in the future.',
            409,
            'PAYMENT_EVIDENCE_INVALID',
          );
        const paymentEvents = await M.PaymentEvent.find({ paymentId }).session(session).lean();
        if (
          paymentEvents.some((event) =>
            ['capture_observed', 'capture_verified', 'late_capture_reconciliation'].includes(
              event.eventType,
            ),
          )
        )
          throw fail(
            'Payment capture evidence prevents unpaid reservation release.',
            409,
            'PAYMENT_OUTCOME_UNRESOLVED',
          );
        let source = 'backend';
        if (evidence.type === 'no_external_attempt') {
          if (
            decisionAt < reservationDeadlineAt ||
            payment.status !== 'pending' ||
            paymentEvents.some(
              (event) =>
                event.eventType === 'reconciliation_required' ||
                (event.eventType === 'attempt_created' &&
                  event.source === 'trusted_provider_adapter'),
            )
          )
            throw fail(
              'An attempt or uncertain outcome still requires reconciliation.',
              409,
              'PAYMENT_OUTCOME_UNRESOLVED',
            );
        } else {
          const providerAttempts = paymentEvents.filter(
            (event) =>
              event.eventType === 'attempt_created' && event.source === 'trusted_provider_adapter',
          );
          const matchingAttempt = providerAttempts.some(
            (event) =>
              event.providerAttemptId === evidence.providerAttemptId &&
              event.amountPaise === payment.amountPaise &&
              event.currency === payment.currency,
          );
          if (
            evidence.source !== 'trusted_provider_adapter' ||
            typeof evidence.providerAttemptId !== 'string' ||
            evidence.providerAttemptId.length < 1 ||
            !matchingAttempt ||
            providerAttempts.length !== payment.attempt ||
            paymentEvents.filter(
              (event) =>
                event.eventType === 'failure_observed' &&
                event.source === 'trusted_provider_adapter' &&
                event.providerAttemptId === evidence.providerAttemptId &&
                event.amountPaise === payment.amountPaise &&
                event.currency === payment.currency,
            ).length !== 1
          )
            throw fail(
              'Definitive failure evidence does not resolve every provider attempt.',
              409,
              'PAYMENT_OUTCOME_UNRESOLVED',
            );
          source = 'trusted_provider_adapter';
        }
        const fulfillmentRows = await M.Fulfillment.find({ orderId }).session(session).lean();
        const sourceFulfillmentIds = new Set(
          allocations.flatMap((allocation) =>
            (allocation.fulfillmentSources ?? []).map((item) => item.fulfillmentId),
          ),
        );
        if (
          !fulfillmentRows.length ||
          fulfillmentRows.some((row) => row.status !== 'planned') ||
          fulfillmentRows.length !== sourceFulfillmentIds.size ||
          fulfillmentRows.some((row) => !sourceFulfillmentIds.has(row.fulfillmentId))
        )
          throw fail(
            'Planned fulfillment reservations do not reconcile.',
            409,
            'CAPACITY_SOURCE_DRIFT',
          );
        const terminalState = evidence.type === 'no_external_attempt' ? 'expired' : 'failed';
        const capacityOperation = evidence.type === 'no_external_attempt' ? 'expire' : 'release';
        await expandPurchaseSnapshots(order.toObject(), fulfillmentRows, session, {
          materialize: false,
        });
        if (capacityOperation === 'expire')
          await capacityService.expireReservationInTransaction({
            session,
            orderId,
            operationId,
            decisionAt,
            paymentOutcome: 'definitive_no_capture',
          });
        else
          await capacityService.releaseReservationInTransaction({
            session,
            orderId,
            operationId,
            decisionAt,
            paymentOutcome: 'definitive_no_capture',
          });
        await failureInjector('after_purchase_capacity_release');
        payment.status = 'failed';
        authorizeLifecycleWrite(payment, {
          model: 'Payment',
          operation: 'purchase_resolution',
          session,
        });
        await payment.save({ session });
        await failureInjector('after_purchase_payment_resolution');
        order.status = terminalState;
        order.paymentState = 'failed';
        order.activeCustomerId = null;
        order.timestamps.push({ name: terminalState, at: decisionAt });
        authorizeLifecycleWrite(order, {
          model: 'Order',
          operation: 'purchase_resolution',
          session,
        });
        await order.save({ session });
        await failureInjector('after_purchase_parent_resolution');
        for (const fulfillment of fulfillmentRows) {
          const query = M.Fulfillment.updateOne(
            { _id: fulfillment._id, orderId, status: 'planned', __v: fulfillment.__v },
            {
              $set: { status: 'voided', updatedAt: decisionAt },
              $push: { timestamps: { status: 'voided', at: decisionAt } },
              $inc: { __v: 1 },
            },
            { session, runValidators: true, timestamps: false },
          );
          authorizeLifecycleWrite(query, {
            model: 'Fulfillment',
            operation: 'purchase_resolution',
            session,
          });
          const result = await query;
          if (result.modifiedCount !== 1)
            throw fail(
              'Planned fulfillment changed during purchase resolution.',
              409,
              'FULFILLMENT_STATE_CONFLICT',
            );
        }
        await failureInjector('after_purchase_fulfillment_resolution');
        const cart = await M.Cart.findOne({ customerId: order.customerId }).session(session);
        let cartOutcome = 'original_missing';
        if (cart) {
          if (cart.cartId !== order.cartSelection.cartId) cartOutcome = 'replacement_preserved';
          else if (!matchesPurchasedSelection(cart, order))
            throw fail(
              'Protected cart state does not match the pending purchase.',
              409,
              'CART_PROTECTION_CONFLICT',
            );
          else {
            cart.purchaseProtection = null;
            cart.deliveryVerification = null;
            cart.deliveryChargeAcknowledgment = null;
            await cart.save({ session });
            cartOutcome = 'released';
          }
        }
        await failureInjector('after_purchase_cart_release');
        const submission = await M.PurchaseSubmission.findOne({
          orderId,
          customerId: order.customerId,
        }).session(session);
        if (submission) {
          submission.outcome = terminalState;
          submission.cartConsumption = cartOutcome;
          authorizeLifecycleWrite(submission, {
            model: 'PurchaseSubmission',
            operation: 'purchase_resolution',
            session,
          });
          await submission.save({ session });
        }
        await appendCheckoutEvent(M.PaymentEvent, session, {
          paymentId,
          orderId,
          operationId,
          eventType: 'purchase_resolved_unpaid',
          occurredAt: decisionAt,
          source,
          reasonCode:
            terminalState === 'expired'
              ? 'RESERVATION_EXPIRED_NO_ATTEMPT'
              : 'PAYMENT_DEFINITIVELY_FAILED',
          evidenceType: evidence.type,
          evidenceDigest: inputDigest,
          providerAttemptId: evidence.providerAttemptId,
          authoritativeAt: evidence.authoritativeAt,
          discoveredAt: decisionAt,
          reservationDeadlineAt,
          terminalPurchaseState: terminalState,
        });
        await failureInjector('after_purchase_resolution_event');
        const eventType = terminalState === 'expired' ? 'purchase_expired' : 'purchase_failed';
        await appendCheckoutEvent(M.PurchaseEvent, session, {
          eventKey: orderEventKey(orderId, eventType),
          orderId,
          customerId: order.customerId,
          eventType,
          occurredAt: decisionAt,
          details: {
            paymentId,
            operationId,
            evidenceType: evidence.type,
            cartOutcome,
          },
        });
        await M.AuditLog.create(
          [
            {
              actorId: null,
              eventName: `order.purchase.${terminalState}`,
              targetType: 'order',
              targetId: orderId,
              result: 'success',
              occurredAt: decisionAt,
              purgeAt: auditExpiry(decisionAt),
              reasonCode: terminalState === 'expired' ? 'PURCHASE_EXPIRED' : 'PAYMENT_FAILED',
              metadata: {
                reasonCode:
                  evidence.type === 'no_external_attempt'
                    ? 'NO_EXTERNAL_ATTEMPT'
                    : 'DEFINITIVE_NO_CAPTURE',
              },
            },
          ],
          { session },
        );
        await failureInjector('after_purchase_resolution_audit');
        return {
          ...sanitizedOrder(order, submission),
          reservationReleased: true,
          reconciliationRequired: false,
          idempotent: false,
        };
      });
    } catch (error) {
      if (!error?.hasErrorLabel?.('UnknownTransactionCommitResult')) throw error;
      const committed = await M.PaymentEvent.findOne({
        operationId,
        eventType: 'purchase_resolved_unpaid',
      }).lean();
      if (!committed || committed.evidenceDigest !== inputDigest) throw error;
      const order = await M.Order.findOne({ orderId });
      return {
        ...sanitizedOrder(order, await M.PurchaseSubmission.findOne({ orderId })),
        reservationReleased: true,
        reconciliationRequired: false,
        idempotent: true,
        recoveredCommit: true,
      };
    }
  }

  async function processDuePurchases({ batchSize = 25 } = {}) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100)
      throw fail('Expiry batch size is invalid.', 400, 'INVALID_EXPIRY_BATCH_SIZE');
    const now = clock();
    const dueFilter = {
      status: 'pending_payment',
      paymentState: { $in: ['pending', 'captured', 'failed'] },
    };
    const due = await M.Order.find({
      ...dueFilter,
      expiryQueueNextAttemptAt: { $lte: now },
    })
      .sort({ expiryQueueNextAttemptAt: 1, createdAt: 1, _id: 1 })
      .limit(batchSize)
      .select('orderId createdAt')
      .lean();
    // Old pending purchases predate the persisted queue timestamp. Drain this bounded legacy
    // branch after timestamp-indexed work so deployment does not strand existing purchases.
    if (due.length < batchSize) {
      const legacy = await M.Order.find({
        ...dueFilter,
        expiryQueueNextAttemptAt: null,
        createdAt: { $lte: new Date(now.getTime() - PAYMENT_RESERVATION_WINDOW_MS) },
      })
        .sort({ createdAt: 1, _id: 1 })
        .limit(batchSize - due.length)
        .select('orderId createdAt')
        .lean();
      const seen = new Set(due.map((row) => row.orderId));
      due.push(...legacy.filter((row) => !seen.has(row.orderId)));
    }
    const results = [];
    for (const order of due) {
      const allocation = await M.CapacityAllocation.findOne({
        orderId: order.orderId,
        reservationExpiresAt: { $lte: now },
        reservedQuantity: { $gt: 0 },
      })
        .select('reservationExpiresAt')
        .lean();
      if (!allocation) {
        await deferDuePurchase(order.orderId, 'CAPACITY_ALLOCATION_NOT_FOUND', 'capacity_drift');
        results.push({
          orderId: order.orderId,
          outcome: 'deferred',
          reasonCode: 'CAPACITY_ALLOCATION_NOT_FOUND',
        });
        continue;
      }
      const payment = await M.Payment.findOne({ orderId: order.orderId, method: 'online' }).lean();
      if (!payment) {
        await deferDuePurchase(order.orderId, 'PAYMENT_RECORD_MISSING', 'resolution_blocked');
        results.push({
          orderId: order.orderId,
          outcome: 'deferred',
          reasonCode: 'PAYMENT_RECORD_MISSING',
        });
        continue;
      }
      const evidenceRows = await M.PaymentEvent.find({ paymentId: payment.paymentId })
        .select('eventType source providerAttemptId')
        .limit(100)
        .lean();
      if (
        payment.status !== 'pending' ||
        evidenceRows.some(
          (event) =>
            ['capture_observed', 'capture_verified', 'reconciliation_required'].includes(
              event.eventType,
            ) ||
            (event.eventType === 'attempt_created' && event.source === 'trusted_provider_adapter'),
        )
      ) {
        const reasonCode =
          evidenceRows.some((event) => event.eventType === 'attempt_created') ||
          payment.status === 'reconciliation_required'
            ? 'PAYMENT_ATTEMPT_UNRESOLVED'
            : 'PAYMENT_STATE_REQUIRES_RECONCILIATION';
        const operationId = uuidFromDigest(
          digestCartValue({
            orderId: order.orderId,
            paymentId: payment.paymentId,
            reasonCode,
            deadline: allocation.reservationExpiresAt,
          }),
        );
        await markOnlineOutcomeUncertain(order.orderId, payment.paymentId, operationId, {
          reasonCode,
          auditActorId: null,
        });
        results.push({ orderId: order.orderId, outcome: 'payment_reconciliation_pending' });
        continue;
      }
      const evidenceId = uuidFromDigest(
        digestCartValue({
          orderId: order.orderId,
          paymentId: payment.paymentId,
          deadline: allocation.reservationExpiresAt,
        }),
      );
      try {
        const resolution = await resolveUnpaidPurchase({
          orderId: order.orderId,
          paymentId: payment.paymentId,
          operationId: evidenceId,
          evidence: {
            evidenceId,
            type: 'no_external_attempt',
            authoritativeAt: now,
          },
        });
        results.push({
          orderId: order.orderId,
          outcome: resolution.status,
          idempotent: resolution.idempotent,
        });
      } catch (error) {
        const reasonCode = error.code ?? error.name ?? 'RESOLUTION_FAILED';
        const capacityDrift = [
          'CAPACITY_SOURCE_DRIFT',
          'CAPACITY_COUNTER_DRIFT',
          'CAPACITY_ALLOCATION_NOT_FOUND',
          'CAPACITY_AUTHORITY_UNAVAILABLE',
          'CAPACITY_RESERVATION_CONFLICT',
          'CAPACITY_OPERATION_CONFLICT',
          'CAPACITY_COUNTER_INVALID',
        ].includes(reasonCode);
        const transientInfrastructure =
          error.hasErrorLabel?.('TransientTransactionError') ||
          error.hasErrorLabel?.('RetryableWriteError') ||
          ['MongoNetworkError', 'MongoServerSelectionError', 'MongoPoolClearedError'].includes(
            error.name,
          );
        await deferDuePurchase(
          order.orderId,
          String(reasonCode).slice(0, 64),
          capacityDrift
            ? 'capacity_drift'
            : transientInfrastructure
              ? 'transient_infrastructure'
              : 'resolution_blocked',
        );
        results.push({
          orderId: order.orderId,
          outcome: 'deferred',
          reasonCode,
        });
      }
    }
    return { scannedAllocations: due.length, processedPurchases: results.length, results };
  }

  async function deferDuePurchase(orderId, reasonCode, deferralClass = 'resolution_blocked') {
    return transaction(async (session) => {
      const order = await M.Order.findOne({ orderId }).session(session);
      if (!order || order.status !== 'pending_payment') return false;
      const now = clock();
      const firstDeferral = order.expiryQueueState !== 'deferred';
      const attemptCount = Math.min((order.expiryQueueAttemptCount ?? 0) + 1, 255);
      const retryDelay = Math.min(
        EXPIRY_RETRY_BASE_MS * 2 ** Math.min(attemptCount - 1, 4),
        EXPIRY_RETRY_MAX_MS,
      );
      order.expiryQueueState = 'deferred';
      order.expiryQueueNextAttemptAt = new Date(now.getTime() + retryDelay);
      order.expiryQueueAttemptCount = attemptCount;
      order.expiryQueueDeferralClass = deferralClass;
      order.expiryQueueReasonCode = reasonCode;
      order.expiryQueueDeferredAt = now;
      authorizeLifecycleWrite(order, {
        model: 'Order',
        operation: 'purchase_expiry_queue',
        session,
      });
      await order.save({ session });
      const eventKey = orderEventKey(orderId, 'purchase_expiry_deferred');
      if (firstDeferral && !(await M.PurchaseEvent.exists({ eventKey }).session(session)))
        await appendCheckoutEvent(M.PurchaseEvent, session, {
          eventKey,
          orderId,
          customerId: order.customerId,
          eventType: 'purchase_expiry_deferred',
          occurredAt: now,
          details: { reasonCode },
        });
      if (firstDeferral)
        await M.AuditLog.create(
          [
            {
              actorId: null,
              eventName: 'order.purchase.expiry_deferred',
              targetType: 'order',
              targetId: orderId,
              result: 'failure',
              occurredAt: now,
              purgeAt: auditExpiry(now),
              metadata: { reasonCode },
            },
          ],
          { session },
        );
      return true;
    });
  }

  async function getOwned(customerId, orderId) {
    const order = await M.Order.findOne({ orderId, customerId });
    if (!order) throw fail('Purchase not found.', 404, 'RESOURCE_NOT_FOUND');
    const submission = await M.PurchaseSubmission.findOne({ orderId, customerId });
    const [
      purchase,
      cancellations,
      adjustments,
      refundObligations,
      fulfillments,
      collectionEvents,
      operationalEvents,
      payment,
      paymentEvents,
      capacityAllocations,
    ] = await Promise.all([
      Promise.resolve(sanitizedOrder(order, submission)),
      M.Cancellation.find({ orderId }).sort({ occurredAt: 1 }).limit(500).lean(),
      M.FinancialAdjustment.find({ orderId }).sort({ occurredAt: 1 }).limit(500).lean(),
      M.RefundObligation.find({ orderId }).sort({ createdAt: 1 }).limit(500).lean(),
      M.Fulfillment.find({ orderId })
        .sort({ deliveryDate: 1, slot: 1 })
        .limit(MAX_ORDER_FULFILLMENTS + 1)
        .lean(),
      M.CodCollection.find({ orderId })
        .sort({ collectionId: 1, collectionVersion: 1 })
        .limit(500)
        .lean(),
      M.FulfillmentEvent.find({
        orderId,
        eventType: {
          $in: [
            'delivery_failure',
            'delivery_retry',
            'delivery_closure',
            'delivery_financial_resolution',
          ],
        },
      })
        .sort({ occurredAt: -1 })
        .limit(100)
        .lean(),
      M.Payment.findOne({ orderId }).lean(),
      M.PaymentEvent.find({
        orderId,
        eventType: { $in: ['late_capture_reconciliation', 'purchase_resolved_unpaid'] },
      })
        .sort({ occurredAt: -1 })
        .limit(100)
        .lean(),
      M.CapacityAllocation.find({ orderId })
        .select('reservationExpiresAt reservedQuantity consumedQuantity releasedQuantity')
        .limit(500)
        .lean(),
    ]);
    if (fulfillments.length > MAX_ORDER_FULFILLMENTS)
      throw fail(
        'Purchase detail exceeds its supported history bound.',
        409,
        'PURCHASE_SNAPSHOT_INCONSISTENT',
      );
    const historical = await expandPurchaseSnapshots(order, fulfillments, null);
    const cancelledByLine = new Map();
    for (const cancellation of cancellations) {
      for (const change of cancellation.changes.lineChanges ?? []) {
        const state = cancelledByLine.get(change.lineId) ?? { quantity: 0, dates: new Map() };
        state.quantity += change.quantity;
        for (const date of change.weeklyDates ?? [])
          state.dates.set(
            date.deliveryDate,
            (state.dates.get(date.deliveryDate) ?? 0) + date.quantity,
          );
        cancelledByLine.set(change.lineId, state);
      }
    }
    const collectionSummaries = fulfillments.map((fulfillment) => {
      const events = collectionEvents.filter(
        (item) => item.fulfillmentId === fulfillment.fulfillmentId,
      );
      const byCollection = new Map();
      for (const event of events) {
        if (event.eventType === 'collection_recorded')
          byCollection.set(event.collectionId, event.amountPaise);
        if (event.eventType === 'collection_corrected')
          byCollection.set(event.collectionId, event.correctedAmountPaise);
      }
      const collectedPaise = [...byCollection.values()].reduce(checkedAdd, 0);
      const adjustedDown = adjustments.reduce((sum, item) => {
        const allocation = item.allocations.find(
          (row) => row.fulfillmentId === fulfillment.fulfillmentId,
        );
        return checkedAdd(sum, allocation?.codObligationReductionPaise ?? 0);
      }, 0);
      const expectedPaise =
        order.paymentMethod === 'cod'
          ? Math.max(0, fulfillment.financialAllocation.codDuePaise - adjustedDown)
          : 0;
      return {
        fulfillmentId: fulfillment.fulfillmentId,
        deliveryDate: fulfillment.deliveryDate,
        slot: fulfillment.slot,
        status: fulfillment.status,
        deliveryDetails: {
          recipientName:
            fulfillment.effectiveDeliveryDetails?.recipientName ??
            fulfillment.address.recipientName,
          recipientMobile:
            fulfillment.effectiveDeliveryDetails?.recipientMobile ??
            fulfillment.address.recipientMobile,
          landmark:
            fulfillment.effectiveDeliveryDetails?.landmark ?? fulfillment.address.landmark ?? '',
          deliveryInstructions:
            fulfillment.effectiveDeliveryDetails?.deliveryInstructions ??
            fulfillment.address.deliveryInstructions ??
            '',
        },
        expectedPaise,
        collectedPaise,
        outstandingPaise: Math.max(0, expectedPaise - collectedPaise),
        overcollectionPaise: Math.max(0, collectedPaise - expectedPaise),
      };
    });
    const cancellation = {
      originalPayablePaise: order.termsSnapshot.financial.totalPaise,
      adjustedPayablePaise: checkedSubtract(
        order.termsSnapshot.financial.totalPaise,
        adjustments.reduce((sum, item) => checkedAdd(sum, item.payableReductionPaise), 0),
      ),
      ...(order.paymentMethod === 'cod'
        ? {
            codOutstandingPaise: collectionSummaries.reduce(
              (sum, item) => checkedAdd(sum, item.outstandingPaise),
              0,
            ),
          }
        : {}),
      parentStatus: order.status,
      lines: order.termsSnapshot.lines.map((line) => {
        const cancelled = cancelledByLine.get(line.lineId) ?? { quantity: 0, dates: new Map() };
        const weekly = line.type === 'weekly';
        const remainingByDate = weekly
          ? line.selections.map((selection) => ({
              deliveryDate: selection.deliveryDate,
              quantity: line.quantity - (cancelled.dates.get(selection.deliveryDate) ?? 0),
            }))
          : [];
        const fullyCancelledWeeklyQuantity = weekly
          ? Math.min(...remainingByDate.map((item) => line.quantity - item.quantity))
          : 0;
        return {
          lineId: line.lineId,
          originalQuantity: line.quantity,
          cancelledQuantity: weekly ? fullyCancelledWeeklyQuantity : cancelled.quantity,
          remainingQuantity: weekly
            ? line.quantity - fullyCancelledWeeklyQuantity
            : line.quantity - cancelled.quantity,
          ...(weekly
            ? {
                availableCompletePackageQuantity: Math.min(
                  ...remainingByDate.map((item) => item.quantity),
                ),
                remainingByDate,
              }
            : {}),
        };
      }),
      ...(order.paymentMethod === 'cod'
        ? {
            fulfillmentAdjustments: adjustments.flatMap((item) =>
              item.allocations.map((allocation) => ({
                fulfillmentId: allocation.fulfillmentId,
                codObligationReductionPaise: allocation.codObligationReductionPaise,
                remainingCodObligationPaise: allocation.remainingCodObligationPaise,
              })),
            ),
            collections: collectionSummaries,
          }
        : {}),
      refundObligations: refundObligations.map((item) => ({
        status: item.status,
        source: item.source,
        amountPaise: item.amountPaise,
        currency: item.currency,
        allocations: item.allocations,
      })),
      fulfillmentStates: collectionSummaries.map(
        ({ fulfillmentId, deliveryDate, slot, status, deliveryDetails }) => ({
          fulfillmentId,
          deliveryDate,
          slot,
          status,
          deliveryDetails,
        }),
      ),
      deliveryOutcomes: operationalEvents.map((event) => ({
        fulfillmentId: event.fulfillmentId,
        ...(event.customerSafeReason ? { reason: event.customerSafeReason } : {}),
        occurredAt: event.occurredAt,
        ...(event.attemptNumber ? { attemptNumber: event.attemptNumber } : {}),
        resultingStatus: event.resultingStatus,
        financialReconciliation: event.financialReconciliation,
        financialTreatment: event.financialTreatment,
        adjustmentPaise: event.adjustmentPaise,
        ...(event.eventType === 'delivery_closure'
          ? {
              reason:
                event.responsibility === 'greenmince'
                  ? 'Delivery could not be completed. Your refund is pending.'
                  : 'Delivery could not be completed. Your payment outcome is under review.',
            }
          : {}),
      })),
    };
    const cancellationByLine = new Map(cancellation.lines.map((line) => [line.lineId, line]));
    return {
      ...purchase,
      payment: {
        status: payment?.status ?? order.paymentState,
        verifiedCapturedPaise: payment?.verifiedAmountPaise ?? null,
        currency: payment?.verifiedCurrency ?? payment?.currency ?? 'INR',
        pendingRefundPaise: refundObligations.reduce(
          (sum, item) => checkedAdd(sum, item.amountPaise),
          0,
        ),
        actualRefundedPaise: 0,
      },
      reservation: {
        expiresAt: capacityAllocations[0]?.reservationExpiresAt ?? null,
        windowEnded: Boolean(
          capacityAllocations[0]?.reservationExpiresAt &&
          capacityAllocations[0].reservationExpiresAt <= clock(),
        ),
        state:
          order.status !== 'pending_payment'
            ? order.status
            : order.paymentState === 'reconciliation_required'
              ? 'payment_reconciliation_pending'
              : 'payment_pending',
      },
      latePaymentReconciliation: paymentEvents
        .filter((event) => event.eventType === 'late_capture_reconciliation')
        .map((event) => ({
          status: 'pending_reconciliation',
          amountPaise: event.amountPaise,
          currency: event.currency,
          capturedAt: event.authoritativeAt,
          discoveredAt: event.discoveredAt,
        })),
      items: historical.lines.map((line) => {
        const state = cancellationByLine.get(line.lineId);
        return customerPurchaseLineView(line, {
          cancelledQuantity: state?.cancelledQuantity ?? 0,
          remainingByDate: state?.remainingByDate ?? [],
          weeklyAllocations: order.termsSnapshot.financial.weeklyAllocations?.[line.lineId],
        });
      }),
      cancellation,
    };
  }

  async function getOwnedByOrderNumber(customerId, orderNumber) {
    const order = await M.Order.findOne({ customerId, orderNumber }).select('orderId').lean();
    if (!order) throw fail('Purchase not found.', 404, 'RESOURCE_NOT_FOUND');
    return getOwned(customerId, order.orderId);
  }

  async function getHistory(customerId, { limit = 20, cursor } = {}) {
    const decoded = decodeHistoryCursor(cursor);
    const filter = { customerId };
    if (decoded)
      filter.$or = [
        { createdAt: { $lt: decoded.createdAt } },
        { createdAt: decoded.createdAt, orderId: { $lt: decoded.orderId } },
      ];
    const rows = await M.Order.find(filter)
      .sort({ createdAt: -1, orderId: -1 })
      .limit(limit + 1)
      .select(
        'orderId orderNumber status paymentState createdAt acceptedAt termsSnapshot.financial.totalPaise',
      )
      .lean();
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const orderIds = page.map((row) => row.orderId);
    const [adjustmentTotals, refundTotals, payments, lateEvents] = orderIds.length
      ? await Promise.all([
          M.FinancialAdjustment.aggregate([
            { $match: { orderId: { $in: orderIds } } },
            {
              $group: {
                _id: '$orderId',
                reductionPaise: { $sum: '$payableReductionPaise' },
              },
            },
          ]),
          M.RefundObligation.aggregate([
            { $match: { orderId: { $in: orderIds }, status: 'pending_execution' } },
            {
              $group: {
                _id: '$orderId',
                pendingPaise: { $sum: '$amountPaise' },
              },
            },
          ]),
          M.Payment.find({ orderId: { $in: orderIds } })
            .select('orderId verifiedAmountPaise verifiedCurrency status')
            .limit(50)
            .lean(),
          M.PaymentEvent.find({
            orderId: { $in: orderIds },
            eventType: 'late_capture_reconciliation',
          })
            .select('orderId')
            .limit(100)
            .lean(),
        ])
      : [[], [], [], []];
    const adjustments = new Map(adjustmentTotals.map((row) => [row._id, row.reductionPaise]));
    const refunds = new Map(refundTotals.map((row) => [row._id, row.pendingPaise]));
    const paymentByOrder = new Map(payments.map((payment) => [payment.orderId, payment]));
    const lateOrderIds = new Set(lateEvents.map((event) => event.orderId));
    const items = page.map((row) => {
      const payment = paymentByOrder.get(row.orderId);
      const original = row.termsSnapshot.financial.totalPaise;
      const reduction = adjustments.get(row.orderId) ?? 0;
      const pendingRefundPaise = refunds.get(row.orderId) ?? 0;
      if (
        !Number.isSafeInteger(original) ||
        !Number.isSafeInteger(reduction) ||
        !Number.isSafeInteger(pendingRefundPaise) ||
        reduction > original
      )
        throw fail(
          'Purchase financial summary cannot be reconciled.',
          409,
          'FINANCIAL_RECONCILIATION_REQUIRED',
        );
      return {
        orderId: row.orderId,
        orderNumber: row.orderNumber,
        createdAt: row.createdAt,
        acceptedAt: row.acceptedAt,
        status: row.status,
        paymentStatus: row.paymentState,
        originalPayablePaise: original,
        adjustedPayablePaise: original - reduction,
        verifiedCapturedPaise: payment?.verifiedAmountPaise ?? null,
        currency: payment?.verifiedCurrency ?? 'INR',
        pendingRefundPaise,
        reconciliationRequired:
          lateOrderIds.has(row.orderId) ||
          row.paymentState === 'reconciliation_required' ||
          (['failed', 'expired'].includes(row.status) &&
            Boolean(paymentByOrder.get(row.orderId)?.status === 'reconciliation_required')),
      };
    });
    return {
      items,
      limit,
      nextCursor: hasMore && page.length ? encodeHistoryCursor(page.at(-1)) : null,
    };
  }

  return {
    cart: cartService,
    review: confirmReview,
    submit,
    finalizeOnline,
    markOnlineOutcomeUncertain,
    getActive: async (customerId) => {
      const order = await M.Order.findOne({ activeCustomerId: customerId });
      if (!order) return { active: false, purchase: null };
      const submission = await M.PurchaseSubmission.findOne({ orderId: order.orderId, customerId });
      const allocation = await M.CapacityAllocation.findOne({ orderId: order.orderId })
        .select('reservationExpiresAt reservedQuantity')
        .lean();
      const reservationExpiresAt = allocation?.reservationExpiresAt ?? null;
      return {
        active: true,
        purchase: {
          ...sanitizedOrder(order, submission),
          reservation: {
            expiresAt: reservationExpiresAt,
            windowEnded: Boolean(reservationExpiresAt && reservationExpiresAt <= clock()),
            state:
              order.paymentState === 'reconciliation_required'
                ? 'payment_reconciliation_pending'
                : 'payment_pending',
            safeFreshCheckoutEligible: false,
          },
        },
      };
    },
    getOwned,
    getOwnedByOrderNumber,
    getHistory,
    resolveUnpaidPurchase,
    processDuePurchases,
    getPaymentPolicy: async () => {
      const policy = policyView(await M.PaymentPolicy.findById('primary').lean());
      return {
        ...policy,
        onlineProviderReady,
        onlineAvailable: Boolean(policy.configured && policy.onlineEnabled && onlineProviderReady),
      };
    },
    updatePaymentPolicy,
    models: M,
  };
}
