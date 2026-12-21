import ComboOfferCard from '../combos/ComboOfferCard.jsx';
import OfferCollectionSection from './OfferCollectionSection.jsx';
import { useGetPublicComboOffersQuery } from '../../redux/api/combosApi.js';

export default function ComboOffersSection() {
  const { data, isLoading, isError, error, refetch } = useGetPublicComboOffersQuery(
    { page: 1, limit: 4 },
    { refetchOnFocus: true, refetchOnReconnect: true },
  );
  const offers = Array.isArray(data?.items)
    ? data.items.filter((evaluation) => evaluation?.combo?.id)
    : [];

  return (
    <OfferCollectionSection
      id="combo-offers"
      eyebrow="Current combinations"
      title="Combo offers"
      description="Explore current combo prices, included selections and eligible delivery options."
      items={offers}
      isLoading={isLoading}
      isError={isError}
      error={error}
      onRetry={refetch}
      emptyTitle="No combo offers are listed right now"
      emptyDescription="Customer-visible combinations will appear here when published."
    >
      {offers.map((evaluation) => (
        <ComboOfferCard key={evaluation.combo.id} evaluation={evaluation} />
      ))}
    </OfferCollectionSection>
  );
}
