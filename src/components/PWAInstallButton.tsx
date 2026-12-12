import React, { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className={
          compact
            ? 'min-h-[40px] px-3 py-1.5 rounded-xl bg-amber-500 text-slate-950 text-xs font-semibold flex items-center gap-1.5 hover:bg-amber-400 active:scale-[0.98] transition whitespace-nowrap shrink-0'
            : 'w-full min-h-[48px] px-4 py-3 rounded-xl bg-amber-500 text-slate-950 text-sm font-semibold flex items-center justify-center gap-2 hover:bg-amber-400 active:scale-[0.98] transition whitespace-nowrap'
        }
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          className={
            compact
              ? 'min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-800/80 text-slate-100 text-xs font-medium flex items-center gap-1.5 hover:bg-slate-800 transition whitespace-nowrap shrink-0'
              : 'w-full min-h-[48px] px-4 py-3 rounded-xl border border-slate-700 bg-slate-800/80 text-slate-100 text-sm font-medium flex items-center justify-center gap-2 hover:bg-slate-800 transition whitespace-nowrap'
          }
        >
          <Share className="w-4 h-4 shrink-0" />
          <span>Install on iOS</span>
        </button>

        {showIOSGuide && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
            <div className="w-full max-w-sm rounded-2xl bg-[#131822] border border-white/10 p-6 shadow-2xl">
              <div className="flex items-center justify-between gap-3">
                <h3 className="text-base font-semibold text-slate-100">
                  Install on iPhone / iPad
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label="Close install guide"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-100 hover:bg-white/5"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <ol className="mt-3 space-y-2 text-sm text-slate-300 leading-relaxed">
                <li>
                  1. Tap the <strong className="text-slate-100">Share</strong> button in the Safari toolbar.
                </li>
                <li>
                  2. Scroll down and tap{' '}
                  <strong className="text-slate-100">Add to Home Screen</strong>.
                </li>
              </ol>
              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="mt-5 w-full min-h-[44px] rounded-xl bg-amber-500 text-slate-950 text-sm font-semibold hover:bg-amber-400 transition"
              >
                Got it
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
};
