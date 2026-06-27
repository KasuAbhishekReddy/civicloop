/**
 * CivicLoop — SLA-Watcher (Proactive Engine)
 * ============================================================================
 * Autonomous "watcher" that scans OPEN cases, detects SLA breaches, and
 * auto-escalates them to the next escalation tier — the PROACTIVE beat of the
 * Sense → Plan → Act → Reflect agentic loop. Every escalation appends an
 * append-only 'escalate' decision to the case ledger (cases/{id}/decisions),
 * so the Accountability Ledger (the hero screen) shows the agent acting on its
 * own, without a human in the loop.
 *
 * ---------------------------------------------------------------------------
 * DEPLOYMENT NOTE (read first):
 * If AI Studio Build CANNOT scaffold/deploy a scheduled (cron) Cloud Function
 * in time, SHIP ONLY `runWatcherNow` and wire it to the Dashboard "Run Now"
 * button. Frame it as the "proactive engine, cron-ready": the exact same core
 * (`runSlaWatcher`) runs on a button press today and on a 5-minute schedule the
 * moment scheduling is available. The button IS the proactive demo — it never
 * no-shows. The scheduled export below is additive and safe to drop if needed.
 *
 * Day-1 verification TODOs (per CANON):
 *  - Verify the Cloud Functions for Firebase scheduler is enabled in this
 *    AI Studio / GCP project (Cloud Scheduler + Pub/Sub APIs).
 *  - This file performs NO Gemini calls, so model-ID verification is N/A here,
 *    but keep model IDs consistent project-wide:
 *      core reasoning+multimodal: "gemini-3.5-flash"
 *      embeddings:                "gemini-embedding-2"
 * ---------------------------------------------------------------------------
 *
 * Firestore data model touched (document-shaped, no joins):
 *  - cases/{caseId}                      (read + update status/sla/department)
 *  - cases/{caseId}/decisions/{id}       (APPEND-ONLY ledger; we add 'escalate')
 *  - metrics/global                      (escalated++ , lastUpdated)
 */

import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';

// Initialize the Admin SDK exactly once (Cloud Functions may reuse instances).
if (admin.apps.length === 0) {
  admin.initializeApp();
}

/**
 * Firestore handle. Per CANON, assume a Firestore handle is available; in the
 * Cloud Functions runtime we obtain it from the Admin SDK.
 */
const db = admin.firestore();

// ---------------------------------------------------------------------------
// Canonical enums / shared types (kept identical to project-wide CANON).
// ---------------------------------------------------------------------------

/** Statuses that are still "open" and therefore eligible for SLA escalation. */
const OPEN_ESCALATABLE_STATUSES = ['routed', 'in_progress', 'escalated'] as const;

type CaseStatus =
  | 'new'
  | 'routed'
  | 'in_progress'
  | 'escalated'
  | 'resolved'
  | 'needs_human_review';

/** One escalation tier as stored on the routingKB / case. */
interface EscalationTier {
  name: string;
  contact: string;
  tier: number; // 1, 2, 3
}

interface RoutedDepartment {
  name: string;
  contact: string;
  tier: number;
}

interface CaseSla {
  dueAt: string;        // ISO timestamp
  tier: number;         // current escalation tier (1-based)
  breached: boolean;
}

interface CaseDoc {
  caseId: string;
  title: string;
  category: 'pothole' | 'water_leak' | 'streetlight' | 'waste' | 'other';
  status: CaseStatus;
  routedDepartment: RoutedDepartment;
  sla: CaseSla;
  // ...other fields exist on the doc but are not needed by the watcher.
}

/** Shape of a ledger decision (cases/{id}/decisions/{id}), append-only. */
interface Decision {
  step:
    | 'plan'
    | 'intake'
    | 'geo'
    | 'dedup'
    | 'route'
    | 'reflect'
    | 'escalate'
    | 'resolve';
  agent: string;
  goal: string;
  toolChosen: string;
  toolInput: unknown;
  result: unknown;
  reasoning: string;
  confidence: number;
  wasCorrection: boolean;
  createdAt: string; // ISO
}

