import { Navigate, Outlet, useLocation } from 'react-router';
import { useSelector } from 'react-redux';
import { LoadingMessage } from '../components/common/Feedback.jsx';
import { safeReturnPath } from '../features/auth/authForms.js';

export default function ProtectedRoute() {
  const status = useSelector((state) => state.session.status);
  const location = useLocation();
  if (status === 'unknown') return <LoadingMessage />;
  if (status !== 'authenticated') {
    return (
      <Navigate
        to="/account/login"
        replace
        state={{ from: safeReturnPath(`${location.pathname}${location.search}`) }}
      />
    );
  }
  return <Outlet />;
}
