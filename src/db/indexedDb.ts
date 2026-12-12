import type {
  AppSettings,
  LocationBreadcrumb,
  Sighting,
  VehicleProfile,
} from '../types/tracker';

const DB_NAME = 'sketchy-tracker-db';
const DB_VERSION = 1;

const STORES = {
  SIGHTINGS: 'sightings',
  PROFILES: 'profiles',
  LOCATION_HISTORY: 'locationHistory',
  SETTINGS: 'settings',
} as const;

const DEFAULT_SETTINGS: AppSettings = {
  privacyNoticeAccepted: false,
  storeUserLocationHistory: true,
  showUserHeatmap: true,
};

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORES.SIGHTINGS)) {
        const sightingStore = db.createObjectStore(STORES.SIGHTINGS, { keyPath: 'id' });
        sightingStore.createIndex('profileId', 'profileId', { unique: false });
        sightingStore.createIndex('timestamp', 'timestamp', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.PROFILES)) {
        const profileStore = db.createObjectStore(STORES.PROFILES, { keyPath: 'id' });
        profileStore.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.LOCATION_HISTORY)) {
        const locStore = db.createObjectStore(STORES.LOCATION_HISTORY, { keyPath: 'id' });
        locStore.createIndex('timestamp', 'timestamp', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORES.SETTINGS)) {
        db.createObjectStore(STORES.SETTINGS, { keyPath: 'key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('Failed to open IndexedDB.'));
    };
  });

  return dbPromise;
}

function txRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function txComplete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

export async function getAllSightings(): Promise<Sighting[]> {
  const db = await openDb();
  const tx = db.transaction(STORES.SIGHTINGS, 'readonly');
  const rows = await txRequest(tx.objectStore(STORES.SIGHTINGS).getAll());
  return (rows as Sighting[]).sort((a, b) => b.timestamp - a.timestamp);
}

export async function getAllProfiles(): Promise<VehicleProfile[]> {
  const db = await openDb();
  const tx = db.transaction(STORES.PROFILES, 'readonly');
  const rows = await txRequest(tx.objectStore(STORES.PROFILES).getAll());
  return (rows as VehicleProfile[]).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getAllLocationBreadcrumbs(): Promise<LocationBreadcrumb[]> {
  const db = await openDb();
  const tx = db.transaction(STORES.LOCATION_HISTORY, 'readonly');
  const rows = await txRequest(tx.objectStore(STORES.LOCATION_HISTORY).getAll());
  return (rows as LocationBreadcrumb[]).sort((a, b) => b.timestamp - a.timestamp);
}

export async function saveSighting(sighting: Sighting): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.SIGHTINGS, 'readwrite');
  tx.objectStore(STORES.SIGHTINGS).put(sighting);
  await txComplete(tx);
}

export async function saveSightingsBulk(sightings: Sighting[]): Promise<void> {
  if (sightings.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORES.SIGHTINGS, 'readwrite');
  const store = tx.objectStore(STORES.SIGHTINGS);
  for (const s of sightings) {
    store.put(s);
  }
  await txComplete(tx);
}

export async function deleteSightingById(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.SIGHTINGS, 'readwrite');
  tx.objectStore(STORES.SIGHTINGS).delete(id);
  await txComplete(tx);
}

export async function deleteSightingsBulk(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORES.SIGHTINGS, 'readwrite');
  const store = tx.objectStore(STORES.SIGHTINGS);
  for (const id of ids) {
    store.delete(id);
  }
  await txComplete(tx);
}

export async function saveProfile(profile: VehicleProfile): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.PROFILES, 'readwrite');
  tx.objectStore(STORES.PROFILES).put(profile);
  await txComplete(tx);
}

export async function saveProfilesBulk(profiles: VehicleProfile[]): Promise<void> {
  if (profiles.length === 0) return;
  const db = await openDb();
  const tx = db.transaction(STORES.PROFILES, 'readwrite');
  const store = tx.objectStore(STORES.PROFILES);
  for (const p of profiles) {
    store.put(p);
  }
  await txComplete(tx);
}

