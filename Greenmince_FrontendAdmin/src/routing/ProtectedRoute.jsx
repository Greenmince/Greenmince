import { Navigate, Outlet, useLocation } from 'react-router';
import { useSelector } from 'react-redux';
import { useInitializeSessionQuery } from '../state/baseApi.js';

export function ProtectedRoute() {
  const location = useLocation();
  const status = useSelector((state) => state.adminSession.status);
  const { isLoading } = useInitializeSessionQuery();
  if (isLoading || status === 'unknown')
    return (
      <div className="full-loading" role="status">
        Restoring administrator session…
      </div>
    );
  return status === 'authenticated' ? (
    <Outlet />
  ) : (
    <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}` }} />
  );
}
