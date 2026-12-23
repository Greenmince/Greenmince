import { useLocation, useNavigate } from 'react-router';
import { useSelector } from 'react-redux';
import { safeReturnPath } from '../../features/auth/authForms.js';

const LOGIN_PATH = '/account/login';

export default function useCustomerCartAccess() {
  const session = useSelector((state) => state.session);
  const location = useLocation();
  const navigate = useNavigate();
  const customerId = session.user?.id || session.user?._id;
  const returnTo = safeReturnPath(`${location.pathname}${location.search}`);

  function requireCustomer() {
    if (session.status === 'authenticated' && customerId) return true;
    if (session.status === 'unauthenticated') {
      navigate(LOGIN_PATH, { state: { from: returnTo } });
    }
    return false;
  }

  return { session, customerId, requireCustomer };
}
