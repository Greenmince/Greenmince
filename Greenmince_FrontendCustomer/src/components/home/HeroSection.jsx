import { useState } from 'react';
import { ArrowDown, ArrowRight, Leaf } from 'lucide-react';
import heroChilli from '../../assets/images/home/hero-floating-chilli.webp';
import heroLeaf from '../../assets/images/home/hero-floating-leaf.webp';
import heroLime from '../../assets/images/home/hero-floating-lime.webp';
import heroFoodImage from '../../assets/images/home/hero-fresh-food-photo.webp';

export default function HeroSection() {
  const [imageFailed, setImageFailed] = useState(false);

  return (
    <section className="relative isolate overflow-hidden bg-page">
      <div className="mx-auto grid max-w-[90rem] items-center gap-7 px-4 py-8 sm:gap-9 sm:px-6 sm:py-10 lg:grid-cols-[0.92fr_1.08fr] lg:gap-12 lg:px-10 lg:py-12">
        <div className="relative z-10 max-w-2xl">
          <p className="hero-reveal hero-reveal-eyebrow mb-4 text-xs font-bold uppercase tracking-[0.22em] text-forest">
            Greenmince, Trivandrum
          </p>
          <h1 className="hero-reveal hero-reveal-heading font-display text-[2.65rem] leading-[1.08] tracking-[-0.035em] text-forest sm:text-6xl lg:text-7xl">
            Freshness for your everyday table.
          </h1>
          <p className="hero-reveal hero-reveal-description mt-5 max-w-xl text-base leading-7 text-ink/75 sm:mt-6 sm:text-lg sm:leading-8">
            Explore fresh meals, produce and ready-to-cook foods available from Greenmince.
          </p>
          <div className="hero-reveal hero-reveal-actions mt-6 flex flex-wrap gap-3 sm:mt-8">
            <a className="button-primary" href="#shop-categories">
              Explore available food <ArrowRight aria-hidden="true" className="size-4" />
            </a>
            <a className="button-secondary" href="#daily-meals">
              See daily meals <ArrowDown aria-hidden="true" className="size-4" />
            </a>
          </div>
          <p className="hero-reveal hero-reveal-note mt-4 max-w-lg text-xs leading-5 text-ink/60">
            Current delivery dates and availability are shown when available.
          </p>
        </div>

        <div className="relative aspect-[4/3] w-full">
          {imageFailed ? (
            <div
              className="hero-photo-reveal food-image-fallback absolute inset-0"
              role="img"
              aria-label="Greenmince fresh food image unavailable"
            >
              <Leaf aria-hidden="true" className="size-8 text-forest/55" strokeWidth={1.4} />
              <span>Food image unavailable</span>
            </div>
          ) : (
            <img
              src={heroFoodImage}
              alt="A basket filled with fresh vegetables"
              width="1600"
              height="1200"
              fetchPriority="high"
              loading="eager"
              decoding="async"
              onError={() => setImageFailed(true)}
              className="hero-photo-reveal h-full w-full object-contain object-center"
            />
          )}
          {!imageFailed && (
            <>
              <img
                src={heroChilli}
                alt=""
                aria-hidden="true"
                className="hero-floating-asset hero-floating-chilli"
              />
              <img
                src={heroLeaf}
                alt=""
                aria-hidden="true"
                className="hero-floating-asset hero-floating-leaf"
              />
              <img
                src={heroLime}
                alt=""
                aria-hidden="true"
                className="hero-floating-asset hero-floating-lime"
              />
            </>
          )}
        </div>
      </div>
    </section>
  );
}
