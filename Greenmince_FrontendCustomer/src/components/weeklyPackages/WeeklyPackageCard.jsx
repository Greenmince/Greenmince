import SafeFoodImage from '../common/SafeFoodImage.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { Link } from 'react-router';
import { formatDeliverySlot } from '../../utils/deliverySlots.js';

const mealLabels = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };

export default function WeeklyPackageCard({ evaluation, detailTo }) {
  const pkg = evaluation.package;
  const active = pkg.status === 'active' && pkg.available === true;
  const eligible = active && evaluation.packageEligible === true;
  const days = Array.isArray(evaluation.days) ? evaluation.days : [];
  const dateRange = Array.isArray(evaluation.deliveryDates) ? evaluation.deliveryDates : [];
  const completeWeek = days.length === 5 && dateRange.length === 5;
  const firstDate = dateRange[0];
  const lastDate = dateRange.at(-1);

  return (
    <article className="flex h-full min-w-0 flex-col rounded-[14px] border border-line bg-surface p-3">
      <SafeFoodImage
        image={pkg.image}
        alt={pkg.image?.altText || pkg.name}
        fallbackText="Weekly package photography coming soon"
        className="aspect-[4/3] w-full rounded-xl object-cover"
      />
      <div className="flex flex-1 flex-col px-1 pb-1 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusIndicator tone={eligible ? 'positive' : active ? 'warning' : 'unavailable'}>
            {!active
              ? 'Unavailable'
              : eligible
                ? 'Eligible for current booking window'
                : evaluation.bookingState === 'closed'
                  ? 'Booking window closed'
                  : 'Not eligible for current window'}
          </StatusIndicator>
          <p className="text-lg font-bold text-forest">
            {formatPaiseAsInr(evaluation.pricePaise) ?? 'Price unavailable'}
          </p>
        </div>
        <h3 className="mt-3 font-display text-xl leading-snug text-ink">{pkg.name}</h3>
        {pkg.description ? (
          <p className="mt-2 text-sm leading-6 text-ink/70">{pkg.description}</p>
        ) : null}
        <p className="mt-3 text-sm font-medium text-ink/75">
          {mealLabels[pkg.mealPeriod] || pkg.mealPeriod || 'Configured meal period'}
          {evaluation.fixedSlot ? ` · ${formatDeliverySlot(evaluation.fixedSlot)}` : ''}
        </p>
        <p className="mt-2 text-xs leading-5 text-ink/65">
          {firstDate && lastDate
            ? `Configured delivery dates: ${formatBusinessDate(firstDate) || firstDate} – ${formatBusinessDate(lastDate) || lastDate}`
            : 'Delivery dates are provided by the package schedule.'}
        </p>
        {completeWeek ? (
          <ul className="mt-4 grid gap-2 border-t border-line pt-4 text-xs text-ink/70 sm:grid-cols-2">
            {days.map((day) => {
              const meals = Array.isArray(day.meals) ? day.meals : [];
              const mealNames = meals.map((meal) => meal.product?.name).filter(Boolean);
              return (
                <li key={day.deliveryDate} className="min-w-0">
                  <span className="font-semibold text-ink">
                    {formatBusinessDate(day.deliveryDate) || day.deliveryDate}:
                  </span>{' '}
                  {mealNames.length ? mealNames.join(', ') : 'No meal returned'}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-4 border-t border-line pt-4 text-xs leading-5 text-ink/65">
            Detailed five-day meal schedule was not included in this response.
          </p>
        )}
        {!eligible && Array.isArray(evaluation.dateAvailability) ? (
          <ul className="mt-3 grid gap-1 text-xs text-ink/65">
            {evaluation.dateAvailability
              .filter((item) => item.eligible === false && item.deliveryDate)
              .slice(0, 5)
              .map((item) => (
                <li key={item.deliveryDate}>
                  {formatBusinessDate(item.deliveryDate) || item.deliveryDate}:{' '}
                  {item.message || 'Not currently eligible'}
                </li>
              ))}
          </ul>
        ) : null}
        <p className="mt-auto pt-4 text-xs text-ink/55">
          Booking eligibility and price are supplied by Greenmince. Cart integration is deferred to
          Step 33.7.
        </p>
        {detailTo ? (
          <Link
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-forest underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            to={detailTo}
          >
            View package schedule
          </Link>
        ) : null}
      </div>
    </article>
  );
}