/** Result summary returned by the watcher core (handy for the callable). */
interface WatcherRunResult {
  scanned: number;        // candidate cases inspected
  escalated: number;      // cases actually escalated this run
  escalatedCaseIds: string[];
  ranAt: string;          // ISO
}

// ---------------------------------------------------------------------------
// Canonical escalation tiers.
// ---------------------------------------------------------------------------
/**
 * Source of truth for "next tier" lookup. In production the watcher prefers the
 * tiers stored on the matching routingKB doc (so contacts stay fresh from
 * Search grounding); this CANON map is the deterministic fallback so the
 * proactive beat NEVER no-shows even if routingKB is unavailable.
 *
 * Tier1 is the initially-routed contact; escalation advances to Tier2, Tier3.
 */
const CANON_ESCALATION: Record<CaseDoc['category'], EscalationTier[]> = {
  // Contacts MUST stay byte-identical to data/routingKB.json escalationTiers so
  // the CANON fallback matches the grounded KB exactly.
  pothole: [
    { tier: 1, name: 'Roads Dept – Ward Maintenance', contact: 'roads.ward@municipal.gov.in' },
    { tier: 2, name: 'City PWD Executive Engineer', contact: 'ee.pwd@municipal.gov.in' },
    { tier: 3, name: "Municipal Commissioner's Office", contact: 'commissioner@municipal.gov.in' },
  ],
  water_leak: [
    { tier: 1, name: 'Water Supply Dept – Zonal Office', contact: 'watersupply.zonal@waterboard.gov.in' },
    { tier: 2, name: 'Water Board Executive Engineer', contact: 'ee.waterboard@waterboard.gov.in' },
    { tier: 3, name: "Municipal Commissioner's Office", contact: 'commissioner@municipal.gov.in' },
  ],
  streetlight: [
    { tier: 1, name: 'Street Lighting Dept – Ward', contact: 'streetlighting.ward@municipal.gov.in' },
    { tier: 2, name: 'Electrical Maintenance Engineer', contact: 'ee.electrical@municipal.gov.in' },
    { tier: 3, name: "Municipal Commissioner's Office", contact: 'commissioner@municipal.gov.in' },
  ],
  waste: [
    { tier: 1, name: 'Solid Waste Mgmt – Ward Sanitation', contact: 'swm.ward@municipal.gov.in' },
    { tier: 2, name: 'Sanitation Zonal Officer', contact: 'zonal.sanitation@municipal.gov.in' },
    { tier: 3, name: 'Health & Sanitation Director', contact: 'director.health@municipal.gov.in' },
  ],
  other: [
    { tier: 1, name: 'Public Grievance Cell', contact: 'grievance.cell@municipal.gov.in' },
    { tier: 2, name: 'Grievance Nodal Officer', contact: 'nodal.grievance@municipal.gov.in' },
    { tier: 3, name: "Municipal Commissioner's Office", contact: 'commissioner@municipal.gov.in' },
  ],
};

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

/** ISO "now". Centralized so tests / demos can stub a fixed clock if needed. */
function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Resolve the next escalation tier for a case.
 * Prefers tiers stored on the matching routingKB doc (fresh, grounded contacts);
 * falls back to the deterministic CANON_ESCALATION map.
 *
 * @returns the next tier, or null if already at the top tier (cannot escalate).
 */
async function resolveNextTier(
  caseData: CaseDoc,
): Promise<EscalationTier | null> {
  const currentTier = caseData.sla?.tier ?? caseData.routedDepartment?.tier ?? 1;
  const nextTierNumber = currentTier + 1;

  // 1) Try routingKB (grounded contacts) keyed by issueType === category.
  let tiers: EscalationTier[] | null = null;
  try {
    const kbSnap = await db
      .collection('routingKB')
      .where('issueType', '==', caseData.category)
      .limit(1)
      .get();
    if (!kbSnap.empty) {
      const kb = kbSnap.docs[0].data() as {
        escalationTiers?: EscalationTier[];
      };
      if (Array.isArray(kb.escalationTiers) && kb.escalationTiers.length > 0) {
        tiers = kb.escalationTiers;
      }
    }
  } catch (err) {
    // Non-fatal: log and fall back to CANON so the proactive beat never breaks.
    functions.logger.warn(
      `[SLA-Watcher] routingKB lookup failed for ${caseData.caseId}; using CANON fallback`,
      err,
    );
  }

  // 2) Deterministic CANON fallback.
  if (!tiers) {
    tiers = CANON_ESCALATION[caseData.category] ?? CANON_ESCALATION.other;
  }

  const next = tiers.find((t) => t.tier === nextTierNumber);
  return next ?? null; // null => already at top tier; nothing higher to escalate to.
}

