import { Link } from 'react-router';
import greenminceLogo from '../../assets/brand/greenmince-logo-optimized.webp';

export default function SiteFooter() {
  return (
    <footer className="border-t border-line bg-surface">
      <div className="mx-auto grid max-w-[90rem] gap-8 px-4 py-10 sm:grid-cols-2 sm:px-6 lg:grid-cols-[1.2fr_1fr_1fr] lg:px-10 lg:py-14">
        <div>
          <Link to="/" aria-label="Greenmince home" className="inline-flex">
            <img src={greenminceLogo} alt="Greenmince" className="h-20 w-20 object-contain" />
          </Link>
          <p className="mt-3 max-w-sm text-sm leading-6 text-ink/65">
            Customer catalogue and ordering information is provided by Greenmince services.
          </p>
        </div>
        <nav aria-label="Shopping links" className="grid content-start gap-3 text-sm">
          <h2 className="font-semibold text-forest">Explore</h2>
          <Link className="text-ink/75 hover:text-forest" to="/#shop-categories">
            Shop categories
          </Link>
          <Link className="text-ink/75 hover:text-forest" to="/#daily-meals">
            Daily meals
          </Link>
          <Link className="text-ink/75 hover:text-forest" to="/#weekly-packages">
            Weekly packages
          </Link>
          <Link className="text-ink/75 hover:text-forest" to="/#combo-offers">
            Combo offers
          </Link>
          <Link className="text-ink/75 hover:text-forest" to="/#special-days">
            Special Days
          </Link>
        </nav>
        <div className="grid content-start gap-3 text-sm">
          <h2 className="font-semibold text-forest">Account & information</h2>
          <Link className="text-ink/75 hover:text-forest" to="/account/login">
            Customer account
          </Link>
          <p className="max-w-sm text-xs leading-5 text-ink/60">
            Contact and policy information will be added when approved details are available.
          </p>
        </div>
      </div>
      <div className="border-t border-line px-4 py-4 text-center text-xs text-ink/60">
        Greenmince customer experience
      </div>
    </footer>
  );
}
