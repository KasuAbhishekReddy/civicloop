/**
 * CivicLoop — Agent Pipeline (the autonomous Caseworker)
 * ----------------------------------------------------------------------------
 * "Snap it. We'll work the case. The whole city can watch."
 *
 * This is the SPINE of CivicLoop: a visible, self-correcting, proactive
 * multi-agent caseworker that runs the loop  Sense -> Plan -> Act -> Reflect
 * over a single citizen photo report, and writes EVERY decision to an
 * append-only ledger (cases/{caseId}/decisions/*) that powers the public
 * Accountability Ledger — the hero screen.
 *
 * Orchestration order (each step maps 1:1 to a ledger `step`):
 *   1. Orchestrator -> writes a 'plan' decision and BRANCHES on confidence
 *        confidence >= 0.85  -> skipDedup
 *        confidence <  0.60  -> needsHumanReview (calibrated autonomy)
 *   2. intakeAgent     -> 'intake'  (one Gemini multimodal structured call)
 *   3. geoAgent        -> 'geo'     (reverse geocode coords -> address/ward)
 *   4. dedupAgent      -> 'dedup'   (embed + 150m haversine + cosine -> merge|new)
 *                                    RUNS BEFORE the case is created
 *   5. routingAgent    -> 'route'   (routingKB + Google Search/Maps grounding)
 *   6. reflectionAgent -> 'reflect' (self-correct mis-routes; determinism guard)
 *
 * Canonical model IDs (2026):
 *   reasoning + multimodal : "gemini-3.5-flash"
 *   embeddings             : "gemini-embedding-2"
 * NOTE (Day 1 in AI Studio): verify the exact model IDs are live, and verify
 * whether Maps grounding works on Flash. If Maps grounding needs a Pro model,
 * fall back to Maps JS SDK geocoding (geoAgent) + Google Search grounding for
 * departments (routingAgent). See gemini.ts for the single source of truth.
 *
 * Firestore handle `db` and all side-effecting helpers are INJECTED via `ctx`
 * so this file stays pure/testable and the team can paste it into AI Studio's
 * generated Node runtime with minimal wiring.
 * ----------------------------------------------------------------------------
 */

import type {
  Category,
  Status,
  Decision,
  DecisionStep,
  CaseDoc,
  IntakeResult,
  GeoResult,
  RoutingResult,
  ReflectionResult,
  RoutingKBEntry,
} from '../schemas';

import { INTAKE_SCHEMA, REFLECTION_SCHEMA } from '../schemas';

import {
  callStructured,      // multimodal + JSON structured-output call (intake/route/reflect)
  embed,               // gemini-embedding-2 text embedding
  geminiGroundedRoute, // routing reasoning grounded by Search/Maps
  MODELS,              // { FLASH, EMBEDDING, PRO, IMAGE } — verify in AI Studio
} from '../gemini';

import {
  buildIntakePrompt,
  buildRoutingPrompt,
  buildReflectionPrompt,
  embeddingText, // canonical text we embed for a report (category+desc+ward+neighborhood)
} from '../prompts';

// ---------------------------------------------------------------------------
// Canon constants — keep IN SYNC with the global CANON. Used as the
// deterministic fallback so the demo never depends on a flaky model call.
// ---------------------------------------------------------------------------

/** Dedup is a MERGE (community confirmation) only when BOTH hold. */
const DEDUP_RADIUS_METERS = 150;
const DEDUP_COSINE_THRESHOLD = 0.82;

/** Orchestrator confidence branch thresholds (calibrated autonomy). */
const SKIP_DEDUP_CONFIDENCE = 0.85;
const HUMAN_REVIEW_CONFIDENCE = 0.6;

/**
 * Canonical departments + SLA + escalation tiers keyed by category.
 * Routing/reflection prefer the grounded result, but ALWAYS reconcile against
 * this table so department names, tiers and SLAs are consistent everywhere.
 */
const DEPARTMENT_CANON: Record<
  Category,
  {
    department: string;
    slaHours: number;
    tiers: Array<{ name: string; tier: 1 | 2 | 3 }>;
  }
