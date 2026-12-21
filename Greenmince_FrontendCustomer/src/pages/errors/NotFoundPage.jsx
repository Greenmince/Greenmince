import { Link } from 'react-router';

export default function NotFoundPage() {
  return (
    <section>
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="mt-3">That page may have moved or is not available yet.</p>
      <Link className="mt-4 inline-block underline" to="/">
        Return home
      </Link>
    </section>
  );
}
