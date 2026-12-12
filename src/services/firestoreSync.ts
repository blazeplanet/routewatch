import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  AppSettings,
  DecisionTriage,
  LocationBreadcrumb,
  RepeatAssessment,
  Sighting,
  VehicleProfile,
} from '../types/tracker';

const MAX_THUMBNAIL_CHARS = 88_000;
const MAX_NOTES_CHARS = 1000;
const MAX_LABEL_CHARS = 120;
const MAX_REASON_CHARS = 300;
const MAX_STRING_ITEM_CHARS = 160;

function clampStr(val: string | null | undefined, maxLen: number): string {
  if (!val) return '';
  return val.trim().slice(0, maxLen);
}

function sanitizeStringArray(arr: string[] | undefined, maxItems: number): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((s) => String(s).trim().slice(0, MAX_STRING_ITEM_CHARS))
    .filter(Boolean)
    .slice(0, maxItems);
}

function sanitizeThumbnail(dataUrl: string | undefined): string {
  if (!dataUrl || typeof dataUrl !== 'string') return '';
  if (dataUrl.length <= MAX_THUMBNAIL_CHARS) return dataUrl;
  // Never fail Firestore rule size checks even if legacy thumbnail is oversized
  return '';
}

function sanitizeAssessment(
  assessment: RepeatAssessment | undefined
): RepeatAssessment | null {
  if (!assessment) return null;
  return {
    confidenceLevel: assessment.confidenceLevel,
    summary: clampStr(assessment.summary, 2000),
    updatedAt: Number(assessment.updatedAt) || Date.now(),
    sightingCountAtAssessment: Math.max(
      0,
      Number(assessment.sightingCountAtAssessment) || 0
    ),
  };
}

function sanitizeDecisionTriage(
  triage: DecisionTriage | undefined
): DecisionTriage | null {
  if (!triage) return null;
  return {
    priorityTier: triage.priorityTier,
    priorityConfidence: Math.min(1, Math.max(0, Number(triage.priorityConfidence) || 0)),
    patternScore: Math.min(3, Math.max(0, Number(triage.patternScore) || 0)),
    normalizedScore: Math.min(1, Math.max(0, Number(triage.normalizedScore) || 0)),
    patternLabel: clampStr(triage.patternLabel, 300),
    distinctCorridorProb: Math.min(1, Math.max(0, Number(triage.distinctCorridorProb) || 0)),
    needsManualVerifyProb: Math.min(1, Math.max(0, Number(triage.needsManualVerifyProb) || 0)),
    updatedAt: Number(triage.updatedAt) || Date.now(),
    sightingCountAtTriage: Math.max(0, Number(triage.sightingCountAtTriage) || 0),
  };
}

function buildProfilePayload(uid: string, profile: VehicleProfile) {
  return {
    id: clampStr(profile.id, 128),
    ownerId: uid,
    label: clampStr(profile.label, MAX_LABEL_CHARS) || 'Vehicle',
    primaryPlate: profile.primaryPlate
      ? clampStr(profile.primaryPlate, 24)
      : null,
    plateVariants: sanitizeStringArray(profile.plateVariants, 20),
    color: clampStr(profile.color, 60) || 'Unknown',
    type: profile.type,
    makeModel: profile.makeModel ? clampStr(profile.makeModel, 120) : null,
    distinguishingFeatures: sanitizeStringArray(profile.distinguishingFeatures, 25),
    colorHex: clampStr(profile.colorHex, 16) || '#F59E0B',
    matchConfidence: profile.matchConfidence,
    isFlagged: Boolean(profile.isFlagged),
    flagReasons: sanitizeStringArray(profile.flagReasons, 10),
    distinctPlacesCount: Math.max(0, Math.round(profile.distinctPlacesCount || 0)),
    distinctDaysCount: Math.max(0, Math.round(profile.distinctDaysCount || 0)),
    assessment: sanitizeAssessment(profile.assessment),
    decisionTriage: sanitizeDecisionTriage(profile.decisionTriage),
    notes: profile.notes ? clampStr(profile.notes, MAX_NOTES_CHARS) : null,
    createdAtMs: Number(profile.createdAt) || Date.now(),
    updatedAtMs: Number(profile.updatedAt) || Date.now(),
  };
}

