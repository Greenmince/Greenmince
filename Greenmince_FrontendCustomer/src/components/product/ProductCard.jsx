import { useState } from 'react';
import SafeFoodImage from '../common/SafeFoodImage.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';
import { formatPaiseAsInr } from '../../utils/currency.js';

const dietaryLabels = {
  vegetarian: 'Vegetarian',
  vegan: 'Vegan',
  non_vegetarian: 'Non-vegetarian',
  egg: 'Contains egg',
  unknown: 'Diet not specified',
};

function formatQuantity(quantity) {
  if (!quantity || typeof quantity.amount !== 'string' || typeof quantity.unit !== 'string')
    return null;
  return `${quantity.amount} ${quantity.unit}`;
}

export default function ProductCard({ product }) {
  const variants = Array.isArray(product.variants) ? product.variants : [];
  const [selectedId, setSelectedId] = useState(variants[0]?.id ?? '');
  const selected = variants.find((variant) => variant.id === selectedId) ?? variants[0];
  const price = formatPaiseAsInr(selected?.pricePaise);
  const catalogAvailable =
    product.catalogAvailability === 'available' && selected?.catalogAvailability === 'available';
  const scheduling = selected?.orderingAvailability;
  const image = Array.isArray(product.images) ? product.images[0] : null;

  return (
    <article className="group flex h-full flex-col overflow-hidden rounded-[14px] border border-line bg-surface p-3 shadow-[0_6px_22px_rgba(36,42,35,0.04)] transition-shadow hover:shadow-[0_12px_32px_rgba(36,42,35,0.09)]">
      <SafeFoodImage
        image={image}
        alt={image?.altText || product.name}
        fallbackText="Product photography coming soon"
        className="aspect-[4/3] w-full rounded-xl object-cover"
      />
      <div className="flex flex-1 flex-col px-1 pb-1 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          {product.dietaryClassification ? (
            <StatusIndicator tone="neutral" className="!px-2 !py-1">
              {dietaryLabels[product.dietaryClassification] || product.dietaryClassification}
            </StatusIndicator>
          ) : null}
          {product.promotionalLabel ? (
            <span className="text-xs font-medium text-ink/65">{product.promotionalLabel}</span>
          ) : null}
        </div>
        <h3 className="mt-3 font-display text-xl leading-snug text-ink">{product.name}</h3>
        <p className="mt-2 line-clamp-2 text-sm leading-6 text-ink/70">
          {product.shortDescription}
        </p>

        {variants.length > 1 ? (
          <label className="mt-4 grid gap-1.5 text-xs font-semibold text-ink/75">
            Choose a variant to view its price
            <select
              aria-label={`Choose a variant for ${product.name}`}
              value={selected?.id ?? ''}
              onChange={(event) => setSelectedId(event.target.value)}
              className="min-h-10 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-ink"
            >
              {variants.map((variant) => (
                <option key={variant.id} value={variant.id}>
                  {[variant.name, formatQuantity(variant.quantity)].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </label>
        ) : selected ? (
          <p className="mt-4 text-sm text-ink/70">
            {selected.name}
            {formatQuantity(selected.quantity) ? ` · ${formatQuantity(selected.quantity)}` : ''}
          </p>
        ) : null}

        <div className="mt-auto flex flex-wrap items-end justify-between gap-3 pt-5">
          <div>
            <p className="text-xs text-ink/60">Selected variant</p>
            <p className="mt-1 text-lg font-bold text-forest">{price || 'Price unavailable'}</p>
          </div>
          <StatusIndicator
            tone={catalogAvailable ? 'positive' : 'unavailable'}
            className="max-w-full text-center"
          >
            {catalogAvailable ? 'Listed in catalogue' : 'Temporarily unavailable'}
          </StatusIndicator>
        </div>
        <p className="mt-3 border-t border-line pt-3 text-xs leading-5 text-ink/65">
          {scheduling?.eligible === true
            ? `Eligible for ${scheduling.deliveryDate || 'the date returned by the schedule'}. Availability is advisory.`
            : scheduling?.eligible === false
              ? scheduling.message || 'Not currently eligible under the schedule.'
              : 'Current date, slot and capacity are confirmed before ordering.'}
        </p>
        <p className="mt-2 text-xs text-ink/55">
          Product details and ordering will be available in a later step.
        </p>
      </div>
    </article>
  );
}
