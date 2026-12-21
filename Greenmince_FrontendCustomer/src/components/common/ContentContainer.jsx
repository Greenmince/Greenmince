export default function ContentContainer({ id, className = '', children, ...props }) {
  return (
    <section
      id={id}
      className={`mx-auto w-full max-w-[90rem] px-4 sm:px-6 lg:px-10 ${className}`}
      {...props}
    >
      {children}
    </section>
  );
}
