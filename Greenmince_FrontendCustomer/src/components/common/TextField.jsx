export default function TextField({ id, label, className = '', labelClassName = '', ...props }) {
  return (
    <div className={className}>
      <label htmlFor={id} className={labelClassName}>
        {label}
      </label>
      <input
        id={id}
        className="min-h-11 w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink placeholder:text-ink/55 focus-visible:outline-forest"
        {...props}
      />
    </div>
  );
}
