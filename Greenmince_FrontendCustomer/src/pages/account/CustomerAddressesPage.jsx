import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { skipToken } from '@reduxjs/toolkit/query';
import { useSelector } from 'react-redux';
import ContentContainer from '../../components/common/ContentContainer.jsx';
import LoadingSkeleton from '../../components/common/LoadingSkeleton.jsx';
import QueryErrorState from '../../components/common/QueryErrorState.jsx';
import {
  useCreateCustomerAddressMutation,
  useLazyEstimateCustomerAddressDeliveryQuery,
  useGetCustomerAddressQuery,
  useGetCustomerAddressesQuery,
  useRemoveCustomerAddressMutation,
  useSetCustomerDefaultAddressMutation,
  useUpdateCustomerAddressMutation,
} from '../../redux/api/addressesApi.js';

const emptyAddress = {
  type: 'home',
  recipientName: '',
  recipientMobile: '',
  houseBuilding: '',
  street: '',
  area: '',
  landmark: '',
  city: '',
  pinCode: '',
  state: '',
  latitude: '',
  longitude: '',
  deliveryInstructions: '',
};

const states = [
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chhattisgarh',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
  'Andaman and Nicobar Islands',
  'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu',
  'Delhi',
  'Jammu and Kashmir',
  'Ladakh',
  'Lakshadweep',
  'Puducherry',
];

const estimateReasons = {
  DELIVERY_NOT_CONFIGURED: 'Delivery service is not configured yet.',
  DELIVERY_CONFIGURATION_INVALID: 'Delivery configuration is unavailable.',
  DELIVERY_DISABLED: 'Delivery is currently paused.',
  PIN_CODE_NOT_SUPPORTED: 'This PIN code is not currently in the delivery area.',
  DELIVERY_ADDRESS_INVALID: 'This address needs complete delivery details.',
  DISTANCE_PROVIDER_UNAVAILABLE: 'Road distance could not be verified right now.',
  DELIVERY_ROUTE_NOT_FOUND: 'A delivery route could not be verified for this address.',
  DELIVERY_DISTANCE_EXCEEDED: 'This address is beyond the configured delivery distance.',
  DELIVERY_EVALUATION_STALE: 'Address or delivery settings changed. Please check again.',
  DISTANCE_PROVIDER_INVALID_RESULT: 'Road distance verification is unavailable.',
};