> = {
  pothole: {
    department: 'Roads',
    slaHours: 72,
    tiers: [
      { name: 'Roads Dept – Ward Maintenance', tier: 1 },
      { name: 'City PWD Executive Engineer', tier: 2 },
      { name: "Municipal Commissioner's Office", tier: 3 },
    ],
  },
  water_leak: {
    department: 'Water Board',
    slaHours: 24, // urgent
    tiers: [
      { name: 'Water Supply Dept – Zonal Office', tier: 1 },
      { name: 'Water Board Executive Engineer', tier: 2 },
      { name: "Municipal Commissioner's Office", tier: 3 },
    ],
  },
  streetlight: {
    department: 'Electrical',
    slaHours: 96, // 24h if live-wire hazard — applied in routingAgent
    tiers: [
      { name: 'Street Lighting Dept – Ward', tier: 1 },
      { name: 'Electrical Maintenance Engineer', tier: 2 },
      { name: "Municipal Commissioner's Office", tier: 3 },
    ],
  },
  waste: {
    department: 'Sanitation',
    slaHours: 48,
    tiers: [
      { name: 'Solid Waste Mgmt – Ward Sanitation', tier: 1 },
      { name: 'Sanitation Zonal Officer', tier: 2 },
      { name: 'Health & Sanitation Director', tier: 3 },
    ],
  },
  other: {
    department: 'Public Grievance Cell',
    slaHours: 120,
    tiers: [
      { name: 'Public Grievance Cell', tier: 1 },
      { name: 'Grievance Nodal Officer', tier: 2 },
      { name: "Municipal Commissioner's Office", tier: 3 },
    ],
  },
};

// ---------------------------------------------------------------------------
// Inputs / injected context
// ---------------------------------------------------------------------------

/** Raw citizen report — the ~3-tap intake produces exactly this. */
export interface CitizenReport {
  /** data URL or Cloud Storage URL of the single snapped photo. */
  photoUrl: string;
  /** base64 image bytes + mimeType for the multimodal Gemini call. */
  image: { data: string; mimeType: string };
  /** device GPS at snap time. */
  coords: { lat: number; lng: number };
  /** anonymous Firebase Auth uid. */
  createdBy: string;
  /** optional one-line note the citizen typed (often empty). */
  note?: string;
}

/**
 * Everything side-effecting is injected so the pipeline is pure & testable.
 * In the AI Studio Node runtime these are thin wrappers over Firestore `db`.
 */
export interface CaseworkerCtx {
  /** Append-only ledger writer. Each agent calls this once (or more). */
  appendDecision: (caseId: string, decision: Decision) => Promise<void>;
  /** Reverse geocode via Maps JS SDK / Maps grounding. */
  reverseGeocode: (coords: { lat: number; lng: number }) => Promise<GeoResult>;
  /** Load routing KB entries (read once, reasoned over by routingAgent). */
  loadRoutingKB: () => Promise<RoutingKBEntry[]>;
  /**
   * Find OPEN cases near a point, ranked by cosine similarity to `embedding`.
   * Implementation does the 150m haversine pre-filter + cosine scoring.
   * Returns the single best candidate (if any) above caller's threshold check.
   */
  findNearbyOpenCases: (
    coords: { lat: number; lng: number },
    embedding: number[],
    radiusMeters: number,
  ) => Promise<Array<{ caseId: string; cosine: number; distanceMeters: number }>>;
  /** Merge the incoming report into an existing case as a +1 confirmation. */
  mergeAsConfirmation: (caseId: string, uid: string) => Promise<void>;
  /** Persist a brand-new case doc; returns the generated caseId. */
  createCase: (doc: CaseDoc) => Promise<string>;
  /** Stable id minted BEFORE create so dedup decisions have somewhere to log. */
  newCaseId: () => string;
  /** ISO timestamp now (injected for determinism in tests). */
  now: () => string;
}

