import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Crosshair,
  Flashlight,
  FlashlightOff,
  ImagePlus,
  Loader2,
  MapPin,
  Minus,
  Moon,
  PenLine,
  Plus,
  Radio,
  RefreshCw,
  X,
} from 'lucide-react';
import { postJson } from '../services/apiClient';
import { getCurrentGeoPosition, type GeoPosition } from '../services/geolocation';
import { captureVideoFrame, processUploadedImageFile } from '../services/imageUtils';
import type { IngestionOutcome } from '../hooks/useTrackerStore';
import type { AnalyzeFrameResponse, DetectedVehicle, VehicleType } from '../types/tracker';

interface CameraScreenProps {
  onIngestVehicles: (
    vehicles: DetectedVehicle[],
    coords: { lat: number; lng: number; accuracy: number },
    thumbnailDataUrl: string
  ) => Promise<IngestionOutcome>;
  onRecordBreadcrumb: (lat: number, lng: number, accuracy: number) => Promise<void>;
  onNavigateToProfile: (profileId: string) => void;
  onNavigateToMap: (profileId?: string) => void;
}

interface ExtendedMediaTrackCapabilities extends MediaTrackCapabilities {
  torch?: boolean;
  zoom?: { min: number; max: number; step?: number };
}

const VEHICLE_TYPES: VehicleType[] = [
  'sedan',
  'SUV',
  'truck',
  'van',
  'motorcycle',
  'other',
];

const CAMERA_IDLE_TIMEOUT_MS = 45_000;

