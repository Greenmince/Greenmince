export default function EmptyState({ title, children, className = '' }) {
  return (
    <div
      className={`rounded-2xl border border-dashed border-line bg-surface/70 px-5 py-8 text-center ${className}`}
    >
      <h3 className="font-display text-xl text-ink">{title}</h3>
      {children ? (
        <p className="mx-auto mt-2 max-w-lg text-sm leading-6 text-ink/70">{children}</p>
      ) : null}
    </div>
  );
}
