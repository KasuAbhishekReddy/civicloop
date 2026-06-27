// CivicLoop — SIMULATED AI Caseworker (demo mode).
// This deterministically mimics the real Gemini agent pipeline so the preview
// runs with no API keys. In the deployed AI Studio build these steps are real
// Gemini calls (multimodal intake, embeddings dedup, Search/Maps-grounded routing,
// reflection). The decision objects produced here are identical in shape to the
// real ones, so the Accountability Ledger looks the same.

import type { Category, CivicCase, Decision } from './types';
import { primaryRule, ROUTING_KB } from './seed';

const CATEGORY_TITLE: Record<Category, string> = {
  pothole: 'Pothole / road damage',
  water_leak: 'Water leak',
  streetlight: 'Streetlight issue',
  waste: 'Garbage / waste',
  other: 'Civic issue',
};

export interface ReportInput {
  sampleKey?: string;
  note?: string;
  photoDataUrl?: string;
  /** Citizen-chosen category (from the report form's category picker). */
  category?: Category;
  /** Citizen-chosen severity 1–5 (defaults to 3). */
  severity?: number;
  /** Citizen-picked location (from the report form's map picker). */
  location?: { lat: number; lng: number; address?: string; neighborhood?: string; ward?: string };
}

export interface Sample {
  key: string;
  title: string;
  category: Category;
  severity: number;
  hazardFlags: string[];
  description: string;
  emoji: string;
  color: string;
  location: { lat: number; lng: number; address: string; neighborhood: string; ward: string };
  /** water-on-road: intake mis-routes to Roads, reflection self-corrects to Water Board. */
  stagedCorrection?: boolean;
  confidence: number;
}

export const SAMPLES: Sample[] = [
  {
    key: 'water_road',
    title: 'Water pooling on road near Indiranagar 100ft junction',
    category: 'water_leak',
    severity: 4,
    hazardFlags: ['standing_water', 'traffic_hazard'],
    description:
      'Large patch of standing water across the carriageway. No visible surface crack or pothole in the asphalt; water appears to well up continuously — looks like an underground supply-line leak rather than rain.',
    emoji: '💧',
    color: '#2563EB',
    location: { lat: 12.9719, lng: 77.6412, address: '100 Feet Road, Indiranagar', neighborhood: 'Indiranagar', ward: 'Ward 80 - Hoysala Nagar' },
    stagedCorrection: true,
    confidence: 0.78,
  },
  {
    key: 'pothole',
    title: 'Deep pothole on MG Road',
    category: 'pothole',
    severity: 4,
    hazardFlags: ['traffic_hazard'],
    description: 'Cracked asphalt with a deep depression in the carriageway near the metro entrance; two-wheelers swerving around it.',
    emoji: '🕳️',
    color: '#92400E',
    location: { lat: 12.9756, lng: 77.6068, address: 'MG Road, near Trinity Metro', neighborhood: 'MG Road', ward: 'Ward 111 - Shanti Nagar' },
    confidence: 0.88,
  },
  {
    key: 'streetlight',
    title: 'Streetlight out near 5th Block park',
    category: 'streetlight',
    severity: 2,
    hazardFlags: [],
    description: 'A row of pole lights along the park footpath has been dark for several nights; the lane is unsafe after sunset.',
    emoji: '💡',
    color: '#7C3AED',
    location: { lat: 12.9352, lng: 77.6245, address: '5th Block, Koramangala', neighborhood: 'Koramangala', ward: 'Ward 151 - Koramangala' },
    confidence: 0.84,
  },
  {
    key: 'garbage',
    title: 'Overflowing garbage at market corner',
    category: 'waste',
    severity: 3,
    hazardFlags: ['health_hazard'],
    description: 'Uncollected garbage piling over the bins at the market corner for days; stray dogs scattering it onto the road.',
    emoji: '🗑️',
    color: '#15803D',
    location: { lat: 12.9606, lng: 77.6469, address: 'Domlur Market', neighborhood: 'Domlur', ward: 'Ward 79 - Domlur' },
    confidence: 0.82,
  },
];

export interface PipelineStep {
  delayMs: number;
  decision: Decision;
  casePatch?: Partial<CivicCase>;
}

let seq = 0;
function stampAt(offsetSec: number): string {
  return new Date(Date.now() + offsetSec * 1000).toISOString();
}
function dueInHours(h: number): string {
  return new Date(Date.now() + h * 3600 * 1000).toISOString();
}

