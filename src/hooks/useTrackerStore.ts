import { useCallback, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  addLocationBreadcrumb,
  deleteAllLocalData,
  deleteProfileById,
  deleteSightingById,
  deleteSightingsBulk,
  getAllLocationBreadcrumbs,
  getAllProfiles,
  getAllSightings,
  getAppSettings,
  restoreBackupToDb,
  saveAppSettings,
  saveProfile,
  saveProfilesBulk,
  saveSighting,
  saveSightingsBulk,
} from '../db/indexedDb';
import {
  auth,
  isFirestoreQuotaError,
  signInWithGoogle,
  signOutAccount,
} from '../firebase';
import type { TrackerBackupPayload } from '../services/cryptoBackup';
import {
  createLocationBreadcrumbCloud,
  deleteProfileCloud,
  deleteSightingsCloud,
  ensureUserRootDoc,
  loadCloudTrackerData,
  pushBatchToCloud,
  upsertProfileCloud,
  upsertSettingsCloud,
  upsertSightingCloud,
  wipeAllCloudData,
} from '../services/firestoreSync';
import {
  createNewProfileFromDetection,
  haversineKm,
  matchVehicleToProfile,
  normalizePlate,
  normalizeVehicleType,
  rebuildProfileFromSightings,
  requestDecisionTriage,
  requestRepeatAssessment,
} from '../services/matching';
import {
  buildProfileSemanticText,
  rankProfilesByEmbedding,
  requestEmbeddings,
  type SemanticMatchRank,
} from '../services/semanticSearch';
import type {
  AppSettings,
  DetectedVehicle,
  LocationBreadcrumb,
  Sighting,
  VehicleProfile,
} from '../types/tracker';

export interface IngestionOutcome {
  savedSightings: Sighting[];
  affectedProfiles: VehicleProfile[];
  newlyFlaggedProfiles: VehicleProfile[];
  assessmentError?: string;
}

