import { ShoppingCart } from 'lucide-react';
import { skipToken } from '@reduxjs/toolkit/query';
import { useSelector } from 'react-redux';
import { Link } from 'react-router';
import { useGetCustomerCartQuery } from '../../redux/api/cartReadApi.js';

export default function CartBadgeLink({ bottom = false, onClick }) {
  const session = useSelector((state) => state.session);
  const customerId = session.user?.id || session.user?._id;
  const { currentData } = useGetCustomerCartQuery(
    session.status === 'authenticated' && customerId ? { customerId } : skipToken,
  );
  const hasCartCount = session.status === 'authenticated' && Array.isArray(currentData?.lines);
  const count = hasCartCount ? currentData.lines.length : null;
  const visibleCount = count === null || count === 0 ? null : count > 99 ? '99+' : String(count);
  const countLabel =
    hasCartCount && count > 0 ? `, ${count} ${count === 1 ? 'line' : 'lines'}` : '';
  const to = session.status === 'unauthenticated' ? '/account/login' : '/cart';
  const state = session.status === 'unauthenticated' ? { from: '/cart' } : undefined;
  const className = bottom
    ? 'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-1 text-[11px] font-semibold text-ink/75 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-forest'
    : 'inline-flex min-h-10 min-w-10 items-center justify-center rounded-full border border-line p-2 text-forest hover:bg-sage focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest';
  return (
    <Link
      to={to}
      state={state}
      onClick={onClick}
      className={className}
      aria-label={`Cart${countLabel}`}
    >
      <span className="relative inline-grid size-5 shrink-0 place-items-center overflow-visible">
        <ShoppingCart aria-hidden="true" className="size-5" />
        {visibleCount ? (
          <span
            data-testid="cart-count"
            className="absolute -right-2 -top-2 z-10 inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-surface bg-forest px-1 text-[10px] font-bold leading-none text-white"
            aria-hidden="true"
          >
            {visibleCount}
          </span>
        ) : null}
      </span>
      {bottom ? <span aria-hidden="true">Cart</span> : null}
    </Link>
  );
}
