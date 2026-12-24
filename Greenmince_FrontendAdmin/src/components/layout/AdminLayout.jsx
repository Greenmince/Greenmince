import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { useSelector } from 'react-redux';
import {
  Menu,
  X,
  Leaf,
  LayoutDashboard,
  FolderTree,
  Carrot,
  UserRound,
  Boxes,
  CalendarDays,
  Package,
  Sun,
  Tags,
  Gauge,
  ShoppingBag,
  ClipboardCheck,
  ChefHat,
  Truck,
  CreditCard,
  ChartNoAxesColumn,
} from 'lucide-react';
import { useLogoutMutation } from '../../state/baseApi.js';

const links = [
  ['Dashboard', '/', LayoutDashboard, true],
  ['Ingredients & Composition', '/catalog/ingredients', Carrot, true],
  ['Categories', '/catalog/categories', FolderTree, true],
  ['Products', '/catalog/products', Boxes, true],
  ['Scheduling and menus', '/scheduling', CalendarDays],
  ['Weekly packages', '/weekly-packages', Package],
  ['Special Days', '/special-days', Sun],
  ['Combo Offers', '/combo-offers', Tags],
  ['Capacity', '/capacity', Gauge],
  ['Orders', '/orders', ShoppingBag],
  ['Fulfillment', '/fulfillment', ClipboardCheck],
  ['Kitchen', '/kitchen', ChefHat],
  ['Delivery settings', '/delivery-settings', Truck],
  ['Payment settings', '/payment-settings', CreditCard],
  ['Reports', '/reports', ChartNoAxesColumn],
  ['Administrator account', '/account', UserRound],
];

export function AdminLayout() {
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const drawerRef = useRef(null);
  const openerRef = useRef(null);
  const user = useSelector((state) => state.adminSession.user);
  const [logout] = useLogoutMutation();
  const navigate = useNavigate();
  useEffect(() => {
    if (!open) return undefined;
    const previousFocus = document.activeElement;
    const controls = [...(drawerRef.current?.querySelectorAll('a, button') ?? [])];
    controls[0]?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        setOpen(false);
        openerRef.current?.focus();
      }
      if (event.key === 'Tab' && controls.length) {
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (previousFocus instanceof HTMLElement) previousFocus.focus();
    };
  }, [open]);
  return (
    <div className="app-shell">
      {open && (
        <button className="scrim" aria-label="Close navigation" onClick={() => setOpen(false)} />
      )}
      <aside
        id="admin-navigation"
        ref={drawerRef}
        className={`sidebar ${open ? 'sidebar-open' : ''}`}
        aria-label="Administrator navigation"
      >
        <div className="brand">
          <span className="brand-mark">
            <Leaf size={22} />
          </span>
          <span>
            greenmince<small>ADMINISTRATION</small>
          </span>
          <button
            className="drawer-close"
            aria-label="Close navigation"
            onClick={() => setOpen(false)}
          >
            <X />
          </button>
        </div>
        <nav aria-label="Primary administrator">
          {links.map(([label, to, Icon, implemented]) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              onClick={() => setOpen(false)}
              className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
            >
              <Icon size={18} />
              <span>{label}</span>
              {!implemented && <span className="soon">Soon</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">Administrator workspace</div>
      </aside>
      <div className="main-column">
        <header className="topbar">
          <button
            className="menu-toggle"
            aria-label="Open navigation"
            aria-controls="admin-navigation"
            aria-expanded={open}
            ref={openerRef}
            onClick={() => setOpen(true)}
          >
            <Menu />
          </button>
          <span className="topbar-context">Operations console</span>
          <div className="account-menu-wrap">
            <button
              className="account-trigger"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((value) => !value)}
            >
              <span className="avatar">{user?.name?.[0]?.toUpperCase() ?? 'A'}</span>
              <span className="account-name">{user?.name ?? 'Administrator'}</span>
            </button>
            {menuOpen && (
              <div className="account-menu">
                <NavLink to="/account" onClick={() => setMenuOpen(false)}>
                  Administrator account
                </NavLink>
                <button
                  onClick={async () => {
                    try {
                      await logout().unwrap();
                    } finally {
                      navigate('/login', { replace: true });
                    }
                  }}
                >
                  Sign out
                </button>
              </div>
            )}
          </div>
        </header>
        <main id="main-content" className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
