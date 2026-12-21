import SafeFoodImage from '../common/SafeFoodImage.jsx';
import StatusIndicator from '../common/StatusIndicator.jsx';

export default function OfferCard({
  title,
  description,
  image,
  status,
  tone = 'neutral',
  price,
  metadata,
}) {
  return (
    <article className="overflow-hidden rounded-[14px] border border-line bg-surface p-3 shadow-[0_6px_22px_rgba(36,42,35,0.04)]">
      <SafeFoodImage
        image={image}
        alt={image?.altText || image?.alt || title}
        fallbackText="Offer photography coming soon"
        className="aspect-[4/3] w-full rounded-xl object-cover"
      />
      <div className="p-2 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusIndicator tone={tone}>{status}</StatusIndicator>
          {price ? <span className="text-lg font-bold text-forest">{price}</span> : null}
        </div>
        <h3 className="mt-3 font-display text-xl leading-snug text-ink">{title}</h3>
        {description ? (
          <p className="mt-2 line-clamp-3 text-sm leading-6 text-ink/70">{description}</p>
        ) : null}
        {metadata ? <p className="mt-3 text-xs leading-5 text-ink/60">{metadata}</p> : null}
      </div>
    </article>
  );
}
