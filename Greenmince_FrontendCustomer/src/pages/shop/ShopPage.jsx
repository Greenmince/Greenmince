import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { X } from 'lucide-react';
import ContentContainer from '../../components/common/ContentContainer.jsx';
import EmptyState from '../../components/common/EmptyState.jsx';
import LoadingSkeleton from '../../components/common/LoadingSkeleton.jsx';
import QueryErrorState from '../../components/common/QueryErrorState.jsx';
import ProductGrid from '../../components/product/ProductGrid.jsx';
import {
  useGetPublicCategoriesQuery,
  useGetPublicProductsQuery,
} from '../../redux/api/catalogApi.js';

const PAGE_SIZE = 12;
const validTypes = new Set([
  'meal',
  'ingredient_kit',
  'prepared_ingredient',
  'cut_fruit',
  'batter',
  'ready_to_eat',
]);
const validDietary = new Set(['vegetarian', 'vegan', 'non_vegetarian', 'egg', 'unknown']);
const validSorts = new Set(['displayOrder', 'name', 'createdAt']);

export default function ShopPage() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const rawSearch = params.get('search') ?? '';
  const category = slug || params.get('category') || '';
  const type = params.get('type') || '';
  const dietaryClassification = params.get('dietaryClassification') || '';
  const sort = params.get('sort') || 'displayOrder';
  const requestedDirection = params.get('direction');
  const direction = requestedDirection
    ? requestedDirection === 'desc'
      ? 'desc'
      : 'asc'
    : sort === 'createdAt'
      ? 'desc'
      : 'asc';
  const page = Math.max(1, Number.parseInt(params.get('page') || '1', 10) || 1);
  const [searchDraft, setSearchDraft] = useState({ query: rawSearch, value: rawSearch });
  const searchInput = searchDraft.query === rawSearch ? searchDraft.value : rawSearch;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const { data: categoriesData = [], isLoading: categoriesLoading } = useGetPublicCategoriesQuery();
  const categories = Array.isArray(categoriesData) ? categoriesData : [];
  const activeCategory = categories.find((item) => item.slug === category);
  const query = {
    page,
    limit: PAGE_SIZE,
    sort: validSorts.has(sort) ? sort : 'displayOrder',
    direction,
  };
  if (category) query.category = category;
  if (rawSearch) query.search = rawSearch;
  if (validTypes.has(type)) query.type = type;
  if (validDietary.has(dietaryClassification)) query.dietaryClassification = dietaryClassification;

  useEffect(() => {
    if (searchInput === rawSearch) return undefined;
    const timer = window.setTimeout(() => {
      const next = new URLSearchParams(params);
      const value = searchInput.trim();
      if (value) next.set('search', value);
      else next.delete('search');
      next.delete('page');
      setParams(next, { replace: true });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [searchInput, rawSearch, params, setParams]);

  const { data, isLoading, isFetching, isError, error, refetch } = useGetPublicProductsQuery(
    query,
    {
      refetchOnFocus: true,
      refetchOnReconnect: true,
    },
  );
  const products = Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
  const pagination = data?.pagination;
  const hasFilters = Boolean(
    rawSearch || category || type || dietaryClassification || sort !== 'displayOrder',
  );
  const resultLabel = useMemo(() => {
    if (!pagination || !Number.isFinite(pagination.totalItems)) return null;
    return `${pagination.totalItems} ${pagination.totalItems === 1 ? 'product' : 'products'}`;
  }, [pagination]);

  function updateParam(key, value) {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    if (['type', 'dietaryClassification', 'sort', 'direction'].includes(key)) next.delete('page');
    setParams(next);
  }
  function clearFilters() {
    setSearchDraft({ query: rawSearch, value: '' });
    if (slug) navigate('/shop');
    else setParams(new URLSearchParams());
  }
  function changePage(nextPage) {
    const next = new URLSearchParams(params);
    if (nextPage <= 1) next.delete('page');
    else next.set('page', String(nextPage));
    setParams(next);
  }
  function categoryHref(path) {
    const next = new URLSearchParams(params);
    next.delete('page');
    next.delete('category');
    const queryString = next.toString();
    return queryString ? `${path}?${queryString}` : path;
  }

  return (
    <ContentContainer className="py-8 sm:py-12">
      <nav aria-label="Breadcrumb" className="mb-5 text-sm text-ink/65">
        <Link className="underline" to="/">
          Home
        </Link>
        <span aria-hidden="true"> / </span>
        <Link className="underline" to="/shop">
          Shop
        </Link>
        {activeCategory ? (
          <>
            <span aria-hidden="true"> / </span>
            <span aria-current="page">{activeCategory.name}</span>
          </>
        ) : null}
      </nav>
      <header className="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-forest">
            Greenmince catalogue
          </p>
          <h1 className="mt-2 font-display text-4xl text-ink sm:text-5xl">
            {activeCategory?.name || 'Shop'}
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-ink/70">
            Browse products and current catalogue prices. Ordering eligibility is confirmed by the
            service before purchase.
          </p>
        </div>
        {resultLabel ? (
          <p className="text-sm text-ink/65" aria-live="polite">
            {resultLabel}
          </p>
        ) : null}
      </header>
      <div className="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)]">
        <aside className="min-w-0">
          <button
            type="button"
            aria-expanded={filtersOpen}
            aria-controls="shop-filters"
            onClick={() => setFiltersOpen((open) => !open)}
            className="mb-3 flex min-h-11 w-full items-center justify-between rounded-xl border border-line bg-surface px-4 font-semibold text-forest lg:hidden"
          >
            Browse and filter <span aria-hidden="true">{filtersOpen ? '−' : '+'}</span>
          </button>
          <div
            id="shop-filters"
            className={`${filtersOpen ? 'block' : 'hidden'} rounded-2xl border border-line bg-surface p-4 lg:sticky lg:top-28 lg:block`}
          >
            <div className="flex items-center justify-between">
              <h2 className="font-semibold">Categories</h2>
              {hasFilters ? (
                <button
                  onClick={clearFilters}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-forest underline"
                >
                  <X size={14} />
                  Clear
                </button>
              ) : null}
            </div>
            <nav aria-label="Product categories" className="mt-3 grid gap-1">
              <Link
                className={`rounded-lg px-3 py-2 text-sm hover:bg-sage ${!category ? 'bg-sage font-semibold text-forest' : ''}`}
                to={categoryHref('/shop')}
              >
                All products
              </Link>
              {categories.map((item) => (
                <Link
                  key={item.id}
                  aria-current={category === item.slug ? 'page' : undefined}
                  className={`rounded-lg px-3 py-2 text-sm hover:bg-sage ${category === item.slug ? 'bg-sage font-semibold text-forest' : ''}`}
                  to={categoryHref(`/categories/${item.slug}`)}
                >
                  {item.name}
                </Link>
              ))}
            </nav>
            {categoriesLoading ? (
              <p className="mt-3 text-xs text-ink/60" role="status">
                Loading categories
              </p>
            ) : null}
            <div className="mt-5 grid gap-3 border-t border-line pt-4">
              <label className="grid gap-1.5 text-sm font-semibold">
                Product type
                <select
                  className="min-h-11 rounded-lg border border-line bg-white px-3 font-normal"
                  value={validTypes.has(type) ? type : ''}
                  onChange={(event) => updateParam('type', event.target.value)}
                >
                  <option value="">All types</option>
                  <option value="ingredient_kit">Ingredient kits</option>
                  <option value="prepared_ingredient">Prepared ingredients</option>
                  <option value="cut_fruit">Cut fruit</option>
                  <option value="batter">Batters</option>
                  <option value="ready_to_eat">Ready to eat</option>
                  <option value="meal">Meals</option>
                </select>
              </label>
              <label className="grid gap-1.5 text-sm font-semibold">
                Dietary classification
                <select
                  className="min-h-11 rounded-lg border border-line bg-white px-3 font-normal"
                  value={validDietary.has(dietaryClassification) ? dietaryClassification : ''}
                  onChange={(event) => updateParam('dietaryClassification', event.target.value)}
                >
                  <option value="">All classifications</option>
                  <option value="vegetarian">Vegetarian</option>
                  <option value="vegan">Vegan</option>
                  <option value="non_vegetarian">Non-vegetarian</option>
                  <option value="egg">Egg</option>
                  <option value="unknown">Not specified</option>
                </select>
              </label>
              <label className="grid gap-1.5 text-sm font-semibold">
                Sort by
                <select
                  className="min-h-11 rounded-lg border border-line bg-white px-3 font-normal"
                  value={validSorts.has(sort) ? sort : 'displayOrder'}
                  onChange={(event) => updateParam('sort', event.target.value)}
                >
                  <option value="displayOrder">Recommended order</option>
                  <option value="name">Name</option>
                  <option value="createdAt">Recently added</option>
                </select>
              </label>
              <label className="grid gap-1.5 text-sm font-semibold">
                Direction
                <select
                  className="min-h-11 rounded-lg border border-line bg-white px-3 font-normal"
                  value={direction}
                  onChange={(event) => updateParam('direction', event.target.value)}
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
              </label>
            </div>
          </div>
        </aside>
        <section aria-label="Shop results" className="min-w-0">
          <label className="mb-5 grid gap-2 text-sm font-semibold">
            Search products
            <input
              type="search"
              value={searchInput}
              onChange={(event) => setSearchDraft({ query: rawSearch, value: event.target.value })}
              placeholder="Search the catalogue"
              autoComplete="off"
              className="min-h-12 w-full rounded-xl border border-line bg-surface px-4 font-normal"
            />
          </label>
          {isLoading ? <LoadingSkeleton label="Loading shop products" count={8} /> : null}
          {!isLoading && isError ? (
            <QueryErrorState title="Products could not load" error={error} onRetry={refetch} />
          ) : null}
          {!isLoading && !isError && products.length === 0 ? (
            <EmptyState title={rawSearch ? 'No search results' : 'No products are available'}>
              {rawSearch
                ? 'Try a different search or clear the filters.'
                : 'The catalogue is empty right now. Please check again later.'}
            </EmptyState>
          ) : null}
          {!isLoading && !isError && products.length > 0 ? (
            <>
              <div
                className={
                  isFetching ? 'opacity-60 transition-opacity motion-reduce:transition-none' : ''
                }
                aria-busy={isFetching}
              >
                <ProductGrid products={products} />
              </div>
              {pagination && pagination.totalPages > 1 ? (
                <nav
                  aria-label="Product results pages"
                  className="mt-8 flex flex-wrap items-center justify-center gap-4"
                >
                  <button
                    className="button-secondary"
                    type="button"
                    disabled={page <= 1 || isFetching}
                    onClick={() => changePage(page - 1)}
                  >
                    Previous
                  </button>
                  <span className="text-sm text-ink/70" aria-live="polite">
                    Page {pagination.page} of {pagination.totalPages}
                  </span>
                  <button
                    className="button-secondary"
                    type="button"
                    disabled={page >= pagination.totalPages || isFetching}
                    onClick={() => changePage(page + 1)}
                  >
                    Next
                  </button>
                </nav>
              ) : null}
            </>
          ) : null}
        </section>
      </div>
    </ContentContainer>
  );
}
