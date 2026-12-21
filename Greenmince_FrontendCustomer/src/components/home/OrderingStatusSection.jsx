import { Clock3, RefreshCw } from 'lucide-react';
import ContentContainer from '../common/ContentContainer.jsx';
import QueryErrorState from '../common/QueryErrorState.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';
import { useGetHomepageOrderingStatusQuery } from '../../redux/api/schedulingApi.js';

function statusLabel(status) {
  const ordering = status?.effectiveOrdering;
  if (status?.newOrderAcceptance === 'suspended') return 'New orders are currently paused';
  if (status?.newOrderAcceptance === 'unresolved') return 'Order status is being checked';
  if (ordering?.state === 'open' && status?.warnings?.orderingClosingSoon)
    return 'Ordering is closing soon';
  if (ordering?.state === 'open') return 'Ordering is open for eligible selections';
  if (ordering?.state === 'not_open') return 'Ordering has not opened yet';
  if (ordering?.state === 'closed') return 'Ordering is currently closed';
  if (ordering?.state === 'kitchen_closed') return 'The kitchen is not accepting orders now';
  if (ordering?.state === 'new_orders_suspended') return 'New orders are currently paused';
  if (ordering?.state === 'delivery_date_closed') return 'No delivery date is currently available';
  if (ordering?.state === 'delivery_slots_closed')
    return 'No delivery slots are currently available';
  if (ordering?.state === 'unresolved') return 'Order eligibility is being checked';
  return 'Current ordering status is unavailable';
}

export default function OrderingStatusSection() {
  const { data, isLoading, isError, error, refetch, isFetching } =
    useGetHomepageOrderingStatusQuery(undefined, {
      pollingInterval: 60_000,
      refetchOnFocus: true,
      refetchOnReconnect: true,
    });

  return (
    <ContentContainer className="py-5 sm:py-7">
      {isLoading ? (
        <div
          className="h-24 animate-pulse rounded-2xl bg-sage"
          role="status"
          aria-label="Loading current ordering status"
        />
      ) : null}
      {!isLoading && isError ? (
        <QueryErrorState title="Ordering status is unavailable" error={error} onRetry={refetch} />
      ) : null}
      {!isLoading && !isError && data ? (
        <div
          aria-live="polite"
          className="flex flex-col gap-4 rounded-2xl border border-line bg-surface px-5 py-5 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:px-7"
        >
          <div className="flex flex-wrap items-center gap-3">
            <StatusIndicator tone={data.effectiveOrdering?.orderableNow ? 'positive' : 'warning'}>
              {statusLabel(data)}
            </StatusIndicator>
            {data.effectiveOrdering?.message ? (
              <p className="max-w-2xl text-sm leading-6 text-ink/75">
                {data.effectiveOrdering.message}
              </p>
            ) : null}
            <p className="flex items-center gap-1.5 text-xs text-ink/60">
              <Clock3 aria-hidden="true" className="size-3.5" />
              {data.targetDeliveryDate
                ? `Target delivery date: ${data.targetDeliveryDate}`
                : 'Dates are confirmed by the schedule'}
            </p>
          </div>
          <button
            type="button"
            onClick={refetch}
            disabled={isFetching}
            className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 self-start rounded-[7px] border border-line px-4 text-sm font-semibold text-forest hover:bg-sage/60 disabled:opacity-60 sm:self-center"
          >
            <RefreshCw
              aria-hidden="true"
              className={`size-4 ${isFetching ? 'animate-spin' : ''}`}
            />
            Refresh status
          </button>
        </div>
      ) : null}
    </ContentContainer>
  );
}
