import ContentContainer from '../common/ContentContainer.jsx';
import EmptyState from '../common/EmptyState.jsx';
import QueryErrorState from '../common/QueryErrorState.jsx';
import SectionHeading from '../common/SectionHeading.jsx';
import { useGetPublicCategoriesQuery } from '../../redux/api/catalogApi.js';
import CategoryCard from './CategoryCard.jsx';

const CATEGORY_GRID_CLASS =
  'grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6';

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
      {isLoading ? (
        <div
          className={CATEGORY_GRID_CLASS}
          role="status"
          aria-label="Loading customer-visible categories"
          aria-busy="true"
        >
          {Array.from({ length: 6 }, (_, index) => (
            <div
              key={index}
              aria-hidden="true"
              className="min-w-0 animate-pulse motion-reduce:animate-none"
            >
              <div className="aspect-[4/3] rounded-[12px] bg-sage" />
              <div className="mt-3 h-4 w-2/3 rounded bg-sage" />
            </div>
          ))}
        </div>
      ) : null}
      {!isLoading && isError ? (
        <QueryErrorState title="Categories could not load" error={error} onRetry={refetch} />
      ) : null}
      {!isLoading && !isError && categories.length === 0 ? (
        <EmptyState title="No categories are available right now">
          Please check again later.
        </EmptyState>
      ) : null}
      {!isLoading && !isError && categories.length > 0 ? (
        <div className={CATEGORY_GRID_CLASS} aria-labelledby="category-heading">
          {categories.map((category) => (
            <CategoryCard key={category.id} category={category} onSelect={onSelectCategory} />
          ))}
        </div>
      ) : null}
    </ContentContainer>
  );
}
