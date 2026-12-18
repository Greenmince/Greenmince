import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Cart, {
  CART_MAX_BSON_BYTES,
  CART_MAX_LINE_DATA_BYTES,
  CART_MAX_LINES,
} from '../../models/Cart.js';
import VariantCapacityLimit from '../../models/VariantCapacityLimit.js';
import { createSchedulingPublicService } from '../scheduling/schedulingPublic.service.js';
import { AppError } from '../../utils/AppError.js';
import {
  addBusinessDays,
  getNextBusinessDate,
  getWeeklyPackageWeek,
} from '../../utils/scheduling/businessTime.js';
import {
  getProductCommercialSnapshots,
  createOfferingRevision,
} from '../../utils/catalog/commercialSnapshot.js';
import { createCustomerAddressesService } from '../addresses/customerAddresses.service.js';
import { digestCartLine } from '../../utils/cart/cartSelection.js';

const DAY = 24 * 60 * 60 * 1000;
const TTL = 30 * DAY;
const EMPTY_PRECONDITION_AGE_MS = 5 * 60 * 1000;
// Conservative technical freshness cap; no business-approved quote lifetime exists yet.
const DELIVERY_ESTIMATE_MAX_AGE_MS = 5 * 60 * 1000;
const fail = (message, status, code) => new AppError(message, status, code);
const conflict = () =>
  fail('Cart changed. Refresh it and retry your request.', 409, 'CART_VERSION_CONFLICT');
const safeId = (value) => String(value);
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const CAPACITY_QUERY_BATCH_SIZE = 100;
const commercialWithRevision = (snapshot, revision) => {
  if (!snapshot) return null;
  return { ...snapshot, revision };
};

