import React, { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  CheckCircle2,
  Cloud,
  CloudOff,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FileSpreadsheet,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { exportAsJsonPayload, exportSightingsAsCsv } from '../db/indexedDb';
import { FIREBASE_CONSOLE_DATA_URL } from '../firebase';
import {
  createEncryptedBackup,
  decryptBackupEnvelope,
  type TrackerBackupPayload,
} from '../services/cryptoBackup';
import { PWAInstallButton } from './PWAInstallButton';
import type {
  AppSettings,
  LocationBreadcrumb,
  Sighting,
  VehicleProfile,
} from '../types/tracker';

interface SettingsScreenProps {
  profiles: VehicleProfile[];
  sightings: Sighting[];
  locationHistory: LocationBreadcrumb[];
  settings: AppSettings;
  user: User | null;
  cloudSyncing: boolean;
  cloudSyncError: string | null;
  cloudQuotaExceeded: boolean;
  lastCloudSyncAt: number | null;
  onSignInCloud: () => Promise<void>;
  onSignOutCloud: () => Promise<void>;
  onSyncNow: () => Promise<void>;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onRestoreBackup: (
    payload: TrackerBackupPayload,
    mode: 'merge' | 'replace'
  ) => Promise<{ profilesCount: number; sightingsCount: number }>;
  onWipeAllData: () => Promise<void>;
  onOpenPrivacyNotice: () => void;
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SettingsScreen: React.FC<SettingsScreenProps> = ({
  profiles,
  sightings,
  locationHistory,
  settings,
  user,
  cloudSyncing,
  cloudSyncError,
  cloudQuotaExceeded,
  lastCloudSyncAt,
  onSignInCloud,
  onSignOutCloud,
  onSyncNow,
  onUpdateSettings,
  onRestoreBackup,
  onWipeAllData,
  onOpenPrivacyNotice,
}) => {
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [storageUsageBytes, setStorageUsageBytes] = useState<number | null>(null);

  // Encrypted export state
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState('');
  const [showExportPass, setShowExportPass] = useState(false);
  const [includeThumbnails, setIncludeThumbnails] = useState(true);
  const [exportingEncrypted, setExportingEncrypted] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  // Encrypted import/restore state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importFileText, setImportFileText] = useState<string | null>(null);
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [showImportPass, setShowImportPass] = useState(false);
  const [restoreMode, setRestoreMode] = useState<'merge' | 'replace'>('merge');
  const [confirmReplaceRestore, setConfirmReplaceRestore] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  useEffect(() => {
    if (navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then((est) => {
          if (typeof est.usage === 'number') {
            setStorageUsageBytes(est.usage);
          }
        })
        .catch(() => {});
    }
  }, [profiles.length, sightings.length, locationHistory.length]);

  const handleExportJson = () => {
    const payload = exportAsJsonPayload(profiles, sightings, locationHistory);
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(
      `routewatch-backup-${stamp}.json`,
      payload,
      'application/json'
    );
  };

  const handleExportCsv = () => {
    const csv = exportSightingsAsCsv(sightings, profiles);
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(`routewatch-sightings-${stamp}.csv`, csv, 'text/csv');
  };

  const handleExportEncrypted = async (e: React.FormEvent) => {
    e.preventDefault();
    setExportError(null);
    setExportMessage(null);

    if (exportPassphrase.length < 8) {
      setExportError('Use a passphrase of at least 8 characters.');
      return;
    }
    if (exportPassphrase !== exportPassphraseConfirm) {
      setExportError('Passphrases do not match.');
      return;
    }

    setExportingEncrypted(true);
    try {
      const envelope = await createEncryptedBackup({
        profiles,
        sightings,
        locationHistory,
        settings,
        passphrase: exportPassphrase,
        includeThumbnails,
      });
      const json = JSON.stringify(envelope);
      const stamp = new Date().toISOString().slice(0, 10);
      triggerDownload(
        `routewatch-encrypted-${stamp}.stbak`,
        json,
        'application/octet-stream'
      );
      setExportPassphrase('');
      setExportPassphraseConfirm('');
      setExportMessage(
        `Encrypted backup downloaded (${formatBytes(
          new Blob([json]).size
        )}, AES-256-GCM + ${envelope.compression === 'gzip' ? 'gzip' : 'raw'}).`
      );
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Encrypted backup export failed.'
      );
    } finally {
      setExportingEncrypted(false);
    }
  };

  const executeRestore = async () => {
    if (!importFileText) return;
    setRestoring(true);
    setImportError(null);
    setImportMessage(null);
    try {
      const payload = await decryptBackupEnvelope(
        importFileText,
        importPassphrase
      );
      const result = await onRestoreBackup(payload, restoreMode);
      setImportPassphrase('');
      setImportFileText(null);
      setImportFileName(null);
      setConfirmReplaceRestore(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setImportMessage(
        `Restored ${result.profilesCount} profiles and ${result.sightingsCount} sightings (${restoreMode === 'merge' ? 'merged' : 'replaced local data'}).`
      );
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : 'Failed to decrypt and restore backup.'
      );
    } finally {
      setRestoring(false);
    }
  };

  const handleRestoreSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setImportError(null);
    setImportMessage(null);
    if (!importFileText) {
      setImportError('Select an encrypted .stbak backup file first.');
      return;
    }
    if (!importPassphrase) {
      setImportError('Enter the passphrase for this backup file.');
      return;
    }
    if (restoreMode === 'replace') {
      setConfirmReplaceRestore(true);
      return;
    }
    void executeRestore();
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-[#0B0E14] p-4 sm:p-6">
      <div className="max-w-3xl mx-auto space-y-6 pb-8">
        <div>
          <h1 className="text-xl font-bold text-slate-100">
            Settings &amp; Privacy
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            All vehicle records, photos, and GPS history stay locally on this
            device in IndexedDB.
          </p>
        </div>

        {/* PWA Install Prompt */}
        <PWAInstallButton />

        {/* Cloud Database & Cross-Device Account Sync */}
        <section className="rounded-2xl bg-[#131822] border border-white/10 p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              {user ? (
                <Cloud className="w-4 h-4 text-emerald-400" />
              ) : (
                <CloudOff className="w-4 h-4 text-slate-400" />
              )}
              <div>
                <h2 className="text-sm font-semibold text-slate-100">
                  Cloud Database Backup &amp; Sync
                </h2>
                <p className="text-[11px] text-slate-400 mt-0.5">
                  Stores your vehicle profiles and compressed sighting thumbnails in
                  your own private cloud database across devices.
                </p>
              </div>
            </div>
          </div>

          {user ? (
            <div className="rounded-xl bg-[#0B0E14] border border-white/10 p-3.5 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-slate-100 truncate">
                    {user.displayName || 'Signed-in User'}
                  </div>
                  <div className="text-[11px] text-slate-400 truncate">
                    {user.email}
                  </div>
                </div>
                <span className="text-[11px] font-medium text-emerald-400 shrink-0">
                  {cloudSyncing
                    ? 'Syncing...'
                    : lastCloudSyncAt
                      ? `Synced ${new Date(lastCloudSyncAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}`
                      : 'Connected'}
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={cloudSyncing}
                  onClick={() => void onSyncNow()}
                  className="flex-1 min-h-[42px] px-3 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-200 text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-sky-500/25 disabled:opacity-50 transition"
                >
                  {cloudSyncing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>Sync Now</span>
                </button>

                <button
                  type="button"
                  onClick={() => void onSignOutCloud()}
                  className="min-h-[42px] px-3.5 rounded-xl bg-white/5 border border-white/10 text-slate-300 text-xs font-medium flex items-center justify-center gap-1.5 hover:bg-white/10 transition"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={signingIn}
                onClick={async () => {
                  setSigningIn(true);
                  setAuthError(null);
                  try {
                    await onSignInCloud();
                  } catch (err) {
                    setAuthError(
                      err instanceof Error
                        ? err.message
                        : 'Google sign-in failed or was cancelled.'
                    );
                  } finally {
                    setSigningIn(false);
                  }
                }}
                className="w-full min-h-[48px] px-4 rounded-xl bg-white text-slate-900 font-semibold text-sm flex items-center justify-center gap-2.5 hover:bg-slate-100 disabled:opacity-60 transition shadow-sm"
              >
                {signingIn ? (
                  <Loader2 className="w-4 h-4 animate-spin text-slate-700" />
                ) : (
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 48 48" aria-hidden="true">
                    <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                    <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                    <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                    <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                  </svg>
                )}
                <span>{signingIn ? 'Signing in...' : 'Sign in with Google to Sync'}</span>
              </button>
              <p className="text-[11px] text-slate-400">
                Each user&apos;s logs and compressed photos stay isolated in their own
                cloud account. Existing local records upload automatically on sign-in.
              </p>
            </div>
          )}

          {authError && <p className="text-xs text-rose-300">{authError}</p>}
          {cloudSyncError && (
            <p className="text-xs text-amber-300">{cloudSyncError}</p>
          )}
          {cloudQuotaExceeded && (
            <p className="text-xs text-amber-200 leading-relaxed">
              Free daily cloud database quota reached (resets at midnight Pacific).{' '}
              <a
                href={FIREBASE_CONSOLE_DATA_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold"
              >
                Open database console
              </a>{' '}
              or check{' '}
              <a
                href="https://firebase.google.com/pricing#cloud-firestore"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold"
              >
                Spark plan limits
              </a>
              .
            </p>
          )}
        </section>

        {/* On-Device Storage & Map History */}
        <section className="rounded-2xl bg-[#131822] border border-white/10 p-4 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <HardDrive className="w-4 h-4 text-sky-400" />
              <h2 className="text-sm font-semibold text-slate-100">
                On-Device Storage
              </h2>
            </div>
            {storageUsageBytes !== null && (
              <span className="text-[11px] text-slate-400 tabular-nums">
                Est. used: {formatBytes(storageUsageBytes)}
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-[#0B0E14] border border-white/5 p-3">
              <div className="text-lg font-bold text-slate-100 tabular-nums">
                {profiles.length}
              </div>
              <div className="text-[11px] text-slate-400">Profiles</div>
            </div>
            <div className="rounded-xl bg-[#0B0E14] border border-white/5 p-3">
              <div className="text-lg font-bold text-slate-100 tabular-nums">
                {sightings.length}
              </div>
              <div className="text-[11px] text-slate-400">Sightings</div>
            </div>
            <div className="rounded-xl bg-[#0B0E14] border border-white/5 p-3">
              <div className="text-lg font-bold text-slate-100 tabular-nums">
                {locationHistory.length}
              </div>
              <div className="text-[11px] text-slate-400">Heat Points</div>
            </div>
          </div>

          <label className="flex items-center justify-between gap-4 pt-2 border-t border-white/10 cursor-pointer min-h-[44px]">
            <div>
              <div className="text-sm font-medium text-slate-100">
                Record location history for heat overlay
              </div>
              <div className="text-xs text-slate-400">
                Logs your GPS coordinates locally during captures and map checks.
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.storeUserLocationHistory}
              onChange={(e) =>
                void onUpdateSettings({
                  storeUserLocationHistory: e.target.checked,
                })
              }
              className="h-5 w-5 rounded accent-amber-500 shrink-0"
            />
          </label>
        </section>

        {/* Standalone Encrypted Backup & Restore */}
        <section className="rounded-2xl bg-[#131822] border border-white/10 p-4 space-y-4">
          <div className="flex items-center gap-2.5">
            <KeyRound className="w-4 h-4 text-emerald-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                Encrypted File Backup &amp; Restore
              </h2>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Compresses and encrypts your logs locally with AES-256-GCM before
                saving a portable <span className="font-mono">.stbak</span> file.
              </p>
            </div>
          </div>

          {/* Export Encrypted Form */}
          <form
            onSubmit={(e) => void handleExportEncrypted(e)}
            className="rounded-xl bg-[#0B0E14] border border-white/10 p-3.5 space-y-3"
          >
            <div className="text-xs font-semibold text-slate-200">
              Create Encrypted Backup File
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="relative">
                <input
                  type={showExportPass ? 'text' : 'password'}
                  value={exportPassphrase}
                  onChange={(e) => setExportPassphrase(e.target.value)}
                  placeholder="Passphrase (min 8 chars)"
                  autoComplete="new-password"
                  className="w-full min-h-[44px] rounded-xl bg-[#131822] border border-white/10 pl-3 pr-10 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={() => setShowExportPass((v) => !v)}
                  aria-label="Toggle passphrase visibility"
                  className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-200"
                >
                  {showExportPass ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>

              <input
                type={showExportPass ? 'text' : 'password'}
                value={exportPassphraseConfirm}
                onChange={(e) => setExportPassphraseConfirm(e.target.value)}
                placeholder="Confirm passphrase"
                autoComplete="new-password"
                className="w-full min-h-[44px] rounded-xl bg-[#131822] border border-white/10 px-3 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-400"
              />
            </div>

            <label className="flex items-center justify-between gap-3 text-xs text-slate-300 cursor-pointer min-h-[36px]">
              <span>Include vehicle photo thumbnails in encrypted file</span>
              <input
                type="checkbox"
                checked={includeThumbnails}
                onChange={(e) => setIncludeThumbnails(e.target.checked)}
                className="h-4 w-4 rounded accent-emerald-500 shrink-0"
              />
            </label>

            {exportError && (
              <p className="text-xs text-rose-300">{exportError}</p>
            )}
            {exportMessage && (
              <div className="text-xs text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{exportMessage}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={exportingEncrypted}
              className="w-full min-h-[46px] px-4 rounded-xl bg-emerald-500 text-slate-950 text-xs font-semibold flex items-center justify-center gap-2 hover:bg-emerald-400 disabled:opacity-50 transition"
            >
              {exportingEncrypted ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Lock className="w-4 h-4" />
              )}
              <span>
                {exportingEncrypted
                  ? 'Compressing & Encrypting...'
                  : 'Export Encrypted (.stbak)'}
              </span>
            </button>
          </form>

          {/* Import / Decrypt Form */}
          <form
            onSubmit={handleRestoreSubmit}
            className="rounded-xl bg-[#0B0E14] border border-white/10 p-3.5 space-y-3"
          >
            <div className="text-xs font-semibold text-slate-200">
              Decrypt &amp; Restore Backup File
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".stbak,.json,application/json,application/octet-stream"
              onChange={(e) => {
                const file = e.target.files?.[0];
                setImportError(null);
                setImportMessage(null);
                if (!file) {
                  setImportFileText(null);
                  setImportFileName(null);
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                  setImportFileText(String(reader.result ?? ''));
                  setImportFileName(file.name);
                };
                reader.onerror = () => {
                  setImportError('Unable to read the selected file.');
                };
                reader.readAsText(file);
              }}
              className="w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-white/10 file:text-slate-100 hover:file:bg-white/15 cursor-pointer"
            />

            {importFileName && (
              <div className="text-[11px] text-sky-300 truncate">
                Loaded file: {importFileName}
              </div>
            )}

            <div className="relative">
              <input
                type={showImportPass ? 'text' : 'password'}
                value={importPassphrase}
                onChange={(e) => setImportPassphrase(e.target.value)}
                placeholder="Enter backup passphrase"
                autoComplete="current-password"
                className="w-full min-h-[44px] rounded-xl bg-[#131822] border border-white/10 pl-3 pr-10 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-400"
              />
              <button
                type="button"
                onClick={() => setShowImportPass((v) => !v)}
                aria-label="Toggle import passphrase visibility"
                className="absolute right-2 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-200"
              >
                {showImportPass ? (
                  <EyeOff className="w-4 h-4" />
                ) : (
                  <Eye className="w-4 h-4" />
                )}
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[#131822] border border-white/10 text-xs">
              <button
                type="button"
                onClick={() => setRestoreMode('merge')}
                className={`min-h-[36px] rounded-lg font-medium transition ${
                  restoreMode === 'merge'
                    ? 'bg-[#1A212E] text-slate-100'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Merge with current
              </button>
              <button
                type="button"
                onClick={() => setRestoreMode('replace')}
                className={`min-h-[36px] rounded-lg font-medium transition ${
                  restoreMode === 'replace'
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Replace local logs
              </button>
            </div>

            {importError && (
              <p className="text-xs text-rose-300">{importError}</p>
            )}
            {importMessage && (
              <div className="text-xs text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{importMessage}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={restoring || !importFileText}
              className="w-full min-h-[46px] px-4 rounded-xl bg-sky-500/15 border border-sky-500/35 text-sky-200 text-xs font-semibold flex items-center justify-center gap-2 hover:bg-sky-500/25 disabled:opacity-45 transition"
            >
              {restoring ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              <span>
                {restoring ? 'Decrypting & Restoring...' : 'Decrypt & Restore'}
              </span>
            </button>
          </form>
        </section>

        {/* Export & Delete Controls */}
        <section className="rounded-2xl bg-[#131822] border border-white/10 p-4 space-y-3">
          <div className="flex items-center gap-2.5">
            <Download className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Plaintext Export &amp; Data Control
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={handleExportJson}
              className="min-h-[48px] px-4 py-3 rounded-xl bg-[#0B0E14] border border-white/15 text-slate-100 text-sm font-medium flex items-center justify-center gap-2 hover:border-amber-400/50 transition"
            >
              <FileJson className="w-4 h-4 text-amber-400" />
              <span>Export (JSON)</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="min-h-[48px] px-4 py-3 rounded-xl bg-[#0B0E14] border border-white/15 text-slate-100 text-sm font-medium flex items-center justify-center gap-2 hover:border-sky-400/50 transition"
            >
              <FileSpreadsheet className="w-4 h-4 text-sky-400" />
              <span>Export (CSV)</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onOpenPrivacyNotice}
            className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-white/5 border border-white/10 text-slate-200 text-xs font-medium flex items-center justify-center gap-2 hover:bg-white/10 transition"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span>Review Public-Place &amp; Privacy Notice</span>
          </button>

          <button
            type="button"
            onClick={() => setConfirmWipe(true)}
            className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-sm font-semibold flex items-center justify-center gap-2 hover:bg-rose-500/20 transition"
          >
            <Trash2 className="w-4 h-4" />
            <span>Delete All Data</span>
          </button>
        </section>

        {/* Future Feature Stubs */}
        <section className="rounded-2xl bg-[#131822] border border-white/10 p-4 space-y-3">
          <div className="flex items-center gap-2.5">
            <Lock className="w-4 h-4 text-slate-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Planned Features (Stubs)
            </h2>
          </div>

          <div className="divide-y divide-white/10 text-xs">
            <div className="py-2.5 flex items-center justify-between gap-3">
              <div>
                <div className="font-medium text-slate-200">
                  Continuous Dashcam Scan Mode
                </div>
                <div className="text-slate-400 mt-0.5">
                  Interval frame sampling while mounted.
                </div>
              </div>
              <span className="text-slate-500 shrink-0">Coming later</span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <div>
                <div className="font-medium text-slate-200">
                  Offline On-Device Plate OCR
                </div>
                <div className="text-slate-400 mt-0.5">
                  Local WebGPU vision fallback without network access.
                </div>
              </div>
              <span className="text-slate-500 shrink-0">Coming later</span>
            </div>
          </div>
        </section>
      </div>

      {/* Confirm Replace Restore Modal */}
      {confirmReplaceRestore && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4">
          <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-[#131822] border border-white/10 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">
                Replace Current Local Logs?
              </h3>
              <button
                type="button"
                onClick={() => setConfirmReplaceRestore(false)}
                aria-label="Cancel replace restore"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              This will overwrite your existing {profiles.length} local profiles
              and {sightings.length} sightings with the contents of{' '}
              <span className="font-mono text-slate-100">
                {importFileName || 'selected backup'}
              </span>
              .
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmReplaceRestore(false)}
                className="flex-1 min-h-[44px] rounded-xl bg-slate-800 text-slate-200 text-sm font-medium hover:bg-slate-700 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={restoring}
                onClick={() => void executeRestore()}
                className="flex-1 min-h-[44px] rounded-xl bg-amber-500 text-slate-950 text-sm font-semibold hover:bg-amber-400 disabled:opacity-50 transition"
              >
                {restoring ? 'Restoring...' : 'Replace & Restore'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Delete All Modal */}
      {confirmWipe && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4">
          <div className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-2xl bg-[#131822] border border-white/10 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">
                Delete All Local Data?
              </h3>
              <button
                type="button"
                onClick={() => setConfirmWipe(false)}
                aria-label="Cancel delete all"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-300 leading-relaxed">
              This permanently erases all {profiles.length} vehicle profiles,{' '}
              {sightings.length} sightings, thumbnails, and location history
              from IndexedDB on this device. This cannot be undone.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmWipe(false)}
                className="flex-1 min-h-[44px] rounded-xl bg-slate-800 text-slate-200 text-sm font-medium hover:bg-slate-700 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={wiping}
                onClick={async () => {
                  setWiping(true);
                  await onWipeAllData();
                  setWiping(false);
                  setConfirmWipe(false);
                }}
                className="flex-1 min-h-[44px] rounded-xl bg-rose-600 text-white text-sm font-semibold hover:bg-rose-500 disabled:opacity-50 transition"
              >
                {wiping ? 'Deleting...' : 'Delete Everything'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