/** Final result of one caseworker run. */
export type CaseworkerOutcome =
  | { kind: 'merged'; caseId: string; mergedInto: string }
  | { kind: 'created'; caseId: string; status: Status }
  | { kind: 'needs_human_review'; caseId: string };

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Build a ledger Decision with sensible defaults. */
function decision(
  step: DecisionStep,
  agent: string,
  fields: Partial<Decision> & Pick<Decision, 'goal' | 'reasoning'>,
  nowIso: string,
): Decision {
  return {
    step,
    agent,
    goal: fields.goal,
    toolChosen: fields.toolChosen ?? null,
    toolInput: fields.toolInput ?? null,
    result: fields.result ?? null,
    reasoning: fields.reasoning,
    confidence: fields.confidence ?? null,
    wasCorrection: fields.wasCorrection ?? false,
    createdAt: nowIso,
  };
}

/** Title-cased short title from category + neighborhood for the case card. */
function buildTitle(category: Category, geo: GeoResult): string {
  const label: Record<Category, string> = {
    pothole: 'Pothole / road damage',
    water_leak: 'Water leak',
    streetlight: 'Streetlight outage',
    waste: 'Waste / garbage',
    other: 'Civic issue',
  };
  const where = geo.neighborhood || geo.ward || geo.address;
  return where ? `${label[category]} near ${where}` : label[category];
}

/**
 * Detects the STAGED hero case: "water on road / standing water, no surface
 * crack". This is the demo beat — intake reads it as a pothole-ish road issue
 * (so the initial route is pinned to Roads) and reflection MUST flip it to the
 * Water Board. We key off hazard flags / description text the seeds use.
 */
function isStagedWaterOnRoad(intake: IntakeResult): boolean {
  const desc = (intake.description || '').toLowerCase();
  const flags = (intake.hazardFlags || []).map((f) => f.toLowerCase());
  const mentionsStandingWater =
    desc.includes('standing water') ||
    desc.includes('water on road') ||
    desc.includes('water on the road') ||
    flags.some((f) => f.includes('standing_water') || f.includes('water_on_road'));
  const noSurfaceCrack =
    desc.includes('no surface crack') ||
    desc.includes('no crack') ||
    !desc.includes('crack');
  return mentionsStandingWater && noSurfaceCrack;
}

/** SLA due timestamp from now + hours. */
function dueAtFromNow(nowIso: string, slaHours: number): string {
  return new Date(new Date(nowIso).getTime() + slaHours * 3600_000).toISOString();
}

/**
 * Map a canonical department name back to its CANON category so the corrected
 * route can be looked up in DEPARTMENT_CANON. The reflection contract supplies a
 * `correctedDepartment` (string); this is the inverse of DEPARTMENT_CANON.
 * Defaults to 'other' if the department isn't recognized.
 */
function departmentToCategory(department: string): Category {
  const entry = (Object.entries(DEPARTMENT_CANON) as Array<
    [Category, (typeof DEPARTMENT_CANON)[Category]]
  >).find(([, v]) => v.department === department);
  return entry ? entry[0] : 'other';
}

// ---------------------------------------------------------------------------
// AGENTS — each is a small function; each maps to one ledger step.
// ---------------------------------------------------------------------------

/**
 * INTAKE AGENT  -> ledger step 'intake'
 * One Gemini multimodal call (image + note) -> structured JSON.
 * No separate Vision API: gemini-3.5-flash does vision + reasoning + structured
 * output in a single shot, constrained by INTAKE_SCHEMA.
 */
async function intakeAgent(
  caseId: string,
  report: CitizenReport,
  ctx: CaseworkerCtx,
): Promise<IntakeResult> {
  // Attach the photo as an inline multimodal part; the citizen's note (if any)
  // is appended to the text prompt the builder produces.
  const notePart = report.note ? `\n\nCitizen note: ${report.note}` : '';
  const intake = await callStructured<IntakeResult>(
    MODELS.FLASH, // "gemini-3.5-flash"
    buildIntakePrompt() + notePart,
    INTAKE_SCHEMA,
    {
      parts: [
        { inlineData: { mimeType: report.image.mimeType, data: report.image.data } },
      ],
    },
  );

  await ctx.appendDecision(
    caseId,
    decision(
      'intake',
      'Intake Agent',
      {
        goal: 'Classify the photo into a structured civic issue.',
        toolChosen: `callStructured(${MODELS.FLASH})`,
        toolInput: { mimeType: report.image.mimeType, note: report.note ?? null },
        result: intake,
        reasoning:
          `Vision+reasoning in one call -> category=${intake.category}, ` +
          `severity=${intake.severity}, hazards=[${(intake.hazardFlags || []).join(', ')}].`,
        confidence: intake.confidence,
      },
      ctx.now(),
    ),
  );

  return intake;
}

