import { lazy, Suspense, useState } from 'react';
import SafeFoodImage from '../common/SafeFoodImage.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { Link } from 'react-router';
import { formatPaiseAsInr } from '../../utils/currency.js';

const SpecialDayCartAction = lazy(() => import('../cart/SpecialDayCartAction.jsx'));

function offeringLabel(offering) {
  const productName = offering.product?.name || 'Offering details unavailable';
  const variant = offering.variant;
  const variantDetails = [variant?.name, variant?.quantity?.amount, variant?.quantity?.unit]
    .filter(Boolean)
    .join(' · ');
  const available = offering.orderable === true ? ' · eligible' : '';
  const price = formatPaiseAsInr(variant?.pricePaise) ?? 'Price unavailable';
  return `${productName}${variantDetails ? ` — ${variantDetails}` : ''} · ${price}${available}`;
}

export default function SpecialDayCard({ evaluation, detailTo, showCartActions = false }) {
  const event = evaluation.event;
  const offerings = Array.isArray(evaluation.offerings) ? evaluation.offerings : [];
  const dates = Array.isArray(event.deliveryDates) ? event.deliveryDates : [];
  const shownDates = dates.slice(0, 3);
  const additionalDates = dates.slice(3);
  const shownOfferings = offerings.slice(0, 3);
  const additionalOfferings = offerings.slice(3);
  const [selectedOffering, setSelectedOffering] = useState(null);

  function offeringAction(offering) {
    const key = `${offering.product?.id}-${offering.variant?.id}`;
    const dateIsConfigured = dates.includes(event.eligibleDeliveryDate);
    if (
      !(detailTo || showCartActions) ||
      event.orderable !== true ||
      offering.orderable !== true ||
      !dateIsConfigured
    )
      return null;
    if (selectedOffering !== key) {
      return (
        <button
          type="button"
          onClick={() => setSelectedOffering(key)}
          className="mt-2 min-h-11 rounded-lg border border-forest px-3 text-sm font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
        >
          Choose this event offering
        </button>
      );
    }
    return (
      <Suspense fallback={<p role="status">Loading offering selection controls</p>}>
        <SpecialDayCartAction event={event} offering={offering} />
      </Suspense>
    );
  }

  return (
    <article className="flex h-full min-w-0 flex-col overflow-hidden rounded-[14px] border border-line bg-surface p-3">
      <SafeFoodImage
        image={event.banner}
        alt={event.banner?.altText || ''}
        fallbackText="Seasonal photography coming soon"
        className="aspect-[3/2] w-full rounded-xl"
      />
      <div className="flex flex-1 flex-col px-2 pb-2 pt-4">
        <StatusIndicator tone={event.orderable === true ? 'positive' : 'warning'}>
          {event.orderable === true ? 'Eligible for returned date' : 'Not currently orderable'}
        </StatusIndicator>
        <h3 className="mt-3 break-words font-display text-xl leading-snug text-ink">
          {event.name}
        </h3>
        {event.description ? (
          <p className="mt-2 line-clamp-3 text-sm leading-6 text-ink/70">{event.description}</p>
        ) : null}
        {dates.length ? (
          <div className="mt-4 border-t border-line pt-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink/60">
              Configured delivery dates
            </p>
            <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-sm text-ink/75">
              {shownDates.map((date) => (
                <li key={date}>{formatBusinessDate(date) || date}</li>
              ))}
            </ul>
            {additionalDates.length ? (
              <details className="mt-1 text-sm">
                <summary className="min-h-11 cursor-pointer py-3 font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest">
                  Show {additionalDates.length} more dates
                </summary>
                <ul className="flex flex-wrap gap-x-3 gap-y-1 pb-2 text-ink/75">
                  {additionalDates.map((date) => (
                    <li key={date}>{formatBusinessDate(date) || date}</li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}
        {event.eligibleDeliveryDate ? (
          <p className="mt-3 text-xs text-ink/65">
            Next eligible delivery date:{' '}
            {formatBusinessDate(event.eligibleDeliveryDate) || event.eligibleDeliveryDate}
          </p>
        ) : null}
        {offerings.length ? (
          <div className="mt-4 border-t border-line pt-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink/60">
              Returned offerings
            </p>
            <ul className="mt-2 grid gap-2 text-sm text-ink/75">
              {shownOfferings.map((offering, index) => (
                <li key={`${offering.product?.id}-${offering.variant?.id}-${index}`}>
                  {offeringLabel(offering)}
                  {offeringAction(offering)}
                </li>
              ))}
            </ul>
            {additionalOfferings.length ? (
              <details className="mt-2 text-sm text-ink/75">
                <summary className="min-h-11 cursor-pointer py-3 font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest">
                  Show {additionalOfferings.length} more offerings
                </summary>
                <ul className="grid gap-2 pb-2">
                  {additionalOfferings.map((offering, index) => (
                    <li key={`${offering.product?.id}-${offering.variant?.id}-${index}`}>
                      {offeringLabel(offering)}
                      {offeringAction(offering)}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : null}
        <p className="mt-auto pt-4 text-xs text-ink/55">
          Dates and availability are supplied by Greenmince.
        </p>
        {detailTo ? (
          <Link
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-forest underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            to={detailTo}
          >
            View event details
          </Link>
        ) : null}
      </div>
    </article>
  );
}
