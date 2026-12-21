import { AlertCircle } from 'lucide-react';
import Button from './Button.jsx';

export default function QueryErrorState({ title = 'This section could not load', error, onRetry }) {
  return (
    <div
      className="flex flex-col items-start gap-3 rounded-2xl border border-error/20 bg-surface p-5 sm:flex-row sm:items-center sm:justify-between"
      role="alert"
    >
      <div className="flex items-start gap-3">
        <AlertCircle aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-error" />
        <div>
          <h3 className="font-semibold text-ink">{title}</h3>
          <p className="mt-1 text-sm text-ink/70">{error?.message || 'Please try again.'}</p>
          {error?.requestId ? (
            <p className="mt-1 text-xs text-ink/60">Reference: {error.requestId}</p>
          ) : null}
        </div>
      </div>
      {onRetry ? (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}
