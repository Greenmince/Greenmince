import {
  MEAL_PERIODS,
  ORDERING_REASON_CODES,
  ORDERING_REASON_MESSAGES,
  SCHEDULING_SLOTS,
} from '../../constants/scheduling.constants.js';
import { createSchedulingAdminService } from './schedulingAdmin.service.js';
import { createCatalogPublicService } from '../catalog/catalogPublic.service.js';
import {
  getBusinessWeekday,
  getDeliverySlotBoundaries,
  getNextBusinessDate,
} from '../../utils/scheduling/businessTime.js';
import { createProductCommercialRevisions } from '../../utils/catalog/commercialSnapshot.js';
import Product from '../../models/Product.js';
import Ingredient from '../../models/Ingredient.js';
import { AppError } from '../../utils/AppError.js';

const invalidDate = () =>
  new AppError(
    'Regular scheduling is available for the next delivery date only.',
    400,
    'DELIVERY_DATE_NOT_NEXT_DAY',
  );
const unavailable = () =>
  new AppError('Product or selling option is unavailable.', 404, 'RESOURCE_NOT_FOUND');
const invalidSlot = () =>
  new AppError(
    'The selected delivery slot is not configured for this product.',
    400,
    'INVALID_DELIVERY_SLOT',
  );

export function createSchedulingPublicService({
  schedulingService = createSchedulingAdminService(),
  catalogService = createCatalogPublicService(),
  clock = () => new Date(),
} = {}) {
  function resolveDate(requested, now) {
    const next = getNextBusinessDate(now);
    if (requested !== undefined && requested !== next) throw invalidDate();
    return next;
  }

  async function coordinatedRead(work) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const before = await schedulingService.getSchedulingCoordinationVersion();
      if (before === null) break;
      const result = await work();
      const after = await schedulingService.getSchedulingCoordinationVersion();
      if (before === after) return result;
    }
    throw new AppError(
      'Scheduling state changed; refresh and try again.',
      503,
      'SCHEDULING_STATE_UNRESOLVED',
    );
  }

  async function menusForDate(deliveryDate) {
    const values = await Promise.all(
      MEAL_PERIODS.map((mealPeriod) =>
        schedulingService.getEffectiveMenu({ deliveryDate, mealPeriod }),
      ),
    );
    return new Map(values.map((menu) => [menu.mealPeriod, menu]));
  }

  async function getPublicMealProductIds({ deliveryDate, now }) {
    return coordinatedRead(async () => {
      const [menus, operational] = await Promise.all([
        menusForDate(deliveryDate),
        schedulingService.resolveOperationalSnapshot({ deliveryDate }),
      ]);
      const weekend = [0, 6].includes(getBusinessWeekday(deliveryDate));
      return [
        ...new Set(
          MEAL_PERIODS.flatMap((period) => {
            if (
              weekend &&
              !operational.weekendMealExceptions.some(
                (exception) =>
                  exception.deliveryDate === deliveryDate &&
                  exception.mealPeriod === period &&
                  exception.enabled,
              )
            )
              return [];
            return (menus.get(period)?.offerings ?? [])
              .filter((offering) => offering.customerVisible)
              .map((offering) => offering.productId);
          }),
        ),
      ];
    });
  }

  async function evaluateSelections(selections, { deliveryDate, now }) {
    const results = await schedulingService.evaluateProductsForDelivery({
      selections: selections.map(({ productId, variantId, slot }) => ({
        productId,
        variantId,
        ...(slot ? { slot } : {}),
      })),
      deliveryDate,
      now,
    });
    return results;
  }

  return {
    getNextDeliveryDate: getNextBusinessDate,
    withCoordinatedRead: coordinatedRead,
    getPublicMealProductIds,

    async getStatus() {
      const now = clock();
      const status = await coordinatedRead(() => schedulingService.evaluateHomepageStatus({ now }));
      const deliveryWindows = Object.fromEntries(
        SCHEDULING_SLOTS.map((slot) => [
          slot,
          getDeliverySlotBoundaries(status.targetDeliveryDate, slot),
        ]),
      );
      return {
        ...status,
        deliveryWindows,
        mealPeriods: {
          breakfast: {
            visible: status.mealPeriodVisibility?.breakfast ?? false,
            eligible: status.mealPeriodEligibility?.breakfast === true,
            state: status.breakfast.state,
            reasonCode: status.breakfast.reasonCode,
            message: status.breakfast.message,
          },
          lunch: {
            visible: status.mealPeriodVisibility?.lunch ?? false,
            eligible: status.mealPeriodEligibility?.lunch === true,
            weekend: status.weekendMealAvailability.lunch,
            reasonCode: status.mealPeriodVisibility?.lunch
              ? status.mealPeriodEligibility?.lunch
                ? null
                : (status.effectiveOrdering.reasonCode ?? ORDERING_REASON_CODES.MEAL_PERIOD_CLOSED)
              : status.weekendMealAvailability.lunch === 'unavailable_by_default'
                ? ORDERING_REASON_CODES.WEEKEND_MEAL_UNAVAILABLE
                : ORDERING_REASON_CODES.MEAL_MENU_UNAVAILABLE,
            message: status.mealPeriodVisibility?.lunch
              ? status.mealPeriodEligibility?.lunch
                ? null
                : ORDERING_REASON_MESSAGES[
                    status.effectiveOrdering.reasonCode ?? ORDERING_REASON_CODES.MEAL_PERIOD_CLOSED
                  ]
              : ORDERING_REASON_MESSAGES[
                  status.weekendMealAvailability.lunch === 'unavailable_by_default'
                    ? ORDERING_REASON_CODES.WEEKEND_MEAL_UNAVAILABLE
                    : ORDERING_REASON_CODES.MEAL_MENU_UNAVAILABLE
                ],
          },
          dinner: {
            visible: status.mealPeriodVisibility?.dinner ?? false,
            eligible: status.mealPeriodEligibility?.dinner === true,
            weekend: status.weekendMealAvailability.dinner,
            reasonCode: status.mealPeriodVisibility?.dinner
              ? status.mealPeriodEligibility?.dinner
                ? null
                : (status.effectiveOrdering.reasonCode ?? ORDERING_REASON_CODES.MEAL_PERIOD_CLOSED)
              : status.weekendMealAvailability.dinner === 'unavailable_by_default'
                ? ORDERING_REASON_CODES.WEEKEND_MEAL_UNAVAILABLE
                : ORDERING_REASON_CODES.MEAL_MENU_UNAVAILABLE,
            message: status.mealPeriodVisibility?.dinner
              ? status.mealPeriodEligibility?.dinner
                ? null
                : ORDERING_REASON_MESSAGES[
                    status.effectiveOrdering.reasonCode ?? ORDERING_REASON_CODES.MEAL_PERIOD_CLOSED
                  ]
              : ORDERING_REASON_MESSAGES[
                  status.weekendMealAvailability.dinner === 'unavailable_by_default'
                    ? ORDERING_REASON_CODES.WEEKEND_MEAL_UNAVAILABLE
                    : ORDERING_REASON_CODES.MEAL_MENU_UNAVAILABLE
                ],
          },
        },
        publicMessages: status.publicMessages ?? [],
      };
    },

    async getMenu({ deliveryDate: requestedDate } = {}) {
      const now = clock();
      const deliveryDate = resolveDate(requestedDate, now);
      return coordinatedRead(async () => {
        const [menus, operational] = await Promise.all([
          menusForDate(deliveryDate),
          schedulingService.resolveOperationalSnapshot({ deliveryDate }),
        ]);
        const allOfferings = MEAL_PERIODS.flatMap((period) => menus.get(period)?.offerings ?? []);
        const products = await catalogService.getPublicProductsByIds(
          [...new Set(allOfferings.map((offering) => offering.productId))],
          { deliveryDate, now },
        );
        const productsById = new Map(products.map((product) => [product.id, product]));
        const selections = allOfferings.map((offering) => ({
          productId: offering.productId,
          variantId: offering.variantId,
        }));
        const evaluations = await evaluateSelections(selections, { deliveryDate, now });
        const evaluationByKey = new Map();
        allOfferings.forEach((offering, index) => {
          evaluationByKey.set(`${offering.productId}:${offering.variantId}`, evaluations[index]);
        });
        const mealPeriods = {};
        for (const period of MEAL_PERIODS) {
          const menu = menus.get(period);
          const weekendExceptionEnabled = operational.weekendMealExceptions.some(
            (exception) =>
              exception.deliveryDate === deliveryDate &&
              exception.mealPeriod === period &&
              exception.enabled,
          );
          const weekend = [0, 6].includes(getBusinessWeekday(deliveryDate));
          const offerings = (menu?.offerings ?? [])
            .filter((offering) => offering.customerVisible)
            .map((offering) => {
              const product = productsById.get(offering.productId);
              const availability = evaluationByKey.get(
                `${offering.productId}:${offering.variantId}`,
              );
              const variant = product?.variants.find((item) => item.id === offering.variantId);
              if (!product || !variant || !availability) return null;
              return {
                product: {
                  id: product.id,
                  slug: product.slug,
                  name: product.name,
                  shortDescription: product.shortDescription,
                  description: product.description,
                  dietaryClassification: product.dietaryClassification,
                  images: product.images,
                  type: product.type,
                  orderingPolicy: product.orderingPolicy,
                  category: product.category,
                  primaryCategory: product.primaryCategory,
                  promotionalCategories: product.promotionalCategories,
                },
                variant,
                displayOrder: offering.displayOrder,
                availability,
              };
            })
            .filter(Boolean);
          const defaultWeekendClosed = weekend && !weekendExceptionEnabled;
          mealPeriods[period] = {
            deliveryDate,
            source: menu?.source ?? 'none',
            customerMessage: menu?.customerMessage ?? null,
            published: menu?.published === true,
            visible: !defaultWeekendClosed && offerings.length > 0,
            eligible: !defaultWeekendClosed && offerings.some((item) => item.availability.eligible),
            weekendExceptionEnabled,
            offerings: defaultWeekendClosed ? [] : offerings,
            reasonCode: defaultWeekendClosed
              ? ORDERING_REASON_CODES.WEEKEND_MEAL_UNAVAILABLE
              : offerings.length === 0
                ? ORDERING_REASON_CODES.MEAL_MENU_UNAVAILABLE
                : offerings.some((item) => item.availability.eligible)
                  ? null
                  : offerings[0]?.availability.reasonCode,
            message: defaultWeekendClosed
              ? ORDERING_REASON_MESSAGES.WEEKEND_MEAL_UNAVAILABLE
              : offerings.length === 0
                ? ORDERING_REASON_MESSAGES.MEAL_MENU_UNAVAILABLE
                : offerings.some((item) => item.availability.eligible)
                  ? null
                  : offerings[0]?.availability.message,
          };
        }
        return {
          deliveryDate,
          evaluatedAt: now.toISOString(),
          timeZone: 'Asia/Kolkata',
          mealPeriods,
          publicMessages: operational.customerMessages ?? [],
          advisory: true,
          capacityReserved: false,
        };
      });
    },

    async getAvailability({ productId, variantId, deliveryDate: requestedDate, slot }) {
      const now = clock();
      const deliveryDate = resolveDate(requestedDate, now);
      return coordinatedRead(async () => {
        const product = await catalogService.getPublicProductById(productId, { deliveryDate, now });
        if (!product) throw unavailable();
        if (product.type === 'meal' || product.orderingPolicy !== 'regular') {
          const visibleMealIds = await getPublicMealProductIds({ deliveryDate, now });
          if (!visibleMealIds.includes(productId)) throw unavailable();
        }
        const variant = product.variants.find((item) => item.id === variantId);
        if (!variant) throw unavailable();
        if (slot) {
          const fixedSlot = { breakfast: 'morning', lunch: 'noon', dinner: 'evening' }[
            product.orderingPolicy
          ];
          const configured = product.allowedDeliverySlots ?? SCHEDULING_SLOTS;
          if ((fixedSlot && slot !== fixedSlot) || !configured.includes(slot)) throw invalidSlot();
        }
        const [availability] = await evaluateSelections([{ productId, variantId, slot }], {
          deliveryDate,
          now,
        });
        if (!availability || availability.catalog.customerVisible !== true) throw unavailable();
        const source = await Product.findById(productId)
          .select('name dietaryClassification allergenInformation variants')
          .lean();
        const sourceVariant = source?.variants.find((item) => item.id === variantId);
        const ingredientIds = sourceVariant?.composition.map((item) => item.ingredientId) ?? [];
        const ingredients = await Ingredient.find({
          _id: { $in: ingredientIds },
          status: 'active',
          archivedAt: null,
        })
          .select('name')
          .sort({ _id: 1 })
          .lean();
        return {
          product: { id: product.id, slug: product.slug, name: product.name },
          variant,
          deliveryDate,
          evaluatedAt: now.toISOString(),
          configuredSlots: availability.configuredSlots,
          eligibleSlots: availability.currentlyEligibleSlots,
          deliverySlotWindows: availability.deliverySlotWindows,
          selectedSlot: availability.selectedSlot,
          selectedSlotEligible: availability.selectedSlotEligible,
          commercialRevision: createProductCommercialRevisions({
            productId: product.id,
            productName: source?.name,
            dietaryClassification: source?.dietaryClassification,
            allergenInformation: source?.allergenInformation,
            variantId: variant.id,
            variantName: variant.name,
            quantity: variant.quantity,
            pricePaise: variant.pricePaise,
            composition:
              sourceVariant?.composition.map((item) => ({
                ingredientId: String(item.ingredientId),
                quantityBaseUnits: item.quantityBaseUnits,
              })) ?? [],
            ingredients: ingredients.map((item) => item.name),
          }).revision,
          eligible: availability.eligible,
          reasonCode: availability.reasonCode,
          reasonCodes: availability.reasonCodes,
          message: availability.message,
          publicMessages:
            (await schedulingService.resolveOperationalSnapshot({ deliveryDate }))
              .customerMessages ?? [],
          advisory: true,
          capacityReserved: false,
        };
      });
    },

    async getAvailabilityBatch({ selections, deliveryDate: requestedDate }) {
      const now = clock();
      const deliveryDate = resolveDate(requestedDate, now);
      if (!Array.isArray(selections) || selections.length > 100)
        throw new AppError(
          'Availability batch exceeds the supported size.',
          400,
          'INVALID_AVAILABILITY_BATCH',
        );
      return coordinatedRead(() => evaluateSelections(selections, { deliveryDate, now }));
    },

    async enrichCatalogProducts(products, { now }) {
      const deliveryDate = getNextBusinessDate(now);
      const selections = products.flatMap((product) =>
        product.variants.map((variant) => ({ productId: product.id, variantId: variant.id })),
      );
      if (selections.length === 0) return products;
      const evaluations = await coordinatedRead(() =>
        evaluateSelections(selections, { deliveryDate, now }),
      );
      let index = 0;
      return products.map((product) => ({
        ...product,
        scheduling: {
          deliveryDate,
          advisory: true,
          capacityReserved: false,
        },
        variants: product.variants.map((variant) => ({
          ...variant,
          orderingAvailability: evaluations[index++],
        })),
      }));
    },
  };
}
