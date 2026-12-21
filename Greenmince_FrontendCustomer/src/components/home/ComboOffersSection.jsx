import OfferCard from './OfferCard.jsx';
import OfferCollectionSection from './OfferCollectionSection.jsx';
import { useGetPublicComboOffersQuery } from '../../redux/api/combosApi.js';
import { formatPaiseAsInr } from '../../utils/currency.js';
import { formatBusinessDate } from '../../utils/businessDate.js';

export default function ComboOffersSection() {
  const { data, isLoading, isError, error, refetch } = useGetPublicComboOffersQuery(
    { page: 1, limit: 4 },
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const offers = Array.isArray(data?.items) ? data.items : [];

  return (
    <OfferCollectionSection
      id="combo-offers"
      eyebrow="Current combinations"
      title="Combo offers"
      description="Explore current combo prices and the delivery options available for each offer."
      items={offers}
      isLoading={isLoading}
      isError={isError}
      error={error}
      onRetry={refetch}
      emptyTitle="No combo offers are listed right now"
      emptyDescription="The customer-visible offer list is currently empty."
    >
      {offers.map((evaluation) => {
        const combo = evaluation.combo;
        if (!combo) return null;
        const slots = evaluation.eligibleSlots?.join(', ');
        return (
          <OfferCard
            key={combo.id}
            title={combo.name}
            description={combo.description}
            image={combo.image}
            price={formatPaiseAsInr(combo.pricePaise)}
            status={evaluation.eligible ? 'Eligible for returned date' : 'Not currently eligible'}
            tone={evaluation.eligible ? 'positive' : 'warning'}
            metadata={
              [
                formatBusinessDate(evaluation.deliveryDate) &&
                  `Delivery date: ${formatBusinessDate(evaluation.deliveryDate)}`,
                slots && `Eligible slots: ${slots}`,
              ]
                .filter(Boolean)
                .join(' · ') ||
              'Current date and slot eligibility are returned by the offer service.'
            }
          />
        );
      })}
    </OfferCollectionSection>
  );
}
