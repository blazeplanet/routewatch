export type VehicleType = 'sedan' | 'SUV' | 'truck' | 'van' | 'motorcycle' | 'other';

export type MatchConfidence = 'high' | 'medium' | 'low';

export type AssessmentConfidenceLevel =
  | 'Likely coincidence'
  | 'Worth noting'
  | 'Strong repeat pattern';

export interface DetectedVehicle {
  plate_text: string | null;
  plate_confidence: number;
  color: string;
  type: VehicleType;
  make_model: string | null;
  distinguishing_features: string[];
}

export interface AnalyzeFrameResponse {
  vehicles: DetectedVehicle[];
  scene_note: string;
}

export interface Sighting {
  id: string;
  timestamp: number;
  lat: number;
  lng: number;
  accuracy: number;
  thumbnailDataUrl: string;
  plateText: string | null;
  plateConfidence: number;
  color: string;
  type: VehicleType;
  makeModel: string | null;
  distinguishingFeatures: string[];
  profileId: string;
  matchConfidence: MatchConfidence;
  matchReason: string;
  notes?: string;
}

export interface RepeatAssessment {
  confidenceLevel: AssessmentConfidenceLevel;
  summary: string;
  updatedAt: number;
  sightingCountAtAssessment: number;
}

export type TriagePriorityTier =
  | 'high_attention'
  | 'moderate_review'
  | 'routine_coincidence';

export interface DecisionTriage {
  priorityTier: TriagePriorityTier;
  priorityConfidence: number;
  patternScore: number; // 0..3 raw expected rubric index
  normalizedScore: number; // 0..1 normalized
  patternLabel: string;
  distinctCorridorProb: number;
  needsManualVerifyProb: number;
  updatedAt: number;
  sightingCountAtTriage: number;
}

export interface VehicleProfile {
  id: string;
  label: string;
  primaryPlate: string | null;
  plateVariants: string[];
  color: string;
  type: VehicleType;
  makeModel: string | null;
  distinguishingFeatures: string[];
  colorHex: string;
  matchConfidence: 'high' | 'low';
  isFlagged: boolean;
  flagReasons: string[];
  distinctPlacesCount: number;
  distinctDaysCount: number;
  assessment?: RepeatAssessment;
  decisionTriage?: DecisionTriage;
  embedding?: number[];
  embeddingUpdatedAt?: number;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export interface LocationBreadcrumb {
  id: string;
  timestamp: number;
  lat: number;
  lng: number;
  accuracy: number;
}

export interface AppSettings {
  privacyNoticeAccepted: boolean;
  storeUserLocationHistory: boolean;
  showUserHeatmap: boolean;
}

export type ActiveTab = 'capture' | 'map' | 'log' | 'settings';
