import SpecialDayCard from '../specialDays/SpecialDayCard.jsx';
import OfferCollectionSection from './OfferCollectionSection.jsx';
import { useGetPublicSpecialDaysQuery } from '../../redux/api/specialDaysApi.js';
import { Link } from 'react-router';

export default function SpecialDaysSection() {
  const { data, isLoading, isError, error, refetch } = useGetPublicSpecialDaysQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const events = Array.isArray(data) ? data.filter((evaluation) => evaluation?.event?.id) : [];

  return (
    <OfferCollectionSection
      id="special-days"
      eyebrow="Seasonal collection"
      title="Special Days"
      description="Explore published occasions and the delivery dates currently configured for them."
      items={events}
      isLoading={isLoading}
      isError={isError}
      error={error}
      onRetry={refetch}
      emptyTitle="No Special Days are listed right now"
      emptyDescription="Published seasonal offerings will appear here when available."
    >
      <Link
        to="/special-days"
        className="mb-5 inline-flex min-h-11 items-center rounded-lg border border-forest px-4 font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
      >
        Browse Special Days
      </Link>
      {events.map((evaluation) => (
        <SpecialDayCard
          key={evaluation.event.id}
          evaluation={evaluation}
          detailTo={`/special-days/${evaluation.event.id}`}
        />
      ))}
    </OfferCollectionSection>
  );
}
