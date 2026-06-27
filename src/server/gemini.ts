/**
 * CivicLoop — Server-side Gemini wrapper
 * ----------------------------------------------------------------------------
 * Single source of truth for all Gemini / embedding / geo-math / infra helpers
 * used by the autonomous Caseworker agents (intake, geo, dedup, route, reflect,
 * escalate). Targets AI Studio's React + Node.js server runtime and the
 * `@google/genai` SDK style.
 *
 * IMPORTANT — model IDs (verify in AI Studio on Day 1):
 *   - core reasoning + multimodal : "gemini-3.5-flash"
 *   - embeddings                  : "gemini-embedding-2"
 *   - stretch reasoning           : "gemini-3.1-pro-preview"
 *   - image (Nano Banana)         : "gemini-3.1-flash-image"
 *   The exact strings above may shift between AI Studio releases — confirm them
 *   on Day 1 before the demo. Maps grounding may require a Pro model; if Flash
 *   rejects the google_maps tool, fall back to the Maps JS SDK for geocoding +
 *   Google Search grounding for department lookup (see callGrounded below).
 *
 * NOTE: AI Studio auto-wires the Gemini key into the server runtime as
 * process.env.API_KEY — we read it from there and never expose it client-side.
 */

import { GoogleGenAI } from '@google/genai';

// ----------------------------------------------------------------------------
// Canonical model IDs (kept here so every agent imports the same constants).
// Verify exact IDs in AI Studio on Day 1.
// ----------------------------------------------------------------------------
export const MODELS = {
  /** Core reasoning + multimodal (intake vision, routing, reflection). */
  FLASH: 'gemini-3.5-flash',
  /** Text embeddings for the Dedup Agent. */
  EMBEDDING: 'gemini-embedding-2',
  /** Stretch: heavier reasoning / Maps grounding if Flash can't ground Maps. */
  PRO: 'gemini-3.1-pro-preview',
  /** Stretch: Nano Banana image gen (before/after renders). */
  IMAGE: 'gemini-3.1-flash-image',
} as const;

export type GeminiModelId = (typeof MODELS)[keyof typeof MODELS];

// ----------------------------------------------------------------------------
// Configured client.
// AI Studio auto-wires the key as process.env.API_KEY on the server. We export
// the singleton so all agents share one configured client.
// ----------------------------------------------------------------------------
const API_KEY = process.env.API_KEY;

if (!API_KEY) {
  // Don't throw at import time in case a build step imports this for types;
  // log loudly so a misconfigured deploy is obvious in Cloud Run logs.
  // The actual calls below will fail fast with a clear message.
  // eslint-disable-next-line no-console
  console.warn(
    '[CivicLoop/gemini] process.env.API_KEY is not set. ' +
      'In AI Studio this is auto-wired server-side; for local dev export API_KEY.',
  );
}

/** Shared, configured Gemini client. Server-side only — never ship to the browser. */
export const genai = new GoogleGenAI({ apiKey: API_KEY ?? '' });

// ----------------------------------------------------------------------------
// Shared types
// ----------------------------------------------------------------------------

/** A geo point — lat/lng in decimal degrees. Used by haversine + dedup. */
export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * A JSON schema for Gemini structured output. We keep this loose (Record) so
 * callers can pass either a `@google/genai` Schema object or a plain JSON
 * schema; AI Studio accepts the responseSchema config on the model call.
 */
export type ResponseSchema = Record<string, unknown>;

/** Options for a structured (JSON) Gemini call. */
export interface CallStructuredOpts {
  /**
   * Multimodal parts (e.g. an inline image) prepended before the text prompt.
   * Each part follows the @google/genai contract, e.g.
   *   { inlineData: { mimeType: 'image/jpeg', data: <base64> } }
   */
  parts?: unknown[];
  /** 0..2, lower = more deterministic. Default 0.2 for stable agent decisions. */
  temperature?: number;
  /** Override the model's max output tokens. */
  maxOutputTokens?: number;
  /** TTL (ms) for caching this exact call. 0 / undefined = no cache. */
  cacheTtlMs?: number;
  /** Explicit cache key override (otherwise derived from model+prompt+schema). */
  cacheKey?: string;
  /** System instruction to steer the agent's persona/rules. */
  systemInstruction?: string;
}

