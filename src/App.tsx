import React, { useEffect, useMemo, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { Camera, Cloud, List, Map as MapIcon, Settings as SettingsIcon } from 'lucide-react';
import { CameraScreen } from './components/CameraScreen';
import { LogScreen } from './components/LogScreen';
import { MapScreen } from './components/MapScreen';
import { OfflineIndicator } from './components/OfflineIndicator';
import { PrivacyNoticeModal } from './components/PrivacyNoticeModal';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsScreen } from './components/SettingsScreen';
import { FIREBASE_CONSOLE_DATA_URL } from './firebase';
import { useTrackerStore } from './hooks/useTrackerStore';
import type { ActiveTab } from './types/tracker';

const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';

export default function App() {
  const {
    isLoaded,
    user,
    cloudSyncing,
    cloudSyncError,
    cloudQuotaExceeded,
    lastCloudSyncAt,
    signInCloud,
    signOutCloud,
    syncNow,
    sightings,
    profiles,
    locationHistory,
    settings,
    recordLocation,
    ingestDetectedVehicles,
    refreshAssessment,
    mergeProfiles,
    splitSightingToNewProfile,
    deleteSighting,
    deleteProfile,
    updateProfileDetails,
    updateSettings,
    wipeAllData,
    restoreEncryptedBackup,
    semanticSearchProfiles,
    findVisuallySimilarProfiles,
    scoreProfilesWithDecisions,
  } = useTrackerStore();

  const [activeTab, setActiveTab] = useState<ActiveTab>('capture');
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [focusedMapProfileId, setFocusedMapProfileId] = useState<string | null>(
    null
  );
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  useEffect(() => {
    const handleQuota = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuota);
  }, []);

  const flaggedCount = useMemo(
    () => profiles.filter((p) => p.isFlagged).length,
    [profiles]
  );

  const isFirstRun = isLoaded && !settings.privacyNoticeAccepted;
  const privacyModalOpen = isFirstRun || showPrivacyModal;

  const handleOpenProfileInLog = (profileId: string) => {
    setSelectedProfileId(profileId);
    setActiveTab('log');
  };

  const handleOpenProfileOnMap = (profileId?: string) => {
    setFocusedMapProfileId(profileId ?? null);
    setActiveTab('map');
  };

  const content = (
    <div className="h-dvh w-full flex flex-col bg-[#0B0E14] text-slate-100 overflow-hidden">
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {cloudQuotaExceeded && (
        <div className="bg-amber-950/90 border-b border-amber-500/40 text-amber-200 px-4 py-2 text-xs text-center z-50">
          Cloud database daily free quota exceeded (resets midnight Pacific). Data remains cached locally.{' '}
          <a
            href={FIREBASE_CONSOLE_DATA_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="underline font-semibold text-amber-100"
          >
            Manage database
          </a>
        </div>
      )}

      <OfflineIndicator />

      {/* Compact Top App Header */}
      <header className="h-12 shrink-0 bg-[#0B0E14]/95 backdrop-blur-md border-b border-white/10 px-4 flex items-center justify-between gap-4 z-30">
        <span className="font-semibold text-base tracking-tight text-slate-100 whitespace-nowrap shrink-0">
          RouteWatch
        </span>

        <div className="flex items-center gap-3 shrink-0">
          {flaggedCount > 0 && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('log');
              }}
              className="text-xs font-medium text-amber-400 hover:text-amber-300 whitespace-nowrap shrink-0"
            >
              {flaggedCount} flagged
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0 ${
              user ? 'text-emerald-400 hover:text-emerald-300' : 'text-sky-400 hover:text-sky-300'
            }`}
          >
            <Cloud className="w-3.5 h-3.5" />
            <span>{user ? (cloudSyncing ? 'Syncing' : 'Cloud') : 'Sign in'}</span>
          </button>
          <PWAInstallButton compact />
        </div>
      </header>

      {/* Main Active View */}
      <main className="flex-1 min-h-0 relative overflow-hidden">
        {activeTab === 'capture' && (
          <CameraScreen
            onIngestVehicles={ingestDetectedVehicles}
            onRecordBreadcrumb={recordLocation}
            onNavigateToProfile={handleOpenProfileInLog}
            onNavigateToMap={handleOpenProfileOnMap}
          />
        )}

        {activeTab === 'map' && (
          <MapScreen
            profiles={profiles}
            sightings={sightings}
            locationHistory={locationHistory}
            showUserHeatmap={settings.showUserHeatmap}
            onToggleUserHeatmap={(next) =>
              void updateSettings({ showUserHeatmap: next })
            }
            focusedProfileId={focusedMapProfileId}
            onClearFocusedProfile={() => setFocusedMapProfileId(null)}
            onOpenProfileInLog={handleOpenProfileInLog}
            onRecordBreadcrumb={recordLocation}
            hasApiKey={Boolean(GOOGLE_MAPS_API_KEY)}
          />
        )}

        {activeTab === 'log' && (
          <LogScreen
            profiles={profiles}
            sightings={sightings}
            selectedProfileId={selectedProfileId}
            onSelectProfile={setSelectedProfileId}
            onShowOnMap={(pid) => handleOpenProfileOnMap(pid)}
            onMergeProfiles={mergeProfiles}
            onSplitSighting={splitSightingToNewProfile}
            onDeleteSighting={deleteSighting}
            onDeleteProfile={deleteProfile}
            onUpdateProfileDetails={updateProfileDetails}
            onRefreshAssessment={refreshAssessment}
            onSemanticSearch={semanticSearchProfiles}
            onFindSimilarProfiles={findVisuallySimilarProfiles}
            onScoreProfiles={scoreProfilesWithDecisions}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsScreen
            profiles={profiles}
            sightings={sightings}
            locationHistory={locationHistory}
            settings={settings}
            user={user}
            cloudSyncing={cloudSyncing}
            cloudSyncError={cloudSyncError}
            cloudQuotaExceeded={cloudQuotaExceeded}
            lastCloudSyncAt={lastCloudSyncAt}
            onSignInCloud={signInCloud}
            onSignOutCloud={signOutCloud}
            onSyncNow={syncNow}
            onUpdateSettings={updateSettings}
            onRestoreBackup={restoreEncryptedBackup}
            onWipeAllData={wipeAllData}
            onOpenPrivacyNotice={() => setShowPrivacyModal(true)}
          />
        )}
      </main>

      {/* Fixed Bottom Tab Bar */}
      <nav
        aria-label="Primary navigation"
        className="h-16 shrink-0 bg-[#0B0E14]/95 backdrop-blur-md border-t border-white/10 grid grid-cols-4 items-center z-30"
      >
        <button
          type="button"
          onClick={() => setActiveTab('capture')}
          className={`h-full min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
            activeTab === 'capture'
              ? 'text-amber-400'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Camera className="w-5 h-5" />
          <span className="text-[11px] font-medium tracking-tight">Capture</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('map')}
          className={`h-full min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
            activeTab === 'map'
              ? 'text-amber-400'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <MapIcon className="w-5 h-5" />
          <span className="text-[11px] font-medium tracking-tight">Map</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('log')}
          className={`h-full min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
            activeTab === 'log'
              ? 'text-amber-400'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <List className="w-5 h-5" />
          <span className="text-[11px] font-medium tracking-tight">Log</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('settings')}
          className={`h-full min-h-[44px] flex flex-col items-center justify-center gap-1 transition-colors ${
            activeTab === 'settings'
              ? 'text-amber-400'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <SettingsIcon className="w-5 h-5" />
          <span className="text-[11px] font-medium tracking-tight">Settings</span>
        </button>
      </nav>

      <PrivacyNoticeModal
        open={privacyModalOpen}
        isFirstRun={isFirstRun}
        onAccept={() => {
          if (isFirstRun) {
            void updateSettings({ privacyNoticeAccepted: true });
          }
          setShowPrivacyModal(false);
        }}
      />
    </div>
  );

  if (!GOOGLE_MAPS_API_KEY) {
    return content;
  }

  return (
    <APIProvider
      apiKey={GOOGLE_MAPS_API_KEY}
      libraries={['marker']}
      language="en"
      region="US"
    >
      {content}
    </APIProvider>
  );
}