export function useTrackerStore() {
  const [sightings, setSightings] = useState<Sighting[]>([]);
  const [profiles, setProfiles] = useState<VehicleProfile[]>([]);
  const [locationHistory, setLocationHistory] = useState<LocationBreadcrumb[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    privacyNoticeAccepted: true,
    storeUserLocationHistory: true,
    showUserHeatmap: true,
  });
  const [isLoaded, setIsLoaded] = useState(false);

  // Firebase Auth & Cloud Sync State
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [cloudSyncing, setCloudSyncing] = useState(false);
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(null);
  const [cloudQuotaExceeded, setCloudQuotaExceeded] = useState(false);
  const [lastCloudSyncAt, setLastCloudSyncAt] = useState<number | null>(null);

  const lastBreadcrumbRef = useRef<LocationBreadcrumb | null>(null);
  const knownProfileIdsRef = useRef<Set<string>>(new Set());
  const knownSightingIdsRef = useRef<Set<string>>(new Set());
  const knownLocationIdsRef = useRef<Set<string>>(new Set());
  const hasSettingsDocRef = useRef(false);

  const handleCloudException = useCallback((err: unknown) => {
    if (isFirestoreQuotaError(err)) {
      setCloudQuotaExceeded(true);
      setCloudSyncError('Daily free Firestore quota reached. Resets at midnight Pacific.');
    } else {
      setCloudSyncError(
        err instanceof Error ? err.message : 'Cloud sync encountered an error.'
      );
    }
  }, []);

  const reloadAllLocal = useCallback(async () => {
    const [loadedSightings, loadedProfiles, loadedLocs, loadedSettings] =
      await Promise.all([
        getAllSightings(),
        getAllProfiles(),
        getAllLocationBreadcrumbs(),
        getAppSettings(),
      ]);
    setSightings(loadedSightings);
    setProfiles(loadedProfiles);
    setLocationHistory(loadedLocs);
    lastBreadcrumbRef.current = loadedLocs[0] ?? null;
    setSettings(loadedSettings);
    setIsLoaded(true);
    return {
      loadedSightings,
      loadedProfiles,
      loadedLocs,
      loadedSettings,
    };
  }, []);

  const syncWithCloudForUser = useCallback(
    async (firebaseUser: User) => {
      setCloudSyncing(true);
      setCloudSyncError(null);
      try {
        const local = await reloadAllLocal();
        await ensureUserRootDoc(firebaseUser);
        const cloud = await loadCloudTrackerData(firebaseUser.uid);

        knownProfileIdsRef.current = cloud.knownProfileIds;
        knownSightingIdsRef.current = cloud.knownSightingIds;
        knownLocationIdsRef.current = cloud.knownLocationIds;
        hasSettingsDocRef.current = cloud.hasSettingsDoc;

        // Merge local IndexedDB cache and Firestore records by ID
        const sightingMap = new Map<string, Sighting>();
        for (const s of cloud.sightings) sightingMap.set(s.id, s);
        const unsyncedSightings: Sighting[] = [];
        for (const s of local.loadedSightings) {
          const existing = sightingMap.get(s.id);
          if (!existing) {
            sightingMap.set(s.id, s);
            unsyncedSightings.push(s);
          } else if (!existing.thumbnailDataUrl && s.thumbnailDataUrl) {
            const enriched = { ...existing, thumbnailDataUrl: s.thumbnailDataUrl };
            sightingMap.set(s.id, enriched);
            unsyncedSightings.push(enriched);
          }
        }
        const mergedSightings = Array.from(sightingMap.values()).sort(
          (a, b) => b.timestamp - a.timestamp
        );

        const profileMap = new Map<string, VehicleProfile>();
        for (const p of cloud.profiles) profileMap.set(p.id, p);
        const unsyncedProfiles: VehicleProfile[] = [];
        for (const p of local.loadedProfiles) {
          if (!profileMap.has(p.id)) {
            profileMap.set(p.id, p);
            unsyncedProfiles.push(p);
          }
        }
        const mergedProfiles: VehicleProfile[] = Array.from(profileMap.values())
          .map((p) => {
            const list = mergedSightings.filter((s) => s.profileId === p.id);
            return list.length > 0 ? rebuildProfileFromSightings(p, list) : p;
          })
          .sort((a, b) => b.updatedAt - a.updatedAt);

        const locMap = new Map<string, LocationBreadcrumb>();
        for (const l of cloud.locationHistory) locMap.set(l.id, l);
        const unsyncedLocs: LocationBreadcrumb[] = [];
        for (const l of local.loadedLocs) {
          if (!locMap.has(l.id)) {
            locMap.set(l.id, l);
            unsyncedLocs.push(l);
          }
        }
        const mergedLocs = Array.from(locMap.values()).sort(
          (a, b) => b.timestamp - a.timestamp
        );

        if (
          unsyncedProfiles.length > 0 ||
          unsyncedSightings.length > 0 ||
          unsyncedLocs.length > 0
        ) {
          await pushBatchToCloud({
            uid: firebaseUser.uid,
            profiles: unsyncedProfiles,
            sightings: unsyncedSightings,
            locationHistory: unsyncedLocs,
            knownProfileIds: knownProfileIdsRef.current,
            knownSightingIds: knownSightingIdsRef.current,
            knownLocationIds: knownLocationIdsRef.current,
          });
        }

        const effectiveSettings = cloud.settings ?? local.loadedSettings;
        if (!cloud.hasSettingsDoc) {
          await upsertSettingsCloud(firebaseUser.uid, effectiveSettings, false);
          hasSettingsDocRef.current = true;
        } else {
          await saveAppSettings(effectiveSettings);
        }

        await restoreBackupToDb({
          profiles: mergedProfiles,
          sightings: mergedSightings,
          locationHistory: mergedLocs,
          mode: 'replace',
        });

        setProfiles(mergedProfiles);
        setSightings(mergedSightings);
        setLocationHistory(mergedLocs);
        lastBreadcrumbRef.current = mergedLocs[0] ?? null;
        setSettings(effectiveSettings);
        setIsLoaded(true);
        setLastCloudSyncAt(Date.now());
      } catch (err) {
        handleCloudException(err);
      } finally {
        setCloudSyncing(false);
      }
    },
    [handleCloudException, reloadAllLocal]
  );

  useEffect(() => {
    void reloadAllLocal();
  }, [reloadAllLocal]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
      if (firebaseUser) {
        void syncWithCloudForUser(firebaseUser);
      } else {
        knownProfileIdsRef.current.clear();
        knownSightingIdsRef.current.clear();
        knownLocationIdsRef.current.clear();
        hasSettingsDocRef.current = false;
        setLastCloudSyncAt(null);
        setCloudSyncError(null);
      }
    });
    return unsubscribe;
  }, [syncWithCloudForUser]);

  const signInCloud = useCallback(async () => {
    setCloudSyncError(null);
    await signInWithGoogle();
  }, []);

  const signOutCloud = useCallback(async () => {
    await signOutAccount();
  }, []);

  const syncNow = useCallback(async () => {
    if (!user) return;
    await syncWithCloudForUser(user);
  }, [user, syncWithCloudForUser]);

  const recordLocation = useCallback(
    async (lat: number, lng: number, accuracy: number) => {
      if (!settings.storeUserLocationHistory) return;
      const now = Date.now();
      const newest = lastBreadcrumbRef.current;
      if (newest) {
        const ageMs = now - newest.timestamp;
        const distKm = haversineKm(newest.lat, newest.lng, lat, lng);
        if (ageMs < 30_000 && distKm < 0.015) {
          return;
        }
      }
      const entry: LocationBreadcrumb = {
        id: `loc_${now}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: now,
        lat,
        lng,
        accuracy,
      };
      lastBreadcrumbRef.current = entry;
      await addLocationBreadcrumb(entry);
      setLocationHistory((prev) => [entry, ...prev]);

      if (user) {
        createLocationBreadcrumbCloud(
          user.uid,
          entry,
          knownLocationIdsRef.current
        ).catch(handleCloudException);
      }
    },
    [settings.storeUserLocationHistory, user, handleCloudException]
  );

  const ingestDetectedVehicles = useCallback(
    async (
      detectedVehicles: DetectedVehicle[],
      coords: { lat: number; lng: number; accuracy: number },
      thumbnailDataUrl: string
    ): Promise<IngestionOutcome> => {
      const now = Date.now();
      let workingProfiles = [...profiles];
      let workingSightings = [...sightings];

      const savedSightings: Sighting[] = [];
      const affectedProfileIds = new Set<string>();
      const previouslyFlaggedMap: Record<string, boolean> = {};
      for (const p of workingProfiles) {
        previouslyFlaggedMap[p.id] = p.isFlagged;
      }

      for (let i = 0; i < detectedVehicles.length; i++) {
        const det = detectedVehicles[i];
        const ts = now + i;
        const match = matchVehicleToProfile(det, workingProfiles);

        let targetProfile: VehicleProfile;
        if (match.matchedProfile) {
          targetProfile = match.matchedProfile;
        } else {
          targetProfile = createNewProfileFromDetection(
            det,
            workingProfiles.length,
            ts
          );
          workingProfiles = [targetProfile, ...workingProfiles];
        }

        const newSighting: Sighting = {
          id: `sight_${ts}_${Math.random().toString(36).slice(2, 7)}`,
          timestamp: ts,
          lat: coords.lat,
          lng: coords.lng,
          accuracy: coords.accuracy,
          thumbnailDataUrl,
          plateText: normalizePlate(det.plate_text),
          plateConfidence: det.plate_confidence ?? 0,
          color: det.color || 'Unknown',
          type: normalizeVehicleType(det.type),
          makeModel: det.make_model || null,
          distinguishingFeatures: det.distinguishing_features ?? [],
          profileId: targetProfile.id,
          matchConfidence: match.matchConfidence,
          matchReason: match.matchReason,
        };

        savedSightings.push(newSighting);
        workingSightings = [newSighting, ...workingSightings];
        affectedProfileIds.add(targetProfile.id);

        const profileSightings = workingSightings.filter(
          (s) => s.profileId === targetProfile.id
        );
        const rebuilt = rebuildProfileFromSightings(targetProfile, profileSightings);
        workingProfiles = workingProfiles.map((p) =>
          p.id === rebuilt.id ? rebuilt : p
        );
      }

      const updatedProfilesBatch = workingProfiles.filter((p) =>
        affectedProfileIds.has(p.id)
      );
      await Promise.all([
        saveSightingsBulk(savedSightings),
        saveProfilesBulk(updatedProfilesBatch),
      ]);

      let newLocEntry: LocationBreadcrumb | null = null;
      if (settings.storeUserLocationHistory) {
        newLocEntry = {
          id: `loc_${now}_${Math.random().toString(36).slice(2, 6)}`,
          timestamp: now,
          lat: coords.lat,
          lng: coords.lng,
          accuracy: coords.accuracy,
        };
        lastBreadcrumbRef.current = newLocEntry;
        await addLocationBreadcrumb(newLocEntry);
        setLocationHistory((prev) => [newLocEntry!, ...prev]);
      }

      const affectedProfiles: VehicleProfile[] = [];
      const newlyFlaggedProfiles: VehicleProfile[] = [];
      let assessmentError: string | undefined;

      for (const pid of affectedProfileIds) {
        const prof = workingProfiles.find((p) => p.id === pid);
        if (!prof) continue;
        const profSightings = workingSightings.filter((s) => s.profileId === pid);

        if (prof.isFlagged) {
          const needsAssessment =
            !prof.assessment ||
            prof.assessment.sightingCountAtAssessment < profSightings.length;

          if (needsAssessment) {
            try {
              const assessment = await requestRepeatAssessment(prof, profSightings);
              const updatedProf: VehicleProfile = { ...prof, assessment };
              await saveProfile(updatedProf);
              workingProfiles = workingProfiles.map((p) =>
                p.id === updatedProf.id ? updatedProf : p
              );
              affectedProfiles.push(updatedProf);
              if (!previouslyFlaggedMap[pid]) {
                newlyFlaggedProfiles.push(updatedProf);
              }
              continue;
            } catch (err) {
              assessmentError =
                err instanceof Error
                  ? err.message
                  : 'Repeat assessment request failed.';
            }
          }
          if (!previouslyFlaggedMap[pid]) {
            newlyFlaggedProfiles.push(prof);
          }
        }
        affectedProfiles.push(prof);
      }

      const sortedSightings = workingSightings.sort(
        (a, b) => b.timestamp - a.timestamp
      );
      const sortedProfiles = workingProfiles.sort(
        (a, b) => b.updatedAt - a.updatedAt
      );
      setSightings(sortedSightings);
      setProfiles(sortedProfiles);

      if (user) {
        const finalProfilesToSync = sortedProfiles.filter((p) =>
          affectedProfileIds.has(p.id)
        );
        pushBatchToCloud({
          uid: user.uid,
          profiles: finalProfilesToSync,
          sightings: savedSightings,
          locationHistory: newLocEntry ? [newLocEntry] : [],
          knownProfileIds: knownProfileIdsRef.current,
          knownSightingIds: knownSightingIdsRef.current,
          knownLocationIds: knownLocationIdsRef.current,
        })
          .then(() => setLastCloudSyncAt(Date.now()))
          .catch(handleCloudException);
      }

      return {
        savedSightings,
        affectedProfiles,
        newlyFlaggedProfiles,
        assessmentError,
      };
    },
    [profiles, sightings, settings.storeUserLocationHistory, user, handleCloudException]
  );

  const refreshAssessment = useCallback(
    async (profileId: string) => {
      const prof = profiles.find((p) => p.id === profileId);
      if (!prof) return;
      const profSightings = sightings.filter((s) => s.profileId === profileId);
      const assessment = await requestRepeatAssessment(prof, profSightings);
      const updated: VehicleProfile = { ...prof, assessment };
      await saveProfile(updated);
      setProfiles((prev) =>
        prev.map((p) => (p.id === profileId ? updated : p))
      );
      if (user) {
        upsertProfileCloud(user.uid, updated, knownProfileIdsRef.current)
          .then(() => setLastCloudSyncAt(Date.now()))
          .catch(handleCloudException);
      }
    },
    [profiles, sightings, user, handleCloudException]
  );

  const mergeProfiles = useCallback(
    async (sourceProfileId: string, targetProfileId: string) => {
      if (sourceProfileId === targetProfileId) return;
      const target = profiles.find((p) => p.id === targetProfileId);
      if (!target) return;

      const movedSightings = sightings
        .filter((s) => s.profileId === sourceProfileId)
        .map((s) => ({
          ...s,
          profileId: targetProfileId,
          matchReason: `${s.matchReason} (merged manually)`,
        }));

      await saveSightingsBulk(movedSightings);
      await deleteProfileById(sourceProfileId);

      const nextSightings = sightings.map((s) =>
        s.profileId === sourceProfileId
          ? movedSightings.find((m) => m.id === s.id) ?? s
          : s
      );

      const targetSightings = nextSightings.filter(
        (s) => s.profileId === targetProfileId
      );
      let rebuilt = rebuildProfileFromSightings(target, targetSightings);

      if (rebuilt.isFlagged && targetSightings.length > 0) {
        try {
          const assessment = await requestRepeatAssessment(rebuilt, targetSightings);
          rebuilt = { ...rebuilt, assessment };
        } catch {
          // Offline fallback
        }
      }

      await saveProfile(rebuilt);
      setSightings(nextSightings.sort((a, b) => b.timestamp - a.timestamp));
      setProfiles((prev) =>
        prev
          .filter((p) => p.id !== sourceProfileId)
          .map((p) => (p.id === targetProfileId ? rebuilt : p))
          .sort((a, b) => b.updatedAt - a.updatedAt)
      );

      if (user) {
        Promise.all([
          deleteProfileCloud(
            user.uid,
            sourceProfileId,
            knownProfileIdsRef.current
          ),
          pushBatchToCloud({
            uid: user.uid,
            profiles: [rebuilt],
            sightings: movedSightings,
            locationHistory: [],
            knownProfileIds: knownProfileIdsRef.current,
            knownSightingIds: knownSightingIdsRef.current,
            knownLocationIds: knownLocationIdsRef.current,
          }),
        ])
          .then(() => setLastCloudSyncAt(Date.now()))
          .catch(handleCloudException);
      }
    },
    [profiles, sightings, user, handleCloudException]
  );

  const splitSightingToNewProfile = useCallback(
    async (sightingId: string) => {
      const targetSighting = sightings.find((s) => s.id === sightingId);
      if (!targetSighting) return;

      const oldProfile = profiles.find((p) => p.id === targetSighting.profileId);
      const newProfileBase = createNewProfileFromDetection(
        {
          plate_text: targetSighting.plateText,
          plate_confidence: targetSighting.plateConfidence,
          color: targetSighting.color,
          type: targetSighting.type,
          make_model: targetSighting.makeModel,
          distinguishing_features: targetSighting.distinguishingFeatures,
        },
        profiles.length,
        targetSighting.timestamp
      );

      const updatedSighting: Sighting = {
        ...targetSighting,
        profileId: newProfileBase.id,
        matchReason: 'Split manually into separate profile',
      };
      await saveSighting(updatedSighting);

      const nextSightings = sightings.map((s) =>
        s.id === sightingId ? updatedSighting : s
      );

      const newProfile = rebuildProfileFromSightings(newProfileBase, [
        updatedSighting,
      ]);
      await saveProfile(newProfile);

      let nextProfiles = [newProfile, ...profiles];
      let rebuiltOld: VehicleProfile | null = null;
      let deletedOldId: string | null = null;

      if (oldProfile) {
        const remainingOldSightings = nextSightings.filter(
          (s) => s.profileId === oldProfile.id
        );
        if (remainingOldSightings.length === 0) {
          await deleteProfileById(oldProfile.id);
          nextProfiles = nextProfiles.filter((p) => p.id !== oldProfile.id);
          deletedOldId = oldProfile.id;
        } else {
          rebuiltOld = rebuildProfileFromSightings(
            oldProfile,
            remainingOldSightings
          );
          await saveProfile(rebuiltOld);
          nextProfiles = nextProfiles.map((p) =>
            p.id === rebuiltOld!.id ? rebuiltOld! : p
          );
        }
      }

      setSightings(nextSightings.sort((a, b) => b.timestamp - a.timestamp));
      setProfiles(nextProfiles.sort((a, b) => b.updatedAt - a.updatedAt));

      if (user) {
        const tasks: Array<Promise<unknown>> = [
          pushBatchToCloud({
            uid: user.uid,
            profiles: rebuiltOld ? [newProfile, rebuiltOld] : [newProfile],
            sightings: [updatedSighting],
            locationHistory: [],
            knownProfileIds: knownProfileIdsRef.current,
            knownSightingIds: knownSightingIdsRef.current,
            knownLocationIds: knownLocationIdsRef.current,
          }),
        ];
        if (deletedOldId) {
          tasks.push(
            deleteProfileCloud(
              user.uid,
              deletedOldId,
              knownProfileIdsRef.current
            )
          );
        }
        Promise.all(tasks)
          .then(() => setLastCloudSyncAt(Date.now()))
          .catch(handleCloudException);
      }

      return newProfile.id;
    },
    [profiles, sightings, user, handleCloudException]
  );

  const deleteSighting = useCallback(
    async (sightingId: string) => {
      const target = sightings.find((s) => s.id === sightingId);
      if (!target) return;
      await deleteSightingById(sightingId);

      const nextSightings = sightings.filter((s) => s.id !== sightingId);
      const remainingForProfile = nextSightings.filter(
        (s) => s.profileId === target.profileId
      );

      let nextProfiles = [...profiles];
      let rebuiltProfile: VehicleProfile | null = null;
      let removedProfileId: string | null = null;

      if (remainingForProfile.length === 0) {
        await deleteProfileById(target.profileId);
        nextProfiles = nextProfiles.filter((p) => p.id !== target.profileId);
        removedProfileId = target.profileId;
      } else {
        const base = profiles.find((p) => p.id === target.profileId);
        if (base) {
          rebuiltProfile = rebuildProfileFromSightings(base, remainingForProfile);
          await saveProfile(rebuiltProfile);
          nextProfiles = nextProfiles.map((p) =>
            p.id === rebuiltProfile!.id ? rebuiltProfile! : p
          );
        }
      }

      setSightings(nextSightings);
      setProfiles(nextProfiles.sort((a, b) => b.updatedAt - a.updatedAt));

      if (user) {
        const tasks: Array<Promise<unknown>> = [
          deleteSightingsCloud(
            user.uid,
            [sightingId],
            knownSightingIdsRef.current
          ),
        ];
        if (removedProfileId) {
          tasks.push(
            deleteProfileCloud(
              user.uid,
              removedProfileId,
              knownProfileIdsRef.current
            )
          );
        } else if (rebuiltProfile) {
          tasks.push(
            upsertProfileCloud(
              user.uid,
              rebuiltProfile,
              knownProfileIdsRef.current
            )
          );
        }
        Promise.all(tasks)
          .then(() => setLastCloudSyncAt(Date.now()))
          .catch(handleCloudException);
      }
    },
    [profiles, sightings, user, handleCloudException]
  );

  const deleteProfile = useCallback(
    async (profileId: string) => {
      const toDeleteIds = sightings
        .filter((s) => s.profileId === profileId)
        .map((s) => s.id);
      await Promise.all([
        deleteSightingsBulk(toDeleteIds),
        deleteProfileById(profileId),
      ]);
      setSightings((prev) => prev.filter((s) => s.profileId !== profileId));
      setProfiles((prev) => prev.filter((p) => p.id !== profileId));

      if (user) {
        Promise.all([
          deleteSightingsCloud(
            user.uid,
            toDeleteIds,
            knownSightingIdsRef.current
          ),
          deleteProfileCloud(user.uid, profileId, knownProfileIdsRef.current),
        ])
          .then(() => setLastCloudSyncAt(Date.now()))
          .catch(handleCloudException);
      }
    },
    [sightings, user, handleCloudException]
  );

  const updateProfileDetails = useCallback(
    async (profileId: string, label: string, notes: string) => {
      const prof = profiles.find((p) => p.id === profileId);
      if (!prof) return;
      const updated: VehicleProfile = {
        ...prof,
        label: label.trim() || prof.label,
        notes: notes.trim() || undefined,
        embedding: undefined,
        embeddingUpdatedAt: undefined,
        updatedAt: Date.now(),
      };
      await saveProfile(updated);
      setProfiles((prev) =>
        prev.map((p) => (p.id === profileId ? updated : p))
      );
      if (user) {
        upsertProfileCloud(user.uid, updated, knownProfileIdsRef.current)
          .then(() => setLastCloudSyncAt(Date.now()))
          .catch(handleCloudException);
      }
    },
    [profiles, user, handleCloudException]
  );

  const ensureProfilesEmbedded = useCallback(async (): Promise<VehicleProfile[]> => {
    const sightingsByProfile: Record<string, Sighting[]> = {};
    for (const s of sightings) {
      if (!sightingsByProfile[s.profileId]) sightingsByProfile[s.profileId] = [];
      sightingsByProfile[s.profileId].push(s);
    }

    const stale = profiles.filter(
      (p) =>
        !p.embedding ||
        p.embedding.length === 0 ||
        (p.embeddingUpdatedAt ?? 0) < p.updatedAt
    );

    if (stale.length === 0) return profiles;

    const updatedMap: Record<string, VehicleProfile> = {};
    for (let i = 0; i < stale.length; i += 20) {
      const batch = stale.slice(i, i + 20);
      const embedInputs = batch.map((prof) => {
        const list = sightingsByProfile[prof.id] ?? [];
        const latestWithThumb = list.find((s) => Boolean(s.thumbnailDataUrl));
        return {
          id: prof.id,
          text: buildProfileSemanticText(prof, list),
          imageBase64: latestWithThumb?.thumbnailDataUrl,
          mimeType: 'image/jpeg',
        };
      });

      const vectors = await requestEmbeddings(embedInputs);
      const stamp = Date.now();
      for (const vec of vectors) {
        const orig = batch.find((p) => p.id === vec.id);
        if (orig) {
          updatedMap[orig.id] = {
            ...orig,
            embedding: vec.values,
            embeddingUpdatedAt: Math.max(orig.updatedAt, stamp),
          };
        }
      }
    }

    const toSave = Object.values(updatedMap);
    if (toSave.length > 0) {
      await saveProfilesBulk(toSave);
    }

    const nextProfiles = profiles.map((p) => updatedMap[p.id] ?? p);
    setProfiles(nextProfiles);
    return nextProfiles;
  }, [profiles, sightings]);

  const semanticSearchProfiles = useCallback(
    async (queryText: string): Promise<SemanticMatchRank[]> => {
      const clean = queryText.trim();
      if (!clean) return [];
      const indexedProfiles = await ensureProfilesEmbedded();
      const [queryRes] = await requestEmbeddings([
        { id: 'search_query', text: clean },
      ]);
      if (!queryRes?.values?.length) return [];
      return rankProfilesByEmbedding(queryRes.values, indexedProfiles);
    },
    [ensureProfilesEmbedded]
  );

  const findVisuallySimilarProfiles = useCallback(
    async (profileId: string): Promise<SemanticMatchRank[]> => {
      const indexedProfiles = await ensureProfilesEmbedded();
      const target = indexedProfiles.find((p) => p.id === profileId);
      if (!target?.embedding?.length) return [];
      return rankProfilesByEmbedding(target.embedding, indexedProfiles, profileId);
    },
    [ensureProfilesEmbedded]
  );

  const scoreProfilesWithDecisions = useCallback(
    async (targetProfileIds?: string[]): Promise<void> => {
      const targetSet = targetProfileIds ? new Set(targetProfileIds) : null;
      const sightingsByProfile: Record<string, Sighting[]> = {};
      for (const s of sightings) {
        if (!sightingsByProfile[s.profileId]) sightingsByProfile[s.profileId] = [];
        sightingsByProfile[s.profileId].push(s);
      }

      const candidates = profiles.filter((p) => {
        if (targetSet && !targetSet.has(p.id)) return false;
        const count = sightingsByProfile[p.id]?.length ?? 0;
        if (count === 0) return false;
        if (targetSet) return true;
        return !p.decisionTriage || p.decisionTriage.sightingCountAtTriage !== count;
      });

      if (candidates.length === 0) return;

      const updatedMap: Record<string, VehicleProfile> = {};
      for (let i = 0; i < candidates.length; i += 4) {
        const batch = candidates.slice(i, i + 4);
        const results = await Promise.all(
          batch.map(async (prof) => {
            const list = sightingsByProfile[prof.id] ?? [];
            const triage = await requestDecisionTriage(prof, list);
            return { ...prof, decisionTriage: triage };
          })
        );
        for (const resProf of results) {
          updatedMap[resProf.id] = resProf;
        }
      }

      const changed = Object.values(updatedMap);
      if (changed.length > 0) {
        await saveProfilesBulk(changed);
        setProfiles((prev) => prev.map((p) => updatedMap[p.id] ?? p));
        if (user) {
          pushBatchToCloud({
            uid: user.uid,
            profiles: changed,
            sightings: [],
            locationHistory: [],
            knownProfileIds: knownProfileIdsRef.current,
            knownSightingIds: knownSightingIdsRef.current,
            knownLocationIds: knownLocationIdsRef.current,
          })
            .then(() => setLastCloudSyncAt(Date.now()))
            .catch(handleCloudException);
        }
      }
    },
    [profiles, sightings, user, handleCloudException]
  );

  const restoreEncryptedBackup = useCallback(
    async (
      payload: TrackerBackupPayload,
      mode: 'merge' | 'replace'
    ): Promise<{ profilesCount: number; sightingsCount: number }> => {
      if (mode === 'replace') {
        if (user) {
          await wipeAllCloudData({
            uid: user.uid,
            profileIds: profiles.map((p) => p.id),
            sightingIds: sightings.map((s) => s.id),
            locationIds: locationHistory.map((l) => l.id),
            knownProfileIds: knownProfileIdsRef.current,
            knownSightingIds: knownSightingIdsRef.current,
            knownLocationIds: knownLocationIdsRef.current,
          });
          await pushBatchToCloud({
            uid: user.uid,
            profiles: payload.profiles,
            sightings: payload.sightings,
            locationHistory: payload.locationHistory,
            knownProfileIds: knownProfileIdsRef.current,
            knownSightingIds: knownSightingIdsRef.current,
            knownLocationIds: knownLocationIdsRef.current,
          });
          setLastCloudSyncAt(Date.now());
        }

        await restoreBackupToDb({
          profiles: payload.profiles,
          sightings: payload.sightings,
          locationHistory: payload.locationHistory,
          mode: 'replace',
        });
        await reloadAllLocal();
        return {
          profilesCount: payload.profiles.length,
          sightingsCount: payload.sightings.length,
        };
      }

      const sightingsById = new Map<string, Sighting>();
      for (const s of sightings) sightingsById.set(s.id, s);
      for (const s of payload.sightings) {
        const existing = sightingsById.get(s.id);
        if (!existing) {
          sightingsById.set(s.id, s);
        } else if (!existing.thumbnailDataUrl && s.thumbnailDataUrl) {
          sightingsById.set(s.id, { ...existing, thumbnailDataUrl: s.thumbnailDataUrl });
        }
      }

      const mergedSightings = Array.from(sightingsById.values());
      const profileMap = new Map<string, VehicleProfile>();
      for (const p of profiles) profileMap.set(p.id, p);
      for (const p of payload.profiles) {
        if (!profileMap.has(p.id)) {
          profileMap.set(p.id, p);
        }
      }

      const rebuiltProfiles: VehicleProfile[] = [];
      for (const p of profileMap.values()) {
        const list = mergedSightings.filter((s) => s.profileId === p.id);
        rebuiltProfiles.push(list.length > 0 ? rebuildProfileFromSightings(p, list) : p);
      }

      const locMap = new Map<string, LocationBreadcrumb>();
      for (const l of locationHistory) locMap.set(l.id, l);
      for (const l of payload.locationHistory) {
        if (!locMap.has(l.id)) locMap.set(l.id, l);
      }
      const mergedLocs = Array.from(locMap.values());

      await restoreBackupToDb({
        profiles: rebuiltProfiles,
        sightings: mergedSightings,
        locationHistory: mergedLocs,
        mode: 'replace',
      });

      if (user) {
        await pushBatchToCloud({
          uid: user.uid,
          profiles: rebuiltProfiles,
          sightings: mergedSightings,
          locationHistory: mergedLocs,
          knownProfileIds: knownProfileIdsRef.current,
          knownSightingIds: knownSightingIdsRef.current,
          knownLocationIds: knownLocationIdsRef.current,
        });
        setLastCloudSyncAt(Date.now());
      }

      await reloadAllLocal();

      return {
        profilesCount: rebuiltProfiles.length,
        sightingsCount: mergedSightings.length,
      };
    },
    [locationHistory, profiles, reloadAllLocal, sightings, user]
  );

  const updateSettings = useCallback(
    async (patch: Partial<AppSettings>) => {
      const next = { ...settings, ...patch };
      setSettings(next);
      await saveAppSettings(next);
      if (user) {
        upsertSettingsCloud(user.uid, next, hasSettingsDocRef.current)
          .then((exists) => {
            hasSettingsDocRef.current = exists;
            setLastCloudSyncAt(Date.now());
          })
          .catch(handleCloudException);
      }
    },
    [settings, user, handleCloudException]
  );

  const wipeAllData = useCallback(async () => {
    if (user) {
      await wipeAllCloudData({
        uid: user.uid,
        profileIds: profiles.map((p) => p.id),
        sightingIds: sightings.map((s) => s.id),
        locationIds: locationHistory.map((l) => l.id),
        knownProfileIds: knownProfileIdsRef.current,
        knownSightingIds: knownSightingIdsRef.current,
        knownLocationIds: knownLocationIdsRef.current,
      });
    }
    await deleteAllLocalData();
    setSightings([]);
    setProfiles([]);
    setLocationHistory([]);
    lastBreadcrumbRef.current = null;
    const resetSettings: AppSettings = {
      privacyNoticeAccepted: true,
      storeUserLocationHistory: true,
      showUserHeatmap: true,
    };
    await saveAppSettings(resetSettings);
    setSettings(resetSettings);
    if (user) {
      upsertSettingsCloud(user.uid, resetSettings, hasSettingsDocRef.current)
        .then((exists) => {
          hasSettingsDocRef.current = exists;
        })
        .catch(handleCloudException);
    }
  }, [locationHistory, profiles, sightings, user, handleCloudException]);

  return {
    isLoaded,
    authReady,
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
  };
}
