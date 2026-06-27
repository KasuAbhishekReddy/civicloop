import { Component, type ReactNode } from 'react';

interface Props { children: ReactNode; }
interface State { error: Error | null; }

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    // Surface in the console for debugging.
    console.error('CivicLoop render error:', error);
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{ maxWidth: 640, margin: '60px auto', padding: 24, background: '#fff', border: '1px solid #E7ECF3', borderRadius: 16 }}>
          <h2 style={{ color: '#dc2626', marginTop: 0 }}>Something broke while rendering</h2>
          <p style={{ color: '#64748B' }}>This is a bug — please paste this message back so it can be fixed:</p>
          <pre style={{ background: '#0f172a', color: '#fca5a5', padding: 14, borderRadius: 10, overflow: 'auto', fontSize: 12 }}>
            {String(this.state.error?.stack || this.state.error?.message || this.state.error)}
          </pre>
        </div>
      );
    }
    return this.props.children;
  }
}
