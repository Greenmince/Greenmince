import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { Button } from '../../components/common/Button.jsx';
import { Dialog } from '../../components/common/Dialog.jsx';
import { Field } from '../../components/common/Field.jsx';
import { Notice } from '../../components/common/Notice.jsx';
import { apiBaseUrl } from '../../config/env.js';
import { CatalogImageField } from './CatalogImageField.jsx';
import {
  useArchiveCategoryMutation,
  useArchiveIngredientMutation,
  useArchiveProductMutation,
  useArchiveVariantMutation,
  useAttachCatalogMediaMutation,
  useCreateCategoryMutation,
  useCreateIngredientMutation,
  useCreateProductMutation,
  useCreateVariantMutation,
  useDiscardCatalogMediaMutation,
  useGetCategoryQuery,
  useLazyGetCategoryQuery,
  useGetIngredientQuery,
  useGetProductQuery,
  useLazyGetProductQuery,
  useListCategoriesQuery,
  useListIngredientsQuery,
  useListProductsQuery,
  usePublishProductMutation,
  useRemoveCatalogMediaMutation,
  useSetCategoryStatusMutation,
  useSetIngredientStatusMutation,
  useSetProductStatusMutation,
  useSetVariantStatusMutation,
  useUpdateCategoryMutation,
  useUpdateIngredientMutation,
  useUpdateProductMutation,
  useUpdateVariantMutation,
} from './catalogApi.js';
import { formatPaise, inrToPaise } from './money.js';
import { isCatalogConflict, mapCatalogError } from './catalogErrors.js';

const pageSize = 20;
const productTypeLabels = {
  meal: 'Meal',
  ingredient_kit: 'Ingredient kit',
  prepared_ingredient: 'Prepared ingredient / cut vegetables',
  cut_fruit: 'Cut fruit',
  batter: 'Batter',
  ready_to_eat: 'Ready-to-eat food',
};