/** Options for a grounded Gemini call. */
export interface CallGroundedOpts {
  /** Enable Grounding with Google Search (load-bearing tech). */
  search?: boolean;
  /**
   * Enable Maps grounding. NOTE: Maps grounding may require a Pro model — if
   * the configured model rejects the google_maps tool, fall back to the Maps
   * JS SDK for geocoding + Search grounding for departments.
   */
  maps?: boolean;
  /** 0..2, lower = more deterministic. Default 0.3 for grounded reasoning. */
  temperature?: number;
  /** System instruction to steer the agent. */
  systemInstruction?: string;
}

/** Result of a grounded call — text plus the grounding citations for the Ledger. */
export interface GroundedResult {
  /** The model's text answer. */
  text: string;
  /**
   * Grounding chunks/citations (web/maps sources) so the Routing Agent can log
   * its evidence into the append-only decisions ledger.
   */
  citations: GroundingCitation[];
  /** Raw grounding metadata, for debugging / richer ledger entries. */
  raw?: unknown;
}

export interface GroundingCitation {
  title?: string;
  uri?: string;
  /** "search" | "maps" — which tool produced this citation. */
  source: 'search' | 'maps';
}

// ----------------------------------------------------------------------------
// In-memory TTL response cache
// ----------------------------------------------------------------------------
// Cheap protection against duplicate identical Gemini calls within a request
// burst (e.g. the demo "Run Now" hammering the watcher). Per-instance only —
// on Cloud Run each container has its own cache; that's fine for our purposes.
// ----------------------------------------------------------------------------

interface CacheEntry<T = unknown> {
  value: T;
  /** epoch ms after which the entry is stale. */
  expiry: number;
}

const responseCache = new Map<string, CacheEntry>();

/** Build a stable cache key from arbitrary parts. */
export function cacheKey(...parts: unknown[]): string {
  return parts
    .map((p) => (typeof p === 'string' ? p : JSON.stringify(p)))
    .join('::');
}

/** Read a non-expired cached value, or undefined. Lazily evicts expired keys. */
export function cacheGet<T>(key: string): T | undefined {
  const hit = responseCache.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiry) {
    responseCache.delete(key);
    return undefined;
  }
  return hit.value as T;
}

/** Store a value with a TTL (ms). ttlMs <= 0 is a no-op. */
export function cacheSet<T>(key: string, value: T, ttlMs: number): void {
  if (!ttlMs || ttlMs <= 0) return;
  responseCache.set(key, { value, expiry: Date.now() + ttlMs });
}

/** Clear the whole cache (handy in tests / between demo runs). */
export function cacheClear(): void {
  responseCache.clear();
}

// ----------------------------------------------------------------------------
// Token-bucket per-IP rate limiter
// ----------------------------------------------------------------------------
// Protects the (single, shared) Gemini key from a runaway client. Simple
// in-memory token bucket keyed by IP. Per-instance — adequate for a hackathon
// demo; for production you'd back this with Firestore/Redis.
// ----------------------------------------------------------------------------

interface Bucket {
  /** current available tokens (fractional). */
  tokens: number;
  /** last refill timestamp (epoch ms). */
  last: number;
}

const buckets = new Map<string, Bucket>();

/** Bucket capacity — max burst of requests per IP. */
const RL_CAPACITY = 20;
/** Refill rate — tokens added per second. */
const RL_REFILL_PER_SEC = 1; // ~1 req/s sustained, burst up to 20

/**
 * Token-bucket rate limit for a given IP.
 * @returns { allowed, remaining, retryAfterMs }
 *   allowed=false means the caller should return HTTP 429.
 */
