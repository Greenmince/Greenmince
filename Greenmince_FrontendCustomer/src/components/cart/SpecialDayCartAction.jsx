import { useState } from 'react';
import { skipToken } from '@reduxjs/toolkit/query';
import { useSelector } from 'react-redux';
import CartAddButton from './CartAddButton.jsx';
import { useAddDailyCartLineMutation } from '../../redux/api/cartApi.js';
import { useGetPublicProductDeliveryAvailabilityQuery } from '../../redux/api/schedulingApi.js';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { formatDeliverySlot } from '../../utils/deliverySlots.js';

const slotsByPolicy = { breakfast: 'morning', lunch: 'noon', dinner: 'evening' };

export default function SpecialDayCartAction({ event, offering }) {
  const session = useSelector((state) => state.session);
  const [quantity, setQuantity] = useState('1');
  const [addDaily] = useAddDailyCartLineMutation();
  const date = event?.eligibleDeliveryDate;
  const slot = slotsByPolicy[offering?.product?.orderingPolicy] || 'morning';
  const configuredForDate =
    Array.isArray(event?.deliveryDates) && event.deliveryDates.includes(date);
  const eventEligible =
    event?.orderable === true && offering?.orderable === true && configuredForDate;
  const availabilityQuery = useGetPublicProductDeliveryAvailabilityQuery(
    eventEligible && offering?.product?.id && offering?.variant?.id
      ? { productId: offering.product.id, variantId: offering.variant.id, deliveryDate: date }
      : skipToken,
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const eligible =
    eventEligible &&
    availabilityQuery.data?.eligible === true &&
    availabilityQuery.data?.eligibleSlots?.includes(slot);
  if (!eventEligible) return null;
  return (
    <div className="mt-3 rounded-lg bg-sage/40 p-3">
      <p className="text-xs text-ink/65">
        This event features the product for the configured delivery date. The product is ordered at
        its current catalog price under the regular delivery rules.
      </p>
      {eligible ? (
        <>
          <p className="mt-2 text-xs text-ink/65">
            {formatBusinessDate(date) || date} · {formatDeliverySlot(slot)}
          </p>
          <label className="mt-2 grid max-w-32 gap-1 text-xs font-semibold">
            Quantity
            <input
              type="number"
              min="1"
              max="100"
              step="1"
              value={quantity}
              onChange={(eventValue) => setQuantity(eventValue.target.value)}
              className="min-h-11 rounded-lg border border-line bg-surface px-3 text-sm"
            />
          </label>
          <CartAddButton
            className="mt-3"
            disabled={
              !Number.isInteger(Number(quantity)) || Number(quantity) < 1 || Number(quantity) > 100
            }
            description={`${event.name}, ${offering.product.name}, ${offering.variant.name}, quantity ${quantity}, ${formatBusinessDate(date) || date}, ${formatDeliverySlot(slot)}.`}
            onAdd={(cart, idempotencyKey) =>
              addDaily({
                customerId: session.user?.id || session.user?._id,
                cart,
                idempotencyKey,
                productId: offering.product.id,
                variantId: offering.variant.id,
                slot,
                quantity: Number(quantity),
                commercialRevision: availabilityQuery.data.commercialRevision,
              }).unwrap()
            }
          />
        </>
      ) : (
        <div className="mt-2 text-xs text-ink/65">
          {availabilityQuery.isError ? (
            <p role="alert">Current product eligibility could not be confirmed.</p>
          ) : availabilityQuery.isLoading ? (
            <p role="status">Checking the configured delivery date and product slot.</p>
          ) : (
            <p role="status">
              This returned offering is not currently eligible for its configured delivery slot.
            </p>
          )}
          {availabilityQuery.isError ? (
            <button
              type="button"
              onClick={availabilityQuery.refetch}
              className="mt-2 min-h-11 font-semibold text-forest underline"
            >
              Retry availability check
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
