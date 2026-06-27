/**
 * schemas.ts — CivicLoop structured-output contracts
 * -------------------------------------------------------------------------
 * This module is the single source of truth for the JSON shapes exchanged
 * between the agentic Caseworker loop (Sense → Plan → Act → Reflect) and
 * Gemini's structured-output mode.
 *
 * For every agent step we export TWO things that MUST stay in lockstep:
 *   1. A JSON-Schema-style object (`*_SCHEMA`) passed to the @google/genai SDK
 *      as `config.responseSchema` so Gemini returns *validated* JSON.
 *   2. A matching TypeScript interface (`*Result`) so server code is typed.
 *
 * Field names, enums, department names and SLA semantics are pinned to the
 * CivicLoop CANON. Do not rename fields here without updating the Firestore
 * data model, the prompts, and the Accountability Ledger renderer.
 *
 * MODEL NOTE (verify in AI Studio on Day 1):
 *   - Core reasoning + multimodal intake: "gemini-3.5-flash"
 *   - Embeddings (dedup):                 "gemini-embedding-2"
 *   - Stretch reasoning:                  "gemini-3.1-pro-preview"
 *   - Image (Nano Banana):                "gemini-3.1-flash-image"
 *   Confirm exact IDs + whether Maps grounding runs on Flash; if it needs a
 *   Pro model, fall back to Maps JS SDK geocoding + Search grounding.
 *
 * @google/genai usage sketch:
 *   const res = await ai.models.generateContent({
 *     model: "gemini-3.5-flash",
 *     contents: [...],
 *     config: {
 *       responseMimeType: "application/json",
 *       responseSchema: INTAKE_SCHEMA,
 *     },
 *   });
 *   const parsed = JSON.parse(res.text) as IntakeResult;
 */

/**
 * Minimal JSON-Schema-style type used for Gemini `responseSchema`.
 * Kept intentionally small/portable (a structural subset of OpenAPI 3 schema,
 * which is what @google/genai accepts). Not a full JSON Schema validator type.
 */
export interface GeminiSchema {
  type: "object" | "array" | "string" | "number" | "integer" | "boolean";
  description?: string;
  /** For type:'object' */
  properties?: Record<string, GeminiSchema>;
  /** For type:'object' — property keys that must be present */
  required?: string[];
  /** For type:'array' */
  items?: GeminiSchema;
  /** For string enums (and our category enum) */
  enum?: string[];
  /** Inclusive numeric bounds (advisory; Gemini honors where supported) */
  minimum?: number;
  maximum?: number;
  /** Nullable flag for optional/absent values */
  nullable?: boolean;
}

/* ------------------------------------------------------------------------ *
 * Shared enums (CANON)
 * ------------------------------------------------------------------------ */

/** Issue categories — CANON enum. Mirrors cases/{caseId}.category. */
export type Category =
  | "pothole"
  | "water_leak"
  | "streetlight"
  | "waste"
  | "other";

/** Canonical category enum values, reused by every schema that needs them. */
export const CATEGORY_ENUM: Category[] = [
  "pothole",
  "water_leak",
  "streetlight",
  "waste",
  "other",
];

/**
 * Case lifecycle status — CANON enum. Mirrors cases/{caseId}.status and the
 * SLA-Watcher's escalatable-status set.
 */
export type Status =
  | "new"
  | "routed"
  | "in_progress"
  | "escalated"
  | "resolved"
  | "needs_human_review";

/**
 * Ledger decision step — CANON enum. Each agent step maps 1:1 to one of these
 * (cases/{caseId}/decisions/{id}.step). Mirrors the Accountability Ledger.
 */
export type DecisionStep =
  | "plan"
  | "intake"
  | "geo"
  | "dedup"
  | "route"
  | "reflect"
  | "escalate"
  | "resolve";

/* ------------------------------------------------------------------------ *
 * Shared Firestore data-model interfaces (CANON)
 * These are the single source of truth shared by the pipeline, the watcher,
 * and the Accountability Ledger renderer.
 * ------------------------------------------------------------------------ */

/**
 * One append-only ledger record (cases/{caseId}/decisions/{id}).
 * `result` is intentionally `unknown` — agents store structured objects here,
 * so renderers must stringify non-string values.
 */
