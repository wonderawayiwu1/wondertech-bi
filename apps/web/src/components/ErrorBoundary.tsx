import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface Props {
  children: React.ReactNode;
  variant?: 'page' | 'card';
  label?: string;
  fallbackTitle?: string;
  resetKey?: string;
}

interface State {
  hasError: boolean;
  message: string;
  prevResetKey?: string;
}

export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { hasError: false, message: '', prevResetKey: this.props.resetKey };

  static getDerivedStateFromError(err: Error): Partial<State> {
    return { hasError: true, message: err?.message || 'Unexpected rendering error' };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    if (props.resetKey !== state.prevResetKey) {
      return { hasError: false, message: '', prevResetKey: props.resetKey };
    }
    return null;
  }

  render() {
    if (this.state.hasError) {
      const compact = this.props.variant === 'card';
      return (
        <div
          className={`${
            compact ? 'p-4' : 'p-6'
          } rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/70 dark:bg-rose-950/30 text-slate-800 dark:text-slate-100 flex flex-col items-start gap-2.5`}
        >
          <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400 font-bold text-xs">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{this.props.label || this.props.fallbackTitle || 'Unable to render this view'}</span>
          </div>
          <p className="text-[11px] text-slate-600 dark:text-slate-300 font-mono break-all">{this.state.message}</p>
          <button
            onClick={() => this.setState({ hasError: false, message: '' })}
            className="px-2.5 py-1 rounded-lg bg-[#509EE3] hover:bg-[#3d8bd0] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" /> Retry
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
