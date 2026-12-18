import WeeklyMealPackage from '../../models/WeeklyMealPackage.js';
import CatalogHierarchyFence from '../../models/CatalogHierarchyFence.js';
import AuditLog from '../../models/AuditLog.js';
import SchedulingFence from '../../models/SchedulingFence.js';
import { createSchedulingAdminService } from '../scheduling/schedulingAdmin.service.js';
import { createCatalogPublicService } from '../catalog/catalogPublic.service.js';
import { withCatalogTransaction } from '../../utils/catalog/catalogTransactions.js';
import {
  ensureSchedulingFence,
  writeSchedulingFence,
} from '../../utils/scheduling/schedulingCoordination.js';
import {
  getWeeklyPackageWeek,
  getWeeklyPackageBookingState,
  getBusinessWeekday,
  getDeliverySlotBoundaries,
} from '../../utils/scheduling/businessTime.js';
import { AppError } from '../../utils/AppError.js';

const retention = 365 * 24 * 60 * 60 * 1000;
const periodSlot = { breakfast: 'morning', lunch: 'noon', dinner: 'evening' };
const fail = (message, status, code) => new AppError(message, status, code);
const notFound = () => fail('Weekly package not found.', 404, 'RESOURCE_NOT_FOUND');
const projection = (doc) => ({
  id: String(doc.packageId),
  mealPeriod: doc.mealPeriod,
  name: doc.name,
  description: doc.description,
  pricePaise: doc.pricePaise,
  status: doc.status,
  available: doc.available,
  archivedAt: doc.archivedAt ?? null,
  version: doc.__v,
  createdAt: doc.createdAt,
  updatedAt: doc.updatedAt,
});

