import { ArrowDown, ArrowRight, Leaf } from 'lucide-react';

export default function HeroSection() {
  return (
    <section className="relative isolate overflow-hidden bg-page">
      <div className="mx-auto grid max-w-[90rem] items-center gap-7 px-4 py-8 sm:gap-9 sm:px-6 sm:py-10 lg:grid-cols-[0.92fr_1.08fr] lg:gap-12 lg:px-10 lg:py-12">
        <div className="relative z-10 max-w-2xl">
          <p className="mb-4 text-xs font-bold uppercase tracking-[0.22em] text-forest">
            Greenmince · Trivandrum
          </p>
          <h1 className="font-display text-[2.65rem] leading-[1.08] tracking-[-0.035em] text-forest sm:text-6xl lg:text-7xl">
            Freshness for your everyday table.
          </h1>
          <p className="mt-5 max-w-xl text-base leading-7 text-ink/75 sm:mt-6 sm:text-lg sm:leading-8">
            Explore fresh meals, produce and ready-to-cook foods available from Greenmince.
          </p>
          <div className="mt-6 flex flex-wrap gap-3 sm:mt-8">
            <a className="button-primary" href="#shop-categories">
              Explore available food <ArrowRight aria-hidden="true" className="size-4" />
            </a>
            <a className="button-secondary" href="#daily-meals">
              See daily meals <ArrowDown aria-hidden="true" className="size-4" />
            </a>
          </div>
          <p className="mt-4 max-w-lg text-xs leading-5 text-ink/60">
            Current delivery dates and availability are shown when available.
          </p>
        </div>

        <div
          className="hero-photo-placeholder relative aspect-[4/3] w-full overflow-hidden rounded-[18px] border border-line bg-sage sm:rounded-[22px] lg:aspect-[1.2/1]"
          role="img"
          aria-label="Food photography is not available yet"
        >
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-[radial-gradient(ellipse_at_78%_18%,rgba(181,154,97,0.32),transparent_38%),radial-gradient(ellipse_at_20%_80%,rgba(36,75,50,0.18),transparent_44%)]"
          />
          <div
            aria-hidden="true"
            className="absolute -right-12 -top-16 size-64 rounded-full border border-forest/15 sm:size-80"
          />
          <div
            aria-hidden="true"
            className="absolute -bottom-24 left-[-4rem] size-72 rounded-full border border-gold/40 sm:size-96"
          />
          <div className="absolute inset-x-4 bottom-4 flex items-center justify-between gap-4 rounded-2xl border border-white/70 bg-surface/95 p-4 shadow-sm sm:inset-x-6 sm:bottom-6 sm:p-5">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-forest">
                Greenmince
              </p>
              <p className="mt-1.5 font-display text-xl leading-tight text-ink sm:text-2xl">
                A considered everyday table
              </p>
              <p className="mt-2 text-xs text-ink/65">Food imagery is not available here yet.</p>
            </div>
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-secondary text-forest sm:size-12">
              <Leaf aria-hidden="true" className="size-5" strokeWidth={1.5} />
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
