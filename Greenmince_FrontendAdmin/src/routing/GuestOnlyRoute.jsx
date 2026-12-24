import { Navigate, Outlet, useLocation } from 'react-router';
import { useSelector } from 'react-redux';
import { LoadingWorkspace } from '../layouts/LazyRouteComponents.jsx';
import { useInitializeSessionQuery } from '../state/baseApi.js';
import { safeInternalPath } from './safeInternalPath.js';

export function GuestOnlyRoute() {
  const location = useLocation();
  const status = useSelector((state) => state.adminSession.status);
  const { isLoading, isUninitialized } = useInitializeSessionQuery();
  if (isLoading || isUninitialized || status === 'unknown') return <LoadingWorkspace />;
  return status === 'authenticated' ? (
    <Navigate to={safeInternalPath(location.state?.from) || '/'} replace />
  ) : (
    <Outlet />
  );
}
