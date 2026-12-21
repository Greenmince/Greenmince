import OfferCard from './OfferCard.jsx';
import OfferCollectionSection from './OfferCollectionSection.jsx';
import { useGetPublicWeeklyPackagesQuery } from '../../redux/api/weeklyPackagesApi.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { formatBusinessDate } from '../../utils/businessDate.js';

export default function WeeklyPackagesSection() {
  const { data, isLoading, isError, error, refetch } = useGetPublicWeeklyPackagesQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const packages = Array.isArray(data) ? data : [];

  return (
    <OfferCollectionSection
      id="weekly-packages"
      eyebrow="Plan ahead"
      title="Weekly meal packages"
      description="View current package prices, dates and whether each package is available to order."
      items={packages}
      isLoading={isLoading}
      isError={isError}
      error={error}
      onRetry={refetch}
      emptyTitle="No weekly packages are listed right now"
      emptyDescription="Check back when a customer-visible package is available."
    >
      {packages.map((evaluation) => {
        const pkg = evaluation.package;
        if (!pkg) return null;
        const available = pkg.available && pkg.status === 'active';
        return (
          <OfferCard
            key={pkg.id}
            title={pkg.name}
            description={pkg.description}
            image={pkg.image}
            price={formatPaiseAsInr(evaluation.pricePaise)}
            status={
              !available
                ? 'Unavailable'
                : evaluation.packageEligible
                  ? 'Eligible for this window'
                  : 'Not eligible for current window'
            }
            tone={!available ? 'unavailable' : evaluation.packageEligible ? 'positive' : 'warning'}
            metadata={
              evaluation.deliveryDates?.length
                ? `Delivery dates from the schedule: ${formatBusinessDate(evaluation.deliveryDates[0])} to ${formatBusinessDate(evaluation.deliveryDates.at(-1))}`
                : evaluation.reasons?.[0] || 'Delivery dates are supplied by the package service.'
            }
          />
        );
      })}
    </OfferCollectionSection>
  );
}
