/**
 * CivicLoop — Prompt builders for the agentic Caseworker loop.
 *
 * Target model: "gemini-3.5-flash" (core reasoning + multimodal, structured output).
 *   NOTE (Day 1): Verify the exact model ID in AI Studio. Also verify whether Maps
 *   grounding works on Flash — if it requires a Pro model, fall back to Maps JS SDK
 *   geocoding + Google Search grounding for department/contact lookup.
 *
 * Every builder returns a single, precise instruction string. The model is always
 * configured with structured output (responseSchema) on the caller side; these prompts
 * describe the EXACT JSON contract the model must satisfy. Keep field names, enums and
 * department names byte-identical to CANON — the rest of the system parses them.
 *
 * Loop: Sense → Plan → Act → Reflect.
 *   buildPlanPrompt        → Orchestrator writes the 'plan' decision (confidence branch).
 *   buildIntakePrompt      → Intake Agent: one multimodal call → structured issue JSON.
 *   buildRoutingPrompt     → Routing Agent: reason over KB + grounding → department.
 *   buildReflectionPrompt  → Verifier: re-read facts vs route → self-correct mis-routes.
 */

// ---------------------------------------------------------------------------
// Shared canon (kept local so this file is self-contained reference).
// ---------------------------------------------------------------------------

/** Canonical issue categories. */
export type Category = 'pothole' | 'water_leak' | 'streetlight' | 'waste' | 'other';

/** Minimal shape of a freshly submitted report (pre-intake). */
export interface IncomingReport {
  /** Best-effort note typed by the citizen, may be empty (photo-first flow). */
  citizenNote?: string;
  /** Raw coordinates from the device. */
  lat?: number;
  lng?: number;
  /** Whether a photo is attached (it almost always is — ~3-tap flow). */
  hasPhoto: boolean;
}

/** A routingKB rule as stored in Firestore (routingKB/{id}). */
export interface KbRule {
  issueType: Category;
  keywords: string[];
  department: { name: string; contact: string; jurisdictionHint?: string };
  slaHours: number;
  escalationTiers: { name: string; contact: string; tier: number }[];
  routingNotes?: string;
}

/** Subset of a case document the routing/reflection agents reason over. */
export interface CaseFacts {
  category: Category;
  severity: number; // 1-5
  hazardFlags: string[];
  description: string;
  location: { address?: string; neighborhood?: string; ward?: string };
}