/**
 * Append an APPEND-ONLY 'escalate' decision to the case ledger.
 * This is what surfaces on the public Accountability Ledger.
 */
async function appendEscalateDecision(
  caseId: string,
  fromTier: EscalationTier | RoutedDepartment,
  toTier: EscalationTier,
  breachedByHours: number,
): Promise<void> {
  const decision: Decision = {
    step: 'escalate',
    agent: 'SLA-Watcher',
    goal: 'Enforce SLA: auto-escalate breached case to the next tier',
    toolChosen: 'firestore.update',
    toolInput: {
      caseId,
      fromTier: { tier: fromTier.tier, name: fromTier.name },
      toTier: { tier: toTier.tier, name: toTier.name, contact: toTier.contact },
    },
    result: { escalatedTo: toTier.name, newStatus: 'escalated' as CaseStatus },
    reasoning:
      `SLA breached by ${breachedByHours}h, auto-escalating ` +
      `${fromTier.name} → ${toTier.name}`,
    confidence: 1, // deterministic, rule-based action.
    wasCorrection: false,
    createdAt: nowIso(),
  };

  await db
    .collection('cases')
    .doc(caseId)
    .collection('decisions')
    .add(decision);
}

/**
 * Atomically bump metrics/global.escalated for each escalation.
 * Uses FieldValue.increment so concurrent watcher + callable runs stay correct.
 */
async function bumpEscalatedMetric(count: number): Promise<void> {
  if (count <= 0) return;
  await db
    .collection('metrics')
    .doc('global')
    .set(
      {
        escalated: admin.firestore.FieldValue.increment(count),
        lastUpdated: nowIso(),
      },
      { merge: true },
    );
}

// ---------------------------------------------------------------------------
// SHARED CORE — used by BOTH the scheduled function and the callable.
// ---------------------------------------------------------------------------
/**
 * Scans open cases past their SLA deadline and auto-escalates each one tier.
 *
 * For every breached case it:
 *   1. resolves the next escalation tier (routingKB → CANON fallback),
 *   2. updates the case: status='escalated', sla.breached=true, sla.tier++,
 *      and routedDepartment → next tier's {name,contact,tier},
 *   3. appends an 'escalate' decision to the ledger (agent='SLA-Watcher'),
 *   4. increments metrics/global.escalated.
 *
 * Cases already at the TOP tier are marked breached (status='escalated') but
 * cannot advance further — we log them and do not double-count escalations.
 *
 * Idempotency: the Firestore query filters on dueAt < now and re-routes the
 * department, so a case that just escalated gets a fresh (future) sla.dueAt set
 * by the caller's SLA policy. Within a single run we read each candidate once.
 */