export interface Decision {
  /** Which loop step produced this decision. */
  step: DecisionStep;
  /** Human-readable agent name, e.g. "Routing Agent". */
  agent: string;
  /** One-line goal the agent pursued for this step. */
  goal: string;
  /** Tool the agent chose (model call, firestore op, …) or null. */
  toolChosen: string | null;
  /** Tool input payload (any shape) or null. */
  toolInput: unknown;
  /** Structured result of the step (any shape) or null. */
  result: unknown;
  /** Why the agent did what it did (the star of the Ledger). */
  reasoning: string;
  /** Agent confidence 0–1, or null for deterministic steps. */
  confidence: number | null;
  /** true iff this decision changed a prior route (drives the badge). */
  wasCorrection: boolean;
  /** ISO-8601 timestamp. */
  createdAt: string;
}

/** Result of reverse-geocoding device coordinates (Geo Agent). */
export interface GeoResult {
  /** Best-effort civic address. */
  address: string;
  /** Neighborhood / locality, if resolved. */
  neighborhood?: string;
  /** Municipal ward, if resolved. */
  ward?: string;
}

/** One escalation tier on a routed department / routingKB entry. */
export interface RoutingTier {
  /** Tier office name, e.g. "City PWD Executive Engineer". */
  name: string;
  /** Contact for this tier (grounded or KB seed), or null if unknown. */
  contact: string | null;
  /** 1 = ward office … 3 = commissioner. */
  tier: number;
}

/**
 * The structured routing decision the pipeline persists/reconciles.
 * Distinct from RouteResult (the raw Gemini structured-output shape): this is
 * the reconciled, canonical form attached to the case.
 */
export interface RoutingResult {
  /** Routed department head (canonical name + tier-1 contact). */
  department: { name: string; contact: string | null; tier: number };
  /** Tier-1 office label actually engaged, e.g. "Roads Dept – Ward Maintenance". */
  routedDepartmentName: string;
  /** Effective SLA window in hours (after hazard overrides). */
  slaHours: number;
  /** Full escalation ladder for this department. */
  escalationTiers: RoutingTier[];
  /** Grounding citations backing the contact lookup (Search/Maps). */
  groundingSources: unknown[];
}

/**
 * A routing KB entry as stored in Firestore (routingKB/{id}). The Routing Agent
 * reasons over these; the SLA-Watcher reads escalationTiers for escalation.
 */
export interface RoutingKBEntry {
  id?: string;
  /** Category this rule serves. */
  issueType: Category;
  /** Trigger keywords for KB matching. */
  keywords: string[];
  /** Seed department + contact + jurisdiction hint. */
  department: { name: string; contact: string; jurisdictionHint?: string };
  /** SLA window in hours per CANON. */
  slaHours: number;
  /** Escalation ladder (tier 1 → 3) with seed contacts. */
  escalationTiers: { name: string; contact: string; tier: number }[];
  /** Free-form routing/disambiguation notes. */
  routingNotes?: string;
}

/**
 * A case document (cases/{caseId}). The pipeline writes this; the watcher and
 * Ledger read it. Kept aligned with the Firestore data model.
 */
export interface CaseDoc {
  caseId: string;
  title: string;
  category: Category;
  severity: number;
  hazardFlags: string[];
  description: string;
  status: Status;
  confidence: number;
  photoUrl: string;
  location: {
    lat: number;
    lng: number;
    address?: string;
    neighborhood?: string;
    ward?: string;
  };
  /** Dedup embedding vector ([] until computed). */
  embedding: number[];
  /** Routed department head, or null before routing / in human review. */
  routedDepartment: { name: string; contact: string | null; tier: number } | null;
  /** SLA tracking, or null before routing. */
  sla: { dueAt: string; tier: number; breached: boolean } | null;
  voteCount: number;
  confirmations: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
}

/* ======================================================================== *
 * 1. INTAKE  (Intake Agent)
 * One Gemini multimodal call (photo + coords) → structured triage JSON.
 * No separate Vision API — vision happens inside this single call.
 * ======================================================================== */

