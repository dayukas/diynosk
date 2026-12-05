import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'An unexpected error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen grid place-items-center bg-[#070709] px-4 text-center text-[#f4f1f0]">
          <div className="max-w-md rounded-2xl border border-white/10 bg-[#111116] p-6 space-y-4">
            <h1 className="font-display text-xl font-bold text-white">Something went wrong</h1>
            <p className="text-xs leading-relaxed text-[#a8a2a5] break-words">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-xl bg-[#e11d48] hover:bg-[#be123c] px-5 py-2.5 text-xs font-semibold text-white cursor-pointer"
            >
              Reload app
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
