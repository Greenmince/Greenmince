import { House, Store, UserRound } from 'lucide-react';
import { Link } from 'react-router';
import { useSelector } from 'react-redux';
import CartBadgeLink from '../cart/CartBadgeLink.jsx';

const itemClass =
  'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-semibold text-ink/75';

export default function BottomNavigation() {
  const status = useSelector((state) => state.session.status);
  const accountPath = status === 'authenticated' ? '/account/private' : '/account/login';

  return (
    <nav
      aria-label="Bottom navigation"
      className="bottom-navigation fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 px-2 pt-1 shadow-[0_-6px_20px_rgba(36,42,35,0.08)] backdrop-blur xl:hidden"
    >
      <div className="mx-auto flex max-w-xl items-center justify-around">
        <Link className={itemClass} to="/">
          <House aria-hidden="true" className="size-5" />
          Home
        </Link>
        <Link className={itemClass} to="/shop">
          <Store aria-hidden="true" className="size-5" />
          Shop
        </Link>
        <CartBadgeLink mobile bottom />
        <Link className={itemClass} to={accountPath}>
          <UserRound aria-hidden="true" className="size-5" />
          Account
        </Link>
      </div>
    </nav>
  );
}
