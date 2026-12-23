import { useState } from 'react';
import { useSelector } from 'react-redux';
import CartAddButton from './CartAddButton.jsx';
import { useAddDailyCartLineMutation } from '../../redux/api/cartApi.js';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { formatDeliverySlot } from '../../utils/deliverySlots.js';

export default function DailyMealCartAction({
  product,
  variant,
  deliveryDate,
  eligibleSlots,
  commercialRevision,
  initialSlot,
}) {
  const session = useSelector((state) => state.session);
  const [slot, setSlot] = useState(initialSlot);
  const [quantity, setQuantity] = useState('1');
  const [addDaily] = useAddDailyCartLineMutation();
  const selectedSlot = eligibleSlots.includes(slot) ? slot : eligibleSlots[0] || '';
  return (
    <div className="grid gap-3">
      {eligibleSlots.length > 1 ? (
        <label className="grid gap-1 text-xs font-semibold">
          Delivery slot
          <select
            value={selectedSlot}
            onChange={(event) => setSlot(event.target.value)}
            className="min-h-11 min-w-0 rounded-lg border border-line bg-surface px-3 text-sm"
          >
            {eligibleSlots.map((slotId) => (
              <option key={slotId} value={slotId}>
                {formatDeliverySlot(slotId)}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="text-xs text-ink/65">Selected slot: {formatDeliverySlot(selectedSlot)}</p>
      )}
      <label className="grid max-w-32 gap-1 text-xs font-semibold">
        Quantity
        <input
          type="number"
          min="1"
          max="100"
          step="1"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          className="min-h-11 rounded-lg border border-line px-3 text-sm"
        />
      </label>
      <CartAddButton
        disabled={
          !selectedSlot ||
          !Number.isInteger(Number(quantity)) ||
          Number(quantity) < 1 ||
          Number(quantity) > 100
        }
        description={`${product.name}, ${variant?.name || 'configured variant'}, quantity ${quantity}, ${formatBusinessDate(deliveryDate) || deliveryDate}, ${formatDeliverySlot(selectedSlot)}.`}
        onAdd={(cart, idempotencyKey) =>
          addDaily({
            customerId: session.user?.id || session.user?._id,
            cart,
            idempotencyKey,
            productId: product.id,
            variantId: variant.id,
            slot: selectedSlot,
            quantity: Number(quantity),
            commercialRevision,
          }).unwrap()
        }
      />
    </div>
  );
}
