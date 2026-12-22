import { Link, Outlet, useLocation } from 'react-router';

export function AuthLayout() {
  return (
    <main className="auth-layout">
      <div className="auth-brand">
        <span className="brand-mark">G</span>
        <span>
          greenmince<small>ADMINISTRATION</small>
        </span>
      </div>
      <Outlet />
    </main>
  );
}

export function PendingModule() {
  const location = useLocation();
  const moduleName = location.pathname.split('/').filter(Boolean).join(' / ');
  return (
    <section className="empty-state">
      <p className="eyebrow">COMING SOON</p>
      <h1>{moduleName}</h1>
      <p>This administrator module has not been implemented yet.</p>
      <Link to="/">Return to dashboard</Link>
    </section>
  );
}
