import { Component, type ReactNode } from 'react';

interface State {
  error: Error | null;
}

/**
 * If a component crashes while rendering, show a way out instead of a blank page.
 * (Nothing is lost: the room's code lives in the shared document on the server.)
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error) {
    console.error('SyncRoom UI error:', error);
  }

  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="landing">
        <div className="landing-card" role="alert">
          <h1>Something went wrong</h1>
          <p className="tagline">
            The page hit an unexpected error. Your room’s code is saved on the server; reloading usually fixes this.
          </p>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </main>
    );
  }
}