export async function deleteProfileById(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.PROFILES, 'readwrite');
  tx.objectStore(STORES.PROFILES).delete(id);
  await txComplete(tx);
}

export async function addLocationBreadcrumb(entry: LocationBreadcrumb): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.LOCATION_HISTORY, 'readwrite');
  tx.objectStore(STORES.LOCATION_HISTORY).put(entry);
  await txComplete(tx);
}

export async function restoreBackupToDb(params: {
  profiles: VehicleProfile[];
  sightings: Sighting[];
  locationHistory: LocationBreadcrumb[];
  mode: 'merge' | 'replace';
}): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(
    [STORES.SIGHTINGS, STORES.PROFILES, STORES.LOCATION_HISTORY],
    'readwrite'
  );
  const sStore = tx.objectStore(STORES.SIGHTINGS);
  const pStore = tx.objectStore(STORES.PROFILES);
  const lStore = tx.objectStore(STORES.LOCATION_HISTORY);

  if (params.mode === 'replace') {
    sStore.clear();
    pStore.clear();
    lStore.clear();
  }

  for (const p of params.profiles) {
    pStore.put(p);
  }
  for (const s of params.sightings) {
    sStore.put(s);
  }
  for (const l of params.locationHistory) {
    lStore.put(l);
  }

  await txComplete(tx);
}

export async function getAppSettings(): Promise<AppSettings> {
  const db = await openDb();
  const tx = db.transaction(STORES.SETTINGS, 'readonly');
  const record = (await txRequest(tx.objectStore(STORES.SETTINGS).get('app'))) as
    | { key: string; value: AppSettings }
    | undefined;
  return { ...DEFAULT_SETTINGS, ...(record?.value ?? {}) };
}

export async function saveAppSettings(next: AppSettings): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(STORES.SETTINGS, 'readwrite');
  tx.objectStore(STORES.SETTINGS).put({ key: 'app', value: next });
  await txComplete(tx);
}

export async function deleteAllLocalData(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(
    [STORES.SIGHTINGS, STORES.PROFILES, STORES.LOCATION_HISTORY, STORES.SETTINGS],
    'readwrite'
  );
  tx.objectStore(STORES.SIGHTINGS).clear();
  tx.objectStore(STORES.PROFILES).clear();
  tx.objectStore(STORES.LOCATION_HISTORY).clear();
  tx.objectStore(STORES.SETTINGS).clear();
  await txComplete(tx);
}

export function exportAsJsonPayload(
  profiles: VehicleProfile[],
  sightings: Sighting[],
  locationHistory: LocationBreadcrumb[]
): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      app: 'RouteWatch',
      storage: 'on-device-indexeddb',
      profiles,
      sightings,
      locationHistory,
    },
    null,
    2
  );
}

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportSightingsAsCsv(
  sightings: Sighting[],
  profiles: VehicleProfile[]
): string {
  const profileById: Record<string, VehicleProfile> = {};
  for (const p of profiles) {
    profileById[p.id] = p;
  }

  const headers = [
    'sighting_id',
    'timestamp_iso',
    'profile_id',
    'profile_label',
    'flagged',
    'assessment_confidence',
    'lat',
    'lng',
    'accuracy_m',
    'plate_text',
    'plate_confidence',
    'match_confidence',
    'match_reason',
    'color',
    'type',
    'make_model',
    'distinguishing_features',
    'notes',
  ];

  const rows = sightings.map((s) => {
    const profile = profileById[s.profileId];
    return [
      s.id,
      new Date(s.timestamp).toISOString(),
      s.profileId,
      profile?.label ?? '',
      profile?.isFlagged ? 'yes' : 'no',
      profile?.assessment?.confidenceLevel ?? '',
      s.lat,
      s.lng,
      Math.round(s.accuracy),
      s.plateText ?? '',
      s.plateConfidence.toFixed(2),
      s.matchConfidence,
      s.matchReason,
      s.color,
      s.type,
      s.makeModel ?? '',
      s.distinguishingFeatures.join('; '),
      s.notes ?? '',
    ]
      .map(escapeCsvCell)
      .join(',');
  });

  return [headers.join(','), ...rows].join('\n');
}
