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
        <div className="flex jarvis-viewport-h w-full items-center justify-center bg-[#030914] p-6 text-center text-slate-100">
          <div className="max-w-xs space-y-4 rounded-3xl border border-white/10 bg-[#081326] p-6">
            <h1 className="font-display text-xl font-semibold text-white">
              {APP_NAME}
            </h1>
            <p className="text-sm text-rose-200">
              Something went wrong while syncing your session.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] w-full rounded-xl bg-sky-500 text-sm font-semibold text-slate-950"
            >
              Reload App
            </button>
            <p className="text-xs text-slate-500">{COMPANY_ATTRIBUTION}</p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
