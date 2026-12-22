import { useState } from 'react';
import SafeFoodImage from '../common/SafeFoodImage.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { Link } from 'react-router';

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
  const [selection, setSelection] = useState({ productId: product.id, variantId: '' });
  const selectedId = selection.productId === product.id ? selection.variantId : '';
  const selected = variants.find((variant) => variant.id === selectedId) ?? variants[0];
  const price = formatPaiseAsInr(selected?.pricePaise);
  const catalogAvailable =
    product.catalogAvailability === 'available' && selected?.catalogAvailability === 'available';
  const scheduling = selected?.orderingAvailability;
  const image = Array.isArray(product.images) ? product.images[0] : null;

  return (
    <article className="group flex h-full min-w-0 flex-col overflow-hidden rounded-[14px] border border-line bg-surface p-3 transition-shadow hover:shadow-[0_12px_32px_rgba(36,42,35,0.09)]">
      <SafeFoodImage
        image={image}
        alt={image?.altText || product.name}
        fallbackText="Product photography coming soon"
        className="aspect-[4/3] w-full rounded-xl object-cover"
      />
      <div className="flex flex-1 flex-col px-1 pb-1 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          {product.category?.name && product.category?.slug ? (
            <Link
              className="rounded-full bg-sage px-2.5 py-1 text-xs font-semibold text-forest hover:underline"
              to={`/categories/${encodeURIComponent(product.category.slug)}`}
            >
              {product.category.name}
            </Link>
          ) : null}
          {product.dietaryClassification ? (
            <StatusIndicator tone="neutral" className="!px-2 !py-1">
              {dietaryLabels[product.dietaryClassification] || product.dietaryClassification}
            </StatusIndicator>
          ) : null}
          {product.promotionalLabel ? (
            <span className="text-xs font-medium text-ink/65">{product.promotionalLabel}</span>
          ) : null}
        </div>
        <h3 className="mt-3 break-words font-display text-xl leading-snug text-ink">
          <Link className="hover:text-forest" to={`/products/${encodeURIComponent(product.slug)}`}>
            {product.name}
          </Link>
        </h3>
        {product.shortDescription ? (
          <p className="mt-2 line-clamp-2 text-sm leading-6 text-ink/70">
            {product.shortDescription}
          </p>
        ) : null}
        {variants.length > 1 ? (
          <label className="mt-4 grid gap-1.5 text-xs font-semibold text-ink/75">
            Choose a variant to view its price
            <select
              aria-label={`Choose a variant for ${product.name}`}
              value={selected?.id ?? ''}
              onChange={(event) =>
                setSelection({ productId: product.id, variantId: event.target.value })
              }
              className="min-h-11 w-full rounded-lg border border-line bg-surface px-3 text-sm font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
            >
              {variants.map((variant) => (
                <option key={variant.id} value={variant.id}>
                  {[variant.name, formatQuantity(variant.quantity)].filter(Boolean).join(' · ')}
                  {variant.catalogAvailability !== 'available' ? ' — unavailable' : ''}
                </option>
              ))}
            </select>
          </label>
        ) : selected ? (
          <p className="mt-4 text-sm text-ink/70">
            {selected.name}
            {formatQuantity(selected.quantity) ? ` · ${formatQuantity(selected.quantity)}` : ''}
          </p>
        ) : (
          <p className="mt-4 text-sm text-ink/70">No selectable variant is currently listed.</p>
        )}

        <div className="mt-auto flex flex-wrap items-end justify-between gap-3 pt-5">
          <div>
            <p className="text-xs text-ink/60">Selected variant</p>
            <p className="mt-1 text-lg font-bold text-forest">{price ?? 'Price unavailable'}</p>
          </div>
          <StatusIndicator
            tone={catalogAvailable ? 'positive' : 'unavailable'}
            className="max-w-full text-center"
          >
            {!selected
              ? 'Unavailable'
              : catalogAvailable
                ? 'Listed in catalogue'
                : 'Temporarily unavailable'}
          </StatusIndicator>
        </div>
        <p className="mt-3 border-t border-line pt-3 text-xs leading-5 text-ink/65">
          {scheduling?.eligible === true
            ? `Eligible for ${scheduling.deliveryDate || 'the date returned by the schedule'}. Availability is advisory.`
            : scheduling?.eligible === false
              ? scheduling.message || 'Not currently eligible under the schedule.'
              : 'Current date, slot and capacity are confirmed before ordering.'}
        </p>
        <p className="mt-2 text-xs text-ink/55">Ordering is completed in a later step.</p>
        <Link
          className="mt-3 inline-flex min-h-11 items-center justify-center rounded-lg border border-line px-3 text-sm font-semibold text-forest hover:bg-sage focus-visible:outline-forest"
          to={`/products/${encodeURIComponent(product.slug)}`}
        >
          View product details
        </Link>
      </div>
    </article>
  );
}