export const CameraScreen: React.FC<CameraScreenProps> = ({
  onIngestVehicles,
  onRecordBreadcrumb,
  onNavigateToProfile,
  onNavigateToMap,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartZoomRef = useRef<number>(1);

  const isMountedRef = useRef(true);
  const onRecordBreadcrumbRef = useRef(onRecordBreadcrumb);
  onRecordBreadcrumbRef.current = onRecordBreadcrumb;

  const [cameraState, setCameraState] = useState<
    'starting' | 'ready' | 'timed_out' | 'error'
  >('starting');
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Zoom state (hardware if supported, otherwise smooth digital crop zoom)
  const [zoom, setZoom] = useState<number>(1);
  const [zoomRange, setZoomRange] = useState<{ min: number; max: number }>({
    min: 1,
    max: 4,
  });
  const [hardwareZoomSupported, setHardwareZoomSupported] = useState(false);

  // Torch / Flashlight state (hardware rear LED torch if supported, else bright screen-light fill)
  const [torchSupported, setTorchSupported] = useState(false);
  const [lightOn, setLightOn] = useState(false);

  const [geo, setGeo] = useState<GeoPosition | null>(null);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [geoLoading, setGeoLoading] = useState(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [processStage, setProcessStage] = useState<string>('');
  const [frozenFrameUrl, setFrozenFrameUrl] = useState<string | null>(null);
  const [comingSoonNotice, setComingSoonNotice] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [resultModal, setResultModal] = useState<{
    thumbnailDataUrl: string;
    sceneNote: string;
    coords: { lat: number; lng: number; accuracy: number };
    outcome: IngestionOutcome | null;
    emptyVehicles: boolean;
  } | null>(null);

  const [showManualSheet, setShowManualSheet] = useState(false);
  const [manualPlate, setManualPlate] = useState('');
  const [manualColor, setManualColor] = useState('White');
  const [manualType, setManualType] = useState<VehicleType>('sedan');
  const [manualMakeModel, setManualMakeModel] = useState('');
  const [manualFeatures, setManualFeatures] = useState('');
  const [manualSaving, setManualSaving] = useState(false);

  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      const tracks = streamRef.current.getTracks();
      for (const track of tracks) {
        try {
          if (track.readyState === 'live') {
            track.stop();
          }
        } catch {
          // Ignore track already stopped
        }
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setLightOn(false);
  }, []);

  const clearIdleTimer = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const pauseCameraForTimeout = useCallback(() => {
    clearIdleTimer();
    stopCameraStream();
    setCameraState((prev) => (prev === 'ready' || prev === 'starting' ? 'timed_out' : prev));
  }, [clearIdleTimer, stopCameraStream]);

  const scheduleIdleTimeout = useCallback(() => {
    clearIdleTimer();
    idleTimerRef.current = window.setTimeout(() => {
      pauseCameraForTimeout();
    }, CAMERA_IDLE_TIMEOUT_MS);
  }, [clearIdleTimer, pauseCameraForTimeout]);

  const touchActivity = useCallback(() => {
    if (cameraState === 'ready' && !isProcessing && !resultModal && !showManualSheet) {
      scheduleIdleTimeout();
    }
  }, [cameraState, isProcessing, resultModal, showManualSheet, scheduleIdleTimeout]);

  const refreshGps = useCallback(async (): Promise<GeoPosition | null> => {
    setGeoLoading(true);
    setGeoError(null);
    try {
      const pos = await getCurrentGeoPosition(9000);
      if (!isMountedRef.current) return pos;
      setGeo(pos);
      void onRecordBreadcrumbRef.current(pos.lat, pos.lng, pos.accuracy);
      return pos;
    } catch (err) {
      if (isMountedRef.current) {
        const msg = err instanceof Error ? err.message : 'GPS unavailable';
        setGeoError(msg);
      }
      return null;
    } finally {
      if (isMountedRef.current) {
        setGeoLoading(false);
      }
    }
  }, []);

  const startCamera = useCallback(async () => {
    clearIdleTimer();
    setCameraState('starting');
    setCameraError(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraState('error');
      setCameraError('Camera API is unavailable in this browser context.');
      return;
    }

    try {
      stopCameraStream();

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });

      if (!isMountedRef.current) {
        for (const t of stream.getTracks()) {
          t.stop();
        }
        return;
      }

      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }

      const videoTrack = stream.getVideoTracks()[0];
      if (
        videoTrack &&
        videoTrack.readyState === 'live' &&
        typeof videoTrack.getCapabilities === 'function'
      ) {
        try {
          const caps = videoTrack.getCapabilities() as ExtendedMediaTrackCapabilities;
          if (caps.zoom && caps.zoom.max > caps.zoom.min) {
            const minZ = Math.max(1, caps.zoom.min);
            const maxZ = Math.min(8, caps.zoom.max);
            setHardwareZoomSupported(true);
            setZoomRange({ min: minZ, max: maxZ });
            setZoom(minZ);
          } else {
            setHardwareZoomSupported(false);
            setZoomRange({ min: 1, max: 4 });
            setZoom(1);
          }
          setTorchSupported(Boolean(caps.torch));
        } catch {
          setHardwareZoomSupported(false);
          setZoomRange({ min: 1, max: 4 });
          setZoom(1);
          setTorchSupported(false);
        }
      } else {
        setHardwareZoomSupported(false);
        setZoomRange({ min: 1, max: 4 });
        setZoom(1);
        setTorchSupported(false);
      }

      setLightOn(false);
      setCameraState('ready');
      scheduleIdleTimeout();
    } catch (err) {
      if (!isMountedRef.current) return;
      const msg =
        err instanceof Error
          ? err.message
          : 'Camera permission was denied or no rear camera was found.';
      setCameraState('error');
      setCameraError(msg);
    }
  }, [clearIdleTimer, stopCameraStream, scheduleIdleTimeout]);

  useEffect(() => {
    isMountedRef.current = true;
    void startCamera();
    void refreshGps();

    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        pauseCameraForTimeout();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      isMountedRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibility);
      clearIdleTimer();
      stopCameraStream();
    };
  }, [startCamera, refreshGps, pauseCameraForTimeout, clearIdleTimer, stopCameraStream]);

  // Keep idle timeout paused while reviewing results or editing manual log
  useEffect(() => {
    if (isProcessing || resultModal || showManualSheet) {
      clearIdleTimer();
    } else if (cameraState === 'ready') {
      scheduleIdleTimeout();
    }
  }, [isProcessing, resultModal, showManualSheet, cameraState, clearIdleTimer, scheduleIdleTimeout]);

  const applyZoom = useCallback(
    async (nextRaw: number) => {
      const clamped = Math.min(
        zoomRange.max,
        Math.max(zoomRange.min, Number(nextRaw.toFixed(1)))
      );
      setZoom(clamped);
      touchActivity();

      if (hardwareZoomSupported && streamRef.current) {
        const videoTrack = streamRef.current.getVideoTracks()[0];
        if (videoTrack && videoTrack.readyState === 'live') {
          try {
            await videoTrack.applyConstraints({
              advanced: [{ zoom: clamped } as MediaTrackConstraintSet],
            });
          } catch {
            // Fall back smoothly to digital zoom crop if hardware constraint rejects
            setHardwareZoomSupported(false);
          }
        }
      }
    },
    [zoomRange.min, zoomRange.max, hardwareZoomSupported, touchActivity]
  );

  const toggleLight = useCallback(async () => {
    touchActivity();
    const nextState = !lightOn;

    if (torchSupported && streamRef.current) {
      const videoTrack = streamRef.current.getVideoTracks()[0];
      if (videoTrack && videoTrack.readyState === 'live') {
        try {
          await videoTrack.applyConstraints({
            advanced: [{ torch: nextState } as MediaTrackConstraintSet],
          });
          setLightOn(nextState);
          return;
        } catch {
          setTorchSupported(false);
        }
      }
    }

    // Fallback when browser/device doesn't expose rear LED torch: toggle screen fill light
    setLightOn(nextState);
  }, [lightOn, torchSupported, touchActivity]);

  const handleViewportTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (cameraState === 'ready') {
      touchActivity();
    }
    if (cameraState === 'ready' && e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistRef.current = Math.hypot(dx, dy);
      pinchStartZoomRef.current = zoom;
    }
  };

  const handleViewportTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (cameraState !== 'ready' || e.touches.length !== 2 || pinchStartDistRef.current === null) {
      return;
    }
    const dx = e.touches[0].clientX - e.touches[1].clientX;
    const dy = e.touches[0].clientY - e.touches[1].clientY;
    const dist = Math.hypot(dx, dy);
    const ratio = dist / Math.max(1, pinchStartDistRef.current);
    void applyZoom(pinchStartZoomRef.current * ratio);
  };

  const handleViewportTouchEnd = () => {
    pinchStartDistRef.current = null;
  };

  const resumeLivePreview = useCallback(() => {
    setFrozenFrameUrl(null);
    if (videoRef.current && streamRef.current && videoRef.current.paused) {
      void videoRef.current.play().catch(() => undefined);
    }
  }, []);

  const resolveCoordsForCapture = useCallback(async (): Promise<{
    lat: number;
    lng: number;
    accuracy: number;
  }> => {
    if (geo && Date.now() - geo.timestamp < 60_000) {
      return { lat: geo.lat, lng: geo.lng, accuracy: geo.accuracy };
    }
    try {
      const fresh = await getCurrentGeoPosition(4500);
      if (isMountedRef.current) {
        setGeo(fresh);
        void onRecordBreadcrumbRef.current(fresh.lat, fresh.lng, fresh.accuracy);
      }
      return { lat: fresh.lat, lng: fresh.lng, accuracy: fresh.accuracy };
    } catch {
      if (geo) {
        return { lat: geo.lat, lng: geo.lng, accuracy: geo.accuracy };
      }
      throw new Error(
        'Location permission is required to tag sightings. Enable location services and retry.'
      );
    }
  }, [geo]);

  const analyzeAndSaveImages = useCallback(
    async (analysisBase64: string, thumbnailDataUrl: string) => {
      setScanError(null);
      setFrozenFrameUrl(analysisBase64);
      setIsProcessing(true);
      setProcessStage('Freeze-frame captured · Uploading 1 photo to Gemini...');

      try {
        const [coords, analysis] = await Promise.all([
          resolveCoordsForCapture(),
          postJson<AnalyzeFrameResponse>(
            '/api/analyze-frame',
            {
              imageBase64: analysisBase64,
              mimeType: 'image/jpeg',
            },
            'Frame analysis failed'
          ),
        ]);
        const detected = Array.isArray(analysis.vehicles) ? analysis.vehicles : [];

        if (detected.length === 0) {
          setResultModal({
            thumbnailDataUrl,
            sceneNote:
              analysis.scene_note || 'No motor vehicles were clearly identified in this frame.',
            coords,
            outcome: null,
            emptyVehicles: true,
          });
          return;
        }

        setProcessStage('Matching profiles & checking repeats...');
        const outcome = await onIngestVehicles(detected, coords, thumbnailDataUrl);

        setResultModal({
          thumbnailDataUrl,
          sceneNote: analysis.scene_note || `${detected.length} vehicle(s) logged.`,
          coords,
          outcome,
          emptyVehicles: false,
        });
      } catch (err) {
        setScanError(
          err instanceof Error ? err.message : 'Unable to capture and analyze frame.'
        );
      } finally {
        setIsProcessing(false);
        setProcessStage('');
        resumeLivePreview();
      }
    },
    [onIngestVehicles, resolveCoordsForCapture, resumeLivePreview]
  );

  const handleCaptureClick = async () => {
    if (cameraState === 'timed_out') {
      void startCamera();
      return;
    }
    if (cameraState !== 'ready' || !videoRef.current || isProcessing) return;
    touchActivity();
    try {
      // Grab single freeze-frame immediately and pause live video so user sees the exact photo uploaded
      const digitalZoomFactor = hardwareZoomSupported ? 1 : zoom;
      const { analysisBase64, thumbnailDataUrl } = captureVideoFrame(
        videoRef.current,
        digitalZoomFactor
      );
      videoRef.current.pause();
      setFrozenFrameUrl(analysisBase64);
      await analyzeAndSaveImages(analysisBase64, thumbnailDataUrl);
    } catch (err) {
      resumeLivePreview();
      setScanError(err instanceof Error ? err.message : 'Failed to grab video frame.');
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || isProcessing) return;
    touchActivity();

    try {
      const { analysisBase64, thumbnailDataUrl } = await processUploadedImageFile(file);
      await analyzeAndSaveImages(analysisBase64, thumbnailDataUrl);
    } catch (err) {
      resumeLivePreview();
      setScanError(err instanceof Error ? err.message : 'Could not process image file.');
    }
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (manualSaving) return;
    setManualSaving(true);
    setScanError(null);

    try {
      const coords = await resolveCoordsForCapture();
      const features = manualFeatures
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const det: DetectedVehicle = {
        plate_text: manualPlate.trim() ? manualPlate.trim().toUpperCase() : null,
        plate_confidence: manualPlate.trim() ? 0.95 : 0,
        color: manualColor.trim() || 'Unknown',
        type: manualType,
        make_model: manualMakeModel.trim() || null,
        distinguishing_features: features,
      };

      const placeholderThumb = resultModal?.thumbnailDataUrl ?? '';
      const outcome = await onIngestVehicles([det], coords, placeholderThumb);
      setShowManualSheet(false);
      setManualPlate('');
      setManualMakeModel('');
      setManualFeatures('');
      setResultModal({
        thumbnailDataUrl: placeholderThumb,
        sceneNote: 'Manual sighting logged locally.',
        coords,
        outcome,
        emptyVehicles: false,
      });
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Unable to save manual sighting.');
    } finally {
      setManualSaving(false);
    }
  };

  const zoomPresets = [1, 2, 3].filter((z) => z <= zoomRange.max);
  if (zoomRange.max > 3 && !zoomPresets.includes(Math.floor(zoomRange.max))) {
    zoomPresets.push(Math.floor(zoomRange.max));
  }

  return (
    <div className="relative h-full w-full bg-[#0B0E14] flex flex-col overflow-hidden">
      {/* Hidden file input for photo fallback / gallery upload */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileUpload}
        className="hidden"
      />

      {/* Camera Viewport Area */}
      <div
        onClick={() => {
          if (cameraState === 'timed_out') {
            void startCamera();
          } else if (cameraState === 'ready') {
            touchActivity();
          }
        }}
        onTouchStart={handleViewportTouchStart}
        onTouchMove={handleViewportTouchMove}
        onTouchEnd={handleViewportTouchEnd}
        className="relative flex-1 w-full bg-black overflow-hidden flex items-center justify-center touch-none"
      >
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          style={
            !hardwareZoomSupported && zoom > 1
              ? { transform: `scale(${zoom})`, transformOrigin: 'center center' }
              : undefined
          }
          className={`h-full w-full object-cover transition-transform duration-100 ${
            cameraState === 'ready' && !frozenFrameUrl ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Frozen Single-Frame Preview while uploading to Gemini */}
        {frozenFrameUrl && (
          <img
            src={frozenFrameUrl}
            alt="Captured freeze-frame being uploaded"
            className="absolute inset-0 z-10 h-full w-full object-cover"
          />
        )}

        {/* Front Screen-Light Fill Fallback (when hardware torch is unavailable and light is ON) */}
        {cameraState === 'ready' && lightOn && !torchSupported && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 border-[14px] border-amber-50/95 bg-white/15 shadow-[inset_0_0_90px_rgba(255,250,235,0.65)]"
          />
        )}

        {/* Subtle Tactical Reticle Corners when camera active */}
        {cameraState === 'ready' && !frozenFrameUrl && (
          <div className="pointer-events-none absolute inset-6 sm:inset-12">
            <div className="absolute top-0 left-0 w-7 h-7 border-t-2 border-l-2 border-amber-400/70 rounded-tl-md" />
            <div className="absolute top-0 right-0 w-7 h-7 border-t-2 border-r-2 border-amber-400/70 rounded-tr-md" />
            <div className="absolute bottom-0 left-0 w-7 h-7 border-b-2 border-l-2 border-amber-400/70 rounded-bl-md" />
            <div className="absolute bottom-0 right-0 w-7 h-7 border-b-2 border-r-2 border-amber-400/70 rounded-br-md" />
          </div>
        )}

        {/* Timed-out Tap-to-Reactivate Overlay */}
        {cameraState === 'timed_out' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void startCamera();
            }}
            className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-[#0B0E14]/95 hover:bg-[#0F141D] transition cursor-pointer"
          >
            <div className="w-16 h-16 rounded-2xl bg-amber-500/15 border border-amber-500/35 flex items-center justify-center mb-4">
              <Moon className="w-7 h-7 text-amber-400" />
            </div>
            <h2 className="text-lg font-semibold text-slate-100">
              Camera Paused
            </h2>
            <p className="mt-1.5 max-w-xs text-sm text-slate-400 leading-relaxed">
              Camera timed out to save battery. Tap anywhere on the screen to
              reactivate.
            </p>
            <span className="mt-5 px-4 py-2 rounded-xl bg-amber-500 text-slate-950 text-xs font-semibold">
              Tap to Reactivate
            </span>
          </button>
        )}

        {/* Camera Fallback / Error View */}
        {cameraState === 'error' && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute inset-0 z-10 flex flex-col items-center justify-center p-6 text-center bg-[#0B0E14]"
          >
            <div className="w-14 h-14 rounded-2xl bg-slate-800/80 border border-white/10 flex items-center justify-center mb-4">
              <Camera className="w-7 h-7 text-slate-300" />
            </div>
            <h2 className="text-lg font-semibold text-slate-100">
              Rear Camera Unavailable
            </h2>
            <p className="mt-2 max-w-sm text-sm text-slate-400 leading-relaxed">
              {cameraError ||
                'Grant camera permission or upload a vehicle photo directly from your device.'}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="min-h-[48px] px-5 py-3 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm flex items-center gap-2 hover:bg-amber-400 transition"
              >
                <ImagePlus className="w-4 h-4" />
                <span>Upload Photo</span>
              </button>
              <button
                type="button"
                onClick={() => void startCamera()}
                className="min-h-[48px] px-5 py-3 rounded-xl bg-slate-800 border border-white/10 text-slate-100 font-medium text-sm flex items-center gap-2 hover:bg-slate-700 transition"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Retry Camera</span>
              </button>
            </div>
          </div>
        )}

        {cameraState === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0B0E14] text-slate-300 gap-3">
            <Loader2 className="w-7 h-7 animate-spin text-amber-400" />
            <span className="text-sm font-medium">Starting rear camera...</span>
          </div>
        )}

        {/* Top HUD Scrim: GPS, Flashlight & Manual Log */}
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute top-0 left-0 right-0 z-20 bg-gradient-to-b from-black/80 via-black/40 to-transparent p-3 sm:p-4 flex items-center justify-between gap-2"
        >
          <button
            type="button"
            onClick={() => {
              touchActivity();
              void refreshGps();
            }}
            className="min-h-[44px] px-3 py-2 rounded-xl bg-black/55 backdrop-blur-md border border-white/15 flex items-center gap-2 text-left hover:bg-black/75 transition min-w-0"
          >
            {geoLoading ? (
              <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" />
            ) : geo ? (
              <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
            )}
            <div className="text-xs leading-tight truncate">
              <div className="font-medium text-slate-100 tabular-nums truncate">
                {geo
                  ? `${geo.lat.toFixed(4)}, ${geo.lng.toFixed(4)}`
                  : geoLoading
                    ? 'Acquiring GPS...'
                    : 'GPS needed'}
              </div>
              <div className="text-[11px] text-slate-300 tabular-nums truncate">
                {geo
                  ? `Accuracy ±${Math.round(geo.accuracy)}m`
                  : geoError || 'Tap to refresh'}
              </div>
            </div>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void toggleLight()}
              disabled={cameraState !== 'ready'}
              aria-pressed={lightOn}
              aria-label={
                torchSupported
                  ? lightOn
                    ? 'Turn flashlight off'
                    : 'Turn flashlight on'
                  : lightOn
                    ? 'Turn screen light off'
                    : 'Turn screen light on'
              }
              className={`min-h-[44px] px-3 py-2 rounded-xl backdrop-blur-md border text-xs font-medium flex items-center gap-1.5 transition whitespace-nowrap disabled:opacity-40 ${
                lightOn
                  ? 'bg-amber-500 text-slate-950 border-amber-400 font-semibold'
                  : 'bg-black/55 text-slate-100 border-white/15 hover:bg-black/75'
              }`}
            >
              {lightOn ? (
                <Flashlight className="w-4 h-4 shrink-0" />
              ) : (
                <FlashlightOff className="w-4 h-4 text-amber-400 shrink-0" />
              )}
              <span>
                {torchSupported
                  ? lightOn
                    ? 'Flash On'
                    : 'Flash'
                  : lightOn
                    ? 'Light On'
                    : 'Light'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                touchActivity();
                setShowManualSheet(true);
              }}
              className="min-h-[44px] px-3 py-2 rounded-xl bg-black/55 backdrop-blur-md border border-white/15 text-xs font-medium text-slate-100 flex items-center gap-1.5 hover:bg-black/75 transition whitespace-nowrap"
            >
              <PenLine className="w-4 h-4 text-amber-400 shrink-0" />
              <span className="hidden xs:inline sm:inline">Manual</span>
            </button>
          </div>
        </div>

        {/* Bottom Zoom Bar Overlay (inside Viewport Thumb Zone) */}
        {cameraState === 'ready' && !frozenFrameUrl && !isProcessing && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute bottom-3 left-3 right-3 z-20 flex justify-center pointer-events-none"
          >
            <div className="pointer-events-auto w-full max-w-sm rounded-2xl bg-black/65 backdrop-blur-md border border-white/15 px-3 py-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => void applyZoom(zoom - 0.5)}
                disabled={zoom <= zoomRange.min}
                aria-label="Zoom out"
                className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-slate-200 hover:bg-white/10 disabled:opacity-35 transition"
              >
                <Minus className="w-4 h-4" />
              </button>

              <div className="flex items-center gap-1 shrink-0">
                {zoomPresets.map((preset) => {
                  const active = Math.abs(zoom - preset) < 0.25;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => void applyZoom(preset)}
                      className={`min-h-[36px] min-w-[38px] px-2 rounded-lg text-xs font-mono font-semibold tabular-nums transition ${
                        active
                          ? 'bg-amber-500 text-slate-950'
                          : 'text-slate-300 hover:bg-white/10'
                      }`}
                    >
                      {preset}x
                    </button>
                  );
                })}
              </div>

              <input
                type="range"
                min={zoomRange.min}
                max={zoomRange.max}
                step={0.1}
                value={zoom}
                onChange={(e) => void applyZoom(Number(e.target.value))}
                aria-label="Camera zoom level"
                className="flex-1 min-w-[60px] accent-amber-500 cursor-pointer"
              />

              <span className="font-mono text-xs text-amber-300 tabular-nums w-9 text-right shrink-0">
                {zoom.toFixed(1)}x
              </span>

              <button
                type="button"
                onClick={() => void applyZoom(zoom + 0.5)}
                disabled={zoom >= zoomRange.max}
                aria-label="Zoom in"
                className="min-h-[40px] min-w-[40px] rounded-xl flex items-center justify-center text-slate-200 hover:bg-white/10 disabled:opacity-35 transition"
              >
                <Plus className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Freeze-Frame Upload Status Scrim (keeps frozen photo clearly visible) */}
        {isProcessing && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/95 via-black/80 to-transparent px-4 pt-12 pb-5 flex flex-col items-center text-center">
            <div className="flex items-center gap-2.5">
              <Loader2 className="w-5 h-5 text-amber-400 animate-spin shrink-0" />
              <p className="text-sm font-semibold text-slate-100">
                {processStage || 'Uploading freeze-frame...'}
              </p>
            </div>
            <p className="mt-1 text-xs text-slate-300">
              Single frozen frame locked — extracting plates and vehicle details
            </p>
          </div>
        )}
      </div>

      {/* Scan Error Toast */}
      {scanError && (
        <div className="mx-4 mt-3 p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-200 text-xs flex items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{scanError}</span>
          </div>
          <button
            type="button"
            onClick={() => setScanError(null)}
            aria-label="Dismiss error"
            className="p-1 text-rose-300 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Bottom Shutter Dock (Thumb Zone) */}
      <div className="bg-[#0B0E14] border-t border-white/10 px-4 pt-2.5 pb-3 space-y-2.5">
        <div className="flex flex-col items-center">
          <button
            type="button"
            aria-disabled="true"
            onClick={() => setComingSoonNotice((prev) => !prev)}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-[#131822] border border-white/10 text-slate-300 text-xs font-medium flex items-center justify-center gap-2 hover:bg-[#1A212E] transition whitespace-nowrap"
          >
            <Radio className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <span>Continuous Live Analysis</span>
            <span className="text-amber-400/90 font-semibold">Coming Soon</span>
          </button>
          {comingSoonNotice && (
            <p className="mt-1.5 text-[11px] text-slate-400 text-center">
              Continuous live analysis is coming soon. Capture uploads one freeze-frame photo per tap.
            </p>
          )}
        </div>

        <div className="flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => {
              touchActivity();
              fileInputRef.current?.click();
            }}
            disabled={isProcessing}
            className="min-h-[48px] min-w-[84px] px-3 py-2 rounded-xl bg-[#131822] border border-white/10 text-slate-200 text-xs font-medium flex flex-col items-center justify-center gap-1 hover:bg-[#1A212E] disabled:opacity-50 transition"
          >
            <ImagePlus className="w-4 h-4 text-sky-400" />
            <span>Upload</span>
          </button>

          <button
            type="button"
            onClick={() => void handleCaptureClick()}
            disabled={
              (cameraState !== 'ready' && cameraState !== 'timed_out') || isProcessing
            }
            aria-label={
              cameraState === 'timed_out'
                ? 'Reactivate camera'
                : 'Capture freeze-frame vehicle sighting'
            }
            className="group relative h-[72px] w-[72px] rounded-full border-4 border-amber-400/90 p-1 flex items-center justify-center disabled:opacity-40 active:scale-95 transition"
          >
            <span className="h-full w-full rounded-full bg-amber-500 group-hover:bg-amber-400 transition flex items-center justify-center text-slate-950 font-bold text-[11px] tracking-tight">
              {cameraState === 'timed_out' ? 'WAKE' : 'CAPTURE'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              touchActivity();
              void refreshGps();
            }}
            disabled={geoLoading}
            className="min-h-[48px] min-w-[84px] px-3 py-2 rounded-xl bg-[#131822] border border-white/10 text-slate-200 text-xs font-medium flex flex-col items-center justify-center gap-1 hover:bg-[#1A212E] disabled:opacity-50 transition"
          >
            <Crosshair className={`w-4 h-4 ${geo ? 'text-emerald-400' : 'text-amber-400'}`} />
            <span>{geoLoading ? 'Syncing' : 'GPS Lock'}</span>
          </button>
        </div>
      </div>

      {/* Capture Result Bottom Sheet */}
      {resultModal && (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4">
          <div className="w-full sm:max-w-lg max-h-[85vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-[#131822] border border-white/10 p-5 shadow-2xl">
            <div className="w-10 h-1 rounded-full bg-slate-700 mx-auto mb-3 sm:hidden" />

            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                {resultModal.emptyVehicles ? (
                  <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
                ) : (
                  <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" />
                )}
                <div>
                  <h3 className="text-base font-semibold text-slate-100">
                    {resultModal.emptyVehicles
                      ? 'No Vehicles Detected'
                      : `${resultModal.outcome?.savedSightings.length ?? 0} Vehicle Sighting(s) Logged`}
                  </h3>
                  <p className="text-xs text-slate-400 tabular-nums">
                    {resultModal.coords.lat.toFixed(5)}, {resultModal.coords.lng.toFixed(5)} · ±
                    {Math.round(resultModal.coords.accuracy)}m
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setResultModal(null)}
                aria-label="Close capture summary"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-100 hover:bg-white/5"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {resultModal.thumbnailDataUrl && (
              <div className="mt-3 rounded-xl overflow-hidden border border-white/10 bg-black aspect-video">
                <img
                  src={resultModal.thumbnailDataUrl}
                  alt="Captured frame thumbnail"
                  className="w-full h-full object-cover"
                />
              </div>
            )}

            <p className="mt-3 text-xs text-slate-300 leading-relaxed">
              {resultModal.sceneNote}
            </p>

            {resultModal.emptyVehicles ? (
              <div className="mt-5 flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setResultModal(null);
                    setShowManualSheet(true);
                  }}
                  className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 transition"
                >
                  Log Vehicle Manually
                </button>
                <button
                  type="button"
                  onClick={() => setResultModal(null)}
                  className="flex-1 min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-800 text-slate-100 font-medium text-sm hover:bg-slate-700 transition"
                >
                  Retake
                </button>
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {resultModal.outcome?.savedSightings.map((s) => {
                  const prof = resultModal.outcome?.affectedProfiles.find(
                    (p) => p.id === s.profileId
                  );
                  return (
                    <div
                      key={s.id}
                      className="rounded-xl bg-[#1A212E] border border-white/10 p-3.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-3 h-3 rounded-full shrink-0"
                            style={{ backgroundColor: prof?.colorHex || '#F59E0B' }}
                          />
                          <span className="font-mono font-semibold text-sm text-slate-100 truncate">
                            {s.plateText || 'No plate read'}
                          </span>
                        </div>
                        <span className="text-xs text-slate-400 shrink-0 tabular-nums">
                          {s.plateText
                            ? `Plate ${Math.round(s.plateConfidence * 100)}%`
                            : 'Low confidence'}
                        </span>
                      </div>

                      <div className="text-xs text-slate-300">
                        {s.color} {s.type}
                        {s.makeModel ? ` · ${s.makeModel}` : ''}
                        {s.distinguishingFeatures.length > 0
                          ? ` · ${s.distinguishingFeatures.join(', ')}`
                          : ''}
                      </div>

                      <div className="text-[11px] text-slate-400">
                        {s.matchReason}
                      </div>

                      {prof?.isFlagged && (
                        <div className="mt-2 rounded-lg bg-amber-500/10 border border-amber-500/30 p-2.5 text-xs space-y-1">
                          <div className="font-semibold text-amber-300">
                            Repeat Pattern Flagged ·{' '}
                            {prof.assessment?.confidenceLevel || 'Reviewing'}
                          </div>
                          {prof.assessment?.summary && (
                            <p className="text-slate-200 leading-relaxed">
                              {prof.assessment.summary}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="pt-1 flex items-center gap-3 text-xs">
                        <button
                          type="button"
                          onClick={() => {
                            const pid = s.profileId;
                            setResultModal(null);
                            onNavigateToProfile(pid);
                          }}
                          className="text-amber-400 font-medium hover:underline min-h-[36px]"
                        >
                          Open in Log
                        </button>
                        <span className="text-slate-600" aria-hidden="true">
                          ·
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const pid = s.profileId;
                            setResultModal(null);
                            onNavigateToMap(pid);
                          }}
                          className="text-sky-400 font-medium hover:underline min-h-[36px]"
                        >
                          View on Map
                        </button>
                      </div>
                    </div>
                  );
                })}

                {resultModal.outcome?.assessmentError && (
                  <p className="text-xs text-amber-300">
                    Note: Repeat assessment could not run ({resultModal.outcome.assessmentError}).
                  </p>
                )}

                <button
                  type="button"
                  onClick={() => setResultModal(null)}
                  className="w-full min-h-[48px] rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 transition"
                >
                  Done
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Manual Log Bottom Sheet */}
      {showManualSheet && (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4">
          <form
            onSubmit={handleSaveManual}
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-[#131822] border border-white/10 p-5 shadow-2xl space-y-4"
          >
            <div className="w-10 h-1 rounded-full bg-slate-700 mx-auto sm:hidden" />
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">
                Log Vehicle Manually
              </h3>
              <button
                type="button"
                onClick={() => setShowManualSheet(false)}
                aria-label="Close manual entry"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs text-slate-300">
                Plate (optional)
                <input
                  type="text"
                  value={manualPlate}
                  onChange={(e) => setManualPlate(e.target.value)}
                  placeholder="ABC1234"
                  className="mt-1 w-full min-h-[44px] rounded-xl bg-[#0B0E14] border border-white/15 px-3 text-sm font-mono uppercase text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                />
              </label>

              <label className="block text-xs text-slate-300">
                Color
                <input
                  type="text"
                  required
                  value={manualColor}
                  onChange={(e) => setManualColor(e.target.value)}
                  placeholder="Silver"
                  className="mt-1 w-full min-h-[44px] rounded-xl bg-[#0B0E14] border border-white/15 px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs text-slate-300">
                Type
                <select
                  value={manualType}
                  onChange={(e) => setManualType(e.target.value as VehicleType)}
                  className="mt-1 w-full min-h-[44px] rounded-xl bg-[#0B0E14] border border-white/15 px-3 text-sm text-slate-100 focus:outline-none focus:border-amber-400"
                >
                  {VEHICLE_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs text-slate-300">
                Make / Model
                <input
                  type="text"
                  value={manualMakeModel}
                  onChange={(e) => setManualMakeModel(e.target.value)}
                  placeholder="Honda Civic"
                  className="mt-1 w-full min-h-[44px] rounded-xl bg-[#0B0E14] border border-white/15 px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                />
              </label>
            </div>

            <label className="block text-xs text-slate-300">
              Distinguishing features (comma-separated)
              <input
                type="text"
                value={manualFeatures}
                onChange={(e) => setManualFeatures(e.target.value)}
                placeholder="roof rack, dent on left fender"
                className="mt-1 w-full min-h-[44px] rounded-xl bg-[#0B0E14] border border-white/15 px-3 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
              />
            </label>

            <button
              type="submit"
              disabled={manualSaving}
              className="w-full min-h-[48px] rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 disabled:opacity-50 transition"
            >
              {manualSaving ? 'Saving...' : 'Save Sighting'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
