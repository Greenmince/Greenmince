import { Navigate, Outlet } from 'react-router';
import { useSelector } from 'react-redux';
import { LoadingMessage } from '../components/common/Feedback.jsx';

export default function GuestRoute() {
  const status = useSelector((state) => state.session.status);
  if (status === 'unknown') return <LoadingMessage />;
  return status === 'authenticated' ? <Navigate to="/account/private" replace /> : <Outlet />;
}
