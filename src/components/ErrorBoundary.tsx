import { Component, type ErrorInfo, type ReactNode } from "react";
import { APP_NAME, COMPANY_ATTRIBUTION } from "../constants/jarvisDefaults";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error.message || "An unexpected error occurred.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("JARVIS ErrorBoundary:", error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex jarvis-viewport-h w-full items-center justify-center bg-[#F9FAFB] p-6 text-center text-zinc-900 dark:bg-[#0F1115] dark:text-zinc-100">
          <div className="max-w-xs space-y-4 rounded-3xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-[#171a22]">
            <h1 className="font-display text-xl font-semibold text-zinc-900 dark:text-white">
              {APP_NAME}
            </h1>
            <p className="text-sm text-rose-600 dark:text-rose-200">
              Something went wrong while syncing your session.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] w-full rounded-xl bg-[var(--jarvis-accent)] text-sm font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] transition-colors"
            >
              Reload App
            </button>
            <p className="text-xs text-zinc-500">{COMPANY_ATTRIBUTION}</p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
