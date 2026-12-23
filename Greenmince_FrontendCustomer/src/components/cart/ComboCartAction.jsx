import { useState } from 'react';
import CartAddButton from './CartAddButton.jsx';
import {
  useAddComboCartLineMutation,
  useReviewComboCartSelectionMutation,
} from '../../redux/api/cartApi.js';
import { formatDeliverySlot } from '../../utils/deliverySlots.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import useCustomerCartAccess from './useCustomerCartAccess.js';

export default function ComboCartAction({ evaluation }) {
  const { session, requireCustomer } = useCustomerCartAccess();
  const comboId = evaluation?.combo?.id;
  const slots = Array.isArray(evaluation?.eligibleSlots) ? evaluation.eligibleSlots : [];
  const [slot, setSlot] = useState(slots[0] || '');
  const [quantity, setQuantity] = useState('1');
  const [reviewCombo, reviewState] = useReviewComboCartSelectionMutation();
  const [addCombo] = useAddComboCartLineMutation();
  const [review, setReview] = useState(null);

  async function reviewSelection() {
    if (!requireCustomer()) return;
    setReview(null);
    try {
      const result = await reviewCombo({ comboId, slot }).unwrap();
      if (result.eligible === true && result.requestedSlot === slot) setReview(result);
    } catch {
      setReview(null);
    }
  }

  if (!slots.length) return null;
  const currentReview = review?.requestedSlot === slot ? review : null;
  return (
    <div className="mt-3 grid gap-3 border-t border-line pt-3">
      <label className="grid gap-1 text-xs font-semibold">
        Common delivery slot
        <select
          value={slots.includes(slot) ? slot : slots[0]}
          onChange={(event) => {
            setSlot(event.target.value);
            setReview(null);
          }}
          className="min-h-11 min-w-0 rounded-lg border border-line bg-surface px-3 text-sm"
        >
          {slots.map((value) => (
            <option key={value} value={value}>
              {formatDeliverySlot(value)}
            </option>
          ))}
        </select>
      </label>
      <label className="grid max-w-32 gap-1 text-xs font-semibold">
        Combo quantity
        <input
          type="number"
          min="1"
          max="10"
          step="1"
          value={quantity}
          onChange={(event) => {
            setQuantity(event.target.value);
            setReview(null);
          }}
          className="min-h-11 rounded-lg border border-line px-3 text-sm"
        />
      </label>
      <button
        type="button"
        disabled={
          session.status === 'unknown' || reviewState.isLoading || !comboId || !slots.includes(slot)
        }
        onClick={reviewSelection}
        className="min-h-11 rounded-lg border border-forest px-4 text-sm font-semibold text-forest disabled:opacity-50"
      >
        {reviewState.isLoading ? 'Reviewing combo…' : 'Review current combo selection'}
      </button>
      {session.status === 'unknown' ? (
        <p role="status" className="text-xs text-ink/65">
          Restoring your sign-in status.
        </p>
      ) : null}
      {currentReview ? (
        <p role="status" className="text-sm text-ink/70">
          Current independent combo price:{' '}
          {formatPaiseAsInr(currentReview.combo?.pricePaise) ?? 'Price unavailable'} ·{' '}
          {formatDeliverySlot(slot)}
        </p>
      ) : null}
      {reviewState.isError ? (
        <p role="alert" className="text-sm text-error">
          The backend could not confirm this combo and common delivery slot. Review the returned
          offer and retry.
        </p>
      ) : null}
      <CartAddButton
        disabled={
          !currentReview ||
          !Number.isInteger(Number(quantity)) ||
          Number(quantity) < 1 ||
          Number(quantity) > 10
        }
        description={`${currentReview?.combo?.name || evaluation.combo.name}, quantity ${quantity}, ${formatDeliverySlot(slot)}, current independent combo price ${formatPaiseAsInr(currentReview?.combo?.pricePaise) ?? 'unavailable'}.`}
        onAdd={(cart, idempotencyKey) =>
          addCombo({
            customerId: session.user?.id || session.user?._id,
            cart,
            idempotencyKey,
            comboId,
            slot,
            quantity: Number(quantity),
            commercialRevision: currentReview.commercialRevision,
          }).unwrap()
        }
      />
    </div>
  );
}
