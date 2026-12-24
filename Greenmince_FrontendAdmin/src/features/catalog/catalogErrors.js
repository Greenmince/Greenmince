const businessMessages = {
  DUPLICATE_RESOURCE:
    'A catalog record with this name or slug already exists. Choose a different name.',
  SLUG_UNAVAILABLE: 'The backend could not create a unique slug. Change the name and try again.',
  CATEGORY_IN_USE:
    'This category has active products. Move or deactivate them before deactivating the category.',
  CATEGORY_HAS_CHILDREN:
    'This category has child categories. Reparent or archive those categories first.',
  CATEGORY_HAS_ACTIVE_CHILDREN:
    'Deactivate the active child categories before deactivating this category.',
  CATEGORY_PARENT_INVALID:
    'The selected parent category is missing or archived. Choose an available root category.',
  CATEGORY_PARENT_INACTIVE:
    'Activate the parent category before activating or assigning this category.',
  CATEGORY_HIERARCHY_INVALID:
    'The category hierarchy contains an invalid parent relationship. Review the parent category.',
  CATEGORY_DEPTH_EXCEEDED: 'Categories can have one child level under a root category.',
  INGREDIENT_IN_USE:
    'This ingredient is used by a sellable product variant. Update those products before changing its status.',
  RESOURCE_ARCHIVED: 'This record is archived and cannot be changed or restored.',
  RESOURCE_NOT_FOUND:
    'This catalog record could not be found. Refresh the list and select it again.',
  ROUTE_NOT_FOUND:
    'This catalog action is currently unavailable. Please try again or contact support.',
  PRECONDITION_REQUIRED:
    'This record needs a current version before it can be changed. Refresh the record and try again.',
  INVALID_PRECONDITION:
    'The record version was not accepted. Refresh the record before trying again.',
  CATALOG_CONFLICT:
    'Another administrator changed this record. Your edits are still here; review the latest record before saving again.',
  AUTH_CONTEXT_INVALID:
    'Your administrator security context expired. Sign in again before continuing.',
  CSRF_CONTEXT_INVALID:
    'The administrator security check expired. Refresh the page and retry the action.',
  CSRF_INVALID: 'The administrator security check failed. Refresh the page and retry the action.',
  AUTHENTICATION_FAILED:
    'Your administrator session is not valid. Sign in again before continuing.',
  SESSION_EXPIRED: 'Your administrator session expired. Sign in again before continuing.',
  ACCESS_TOKEN_EXPIRED: 'Your administrator session expired. Sign in again before continuing.',
  CREDENTIAL_VERSION_MISMATCH:
    'Your administrator session is no longer valid. Sign in again before continuing.',
  CATEGORY_REFERENCE_INVALID:
    'The selected category or one of its parents is not available for this product.',
  INGREDIENT_REFERENCE_INVALID:
    'The composition references a missing, archived, or inactive ingredient. Review the selected ingredients.',
  INGREDIENT_DIMENSION_MISMATCH:
    'The composition amount must use the selected ingredient’s canonical unit.',
  DUPLICATE_INGREDIENT: 'Each ingredient can appear only once in a variant composition.',
  INVALID_QUANTITY: 'Enter a positive supported quantity using the selected unit.',
  PRODUCT_NOT_SELLABLE:
    'A product must have an active variant with ingredient composition before it can be published.',
  VARIANT_NOT_SELLABLE:
    'This variant must have a valid non-empty composition with active ingredients before activation.',
  LAST_ACTIVE_VARIANT:
    'Deactivate the product before deactivating or archiving its last active variant.',
  DUPLICATE_CATEGORY_PLACEMENT:
    'The primary category cannot also be selected as a promotional category.',
  PRODUCT_TYPE_TRANSITION_INVALID:
    'This product type change is not supported for the current product and variant state.',
  DIETARY_CLASSIFICATION_REQUIRED:
    'Choose a known dietary classification before publishing this product.',
  VARIANT_LIMIT_REACHED: 'This product has reached its supported variant limit.',
  ORDERING_POLICY_SLOT_MISMATCH: 'Choose the delivery slot required by this ordering policy.',
  INVALID_DELIVERY_SLOTS: 'Choose unique supported delivery slots.',
};

const statusMessages = {
  401: 'Your administrator session expired. Sign in again before continuing.',
  403: 'Your administrator account is not allowed to perform this action.',
  404: 'This catalog record could not be found. Refresh the list and select it again.',
  409: 'The catalog rejected this change because the record or one of its dependencies conflicts with it.',
  428: 'Refresh this record to load its current version before saving.',
  429: 'Too many requests were made. Wait before trying again.',
};

export function mapCatalogError(error) {
  if (typeof error === 'string') return { message: error };
  const data = error?.data;
  const nested = data?.error;
  const code = error?.code ?? nested?.code ?? data?.code;
  const status = error?.status;
  const backendMessage =
    error?.message ?? nested?.message ?? data?.message ?? error?.error?.message;
  const requestId = error?.requestId ?? nested?.requestId ?? data?.requestId;

  if (status === 'FETCH_ERROR' || status === 'TIMEOUT_ERROR') {
    return {
      message:
        'The request outcome is unknown. Refresh the catalog and inspect the record before retrying; the action was not automatically repeated.',
      requestId,
      uncertain: true,
    };
  }
  if (status === 'PARSING_ERROR') {
    return {
      message:
        'The server response could not be read. Refresh the catalog and inspect the record before retrying.',
      requestId,
      uncertain: true,
    };
  }
  if (status === 'CUSTOM_ERROR') {
    return {
      message: 'The administrator session changed during this request. Refresh before continuing.',
    };
  }

  let message = businessMessages[code];
  let fields;
  if (!message && status === 400 && code === 'VALIDATION_ERROR') {
    message =
      backendMessage || 'Review the catalog fields and correct the values listed by the server.';
    const names = /^Invalid catalog request: ([A-Za-z0-9_, ]+)\.$/u.exec(message)?.[1];
    if (names)
      fields = names
        .split(',')
        .map((field) => field.trim())
        .filter(Boolean);
  }
  if (!message && typeof status === 'number') {
    message = statusMessages[status];
  }
  if (!message && typeof backendMessage === 'string' && backendMessage.trim() && status < 500) {
    message = backendMessage;
  }
  if (!message)
    message =
      'The catalog action could not be completed. Refresh and inspect the record before trying again.';
  return { message, code, requestId, retryAfter: error?.retryAfter, status, fields };
}

export function isCatalogConflict(error) {
  return (
    (typeof error === 'object' && error !== null
      ? (error.code ?? error.data?.code ?? error.data?.error?.code)
      : undefined) === 'CATALOG_CONFLICT'
  );
}