function buildSightingPayload(uid: string, sighting: Sighting) {
  return {
    id: clampStr(sighting.id, 128),
    ownerId: uid,
    profileId: clampStr(sighting.profileId, 128),
    timestamp: Number(sighting.timestamp) || Date.now(),
    lat: Math.min(90, Math.max(-90, Number(sighting.lat) || 0)),
    lng: Math.min(180, Math.max(-180, Number(sighting.lng) || 0)),
    accuracy: Math.min(100_000, Math.max(0, Number(sighting.accuracy) || 0)),
    thumbnailDataUrl: sanitizeThumbnail(sighting.thumbnailDataUrl),
    plateText: sighting.plateText ? clampStr(sighting.plateText, 24) : null,
    plateConfidence: Math.min(1, Math.max(0, Number(sighting.plateConfidence) || 0)),
    color: clampStr(sighting.color, 60) || 'Unknown',
    type: sighting.type,
    makeModel: sighting.makeModel ? clampStr(sighting.makeModel, 120) : null,
    distinguishingFeatures: sanitizeStringArray(sighting.distinguishingFeatures, 25),
    matchConfidence: sighting.matchConfidence,
    matchReason: clampStr(sighting.matchReason, MAX_REASON_CHARS) || 'Logged sighting',
    notes: sighting.notes ? clampStr(sighting.notes, MAX_NOTES_CHARS) : null,
  };
}

export async function ensureUserRootDoc(user: User): Promise<void> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(ref);
    const email = clampStr(user.email, 256) || null;
    const displayName = clampStr(user.displayName, 120) || null;
    const photoURL = clampStr(user.photoURL, 512) || null;

    if (!snap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        email,
        displayName,
        photoURL,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existing = snap.data();
      if (
        existing.email !== email ||
        existing.displayName !== displayName ||
        existing.photoURL !== photoURL
      ) {
        await updateDoc(ref, {
          email,
          displayName,
          photoURL,
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export interface CloudTrackerSnapshot {
  profiles: VehicleProfile[];
  sightings: Sighting[];
  locationHistory: LocationBreadcrumb[];
  settings: AppSettings | null;
  knownProfileIds: Set<string>;
  knownSightingIds: Set<string>;
  knownLocationIds: Set<string>;
  hasSettingsDoc: boolean;
}

export async function loadCloudTrackerData(
  uid: string
): Promise<CloudTrackerSnapshot> {
  const profilesPath = `users/${uid}/profiles`;
  const sightingsPath = `users/${uid}/sightings`;
  const locsPath = `users/${uid}/locationHistory`;
  const settingsPath = `users/${uid}/settings/app`;

  let profileDocs;
  try {
    const pq = query(
      collection(db, profilesPath),
      where('ownerId', '==', uid),
      limit(250)
    );
    profileDocs = await getDocs(pq);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, profilesPath);
  }

  let sightingDocs;
  try {
    const sq = query(
      collection(db, sightingsPath),
      where('ownerId', '==', uid),
      limit(500)
    );
    sightingDocs = await getDocs(sq);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, sightingsPath);
  }

  let locDocs;
  try {
    const lq = query(
      collection(db, locsPath),
      where('ownerId', '==', uid),
      limit(500)
    );
    locDocs = await getDocs(lq);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, locsPath);
  }

  let settingsSnap;
  try {
    settingsSnap = await getDoc(doc(db, 'users', uid, 'settings', 'app'));
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, settingsPath);
  }

  const knownProfileIds = new Set<string>();
  const profiles: VehicleProfile[] = profileDocs.docs.map((d) => {
    const raw = d.data();
    knownProfileIds.add(d.id);
    return {
      id: raw.id,
      label: raw.label,
      primaryPlate: raw.primaryPlate ?? null,
      plateVariants: Array.isArray(raw.plateVariants) ? raw.plateVariants : [],
      color: raw.color,
      type: raw.type,
      makeModel: raw.makeModel ?? null,
      distinguishingFeatures: Array.isArray(raw.distinguishingFeatures)
        ? raw.distinguishingFeatures
        : [],
      colorHex: raw.colorHex,
      matchConfidence: raw.matchConfidence,
      isFlagged: Boolean(raw.isFlagged),
      flagReasons: Array.isArray(raw.flagReasons) ? raw.flagReasons : [],
      distinctPlacesCount: Number(raw.distinctPlacesCount ?? 1),
      distinctDaysCount: Number(raw.distinctDaysCount ?? 1),
      assessment: raw.assessment ?? undefined,
      decisionTriage: raw.decisionTriage ?? undefined,
      notes: raw.notes ?? undefined,
      createdAt: Number(raw.createdAtMs ?? Date.now()),
      updatedAt: Number(raw.updatedAtMs ?? Date.now()),
    };
  });

  const knownSightingIds = new Set<string>();
  const sightings: Sighting[] = sightingDocs.docs.map((d) => {
    const raw = d.data();
    knownSightingIds.add(d.id);
    return {
      id: raw.id,
      timestamp: Number(raw.timestamp),
      lat: Number(raw.lat),
      lng: Number(raw.lng),
      accuracy: Number(raw.accuracy),
      thumbnailDataUrl: String(raw.thumbnailDataUrl ?? ''),
      plateText: raw.plateText ?? null,
      plateConfidence: Number(raw.plateConfidence ?? 0),
      color: raw.color,
      type: raw.type,
      makeModel: raw.makeModel ?? null,
      distinguishingFeatures: Array.isArray(raw.distinguishingFeatures)
        ? raw.distinguishingFeatures
        : [],
      profileId: raw.profileId,
      matchConfidence: raw.matchConfidence,
      matchReason: raw.matchReason,
      notes: raw.notes ?? undefined,
    };
  });

  const knownLocationIds = new Set<string>();
  const locationHistory: LocationBreadcrumb[] = locDocs.docs.map((d) => {
    const raw = d.data();
    knownLocationIds.add(d.id);
    return {
      id: raw.id,
      timestamp: Number(raw.timestamp),
      lat: Number(raw.lat),
      lng: Number(raw.lng),
      accuracy: Number(raw.accuracy),
    };
  });

  let settings: AppSettings | null = null;
  if (settingsSnap.exists()) {
    const s = settingsSnap.data();
    settings = {
      privacyNoticeAccepted: Boolean(s.privacyNoticeAccepted),
      storeUserLocationHistory: Boolean(s.storeUserLocationHistory),
      showUserHeatmap: Boolean(s.showUserHeatmap),
    };
  }

  return {
    profiles: profiles.sort((a, b) => b.updatedAt - a.updatedAt),
    sightings: sightings.sort((a, b) => b.timestamp - a.timestamp),
    locationHistory: locationHistory.sort((a, b) => b.timestamp - a.timestamp),
    settings,
    knownProfileIds,
    knownSightingIds,
    knownLocationIds,
    hasSettingsDoc: settingsSnap.exists(),
  };
}

