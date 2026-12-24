import { useState } from 'react';
import { Link } from 'react-router';
import {
  useAcknowledgeCustomerCartDeliveryMutation,
  useClearCustomerCartAddressMutation,
  useEstimateCustomerCartDeliveryMutation,
  useLazyGetCustomerCartReadinessQuery,
  useGetCustomerAddressesQuery,
  useSelectCustomerCartAddressMutation,
} from '../../redux/api/addressesApi.js';
import { createCartIdempotencyKey } from '../../redux/api/cartApi.js';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { formatDeliverySlot } from '../../utils/deliverySlots.js';

function addressText(address) {
  if (!address) return '';
  return [
    address.houseBuilding,
    address.street,
    address.area,
    address.landmark,
    address.city,
    address.state,
    address.pinCode,
  ]
    .filter(Boolean)
    .join(', ');
}

function operationError(error, fallback) {
  const messages = {
    ADDRESS_REQUIRED: 'Choose a saved address before estimating delivery.',
    CART_EMPTY: 'Add a cart selection before estimating delivery.',
    DELIVERY_EVALUATION_STALE:
      'The address or delivery settings changed. Review the cart and estimate again.',
    DELIVERY_CHARGE_REVIEW_STALE:
      'Delivery details changed. Estimate delivery again before acknowledging charges.',
    CART_VERSION_CONFLICT:
      'The cart changed elsewhere. Its current state has been refreshed; review before trying again.',
    RESOURCE_NOT_FOUND: 'That saved address is no longer available. Choose a current address.',
    IDEMPOTENCY_KEY_REUSED:
      'This request key was used for a different action. Refresh the cart before continuing.',
  };
  return messages[error?.code] || error?.message || fallback;
}