export function rateLimit(ip: string): {
  allowed: boolean;
  remaining: number;
  retryAfterMs: number;
} {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b) {
    b = { tokens: RL_CAPACITY, last: now };
    buckets.set(ip, b);
  }

  // Refill based on elapsed time.
  const elapsedSec = (now - b.last) / 1000;
  b.tokens = Math.min(RL_CAPACITY, b.tokens + elapsedSec * RL_REFILL_PER_SEC);
  b.last = now;

  if (b.tokens >= 1) {
    b.tokens -= 1;
    return { allowed: true, remaining: Math.floor(b.tokens), retryAfterMs: 0 };
  }

  // Time until at least 1 token is available.
  const deficit = 1 - b.tokens;
  const retryAfterMs = Math.ceil((deficit / RL_REFILL_PER_SEC) * 1000);
  return { allowed: false, remaining: 0, retryAfterMs };
}

// ----------------------------------------------------------------------------
// callStructured — one Gemini call returning parsed JSON
// ----------------------------------------------------------------------------
// Used by the Intake Agent (multimodal → {category, severity, hazardFlags,
// description, confidence}) and any agent needing strict JSON. Uses Gemini's
// responseMimeType=application/json + responseSchema for structured output —
// no separate Vision API.
// ----------------------------------------------------------------------------

export async function callStructured<T = unknown>(
  model: GeminiModelId,
  prompt: string,
  responseSchema: ResponseSchema,
  opts: CallStructuredOpts = {},
): Promise<T> {
  const key =
    opts.cacheKey ??
    cacheKey(
      'structured',
      model,
      prompt,
      responseSchema,
      opts.parts ?? null,
      opts.systemInstruction ?? null,
    );

  if (opts.cacheTtlMs) {
    const cached = cacheGet<T>(key);
    if (cached !== undefined) return cached;
  }

  // Assemble content parts: any multimodal parts first (e.g. the photo), then text.
  const contentParts: unknown[] = [...(opts.parts ?? []), { text: prompt }];

  const response = await genai.models.generateContent({
    model,
    contents: [{ role: 'user', parts: contentParts }],
    config: {
      // Force strict JSON output.
      responseMimeType: 'application/json',
      responseSchema: responseSchema as never,
      temperature: opts.temperature ?? 0.2,
      ...(opts.maxOutputTokens ? { maxOutputTokens: opts.maxOutputTokens } : {}),
      ...(opts.systemInstruction
        ? { systemInstruction: opts.systemInstruction }
        : {}),
    },
  });

  const text = extractText(response);
  if (!text) {
    throw new Error(
      `[CivicLoop/gemini] callStructured(${model}) returned empty output.`,
    );
  }

  let parsed: T;
  try {
    parsed = JSON.parse(text) as T;
  } catch {
    // Be resilient: some models wrap JSON in ```json fences despite the mime type.
    const cleaned = stripJsonFences(text);
    parsed = JSON.parse(cleaned) as T;
  }

  if (opts.cacheTtlMs) cacheSet(key, parsed, opts.cacheTtlMs);
  return parsed;
}

// ----------------------------------------------------------------------------
// callGrounded — Gemini call wired with Google Search / Maps grounding tools
// ----------------------------------------------------------------------------
// Used by the Routing Agent to find the correct department, a REAL contact, and
// SLA via Grounding with Google Search (load-bearing) + Maps grounding.
//
// MAPS CAVEAT: Maps grounding may require a Pro model. If the configured model
// rejects the google_maps tool, fall back to the Maps JS SDK for geocoding and
// rely on Search grounding for department/contact lookup. We surface that as a
// thrown error the caller can catch to trigger the fallback path.
// ----------------------------------------------------------------------------

