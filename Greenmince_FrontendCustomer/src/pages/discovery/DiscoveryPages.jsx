import { useMemo, useState } from 'react';
import { Link, useSearchParams, useParams } from 'react-router';
import ContentContainer from '../../components/common/ContentContainer.jsx';
import EmptyState from '../../components/common/EmptyState.jsx';
import LoadingSkeleton from '../../components/common/LoadingSkeleton.jsx';
import QueryErrorState from '../../components/common/QueryErrorState.jsx';
import MealOfferingCard from '../../components/meals/MealOfferingCard.jsx';
import WeeklyPackageCard from '../../components/weeklyPackages/WeeklyPackageCard.jsx';
import ComboOfferCard from '../../components/combos/ComboOfferCard.jsx';
import SpecialDayCard from '../../components/specialDays/SpecialDayCard.jsx';
import CartAddButton from '../../components/cart/CartAddButton.jsx';
import StatusIndicator from '../../components/common/StatusIndicator.jsx';
import { formatBusinessDate, isBusinessDateString } from '../../utils/businessDate.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import {
  DELIVERY_SLOT_OPTIONS,
  formatDeliverySlot,
  isSupportedDeliverySlot,
} from '../../utils/deliverySlots.js';
import {
  useGetHomepageOrderingStatusQuery,
  useGetNextDayMealMenuQuery,
} from '../../redux/api/schedulingApi.js';
import {
  useAddWeeklyCartLineMutation,
  useReviewWeeklyCartSelectionMutation,
} from '../../redux/api/cartApi.js';
import {
  useGetPublicWeeklyPackagesQuery,
  useGetPublicWeeklyPackageQuery,
  useCheckWeeklyPackageEligibilityMutation,
} from '../../redux/api/weeklyPackagesApi.js';
import {
  useGetPublicComboOffersQuery,
  useGetPublicComboOfferQuery,
  useGetPublicComboAvailabilityQuery,
} from '../../redux/api/combosApi.js';
import {
  useGetPublicSpecialDaysQuery,
  useGetPublicSpecialDayQuery,
} from '../../redux/api/specialDaysApi.js';
import useCustomerCartAccess from '../../components/cart/useCustomerCartAccess.js';

const periods = ['breakfast', 'lunch', 'dinner'];
const periodLabels = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const emptyArray = [];
const emptySelection = {};

function DiscoveryFrame({ title, intro, children }) {
  return (
    <ContentContainer className="py-8 sm:py-12 lg:py-14">
      <header className="mb-7 max-w-3xl">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-forest">
          Greenmince discovery
        </p>
        <h1 className="mt-2 font-display text-3xl text-ink sm:text-4xl">{title}</h1>
        <p className="mt-3 text-sm leading-6 text-ink/70 sm:text-base">{intro}</p>
      </header>
      {children}
    </ContentContainer>
  );
}

function BackLink({ to, children = 'Back to discovery' }) {
  return (
    <Link
      className="inline-flex min-h-11 items-center font-semibold text-forest underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
      to={to}
    >
      {children}
    </Link>
  );
}