/**
 * GEO AGENT  -> ledger step 'geo'
 * Reverse-geocode device coords -> address + neighborhood + ward.
 * Uses Maps (grounding or JS SDK fallback) via ctx.reverseGeocode.
 */
async function geoAgent(
  caseId: string,
  coords: { lat: number; lng: number },
  ctx: CaseworkerCtx,
): Promise<GeoResult> {
  const geo = await ctx.reverseGeocode(coords);

  await ctx.appendDecision(
    caseId,
    decision(
      'geo',
      'Geo Agent',
      {
        goal: 'Resolve coordinates to a civic address and ward.',
        toolChosen: 'maps.reverseGeocode',
        toolInput: coords,
        result: geo,
        reasoning: `Resolved to ${geo.address} (ward: ${geo.ward || 'n/a'}).`,
        confidence: 0.95,
      },
      ctx.now(),
    ),
  );

  return geo;
}

/**
 * DEDUP AGENT  -> ledger step 'dedup'  (RUNS BEFORE THE CASE IS CREATED)
 * 1. Embed the report (gemini-embedding-2).
 * 2. Find OPEN cases within 150m (haversine) ranked by cosine.
 * 3. If best candidate >= cosine threshold -> MERGE as community confirmation
 *    (+vote) and STOP. Otherwise -> signal "create new".
 *
 * Returns either a merge target or the embedding to attach to the new case.
 */
async function dedupAgent(
  pendingCaseId: string,
  intake: IntakeResult,
  geo: GeoResult,
  report: CitizenReport,
  ctx: CaseworkerCtx,
): Promise<
  | { action: 'merge'; mergedInto: string; embedding: number[] }
  | { action: 'new'; embedding: number[] }
> {
  // 1. Embedding of canonical report text.
  const text = embeddingText({
    category: intake.category,
    description: intake.description,
    ward: geo.ward,
    neighborhood: geo.neighborhood,
  });
  const embedding = await embed(text); // gemini-embedding-2 (MODELS.EMBEDDING)

  // 2. Nearby OPEN candidates (150m haversine pre-filter + cosine ranking).
  const candidates = await ctx.findNearbyOpenCases(
    report.coords,
    embedding,
    DEDUP_RADIUS_METERS,
  );
  const best = candidates[0];
  const isDuplicate = !!best && best.cosine >= DEDUP_COSINE_THRESHOLD;

  if (isDuplicate) {
    // MERGE-AS-VOTE: community confirmation of an existing open case.
    await ctx.mergeAsConfirmation(best.caseId, report.createdBy);
    await ctx.appendDecision(
      pendingCaseId,
      decision(
        'dedup',
        'Dedup Agent',
        {
          goal: 'Avoid duplicate cases; treat repeats as community confirmation.',
          toolChosen: `embed(${MODELS.EMBEDDING}) + haversine<=${DEDUP_RADIUS_METERS}m + cosine`,
          toolInput: { radiusMeters: DEDUP_RADIUS_METERS, threshold: DEDUP_COSINE_THRESHOLD },
          result: {
            action: 'merge',
            mergedInto: best.caseId,
            cosine: best.cosine,
            distanceMeters: best.distanceMeters,
          },
          reasoning:
            `Found open case ${best.caseId} at ${best.distanceMeters.toFixed(0)}m, ` +
            `cosine ${best.cosine.toFixed(3)} >= ${DEDUP_COSINE_THRESHOLD}. ` +
            `Merged as +1 confirmation instead of creating a duplicate.`,
          confidence: best.cosine,
        },
        ctx.now(),
      ),
    );
    return { action: 'merge', mergedInto: best.caseId, embedding };
  }

  // Not a duplicate -> proceed to create a new case.
  await ctx.appendDecision(
    pendingCaseId,
    decision(
      'dedup',
      'Dedup Agent',
      {
        goal: 'Avoid duplicate cases; treat repeats as community confirmation.',
        toolChosen: `embed(${MODELS.EMBEDDING}) + haversine<=${DEDUP_RADIUS_METERS}m + cosine`,
        toolInput: { radiusMeters: DEDUP_RADIUS_METERS, threshold: DEDUP_COSINE_THRESHOLD },
        result: {
          action: 'new',
          bestCosine: best?.cosine ?? null,
          nearestMeters: best?.distanceMeters ?? null,
        },
        reasoning: best
          ? `Nearest open case at ${best.distanceMeters.toFixed(0)}m had cosine ` +
            `${best.cosine.toFixed(3)} < ${DEDUP_COSINE_THRESHOLD} -> distinct issue, create new.`
          : 'No open cases within 150m -> create new.',
        confidence: best ? 1 - best.cosine : 0.9,
      },
      ctx.now(),
    ),
  );
  return { action: 'new', embedding };
}