function Heading({ title, subtitle, action }) {
  return (
    <div className="page-heading">
      <div>
        <p className="eyebrow">CATALOG</p>
        <h1>{title}</h1>
        <p className="muted">{subtitle}</p>
      </div>
      {action}
    </div>
  );
}
function Status({ value }) {
  return <span className={`status status-${value}`}>{value}</span>;
}
function ErrorNotice({ error }) {
  if (!error) return null;
  const mapped = mapCatalogError(error);
  return (
    <div className="catalog-error" role="alert">
      <p>{mapped.message}</p>
      {mapped.fields?.length > 0 && <p>Review these fields: {mapped.fields.join(', ')}.</p>}
      {mapped.retryAfter && <p>Try again after {mapped.retryAfter}.</p>}
      {mapped.requestId && <small>Support reference: {mapped.requestId}</small>}
    </div>
  );
}
function SuccessNotice({ children }) {
  return children ? <Notice tone="success">{children}</Notice> : null;
}
function ConfirmationDialog({ config, pending, error, onCancel, onConfirm }) {
  if (!config) return null;
  return (
    <Dialog
      title={config.title}
      description={`${config.resourceName}. ${config.description}`}
      onCancel={pending ? () => {} : onCancel}
    >
      {error && <ErrorNotice error={error} />}
      <Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>
        Cancel
      </Button>
      <Button
        type="button"
        variant={config.destructive ? 'danger' : 'primary'}
        disabled={pending}
        onClick={onConfirm}
      >
        {pending ? 'Working…' : config.confirmLabel}
      </Button>
    </Dialog>
  );
}
function Pagination({ page, totalPages, onChange, pending = false }) {
  const pageCount = Math.max(Number(totalPages) || 0, 0);
  if (pageCount <= 1) return null;
  const previousDisabled = pending || page <= 1;
  const nextDisabled = pending || page >= pageCount;
  return (
    <nav className="catalog-pagination" aria-label="Catalog pages" aria-busy={pending}>
      <span>
        Page {page} of {pageCount}
      </span>
      <div>
        <Button
          disabled={previousDisabled}
          aria-label="Previous page"
          onClick={() => !previousDisabled && onChange(page - 1)}
        >
          Previous
        </Button>
        <Button
          disabled={nextDisabled}
          aria-label="Next page"
          onClick={() => !nextDisabled && onChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}
function ManagementList({
  title,
  subtitle,
  kind,
  query,
  setQuery,
  data,
  pagination,
  loading,
  error,
  children,
  action,
  onRetry,
}) {
  const hasActiveFilter = Object.entries(query).some(
    ([key, value]) =>
      !['page', 'limit', 'direction'].includes(key) &&
      value !== undefined &&
      (typeof value === 'string' ? value.trim() !== '' : value !== ''),
  );
  return (
    <>
      <Heading title={title} subtitle={subtitle} action={action} />
      <section className="panel catalog-panel">
        <div className="catalog-filters">
          <label className="field">
            Search
            <span className="catalog-search-control">
              <input
                type="search"
                aria-label={`Search ${kind}`}
                value={query.search ?? ''}
                maxLength={80}
                onChange={(e) => setQuery({ ...query, search: e.target.value, page: 1 })}
                placeholder={`Search ${kind}`}
              />
              {query.search && (
                <button
                  type="button"
                  className="button button-secondary catalog-search-clear"
                  aria-label={`Clear ${kind} search`}
                  onClick={() => setQuery({ ...query, search: '', page: 1 })}
                >
                  Clear
                </button>
              )}
            </span>
          </label>
          <label className="field">
            Status
            <select
              value={query.status ?? ''}
              onChange={(e) => setQuery({ ...query, status: e.target.value || undefined, page: 1 })}
            >
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
          <label className="field">
            Sort by
            <select
              value={query.sort ?? ''}
              onChange={(e) => setQuery({ ...query, sort: e.target.value || undefined, page: 1 })}
            >
              <option value="">Default order</option>
              {(kind === 'ingredients'
                ? [
                    ['name', 'Name'],
                    ['createdAt', 'Date added'],
                  ]
                : kind === 'categories'
                  ? [
                      ['displayOrder', 'Display position'],
                      ['name', 'Name'],
                      ['createdAt', 'Date added'],
                      ['featured', 'Featured first'],
                    ]
                  : [
                      ['displayOrder', 'Display position'],
                      ['name', 'Name'],
                      ['createdAt', 'Date added'],
                    ]
              ).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Direction
            <select
              value={query.direction ?? 'asc'}
              onChange={(e) => setQuery({ ...query, direction: e.target.value, page: 1 })}
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </label>
          <label className="check-field">
            <input
              type="checkbox"
              checked={Boolean(query.includeArchived)}
              onChange={(e) =>
                setQuery({ ...query, includeArchived: e.target.checked || undefined, page: 1 })
              }
            />
            Include archived records
          </label>
          {kind === 'categories' && (
            <>
              <label className="field">
                Presentation style
                <select
                  value={query.presentationStyle ?? ''}
                  onChange={(e) =>
                    setQuery({ ...query, presentationStyle: e.target.value || undefined, page: 1 })
                  }
                >
                  <option value="">All styles</option>
                  {['regular', 'festive', 'promotional', 'kids', 'seasonal'].map((style) => (
                    <option key={style}>{style}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                Featured
                <select
                  value={query.featured == null ? '' : String(query.featured)}
                  onChange={(e) =>
                    setQuery({
                      ...query,
                      featured: e.target.value === '' ? undefined : e.target.value === 'true',
                      page: 1,
                    })
                  }
                >
                  <option value="">All</option>
                  <option value="true">Featured</option>
                  <option value="false">Not featured</option>
                </select>
              </label>
              <Field
                label="Parent category ID"
                value={query.parentId ?? ''}
                onChange={(e) =>
                  setQuery({ ...query, parentId: e.target.value || undefined, page: 1 })
                }
              />
            </>
          )}
          {kind === 'products' && (
            <>
              <label className="field">
                Product type
                <select
                  value={query.type ?? ''}
                  onChange={(e) =>
                    setQuery({ ...query, type: e.target.value || undefined, page: 1 })
                  }
                >
                  <option value="">All types</option>
                  {[
                    'meal',
                    'ingredient_kit',
                    'prepared_ingredient',
                    'cut_fruit',
                    'batter',
                    'ready_to_eat',
                  ].map((type) => (
                    <option key={type}>{type}</option>
                  ))}
                </select>
              </label>
              <label className="field">
                Dietary classification
                <select
                  value={query.dietaryClassification ?? ''}
                  onChange={(e) =>
                    setQuery({
                      ...query,
                      dietaryClassification: e.target.value || undefined,
                      page: 1,
                    })
                  }
                >
                  <option value="">All classifications</option>
                  {['unknown', 'vegetarian', 'non_vegetarian', 'egg', 'vegan'].map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
              <Field
                label="Primary category ID"
                value={query.categoryId ?? ''}
                onChange={(e) =>
                  setQuery({ ...query, categoryId: e.target.value || undefined, page: 1 })
                }
              />
            </>
          )}
        </div>
        {loading ? (
          <p role="status" className="loading">
            Loading {kind}…
          </p>
        ) : error ? (
          <>
            <ErrorNotice error={error} />
            <Button onClick={onRetry}>Retry</Button>
          </>
        ) : data?.length ? (
          <>
            <div className="catalog-table-wrap">
              <table className="catalog-table">
                <thead>
                  <tr>{children.headers}</tr>
                </thead>
                <tbody>{children.rows}</tbody>
              </table>
            </div>
            <Pagination
              page={pagination?.page ?? query.page}
              totalPages={pagination?.totalPages ?? 1}
              pending={loading}
              onChange={(page) => setQuery({ ...query, page })}
            />
          </>
        ) : (
          <div className="empty-state">
            <h2>{hasActiveFilter ? 'No matching records' : `No ${kind} yet`}</h2>
            <p>
              {hasActiveFilter
                ? 'Adjust the supported filters to see more results.'
                : 'Create the first record to begin managing this catalog.'}
            </p>
          </div>
        )}
      </section>
    </>
  );
}

function CategoryEditor({ initial, onSaved, onCancel }) {
  const categories = useListCategoriesQuery({ page: 1, limit: 100 });
  const currentCategory = useGetCategoryQuery(initial?.id, { skip: !initial?.id });
  const [loadLatestCategory] = useLazyGetCategoryQuery();
  const [createCategory, createResult] = useCreateCategoryMutation();
  const [updateCategory, updateResult] = useUpdateCategoryMutation();
  const [attachImage, attachingCategoryImage] = useAttachCatalogMediaMutation();
  const [discardImage] = useDiscardCatalogMediaMutation();
  const [removeImage] = useRemoveCatalogMediaMutation();
  const [savedResource, setSavedResource] = useState(null);
  const [stagedImage, setStagedImage] = useState(null);
  const [removeSavedImage, setRemoveSavedImage] = useState(false);
  const [imageUploadPending, setImageUploadPending] = useState(false);
  const [attachmentConflict, setAttachmentConflict] = useState(null);
  const current = initial || savedResource;
  const result = current ? updateResult : createResult;
  const [localError, setLocalError] = useState('');
  const [version, setVersion] = useState(initial?.version);
  const [values, setValues] = useState(() => ({
    name: initial?.name ?? '',
    status: initial?.status ?? 'active',
    description: initial?.description ?? '',
    displayOrder: initial?.displayOrder ?? 0,
    presentationStyle: initial?.presentationStyle ?? 'regular',
    featured: initial?.featured ?? false,
    promotionalLabel: initial?.promotionalLabel ?? '',
    customerVisible: initial?.customerVisible ?? true,
    orderAcceptanceEnabled: initial?.orderAcceptanceEnabled ?? true,
    orderClosureReason: initial?.orderClosureReason ?? '',
    parentId: initial?.parentId ?? '',
    imageAssetId: initial?.image?.assetId ?? '',
    imageAltText: initial?.image?.altText ?? '',
    imageWidth: initial?.image?.width ?? '',
    imageHeight: initial?.image?.height ?? '',
    imageFormat: initial?.image?.format ?? '',
  }));
  const update = (key, value) => {
    setLocalError(null);
    result.reset();
    setValues((current) => ({ ...current, [key]: value }));
  };
  function cancelEditor() {
    if (stagedImage?.asset?.assetId) void discardImage(stagedImage.asset.assetId);
    if (stagedImage?.objectUrl) URL.revokeObjectURL(stagedImage.objectUrl);
    onCancel();
  }
  async function submit(event) {
    event.preventDefault();
    setLocalError('');
    const payload = {
      ...values,
      displayOrder: Number(values.displayOrder),
      parentId: values.parentId || null,
    };
    if (current) delete payload.status;
    for (const key of ['imageAssetId', 'imageAltText', 'imageWidth', 'imageHeight', 'imageFormat'])
      delete payload[key];
    if (payload.orderAcceptanceEnabled) delete payload.orderClosureReason;
    try {
      const saved = await (
        current ? updateCategory({ id: current.id, version, ...payload }) : createCategory(payload)
      ).unwrap();
      setSavedResource(saved);
      setVersion(saved.version);
      let finalResource = saved;
      if (stagedImage?.asset?.assetId) {
        try {
          const attached = await attachImage({
            assetId: stagedImage.asset.assetId,
            resourceType: 'category',
            resourceId: saved.id,
            version: saved.version,
            altText: values.imageAltText,
          }).unwrap();
          finalResource = { ...saved, version: attached.version, image: attached.image };
          setStagedImage(null);
          setRemoveSavedImage(false);
        } catch (attachmentError) {
          if (attachmentError?.code === 'CATALOG_CONFLICT' || attachmentError?.status === 409) {
            try {
              const latest = await loadLatestCategory(saved.id, true).unwrap();
              setSavedResource(latest);
              setVersion(latest.version);
              setAttachmentConflict({
                latest,
                imageChanged: (latest.image?.assetId ?? null) !== (saved.image?.assetId ?? null),
              });
            } catch {
              setLocalError({
                message:
                  'The category saved, but its image could not be attached because its version changed. The selected upload is preserved. Refresh the category before retrying.',
              });
              return;
            }
          }
          setLocalError({
            status: attachmentError.status,
            code: attachmentError.code,
            requestId: attachmentError.requestId,
            message: `Category saved, but its image was not attached. The saved category is safe; retry the image action or edit it later. ${attachmentError.message ?? ''}`,
          });
          return;
        }
      } else if (removeSavedImage && current?.image?.assetId) {
        try {
          const removed = await removeImage({
            assetId: current.image.assetId,
            resourceType: 'category',
            resourceId: saved.id,
            version: saved.version,
          }).unwrap();
          finalResource = { ...saved, version: removed.version, image: null };
          setRemoveSavedImage(false);
        } catch (attachmentError) {
          setLocalError({
            status: attachmentError.status,
            code: attachmentError.code,
            requestId: attachmentError.requestId,
            message: `Category saved, but its image could not be removed. The existing image remains attached. ${attachmentError.message ?? ''}`,
          });
          return;
        }
      }
      onSaved(finalResource);
    } catch (error) {
      setLocalError(error);
    }
  }
  return (
    <form className="catalog-form" onSubmit={submit}>
      <h2>{current ? 'Edit category' : 'Add category'}</h2>
      <CatalogImageField
        label="Category image"
        image={current?.image ?? initial?.image}
        stagedImage={stagedImage}
        onStage={setStagedImage}
        removeSavedImage={removeSavedImage}
        onRemoveSavedImage={setRemoveSavedImage}
        altText={values.imageAltText}
        onAltTextChange={(value) => update('imageAltText', value)}
        onUploadState={setImageUploadPending}
        disabled={result.isLoading}
      />
      {attachmentConflict && stagedImage?.asset?.assetId && (
        <section
          className="catalog-conflict-reconcile"
          aria-labelledby="category-image-conflict-title"
        >
          <h3 id="category-image-conflict-title">Review the latest category image</h3>
          <p>
            {attachmentConflict.imageChanged
              ? 'Another administrator changed the category image. Retrying will replace the currently attached image only after your confirmation.'
              : 'The category version changed. The latest version is loaded; you can retry attaching your selected image.'}
          </p>
          <Button
            type="button"
            disabled={attachingCategoryImage.isLoading}
            onClick={async () => {
              try {
                const attached = await attachImage({
                  assetId: stagedImage.asset.assetId,
                  resourceType: 'category',
                  resourceId: attachmentConflict.latest.id,
                  version: attachmentConflict.latest.version,
                  altText: values.imageAltText,
                }).unwrap();
                const reconciled = {
                  ...attachmentConflict.latest,
                  version: attached.version,
                  image: attached.image,
                };
                setStagedImage(null);
                setAttachmentConflict(null);
                setLocalError('');
                onSaved(reconciled);
              } catch (retryError) {
                setLocalError(retryError);
                if (retryError?.status === 409) {
                  try {
                    const latest = await loadLatestCategory(
                      attachmentConflict.latest.id,
                      true,
                    ).unwrap();
                    setAttachmentConflict({
                      latest,
                      imageChanged:
                        (latest.image?.assetId ?? null) !==
                        (attachmentConflict.latest.image?.assetId ?? null),
                    });
                    setSavedResource(latest);
                    setVersion(latest.version);
                  } catch {
                    /* keep the staged image and current reconciliation prompt */
                  }
                }
              }
            }}
          >
            {attachmentConflict.imageChanged
              ? 'Replace latest image with selected image'
              : 'Retry image attachment'}
          </Button>
        </section>
      )}
      <Field
        id="category-name"
        label="Name (required)"
        value={values.name}
        maxLength={100}
        required
        onChange={(e) => update('name', e.target.value)}
      />
      <Field
        label="Description (optional)"
        value={values.description}
        maxLength={5000}
        onChange={(e) => update('description', e.target.value)}
      />
      {!current && (
        <label className="field">
          Save category as
          <select value={values.status} onChange={(e) => update('status', e.target.value)}>
            <option value="active">Active and ready to show</option>
            <option value="inactive">Inactive draft</option>
          </select>
          <span className="field-help">
            Active categories that are visible to customers appear in the public category list, even
            before products are added.
          </span>
        </label>
      )}
      <label className="check-field">
        <input
          type="checkbox"
          checked={values.customerVisible}
          onChange={(e) => update('customerVisible', e.target.checked)}
        />{' '}
        Show to customers
      </label>
      <details className="catalog-advanced">
        <summary>Advanced settings</summary>
        <p className="field-help">Optional placement and merchandising controls.</p>
        <label className="field">
          Parent category
          <select value={values.parentId} onChange={(e) => update('parentId', e.target.value)}>
            <option value="">Root category</option>
            {categories.data?.items
              ?.filter((category) => category.id !== initial?.id && !category.parentId)
              .map((category) => (
                <option key={category.id} value={category.id}>
                  {category.name}
                </option>
              ))}
          </select>
          <span className="field-help">
            Optional. The backend permits one child level under a root.
          </span>
        </label>
        <Field
          label="Display position"
          type="number"
          min="0"
          max="1000000"
          value={values.displayOrder}
          onChange={(e) => update('displayOrder', e.target.value)}
          helpText="Lower numbers appear first in the category list. Featured categories appear before non-featured categories."
        />
        <label className="field">
          Presentation style
          <select
            value={values.presentationStyle}
            onChange={(e) => update('presentationStyle', e.target.value)}
          >
            {['regular', 'festive', 'promotional', 'kids', 'seasonal'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
        <Field
          label="Promotional label"
          value={values.promotionalLabel}
          maxLength={100}
          onChange={(e) => update('promotionalLabel', e.target.value)}
        />
        <label className="check-field">
          <input
            type="checkbox"
            checked={values.featured}
            onChange={(e) => update('featured', e.target.checked)}
          />{' '}
          Featured
        </label>
        <label className="check-field">
          <input
            type="checkbox"
            checked={values.orderAcceptanceEnabled}
            onChange={(e) => update('orderAcceptanceEnabled', e.target.checked)}
          />{' '}
          Accept orders
        </label>
        {!values.orderAcceptanceEnabled && (
          <Field
            label="Order closure reason (at least 3 characters)"
            value={values.orderClosureReason ?? ''}
            maxLength={240}
            onChange={(e) => update('orderClosureReason', e.target.value)}
          />
        )}
      </details>
      <ErrorNotice error={localError || result.error} />
      {isCatalogConflict(localError || result.error) && currentCategory.data && (
        <div className="catalog-conflict-reconcile">
          <p>
            Server version {currentCategory.data.version} is loaded. Your form values remain
            unchanged. Review the latest record before deliberately using its version.
          </p>
          <Button
            type="button"
            onClick={() => {
              setVersion(currentCategory.data.version);
              setLocalError(null);
              result.reset();
            }}
          >
            Keep my edits and use server version {currentCategory.data.version}
          </Button>
        </div>
      )}
      <div className="catalog-actions">
        <Button type="submit" disabled={result.isLoading || imageUploadPending}>
          {result.isLoading ? 'Saving…' : 'Save category'}
        </Button>
        <Button type="button" onClick={cancelEditor}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function Categories() {
  const [query, setQuery] = useState({ page: 1, limit: pageSize });
  const [editing, setEditing] = useState(null);
  const [create, setCreate] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const [success, setSuccess] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const result = useListCategoriesQuery(query);
  const detail = useGetCategoryQuery(selectedId, { skip: !selectedId });
  const [status] = useSetCategoryStatusMutation();
  const [archive] = useArchiveCategoryMutation();
  function changeStatus(item) {
    const next = item.status === 'active' ? 'inactive' : 'active';
    setActionError(null);
    setConfirmation({
      title: `${next === 'active' ? 'Activate' : 'Deactivate'} category`,
      resourceName: item.name,
      description:
        next === 'active'
          ? 'Activation makes this category eligible for public placement when visibility and product requirements are also met.'
          : 'Active child categories or products may prevent deactivation.',
      confirmLabel: next === 'active' ? 'Activate category' : 'Deactivate category',
      run: () => status({ id: item.id, version: item.version, status: next }).unwrap(),
      success: `Category ${item.name} ${next === 'active' ? 'activated' : 'deactivated'}.`,
    });
  }
  function archiveItem(item) {
    setActionError(null);
    setConfirmation({
      title: 'Archive category',
      resourceName: item.name,
      description:
        'This is a soft archive and cannot be restored. Child categories or product references may block it.',
      confirmLabel: 'Archive category',
      destructive: true,
      run: () => archive({ id: item.id, version: item.version }).unwrap(),
      success: `Category ${item.name} archived.`,
    });
  }
  async function confirmAction() {
    if (confirmPending || !confirmation) return;
    setConfirmPending(true);
    setActionError(null);
    try {
      await confirmation.run();
      setSuccess(confirmation.success);
      setConfirmation(null);
    } catch (error) {
      setActionError(error);
    } finally {
      setConfirmPending(false);
    }
  }
  const saveDone = (saved) => {
    setSuccess(
      `${create ? 'Category created' : 'Category updated'}: ${saved.name} (${saved.status}).`,
    );
    setCreate(false);
    setEditing(null);
  };
  if (create || editing)
    return (
      <CategoryEditor
        initial={editing || null}
        onSaved={saveDone}
        onCancel={() => {
          setCreate(false);
          setEditing(null);
        }}
      />
    );
  return (
    <>
      <ManagementList
        title="Categories"
        subtitle="Create and manage the categories customers browse. Active, visible categories can appear before products are added."
        kind="categories"
        query={query}
        setQuery={setQuery}
        data={result.currentData?.items}
        pagination={result.currentData?.pagination}
        loading={result.isLoading || (result.isFetching && !result.currentData)}
        error={result.error}
        onRetry={result.refetch}
        action={<Button onClick={() => setCreate(true)}>Add category</Button>}
        children={{
          headers: (
            <>
              <th scope="col">Image</th>
              <th scope="col">Name</th>
              <th scope="col">Status</th>
              <th scope="col">Customer visibility</th>
              <th scope="col">Featured</th>
              <th scope="col">Order acceptance</th>
              <th scope="col">Actions</th>
            </>
          ),
          rows: result.currentData?.items?.map((item) => (
            <tr key={item.id}>
              <td>
                {item.image?.assetId ? (
                  <img
                    className="catalog-list-image"
                    src={`${apiBaseUrl}/api/v1/admin/catalog/media/${item.image.assetId}`}
                    alt={item.image.altText || ''}
                    crossOrigin="use-credentials"
                    onError={(event) => {
                      event.currentTarget.hidden = true;
                    }}
                  />
                ) : (
                  <span className="catalog-image-placeholder" aria-label="No category image">
                    —
                  </span>
                )}
              </td>
              <th scope="row">{item.name}</th>
              <td>
                <Status value={item.status} />
              </td>
              <td>{item.customerVisible ? 'Visible' : 'Hidden'}</td>
              <td>{item.featured ? 'Yes' : 'No'}</td>
              <td>{item.orderAcceptanceEnabled ? 'Open' : 'Closed'}</td>
              <td className="row-actions">
                <Button onClick={() => setSelectedId(item.id)}>View</Button>
                <Button onClick={() => setEditing(item)}>Edit</Button>
                <Button onClick={() => changeStatus(item)}>
                  {item.status === 'active' ? 'Deactivate' : 'Activate'}
                </Button>
                <Button onClick={() => archiveItem(item)}>Archive</Button>
              </td>
            </tr>
          )),
        }}
      />
      <SuccessNotice>{success}</SuccessNotice>
      {actionError && <ErrorNotice error={actionError} />}
      {selectedId && (
        <section className="panel" aria-live="polite">
          <div className="section-heading">
            <h2>Category details</h2>
            <Button onClick={() => setSelectedId(null)}>Close</Button>
          </div>
          {detail.isLoading ? (
            <p role="status">Loading category...</p>
          ) : detail.error ? (
            <ErrorNotice error={detail.error} />
          ) : (
            <dl className="product-facts">
              <div>
                <dt>Name</dt>
                <dd>{detail.data?.name}</dd>
              </div>
              <div>
                <dt>Slug</dt>
                <dd>{detail.data?.slug}</dd>
              </div>
              <div>
                <dt>Parent</dt>
                <dd>{detail.data?.parentId ? 'Nested category' : 'Root category'}</dd>
              </div>
              <div>
                <dt>Version</dt>
                <dd>{detail.data?.version}</dd>
              </div>
            </dl>
          )}
          {detail.data && (
            <div className="catalog-actions">
              <Button onClick={() => setEditing(detail.data)}>Edit category</Button>
              <Button onClick={() => changeStatus(detail.data)}>
                {detail.data.status === 'active' ? 'Deactivate category' : 'Activate category'}
              </Button>
              <p className="field-help">
                Active status and customer visibility control whether this category is listed.
                Featured placement affects ordering; order acceptance controls purchasing and does
                not control category visibility.
              </p>
            </div>
          )}
        </section>
      )}
      <ConfirmationDialog
        config={confirmation}
        pending={confirmPending}
        error={actionError}
        onCancel={() => setConfirmation(null)}
        onConfirm={confirmAction}
      />
    </>
  );
}

function IngredientEditor({ initial, onClose, onSaved }) {
  const currentIngredient = useGetIngredientQuery(initial?.id, { skip: !initial?.id });
  const [createIngredient, createResult] = useCreateIngredientMutation();
  const [updateIngredient, updateResult] = useUpdateIngredientMutation();
  const save = initial ? updateIngredient : createIngredient;
  const result = initial ? updateResult : createResult;
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [dimension, setDimension] = useState(initial?.dimension ?? 'mass');
  const [error, setError] = useState('');
  const [version, setVersion] = useState(initial?.version);
  const changeName = (value) => {
    setError(null);
    result.reset();
    setName(value);
  };
  const changeDescription = (value) => {
    setError(null);
    result.reset();
    setDescription(value);
  };
  async function submit(e) {
    e.preventDefault();
    setError('');
    try {
      const saved = await save(
        initial ? { id: initial.id, version, name, description } : { name, description, dimension },
      ).unwrap();
      onSaved(saved);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="catalog-form" onSubmit={submit}>
      <h2>{initial ? 'Edit ingredient' : 'Create ingredient'}</h2>
      <Field
        id="ingredient-name"
        label="Name (required)"
        value={name}
        maxLength={100}
        required
        onChange={(e) => changeName(e.target.value)}
      />
      <Field
        label="Description"
        value={description}
        maxLength={5000}
        onChange={(e) => changeDescription(e.target.value)}
      />
      {!initial && (
        <label className="field" htmlFor="ingredient-dimension">
          Measurement dimension
          <select
            id="ingredient-dimension"
            value={dimension}
            onChange={(e) => {
              setError(null);
              result.reset();
              setDimension(e.target.value);
            }}
          >
            {['mass', 'volume', 'count'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <span className="field-help">
            Base units are assigned by the backend: mass mg, volume uL, count each.
          </span>
        </label>
      )}
      <ErrorNotice error={error || result.error} />
      {isCatalogConflict(error || result.error) && currentIngredient.data && (
        <div className="catalog-conflict-reconcile">
          <p>
            Server version {currentIngredient.data.version} is loaded. Your edits remain in this
            form. Review the latest record before deliberately using its version.
          </p>
          <Button
            type="button"
            onClick={() => {
              setVersion(currentIngredient.data.version);
              setError(null);
              result.reset();
            }}
          >
            Keep my edits and use server version {currentIngredient.data.version}
          </Button>
        </div>
      )}
      <div className="catalog-actions">
        <Button type="submit" disabled={result.isLoading}>
          Save ingredient
        </Button>
        <Button type="button" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
function Ingredients() {
  const [query, setQuery] = useState({ page: 1, limit: pageSize });
  const [editing, setEditing] = useState(undefined);
  const [actionError, setActionError] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const [success, setSuccess] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  const result = useListIngredientsQuery(query);
  const detail = useGetIngredientQuery(selectedId, { skip: !selectedId });
  const [status] = useSetIngredientStatusMutation();
  const [archive] = useArchiveIngredientMutation();
  function changeIngredientStatus(item) {
    const next = item.status === 'active' ? 'inactive' : 'active';
    setConfirmation({
      title: `${next === 'active' ? 'Activate' : 'Deactivate'} ingredient`,
      resourceName: item.name,
      description:
        next === 'active'
          ? 'Active ingredients can be used by sellable product variants.'
          : 'Sellable product variants that use this ingredient may prevent deactivation.',
      confirmLabel: `${next === 'active' ? 'Activate' : 'Deactivate'} ingredient`,
      run: () => status({ id: item.id, version: item.version, status: next }).unwrap(),
      success: `Ingredient ${item.name} ${next === 'active' ? 'activated' : 'deactivated'}.`,
    });
  }
  function archiveIngredient(item) {
    setConfirmation({
      title: 'Archive ingredient',
      resourceName: item.name,
      description:
        'This is a soft archive and cannot be restored. Product references may prevent this action.',
      confirmLabel: 'Archive ingredient',
      destructive: true,
      run: () => archive({ id: item.id, version: item.version }).unwrap(),
      success: `Ingredient ${item.name} archived.`,
    });
  }
  async function confirmAction() {
    if (confirmPending || !confirmation) return;
    setConfirmPending(true);
    setActionError(null);
    try {
      await confirmation.run();
      setSuccess(confirmation.success);
      setConfirmation(null);
    } catch (error) {
      setActionError(error);
    } finally {
      setConfirmPending(false);
    }
  }
  if (editing !== undefined)
    return (
      <IngredientEditor
        initial={editing}
        onClose={() => setEditing(undefined)}
        onSaved={(saved) => {
          setSuccess(
            `${editing ? 'Ingredient updated' : 'Ingredient created'}: ${saved.name} (${saved.status}).`,
          );
          setEditing(undefined);
        }}
      />
    );
  return (
    <>
      <ManagementList
        title="Ingredients & Composition"
        subtitle="Manage ingredients used in product variant compositions. Reusable recipes are not configured here; this is not stock tracking."
        kind="ingredients"
        query={query}
        setQuery={setQuery}
        data={result.currentData?.items}
        pagination={result.currentData?.pagination}
        loading={result.isLoading || (result.isFetching && !result.currentData)}
        error={result.error}
        onRetry={result.refetch}
        action={<Button onClick={() => setEditing(null)}>Add ingredient</Button>}
        children={{
          headers: (
            <>
              <th scope="col">Name</th>
              <th scope="col">Dimension</th>
              <th scope="col">Base unit</th>
              <th scope="col">Status</th>
              <th scope="col">Actions</th>
            </>
          ),
          rows: result.currentData?.items?.map((item) => (
            <tr key={item.id}>
              <th scope="row">{item.name}</th>
              <td>{item.dimension}</td>
              <td>{item.baseUnit}</td>
              <td>
                <Status value={item.status} />
              </td>
              <td className="row-actions">
                <Button onClick={() => setSelectedId(item.id)}>View</Button>
                <Button onClick={() => setEditing(item)}>Edit</Button>
                <Button onClick={() => changeIngredientStatus(item)}>
                  {item.status === 'active' ? 'Deactivate' : 'Activate'}
                </Button>
                <Button onClick={() => archiveIngredient(item)}>Archive</Button>
              </td>
            </tr>
          )),
        }}
      />
      <SuccessNotice>{success}</SuccessNotice>
      {actionError && <ErrorNotice error={actionError} />}
      {selectedId && (
        <section className="panel" aria-live="polite">
          <div className="section-heading">
            <h2>Ingredient details</h2>
            <Button onClick={() => setSelectedId(null)}>Close</Button>
          </div>
          {detail.isLoading ? (
            <p role="status">Loading ingredient...</p>
          ) : detail.error ? (
            <ErrorNotice error={detail.error} />
          ) : (
            <dl className="product-facts">
              <div>
                <dt>Name</dt>
                <dd>{detail.data?.name}</dd>
              </div>
              <div>
                <dt>Dimension</dt>
                <dd>{detail.data?.dimension}</dd>
              </div>
              <div>
                <dt>Base unit</dt>
                <dd>{detail.data?.baseUnit}</dd>
              </div>
              <div>
                <dt>Version</dt>
                <dd>{detail.data?.version}</dd>
              </div>
            </dl>
          )}
          <p>{detail.data?.description}</p>
        </section>
      )}
      <ConfirmationDialog
        config={confirmation}
        pending={confirmPending}
        error={actionError}
        onCancel={() => setConfirmation(null)}
        onConfirm={confirmAction}
      />
    </>
  );
}

function ProductForm({ initial, onComplete, onCancel }) {
  const categories = useListCategoriesQuery({ page: 1, limit: 100 });
  const ingredients = useListIngredientsQuery({ page: 1, limit: 100, status: 'active' });
  const currentProduct = useGetProductQuery(initial?.id, { skip: !initial?.id });
  const [create, creating] = useCreateProductMutation();
  const [update, updating] = useUpdateProductMutation();
  const [publishProduct, publishing] = usePublishProductMutation();
  const [attachImage, attachingProductImage] = useAttachCatalogMediaMutation();
  const [loadLatestProduct] = useLazyGetProductQuery();
  const [discardImage] = useDiscardCatalogMediaMutation();
  const [removeImage] = useRemoveCatalogMediaMutation();
  const [setIngredientStatus, ingredientStatusResult] = useSetIngredientStatusMutation();
  const [error, setError] = useState('');
  const [savedResource, setSavedResource] = useState(null);
  const [stagedImage, setStagedImage] = useState(null);
  const [removeSavedImage, setRemoveSavedImage] = useState(false);
  const [imageUploadPending, setImageUploadPending] = useState(false);
  const current = initial || savedResource;
  const [version, setVersion] = useState(initial?.version);
  const [idempotencyKey] = useState(() => globalThis.crypto.randomUUID());
  const [inlineIngredientForSize, setInlineIngredientForSize] = useState(null);
  const [createdInlineIngredient, setCreatedInlineIngredient] = useState(null);
  const [inlineIngredientError, setInlineIngredientError] = useState(null);
  const [attachmentConflict, setAttachmentConflict] = useState(null);
  const [sizes, setSizes] = useState([
    {
      amount: '',
      unit: 'g',
      price: '',
      composition: [{ ingredientId: '', rawAmount: '', rawUnit: 'g' }],
    },
  ]);
  const [values, setValues] = useState(() => ({
    name: initial?.name ?? '',
    categoryId: initial?.categoryId ?? '',
    type: initial?.type ?? 'meal',
    shortDescription: initial?.shortDescription ?? '',
    description: initial?.description ?? '',
    dietaryClassification: initial?.dietaryClassification ?? 'unknown',
    orderingPolicy: initial?.orderingPolicy ?? 'regular',
    allowedDeliverySlots: initial?.allowedDeliverySlots ?? ['morning', 'noon', 'evening'],
    orderAcceptanceEnabled: initial?.orderAcceptanceEnabled ?? true,
    orderClosureReason: initial?.orderClosureReason ?? '',
    featured: initial?.featured ?? false,
    promotionalLabel: initial?.promotionalLabel ?? '',
    promotionalCategoryIds: initial?.promotionalCategoryIds?.join(', ') ?? '',
    merchandisingTags: initial?.merchandisingTags?.join('\n') ?? '',
    specialItem: initial?.specialItem ?? false,
    displayOrder: initial?.displayOrder ?? 0,
    allergenStatus: initial?.allergenInformation?.status ?? 'unknown',
    allergenItems: initial?.allergenInformation?.items?.join('\n') ?? '',
    storageInstructions: initial?.storageInstructions ?? '',
    preparationInstructions: initial?.preparationInstructions ?? '',
    consumptionInstructions: initial?.consumptionInstructions ?? '',
    seasonalEnabled: Boolean(initial?.seasonalAvailability),
    seasonalStart: initial?.seasonalAvailability?.startDate ?? '',
    seasonalEnd: initial?.seasonalAvailability?.endDate ?? '',
    imageAssetId: initial?.images?.[0]?.assetId ?? '',
    imageAltText: initial?.images?.[0]?.altText ?? '',
    imageFormat: initial?.images?.[0]?.format ?? '',
    imageWidth: initial?.images?.[0]?.width ?? '',
    imageHeight: initial?.images?.[0]?.height ?? '',
  }));
  const change = (key, value) => {
    setError(null);
    creating.reset();
    updating.reset();
    setValues((v) => ({ ...v, [key]: value }));
  };
  function cancelEditor() {
    if (stagedImage?.asset?.assetId) void discardImage(stagedImage.asset.assetId);
    if (stagedImage?.objectUrl) URL.revokeObjectURL(stagedImage.objectUrl);
    onCancel();
  }
  async function submit(e) {
    e.preventDefault();
    const requestedMode = e.nativeEvent.submitter?.value ?? 'draft';
    setError('');
    if (!values.name.trim() || !values.categoryId) {
      setError('Enter a product name and choose a primary category before creating the draft.');
      document.getElementById(!values.name.trim() ? 'product-name' : 'product-category')?.focus();
      return;
    }
    if (!values.orderAcceptanceEnabled && values.orderClosureReason.trim().length < 3) {
      setError(
        'Enter an order closure reason with at least 3 characters, or enable order acceptance.',
      );
      document.getElementById('product-order-closure')?.focus();
      return;
    }
    const body = { ...values, displayOrder: Number(values.displayOrder) };
    const fixedSlot = { breakfast: 'morning', lunch: 'noon', dinner: 'evening' }[
      body.orderingPolicy
    ];
    if (fixedSlot) body.allowedDeliverySlots = [fixedSlot];
    body.promotionalCategoryIds = body.promotionalCategoryIds
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    body.merchandisingTags = body.merchandisingTags
      .split('\n')
      .map((value) => value.trim())
      .filter(Boolean);
    body.allergenInformation = {
      status: body.allergenStatus,
      items:
        body.allergenStatus === 'declared'
          ? body.allergenItems
              .split('\n')
              .map((value) => value.trim())
              .filter(Boolean)
          : [],
    };
    if (body.seasonalEnabled) {
      body.seasonalAvailability = { startDate: body.seasonalStart, endDate: body.seasonalEnd };
    } else if (current) {
      body.seasonalAvailability = null;
    } else {
      delete body.seasonalAvailability;
    }
    for (const key of [
      'allergenStatus',
      'allergenItems',
      'seasonalEnabled',
      'seasonalStart',
      'seasonalEnd',
      'imageAssetId',
      'imageAltText',
      'imageFormat',
      'imageWidth',
      'imageHeight',
    ])
      delete body[key];
    delete body.images;
    if (!current) {
      for (const key of ['shortDescription', 'description', 'promotionalLabel']) {
        if (!body[key]) delete body[key];
      }
    }
    if (body.orderAcceptanceEnabled) delete body.orderClosureReason;
    try {
      let saved;
      if (!current && requestedMode === 'publish') {
        if (
          body.dietaryClassification === 'unknown' ||
          body.allergenInformation.status !== 'declared'
        ) {
          setError(
            'Choose a dietary classification and complete the allergen assessment before publishing.',
          );
          return;
        }
        const variants = sizes.map((size, index) => {
          const pricePaise = inrToPaise(size.price);
          const composition = (size.composition ?? []).map((row) => ({
            ingredientId: row.ingredientId,
            amount: row.rawAmount,
            unit: row.rawUnit,
          }));
          if (
            !size.amount ||
            composition.length === 0 ||
            composition.some((row) => !row.ingredientId || !row.amount) ||
            pricePaise === null
          ) {
            throw new Error(
              `Complete size ${index + 1}: quantity, price and at least one complete ingredient requirement are needed.`,
            );
          }
          if (new Set(composition.map((row) => row.ingredientId)).size !== composition.length) {
            throw new Error(`Size ${index + 1} contains the same ingredient more than once.`);
          }
          return {
            name: `${size.amount} ${size.unit}`,
            amount: size.amount,
            unit: size.unit,
            pricePaise,
            composition,
          };
        });
        saved = await publishProduct({ ...body, variants, idempotencyKey }).unwrap();
      } else {
        saved = await (
          current ? update({ id: current.id, version, ...body }) : create(body)
        ).unwrap();
      }
      if (!saved?.id || !Number.isSafeInteger(saved.version)) {
        setError(
          'The server response did not include the saved product identifier and version. Inspect Products before attempting another create.',
        );
        return;
      }
      setSavedResource(saved);
      setVersion(saved.version);
      let finalResource = saved;
      if (stagedImage?.asset?.assetId) {
        try {
          const attached = await attachImage({
            assetId: stagedImage.asset.assetId,
            resourceType: 'product',
            resourceId: saved.id,
            version: saved.version,
            altText: values.imageAltText,
          }).unwrap();
          finalResource = {
            ...saved,
            version: attached.version,
            images: [
              attached.image,
              ...(saved.images ?? []).filter((image) => image.assetId !== attached.image.assetId),
            ],
          };
          setStagedImage(null);
          setRemoveSavedImage(false);
        } catch (attachmentError) {
          if (attachmentError?.code === 'CATALOG_CONFLICT' || attachmentError?.status === 409) {
            try {
              const latest = await loadLatestProduct(saved.id, true).unwrap();
              setSavedResource(latest);
              setVersion(latest.version);
              setAttachmentConflict({
                latest,
                imageChanged:
                  (latest.images?.[0]?.assetId ?? null) !== (saved.images?.[0]?.assetId ?? null),
              });
            } catch {
              setError({
                message:
                  'The product saved, but its image could not be attached because its version changed. The selected upload is preserved. Refresh the product before retrying.',
              });
              return;
            }
          }
          setError({
            status: attachmentError.status,
            code: attachmentError.code,
            requestId: attachmentError.requestId,
            message: `Product saved; the image was not attached. The selected upload is preserved. Review the latest product and explicitly retry attachment. ${attachmentError.message ?? ''}`,
          });
          return;
        }
      } else if (removeSavedImage && current?.images?.[0]?.assetId) {
        try {
          const removed = await removeImage({
            assetId: current.images[0].assetId,
            resourceType: 'product',
            resourceId: saved.id,
            version: saved.version,
          }).unwrap();
          finalResource = {
            ...saved,
            version: removed.version,
            images: (saved.images ?? []).slice(1),
          };
          setRemoveSavedImage(false);
        } catch (attachmentError) {
          setError({
            status: attachmentError.status,
            code: attachmentError.code,
            requestId: attachmentError.requestId,
            message: `Product saved; its existing image could not be removed. The previous image remains attached. ${attachmentError.message ?? ''}`,
          });
          return;
        }
      }
      onComplete(finalResource);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="catalog-form" onSubmit={submit}>
      <h2>{current ? 'Product information' : 'Create product draft'}</h2>
      <CatalogImageField
        label="Product image"
        image={current?.images?.[0] ?? initial?.images?.[0]}
        stagedImage={stagedImage}
        onStage={setStagedImage}
        removeSavedImage={removeSavedImage}
        onRemoveSavedImage={setRemoveSavedImage}
        altText={values.imageAltText}
        onAltTextChange={(value) => change('imageAltText', value)}
        onUploadState={setImageUploadPending}
        disabled={creating.isLoading || updating.isLoading || publishing.isLoading}
      />
      {attachmentConflict && stagedImage?.asset?.assetId && (
        <section
          className="catalog-conflict-reconcile"
          aria-labelledby="product-image-conflict-title"
        >
          <h3 id="product-image-conflict-title">Review the latest product image</h3>
          <p>
            {attachmentConflict.imageChanged
              ? 'Another administrator changed the product image. Retrying will replace the currently attached image only after your confirmation.'
              : 'The product version changed. The latest version is loaded; you can retry attaching your selected image.'}
          </p>
          <Button
            type="button"
            disabled={attachingProductImage.isLoading}
            onClick={async () => {
              try {
                const attached = await attachImage({
                  assetId: stagedImage.asset.assetId,
                  resourceType: 'product',
                  resourceId: attachmentConflict.latest.id,
                  version: attachmentConflict.latest.version,
                  altText: values.imageAltText,
                }).unwrap();
                const reconciled = {
                  ...attachmentConflict.latest,
                  version: attached.version,
                  images: [
                    attached.image,
                    ...(attachmentConflict.latest.images ?? []).filter(
                      (image) => image.assetId !== attached.image.assetId,
                    ),
                  ],
                };
                setSavedResource(reconciled);
                setVersion(attached.version);
                setStagedImage(null);
                setAttachmentConflict(null);
                setError('');
                onComplete(reconciled);
              } catch (retryError) {
                setError(retryError);
                if (retryError?.status === 409) {
                  try {
                    const latest = await loadLatestProduct(
                      attachmentConflict.latest.id,
                      true,
                    ).unwrap();
                    setAttachmentConflict({
                      latest,
                      imageChanged:
                        (latest.images?.[0]?.assetId ?? null) !==
                        (attachmentConflict.latest.images?.[0]?.assetId ?? null),
                    });
                    setSavedResource(latest);
                    setVersion(latest.version);
                  } catch {
                    /* keep the previous conflict details and staged upload */
                  }
                }
              }
            }}
          >
            {attachmentConflict.imageChanged
              ? 'Replace latest image with selected image'
              : 'Retry image attachment'}
          </Button>
        </section>
      )}
      {!current && (
        <p className="field-help">
          A product starts as an inactive draft. Add and activate a variant with ingredient
          composition before publishing it.
        </p>
      )}
      <Field
        id="product-name"
        label="Product name (required)"
        value={values.name}
        maxLength={150}
        required
        onChange={(e) => change('name', e.target.value)}
      />
      <label className="field" htmlFor="product-category">
        Primary category
        <select
          id="product-category"
          required
          value={values.categoryId}
          onChange={(e) => change('categoryId', e.target.value)}
        >
          <option value="">Choose a category</option>
          {categories.data?.items?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {!initial && (
        <fieldset className="catalog-section">
          <legend>Sizes and prices</legend>
          <p className="field-help">
            Enter prices in rupees. Ingredient amounts are the raw quantity needed for each sellable
            size.
          </p>
          {sizes.map((size, index) => (
            <div className="catalog-size-row" key={index}>
              <Field
                label="Pack amount"
                value={size.amount}
                onChange={(e) =>
                  setSizes((all) =>
                    all.map((row, i) => (i === index ? { ...row, amount: e.target.value } : row)),
                  )
                }
              />
              <label className="field">
                Pack unit
                <select
                  value={size.unit}
                  onChange={(e) =>
                    setSizes((all) =>
                      all.map((row, i) => (i === index ? { ...row, unit: e.target.value } : row)),
                    )
                  }
                >
                  {['g', 'kg', 'ml', 'L', 'each', 'serving'].map((unit) => (
                    <option key={unit}>{unit}</option>
                  ))}
                </select>
              </label>
              <Field
                label="Price (INR)"
                inputMode="decimal"
                value={size.price}
                onChange={(e) =>
                  setSizes((all) =>
                    all.map((row, i) => (i === index ? { ...row, price: e.target.value } : row)),
                  )
                }
              />
              <fieldset className="metadata-fieldset catalog-composition-fieldset">
                <legend>Raw ingredients for this size</legend>
                <p className="field-help">
                  Enter the raw input needed for one sellable pack. Add each ingredient once.
                </p>
                {(size.composition ?? []).map((row, compositionIndex) => (
                  <div className="catalog-composition-row" key={compositionIndex}>
                    <label className="field">
                      Ingredient
                      <select
                        value={row.ingredientId}
                        onChange={(e) =>
                          setSizes((all) =>
                            all.map((item, i) =>
                              i !== index
                                ? item
                                : {
                                    ...item,
                                    composition: item.composition.map((entry, j) =>
                                      j === compositionIndex
                                        ? { ...entry, ingredientId: e.target.value }
                                        : entry,
                                    ),
                                  },
                            ),
                          )
                        }
                      >
                        <option value="">Choose active ingredient</option>
                        {ingredients.data?.items?.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <Field
                      label="Raw ingredient amount"
                      value={row.rawAmount}
                      onChange={(e) =>
                        setSizes((all) =>
                          all.map((item, i) =>
                            i !== index
                              ? item
                              : {
                                  ...item,
                                  composition: item.composition.map((entry, j) =>
                                    j === compositionIndex
                                      ? { ...entry, rawAmount: e.target.value }
                                      : entry,
                                  ),
                                },
                          ),
                        )
                      }
                    />
                    <label className="field">
                      Raw unit
                      <select
                        value={row.rawUnit}
                        onChange={(e) =>
                          setSizes((all) =>
                            all.map((item, i) =>
                              i !== index
                                ? item
                                : {
                                    ...item,
                                    composition: item.composition.map((entry, j) =>
                                      j === compositionIndex
                                        ? { ...entry, rawUnit: e.target.value }
                                        : entry,
                                    ),
                                  },
                            ),
                          )
                        }
                      >
                        {['g', 'kg', 'ml', 'L', 'each'].map((unit) => (
                          <option key={unit}>{unit}</option>
                        ))}
                      </select>
                    </label>
                    <Button
                      type="button"
                      variant="secondary"
                      className="catalog-icon-button"
                      aria-label={`Remove ingredient ${compositionIndex + 1}`}
                      title="Remove ingredient"
                      onClick={() =>
                        setSizes((all) =>
                          all.map((item, i) =>
                            i !== index
                              ? item
                              : {
                                  ...item,
                                  composition: item.composition.filter(
                                    (_entry, j) => j !== compositionIndex,
                                  ),
                                },
                          ),
                        )
                      }
                    >
                      <Trash2 aria-hidden="true" size={17} />
                    </Button>
                  </div>
                ))}
                <div className="catalog-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={(size.composition ?? []).length >= 50}
                    onClick={() =>
                      setSizes((all) =>
                        all.map((item, i) =>
                          i !== index
                            ? item
                            : {
                                ...item,
                                composition: [
                                  ...item.composition,
                                  { ingredientId: '', rawAmount: '', rawUnit: 'g' },
                                ],
                              },
                        ),
                      )
                    }
                  >
                    Add ingredient
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => setInlineIngredientForSize(index)}
                  >
                    Create ingredient here
                  </Button>
                </div>
              </fieldset>
              <Button
                type="button"
                variant="secondary"
                onClick={() => setSizes((all) => all.filter((_row, i) => i !== index))}
                disabled={sizes.length < 2}
              >
                Remove size
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            onClick={() =>
              setSizes((all) => [
                ...all,
                {
                  amount: '',
                  unit: 'g',
                  price: '',
                  composition: [{ ingredientId: '', rawAmount: '', rawUnit: 'g' }],
                },
              ])
            }
            disabled={sizes.length >= 5}
          >
            Add another size
          </Button>
        </fieldset>
      )}
      {inlineIngredientForSize !== null && (
        <Dialog
          title="Create ingredient for this product"
          description="The ingredient is saved separately and starts inactive. Activate it explicitly before it can be used in a published product."
          onCancel={() => {
            setInlineIngredientForSize(null);
            setCreatedInlineIngredient(null);
            setInlineIngredientError(null);
          }}
        >
          {createdInlineIngredient ? (
            <>
              <p>{createdInlineIngredient.name} is saved as inactive.</p>
              <ErrorNotice error={inlineIngredientError} />
              <Button
                type="button"
                disabled={
                  createdInlineIngredient.status === 'active' || ingredientStatusResult.isLoading
                }
                onClick={async () => {
                  try {
                    setInlineIngredientError(null);
                    const activated = await setIngredientStatus({
                      id: createdInlineIngredient.id,
                      version: createdInlineIngredient.version,
                      status: 'active',
                    }).unwrap();
                    setSizes((all) =>
                      all.map((item, i) =>
                        i !== inlineIngredientForSize
                          ? item
                          : {
                              ...item,
                              composition: [
                                ...item.composition,
                                {
                                  ingredientId: activated.id,
                                  rawAmount: '',
                                  rawUnit: activated.baseUnit,
                                },
                              ],
                            },
                      ),
                    );
                    setInlineIngredientForSize(null);
                    setCreatedInlineIngredient(null);
                  } catch (activationError) {
                    setInlineIngredientError(activationError);
                  }
                }}
              >
                Activate and add ingredient
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setInlineIngredientForSize(null);
                  setCreatedInlineIngredient(null);
                }}
              >
                Keep inactive and return
              </Button>
            </>
          ) : (
            <IngredientEditor
              initial={null}
              onClose={() => setInlineIngredientForSize(null)}
              onSaved={(ingredient) => setCreatedInlineIngredient(ingredient)}
            />
          )}
        </Dialog>
      )}
      <fieldset className="metadata-fieldset">
        <legend>Delivery slots</legend>
        {['morning', 'noon', 'evening'].map((slot) => (
          <label className="check-field" key={slot}>
            <input
              type="checkbox"
              checked={values.allowedDeliverySlots.includes(slot)}
              disabled={values.orderingPolicy !== 'regular'}
              onChange={(event) =>
                change(
                  'allowedDeliverySlots',
                  event.target.checked
                    ? [...values.allowedDeliverySlots, slot]
                    : values.allowedDeliverySlots.filter((value) => value !== slot),
                )
              }
            />
            {slot}
          </label>
        ))}
        {values.orderingPolicy !== 'regular' && (
          <span className="field-help">
            The selected meal policy requires its matching single slot.
          </span>
        )}
      </fieldset>
      <label className="field">
        Product type
        <select value={values.type} onChange={(e) => change('type', e.target.value)}>
          {[
            'meal',
            'ingredient_kit',
            'prepared_ingredient',
            'cut_fruit',
            'batter',
            'ready_to_eat',
          ].map((x) => (
            <option key={x} value={x}>
              {productTypeLabels[x]}
            </option>
          ))}
        </select>
      </label>
      <label className="field" htmlFor="product-dietary-classification">
        Dietary classification
        <select
          id="product-dietary-classification"
          value={values.dietaryClassification}
          onChange={(e) => change('dietaryClassification', e.target.value)}
        >
          {['unknown', 'vegetarian', 'non_vegetarian', 'egg', 'vegan'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <span className="field-help">
          A known dietary classification is required before activation.
        </span>
      </label>
      <label className="field">
        Ordering policy
        <select
          value={values.orderingPolicy}
          onChange={(e) => change('orderingPolicy', e.target.value)}
        >
          {['regular', 'breakfast', 'lunch', 'dinner'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <Field
        label="Short description"
        value={values.shortDescription}
        maxLength={500}
        onChange={(e) => change('shortDescription', e.target.value)}
      />
      <details className="catalog-advanced">
        <summary>Additional display settings</summary>
        <Field
          label="Display position"
          type="number"
          min="0"
          max="1000000"
          value={values.displayOrder}
          onChange={(e) => change('displayOrder', e.target.value)}
          helpText="Lower numbers appear first in the customer product list. Equal positions use a stable tie-breaker."
        />
      </details>
      <Field
        label="Promotional label"
        value={values.promotionalLabel}
        maxLength={100}
        onChange={(e) => change('promotionalLabel', e.target.value)}
      />
      <Field
        label="Promotional category IDs (comma separated)"
        value={values.promotionalCategoryIds}
        onChange={(e) => change('promotionalCategoryIds', e.target.value)}
        helpText="Use supported category identifiers; the primary category cannot also be listed."
      />
      <label className="field">
        Merchandising tags
        <textarea
          rows="3"
          maxLength={900}
          value={values.merchandisingTags}
          onChange={(e) => change('merchandisingTags', e.target.value)}
        />
      </label>
      <label className="check-field">
        <input
          type="checkbox"
          checked={values.specialItem}
          onChange={(e) => change('specialItem', e.target.checked)}
        />{' '}
        Special item
      </label>
      <label className="check-field">
        <input
          type="checkbox"
          checked={values.orderAcceptanceEnabled}
          onChange={(e) => change('orderAcceptanceEnabled', e.target.checked)}
        />{' '}
        Accept orders for this product
      </label>
      {!values.orderAcceptanceEnabled && (
        <Field
          id="product-order-closure"
          label="Order closure reason (at least 3 characters)"
          value={values.orderClosureReason}
          maxLength={240}
          onChange={(e) => change('orderClosureReason', e.target.value)}
        />
      )}
      <label className="field">
        Allergen declaration
        <select
          value={values.allergenStatus}
          onChange={(e) => change('allergenStatus', e.target.value)}
        >
          <option value="unknown">Unknown</option>
          <option value="declared">Declared</option>
        </select>
      </label>
      {values.allergenStatus === 'declared' && (
        <label className="field">
          Allergen items, one per line
          <textarea
            rows="3"
            maxLength={1400}
            value={values.allergenItems}
            onChange={(e) => change('allergenItems', e.target.value)}
          />
        </label>
      )}
      <Field
        label="Storage instructions"
        value={values.storageInstructions}
        maxLength={1000}
        onChange={(e) => change('storageInstructions', e.target.value)}
      />
      <Field
        label="Preparation instructions"
        value={values.preparationInstructions}
        maxLength={1000}
        onChange={(e) => change('preparationInstructions', e.target.value)}
      />
      <Field
        label="Consumption instructions"
        value={values.consumptionInstructions}
        maxLength={1000}
        onChange={(e) => change('consumptionInstructions', e.target.value)}
      />
      <label className="check-field">
        <input
          type="checkbox"
          checked={values.seasonalEnabled}
          onChange={(e) => change('seasonalEnabled', e.target.checked)}
        />{' '}
        Limit to seasonal dates
      </label>
      {values.seasonalEnabled && (
        <div className="catalog-filters">
          <Field
            label="Season starts"
            type="date"
            value={values.seasonalStart}
            onChange={(e) => change('seasonalStart', e.target.value)}
          />
          <Field
            label="Season ends"
            type="date"
            value={values.seasonalEnd}
            onChange={(e) => change('seasonalEnd', e.target.value)}
          />
        </div>
      )}
      <Field
        label="Description"
        value={values.description}
        maxLength={5000}
        onChange={(e) => change('description', e.target.value)}
      />
      <label className="check-field">
        <input
          type="checkbox"
          checked={values.featured}
          onChange={(e) => change('featured', e.target.checked)}
        />{' '}
        Featured
      </label>
      <ErrorNotice error={error || creating.error || updating.error} />
      {isCatalogConflict(error || creating.error || updating.error) && currentProduct.data && (
        <div className="catalog-conflict-reconcile">
          <p>
            Server version {currentProduct.data.version} is loaded. Your form values remain
            unchanged. Review the latest product before deliberately using its version.
          </p>
          <Button
            type="button"
            onClick={() => {
              setVersion(currentProduct.data.version);
              setError(null);
              updating.reset();
            }}
          >
            Keep my edits and use server version {currentProduct.data.version}
          </Button>
        </div>
      )}
      <div className="catalog-actions">
        <Button
          type="submit"
          value="draft"
          disabled={
            creating.isLoading || updating.isLoading || publishing.isLoading || imageUploadPending
          }
        >
          {current ? 'Save product' : 'Save draft'}
        </Button>
        {!current && (
          <Button
            type="submit"
            value="publish"
            disabled={
              creating.isLoading ||
              updating.isLoading ||
              publishing.isLoading ||
              imageUploadPending ||
              ingredients.isLoading ||
              Boolean(ingredients.error)
            }
          >
            {publishing.isLoading ? 'Publishing…' : 'Publish product'}
          </Button>
        )}
        <Button type="button" onClick={cancelEditor}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ProductList() {
  const [query, setQuery] = useState({ page: 1, limit: pageSize });
  const result = useListProductsQuery(query);
  const categories = useListCategoriesQuery({ page: 1, limit: 100 });
  const categoryNames = new Map(
    (categories.data?.items ?? []).map((category) => [category.id, category.name]),
  );
  return (
    <ManagementList
      title="Products"
      subtitle="Manage product drafts, variants, classifications and customer availability."
      kind="products"
      query={query}
      setQuery={setQuery}
      data={result.currentData?.items}
      pagination={result.currentData?.pagination}
      loading={result.isLoading || (result.isFetching && !result.currentData)}
      error={result.error}
      onRetry={result.refetch}
      action={
        <Link className="button button-primary" to="/catalog/products/new">
          Add product
        </Link>
      }
      children={{
        headers: (
          <>
            <th scope="col">Image</th>
            <th scope="col">Name</th>
            <th scope="col">Category</th>
            <th scope="col">Type</th>
            <th scope="col">Status</th>
            <th scope="col">Variants</th>
          </>
        ),
        rows: result.currentData?.items?.map((p) => (
          <tr key={p.id}>
            <td>
              {p.images?.[0]?.assetId ? (
                <img
                  className="catalog-list-image"
                  src={`${apiBaseUrl}/api/v1/admin/catalog/media/${p.images[0].assetId}`}
                  alt={p.images[0].altText || ''}
                  crossOrigin="use-credentials"
                  onError={(event) => {
                    event.currentTarget.hidden = true;
                  }}
                />
              ) : (
                <span className="catalog-image-placeholder" aria-label="No product image">
                  —
                </span>
              )}
            </td>
            <th scope="row">
              <Link to={`/catalog/products/${p.id}`}>{p.name}</Link>
            </th>
            <td>
              {p.category?.name ??
                categoryNames.get(p.categoryId) ??
                'Category details unavailable'}
            </td>
            <td>{productTypeLabels[p.type] ?? p.type}</td>
            <td>
              <Status value={p.status} />
            </td>
            <td>{p.variants?.length ?? 0}</td>
          </tr>
        )),
      }}
    />
  );
}

function VariantEditor({ product, variant, close }) {
  const [create, creating] = useCreateVariantMutation();
  const [update, updating] = useUpdateVariantMutation();
  const ingredients = useListIngredientsQuery({ page: 1, limit: 100 });
  const initial = variant ?? {};
  const [name, setName] = useState(initial.name ?? '');
  const [amount, setAmount] = useState(initial.quantity?.amount ?? '');
  const [unit, setUnit] = useState(initial.quantity?.unit ?? 'g');
  const [sku, setSku] = useState(initial.sku ?? '');
  const [displayOrder, setDisplayOrder] = useState(initial.displayOrder ?? 0);
  const [orderAcceptanceEnabled, setOrderAcceptanceEnabled] = useState(
    initial.orderAcceptanceEnabled ?? true,
  );
  const [orderClosureReason, setOrderClosureReason] = useState(initial.orderClosureReason ?? '');
  const [price, setPrice] = useState(
    initial.pricePaise == null ? '' : String((initial.pricePaise / 100).toFixed(2)),
  );
  const [composition, setComposition] = useState(
    initial.composition?.map((x) => ({
      ingredientId: x.ingredientId,
      amount: String(x.quantityBaseUnits),
    })) ?? [],
  );
  const [error, setError] = useState('');
  const [parentVersion, setParentVersion] = useState(product.version);
  async function submit(e) {
    e.preventDefault();
    setError('');
    const pricePaise = inrToPaise(price);
    if (pricePaise === null) {
      setError('Enter a valid INR amount with up to two decimal places (₹0.01 to ₹100,000).');
      return;
    }
    const incompleteComposition = composition.find((row) => !row.ingredientId || !row.amount);
    if (incompleteComposition) {
      setError(
        'Choose an ingredient and enter a positive amount for every composition row, or remove the incomplete row.',
      );
      return;
    }
    const ingredientIds = composition.map((row) => row.ingredientId);
    if (new Set(ingredientIds).size !== ingredientIds.length) {
      setError('Each ingredient can appear only once in a variant composition.');
      return;
    }
    if (
      composition.some(
        (row) => !/^[1-9]\d*$/u.test(row.amount) || !Number.isSafeInteger(Number(row.amount)),
      )
    ) {
      setError(
        'Composition amounts must be positive whole amounts in each ingredient’s canonical unit.',
      );
      return;
    }
    const body = {
      name,
      amount,
      unit,
      pricePaise,
      ...(sku.trim() ? { sku: sku.trim() } : {}),
      displayOrder: Number(displayOrder),
      orderAcceptanceEnabled,
      ...(!orderAcceptanceEnabled ? { orderClosureReason } : {}),
      composition: composition.map((x) => ({
        ingredientId: x.ingredientId,
        amount: x.amount,
        unit: ingredients.data?.items?.find((item) => item.id === x.ingredientId)?.baseUnit,
      })),
    };
    try {
      const args = { id: product.id, version: parentVersion, ...body };
      const saved = await (
        variant ? update({ ...args, variantId: variant.id }) : create(args)
      ).unwrap();
      close(saved);
    } catch (err) {
      setError(err);
    }
  }
  return (
    <form className="catalog-form panel" onSubmit={submit}>
      <h2>{variant ? 'Edit variant' : 'Add variant'}</h2>
      <p className="field-help">
        A variant is created inactive. Its composition and status are saved as separate versioned
        operations.
      </p>
      <Field
        label="Variant name"
        value={name}
        maxLength={100}
        required
        onChange={(e) => setName(e.target.value)}
      />
      <Field label="Quantity" value={amount} required onChange={(e) => setAmount(e.target.value)} />
      <label className="field">
        Unit
        <select value={unit} onChange={(e) => setUnit(e.target.value)}>
          {['mg', 'g', 'kg', 'uL', 'ml', 'L', 'each', 'serving'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <Field
        label="SKU (optional)"
        value={sku}
        maxLength={64}
        onChange={(e) => setSku(e.target.value)}
      />
      <Field
        label="Variant display order"
        type="number"
        min="0"
        max="1000000"
        value={displayOrder}
        onChange={(e) => setDisplayOrder(e.target.value)}
      />
      <label className="check-field">
        <input
          type="checkbox"
          checked={orderAcceptanceEnabled}
          onChange={(e) => setOrderAcceptanceEnabled(e.target.checked)}
        />{' '}
        Accept orders for this variant
      </label>
      {!orderAcceptanceEnabled && (
        <Field
          label="Order closure reason (at least 3 characters)"
          value={orderClosureReason}
          maxLength={240}
          onChange={(e) => setOrderClosureReason(e.target.value)}
        />
      )}
      <Field
        label="Price (INR)"
        inputMode="decimal"
        value={price}
        required
        onChange={(e) => setPrice(e.target.value)}
        helpText="Enter rupees; the request sends exact integer paise."
      />
      <h3>Ingredient composition</h3>
      <p className="field-help">
        Enter a positive whole amount using the selected ingredient’s canonical base unit (mg, uL or
        each). No unit conversion is performed.
      </p>
      {ingredients.isLoading && <p role="status">Loading ingredients…</p>}
      {ingredients.error && (
        <>
          <ErrorNotice error={ingredients.error} />
          <Button type="button" onClick={ingredients.refetch}>
            Retry loading ingredients
          </Button>
        </>
      )}
      {composition.map((row, index) => (
        <div className="composition-row" key={index}>
          <label className="field">
            Ingredient
            <select
              value={row.ingredientId}
              onChange={(e) => {
                setComposition((list) =>
                  list.map((item, i) =>
                    i === index ? { ...item, ingredientId: e.target.value } : item,
                  ),
                );
              }}
            >
              <option value="">Choose ingredient</option>
              {ingredients.data?.items?.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} ({i.baseUnit})
                </option>
              ))}
            </select>
          </label>
          <span className="field-help">
            Unit:{' '}
            {ingredients.data?.items?.find((item) => item.id === row.ingredientId)?.baseUnit ??
              'select an ingredient'}
          </span>
          <Field
            label="Amount in canonical units"
            value={row.amount}
            onChange={(e) =>
              setComposition((list) =>
                list.map((item, i) => (i === index ? { ...item, amount: e.target.value } : item)),
              )
            }
          />
          <Button
            type="button"
            onClick={() => setComposition((list) => list.filter((_, i) => i !== index))}
          >
            Remove
          </Button>
        </div>
      ))}
      <Button
        type="button"
        onClick={() =>
          setComposition((list) => [...list, { ingredientId: '', amount: '', unit: '' }])
        }
        disabled={composition.length >= 50 || ingredients.isLoading || Boolean(ingredients.error)}
      >
        Add ingredient
      </Button>
      <ErrorNotice error={error || creating.error || updating.error} />
      {isCatalogConflict(error || creating.error || updating.error) &&
        product.version !== parentVersion && (
          <div className="catalog-conflict-reconcile">
            <p>
              Server product version {product.version} is loaded. Your variant and composition edits
              remain unchanged.
            </p>
            <Button
              type="button"
              onClick={() => {
                setParentVersion(product.version);
                setError(null);
                creating.reset();
                updating.reset();
              }}
            >
              Keep my edits and use product version {product.version}
            </Button>
          </div>
        )}
      <div className="catalog-actions">
        <Button
          type="submit"
          disabled={
            creating.isLoading ||
            updating.isLoading ||
            (composition.length > 0 && (ingredients.isLoading || Boolean(ingredients.error)))
          }
        >
          Save variant
        </Button>
        <Button type="button" onClick={() => close()}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ProductDetail() {
  const { id } = useParams();
  const location = useLocation();
  const result = useGetProductQuery(id);
  const category = useGetCategoryQuery(result.data?.categoryId, { skip: !result.data?.categoryId });
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [status] = useSetProductStatusMutation();
  const [archive] = useArchiveProductMutation();
  const [vstatus] = useSetVariantStatusMutation();
  const [varchive] = useArchiveVariantMutation();
  const [editVariant, setEditVariant] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [confirmation, setConfirmation] = useState(null);
  const [confirmPending, setConfirmPending] = useState(false);
  const [success, setSuccess] = useState(location.state?.catalogNotice ?? '');
  function setProductLifecycle(next) {
    const product = result.data;
    setConfirmation({
      title: next === 'active' ? 'Publish product' : 'Deactivate product',
      resourceName: product.name,
      description:
        next === 'active'
          ? 'Publication requires a known dietary classification, an active category path, and an active variant with composition using active ingredients.'
          : 'The product will no longer be eligible for the public catalog.',
      confirmLabel: next === 'active' ? 'Publish product' : 'Deactivate product',
      run: () => status({ id: product.id, version: product.version, status: next }).unwrap(),
      success: `Product ${product.name} ${next === 'active' ? 'published' : 'deactivated'}.`,
    });
  }
  function setVariantLifecycle(variant) {
    const next = variant.status === 'active' ? 'inactive' : 'active';
    const product = result.data;
    setConfirmation({
      title: `${next === 'active' ? 'Activate' : 'Deactivate'} variant`,
      resourceName: `${product.name} — ${variant.name}`,
      description:
        next === 'active'
          ? 'An active variant requires a non-empty composition referencing valid ingredients.'
          : 'The last active variant of an active product cannot be deactivated. Deactivate the product first if needed.',
      confirmLabel: `${next === 'active' ? 'Activate' : 'Deactivate'} variant`,
      run: () =>
        vstatus({
          id: product.id,
          variantId: variant.id,
          version: product.version,
          status: next,
        }).unwrap(),
      success: `Variant ${variant.name} ${next === 'active' ? 'activated' : 'deactivated'}.`,
    });
  }
  function archiveProductResource() {
    const product = result.data;
    setConfirmation({
      title: 'Archive product',
      resourceName: product.name,
      description: 'This is a soft archive and cannot be restored.',
      confirmLabel: 'Archive product',
      destructive: true,
      run: () => archive({ id: product.id, version: product.version }).unwrap(),
      success: `Product ${product.name} archived.`,
    });
  }
  function archiveProductVariant(variant) {
    const product = result.data;
    setConfirmation({
      title: 'Archive variant',
      resourceName: `${product.name} — ${variant.name}`,
      description:
        'This is a soft archive and cannot be restored. The last active variant of an active product cannot be archived.',
      confirmLabel: 'Archive variant',
      destructive: true,
      run: () =>
        varchive({ id: product.id, variantId: variant.id, version: product.version }).unwrap(),
      success: `Variant ${variant.name} archived.`,
    });
  }
  async function confirmAction() {
    if (confirmPending || !confirmation) return;
    setConfirmPending(true);
    setActionError(null);
    try {
      await confirmation.run();
      setSuccess(confirmation.success);
      setConfirmation(null);
    } catch (error) {
      setActionError(error);
    } finally {
      setConfirmPending(false);
    }
  }
  if (result.isLoading)
    return (
      <p className="loading" role="status">
        Loading product…
      </p>
    );
  if (result.error)
    return (
      <>
        <Heading
          title={
            location.state?.catalogNotice
              ? 'Product saved; details unavailable'
              : 'Product unavailable'
          }
          subtitle="The product detail request failed. The preceding create or edit operation is reported separately below."
        />
        <SuccessNotice>{location.state?.catalogNotice}</SuccessNotice>
        <ErrorNotice error={result.error} />
        <Link to="/catalog/products">Return to the product list and inspect the saved record</Link>
      </>
    );
  const p = result.data;
  if (editing)
    return (
      <ProductForm
        initial={p}
        onComplete={(saved) => {
          setEditing(false);
          setSuccess(`Product ${saved.name} updated.`);
        }}
        onCancel={() => setEditing(false)}
      />
    );
  return (
    <>
      <Heading
        title={p.name}
        subtitle={`/${p.slug} · ${productTypeLabels[p.type] ?? p.type} · version ${p.version}`}
        action={
          <>
            <Button onClick={() => setEditing(true)}>Edit product</Button>
            <Button
              onClick={() => setProductLifecycle(p.status === 'active' ? 'inactive' : 'active')}
            >
              {p.status === 'active' ? 'Deactivate' : 'Publish'}
            </Button>
            <Button onClick={archiveProductResource}>Archive</Button>
          </>
        }
      />
      <SuccessNotice>{success}</SuccessNotice>
      {actionError && <ErrorNotice error={actionError} />}
      <section className="panel">
        <h2>Product information</h2>
        <dl className="product-facts">
          <div>
            <dt>Status</dt>
            <dd>
              <Status value={p.status} />
            </dd>
          </div>
          <div>
            <dt>Category</dt>
            <dd>
              {category.data?.name ??
                (category.isLoading ? 'Loading category…' : 'Category details unavailable')}
            </dd>
          </div>
          <div>
            <dt>Type</dt>
            <dd>{productTypeLabels[p.type] ?? p.type}</dd>
          </div>
          <div>
            <dt>Slug</dt>
            <dd>{p.slug}</dd>
          </div>
          <div>
            <dt>Short description</dt>
            <dd>{p.shortDescription || 'Not provided'}</dd>
          </div>
          <div>
            <dt>Dietary classification</dt>
            <dd>{p.dietaryClassification}</dd>
          </div>
          <div>
            <dt>Customer ordering</dt>
            <dd>{p.orderAcceptanceEnabled ? 'Enabled' : 'Closed'}</dd>
          </div>
          <div>
            <dt>Featured</dt>
            <dd>{p.featured ? 'Yes' : 'No'}</dd>
          </div>
        </dl>
        <h3>Description</h3>
        <p>{p.description || 'No description provided.'}</p>
        <h3>Allergen information</h3>
        <p>
          {p.allergenInformation?.status === 'declared'
            ? p.allergenInformation.items.join(', ') || 'No allergen items declared.'
            : 'Unknown'}
        </p>
        <h3>Product instructions</h3>
        <dl className="product-facts">
          <div>
            <dt>Storage</dt>
            <dd>{p.storageInstructions || 'Not provided'}</dd>
          </div>
          <div>
            <dt>Preparation</dt>
            <dd>{p.preparationInstructions || 'Not provided'}</dd>
          </div>
          <div>
            <dt>Consumption</dt>
            <dd>{p.consumptionInstructions || 'Not provided'}</dd>
          </div>
        </dl>
        <p className="field-help">
          Activation requires a known dietary classification, an active category path, and an active
          variant with composition referencing active ingredients.
        </p>
      </section>
      <div className="section-heading">
        <h2>Variants</h2>
        <Button onClick={() => setAdding(true)}>Add variant</Button>
      </div>
      {adding && (
        <VariantEditor
          product={p}
          close={(saved) => {
            setAdding(false);
            if (saved) setSuccess(`Variant ${saved.variants?.at(-1)?.name ?? 'saved'} created.`);
          }}
        />
      )}
      {editVariant && (
        <VariantEditor
          product={p}
          variant={editVariant}
          close={(saved) => {
            setEditVariant(null);
            if (saved) setSuccess(`Variant ${editVariant.name} updated.`);
          }}
        />
      )}
      {p.variants?.length ? (
        <div className="catalog-table-wrap">
          <table className="catalog-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Quantity</th>
                <th>Price</th>
                <th>State</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {p.variants.map((v) => (
                <tr key={v.id}>
                  <th>{v.name}</th>
                  <td>
                    {v.quantity?.amount} {v.quantity?.unit}
                  </td>
                  <td>{formatPaise(v.pricePaise)}</td>
                  <td>
                    <Status value={v.status} />
                    {v.archivedAt ? ' · archived' : ''}
                  </td>
                  <td className="row-actions">
                    <Button onClick={() => setEditVariant(v)} disabled={Boolean(v.archivedAt)}>
                      Edit
                    </Button>
                    <Button onClick={() => setVariantLifecycle(v)} disabled={Boolean(v.archivedAt)}>
                      {v.status === 'active' ? 'Deactivate' : 'Activate'}
                    </Button>
                    <Button
                      onClick={() => archiveProductVariant(v)}
                      disabled={Boolean(v.archivedAt)}
                    >
                      Archive
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty-state">
          <h2>No variants</h2>
          <p>Add a variant before this product can be activated.</p>
        </div>
      )}
      <ErrorNotice error={result.error} />
      <ConfirmationDialog
        config={confirmation}
        pending={confirmPending}
        error={actionError}
        onCancel={() => setConfirmation(null)}
        onConfirm={confirmAction}
      />
      <Link to="/catalog/products">Back to products</Link>
    </>
  );
}

export function CatalogPage({ kind }) {
  const navigate = useNavigate();
  if (kind === 'categories') return <Categories />;
  if (kind === 'ingredients') return <Ingredients />;
  if (kind === 'products') return <ProductList />;
  if (kind === 'product-new')
    return (
      <ProductForm
        onComplete={(product) =>
          navigate(`/catalog/products/${product.id}`, {
            state: {
              catalogNotice:
                product.status === 'active'
                  ? `Product ${product.name} was published${product.images?.length ? ' and its image was attached' : ''}.`
                  : `Draft ${product.name} was saved. Add or complete variants and composition before publishing.`,
            },
          })
        }
        onCancel={() => navigate('/catalog/products')}
      />
    );
  return <ProductDetail />;
}
