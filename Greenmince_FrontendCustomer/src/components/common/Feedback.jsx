export function LoadingMessage({ children = 'Checking your session…' }) {
  return (
    <p role="status" className="text-sm text-neutral-600">
      {children}
    </p>
  );
}

export function ErrorMessage({ children }) {
  return (
    <p role="alert" className="text-sm text-red-800">
      {children}
    </p>
  );
}
