import { Link } from 'react-router';
import greenminceLogo from '../../assets/brand/greenmince-logo-optimized.webp';
import heroPhoto from '../../assets/images/home/hero-fresh-food-photo.webp';

export default function AuthLayout({ children, title, eyebrow = 'Your Greenmince account' }) {
  return (
    <div className="mx-auto grid min-h-[calc(100dvh-10rem)] max-w-[90rem] px-4 py-6 sm:px-6 lg:grid-cols-[0.9fr_1.1fr] lg:gap-8 lg:px-10 lg:py-10">
      <aside className="relative hidden min-h-[38rem] overflow-hidden rounded-[1.5rem] bg-forest lg:block">
        <img
          src={heroPhoto}
          alt="Fresh vegetables prepared for the table"
          className="absolute inset-0 size-full object-cover opacity-55"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-forest/95 via-forest/50 to-forest/15" />
        <div className="relative flex h-full flex-col justify-between p-10 text-white xl:p-14">
          <div className="max-w-lg">
            <p className="text-sm font-semibold uppercase tracking-[0.2em] text-white/75">
              Fresh choices, made simple
            </p>
            <p className="mt-4 font-display text-4xl leading-tight xl:text-5xl">
              Good food begins with care.
            </p>
            <p className="mt-4 max-w-md text-sm leading-7 text-white/85">
              Sign in to manage your Greenmince account and continue where you left off.
            </p>
          </div>
          <span className="text-xs text-white/65">Greenmince · Fresh food for everyday tables</span>
        </div>
      </aside>
      <section className="flex min-w-0 items-center justify-center">
        <div className="w-full max-w-lg rounded-2xl border border-line bg-surface p-5 shadow-sm sm:p-8 lg:p-10">
          <div className="mb-5 flex items-center gap-3 lg:hidden">
            <Link to="/" aria-label="Greenmince home">
              <img src={greenminceLogo} alt="Greenmince" className="size-12 object-contain" />
            </Link>
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.16em] text-forest">
                {eyebrow}
              </p>
            </div>
          </div>
          <div className="hidden lg:block">
            <p className="text-xs font-semibold uppercase tracking-[0.16em] text-forest">
              {eyebrow}
            </p>
          </div>
          <h1 className="font-display text-2xl text-ink lg:mt-2 lg:text-3xl">{title}</h1>
          <div className="mt-1 lg:mt-7">{children}</div>
        </div>
      </section>
    </div>
  );
}
