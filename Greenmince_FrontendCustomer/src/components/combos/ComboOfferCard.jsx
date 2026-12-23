import { lazy, Suspense, useState } from 'react';
import SafeFoodImage from '../common/SafeFoodImage.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { Link } from 'react-router';
import { formatDeliverySlotWindow } from '../../utils/deliverySlots.js';

const ComboCartAction = lazy(() => import('../cart/ComboCartAction.jsx'));

function componentLabel(component) {
  const productName = component.product?.name || 'Product details unavailable';
  const variant = component.variant;
  const variantDetails = [variant?.name, variant?.quantity?.amount, variant?.quantity?.unit]
    .filter(Boolean)
    .join(' · ');
  return `${productName}${variantDetails ? ` — ${variantDetails}` : ''}`;
}

export default function ComboOfferCard({ evaluation, detailTo }) {
  const combo = evaluation.combo;
  const components = Array.isArray(evaluation.components) ? evaluation.components : [];
  const slots = Array.isArray(evaluation.eligibleSlots) ? evaluation.eligibleSlots : [];
  const visibleComponents = components.slice(0, 3);
  const additionalComponents = components.slice(3);
  const slotWindows = evaluation.deliveryWindows || {};
  const [showCartAction, setShowCartAction] = useState(false);
  return (
    <article className="flex h-full min-w-0 flex-col overflow-hidden rounded-[14px] border border-line bg-surface p-3">
      <SafeFoodImage
        image={null}
        alt=""
        fallbackText="Combo offer photography coming soon"
        className="aspect-[3/2] w-full rounded-xl"
      />
      <div className="flex flex-1 flex-col px-2 pb-2 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusIndicator tone={evaluation.eligible === true ? 'positive' : 'warning'}>
            {evaluation.eligible === true
              ? 'Eligible for returned options'
              : 'Not currently eligible'}
          </StatusIndicator>
          <p className="text-lg font-bold text-forest">
            {formatPaiseAsInr(combo.pricePaise) ?? 'Price unavailable'}
          </p>
        </div>
        <h3 className="mt-3 break-words font-display text-xl leading-snug text-ink">
          {combo.name}
        </h3>
        {combo.description ? (
          <p className="mt-2 line-clamp-3 text-sm leading-6 text-ink/70">{combo.description}</p>
        ) : null}
        {components.length ? (
          <div className="mt-4 border-t border-line pt-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink/60">
              Included components
            </p>
            <ul className="mt-2 grid gap-2 text-sm text-ink/75">
              {visibleComponents.map((component, index) => (
                <li key={`${component.product?.id}-${component.variant?.id}-${index}`}>
                  <span className="font-medium text-ink">{component.quantity} ×</span>{' '}
                  {componentLabel(component)}
                </li>
              ))}
            </ul>
            {additionalComponents.length ? (
              <details className="mt-3 text-sm text-ink/75">
                <summary className="min-h-11 cursor-pointer rounded-md py-3 font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest">
                  Show {additionalComponents.length} more components
                </summary>
                <ul className="grid gap-2 pb-2">
                  {additionalComponents.map((component, index) => (
                    <li key={`${component.product?.id}-${component.variant?.id}-${index}`}>
                      <span className="font-medium text-ink">{component.quantity} ×</span>{' '}
                      {componentLabel(component)}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </div>
        ) : (
          <p className="mt-4 border-t border-line pt-3 text-sm text-ink/65">
            Component details were not returned.
          </p>
        )}
        <div className="mt-auto grid gap-2 border-t border-line pt-4 text-xs text-ink/65">
          <p>
            {formatBusinessDate(evaluation.deliveryDate)
              ? `Delivery date: ${formatBusinessDate(evaluation.deliveryDate)}`
              : 'Delivery date is supplied by the offer service.'}
          </p>
          <p>
            {slots.length
              ? `Eligible delivery slots: ${slots
                  .map((slotId) => formatDeliverySlotWindow(slotId, slotWindows[slotId]))
                  .join(', ')}`
              : 'No eligible delivery slots were returned.'}
          </p>
        </div>
        <p className="mt-3 text-xs text-ink/55">
          Combo price and eligibility are supplied by Greenmince. Components remain one commercial
          selection.
        </p>
        {evaluation.eligible === true && slots.length ? (
          showCartAction ? (
            <Suspense fallback={<p role="status">Loading combo selection controls</p>}>
              <ComboCartAction evaluation={evaluation} />
            </Suspense>
          ) : (
            <button
              type="button"
              onClick={() => setShowCartAction(true)}
              className="mt-3 min-h-11 rounded-lg border border-forest px-4 text-sm font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            >
              Choose combo delivery
            </button>
          )
        ) : null}
        {detailTo ? (
          <Link
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-forest underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            to={detailTo}
          >
            View combo details
          </Link>
        ) : null}
      </div>
    </article>
  );
}
