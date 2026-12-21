import ContentContainer from '../common/ContentContainer.jsx';
import EmptyState from '../common/EmptyState.jsx';
import LoadingSkeleton from '../common/LoadingSkeleton.jsx';
import QueryErrorState from '../common/QueryErrorState.jsx';
import SectionHeading from '../common/SectionHeading.jsx';

export default function OfferCollectionSection({
  id,
  title,
  eyebrow,
  description,
  items,
  isLoading,
  isError,
  error,
  onRetry,
  emptyTitle,
  emptyDescription,
  children,
}) {
  const entries = Array.isArray(items) ? items : [];

  return (
    <ContentContainer id={id} className="py-9 sm:py-12 lg:py-14">
      <SectionHeading eyebrow={eyebrow} title={title} description={description} />
      {isLoading ? <LoadingSkeleton label={`Loading ${title.toLowerCase()}`} count={3} /> : null}
      {!isLoading && isError ? (
        <QueryErrorState title={`${title} could not load`} error={error} onRetry={onRetry} />
      ) : null}
      {!isLoading && !isError && entries.length === 0 ? (
        <EmptyState title={emptyTitle}>{emptyDescription}</EmptyState>
      ) : null}
      {!isLoading && !isError && entries.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 lg:gap-5">
          {children}
        </div>
      ) : null}
    </ContentContainer>
  );
}
