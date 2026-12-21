const toneClasses = {
  positive: 'bg-green-50 text-success ring-success/20',
  warning: 'bg-amber-50 text-warning ring-warning/20',
  unavailable: 'bg-red-50 text-error ring-error/20',
  neutral: 'bg-sage text-forest ring-forest/15',
};

export default function StatusIndicator({ children, tone = 'neutral', className = '' }) {
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 ring-inset ${toneClasses[tone]} ${className}`}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}
