import { ArrowRight } from 'lucide-react';
import SafeFoodImage from '../common/SafeFoodImage.jsx';

export default function CategoryCard({ category, onSelect }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(category.slug)}
      className="group w-full rounded-[14px] border border-line bg-surface p-2 text-left shadow-[0_4px_18px_rgba(36,42,35,0.04)] transition-transform hover:-translate-y-0.5 focus-visible:outline-forest"
    >
      <SafeFoodImage
        image={category.image}
        alt={category.image?.altText || category.name}
        fallbackText="Category image unavailable"
        className="aspect-[4/3] w-full rounded-xl object-cover"
      />
      <span className="flex items-center justify-between gap-2 px-2 pb-2 pt-3 text-sm font-semibold text-ink">
        <span className="line-clamp-2">{category.name}</span>
        <ArrowRight
          aria-hidden="true"
          className="size-4 shrink-0 text-forest transition-transform group-hover:translate-x-0.5"
        />
      </span>
    </button>
  );
}