export async function callGrounded(
  model: GeminiModelId,
  prompt: string,
  opts: CallGroundedOpts = {},
): Promise<GroundedResult> {
  const tools: unknown[] = [];

  // Grounding with Google Search — load-bearing tech.
  if (opts.search) {
    tools.push({ googleSearch: {} });
  }

  // Maps grounding — may require a Pro model (see caveat above).
  if (opts.maps) {
    tools.push({ googleMaps: {} });
  }

  let response;
  try {
    response = await genai.models.generateContent({
      model,
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        temperature: opts.temperature ?? 0.3,
        ...(tools.length ? { tools: tools as never } : {}),
        ...(opts.systemInstruction
          ? { systemInstruction: opts.systemInstruction }
          : {}),
      },
    });
  } catch (err) {
    // If Maps grounding was requested and the model can't do it, give the
    // caller an explicit signal to switch to the Maps JS SDK fallback.
    if (opts.maps) {
      throw new Error(
        `[CivicLoop/gemini] Maps grounding failed on model "${model}". ` +
          'Maps grounding may require a Pro model — fall back to the Maps JS SDK ' +
          `for geocoding and use Search grounding for departments. Cause: ${
            (err as Error).message
          }`,
      );
    }
    throw err;
  }

  const text = extractText(response) ?? '';
  const citations = extractCitations(response, opts);

  return {
    text,
    citations,
    raw: (response as { candidates?: unknown[] })?.candidates?.[0],
  };
}

// ----------------------------------------------------------------------------
// geminiGroundedRoute — Routing Agent helper over callGrounded
// ----------------------------------------------------------------------------
// Thin convenience wrapper the pipeline's routing step uses: runs a grounded
// (Google Search + Maps) call and best-effort parses a department + a real
// contact (email / phone / office) out of the grounded text, alongside the
// grounding citations the Accountability Ledger logs.
//
// MAPS CAVEAT (verify in AI Studio Day 1): Maps grounding may require a Pro
// model. We request both search + maps; if the model rejects google_maps,
// callGrounded throws with a clear message and the caller can retry on a Pro
// model or fall back to the Maps JS SDK + Search grounding.
// ----------------------------------------------------------------------------

/** Result of geminiGroundedRoute — what the pipeline's routing reconcile reads. */
export interface GroundedRouteResult {
  /** Department name parsed out of the grounded text, if any. */
  department?: string | null;
  /** Best real contact (email/phone/office) parsed out, or null. */
  contact: string | null;
  /** Grounding citations (Search + Maps) for the ledger. */
  sources: GroundingCitation[];
  /** Raw grounded text answer. */
  text: string;
}

/** Canonical department names we try to recognize in grounded text. */
const CANON_DEPARTMENTS = [
  'Water Board',
  'Roads',
  'Electrical',
  'Sanitation',
  'Public Grievance Cell',
] as const;

export async function geminiGroundedRoute(
  model: GeminiModelId,
  prompt: string,
): Promise<GroundedRouteResult> {
  const grounded = await callGrounded(model, prompt, { search: true, maps: true });

  return {
    department: parseDepartment(grounded.text),
    contact: parseContact(grounded.text),
    sources: grounded.citations,
    text: grounded.text,
  };
}

/** Best-effort extraction of a canonical department name from grounded text. */
function parseDepartment(text: string): string | null {
  for (const dept of CANON_DEPARTMENTS) {
    if (text.toLowerCase().includes(dept.toLowerCase())) return dept;
  }
  return null;
}

/** Best-effort extraction of a real contact (email, else phone) from text. */
function parseContact(text: string): string | null {
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  if (email) return email[0];
  // Indian phone numbers: optional +91 / 0 prefix, 10-11 digits, common seps.
  const phone = text.match(/(?:\+?91[-\s]?|0)?[6-9]\d{9}\b/);
  if (phone) return phone[0];
  return null;
}

