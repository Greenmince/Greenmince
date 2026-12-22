import { createBrowserRouter } from 'react-router';
import { Suspense } from 'react';
import { AuthLayout, PendingModule } from '../layouts/RouteLayouts.jsx';
import {
  LazyAccountPage,
  LazyAdminLayout,
  LazyAuthForm,
  LazyDashboardPage,
  LoadingWorkspace,
} from '../layouts/LazyRouteComponents.jsx';
import { NotFoundPage, RouteErrorPage } from '../pages/ErrorPages.jsx';
import { ProtectedRoute } from './ProtectedRoute.jsx';

const authRoute = (path, mode) => ({
  path,
  element: (
    <Suspense fallback={<LoadingWorkspace />}>
      <LazyAuthForm mode={mode} />
    </Suspense>
  ),
});
const futureRoutes = [
  'catalog',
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
      authRoute('/login', 'login'),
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
          ...futureRoutes.map((path) => ({ path, element: <PendingModule /> })),
        ],
      },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
]);
