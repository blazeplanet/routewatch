import { postJson } from './apiClient';
import type {
  AssessmentConfidenceLevel,
  DecisionTriage,
  DetectedVehicle,
  MatchConfidence,
  RepeatAssessment,
  Sighting,
  TriagePriorityTier,
  VehicleProfile,
  VehicleType,
} from '../types/tracker';

const PROFILE_PALETTE = [
  '#F59E0B', // Signal Amber
  '#38BDF8', // Sky Cyan
  '#FB7185', // Coral Rose
  '#34D399', // Mint Emerald
  '#A78BFA', // Soft Violet
  '#F97316', // Tangelo
  '#2DD4BF', // Teal
  '#FACC15', // High-Vis Yellow
  '#60A5FA', // Cobalt
  '#F472B6', // Magenta Rose
];

export function normalizePlate(plate: string | null | undefined): string | null {
  if (!plate) return null;
  const cleaned = plate.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return cleaned.length >= 2 ? cleaned : null;
}

export function normalizeVehicleType(raw: string | null | undefined): VehicleType {
  const lower = (raw ?? '').toLowerCase().trim();
  if (lower === 'sedan') return 'sedan';
  if (lower === 'suv') return 'SUV';
  if (lower === 'truck' || lower === 'pickup') return 'truck';
  if (lower === 'van' || lower === 'minivan') return 'van';
  if (lower === 'motorcycle' || lower === 'motorbike') return 'motorcycle';
  return 'other';
}

export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        curr[j - 1] + 1,
        prev[j] + 1,
        prev[j - 1] + cost
      );
    }
    for (let j = 0; j <= b.length; j++) {
      prev[j] = curr[j];
    }
  }

  return prev[b.length];
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function normalizeColorFamily(color: string): string {
  const c = color.toLowerCase().trim();
  if (c.includes('white') || c.includes('pearl') || c.includes('cream')) return 'white';
  if (c.includes('black') || c.includes('ebony')) return 'black';
  if (c.includes('silver') || c.includes('gray') || c.includes('grey') || c.includes('charcoal'))
    return 'silver-gray';
  if (c.includes('blue') || c.includes('navy') || c.includes('teal')) return 'blue';
  if (c.includes('red') || c.includes('maroon') || c.includes('burgundy')) return 'red';
  if (c.includes('green') || c.includes('olive')) return 'green';
  if (c.includes('brown') || c.includes('tan') || c.includes('beige') || c.includes('gold'))
    return 'brown-tan';
  if (c.includes('yellow') || c.includes('orange')) return 'yellow-orange';
  return c;
}

function tokenize(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);
}

function featureOverlapScore(a: string[], b: string[]): number {
  const tokensA = new Set(a.flatMap((item) => tokenize(item)));
  const tokensB = new Set(b.flatMap((item) => tokenize(item)));
  let overlap = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) overlap++;
  }
  return overlap;
}

function pickNextProfileColor(existingCount: number): string {
  return PROFILE_PALETTE[existingCount % PROFILE_PALETTE.length];
}

export interface MatchResult {
  matchedProfile: VehicleProfile | null;
  matchConfidence: MatchConfidence;
  matchReason: string;
}

