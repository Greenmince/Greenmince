import { Outlet } from 'react-router';
import SiteHeader from '../components/layout/SiteHeader.jsx';
import SiteFooter from '../components/layout/SiteFooter.jsx';
import BottomNavigation from '../components/layout/BottomNavigation.jsx';

export default function CustomerLayout() {
  return (
    <div className="flex min-h-screen flex-col">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <SiteHeader />
      <main id="main" className="w-full flex-1 pb-20 sm:pb-24 xl:pb-0">
        <Outlet />
      </main>
      <SiteFooter />
      <BottomNavigation />
    </div>
  );
}