export function createWeeklyPackagesService({
  schedulingService = createSchedulingAdminService(),
  catalogService = createCatalogPublicService(),
  clock = () => new Date(),
} = {}) {
  async function definition(id, { publicOnly = false } = {}) {
    const query = WeeklyMealPackage.findOne({
      packageId: id,
      ...(publicOnly ? { status: 'active' } : {}),
    });
    const result = await query.lean();
    if (!result) {
      if (publicOnly)
        throw fail('Weekly package is not configured.', 404, 'PACKAGE_NOT_CONFIGURED');
      throw notFound();
    }
    return result;
  }
  async function weekData(mealPeriod, week, now) {
    const days = [];
    for (const deliveryDate of week.deliveryDates) {
      const [menu, operational] = await Promise.all([
        schedulingService.getEffectiveMenu({ deliveryDate, mealPeriod }),
        schedulingService.resolveOperationalSnapshot({ deliveryDate }),
      ]);
      const offerings = menu.offerings ?? [];
      const evaluations = offerings.length
        ? await schedulingService.evaluateProductsForDelivery({
            selections: offerings.map(({ productId, variantId }) => ({
              productId,
              variantId,
              slot: periodSlot[mealPeriod],
            })),
            deliveryDate,
            now,
            evaluationMode: 'weekly-package',
          })
        : [];
      const products = await catalogService.getPublicProductsByIds(
        [...new Set(offerings.map((row) => row.productId))],
        { deliveryDate, now },
      );
      const byId = new Map(products.map((item) => [item.id, item]));
      const meals = offerings
        .map((offering, index) => {
          const product = byId.get(offering.productId);
          const variant = product?.variants.find((item) => item.id === offering.variantId);
          if (!product || !variant) return null;
          const eligibility = evaluations[index];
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
              category: product.category,
              primaryCategory: product.primaryCategory,
              promotionalCategories: product.promotionalCategories,
            },
            variant,
            eligible: eligibility?.eligible === true && product.orderingPolicy === mealPeriod,
            reasons:
              eligibility?.eligible && product.orderingPolicy === mealPeriod
                ? []
                : product.orderingPolicy !== mealPeriod
                  ? ['INVALID_SELECTED_MEAL']
                  : (eligibility?.reasonCodes ?? ['ELIGIBILITY_INPUTS_UNRESOLVED']),
          };
        })
        .filter(Boolean);
      const slot = periodSlot[mealPeriod];
      const closed =
        operational.operational?.kitchenOperating === false ||
        operational.operational?.newOrderAcceptance === false ||
        operational.operational?.mealPeriodAcceptance?.[mealPeriod] === false ||
        operational.operational?.deliveryDateClosures?.includes(deliveryDate) ||
        operational.operational?.deliverySlotClosures?.some(
          (item) => item.deliveryDate === deliveryDate && item.slot === slot,
        );
      days.push({
        deliveryDate,
        weekday: getBusinessWeekday(deliveryDate),
        slot,
        deliveryWindow: getDeliverySlotBoundaries(deliveryDate, slot),
        menuResolved: menu.resolved === true,
        menuPublished: menu.published === true,
        operationallyClosed: Boolean(closed),
        meals,
      });
    }
    return days;
  }
  function bookingWindow(mealPeriod) {
    return {
      timeZone: 'Asia/Kolkata',
      day: 'Sunday',
      opensAt: '15:00',
      closesAt: mealPeriod === 'breakfast' ? '21:00' : '24:00',
      openInclusive: true,
      closeExclusive: true,
    };
  }
  async function publicEvaluation(pkg, week, options = {}) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const current = await WeeklyMealPackage.findOne({
        packageId: pkg.packageId,
        ...(options.includeInactive ? {} : { status: 'active' }),
      }).lean();
      if (!current) throw notFound();
      const schedulingBefore = await schedulingService.getSchedulingCoordinationVersion();
      const hierarchyBefore =
        (await CatalogHierarchyFence.findById('category-hierarchy').lean())?.version ?? 0;
      const now = clock();
      const result = await evaluatePackage(current, week, { ...options, now });
      const [schedulingAfter, hierarchyAfter, currentAfter] = await Promise.all([
        schedulingService.getSchedulingCoordinationVersion(),
        CatalogHierarchyFence.findById('category-hierarchy').lean(),
        WeeklyMealPackage.findOne({
          packageId: pkg.packageId,
          ...(options.includeInactive ? {} : { status: 'active' }),
        }).lean(),
      ]);
      if (!currentAfter) throw notFound();
      if (
        schedulingBefore !== null &&
        schedulingBefore === schedulingAfter &&
        hierarchyBefore === (hierarchyAfter?.version ?? 0) &&
        current.__v === currentAfter.__v
      )
        return result;
    }
    throw fail(
      'Availability changed; refresh and try again.',
      503,
      'WEEKLY_ELIGIBILITY_UNRESOLVED',
    );
  }

  async function evaluatePackage(pkg, week, { selected, now }) {
    const dates = await weekData(pkg.mealPeriod, week, now);
    const dateAvailability = dates.map((day) => ({
      deliveryDate: day.deliveryDate,
      eligible:
        day.menuResolved &&
        day.menuPublished &&
        !day.operationallyClosed &&
        day.meals.some((meal) => meal.eligible),
      reason:
        !day.menuResolved || !day.menuPublished
          ? 'INCOMPLETE_WEEKLY_MENU'
          : day.operationallyClosed
            ? 'OPERATIONAL_CLOSURE'
            : day.meals.some((meal) => meal.eligible)
              ? null
              : 'NO_ELIGIBLE_MEAL',
    }));
    const state = getWeeklyPackageBookingState(now, pkg.mealPeriod);
    const availabilityReasons = [];
    if (pkg.status !== 'active') availabilityReasons.push('PACKAGE_INACTIVE');
    if (!pkg.available) availabilityReasons.push('PACKAGE_UNAVAILABLE');
    if (state === 'not_open') availabilityReasons.push('BOOKING_NOT_OPEN');
    if (state === 'closed') availabilityReasons.push('BOOKING_CLOSED');
    if (state === 'wrong_booking_day') availabilityReasons.push('WRONG_BOOKING_DAY');
    for (const item of dateAvailability) if (!item.eligible) availabilityReasons.push(item.reason);
    const packageEligible = availabilityReasons.length === 0;
    let selectionResult;
    if (selected) {
      const checks = selected.map(({ deliveryDate, productId, variantId }) => {
        const day = dates.find((item) => item.deliveryDate === deliveryDate);
        const meal = day?.meals.find(
          (item) => item.product.id === productId && item.variant.id === variantId,
        );
        return {
          deliveryDate,
          productId,
          variantId,
          eligible: meal?.eligible === true,
          mealPeriod: pkg.mealPeriod,
          slot: periodSlot[pkg.mealPeriod],
          deliveryWindow: getDeliverySlotBoundaries(deliveryDate, periodSlot[pkg.mealPeriod]),
          availabilityReasons: meal?.reasons ?? ['INVALID_SELECTED_MEAL'],
          meal: meal ?? null,
        };
      });
      selectionResult = {
        eligible: packageEligible && checks.length === 5 && checks.every((item) => item.eligible),
        selections: checks.map(
          ({
            deliveryDate,
            productId,
            variantId,
            eligible,
            mealPeriod,
            slot,
            deliveryWindow,
            availabilityReasons,
            meal,
          }) => ({
            deliveryDate,
            productId,
            variantId,
            mealPeriod,
            slot,
            deliveryWindow,
            eligible,
            availabilityReasons,
            product: meal?.product ?? null,
            variant: meal?.variant ?? null,
          }),
        ),
        reason: checks.some((item) => !item.eligible) ? 'INVALID_SELECTED_MEAL' : null,
      };
    }
    return {
      package: projection(pkg),
      bookingSunday: week.bookingSunday,
      deliveryDates: week.deliveryDates,
      bookingWindow: bookingWindow(pkg.mealPeriod),
      fixedSlot: periodSlot[pkg.mealPeriod],
      pricePaise: pkg.pricePaise,
      paymentPolicy: 'online_advance_full_payment',
      packageEligible,
      bookingState: state,
      reasons: [...new Set(availabilityReasons)],
      dateAvailability,
      ...(selected ? { selection: selectionResult } : {}),
      ...(selected ? {} : { days: dates }),
      advisory: true,
      capacityReserved: false,
    };
  }
  async function adminMutation({ id, expectedVersion, request, create }) {
    await ensureSchedulingFence();
    try {
      return await withCatalogTransaction(async (session) => {
        const fence = await SchedulingFence.findById('scheduling').session(session).lean();
        await writeSchedulingFence(session, fence?.version ?? 0);
        let doc;
        let eventName;
        let previousState;
        if (!id) {
          doc = new WeeklyMealPackage({
            ...create,
            createdBy: request.auth.user._id,
            updatedBy: request.auth.user._id,
          });
          eventName = 'admin.weekly_package.created';
        } else {
          doc = await WeeklyMealPackage.findOne({ packageId: id }).session(session);
          if (!doc) throw notFound();
          if (doc.__v !== expectedVersion)
            throw fail('Weekly package changed; reload and retry.', 409, 'VERSION_CONFLICT');
          const allowedNextStates = {
            draft: ['draft', 'active', 'archived'],
            active: ['active', 'archived'],
            archived: ['archived'],
          };
          if (create.status && !allowedNextStates[doc.status]?.includes(create.status))
            throw fail(
              'Weekly package lifecycle transition is not allowed.',
              409,
              'INVALID_LIFECYCLE_TRANSITION',
            );
          previousState = doc.status;
          for (const [key, value] of Object.entries(create)) doc[key] = value;
          if (create.status === 'archived') {
            doc.available = false;
            doc.archivedAt = doc.archivedAt ?? clock();
          }
          doc.updatedBy = request.auth.user._id;
          eventName = 'admin.weekly_package.updated';
        }
        await doc.save({ session });
        const now = new Date();
        await AuditLog.create(
          [
            {
              actorId: request.auth.user._id,
              eventName,
              targetType: 'weekly_meal_package',
              targetId: doc.packageId,
              result: 'success',
              requestId: request.id,
              occurredAt: now,
              purgeAt: new Date(now.getTime() + retention),
              metadata: {
                context: 'admin',
                affectedScope: doc.mealPeriod,
                ...(previousState
                  ? { previousState, newState: doc.status }
                  : { newState: doc.status }),
              },
            },
          ],
          { session },
        );
        return projection(doc);
      });
    } catch (error) {
      if (error?.code === 11000) {
        throw fail(
          'A weekly package already exists for this meal period.',
          409,
          'DUPLICATE_WEEKLY_PACKAGE',
        );
      }
      throw error;
    }
  }
  return {
    async listAdmin() {
      return (await WeeklyMealPackage.find({}).sort({ mealPeriod: 1 })).map(projection);
    },
    async getAdmin(id) {
      const doc = await WeeklyMealPackage.findOne({ packageId: id });
      if (!doc) throw notFound();
      return projection(doc);
    },
    async create(input, request) {
      return adminMutation({ request, create: input });
    },
    async update(id, expectedVersion, input, request) {
      return adminMutation({ id, expectedVersion, request, create: input });
    },
    async preview(id) {
      const pkg = await definition(id);
      return {
        ...(await publicEvaluation(
          pkg,
          getWeeklyPackageWeek(clock(), pkg.mealPeriod, { discovery: true }),
          { includeInactive: true },
        )),
        preview: true,
      };
    },
    async listPublic() {
      const packages = await WeeklyMealPackage.find({ status: 'active' })
        .sort({ mealPeriod: 1 })
        .lean();
      return Promise.all(
        packages.map(async (pkg) => {
          const week = getWeeklyPackageWeek(clock(), pkg.mealPeriod, { discovery: true });
          const result = await publicEvaluation(pkg, week);
          delete result.days;
          return result;
        }),
      );
    },
    async detail(id) {
      const pkg = await definition(id, { publicOnly: true });
      return publicEvaluation(
        pkg,
        getWeeklyPackageWeek(clock(), pkg.mealPeriod, { discovery: true }),
      );
    },
    async eligibility(id, input) {
      const pkg = await definition(id, { publicOnly: true });
      const week = getWeeklyPackageWeek(clock(), pkg.mealPeriod);
      if (input.bookingSunday !== week.bookingSunday)
        throw fail('Requested delivery week is stale.', 409, 'STALE_DELIVERY_WEEK');
      const expected = week.deliveryDates;
      const selectedDates = Array.isArray(input.selections)
        ? input.selections.map((item) => item.deliveryDate)
        : [];
      if (
        selectedDates.length !== expected.length ||
        new Set(selectedDates).size !== expected.length ||
        expected.some((deliveryDate) => !selectedDates.includes(deliveryDate))
      )
        throw fail(
          'Selections must cover the requested Monday-Friday week.',
          400,
          'INVALID_SELECTION_DATES',
        );
      return publicEvaluation(pkg, week, { selected: input.selections });
    },
  };
}
