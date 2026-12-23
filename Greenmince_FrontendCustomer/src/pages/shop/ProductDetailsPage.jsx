import { useState } from 'react';
import { skipToken } from '@reduxjs/toolkit/query';
import { Link, useParams } from 'react-router';
import { ArrowLeft } from 'lucide-react';
import ContentContainer from '../../components/common/ContentContainer.jsx';
import EmptyState from '../../components/common/EmptyState.jsx';
import LoadingSkeleton from '../../components/common/LoadingSkeleton.jsx';
import QueryErrorState from '../../components/common/QueryErrorState.jsx';
import SafeFoodImage from '../../components/common/SafeFoodImage.jsx';
import StatusIndicator from '../../components/common/StatusIndicator.jsx';
import { useGetPublicProductQuery } from '../../redux/api/catalogApi.js';
import {
  useGetHomepageOrderingStatusQuery,
  useGetPublicProductDeliveryAvailabilityQuery,
} from '../../redux/api/schedulingApi.js';
import { useAddDailyCartLineMutation } from '../../redux/api/cartApi.js';
import CartAddButton from '../../components/cart/CartAddButton.jsx';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { formatDeliverySlot } from '../../utils/deliverySlots.js';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { useSelector } from 'react-redux';

function quantityLabel(quantity) {
  return quantity?.amount && quantity?.unit ? `${quantity.amount} ${quantity.unit}` : null;
}

