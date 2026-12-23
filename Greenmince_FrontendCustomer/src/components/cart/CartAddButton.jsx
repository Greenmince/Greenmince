import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { skipToken } from '@reduxjs/toolkit/query';
import { createCartIdempotencyKey } from '../../redux/api/cartApi.js';
import { useGetCustomerCartQuery } from '../../redux/api/cartReadApi.js';
import useCustomerCartAccess from './useCustomerCartAccess.js';

function uncertain(error) {
  return ['FETCH_ERROR', 'NETWORK_ERROR', 'TIMEOUT_ERROR'].includes(error?.status);
}

function messageFor(error) {
  const messages = {
    ORDERING_CLOSED: 'Ordering has closed for this selection.',
    DELIVERY_DATE_NOT_NEXT_DAY: 'This delivery date is no longer available. Refresh the selection.',
    INVALID_DELIVERY_SLOT: 'That delivery slot is no longer available.',
    SELECTION_UNAVAILABLE: 'This selection is not currently orderable.',
    PRODUCT_OR_VARIANT_UNAVAILABLE: 'This product or variant is no longer available.',
    COMMERCIAL_REVISION_CHANGED: 'The product details changed. Review the latest selection.',
    COMMERCIAL_RECONFIRMATION_REQUIRED: 'Review and confirm the current commercial details.',
    WEEKLY_SELECTION_UNAVAILABLE: 'The complete package selection is no longer eligible.',
    COMBO_UNAVAILABLE: 'This combo is no longer eligible for that slot.',
    CART_VERSION_CONFLICT: 'Your cart changed in another request. Review its current contents.',
    IDEMPOTENCY_KEY_REUSED: 'This request conflicts with another cart action. Refresh the cart.',
    CART_QUANTITY_LIMIT: 'The requested quantity exceeds the supported limit.',
    WEEKLY_QUANTITY_LIMIT: 'The weekly package quantity limit was reached.',
    COMBO_QUANTITY_LIMIT: 'The combo quantity limit was reached.',
    CAPACITY_LIMIT_EXCEEDED: 'Current delivery capacity cannot accept this selection.',
  };
  return messages[error?.code] || error?.message || 'The cart request could not be completed.';
}

function ConfirmationDialog({ title, description, onCancel, onConfirm, busy }) {
  const confirmRef = useRef(null);
  const cancelRef = useRef(null);
  useEffect(() => {
    confirmRef.current?.focus();
  }, []);
  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-ink/45 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="cart-add-title"
      aria-describedby="cart-add-description"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) onCancel();
        if (event.key === 'Tab') {
          if (event.shiftKey && document.activeElement === cancelRef.current) {
            event.preventDefault();
            confirmRef.current?.focus();
          } else if (!event.shiftKey && document.activeElement === confirmRef.current) {
            event.preventDefault();
            cancelRef.current?.focus();
          }
        }
      }}
    >
      <section className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-xl sm:p-7">
        <h2 id="cart-add-title" className="font-display text-2xl text-ink">
          Confirm cart selection
        </h2>
        <p id="cart-add-description" className="mt-3 text-sm leading-6 text-ink/70">
          {description || title}
        </p>
        <p className="mt-3 text-xs text-ink/55">
          The server will recheck availability and current commercial details. This does not reserve
          capacity or submit an order.
        </p>
        <div className="mt-5 flex flex-wrap justify-end gap-3">
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-11 rounded-lg border border-line px-4 font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="min-h-11 rounded-lg bg-forest px-4 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest disabled:opacity-60"
          >
            {busy ? 'Adding…' : 'Confirm and add'}
          </button>
        </div>
      </section>
    </div>
  );
}

export default function CartAddButton({ ...props }) {
  const access = useCustomerCartAccess();
  return (
    <CartAddButtonInner
      key={`${access.session.status}:${access.customerId || ''}`}
      access={access}
      {...props}
    />
  );
}

