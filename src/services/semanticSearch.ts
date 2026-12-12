import { postJson } from './apiClient';
import type { Sighting, VehicleProfile } from '../types/tracker';

export interface EmbeddingResponseItem {
  id: string;
  values: number[];
}

export function buildProfileSemanticText(
  profile: VehicleProfile,
  profileSightings: Sighting[]
): string {
  const parts = [
    `Vehicle: ${profile.color} ${profile.type}`,
    profile.makeModel ? `Make/Model: ${profile.makeModel}` : '',
    profile.primaryPlate ? `Plate: ${profile.primaryPlate}` : 'No readable plate',
    profile.plateVariants.length > 1
      ? `Plate variants: ${profile.plateVariants.join(', ')}`
      : '',
    profile.distinguishingFeatures.length > 0
      ? `Features: ${profile.distinguishingFeatures.join(', ')}`
      : '',
    profile.notes ? `Notes: ${profile.notes}` : '',
    profile.assessment?.summary ? `Summary: ${profile.assessment.summary}` : '',
    `Sightings: ${profileSightings.length} across ${profile.distinctPlacesCount} places and ${profile.distinctDaysCount} days`,
  ];
  return parts.filter(Boolean).join('. ');
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export async function requestEmbeddings(
  items: Array<{
    id: string;
    text?: string;
    imageBase64?: string;
    mimeType?: string;
  }>
): Promise<EmbeddingResponseItem[]> {
  const data = await postJson<{ embeddings?: EmbeddingResponseItem[] }>(
    '/api/embed',
    { items },
    'Embedding request failed'
  );
  return data.embeddings ?? [];
}

export interface SemanticMatchRank {
  profileId: string;
  similarity: number; // 0..1
}

export function rankProfilesByEmbedding(
  queryEmbedding: number[],
  profiles: VehicleProfile[],
  excludeProfileId?: string
): SemanticMatchRank[] {
  const scored: SemanticMatchRank[] = [];
  for (const p of profiles) {
    if (excludeProfileId && p.id === excludeProfileId) continue;
    if (!p.embedding || p.embedding.length === 0) continue;
    const sim = cosineSimilarity(queryEmbedding, p.embedding);
    scored.push({ profileId: p.id, similarity: sim });
  }
  return scored.sort((a, b) => b.similarity - a.similarity);
}
