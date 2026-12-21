import { Navigate, Outlet, useLocation } from 'react-router';
import { useSelector } from 'react-redux';
import { LoadingMessage } from '../components/common/Feedback.jsx';

export default function ProtectedRoute() {
  const status = useSelector((state) => state.session.status);
  const location = useLocation();
  if (status === 'unknown') return <LoadingMessage />;
  if (status !== 'authenticated') {
    const from = `${location.pathname}${location.search}`;
    return (
      <Navigate
        to="/account/login"
        replace
        state={{ from: from.startsWith('/') && !from.startsWith('//') ? from : '/' }}
      />
    );
  }
  return <Outlet />;
}
