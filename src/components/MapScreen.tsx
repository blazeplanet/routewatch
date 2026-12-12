import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdvancedMarker,
  AdvancedMarkerAnchorPoint,
  APILoadingStatus,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  useMap,
} from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Crosshair,
  Eye,
  Flame,
  Layers,
  Radar,
  Route,
  Target,
} from 'lucide-react';
import {
  computeRouteHotspots,
  type CorridorSegment,
  type HotspotRiskTier,
  type HotspotZone,
  type WeightedHeatNode,
} from '../services/hotspotAnalysis';
import { getCurrentGeoPosition } from '../services/geolocation';
import { computePredictedAreaEstimate } from '../services/matching';
import type {
  LocationBreadcrumb,
  Sighting,
  VehicleProfile,
} from '../types/tracker';

interface MapScreenProps {
  profiles: VehicleProfile[];
  sightings: Sighting[];
  locationHistory: LocationBreadcrumb[];
  showUserHeatmap: boolean;
  onToggleUserHeatmap: (next: boolean) => void;
  focusedProfileId: string | null;
  onClearFocusedProfile: () => void;
  onOpenProfileInLog: (profileId: string) => void;
  onRecordBreadcrumb: (lat: number, lng: number, accuracy: number) => Promise<void>;
  hasApiKey: boolean;
}

const DEFAULT_CENTER = { lat: 37.7749, lng: -122.4194 };

function getTierColors(tier: HotspotRiskTier): {
  stroke: string;
  fill: string;
  textClass: string;
  badgeText: string;
} {
  if (tier === 'Elevated') {
    return {
      stroke: '#FB7185',
      fill: 'rgba(244, 63, 94, 0.24)',
      textClass: 'text-rose-300',
      badgeText: 'Elevated frequency',
    };
  }
  if (tier === 'Moderate') {
    return {
      stroke: '#F97316',
      fill: 'rgba(249, 115, 22, 0.20)',
      textClass: 'text-orange-300',
      badgeText: 'Moderate frequency',
    };
  }
  return {
    stroke: '#FACC15',
    fill: 'rgba(250, 204, 21, 0.16)',
    textClass: 'text-amber-300',
    badgeText: 'Low frequency',
  };
}

function metersToPixels(meters: number, lat: number, zoom: number): number {
  const cosLat = Math.max(0.2, Math.cos((lat * Math.PI) / 180));
  const metersPerPixel = (156543.03392 * cosLat) / Math.pow(2, zoom);
  return meters / Math.max(0.05, metersPerPixel);
}

interface SightingPinProps {
  sighting: Sighting;
  profile: VehicleProfile | undefined;
  isSelected: boolean;
  onSelect: () => void;
  onCloseInfo: () => void;
  onOpenProfile: (profileId: string) => void;
}

