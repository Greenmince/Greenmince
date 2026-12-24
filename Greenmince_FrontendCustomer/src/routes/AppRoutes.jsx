import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router';
import CustomerLayout from '../layouts/CustomerLayout.jsx';
import HomePage from '../pages/home/HomePage.jsx';
import NotFoundPage from '../pages/errors/NotFoundPage.jsx';
import ProtectedRoute from './ProtectedRoute.jsx';
import { AuthFlowProvider } from '../features/auth/authFlow.jsx';
import GuestRoute from './GuestRoute.jsx';
import { LoadingMessage } from '../components/common/Feedback.jsx';

const SignInPage = lazy(() => import('../pages/auth/SignInPage.jsx'));
const RegisterPage = lazy(() => import('../pages/auth/RegisterPage.jsx'));
const VerifyPage = lazy(() => import('../pages/auth/VerifyPage.jsx'));
const ForgotPasswordPage = lazy(() => import('../pages/auth/ForgotPasswordPage.jsx'));
const ResetPasswordPage = lazy(() => import('../pages/auth/ResetPasswordPage.jsx'));
const CustomerAreaPage = lazy(() => import('../pages/account/CustomerAreaPage.jsx'));
const CustomerAddressesPage = lazy(() => import('../pages/account/CustomerAddressesPage.jsx'));
const CartPage = lazy(() => import('../pages/cart/CartPage.jsx'));
const ShopPage = lazy(() => import('../pages/shop/ShopPage.jsx'));
const ProductDetailsPage = lazy(() => import('../pages/shop/ProductDetailsPage.jsx'));
const DailyMealsPage = lazy(() =>
  import('../pages/discovery/DiscoveryPages.jsx').then((module) => ({
    default: module.DailyMealsPage,
  })),
);
const WeeklyPackagesPage = lazy(() =>
  import('../pages/discovery/DiscoveryPages.jsx').then((module) => ({
    default: module.WeeklyPackagesPage,
  })),
);
const WeeklyPackageDetailsPage = lazy(() =>
  import('../pages/discovery/DiscoveryPages.jsx').then((module) => ({
    default: module.WeeklyPackageDetailsPage,
  })),
);
const ComboOffersPage = lazy(() =>
  import('../pages/discovery/DiscoveryPages.jsx').then((module) => ({
    default: module.ComboOffersPage,
  })),
);
const ComboOfferDetailsPage = lazy(() =>
  import('../pages/discovery/DiscoveryPages.jsx').then((module) => ({
    default: module.ComboOfferDetailsPage,
  })),
);
const SpecialDaysPage = lazy(() =>
  import('../pages/discovery/DiscoveryPages.jsx').then((module) => ({
    default: module.SpecialDaysPage,
  })),
);
const SpecialDayDetailsPage = lazy(() =>
  import('../pages/discovery/DiscoveryPages.jsx').then((module) => ({
    default: module.SpecialDayDetailsPage,
  })),
);

export default function AppRoutes() {
  return (
    <AuthFlowProvider>
      <Suspense fallback={<LoadingMessage />}>
        <Routes>
          <Route element={<CustomerLayout />}>
            <Route index element={<HomePage />} />
            <Route path="shop" element={<ShopPage />} />
            <Route path="categories/:slug" element={<ShopPage />} />
            <Route path="products/:slug" element={<ProductDetailsPage />} />
            <Route path="meals" element={<DailyMealsPage />} />
            <Route path="weekly-packages" element={<WeeklyPackagesPage />} />
            <Route path="weekly-packages/:packageId" element={<WeeklyPackageDetailsPage />} />
            <Route path="combo-offers" element={<ComboOffersPage />} />
            <Route path="combo-offers/:comboId" element={<ComboOfferDetailsPage />} />
            <Route path="special-days" element={<SpecialDaysPage />} />
            <Route path="special-days/:specialDayId" element={<SpecialDayDetailsPage />} />
            <Route element={<GuestRoute />}>
              <Route path="account/login" element={<SignInPage />} />
              <Route path="account/register" element={<RegisterPage />} />
              <Route path="account/verify" element={<VerifyPage />} />
              <Route path="account/recovery" element={<ForgotPasswordPage />} />
              <Route path="account/recovery/reset" element={<ResetPasswordPage />} />
            </Route>
            <Route element={<ProtectedRoute />}>
              <Route path="cart" element={<CartPage />} />
              <Route path="account/private" element={<CustomerAreaPage />} />
              <Route path="account/addresses" element={<CustomerAddressesPage />} />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </Suspense>
    </AuthFlowProvider>
  );
}
