import ComboOfferCard from '../combos/ComboOfferCard.jsx';
import OfferCollectionSection from './OfferCollectionSection.jsx';
import { useGetPublicComboOffersQuery } from '../../redux/api/combosApi.js';
import { Link } from 'react-router';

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
      <Link
        to="/combo-offers"
        className="mb-5 inline-flex min-h-11 items-center rounded-lg border border-forest px-4 font-semibold text-forest focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
      >
        Browse combo offers
      </Link>
      {offers.map((evaluation) => (
        <ComboOfferCard
          key={evaluation.combo.id}
          evaluation={evaluation}
          detailTo={`/combo-offers/${evaluation.combo.id}`}
        />
      ))}
    </OfferCollectionSection>
  );
}