export function createCartService({
  schedulingService = createSchedulingPublicService(),
  weeklyPackagesService,
  comboOffersService,
  addressesService = createCustomerAddressesService(),
  deliveryService,
  clock = () => new Date(),
} = {}) {
  function project(cart, now) {
    if (!cart || cart.expiresAt <= now) return emptyCart();
    const lines = cart.lines.map((line) => {
      const current = line.commercial;
      return {
        lineId: line.lineId,
        type: line.type,
        productId: line.productId ? safeId(line.productId) : undefined,
        variantId: line.variantId,
        packageId: line.packageId,
        mealPeriod: line.mealPeriod,
        comboId: line.comboId,
        deliveryDate: line.deliveryDate,
        deliveryWeek: line.deliveryWeek,
        slot: line.slot,
        quantity: line.quantity,
        selections: line.selections,
        components: line.components,
        acknowledged: current,
        acknowledgedHistory: line.commercialHistory,
        issues: line.issues,
      };
    });
    const acknowledgedSubtotalPaise = lines.reduce((sum, line) => {
      const historicalQuantity = (line.acknowledgedHistory ?? []).reduce(
        (n, item) => n + item.quantity,
        0,
      );
      const currentQuantity = line.quantity - historicalQuantity;
      const amount =
        line.acknowledged.pricePaise * currentQuantity +
        (line.acknowledgedHistory ?? []).reduce(
          (n, item) => n + item.commercial.pricePaise * item.quantity,
          0,
        );
      return Number.isSafeInteger(sum + amount) ? sum + amount : Number.MAX_SAFE_INTEGER;
    }, 0);
    const hasWeekly = lines.some((line) => line.type === 'weekly');
    return {
      cartId: cart.cartId,
      version: cart.__v,
      lines,
      acknowledgedSubtotalPaise,
      currentProductSubtotalPaise: null,
      currentProductSubtotalComplete: false,
      eligibleProductSubtotalPaise: null,
      weeklyPackagesRequireFullOnlinePayment: hasWeekly,
      checkoutReady: false,
      advisory: true,
      capacityReserved: false,
      purchaseAcceptanceGuaranteed: false,
      expiresAt: cart.expiresAt,
      updatedAt: cart.updatedAt,
    };
  }

  async function getCapacityLimits(demandKeys) {
    const scopes = [
      ...new Map(
        demandKeys.map((key) => {
          const [productId, , deliveryDate] = key.split(':');
          return [`${productId}:${deliveryDate}`, { productId, deliveryDate }];
        }),
      ).values(),
    ];
    const limits = [];
    for (let offset = 0; offset < scopes.length; offset += CAPACITY_QUERY_BATCH_SIZE) {
      const batch = scopes.slice(offset, offset + CAPACITY_QUERY_BATCH_SIZE);
      limits.push(
        ...(await VariantCapacityLimit.find({
          state: 'enabled',
          $or: batch,
        }).lean()),
      );
    }
    return limits;
  }
  const emptyCart = () => ({
    cartId: null,
    version: null,
    lines: [],
    acknowledgedSubtotalPaise: 0,
    currentProductSubtotalPaise: null,
    currentProductSubtotalComplete: false,
    eligibleProductSubtotalPaise: null,
    weeklyPackagesRequireFullOnlinePayment: false,
    checkoutReady: false,
    advisory: true,
    capacityReserved: false,
    purchaseAcceptanceGuaranteed: false,
    expiresAt: null,
  });

  async function addOrderingWarnings(data) {
    if (typeof schedulingService.getStatus !== 'function') {
      data.orderingWarnings = [];
      return data;
    }
    try {
      const status = await schedulingService.getStatus();
      data.orderingWarnings = Array.isArray(status.warnings)
        ? status.warnings.map(({ code, message }) => ({ code, message }))
        : (status.warningCodes ?? []).map((code, index) => ({
            code,
            message: status.warningMessages?.[index] ?? 'An ordering cutoff is approaching.',
          }));
    } catch {
      data.orderingWarnings = [];
    }
    return data;
  }

  async function addressContext(customerId, cart) {
    const book = await addressesService.list(customerId);
    const mode = cart?.addressSelectionMode ?? 'automatic';
    const selectedAddressId =
      mode === 'explicit'
        ? cart?.selectedAddressId
        : mode === 'cleared'
          ? null
          : book.defaultAddressId;
    const address = book.addresses.find((item) => item.addressId === selectedAddressId) ?? null;
    const addressRevision = address
      ? hash(
          Object.fromEntries(
            Object.entries(address).filter(
              ([key]) => !['createdAt', 'updatedAt', 'isDefault'].includes(key),
            ),
          ),
        )
      : null;
    return {
      book,
      mode,
      selectedAddressId: selectedAddressId ?? null,
      address,
      addressRevision,
      addressStatus:
        selectedAddressId && !address ? 'unavailable' : address ? 'selected' : 'not_selected',
    };
  }

  function physicalGroups(lines, addressId) {
    const groups = new Map();
    const add = (deliveryDate, slot, line) => {
      if (typeof deliveryDate !== 'string' || typeof slot !== 'string') return;
      const groupKey = hash({ addressId: addressId ?? null, deliveryDate, slot });
      const group = groups.get(groupKey) ?? {
        groupKey,
        deliveryDate,
        slot,
        lineIds: [],
        lineTypes: [],
      };
      if (!group.lineIds.includes(line.lineId)) group.lineIds.push(line.lineId);
      if (!group.lineTypes.includes(line.type)) group.lineTypes.push(line.type);
      groups.set(groupKey, group);
    };
    for (const line of lines) {
      if (line.type === 'daily' || line.type === 'combo') add(line.deliveryDate, line.slot, line);
      else if (line.type === 'weekly') {
        const slot = { breakfast: 'morning', lunch: 'noon', dinner: 'evening' }[line.mealPeriod];
        for (const selection of line.selections) add(selection.deliveryDate, slot, line);
      }
    }
    return [...groups.values()].sort(
      (left, right) =>
        left.deliveryDate.localeCompare(right.deliveryDate) || left.slot.localeCompare(right.slot),
    );
  }

  async function deliveryContext() {
    if (!deliveryService?.getConfiguration)
      return { configured: false, configurationVersion: 0, configurationRevision: hash(null) };
    const configuration = await deliveryService.getConfiguration();
    const revision = hash({
      configured: configuration.configured,
      valid: configuration.configurationValid,
      version: configuration.version ?? 0,
      deliveryEnabled: configuration.deliveryEnabled,
      supportedPinCodes: configuration.supportedPinCodes,
      maximumDeliveryDistanceMeters: configuration.maximumDeliveryDistanceMeters,
      pricingSlabs: configuration.pricingSlabs,
    });
    return {
      ...configuration,
      configurationVersion: configuration.version ?? 0,
      configurationRevision: revision,
    };
  }

  async function attachCheckoutState(customerId, cart, data, now) {
    const [address, deliveryConfiguration] = await Promise.all([
      addressContext(customerId, cart),
      deliveryContext(),
    ]);
    const groups = physicalGroups(data.lines ?? [], address.selectedAddressId);
    const groupSignature = hash(
      groups.map(({ groupKey, deliveryDate, slot }) => ({ groupKey, deliveryDate, slot })),
    );
    const verification = cart?.deliveryVerification;
    const quoteAgeMs = verification?.verifiedAt
      ? now.getTime() - new Date(verification.verifiedAt).getTime()
      : null;
    const quoteFresh =
      Number.isFinite(quoteAgeMs) && quoteAgeMs >= 0 && quoteAgeMs <= DELIVERY_ESTIMATE_MAX_AGE_MS;
    const quoteExpired = Number.isFinite(quoteAgeMs) && quoteAgeMs > DELIVERY_ESTIMATE_MAX_AGE_MS;
    let verified = Boolean(
      quoteFresh &&
      address.address &&
      deliveryConfiguration.configured &&
      deliveryConfiguration.configurationValid &&
      verification?.addressId === address.selectedAddressId &&
      verification.addressRevision === address.addressRevision &&
      verification.configurationVersion === deliveryConfiguration.configurationVersion &&
      verification.configurationRevision === deliveryConfiguration.configurationRevision &&
      verification.groupSignature === groupSignature &&
      Number.isSafeInteger(verification.totalFeePaise) &&
      verification.totalFeePaise === verification.feePaisePerGroup * groups.length,
    );
    let deliverySnapshotStable = true;
    if (verified) {
      try {
        const [latestAddress, latestConfiguration] = await Promise.all([
          addressContext(customerId, cart),
          deliveryContext(),
        ]);
        deliverySnapshotStable =
          latestAddress.selectedAddressId === address.selectedAddressId &&
          latestAddress.addressRevision === address.addressRevision &&
          latestConfiguration.configurationRevision === deliveryConfiguration.configurationRevision;
        if (!deliverySnapshotStable) verified = false;
      } catch {
        deliverySnapshotStable = false;
        verified = false;
      }
    }
    const currentGroups = groups.map((group) => ({
      ...group,
      feePaise: verified ? verification.feePaisePerGroup : null,
      status: !verified
        ? 'verification_required'
        : group.lineIds.some(
              (lineId) =>
                data.lines.find((line) => line.lineId === lineId)?.validation.issues.length,
            )
          ? 'selection_incomplete'
          : 'verified',
    }));
    const quoteRevision = verified
      ? hash({
          addressId: address.selectedAddressId,
          addressRevision: address.addressRevision,
          configurationVersion: deliveryConfiguration.configurationVersion,
          configurationRevision: deliveryConfiguration.configurationRevision,
          groupSignature,
          groups: currentGroups.map(({ groupKey, feePaise }) => ({ groupKey, feePaise })),
          totalFeePaise: verification.totalFeePaise,
        })
      : null;
    const acknowledgment = cart?.deliveryChargeAcknowledgment;
    const deliveryChargeAcknowledged = Boolean(
      verified &&
      acknowledgment?.revision === quoteRevision &&
      acknowledgment.addressId === address.selectedAddressId &&
      acknowledgment.addressRevision === address.addressRevision &&
      acknowledgment.configurationVersion === deliveryConfiguration.configurationVersion &&
      acknowledgment.configurationRevision === deliveryConfiguration.configurationRevision &&
      acknowledgment.groupSignature === groupSignature &&
      acknowledgment.totalFeePaise === verification.totalFeePaise,
    );
    const blockers = [...(data.overallIssues ?? []).map((item) => item.code)];
    if (!data.lines?.length) blockers.push('CART_EMPTY');
    if (!data.validationComplete) blockers.push('REQUIRED_VALIDATION_UNAVAILABLE');
    if (address.addressStatus === 'not_selected') blockers.push('ADDRESS_REQUIRED');
    if (address.addressStatus === 'unavailable') blockers.push('SELECTED_ADDRESS_UNAVAILABLE');
    const deliveryConfigurationUnavailable =
      !deliveryConfiguration.configured ||
      !deliveryConfiguration.configurationValid ||
      deliveryConfiguration.deliveryEnabled !== true;
    if (!verified)
      blockers.push(
        quoteExpired
          ? 'DELIVERY_ESTIMATE_STALE'
          : address.address
            ? 'DELIVERY_VERIFICATION_REQUIRED'
            : 'DELIVERY_NOT_VERIFIED',
      );
    if (deliveryConfigurationUnavailable) blockers.push('DELIVERY_UNAVAILABLE');
    if (!deliverySnapshotStable) blockers.push('REQUIRED_VALIDATION_UNAVAILABLE');
    if (verified && !deliveryChargeAcknowledged)
      blockers.push('DELIVERY_CHARGE_ACKNOWLEDGMENT_REQUIRED');
    if (
      !data.currentProductSubtotalComplete ||
      !Number.isSafeInteger(data.currentProductSubtotalPaise)
    )
      blockers.push('FINANCIAL_CALCULATION_INCOMPLETE');
    const deliveryChargeStatus = !address.address
      ? address.addressStatus === 'unavailable'
        ? 'address_unavailable'
        : 'not_selected'
      : deliveryConfigurationUnavailable
        ? 'verification_unavailable'
        : !verified
          ? 'verification_required'
          : deliveryChargeAcknowledged
            ? 'acknowledged'
            : 'acknowledgment_required';
    const deliveryFeesComplete = verified;
    const combinedAmountComplete =
      data.currentProductSubtotalComplete &&
      data.overallIssues.length === 0 &&
      Number.isSafeInteger(data.currentProductSubtotalPaise) &&
      deliveryFeesComplete &&
      Number.isSafeInteger(data.currentProductSubtotalPaise + verification.totalFeePaise);
    const combinedAmount = combinedAmountComplete
      ? data.currentProductSubtotalPaise + verification.totalFeePaise
      : null;
    const acknowledgedDeliveryFeePaise = Number.isSafeInteger(acknowledgment?.totalFeePaise)
      ? acknowledgment.totalFeePaise
      : null;
    data.address = {
      selectionMode: address.mode,
      status: address.addressStatus,
      addressId: address.selectedAddressId,
      address: address.address,
      addressBookVersion: address.book.version,
      addressRevision: address.addressRevision,
    };
    data.delivery = {
      status: deliveryChargeStatus,
      verification: verified
        ? 'verified'
        : quoteExpired
          ? 'stale'
          : deliveryConfiguration.configured
            ? 'required'
            : 'unavailable',
      verificationExpiresAt:
        verification?.verifiedAt && Number.isFinite(quoteAgeMs)
          ? new Date(new Date(verification.verifiedAt).getTime() + DELIVERY_ESTIMATE_MAX_AGE_MS)
          : null,
      configurationVersion: deliveryConfiguration.configurationVersion,
      groups: currentGroups,
      groupCount: currentGroups.length,
      groupSignature,
      currentDeliveryChargesPaise: verified ? verification.totalFeePaise : null,
      acknowledgedDeliveryChargesPaise: acknowledgedDeliveryFeePaise,
      acknowledgedDeliveryContextCurrent: deliveryChargeAcknowledged,
      deliveryChargeDifferencePaise:
        verified && acknowledgedDeliveryFeePaise !== null
          ? verification.totalFeePaise - acknowledgedDeliveryFeePaise
          : null,
      chargeAcknowledgmentRequired: verified && !deliveryChargeAcknowledged,
      currentReviewRevision: quoteRevision,
    };
    data.currentDeliveryChargesPaise = verified ? verification.totalFeePaise : null;
    data.acknowledgedDeliveryChargesPaise = acknowledgedDeliveryFeePaise;
    data.estimatedCombinedAmountPaise = combinedAmount;
    data.financiallyComplete = combinedAmountComplete;
    data.paymentRequirement = data.weeklyPackagesRequireFullOnlinePayment
      ? 'full_online_payment'
      : 'ordinary_payment_options_deferred';
    data.readiness = {
      state: blockers.length ? 'not_ready' : 'advisory_ready',
      checkoutReady: blockers.length === 0,
      blockingIssues: [...new Set(blockers)].map(asIssue),
      informationalWarnings: data.orderingWarnings ?? [],
    };
    data.checkoutReady = blockers.length === 0;
    data.advisory = true;
    data.capacityReserved = false;
    data.stockGuaranteed = false;
    data.purchaseAcceptanceGuaranteed = false;
    return data;
  }

  async function emptyCustomerCart(customerId, cart, data, now) {
    await addOrderingWarnings(data);
    return attachCheckoutState(customerId, cart, data, now);
  }

  async function get(customerId, { explicitActivity = false } = {}) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const now = clock();
      const cart = await Cart.findOne({ customerId });
      if (!cart)
        return emptyCustomerCart(
          customerId,
          null,
          { ...emptyCart(), emptyPreconditionIssuedAt: now.getTime() },
          now,
        );
      if (cart.expiresAt <= now)
        return emptyCustomerCart(
          customerId,
          cart,
          { ...emptyCart(), cartId: cart.cartId, version: cart.__v, expired: true },
          now,
        );
      if (!explicitActivity) return validateCart(cart, now);

      const extended = await Cart.collection.updateOne(
        {
          _id: cart._id,
          cartId: cart.cartId,
          __v: cart.__v,
          expiresAt: { $gt: now },
        },
        {
          $set: { expiresAt: new Date(now.getTime() + TTL), updatedAt: now },
          $inc: { __v: 1 },
        },
      );
      if (extended.modifiedCount === 1) {
        const refreshed = await Cart.findOne({ customerId });
        if (refreshed && refreshed.expiresAt > clock()) return validateCart(refreshed, clock());
      }
    }
    throw fail(
      'Cart activity could not be recorded because the cart kept changing.',
      503,
      'CART_ACTIVITY_UNAVAILABLE',
    );
  }

  const issueMessages = {
    PRICE_CHANGED: 'The current price differs from the price previously acknowledged.',
    COMMERCIAL_DETAILS_CHANGED:
      'Product or offering details have changed since they were acknowledged.',
    TEMPORARILY_UNAVAILABLE: 'This selection is temporarily unavailable.',
    PRODUCT_OR_VARIANT_UNAVAILABLE: 'This product or selling option is no longer available.',
    COMBO_COMPONENT_UNAVAILABLE: 'A required combo component is no longer available.',
    ORDERING_CLOSED: 'Ordering is closed for this selection.',
    DELIVERY_DATE_EXPIRED: 'The delivery date has passed and needs your action.',
    WEEKLY_PACKAGE_EXPIRED: 'This weekly delivery week has passed and needs a new selection.',
    CAPACITY_LIMIT_EXCEEDED: 'Current cart demand exceeds a configured delivery limit.',
    REQUIRED_VALIDATION_UNAVAILABLE:
      'Current availability could not be confirmed. Refresh and try again.',
    CART_EMPTY: 'Add at least one eligible selection before proceeding.',
    ADDRESS_REQUIRED: 'Select a saved delivery address to review delivery.',
    SELECTED_ADDRESS_UNAVAILABLE: 'The selected saved address is no longer available.',
    DELIVERY_VERIFICATION_REQUIRED: 'Verify delivery serviceability and charges for this cart.',
    DELIVERY_ESTIMATE_STALE: 'Delivery verification has expired. Estimate delivery again.',
    DELIVERY_NOT_VERIFIED: 'Select and verify a delivery address.',
    DELIVERY_UNAVAILABLE: 'Delivery is not currently available for verification.',
    DELIVERY_CHARGE_ACKNOWLEDGMENT_REQUIRED: 'Review and acknowledge the current delivery charges.',
    FINANCIAL_CALCULATION_INCOMPLETE: 'A complete current purchase estimate is unavailable.',
    RESCHEDULE_REVIEW_STALE: 'Review the current rescheduling options again.',
    RESCHEDULE_NOT_ALLOWED: 'This selection cannot be rescheduled through this operation.',
    WEEKLY_PACKAGE_RESCHEDULE_REQUIRES_NEW_CONFIGURATION:
      'Choose and review a complete package for a currently available delivery week.',
    COMBO_REQUIRES_FRESH_SELECTION: 'Choose and review a currently available combo offer.',
  };
  const asIssue = (code) => ({
    code,
    message: issueMessages[code] ?? 'This cart selection needs review.',
  });

  async function validateCart(cart, now) {
    const lines = cart.lines;
    const issueMap = new Map(lines.map((line) => [line.lineId, (line.issues ?? []).map(asIssue)]));
    const currentPrice = new Map();
    let validationComplete = true;
    const addIssue = (line, code) => {
      const issues = issueMap.get(line.lineId);
      if (!issues.some((item) => item.code === code)) issues.push(asIssue(code));
    };
    const addEligibilityIssues = (line, reasons = []) => {
      const codes = new Set(reasons);
      if (
        [
          'PRODUCT_UNAVAILABLE',
          'VARIANT_UNAVAILABLE',
          'CUSTOMER_NOT_VISIBLE',
          'INVALID_SELECTED_MEAL',
        ].some((code) => codes.has(code))
      )
        addIssue(line, 'PRODUCT_OR_VARIANT_UNAVAILABLE');
      if (
        ['ORDERING_CLOSED', 'BREAKFAST_ORDERING_CLOSED', 'ORDERING_NOT_OPEN'].some((code) =>
          codes.has(code),
        )
      )
        addIssue(line, 'ORDERING_CLOSED');
      if (
        ['CAPACITY_LIMIT_EXCEEDED', 'CONFIGURED_LIMIT_BELOW_COMPONENT_QUANTITY'].some((code) =>
          codes.has(code),
        )
      )
        addIssue(line, 'CAPACITY_LIMIT_EXCEEDED');
      if (
        !['PRODUCT_OR_VARIANT_UNAVAILABLE', 'ORDERING_CLOSED', 'CAPACITY_LIMIT_EXCEEDED'].some(
          (code) => issueMap.get(line.lineId).some((issue) => issue.code === code),
        )
      )
        addIssue(line, 'TEMPORARILY_UNAVAILABLE');
    };
    const references = lines.flatMap((line) =>
      line.type === 'daily'
        ? [{ productId: String(line.productId), variantId: line.variantId }]
        : line.type === 'weekly'
          ? line.selections.map((item) => ({
              productId: String(item.productId),
              variantId: item.variantId,
            }))
          : line.components.map((item) => ({
              productId: String(item.productId),
              variantId: item.variantId,
            })),
    );
    let snapshots;
    try {
      snapshots = await getProductCommercialSnapshots(references);
    } catch {
      snapshots = new Map();
      validationComplete = false;
      for (const line of lines) addIssue(line, 'REQUIRED_VALIDATION_UNAVAILABLE');
    }

    const nextDate = getNextBusinessDate(now);
    const currentDaily = lines.filter(
      (line) => line.type === 'daily' && line.deliveryDate >= nextDate,
    );
    if (currentDaily.length) {
      try {
        const selections = currentDaily.map((line) => ({
          productId: String(line.productId),
          variantId: line.variantId,
          slot: line.slot,
        }));
        const results = schedulingService.getAvailabilityBatch
          ? await schedulingService.getAvailabilityBatch({ selections, deliveryDate: nextDate })
          : await Promise.all(
              currentDaily.map((line) =>
                schedulingService.getAvailability({
                  productId: String(line.productId),
                  variantId: line.variantId,
                  deliveryDate: nextDate,
                  slot: line.slot,
                }),
              ),
            );
        for (const [index, line] of currentDaily.entries()) {
          const result = results[index];
          if (result?.eligible !== true || result?.selectedSlotEligible !== true) {
            const reasons = result?.reasonCodes ?? [result?.reasonCode];
            const code = reasons.some((reason) =>
              ['ORDERING_CLOSED', 'BREAKFAST_ORDERING_CLOSED', 'ORDERING_NOT_OPEN'].includes(
                reason,
              ),
            )
              ? 'ORDERING_CLOSED'
              : reasons.some((reason) =>
                    ['PRODUCT_UNAVAILABLE', 'VARIANT_UNAVAILABLE', 'CUSTOMER_NOT_VISIBLE'].includes(
                      reason,
                    ),
                  )
                ? 'PRODUCT_OR_VARIANT_UNAVAILABLE'
                : 'TEMPORARILY_UNAVAILABLE';
            addIssue(line, code);
          }
        }
      } catch {
        validationComplete = false;
        for (const line of currentDaily) addIssue(line, 'REQUIRED_VALIDATION_UNAVAILABLE');
      }
    }

    for (const line of lines) {
      if (line.type === 'daily' && line.deliveryDate < nextDate)
        addIssue(line, 'DELIVERY_DATE_EXPIRED');
      if (line.type === 'weekly') {
        const expectedWeek = getWeeklyPackageWeek(now, line.mealPeriod).deliveryDates[0];
        if (line.deliveryWeek < expectedWeek) {
          addIssue(line, 'WEEKLY_PACKAGE_EXPIRED');
          continue;
        }
        try {
          const selections = line.selections.map((item) => ({
            deliveryDate: item.deliveryDate,
            productId: String(item.productId),
            variantId: item.variantId,
          }));
          const review = await weeklyReview({
            packageId: line.packageId,
            bookingSunday: addBusinessDays(line.deliveryWeek, -1),
            selections,
          });
          if (!review.packageEligible || !review.selection?.eligible) {
            if (
              review.reasons?.some((reason) =>
                ['BOOKING_CLOSED', 'WRONG_BOOKING_DAY'].includes(reason),
              )
            )
              addIssue(line, 'WEEKLY_PACKAGE_EXPIRED');
            else
              addEligibilityIssues(line, [
                ...(review.reasons ?? []),
                ...(review.selection?.selections ?? []).flatMap(
                  (item) => item.availabilityReasons ?? [],
                ),
              ]);
          }
          if (review.pricePaise !== line.commercial.pricePaise) addIssue(line, 'PRICE_CHANGED');
          if (review.commercialRevision !== line.commercial.revision)
            addIssue(line, 'COMMERCIAL_DETAILS_CHANGED');
          if (Number.isSafeInteger(review.pricePaise))
            currentPrice.set(line.lineId, review.pricePaise);
        } catch (error) {
          const knownIssue = [
            'STALE_DELIVERY_WEEK',
            'BOOKING_CLOSED',
            'WRONG_BOOKING_DAY',
          ].includes(error?.code)
            ? 'WEEKLY_PACKAGE_EXPIRED'
            : ['PACKAGE_NOT_CONFIGURED', 'RESOURCE_NOT_FOUND'].includes(error?.code)
              ? 'TEMPORARILY_UNAVAILABLE'
              : null;
          if (!knownIssue) validationComplete = false;
          addIssue(line, knownIssue ?? 'REQUIRED_VALIDATION_UNAVAILABLE');
        }
      } else if (line.type === 'combo') {
        if (line.deliveryDate < nextDate) {
          addIssue(line, 'DELIVERY_DATE_EXPIRED');
          continue;
        }
        try {
          const review = await comboReview({ comboId: line.comboId, slot: line.slot });
          if (!review.eligible) {
            if (
              (review.reasonCodes ?? []).includes('COMPONENT_UNAVAILABLE') ||
              (review.components ?? []).some(
                (component) => !component.eligibleSlots?.includes(line.slot),
              )
            )
              addIssue(line, 'COMBO_COMPONENT_UNAVAILABLE');
            addEligibilityIssues(line, review.reasonCodes ?? []);
          }
          if (review.combo.pricePaise !== line.commercial.pricePaise)
            addIssue(line, 'PRICE_CHANGED');
          if (review.commercialRevision !== line.commercial.revision)
            addIssue(line, 'COMMERCIAL_DETAILS_CHANGED');
          if (Number.isSafeInteger(review.combo.pricePaise))
            currentPrice.set(line.lineId, review.combo.pricePaise);
        } catch (error) {
          const knownIssue = error?.code === 'RESOURCE_NOT_FOUND';
          if (!knownIssue) validationComplete = false;
          addIssue(
            line,
            knownIssue ? 'TEMPORARILY_UNAVAILABLE' : 'REQUIRED_VALIDATION_UNAVAILABLE',
          );
        }
      }
      if (line.type === 'daily') {
        const selected = snapshots.get(`${line.productId}:${line.variantId}`);
        if (!selected) addIssue(line, 'PRODUCT_OR_VARIANT_UNAVAILABLE');
        else {
          currentPrice.set(line.lineId, selected.pricePaise);
          if (selected.pricePaise !== line.commercial.pricePaise) addIssue(line, 'PRICE_CHANGED');
          if (
            selected.materialRevision !== line.commercial.materialRevision &&
            selected.revision !== line.commercial.revision &&
            !issueMap.get(line.lineId).some((item) => item.code === 'PRICE_CHANGED')
          )
            addIssue(line, 'COMMERCIAL_DETAILS_CHANGED');
          else if (selected.materialRevision !== line.commercial.materialRevision)
            addIssue(line, 'COMMERCIAL_DETAILS_CHANGED');
        }
      }
    }

    const demand = new Map();
    const perLine = new Map();
    const addDemand = (line, productId, variantId, date, quantity) => {
      const key = `${productId}:${variantId}:${date}`;
      demand.set(key, (demand.get(key) ?? 0) + quantity);
      const rows = perLine.get(line.lineId) ?? new Set();
      rows.add(key);
      perLine.set(line.lineId, rows);
    };
    for (const line of lines) {
      if (line.type === 'daily')
        addDemand(line, line.productId, line.variantId, line.deliveryDate, line.quantity);
      if (line.type === 'weekly')
        for (const item of line.selections)
          addDemand(line, item.productId, item.variantId, item.deliveryDate, line.quantity);
      if (line.type === 'combo')
        for (const item of line.components)
          addDemand(
            line,
            item.productId,
            item.variantId,
            line.deliveryDate,
            item.quantity * line.quantity,
          );
    }
    const keys = [...demand.keys()];
    if (keys.length) {
      try {
        const limits = await getCapacityLimits(keys);
        const exceeded = new Set(
          limits
            .filter(
              (limit) =>
                (demand.get(`${limit.productId}:${limit.variantId}:${limit.deliveryDate}`) ?? 0) >
                limit.maxQuantity,
            )
            .map((limit) => `${limit.productId}:${limit.variantId}:${limit.deliveryDate}`),
        );
        for (const line of lines)
          if ([...(perLine.get(line.lineId) ?? [])].some((key) => exceeded.has(key)))
            addIssue(line, 'CAPACITY_LIMIT_EXCEEDED');
      } catch {
        validationComplete = false;
        for (const line of lines) addIssue(line, 'REQUIRED_VALIDATION_UNAVAILABLE');
      }
    }

    const data = project(cart, now);
    let currentSubtotal = 0;
    let eligibleSubtotal = 0;
    let subtotalComplete = true;
    data.lines = data.lines.map((view) => {
      const line = lines.find((item) => item.lineId === view.lineId);
      const issues = issueMap.get(line.lineId);
      const unitPrice = currentPrice.get(line.lineId);
      if (!Number.isSafeInteger(unitPrice) || !Number.isSafeInteger(unitPrice * line.quantity))
        subtotalComplete = false;
      else {
        currentSubtotal += unitPrice * line.quantity;
        if (!issues.length) eligibleSubtotal += unitPrice * line.quantity;
      }
      return {
        ...view,
        currentPricePaise: Number.isSafeInteger(unitPrice) ? unitPrice : null,
        currentAmountPaise: Number.isSafeInteger(unitPrice) ? unitPrice * line.quantity : null,
        priceDifferencePaise: Number.isSafeInteger(unitPrice)
          ? (unitPrice - line.commercial.pricePaise) * line.quantity
          : null,
        validation: { state: issues.length ? 'needs_attention' : 'valid', issues },
      };
    });
    const overallIssues = [
      ...new Map(
        data.lines.flatMap((line) => line.validation.issues).map((item) => [item.code, item]),
      ).values(),
    ];
    data.currentProductSubtotalPaise =
      subtotalComplete && Number.isSafeInteger(currentSubtotal) ? currentSubtotal : null;
    data.currentProductSubtotalComplete = subtotalComplete && validationComplete;
    data.eligibleProductSubtotalPaise =
      subtotalComplete && Number.isSafeInteger(eligibleSubtotal) ? eligibleSubtotal : null;
    data.validationComplete = validationComplete;
    data.overallIssues = overallIssues;
    await addOrderingWarnings(data);
    return attachCheckoutState(cart.customerId, cart, data, now);
  }

  function checkVersion(cart, expected) {
    if (!expected || expected.cartId !== cart.cartId || expected.version !== cart.__v)
      throw conflict();
  }

  function assertLineNotProtected(cart, lineId) {
    if (cart.purchaseProtection?.lines?.some((item) => item.lineId === lineId))
      throw fail(
        'This selection belongs to a pending purchase and cannot be changed yet.',
        409,
        'CART_SELECTION_PROTECTED',
      );
  }

  async function snapshot(productId, variantId, slot, now, requestedDeliveryDate) {
    const deliveryDate = requestedDeliveryDate ?? getNextBusinessDate(now);
    const availability = await schedulingService.getAvailability({
      productId,
      variantId,
      deliveryDate,
      slot,
    });
    if (!availability.eligible || !availability.selectedSlotEligible)
      throw fail(
        availability.message ?? 'This selection is not currently orderable.',
        409,
        availability.reasonCode ?? 'SELECTION_UNAVAILABLE',
      );
    const [commercial] = await getProductCommercialSnapshots([{ productId, variantId }]).then(
      (rows) => [...rows.values()],
    );
    if (!commercial)
      throw fail('This product option is unavailable.', 409, 'SELECTION_UNAVAILABLE');
    if (commercial.revision !== availability.commercialRevision)
      throw fail(
        'Product details changed during validation. Review and retry.',
        503,
        'COMMERCIAL_VALIDATION_UNAVAILABLE',
      );
    return {
      deliveryDate,
      commercial: commercialWithRevision(commercial, commercial.revision),
      eligibleSlots: availability.eligibleSlots ?? [],
    };
  }

  async function assertCapacity(lines, candidate, excludingLineIds = []) {
    const calculateDemand = (rows) => {
      const demand = new Map();
      const ordinary = new Map();
      const add = (productId, variantId, date, quantity) => {
        const key = `${productId}:${variantId}:${date}`;
        demand.set(key, (demand.get(key) ?? 0) + quantity);
      };
      for (const line of rows) {
        if (line.type === 'daily') {
          add(line.productId, line.variantId, line.deliveryDate, line.quantity);
          const key = `${line.productId}:${line.variantId}:${line.deliveryDate}`;
          ordinary.set(key, (ordinary.get(key) ?? 0) + line.quantity);
        } else if (line.type === 'weekly') {
          for (const selection of line.selections)
            add(selection.productId, selection.variantId, selection.deliveryDate, line.quantity);
        } else if (line.type === 'combo') {
          for (const component of line.components)
            add(
              component.productId,
              component.variantId,
              line.deliveryDate,
              component.quantity * line.quantity,
            );
        }
      }
      return { demand, ordinary };
    };
    const excluded = new Set(
      Array.isArray(excludingLineIds) ? excludingLineIds : [excludingLineIds],
    );
    const before = calculateDemand(lines);
    const after = calculateDemand([...lines.filter((row) => !excluded.has(row.lineId)), candidate]);
    const { demand, ordinary } = after;
    const entries = [...demand.entries()];
    if (entries.some(([, quantity]) => !Number.isSafeInteger(quantity) || quantity > 1_000_000))
      throw fail('Aggregate cart demand exceeds supported safe limits.', 409, 'CART_DEMAND_LIMIT');
    if (
      [...ordinary].some(
        ([key, quantity]) => quantity > 100 && quantity > (before.ordinary.get(key) ?? 0),
      )
    )
      throw fail(
        'The requested quantity exceeds the limit for this product and delivery date.',
        409,
        'CART_QUANTITY_LIMIT',
      );
    if (!entries.length) return;
    const limits = await getCapacityLimits(entries.map(([key]) => key));
    for (const limit of limits) {
      const key = `${limit.productId}:${limit.variantId}:${limit.deliveryDate}`;
      const resulting = demand.get(key) ?? 0;
      if (resulting > limit.maxQuantity && resulting > (before.demand.get(key) ?? 0))
        throw fail(
          'The requested quantity exceeds the configured limit for this delivery date.',
          409,
          'CAPACITY_LIMIT_EXCEEDED',
        );
    }
  }

  function assertCartBounds(cart) {
    if (cart.lines.length > CART_MAX_LINES)
      throw fail('A cart cannot contain more than 100 lines.', 409, 'CART_LINE_LIMIT');
    if (Buffer.byteLength(JSON.stringify(cart.lines), 'utf8') > CART_MAX_LINE_DATA_BYTES)
      throw fail(
        'Cart selections exceed the supported document size. Remove one or more cart lines.',
        413,
        'CART_DOCUMENT_SIZE_LIMIT',
      );
    if (mongoose.mongo.BSON.calculateObjectSize(cart.toObject()) > CART_MAX_BSON_BYTES)
      throw fail(
        'Cart selections exceed the safe database document size.',
        413,
        'CART_DOCUMENT_SIZE_LIMIT',
      );
  }

  async function mutate({ customerId, expected, requestId, payload, action }) {
    const now = clock();
    const persisted = await Cart.findOne({ customerId });
    const protectedPending = Boolean(persisted?.purchaseProtection);
    const isActive = persisted && (persisted.expiresAt > now || protectedPending);
    const isExpired = persisted && persisted.expiresAt <= now && !protectedPending;
    const cart = persisted ?? new Cart({ customerId, expiresAt: new Date(now.getTime() + TTL) });
    const fingerprint = hash(payload);
    const prior = isActive ? cart.requests.find((entry) => entry.key === requestId) : null;
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        throw fail(
          'This request identifier was already used with different content.',
          409,
          'IDEMPOTENCY_KEY_REUSED',
        );
      return validateCart(cart, now);
    }
    if (isActive) checkVersion(cart, expected);
    else if (isExpired) checkVersion(cart, expected);
    else if (
      expected?.cartId !== 'absent' ||
      !Number.isSafeInteger(expected.issuedAt) ||
      expected.issuedAt > now.getTime() ||
      now.getTime() - expected.issuedAt > EMPTY_PRECONDITION_AGE_MS
    )
      throw conflict();
    if (isExpired) {
      cart.lines = [];
      cart.requests = [];
      cart.selectedAddressId = null;
      cart.addressSelectionMode = 'automatic';
      cart.deliveryVerification = null;
      cart.deliveryChargeAcknowledgment = null;
      cart.purchaseProtection = null;
    }
    const protectedBefore = new Map(
      (cart.purchaseProtection?.lines ?? []).map((item) => [item.lineId, item]),
    );
    const resultLineId = await action(cart, now);
    for (const [lineId, reference] of protectedBefore) {
      const line = cart.lines.find((item) => item.lineId === lineId);
      if (
        !line ||
        line.quantity !== reference.quantity ||
        digestCartLine(line) !== reference.digest
      )
        throw fail(
          'This selection belongs to a pending purchase and cannot be changed yet.',
          409,
          'CART_SELECTION_PROTECTED',
        );
    }
    assertCartBounds(cart);
    if (cart.requests.length === 32) cart.requests.shift();
    cart.requests.push({
      key: requestId,
      fingerprint,
      resultLineId: resultLineId ?? 'cart',
      version: cart.isNew || isExpired ? 0 : cart.__v + 1,
      createdAt: now,
    });
    cart.expiresAt = new Date(now.getTime() + TTL);
    try {
      if (isExpired) {
        const deleted = await Cart.deleteOne({
          _id: persisted._id,
          cartId: persisted.cartId,
          expiresAt: { $lte: now },
        });
        if (deleted.deletedCount !== 1) throw conflict();
        const replacement = new Cart({
          cartId: randomUUID(),
          customerId,
          lines: cart.lines,
          requests: cart.requests,
          expiresAt: cart.expiresAt,
        });
        await replacement.save();
        return validateCart(replacement, now);
      }
      await cart.save();
    } catch (error) {
      if (error?.name === 'VersionError') throw conflict();
      if (error?.code === 11000) throw conflict();
      throw error;
    }
    return validateCart(cart, now);
  }

  function mergeCommercial(target, incoming, quantity, details = {}) {
    if (target.commercial.revision !== incoming.revision) {
      if (target.commercialHistory.length >= 8)
        throw fail(
          'Review this line before merging more commercial revisions.',
          409,
          'COMMERCIAL_HISTORY_LIMIT',
        );
      target.commercialHistory.push({ commercial: incoming, quantity, ...details });
      target.issues = [...new Set([...target.issues, 'COMMERCIAL_DETAILS_CHANGED'])];
    } else {
      target.quantity += quantity;
    }
    if (target.commercial.revision !== incoming.revision) target.quantity += quantity;
  }

  function mergeLineCommercial(target, source) {
    const sourceHistory = source.commercialHistory ?? [];
    const historicQuantity = sourceHistory.reduce((total, item) => total + item.quantity, 0);
    const currentQuantity = source.quantity - historicQuantity;
    const additions = sourceHistory.map((item) => ({
      commercial: item.commercial,
      quantity: item.quantity,
      ...(item.selections?.length ? { selections: item.selections } : {}),
      ...(item.components?.length ? { components: item.components } : {}),
    }));
    if (currentQuantity > 0 && source.commercial.revision !== target.commercial.revision)
      additions.push({
        commercial: source.commercial,
        quantity: currentQuantity,
        ...(source.selections?.length ? { selections: source.selections } : {}),
        ...(source.components?.length ? { components: source.components } : {}),
      });
    if (target.commercialHistory.length + additions.length > 8)
      throw fail(
        'Review this line before merging more commercial revisions.',
        409,
        'COMMERCIAL_HISTORY_LIMIT',
      );
    target.commercialHistory.push(...additions);
    target.quantity += source.quantity;
    if (
      additions.length ||
      source.issues.some((issue) => ['PRICE_CHANGED', 'COMMERCIAL_DETAILS_CHANGED'].includes(issue))
    )
      target.issues = [
        ...new Set([...target.issues, ...source.issues, 'COMMERCIAL_DETAILS_CHANGED']),
      ];
  }

  async function addDaily(customerId, expected, requestId, input) {
    const now = clock();
    return mutate({
      customerId,
      expected,
      requestId,
      payload: input,
      action: async (cart) => {
        const selected = await snapshot(input.productId, input.variantId, input.slot, now);
        if (selected.commercial.revision !== input.commercialRevision)
          throw fail(
            'Product details changed. Review the current details before adding this item.',
            409,
            'COMMERCIAL_REVISION_CHANGED',
          );
        const identity = (line) =>
          line.type === 'daily' &&
          String(line.productId) === input.productId &&
          line.variantId === input.variantId &&
          line.deliveryDate === selected.deliveryDate &&
          line.slot === input.slot;
        const existing = cart.lines.find(identity);
        if (!existing && cart.lines.length >= 100)
          throw fail('A cart cannot contain more than 100 lines.', 409, 'CART_LINE_LIMIT');
        const candidate = existing
          ? { ...existing.toObject(), quantity: existing.quantity + input.quantity }
          : {
              lineId: randomUUID(),
              type: 'daily',
              productId: input.productId,
              variantId: input.variantId,
              deliveryDate: selected.deliveryDate,
              slot: input.slot,
              quantity: input.quantity,
              commercial: selected.commercial,
              acknowledgedAt: now,
              issues: [],
            };
        if (candidate.quantity > 100)
          throw fail('A daily line cannot exceed 100 packs.', 400, 'CART_QUANTITY_LIMIT');
        await assertCapacity(cart.lines, candidate, existing?.lineId);
        if (existing) mergeCommercial(existing, selected.commercial, input.quantity);
        else cart.lines.push(candidate);
        return candidate.lineId;
      },
    });
  }

  function requireOffersService(service, name) {
    if (!service)
      throw fail(`${name} validation is unavailable.`, 503, 'CART_VALIDATION_UNAVAILABLE');
  }

  async function weeklyReview(input) {
    requireOffersService(weeklyPackagesService, 'Weekly package');
    const result = await weeklyPackagesService.eligibility(input.packageId, {
      bookingSunday: input.bookingSunday,
      selections: input.selections.map(({ deliveryDate, productId, variantId }) => ({
        deliveryDate,
        productId,
        variantId,
      })),
    });
    if (
      !result?.package ||
      !Number.isSafeInteger(result.pricePaise) ||
      result.pricePaise < 1 ||
      result.pricePaise > 100_000_000
    )
      throw fail(
        'Weekly package commercial information could not be confirmed.',
        503,
        'CART_VALIDATION_UNAVAILABLE',
      );
    const snapshots = await getProductCommercialSnapshots(input.selections);
    const reviewedMeals = input.selections
      .map((selection) => ({
        deliveryDate: selection.deliveryDate,
        productId: selection.productId,
        variantId: selection.variantId,
        materialRevision:
          snapshots.get(`${selection.productId}:${selection.variantId}`)?.materialRevision ?? null,
      }))
      .sort((left, right) => left.deliveryDate.localeCompare(right.deliveryDate));
    return {
      ...result,
      commercialRevision: createOfferingRevision({
        id: result.package.id,
        mealPeriod: result.package.mealPeriod,
        name: result.package.name,
        pricePaise: result.pricePaise,
        selections: reviewedMeals,
      }),
      reviewedSelections: input.selections.map((selection) => ({
        ...selection,
        commercialRevision:
          snapshots.get(`${selection.productId}:${selection.variantId}`)?.materialRevision ?? null,
      })),
    };
  }

  async function addWeekly(customerId, expected, requestId, input) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: input,
      action: async (cart, now) => {
        const targetDate = input.selections?.[0]?.deliveryDate;
        const protectedMerge = cart.lines.find(
          (line) =>
            line.type === 'weekly' &&
            line.packageId === input.packageId &&
            line.deliveryWeek === targetDate,
        );
        if (protectedMerge) assertLineNotProtected(cart, protectedMerge.lineId);
        const review = await weeklyReview(input);
        if (!review.packageEligible || !review.selection?.eligible)
          throw fail(
            'The complete weekly package is not currently eligible.',
            409,
            review.reasons?.[0] ?? 'WEEKLY_SELECTION_UNAVAILABLE',
          );
        if (review.commercialRevision !== input.packageRevision)
          throw fail(
            'Weekly package details changed. Review and retry.',
            409,
            'COMMERCIAL_REVISION_CHANGED',
          );
        const snapshots = await getProductCommercialSnapshots(input.selections);
        for (const selection of input.selections) {
          if (
            snapshots.get(`${selection.productId}:${selection.variantId}`)?.materialRevision !==
            selection.commercialRevision
          )
            throw fail(
              'A selected meal changed. Review the complete week and retry.',
              409,
              'COMMERCIAL_REVISION_CHANGED',
            );
        }
        const selections = review.selection.selections
          .map((item) => ({
            deliveryDate: item.deliveryDate,
            productId: item.productId,
            variantId: item.variantId,
            commercial: commercialWithRevision(
              snapshots.get(`${item.productId}:${item.variantId}`),
              snapshots.get(`${item.productId}:${item.variantId}`)?.materialRevision,
            ),
          }))
          .sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate));
        const packageCommercial = {
          name: review.package.name,
          variantName: review.package.mealPeriod,
          pricePaise: review.pricePaise,
          quantityAmount: 5,
          quantityUnit: 'meal',
          dietaryClassification: 'unspecified',
          ingredients: [],
          allergenStatus: 'unknown',
          allergens: [],
          revision: review.commercialRevision,
        };
        const line = {
          lineId: randomUUID(),
          type: 'weekly',
          packageId: input.packageId,
          mealPeriod: review.package.mealPeriod,
          deliveryWeek: review.deliveryDates[0],
          quantity: input.quantity,
          selections,
          commercial: packageCommercial,
          acknowledgedAt: now,
          issues: [],
        };
        const total = cart.lines
          .filter(
            (item) =>
              item.type === 'weekly' &&
              item.mealPeriod === line.mealPeriod &&
              item.deliveryWeek === line.deliveryWeek,
          )
          .reduce((sum, item) => sum + item.quantity, input.quantity);
        if (total > 10)
          throw fail(
            'At most 10 packages per meal period and delivery week are allowed.',
            409,
            'WEEKLY_QUANTITY_LIMIT',
          );
        const identity = (item) =>
          item.type === 'weekly' &&
          item.packageId === line.packageId &&
          item.deliveryWeek === line.deliveryWeek &&
          JSON.stringify(
            item.selections.map((selection) => [
              selection.deliveryDate,
              String(selection.productId),
              selection.variantId,
            ]),
          ) ===
            JSON.stringify(
              selections.map((selection) => [
                selection.deliveryDate,
                selection.productId,
                selection.variantId,
              ]),
            );
        const existing = cart.lines.find(identity);
        if (!existing && cart.lines.length >= 100)
          throw fail('A cart cannot contain more than 100 lines.', 409, 'CART_LINE_LIMIT');
        await assertCapacity(
          cart.lines,
          {
            ...line,
            lineId: existing?.lineId ?? line.lineId,
            quantity: input.quantity + (existing?.quantity ?? 0),
          },
          existing?.lineId,
        );
        if (existing) {
          if (
            existing.selections.some(
              (selection, index) =>
                selection.commercial.revision !== selections[index].commercial.revision,
            )
          )
            existing.issues = [...new Set([...existing.issues, 'COMMERCIAL_DETAILS_CHANGED'])];
          mergeCommercial(existing, packageCommercial, input.quantity, { selections });
          line.lineId = existing.lineId;
          line.quantity = existing.quantity;
        } else cart.lines.push(line);
        return line.lineId;
      },
    });
  }

  async function comboReview(input) {
    requireOffersService(comboOffersService, 'Combo offer');
    const deliveryDate = getNextBusinessDate(clock());
    const result = await comboOffersService.availability(input.comboId, {
      deliveryDate,
      slot: input.slot,
    });
    if (
      !result?.combo ||
      !Number.isSafeInteger(result.combo.pricePaise) ||
      result.combo.pricePaise < 1 ||
      result.combo.pricePaise > 100_000_000 ||
      !Array.isArray(result.components)
    )
      throw fail('Combo components could not be resolved.', 409, 'COMBO_UNAVAILABLE');
    const references = result.components.map((component) => ({
      productId: component.product.id,
      variantId: component.variant.id,
    }));
    const snapshots = await getProductCommercialSnapshots(references);
    const components = result.components.map((component) => {
      const commercial = snapshots.get(`${component.product.id}:${component.variant.id}`);
      if (commercial) commercial.revision = commercial.materialRevision;
      return {
        productId: component.product.id,
        variantId: component.variant.id,
        quantity: component.quantity,
        commercial: commercialWithRevision(commercial, commercial?.materialRevision),
      };
    });
    const componentsResolved =
      components.length > 0 &&
      components.length <= 20 &&
      components.every(
        (item) =>
          item.commercial &&
          Number.isSafeInteger(item.quantity) &&
          item.quantity > 0 &&
          item.quantity <= 100,
      );
    const revisionComponents = components
      .map(({ productId, variantId, quantity, commercial }) => ({
        productId,
        variantId,
        quantity,
        commercial: commercial ? { ...commercial, pricePaise: undefined } : null,
      }))
      .sort((a, b) =>
        `${a.productId}:${a.variantId}`.localeCompare(`${b.productId}:${b.variantId}`),
      );
    return {
      ...result,
      eligible: result.eligible === true && componentsResolved,
      reasonCodes: componentsResolved
        ? result.reasonCodes
        : [...new Set([...(result.reasonCodes ?? []), 'COMPONENT_SNAPSHOT_UNAVAILABLE'])],
      deliveryDate,
      commercialRevision: createOfferingRevision({
        id: result.combo.id,
        name: result.combo.name,
        pricePaise: result.combo.pricePaise,
        components: revisionComponents,
      }),
      reviewedComponents: components,
    };
  }

  async function addCombo(customerId, expected, requestId, input) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: input,
      action: async (cart, now) => {
        const targetDate = getNextBusinessDate(now);
        const protectedMerge = cart.lines.find(
          (line) =>
            line.type === 'combo' &&
            line.comboId === input.comboId &&
            line.deliveryDate === targetDate,
        );
        if (protectedMerge) assertLineNotProtected(cart, protectedMerge.lineId);
        const review = await comboReview(input);
        if (!review.eligible)
          throw fail(
            'This combo is not currently eligible for the selected slot.',
            409,
            review.reasonCodes?.[0] ?? 'COMBO_UNAVAILABLE',
          );
        if (review.commercialRevision !== input.commercialRevision)
          throw fail(
            'Combo details changed. Review and retry.',
            409,
            'COMMERCIAL_REVISION_CHANGED',
          );
        const comboCommercial = {
          name: review.combo.name,
          variantName: 'Combo',
          pricePaise: review.combo.pricePaise,
          quantityAmount: 1,
          quantityUnit: 'combo',
          dietaryClassification: 'unspecified',
          ingredients: [],
          allergenStatus: 'unknown',
          allergens: [],
          revision: review.commercialRevision,
        };
        const candidate = {
          lineId: randomUUID(),
          type: 'combo',
          comboId: input.comboId,
          deliveryDate: review.deliveryDate,
          slot: input.slot,
          quantity: input.quantity,
          components: review.reviewedComponents.map((item) => ({
            ...item,
            name: item.commercial.name,
            variantName: item.commercial.variantName,
          })),
          commercial: comboCommercial,
          acknowledgedAt: now,
          issues: [],
        };
        const sameOffer = cart.lines.filter(
          (line) =>
            line.type === 'combo' &&
            line.comboId === input.comboId &&
            line.deliveryDate === candidate.deliveryDate,
        );
        if (sameOffer.reduce((sum, line) => sum + line.quantity, input.quantity) > 10)
          throw fail(
            'At most 10 units of this combo per delivery date are allowed.',
            409,
            'COMBO_QUANTITY_LIMIT',
          );
        const existing = cart.lines.find(
          (line) =>
            line.type === 'combo' &&
            line.comboId === input.comboId &&
            line.deliveryDate === candidate.deliveryDate &&
            line.slot === input.slot,
        );
        if (!existing && cart.lines.length >= 100)
          throw fail('A cart cannot contain more than 100 lines.', 409, 'CART_LINE_LIMIT');
        await assertCapacity(
          cart.lines,
          {
            ...candidate,
            quantity: input.quantity + (existing?.quantity ?? 0),
          },
          existing?.lineId,
        );
        if (existing) {
          if (
            existing.components.some(
              (item, index) =>
                item.commercial.revision !== candidate.components[index]?.commercial.revision ||
                item.quantity !== candidate.components[index]?.quantity,
            )
          )
            existing.issues = [...new Set([...existing.issues, 'COMMERCIAL_DETAILS_CHANGED'])];
          mergeCommercial(existing, candidate.commercial, input.quantity, {
            components: candidate.components,
          });
          candidate.lineId = existing.lineId;
          candidate.quantity = existing.quantity;
        } else cart.lines.push(candidate);
        return candidate.lineId;
      },
    });
  }

  async function changeLine(customerId, expected, requestId, lineId, input) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { lineId, ...input },
      action: async (cart, now) => {
        const line = cart.lines.find((item) => item.lineId === lineId);
        if (!line) throw fail('Cart line not found.', 404, 'RESOURCE_NOT_FOUND');
        assertLineNotProtected(cart, lineId);
        if (
          line.type === 'daily' &&
          (input.selection !== undefined ||
            input.selections !== undefined ||
            input.packageRevision !== undefined)
        )
          throw fail(
            'Weekly package fields are not valid for a daily product line.',
            400,
            'INVALID_CART_LINE_MUTATION',
          );
        if (
          line.type !== 'daily' &&
          (input.variantId !== undefined || (line.type === 'weekly' && input.slot !== undefined))
        )
          throw fail(
            'This selection cannot be edited with daily product fields.',
            400,
            'INVALID_CART_LINE_MUTATION',
          );
        if (line.type === 'daily') {
          const variantId = input.variantId ?? line.variantId;
          const slot = input.slot ?? line.slot;
          const quantity = input.quantity ?? line.quantity;
          const selectionChanged = variantId !== line.variantId || slot !== line.slot;
          const increases = quantity > line.quantity;
          const destination =
            selectionChanged &&
            cart.lines.find(
              (item) =>
                item.lineId !== lineId &&
                item.type === 'daily' &&
                String(item.productId) === String(line.productId) &&
                item.variantId === variantId &&
                item.deliveryDate === line.deliveryDate &&
                item.slot === slot,
            );
          let commercial = line.commercial;
          let commercialWasExplicitlyReviewed = false;
          if (selectionChanged || increases) {
            const selected = await snapshot(
              String(line.productId),
              variantId,
              slot,
              now,
              line.deliveryDate,
            );
            const revisionWasReviewed = selected.commercial.revision === input.commercialRevision;
            commercialWasExplicitlyReviewed = revisionWasReviewed;
            if (
              selectionChanged &&
              selected.commercial.revision !== line.commercial.revision &&
              !revisionWasReviewed
            )
              throw fail(
                'Review current product details before changing this selection.',
                409,
                'COMMERCIAL_REVISION_CHANGED',
              );
            if (
              increases &&
              selected.commercial.revision !== line.commercial.revision &&
              !revisionWasReviewed
            )
              throw fail(
                'Review changed commercial details before increasing this selection.',
                409,
                'COMMERCIAL_RECONFIRMATION_REQUIRED',
              );
            commercial = selectionChanged ? selected.commercial : line.commercial;
          }
          const mergedQuantity = quantity + (destination?.quantity ?? 0);
          if (mergedQuantity > 100)
            throw fail('A daily line cannot exceed 100 packs.', 409, 'CART_QUANTITY_LIMIT');
          if (selectionChanged || increases) {
            await assertCapacity(
              cart.lines,
              {
                ...line.toObject(),
                productId: line.productId,
                variantId,
                slot,
                quantity: mergedQuantity,
              },
              [lineId, ...(destination ? [destination.lineId] : [])],
            );
          }
          if (destination) {
            if (commercialWasExplicitlyReviewed) mergeCommercial(destination, commercial, quantity);
            else mergeLineCommercial(destination, line);
            cart.lines.splice(cart.lines.indexOf(line), 1);
            return destination.lineId;
          }
          line.variantId = variantId;
          line.slot = slot;
          line.quantity = quantity;
          if (selectionChanged && commercial.revision !== line.commercial.revision) {
            line.issues = [...new Set([...line.issues, 'COMMERCIAL_DETAILS_CHANGED'])];
          }
          if (selectionChanged && commercialWasExplicitlyReviewed) {
            line.commercial = commercial;
            line.acknowledgedAt = now;
            line.issues = line.issues.filter((issue) => issue !== 'COMMERCIAL_DETAILS_CHANGED');
          }
          return lineId;
        }
        if (line.type === 'weekly') {
          if (input.selection !== undefined || input.selections !== undefined) {
            const selections =
              input.selections ??
              line.selections
                .map((item) => ({
                  deliveryDate: item.deliveryDate,
                  productId: String(item.productId),
                  variantId: item.variantId,
                  commercialRevision: item.commercial.revision,
                }))
                .map((item) =>
                  item.deliveryDate === input.selection?.deliveryDate ? input.selection : item,
                );
            const bookingSunday = addBusinessDays(line.deliveryWeek, -1);
            const request = { packageId: line.packageId, bookingSunday, selections };
            const review = await weeklyReview({
              ...request,
              selections: selections.map(({ deliveryDate, productId, variantId }) => ({
                deliveryDate,
                productId,
                variantId,
              })),
            });
            if (!review.packageEligible || !review.selection?.eligible)
              throw fail(
                'The complete weekly package is not currently eligible.',
                409,
                review.reasons?.[0] ?? 'WEEKLY_SELECTION_UNAVAILABLE',
              );
            if ((input.packageRevision ?? line.commercial.revision) !== review.commercialRevision)
              throw fail(
                'Weekly package details changed. Review the complete package.',
                409,
                'COMMERCIAL_RECONFIRMATION_REQUIRED',
              );
            if (
              review.pricePaise !== line.commercial.pricePaise ||
              review.package.name !== line.commercial.name
            )
              throw fail(
                'Weekly package price or identity changed and needs explicit acknowledgment.',
                409,
                'COMMERCIAL_RECONFIRMATION_REQUIRED',
              );
            const snapshots = await getProductCommercialSnapshots(selections);
            for (const selection of selections) {
              if (
                snapshots.get(`${selection.productId}:${selection.variantId}`)?.materialRevision !==
                selection.commercialRevision
              )
                throw fail(
                  'A selected meal changed. Review the complete week.',
                  409,
                  'COMMERCIAL_RECONFIRMATION_REQUIRED',
                );
            }
            const newSelections = review.selection.selections
              .map((item) => ({
                deliveryDate: item.deliveryDate,
                productId: item.productId,
                variantId: item.variantId,
                commercial: commercialWithRevision(
                  snapshots.get(`${item.productId}:${item.variantId}`),
                  snapshots.get(`${item.productId}:${item.variantId}`)?.materialRevision,
                ),
              }))
              .sort((a, b) => a.deliveryDate.localeCompare(b.deliveryDate));
            const quantity = input.quantity ?? line.quantity;
            const destination = cart.lines.find(
              (other) =>
                other.lineId !== lineId &&
                other.type === 'weekly' &&
                other.packageId === line.packageId &&
                other.deliveryWeek === line.deliveryWeek &&
                JSON.stringify(
                  other.selections.map((item) => [
                    item.deliveryDate,
                    String(item.productId),
                    item.variantId,
                  ]),
                ) ===
                  JSON.stringify(
                    newSelections.map((item) => [
                      item.deliveryDate,
                      item.productId,
                      item.variantId,
                    ]),
                  ),
            );
            const total = cart.lines
              .filter(
                (item) =>
                  item.type === 'weekly' &&
                  item.mealPeriod === line.mealPeriod &&
                  item.deliveryWeek === line.deliveryWeek &&
                  item.lineId !== lineId &&
                  item.lineId !== destination?.lineId,
              )
              .reduce((sum, item) => sum + item.quantity, quantity + (destination?.quantity ?? 0));
            if (total > 10)
              throw fail(
                'At most 10 packages per meal period and delivery week are allowed.',
                409,
                'WEEKLY_QUANTITY_LIMIT',
              );
            await assertCapacity(
              cart.lines,
              {
                ...line.toObject(),
                selections: newSelections,
                quantity: quantity + (destination?.quantity ?? 0),
              },
              [lineId, ...(destination ? [destination.lineId] : [])],
            );
            if (destination) {
              mergeLineCommercial(destination, line);
              if (
                destination.selections.some(
                  (item, index) =>
                    item.commercial.revision !== newSelections[index]?.commercial.revision,
                )
              )
                destination.issues = [
                  ...new Set([...destination.issues, 'COMMERCIAL_DETAILS_CHANGED']),
                ];
              cart.lines.splice(cart.lines.indexOf(line), 1);
              return destination.lineId;
            }
            line.selections = newSelections;
            line.commercial.revision = review.commercialRevision;
            line.commercial.name = review.package.name;
            line.commercial.pricePaise = review.pricePaise;
            line.quantity = quantity;
            line.commercialHistory = [];
            line.issues = line.issues.filter((issue) => issue !== 'COMMERCIAL_DETAILS_CHANGED');
            line.acknowledgedAt = now;
            return lineId;
          }
          if (
            input.variantId !== undefined ||
            input.slot !== undefined ||
            input.commercialRevision !== undefined
          )
            throw fail(
              'Weekly package changes require a complete reviewed selection.',
              400,
              'INVALID_CART_LINE_MUTATION',
            );
          if (input.quantity !== undefined && input.quantity > line.quantity) {
            const requestSelections = line.selections.map((item) => ({
              deliveryDate: item.deliveryDate,
              productId: String(item.productId),
              variantId: item.variantId,
              commercialRevision: item.commercial.revision,
            }));
            const review = await weeklyReview({
              packageId: line.packageId,
              bookingSunday: addBusinessDays(line.deliveryWeek, -1),
              selections: requestSelections.map(({ deliveryDate, productId, variantId }) => ({
                deliveryDate,
                productId,
                variantId,
              })),
            });
            if (
              !review.packageEligible ||
              !review.selection?.eligible ||
              review.commercialRevision !== line.commercial.revision
            )
              throw fail(
                'Weekly package requires a current review before increasing quantity.',
                409,
                'COMMERCIAL_RECONFIRMATION_REQUIRED',
              );
            const candidate = { ...line.toObject(), quantity: input.quantity };
            const total =
              cart.lines
                .filter(
                  (item) =>
                    item.type === 'weekly' &&
                    item.mealPeriod === line.mealPeriod &&
                    item.deliveryWeek === line.deliveryWeek,
                )
                .reduce((sum, item) => sum + item.quantity, 0) +
              input.quantity -
              line.quantity;
            if (total > 10)
              throw fail(
                'At most 10 packages per meal period and delivery week are allowed.',
                409,
                'WEEKLY_QUANTITY_LIMIT',
              );
            await assertCapacity(cart.lines, candidate, lineId);
          }
          if (input.quantity !== undefined) line.quantity = input.quantity;
          return lineId;
        }
        if (line.type === 'combo') {
          if (
            input.selection !== undefined ||
            input.selections !== undefined ||
            input.packageRevision !== undefined ||
            input.commercialRevision !== undefined
          )
            throw fail(
              'Weekly and review-only fields are not valid for combo lines.',
              400,
              'INVALID_CART_LINE_MUTATION',
            );
          const quantity = input.quantity ?? line.quantity;
          const slot = input.slot ?? line.slot;
          const changedSlot = slot !== line.slot;
          const increases = quantity > line.quantity;
          if (changedSlot || increases) {
            if (line.deliveryDate < getNextBusinessDate(now))
              throw fail(
                'The combo delivery date has passed and cannot be changed in place.',
                409,
                'DELIVERY_DATE_EXPIRED',
              );
            const review = await comboReview({ comboId: line.comboId, slot });
            if (!review.eligible)
              throw fail(
                'This combo is not currently eligible for the selected slot.',
                409,
                review.reasonCodes?.[0] ?? 'COMBO_UNAVAILABLE',
              );
            if (review.commercialRevision !== line.commercial.revision)
              throw fail(
                'Combo price or composition changed. Explicit commercial review is required.',
                409,
                'COMMERCIAL_RECONFIRMATION_REQUIRED',
              );
          }
          const destination =
            changedSlot &&
            cart.lines.find(
              (other) =>
                other.lineId !== lineId &&
                other.type === 'combo' &&
                other.comboId === line.comboId &&
                other.deliveryDate === line.deliveryDate &&
                other.slot === slot,
            );
          if (increases) {
            const candidate = {
              ...line.toObject(),
              quantity: quantity + (destination?.quantity ?? 0),
              slot,
            };
            await assertCapacity(cart.lines, candidate, [
              lineId,
              ...(destination ? [destination.lineId] : []),
            ]);
          }
          if (
            cart.lines
              .filter(
                (item) =>
                  item.type === 'combo' &&
                  item.comboId === line.comboId &&
                  item.deliveryDate === line.deliveryDate &&
                  item.lineId !== lineId &&
                  item.lineId !== destination?.lineId,
              )
              .reduce((sum, item) => sum + item.quantity, quantity + (destination?.quantity ?? 0)) >
            10
          )
            throw fail(
              'At most 10 units of a combo per delivery date are allowed.',
              409,
              'COMBO_QUANTITY_LIMIT',
            );
          if (destination) {
            mergeLineCommercial(destination, line);
            cart.lines.splice(cart.lines.indexOf(line), 1);
            return destination.lineId;
          }
          line.quantity = quantity;
          line.slot = slot;
          return lineId;
        }
        return lineId;
      },
    });
  }

  async function removeLine(customerId, expected, requestId, lineId) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { operation: 'remove', lineId },
      action: async (cart) => {
        const index = cart.lines.findIndex((item) => item.lineId === lineId);
        if (index < 0) throw fail('Cart line not found.', 404, 'RESOURCE_NOT_FOUND');
        cart.lines.splice(index, 1);
        return lineId;
      },
    });
  }

  async function clear(customerId, expected, requestId) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { operation: 'clear' },
      action: async (cart) => {
        cart.lines = [];
        cart.deliveryVerification = null;
        cart.deliveryChargeAcknowledgment = null;
        return null;
      },
    });
  }

  async function currentCommercial(line) {
    if (line.type === 'daily') {
      const snapshots = await getProductCommercialSnapshots([
        { productId: String(line.productId), variantId: line.variantId },
      ]);
      const current = snapshots.get(`${line.productId}:${line.variantId}`);
      if (!current)
        throw fail(
          'Current product details are unavailable.',
          409,
          'COMMERCIAL_VALIDATION_UNAVAILABLE',
        );
      let eligible = false;
      let reasonCode = 'DELIVERY_DATE_EXPIRED';
      const now = clock();
      if (line.deliveryDate >= getNextBusinessDate(now)) {
        const availability = await schedulingService.getAvailability({
          productId: String(line.productId),
          variantId: line.variantId,
          deliveryDate: line.deliveryDate,
          slot: line.slot,
        });
        eligible = availability.eligible === true && availability.selectedSlotEligible === true;
        reasonCode = availability.reasonCode ?? 'SELECTION_UNAVAILABLE';
      }
      return { revision: current.revision, commercial: current, eligible, reasonCode };
    }
    if (line.type === 'weekly') {
      const selections = line.selections.map((item) => ({
        deliveryDate: item.deliveryDate,
        productId: String(item.productId),
        variantId: item.variantId,
      }));
      const review = await weeklyReview({
        packageId: line.packageId,
        bookingSunday: addBusinessDays(line.deliveryWeek, -1),
        selections,
      });
      const snapshots = await getProductCommercialSnapshots(selections);
      const currentSelections = selections.map((item) => {
        const snapshot = snapshots.get(`${item.productId}:${item.variantId}`);
        if (!snapshot)
          throw fail(
            'Current weekly meal details are unavailable.',
            409,
            'COMMERCIAL_VALIDATION_UNAVAILABLE',
          );
        return { ...item, commercial: commercialWithRevision(snapshot, snapshot.materialRevision) };
      });
      return {
        revision: review.commercialRevision,
        commercial: {
          ...line.commercial.toObject(),
          name: review.package.name,
          pricePaise: review.pricePaise,
          revision: review.commercialRevision,
          materialRevision: review.commercialRevision,
        },
        selections: currentSelections,
        eligible: review.packageEligible === true && review.selection?.eligible === true,
        reasonCode: review.reasons?.[0] ?? null,
      };
    }
    const review = await comboReview({ comboId: line.comboId, slot: line.slot });
    if (
      !review.combo ||
      !Array.isArray(review.reviewedComponents) ||
      review.reviewedComponents.some((item) => !item.commercial)
    )
      throw fail(
        'Current combo details are unavailable.',
        409,
        'COMMERCIAL_VALIDATION_UNAVAILABLE',
      );
    const components = review.reviewedComponents.map((item) => ({
      productId: item.productId,
      variantId: item.variantId,
      quantity: item.quantity,
      name: item.commercial.name,
      variantName: item.commercial.variantName,
      commercial: item.commercial,
    }));
    return {
      revision: review.commercialRevision,
      commercial: {
        ...line.commercial.toObject(),
        name: review.combo.name,
        pricePaise: review.combo.pricePaise,
        revision: review.commercialRevision,
        materialRevision: review.commercialRevision,
      },
      components,
      eligible: review.eligible === true,
      reasonCode: review.reasonCodes?.[0] ?? null,
    };
  }

  function visibleCommercialDetails(snapshot) {
    if (!snapshot) return null;
    return {
      name: snapshot.name,
      variantName: snapshot.variantName,
      quantityAmount: snapshot.quantityAmount,
      quantityUnit: snapshot.quantityUnit,
      dietaryClassification: snapshot.dietaryClassification,
      ingredients: snapshot.ingredients,
      allergenStatus: snapshot.allergenStatus,
      allergens: snapshot.allergens,
    };
  }

  function commercialDifferences(line, current) {
    const differences = [];
    const compare = (field, previous, next) => {
      if (JSON.stringify(previous) !== JSON.stringify(next))
        differences.push({ field, previous, current: next });
    };
    for (const field of [
      'name',
      'variantName',
      'pricePaise',
      'quantityAmount',
      'quantityUnit',
      'dietaryClassification',
      'ingredients',
      'allergenStatus',
      'allergens',
    ])
      compare(field, line.commercial[field], current.commercial[field]);

    if (line.type === 'weekly') {
      const summarize = (selections) =>
        selections.map((item) => ({
          deliveryDate: item.deliveryDate,
          productId: String(item.productId),
          variantId: item.variantId,
          commercial: visibleCommercialDetails(item.commercial),
        }));
      compare('selectedMeals', summarize(line.selections), summarize(current.selections));
    }
    if (line.type === 'combo') {
      const summarize = (components) =>
        components.map((item) => ({
          productId: String(item.productId),
          variantId: item.variantId,
          quantity: item.quantity,
          name: item.name,
          variantName: item.variantName,
          commercial: visibleCommercialDetails(item.commercial),
        }));
      compare('components', summarize(line.components), summarize(current.components));
    }
    if (current.revision !== line.commercial.revision && differences.length === 0)
      differences.push({
        field: 'ingredientComposition',
        previous: line.commercial.ingredients,
        current: current.commercial.ingredients,
        detailsAvailable: false,
      });
    return differences;
  }

  async function commercialReview(customerId, expected, lineIds) {
    const cart = await Cart.findOne({ customerId });
    if (!cart || cart.expiresAt <= clock()) throw conflict();
    checkVersion(cart, expected);
    const reviews = [];
    for (const lineId of lineIds) {
      const line = cart.lines.find((item) => item.lineId === lineId);
      if (!line) throw fail('Cart line not found.', 404, 'RESOURCE_NOT_FOUND');
      const current = await currentCommercial(line);
      reviews.push({
        lineId,
        type: line.type,
        quantity: line.quantity,
        previous: {
          commercial: line.commercial,
          selections: line.selections,
          components: line.components,
          history: line.commercialHistory,
        },
        current: {
          commercial: current.commercial,
          selections: current.selections,
          components: current.components,
          revision: current.revision,
        },
        differences: commercialDifferences(line, current),
        priceDifferencePerUnitPaise: current.commercial.pricePaise - line.commercial.pricePaise,
        priceDifferencePaise:
          (current.commercial.pricePaise - line.commercial.pricePaise) * line.quantity,
        materialDetailsChanged: current.revision !== line.commercial.revision,
        acknowledgmentRequired: current.revision !== line.commercial.revision,
        eligible: current.eligible,
        blockingReasonCode: current.eligible ? null : current.reasonCode,
      });
    }
    return { cartId: cart.cartId, version: cart.__v, lines: reviews };
  }

  async function acknowledgeCommercial(customerId, expected, requestId, acknowledgments) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { operation: 'commercial-acknowledgment', acknowledgments },
      action: async (cart, now) => {
        const resolved = [];
        for (const item of acknowledgments) {
          assertLineNotProtected(cart, item.lineId);
          const line = cart.lines.find((row) => row.lineId === item.lineId);
          if (!line) throw fail('Cart line not found.', 404, 'RESOURCE_NOT_FOUND');
          const current = await currentCommercial(line);
          if (current.revision !== item.revision)
            throw fail(
              'Commercial details changed after review.',
              409,
              'COMMERCIAL_REVISION_CHANGED',
            );
          resolved.push({ line, current });
        }
        for (const { line, current } of resolved) {
          line.commercial = current.commercial;
          if (current.selections) line.selections = current.selections;
          if (current.components) line.components = current.components;
          line.commercialHistory = [];
          line.issues = line.issues.filter(
            (code) => !['PRICE_CHANGED', 'COMMERCIAL_DETAILS_CHANGED'].includes(code),
          );
          line.acknowledgedAt = now;
        }
        return resolved[0]?.line.lineId ?? null;
      },
    });
  }

  function rescheduleRevision(cart, line, targetDate, slot, commercialRevision) {
    return hash({
      cartId: cart.cartId,
      version: cart.__v,
      lineId: line.lineId,
      originalDate: line.deliveryDate,
      originalSlot: line.slot,
      quantity: line.quantity,
      targetDate,
      slot,
      commercialRevision,
    });
  }

  async function previewReschedule(customerId, expected, selections) {
    const cart = await Cart.findOne({ customerId });
    if (!cart || cart.expiresAt <= clock()) throw conflict();
    checkVersion(cart, expected);
    const targetDate = getNextBusinessDate(clock());
    const simulatedLines = cart.lines.map((line) => line.toObject());
    const eligible = [];
    const blocked = [];
    for (const selection of selections) {
      const line = cart.lines.find((item) => item.lineId === selection.lineId);
      if (!line) throw fail('Cart line not found.', 404, 'RESOURCE_NOT_FOUND');
      if (line.type !== 'daily' || line.deliveryDate >= targetDate) {
        blocked.push({
          lineId: line.lineId,
          reasonCode:
            line.type === 'weekly'
              ? 'WEEKLY_PACKAGE_RESCHEDULE_REQUIRES_NEW_CONFIGURATION'
              : line.type === 'combo'
                ? 'COMBO_REQUIRES_FRESH_SELECTION'
                : 'DELIVERY_DATE_NOT_EXPIRED',
        });
        continue;
      }
      try {
        const selected = await snapshot(
          String(line.productId),
          line.variantId,
          selection.slot,
          clock(),
          targetDate,
        );
        const simulatedSource = simulatedLines.find((item) => item.lineId === line.lineId);
        const candidate = { ...simulatedSource, deliveryDate: targetDate, slot: selection.slot };
        await assertCapacity(simulatedLines, candidate, line.lineId);
        const simulatedDestination = simulatedLines.find(
          (other) =>
            other.lineId !== line.lineId &&
            other.type === 'daily' &&
            String(other.productId) === String(line.productId) &&
            other.variantId === line.variantId &&
            other.deliveryDate === targetDate &&
            other.slot === selection.slot,
        );
        if (simulatedDestination) {
          simulatedDestination.quantity += line.quantity;
          simulatedLines.splice(simulatedLines.indexOf(simulatedSource), 1);
        } else Object.assign(simulatedSource, { deliveryDate: targetDate, slot: selection.slot });
        eligible.push({
          lineId: line.lineId,
          productId: String(line.productId),
          variantId: line.variantId,
          quantity: line.quantity,
          originalDate: line.deliveryDate,
          originalSlot: line.slot,
          proposedDate: targetDate,
          eligibleSlots: selected.eligibleSlots,
          slot: selection.slot,
          previous: line.commercial,
          current: selected.commercial,
          priceDifferencePaise:
            (selected.commercial.pricePaise - line.commercial.pricePaise) * line.quantity,
          mergingLineId:
            cart.lines.find(
              (other) =>
                other.lineId !== line.lineId &&
                other.type === 'daily' &&
                String(other.productId) === String(line.productId) &&
                other.variantId === line.variantId &&
                other.deliveryDate === targetDate &&
                other.slot === selection.slot,
            )?.lineId ?? null,
          reviewRevision: rescheduleRevision(
            cart,
            line,
            targetDate,
            selection.slot,
            selected.commercial.revision,
          ),
        });
      } catch (error) {
        blocked.push({
          lineId: line.lineId,
          reasonCode: error?.code ?? 'RESCHEDULE_VALIDATION_UNAVAILABLE',
        });
      }
    }
    return { cartId: cart.cartId, version: cart.__v, proposedDate: targetDate, eligible, blocked };
  }

  async function confirmReschedule(customerId, expected, requestId, selections) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { operation: 'reschedule', selections },
      action: async (cart, now) => {
        for (const item of selections) assertLineNotProtected(cart, item.lineId);
        const targetDate = getNextBusinessDate(now);
        if (selections.some((item) => item.targetDate !== targetDate))
          throw fail(
            'The proposed delivery date is no longer current.',
            409,
            'RESCHEDULE_REVIEW_STALE',
          );
        const prepared = [];
        for (const item of selections) {
          const line = cart.lines.find((row) => row.lineId === item.lineId);
          if (!line || line.type !== 'daily' || line.deliveryDate >= targetDate)
            throw fail(
              'Only expired ordinary product lines can be rescheduled.',
              409,
              'RESCHEDULE_NOT_ALLOWED',
            );
          const selected = await snapshot(
            String(line.productId),
            line.variantId,
            item.slot,
            now,
            targetDate,
          );
          if (
            selected.commercial.revision !== item.commercialRevision ||
            rescheduleRevision(cart, line, targetDate, item.slot, selected.commercial.revision) !==
              item.reviewRevision
          )
            throw fail(
              'The reschedule review is stale. Review the selection again.',
              409,
              'RESCHEDULE_REVIEW_STALE',
            );
          prepared.push({ line, selected, slot: item.slot });
        }
        for (const { line, selected, slot } of prepared) {
          const destination = cart.lines.find(
            (other) =>
              other.lineId !== line.lineId &&
              other.type === 'daily' &&
              String(other.productId) === String(line.productId) &&
              other.variantId === line.variantId &&
              other.deliveryDate === targetDate &&
              other.slot === slot,
          );
          const candidate = {
            ...line.toObject(),
            deliveryDate: targetDate,
            slot,
            commercial: selected.commercial,
            commercialHistory: [],
            issues: line.issues.filter(
              (code) =>
                !['DELIVERY_DATE_EXPIRED', 'PRICE_CHANGED', 'COMMERCIAL_DETAILS_CHANGED'].includes(
                  code,
                ),
            ),
          };
          await assertCapacity(
            cart.lines,
            { ...candidate, quantity: line.quantity + (destination?.quantity ?? 0) },
            [line.lineId, ...(destination ? [destination.lineId] : [])],
          );
          line.deliveryDate = targetDate;
          line.slot = slot;
          line.commercial = selected.commercial;
          line.commercialHistory = [];
          line.issues = line.issues.filter(
            (code) =>
              !['DELIVERY_DATE_EXPIRED', 'PRICE_CHANGED', 'COMMERCIAL_DETAILS_CHANGED'].includes(
                code,
              ),
          );
          line.acknowledgedAt = now;
          if (destination) {
            mergeLineCommercial(destination, line);
            cart.lines.splice(cart.lines.indexOf(line), 1);
          }
        }
        cart.deliveryVerification = null;
        return prepared[0]?.line.lineId ?? null;
      },
    });
  }

  async function selectAddress(customerId, expected, requestId, addressId) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { operation: 'select-address', addressId },
      action: async (cart) => {
        const result = await addressesService.list(customerId);
        if (!result.addresses.some((item) => item.addressId === addressId))
          throw fail('Address not found.', 404, 'RESOURCE_NOT_FOUND');
        cart.selectedAddressId = addressId;
        cart.addressSelectionMode = 'explicit';
        cart.deliveryVerification = null;
        cart.deliveryChargeAcknowledgment = null;
        return 'cart';
      },
    });
  }

  async function clearAddress(customerId, expected, requestId) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { operation: 'clear-address' },
      action: async (cart) => {
        cart.selectedAddressId = null;
        cart.addressSelectionMode = 'cleared';
        cart.deliveryVerification = null;
        cart.deliveryChargeAcknowledgment = null;
        return 'cart';
      },
    });
  }

  async function estimateDelivery(customerId, expected, requestId) {
    const cart = await Cart.findOne({ customerId });
    if (!cart || cart.expiresAt <= clock()) throw conflict();
    const requestPayload = { operation: 'delivery-estimate' };
    const priorRequest = cart.requests.find((item) => item.key === requestId);
    if (priorRequest) {
      if (priorRequest.fingerprint !== hash(requestPayload))
        throw fail(
          'This request identifier was already used with different content.',
          409,
          'IDEMPOTENCY_KEY_REUSED',
        );
      const current = await validateCart(cart, clock());
      const isVerified = current.delivery.verification === 'verified';
      return {
        cart: current,
        estimate: isVerified
          ? {
              status: 'serviceable',
              verificationStatus: 'verified',
              reasonCode: null,
              feePaisePerGroup: cart.deliveryVerification.feePaisePerGroup,
              groupCount: current.delivery.groupCount,
              totalFeePaise: current.delivery.currentDeliveryChargesPaise,
            }
          : {
              status: 'verification_unavailable',
              verificationStatus: 'unknown',
              reasonCode: 'DELIVERY_VERIFICATION_REQUIRED',
            },
      };
    }
    checkVersion(cart, expected);
    const address = await addressContext(customerId, cart);
    if (!address.address)
      throw fail(
        'Select an available saved address before delivery estimation.',
        409,
        'ADDRESS_REQUIRED',
      );
    if (!cart.lines.length)
      throw fail('Add cart selections before delivery estimation.', 409, 'CART_EMPTY');
    const groups = physicalGroups(cart.lines, address.selectedAddressId);
    const groupSignature = hash(
      groups.map(({ groupKey, deliveryDate, slot }) => ({ groupKey, deliveryDate, slot })),
    );
    if (!deliveryService?.estimateAddress)
      return {
        cart: await validateCart(cart, clock()),
        estimate: {
          status: 'verification_unavailable',
          reasonCode: 'DELIVERY_VERIFICATION_REQUIRED',
        },
      };
    const estimate = await deliveryService.estimateAddress(customerId, address.selectedAddressId);
    const configuration = await deliveryContext();
    const safeEstimate = {
      status: estimate.status,
      verificationStatus: estimate.verificationStatus,
      reasonCode: estimate.reasonCode,
      feePaisePerGroup: estimate.status === 'serviceable' ? estimate.feePaise : null,
      groupCount: groups.length,
      totalFeePaise: estimate.status === 'serviceable' ? estimate.feePaise * groups.length : null,
    };
    if (estimate.status !== 'serviceable')
      return { cart: await validateCart(cart, clock()), estimate: safeEstimate };
    if (
      configuration.configurationVersion !== estimate.deliveryConfigurationVersion ||
      address.book.version !== estimate.addressBookVersion
    )
      throw fail(
        'Address or delivery policy changed during estimation.',
        409,
        'DELIVERY_EVALUATION_STALE',
      );
    const revision = hash({
      addressId: address.selectedAddressId,
      addressRevision: address.addressRevision,
      configurationVersion: configuration.configurationVersion,
      configurationRevision: configuration.configurationRevision,
      groupSignature,
      groups: groups.map(({ groupKey }) => groupKey),
      feePaisePerGroup: estimate.feePaise,
      totalFeePaise: safeEstimate.totalFeePaise,
    });
    const updated = await mutate({
      customerId,
      expected,
      requestId,
      payload: requestPayload,
      action: async (currentCart, now) => {
        const currentAddress = await addressContext(customerId, currentCart);
        const currentConfiguration = await deliveryContext();
        const currentGroups = physicalGroups(currentCart.lines, currentAddress.selectedAddressId);
        const currentSignature = hash(
          currentGroups.map(({ groupKey, deliveryDate, slot }) => ({
            groupKey,
            deliveryDate,
            slot,
          })),
        );
        if (
          currentAddress.selectedAddressId !== address.selectedAddressId ||
          currentAddress.addressRevision !== address.addressRevision ||
          currentAddress.book.version !== address.book.version ||
          currentConfiguration.configurationRevision !== configuration.configurationRevision ||
          currentSignature !== groupSignature
        )
          throw fail(
            'Cart, address, or delivery policy changed during estimation.',
            409,
            'DELIVERY_EVALUATION_STALE',
          );
        currentCart.deliveryVerification = {
          addressId: address.selectedAddressId,
          addressBookVersion: address.book.version,
          addressRevision: address.addressRevision,
          configurationVersion: configuration.configurationVersion,
          configurationRevision: configuration.configurationRevision,
          groupSignature,
          feePaisePerGroup: estimate.feePaise,
          totalFeePaise: safeEstimate.totalFeePaise,
          revision,
          verifiedAt: now,
        };
        return 'cart';
      },
    });
    return { cart: updated, estimate: safeEstimate };
  }

  async function acknowledgeDeliveryCharges(customerId, expected, requestId, revision) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { operation: 'delivery-charge-acknowledgment', revision },
      action: async (cart, now) => {
        const data = await validateCart(cart, now);
        const context = data.delivery;
        if (
          !context.currentReviewRevision ||
          context.currentReviewRevision !== revision ||
          context.status === 'verification_required'
        )
          throw fail(
            'Delivery charges changed or are not verified. Estimate delivery again.',
            409,
            'DELIVERY_CHARGE_REVIEW_STALE',
          );
        cart.deliveryChargeAcknowledgment = {
          addressId: data.address.addressId,
          addressBookVersion: data.address.addressBookVersion,
          addressRevision: data.address.addressRevision,
          configurationVersion: context.configurationVersion,
          configurationRevision: cart.deliveryVerification.configurationRevision,
          groupSignature: context.groupSignature,
          groups: context.groups.map(({ groupKey, deliveryDate, slot, feePaise }) => ({
            groupKey,
            deliveryDate,
            slot,
            feePaise,
          })),
          totalFeePaise: context.currentDeliveryChargesPaise,
          revision,
          acknowledgedAt: now,
        };
        return 'cart';
      },
    });
  }

  async function readiness(customerId, expected) {
    const cart = await Cart.findOne({ customerId });
    if (!cart) return get(customerId);
    const now = clock();
    if (cart.expiresAt <= now) return get(customerId);
    checkVersion(cart, expected);
    return validateCart(cart, now);
  }

  async function recordActivity(customerId, expected, requestId) {
    return mutate({
      customerId,
      expected,
      requestId,
      payload: { operation: 'record-customer-cart-activity' },
      action: async () => 'cart',
    });
  }

  return {
    get,
    addDaily,
    weeklyReview,
    addWeekly,
    comboReview,
    addCombo,
    changeLine,
    removeLine,
    clear,
    commercialReview,
    acknowledgeCommercial,
    previewReschedule,
    confirmReschedule,
    selectAddress,
    clearAddress,
    estimateDelivery,
    acknowledgeDeliveryCharges,
    readiness,
    recordActivity,
    parseVersion: (value) => {
      const absent = /^"absent:(\d{13})"$/u.exec(value ?? '');
      if (absent) return { cartId: 'absent', version: 0, issuedAt: Number(absent[1]) };
      const match = /^"([0-9a-f-]{36}):(0|[1-9]\d*)"$/iu.exec(value ?? '');
      return match ? { cartId: match[1], version: Number(match[2]) } : null;
    },
  };
}