export default function CartDeliverySection({ customerId, cart }) {
  const addressesQuery = useGetCustomerAddressesQuery({ customerId });
  const [selectAddress, selectState] = useSelectCustomerCartAddressMutation();
  const [clearAddress, clearState] = useClearCustomerCartAddressMutation();
  const [estimateDelivery, estimateState] = useEstimateCustomerCartDeliveryMutation();
  const [acknowledge, acknowledgeState] = useAcknowledgeCustomerCartDeliveryMutation();
  const [refreshReadiness, readinessState] = useLazyGetCustomerCartReadinessQuery();
  const [pendingAddress, setPendingAddress] = useState('');
  const [feedback, setFeedback] = useState(null);
  const [uncertainAttempt, setUncertainAttempt] = useState(null);
  const busy =
    selectState.isLoading ||
    clearState.isLoading ||
    estimateState.isLoading ||
    acknowledgeState.isLoading ||
    readinessState.isFetching;
  const addressState = cart.address || {};
  const addresses = addressesQuery.currentData?.addresses || [];
  const selected = addressState.address;
  const explicit = addressState.selectionMode === 'explicit';
  const delivery = cart.delivery || {};
  const currentRevision = delivery.currentReviewRevision;

  async function run(action, success, attempt = { action, success }) {
    setFeedback(null);
    try {
      await attempt.action().unwrap();
      setUncertainAttempt(null);
      setFeedback({ tone: 'status', text: success });
    } catch (error) {
      if (['FETCH_ERROR', 'NETWORK_ERROR', 'TIMEOUT_ERROR'].includes(error?.status)) {
        setUncertainAttempt(attempt);
        setFeedback({
          tone: 'alert',
          text: 'The save outcome is uncertain. Refresh the cart to check the server state, or retry this exact request.',
        });
        return;
      }
      setUncertainAttempt(null);
      setFeedback({
        tone: 'alert',
        text: operationError(
          error,
          'The delivery update could not be completed. Check the current cart and try again.',
        ),
      });
    }
  }

  function select() {
    if (!pendingAddress) return;
    const idempotencyKey = createCartIdempotencyKey();
    run(
      () => selectAddress({ customerId, cart, addressId: pendingAddress, idempotencyKey }),
      'The server confirmed this delivery address for your cart. Estimate delivery charges next.',
    );
  }

  function clear() {
    const idempotencyKey = createCartIdempotencyKey();
    run(
      () => clearAddress({ customerId, cart, idempotencyKey }),
      'The cart address was cleared. Your saved addresses and cart selections remain.',
    );
    setPendingAddress('');
  }

  function estimate() {
    const idempotencyKey = createCartIdempotencyKey();
    run(
      () => estimateDelivery({ customerId, cart, idempotencyKey }),
      'The server returned the current delivery estimate.',
    );
  }

  function confirmFees() {
    if (!currentRevision) return;
    const idempotencyKey = createCartIdempotencyKey();
    run(
      () => acknowledge({ customerId, cart, revision: currentRevision, idempotencyKey }),
      'The server confirmed your delivery charge acknowledgement.',
    );
  }

  function checkReadiness() {
    run(
      () => refreshReadiness({ customerId, cart }),
      'Delivery readiness was refreshed from the server.',
    );
  }

  const statusText = {
    not_selected: 'Choose a saved address to review delivery.',
    address_unavailable:
      'The cart address is no longer in your saved address book. Choose another address.',
    verification_unavailable:
      'Delivery serviceability or charges could not be verified. The fee remains unknown.',
    verification_required:
      'Delivery charges have not been estimated for the current address and cart.',
    acknowledgment_required: 'Review and confirm the current server delivery charges.',
    acknowledged:
      'Current delivery charges are acknowledged. This does not reserve capacity or submit an order.',
  };

  return (
    <section
      aria-labelledby="cart-delivery-title"
      className="rounded-2xl border border-line bg-surface p-4 sm:p-5"
    >
      <h2 id="cart-delivery-title" className="font-display text-2xl text-ink">
        Delivery address and charges
      </h2>
      <p className="mt-2 text-sm text-ink/65">
        Your default saved address and this cart’s delivery address are separate. Opening the cart
        does not confirm a delivery address.
      </p>
      {addressesQuery.isLoading ? (
        <p role="status" className="mt-3 text-sm">
          Loading your saved addresses…
        </p>
      ) : null}
      {addressesQuery.isError ? (
        <div className="mt-3">
          <p role="alert" className="text-sm text-error">
            Saved addresses could not load.
          </p>
          <button
            type="button"
            onClick={addressesQuery.refetch}
            className="mt-2 min-h-11 underline"
          >
            Try again
          </button>
        </div>
      ) : null}
      {!addressesQuery.isLoading && !addressesQuery.isError && !addresses.length ? (
        <div className="mt-4 rounded-xl bg-sage/50 p-4">
          <p className="text-sm">You need a saved address before delivery can be reviewed.</p>
          <Link
            className="mt-2 inline-flex min-h-11 items-center font-semibold text-forest underline"
            to="/account/addresses?returnTo=cart"
          >
            Add delivery address
          </Link>
        </div>
      ) : null}
      {addresses.length ? (
        <div className="mt-4 grid gap-3">
          {addresses.map((address) => (
            <label
              key={address.addressId}
              className="flex cursor-pointer gap-3 rounded-xl border border-line p-3 focus-within:outline-2 focus-within:outline-forest"
            >
              <input
                type="radio"
                name="cart-delivery-address"
                value={address.addressId}
                checked={
                  pendingAddress === address.addressId ||
                  (!pendingAddress && explicit && addressState.addressId === address.addressId)
                }
                onChange={() => setPendingAddress(address.addressId)}
                className="mt-1 size-4 shrink-0"
              />
              <span className="min-w-0 text-sm">
                <span className="font-semibold capitalize">
                  {address.type} · {address.recipientName}
                </span>
                {address.isDefault ? (
                  <span className="ml-2 text-xs text-forest">Default saved address</span>
                ) : null}
                <span className="mt-1 block break-words text-ink/65">{addressText(address)}</span>
              </span>
            </label>
          ))}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || Boolean(uncertainAttempt) || !pendingAddress}
              onClick={select}
              className="min-h-11 rounded-lg bg-forest px-4 font-semibold text-white disabled:opacity-50"
            >
              Confirm address for this cart
            </button>
            <Link
              to="/account/addresses?returnTo=cart"
              className="inline-flex min-h-11 items-center rounded-lg border border-line px-4 font-semibold"
            >
              Manage addresses
            </Link>
            {selected || addressState.addressId ? (
              <button
                type="button"
                disabled={busy || Boolean(uncertainAttempt)}
                onClick={clear}
                className="min-h-11 rounded-lg border border-line px-4 font-semibold text-error disabled:opacity-50"
              >
                Clear cart address
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <p className="mt-4 text-sm" role={feedback?.tone || 'status'}>
        {feedback?.text ||
          statusText[delivery.status] ||
          'Delivery serviceability has not been confirmed.'}
      </p>
      {selected ? (
        <p className="mt-2 break-words text-sm text-ink/70">
          <span className="font-semibold">
            {explicit
              ? 'Cart delivery address'
              : 'Current default address (not explicitly confirmed for this cart)'}
          </span>
          : {addressText(selected)}
        </p>
      ) : null}
      {addressState.status === 'unavailable' ? (
        <p className="mt-2 text-sm text-error">
          The previously selected address is no longer available.
        </p>
      ) : null}
      {explicit && cart.lines?.length ? (
        <button
          type="button"
          disabled={busy || Boolean(uncertainAttempt)}
          onClick={estimate}
          className="mt-4 min-h-11 rounded-lg border border-forest px-4 font-semibold text-forest disabled:opacity-50"
        >
          {estimateState.isLoading
            ? 'Checking delivery…'
            : delivery.verification === 'stale'
              ? 'Refresh expired estimate'
              : 'Estimate delivery charges'}
        </button>
      ) : null}
      {delivery.groups?.length ? (
        <ul aria-label="Delivery groups" className="mt-4 grid gap-2">
          {delivery.groups.map((group) => (
            <li key={group.groupKey} className="rounded-lg border border-line p-3 text-sm">
              <p className="font-semibold">
                {formatBusinessDate(group.deliveryDate) || group.deliveryDate} ·{' '}
                {formatDeliverySlot(group.slot)}
              </p>
              <p className="mt-1">
                {group.status === 'verified'
                  ? `Delivery charge: ${formatPaiseAsInr(group.feePaise) ?? 'Not available'}`
                  : 'Delivery charge not verified'}
              </p>
              <p className="mt-1 text-xs text-ink/60">
                {group.lineTypes?.join(', ') || 'Cart selections'} · {group.lineIds?.length || 0}{' '}
                commercial line(s)
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {delivery.currentDeliveryChargesPaise !== null &&
      delivery.currentDeliveryChargesPaise !== undefined ? (
        <p className="mt-3 text-sm font-semibold">
          Current server delivery charges: {formatPaiseAsInr(delivery.currentDeliveryChargesPaise)}
        </p>
      ) : (
        <p className="mt-3 text-sm text-ink/65">
          Delivery fee not confirmed yet. Unknown charges are not zero.
        </p>
      )}
      {delivery.acknowledgedDeliveryChargesPaise !== null &&
      delivery.acknowledgedDeliveryChargesPaise !== undefined ? (
        <p className="mt-1 text-sm text-ink/65">
          Previously acknowledged: {formatPaiseAsInr(delivery.acknowledgedDeliveryChargesPaise)}
          {delivery.deliveryChargeDifferencePaise !== null &&
          delivery.deliveryChargeDifferencePaise !== 0
            ? ` · current fee ${delivery.deliveryChargeDifferencePaise > 0 ? 'increased' : 'decreased'} by ${formatPaiseAsInr(Math.abs(delivery.deliveryChargeDifferencePaise))}`
            : ''}
        </p>
      ) : null}
      {delivery.verificationExpiresAt ? (
        <p className="mt-1 text-xs text-ink/60">
          Estimate valid until{' '}
          {new Intl.DateTimeFormat('en-IN', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: 'Asia/Kolkata',
          }).format(new Date(delivery.verificationExpiresAt))}{' '}
          IST. The server decides whether it is still current.
        </p>
      ) : null}
      {delivery.chargeAcknowledgmentRequired && currentRevision ? (
        <button
          type="button"
          disabled={busy || Boolean(uncertainAttempt)}
          onClick={confirmFees}
          className="mt-3 min-h-11 rounded-lg bg-forest px-4 font-semibold text-white disabled:opacity-50"
        >
          Confirm these delivery charges
        </button>
      ) : null}
      <div className="mt-4 border-t border-line pt-3">
        <h3 className="text-sm font-semibold">Delivery readiness</h3>
        <p className="mt-1 text-sm text-ink/65">
          {(readinessState.currentData?.readiness ?? cart.readiness)?.state === 'advisory_ready'
            ? 'Current delivery and cart checks are advisory-ready; checkout is not enabled here.'
            : 'The server has remaining delivery or cart requirements.'}
        </p>
        {(readinessState.currentData?.readiness ?? cart.readiness)?.blockingIssues?.length ? (
          <ul className="mt-2 grid gap-1 text-sm text-ink/70">
            {(readinessState.currentData?.readiness ?? cart.readiness).blockingIssues.map(
              (issue) => (
                <li key={issue.code}>{issue.message}</li>
              ),
            )}
          </ul>
        ) : null}
        <button
          type="button"
          disabled={busy || Boolean(uncertainAttempt)}
          onClick={checkReadiness}
          className="mt-2 min-h-11 rounded-lg border border-line px-3 text-sm font-semibold disabled:opacity-50"
        >
          Refresh delivery readiness
        </button>
      </div>
      {uncertainAttempt ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => run(uncertainAttempt.action, uncertainAttempt.success, uncertainAttempt)}
          className="mt-3 min-h-11 rounded-lg border border-forest px-4 font-semibold text-forest disabled:opacity-50"
        >
          Retry same delivery request
        </button>
      ) : null}
      <p className="mt-4 text-xs leading-5 text-ink/60">
        Cart checks are advisory. Delivery verification does not reserve capacity, guarantee
        purchase acceptance, complete checkout or submit an order.
      </p>
    </section>
  );
}