/** Typed result of the Intake Agent. */
export interface IntakeResult {
  /** One of the CANON categories. */
  category: Category;
  /** Integer severity 1 (cosmetic) – 5 (dangerous / life-safety). */
  severity: number;
  /** Free-form hazard tags, e.g. ["live_wire","standing_water","traffic_risk"]. */
  hazardFlags: string[];
  /** One-line human-readable description of the issue. */
  description: string;
  /** Model self-confidence 0–1. Drives the orchestrator's REAL branch:
   *  >= 0.85 → skip dedup; < 0.6 → needs_human_review before routing. */
  confidence: number;
}

/** Gemini responseSchema for IntakeResult. */
export const INTAKE_SCHEMA: GeminiSchema = {
  type: "object",
  description:
    "Structured triage of a single civic-issue photo into the CivicLoop case model.",
  properties: {
    category: {
      type: "string",
      enum: CATEGORY_ENUM,
      description: "Best-fit issue category from the CANON enum.",
    },
    severity: {
      type: "integer",
      minimum: 1,
      maximum: 5,
      description: "Severity 1 (cosmetic) to 5 (immediate hazard).",
    },
    hazardFlags: {
      type: "array",
      items: { type: "string" },
      description:
        "Zero or more hazard tags (e.g. live_wire, standing_water, traffic_risk, open_manhole). Empty array if none.",
    },
    description: {
      type: "string",
      description: "Concise one-line description of what is visible.",
    },
    confidence: {
      type: "number",
      minimum: 0,
      maximum: 1,
      description:
        "Self-assessed confidence 0-1 in this categorization. Drives the orchestrator confidence branch.",
    },
  },
  required: ["category", "severity", "hazardFlags", "description", "confidence"],
};

/* ======================================================================== *
 * 2. ROUTE  (Routing Agent)
 * Reasons over routingKB + Google Search/Maps grounding → correct
 * department, real contact, escalation tier and SLA window.
 * Department names MUST match CANON (Roads | Water Board | Electrical |
 * Sanitation | Public Grievance Cell).
 * ======================================================================== */

/** Typed result of the Routing Agent. */
export interface RouteResult {
  /** Canonical department name, e.g. "Water Board", "Roads", "Sanitation". */
  department: string;
  /** Real contact (phone / email / office) — from Search/Maps grounding;
   *  seeds are illustrative until grounded at runtime. */
  contact: string;
  /** Escalation tier currently engaged (1 = first responder ward office). */
  tier: number;
  /** SLA window in hours per CANON (Water 24, Roads 72, etc.). */
  slaHours: number;
  /** Why this department/tier/SLA was chosen (shown in the Ledger). */
  reasoning: string;
  /** Routing confidence 0–1. */
  confidence: number;
  /** true if a grounded (Search/Maps) contact superseded the KB seed. */
  usedGrounding: boolean;
}

/** Gemini responseSchema for RouteResult. */
export const ROUTE_SCHEMA: GeminiSchema = {
  type: "object",
  description:
    "Routing decision mapping a case to a CANON department, contact, tier and SLA.",
  properties: {
    department: {
      type: "string",
      description:
        "Canonical department name: Roads | Water Board | Electrical | Sanitation | Public Grievance Cell.",
    },
    contact: {
      type: "string",
      description:
        "Best real contact (phone/email/office) for the responsible tier. Seeded contacts are illustrative; prefer Search/Maps-grounded values.",
    },
    tier: {
      type: "integer",
      minimum: 1,
      maximum: 3,
      description: "Escalation tier engaged (1 = ward office, 3 = commissioner).",
    },
    slaHours: {
      type: "integer",
      minimum: 1,
      description:
        "SLA window in hours per CANON (water_leak 24, waste 48, pothole 72, streetlight 96/24-if-live-wire, other 120).",
    },
    reasoning: {
      type: "string",
      description: "Concise justification for the chosen department/tier/SLA.",
    },
    confidence: {
      type: "number",
      minimum: 0,
      maximum: 1,
      description: "Confidence 0-1 in this routing decision.",
    },
    usedGrounding: {
      type: "boolean",
      description:
        "true if a Search/Maps-grounded contact superseded the illustrative KB seed contact.",
    },
  },
  required: [
    "department",
    "contact",
    "tier",
    "slaHours",
    "reasoning",
    "confidence",
    "usedGrounding",
  ],
};