function ChoiceField({ label, value, onChange, options, disabled = false }) {
  return (
    <label className="grid min-w-0 gap-1 text-sm font-semibold text-ink">
      {label}
      <select
        className="min-h-11 w-full rounded-lg border border-line bg-surface px-3 text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest disabled:opacity-60"
        value={value}
        onChange={onChange}
        disabled={disabled}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function DailyMealsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const period = periods.includes(searchParams.get('period')) ? searchParams.get('period') : 'all';
  const date = searchParams.get('deliveryDate') || '';
  const validDate = !date || isBusinessDateString(date);
  const statusQuery = useGetHomepageOrderingStatusQuery(undefined);
  const query = useGetNextDayMealMenuQuery(date || undefined, {
    skip: !validDate,
    refetchOnFocus: true,
  });
  const menu = query.data;
  const supportedDate = menu?.deliveryDate || statusQuery.data?.targetDeliveryDate || '';
  const allOfferings = periods.flatMap((key) =>
    (menu?.mealPeriods?.[key]?.offerings || []).map((offering) => ({ key, offering })),
  );
  const shown =
    period === 'all' ? allOfferings : allOfferings.filter((item) => item.key === period);
  const changeParam = (key, value) => {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(key, value);
    else next.delete(key);
    setSearchParams(next);
  };
  return (
    <DiscoveryFrame
      title="Daily meals"
      intro="Browse the effective breakfast, lunch and dinner menu. Delivery date and order eligibility come from the scheduling service."
    >
      <div className="mb-6 grid gap-3 rounded-xl border border-line bg-sage/50 p-4 sm:grid-cols-[minmax(12rem,1fr)_minmax(12rem,1fr)]">
        <ChoiceField
          label="Meal period"
          value={period}
          onChange={(event) =>
            changeParam('period', event.target.value === 'all' ? '' : event.target.value)
          }
          options={[
            { value: 'all', label: 'All meal periods' },
            ...periods.map((key) => ({ value: key, label: periodLabels[key] })),
          ]}
        />
        <label className="grid gap-1 text-sm font-semibold text-ink">
          Delivery date (IST business date)
          <input
            aria-label="Delivery date (IST business date)"
            type="date"
            value={date || supportedDate}
            min={supportedDate || undefined}
            max={supportedDate || undefined}
            onChange={(event) => changeParam('deliveryDate', event.target.value)}
            className="min-h-11 rounded-lg border border-line bg-surface px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
          />
        </label>
      </div>
      {!validDate ? (
        <p role="alert" className="mb-5 text-sm text-red-800">
          Enter a valid delivery date.
        </p>
      ) : null}
      {query.isLoading ? (
        <LoadingSkeleton label="Loading the effective meal menu" count={3} />
      ) : null}
      {!query.isLoading && query.isError ? (
        <QueryErrorState
          title="The meal menu could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      ) : null}
      {!query.isLoading && !query.isError && shown.length === 0 ? (
        <EmptyState
          title={
            period === 'all'
              ? 'No daily meals are published for this date'
              : `No ${periodLabels[period].toLowerCase()} offerings for this date`
          }
        >
          The menu service has not returned a customer-visible offering for this selection. The menu
          API accepts the backend-supported next delivery date only.
        </EmptyState>
      ) : null}
      {!query.isLoading && !query.isError && shown.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {shown.map(({ key, offering }) => (
            <MealOfferingCard
              key={`${key}-${offering.product.id}-${offering.variant.id}`}
              period={periodLabels[key]}
              deliveryDate={menu.mealPeriods[key]?.deliveryDate || menu.deliveryDate}
              offering={offering}
            />
          ))}
        </div>
      ) : null}
      {menu ? (
        <p className="mt-5 text-xs text-ink/60">
          Schedule evaluated at{' '}
          {menu.evaluatedAt
            ? new Intl.DateTimeFormat('en-IN', {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: 'Asia/Kolkata',
              }).format(new Date(menu.evaluatedAt))
            : 'a time supplied by Greenmince'}{' '}
          (Asia/Kolkata). Eligibility is advisory and can change before ordering.
        </p>
      ) : null}
    </DiscoveryFrame>
  );
}

export function WeeklyPackagesPage() {
  const query = useGetPublicWeeklyPackagesQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const packages = Array.isArray(query.data) ? query.data.filter((item) => item?.package?.id) : [];
  return (
    <DiscoveryFrame
      title="Weekly packages"
      intro="Review administrator-configured breakfast, lunch and dinner packages, their actual five-day schedules and current booking eligibility."
    >
      {query.isLoading ? <LoadingSkeleton label="Loading weekly packages" count={3} /> : null}
      {!query.isLoading && query.isError ? (
        <QueryErrorState
          title="Weekly packages could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      ) : null}
      {!query.isLoading && !query.isError && packages.length === 0 ? (
        <EmptyState title="No weekly packages are listed right now">
          Customer-visible package configurations will appear here when published.
        </EmptyState>
      ) : null}
      {!query.isLoading && !query.isError && packages.length ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {packages.map((evaluation) => (
            <WeeklyPackageCard
              key={evaluation.package.id}
              evaluation={evaluation}
              detailTo={`/weekly-packages/${evaluation.package.id}`}
            />
          ))}
        </div>
      ) : null}
    </DiscoveryFrame>
  );
}

export function WeeklyPackageDetailsPage() {
  const { packageId } = useParams();
  const { session, customerId, requireCustomer } = useCustomerCartAccess();
  const validId = uuidPattern.test(packageId || '');
  const query = useGetPublicWeeklyPackageQuery(packageId, { skip: !validId, refetchOnFocus: true });
  const days = Array.isArray(query.data?.days) ? query.data.days : emptyArray;
  const choiceRevision = JSON.stringify(
    days.map((day) => ({
      deliveryDate: day.deliveryDate,
      choices: (day.meals || []).map((meal) => [meal.product?.id, meal.variant?.id]),
    })),
  );
  const selectionScope = `${packageId}:${query.data?.bookingSunday || ''}:${choiceRevision}`;
  const [selectionState, setSelectionState] = useState({ scope: '', values: {} });
  const selected = selectionState.scope === selectionScope ? selectionState.values : emptySelection;
  const [checkEligibility, result] = useCheckWeeklyPackageEligibilityMutation();
  const [reviewCartSelection, cartReviewResult] = useReviewWeeklyCartSelectionMutation();
  const [addWeekly] = useAddWeeklyCartLineMutation();
  const [packageQuantity, setPackageQuantity] = useState('1');
  const [cartReview, setCartReview] = useState(null);
  const selections = useMemo(
    () =>
      days.map((day) => ({
        deliveryDate: day.deliveryDate,
        ...(selected[day.deliveryDate] || {}),
      })),
    [days, selected],
  );
  const complete =
    days.length === 5 && selections.every((item) => item.productId && item.variantId);
  const choose = (date, value) =>
    setSelectionState((current) => ({
      scope: selectionScope,
      values: {
        ...(current.scope === selectionScope ? current.values : {}),
        [date]: value ? JSON.parse(value) : {},
      },
    }));
  const evaluation = query.data;
  const selectionKey = JSON.stringify({
    packageId,
    bookingSunday: evaluation?.bookingSunday,
    selections,
  });
  const [checkedKey, setCheckedKey] = useState('');

  async function reviewForCart() {
    if (!requireCustomer()) return;
    setCartReview(null);
    try {
      const current = await reviewCartSelection({
        packageId,
        bookingSunday: evaluation.bookingSunday,
        selections,
      }).unwrap();
      if (current.packageEligible && current.selection?.eligible)
        setCartReview({ key: selectionKey, data: current });
    } catch {
      setCartReview(null);
    }
  }
  return (
    <DiscoveryFrame
      title={evaluation?.package?.name || 'Weekly package details'}
      intro="The package schedule and price are configured independently by Greenmince. Eligibility is advisory and evaluated by the backend."
    >
      <BackLink to="/weekly-packages" />
      {!validId ? (
        <EmptyState title="Invalid package identifier">This package link is not valid.</EmptyState>
      ) : null}
      {validId && query.isLoading ? (
        <LoadingSkeleton label="Loading weekly package details" count={2} />
      ) : null}
      {validId && !query.isLoading && query.isError ? (
        <QueryErrorState
          title="Weekly package details could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      ) : null}
      {validId && !query.isLoading && !query.isError && evaluation ? (
        <div className="mt-5 max-w-4xl rounded-2xl border border-line bg-surface p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm text-ink/65">
                {periodLabels[evaluation.package.mealPeriod] || evaluation.package.mealPeriod} ·{' '}
                {formatDeliverySlot(evaluation.fixedSlot)}
              </p>
              <h2 className="mt-1 font-display text-2xl text-ink">{evaluation.package.name}</h2>
            </div>
            <p className="text-xl font-bold text-forest">
              {formatPaiseAsInr(evaluation.pricePaise) ?? 'Price unavailable'}
            </p>
          </div>
          {evaluation.package.description ? (
            <p className="mt-3 text-sm leading-6 text-ink/70">{evaluation.package.description}</p>
          ) : null}
          <StatusIndicator
            className="mt-4"
            tone={evaluation.packageEligible ? 'positive' : 'warning'}
          >
            {evaluation.packageEligible
              ? 'Eligible for the returned booking window'
              : `Not currently eligible: ${(evaluation.reasons || []).join(', ') || evaluation.bookingState}`}
          </StatusIndicator>
          <p className="mt-3 text-sm text-ink/70">
            Booking Sunday:{' '}
            {formatBusinessDate(evaluation.bookingSunday) || evaluation.bookingSunday}. The backend
            returned these five delivery dates.
          </p>
          {evaluation.bookingWindow ? (
            <p className="mt-2 text-sm text-ink/70">
              Ordering opens {evaluation.bookingWindow.day} at {evaluation.bookingWindow.opensAt}{' '}
              IST and closes at {evaluation.bookingWindow.closesAt} IST. These backend times apply
              to the returned booking week.
            </p>
          ) : null}
          <div className="mt-5 grid gap-3">
            {days.map((day) => {
              const meals = Array.isArray(day.meals) ? day.meals : [];
              const options = meals.map((meal) => ({
                value: JSON.stringify({ productId: meal.product?.id, variantId: meal.variant?.id }),
                label: `${meal.product?.name || 'Meal'} · ${meal.variant?.name || 'Variant'} · ${formatPaiseAsInr(meal.variant?.pricePaise) ?? 'Price unavailable'}${meal.eligible ? '' : ' · currently unavailable'}`,
              }));
              const value = selected[day.deliveryDate]
                ? JSON.stringify(selected[day.deliveryDate])
                : '';
              return (
                <div
                  key={day.deliveryDate}
                  className="grid gap-2 rounded-xl border border-line p-3 sm:grid-cols-[10rem_1fr] sm:items-center"
                >
                  <div>
                    <p className="font-semibold text-ink">
                      {formatBusinessDate(day.deliveryDate) || day.deliveryDate}
                    </p>
                    <p className="text-xs text-ink/60">Configured day {day.dayOfWeek || ''}</p>
                  </div>
                  <ChoiceField
                    label="Meal and variant"
                    value={value}
                    onChange={(event) => choose(day.deliveryDate, event.target.value)}
                    options={[
                      {
                        value: '',
                        label: options.length
                          ? 'Choose a returned meal'
                          : 'No meal returned for this day',
                      },
                      ...options,
                    ]}
                    disabled={!options.length}
                  />
                </div>
              );
            })}
          </div>
          {days.length !== 5 ? (
            <p className="mt-4 text-sm text-ink/65">
              The service did not return a complete five-day preview. No missing days have been
              generated.
            </p>
          ) : null}
          <button
            type="button"
            disabled={!complete || result.isLoading}
            onClick={() => {
              setCheckedKey(selectionKey);
              checkEligibility({ packageId, bookingSunday: evaluation.bookingSunday, selections });
            }}
            className="mt-5 min-h-11 rounded-lg bg-forest px-4 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest disabled:cursor-not-allowed disabled:opacity-50"
          >
            {result.isLoading ? 'Checking selection…' : 'Check selected meals'}
          </button>
          {result.isError && checkedKey === selectionKey ? (
            <QueryErrorState
              className="mt-4"
              title="Selection eligibility could not be checked"
              error={result.error}
              onRetry={() =>
                checkEligibility({ packageId, bookingSunday: evaluation.bookingSunday, selections })
              }
            />
          ) : null}
          {result.data?.selection && checkedKey === selectionKey ? (
            <p role="status" className="mt-4 text-sm text-ink/70">
              {result.data.selection.eligible
                ? 'The backend currently reports this selection as eligible.'
                : `The backend reports this selection unavailable: ${(result.data.selection.selections || []).flatMap((item) => item.availabilityReasons || []).join(', ')}`}
              . This check does not reserve capacity or add anything to a cart.
            </p>
          ) : null}
          <div className="mt-5 grid gap-3 border-t border-line pt-4">
            <label className="grid max-w-36 gap-1 text-sm font-semibold">
              Package quantity
              <input
                type="number"
                min="1"
                max="10"
                step="1"
                value={packageQuantity}
                onChange={(event) => {
                  setPackageQuantity(event.target.value);
                  setCartReview(null);
                }}
                className="min-h-11 rounded-lg border border-line px-3"
              />
            </label>
            <button
              type="button"
              disabled={!complete || session.status === 'unknown' || cartReviewResult.isLoading}
              onClick={reviewForCart}
              className="min-h-11 rounded-lg border border-forest px-4 font-semibold text-forest disabled:opacity-50"
            >
              {cartReviewResult.isLoading ? 'Reviewing package…' : 'Review package for cart'}
            </button>
            {session.status === 'unknown' ? (
              <p role="status" className="text-xs text-ink/65">
                Restoring your sign-in status.
              </p>
            ) : null}
            {cartReview?.key === selectionKey ? (
              <p role="status" className="text-sm text-ink/70">
                Current independently configured package price:{' '}
                {formatPaiseAsInr(cartReview.data.pricePaise) ?? 'Price unavailable'}. All five
                selected days remain one package.
              </p>
            ) : null}
            <CartAddButton
              disabled={
                cartReview?.key !== selectionKey ||
                !cartReview.data?.packageEligible ||
                !cartReview.data?.selection?.eligible ||
                !Number.isInteger(Number(packageQuantity)) ||
                Number(packageQuantity) < 1 ||
                Number(packageQuantity) > 10
              }
              description={`${evaluation.package.name}, ${packageQuantity} package(s), five backend-returned delivery days, current package price ${formatPaiseAsInr(cartReview?.data?.pricePaise) ?? 'unavailable'}.`}
              onAdd={(cart, idempotencyKey) =>
                addWeekly({
                  customerId,
                  cart,
                  idempotencyKey,
                  packageId,
                  bookingSunday: evaluation.bookingSunday,
                  selections: cartReview.data.reviewedSelections,
                  quantity: Number(packageQuantity),
                  packageRevision: cartReview.data.commercialRevision,
                }).unwrap()
              }
            />
            {cartReviewResult.isError ? (
              <p role="alert" className="text-sm text-error">
                The backend could not confirm this complete package selection. Review the returned
                schedule and try again.
              </p>
            ) : null}
          </div>
        </div>
      ) : null}
    </DiscoveryFrame>
  );
}

export function ComboOffersPage() {
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  const dateParameter = params.get('deliveryDate') || '';
  const slotParameter = params.get('slot') || '';
  const statusQuery = useGetHomepageOrderingStatusQuery(undefined, {
    pollingInterval: 60_000,
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const targetDate = statusQuery.data?.targetDeliveryDate;
  const dateSupported =
    !dateParameter || (isBusinessDateString(dateParameter) && targetDate === dateParameter);
  const dateFilterIgnored =
    Boolean(dateParameter) &&
    (!isBusinessDateString(dateParameter) ||
      (targetDate && dateParameter !== targetDate) ||
      statusQuery.isError);
  const slotSupported = !slotParameter || isSupportedDeliverySlot(slotParameter);
  const deliveryDate =
    dateParameter && dateSupported && dateParameter === targetDate ? dateParameter : undefined;
  const slot = slotSupported ? slotParameter : '';
  const query = useGetPublicComboOffersQuery(
    {
      page,
      limit: 12,
      ...(deliveryDate ? { deliveryDate } : {}),
      ...(slot ? { slot } : {}),
    },
    { pollingInterval: 60_000, refetchOnFocus: true, refetchOnReconnect: true },
  );
  const offers = Array.isArray(query.data?.items) ? query.data.items : [];
  const pagination = query.data?.pagination;
  const patch = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (key !== 'page') next.delete('page');
    setParams(next);
  };
  return (
    <DiscoveryFrame
      title="Combo offers"
      intro="Browse published combinations with independent offer pricing, fixed component quantities and backend-evaluated delivery options."
    >
      <div className="mb-6 grid gap-3 rounded-xl border border-line bg-sage/50 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(13rem,1fr)] sm:items-end">
        <div aria-live="polite" className="text-sm text-ink/70">
          <p className="font-semibold text-ink">Next delivery date (IST)</p>
          <p>
            {formatBusinessDate(targetDate || query.data?.items?.[0]?.deliveryDate) ||
              'Checking with Greenmince…'}
          </p>
          <p className="mt-1 text-xs text-ink/60">
            Combo Offers support the backend-selected next delivery date only.
          </p>
        </div>
        <ChoiceField
          label="Filter by delivery slot"
          value={slotSupported ? slot : ''}
          onChange={(event) => patch('slot', event.target.value)}
          options={[
            { value: '', label: 'All delivery slots' },
            ...DELIVERY_SLOT_OPTIONS.map(({ id, label }) => ({ value: id, label })),
          ]}
        />
      </div>
      {dateFilterIgnored ? (
        <p
          role="status"
          className="mb-4 rounded-lg border border-line bg-surface p-3 text-sm text-ink/70"
        >
          The URL delivery date is invalid or no longer the next supported business date. It was not
          sent to the Combo Offers API.
          <button
            type="button"
            className="ml-2 min-h-11 font-semibold text-forest underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            onClick={() => patch('deliveryDate', '')}
          >
            Clear date filter
          </button>
        </p>
      ) : null}
      {slotParameter && !slotSupported ? (
        <p
          role="status"
          className="mb-4 rounded-lg border border-line bg-surface p-3 text-sm text-ink/70"
        >
          The URL delivery slot is unsupported and was not sent to the Combo Offers API.
          <button
            type="button"
            className="ml-2 min-h-11 font-semibold text-forest underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            onClick={() => patch('slot', '')}
          >
            Clear slot filter
          </button>
        </p>
      ) : null}
      {query.isLoading ? <LoadingSkeleton label="Loading combo offers" count={3} /> : null}
      {!query.isLoading && query.isError ? (
        <QueryErrorState
          title="Combo offers could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      ) : null}
      {!query.isLoading && !query.isError && !offers.length ? (
        <EmptyState title="No combo offers are listed right now">
          Published customer-visible combos will appear here when configured.
        </EmptyState>
      ) : null}
      {!query.isLoading && !query.isError && offers.length ? (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {offers.map((evaluation) => (
              <ComboOfferCard
                key={evaluation.combo.id}
                evaluation={evaluation}
                detailTo={`/combo-offers/${evaluation.combo.id}`}
              />
            ))}
          </div>
          {pagination?.totalPages > 1 ? (
            <nav
              aria-label="Combo offer pages"
              className="mt-6 flex items-center justify-center gap-4"
            >
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => patch('page', String(page - 1))}
                className="min-h-11 rounded-lg border border-line px-4 disabled:opacity-50"
              >
                Previous
              </button>
              <span aria-live="polite" className="text-sm">
                Page {page} of {pagination.totalPages}
                {Number.isFinite(pagination.totalItems) ? ` · ${pagination.totalItems} offers` : ''}
              </span>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => patch('page', String(page + 1))}
                className="min-h-11 rounded-lg border border-line px-4 disabled:opacity-50"
              >
                Next
              </button>
            </nav>
          ) : null}
        </>
      ) : null}
    </DiscoveryFrame>
  );
}

export function ComboOfferDetailsPage() {
  const { comboId } = useParams();
  const [params, setParams] = useSearchParams();
  const dateParameter = params.get('deliveryDate') || '';
  const slotParameter = params.get('slot') || '';
  const validId = uuidPattern.test(comboId || '');
  const statusQuery = useGetHomepageOrderingStatusQuery(undefined, {
    pollingInterval: 60_000,
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const targetDate = statusQuery.data?.targetDeliveryDate;
  const dateSupported =
    !dateParameter || (isBusinessDateString(dateParameter) && targetDate === dateParameter);
  const dateFilterIgnored =
    Boolean(dateParameter) &&
    (!isBusinessDateString(dateParameter) ||
      (targetDate && dateParameter !== targetDate) ||
      statusQuery.isError);
  const slotSupported = !slotParameter || isSupportedDeliverySlot(slotParameter);
  const deliveryDate =
    dateParameter && dateSupported && dateParameter === targetDate ? dateParameter : undefined;
  const slot = slotSupported ? slotParameter || undefined : undefined;
  const hasAvailabilityFilter = Boolean(deliveryDate || slot);
  const detailQuery = useGetPublicComboOfferQuery(
    { comboId, deliveryDate, slot },
    {
      skip: !validId || hasAvailabilityFilter,
      pollingInterval: 60_000,
      refetchOnFocus: true,
      refetchOnReconnect: true,
    },
  );
  const availabilityQuery = useGetPublicComboAvailabilityQuery(
    { comboId, deliveryDate, slot },
    {
      skip: !validId || !hasAvailabilityFilter,
      pollingInterval: 60_000,
      refetchOnFocus: true,
      refetchOnReconnect: true,
    },
  );
  const query = hasAvailabilityFilter ? availabilityQuery : detailQuery;
  const availableDate = query.data?.deliveryDate || detailQuery.data?.deliveryDate || '';
  const patch = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };
  return (
    <DiscoveryFrame
      title={query.data?.combo?.name || 'Combo offer details'}
      intro="Every included component remains part of one combo selection. Component substitutions and separate component purchases are not supported."
    >
      <BackLink to="/combo-offers" />
      {validId ? (
        <div className="mt-5 grid max-w-2xl gap-3 rounded-xl border border-line bg-sage/50 p-4 sm:grid-cols-[minmax(0,1fr)_minmax(13rem,1fr)] sm:items-end">
          <div aria-live="polite" className="text-sm text-ink/70">
            <p className="font-semibold text-ink">Delivery date (IST)</p>
            <p>{formatBusinessDate(availableDate || targetDate) || 'Checking with Greenmince…'}</p>
          </div>
          <ChoiceField
            label="Filter by common delivery slot"
            value={slot || ''}
            onChange={(event) => patch('slot', event.target.value)}
            options={[
              { value: '', label: 'All delivery slots' },
              ...DELIVERY_SLOT_OPTIONS.map(({ id, label }) => ({ value: id, label })),
            ]}
          />
        </div>
      ) : null}
      {dateFilterIgnored ? (
        <p
          role="status"
          className="mt-4 rounded-lg border border-line bg-surface p-3 text-sm text-ink/70"
        >
          The URL delivery date is invalid or stale and was not sent to the Combo Offer API.
          <button
            type="button"
            className="ml-2 min-h-11 font-semibold text-forest underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            onClick={() => patch('deliveryDate', '')}
          >
            Clear date filter
          </button>
        </p>
      ) : null}
      {slotParameter && !slotSupported ? (
        <p
          role="status"
          className="mt-4 rounded-lg border border-line bg-surface p-3 text-sm text-ink/70"
        >
          The URL delivery slot is unsupported and was not sent to the Combo Offer API.
          <button
            type="button"
            className="ml-2 min-h-11 font-semibold text-forest underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            onClick={() => patch('slot', '')}
          >
            Clear slot filter
          </button>
        </p>
      ) : null}
      {!validId ? (
        <EmptyState title="Invalid combo identifier">This combo link is not valid.</EmptyState>
      ) : null}
      {validId && query.isLoading ? (
        <LoadingSkeleton label="Loading combo offer details" count={2} />
      ) : null}
      {validId && !query.isLoading && query.isError ? (
        <QueryErrorState
          title="Combo offer details could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      ) : null}
      {query.data ? (
        <div className="mt-5 max-w-3xl">
          <ComboOfferCard evaluation={query.data} />
          <p className="mt-4 rounded-xl bg-sage/60 p-4 text-sm text-ink/70">
            This evaluation is advisory and does not reserve capacity. Step 33.7 can receive the
            combo ID with the backend-returned delivery date and one eligible common slot; the full
            configured component list remains attached to the combo.
          </p>
        </div>
      ) : null}
    </DiscoveryFrame>
  );
}

export function SpecialDaysPage() {
  const query = useGetPublicSpecialDaysQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const events = Array.isArray(query.data) ? query.data : [];
  return (
    <DiscoveryFrame
      title="Special Days"
      intro="Explore published occasions. Visibility windows, configured delivery dates and current order eligibility are shown as separate backend facts."
    >
      {query.isLoading ? <LoadingSkeleton label="Loading Special Days" count={3} /> : null}
      {!query.isLoading && query.isError ? (
        <QueryErrorState
          title="Special Days could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      ) : null}
      {!query.isLoading && !query.isError && !events.length ? (
        <EmptyState title="No Special Days are listed right now">
          Published event configurations will appear here when available.
        </EmptyState>
      ) : null}
      {!query.isLoading && !query.isError && events.length ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {events.map((evaluation) => (
            <SpecialDayCard
              key={evaluation.event.id}
              evaluation={evaluation}
              detailTo={`/special-days/${evaluation.event.id}`}
            />
          ))}
        </div>
      ) : null}
    </DiscoveryFrame>
  );
}

export function SpecialDayDetailsPage() {
  const { specialDayId } = useParams();
  const validId = uuidPattern.test(specialDayId || '');
  const query = useGetPublicSpecialDayQuery(specialDayId, { skip: !validId, refetchOnFocus: true });
  const event = query.data?.event;
  return (
    <DiscoveryFrame
      title={event?.name || 'Special Day details'}
      intro="The event visibility period does not define delivery availability. Configured delivery dates and the backend’s current eligibility result are listed separately."
    >
      <BackLink to="/special-days" />
      {!validId ? (
        <EmptyState title="Invalid Special Day identifier">
          This event link is not valid.
        </EmptyState>
      ) : null}
      {validId && query.isLoading ? (
        <LoadingSkeleton label="Loading Special Day details" count={2} />
      ) : null}
      {validId && !query.isLoading && query.isError ? (
        <QueryErrorState
          title="Special Day details could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      ) : null}
      {query.data ? (
        <div className="mt-5 max-w-3xl">
          <SpecialDayCard evaluation={query.data} showCartActions />
          <dl className="mt-4 grid gap-2 rounded-xl border border-line bg-surface p-4 text-sm sm:grid-cols-2">
            <div>
              <dt className="font-semibold">Visible from</dt>
              <dd>
                {event.visibilityStartAt
                  ? new Intl.DateTimeFormat('en-IN', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: 'Asia/Kolkata',
                    }).format(new Date(event.visibilityStartAt))
                  : 'Not returned'}
              </dd>
            </div>
            <div>
              <dt className="font-semibold">Visible until</dt>
              <dd>
                {event.visibilityEndAt
                  ? new Intl.DateTimeFormat('en-IN', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: 'Asia/Kolkata',
                    }).format(new Date(event.visibilityEndAt))
                  : 'Not returned'}
              </dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="font-semibold">Configured delivery dates (date-only)</dt>
              <dd>
                {(event.deliveryDates || [])
                  .map((item) => formatBusinessDate(item) || item)
                  .join(', ') || 'None returned'}
              </dd>
            </div>
          </dl>
          <p className="mt-4 rounded-xl bg-sage/60 p-4 text-sm text-ink/70">
            The current public API evaluates the event for its supported next-day opportunity and
            does not accept a selected event date. No date choice, cart action or capacity
            reservation is available here.
          </p>
        </div>
      ) : null}
    </DiscoveryFrame>
  );
}