// ----------------------------------------------------------------------------
// embed — text embedding for the Dedup Agent (gemini-embedding-2)
// ----------------------------------------------------------------------------
// The Dedup Agent embeds a report, then finds OPEN cases within 150m (haversine)
// AND above a cosine threshold to MERGE as community confirmation vs create new.
// ----------------------------------------------------------------------------

export async function embed(text: string): Promise<number[]> {
  const key = cacheKey('embed', MODELS.EMBEDDING, text);
  const cached = cacheGet<number[]>(key);
  if (cached) return cached;

  const response = await genai.models.embedContent({
    model: MODELS.EMBEDDING,
    contents: [{ role: 'user', parts: [{ text }] }],
  });

  // @google/genai returns embeddings under `.embeddings[].values` (or
  // `.embedding.values` on some versions). Normalize both shapes.
  const values = extractEmbedding(response);
  if (!values || values.length === 0) {
    throw new Error('[CivicLoop/gemini] embed() returned no embedding values.');
  }

  // Cache embeddings briefly — same report text shouldn't be re-embedded in a burst.
  cacheSet(key, values, 5 * 60 * 1000);
  return values;
}

// ----------------------------------------------------------------------------
// cosineSimilarity — for the Dedup Agent's similarity threshold
// ----------------------------------------------------------------------------

/**
 * Cosine similarity of two equal-length embedding vectors. Returns a value in
 * [-1, 1]; for normalized text embeddings it's effectively [0, 1].
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(
      `[CivicLoop/gemini] cosineSimilarity: length mismatch ${a.length} vs ${b.length}.`,
    );
  }
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    magA += a[i] * a[i];
    magB += b[i] * b[i];
  }
  const denom = Math.sqrt(magA) * Math.sqrt(magB);
  return denom === 0 ? 0 : dot / denom;
}

// ----------------------------------------------------------------------------
// haversineMeters — distance for the Dedup Agent's 150m radius
// ----------------------------------------------------------------------------

/** Great-circle distance in METERS between two lat/lng points. */
export function haversineMeters(a: LatLng, b: LatLng): number {
  const R = 6_371_000; // Earth radius in meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ----------------------------------------------------------------------------
// Internal helpers
// ----------------------------------------------------------------------------

/** Pull the concatenated text out of a generateContent response. */
function extractText(response: unknown): string {
  // Newer SDKs expose a convenience `.text`; older ones nest under candidates.
  const r = response as {
    text?: string;
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  if (typeof r.text === 'string' && r.text.length) return r.text;

  const parts = r.candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((p) => p.text ?? '')
    .join('')
    .trim();
}

/** Strip ```json ... ``` fences if a model wraps its JSON despite the mime type. */
function stripJsonFences(text: string): string {
  return text
    .replace(/^\s*```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
}

/** Extract embedding values across SDK response shapes. */
function extractEmbedding(response: unknown): number[] | undefined {
  const r = response as {
    embeddings?: Array<{ values?: number[] }>;
    embedding?: { values?: number[] };
  };
  return r.embeddings?.[0]?.values ?? r.embedding?.values;
}

/** Extract grounding citations (Search + Maps) for the Accountability Ledger. */
function extractCitations(
  response: unknown,
  opts: CallGroundedOpts,
): GroundingCitation[] {
  const r = response as {
    candidates?: Array<{
      groundingMetadata?: {
        groundingChunks?: Array<{
          web?: { uri?: string; title?: string };
          maps?: { uri?: string; title?: string };
        }>;
      };
    }>;
  };

  const chunks = r.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
  const citations: GroundingCitation[] = [];

  for (const c of chunks) {
    if (c.web) {
      citations.push({
        title: c.web.title,
        uri: c.web.uri,
        source: 'search',
      });
    }
    if (c.maps) {
      citations.push({
        title: c.maps.title,
        uri: c.maps.uri,
        source: 'maps',
      });
    }
  }

  // If grounding metadata wasn't structured as expected but tools were on,
  // we still return [] rather than throwing — the agent can log "no citations".
  void opts;
  return citations;
}
