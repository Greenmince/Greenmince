import { useState } from 'react';
import { Leaf } from 'lucide-react';
import { resolveSafeMediaUrl } from '../../utils/media.js';

export default function SafeFoodImage({
  image,
  alt = 'Fresh food',
  localImage,
  className = '',
  fallbackText = 'Food image unavailable',
}) {
  const backendSource = resolveSafeMediaUrl(image);
  const [failedSources, setFailedSources] = useState(() => new Set());
  const source =
    (backendSource && !failedSources.has(backendSource) && backendSource) ||
    (localImage && !failedSources.has(localImage) && localImage) ||
    null;

  if (!source) {
    return (
      <div className={`food-image-fallback ${className}`} role="img" aria-label={fallbackText}>
        <Leaf aria-hidden="true" className="size-8 text-forest/55" strokeWidth={1.4} />
        <span>{fallbackText}</span>
      </div>
    );
  }

  return (
    <img
      src={source}
      alt={alt}
      className={className}
      loading="lazy"
      onError={() => setFailedSources((previous) => new Set(previous).add(source))}
    />
  );
}
