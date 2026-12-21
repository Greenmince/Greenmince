import ContentContainer from '../common/ContentContainer.jsx';
import EmptyState from '../common/EmptyState.jsx';
import LoadingSkeleton from '../common/LoadingSkeleton.jsx';
import QueryErrorState from '../common/QueryErrorState.jsx';
import SectionHeading from '../common/SectionHeading.jsx';
import { useGetPublicCategoriesQuery } from '../../redux/api/catalogApi.js';
import CategoryCard from './CategoryCard.jsx';

export default function CategorySection({ onSelectCategory }) {
  const { data, isLoading, isError, error, refetch } = useGetPublicCategoriesQuery(undefined, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const categories = Array.isArray(data) ? data : [];

  return (
    <ContentContainer id="shop-categories" className="py-9 sm:py-12 lg:py-14">
      <SectionHeading
        eyebrow="Explore the catalogue"
        title="Shop by category"
        description="Browse the categories currently available from Greenmince."
        id="category-heading"
      />
      {isLoading ? <LoadingSkeleton label="Loading customer-visible categories" count={4} /> : null}
      {!isLoading && isError ? (
        <QueryErrorState title="Categories could not load" error={error} onRetry={refetch} />
      ) : null}
      {!isLoading && !isError && categories.length === 0 ? (
        <EmptyState title="No categories are available right now">
          Please check again later.
        </EmptyState>
      ) : null}
      {!isLoading && !isError && categories.length > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-6">
          {categories.map((category) => (
            <CategoryCard key={category.id} category={category} onSelect={onSelectCategory} />
          ))}
        </div>
      ) : null}
    </ContentContainer>
  );
}