export function matchVehicleToProfile(
  detected: DetectedVehicle,
  existingProfiles: VehicleProfile[]
): MatchResult {
  const normalizedPlate = normalizePlate(detected.plate_text);
  const normalizedType = normalizeVehicleType(detected.type);
  const colorFam = normalizeColorFamily(detected.color);

  // 1. Primary Key: Plate text with fuzzy matching (edit distance <= 1)
  if (normalizedPlate && normalizedPlate.length >= 3) {
    let bestPlateProfile: VehicleProfile | null = null;
    let bestDistance = 99;
    let bestSecondarySupport = false;

    for (const profile of existingProfiles) {
      const candidates = [
        profile.primaryPlate,
        ...profile.plateVariants,
      ].filter((p): p is string => Boolean(p));

      for (const candidate of candidates) {
        const dist = levenshteinDistance(normalizedPlate, candidate);
        if (dist <= 1) {
          const sameType = profile.type === normalizedType;
          const sameColor = normalizeColorFamily(profile.color) === colorFam;
          const secondarySupport = sameType || sameColor;

          // Exact plate match is always accepted; edit distance 1 requires at least secondary type or color support
          if (dist === 0 || secondarySupport) {
            if (
              dist < bestDistance ||
              (dist === bestDistance && secondarySupport && !bestSecondarySupport)
            ) {
              bestPlateProfile = profile;
              bestDistance = dist;
              bestSecondarySupport = secondarySupport;
            }
          }
        }
      }
    }

    if (bestPlateProfile) {
      if (bestDistance === 0) {
        return {
          matchedProfile: bestPlateProfile,
          matchConfidence: 'high',
          matchReason: `Exact plate match (${normalizedPlate})`,
        };
      }
      return {
        matchedProfile: bestPlateProfile,
        matchConfidence: 'medium',
        matchReason: `Fuzzy plate match (${normalizedPlate}, edit distance 1) + attribute confirmation`,
      };
    }
  }

  // 2. Fallback: No readable plate (or no plate match) -> match on attributes only, labeled "low confidence"
  if (!normalizedPlate) {
    let bestAttrProfile: VehicleProfile | null = null;
    let bestScore = 0;
    let bestSummary = '';

    for (const profile of existingProfiles) {
      if (profile.type !== normalizedType) continue;
      if (normalizeColorFamily(profile.color) !== colorFam) continue;

      let score = 2; // color + type match
      const reasons: string[] = [`${detected.color} ${normalizedType}`];

      const makeTokensA = tokenize(detected.make_model);
      const makeTokensB = tokenize(profile.makeModel);
      const makeOverlap = makeTokensA.filter((t) => makeTokensB.includes(t));
      if (makeOverlap.length > 0) {
        score += 2;
        reasons.push(`make/model (${makeOverlap.join(' ')})`);
      }

      const featOverlap = featureOverlapScore(
        detected.distinguishing_features,
        profile.distinguishingFeatures
      );
      if (featOverlap > 0) {
        score += 2 + featOverlap;
        reasons.push('shared distinguishing traits');
      }

      // Require at least make/model or distinguishing features to avoid merging every plain white sedan
      if (score >= 4 && score > bestScore) {
        bestAttrProfile = profile;
        bestScore = score;
        bestSummary = reasons.join(' + ');
      }
    }

    if (bestAttrProfile) {
      return {
        matchedProfile: bestAttrProfile,
        matchConfidence: 'low',
        matchReason: `Attribute-only match (${bestSummary}) — low confidence`,
      };
    }
  }

  return {
    matchedProfile: null,
    matchConfidence: normalizedPlate ? 'high' : 'low',
    matchReason: normalizedPlate
      ? `New profile created from plate ${normalizedPlate}`
      : 'New profile created from visual attributes (no plate legible — low confidence)',
  };
}

export interface EncounterMetrics {
  distinctPlacesCount: number;
  distinctDaysCount: number;
  isFlagged: boolean;
  flagReasons: string[];
  chronologicalSightings: Array<{
    sighting: Sighting;
    distanceFromPrevKm: number | null;
    minutesFromPrev: number | null;
  }>;
}

