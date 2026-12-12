import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const PRIMARY_VISION_MODEL = 'gemini-4-hydrogen';
const FALLBACK_VISION_MODEL = 'gemini-3.5-flash-lite';
const VISION_MODEL_CHAIN = [PRIMARY_VISION_MODEL, FALLBACK_VISION_MODEL] as const;

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getDecisionsClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function parseGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'API access denied (403). Please verify your Gemini API key in Settings > Secrets.',
    };
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('GEMINI_API_KEY is not configured')) {
    return {
      status: 400,
      message: 'Gemini API key is missing or invalid (400). Please check Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Gemini API rate limit reached (429). Please wait a few seconds and try again.',
    };
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404')) {
    return {
      status: 404,
      message: 'Requested Gemini model or endpoint was not found (404).',
    };
  }
  if (raw.includes('UNAVAILABLE') || raw.includes('503') || raw.includes('DEADLINE_EXCEEDED')) {
    return {
      status: 503,
      message: 'Gemini service is temporarily busy (503). Please retry in a moment.',
    };
  }
  if (raw.includes('400') || raw.includes('INVALID_ARGUMENT') || raw.includes('safety') || raw.includes('prohibited')) {
    return {
      status: 400,
      message: raw,
    };
  }
  return {
    status: 500,
    message: raw || 'Failed to communicate with Gemini API.',
  };
}

function isTransientGeminiError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw.includes('UNAVAILABLE') ||
    raw.includes('503') ||
    raw.includes('502') ||
    raw.includes('504') ||
    raw.includes('DEADLINE_EXCEEDED') ||
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.includes('429') ||
    raw.includes('high demand') ||
    raw.includes('fetch failed')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateWithVisionFallback(
  ai: GoogleGenAI,
  params: {
    contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
    systemInstruction: string;
    responseSchema: NonNullable<
      Parameters<GoogleGenAI['models']['generateContent']>[0]['config']
    >['responseSchema'];
  }
) {
  let lastError: unknown;

  for (let i = 0; i < VISION_MODEL_CHAIN.length; i++) {
    const model = VISION_MODEL_CHAIN[i];
    const maxAttempts = i === 0 ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const config: NonNullable<
          Parameters<GoogleGenAI['models']['generateContent']>[0]['config']
        > = {
          systemInstruction: params.systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: params.responseSchema,
        };

        if (model === PRIMARY_VISION_MODEL) {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        return await ai.models.generateContent({
          model,
          contents: params.contents,
          config,
        });
      } catch (err) {
        lastError = err;
        if (!isTransientGeminiError(err)) {
          throw err;
        }
        if (attempt < maxAttempts) {
          await sleep(450);
        }
      }
    }
  }

  throw lastError;
}

function normalizeServerVehicleType(raw: unknown): string {
  const lower = String(raw ?? '').toLowerCase().trim();
  if (lower === 'sedan') return 'sedan';
  if (lower === 'suv' || lower === 'crossover') return 'SUV';
  if (lower === 'truck' || lower === 'pickup') return 'truck';
  if (lower === 'van' || lower === 'minivan') return 'van';
  if (lower === 'motorcycle' || lower === 'motorbike') return 'motorcycle';
  return 'other';
}

function parseModelJson<T>(rawText: string | undefined, fallback: T): T {
  const cleaned = (rawText ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  if (!cleaned) return fallback;
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1)) as T;
    }
    return fallback;
  }
}