function CartAddButtonInner({
  label = 'Add to cart',
  description,
  disabled = false,
  onAdd,
  className = '',
  access,
}) {
  const { session, customerId, requireCustomer } = access;
  const cartQuery = useGetCustomerCartQuery(
    session.status === 'authenticated' && customerId ? { customerId } : skipToken,
  );
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const [uncertainAttempt, setUncertainAttempt] = useState(null);
  const sameCustomerUncertainAttempt = Boolean(
    uncertainAttempt && uncertainAttempt.customerId === customerId,
  );
  const triggerRef = useRef(null);
  const dialogWasOpen = useRef(false);
  useEffect(() => {
    if (confirming) dialogWasOpen.current = true;
    else if (dialogWasOpen.current) {
      dialogWasOpen.current = false;
      triggerRef.current?.focus();
    }
  }, [confirming]);

  async function run(attempt) {
    if (attempt.customerId !== customerId) return;
    setBusy(true);
    setFeedback(null);
    try {
      await attempt.onAdd(attempt.cart, attempt.idempotencyKey);
      setUncertainAttempt(null);
      setConfirming(false);
      setFeedback({ tone: 'positive', text: 'The server confirmed this item was added.' });
    } catch (error) {
      if (uncertain(error)) {
        setUncertainAttempt(attempt);
        setFeedback({
          tone: 'warning',
          text: 'The save outcome is uncertain. Retry sends the same request identifier and exact selection, or check your cart before starting another request.',
        });
      } else {
        setUncertainAttempt(null);
        setFeedback({ tone: 'error', text: messageFor(error) });
      }
    } finally {
      setBusy(false);
    }
  }

  function start() {
    if (session.status === 'unknown') {
      setFeedback({ tone: 'warning', text: 'Checking your sign-in status. Try again shortly.' });
      return;
    }
    if (!requireCustomer()) return;
    if (!cartQuery.data || cartQuery.isFetching) {
      setFeedback({
        tone: 'error',
        text: cartQuery.isError
          ? 'Your cart could not be loaded. Open the cart and retry before adding this selection.'
          : 'Checking your current cart…',
      });
      return;
    }
    if (disabled || sameCustomerUncertainAttempt) return;
    setFeedback(null);
    setConfirming(true);
  }

  async function confirm() {
    if (!cartQuery.data || busy || sameCustomerUncertainAttempt) return;
    const idempotencyKey = createCartIdempotencyKey();
    if (!idempotencyKey) {
      setFeedback({
        tone: 'error',
        text: 'Secure request identifiers are unavailable in this browser.',
      });
      return;
    }
    await run({ cart: cartQuery.data, idempotencyKey, onAdd, customerId });
  }

  return (
    <div className="min-w-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={
          disabled ||
          session.status === 'unknown' ||
          busy ||
          cartQuery.isLoading ||
          cartQuery.isFetching ||
          sameCustomerUncertainAttempt
        }
        onClick={start}
        className={`min-h-11 rounded-lg bg-forest px-4 font-semibold text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
      >
        {busy ? 'Adding…' : label}
      </button>
      {session.status === 'unknown' ? (
        <p role="status" className="mt-2 text-xs text-ink/65">
          Restoring your sign-in status.
        </p>
      ) : null}
      {session.status === 'authenticated' && cartQuery.isError ? (
        <Link to="/cart" className="ml-2 text-sm font-semibold text-forest underline">
          Check cart
        </Link>
      ) : null}
      {sameCustomerUncertainAttempt ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => run(uncertainAttempt)}
          className="ml-2 min-h-11 font-semibold text-forest underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
        >
          Retry same request
        </button>
      ) : null}
      {feedback ? (
        <p
          role={feedback.tone === 'error' ? 'alert' : 'status'}
          className={`mt-2 text-sm ${feedback.tone === 'error' ? 'text-error' : feedback.tone === 'positive' ? 'text-success' : 'text-warning'}`}
        >
          {feedback.text}
        </p>
      ) : null}
      {confirming ? (
        <ConfirmationDialog
          title={label}
          description={description}
          busy={busy}
          onCancel={() => {
            setConfirming(false);
          }}
          onConfirm={confirm}
        />
      ) : null}
    </div>
  );
}