export function computeEncounterMetrics(sightings: Sighting[]): EncounterMetrics {
  if (sightings.length === 0) {
    return {
      distinctPlacesCount: 0,
      distinctDaysCount: 0,
      isFlagged: false,
      flagReasons: [],
      chronologicalSightings: [],
    };
  }

  const sorted = [...sightings].sort((a, b) => a.timestamp - b.timestamp);

  // Cluster distinct encounters: at least ~1 km OR 30 min apart from every prior cluster anchor
  const clusters: Array<{ lat: number; lng: number; timestamp: number }> = [];
  const days = new Set<string>();
  const chronologicalSightings: EncounterMetrics['chronologicalSightings'] = [];

  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const d = new Date(s.timestamp);
    const dayKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
      d.getDate()
    ).padStart(2, '0')}`;
    days.add(dayKey);

    let distanceFromPrevKm: number | null = null;
    let minutesFromPrev: number | null = null;
    if (i > 0) {
      const prev = sorted[i - 1];
      distanceFromPrevKm = Number(
        haversineKm(prev.lat, prev.lng, s.lat, s.lng).toFixed(2)
      );
      minutesFromPrev = Math.round((s.timestamp - prev.timestamp) / 60000);
    }
    chronologicalSightings.push({
      sighting: s,
      distanceFromPrevKm,
      minutesFromPrev,
    });

    const belongsToExistingCluster = clusters.some((cluster) => {
      const distKm = haversineKm(cluster.lat, cluster.lng, s.lat, s.lng);
      const minsDiff = Math.abs(s.timestamp - cluster.timestamp) / 60000;
      return distKm < 1.0 && minsDiff < 30;
    });

    if (!belongsToExistingCluster) {
      clusters.push({ lat: s.lat, lng: s.lng, timestamp: s.timestamp });
    }
  }

  const distinctPlacesCount = clusters.length;
  const distinctDaysCount = days.size;
  const flagReasons: string[] = [];

  if (distinctPlacesCount >= 3) {
    flagReasons.push(`${distinctPlacesCount} distinct places/encounters (≥1 km or ≥30 min apart)`);
  }
  if (distinctDaysCount >= 2) {
    flagReasons.push(`Seen across ${distinctDaysCount} different days`);
  }

  return {
    distinctPlacesCount,
    distinctDaysCount,
    isFlagged: flagReasons.length > 0,
    flagReasons,
    chronologicalSightings,
  };
}

export function rebuildProfileFromSightings(
  baseProfile: VehicleProfile,
  profileSightings: Sighting[]
): VehicleProfile {
  const sorted = [...profileSightings].sort((a, b) => a.timestamp - b.timestamp);
  const metrics = computeEncounterMetrics(sorted);

  const plates: string[] = [];
  let bestPlate: string | null = null;
  let bestPlateConf = -1;
  const featureSet = new Set<string>();
  let latestMakeModel: string | null = baseProfile.makeModel;
  let latestColor = baseProfile.color;
  let latestType = baseProfile.type;

  for (const s of sorted) {
    if (s.plateText) {
      const norm = normalizePlate(s.plateText);
      if (norm) {
        if (!plates.includes(norm)) plates.push(norm);
        if (s.plateConfidence > bestPlateConf) {
          bestPlate = norm;
          bestPlateConf = s.plateConfidence;
        }
      }
    }
    for (const f of s.distinguishingFeatures) {
      const clean = f.trim();
      if (clean) featureSet.add(clean);
    }
    if (s.makeModel) latestMakeModel = s.makeModel;
    if (s.color) latestColor = s.color;
    if (s.type) latestType = s.type;
  }

  const hasPlate = Boolean(bestPlate);
  const shortId = baseProfile.id.slice(-4).toUpperCase();
  const autoLabel = bestPlate
    ? bestPlate
    : `${latestColor} ${latestMakeModel || latestType} · #${shortId}`;

  const createdAt = sorted[0]?.timestamp ?? baseProfile.createdAt;
  const updatedAt = sorted[sorted.length - 1]?.timestamp ?? Date.now();

  return {
    ...baseProfile,
    label: baseProfile.notes ? baseProfile.label : autoLabel,
    primaryPlate: bestPlate,
    plateVariants: plates,
    color: latestColor,
    type: latestType,
    makeModel: latestMakeModel,
    distinguishingFeatures: Array.from(featureSet),
    matchConfidence: hasPlate ? 'high' : 'low',
    isFlagged: metrics.isFlagged,
    flagReasons: metrics.flagReasons,
    distinctPlacesCount: metrics.distinctPlacesCount,
    distinctDaysCount: metrics.distinctDaysCount,
    embedding: undefined,
    embeddingUpdatedAt: undefined,
    createdAt,
    updatedAt,
  };
}

