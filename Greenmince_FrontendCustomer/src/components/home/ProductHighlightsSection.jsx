import { useState } from 'react';
import Button from '../common/Button.jsx';
import ContentContainer from '../common/ContentContainer.jsx';
import EmptyState from '../common/EmptyState.jsx';
import LoadingSkeleton from '../common/LoadingSkeleton.jsx';
import QueryErrorState from '../common/QueryErrorState.jsx';
import SectionHeading from '../common/SectionHeading.jsx';
import TextField from '../common/TextField.jsx';
import ProductGrid from '../product/ProductGrid.jsx';
import { useGetPublicProductsQuery } from '../../redux/api/catalogApi.js';

export default function ProductHighlightsSection({ categorySlug, onClearCategory }) {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const args = { page: 1, limit: 8, sort: 'displayOrder', direction: 'asc' };
  if (categorySlug) args.category = categorySlug;
  if (search) args.search = search;

  const { data, isLoading, isError, error, refetch } = useGetPublicProductsQuery(args, {
    refetchOnFocus: true,
    refetchOnReconnect: true,
  });
  const products = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];

  function submitSearch(event) {
    event.preventDefault();
    setSearch(searchInput.trim());
  }

  return (
    <ContentContainer id="product-highlights" className="py-9 sm:py-12 lg:py-14">
      <SectionHeading
        eyebrow="From the customer catalogue"
        title={categorySlug ? 'Available in this category' : 'A few things to explore'}
        description="Explore current catalogue prices and availability. Final delivery options are confirmed before an order is placed."
        id="product-heading"
      />
      <form
        id="product-search"
        role="search"
        onSubmit={submitSearch}
        className="mb-6 flex flex-col gap-3 rounded-2xl border border-line bg-surface p-4 sm:flex-row sm:items-end"
      >
        <TextField
          id="catalog-search"
          label="Search products"
          labelClassName="mb-2 block text-sm font-semibold text-ink"
          type="search"
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search the current catalogue"
          className="flex-1"
          autoComplete="off"
        />
        <div className="flex flex-wrap gap-2">
          <Button type="submit">Search</Button>
          {categorySlug ? (
            <Button type="button" variant="secondary" onClick={onClearCategory}>
              Clear category
            </Button>
          ) : null}
        </div>
      </form>
      {categorySlug ? (
        <p className="mb-4 text-sm text-ink/70">
          Showing catalogue results in the selected category.
        </p>
      ) : null}
      {isLoading ? <LoadingSkeleton label="Loading catalogue products" count={4} /> : null}
      {!isLoading && isError ? (
        <QueryErrorState title="Products could not load" error={error} onRetry={refetch} />
      ) : null}
      {!isLoading && !isError && products.length === 0 ? (
        <EmptyState title="No products match this view">
          Try another search or clear the selected category.
        </EmptyState>
      ) : null}
      {!isLoading && !isError && products.length > 0 ? <ProductGrid products={products} /> : null}
    </ContentContainer>
  );
}