/** Keyword classifier over the routing KB (used for free-text / custom reports). */
export function classify(text: string): { category: Category; confidence: number } {
  const t = ` ${(text || '').toLowerCase()} `;
  let best: { issueType: string; hits: number } = { issueType: 'other', hits: 0 };
  for (const rule of ROUTING_KB) {
    let hits = 0;
    for (const kw of rule.keywords) {
      const k = kw.toLowerCase();
      if (t.includes(k)) hits += 2; // full keyword phrase = strong signal
      else for (const w of k.split(/\s+/)) if (w.length > 3 && t.includes(` ${w} `)) hits += 1; // whole-word fallback
    }
    if (hits > best.hits) best = { issueType: rule.issueType, hits };
  }
  const category = (best.issueType as Category) || 'other';
  const confidence = best.hits === 0 ? 0.55 : Math.min(0.6 + best.hits * 0.06, 0.92);
  return { category, confidence };
}

/** Build the base case + the timed decision steps for a new report. */
export function buildPipeline(
  caseId: string,
  input: ReportInput,
): { base: Partial<CivicCase>; steps: PipelineStep[] } {
  const sample = SAMPLES.find((s) => s.key === input.sampleKey);

  let category: Category;
  let confidence: number;
  let severity: number;
  let hazardFlags: string[];
  let description: string;
  let title: string;
  let location: Sample['location'];
  let staged = false;

  if (sample) {
    ({ category, confidence, severity, hazardFlags, description, location } = sample);
    title = sample.title;
    staged = !!sample.stagedCorrection;
  } else {
    const text = (input.note || '').trim();
    if (input.category) {
      // Citizen-tagged category → route deterministically (no human-review dead-end).
      category = input.category;
      confidence = 0.82;
    } else {
      const c = classify(text || 'general grievance');
      category = c.category;
      confidence = Math.max(c.confidence, 0.62); // never dead-end a real submission
    }
    severity = input.severity ?? 3;
    hazardFlags = severity >= 4 ? ['safety_hazard'] : [];
    description = text || (input.photoDataUrl ? 'Photo report — no description provided.' : 'Civic issue reported by a citizen.');
    title = text ? (text.length > 60 ? text.slice(0, 57) + '…' : text) : `${CATEGORY_TITLE[category]} reported`;
    location = input.location
      ? {
          lat: input.location.lat,
          lng: input.location.lng,
          address: input.location.address || 'Selected location',
          neighborhood: input.location.neighborhood || 'Selected area',
          ward: input.location.ward || 'Local ward',
        }
      : { lat: 12.9611, lng: 77.6387, address: 'Central Bengaluru', neighborhood: 'Central', ward: 'Ward 112' };
  }

  const base: Partial<CivicCase> = {
    title,
    category,
    severity,
    hazardFlags,
    description,
    confidence,
    photoDataUrl: input.photoDataUrl,
    location,
    createdBy: 'anon-' + Math.random().toString(16).slice(2, 8),
  };

  const steps: PipelineStep[] = [];
  let t = 600;

  // 1) PLAN
  steps.push({
    delayMs: t,
    decision: {
      step: 'plan',
      agent: 'Caseworker (Orchestrator)',
      goal: 'Triage the report and decide the agent sequence based on intake confidence.',
      toolChosen: 'internal:planner',
      toolInput: { hasPhoto: !!input.photoDataUrl, sample: input.sampleKey || null },
      result: 'Plan: intake → geo → dedup → route → reflect. Confidence branch armed.',
      reasoning: 'Standard pipeline queued. Branch rule: conf ≥ 0.85 skips dedup; conf < 0.6 diverts to human review before routing.',
      confidence: 0.9,
      wasCorrection: false,
      createdAt: stampAt(0),
    },
  });

  // 2) INTAKE
  t = 1100;
  steps.push({
    delayMs: t,
    casePatch: { status: 'in_progress' },
    decision: {
      step: 'intake',
      agent: 'Intake Agent',
      goal: 'Extract structured issue data from the report (photo + description) via one multimodal call.',
      toolChosen: 'gemini-3.5-flash (multimodal, structured output)',
      toolInput: { schema: 'IntakeResult' },
      result: { category, severity, hazardFlags, confidence },
      reasoning:
        confidence < 0.6
          ? `Confidence ${confidence.toFixed(2)} is below 0.6 — diverting to human review before routing.`
          : confidence >= 0.85
          ? `Confidence ${confidence.toFixed(2)} ≥ 0.85 — high enough to skip the dedup short-circuit.`
          : `Confidence ${confidence.toFixed(2)} is between 0.6 and 0.85 — full pipeline including dedup runs (no human review).`,
      confidence,
      wasCorrection: false,
      createdAt: stampAt(7),
    },
  });

  // Low-confidence -> human review, stop here.
  if (confidence < 0.6) {
    steps.push({
      delayMs: 900,
      casePatch: { status: 'needs_human_review' },
      decision: {
        step: 'route',
        agent: 'Caseworker (Orchestrator)',
        goal: 'Calibrated autonomy — escalate uncertain cases to a human instead of guessing.',
        toolChosen: 'internal:human-in-the-loop',
        result: { action: 'queued_for_review' },
        reasoning: 'Intake confidence is below the autonomy threshold; a human reviewer will confirm the category before routing.',
        confidence,
        wasCorrection: false,
        createdAt: stampAt(11),
      },
    });
    return { base, steps };
  }

  // 3) GEO
  steps.push({
    delayMs: 900,
    decision: {
      step: 'geo',
      agent: 'Geo Agent',
      goal: 'Reverse-geocode coordinates to a civic address, neighbourhood and ward.',
      toolChosen: 'Maps grounding / Maps JS SDK geocoder',
      toolInput: { lat: location.lat, lng: location.lng },
      result: { address: location.address, neighborhood: location.neighborhood, ward: location.ward },
      reasoning: `Resolved to ${location.ward}. If Maps grounding is unavailable on Flash, fall back to Maps JS SDK geocoding.`,
      confidence: 0.93,
      wasCorrection: false,
      createdAt: stampAt(13),
    },
  });

  // 4) DEDUP (only when 0.6 <= conf < 0.85)
  if (confidence < 0.85) {
    steps.push({
      delayMs: 1000,
      decision: {
        step: 'dedup',
        agent: 'Dedup Agent',
        goal: 'Embed the report and check for OPEN cases within 150 m above the cosine threshold.',
        toolChosen: 'gemini-embedding-2 + haversine',
        toolInput: { radiusMeters: 150, cosineThreshold: 0.82 },
        result: { matches: 0, decision: 'create_new' },
        reasoning: 'No open case within 150 m clears the cosine threshold — creating a fresh case.',
        confidence: 0.86,
        wasCorrection: false,
        createdAt: stampAt(17),
      },
    });
  }

  // 5) ROUTE  (staged correction first routes to the WRONG department: Roads)
  const correctRule = primaryRule(category);
  const wrongRule = primaryRule('pothole'); // Roads
  const routeRule = staged ? wrongRule : correctRule;
  const routeTier1 = routeRule.escalationTiers[0];

  steps.push({
    delayMs: 1100,
    casePatch: {
      status: 'routed',
      routedDepartment: { name: routeRule.department.name, contact: routeTier1.contact, tier: 1 },
      sla: { dueAt: dueInHours(routeRule.slaHours), tier: 1, breached: false },
    },
    decision: {
      step: 'route',
      agent: 'Routing Agent',
      goal: 'Choose the correct department + real contact and set an SLA, grounded in real civic data.',
      toolChosen: 'gemini-3.5-flash + Google Search + Maps grounding',
      toolInput: { category: staged ? 'pothole?' : category },
      result: { department: routeRule.department.name, contact: routeTier1.contact, slaHours: routeRule.slaHours },
      reasoning: staged
        ? 'Surface water on a road first reads as road damage → provisionally routed to Roads (Ward Maintenance). Reflection will verify.'
        : `Matched ${category} to ${routeRule.department.name} (SLA ${routeRule.slaHours}h) via the routing KB, grounded against real department records.`,
      confidence: staged ? 0.61 : 0.9,
      wasCorrection: false,
      createdAt: stampAt(20),
    },
  });

  // 6) REFLECT
  if (staged) {
    const water = correctRule; // Water Board
    const waterTier1 = water.escalationTiers[0];
    steps.push({
      delayMs: 1300,
      casePatch: {
        routedDepartment: { name: water.department.name, contact: waterTier1.contact, tier: 1 },
        sla: { dueAt: dueInHours(water.slaHours), tier: 1, breached: false },
      },
      decision: {
        step: 'reflect',
        agent: 'Reflection / Verifier',
        goal: 'Re-read the case facts against the chosen route and self-correct if wrong.',
        toolChosen: 'gemini-3.5-flash (critique / verifier)',
        result: { isCorrect: false, correctedDepartment: water.department.name, correctedTier: 1 },
        reasoning:
          'Standing water with NO surface crack or asphalt damage indicates a Water Board distribution leak, not a Roads pothole. Re-routing Roads → Water Board (24h SLA).',
        confidence: 0.94,
        wasCorrection: true,
        createdAt: stampAt(24),
      },
    });
  } else {
    steps.push({
      delayMs: 1200,
      decision: {
        step: 'reflect',
        agent: 'Reflection / Verifier',
        goal: 'Re-read the case facts against the chosen route and self-correct if wrong.',
        toolChosen: 'gemini-3.5-flash (critique / verifier)',
        result: { isCorrect: true },
        reasoning: `Route to ${routeRule.department.name} is consistent with the evidence (${category}). No correction needed.`,
        confidence: 0.92,
        wasCorrection: false,
        createdAt: stampAt(24),
      },
    });
  }

  seq++;
  return { base, steps };
}
