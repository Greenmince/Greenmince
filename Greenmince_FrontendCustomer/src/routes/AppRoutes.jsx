import { Route, Routes } from 'react-router';
import CustomerLayout from '../layouts/CustomerLayout.jsx';
import HomePage from '../pages/home/HomePage.jsx';
import SignInPage from '../pages/auth/SignInPage.jsx';
import CustomerAreaPage from '../pages/account/CustomerAreaPage.jsx';
import NotFoundPage from '../pages/errors/NotFoundPage.jsx';
import ProtectedRoute from './ProtectedRoute.jsx';

export default function AppRoutes() {
  return (
    <Routes>
      <Route element={<CustomerLayout />}>
        <Route index element={<HomePage />} />
        <Route path="account/login" element={<SignInPage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="account/private" element={<CustomerAreaPage />} />
        </Route>
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
