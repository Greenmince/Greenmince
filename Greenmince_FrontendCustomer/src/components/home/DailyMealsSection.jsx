import ContentContainer from '../common/ContentContainer.jsx';
import LoadingSkeleton from '../common/LoadingSkeleton.jsx';
import QueryErrorState from '../common/QueryErrorState.jsx';
import SectionHeading from '../common/SectionHeading.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { useGetNextDayMealMenuQuery } from '../../redux/api/schedulingApi.js';

const periods = ['breakfast', 'lunch', 'dinner'];

export default function DailyMealsSection() {
  const { data, isLoading, isError, error, refetch } = useGetNextDayMealMenuQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });

  return (
    <ContentContainer id="daily-meals" className="bg-sage/55 py-9 sm:py-12 lg:py-14">
      <SectionHeading
        eyebrow="Current meal menu"
        title="Daily meals"
        description="See the meals and delivery dates currently available for each meal period."
        id="daily-meals-heading"
      />
      {isLoading ? <LoadingSkeleton label="Loading the next-day meal menu" count={3} /> : null}
      {!isLoading && isError ? (
        <QueryErrorState title="The meal menu could not load" error={error} onRetry={refetch} />
      ) : null}
      {!isLoading && !isError && data ? (
        <div className="grid gap-4 md:grid-cols-3">
          {periods.map((period) => {
            const menu = data.mealPeriods?.[period];
            const offerings = Array.isArray(menu?.offerings) ? menu.offerings : [];
            return (
              <article
                key={period}
                className="rounded-[14px] border border-line bg-surface p-5 shadow-sm sm:p-6"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <h3 className="font-display text-2xl capitalize text-forest">{period}</h3>
                  <StatusIndicator
                    tone={menu?.eligible ? 'positive' : menu?.visible ? 'warning' : 'neutral'}
                  >
                    {menu?.eligible
                      ? 'Eligible'
                      : menu?.visible
                        ? 'Not eligible now'
                        : 'No visible menu'}
                  </StatusIndicator>
                </div>
                <p className="mt-3 text-xs font-semibold uppercase tracking-wide text-ink/55">
                  Delivery date:{' '}
                  {formatBusinessDate(menu?.deliveryDate || data.deliveryDate) ||
                    'Provided by schedule'}
                </p>
                {menu?.message ? (
                  <p className="mt-3 text-sm leading-6 text-ink/75">{menu.message}</p>
                ) : null}
                {offerings.length > 0 ? (
                  <ul className="mt-5 divide-y divide-line">
                    {offerings.slice(0, 3).map((offering) => (
                      <li
                        key={`${offering.product.id}-${offering.variant.id}`}
                        className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
                      >
                        <div>
                          <p className="text-sm font-semibold text-ink">{offering.product.name}</p>
                          <p className="mt-1 text-xs text-ink/65">{offering.variant.name}</p>
                          {formatPaiseAsInr(offering.variant.pricePaise) ? (
                            <p className="mt-1 text-xs font-semibold text-forest">
                              {formatPaiseAsInr(offering.variant.pricePaise)}
                            </p>
                          ) : null}
                        </div>
                        <span className="text-xs font-semibold text-forest">
                          {offering.availability.eligible
                            ? 'Eligible'
                            : offering.availability.message || 'Unavailable'}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : !menu?.message ? (
                  <p className="mt-4 text-sm text-ink/65">
                    No customer-visible meal offering was returned for this period.
                  </p>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : null}
    </ContentContainer>
  );
}