const SightingPin: React.FC<SightingPinProps> = ({
  sighting,
  profile,
  isSelected,
  onSelect,
  onCloseInfo,
  onOpenProfile,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const color = profile?.colorHex || '#F59E0B';
  const flagged = Boolean(profile?.isFlagged);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: sighting.lat, lng: sighting.lng }}
        onClick={onSelect}
        title={profile?.label || sighting.plateText || 'Vehicle sighting'}
        zIndex={isSelected ? 40 : flagged ? 25 : 15}
      >
        <div
          className="relative flex items-center justify-center cursor-pointer"
          style={{ width: flagged ? 28 : 22, height: flagged ? 28 : 22 }}
        >
          {flagged && (
            <span
              className="absolute inset-0 rounded-full border-2 border-amber-400/90 bg-amber-400/20"
              aria-hidden="true"
            />
          )}
          <span
            className="rounded-full border-2 border-[#0B0E14] shadow-md transition-transform"
            style={{
              width: isSelected ? 18 : 14,
              height: isSelected ? 18 : 14,
              backgroundColor: color,
            }}
          />
        </div>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow anchor={marker} onCloseClick={onCloseInfo} maxWidth={260}>
          <div className="text-slate-900 p-0.5 space-y-2 max-w-[230px]">
            {sighting.thumbnailDataUrl && (
              <img
                src={sighting.thumbnailDataUrl}
                alt="Sighting thumbnail"
                className="w-full h-24 object-cover rounded-lg border border-slate-200"
              />
            )}
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono font-bold text-sm text-slate-900 truncate">
                  {profile?.label || sighting.plateText || 'Unidentified'}
                </span>
                {flagged && (
                  <span className="text-[10px] font-semibold text-amber-700 shrink-0">
                    Flagged
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-700 mt-0.5">
                {sighting.color} {sighting.type}
                {sighting.makeModel ? ` · ${sighting.makeModel}` : ''}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                {new Date(sighting.timestamp).toLocaleString()} · ±
                {Math.round(sighting.accuracy)}m
              </p>
              {sighting.matchConfidence === 'low' && (
                <p className="text-[11px] text-amber-700 font-medium mt-0.5">
                  Low confidence (no plate)
                </p>
              )}
            </div>
            {profile && (
              <button
                type="button"
                onClick={() => onOpenProfile(profile.id)}
                className="w-full py-1.5 px-2.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition"
              >
                Open Vehicle Profile
              </button>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
};

interface HotspotZonePinProps {
  zone: HotspotZone;
  topProfile: VehicleProfile | undefined;
  isSelected: boolean;
  onSelect: () => void;
  onCloseInfo: () => void;
  onOpenProfile: (profileId: string) => void;
}

const HotspotZonePin: React.FC<HotspotZonePinProps> = ({
  zone,
  topProfile,
  isSelected,
  onSelect,
  onCloseInfo,
  onOpenProfile,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const palette = getTierColors(zone.riskTier);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={zone.center}
        anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
        onClick={onSelect}
        title={`${zone.label} (${zone.riskTier} encounter density)`}
        zIndex={isSelected ? 45 : zone.riskTier === 'Elevated' ? 32 : 22}
      >
        <button
          type="button"
          aria-label={`${zone.label}, ${zone.totalSightings} sightings`}
          className="relative flex items-center justify-center rounded-full border-2 shadow-lg transition-transform hover:scale-105 cursor-pointer"
          style={{
            width: isSelected ? 34 : 28,
            height: isSelected ? 34 : 28,
            borderColor: palette.stroke,
            backgroundColor: 'rgba(11, 14, 20, 0.88)',
            color: palette.stroke,
          }}
        >
          <span className="font-mono text-[11px] font-bold tabular-nums leading-none">
            {zone.totalSightings}
          </span>
        </button>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow anchor={marker} onCloseClick={onCloseInfo} maxWidth={270}>
          <div className="text-slate-900 p-0.5 space-y-2 max-w-[245px]">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sm text-slate-900 truncate">
                  {zone.label}
                </span>
                <span
                  className="text-[11px] font-semibold shrink-0"
                  style={{
                    color:
                      zone.riskTier === 'Elevated'
                        ? '#BE123C'
                        : zone.riskTier === 'Moderate'
                          ? '#C2410C'
                          : '#A16207',
                  }}
                >
                  {zone.riskTier}
                </span>
              </div>
              <p className="text-xs text-slate-700 mt-1 tabular-nums">
                {zone.totalSightings} sightings · {zone.uniqueVehicles}{' '}
                {zone.uniqueVehicles === 1 ? 'vehicle' : 'vehicles'} ·{' '}
                {zone.distinctDays} {zone.distinctDays === 1 ? 'day' : 'days'}
              </p>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Peak window: {zone.peakTimeWindow}
                {zone.flaggedVehicles > 0
                  ? ` · ${zone.flaggedVehicles} flagged`
                  : ''}
              </p>
              <p className="text-[11px] text-slate-500 mt-1.5 leading-snug">
                {zone.summaryNote}
              </p>
            </div>
            {topProfile && (
              <button
                type="button"
                onClick={() => onOpenProfile(topProfile.id)}
                className="w-full py-1.5 px-2.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 transition"
              >
                Inspect {topProfile.label}
              </button>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
};

interface MapOverlaysProps {
  flaggedProfiles: VehicleProfile[];
  sightingsByProfile: Record<string, Sighting[]>;
  showTrails: boolean;
  showPredictedAreas: boolean;
  showUserHeatmap: boolean;
  showHotspots: boolean;
  hotspotZones: HotspotZone[];
  hotspotCorridors: CorridorSegment[];
  hotspotNodes: WeightedHeatNode[];
  selectedZoneId: string | null;
  onSelectZone: (zoneId: string) => void;
  locationHistory: LocationBreadcrumb[];
  focusedProfileId: string | null;
}

const MapOverlays: React.FC<MapOverlaysProps> = ({
  flaggedProfiles,
  sightingsByProfile,
  showTrails,
  showPredictedAreas,
  showUserHeatmap,
  showHotspots,
  hotspotZones,
  hotspotCorridors,
  hotspotNodes,
  selectedZoneId,
  onSelectZone,
  locationHistory,
  focusedProfileId,
}) => {
  const map = useMap();
  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const areaShapesRef = useRef<Array<google.maps.Circle | google.maps.Polygon>>([]);
  const zoneCirclesRef = useRef<google.maps.Circle[]>([]);
  const heatOverlayRef = useRef<google.maps.OverlayView | null>(null);
  const hotspotOverlayRef = useRef<google.maps.OverlayView | null>(null);
  const onSelectZoneRef = useRef(onSelectZone);

  useEffect(() => {
    onSelectZoneRef.current = onSelectZone;
  }, [onSelectZone]);

  // 1. Manage flagged vehicle trails & predicted area estimates
  useEffect(() => {
    for (const line of polylinesRef.current) {
      line.setMap(null);
    }
    polylinesRef.current = [];

    for (const shape of areaShapesRef.current) {
      shape.setMap(null);
    }
    areaShapesRef.current = [];

    if (!map) return;

    const targetProfiles = focusedProfileId
      ? flaggedProfiles.filter((p) => p.id === focusedProfileId)
      : flaggedProfiles;

    for (const profile of targetProfiles) {
      const list = [...(sightingsByProfile[profile.id] || [])].sort(
        (a, b) => a.timestamp - b.timestamp
      );
      if (list.length < 2) continue;

      if (showTrails) {
        const line = new google.maps.Polyline({
          path: list.map((s) => ({ lat: s.lat, lng: s.lng })),
          geodesic: true,
          strokeColor: profile.colorHex,
          strokeOpacity: 0.9,
          strokeWeight: 3,
          icons: [
            {
              icon: {
                path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
                scale: 3,
                strokeColor: '#0B0E14',
                fillColor: profile.colorHex,
                fillOpacity: 1,
              },
              offset: '50%',
              repeat: '120px',
            },
          ],
          map,
        });
        polylinesRef.current.push(line);
      }

      if (showPredictedAreas) {
        const estimate = computePredictedAreaEstimate(list);
        if (estimate) {
          if (estimate.hull.length >= 3) {
            const poly = new google.maps.Polygon({
              paths: estimate.hull,
              strokeColor: profile.colorHex,
              strokeOpacity: 0.65,
              strokeWeight: 1.5,
              fillColor: profile.colorHex,
              fillOpacity: 0.14,
              clickable: false,
              map,
            });
            areaShapesRef.current.push(poly);
          }

          const circle = new google.maps.Circle({
            center: estimate.center,
            radius: estimate.radiusMeters,
            strokeColor: profile.colorHex,
            strokeOpacity: 0.45,
            strokeWeight: 1.5,
            fillColor: profile.colorHex,
            fillOpacity: 0.08,
            clickable: false,
            map,
          });
          areaShapesRef.current.push(circle);
        }
      }
    }

    return () => {
      for (const line of polylinesRef.current) {
        line.setMap(null);
      }
      polylinesRef.current = [];
      for (const shape of areaShapesRef.current) {
        shape.setMap(null);
      }
      areaShapesRef.current = [];
    };
  }, [
    map,
    flaggedProfiles,
    sightingsByProfile,
    showTrails,
    showPredictedAreas,
    focusedProfileId,
  ]);

  // 2. Manage 2D canvas-based route hotspot risk density OverlayView (zero WebGL)
  useEffect(() => {
    if (hotspotOverlayRef.current) {
      hotspotOverlayRef.current.setMap(null);
      hotspotOverlayRef.current = null;
    }

    if (
      !map ||
      !showHotspots ||
      (hotspotZones.length === 0 && hotspotNodes.length === 0)
    ) {
      return;
    }

    class RouteHotspotOverlay extends google.maps.OverlayView {
      private canvas: HTMLCanvasElement | null = null;
      private zones: HotspotZone[];
      private corridors: CorridorSegment[];
      private nodes: WeightedHeatNode[];

      constructor(
        zones: HotspotZone[],
        corridors: CorridorSegment[],
        nodes: WeightedHeatNode[]
      ) {
        super();
        this.zones = zones;
        this.corridors = corridors;
        this.nodes = nodes;
      }

      onAdd() {
        const canvas = document.createElement('canvas');
        canvas.style.position = 'absolute';
        canvas.style.pointerEvents = 'none';
        this.canvas = canvas;
        const panes = this.getPanes();
        panes?.overlayLayer.appendChild(canvas);
      }

      draw() {
        const canvas = this.canvas;
        const projection = this.getProjection();
        const mapDiv = map?.getDiv();
        if (!canvas || !projection || !mapDiv) return;

        const width = mapDiv.offsetWidth;
        const height = mapDiv.offsetHeight;
        if (width === 0 || height === 0) return;

        const bounds = map?.getBounds();
        if (!bounds) return;
        const ne = projection.fromLatLngToDivPixel(bounds.getNorthEast());
        const sw = projection.fromLatLngToDivPixel(bounds.getSouthWest());
        if (!ne || !sw) return;

        canvas.width = width;
        canvas.height = height;
        canvas.style.left = `${sw.x}px`;
        canvas.style.top = `${ne.y}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, width, height);

        const zoom = map?.getZoom() ?? 13;

        // Pass A: Thermal route corridor glow along repeat sighting paths
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const seg of this.corridors) {
          const pFrom = projection.fromLatLngToDivPixel(
            new google.maps.LatLng(seg.from.lat, seg.from.lng)
          );
          const pTo = projection.fromLatLngToDivPixel(
            new google.maps.LatLng(seg.to.lat, seg.to.lng)
          );
          if (!pFrom || !pTo) continue;

          const x1 = pFrom.x - sw.x;
          const y1 = pFrom.y - ne.y;
          const x2 = pTo.x - sw.x;
          const y2 = pTo.y - ne.y;

          const outerWidth = Math.min(34, Math.max(12, 10 + seg.overlapCount * 5));
          const innerWidth = Math.max(4, outerWidth * 0.42);
          const alphaBoost = Math.min(0.42, 0.12 + seg.weight * 0.08);

          // Wide amber-orange corridor aura
          ctx.strokeStyle = seg.isFlagged
            ? `rgba(249, 115, 22, ${alphaBoost * 0.65})`
            : `rgba(250, 204, 21, ${alphaBoost * 0.55})`;
          ctx.lineWidth = outerWidth;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();

          // Focused thermal spine for overlapping routes
          ctx.strokeStyle =
            seg.overlapCount >= 2 || seg.isFlagged
              ? `rgba(244, 63, 94, ${Math.min(0.55, alphaBoost * 0.95)})`
              : `rgba(251, 146, 60, ${alphaBoost * 0.75})`;
          ctx.lineWidth = innerWidth;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.restore();

        // Pass B: Smooth thermal plumes per encounter zone
        for (const zone of this.zones) {
          const px = projection.fromLatLngToDivPixel(
            new google.maps.LatLng(zone.center.lat, zone.center.lng)
          );
          if (!px) continue;
          const x = px.x - sw.x;
          const y = px.y - ne.y;

          const geoPx = metersToPixels(zone.radiusMeters, zone.center.lat, zoom);
          const radius = Math.min(130, Math.max(36, geoPx));

          if (
            x < -radius ||
            y < -radius ||
            x > width + radius ||
            y > height + radius
          ) {
            continue;
          }

          const grad = ctx.createRadialGradient(x, y, 4, x, y, radius);
          if (zone.riskTier === 'Elevated') {
            grad.addColorStop(0, 'rgba(244, 63, 94, 0.52)');
            grad.addColorStop(0.45, 'rgba(249, 115, 22, 0.30)');
            grad.addColorStop(0.78, 'rgba(250, 204, 21, 0.12)');
            grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
          } else if (zone.riskTier === 'Moderate') {
            grad.addColorStop(0, 'rgba(249, 115, 22, 0.42)');
            grad.addColorStop(0.5, 'rgba(250, 204, 21, 0.20)');
            grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
          } else {
            grad.addColorStop(0, 'rgba(250, 204, 21, 0.30)');
            grad.addColorStop(0.55, 'rgba(250, 204, 21, 0.10)');
            grad.addColorStop(1, 'rgba(250, 204, 21, 0)');
          }

          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }

        // Pass C: Fine kernel accents around individual sighting coordinates
        const nodeRadius = Math.min(38, Math.max(18, zoom * 1.8));
        for (const node of this.nodes) {
          const px = projection.fromLatLngToDivPixel(
            new google.maps.LatLng(node.lat, node.lng)
          );
          if (!px) continue;
          const x = px.x - sw.x;
          const y = px.y - ne.y;
          if (
            x < -nodeRadius ||
            y < -nodeRadius ||
            x > width + nodeRadius ||
            y > height + nodeRadius
          ) {
            continue;
          }

          const alpha = Math.min(0.32, 0.12 + node.weight * 0.06);
          const grad = ctx.createRadialGradient(x, y, 2, x, y, nodeRadius);
          grad.addColorStop(
            0,
            node.isFlagged
              ? `rgba(251, 113, 133, ${alpha})`
              : `rgba(251, 191, 36, ${alpha * 0.85})`
          );
          grad.addColorStop(1, 'rgba(251, 191, 36, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, nodeRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      onRemove() {
        if (this.canvas && this.canvas.parentNode) {
          this.canvas.parentNode.removeChild(this.canvas);
        }
        this.canvas = null;
      }
    }

    const overlay = new RouteHotspotOverlay(
      hotspotZones,
      hotspotCorridors,
      hotspotNodes
    );
    overlay.setMap(map);
    hotspotOverlayRef.current = overlay;

    return () => {
      if (hotspotOverlayRef.current) {
        hotspotOverlayRef.current.setMap(null);
        hotspotOverlayRef.current = null;
      }
    };
  }, [map, showHotspots, hotspotZones, hotspotCorridors, hotspotNodes]);

  // 3. Manage interactive perimeter rings for multi-sighting/elevated encounter zones
  useEffect(() => {
    for (const circle of zoneCirclesRef.current) {
      circle.setMap(null);
    }
    zoneCirclesRef.current = [];

    if (!map || !showHotspots) return;

    const ringZones = hotspotZones.filter(
      (z) => z.riskTier !== 'Low' || z.totalSightings >= 2 || z.id === selectedZoneId
    );

    for (const zone of ringZones) {
      const palette = getTierColors(zone.riskTier);
      const isSelected = zone.id === selectedZoneId;
      const circle = new google.maps.Circle({
        center: zone.center,
        radius: zone.radiusMeters,
        strokeColor: palette.stroke,
        strokeOpacity: isSelected ? 0.9 : 0.45,
        strokeWeight: isSelected ? 2.5 : 1.5,
        fillColor: palette.stroke,
        fillOpacity: isSelected ? 0.14 : 0.04,
        clickable: true,
        zIndex: isSelected ? 12 : 4,
        map,
      });
      circle.addListener('click', () => {
        onSelectZoneRef.current(zone.id);
      });
      zoneCirclesRef.current.push(circle);
    }

    return () => {
      for (const circle of zoneCirclesRef.current) {
        circle.setMap(null);
      }
      zoneCirclesRef.current = [];
    };
  }, [map, showHotspots, hotspotZones, selectedZoneId]);

  // 4. Manage 2D canvas-based user location history heatmap OverlayView (zero WebGL dependency)
  useEffect(() => {
    if (heatOverlayRef.current) {
      heatOverlayRef.current.setMap(null);
      heatOverlayRef.current = null;
    }

    if (!map || !showUserHeatmap || locationHistory.length === 0) return;

    class UserHeatOverlay extends google.maps.OverlayView {
      private canvas: HTMLCanvasElement | null = null;
      private points: LocationBreadcrumb[];

      constructor(points: LocationBreadcrumb[]) {
        super();
        this.points = points;
      }

      onAdd() {
        const canvas = document.createElement('canvas');
        canvas.style.position = 'absolute';
        canvas.style.pointerEvents = 'none';
        this.canvas = canvas;
        const panes = this.getPanes();
        panes?.overlayLayer.appendChild(canvas);
      }

      draw() {
        const canvas = this.canvas;
        const projection = this.getProjection();
        const mapDiv = map?.getDiv();
        if (!canvas || !projection || !mapDiv) return;

        const width = mapDiv.offsetWidth;
        const height = mapDiv.offsetHeight;
        if (width === 0 || height === 0) return;

        const bounds = map?.getBounds();
        if (!bounds) return;
        const ne = projection.fromLatLngToDivPixel(bounds.getNorthEast());
        const sw = projection.fromLatLngToDivPixel(bounds.getSouthWest());
        if (!ne || !sw) return;

        canvas.width = width;
        canvas.height = height;
        canvas.style.left = `${sw.x}px`;
        canvas.style.top = `${ne.y}px`;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, width, height);

        const radius = 32;
        for (const pt of this.points) {
          const px = projection.fromLatLngToDivPixel(
            new google.maps.LatLng(pt.lat, pt.lng)
          );
          if (!px) continue;
          const x = px.x - sw.x;
          const y = px.y - ne.y;
          if (
            x < -radius ||
            y < -radius ||
            x > width + radius ||
            y > height + radius
          ) {
            continue;
          }

          const grad = ctx.createRadialGradient(x, y, 2, x, y, radius);
          grad.addColorStop(0, 'rgba(56, 189, 248, 0.35)');
          grad.addColorStop(0.5, 'rgba(56, 189, 248, 0.14)');
          grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      onRemove() {
        if (this.canvas && this.canvas.parentNode) {
          this.canvas.parentNode.removeChild(this.canvas);
        }
        this.canvas = null;
      }
    }

    const overlay = new UserHeatOverlay(locationHistory);
    overlay.setMap(map);
    heatOverlayRef.current = overlay;

    return () => {
      if (heatOverlayRef.current) {
        heatOverlayRef.current.setMap(null);
        heatOverlayRef.current = null;
      }
    };
  }, [map, showUserHeatmap, locationHistory]);

  return null;
};

interface MapCameraControllerProps {
  targetCenter: { lat: number; lng: number } | null;
  targetZoom?: number;
}

const MapCameraController: React.FC<MapCameraControllerProps> = ({
  targetCenter,
  targetZoom,
}) => {
  const map = useMap();

  useEffect(() => {
    if (!map || !targetCenter) return;
    map.panTo(targetCenter);
    if (targetZoom) {
      map.setZoom(targetZoom);
    }
  }, [map, targetCenter, targetZoom]);

  return null;
};

export const MapScreen: React.FC<MapScreenProps> = ({
  profiles,
  sightings,
  locationHistory,
  showUserHeatmap,
  onToggleUserHeatmap,
  focusedProfileId,
  onClearFocusedProfile,
  onOpenProfileInLog,
  onRecordBreadcrumb,
  hasApiKey,
}) => {
  const apiStatus = useApiLoadingStatus();
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [showHotspots, setShowHotspots] = useState(true);
  const [showTrails, setShowTrails] = useState(true);
  const [showPredictedAreas, setShowPredictedAreas] = useState(true);
  const [selectedSightingId, setSelectedSightingId] = useState<string | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [userPos, setUserPos] = useState<{ lat: number; lng: number } | null>(null);
  const [panTarget, setPanTarget] = useState<{
    center: { lat: number; lng: number };
    zoom?: number;
  } | null>(null);

  const profileById = useMemo(() => {
    const dict: Record<string, VehicleProfile> = {};
    for (const p of profiles) {
      dict[p.id] = p;
    }
    return dict;
  }, [profiles]);

  const sightingsByProfile = useMemo(() => {
    const grouped: Record<string, Sighting[]> = {};
    for (const s of sightings) {
      if (!grouped[s.profileId]) grouped[s.profileId] = [];
      grouped[s.profileId].push(s);
    }
    return grouped;
  }, [sightings]);

  const flaggedProfiles = useMemo(
    () => profiles.filter((p) => p.isFlagged),
    [profiles]
  );

  const visibleSightings = useMemo(() => {
    return sightings.filter((s) => {
      if (focusedProfileId && s.profileId !== focusedProfileId) return false;
      if (flaggedOnly && !profileById[s.profileId]?.isFlagged) return false;
      return true;
    });
  }, [sightings, focusedProfileId, flaggedOnly, profileById]);

  const hotspotAnalysis = useMemo(
    () => computeRouteHotspots(visibleSightings, profileById, locationHistory),
    [visibleSightings, profileById, locationHistory]
  );

  const interactiveZonePins = useMemo(() => {
    if (!showHotspots) return [];
    return hotspotAnalysis.zones.filter(
      (z) =>
        z.riskTier !== 'Low' || z.totalSightings >= 2 || z.id === selectedZoneId
    );
  }, [hotspotAnalysis.zones, showHotspots, selectedZoneId]);

  const initialCenter = useMemo(() => {
    if (focusedProfileId) {
      const profSighting = sightings.find((s) => s.profileId === focusedProfileId);
      if (profSighting) return { lat: profSighting.lat, lng: profSighting.lng };
    }
    if (sightings.length > 0) {
      return { lat: sightings[0].lat, lng: sightings[0].lng };
    }
    if (locationHistory.length > 0) {
      return { lat: locationHistory[0].lat, lng: locationHistory[0].lng };
    }
    return DEFAULT_CENTER;
  }, [focusedProfileId, sightings, locationHistory]);

  const handleCenterOnMe = useCallback(async () => {
    try {
      const pos = await getCurrentGeoPosition(8000);
      const next = { lat: pos.lat, lng: pos.lng };
      setUserPos(next);
      setPanTarget({ center: next, zoom: 15 });
      void onRecordBreadcrumb(pos.lat, pos.lng, pos.accuracy);
    } catch {
      // Ignore if geolocation denied
    }
  }, [onRecordBreadcrumb]);

  const handleInspectZone = useCallback((zone: HotspotZone) => {
    setSelectedSightingId(null);
    setSelectedZoneId(zone.id);
    setPanTarget({ center: zone.center, zoom: 15 });
    setMobileSheetOpen(false);
  }, []);

  useEffect(() => {
    if (focusedProfileId) {
      const first = sightings.find((s) => s.profileId === focusedProfileId);
      if (first) {
        setPanTarget({ center: { lat: first.lat, lng: first.lng }, zoom: 14 });
        setSelectedSightingId(first.id);
        setSelectedZoneId(null);
      }
    }
  }, [focusedProfileId, sightings]);

  const focusedProfile = focusedProfileId ? profileById[focusedProfileId] : null;

  return (
    <div className="h-full w-full flex flex-col lg:grid lg:grid-cols-[1fr_360px] bg-[#0B0E14] overflow-hidden">
      {/* Map Canvas Container */}
      <div className="relative flex-1 min-h-0 h-full w-full">
        {!hasApiKey ? (
          <div className="h-full w-full flex flex-col items-center justify-center p-6 text-center bg-[#0B0E14]">
            <AlertTriangle className="w-8 h-8 text-amber-400 mb-3" />
            <h2 className="text-base font-semibold text-slate-100">
              Google Maps API Key Not Configured
            </h2>
            <p className="mt-1 max-w-sm text-xs text-slate-400">
              Add VITE_GOOGLE_MAPS_API_KEY in Settings &gt; Secrets to load the
              interactive sighting map.
            </p>
          </div>
        ) : apiStatus === APILoadingStatus.FAILED ||
          apiStatus === APILoadingStatus.AUTH_FAILURE ? (
          <div className="h-full w-full flex flex-col items-center justify-center p-6 text-center bg-[#0B0E14]">
            <AlertTriangle className="w-8 h-8 text-amber-400 mb-3" />
            <h2 className="text-base font-semibold text-slate-100">
              Unable to Load Map
            </h2>
            <p className="mt-1 max-w-sm text-xs text-slate-400">
              Google Maps failed to initialize. Verify your API key and network
              connection.
            </p>
          </div>
        ) : (
          <GoogleMap
            mapId="DEMO_MAP_ID"
            colorScheme="DARK"
            defaultCenter={initialCenter}
            defaultZoom={13}
            gestureHandling="greedy"
            streetViewControl={false}
            mapTypeControl={false}
            fullscreenControl={false}
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            className="w-full h-full"
          >
            <MapCameraController
              targetCenter={panTarget?.center ?? null}
              targetZoom={panTarget?.zoom}
            />

            <MapOverlays
              flaggedProfiles={flaggedProfiles}
              sightingsByProfile={sightingsByProfile}
              showTrails={showTrails}
              showPredictedAreas={showPredictedAreas}
              showUserHeatmap={showUserHeatmap}
              showHotspots={showHotspots}
              hotspotZones={hotspotAnalysis.zones}
              hotspotCorridors={hotspotAnalysis.corridors}
              hotspotNodes={hotspotAnalysis.heatNodes}
              selectedZoneId={selectedZoneId}
              onSelectZone={(zoneId) => {
                setSelectedSightingId(null);
                setSelectedZoneId(zoneId);
              }}
              locationHistory={locationHistory}
              focusedProfileId={focusedProfileId}
            />

            {userPos && (
              <AdvancedMarker
                position={userPos}
                title="Your current position"
                zIndex={50}
              >
                <div className="w-4 h-4 rounded-full bg-sky-400 border-2 border-white shadow-lg" />
              </AdvancedMarker>
            )}

            {interactiveZonePins.map((zone) => (
              <HotspotZonePin
                key={zone.id}
                zone={zone}
                topProfile={
                  zone.topProfileId ? profileById[zone.topProfileId] : undefined
                }
                isSelected={selectedZoneId === zone.id}
                onSelect={() => {
                  setSelectedSightingId(null);
                  setSelectedZoneId(zone.id);
                }}
                onCloseInfo={() => setSelectedZoneId(null)}
                onOpenProfile={onOpenProfileInLog}
              />
            ))}

            {visibleSightings.map((s) => (
              <SightingPin
                key={s.id}
                sighting={s}
                profile={profileById[s.profileId]}
                isSelected={selectedSightingId === s.id}
                onSelect={() => {
                  setSelectedZoneId(null);
                  setSelectedSightingId(s.id);
                }}
                onCloseInfo={() => setSelectedSightingId(null)}
                onOpenProfile={onOpenProfileInLog}
              />
            ))}
          </GoogleMap>
        )}

        {/* Top Floating Layer Controls */}
        <div className="absolute top-3 left-3 right-3 z-10 flex flex-wrap items-start justify-between gap-2 pointer-events-none">
          <div className="flex flex-wrap items-center gap-1.5 pointer-events-auto">
            <button
              type="button"
              onClick={() => setFlaggedOnly((v) => !v)}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium backdrop-blur-md border transition flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                flaggedOnly
                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                  : 'bg-[#131822]/90 text-slate-200 border-white/15 hover:bg-[#1A212E]'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>{flaggedOnly ? 'Flagged Only' : 'All Sightings'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowHotspots((v) => !v)}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium backdrop-blur-md border transition flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                showHotspots
                  ? 'bg-[#1A212E]/95 text-rose-300 border-rose-500/45'
                  : 'bg-[#131822]/90 text-slate-400 border-white/10'
              }`}
            >
              <Radar className="w-3.5 h-3.5" />
              <span>Hotspots</span>
            </button>

            <button
              type="button"
              onClick={() => setShowTrails((v) => !v)}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium backdrop-blur-md border transition flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                showTrails
                  ? 'bg-[#1A212E]/95 text-amber-300 border-amber-500/40'
                  : 'bg-[#131822]/90 text-slate-400 border-white/10'
              }`}
            >
              <Route className="w-3.5 h-3.5" />
              <span>Trails</span>
            </button>

            <button
              type="button"
              onClick={() => setShowPredictedAreas((v) => !v)}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium backdrop-blur-md border transition flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                showPredictedAreas
                  ? 'bg-[#1A212E]/95 text-emerald-300 border-emerald-500/40'
                  : 'bg-[#131822]/90 text-slate-400 border-white/10'
              }`}
            >
              <Target className="w-3.5 h-3.5" />
              <span>Area Est.</span>
            </button>

            <button
              type="button"
              onClick={() => onToggleUserHeatmap(!showUserHeatmap)}
              className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium backdrop-blur-md border transition flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                showUserHeatmap
                  ? 'bg-[#1A212E]/95 text-sky-300 border-sky-500/40'
                  : 'bg-[#131822]/90 text-slate-400 border-white/10'
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              <span>My Heat</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleCenterOnMe()}
            aria-label="Center map on current location"
            className="pointer-events-auto min-h-[44px] min-w-[44px] px-3 rounded-xl bg-[#131822]/90 backdrop-blur-md border border-white/15 text-slate-100 flex items-center justify-center gap-1.5 text-xs font-medium hover:bg-[#1A212E] transition shrink-0"
          >
            <Crosshair className="w-4 h-4 text-sky-400" />
            <span className="hidden sm:inline">Me</span>
          </button>
        </div>

        {/* Desktop Compact Thermal Density Legend */}
        {showHotspots && hotspotAnalysis.zones.length > 0 && !focusedProfile && (
          <div className="hidden lg:flex absolute bottom-3 left-3 z-10 pointer-events-auto rounded-xl bg-[#131822]/90 backdrop-blur-md border border-white/10 px-3 py-2 items-center gap-3 text-[11px] text-slate-300">
            <span className="font-medium text-slate-200">Encounter Density</span>
            <div className="flex items-center gap-1.5">
              <span className="text-amber-300">Low</span>
              <span
                className="w-16 h-2 rounded-sm bg-gradient-to-r from-amber-400 via-orange-500 to-rose-500"
                aria-hidden="true"
              />
              <span className="text-rose-300">Elevated</span>
            </div>
            <span className="text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="tabular-nums text-slate-400">
              {hotspotAnalysis.zones.length}{' '}
              {hotspotAnalysis.zones.length === 1 ? 'zone' : 'zones'}
            </span>
          </div>
        )}

        {/* Focused Profile Filter Banner */}
        {focusedProfile && (
          <div className="absolute bottom-3 left-3 right-3 lg:right-auto z-10 max-w-md rounded-xl bg-[#131822]/95 backdrop-blur-md border border-amber-500/40 p-3 flex items-center justify-between gap-3 shadow-xl">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                  style={{ backgroundColor: focusedProfile.colorHex }}
                />
                <span className="font-mono text-sm font-semibold text-slate-100 truncate">
                  {focusedProfile.label}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                Showing {visibleSightings.length} sighting(s)
                {showPredictedAreas && focusedProfile.isFlagged
                  ? ' · Shaded zone is a predicted area estimate'
                  : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={onClearFocusedProfile}
              className="min-h-[36px] px-3 rounded-lg bg-white/10 text-xs font-medium text-slate-100 hover:bg-white/15 whitespace-nowrap shrink-0"
            >
              Show All
            </button>
          </div>
        )}

        {/* Mobile Bottom Summary Strip & Expandable Hotspot Inspector */}
        {!focusedProfile && (
          <div className="lg:hidden absolute bottom-3 left-3 right-3 z-20 pointer-events-none flex flex-col items-stretch gap-2">
            {mobileSheetOpen && (
              <div className="pointer-events-auto rounded-2xl bg-[#131822]/95 backdrop-blur-md border border-white/15 p-3.5 shadow-2xl max-h-[44vh] overflow-y-auto space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-100">
                      Frequent Encounter Zones
                    </h3>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      Tap a zone to focus on overlapping corridors and repeat stops.
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] text-amber-300">Low</span>
                    <span
                      className="w-10 h-1.5 rounded-sm bg-gradient-to-r from-amber-400 via-orange-500 to-rose-500"
                      aria-hidden="true"
                    />
                    <span className="text-[10px] text-rose-300">High</span>
                  </div>
                </div>

                {hotspotAnalysis.zones.length === 0 ? (
                  <p className="text-xs text-slate-400 py-2">
                    Log vehicle sightings to populate encounter density zones.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {hotspotAnalysis.zones.slice(0, 6).map((zone) => {
                      const palette = getTierColors(zone.riskTier);
                      const isSelected = selectedZoneId === zone.id;
                      return (
                        <button
                          key={zone.id}
                          type="button"
                          onClick={() => handleInspectZone(zone)}
                          className={`w-full min-h-[44px] text-left rounded-xl border p-2.5 transition ${
                            isSelected
                              ? 'bg-[#1A212E] border-rose-400/50'
                              : 'bg-[#0B0E14]/90 border-white/10'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-100 truncate">
                              {zone.label}
                            </span>
                            <span
                              className={`text-[11px] font-medium shrink-0 ${palette.textClass}`}
                            >
                              {zone.riskTier}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                            {zone.totalSightings} sightings · {zone.uniqueVehicles}{' '}
                            vehicles · {zone.distinctDays}d · {zone.peakTimeWindow}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="pointer-events-auto rounded-xl bg-[#131822]/90 backdrop-blur-md border border-white/10 px-3 py-1.5 text-[11px] text-slate-300 flex items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0 tabular-nums">
                <span className="flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  {visibleSightings.length} sightings
                </span>
                <span className="text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span>{flaggedProfiles.length} flagged</span>
                {hotspotAnalysis.elevatedCount > 0 && (
                  <>
                    <span className="text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-rose-300">
                      {hotspotAnalysis.elevatedCount} elevated
                    </span>
                  </>
                )}
              </div>

              <button
                type="button"
                onClick={() => setMobileSheetOpen((v) => !v)}
                className="min-h-[36px] px-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-slate-100 text-[11px] font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <span>Zones ({hotspotAnalysis.zones.length})</span>
                {mobileSheetOpen ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronUp className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Desktop Side Panel (Encounter Density Zones & Flagged Vehicles) */}
      <aside className="hidden lg:flex flex-col border-l border-white/10 bg-[#131822] overflow-y-auto">
        <div className="p-4 border-b border-white/10 space-y-2.5">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Map Intelligence
            </h2>
            <p className="text-xs text-slate-400 mt-1 tabular-nums">
              {sightings.length} sightings · {flaggedProfiles.length} flagged ·{' '}
              {hotspotAnalysis.zones.length} zones · {locationHistory.length} heat
              pts
            </p>
          </div>

          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between text-[11px] text-slate-300">
              <span>Encounter Density Scale</span>
              <span className="tabular-nums text-slate-400">
                {hotspotAnalysis.elevatedCount} elevated ·{' '}
                {hotspotAnalysis.moderateCount} moderate
              </span>
            </div>
            <div
              className="h-2 w-full rounded-sm bg-gradient-to-r from-amber-400 via-orange-500 to-rose-500"
              aria-hidden="true"
            />
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>Low frequency</span>
              <span>Moderate</span>
              <span>Elevated overlap</span>
            </div>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            Thermal plumes highlight clusters and recurring route corridors.
            Dense zones often overlap with routine commutes or busy public roads.
          </p>
        </div>

        <div className="p-4 space-y-5 flex-1">
          {/* Frequent Encounter Zones Section */}
          <section className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-medium text-slate-400">
                Frequent Encounter Zones
              </h3>
              {!showHotspots && (
                <button
                  type="button"
                  onClick={() => setShowHotspots(true)}
                  className="text-[11px] text-rose-300 hover:underline"
                >
                  Show layer
                </button>
              )}
            </div>

            {hotspotAnalysis.zones.length === 0 ? (
              <div className="rounded-xl bg-[#0B0E14] border border-white/5 p-3.5 text-xs text-slate-400 leading-relaxed">
                Capture vehicle sightings to compute encounter density zones and
                corridor overlaps.
              </div>
            ) : (
              hotspotAnalysis.zones.slice(0, 8).map((zone) => {
                const palette = getTierColors(zone.riskTier);
                const isSelected = selectedZoneId === zone.id;
                const intensityPct = Math.round(zone.intensity * 100);
                return (
                  <button
                    key={zone.id}
                    type="button"
                    onClick={() => {
                      if (!showHotspots) setShowHotspots(true);
                      handleInspectZone(zone);
                    }}
                    className={`w-full text-left rounded-xl border p-3 transition ${
                      isSelected
                        ? 'bg-[#1A212E] border-rose-400/50'
                        : 'bg-[#0B0E14] border-white/10 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-100 truncate">
                        {zone.label}
                      </span>
                      <span
                        className={`text-[11px] font-medium shrink-0 ${palette.textClass}`}
                      >
                        {zone.riskTier}
                      </span>
                    </div>

                    <div className="mt-2 h-1.5 w-full rounded-sm bg-white/5 overflow-hidden">
                      <div
                        className="h-full rounded-sm transition-all"
                        style={{
                          width: `${Math.max(12, intensityPct)}%`,
                          backgroundColor: palette.stroke,
                        }}
                      />
                    </div>

                    <p className="text-[11px] text-slate-400 mt-2 tabular-nums">
                      {zone.totalSightings} sightings · {zone.uniqueVehicles}{' '}
                      {zone.uniqueVehicles === 1 ? 'vehicle' : 'vehicles'} ·{' '}
                      {zone.distinctDays}d · {zone.peakTimeWindow}
                    </p>
                    <p className="text-[11px] text-slate-500 mt-1 leading-snug">
                      {zone.summaryNote}
                    </p>
                  </button>
                );
              })
            )}
          </section>

          {/* Flagged Vehicles Section */}
          <section className="space-y-2.5 pt-2 border-t border-white/10">
            <h3 className="text-xs font-medium text-slate-400">
              Flagged Vehicles
            </h3>

            {flaggedProfiles.length === 0 ? (
              <div className="rounded-xl bg-[#0B0E14] border border-white/5 p-3.5 text-xs text-slate-400 leading-relaxed">
                No vehicles have triggered repeat-encounter thresholds yet (3+
                distinct places or multiple days).
              </div>
            ) : (
              flaggedProfiles.map((prof) => {
                const count = sightingsByProfile[prof.id]?.length ?? 0;
                const isFocused = focusedProfileId === prof.id;
                return (
                  <div
                    key={prof.id}
                    className={`rounded-xl border p-3 transition ${
                      isFocused
                        ? 'bg-[#1A212E] border-amber-500/50'
                        : 'bg-[#0B0E14] border-white/10 hover:border-white/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          const first = sightingsByProfile[prof.id]?.[0];
                          if (first) {
                            setPanTarget({
                              center: { lat: first.lat, lng: first.lng },
                              zoom: 14,
                            });
                            setSelectedZoneId(null);
                            setSelectedSightingId(first.id);
                          }
                        }}
                        className="flex items-center gap-2 min-w-0 text-left"
                      >
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: prof.colorHex }}
                        />
                        <span className="font-mono text-sm font-semibold text-slate-100 truncate">
                          {prof.label}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenProfileInLog(prof.id)}
                        className="text-xs text-amber-400 hover:underline shrink-0"
                      >
                        Details
                      </button>
                    </div>
                    <p className="text-xs text-slate-400 mt-1 tabular-nums">
                      {count} sightings · {prof.distinctPlacesCount} places ·{' '}
                      {prof.distinctDaysCount} days
                    </p>
                    {prof.assessment && (
                      <p className="text-xs text-slate-300 mt-2 leading-relaxed">
                        <strong className="text-amber-300">
                          {prof.assessment.confidenceLevel}:
                        </strong>{' '}
                        {prof.assessment.summary}
                      </p>
                    )}
                  </div>
                );
              })
            )}
          </section>
        </div>
      </aside>
    </div>
  );
};
