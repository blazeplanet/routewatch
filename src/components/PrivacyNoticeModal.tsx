import React from 'react';
import { ShieldAlert, HardDrive, MapPin } from 'lucide-react';

interface PrivacyNoticeModalProps {
  open: boolean;
  isFirstRun: boolean;
  onAccept: () => void;
}

export const PrivacyNoticeModal: React.FC<PrivacyNoticeModalProps> = ({
  open,
  isFirstRun,
  onAccept,
}) => {
  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-notice-title"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-[#131822] border border-white/10 p-6 shadow-2xl">
        <div className="w-10 h-1 rounded-full bg-slate-700 mx-auto mb-4 sm:hidden" />

        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center shrink-0">
            <ShieldAlert className="w-5 h-5 text-amber-400" />
          </div>
          <div>
            <h2
              id="privacy-notice-title"
              className="text-lg font-semibold text-slate-100"
            >
              Public-Place &amp; Privacy Notice
            </h2>
            <p className="text-xs text-slate-400">
              Personal safety log · On-device only
            </p>
          </div>
        </div>

        <div className="mt-5 space-y-4 text-sm text-slate-300 leading-relaxed">
          <div className="flex gap-3">
            <MapPin className="w-4 h-4 text-amber-400 shrink-0 mt-1" />
            <p>
              <strong className="text-slate-100 font-medium">
                Public places only:
              </strong>{' '}
              Only capture sightings from public streets, parking lots, or
              locations where you have a lawful right to observe. Never use this
              tool to intrude on private property.
            </p>
          </div>

          <div className="flex gap-3">
            <HardDrive className="w-4 h-4 text-sky-400 shrink-0 mt-1" />
            <p>
              <strong className="text-slate-100 font-medium">
                100% local storage:
              </strong>{' '}
              Your photos, GPS history, and vehicle logs stay on this device in
              IndexedDB. There are no accounts, no cloud database, and no
              cross-user sharing. Captured frames are sent only to the vision
              analyzer to read vehicle attributes.
            </p>
          </div>

          <p className="text-xs text-slate-400 bg-white/[0.03] border border-white/5 rounded-xl p-3">
            Repeat vehicle sightings are often ordinary coincidence—shared
            commutes, common makes and colors, or your own routine routes.
            Assessments describe spatial patterns only and never determine intent.
          </p>
        </div>

        <button
          type="button"
          onClick={onAccept}
          className="mt-6 w-full min-h-[48px] rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 active:scale-[0.99] transition"
        >
          {isFirstRun ? 'I Understand — Start Logging' : 'Close'}
        </button>
      </div>
    </div>
  );
};
