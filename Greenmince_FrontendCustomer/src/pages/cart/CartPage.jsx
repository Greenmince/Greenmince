import { useEffect, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { skipToken } from '@reduxjs/toolkit/query';
import { useSelector } from 'react-redux';
import ContentContainer from '../../components/common/ContentContainer.jsx';
import EmptyState from '../../components/common/EmptyState.jsx';
import LoadingSkeleton from '../../components/common/LoadingSkeleton.jsx';
import QueryErrorState from '../../components/common/QueryErrorState.jsx';
import SafeFoodImage from '../../components/common/SafeFoodImage.jsx';
import StatusIndicator from '../../components/common/StatusIndicator.jsx';
import {
  createCartIdempotencyKey,
  useAcknowledgeCustomerCartCommercialsMutation,
  useClearCustomerCartMutation,
  useConfirmCustomerCartRescheduleMutation,
  usePatchCustomerCartLineMutation,
  usePreviewCustomerCartRescheduleMutation,
  useRecordCustomerCartActivityMutation,
  useRemoveCustomerCartLineMutation,
  useReviewCustomerCartCommercialsMutation,
} from '../../redux/api/cartApi.js';
import { useGetCustomerCartQuery } from '../../redux/api/cartReadApi.js';
import { useGetPublicProductDeliveryAvailabilityQuery } from '../../redux/api/schedulingApi.js';
import { useGetPublicComboAvailabilityQuery } from '../../redux/api/combosApi.js';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { DELIVERY_SLOT_OPTIONS, formatDeliverySlot } from '../../utils/deliverySlots.js';
import CartDeliverySection from '../../components/cart/CartDeliverySection.jsx';

const issueMessages = {
  PRICE_CHANGED: 'The current server price differs from the previously acknowledged price.',
  COMMERCIAL_DETAILS_CHANGED: 'The product or offering details need your review.',
  TEMPORARILY_UNAVAILABLE: 'This selection is temporarily unavailable.',
  PRODUCT_OR_VARIANT_UNAVAILABLE: 'The product or variant is no longer available.',
  COMBO_COMPONENT_UNAVAILABLE: 'A required combo component is unavailable.',
  ORDERING_CLOSED: 'Ordering is closed for this selection.',
  DELIVERY_DATE_EXPIRED: 'The delivery date passed. Choose from a fresh backend preview.',
  WEEKLY_PACKAGE_EXPIRED: 'This package week passed. Choose a new complete package configuration.',
  CAPACITY_LIMIT_EXCEEDED: 'Current capacity does not support this cart demand.',
  REQUIRED_VALIDATION_UNAVAILABLE: 'Current eligibility could not be confirmed.',
};

function lineTitle(line) {
  if (line.type === 'weekly' || line.type === 'combo')
    return line.acknowledged?.name || 'Offer details unavailable';
  return line.acknowledged?.name || 'Product details unavailable';
}

function CartLineDetails({ line }) {
  const acknowledged = line.acknowledged || {};
  return (
    <div className="mt-4 grid gap-4 sm:grid-cols-[7rem_minmax(0,1fr)]">
      <SafeFoodImage
        image={null}
        alt=""
        fallbackText={`${line.type} photography coming soon`}
        className="aspect-square w-full rounded-xl"
      />
      <div className="min-w-0">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <StatusIndicator>
              {line.type === 'daily'
                ? 'Daily selection'
                : line.type === 'weekly'
                  ? 'Weekly package'
                  : 'Combo offer'}
            </StatusIndicator>
            <h2 className="mt-2 break-words font-display text-xl text-ink">{lineTitle(line)}</h2>
            {line.type === 'daily' ? (
              <p className="mt-1 text-sm text-ink/65">{acknowledged.variantName}</p>
            ) : null}
            {line.mealPeriod ? <p className="mt-1 text-sm text-ink/65">{line.mealPeriod}</p> : null}
          </div>
          <div className="text-right">
            <p className="text-xs text-ink/60">
              {line.type === 'weekly'
                ? 'Package price'
                : line.type === 'combo'
                  ? 'Combo price'
                  : 'Unit price'}
            </p>
            <p className="mt-1 font-bold text-forest">
              {formatPaiseAsInr(acknowledged.pricePaise) ?? 'Price unavailable'}
            </p>
            <p className="mt-1 text-xs text-ink/65">
              Current server line total:{' '}
              {formatPaiseAsInr(line.currentAmountPaise) ?? 'Not available'}
            </p>
          </div>
        </div>
        {line.type === 'weekly' ? (
          <details className="mt-4 rounded-lg border border-line p-3">
            <summary className="min-h-11 cursor-pointer font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest">
              Five-day package schedule ({line.selections?.length || 0} returned days)
            </summary>
            <ul className="mt-2 grid gap-2 text-sm text-ink/70">
              {(line.selections || []).map((selection) => (
                <li key={selection.deliveryDate}>
                  {formatBusinessDate(selection.deliveryDate) || selection.deliveryDate}:{' '}
                  {selection.commercial?.name || 'Meal'} —{' '}
                  {selection.commercial?.variantName || 'Variant'}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {line.type === 'combo' ? (
          <details className="mt-4 rounded-lg border border-line p-3">
            <summary className="min-h-11 cursor-pointer font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest">
              Included combo components ({line.components?.length || 0})
            </summary>
            <ul className="mt-2 grid gap-2 text-sm text-ink/70">
              {(line.components || []).map((component, index) => (
                <li key={`${component.productId}-${component.variantId}-${index}`}>
                  {component.quantity} × {component.name} — {component.variantName}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {line.type !== 'weekly' ? (
          <p className="mt-3 text-sm text-ink/70">
            Delivery: {formatBusinessDate(line.deliveryDate) || line.deliveryDate} ·{' '}
            {formatDeliverySlot(line.slot)}
          </p>
        ) : (
          <p className="mt-3 text-sm text-ink/70">
            Package week starts {formatBusinessDate(line.deliveryWeek) || line.deliveryWeek} ·{' '}
            {formatDeliverySlot(
              { breakfast: 'morning', lunch: 'noon', dinner: 'evening' }[line.mealPeriod],
            )}
          </p>
        )}
        {(line.issues || []).length ? (
          <ul className="mt-3 grid gap-1 text-sm text-error" aria-label="Cart line issues">
            {line.issues.map((issue) => (
              <li key={issue}>{issueMessages[issue] || 'This line needs review.'}</li>
            ))}
          </ul>
        ) : null}
        {line.issues?.includes('WEEKLY_PACKAGE_EXPIRED') ? (
          <Link
            to={`/weekly-packages/${encodeURIComponent(line.packageId)}`}
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-forest underline"
          >
            Choose a fresh complete package configuration
          </Link>
        ) : null}
        {line.type === 'combo' && line.issues?.includes('DELIVERY_DATE_EXPIRED') ? (
          <Link
            to={`/combo-offers/${encodeURIComponent(line.comboId)}`}
            className="mt-3 inline-flex min-h-11 items-center font-semibold text-forest underline"
          >
            Review a fresh combo selection
          </Link>
        ) : null}
        <p className="mt-3 text-xs text-ink/55">
          Quantity: {line.quantity}{' '}
          {line.type === 'weekly'
            ? 'package(s), each with its returned five-day schedule'
            : line.type === 'combo'
              ? 'combo(s)'
              : 'pack(s)'}
        </p>
      </div>
    </div>
  );
}

function Confirmation({ title, children, onCancel, onConfirm, busy }) {
  const cancelRef = useRef(null);
  const confirmRef = useRef(null);
  useEffect(() => cancelRef.current?.focus(), []);
  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-ink/45 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="cart-confirm-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) onCancel();
        if (event.key === 'Tab' && event.shiftKey && document.activeElement === cancelRef.current) {
          event.preventDefault();
          confirmRef.current?.focus();
        } else if (
          event.key === 'Tab' &&
          !event.shiftKey &&
          document.activeElement === confirmRef.current
        ) {
          event.preventDefault();
          cancelRef.current?.focus();
        }
      }}
    >
      <section className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-xl sm:p-7">
        <h2 id="cart-confirm-title" className="font-display text-xl font-semibold text-ink">
          {title}
        </h2>
        <div className="mt-2 text-sm text-ink/70">{children}</div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-11 rounded-lg border border-line px-4 text-sm font-semibold"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="min-h-11 rounded-lg bg-forest px-4 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? 'Working…' : 'Confirm'}
          </button>
        </div>
      </section>
    </div>
  );
}

function CartLineSlotControl({ line, disabled, onSave }) {
  const expired = line.issues?.includes('DELIVERY_DATE_EXPIRED');
  const dailyQuery = useGetPublicProductDeliveryAvailabilityQuery(
    line.type === 'daily' && !expired
      ? { productId: line.productId, variantId: line.variantId, deliveryDate: line.deliveryDate }
      : skipToken,
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const comboQuery = useGetPublicComboAvailabilityQuery(
    line.type === 'combo' && !expired
      ? { comboId: line.comboId, deliveryDate: line.deliveryDate }
      : skipToken,
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const query = line.type === 'daily' ? dailyQuery : comboQuery;
  const eligibleSlots = Array.isArray(query.data?.eligibleSlots) ? query.data.eligibleSlots : [];
  const [selected, setSelected] = useState(line.slot || '');
  const value = eligibleSlots.includes(selected) ? selected : eligibleSlots[0] || '';
  return (
    <div className="grid min-w-0 gap-1 text-sm font-semibold">
      <label htmlFor={`cart-slot-${line.lineId}`}>Eligible delivery slot</label>
      <select
        id={`cart-slot-${line.lineId}`}
        value={value}
        disabled={disabled || query.isLoading || query.isError || !eligibleSlots.length}
        onChange={(event) => setSelected(event.target.value)}
        className="min-h-11 max-w-full rounded-lg border border-line bg-surface px-3 text-sm"
      >
        {!eligibleSlots.length ? <option value="">No eligible slot returned</option> : null}
        {eligibleSlots.map((slot) => (
          <option key={slot} value={slot}>
            {formatDeliverySlot(slot)}
          </option>
        ))}
      </select>
      {query.isError ? (
        <p role="status" className="text-xs font-normal text-ink/65">
          Current slots could not be confirmed.
        </p>
      ) : null}
      <button
        type="button"
        disabled={disabled || !value || value === line.slot}
        onClick={() =>
          onSave(value, line.type === 'daily' ? query.data?.commercialRevision : undefined)
        }
        className="min-h-11 rounded-lg border border-line px-3 text-xs font-semibold text-forest disabled:opacity-50"
      >
        Save slot
      </button>
    </div>
  );
}

function isUncertain(error) {
  return ['FETCH_ERROR', 'NETWORK_ERROR', 'TIMEOUT_ERROR'].includes(error?.status);
}

export default function CartPage() {
  const session = useSelector((state) => state.session);
  const customerId = session.user?.id || session.user?._id;
  if (session.status === 'unknown')
    return (
      <ContentContainer className="py-10">
        <LoadingSkeleton label="Restoring your session" count={1} />
      </ContentContainer>
    );
  if (session.status !== 'authenticated' || !customerId)
    return <Navigate to="/account/login" replace state={{ from: '/cart' }} />;
  return <AuthenticatedCartPage key={customerId} customerId={customerId} />;
}

function AuthenticatedCartPage({ customerId }) {
  const query = useGetCustomerCartQuery(
    { customerId },
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const [patchLine, patchState] = usePatchCustomerCartLineMutation();
  const [removeLine, removeState] = useRemoveCustomerCartLineMutation();
  const [clearCart, clearState] = useClearCustomerCartMutation();
  const [reviewCommercials, reviewState] = useReviewCustomerCartCommercialsMutation();
  const [acknowledgeCommercials, acknowledgeState] =
    useAcknowledgeCustomerCartCommercialsMutation();
  const [previewReschedule, previewState] = usePreviewCustomerCartRescheduleMutation();
  const [confirmReschedule, rescheduleState] = useConfirmCustomerCartRescheduleMutation();
  const [recordActivity, activityState] = useRecordCustomerCartActivityMutation();
  const [quantities, setQuantities] = useState({});
  const [slots, setSlots] = useState({});
  const [confirming, setConfirming] = useState(null);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [commercialReview, setCommercialReview] = useState(null);
  const [rescheduleReviews, setRescheduleReviews] = useState({});
  const [feedback, setFeedback] = useState(null);
  const [uncertainAttempt, setUncertainAttempt] = useState(null);
  const busy =
    query.isFetching ||
    patchState.isLoading ||
    removeState.isLoading ||
    clearState.isLoading ||
    reviewState.isLoading ||
    acknowledgeState.isLoading ||
    previewState.isLoading ||
    rescheduleState.isLoading ||
    activityState.isLoading;
  const cart = query.data;
  const lines = Array.isArray(cart?.lines) ? cart.lines : [];

  async function runWrite(action) {
    const attempt = action.idempotencyKey
      ? action
      : { ...action, idempotencyKey: createCartIdempotencyKey() };
    if (!attempt.idempotencyKey) {
      setFeedback({
        tone: 'error',
        text: 'Secure request identifiers are unavailable in this browser.',
      });
      return;
    }
    try {
      await attempt.run(attempt.idempotencyKey);
      setUncertainAttempt(null);
      setConfirming(null);
      setClearConfirm(false);
      setFeedback({ tone: 'success', text: 'The server confirmed the cart change.' });
    } catch (error) {
      if (isUncertain(error)) {
        setUncertainAttempt(attempt);
        setFeedback({
          tone: 'warning',
          text: 'The save outcome is uncertain. Retry uses the same request key, cart version and exact selection.',
        });
      } else {
        setUncertainAttempt(null);
        setFeedback({
          tone: 'error',
          text:
            error?.code === 'CART_VERSION_CONFLICT'
              ? 'Your cart changed in another request. The current server cart has been refreshed; review it before making a new change.'
              : error?.message || 'The cart change was rejected.',
        });
      }
    }
  }

  function versioned(run) {
    return { cart, run };
  }

  async function updateQuantity(line, quantity) {
    await runWrite(
      versioned((idempotencyKey) =>
        patchLine({ customerId, cart, idempotencyKey, lineId: line.lineId, quantity }).unwrap(),
      ),
    );
  }

  async function updateSlot(line, slot, commercialRevision) {
    await runWrite(
      versioned((idempotencyKey) =>
        patchLine({
          customerId,
          cart,
          idempotencyKey,
          lineId: line.lineId,
          slot,
          ...(commercialRevision ? { commercialRevision } : {}),
        }).unwrap(),
      ),
    );
  }

  async function removeConfirmed(line) {
    await runWrite(
      versioned((idempotencyKey) =>
        removeLine({ customerId, cart, idempotencyKey, lineId: line.lineId }).unwrap(),
      ),
    );
  }

  async function reviewCommercialChanges() {
    const lineIds = lines
      .filter((line) =>
        line.issues?.some((issue) =>
          ['PRICE_CHANGED', 'COMMERCIAL_DETAILS_CHANGED'].includes(issue),
        ),
      )
      .map((line) => line.lineId);
    try {
      const result = await reviewCommercials({ cart, lineIds }).unwrap();
      setCommercialReview(result);
    } catch (error) {
      setFeedback({
        tone: 'error',
        text: error?.message || 'Current commercial details could not be reviewed.',
      });
    }
  }

  async function acknowledgeReviewedChanges() {
    if (!commercialReview?.lines?.length) return;
    await runWrite(
      versioned((idempotencyKey) =>
        acknowledgeCommercials({
          customerId,
          cart,
          idempotencyKey,
          acknowledgments: commercialReview.lines.map((item) => ({
            lineId: item.lineId,
            revision: item.current.revision,
          })),
        }).unwrap(),
      ),
    );
    if (!uncertainAttempt) setCommercialReview(null);
  }

  async function previewExpiredDaily(line) {
    const slot = slots[line.lineId] || line.slot;
    try {
      const result = await previewReschedule({
        cart,
        selections: [{ lineId: line.lineId, slot }],
      }).unwrap();
      setRescheduleReviews((current) => ({ ...current, [line.lineId]: result }));
    } catch (error) {
      setFeedback({
        tone: 'error',
        text: error?.message || 'Fresh delivery options could not be reviewed.',
      });
    }
  }

  async function confirmExpiredDaily(line, option) {
    await runWrite(
      versioned((idempotencyKey) =>
        confirmReschedule({
          customerId,
          cart,
          idempotencyKey,
          selections: [
            {
              lineId: line.lineId,
              targetDate: option.proposedDate,
              slot: option.slot,
              commercialRevision: option.current.revision,
              reviewRevision: option.reviewRevision,
            },
          ],
        }).unwrap(),
      ),
    );
  }

  if (query.isLoading)
    return (
      <ContentContainer className="py-10">
        <LoadingSkeleton label="Loading your cart" count={2} />
      </ContentContainer>
    );
  if (query.isError)
    return (
      <ContentContainer className="py-10">
        <QueryErrorState
          title="Your cart could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      </ContentContainer>
    );

  const needsReview = lines.some((line) =>
    line.issues?.some((issue) => ['PRICE_CHANGED', 'COMMERCIAL_DETAILS_CHANGED'].includes(issue)),
  );
  return (
    <ContentContainer className="py-8 sm:py-12">
      <header className="mb-7">
        <p className="text-xs font-bold uppercase tracking-[0.16em] text-forest">Your selections</p>
        <h1 className="mt-2 font-display text-4xl text-ink">Shopping cart</h1>
        <p className="mt-2 text-sm text-ink/65">
          {lines.length} commercial {lines.length === 1 ? 'line' : 'lines'} in your cart. Package
          days and combo components remain part of their single purchase line.
        </p>
      </header>
      {feedback ? (
        <p
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className="mb-5 rounded-xl border border-line bg-surface p-4 text-sm"
        >
          {feedback.text}
          {uncertainAttempt ? (
            <button
              type="button"
              disabled={busy}
              className="ml-2 font-semibold text-forest underline"
              onClick={() => runWrite(uncertainAttempt)}
            >
              Retry exact request
            </button>
          ) : null}
        </p>
      ) : null}
      <div className="mb-6">
        <CartDeliverySection customerId={customerId} cart={cart} />
      </div>
      {!lines.length ? (
        <EmptyState title="Your cart is empty">
          Browse products and offerings, then confirm the selections you want to add.
        </EmptyState>
      ) : (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <section aria-label="Cart items" className="grid min-w-0 gap-4">
            {lines.map((line) => {
              const quantity = quantities[line.lineId] ?? String(line.quantity);
              const max = line.type === 'daily' ? 100 : 10;
              return (
                <article
                  key={line.lineId}
                  className="min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-5"
                >
                  <CartLineDetails line={line} />
                  <div className="mt-4 grid gap-3 border-t border-line pt-4 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:items-end">
                    <label className="grid gap-1 text-sm font-semibold">
                      Quantity
                      <input
                        type="number"
                        min="1"
                        max={max}
                        step="1"
                        value={quantity}
                        disabled={busy || Boolean(uncertainAttempt)}
                        onChange={(event) =>
                          setQuantities((old) => ({ ...old, [line.lineId]: event.target.value }))
                        }
                        className="min-h-11 w-full rounded-lg border border-line bg-surface px-3"
                      />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={
                          busy ||
                          Boolean(uncertainAttempt) ||
                          Number(quantity) === line.quantity ||
                          !Number.isInteger(Number(quantity)) ||
                          Number(quantity) < 1 ||
                          Number(quantity) > max
                        }
                        onClick={() => updateQuantity(line, Number(quantity))}
                        className="min-h-11 rounded-lg bg-forest px-4 text-sm font-semibold text-white disabled:opacity-50"
                      >
                        Save quantity
                      </button>
                      {line.type !== 'weekly' && !line.issues?.includes('DELIVERY_DATE_EXPIRED') ? (
                        <CartLineSlotControl
                          line={line}
                          disabled={busy}
                          onSave={(slot, revision) => updateSlot(line, slot, revision)}
                        />
                      ) : null}
                      <button
                        type="button"
                        disabled={busy || Boolean(uncertainAttempt)}
                        onClick={() => setConfirming({ type: 'remove', line })}
                        className="min-h-11 rounded-lg border border-line px-4 text-sm font-semibold text-error"
                      >
                        Remove line
                      </button>
                    </div>
                  </div>
                  {line.issues?.includes('DELIVERY_DATE_EXPIRED') && line.type === 'daily' ? (
                    <div className="mt-4 rounded-xl border border-line bg-sage/40 p-4">
                      <label className="grid max-w-sm gap-1 text-sm font-semibold">
                        Preview an available delivery slot
                        <select
                          value={slots[line.lineId] || line.slot}
                          onChange={(event) =>
                            setSlots((old) => ({ ...old, [line.lineId]: event.target.value }))
                          }
                          className="min-h-11 rounded-lg border border-line bg-surface px-3"
                        >
                          {DELIVERY_SLOT_OPTIONS.map((slot) => (
                            <option key={slot.id} value={slot.id}>
                              {slot.label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => previewExpiredDaily(line)}
                        className="mt-3 min-h-11 rounded-lg border border-forest px-4 font-semibold text-forest"
                      >
                        Review fresh delivery option
                      </button>
                      {rescheduleReviews[line.lineId]?.eligible?.map((option) => (
                        <div key={option.lineId} className="mt-3 rounded-lg bg-surface p-3 text-sm">
                          <p>
                            Available for{' '}
                            {formatBusinessDate(option.proposedDate) || option.proposedDate} ·{' '}
                            {formatDeliverySlot(option.slot)}
                          </p>
                          <p className="mt-1">
                            Current unit price:{' '}
                            {formatPaiseAsInr(option.current?.pricePaise) ?? 'Price unavailable'}
                          </p>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirming({ type: 'reschedule', line, option })}
                            className="mt-2 min-h-11 rounded-lg bg-forest px-4 font-semibold text-white"
                          >
                            Confirm this reschedule
                          </button>
                        </div>
                      ))}
                      {rescheduleReviews[line.lineId]?.blocked?.length ? (
                        <p className="mt-3 text-sm text-error">
                          The backend did not return an eligible rescheduling option for this slot.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </section>
          <aside className="h-fit rounded-2xl border border-line bg-surface p-5 lg:sticky lg:top-28">
            <h2 className="font-display text-2xl text-ink">Cart summary</h2>
            <dl className="mt-4 grid gap-3 text-sm">
              <div className="flex justify-between gap-3">
                <dt>Server-confirmed acknowledged subtotal</dt>
                <dd className="font-bold">
                  {formatPaiseAsInr(cart.acknowledgedSubtotalPaise) ?? 'Not available'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Current delivery charges</dt>
                <dd>
                  {formatPaiseAsInr(cart.delivery?.currentDeliveryChargesPaise) ?? 'Not estimated'}
                </dd>
              </div>
            </dl>
            <p className="mt-4 text-xs leading-5 text-ink/60">
              Delivery charges above come from the backend and may be unknown until verified. Taxes
              and checkout totals are outside this cart review.
            </p>
            <p className="mt-3 text-xs leading-5 text-ink/60">
              Cart checks are advisory. They do not reserve capacity, lock prices or submit an
              order. Checkout belongs to Step 33.9.
            </p>
            {needsReview ? (
              <button
                type="button"
                disabled={busy}
                onClick={reviewCommercialChanges}
                className="mt-4 min-h-11 w-full rounded-lg border border-forest px-4 font-semibold text-forest"
              >
                Review changed details
              </button>
            ) : null}
            {commercialReview?.lines?.length ? (
              <div className="mt-4 rounded-xl border border-line p-3">
                <h3 className="font-semibold">Current commercial review</h3>
                <ul className="mt-2 grid gap-3 text-sm">
                  {commercialReview.lines.map((item) => (
                    <li key={item.lineId}>
                      <p>{item.current.commercial?.name || item.type}</p>
                      <p>
                        {formatPaiseAsInr(item.previous.commercial?.pricePaise) ??
                          'Price unavailable'}{' '}
                        →{' '}
                        {formatPaiseAsInr(item.current.commercial?.pricePaise) ??
                          'Price unavailable'}{' '}
                        · server difference{' '}
                        {formatPaiseAsInr(Math.abs(item.priceDifferencePaise)) ?? 'unavailable'}
                      </p>
                      <p className="text-xs text-ink/60">
                        Changed details:{' '}
                        {(item.differences || [])
                          .map(
                            (difference) =>
                              ({
                                name: 'product or offer name',
                                variantName: 'variant name',
                                pricePaise: 'price',
                                quantityAmount: 'quantity',
                                quantityUnit: 'unit',
                                dietaryClassification: 'diet classification',
                                ingredients: 'ingredients',
                                allergenStatus: 'allergen status',
                                allergens: 'allergens',
                                selectedMeals: 'weekly schedule',
                                components: 'combo components',
                                ingredientComposition: 'ingredient composition',
                              })[difference.field] || 'commercial details',
                          )
                          .join(', ') || 'Current revision changed'}
                      </p>
                      <p className="text-xs text-ink/60">
                        {item.eligible ? 'Currently eligible' : 'Not currently eligible'}
                      </p>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  disabled={busy || commercialReview.lines.some((item) => !item.eligible)}
                  onClick={() => setConfirming({ type: 'acknowledge' })}
                  className="mt-3 min-h-11 rounded-lg bg-forest px-4 text-sm font-semibold text-white"
                >
                  Acknowledge reviewed details
                </button>
              </div>
            ) : null}
            {lines.length ? (
              <button
                type="button"
                disabled={busy || Boolean(uncertainAttempt)}
                onClick={() =>
                  runWrite(
                    versioned((idempotencyKey) =>
                      recordActivity({ customerId, cart, idempotencyKey }).unwrap(),
                    ),
                  )
                }
                className="mt-4 min-h-11 w-full rounded-lg border border-forest px-4 font-semibold text-forest disabled:opacity-50"
              >
                Keep cart active
              </button>
            ) : null}
            {lines.length ? (
              <button
                type="button"
                disabled={busy || Boolean(uncertainAttempt)}
                onClick={() => setClearConfirm(true)}
                className="mt-4 min-h-11 w-full rounded-lg border border-line px-4 font-semibold text-error"
              >
                Clear cart
              </button>
            ) : null}
          </aside>
        </div>
      )}
      {confirming?.type === 'remove' ? (
        <Confirmation
          title="Remove this commercial line?"
          onCancel={() => setConfirming(null)}
          busy={busy}
          onConfirm={() => removeConfirmed(confirming.line)}
        >
          The server will remove the selected line and return the current cart.
        </Confirmation>
      ) : null}
      {confirming?.type === 'reschedule' ? (
        <Confirmation
          title="Confirm the backend-reviewed delivery change?"
          onCancel={() => setConfirming(null)}
          busy={busy}
          onConfirm={() => confirmExpiredDaily(confirming.line, confirming.option)}
        >
          This updates the expired daily line to{' '}
          {formatBusinessDate(confirming.option.proposedDate) || confirming.option.proposedDate} ·{' '}
          {formatDeliverySlot(confirming.option.slot)} using the current reviewed product revision.
        </Confirmation>
      ) : null}
      {confirming?.type === 'acknowledge' ? (
        <Confirmation
          title="Acknowledge these current commercial details?"
          onCancel={() => setConfirming(null)}
          busy={busy}
          onConfirm={acknowledgeReviewedChanges}
        >
          The selected current server revisions replace the previously acknowledged line details.
        </Confirmation>
      ) : null}
      {clearConfirm ? (
        <Confirmation
          title="Clear all cart lines?"
          onCancel={() => setClearConfirm(false)}
          busy={busy}
          onConfirm={() =>
            runWrite(
              versioned((idempotencyKey) =>
                clearCart({ customerId, cart, idempotencyKey }).unwrap(),
              ),
            )
          }
        >
          This removes all commercial selections from your server cart.
        </Confirmation>
      ) : null}
      {reviewState.isError ||
      acknowledgeState.isError ||
      previewState.isError ||
      rescheduleState.isError ||
      removeState.isError ||
      clearState.isError ||
      patchState.isError ? (
        <p role="alert" className="sr-only">
          A cart operation failed; see the operation feedback above.
        </p>
      ) : null}
    </ContentContainer>
  );
}
