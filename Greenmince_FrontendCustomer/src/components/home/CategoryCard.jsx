import { ArrowRight } from 'lucide-react';
import SafeFoodImage from '../common/SafeFoodImage.jsx';
import { getLocalCategoryImage } from '../../utils/categoryImages.js';

export default function CategoryCard({ category, onSelect }) {
  return (
    <button
      type="button"
      onClick={() => onSelect(category.slug)}
      className="group w-full min-w-0 rounded-xl text-left focus-visible:outline-forest"
    >
      <span className="block aspect-[4/3] overflow-hidden rounded-[12px] bg-secondary">
        <SafeFoodImage
          image={category.image}
          alt=""
          localImage={getLocalCategoryImage(category.slug)}
          fallbackText={`${category.name} image unavailable`}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.035] group-focus-visible:scale-[1.035] motion-reduce:transition-none"
        />
      </span>
      <span className="mt-3 flex min-h-10 items-start justify-between gap-2 px-0.5 text-sm font-semibold leading-5 text-ink sm:text-base">
        <span className="break-words">{category.name}</span>
        <ArrowRight
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-forest transition-transform duration-200 group-hover:translate-x-0.5 group-focus-visible:translate-x-0.5 motion-reduce:transition-none"
        />
      </span>
    </button>
  );
}