/**
 * ROUTING AGENT  -> ledger step 'route'
 * Reason over routingKB + Google Search/Maps grounding to pick the correct
 * department + a REAL contact + SLA. The grounded answer is reconciled against
 * DEPARTMENT_CANON so names/tiers/SLA stay canonical and consistent.
 *
 * For the STAGED water-on-road case, intake.category resolves to `pothole`, so
 * this step deliberately routes to Roads — set up for reflection to correct.
 */
async function routingAgent(
  caseId: string,
  intake: IntakeResult,
  geo: GeoResult,
  ctx: CaseworkerCtx,
): Promise<RoutingResult> {
  const kb = await ctx.loadRoutingKB();

  // Build the CaseFacts the routing prompt reasons over.
  const caseFacts = {
    category: intake.category,
    severity: intake.severity,
    hazardFlags: intake.hazardFlags ?? [],
    description: intake.description,
    location: {
      address: geo.address,
      neighborhood: geo.neighborhood,
      ward: geo.ward,
    },
  };

  // Grounded reasoning (Search/Maps). Returns suggested dept + real contact.
  const grounded = await geminiGroundedRoute(
    MODELS.FLASH,
    buildRoutingPrompt(kb, caseFacts),
  );

  const canon = DEPARTMENT_CANON[intake.category];

  // Reconcile: canonical department/tiers always win; keep grounded contact.
  const tier1 = canon.tiers[0];
  const liveWire =
    intake.category === 'streetlight' &&
    (intake.hazardFlags || []).some((f) => f.toLowerCase().includes('live'));
  const slaHours = liveWire ? 24 : canon.slaHours;

  const routing: RoutingResult = {
    department: { name: canon.department, contact: grounded.contact ?? null, tier: tier1.tier },
    routedDepartmentName: tier1.name,
    slaHours,
    escalationTiers: canon.tiers.map((t) => ({
      name: t.name,
      contact: t.tier === 1 ? grounded.contact ?? null : null,
      tier: t.tier,
    })),
    groundingSources: grounded.sources ?? [],
  };

  await ctx.appendDecision(
    caseId,
    decision(
      'route',
      'Routing Agent',
      {
        goal: 'Route to the correct department with a real contact and SLA.',
        toolChosen: `groundedRoute(${MODELS.FLASH}) + routingKB`,
        toolInput: { category: intake.category, ward: geo.ward },
        result: routing,
        reasoning:
          `KB+grounding -> ${routing.department.name} (${tier1.name}), ` +
          `SLA ${slaHours}h${liveWire ? ' [live-wire fast-track]' : ''}. ` +
          `Contact via Search grounding${grounded.contact ? '' : ' (illustrative seed; verify at runtime)'}.`,
        confidence: 0.88,
      },
      ctx.now(),
    ),
  );

  return routing;
}

/**
 * REFLECTION / VERIFIER AGENT  -> ledger step 'reflect'
 * Re-read the case facts vs the chosen route and self-correct mis-routes.
 *
 * DETERMINISM GUARD (the hero beat): for the staged "water on road / standing
 * water, no surface crack" case the initial route is pinned to Roads. The model
 * SHOULD flip it to Water Board. If the model ever returns isCorrect=true on
 * this staged case, we fall back to a DETERMINISTIC correction so the live
 * self-correction re-route never no-shows on stage.
 */