export async function runSlaWatcher(): Promise<WatcherRunResult> {
  const ranAt = nowIso();
  const escalatedCaseIds: string[] = [];

  // Sense: query OPEN, escalatable cases whose SLA deadline has already passed.
  // Firestore allows one range filter ('dueAt') alongside an 'in' equality on
  // status, so this composite query is index-friendly.
  // (Day-1 TODO: create composite index on status (in) + sla.dueAt (range).)
  const snap = await db
    .collection('cases')
    .where('status', 'in', OPEN_ESCALATABLE_STATUSES as unknown as CaseStatus[])
    .where('sla.dueAt', '<', ranAt)
    .get();

  const scanned = snap.size;

  for (const doc of snap.docs) {
    const caseData = { caseId: doc.id, ...(doc.data() as object) } as CaseDoc;

    // Defensive: skip if somehow resolved (status filter should already exclude).
    if (caseData.status === 'resolved') continue;

    const dueAt = caseData.sla?.dueAt;
    const breachedByHours = dueAt
      ? Math.max(
          0,
          Math.round((Date.parse(ranAt) - Date.parse(dueAt)) / 36e5),
        )
      : 0;

    // Plan/Act: resolve the next tier.
    const nextTier = await resolveNextTier(caseData);

    if (!nextTier) {
      // Already at the top tier. Mark breached so the UI shows it, but there's
      // no higher authority to escalate to. Log once; no escalation metric bump.
      functions.logger.info(
        `[SLA-Watcher] ${caseData.caseId} is at top tier; marking breached only`,
      );
      await doc.ref.set(
        {
          status: 'escalated' as CaseStatus,
          sla: { ...caseData.sla, breached: true },
          updatedAt: ranAt,
        },
        { merge: true },
      );
      continue;
    }

    const fromTier =
      caseData.routedDepartment ??
      ({ tier: caseData.sla?.tier ?? 1, name: 'Tier 1' } as RoutedDepartment);

    // Act: escalate the case to the next tier.
    await doc.ref.set(
      {
        status: 'escalated' as CaseStatus,
        sla: {
          ...caseData.sla,
          breached: true,
          tier: nextTier.tier,
        },
        routedDepartment: {
          name: nextTier.name,
          contact: nextTier.contact,
          tier: nextTier.tier,
        },
        updatedAt: ranAt,
      },
      { merge: true },
    );

    // Ledger: append the public 'escalate' decision (the proactive beat).
    await appendEscalateDecision(
      caseData.caseId,
      fromTier,
      nextTier,
      breachedByHours,
    );

    escalatedCaseIds.push(caseData.caseId);
  }

  // Metrics: one atomic increment for all escalations this run.
  await bumpEscalatedMetric(escalatedCaseIds.length);

  const result: WatcherRunResult = {
    scanned,
    escalated: escalatedCaseIds.length,
    escalatedCaseIds,
    ranAt,
  };

  functions.logger.info('[SLA-Watcher] run complete', result);
  return result;
}

// ---------------------------------------------------------------------------
// EXPORT 1 — Scheduled function (cron). Runs every 5 minutes.
// ---------------------------------------------------------------------------
/**
 * Scheduled proactive engine. Requires Cloud Scheduler + Pub/Sub enabled.
 * If AI Studio Build cannot deploy this, REMOVE this export and rely solely on
 * `runWatcherNow` + the Dashboard "Run Now" button (see top-of-file note).
 */
export const slaWatcher = functions.pubsub
  .schedule('every 5 minutes')
  .timeZone('Asia/Kolkata') // IST — matches the demo locale.
  .onRun(async () => {
    await runSlaWatcher();
    return null;
  });

// ---------------------------------------------------------------------------
// EXPORT 2 — HTTPS callable. Backs the Dashboard "Run Now" button.
// ---------------------------------------------------------------------------
/**
 * Manual trigger for the proactive engine. This is the GUARANTEED demo path:
 * a moderator clicks "Run Now" on the Dashboard and watches breached cases
 * escalate live on the Accountability Ledger.
 *
 * Returns the WatcherRunResult so the UI can toast e.g. "Escalated 2 cases".
 */
export const runWatcherNow = functions.https.onCall(
  async (_data, _context): Promise<WatcherRunResult> => {
    // NOTE: open for the demo. In production, gate to moderator/admin claims:
    //   if (!_context.auth?.token?.admin) {
    //     throw new functions.https.HttpsError('permission-denied', 'Admin only');
    //   }
    try {
      return await runSlaWatcher();
    } catch (err) {
      functions.logger.error('[SLA-Watcher] runWatcherNow failed', err);
      throw new functions.https.HttpsError(
        'internal',
        'SLA-Watcher run failed',
        err instanceof Error ? err.message : String(err),
      );
    }
  },
);