export async function upsertProfileCloud(
  uid: string,
  profile: VehicleProfile,
  knownIds: Set<string>
): Promise<void> {
  const path = `users/${uid}/profiles/${profile.id}`;
  const ref = doc(db, 'users', uid, 'profiles', profile.id);
  const payload = buildProfilePayload(uid, profile);

  try {
    if (knownIds.has(profile.id)) {
      const { id: _id, ownerId: _ownerId, createdAtMs: _cMs, ...mutableFields } =
        payload;
      await updateDoc(ref, {
        ...mutableFields,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      knownIds.add(profile.id);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertSightingCloud(
  uid: string,
  sighting: Sighting,
  knownIds: Set<string>
): Promise<void> {
  const path = `users/${uid}/sightings/${sighting.id}`;
  const ref = doc(db, 'users', uid, 'sightings', sighting.id);
  const payload = buildSightingPayload(uid, sighting);

  try {
    if (knownIds.has(sighting.id)) {
      await updateDoc(ref, {
        profileId: payload.profileId,
        matchConfidence: payload.matchConfidence,
        matchReason: payload.matchReason,
        notes: payload.notes,
        thumbnailDataUrl: payload.thumbnailDataUrl,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      knownIds.add(sighting.id);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function createLocationBreadcrumbCloud(
  uid: string,
  entry: LocationBreadcrumb,
  knownIds: Set<string>
): Promise<void> {
  if (knownIds.has(entry.id)) return;
  const path = `users/${uid}/locationHistory/${entry.id}`;
  const ref = doc(db, 'users', uid, 'locationHistory', entry.id);
  try {
    await setDoc(ref, {
      id: clampStr(entry.id, 128),
      ownerId: uid,
      timestamp: Number(entry.timestamp) || Date.now(),
      lat: Math.min(90, Math.max(-90, Number(entry.lat) || 0)),
      lng: Math.min(180, Math.max(-180, Number(entry.lng) || 0)),
      accuracy: Math.min(100_000, Math.max(0, Number(entry.accuracy) || 0)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    knownIds.add(entry.id);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function upsertSettingsCloud(
  uid: string,
  settings: AppSettings,
  existsAlready: boolean
): Promise<boolean> {
  const path = `users/${uid}/settings/app`;
  const ref = doc(db, 'users', uid, 'settings', 'app');
  try {
    if (existsAlready) {
      await updateDoc(ref, {
        privacyNoticeAccepted: Boolean(settings.privacyNoticeAccepted),
        storeUserLocationHistory: Boolean(settings.storeUserLocationHistory),
        showUserHeatmap: Boolean(settings.showUserHeatmap),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        ownerId: uid,
        privacyNoticeAccepted: Boolean(settings.privacyNoticeAccepted),
        storeUserLocationHistory: Boolean(settings.storeUserLocationHistory),
        showUserHeatmap: Boolean(settings.showUserHeatmap),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteSightingsCloud(
  uid: string,
  sightingIds: string[],
  knownIds: Set<string>
): Promise<void> {
  if (sightingIds.length === 0) return;
  const path = `users/${uid}/sightings`;
  try {
    for (let i = 0; i < sightingIds.length; i += 400) {
      const batch = writeBatch(db);
      const slice = sightingIds.slice(i, i + 400);
      for (const id of slice) {
        batch.delete(doc(db, 'users', uid, 'sightings', id));
      }
      await batch.commit();
      for (const id of slice) {
        knownIds.delete(id);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteProfileCloud(
  uid: string,
  profileId: string,
  knownIds: Set<string>
): Promise<void> {
  const path = `users/${uid}/profiles/${profileId}`;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'users', uid, 'profiles', profileId));
    await batch.commit();
    knownIds.delete(profileId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function pushBatchToCloud(params: {
  uid: string;
  profiles: VehicleProfile[];
  sightings: Sighting[];
  locationHistory: LocationBreadcrumb[];
  knownProfileIds: Set<string>;
  knownSightingIds: Set<string>;
  knownLocationIds: Set<string>;
}): Promise<void> {
  const {
    uid,
    profiles,
    sightings,
    locationHistory,
    knownProfileIds,
    knownSightingIds,
    knownLocationIds,
  } = params;

  type PendingOp =
    | { kind: 'profile'; item: VehicleProfile }
    | { kind: 'sighting'; item: Sighting }
    | { kind: 'loc'; item: LocationBreadcrumb };

  const ops: PendingOp[] = [
    ...profiles.map((item) => ({ kind: 'profile' as const, item })),
    ...sightings.map((item) => ({ kind: 'sighting' as const, item })),
    ...locationHistory
      .filter((l) => !knownLocationIds.has(l.id))
      .slice(0, 250)
      .map((item) => ({ kind: 'loc' as const, item })),
  ];

  try {
    // Keep batches under 200 docs so thumbnail payloads stay well below Firestore 10MiB batch limit
    for (let i = 0; i < ops.length; i += 150) {
      const batch = writeBatch(db);
      const slice = ops.slice(i, i + 150);

      for (const op of slice) {
        if (op.kind === 'profile') {
          const ref = doc(db, 'users', uid, 'profiles', op.item.id);
          const payload = buildProfilePayload(uid, op.item);
          if (knownProfileIds.has(op.item.id)) {
            const { id: _id, ownerId: _o, createdAtMs: _c, ...mutableFields } = payload;
            batch.update(ref, {
              ...mutableFields,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(ref, {
              ...payload,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } else if (op.kind === 'sighting') {
          const ref = doc(db, 'users', uid, 'sightings', op.item.id);
          const payload = buildSightingPayload(uid, op.item);
          if (knownSightingIds.has(op.item.id)) {
            batch.update(ref, {
              profileId: payload.profileId,
              matchConfidence: payload.matchConfidence,
              matchReason: payload.matchReason,
              notes: payload.notes,
              thumbnailDataUrl: payload.thumbnailDataUrl,
              updatedAt: serverTimestamp(),
            });
          } else {
            batch.set(ref, {
              ...payload,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        } else {
          const ref = doc(db, 'users', uid, 'locationHistory', op.item.id);
          batch.set(ref, {
            id: clampStr(op.item.id, 128),
            ownerId: uid,
            timestamp: Number(op.item.timestamp) || Date.now(),
            lat: Math.min(90, Math.max(-90, Number(op.item.lat) || 0)),
            lng: Math.min(180, Math.max(-180, Number(op.item.lng) || 0)),
            accuracy: Math.min(100_000, Math.max(0, Number(op.item.accuracy) || 0)),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      await batch.commit();
      for (const op of slice) {
        if (op.kind === 'profile') knownProfileIds.add(op.item.id);
        else if (op.kind === 'sighting') knownSightingIds.add(op.item.id);
        else knownLocationIds.add(op.item.id);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
  }
}

export async function wipeAllCloudData(params: {
  uid: string;
  profileIds: string[];
  sightingIds: string[];
  locationIds: string[];
  knownProfileIds: Set<string>;
  knownSightingIds: Set<string>;
  knownLocationIds: Set<string>;
}): Promise<void> {
  const {
    uid,
    profileIds,
    sightingIds,
    locationIds,
    knownProfileIds,
    knownSightingIds,
    knownLocationIds,
  } = params;

  const refs = [
    ...profileIds.map((id) => doc(db, 'users', uid, 'profiles', id)),
    ...sightingIds.map((id) => doc(db, 'users', uid, 'sightings', id)),
    ...locationIds.map((id) => doc(db, 'users', uid, 'locationHistory', id)),
  ];

  try {
    for (let i = 0; i < refs.length; i += 400) {
      const batch = writeBatch(db);
      for (const ref of refs.slice(i, i + 400)) {
        batch.delete(ref);
      }
      await batch.commit();
    }
    knownProfileIds.clear();
    knownSightingIds.clear();
    knownLocationIds.clear();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}`);
  }
}