export function createNewProfileFromDetection(
  detected: DetectedVehicle,
  existingProfilesCount: number,
  timestamp: number
): VehicleProfile {
  const id = `prof_${timestamp}_${Math.random().toString(36).slice(2, 7)}`;
  const normalizedPlate = normalizePlate(detected.plate_text);
  const type = normalizeVehicleType(detected.type);
  const shortId = id.slice(-4).toUpperCase();
  const label = normalizedPlate
    ? normalizedPlate
    : `${detected.color} ${detected.make_model || type} · #${shortId}`;

  return {
    id,
    label,
    primaryPlate: normalizedPlate,
    plateVariants: normalizedPlate ? [normalizedPlate] : [],
    color: detected.color || 'Unknown',
    type,
    makeModel: detected.make_model || null,
    distinguishingFeatures: detected.distinguishing_features ?? [],
    colorHex: pickNextProfileColor(existingProfilesCount),
    matchConfidence: normalizedPlate ? 'high' : 'low',
    isFlagged: false,
    flagReasons: [],
    distinctPlacesCount: 1,
    distinctDaysCount: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

export async function requestRepeatAssessment(
  profile: VehicleProfile,
  profileSightings: Sighting[]
): Promise<RepeatAssessment> {
  const metrics = computeEncounterMetrics(profileSightings);
  const avgPlateConf =
    profileSightings.length > 0
      ? profileSightings.reduce((sum, s) => sum + s.plateConfidence, 0) /
        profileSightings.length
      : 0;

  const payload = {
    label: profile.label,
    hasPlate: Boolean(profile.primaryPlate),
    plateConfidence: Number(avgPlateConf.toFixed(2)),
    color: profile.color,
    type: profile.type,
    makeModel: profile.makeModel,
    distinguishingFeatures: profile.distinguishingFeatures,
    sightingCount: profileSightings.length,
    distinctPlacesCount: metrics.distinctPlacesCount,
    distinctDaysCount: metrics.distinctDaysCount,
    flagReasons: metrics.flagReasons,
    sightings: metrics.chronologicalSightings.map((item) => ({
      timestampIso: new Date(item.sighting.timestamp).toISOString(),
      distanceFromPrevKm: item.distanceFromPrevKm,
      minutesFromPrev: item.minutesFromPrev,
      matchConfidence: item.sighting.matchConfidence,
    })),
  };

  const data = await postJson<{
    confidence_level: string;
    assessment: string;
  }>('/api/assess-repeat', payload, 'Assessment failed');

  const validLevels: AssessmentConfidenceLevel[] = [
    'Likely coincidence',
    'Worth noting',
    'Strong repeat pattern',
  ];
  const confidenceLevel = validLevels.includes(
    data.confidence_level as AssessmentConfidenceLevel
  )
    ? (data.confidence_level as AssessmentConfidenceLevel)
    : 'Worth noting';

  return {
    confidenceLevel,
    summary: data.assessment,
    updatedAt: Date.now(),
    sightingCountAtAssessment: profileSightings.length,
  };
}

export async function requestDecisionTriage(
  profile: VehicleProfile,
  profileSightings: Sighting[]
): Promise<DecisionTriage> {
  const metrics = computeEncounterMetrics(profileSightings);
  const avgPlateConf =
    profileSightings.length > 0
      ? profileSightings.reduce((sum, s) => sum + s.plateConfidence, 0) /
        profileSightings.length
      : 0;

  const payload = {
    id: profile.id,
    label: profile.label,
    hasPlate: Boolean(profile.primaryPlate),
    plateConfidence: Number(avgPlateConf.toFixed(2)),
    color: profile.color,
    type: profile.type,
    makeModel: profile.makeModel,
    distinguishingFeatures: profile.distinguishingFeatures,
    sightingCount: profileSightings.length,
    distinctPlacesCount: metrics.distinctPlacesCount,
    distinctDaysCount: metrics.distinctDaysCount,
    matchConfidence: profile.matchConfidence,
    flagReasons: metrics.flagReasons,
    sightings: metrics.chronologicalSightings.map((item) => ({
      timestampIso: new Date(item.sighting.timestamp).toISOString(),
      distanceFromPrevKm: item.distanceFromPrevKm,
      minutesFromPrev: item.minutesFromPrev,
      matchConfidence: item.sighting.matchConfidence,
    })),
  };

  const data = await postJson<{
    priorityTier: TriagePriorityTier;
    priorityConfidence: number;
    patternScore: number;
    normalizedScore: number;
    patternLabel: string;
    distinctCorridorProb: number;
    needsManualVerifyProb: number;
  }>('/api/decide-profile', payload, 'Profile scoring failed');

  return {
    priorityTier: data.priorityTier,
    priorityConfidence: data.priorityConfidence,
    patternScore: data.patternScore,
    normalizedScore: data.normalizedScore,
    patternLabel: data.patternLabel,
    distinctCorridorProb: data.distinctCorridorProb,
    needsManualVerifyProb: data.needsManualVerifyProb,
    updatedAt: Date.now(),
    sightingCountAtTriage: profileSightings.length,
  };
}

/**
 * Computes a geometric bounding/centroid estimate for a flagged vehicle's sightings.
 * Always presented as an estimate in UI.
 */
export function computePredictedAreaEstimate(sightings: Sighting[]): {
  center: { lat: number; lng: number };
  radiusMeters: number;
  hull: Array<{ lat: number; lng: number }>;
} | null {
  if (sightings.length < 2) return null;

  const avgLat = sightings.reduce((s, p) => s + p.lat, 0) / sightings.length;
  const avgLng = sightings.reduce((s, p) => s + p.lng, 0) / sightings.length;
  const center = { lat: avgLat, lng: avgLng };

  let maxDistKm = 0;
  for (const s of sightings) {
    const d = haversineKm(avgLat, avgLng, s.lat, s.lng);
    if (d > maxDistKm) maxDistKm = d;
  }

  // Add a 250m buffer, clamp between 350m and 5000m so the estimate area stays legible
  const radiusMeters = Math.min(Math.max(Math.round(maxDistKm * 1000 + 250), 350), 5000);

  // Compute convex hull if >= 3 unique points
  const uniquePts = sightings
    .map((s) => ({ lat: s.lat, lng: s.lng }))
    .filter(
      (p, idx, arr) =>
        arr.findIndex(
          (q) => Math.abs(q.lat - p.lat) < 0.0001 && Math.abs(q.lng - p.lng) < 0.0001
        ) === idx
    );

  let hull: Array<{ lat: number; lng: number }> = [];
  if (uniquePts.length >= 3) {
    const pts = [...uniquePts].sort((a, b) =>
      a.lng !== b.lng ? a.lng - b.lng : a.lat - b.lat
    );
    const cross = (
      o: { lat: number; lng: number },
      a: { lat: number; lng: number },
      b: { lat: number; lng: number }
    ) => (a.lng - o.lng) * (b.lat - o.lat) - (a.lat - o.lat) * (b.lng - o.lng);

    const lower: Array<{ lat: number; lng: number }> = [];
    for (const p of pts) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
        lower.pop();
      }
      lower.push(p);
    }
    const upper: Array<{ lat: number; lng: number }> = [];
    for (let i = pts.length - 1; i >= 0; i--) {
      const p = pts[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
        upper.pop();
      }
      upper.push(p);
    }
    lower.pop();
    upper.pop();
    hull = [...lower, ...upper];
  }

  return { center, radiusMeters, hull };
}
