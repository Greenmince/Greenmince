import ContentContainer from '../common/ContentContainer.jsx';
import EmptyState from '../common/EmptyState.jsx';
import LoadingSkeleton from '../common/LoadingSkeleton.jsx';
import QueryErrorState from '../common/QueryErrorState.jsx';
import SectionHeading from '../common/SectionHeading.jsx';
import WeeklyPackageCard from '../weeklyPackages/WeeklyPackageCard.jsx';
import { useGetPublicWeeklyPackagesQuery } from '../../redux/api/weeklyPackagesApi.js';
import { Link } from 'react-router';

export default function WeeklyPackagesSection() {
  const { data, isLoading, isError, error, refetch } = useGetPublicWeeklyPackagesQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const packages = Array.isArray(data) ? data.filter((item) => item?.package?.id) : [];

  return (
    <ContentContainer id="weekly-packages" className="py-9 sm:py-12 lg:py-14">
      <SectionHeading
        eyebrow="Plan ahead"
        title="Weekly meal packages"
        description="Review published package pricing, configured meal dates and current booking eligibility."
      />
      <Link
        to="/weekly-packages"
        className="mb-5 inline-flex min-h-11 items-center rounded-lg border border-forest px-4 font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
      >
        Browse weekly packages
      </Link>
      {isLoading ? <LoadingSkeleton label="Loading weekly packages" count={3} /> : null}
      {!isLoading && isError ? (
        <QueryErrorState title="Weekly packages could not load" error={error} onRetry={refetch} />
      ) : null}
      {!isLoading && !isError && packages.length === 0 ? (
        <EmptyState title="No weekly packages are listed right now">
          Check back when a customer-visible package is available.
        </EmptyState>
      ) : null}
      {!isLoading && !isError && packages.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {packages.map((evaluation) => (
            <WeeklyPackageCard
              key={evaluation.package.id}
              evaluation={evaluation}
              detailTo={`/weekly-packages/${evaluation.package.id}`}
            />
          ))}
        </div>
      ) : null}
    </ContentContainer>
  );
}
