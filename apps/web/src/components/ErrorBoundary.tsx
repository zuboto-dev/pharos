import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RotateCcw, TriangleAlert } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class AppErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Pharos UI error:', error, info.componentStack);
  }

  handleReset = () => {
    try {
      window.localStorage.removeItem('pharos-v2-m1-workspace-v1');
      window.localStorage.removeItem('pharos-v2-m1-workspace-v2');
    } catch {
      // Ignore storage errors
    }
    window.location.assign('/');
  };

  override render() {
    if (!this.state.error) return this.props.children;

    // Plain words on screen; the raw error text only in the tooltip for whoever debugs it.
    const detail = this.state.error.message || 'Unknown error';
    return (
      <div
        className="flex min-h-screen items-center justify-center p-6"
        style={{ background: 'var(--bg)', color: 'var(--ink)' }}
      >
        <div role="alert" className="flex items-center gap-3 text-lead" title={detail}>
          <TriangleAlert
            className="h-5 w-5 shrink-0"
            style={{ color: 'var(--danger)' }}
            aria-hidden="true"
          />
          <span>This page could not be shown.</span>
          <button
            type="button"
            onClick={this.handleReset}
            title="Reload Pharos"
            className="inline-flex h-ctl cursor-pointer items-center gap-1.5 rounded-ctl px-3 text-body font-semibold"
            style={{ background: 'var(--ink)', color: 'var(--bg)' }}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Reload
          </button>
        </div>
      </div>
    );
  }
}
