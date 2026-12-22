import ContentContainer from '../common/ContentContainer.jsx';
import EmptyState from '../common/EmptyState.jsx';
import LoadingSkeleton from '../common/LoadingSkeleton.jsx';
import QueryErrorState from '../common/QueryErrorState.jsx';
import SectionHeading from '../common/SectionHeading.jsx';
import MealOfferingCard from '../meals/MealOfferingCard.jsx';
import { formatBusinessDate } from '../../utils/businessDate.js';
import { useGetNextDayMealMenuQuery } from '../../redux/api/schedulingApi.js';
import { Link } from 'react-router';

const mealPeriodOrder = ['breakfast', 'lunch', 'dinner'];
const mealLabels = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };

export default function DailyMealsSection() {
  const { data, isLoading, isError, error, refetch } = useGetNextDayMealMenuQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const mealPeriods = data?.mealPeriods;
  const periods = mealPeriods
    ? mealPeriodOrder.filter((period) => Object.hasOwn(mealPeriods, period))
    : [];
  const publishedOfferings = periods.flatMap((period) => {
    const menu = mealPeriods[period];
    return (Array.isArray(menu.offerings) ? menu.offerings : []).map((offering) => ({
      period,
      menu,
      offering,
    }));
  });

  return (
    <ContentContainer id="daily-meals" className="bg-sage/55 py-9 sm:py-12 lg:py-14">
      <SectionHeading
        eyebrow="Current meal menu"
        title="Daily meals"
        description="Explore the published meals and delivery details for each meal period."
        id="daily-meals-heading"
      />
      <Link
        to="/meals"
        className="mb-5 inline-flex min-h-11 items-center rounded-lg border border-forest px-4 font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
      >
        Browse daily meals
      </Link>
      {isLoading ? <LoadingSkeleton label="Loading the meal menu" count={3} /> : null}
      {!isLoading && isError ? (
        <QueryErrorState title="The meal menu could not load" error={error} onRetry={refetch} />
      ) : null}
      {!isLoading && !isError && publishedOfferings.length === 0 ? (
        <EmptyState title="No daily meals are published right now">
          Check back when a customer-visible menu is available.
        </EmptyState>
      ) : null}
      {!isLoading && !isError && publishedOfferings.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {publishedOfferings.map(({ period, menu, offering }) => (
            <MealOfferingCard
              key={`${period}-${offering.product.id}-${offering.variant.id}`}
              period={mealLabels[period] || period}
              deliveryDate={menu.deliveryDate || data.deliveryDate}
              offering={offering}
            />
          ))}
        </div>
      ) : null}
      {!isLoading && !isError && periods.length > 0 ? (
        <ul className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-sm text-ink/70">
          {periods
            .filter((period) => !mealPeriods[period].visible || !mealPeriods[period].eligible)
            .map((period) => (
              <li key={period}>
                {mealLabels[period] || period}:{' '}
                {mealPeriods[period].message ||
                  mealPeriods[period].customerMessage ||
                  'Not currently eligible'}
              </li>
            ))}
        </ul>
      ) : null}
      {!isLoading && !isError && !data ? (
        <EmptyState title="Meal scheduling is unavailable">
          Ordering eligibility has not been confirmed by the schedule.
        </EmptyState>
      ) : null}
      <p className="mt-4 text-xs text-ink/55">
        {formatBusinessDate(data?.deliveryDate)
          ? `Menu date supplied by the schedule: ${formatBusinessDate(data.deliveryDate)}.`
          : 'Delivery date and eligibility are provided by the schedule.'}
      </p>
    </ContentContainer>
  );
}