export default function ProductDetailsPage() {
  const { slug = '' } = useParams();
  const validSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(slug);
  const {
    data: product,
    isLoading,
    isError,
    error,
    refetch,
  } = useGetPublicProductQuery(slug, {
    skip: !validSlug,
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const [selection, setSelection] = useState({ slug, variantId: '' });
  const [quantity, setQuantity] = useState('1');
  const [requestedSlot, setRequestedSlot] = useState('');
  const [addDaily] = useAddDailyCartLineMutation();
  const session = useSelector((state) => state.session);
  const statusQuery = useGetHomepageOrderingStatusQuery(undefined, {
    pollingInterval: 60_000,
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  const selectedId =
    selection.slug === slug && variants.some((variant) => variant.id === selection.variantId)
      ? selection.variantId
      : variants[0]?.id;
  const selected = variants.find((variant) => variant.id === selectedId) ?? variants[0];
  const image = Array.isArray(product?.images) ? product.images[0] : null;
  const availabilityQuery = useGetPublicProductDeliveryAvailabilityQuery(
    selected && statusQuery.data?.targetDeliveryDate
      ? {
          productId: product?.id,
          variantId: selected.id,
          deliveryDate: statusQuery.data.targetDeliveryDate,
        }
      : skipToken,
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const eligibleSlots = Array.isArray(availabilityQuery.data?.eligibleSlots)
    ? availabilityQuery.data.eligibleSlots
    : [];
  const effectiveSlot = eligibleSlots.includes(requestedSlot)
    ? requestedSlot
    : eligibleSlots[0] || '';
  if (!validSlug)
    return (
      <ContentContainer className="py-12">
        <EmptyState title="Product not found">This product address is not valid.</EmptyState>
        <Link to="/shop" className="mt-5 inline-block font-semibold text-forest underline">
          Return to shop
        </Link>
      </ContentContainer>
    );
  if (isLoading)
    return (
      <ContentContainer className="py-10">
        <LoadingSkeleton label="Loading product details" count={1} />
      </ContentContainer>
    );
  if (isError)
    return (
      <ContentContainer className="py-10">
        <QueryErrorState
          title={error?.status === 404 ? 'Product unavailable' : 'Product details could not load'}
          error={error}
          onRetry={refetch}
        />
        <Link to="/shop" className="mt-5 inline-block font-semibold text-forest underline">
          Return to shop
        </Link>
      </ContentContainer>
    );
  if (!product)
    return (
      <ContentContainer className="py-10">
        <EmptyState title="Product unavailable">
          This product may no longer be in the catalogue.
        </EmptyState>
      </ContentContainer>
    );

  const available =
    product.catalogAvailability === 'available' && selected?.catalogAvailability === 'available';
  const orderingAvailability = selected?.orderingAvailability;
  return (
    <ContentContainer className="py-8 sm:py-12">
      <nav aria-label="Breadcrumb" className="mb-6 text-sm text-ink/65">
        <Link className="underline" to="/">
          Home
        </Link>
        <span aria-hidden="true"> / </span>
        <Link className="underline" to={`/categories/${product.category?.slug || ''}`}>
          {product.category?.name || 'Shop'}
        </Link>
        <span aria-hidden="true"> / </span>
        <span aria-current="page">{product.name}</span>
      </nav>
      <Link
        to={`/shop${product.category?.slug ? `?category=${encodeURIComponent(product.category.slug)}` : ''}`}
        className="mb-5 inline-flex min-h-11 items-center gap-2 font-semibold text-forest"
      >
        <ArrowLeft size={17} aria-hidden="true" />
        Back to shop
      </Link>
      <article className="grid min-w-0 gap-7 rounded-3xl border border-line bg-surface p-4 sm:p-7 lg:grid-cols-2 lg:gap-10">
        <SafeFoodImage
          image={image}
          alt={image?.altText || product.name}
          className="aspect-[4/3] w-full rounded-2xl object-cover"
          fallbackText="Product photography coming soon"
        />
        <div className="min-w-0 py-1">
          <p className="text-sm font-semibold text-forest">{product.category?.name}</p>
          <h1 className="mt-2 break-words font-display text-4xl leading-tight text-ink sm:text-5xl">
            {product.name}
          </h1>
          {product.description ? (
            <p className="mt-5 whitespace-pre-line text-base leading-7 text-ink/75">
              {product.description}
            </p>
          ) : product.shortDescription ? (
            <p className="mt-5 whitespace-pre-line text-base leading-7 text-ink/75">
              {product.shortDescription}
            </p>
          ) : null}
          {variants.length ? (
            <fieldset className="mt-7">
              <legend className="text-sm font-bold">Choose a variant</legend>
              <div className="mt-3 grid gap-2">
                {variants.map((variant) => (
                  <label
                    key={variant.id}
                    className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${selected?.id === variant.id ? 'border-forest bg-sage/60' : 'border-line'}`}
                  >
                    <input
                      type="radio"
                      name="product-variant"
                      value={variant.id}
                      checked={selected?.id === variant.id}
                      onChange={() => setSelection({ slug, variantId: variant.id })}
                      className="mt-1 accent-forest"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{variant.name}</span>
                      {quantityLabel(variant.quantity) ? (
                        <span className="mt-1 block text-sm text-ink/65">
                          {quantityLabel(variant.quantity)}
                        </span>
                      ) : null}
                      {variant.catalogAvailability !== 'available' ? (
                        <span className="mt-1 block text-xs text-ink/65">
                          Temporarily unavailable
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 font-bold text-forest">
                      {formatPaiseAsInr(variant.pricePaise) || 'Price unavailable'}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : (
            <p className="mt-6 text-sm text-ink/65">No variants are currently listed.</p>
          )}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <StatusIndicator tone={available ? 'positive' : 'unavailable'}>
              {available ? 'Listed in catalogue' : 'Temporarily unavailable'}
            </StatusIndicator>
            <span className="font-display text-2xl font-bold text-forest">
              {formatPaiseAsInr(selected?.pricePaise) || 'Price unavailable'}
            </span>
          </div>
          <p className="mt-4 text-sm leading-6 text-ink/65">
            {orderingAvailability?.eligible === true
              ? `Eligible for ${orderingAvailability.deliveryDate || 'the date returned by the schedule'}. Availability is advisory.`
              : orderingAvailability?.eligible === false
                ? orderingAvailability.message || 'Not currently eligible under the schedule.'
                : 'Final date, slot and capacity eligibility is confirmed before ordering.'}
          </p>
          {eligibleSlots.length ? (
            <div className="mt-6 grid max-w-md gap-3">
              <label className="grid gap-1 text-sm font-semibold">
                Delivery date (IST)
                <span className="min-h-11 rounded-lg border border-line bg-sage/40 px-3 py-2 font-normal">
                  {statusQuery.data?.targetDeliveryDate}
                </span>
              </label>
              <label className="grid gap-1 text-sm font-semibold">
                Delivery slot
                <select
                  value={effectiveSlot}
                  onChange={(event) => setRequestedSlot(event.target.value)}
                  className="min-h-11 rounded-lg border border-line bg-surface px-3"
                >
                  {eligibleSlots.map((slot) => (
                    <option key={slot} value={slot}>
                      {formatDeliverySlot(slot)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid max-w-36 gap-1 text-sm font-semibold">
                Quantity
                <input
                  type="number"
                  min="1"
                  max="100"
                  step="1"
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                  className="min-h-11 rounded-lg border border-line px-3"
                />
              </label>
              <CartAddButton
                disabled={
                  !available ||
                  availabilityQuery.data?.eligible !== true ||
                  !effectiveSlot ||
                  !Number.isInteger(Number(quantity)) ||
                  Number(quantity) < 1 ||
                  Number(quantity) > 100
                }
                description={`${product.name}, ${selected.name}, quantity ${quantity}, ${formatBusinessDate(availabilityQuery.data?.deliveryDate) || 'backend next delivery date'}, ${formatDeliverySlot(effectiveSlot)}.`}
                onAdd={(cart, idempotencyKey) =>
                  addDaily({
                    customerId: session.user?.id || session.user?._id,
                    cart,
                    idempotencyKey,
                    productId: product.id,
                    variantId: selected.id,
                    slot: effectiveSlot,
                    quantity: Number(quantity),
                    commercialRevision: availabilityQuery.data.commercialRevision,
                  }).unwrap()
                }
              />
            </div>
          ) : (
            <p className="mt-6 text-sm text-ink/65" role="status">
              {availabilityQuery.isLoading || statusQuery.isLoading
                ? 'Checking current date and delivery eligibility…'
                : availabilityQuery.isError
                  ? 'Current product availability could not be confirmed. Refresh and try again.'
                  : 'No supported delivery slot is currently eligible for this variant.'}
            </p>
          )}
        </div>
      </article>
    </ContentContainer>
  );
}
