import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  ArrowUpRight,
  CalendarDays,
  CookingPot,
  Gift,
  Search,
  ShoppingBag,
  Sparkles,
  Store,
  UserRound,
} from 'lucide-react';
import { useSelector } from 'react-redux';
import greenminceLogo from '../../assets/brand/greenmince-logo-optimized.webp';

const discoveryLinks = [
  ['Shop', '/#shop-categories', Store],
  ['Daily meals', '/#daily-meals', CookingPot],
  ['Weekly packages', '/#weekly-packages', CalendarDays],
  ['Combo offers', '/#combo-offers', Gift],
  ['Special Days', '/#special-days', Sparkles],
];

export default function SiteHeader() {
  const status = useSelector((state) => state.session.status);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef(null);
  const headerRef = useRef(null);
  const accountPath = status === 'authenticated' ? '/account/private' : '/account/login';

  useEffect(() => {
    if (!menuOpen) return undefined;

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    }

    function handlePointerDown(event) {
      if (!headerRef.current?.contains(event.target)) setMenuOpen(false);
    }

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [menuOpen]);

  function closeMenu() {
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  }

  return (
    <header
      ref={headerRef}
      className="sticky top-0 z-40 border-b border-line/90 bg-surface/95 backdrop-blur"
    >
      <div className="mx-auto flex max-w-[90rem] items-center justify-between gap-4 px-4 sm:px-6 lg:px-10">
        <Link to="/" aria-label="Greenmince home" className="shrink-0">
          <img
            src={greenminceLogo}
            alt="Greenmince"
            className="h-[4.4rem] w-[4.4rem] object-contain"
          />
        </Link>

        <nav
          aria-label="Main navigation"
          className="hidden items-center gap-4 text-sm font-semibold text-ink/80 xl:flex 2xl:gap-6"
        >
          {discoveryLinks.map(([label, to]) => (
            <Link key={label} className="transition-colors hover:text-forest" to={to}>
              {label}
            </Link>
          ))}
          <Link
            className="rounded-full p-2 text-forest hover:bg-sage"
            to="/#product-search"
            aria-label="Search products"
          >
            <Search aria-hidden="true" className="size-5" />
          </Link>
          <Link
            className="inline-flex items-center gap-2 rounded-full px-3 py-2 hover:bg-sage"
            to={accountPath}
          >
            <UserRound aria-hidden="true" className="size-4" />
            Account
          </Link>
          <span
            className="inline-flex items-center gap-2 rounded-full border border-line px-3 py-2 text-xs text-ink/60"
            title="Cart functionality will be added in a later implementation step"
          >
            <ShoppingBag aria-hidden="true" className="size-4" />
            Cart · later step
          </span>
        </nav>

        <div className="flex items-center gap-2 xl:hidden">
          <Link
            className="grid size-10 place-items-center rounded-full text-forest hover:bg-sage"
            to="/#product-search"
            aria-label="Search products"
          >
            <Search aria-hidden="true" className="size-5" />
          </Link>
          <Link
            className="grid size-10 place-items-center rounded-full text-forest hover:bg-sage"
            to={accountPath}
            aria-label="Customer account"
          >
            <UserRound aria-hidden="true" className="size-5" />
          </Link>
          <button
            ref={menuButtonRef}
            type="button"
            className="menu-toggle grid size-12 shrink-0 place-items-center rounded-xl border border-line bg-sage/70 text-forest hover:bg-sage"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={menuOpen}
            aria-controls="mobile-site-navigation"
            onClick={() => setMenuOpen((open) => !open)}
          >
            <span aria-hidden="true" className={`menu-toggle-lines ${menuOpen ? 'is-open' : ''}`}>
              <span className="menu-toggle-line menu-toggle-line-top" />
              <span className="menu-toggle-line menu-toggle-line-bottom" />
            </span>
          </button>
        </div>
      </div>

      <nav
        id="mobile-site-navigation"
        aria-label="Mobile navigation"
        aria-hidden={!menuOpen}
        inert={!menuOpen}
        data-open={menuOpen}
        className={`mobile-navigation-panel border-t border-line bg-surface px-4 py-3 xl:hidden ${menuOpen ? 'is-open' : ''}`}
      >
        <div className="mx-auto grid max-w-[90rem] gap-1 sm:grid-cols-2">
          {discoveryLinks.map(([label, to, Icon], index) => (
            <Link
              key={label}
              className={`mobile-navigation-link flex min-h-12 items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold text-ink hover:bg-sage ${index > 0 ? 'sm:border-l sm:border-line' : ''}`}
              to={to}
              onClick={closeMenu}
            >
              <Icon aria-hidden="true" className="size-[18px] shrink-0 text-forest" />
              <span>{label}</span>
              <ArrowUpRight aria-hidden="true" className="ml-auto size-4 text-ink/40" />
            </Link>
          ))}
          <Link
            className="mobile-navigation-link flex min-h-12 items-center gap-3 rounded-xl px-3 py-3 text-sm font-semibold text-ink hover:bg-sage sm:border-l sm:border-line"
            to={accountPath}
            onClick={closeMenu}
          >
            <UserRound aria-hidden="true" className="size-[18px] shrink-0 text-forest" />
            <span>Account</span>
            <ArrowUpRight aria-hidden="true" className="ml-auto size-4 text-ink/40" />
          </Link>
          <p
            className="mobile-navigation-link flex min-h-12 items-center gap-3 rounded-xl px-3 py-3 text-sm text-ink/55 sm:border-l sm:border-line"
            aria-label="Cart will be available in a later step"
          >
            <ShoppingBag aria-hidden="true" className="size-[18px] shrink-0 text-forest/55" />
            Cart will be available in a later step
          </p>
        </div>
      </nav>
    </header>
  );
}
