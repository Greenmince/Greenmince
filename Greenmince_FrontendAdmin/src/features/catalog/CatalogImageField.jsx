import { useEffect, useRef, useState } from 'react';
import { ImagePlus, RotateCcw, Trash2, Upload } from 'lucide-react';
import { apiBaseUrl } from '../../config/env.js';
import { Button } from '../../components/common/Button.jsx';
import { Field } from '../../components/common/Field.jsx';
import { useDiscardCatalogMediaMutation, useUploadCatalogMediaMutation } from './catalogApi.js';
import { mapCatalogError } from './catalogErrors.js';

const acceptedTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const maximumSupportedBytes = 20 * 1024 * 1024;

export function CatalogImageField({
  label,
  image,
  stagedImage,
  onStage,
  removeSavedImage,
  onRemoveSavedImage,
  altText,
  onAltTextChange,
  onUploadState,
  disabled = false,
}) {
  const inputRef = useRef(null);
  const [upload, uploadState] = useUploadCatalogMediaMutation();
  const [discard] = useDiscardCatalogMediaMutation();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const stagedRef = useRef(stagedImage);

  useEffect(() => {
    stagedRef.current = stagedImage;
  }, [stagedImage]);

  useEffect(
    () => () => {
      const staged = stagedRef.current;
      if (staged?.objectUrl) URL.revokeObjectURL(staged.objectUrl);
    },
    [],
  );

  async function selectFile(file) {
    if (!file) return;
    setError('');
    if (!acceptedTypes.has(file.type)) {
      setError({ message: 'Choose a JPEG, PNG, or WebP image.' });
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    if (file.size > maximumSupportedBytes) {
      setError({ message: 'Choose an image no larger than 20 MiB.' });
      if (inputRef.current) inputRef.current.value = '';
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    setPending(true);
    onUploadState?.(true);
    const formData = new FormData();
    formData.append('image', file);
    try {
      const asset = await upload(formData).unwrap();
      if (stagedImage?.asset?.assetId) await discard(stagedImage.asset.assetId).unwrap();
      if (stagedImage?.objectUrl) URL.revokeObjectURL(stagedImage.objectUrl);
      onStage({ asset, objectUrl });
      onRemoveSavedImage(false);
    } catch (requestError) {
      URL.revokeObjectURL(objectUrl);
      const mapped = mapCatalogError(requestError);
      if (mapped.code === 'ROUTE_NOT_FOUND') {
        mapped.message =
          'Image upload is currently unavailable. Please try again or contact support.';
      }
      setError(mapped);
    } finally {
      setPending(false);
      onUploadState?.(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  async function clearStaged() {
    if (stagedImage?.asset?.assetId) {
      try {
        await discard(stagedImage.asset.assetId).unwrap();
      } catch (requestError) {
        setError(mapCatalogError(requestError).message);
        return;
      }
    }
    if (stagedImage?.objectUrl) URL.revokeObjectURL(stagedImage.objectUrl);
    onStage(null);
  }

  const previewUrl =
    stagedImage?.objectUrl ??
    (!removeSavedImage && image?.assetId
      ? `${apiBaseUrl}/api/v1/admin/catalog/media/${image.assetId}`
      : null);
  return (
    <fieldset className="catalog-image-field" disabled={disabled || pending}>
      <legend>{label}</legend>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="visually-hidden"
        aria-label={`Choose ${label.toLowerCase()}`}
        onChange={(event) => selectFile(event.target.files?.[0])}
      />
      {previewUrl ? (
        <div className="catalog-image-preview">
          <img src={previewUrl} alt={altText || `${label} preview`} crossOrigin="use-credentials" />
          <p className="field-help">
            {stagedImage ? 'New image selected; not saved to this item yet.' : 'Saved image'}
          </p>
        </div>
      ) : (
        <button
          type="button"
          className="catalog-image-dropzone"
          onClick={() => inputRef.current?.click()}
        >
          <ImagePlus aria-hidden="true" size={22} />
          <span>{label}: choose an image</span>
          <small>
            JPEG, PNG or WebP. The server limit is 5 MiB by default and can be configured up to 20
            MiB. Image is optional.
          </small>
        </button>
      )}
      <div className="catalog-image-actions">
        <Button type="button" variant="secondary" onClick={() => inputRef.current?.click()}>
          <Upload aria-hidden="true" size={16} /> {previewUrl ? 'Replace image' : 'Upload image'}
        </Button>
        {stagedImage ? (
          <Button type="button" variant="secondary" onClick={clearStaged}>
            <RotateCcw aria-hidden="true" size={16} /> Cancel selection
          </Button>
        ) : image?.assetId && !removeSavedImage ? (
          <Button type="button" variant="secondary" onClick={() => onRemoveSavedImage(true)}>
            <Trash2 aria-hidden="true" size={16} /> Remove on save
          </Button>
        ) : null}
        {removeSavedImage && (
          <Button type="button" variant="secondary" onClick={() => onRemoveSavedImage(false)}>
            Keep existing image
          </Button>
        )}
      </div>
      {onAltTextChange && (
        <Field
          label="Alternative text (optional)"
          value={altText ?? ''}
          maxLength={240}
          onChange={(event) => onAltTextChange(event.target.value)}
          helpText="A short description for people who cannot see the image."
        />
      )}
      {pending && <p role="status">Uploading and checking image…</p>}
      {error && (
        <p role="alert">
          {error.message}
          {error.requestId && <small> Support reference: {error.requestId}</small>}
        </p>
      )}
      {uploadState.isError && !error && <p role="alert">Image upload failed. Please try again.</p>}
    </fieldset>
  );
}
