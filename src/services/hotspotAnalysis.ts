import { haversineKm } from './matching';
import type {
  LocationBreadcrumb,
  Sighting,
  VehicleProfile,
} from '../types/tracker';

export type HotspotRiskTier = 'Elevated' | 'Moderate' | 'Low';

export interface CorridorSegment {
  id: string;
  from: { lat: number; lng: number };
  to: { lat: number; lng: number };
  weight: number;
  overlapCount: number;
  isFlagged: boolean;
  profileId: string;
}

export interface HotspotZone {
  id: string;
  label: string;
  center: { lat: number; lng: number };
  radiusMeters: number;
  intensity: number; // 0..1
  riskTier: HotspotRiskTier;
  totalSightings: number;
  uniqueVehicles: number;
  flaggedVehicles: number;
  distinctDays: number;
  userBreadcrumbOverlap: number;
  peakTimeWindow: string;
  summaryNote: string;
  profileIds: string[];
  sightingIds: string[];
  topProfileId: string | null;
}

export interface WeightedHeatNode {
  lat: number;
  lng: number;
  weight: number;
  isFlagged: boolean;
}

export interface RouteHotspotAnalysis {
  zones: HotspotZone[];
  corridors: CorridorSegment[];
  heatNodes: WeightedHeatNode[];
  elevatedCount: number;
  moderateCount: number;
}

const CLUSTER_RADIUS_KM = 0.32;
const CLUSTER_MERGE_KM = 0.28;
const USER_OVERLAP_RADIUS_KM = 0.35;
const MAX_CORRIDOR_SEGMENT_KM = 35;

function getTimeWindowLabel(timestamp: number): string {
  const hour = new Date(timestamp).getHours();
  if (hour >= 6 && hour < 11) return 'Morning (06–11)';
  if (hour >= 11 && hour < 16) return 'Midday (11–16)';
  if (hour >= 16 && hour < 21) return 'Evening (16–21)';
  return 'Night (21–06)';
}

