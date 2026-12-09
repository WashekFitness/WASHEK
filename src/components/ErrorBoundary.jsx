import React from 'react';
import { AlertCircle, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

const STALE_CHUNK_RELOAD_KEY = 'washek_stale_chunk_reload_at';

function isRecoverableStaleChunkError(error) {
  const str = `${error?.message || ''} ${error?.stack || ''}`;
  return (
    /Cannot read properties of null \(reading '(?:useContext|useState|useEffect|useRef|useMemo|useCallback|useLayoutEffect|useReducer)'\)/.test(str) ||
    str.includes('Invalid hook call') ||
    str.includes('Outdated Optimize Dep') ||
    str.includes('Failed to fetch dynamically imported module') ||
    str.includes('Importing a module script failed') ||
    str.includes('Loading chunk')
  );
}

function canAttemptStaleChunkReload() {
  try {
    const last = Number(window.sessionStorage.getItem(STALE_CHUNK_RELOAD_KEY) || 0);
    return !last || Date.now() - last > 12000;
  } catch {
    return false;
  }
}

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null, isRecoveringReload: false };
  }

  static getDerivedStateFromError(error) {
    const str = `${error?.message || ''} ${error?.stack || ''}`;
    if (
      str.includes('chrome-extension://') ||
      str.includes('moz-extension://') ||
      str.includes('MetaMask') ||
      str.includes('metamask') ||
      str.includes('nkbihfbeogaeaoehlefnkodbefgpgknn') ||
      str.includes('Failed to connect to MetaMask')
    ) {
      return { hasError: false, error: null, isRecoveringReload: false };
    }
    if (isRecoverableStaleChunkError(error) && canAttemptStaleChunkReload()) {
      return { hasError: true, error, isRecoveringReload: true };
    }
    return { hasError: true, error, isRecoveringReload: false };
  }

  componentDidCatch(error, errorInfo) {
    if (this.state.isRecoveringReload) {
      try {
        window.sessionStorage.setItem(STALE_CHUNK_RELOAD_KEY, String(Date.now()));
        window.location.reload();
        return;
      } catch {
        // fall through to standard error logging & manual reload UI
      }
    }
    console.error('[ErrorBoundary caught error]:', error, errorInfo);
  }

  handleReload = () => {
    window.location.reload();
  };

  render() {
    if (this.state.hasError && this.state.isRecoveringReload) {
      return (
        <div className="min-h-[50vh] flex flex-col items-center justify-center p-6 text-center space-y-3">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-muted border-t-primary" />
          <p className="text-xs text-muted-foreground">Refreshing app modules…</p>
        </div>
      );
    }

    if (this.state.hasError) {
      return (
        <div className="min-h-[50vh] flex flex-col items-center justify-center p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-destructive/15 text-destructive flex items-center justify-center">
            <AlertCircle className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-lg font-bold">Something went wrong</h2>
            <p className="text-xs text-muted-foreground max-w-sm">
              An unexpected error occurred while loading this page. Please refresh to continue.
            </p>
          </div>
          <Button
            size="sm"
            onClick={this.handleReload}
            className="text-xs font-semibold gap-1.5"
          >
            <RotateCw className="w-3.5 h-3.5" />
            <span>Reload Page</span>
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}
