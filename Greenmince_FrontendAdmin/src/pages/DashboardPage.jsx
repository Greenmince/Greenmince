import { ArrowUpRight, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import { useSelector } from 'react-redux';

export function DashboardPage() {
  const user = useSelector((state) => state.adminSession.user);
  return (
    <>
      <div className="page-heading">
        <div>
          <p className="eyebrow">OVERVIEW</p>
          <h1>Good day{user?.name ? `, ${user.name.split(' ')[0]}` : ''}</h1>
          <p className="muted">Your Greenmince administration workspace is ready.</p>
        </div>
      </div>
      <section className="welcome-panel">
        <div className="welcome-icon">
          <ShieldCheck size={25} />
        </div>
        <div>
          <h2>Administrator access is active</h2>
          <p>
            Use the navigation to manage Greenmince operations as each module becomes available.
          </p>
        </div>
      </section>
      <div className="section-heading">
        <div>
          <p className="eyebrow">WORKSPACE</p>
          <h2>Available now</h2>
        </div>
      </div>
      <Link className="account-card" to="/account">
        <span className="account-card-icon">
          <ShieldCheck />
        </span>
        <span>
          <strong>Administrator account</strong>
          <small>View your profile and security settings</small>
        </span>
        <ArrowUpRight size={18} />
      </Link>
      <div className="empty-state">
        <div className="empty-mark">G</div>
        <h2>Operational modules are being prepared</h2>
        <p>
          Catalog, orders, fulfillment, kitchen and reporting screens will appear here when their
          administrator workflows are implemented.
        </p>
      </div>
    </>
  );
}
