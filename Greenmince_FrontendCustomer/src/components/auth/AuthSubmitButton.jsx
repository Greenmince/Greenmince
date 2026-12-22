export default function AuthSubmitButton({
  children,
  loading = false,
  loadingLabel,
  className = 'button-primary w-full',
  disabled = false,
  ...props
}) {
  const isDisabled = disabled || loading;

  return (
    <button
      {...props}
      className={className}
      type="submit"
      disabled={isDisabled}
      aria-busy={loading || undefined}
    >
      {loading ? (
        <>
          <svg
            aria-hidden="true"
            className="size-4 animate-spin motion-reduce:animate-none"
            viewBox="0 0 24 24"
            fill="none"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="9"
              stroke="currentColor"
              strokeWidth="3"
            />
            <path
              className="opacity-90"
              d="M21 12a9 9 0 0 0-9-9"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            />
          </svg>
          <span>{loadingLabel}</span>
        </>
      ) : (
        children
      )}
    </button>
  );
}
