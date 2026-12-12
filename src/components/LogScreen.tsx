import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  ChevronRight,
  GitMerge,
  Loader2,
  MapPin,
  RefreshCw,
  Scale,
  Scissors,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { SemanticMatchRank } from '../services/semanticSearch';
import type {
  Sighting,
  TriagePriorityTier,
  VehicleProfile,
} from '../types/tracker';

interface LogScreenProps {
  profiles: VehicleProfile[];
  sightings: Sighting[];
  selectedProfileId: string | null;
  onSelectProfile: (profileId: string | null) => void;
  onShowOnMap: (profileId: string) => void;
  onMergeProfiles: (sourceId: string, targetId: string) => Promise<void>;
  onSplitSighting: (sightingId: string) => Promise<string | undefined>;
  onDeleteSighting: (sightingId: string) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<void>;
  onUpdateProfileDetails: (
    profileId: string,
    label: string,
    notes: string
  ) => Promise<void>;
  onRefreshAssessment: (profileId: string) => Promise<void>;
  onSemanticSearch: (query: string) => Promise<SemanticMatchRank[]>;
  onFindSimilarProfiles: (profileId: string) => Promise<SemanticMatchRank[]>;
  onScoreProfiles: (profileIds?: string[]) => Promise<void>;
}

type LogFilter = 'all' | 'flagged' | 'sightings';
type SortMode = 'recent' | 'score' | 'sightings';

function formatTierLabel(tier: TriagePriorityTier): string {
  if (tier === 'high_attention') return 'High Attention';
  if (tier === 'moderate_review') return 'Moderate Review';
  return 'Routine';
}

function tierTextClass(tier: TriagePriorityTier): string {
  if (tier === 'high_attention') return 'text-amber-300';
  if (tier === 'moderate_review') return 'text-sky-300';
  return 'text-slate-400';
}

