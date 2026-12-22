import { Link, useRouteError } from 'react-router';
export function RouteErrorPage() {
  const error = useRouteError();
  return (
    <main className="error-page">
      <p className="eyebrow">GREENMINCE ADMIN</p>
      <h1>Something went wrong</h1>
      <p className="muted">{error?.statusText ?? 'This page could not be loaded.'}</p>
      <Link to="/">Return to dashboard</Link>
    </main>
  );
}
export function NotFoundPage() {
  return (
    <main className="error-page">
      <p className="eyebrow">404</p>
      <h1>Page not found</h1>
      <p className="muted">The page may have moved or is not available.</p>
      <Link to="/">Return to dashboard</Link>
    </main>
  );
}