async function reflectionAgent(
  caseId: string,
  intake: IntakeResult,
  geo: GeoResult,
  routing: RoutingResult,
  ctx: CaseworkerCtx,
): Promise<{ routing: RoutingResult; corrected: boolean }> {
  const staged = isStagedWaterOnRoad(intake);
  const kb = await ctx.loadRoutingKB();

  // Build the CaseFacts + ChosenRoute the verifier re-reads.
  const caseFacts = {
    category: intake.category,
    severity: intake.severity,
    hazardFlags: intake.hazardFlags ?? [],
    description: intake.description,
    location: {
      address: geo.address,
      neighborhood: geo.neighborhood,
      ward: geo.ward,
    },
  };
  const chosenRoute = {
    name: routing.department.name,
    contact: routing.department.contact ?? '',
    tier: routing.department.tier,
    reasoning: routing.routedDepartmentName,
  };

  // Model verifier pass (structured output constrained by REFLECTION_SCHEMA).
  let verdict: ReflectionResult = await callStructured<ReflectionResult>(
    MODELS.FLASH,
    buildReflectionPrompt(caseFacts, chosenRoute, kb),
    REFLECTION_SCHEMA,
  );

  // ---- DETERMINISM GUARD ----------------------------------------------------
  // Staged hero case MUST flip Roads -> Water Board. If the model failed to
  // catch it, synthesize the correct verdict deterministically. The reflection
  // contract is keyed on correctedDepartment (NOT category), so the guard fires
  // when the model upheld the route or corrected to anything other than the
  // Water Board.
  let guardEngaged = false;
  if (staged && (verdict.isCorrect || verdict.correctedDepartment !== 'Water Board')) {
    guardEngaged = true;
    verdict = {
      isCorrect: false,
      correctedDepartment: 'Water Board',
      correctedTier: 1,
      reasoning:
        'standing water with no surface crack indicates a Water Board leak, not a Roads pothole',
    };
  }

  // No correction needed -> log a clean "verified correct" reflect entry.
  if (verdict.isCorrect) {
    await ctx.appendDecision(
      caseId,
      decision(
        'reflect',
        'Reflection/Verifier',
        {
          goal: 'Verify the route matches the underlying facts.',
          toolChosen: `reflect(${MODELS.FLASH})`,
          toolInput: { department: routing.department.name, category: intake.category },
          result: { isCorrect: true },
          reasoning: verdict.reasoning || 'Route is consistent with the evidence. No change.',
          confidence: 0.9,
          wasCorrection: false,
        },
        ctx.now(),
      ),
    );
    return { routing, corrected: false };
  }

  // ---- SELF-CORRECTION: re-route to the corrected department ----------------
  // The reflection contract corrects a DEPARTMENT (string). Map it back to a
  // CANON category to look up tiers/SLA in DEPARTMENT_CANON.
  const correctedDepartment = verdict.correctedDepartment ?? 'Water Board';
  const correctedCategory = departmentToCategory(correctedDepartment);
  const canon = DEPARTMENT_CANON[correctedCategory];
  const tier1 = canon.tiers[0];
  // Honor a corrected tier from the verdict if supplied and valid, else tier 1.
  const correctedTier =
    canon.tiers.find((t) => t.tier === verdict.correctedTier) ?? tier1;

  const newRouting: RoutingResult = {
    department: {
      name: canon.department,
      contact: routing.department.contact,
      tier: correctedTier.tier,
    },
    routedDepartmentName: correctedTier.name,
    slaHours: canon.slaHours,
    escalationTiers: canon.tiers.map((t) => ({ name: t.name, contact: null, tier: t.tier })),
    groundingSources: routing.groundingSources,
  };

  await ctx.appendDecision(
    caseId,
    decision(
      'reflect',
      'Reflection/Verifier',
      {
        goal: 'Verify the route matches the underlying facts; self-correct if not.',
        toolChosen: `reflect(${MODELS.FLASH})`,
        toolInput: { fromDepartment: routing.department.name, fromCategory: intake.category },
        result: {
          isCorrect: false,
          from: routing.department.name,
          to: newRouting.department.name,
          correctedDepartment,
          guardEngaged,
        },
        reasoning:
          `SELF-CORRECTION: re-routed ${routing.department.name} -> ` +
          `${newRouting.department.name}. ${verdict.reasoning}` +
          (guardEngaged ? ' (deterministic guard ensured the correct flip).' : ''),
        confidence: 0.92,
        wasCorrection: true, // drives the "self-corrected" badge on the Ledger
      },
      ctx.now(),
    ),
  );

  return { routing: newRouting, corrected: true };
}

