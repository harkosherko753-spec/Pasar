import React from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

declare global {
  interface Window {
    __PASAR_MOUNTED__?: boolean;
  }
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'هەڵەیەکی چاوەڕواننەکراو ڕوویدا.' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          dir="rtl"
          className="flex min-h-screen flex-col items-center justify-center bg-[#0B0D11] p-6 text-center text-[#F3F5F8]"
        >
          <img
            src="/pwa-192x192.png"
            alt="پەسار"
            className="mb-4 h-16 w-16 rounded-2xl shadow-xl"
          />
          <h1 className="mb-2 text-lg font-bold">ئەپی پەسار پێویستی بە نوێکردنەوەیە</h1>
          <p className="mb-5 max-w-sm text-xs text-[#9BA3B4]">{this.state.message}</p>
          <button
            type="button"
            onClick={() => {
              if (navigator.onLine && 'caches' in window) {
                caches
                  .keys()
                  .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
                  .finally(() => window.location.reload());
                return;
              }
              window.location.reload();
            }}
            className="rounded-xl bg-[#D99A26] px-5 py-2.5 text-sm font-bold text-[#0B0D11] hover:bg-[#E7AA36]"
          >
            نوێکردنەوەی ئەپ
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

// Ask browser for persistent storage so Android/Chrome keeps saved videos & offline files for months
if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
  navigator.storage.persist().catch(() => {});
}

if (window.location.protocol === 'http:' || window.location.protocol === 'https:') {
  if (import.meta.env.PROD) {
    registerSW({
      immediate: true,
      onRegisteredSW(_url, reg) {
        if (reg) {
          const checkUpdate = () => {
            if (navigator.onLine) {
              reg.update().catch(() => {});
            }
          };
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
              checkUpdate();
            }
          });
          window.setInterval(checkUpdate, 6 * 60 * 60 * 1000);
        }
      },
    });
  } else if ('serviceWorker' in navigator) {
    // Ensure dev preview/standalone isn't stuck with an old broken dev service worker
    navigator.serviceWorker.getRegistrations().then((regs) => {
      for (const r of regs) {
        if (r.active?.scriptURL?.includes('dev-sw')) {
          r.unregister().catch(() => {});
        }
      }
    }).catch(() => {});
  }
}

window.addEventListener('vite:preloadError', () => {
  window.location.reload();
});

window.__PASAR_MOUNTED__ = true;

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);
