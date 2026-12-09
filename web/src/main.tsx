import { Component, type ErrorInfo, type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AllCommunityModule, ModuleRegistry } from 'ag-grid-community';
import App from './App';
import './index.css';

ModuleRegistry.registerModules([AllCommunityModule]);

interface BoundaryState {
  error: Error | null;
}

class TerminalErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Stratum runtime error:', error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-[#070b11] p-6 text-slate-200">
          <div className="stratum-card max-w-md rounded-xl p-6 text-center">
            <div className="mb-2 font-mono text-[11px] font-semibold uppercase tracking-wider text-sky-400">
              Stratum · Recovery Guard
            </div>
            <h1 className="text-base font-semibold text-white">Display module encountered an error</h1>
            <p className="mt-2 font-mono text-xs text-slate-400 break-words">
              {this.state.error.message || 'Unexpected rendering fault'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-5 rounded-lg bg-sky-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-300"
            >
              Reload Terminal
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TerminalErrorBoundary>
      <App />
    </TerminalErrorBoundary>
  </StrictMode>
);
