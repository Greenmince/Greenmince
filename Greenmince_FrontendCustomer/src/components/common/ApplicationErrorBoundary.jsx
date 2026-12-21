import { Component } from 'react';

export default class ApplicationErrorBoundary extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <main className="mx-auto max-w-xl px-4 py-16" role="alert">
          <h1 className="text-2xl font-semibold">This page could not be displayed</h1>
          <p className="mt-3 text-neutral-700">Please return home and try again.</p>
          <a className="mt-4 inline-block underline" href="/">
            Return home
          </a>
        </main>
      );
    }
    return this.props.children;
  }
}