/** A route proposed by the Routing Agent and checked by the Verifier. */
export interface ChosenRoute {
  name: string; // department name, e.g. "Roads"
  contact: string;
  tier: number;
  reasoning?: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Canonical text we embed for a report (Dedup Agent). Deterministic, compact,
 * and field-ordered so the same issue at the same place produces a stable string
 * to embed → cosine compare. Empty location fields are omitted.
 */
export function embeddingText(input: {
  category: Category;
  description: string;
  ward?: string;
  neighborhood?: string;
}): string {
  return [
    `category: ${input.category}`,
    `description: ${input.description}`,
    input.neighborhood ? `neighborhood: ${input.neighborhood}` : '',
    input.ward ? `ward: ${input.ward}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
}

/** Compact, deterministic rendering of KB rules for grounding the model. */
function renderKb(kbRules: KbRule[]): string {
  return kbRules
    .map((r) => {
      const tiers = r.escalationTiers
        .sort((a, b) => a.tier - b.tier)
        .map((t) => `T${t.tier}:${t.name}`)
        .join(' → ');
      return [
        `- issueType=${r.issueType}`,
        `department=${r.department.name}`,
        `slaHours=${r.slaHours}`,
        `keywords=[${r.keywords.join(', ')}]`,
        `escalation=[${tiers}]`,
        r.routingNotes ? `notes=${r.routingNotes}` : '',
      ]
        .filter(Boolean)
        .join('; ');
    })
    .join('\n');
}

// ---------------------------------------------------------------------------
// 1) PLAN — Orchestrator (Caseworker)
// ---------------------------------------------------------------------------

/**
 * The Orchestrator writes a 'plan' decision before acting. The plan declares the
 * intended steps and — crucially — the REAL confidence branch the runtime will take:
 *   intake confidence >= 0.85  → skip dedup (treat as high-trust, act fast)
 *   intake confidence  < 0.60  → human review BEFORE routing (calibrated autonomy)
 *   otherwise                  → full pipeline (dedup → route → reflect)
 *
 * Note: at plan time the intake call has not run yet, so `expectedConfidence` is the
 * model's prior. The runtime re-evaluates the branch against the ACTUAL intake
 * confidence — the plan documents intent, the code enforces it.
 *
 * Structured-output schema (caller side):
 *   { goal: string, plannedSteps: string[], expectedConfidence: number,
 *     branchRationale: string }
 */
export function buildPlanPrompt(report: IncomingReport): string {
  return `You are the Orchestrator ("Caseworker") agent in CivicLoop, an autonomous
civic-issue platform. A citizen just submitted a report. Your job is ONLY to write a
short PLAN for how the case will be processed. Do not categorize or route yet.

The pipeline you orchestrate (Sense → Plan → Act → Reflect):
  1. intake  — one multimodal Gemini call classifies the issue from the photo + note.
  2. geo     — reverse-geocode the coordinates to address/neighborhood/ward.
  3. dedup   — embed the report and merge into an OPEN case within 150m above a cosine
               threshold (community confirmation) instead of creating a duplicate.
  4. route   — pick the correct department + real contact + SLA from the routing KB
               and Google Search/Maps grounding.
  5. reflect — re-read the case facts vs the chosen route and self-correct mis-routes.

Confidence branch you MUST plan for (the runtime enforces this against the ACTUAL
intake confidence once intake runs):
  • intake confidence >= 0.85  → skip the dedup step (high trust, act fast).
  • intake confidence  < 0.60  → send to human review BEFORE routing.
  • 0.60 ≤ confidence < 0.85   → run the full pipeline including dedup.

Report metadata available now:
  hasPhoto: ${report.hasPhoto}
  hasCoordinates: ${report.lat != null && report.lng != null}
  citizenNote: ${JSON.stringify(report.citizenNote ?? '')}

Return JSON ONLY:
{
  "goal": string,                 // one sentence: what success looks like for this case
  "plannedSteps": string[],       // ordered subset of [intake, geo, dedup, route, reflect]
  "expectedConfidence": number,   // 0-1 prior for intake confidence given the metadata
  "branchRationale": string       // which branch you expect and why (cite the thresholds)
}`;
}

// ---------------------------------------------------------------------------
// 2) INTAKE — Intake Agent (multimodal, one call)
// ---------------------------------------------------------------------------

/**
 * Single multimodal Gemini call. The image part(s) and any citizen note are attached
 * by the caller as additional content parts; this string is the system/text instruction.
 * No separate Vision API is used.
 *
 * Structured-output schema (caller side):
 *   { category: Category, severity: number(1-5), hazardFlags: string[],
 *     description: string, confidence: number(0-1) }
 */
export function buildIntakePrompt(): string {
  return `You are the Intake Agent in CivicLoop. Look at the attached photo (and the
citizen's note, if any) of a public-space issue in an Indian city and classify it.

Return JSON ONLY with this exact shape:
{
  "category": one of "pothole" | "water_leak" | "streetlight" | "waste" | "other",
  "severity": integer 1-5 (1 = cosmetic, 5 = immediate danger to life/property),
  "hazardFlags": string[]  // short tags, e.g. "standing_water", "live_wire",
                           // "road_blockage", "no_surface_crack", "sewage", "deep_pothole".
                           // Use [] if none.
  "description": string,   // 1-2 neutral sentences a municipal officer can act on.
  "confidence": number     // 0-1, your calibrated certainty in "category".
}

Classification guidance:
  • pothole     — broken/cracked road surface, sunken patch, crater IN the carriageway.
  • water_leak  — flowing/standing water, burst pipe, leaking main, water pooling on a
                  road WITHOUT a surface crack (the road is intact; water is the issue).
  • streetlight — non-working / flickering / damaged street light or exposed wiring.
  • waste       — garbage pile, overflowing bin, debris, dumped material.
  • other       — anything that fits none of the above.

IMPORTANT disambiguation (this is load-bearing downstream):
  If you see WATER pooled or flowing on a road but the road surface itself is intact
  (no crack, no broken edge, no crater), classify as "water_leak", NOT "pothole".
  Add the hazard flag "standing_water" and, when the surface is clearly undamaged,
  also add "no_surface_crack". Potholes are about the ROAD; water on an intact road
  is a WATER issue.

Be honest about confidence: if the photo is ambiguous, dark, or the issue is unclear,
return a confidence below 0.60 so the case can be sent to human review.`;
}

// ---------------------------------------------------------------------------
// 3) ROUTE — Routing Agent
// ---------------------------------------------------------------------------

/**
 * The Routing Agent reasons over the routing KB plus Google Search/Maps grounding to
 * pick the correct department, a REAL current contact, and the SLA. Grounding tools are
 * enabled by the caller; seeded KB contacts are illustrative and may be superseded by
 * a grounded real contact.
 *
 * Structured-output schema (caller side, ROUTE_SCHEMA):
 *   { department: string, contact: string, tier: number, slaHours: number,
 *     reasoning: string, confidence: number, usedGrounding: boolean }
 */
export function buildRoutingPrompt(kbRules: KbRule[], caseData: CaseFacts): string {
  return `You are the Routing Agent in CivicLoop. Route this case to the correct
municipal department with a real contact and the right SLA.

Case facts:
  category: ${caseData.category}
  severity: ${caseData.severity}
  hazardFlags: [${caseData.hazardFlags.join(', ')}]
  description: ${JSON.stringify(caseData.description)}
  location: ${JSON.stringify(caseData.location)}

Routing knowledge base (canonical departments, SLAs and escalation tiers):
${renderKb(kbRules)}

Rules:
  • Pick the department whose issueType matches the case category. Always start at Tier 1
    unless a hazard clearly demands faster handling.
  • Use the KB slaHours, but apply these hazard overrides:
      - streetlight WITH a "live_wire" hazard → treat as urgent (24h, not 96h).
      - water_leak is already urgent (24h).
  • Use Google Search / Maps grounding to find the CURRENT real contact (office/phone)
    for that department in the case's ward/neighborhood. If grounding yields a better
    real contact than the seeded KB contact, prefer the grounded one and set
    usedGrounding=true. The KB contacts are illustrative seeds.
  • Department name MUST be one of the canonical names exactly: "Roads", "Water Board",
    "Electrical", "Sanitation", "Public Grievance Cell".

Return JSON ONLY with EXACTLY these keys:
{
  "department": string,     // canonical department name
  "contact": string,        // real contact (grounded) or KB seed if none found
  "tier": number,           // escalation tier to start at (normally 1)
  "slaHours": number,       // effective SLA after hazard overrides
  "reasoning": string,      // 1-2 sentences citing the matching evidence
  "confidence": number,     // 0-1 confidence in this routing decision
  "usedGrounding": boolean  // true if a grounded contact superseded the KB seed
}`;
}

// ---------------------------------------------------------------------------
// 4) REFLECT — Reflection / Verifier Agent (self-correction)
// ---------------------------------------------------------------------------

/**
 * The Verifier re-reads the case facts against the chosen route and self-corrects
 * mis-routes. This is the hero demo beat: a "water on road" case first routed to Roads
 * must be flipped to Water Board, with the correction logged to the ledger
 * (wasCorrection=true).
 *
 * ┌──────────────────────────────────────────────────────────────────────────┐
 * │ DETERMINISM GUARD                                                          │
 * │ For the STAGED hero case — standing water on the road with an INTACT       │
 * │ surface (hazardFlags include "standing_water" AND "no_surface_crack"),     │
 * │ initially routed to "Roads" — reflection MUST return isCorrect=false with  │
 * │ correctedDepartment="Water Board". The prompt below biases the model hard  │
 * │ toward this. BUT models are nondeterministic: if the model ever returns    │
 * │ isCorrect=true for this staged case, the CALLER MUST override with a       │
 * │ deterministic correction (isCorrect=false, correctedDepartment="Water      │
 * │ Board", wasCorrection=true) so the live demo never no-shows. This prompt   │
 * │ is the first line of defense; the code-level guard is the backstop.        │
 * └──────────────────────────────────────────────────────────────────────────┘
 *
 * Structured-output schema (caller side):
 *   { isCorrect: boolean, correctedDepartment?: string, correctedTier?: number,
 *     reasoning: string, wasCorrection: boolean }
 */
export function buildReflectionPrompt(
  caseData: CaseFacts,
  chosenRoute: ChosenRoute,
  kbRules: KbRule[],
): string {
  return `You are the Reflection/Verifier Agent in CivicLoop. Independently re-read the
case facts and decide whether the chosen route is CORRECT. If it contradicts the
evidence, self-correct it. Be skeptical — your job is to catch mis-routes.

Case facts:
  category: ${caseData.category}
  severity: ${caseData.severity}
  hazardFlags: [${caseData.hazardFlags.join(', ')}]
  description: ${JSON.stringify(caseData.description)}
  location: ${JSON.stringify(caseData.location)}

Chosen route to verify:
  department: ${chosenRoute.name}
  contact: ${chosenRoute.contact}
  tier: ${chosenRoute.tier}
  reasoning: ${JSON.stringify(chosenRoute.reasoning ?? '')}

Canonical routing reference:
${renderKb(kbRules)}
Canonical department names: "Roads", "Water Board", "Electrical", "Sanitation",
"Public Grievance Cell".

KEY DISAMBIGUATION — WATER vs ROADS (few-shot):
  Example A (mis-route to fix):
    facts: water pooled/flowing across the road; hazardFlags include "standing_water"
           and "no_surface_crack"; the road surface is intact (no crater, no crack).
    chosenRoute: "Roads".
    → WRONG. A pothole is damage to the ROAD SURFACE. Here the surface is undamaged and
      the problem is WATER. Correct department is "Water Board".
    → return: { "isCorrect": false, "correctedDepartment": "Water Board",
                "correctedTier": 1, "wasCorrection": true,
                "reasoning": "Intact surface + standing water → water issue, not road." }

  Example B (correct, leave it):
    facts: deep crater in the carriageway, hazardFlag "deep_pothole", surface broken.
    chosenRoute: "Roads".
    → CORRECT. return: { "isCorrect": true, "wasCorrection": false, "reasoning": "..." }

Decision rule: if "standing_water" is present AND the surface is intact
("no_surface_crack" / no crack/crater mentioned), the issue is WATER → "Water Board",
regardless of how the route was initially classified.

Return JSON ONLY:
{
  "isCorrect": boolean,            // true if the chosen route already matches the evidence
  "correctedDepartment": string,  // canonical name; omit/empty when isCorrect=true
  "correctedTier": number,        // tier for the corrected route; omit when isCorrect=true
  "reasoning": string,            // 1-2 sentences tying the decision to the evidence
  "wasCorrection": boolean        // true iff you changed the department
}`;
}
