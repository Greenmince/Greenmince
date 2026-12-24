import { createBrowserRouter } from 'react-router';
import { Suspense } from 'react';
import { AuthLayout, PendingModule } from '../layouts/RouteLayouts.jsx';
import {
  LazyAccountPage,
  LazyAdminLayout,
  LazyAuthForm,
  LazyDashboardPage,
  LazyCatalogPage,
  LoadingWorkspace,
} from '../layouts/LazyRouteComponents.jsx';
import { NotFoundPage, RouteErrorPage } from '../pages/ErrorPages.jsx';
import { ProtectedRoute } from './ProtectedRoute.jsx';
import { GuestOnlyRoute } from './GuestOnlyRoute.jsx';

const authRoute = (path, mode) => ({
  path,
  element: (
    <Suspense fallback={<LoadingWorkspace />}>
      <LazyAuthForm mode={mode} />
    </Suspense>
  ),
});
const futureRoutes = [
  'scheduling',
  'weekly-packages',
  'special-days',
  'combo-offers',
  'capacity',
  'orders',
  'fulfillment',
  'kitchen',
  'delivery-settings',
  'payment-settings',
  'reports',
];

export const router = createBrowserRouter([
  {
    element: <AuthLayout />,
    errorElement: <RouteErrorPage />,
    children: [
      {
        element: <GuestOnlyRoute />,
        children: [authRoute('/login', 'login')],
      },
      authRoute('/register', 'register'),
      authRoute('/verify-registration', 'verify-registration'),
      authRoute('/forgot-password', 'forgot'),
      authRoute('/verify-reset', 'verify-reset'),
      authRoute('/reset-password', 'reset-password'),
    ],
  },
  {
    element: <ProtectedRoute />,
    errorElement: <RouteErrorPage />,
    children: [
      {
        element: (
          <Suspense fallback={<LoadingWorkspace />}>
            <LazyAdminLayout />
          </Suspense>
        ),
        children: [
          {
            index: true,
            element: (
              <Suspense fallback={<LoadingWorkspace />}>
                <LazyDashboardPage />
              </Suspense>
            ),
          },
          {
            path: 'account',
            element: (
              <Suspense fallback={<LoadingWorkspace />}>
                <LazyAccountPage />
              </Suspense>
            ),
          },
          {
            path: 'catalog/categories',
            element: (
              <Suspense fallback={<LoadingWorkspace />}>
                <LazyCatalogPage kind="categories" />
              </Suspense>
            ),
          },
          {
            path: 'catalog/ingredients',
            element: (
              <Suspense fallback={<LoadingWorkspace />}>
                <LazyCatalogPage kind="ingredients" />
              </Suspense>
            ),
          },
          {
            path: 'catalog/products',
            element: (
              <Suspense fallback={<LoadingWorkspace />}>
                <LazyCatalogPage kind="products" />
              </Suspense>
            ),
          },
          {
            path: 'catalog/products/new',
            element: (
              <Suspense fallback={<LoadingWorkspace />}>
                <LazyCatalogPage kind="product-new" />
              </Suspense>
            ),
          },
          {
            path: 'catalog/products/:id',
            element: (
              <Suspense fallback={<LoadingWorkspace />}>
                <LazyCatalogPage kind="product-detail" />
              </Suspense>
            ),
          },
          ...futureRoutes.map((path) => ({ path, element: <PendingModule /> })),
        ],
      },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
]);