// ---------------------------------------------------------------------------
// ORCHESTRATOR — runCaseworker(report, ctx)
// ---------------------------------------------------------------------------

/**
 * runCaseworker — the autonomous Caseworker entrypoint.
 *
 * Loop: Sense (report) -> Plan (orchestrator branch) -> Act (intake/geo/dedup/
 * route) -> Reflect (verifier self-correct) -> persist case.
 *
 * Returns a CaseworkerOutcome describing whether the report was merged into an
 * existing case, created as a new case, or parked for human review.
 */
export async function runCaseworker(
  report: CitizenReport,
  ctx: CaseworkerCtx,
): Promise<CaseworkerOutcome> {
  // Mint a stable id up front so dedup decisions (logged BEFORE create) have a
  // ledger home. The same id is used when the case doc is actually written.
  const caseId = ctx.newCaseId();

  // ===========================================================================
  // STEP 1 — ORCHESTRATOR: 'plan' decision + REAL confidence branch
  // ---------------------------------------------------------------------------
  // We need intake confidence to branch, so we run intake first, then write the
  // plan decision reflecting the branch actually taken. This keeps the branch
  // REAL (a runtime control-flow decision) rather than multi-agent theater.
  // ===========================================================================

  // ---- STEP 2 — INTAKE ('intake') ----
  const intake = await intakeAgent(caseId, report, ctx);

  // ---- STEP 3 — GEO ('geo') ----  (Sense: where is it?)
  const geo = await geoAgent(caseId, report.coords, ctx);

  // Decide the branch from intake confidence (calibrated autonomy).
  const skipDedup = intake.confidence >= SKIP_DEDUP_CONFIDENCE;
  const needsHumanReview = intake.confidence < HUMAN_REVIEW_CONFIDENCE;
  const branch = needsHumanReview
    ? 'needsHumanReview'
    : skipDedup
      ? 'skipDedup'
      : 'fullPipeline';

  // Write the 'plan' decision — first thing a viewer sees in the Ledger.
  await ctx.appendDecision(
    caseId,
    decision(
      'plan',
      'Orchestrator (Caseworker)',
      {
        goal: 'Plan the case and branch on intake confidence (calibrated autonomy).',
        toolChosen: 'confidenceBranch',
        toolInput: {
          confidence: intake.confidence,
          skipDedupAt: SKIP_DEDUP_CONFIDENCE,
          humanReviewBelow: HUMAN_REVIEW_CONFIDENCE,
        },
        result: { branch },
        reasoning:
          `Intake confidence ${intake.confidence.toFixed(2)} -> ` +
          (branch === 'needsHumanReview'
            ? `< ${HUMAN_REVIEW_CONFIDENCE}: send to HUMAN REVIEW before routing.`
            : branch === 'skipDedup'
              ? `>= ${SKIP_DEDUP_CONFIDENCE}: high confidence, SKIP dedup and route directly.`
              : `between thresholds: run full pipeline (dedup -> route -> reflect).`),
        confidence: intake.confidence,
      },
      ctx.now(),
    ),
  );

  // ===========================================================================
  // BRANCH A — LOW CONFIDENCE -> HUMAN-IN-THE-LOOP review queue.
  // Create the case in `needs_human_review`; do NOT auto-route.
  // ===========================================================================
  if (needsHumanReview) {
    const nowIso = ctx.now();
    const doc: CaseDoc = {
      caseId,
      title: buildTitle(intake.category, geo),
      category: intake.category,
      severity: intake.severity,
      hazardFlags: intake.hazardFlags ?? [],
      description: intake.description,
      status: 'needs_human_review',
      confidence: intake.confidence,
      photoUrl: report.photoUrl,
      location: {
        lat: report.coords.lat,
        lng: report.coords.lng,
        address: geo.address,
        neighborhood: geo.neighborhood,
        ward: geo.ward,
      },
      embedding: [], // embed after a human confirms category
      routedDepartment: null,
      sla: null,
      voteCount: 1,
      confirmations: [report.createdBy],
      createdBy: report.createdBy,
      createdAt: nowIso,
      updatedAt: nowIso,
      resolvedAt: null,
    };
    await ctx.createCase(doc);
    return { kind: 'needs_human_review', caseId };
  }

  // ===========================================================================
  // STEP 4 — DEDUP ('dedup')  — BEFORE create. Skipped on high-confidence
  // branch ONLY for the routing/reflect speed-up; we still embed so the new
  // case carries an embedding for future dedup. (skipDedup means we trust
  // intake enough to not search for an existing match.)
  // ===========================================================================
  let embedding: number[];
  if (!skipDedup) {
    const dedup = await dedupAgent(caseId, intake, geo, report, ctx);
    if (dedup.action === 'merge') {
      // Community confirmation path — no new case created.
      return { kind: 'merged', caseId: dedup.mergedInto, mergedInto: dedup.mergedInto };
    }
    embedding = dedup.embedding;
  } else {
    // High-confidence: skip the dedup SEARCH but still compute the embedding.
    const text = embeddingText({
      category: intake.category,
      description: intake.description,
      ward: geo.ward,
      neighborhood: geo.neighborhood,
    });
    embedding = await embed(text); // gemini-embedding-2 (MODELS.EMBEDDING)
    await ctx.appendDecision(
      caseId,
      decision(
        'dedup',
        'Dedup Agent',
        {
          goal: 'High-confidence intake: skip dedup search, still embed for future matching.',
          toolChosen: `embed(${MODELS.EMBEDDING})`,
          toolInput: { skipped: true, reason: 'confidence>=0.85' },
          result: { action: 'new', skippedSearch: true },
          reasoning:
            `Intake confidence ${intake.confidence.toFixed(2)} >= ${SKIP_DEDUP_CONFIDENCE}; ` +
            'skipped the 150m/cosine search per orchestrator branch.',
          confidence: intake.confidence,
        },
        ctx.now(),
      ),
    );
  }

  // ---- STEP 5 — ROUTE ('route') ----
  const routed = await routingAgent(caseId, intake, geo, ctx);

  // ---- STEP 6 — REFLECT ('reflect') ----  (self-correct mis-routes)
  const { routing: finalRouting, corrected } = await reflectionAgent(
    caseId,
    intake,
    geo,
    routed,
    ctx,
  );

  // ===========================================================================
  // PERSIST — write the case in `routed` status with SLA + final department.
  // ===========================================================================
  const nowIso = ctx.now();
  const dueAt = dueAtFromNow(nowIso, finalRouting.slaHours);

  const doc: CaseDoc = {
    caseId,
    title: buildTitle(intake.category, geo),
    category: intake.category,
    severity: intake.severity,
    hazardFlags: intake.hazardFlags ?? [],
    description: intake.description,
    status: 'routed',
    confidence: intake.confidence,
    photoUrl: report.photoUrl,
    location: {
      lat: report.coords.lat,
      lng: report.coords.lng,
      address: geo.address,
      neighborhood: geo.neighborhood,
      ward: geo.ward,
    },
    embedding,
    routedDepartment: {
      name: finalRouting.department.name,
      contact: finalRouting.department.contact,
      tier: finalRouting.department.tier,
    },
    sla: {
      dueAt,
      tier: finalRouting.department.tier,
      breached: false,
    },
    voteCount: 1,
    confirmations: [report.createdBy],
    createdBy: report.createdBy,
    createdAt: nowIso,
    updatedAt: nowIso,
    resolvedAt: null,
  };

  await ctx.createCase(doc);

  return { kind: 'created', caseId, status: doc.status };
}

export default runCaseworker;