function getLocalDayKey(timestamp: number): string {
  const d = new Date(timestamp);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

function segmentMidpointDistanceKm(
  aFrom: { lat: number; lng: number },
  aTo: { lat: number; lng: number },
  bFrom: { lat: number; lng: number },
  bTo: { lat: number; lng: number }
): number {
  const aMidLat = (aFrom.lat + aTo.lat) / 2;
  const aMidLng = (aFrom.lng + aTo.lng) / 2;
  const bMidLat = (bFrom.lat + bTo.lat) / 2;
  const bMidLng = (bFrom.lng + bTo.lng) / 2;
  return haversineKm(aMidLat, aMidLng, bMidLat, bMidLng);
}

interface RawCluster {
  lat: number;
  lng: number;
  totalWeight: number;
  items: Array<{
    sighting: Sighting;
    profile: VehicleProfile | undefined;
    weight: number;
  }>;
}

export function computeRouteHotspots(
  sightings: Sighting[],
  profileById: Record<string, VehicleProfile>,
  locationHistory: LocationBreadcrumb[]
): RouteHotspotAnalysis {
  if (sightings.length === 0) {
    return {
      zones: [],
      corridors: [],
      heatNodes: [],
      elevatedCount: 0,
      moderateCount: 0,
    };
  }

  // 1. Score each sighting node
  const heatNodes: WeightedHeatNode[] = [];
  const weightedItems = sightings.map((s) => {
    const profile = profileById[s.profileId];
    const isFlagged = Boolean(profile?.isFlagged);
    const triageBonus = profile?.decisionTriage
      ? profile.decisionTriage.normalizedScore * 0.75
      : 0;
    const confidenceBonus =
      s.matchConfidence === 'high'
        ? 0.25
        : s.matchConfidence === 'medium'
          ? 0.1
          : 0;
    const weight = 1 + (isFlagged ? 0.85 : 0) + triageBonus + confidenceBonus;

    heatNodes.push({
      lat: s.lat,
      lng: s.lng,
      weight,
      isFlagged,
    });

    return { sighting: s, profile, weight };
  });

  // 2. Spatial clustering into encounter zones
  const clusters: RawCluster[] = [];
  for (const item of weightedItems) {
    let bestCluster: RawCluster | null = null;
    let bestDist = Infinity;

    for (const cluster of clusters) {
      const dist = haversineKm(
        cluster.lat,
        cluster.lng,
        item.sighting.lat,
        item.sighting.lng
      );
      if (dist <= CLUSTER_RADIUS_KM && dist < bestDist) {
        bestDist = dist;
        bestCluster = cluster;
      }
    }

    if (bestCluster) {
      const nextWeight = bestCluster.totalWeight + item.weight;
      bestCluster.lat =
        (bestCluster.lat * bestCluster.totalWeight +
          item.sighting.lat * item.weight) /
        nextWeight;
      bestCluster.lng =
        (bestCluster.lng * bestCluster.totalWeight +
          item.sighting.lng * item.weight) /
        nextWeight;
      bestCluster.totalWeight = nextWeight;
      bestCluster.items.push(item);
    } else {
      clusters.push({
        lat: item.sighting.lat,
        lng: item.sighting.lng,
        totalWeight: item.weight,
        items: [item],
      });
    }
  }

  // Merge nearby centroids so adjacent corners coalesce cleanly
  let merged = true;
  while (merged && clusters.length > 1) {
    merged = false;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const d = haversineKm(
          clusters[i].lat,
          clusters[i].lng,
          clusters[j].lat,
          clusters[j].lng
        );
        if (d <= CLUSTER_MERGE_KM) {
          const a = clusters[i];
          const b = clusters[j];
          const combinedWeight = a.totalWeight + b.totalWeight;
          a.lat = (a.lat * a.totalWeight + b.lat * b.totalWeight) / combinedWeight;
          a.lng = (a.lng * a.totalWeight + b.lng * b.totalWeight) / combinedWeight;
          a.totalWeight = combinedWeight;
          a.items.push(...b.items);
          clusters.splice(j, 1);
          merged = true;
          break;
        }
      }
      if (merged) break;
    }
  }

  // 3. Build route corridor segments from repeat sighting trajectories
  const sightingsByProfile: Record<string, Sighting[]> = {};
  for (const s of sightings) {
    if (!sightingsByProfile[s.profileId]) sightingsByProfile[s.profileId] = [];
    sightingsByProfile[s.profileId].push(s);
  }

  const rawCorridors: CorridorSegment[] = [];
  for (const [profileId, list] of Object.entries(sightingsByProfile)) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.timestamp - b.timestamp);
    const prof = profileById[profileId];
    const isFlagged = Boolean(prof?.isFlagged);
    const baseWeight = isFlagged
      ? 1.45 + (prof?.decisionTriage?.normalizedScore ?? 0) * 0.55
      : 0.75;

    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const curr = sorted[i];
      const segKm = haversineKm(prev.lat, prev.lng, curr.lat, curr.lng);
      if (segKm < 0.04 || segKm > MAX_CORRIDOR_SEGMENT_KM) continue;

      rawCorridors.push({
        id: `corr_${profileId}_${i}`,
        from: { lat: prev.lat, lng: prev.lng },
        to: { lat: curr.lat, lng: curr.lng },
        weight: baseWeight,
        overlapCount: 1,
        isFlagged,
        profileId,
      });
    }
  }

  // Boost corridor segments that share similar route midpoints across multiple passes
  const corridors = rawCorridors.map((seg, idx) => {
    let overlapCount = 1;
    for (let j = 0; j < rawCorridors.length; j++) {
      if (j === idx) continue;
      const other = rawCorridors[j];
      const dist = segmentMidpointDistanceKm(
        seg.from,
        seg.to,
        other.from,
        other.to
      );
      if (dist <= 0.45) {
        overlapCount += 1;
      }
    }
    return {
      ...seg,
      overlapCount,
      weight: seg.weight + Math.min(1.5, (overlapCount - 1) * 0.35),
    };
  });

  // 4. Score and rank clusters into HotspotZones
  const preScored = clusters.map((cluster) => {
    const uniqueProfileSet = new Set<string>();
    const flaggedProfileSet = new Set<string>();
    const daySet = new Set<string>();
    const timeBuckets: Record<string, number> = {};
    const profileCounts: Record<string, number> = {};
    let maxSpreadKm = 0;

    for (const item of cluster.items) {
      const { sighting, profile } = item;
      uniqueProfileSet.add(sighting.profileId);
      if (profile?.isFlagged) {
        flaggedProfileSet.add(sighting.profileId);
      }
      daySet.add(getLocalDayKey(sighting.timestamp));
      const windowLabel = getTimeWindowLabel(sighting.timestamp);
      timeBuckets[windowLabel] = (timeBuckets[windowLabel] ?? 0) + 1;
      profileCounts[sighting.profileId] =
        (profileCounts[sighting.profileId] ?? 0) + 1;

      const d = haversineKm(
        cluster.lat,
        cluster.lng,
        sighting.lat,
        sighting.lng
      );
      if (d > maxSpreadKm) maxSpreadKm = d;
    }

    let userBreadcrumbOverlap = 0;
    for (const pt of locationHistory) {
      if (
        haversineKm(cluster.lat, cluster.lng, pt.lat, pt.lng) <=
        USER_OVERLAP_RADIUS_KM
      ) {
        userBreadcrumbOverlap += 1;
      }
    }

    let corridorProximityBonus = 0;
    for (const seg of corridors) {
      const midLat = (seg.from.lat + seg.to.lat) / 2;
      const midLng = (seg.from.lng + seg.to.lng) / 2;
      if (haversineKm(cluster.lat, cluster.lng, midLat, midLng) <= 0.65) {
        corridorProximityBonus += 0.3;
      }
    }

    let peakTimeWindow = 'Varied times';
    let peakHits = 0;
    for (const [label, count] of Object.entries(timeBuckets)) {
      if (count > peakHits) {
        peakHits = count;
        peakTimeWindow = label;
      }
    }

    // Pick highest-relevance vehicle profile in this zone (prefer flagged + highest count)
    let topProfileId: string | null = null;
    let topProfileScore = -1;
    for (const [pid, count] of Object.entries(profileCounts)) {
      const score = count + (profileById[pid]?.isFlagged ? 5 : 0);
      if (score > topProfileScore) {
        topProfileScore = score;
        topProfileId = pid;
      }
    }

    const totalSightings = cluster.items.length;
    const uniqueVehicles = uniqueProfileSet.size;
    const flaggedVehicles = flaggedProfileSet.size;
    const distinctDays = daySet.size;

    const rawScore =
      cluster.totalWeight +
      Math.max(0, distinctDays - 1) * 0.9 +
      Math.max(0, uniqueVehicles - 1) * 0.45 +
      flaggedVehicles * 1.15 +
      Math.min(1.2, corridorProximityBonus);

    const radiusMeters = Math.min(
      460,
      Math.max(190, Math.round(maxSpreadKm * 1000 + 170))
    );

    return {
      center: { lat: cluster.lat, lng: cluster.lng },
      radiusMeters,
      totalSightings,
      uniqueVehicles,
      flaggedVehicles,
      distinctDays,
      userBreadcrumbOverlap,
      peakTimeWindow,
      rawScore,
      profileIds: Array.from(uniqueProfileSet),
      sightingIds: cluster.items.map((it) => it.sighting.id),
      topProfileId,
    };
  });

  const maxRawScore = preScored.reduce(
    (max, item) => Math.max(max, item.rawScore),
    6.5
  );

  const sorted = [...preScored].sort((a, b) => {
    if (b.rawScore !== a.rawScore) return b.rawScore - a.rawScore;
    return b.totalSightings - a.totalSightings;
  });

  const zones: HotspotZone[] = sorted.map((z, idx) => {
    const intensity = Number(
      Math.min(1, Math.max(0.18, z.rawScore / maxRawScore)).toFixed(2)
    );

    let riskTier: HotspotRiskTier = 'Low';
    if (
      intensity >= 0.68 ||
      (z.flaggedVehicles >= 1 && z.totalSightings >= 3) ||
      (z.distinctDays >= 3 && z.totalSightings >= 3)
    ) {
      riskTier = 'Elevated';
    } else if (
      intensity >= 0.38 ||
      z.totalSightings >= 2 ||
      z.flaggedVehicles >= 1
    ) {
      riskTier = 'Moderate';
    }

    const shortWindow = z.peakTimeWindow.split(' ')[0];
    const contextTag =
      z.userBreadcrumbOverlap >= 3
        ? 'Shared Corridor'
        : `${shortWindow} Activity`;

    const caveatSuffix =
      z.userBreadcrumbOverlap >= 3
        ? `Overlaps ${z.userBreadcrumbOverlap} of your own location points (routine commute overlap possible).`
        : 'Reflects recorded sighting density; common vehicles or shared routes can cluster here.';

    return {
      id: `zone_${idx + 1}`,
      label: `Zone ${idx + 1} · ${contextTag}`,
      center: z.center,
      radiusMeters: z.radiusMeters,
      intensity,
      riskTier,
      totalSightings: z.totalSightings,
      uniqueVehicles: z.uniqueVehicles,
      flaggedVehicles: z.flaggedVehicles,
      distinctDays: z.distinctDays,
      userBreadcrumbOverlap: z.userBreadcrumbOverlap,
      peakTimeWindow: z.peakTimeWindow,
      summaryNote: caveatSuffix,
      profileIds: z.profileIds,
      sightingIds: z.sightingIds,
      topProfileId: z.topProfileId,
    };
  });

  return {
    zones,
    corridors,
    heatNodes,
    elevatedCount: zones.filter((z) => z.riskTier === 'Elevated').length,
    moderateCount: zones.filter((z) => z.riskTier === 'Moderate').length,
  };
}
