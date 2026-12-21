import { useState } from 'react';
import { Leaf } from 'lucide-react';
import { resolveSafeMediaUrl } from '../../utils/media.js';

export default function SafeFoodImage({
  image,
  alt,
  className = '',
  fallbackText = 'Food image unavailable',
}) {
  const source = resolveSafeMediaUrl(image);
  const [failedSource, setFailedSource] = useState(null);

  if (!source || failedSource === source) {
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
      alt={alt || 'Fresh food'}
      className={className}
      loading="lazy"
      onError={() => setFailedSource(source)}
    />
  );
}
