import { lazy, Suspense, useState } from 'react';
import { skipToken } from '@reduxjs/toolkit/query';
import SafeFoodImage from '../common/SafeFoodImage.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';
import { useGetPublicProductDeliveryAvailabilityQuery } from '../../redux/api/schedulingApi.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { formatDeliverySlotWindow } from '../../utils/deliverySlots.js';

const dietaryLabels = {
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  non_vegetarian: 'Non-vegetarian',
  egg: 'Contains egg',
  unknown: 'Diet not specified',
};
const DailyMealCartAction = lazy(() => import('../cart/DailyMealCartAction.jsx'));

export default function MealOfferingCard({ period, deliveryDate, offering }) {
  const [showCartAction, setShowCartAction] = useState(false);
  const { product, variant, availability } = offering;
  const currentAvailabilityQuery = useGetPublicProductDeliveryAvailabilityQuery(
    product?.id && variant?.id && deliveryDate
      ? { productId: product.id, variantId: variant.id, deliveryDate }
      : skipToken,
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const currentAvailability = currentAvailabilityQuery.data;
  const image = Array.isArray(product.images) ? product.images[0] : null;
  const eligible = currentAvailability?.eligible === true;
  const orderingClosesAt = availability?.orderingWindow?.closesAt;
  const eligibleSlots = Array.isArray(currentAvailability?.eligibleSlots)
    ? currentAvailability.eligibleSlots
    : [];
  const selectedSlot = eligibleSlots[0] || '';
  const closingLabel = orderingClosesAt
    ? new Intl.DateTimeFormat('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Kolkata',
      }).format(new Date(orderingClosesAt))
    : null;

  return (
    <article className="flex h-full min-w-0 flex-col rounded-[14px] border border-line bg-surface p-3">
      <SafeFoodImage
        image={image}
        alt={image?.altText || product.name}
        fallbackText="Meal photography coming soon"
        className="aspect-[4/3] w-full rounded-xl object-cover"
      />
      <div className="flex flex-1 flex-col px-1 pb-1 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusIndicator tone="neutral" className="!px-2 !py-1">
            {period}
          </StatusIndicator>
          {product.dietaryClassification ? (
            <span className="text-xs font-medium text-ink/65">
              {dietaryLabels[product.dietaryClassification] || product.dietaryClassification}
            </span>
          ) : null}
        </div>
        <h3 className="mt-3 font-display text-xl leading-snug text-ink">{product.name}</h3>
        {product.shortDescription ? (
          <p className="mt-2 line-clamp-2 text-sm leading-6 text-ink/70">
            {product.shortDescription}
          </p>
        ) : null}
        <p className="mt-3 text-sm text-ink/70">
          {[variant?.name, variant?.quantity?.amount, variant?.quantity?.unit]
            .filter(Boolean)
            .join(' · ') || 'Configured meal selection'}
        </p>
        <div className="mt-auto flex flex-wrap items-end justify-between gap-3 pt-5">
          <div>
            <p className="text-xs text-ink/60">Menu price</p>
            <p className="mt-1 text-lg font-bold text-forest">
              {formatPaiseAsInr(variant?.pricePaise) ?? 'Price unavailable'}
            </p>
          </div>
          <StatusIndicator tone={eligible ? 'positive' : 'warning'}>
            {eligible
              ? 'Eligible'
              : currentAvailabilityQuery.isError
                ? 'Eligibility check unavailable'
                : availability?.message || 'Not currently eligible'}
          </StatusIndicator>
        </div>
        <p className="mt-3 border-t border-line pt-3 text-xs text-ink/60">
          {formatBusinessDate(deliveryDate)
            ? `Schedule date: ${formatBusinessDate(deliveryDate)}`
            : 'Schedule date supplied by Greenmince'}
        </p>
        <div className="mt-2 grid gap-1 text-xs text-ink/60">
          {eligibleSlots.length ? (
            <ul aria-label="Eligible delivery slots" className="grid gap-1">
              {eligibleSlots.map((slotId) => (
                <li key={slotId}>
                  {formatDeliverySlotWindow(slotId, availability?.deliverySlotWindows?.[slotId])}
                </li>
              ))}
            </ul>
          ) : null}
          {closingLabel ? <p>Backend ordering window closes: {closingLabel} IST</p> : null}
        </div>
        {eligible && selectedSlot && currentAvailability?.commercialRevision ? (
          <div className="mt-3 grid gap-3 border-t border-line pt-3">
            {!showCartAction ? (
              <button
                type="button"
                onClick={() => setShowCartAction(true)}
                className="min-h-11 rounded-lg border border-forest px-4 text-sm font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
              >
                Choose delivery and quantity
              </button>
            ) : (
              <Suspense fallback={<p role="status">Loading cart selection controls</p>}>
                <DailyMealCartAction
                  product={product}
                  variant={variant}
                  deliveryDate={deliveryDate}
                  eligibleSlots={eligibleSlots}
                  commercialRevision={currentAvailability.commercialRevision}
                  initialSlot={selectedSlot}
                />
              </Suspense>
            )}
          </div>
        ) : (
          <p className="mt-3 border-t border-line pt-3 text-xs text-ink/55">
            No cart action is available because this menu selection is not currently orderable.
          </p>
        )}
      </div>
    </article>
  );
}
