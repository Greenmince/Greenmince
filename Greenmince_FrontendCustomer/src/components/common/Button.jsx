const variants = {
  primary: 'bg-forest text-white hover:bg-forest/90 focus-visible:outline-forest',
  secondary:
    'border border-line bg-surface text-forest hover:bg-sage/70 focus-visible:outline-forest',
};

export default function Button({ variant = 'primary', className = '', type = 'button', ...props }) {
  return (
    <button
      type={type}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-[7px] px-5 py-3 text-sm font-semibold transition-colors ${variants[variant]} ${className}`}
      {...props}
    />
  );
}