function addressLabel(address) {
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

function requestMessage(error, fallback) {
  if (error?.code === 'ADDRESS_BOOK_CONFLICT')
    return 'Your saved addresses changed elsewhere. The latest list is loading; review it before saving again.';
  if (error?.code === 'ADDRESS_LIMIT_REACHED')
    return 'You already have five saved addresses. Remove one before adding another.';
  return error?.message || fallback;
}

function Field({ name, label, value, onChange, required = false, ...props }) {
  const id = `address-${name}`;
  return (
    <label htmlFor={id} className="grid gap-1 text-sm font-semibold text-ink">
      {label}
      {required ? ' (required)' : ' (optional)'}
      <input
        id={id}
        name={name}
        value={value}
        onChange={onChange}
        required={required}
        className="min-h-11 w-full rounded-lg border border-line bg-surface px-3 py-2 font-normal"
        {...props}
      />
    </label>
  );
}

function AddressForm({ initial, busy, saveBlocked, onCancel, onSubmit, isEditing }) {
  const [values, setValues] = useState(() => ({
    ...emptyAddress,
    ...Object.fromEntries(Object.keys(emptyAddress).map((key) => [key, initial?.[key] ?? ''])),
  }));
  const [makeDefault, setMakeDefault] = useState(Boolean(initial?.isDefault));
  const [error, setError] = useState('');
  const change = (event) => {
    setValues((current) => ({ ...current, [event.target.name]: event.target.value }));
    setError('');
  };
  const submit = async (event) => {
    event.preventDefault();
    if (!/^[1-9]\d{5}$/u.test(values.pinCode)) {
      setError('Enter a six-digit Indian PIN code.');
      return;
    }
    const compactMobile = values.recipientMobile.trim().replace(/[\s()-]/gu, '');
    const nationalMobile = compactMobile.startsWith('+91')
      ? compactMobile.slice(3)
      : compactMobile.startsWith('0091')
        ? compactMobile.slice(4)
        : compactMobile.startsWith('91') && compactMobile.length === 12
          ? compactMobile.slice(2)
          : compactMobile.startsWith('0') && compactMobile.length === 11
            ? compactMobile.slice(1)
            : compactMobile;
    if (!/^[6-9]\d{9}$/u.test(nationalMobile)) {
      setError('Enter a valid Indian mobile number.');
      return;
    }
    const latitude = Number(values.latitude);
    const longitude = Number(values.longitude);
    if (
      !values.latitude ||
      !values.longitude ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180
    ) {
      setError('Enter the customer-confirmed latitude and longitude within their valid ranges.');
      return;
    }
    await onSubmit(
      {
        ...values,
        latitude,
        longitude,
        ...(makeDefault && !isEditing ? { makeDefault: true } : {}),
      },
      setError,
    );
  };
  return (
    <section
      className="rounded-2xl border border-line bg-surface p-4 sm:p-6"
      aria-labelledby="address-form-title"
    >
      <h2 id="address-form-title" className="font-display text-2xl text-ink">
        {isEditing ? 'Edit saved address' : 'Add a delivery address'}
      </h2>
      <p className="mt-2 text-sm text-ink/65">
        Delivery needs coordinates you have independently confirmed for this address. Do not guess
        or use a PIN-code or locality midpoint. Google Maps and automatic location lookup are not
        connected.
      </p>
      <form className="mt-5 grid gap-4 sm:grid-cols-2" onSubmit={submit}>
        <label className="grid gap-1 text-sm font-semibold">
          Address label (required)
          <select
            name="type"
            value={values.type}
            onChange={change}
            required
            className="min-h-11 rounded-lg border border-line bg-surface px-3"
          >
            <option value="home">Home</option>
            <option value="work">Work</option>
            <option value="other">Other</option>
          </select>
        </label>
        <Field
          name="recipientName"
          label="Recipient name"
          value={values.recipientName}
          onChange={change}
          required
          autoComplete="name"
          maxLength={100}
        />
        <Field
          name="recipientMobile"
          label="Contact number"
          value={values.recipientMobile}
          onChange={change}
          required
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          maxLength={16}
        />
        <Field
          name="houseBuilding"
          label="House or building"
          value={values.houseBuilding}
          onChange={change}
          required
          autoComplete="address-line1"
          maxLength={150}
        />
        <Field
          name="street"
          label="Street"
          value={values.street}
          onChange={change}
          autoComplete="address-line2"
          maxLength={150}
        />
        <Field
          name="area"
          label="Locality or area"
          value={values.area}
          onChange={change}
          required
          maxLength={100}
        />
        <Field
          name="landmark"
          label="Landmark"
          value={values.landmark}
          onChange={change}
          maxLength={150}
        />
        <Field
          name="city"
          label="City or town"
          value={values.city}
          onChange={change}
          required
          autoComplete="address-level2"
          maxLength={100}
        />
        <Field
          name="pinCode"
          label="PIN code"
          value={values.pinCode}
          onChange={change}
          required
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={6}
        />
        <label className="grid gap-1 text-sm font-semibold">
          State (required)
          <select
            name="state"
            value={values.state}
            onChange={change}
            required
            autoComplete="address-level1"
            className="min-h-11 rounded-lg border border-line bg-surface px-3"
          >
            <option value="">Choose a state or union territory</option>
            {states.map((state) => (
              <option key={state}>{state}</option>
            ))}
          </select>
        </label>
        <Field
          name="latitude"
          label="Confirmed latitude"
          value={values.latitude}
          onChange={change}
          required
          type="number"
          step="any"
          inputMode="decimal"
          min="-90"
          max="90"
        />
        <Field
          name="longitude"
          label="Confirmed longitude"
          value={values.longitude}
          onChange={change}
          required
          type="number"
          step="any"
          inputMode="decimal"
          min="-180"
          max="180"
        />
        <Field
          name="deliveryInstructions"
          label="Delivery instructions"
          value={values.deliveryInstructions}
          onChange={change}
          maxLength={300}
          className="sm:col-span-2"
        />
        {!isEditing ? (
          <label className="flex min-h-11 items-center gap-2 text-sm sm:col-span-2">
            <input
              type="checkbox"
              checked={makeDefault}
              onChange={(event) => setMakeDefault(event.target.checked)}
            />
            Make this my default saved address
          </label>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-error sm:col-span-2">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <button
            type="submit"
            disabled={busy || saveBlocked}
            className="min-h-11 rounded-lg bg-forest px-5 font-semibold text-white disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Save address'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-11 rounded-lg border border-line px-5 font-semibold"
          >
            Cancel
          </button>
        </div>
      </form>
    </section>
  );
}

function AddressCard({
  address,
  busy,
  onEdit,
  onRemove,
  onDefault,
  onEstimate,
  estimate,
  estimating,
}) {
  return (
    <article className="min-w-0 rounded-2xl border border-line bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap gap-2">
            <span className="rounded-full bg-sage px-3 py-1 text-xs font-semibold capitalize">
              {address.type}
            </span>
            {address.isDefault ? (
              <span className="rounded-full bg-forest/10 px-3 py-1 text-xs font-semibold text-forest">
                Default address
              </span>
            ) : null}
          </div>
          <h3 className="mt-3 break-words font-semibold text-ink">{address.recipientName}</h3>
          <p className="mt-1 text-sm text-ink/65">{address.recipientMobile}</p>
          <p className="mt-3 break-words text-sm leading-6 text-ink/80">{addressLabel(address)}</p>
          {address.deliveryInstructions ? (
            <p className="mt-2 break-words text-xs text-ink/60">
              Instructions: {address.deliveryInstructions}
            </p>
          ) : null}
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
        <button
          type="button"
          disabled={busy}
          onClick={onEdit}
          className="min-h-11 rounded-lg border border-line px-3 text-sm font-semibold"
        >
          Edit
        </button>
        {!address.isDefault ? (
          <button
            type="button"
            disabled={busy}
            onClick={onDefault}
            className="min-h-11 rounded-lg border border-line px-3 text-sm font-semibold"
          >
            Set as default
          </button>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={onRemove}
          className="min-h-11 rounded-lg border border-line px-3 text-sm font-semibold text-error"
        >
          Remove
        </button>
        <button
          type="button"
          disabled={busy || estimating}
          onClick={onEstimate}
          className="min-h-11 rounded-lg border border-forest px-3 text-sm font-semibold text-forest"
        >
          {estimating ? 'Checking…' : 'Check delivery'}
        </button>
      </div>
      {estimate ? (
        <p role="status" className="mt-3 rounded-lg bg-sage/50 p-3 text-sm">
          {estimate.status === 'serviceable'
            ? `Preliminary address estimate: ${estimate.distanceMeters} m by verified road; ${estimate.feePaise === 0 ? '₹0 per physical delivery group' : `₹${(estimate.feePaise / 100).toFixed(2)} per physical delivery group`}. Cart charges may differ.`
            : estimateReasons[estimate.reasonCode] ||
              'Address delivery estimate is not currently available.'}
        </p>
      ) : null}
    </article>
  );
}

function RemoveAddressDialog({ address, busy, onCancel, onConfirm }) {
  const cancelRef = useRef(null);
  const removeRef = useRef(null);
  useEffect(() => {
    removeRef.current?.focus();
  }, []);
  return (
    <div
      className="fixed inset-0 z-[70] grid place-items-center bg-ink/45 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="remove-address-title"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) onCancel();
        if (event.key === 'Tab' && event.shiftKey && document.activeElement === removeRef.current) {
          event.preventDefault();
          cancelRef.current?.focus();
        } else if (
          event.key === 'Tab' &&
          !event.shiftKey &&
          document.activeElement === cancelRef.current
        ) {
          event.preventDefault();
          removeRef.current?.focus();
        }
      }}
    >
      <section className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-xl">
        <h2 id="remove-address-title" className="font-display text-xl">
          Remove this address?
        </h2>
        <p className="mt-3 break-words text-sm text-ink/70">{addressLabel(address)}</p>
        <p className="mt-2 text-sm text-ink/65">
          A selected cart address may become unavailable. Historical purchases remain unchanged.
        </p>
        <div className="mt-5 flex gap-2">
          <button
            ref={removeRef}
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="min-h-11 rounded-lg bg-error px-4 font-semibold text-white"
          >
            Remove address
          </button>
          <button
            ref={cancelRef}
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-11 rounded-lg border border-line px-4 font-semibold"
          >
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}

function AddressesForCustomer({ customerId }) {
  const location = useLocation();
  const navigate = useNavigate();
  const query = useGetCustomerAddressesQuery(
    { customerId },
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const [addressId, setAddressId] = useState(null);
  const detail = useGetCustomerAddressQuery(addressId ? { customerId, addressId } : skipToken);
  const [createAddress, createState] = useCreateCustomerAddressMutation();
  const [updateAddress, updateState] = useUpdateCustomerAddressMutation();
  const [removeAddress, removeState] = useRemoveCustomerAddressMutation();
  const [setDefault, defaultState] = useSetCustomerDefaultAddressMutation();
  const [estimateAddress, estimateState] = useLazyEstimateCustomerAddressDeliveryQuery();
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const removalTrigger = useRef(null);
  const [message, setMessage] = useState(null);
  const [uncertainSave, setUncertainSave] = useState(false);
  const [estimates, setEstimates] = useState({});
  const busy =
    createState.isLoading ||
    updateState.isLoading ||
    removeState.isLoading ||
    defaultState.isLoading ||
    estimateState.isLoading;
  const book = query.currentData;
  const addresses = book?.addresses || [];
  const maximum = book?.maximumAddresses ?? 5;

  useEffect(() => {
    if (addressId && detail.currentData) {
      setEditing(detail.currentData);
      setAddressId(null);
    }
  }, [addressId, detail.currentData]);

  async function save(values, setFormError) {
    if (!book || uncertainSave) return;
    setMessage(null);
    try {
      if (editing?.addressId)
        await updateAddress({
          customerId,
          addressId: editing.addressId,
          version: editing.version ?? book.version,
          ...values,
        }).unwrap();
      else await createAddress({ customerId, version: book.version, ...values }).unwrap();
      setEditing(null);
      setMessage({ tone: 'success', text: 'The server confirmed the address was saved.' });
      if (!editing?.addressId && new URLSearchParams(location.search).get('returnTo') === 'cart')
        navigate('/cart', { replace: true });
    } catch (error) {
      if (['FETCH_ERROR', 'NETWORK_ERROR', 'TIMEOUT_ERROR'].includes(error?.status)) {
        setUncertainSave(true);
        setFormError(
          'The save outcome is uncertain. Your address list is refreshing. Review it before deciding whether to try a new save; matching address text cannot confirm which request created an address.',
        );
        await query.refetch();
        return;
      }
      const text = requestMessage(
        error,
        'The address could not be saved. Your entries are still here.',
      );
      setFormError(text);
    }
  }

  async function confirmRemove() {
    if (!removing || !book) return;
    try {
      await removeAddress({
        customerId,
        addressId: removing.addressId,
        version: book.version,
      }).unwrap();
      setRemoving(null);
      setMessage({
        tone: 'success',
        text: 'The saved address was removed. Historical purchase records are not changed.',
      });
    } catch (error) {
      if (['FETCH_ERROR', 'NETWORK_ERROR', 'TIMEOUT_ERROR'].includes(error?.status)) {
        setMessage({
          tone: 'warning',
          text: 'The removal outcome is uncertain. Checking the current address book before you decide what to do next.',
        });
        const refreshed = await query.refetch();
        const stillSaved = refreshed.data?.addresses?.some(
          (item) => item.addressId === removing.addressId,
        );
        if (!stillSaved) {
          setRemoving(null);
          setMessage({
            tone: 'success',
            text: 'The address is no longer in the server address book. Historical purchase records remain unchanged.',
          });
        } else {
          setMessage({
            tone: 'warning',
            text: 'The address is still in the refreshed server list. Review it, then you may explicitly try removal again.',
          });
        }
        return;
      }
      setMessage({
        tone: 'error',
        text: requestMessage(error, 'The address could not be removed.'),
      });
    }
  }

  async function makeDefault(address) {
    try {
      await setDefault({
        customerId,
        addressId: address.addressId,
        version: book.version,
      }).unwrap();
      setMessage({
        tone: 'success',
        text: 'The default saved address was updated. Cart selection is unchanged.',
      });
    } catch (error) {
      if (['FETCH_ERROR', 'NETWORK_ERROR', 'TIMEOUT_ERROR'].includes(error?.status)) {
        const refreshed = await query.refetch();
        setMessage(
          refreshed.data?.defaultAddressId === address.addressId
            ? {
                tone: 'success',
                text: 'The refreshed server list confirms this is the default saved address. Cart selection remains separate.',
              }
            : {
                tone: 'warning',
                text: 'The default change outcome is uncertain. Review the refreshed server default before trying again.',
              },
        );
        return;
      }
      setMessage({
        tone: 'error',
        text: requestMessage(error, 'The default address could not be changed.'),
      });
    }
  }

  async function checkDelivery(address) {
    try {
      const result = await estimateAddress({ customerId, addressId: address.addressId }).unwrap();
      setEstimates((current) => ({ ...current, [address.addressId]: result }));
    } catch (error) {
      setEstimates((current) => ({
        ...current,
        [address.addressId]: {
          status: 'verification_unavailable',
          reasonCode: error?.code,
          addressBookVersion: book.version,
        },
      }));
    }
  }

  if (query.isLoading)
    return (
      <ContentContainer className="py-10">
        <LoadingSkeleton label="Loading saved addresses" count={2} />
      </ContentContainer>
    );
  if (query.isError)
    return (
      <ContentContainer className="py-10">
        <QueryErrorState
          title="Saved addresses could not load"
          error={query.error}
          onRetry={query.refetch}
        />
      </ContentContainer>
    );

  return (
    <ContentContainer className="py-8 sm:py-12">
      <header className="mb-6">
        <Link to="/account/private" className="text-sm font-semibold text-forest underline">
          Back to account
        </Link>
        <p className="mt-5 text-xs font-bold uppercase tracking-[0.16em] text-forest">
          Delivery details
        </p>
        <h1 className="mt-2 font-display text-4xl text-ink">Saved addresses</h1>
        <p className="mt-2 text-sm text-ink/65">
          {book?.addressCount ?? addresses.length} of {maximum} addresses saved. A default address
          is separate from your cart delivery selection.
        </p>
      </header>
      {message ? (
        <p
          role={message.tone === 'error' ? 'alert' : 'status'}
          className="mb-5 rounded-xl border border-line bg-surface p-4 text-sm"
        >
          {message.text}
        </p>
      ) : null}
      {addressId && detail.isFetching ? (
        <p role="status" className="mb-4 text-sm">
          Loading the current saved address…
        </p>
      ) : null}
      {addressId && detail.isError ? (
        <p role="alert" className="mb-4 text-sm text-error">
          The current address details could not load.{' '}
          <button type="button" onClick={detail.refetch} className="font-semibold underline">
            Try again
          </button>
        </p>
      ) : null}
      {editing ? (
        <AddressForm
          key={editing.addressId || 'new'}
          initial={editing}
          busy={busy}
          saveBlocked={uncertainSave}
          isEditing={Boolean(editing.addressId)}
          onCancel={() => setEditing(null)}
          onSubmit={save}
        />
      ) : null}
      {uncertainSave ? (
        <div className="mt-3 rounded-xl border border-line p-4">
          <p className="text-sm">Check the refreshed list before starting a new address request.</p>
          <button
            type="button"
            disabled={query.isFetching}
            onClick={async () => {
              await query.refetch();
              setUncertainSave(false);
              setMessage({
                tone: 'status',
                text: 'The address list refreshed. Review it before starting any new save.',
              });
            }}
            className="mt-2 min-h-11 font-semibold text-forest underline"
          >
            {query.isFetching ? 'Refreshing…' : 'Refresh address list before retrying'}
          </button>
        </div>
      ) : null}
      {!editing ? (
        <button
          type="button"
          disabled={addresses.length >= maximum || busy}
          onClick={() => {
            setMessage(null);
            setEditing({ ...emptyAddress });
          }}
          className="min-h-11 rounded-lg bg-forest px-5 font-semibold text-white disabled:opacity-50"
        >
          {addresses.length >= maximum ? 'Maximum of five addresses reached' : 'Add address'}
        </button>
      ) : null}
      {addresses.length ? (
        <section aria-label="Saved delivery addresses" className="mt-5 grid gap-4">
          {addresses.map((address) => (
            <AddressCard
              key={address.addressId}
              address={address}
              busy={busy}
              onEdit={() => setAddressId(address.addressId)}
              onRemove={(event) => {
                removalTrigger.current = event.currentTarget;
                setRemoving(address);
              }}
              onDefault={() => makeDefault(address)}
              onEstimate={() => checkDelivery(address)}
              estimate={
                estimates[address.addressId]?.addressBookVersion === book.version
                  ? estimates[address.addressId]
                  : null
              }
              estimating={
                estimateState.isLoading &&
                estimateState.originalArgs?.addressId === address.addressId
              }
            />
          ))}
        </section>
      ) : (
        <section className="mt-5 rounded-2xl border border-line bg-surface p-6">
          <h2 className="font-display text-xl text-ink">No saved addresses yet</h2>
          <p className="mt-2 text-sm text-ink/65">
            Add an address when you are ready to review delivery for your cart.
          </p>
        </section>
      )}
      {removing ? (
        <RemoveAddressDialog
          address={removing}
          busy={busy}
          onConfirm={confirmRemove}
          onCancel={() => {
            setRemoving(null);
            removalTrigger.current?.focus();
          }}
        />
      ) : null}
    </ContentContainer>
  );
}

export default function CustomerAddressesPage() {
  const session = useSelector((state) => state.session);
  const customerId = session.user?.id || session.user?._id;
  if (session.status === 'unknown')
    return (
      <ContentContainer className="py-10">
        <LoadingSkeleton label="Restoring your session" count={1} />
      </ContentContainer>
    );
  if (session.status !== 'authenticated' || !customerId)
    return (
      <Link to="/account/login" state={{ from: '/account/addresses' }}>
        Sign in to manage saved addresses
      </Link>
    );
  return <AddressesForCustomer key={customerId} customerId={customerId} />;
}