export const LogScreen: React.FC<LogScreenProps> = ({
  profiles,
  sightings,
  selectedProfileId,
  onSelectProfile,
  onShowOnMap,
  onMergeProfiles,
  onSplitSighting,
  onDeleteSighting,
  onDeleteProfile,
  onUpdateProfileDetails,
  onRefreshAssessment,
  onSemanticSearch,
  onFindSimilarProfiles,
  onScoreProfiles,
}) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<LogFilter>('all');
  const [sortMode, setSortMode] = useState<SortMode>('recent');

  const [mergeTargetFor, setMergeTargetFor] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);

  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editNotes, setEditNotes] = useState('');

  const [assessingId, setAssessingId] = useState<string | null>(null);
  const [assessmentError, setAssessmentError] = useState<string | null>(null);

  // Smart search (gemini-embedding-2)
  const [semanticLoading, setSemanticLoading] = useState(false);
  const [semanticRanks, setSemanticRanks] = useState<SemanticMatchRank[] | null>(null);
  const [semanticError, setSemanticError] = useState<string | null>(null);

  // Visually similar candidates for detail panel (gemini-embedding-2)
  const [similarLoading, setSimilarLoading] = useState(false);
  const [similarRanks, setSimilarRanks] = useState<{
    forProfileId: string;
    ranks: SemanticMatchRank[];
  } | null>(null);

  // Decision scoring (gemini-decision-1)
  const [scoringLoading, setScoringLoading] = useState(false);
  const [scoringError, setScoringError] = useState<string | null>(null);

  const sightingsByProfile = useMemo(() => {
    const grouped: Record<string, Sighting[]> = {};
    for (const s of sightings) {
      if (!grouped[s.profileId]) grouped[s.profileId] = [];
      grouped[s.profileId].push(s);
    }
    return grouped;
  }, [sightings]);

  const profileById = useMemo(() => {
    const dict: Record<string, VehicleProfile> = {};
    for (const p of profiles) {
      dict[p.id] = p;
    }
    return dict;
  }, [profiles]);

  const semanticScoreMap = useMemo(() => {
    if (!semanticRanks) return null;
    const map: Record<string, number> = {};
    for (const r of semanticRanks) {
      map[r.profileId] = r.similarity;
    }
    return map;
  }, [semanticRanks]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredProfiles = useMemo(() => {
    const base = profiles.filter((p) => {
      if (filter === 'flagged' && !p.isFlagged) return false;
      if (semanticScoreMap) {
        return (semanticScoreMap[p.id] ?? 0) >= 0.25;
      }
      if (!normalizedQuery) return true;
      const haystack = [
        p.label,
        p.primaryPlate ?? '',
        ...p.plateVariants,
        p.color,
        p.type,
        p.makeModel ?? '',
        ...p.distinguishingFeatures,
        p.notes ?? '',
        p.assessment?.summary ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });

    const copy = [...base];
    if (semanticScoreMap) {
      copy.sort(
        (a, b) => (semanticScoreMap[b.id] ?? 0) - (semanticScoreMap[a.id] ?? 0)
      );
      return copy;
    }

    if (sortMode === 'score') {
      copy.sort((a, b) => {
        const scoreA = a.decisionTriage?.patternScore ?? -1;
        const scoreB = b.decisionTriage?.patternScore ?? -1;
        if (scoreB !== scoreA) return scoreB - scoreA;
        return b.updatedAt - a.updatedAt;
      });
    } else if (sortMode === 'sightings') {
      copy.sort((a, b) => {
        const countA = sightingsByProfile[a.id]?.length ?? 0;
        const countB = sightingsByProfile[b.id]?.length ?? 0;
        if (countB !== countA) return countB - countA;
        return b.updatedAt - a.updatedAt;
      });
    } else {
      copy.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    return copy;
  }, [
    profiles,
    filter,
    normalizedQuery,
    semanticScoreMap,
    sortMode,
    sightingsByProfile,
  ]);

  const filteredSightings = useMemo(() => {
    return sightings.filter((s) => {
      if (!normalizedQuery) return true;
      const prof = profileById[s.profileId];
      const haystack = [
        s.plateText ?? '',
        s.color,
        s.type,
        s.makeModel ?? '',
        ...s.distinguishingFeatures,
        s.matchReason,
        prof?.label ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }, [sightings, normalizedQuery, profileById]);

  const selectedProfile = selectedProfileId ? profileById[selectedProfileId] : null;
  const selectedSightings = selectedProfile
    ? sightingsByProfile[selectedProfile.id] ?? []
    : [];

  const handleRunSmartSearch = async () => {
    const clean = query.trim();
    if (!clean) {
      setSemanticRanks(null);
      setSemanticError(null);
      return;
    }
    setSemanticLoading(true);
    setSemanticError(null);
    try {
      const ranks = await onSemanticSearch(clean);
      setSemanticRanks(ranks);
      if (filter === 'sightings') setFilter('all');
    } catch (err) {
      setSemanticError(
        err instanceof Error ? err.message : 'Smart search request failed.'
      );
    } finally {
      setSemanticLoading(false);
    }
  };

  const handleFindSimilar = async (profileId: string) => {
    setSimilarLoading(true);
    setSemanticError(null);
    try {
      const ranks = await onFindSimilarProfiles(profileId);
      setSimilarRanks({
        forProfileId: profileId,
        ranks: ranks.filter((r) => r.similarity >= 0.35).slice(0, 4),
      });
    } catch (err) {
      setSemanticError(
        err instanceof Error ? err.message : 'Similarity check failed.'
      );
    } finally {
      setSimilarLoading(false);
    }
  };

  const handleScoreAll = async () => {
    setScoringLoading(true);
    setScoringError(null);
    try {
      await onScoreProfiles();
      setSortMode('score');
    } catch (err) {
      setScoringError(
        err instanceof Error ? err.message : 'Unable to score profiles right now.'
      );
    } finally {
      setScoringLoading(false);
    }
  };

  const handleScoreSingle = async (profileId: string) => {
    setScoringLoading(true);
    setScoringError(null);
    try {
      await onScoreProfiles([profileId]);
    } catch (err) {
      setScoringError(
        err instanceof Error ? err.message : 'Unable to score profile.'
      );
    } finally {
      setScoringLoading(false);
    }
  };

  const handleTriggerAssessment = async (profileId: string) => {
    setAssessingId(profileId);
    setAssessmentError(null);
    try {
      await onRefreshAssessment(profileId);
    } catch (err) {
      setAssessmentError(
        err instanceof Error ? err.message : 'Unable to generate assessment.'
      );
    } finally {
      setAssessingId(null);
    }
  };

  const renderProfileDetail = (profile: VehicleProfile, list: Sighting[]) => {
    const isEditing = editingProfileId === profile.id;
    const activeSimilar =
      similarRanks && similarRanks.forProfileId === profile.id
        ? similarRanks.ranks
        : null;

    return (
      <div className="space-y-5">
        {/* Profile Summary Header */}
        <div className="rounded-2xl bg-[#131822] border border-white/10 p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className="w-3.5 h-3.5 rounded-full shrink-0"
                style={{ backgroundColor: profile.colorHex }}
              />
              <div className="min-w-0">
                <h2 className="font-mono text-lg font-bold text-slate-100 truncate">
                  {profile.label}
                </h2>
                <div className="text-xs text-slate-400 flex flex-wrap items-center gap-1.5 mt-0.5">
                  <span>
                    {profile.color} {profile.type}
                  </span>
                  {profile.makeModel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{profile.makeModel}</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{list.length} sightings</span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    {profile.distinctPlacesCount} places
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums">{profile.distinctDaysCount} days</span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onSelectProfile(null)}
              aria-label="Close vehicle details"
              className="lg:hidden min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-100"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {profile.matchConfidence === 'low' && (
            <div className="text-xs text-amber-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>
                Low confidence match — no plate read; grouped by visual attributes only
              </span>
            </div>
          )}

          {profile.plateVariants.length > 0 && (
            <div className="text-xs text-slate-300">
              <span className="text-slate-400">Plate reads: </span>
              <span className="font-mono">{profile.plateVariants.join(', ')}</span>
            </div>
          )}

          {profile.distinguishingFeatures.length > 0 && (
            <div className="text-xs text-slate-300">
              <span className="text-slate-400">Traits: </span>
              {profile.distinguishingFeatures.join(' · ')}
            </div>
          )}

          {profile.notes && !isEditing && (
            <p className="text-xs text-slate-300 bg-[#0B0E14] rounded-xl p-3 border border-white/5">
              {profile.notes}
            </p>
          )}

          {isEditing && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await onUpdateProfileDetails(profile.id, editLabel, editNotes);
                setEditingProfileId(null);
              }}
              className="space-y-2.5 pt-2 border-t border-white/10"
            >
              <input
                type="text"
                value={editLabel}
                onChange={(e) => setEditLabel(e.target.value)}
                placeholder="Profile label"
                className="w-full min-h-[44px] rounded-xl bg-[#0B0E14] border border-white/15 px-3 text-sm text-slate-100 focus:outline-none focus:border-amber-400"
              />
              <textarea
                rows={2}
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
                placeholder="Personal notes (location context, direction of travel, etc.)"
                className="w-full rounded-xl bg-[#0B0E14] border border-white/15 p-3 text-sm text-slate-100 focus:outline-none focus:border-amber-400"
              />
              <div className="flex gap-2">
                <button
                  type="submit"
                  className="min-h-[40px] px-4 rounded-xl bg-amber-500 text-slate-950 text-xs font-semibold hover:bg-amber-400 transition"
                >
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setEditingProfileId(null)}
                  className="min-h-[40px] px-4 rounded-xl bg-slate-800 text-slate-200 text-xs font-medium hover:bg-slate-700 transition"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {/* Profile Action Row */}
          <div className="pt-2 border-t border-white/10 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onShowOnMap(profile.id)}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-sky-500/15 border border-sky-500/30 text-sky-300 text-xs font-medium flex items-center gap-1.5 hover:bg-sky-500/25 transition"
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>Map</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setEditingProfileId(profile.id);
                setEditLabel(profile.label);
                setEditNotes(profile.notes ?? '');
              }}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-slate-200 text-xs font-medium hover:bg-white/10 transition"
            >
              Edit Label
            </button>

            {profiles.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => setMergeTargetFor(profile.id)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-slate-200 text-xs font-medium flex items-center gap-1.5 hover:bg-white/10 transition"
                >
                  <GitMerge className="w-3.5 h-3.5" />
                  <span>Merge</span>
                </button>

                <button
                  type="button"
                  disabled={similarLoading}
                  onClick={() => void handleFindSimilar(profile.id)}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-slate-200 text-xs font-medium flex items-center gap-1.5 hover:bg-white/10 disabled:opacity-50 transition"
                >
                  {similarLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                  )}
                  <span>Find Similar</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={async () => {
                await onDeleteProfile(profile.id);
                onSelectProfile(null);
              }}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs font-medium flex items-center gap-1.5 hover:bg-rose-500/20 transition ml-auto"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete Profile</span>
            </button>
          </div>

          {activeSimilar && (
            <div className="pt-3 border-t border-white/10 space-y-2">
              <div className="flex items-center justify-between text-xs text-slate-300">
                <span className="font-medium">
                  Visually &amp; Semantically Similar Profiles
                </span>
                <button
                  type="button"
                  onClick={() => setSimilarRanks(null)}
                  className="text-slate-400 hover:text-slate-200"
                >
                  Hide
                </button>
              </div>
              {activeSimilar.length === 0 ? (
                <p className="text-xs text-slate-400">
                  No strong visual or attribute overlap found in other profiles.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {activeSimilar.map((rank) => {
                    const cand = profileById[rank.profileId];
                    if (!cand) return null;
                    return (
                      <div
                        key={cand.id}
                        className="rounded-xl bg-[#0B0E14] border border-white/10 p-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-xs font-semibold text-slate-100 truncate">
                            {cand.label}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate">
                            {cand.color} {cand.type} ·{' '}
                            <span className="text-sky-300 tabular-nums">
                              {Math.round(rank.similarity * 100)}% match
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await onMergeProfiles(profile.id, cand.id);
                            setSimilarRanks(null);
                            onSelectProfile(cand.id);
                          }}
                          className="min-h-[34px] px-2.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[11px] font-medium hover:bg-amber-500/25 transition shrink-0"
                        >
                          Merge
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Calibrated Decision Triage Score Card (gemini-decision-1) */}
        <div className="rounded-2xl bg-[#131822] border border-white/10 p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Scale className="w-4 h-4 text-sky-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Calibrated Continuity Score
              </h3>
            </div>
            <button
              type="button"
              disabled={scoringLoading}
              onClick={() => void handleScoreSingle(profile.id)}
              className="min-h-[36px] px-3 rounded-lg bg-white/10 text-xs font-medium text-slate-100 flex items-center gap-1.5 hover:bg-white/15 disabled:opacity-50 transition"
            >
              {scoringLoading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>{profile.decisionTriage ? 'Re-score' : 'Score'}</span>
            </button>
          </div>

          {profile.decisionTriage ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span
                  className={`font-semibold ${tierTextClass(
                    profile.decisionTriage.priorityTier
                  )}`}
                >
                  {formatTierLabel(profile.decisionTriage.priorityTier)} (
                  {Math.round(profile.decisionTriage.priorityConfidence * 100)}%
                  confidence)
                </span>
                <span className="font-mono text-slate-200 tabular-nums">
                  {profile.decisionTriage.patternScore.toFixed(2)} / 3.00
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#0B0E14] overflow-hidden border border-white/5">
                <div
                  className="h-full bg-sky-400 rounded-full transition-all"
                  style={{
                    width: `${Math.round(
                      Math.min(1, Math.max(0.04, profile.decisionTriage.normalizedScore)) *
                        100
                    )}%`,
                  }}
                />
              </div>
              <p className="text-xs text-slate-300">
                {profile.decisionTriage.patternLabel}
              </p>
              <div className="grid grid-cols-2 gap-2 text-[11px] text-slate-400 pt-1">
                <div className="rounded-lg bg-[#0B0E14] px-2.5 py-1.5 border border-white/5 tabular-nums">
                  Multi-spot corridor:{' '}
                  <span className="text-slate-200 font-medium">
                    {Math.round(profile.decisionTriage.distinctCorridorProb * 100)}%
                  </span>
                </div>
                <div className="rounded-lg bg-[#0B0E14] px-2.5 py-1.5 border border-white/5 tabular-nums">
                  Manual verify needed:{' '}
                  <span className="text-slate-200 font-medium">
                    {Math.round(profile.decisionTriage.needsManualVerifyProb * 100)}%
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <p className="text-xs text-slate-400">
              Run Score to evaluate repeat-pattern strength, corridor separation, and plate certainty with calibrated rubric probabilities.
            </p>
          )}
        </div>

        {/* Repeat-Encounter Assessment Card */}
        <div
          className={`rounded-2xl border p-4 space-y-2.5 ${
            profile.isFlagged
              ? 'bg-amber-500/10 border-amber-500/35'
              : 'bg-[#131822] border-white/10'
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Sparkles
                className={`w-4 h-4 ${
                  profile.isFlagged ? 'text-amber-400' : 'text-slate-400'
                }`}
              />
              <h3 className="text-sm font-semibold text-slate-100">
                {profile.isFlagged
                  ? `Repeat Pattern · ${
                      profile.assessment?.confidenceLevel ?? 'Flagged'
                    }`
                  : 'Pattern Assessment'}
              </h3>
            </div>
            <button
              type="button"
              disabled={assessingId === profile.id}
              onClick={() => void handleTriggerAssessment(profile.id)}
              className="min-h-[36px] px-3 rounded-lg bg-white/10 text-xs font-medium text-slate-100 flex items-center gap-1.5 hover:bg-white/15 disabled:opacity-50 transition"
            >
              {assessingId === profile.id ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>{profile.assessment ? 'Refresh' : 'Assess'}</span>
            </button>
          </div>

          {profile.flagReasons.length > 0 && (
            <div className="text-xs text-amber-200">
              {profile.flagReasons.join(' · ')}
            </div>
          )}

          {profile.assessment ? (
            <p className="text-xs text-slate-200 leading-relaxed">
              {profile.assessment.summary}
            </p>
          ) : (
            <p className="text-xs text-slate-400 leading-relaxed">
              {profile.isFlagged
                ? 'Tap Refresh to generate a plain-language repeat assessment with base-rate context.'
                : 'Not flagged yet (flags trigger at 3+ distinct places ≥1 km or ≥30 min apart, or across multiple days).'}
            </p>
          )}

          {assessmentError && (
            <p className="text-xs text-rose-300">{assessmentError}</p>
          )}
        </div>

        {/* Sightings List */}
        <div className="space-y-2.5">
          <h3 className="text-xs font-medium text-slate-400">
            Logged Sightings ({list.length})
          </h3>

          {list.map((s) => (
            <div
              key={s.id}
              className="rounded-2xl bg-[#131822] border border-white/10 p-3 flex gap-3"
            >
              {s.thumbnailDataUrl ? (
                <img
                  src={s.thumbnailDataUrl}
                  alt="Vehicle sighting"
                  className="w-20 h-20 rounded-xl object-cover bg-black border border-white/10 shrink-0"
                />
              ) : (
                <div className="w-20 h-20 rounded-xl bg-[#0B0E14] border border-white/10 flex items-center justify-center text-[10px] text-slate-500 shrink-0 text-center px-1">
                  Manual Entry
                </div>
              )}

              <div className="flex-1 min-w-0 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-slate-100 truncate">
                    {s.plateText
                      ? `${s.plateText} (${Math.round(s.plateConfidence * 100)}%)`
                      : 'No plate read'}
                  </span>
                  <span className="text-[11px] text-slate-400 tabular-nums shrink-0">
                    {new Date(s.timestamp).toLocaleDateString()}
                  </span>
                </div>

                <div className="text-[11px] text-slate-400 tabular-nums">
                  {new Date(s.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}{' '}
                  · {s.lat.toFixed(4)}, {s.lng.toFixed(4)} (±{Math.round(s.accuracy)}m)
                </div>

                <div className="text-[11px] text-slate-300">{s.matchReason}</div>

                <div className="pt-1 flex items-center gap-3">
                  {list.length > 1 && (
                    <button
                      type="button"
                      onClick={async () => {
                        const newPid = await onSplitSighting(s.id);
                        if (newPid) onSelectProfile(newPid);
                      }}
                      className="min-h-[34px] text-[11px] font-medium text-sky-400 flex items-center gap-1 hover:underline"
                    >
                      <Scissors className="w-3 h-3" />
                      <span>Split to new profile</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void onDeleteSighting(s.id)}
                    className="min-h-[34px] text-[11px] font-medium text-rose-400 flex items-center gap-1 hover:underline ml-auto"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-[#0B0E14] p-4 sm:p-6">
      <div className="max-w-6xl mx-auto lg:grid lg:grid-cols-[400px_1fr] lg:gap-6">
        {/* Left / Main List Column */}
        <div
          className={`space-y-3.5 ${
            selectedProfile ? 'hidden lg:block' : 'block'
          }`}
        >
          {/* Search Input + Smart Search Trigger */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleRunSmartSearch();
            }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuery(val);
                  if (!val.trim() && semanticRanks) {
                    setSemanticRanks(null);
                  }
                }}
                placeholder="Search plate, color, traits, or describe..."
                className="w-full min-h-[48px] rounded-xl bg-[#131822] border border-white/10 pl-10 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
              />
            </div>

            <button
              type="submit"
              disabled={semanticLoading || !query.trim() || profiles.length === 0}
              title="Run Smart Search across photos and notes"
              className="min-h-[48px] px-3.5 rounded-xl bg-sky-500/15 border border-sky-500/35 text-sky-300 text-xs font-semibold flex items-center gap-1.5 hover:bg-sky-500/25 disabled:opacity-45 transition shrink-0"
            >
              {semanticLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <span>Smart</span>
            </button>
          </form>

          {semanticRanks && (
            <div className="flex items-center justify-between text-xs text-sky-300 px-1">
              <span>Ranked by semantic &amp; visual similarity</span>
              <button
                type="button"
                onClick={() => setSemanticRanks(null)}
                className="text-slate-400 hover:text-slate-200 underline"
              >
                Clear smart rank
              </button>
            </div>
          )}

          {semanticError && (
            <p className="text-xs text-rose-300 px-1">{semanticError}</p>
          )}

          {/* Interactive Segmented Filter Tabs */}
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[#131822] border border-white/10">
            <button
              type="button"
              onClick={() => setFilter('all')}
              className={`min-h-[40px] rounded-lg text-xs font-medium transition whitespace-nowrap ${
                filter === 'all'
                  ? 'bg-[#1A212E] text-slate-100 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Profiles ({profiles.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('flagged')}
              className={`min-h-[40px] rounded-lg text-xs font-medium transition whitespace-nowrap ${
                filter === 'flagged'
                  ? 'bg-amber-500/20 text-amber-300 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Flagged ({profiles.filter((p) => p.isFlagged).length})
            </button>
            <button
              type="button"
              onClick={() => setFilter('sightings')}
              className={`min-h-[40px] rounded-lg text-xs font-medium transition whitespace-nowrap ${
                filter === 'sightings'
                  ? 'bg-[#1A212E] text-slate-100 shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Sightings ({sightings.length})
            </button>
          </div>

          {/* Sort & Score Bar */}
          {filter !== 'sightings' && profiles.length > 0 && (
            <div className="flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 text-slate-400">
                <ArrowUpDown className="w-3.5 h-3.5 shrink-0" />
                <select
                  aria-label="Sort profiles"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                  className="bg-[#131822] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 focus:outline-none focus:border-amber-400"
                >
                  <option value="recent">Sort: Recent</option>
                  <option value="score">Sort: Continuity Score</option>
                  <option value="sightings">Sort: Sighting Count</option>
                </select>
              </div>

              <button
                type="button"
                disabled={scoringLoading}
                onClick={() => void handleScoreAll()}
                className="min-h-[36px] px-3 rounded-lg bg-[#131822] border border-white/10 text-slate-200 font-medium flex items-center gap-1.5 hover:border-sky-400/50 disabled:opacity-50 transition"
              >
                {scoringLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Scale className="w-3.5 h-3.5 text-sky-400" />
                )}
                <span>Score &amp; Sort</span>
              </button>
            </div>
          )}

          {scoringError && (
            <p className="text-xs text-rose-300 px-1">{scoringError}</p>
          )}

          {/* List Content */}
          {filter === 'sightings' ? (
            filteredSightings.length === 0 ? (
              <div className="rounded-2xl bg-[#131822] border border-white/10 p-6 text-center text-sm text-slate-400">
                No matching sightings logged yet.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredSightings.map((s) => {
                  const prof = profileById[s.profileId];
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onSelectProfile(s.profileId)}
                      className="w-full text-left rounded-2xl bg-[#131822] border border-white/10 p-3 flex items-center gap-3 hover:border-white/20 transition"
                    >
                      {s.thumbnailDataUrl ? (
                        <img
                          src={s.thumbnailDataUrl}
                          alt="Sighting"
                          className="w-14 h-14 rounded-xl object-cover bg-black shrink-0"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-xl bg-[#0B0E14] border border-white/10 shrink-0" />
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: prof?.colorHex || '#F59E0B' }}
                          />
                          <span className="font-mono text-sm font-semibold text-slate-100 truncate">
                            {prof?.label || s.plateText || 'Unknown'}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 truncate mt-0.5 tabular-nums">
                          {new Date(s.timestamp).toLocaleString()} · {s.color} {s.type}
                        </p>
                      </div>
                      <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                    </button>
                  );
                })}
              </div>
            )
          ) : filteredProfiles.length === 0 ? (
            <div className="rounded-2xl bg-[#131822] border border-white/10 p-6 text-center text-sm text-slate-400">
              {semanticScoreMap
                ? 'No profiles matched that semantic description.'
                : filter === 'flagged'
                  ? 'No flagged repeat vehicles yet.'
                  : 'No vehicle profiles logged yet. Use Capture to log your first sighting.'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {filteredProfiles.map((prof) => {
                const count = sightingsByProfile[prof.id]?.length ?? 0;
                const isSelected = selectedProfileId === prof.id;
                const sim = semanticScoreMap ? semanticScoreMap[prof.id] : undefined;
                return (
                  <button
                    key={prof.id}
                    type="button"
                    onClick={() => onSelectProfile(prof.id)}
                    className={`w-full text-left rounded-2xl border p-4 transition flex items-center justify-between gap-3 ${
                      isSelected
                        ? 'bg-[#1A212E] border-amber-500/50'
                        : 'bg-[#131822] border-white/10 hover:border-white/20'
                    }`}
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{ backgroundColor: prof.colorHex }}
                        />
                        <span className="font-mono text-sm font-semibold text-slate-100 truncate">
                          {prof.label}
                        </span>
                        {sim !== undefined && (
                          <span className="text-[11px] font-medium text-sky-300 tabular-nums shrink-0">
                            {Math.round(sim * 100)}%
                          </span>
                        )}
                      </div>

                      <div className="text-xs text-slate-400 flex flex-wrap items-center gap-1.5 tabular-nums">
                        <span>
                          {prof.color} {prof.type}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{count} sightings</span>
                        <span aria-hidden="true">·</span>
                        <span>{prof.distinctPlacesCount} places</span>
                        {prof.matchConfidence === 'low' && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-300">Low confidence</span>
                          </>
                        )}
                      </div>

                      {prof.decisionTriage && (
                        <div className="text-xs flex items-center gap-2 pt-0.5 tabular-nums">
                          <span
                            className={`font-medium ${tierTextClass(
                              prof.decisionTriage.priorityTier
                            )}`}
                          >
                            {formatTierLabel(prof.decisionTriage.priorityTier)}
                          </span>
                          <span className="text-slate-500" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-slate-300 font-mono">
                            Score {prof.decisionTriage.patternScore.toFixed(1)}/3
                          </span>
                        </div>
                      )}

                      {prof.isFlagged && (
                        <div className="text-xs font-medium text-amber-300 pt-0.5">
                          Flagged ·{' '}
                          {prof.assessment?.confidenceLevel || 'Repeat pattern'}
                        </div>
                      )}
                    </div>

                    <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right / Detail Column */}
        <div className={selectedProfile ? 'block' : 'hidden lg:block'}>
          {selectedProfile ? (
            renderProfileDetail(selectedProfile, selectedSightings)
          ) : (
            <div className="rounded-2xl bg-[#131822] border border-white/10 p-8 text-center text-sm text-slate-400">
              Select a vehicle profile from the list to inspect sightings, find
              similar matches, score continuity, merge or split entries, and view
              repeat-encounter analysis.
            </div>
          )}
        </div>
      </div>

      {/* Merge Profile Modal */}
      {mergeTargetFor && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/75 backdrop-blur-sm p-0 sm:p-4">
          <div className="w-full sm:max-w-md max-h-[80vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl bg-[#131822] border border-white/10 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-100">
                Merge Into Another Profile
              </h3>
              <button
                type="button"
                onClick={() => setMergeTargetFor(null)}
                aria-label="Close merge dialog"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-400">
              All sightings from{' '}
              <strong className="text-slate-100 font-mono">
                {profileById[mergeTargetFor]?.label}
              </strong>{' '}
              will be moved into the profile you pick below.
            </p>
            <div className="space-y-2">
              {profiles
                .filter((p) => p.id !== mergeTargetFor)
                .map((candidate) => (
                  <button
                    key={candidate.id}
                    type="button"
                    disabled={merging}
                    onClick={async () => {
                      setMerging(true);
                      await onMergeProfiles(mergeTargetFor, candidate.id);
                      setMerging(false);
                      setMergeTargetFor(null);
                      onSelectProfile(candidate.id);
                    }}
                    className="w-full text-left rounded-xl bg-[#0B0E14] border border-white/10 p-3 flex items-center justify-between gap-3 hover:border-amber-400/50 transition disabled:opacity-50"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: candidate.colorHex }}
                        />
                        <span className="font-mono text-sm font-semibold text-slate-100 truncate">
                          {candidate.label}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 mt-0.5">
                        {candidate.color} {candidate.type} ·{' '}
                        {sightingsByProfile[candidate.id]?.length ?? 0} sightings
                      </p>
                    </div>
                    <GitMerge className="w-4 h-4 text-amber-400 shrink-0" />
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
