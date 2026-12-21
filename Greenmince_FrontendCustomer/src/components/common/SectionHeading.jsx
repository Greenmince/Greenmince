export default function SectionHeading({ eyebrow, title, description, id, action }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:mb-8 sm:flex-row sm:items-end sm:justify-between">
      <div className="max-w-2xl">
        {eyebrow ? (
          <p className="mb-2 text-xs font-bold uppercase tracking-[0.18em] text-forest">
            {eyebrow}
          </p>
        ) : null}
        <h2 id={id} className="font-display text-3xl leading-tight text-ink sm:text-4xl">
          {title}
        </h2>
        {description ? (
          <p className="mt-3 max-w-xl text-sm leading-6 text-ink/75">{description}</p>
        ) : null}
      </div>
      {action}
    </div>
  );
}
