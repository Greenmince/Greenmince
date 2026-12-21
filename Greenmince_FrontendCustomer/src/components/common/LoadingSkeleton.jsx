export default function LoadingSkeleton({ label, count = 1, className = '' }) {
  return (
    <div className={className} role="status" aria-label={label} aria-busy="true">
      <span className="sr-only">{label}</span>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: count }, (_, index) => (
          <div
            key={index}
            className="animate-pulse overflow-hidden rounded-[14px] border border-line bg-surface p-3"
          >
            <div className="aspect-[4/3] rounded-xl bg-sage" />
            <div className="mt-4 h-4 w-2/3 rounded bg-sage" />
            <div className="mt-3 h-3 w-full rounded bg-sage/80" />
            <div className="mt-5 h-5 w-1/3 rounded bg-sage" />
          </div>
        ))}
      </div>
    </div>
  );
}
