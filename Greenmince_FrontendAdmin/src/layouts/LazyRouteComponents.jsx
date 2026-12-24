import { lazy } from 'react';

export const LazyAdminLayout = lazy(() =>
  import('../components/layout/AdminLayout.jsx').then((module) => ({
    default: module.AdminLayout,
  })),
);
export const LazyAuthForm = lazy(() =>
  import('../features/auth/AuthForm.jsx').then((module) => ({ default: module.AuthForm })),
);
export const LazyAccountPage = lazy(() =>
  import('../pages/AccountPage.jsx').then((module) => ({ default: module.AccountPage })),
);
export const LazyDashboardPage = lazy(() =>
  import('../pages/DashboardPage.jsx').then((module) => ({ default: module.DashboardPage })),
);
export const LazyCatalogPage = lazy(() =>
  import('../features/catalog/CatalogPages.jsx').then((module) => ({
    default: module.CatalogPage,
  })),
);

export function LoadingWorkspace() {
  return (
    <div className="full-loading" role="status">
      Loading administrator workspace...
    </div>
  );
}