/* ======================================================================== *
 * 3. REFLECTION  (Reflection / Verifier Agent)
 * Re-reads the case facts vs the chosen route and self-corrects mis-routes.
 *
 * DETERMINISM GUARD (hero beat): for the staged "water on road / standing
 * water, no surface crack" case the initial route is pinned to Roads and the
 * reflection MUST flip it to Water Board. If the model ever returns
 * isCorrect=true on that staged case, server code falls back to a
 * deterministic correction so the live self-correction never no-shows.
 * `correctedDepartment` / `correctedTier` are only meaningful when
 * isCorrect === false.
 * ======================================================================== */

/** Typed result of the Reflection/Verifier Agent. */
export interface ReflectionResult {
  /** true → original route stands; false → a correction is supplied below. */
  isCorrect: boolean;
  /** Corrected CANON department name (present only when isCorrect === false). */
  correctedDepartment?: string;
  /** Corrected escalation tier (present only when isCorrect === false). */
  correctedTier?: number;
  /** Why the route was upheld or corrected (logged as a ledger decision). */
  reasoning: string;
}

/** Gemini responseSchema for ReflectionResult. */
export const REFLECTION_SCHEMA: GeminiSchema = {
  type: "object",
  description:
    "Verifier judgment on whether the chosen route is correct, with an optional self-correction.",
  properties: {
    isCorrect: {
      type: "boolean",
      description:
        "true if the existing route is correct; false if it should be re-routed.",
    },
    correctedDepartment: {
      type: "string",
      nullable: true,
      description:
        "Corrected canonical department name. Only set when isCorrect is false (else null/omitted).",
    },
    correctedTier: {
      type: "integer",
      minimum: 1,
      maximum: 3,
      nullable: true,
      description:
        "Corrected escalation tier. Only set when isCorrect is false (else null/omitted).",
    },
    reasoning: {
      type: "string",
      description:
        "Explanation for upholding or correcting the route (e.g. 'standing water with no surface crack indicates a supply leak → Water Board, not Roads').",
    },
  },
  // correctedDepartment/correctedTier are conditional, so only the always-present
  // fields are required.
  required: ["isCorrect", "reasoning"],
};

/* ======================================================================== *
 * 4. PLAN  (Orchestrator / Caseworker)
 * Writes the opening 'plan' decision, then BRANCHES on intake confidence:
 *   intake confidence >= 0.85 → skipDedup = true
 *   intake confidence <  0.60 → needsHumanReview = true (review BEFORE routing)
 * This is a REAL runtime branch, not multi-agent theater.
 * ======================================================================== */

/** Typed result of the Orchestrator's plan step. */
export interface PlanResult {
  /** Ordered list of agent subtasks the Caseworker intends to run. */
  subtasks: string[];
  /** Skip the Dedup Agent (high-confidence intake). */
  skipDedup: boolean;
  /** Send to the human review queue before routing (low-confidence intake). */
  needsHumanReview: boolean;
  /** Why this plan / these branches were chosen (first ledger entry). */
  reasoning: string;
}

/** Gemini responseSchema for PlanResult. */
export const PLAN_SCHEMA: GeminiSchema = {
  type: "object",
  description:
    "Orchestrator plan for a new case, including the confidence-driven dedup/human-review branches.",
  properties: {
    subtasks: {
      type: "array",
      items: { type: "string" },
      description:
        "Ordered agent subtasks to execute, e.g. ['geo','dedup','route','reflect'].",
    },
    skipDedup: {
      type: "boolean",
      description:
        "true to skip the Dedup Agent (set when intake confidence >= 0.85).",
    },
    needsHumanReview: {
      type: "boolean",
      description:
        "true to route to the human review queue before routing (set when intake confidence < 0.6).",
    },
    reasoning: {
      type: "string",
      description: "Justification for the plan and the chosen branches.",
    },
  },
  required: ["subtasks", "skipDedup", "needsHumanReview", "reasoning"],
};
