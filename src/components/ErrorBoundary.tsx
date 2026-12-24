import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  onReset?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || 'هەڵەیەکی چاوەڕواننەکراو ڕوویدا.',
    };
  }

  handleRecover = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          dir="rtl"
          className="flex min-h-[60vh] flex-col items-center justify-center p-6 text-center"
        >
          <div className="max-w-md rounded-2xl border border-[#242A36] bg-[#13161D] p-6">
            <AlertTriangle className="mx-auto mb-3 h-10 w-10 text-[#D99A26]" />
            <h2 className="mb-2 text-lg font-bold text-[#F3F5F8]">
              کێشەیەک لە پیشانداندا ڕوویدا
            </h2>
            <p className="mb-5 text-sm leading-relaxed text-[#9BA3B4]">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={this.handleRecover}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[#D99A26] px-5 py-2.5 text-sm font-bold text-[#0B0D11] transition hover:bg-[#E7AA36]"
            >
              <RotateCcw className="h-4 w-4" />
              گەڕانەوە بەبێ نوێکردنەوەی پەڕە
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