const EMBEDDING_MODEL = 'gemini-embedding-2';
const DECISIONS_MODEL = 'gemini-decision-1';

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '16mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, model: PRIMARY_VISION_MODEL, fallbackModel: FALLBACK_VISION_MODEL });
  });

  app.post('/api/analyze-frame', async (req, res) => {
    try {
      const { imageBase64, mimeType } = req.body as {
        imageBase64?: string;
        mimeType?: string;
      };

      if (!imageBase64 || typeof imageBase64 !== 'string') {
        res.status(400).json({ error: 'Missing imageBase64 payload.' });
        return;
      }

      const safeMime =
        typeof mimeType === 'string' && mimeType.startsWith('image/')
          ? mimeType
          : 'image/jpeg';

      const cleanBase64 = imageBase64.includes(',')
        ? imageBase64.split(',')[1]
        : imageBase64;

      const ai = getGeminiClient();

      const response = await generateWithVisionFallback(ai, {
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: safeMime,
                data: cleanBase64,
              },
            },
            {
              text: [
                'Inspect this photo captured from a public vantage point and identify every distinct motor vehicle visible in the scene.',
                'Use visual cues such as body silhouette, grille, headlights, taillights, badging, roofline, and wheel style to classify each vehicle.',
                'For each vehicle return:',
                '- plate_text: uppercase alphanumeric license plate string without spaces or dashes ONLY if characters are legible; otherwise null. Never guess or fabricate obscured characters.',
                '- plate_confidence: number from 0 to 1 reflecting legibility (0 when plate_text is null).',
                '- color: primary exterior paint color (e.g. White, Black, Silver, Gray, Dark Blue, Red, Tan, Green).',
                '- type: exactly one of sedan, SUV, truck, van, motorcycle, other.',
                '- make_model: best visual make and model (and approximate body generation/year style if recognizable, e.g. "Toyota Camry", "Honda CR-V", "Ford F-150") if recognizable, else null.',
                '- distinguishing_features: concise list of observable traits (e.g. "roof rack", "dent on rear bumper", "bumper sticker", "dark tint", "commercial decal", "missing hubcap", "rear spoiler"). Empty array if none.',
                'If no motor vehicle is visible, return an empty vehicles array.',
              ].join('\n'),
            },
          ],
        },
        systemInstruction:
          'You are a strictly factual visual vehicle-logging assistant. Report only clearly observable physical attributes from the image. Never fabricate license plate digits or speculate about driver identity or intent.',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            vehicles: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  plate_text: {
                    type: Type.STRING,
                    nullable: true,
                    description: 'Uppercase alphanumeric license plate if legible, else null.',
                  },
                  plate_confidence: {
                    type: Type.NUMBER,
                    description: 'Confidence score from 0 to 1.',
                  },
                  color: {
                    type: Type.STRING,
                    description: 'Primary exterior color of the vehicle.',
                  },
                  type: {
                    type: Type.STRING,
                    description: 'One of: sedan, SUV, truck, van, motorcycle, other.',
                  },
                  make_model: {
                    type: Type.STRING,
                    nullable: true,
                    description: 'Make and model guess if visible, else null.',
                  },
                  distinguishing_features: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: 'Visible distinguishing details like dents, stickers, roof rack.',
                  },
                },
                required: [
                  'plate_text',
                  'plate_confidence',
                  'color',
                  'type',
                  'make_model',
                  'distinguishing_features',
                ],
              },
            },
            scene_note: {
              type: Type.STRING,
              description: 'One-sentence objective note describing what vehicles are visible.',
            },
          },
          required: ['vehicles', 'scene_note'],
        },
      });

      const rawParsed = parseModelJson<{
        vehicles?: Array<Record<string, unknown>>;
        scene_note?: string;
      }>(response.text, {
        vehicles: [],
        scene_note: 'No vehicles identified.',
      });

      const normalizedVehicles = Array.isArray(rawParsed.vehicles)
        ? rawParsed.vehicles.map((v) => {
            const rawPlate =
              typeof v.plate_text === 'string' && v.plate_text.trim()
                ? v.plate_text.toUpperCase().replace(/[^A-Z0-9]/g, '')
                : null;
            const plate = rawPlate && rawPlate.length >= 2 ? rawPlate : null;
            const rawConf = Number(v.plate_confidence ?? 0);
            const plateConf = plate
              ? Math.min(1, Math.max(0, Number.isFinite(rawConf) ? rawConf : 0.5))
              : 0;
            return {
              plate_text: plate,
              plate_confidence: plateConf,
              color:
                typeof v.color === 'string' && v.color.trim()
                  ? v.color.trim()
                  : 'Unknown',
              type: normalizeServerVehicleType(v.type),
              make_model:
                typeof v.make_model === 'string' && v.make_model.trim()
                  ? v.make_model.trim()
                  : null,
              distinguishing_features: Array.isArray(v.distinguishing_features)
                ? v.distinguishing_features
                    .map((item) => String(item).trim())
                    .filter(Boolean)
                : [],
            };
          })
        : [];

      res.json({
        vehicles: normalizedVehicles,
        scene_note:
          typeof rawParsed.scene_note === 'string' && rawParsed.scene_note.trim()
            ? rawParsed.scene_note.trim()
            : normalizedVehicles.length > 0
              ? `${normalizedVehicles.length} vehicle(s) identified.`
              : 'No vehicles identified.',
      });
    } catch (err) {
      const { status, message } = parseGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/assess-repeat', async (req, res) => {
    try {
      const profileSummary = req.body as {
        label?: string;
        hasPlate?: boolean;
        plateConfidence?: number;
        color?: string;
        type?: string;
        makeModel?: string | null;
        distinguishingFeatures?: string[];
        sightingCount?: number;
        distinctPlacesCount?: number;
        distinctDaysCount?: number;
        flagReasons?: string[];
        sightings?: Array<{
          timestampIso: string;
          distanceFromPrevKm: number | null;
          minutesFromPrev: number | null;
          matchConfidence: string;
        }>;
      };

      if (!profileSummary || typeof profileSummary.sightingCount !== 'number') {
        res.status(400).json({ error: 'Invalid profile summary payload.' });
        return;
      }

      const ai = getGeminiClient();

      const response = await generateWithVisionFallback(ai, {
        contents: [
          'Write a concise, plain-language repeat-encounter assessment for this logged vehicle summary.',
          'Data summary (JSON):',
          JSON.stringify(profileSummary, null, 2),
          '',
          'Requirements:',
          '1. Report strictly what the spatial and temporal data shows (count of sightings, distinct places >=1km or >=30m apart, distinct days, and whether a plate or only visual attributes linked them).',
          '2. Include an explicit base-rate caveat explaining that common vehicle colors/models, shared commuter corridors, neighborhood parking, or the user visiting the same areas at similar times frequently explain repeat sightings.',
          '3. NEVER state or imply that anyone is stalking, following, surveilling, or targeting the user.',
          '4. Classify confidence_level as exactly one of: "Likely coincidence", "Worth noting", or "Strong repeat pattern". Use "Likely coincidence" if plate is missing/low-confidence or common commute patterns easily explain it; "Worth noting" for moderate repeats across multiple locations or days; "Strong repeat pattern" only for high-confidence plate matches across 3+ distinct places or multiple separated days.',
        ].join('\n'),
        systemInstruction:
          'You are a calm, objective personal safety data analyst. Describe only recorded sighting patterns and base-rate context. Never allege stalking, malicious intent, or surveillance by another party.',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            confidence_level: {
              type: Type.STRING,
              description:
                'Exactly one of: "Likely coincidence", "Worth noting", or "Strong repeat pattern".',
            },
            assessment: {
              type: Type.STRING,
              description:
                '2-3 sentence plain-language summary of what the data shows, including a clear base-rate caveat.',
            },
          },
          required: ['confidence_level', 'assessment'],
        },
      });

      const parsed = parseModelJson(response.text, {
        confidence_level: 'Likely coincidence',
        assessment: 'Unable to parse repeat-encounter summary.',
      });
      res.json(parsed);
    } catch (err) {
      const { status, message } = parseGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Multimodal semantic embedding route (gemini-embedding-2)
  app.post('/api/embed', async (req, res) => {
    try {
      const { items } = req.body as {
        items?: Array<{
          id?: string;
          text?: string;
          imageBase64?: string;
          mimeType?: string;
        }>;
      };

      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: 'Provide a non-empty items array to embed.' });
        return;
      }

      if (items.length > 25) {
        res.status(400).json({ error: 'Maximum 25 items per embedding batch.' });
        return;
      }

      const ai = getGeminiClient();
      const embeddings: Array<{ id: string; values: number[] }> = [];

      // Process in small concurrent chunks to keep latency low without rate spikes
      const chunkSize = 5;
      for (let i = 0; i < items.length; i += chunkSize) {
        const slice = items.slice(i, i + chunkSize);
        const batchResults = await Promise.all(
          slice.map(async (item, idx) => {
            const id =
              typeof item.id === 'string' && item.id.trim()
                ? item.id.trim()
                : `item_${i + idx}`;
            const contents: Array<
              string | { inlineData: { data: string; mimeType: string } }
            > = [];

            if (typeof item.text === 'string' && item.text.trim()) {
              contents.push(item.text.trim().slice(0, 4000));
            }

            if (typeof item.imageBase64 === 'string' && item.imageBase64.trim()) {
              const safeMime =
                typeof item.mimeType === 'string' && item.mimeType.startsWith('image/')
                  ? item.mimeType
                  : 'image/jpeg';
              const cleanB64 = item.imageBase64.includes(',')
                ? item.imageBase64.split(',')[1]
                : item.imageBase64;
              if (cleanB64) {
                contents.push({
                  inlineData: {
                    data: cleanB64,
                    mimeType: safeMime,
                  },
                });
              }
            }

            if (contents.length === 0) {
              throw new Error(`Item "${id}" has neither text nor image data.`);
            }

            const result = await ai.models.embedContent({
              model: EMBEDDING_MODEL,
              contents,
            });

            const values = result.embeddings?.[0]?.values;
            if (!values || values.length === 0) {
              throw new Error(`Embedding model returned empty vector for "${id}".`);
            }
            return { id, values };
          })
        );
        embeddings.push(...batchResults);
      }

      res.json({ embeddings });
    } catch (err) {
      const { status, message } = parseGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Calibrated Decisions API triage & scoring route (gemini-decision-1, v1beta)
  app.post('/api/decide-profile', async (req, res) => {
    try {
      const profileSummary = req.body as {
        id?: string;
        label?: string;
        hasPlate?: boolean;
        plateConfidence?: number;
        color?: string;
        type?: string;
        makeModel?: string | null;
        distinguishingFeatures?: string[];
        sightingCount?: number;
        distinctPlacesCount?: number;
        distinctDaysCount?: number;
        matchConfidence?: string;
        flagReasons?: string[];
        sightings?: Array<{
          timestampIso: string;
          distanceFromPrevKm: number | null;
          minutesFromPrev: number | null;
          matchConfidence: string;
        }>;
      };

      if (!profileSummary || typeof profileSummary.sightingCount !== 'number') {
        res.status(400).json({ error: 'Invalid profile summary payload for triage.' });
        return;
      }

      const sanitizedInput = {
        label: String(profileSummary.label ?? '').slice(0, 120),
        hasPlate: Boolean(profileSummary.hasPlate),
        plateConfidence: Number(profileSummary.plateConfidence ?? 0),
        color: String(profileSummary.color ?? '').slice(0, 60),
        type: String(profileSummary.type ?? '').slice(0, 40),
        makeModel: profileSummary.makeModel
          ? String(profileSummary.makeModel).slice(0, 80)
          : null,
        distinguishingFeatures: Array.isArray(profileSummary.distinguishingFeatures)
          ? profileSummary.distinguishingFeatures.slice(0, 12).map((f) => String(f).slice(0, 80))
          : [],
        sightingCount: profileSummary.sightingCount,
        distinctPlacesCount: Number(profileSummary.distinctPlacesCount ?? 1),
        distinctDaysCount: Number(profileSummary.distinctDaysCount ?? 1),
        matchConfidence: String(profileSummary.matchConfidence ?? 'low'),
        flagReasons: Array.isArray(profileSummary.flagReasons)
          ? profileSummary.flagReasons.slice(0, 6).map((r) => String(r).slice(0, 140))
          : [],
        sightings: Array.isArray(profileSummary.sightings)
          ? profileSummary.sightings.slice(0, 20)
          : [],
      };

      const decisionsAi = getDecisionsClient();
      const patternCriteria = [
        'Minimal signal: single sighting or weak visual match.',
        'Low repeat signal: common vehicle attributes or nearby same-day parking.',
        'Moderate repeat signal: multiple sightings across different times or corridors.',
        'Strong data continuity: high-confidence plate read repeated across 3+ distinct places or multiple days.',
      ];

      const result = await decisionsAi.decisions.create({
        model: DECISIONS_MODEL,
        input: [
          {
            type: 'text',
            text:
              'Objective vehicle sighting summary (evaluate strictly on logged spatial, temporal, and plate-match continuity with base-rate caution; never allege intent):\n' +
              JSON.stringify(sanitizedInput),
          },
        ],
        questions: {
          priority_tier: {
            type: 'choice',
            instructions:
              'Based strictly on spatial separation, day count, and plate match certainty, which review bucket fits this vehicle profile?',
            criteria: {
              high_attention:
                'Repeated at 3+ distinct places or multiple days with clear plate or rare trait continuity.',
              moderate_review:
                'Seen 2+ times with moderate certainty or multi-day overlap worth keeping an eye on.',
              routine_coincidence:
                'Single sighting, low-confidence attribute-only match, or typical shared parking/commute.',
            },
          },
          pattern_score: {
            type: 'score',
            instructions:
              'Rate the objective repeat-pattern continuity strength in the recorded log from lowest to highest.',
            criteria: patternCriteria,
          },
          distinct_corridor_check: {
            type: 'noul',
            instructions:
              'Do the logged sightings span separated places (>=1 km) or multiple days rather than a single stationary spot?',
            criteria: {
              true_description: 'Spans >=2 distinct places/days or >=1 km separation.',
              false_description: 'Clustered at a single spot or single short time window.',
            },
          },
          needs_manual_verify: {
            type: 'noul',
            instructions:
              'Does this profile lack a high-confidence license plate read and therefore benefit from manual photo comparison?',
            criteria: {
              true_description: 'No legible plate or low-confidence attribute match.',
              false_description: 'Backed by at least one clear legible license plate read.',
            },
          },
        },
      });

      if (!result.answers) {
        const feedback = result.prompt_feedback
          ? JSON.stringify(result.prompt_feedback)
          : 'No decision answers returned by Gemini Decisions API.';
        res.status(400).json({ error: feedback });
        return;
      }

      const {
        priority_tier,
        pattern_score,
        distinct_corridor_check,
        needs_manual_verify,
      } = result.answers;

      if (
        priority_tier?.type !== 'choice' ||
        pattern_score?.type !== 'score' ||
        distinct_corridor_check?.type !== 'noul' ||
        needs_manual_verify?.type !== 'noul'
      ) {
        res.status(502).json({
          error: 'Unexpected response format from Gemini Decisions API.',
        });
        return;
      }

      const topLevelIdx = Object.entries(pattern_score.probabilities).sort(
        ([, a], [, b]) => b - a
      )[0]?.[0];

      res.json({
        priorityTier: priority_tier.choice,
        priorityConfidence: Number(priority_tier.confidence.toFixed(4)),
        patternScore: Number(pattern_score.score.toFixed(3)),
        normalizedScore: Number(
          (pattern_score.score / (patternCriteria.length - 1)).toFixed(3)
        ),
        patternLabel:
          (topLevelIdx ? pattern_score.legend[topLevelIdx] : undefined) ||
          patternCriteria[Math.round(pattern_score.score)] ||
          'Evaluated',
        distinctCorridorProb: Number(distinct_corridor_check.noul.toFixed(4)),
        needsManualVerifyProb: Number(needs_manual_verify.noul.toFixed(4)),
      });
    } catch (err) {
      const { status, message } = parseGeminiError(err);
      res.status(status).json({ error: message });
    }
  });

  // Ensure /api/* routes never fall through to HTML responses or default Express HTML error pages
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (!req.path.startsWith('/api')) {
        next(err);
        return;
      }
      const errObj = err as { status?: number; type?: string; message?: string };
      if (errObj?.type === 'entity.too.large' || errObj?.status === 413) {
        res.status(413).json({
          error: 'Captured photo was too large to upload. Try zooming in or retaking.',
        });
        return;
      }
      if (errObj?.type === 'entity.parse.failed' || errObj?.status === 400) {
        res.status(400).json({ error: 'Malformed JSON request payload.' });
        return;
      }
      res.status(errObj?.status || 500).json({
        error: errObj?.message || 'Unexpected API server error.',
      });
    }
  );

  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR !== 'false';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ...(disableHmr ? { hmr: false, ws: false, watch: null } : {}),
      },
      plugins: disableHmr
        ? [
            {
              name: 'disable-hmr-websocket-client',
              enforce: 'post',
              transform(code, id) {
                const cleanId = id.split('?')[0].replace(/\\/g, '/');
                if (cleanId.endsWith('/vite/dist/client/client.mjs')) {
                  const target = 'const createWebSocketModuleRunnerTransport = (options) => {';
                  if (code.includes(target)) {
                    return {
                      code: code.replace(
                        target,
                        'const createWebSocketModuleRunnerTransport = () => ({ async connect() {}, async disconnect() {}, send() {} }); const _unusedCreateWebSocketModuleRunnerTransport = (options) => {'
                      ),
                      map: null,
                    };
                  }
                }
                return null;
              },
            },
          ]
        : [],
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RouteWatch server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
