import OfferCard from './OfferCard.jsx';
import OfferCollectionSection from './OfferCollectionSection.jsx';
import { useGetPublicSpecialDaysQuery } from '../../redux/api/specialDaysApi.js';
import { formatBusinessDate } from '../../utils/businessDate.js';

export default function SpecialDaysSection() {
  const { data, isLoading, isError, error, refetch } = useGetPublicSpecialDaysQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const events = Array.isArray(data) ? data : [];

  return (
    <OfferCollectionSection
      id="special-days"
      eyebrow="Seasonal collection"
      title="Special Days"
      description="Explore seasonal collections and see which delivery options are currently available."
      items={events}
      isLoading={isLoading}
      isError={isError}
      error={error}
      onRetry={refetch}
      emptyTitle="No Special Days are listed right now"
      emptyDescription="Seasonal offerings appear here when they are published for customers."
    >
      {events.map((evaluation) => {
        const event = evaluation.event;
        if (!event) return null;
        return (
          <OfferCard
            key={event.id}
            title={event.name}
            description={event.description}
            image={event.banner}
            status={
              evaluation.orderable
                ? 'Orderable for returned date'
                : 'No eligible selection currently returned'
            }
            tone={evaluation.orderable ? 'positive' : 'warning'}
            metadata={
              event.eligibleDeliveryDate
                ? `Eligible delivery date: ${formatBusinessDate(event.eligibleDeliveryDate)}`
                : 'Any eligible delivery date is determined by the service.'
            }
          />
        );
      })}
    </OfferCollectionSection>
  );
}
