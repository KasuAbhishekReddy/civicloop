/**
 * CivicLoop — AccountabilityLedger.tsx
 * ----------------------------------------------------------------------------
 * THE HERO COMPONENT. "Snap it. We'll work the case. The whole city can watch."
 *
 * Renders the append-only, public Accountability Ledger for a single case by
 * subscribing in realtime to:  cases/{caseId}/decisions  (ordered by createdAt).
 *
 * Each ledger entry is one autonomous-agent decision in the Sense → Plan → Act
 * → Reflect loop. The REASONING is the star: it shows *why* the AI Caseworker
 * did what it did. Self-corrections (the live re-route hero beat) are
 * highlighted in amber with a "⟳ Self-corrected" badge; escalations are styled
 * distinctly; the 'plan' entry surfaces the real confidence branch decision.
 *
 * Civic-trust palette: deep blue #0B3D91, white, amber accent #F5A623.
 * Styling: inline styles only (self-contained, no Tailwind dependency).
 *
 * NOTE (Day 1): the Firestore subscription is mocked behind a clearly-marked
 * hook so this file COMPILES and demos before wiring. Swap useDecisions's body
 * for the real onSnapshot call (see REAL WIRING block) once Firestore is live.
 * Verify exact model IDs (gemini-3.5-flash / gemini-embedding-2) in AI Studio.
 * ----------------------------------------------------------------------------
 */

import React, { useEffect, useMemo, useState } from 'react';

/* ============================================================================
 * CANON TYPES — must match Firestore: cases/{caseId}/decisions/{id}
 * ==========================================================================*/

export type DecisionStep =
  | 'plan'
  | 'intake'
  | 'geo'
  | 'dedup'
  | 'route'
  | 'reflect'
  | 'escalate'
  | 'resolve';

/** One append-only ledger record. Source of truth for the public ledger. */
export interface Decision {
  id: string;
  step: DecisionStep;
  agent: string;
  goal: string;
  toolChosen: string;
  toolInput?: unknown;
  /** Agents store a structured object here; renderers must stringify non-strings. */
  result: unknown;
  reasoning: string;
  confidence: number; // 0..1
  wasCorrection: boolean;
  createdAt: string; // ISO-8601
}

export interface AccountabilityLedgerProps {
  caseId: string;
}

/* ============================================================================
 * PALETTE / TOKENS
 * ==========================================================================*/

const C = {
  blue: '#0B3D91',
  blueSoft: '#1652C7',
  amber: '#F5A623',
  amberSoft: '#FFF4DF',
  white: '#FFFFFF',
  ink: '#10223F',
  sub: '#5B6B85',
  line: '#E3E8F1',
  bg: '#F6F8FC',
  green: '#1B8A5A',
  greenSoft: '#E7F6EE',
  red: '#C0392B',
} as const;

/* ============================================================================
 * STEP META — icon + label + accent per agent step
 * ==========================================================================*/

interface StepMeta {
  icon: string;
  label: string;
  accent: string;
}

const STEP_META: Record<DecisionStep, StepMeta> = {
  plan: { icon: '🧭', label: 'Plan', accent: C.blue },
  intake: { icon: '🔎', label: 'Intake', accent: C.blueSoft },
  geo: { icon: '📍', label: 'Geo', accent: C.blueSoft },
  dedup: { icon: '🧬', label: 'Dedup', accent: C.blueSoft },
  route: { icon: '📨', label: 'Route', accent: C.blueSoft },
  reflect: { icon: '🪞', label: 'Reflect', accent: C.amber },
  escalate: { icon: '⏫', label: 'Escalate', accent: C.red },
  resolve: { icon: '✅', label: 'Resolve', accent: C.green },
};

/* ============================================================================
 * MOCK DATA — illustrative only. Mirrors the staged hero demo:
 * water-on-road intake → routed to Roads → reflection self-corrects to Water
 * Board → escalation. Real entries arrive from Firestore at runtime.
 * ==========================================================================*/

const MOCK_DECISIONS: Decision[] = [
  {
    id: 'd1',
    step: 'plan',
    agent: 'Caseworker (Orchestrator)',
    goal: 'Decide the agent pipeline for this new report based on intake confidence.',
    toolChosen: 'orchestrator.branch',
    result: 'Branch: confidence 0.91 ≥ 0.85 → SKIP dedup, proceed to geo + route.',
    reasoning:
      'Intake confidence is high (0.91 ≥ 0.85), so the dedup pass is skipped to save a step. Had confidence dropped below 0.60, the case would have been parked in needs_human_review BEFORE any routing. This is a real runtime branch, not theater.',
    confidence: 0.91,
    wasCorrection: false,
    createdAt: '2026-06-23T09:41:02+05:30',
  },
  {
    id: 'd2',
    step: 'intake',
    agent: 'Intake Agent',
    goal: 'Categorize the photo into structured JSON {category, severity, hazardFlags, description, confidence}.',
    toolChosen: 'gemini-3.5-flash (multimodal, structured output)',
    result: 'category=water_leak · severity=4 · hazardFlags=[standing_water, slippery] · confidence=0.91',
    reasoning:
      'Single multimodal Gemini call. The image shows a sheet of standing water spreading across the carriageway with no visible surface crack or pavement break — consistent with a supply-line leak surfacing on the road, not a pothole. No separate Vision API used.',
    confidence: 0.91,
    wasCorrection: false,
    createdAt: '2026-06-23T09:41:05+05:30',
  },
  {
    id: 'd3',
    step: 'geo',
    agent: 'Geo Agent',
    goal: 'Reverse-geocode the report coordinates to a civic address, neighborhood and ward.',
    toolChosen: 'Maps reverse-geocode',
    result: '12.9719, 77.6412 → 100 Feet Road, Indiranagar, Ward 80 – Hoysala Nagar',
    reasoning:
      'Coordinates resolved to a serviceable municipal address with ward boundary, enabling correct jurisdiction lookup downstream.',
    confidence: 0.88,
    wasCorrection: false,
    createdAt: '2026-06-23T09:41:07+05:30',
  },
  {
    id: 'd4',
    step: 'route',
    agent: 'Routing Agent',
    goal: 'Select the correct department, real contact and SLA from routingKB + grounding.',
    toolChosen: 'routingKB lookup + Google Search grounding',
    result: 'Routed → Roads · Tier1 "Roads Dept – Ward Maintenance" · SLA 72h',
    reasoning:
      'Initial keyword reasoning latched onto "water on road" surface and matched road-surface maintenance. Department set to Roads, SLA 72h. (This is the pre-reflection decision — watch the next entry.)',
    confidence: 0.64,
    wasCorrection: false,
    createdAt: '2026-06-23T09:41:09+05:30',
  },
  {
    id: 'd5',
    step: 'reflect',
    agent: 'Reflection / Verifier Agent',
    goal: 'Re-read case facts against the chosen route and self-correct any mis-route.',
    toolChosen: 'gemini-3.5-flash (verifier pass)',
    result: 'isCorrect=false → RE-ROUTED Roads → Water Board · Tier1 "Water Supply Dept – Zonal Office" · SLA 24h',
    reasoning:
      'Facts say category=water_leak with standing water and NO surface crack — this is a supply-line failure, not road damage. Roads cannot fix a leaking main. Re-routed to Water Board (SLA tightened 72h → 24h, urgent). The original route is preserved above; nothing is overwritten — accountability is append-only.',
    confidence: 0.95,
    wasCorrection: true,
    createdAt: '2026-06-23T09:41:12+05:30',
  },
  {
    id: 'd6',
    step: 'escalate',
    agent: 'Proactive Engine (SLA-Watcher)',
    goal: 'Scan overdue open cases and escalate to the next tier, posting a public update.',
    toolChosen: 'runWatcherNow',
    result: 'SLA breached at Tier1 → escalated to Tier2 "Water Board Executive Engineer". Public update posted.',
    reasoning:
      'The 24h urgent SLA elapsed without acknowledgement. The watcher auto-escalated to the next tier and posted a visible update — no citizen had to chase. Proactivity is logged in the open, just like every other decision.',
    confidence: 0.99,
    wasCorrection: false,
    createdAt: '2026-06-24T10:05:00+05:30',
  },
];

/* ============================================================================
 * DATA HOOK — MOCKED. Swap body for real Firestore onSnapshot before demo.
 * ==========================================================================*/

function useDecisions(caseId: string): {
  decisions: Decision[];
  loading: boolean;
} {
  const [decisions, setDecisions] = useState<Decision[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    /* ===================== MOCK (compiles before wiring) =================== */
    // Simulates a realtime stream by revealing entries one-by-one so the demo
    // looks "live". Remove this block when wiring real Firestore.
    setLoading(true);
    const ordered = [...MOCK_DECISIONS].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
    setDecisions([]);
    ordered.forEach((d, i) => {
      setTimeout(() => {
        if (cancelled) return;
        setDecisions((prev) => [...prev, d]);
        if (i === ordered.length - 1) setLoading(false);
      }, 220 * (i + 1));
    });

    /* ====================== REAL WIRING (uncomment) =======================
     * import { collection, onSnapshot, orderBy, query } from 'firebase/firestore';
     * import { db } from '../firebase'; // Firestore handle
     *
     * const q = query(
     *   collection(db, 'cases', caseId, 'decisions'),
     *   orderBy('createdAt', 'asc'),
     * );
     * const unsub = onSnapshot(q, (snap) => {
     *   if (cancelled) return;
     *   const rows = snap.docs.map((doc) => ({ id: doc.id, ...doc.data() } as Decision));
     *   setDecisions(rows);
     *   setLoading(false);
     * });
     * return () => { cancelled = true; unsub(); };
     * ===================================================================== */

    return () => {
      cancelled = true;
    };
  }, [caseId]);

  return { decisions, loading };
}

/* ============================================================================
 * SMALL PRESENTATIONAL PIECES
 * ==========================================================================*/

function confidenceColor(c: number): string {
  if (c >= 0.85) return C.green;
  if (c >= 0.6) return C.amber;
  return C.red;
}

const ConfidenceChip: React.FC<{ value: number }> = ({ value }) => {
  const color = confidenceColor(value);
  return (
    <span
      title="Agent confidence in this decision"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '2px 9px',
        borderRadius: 999,
        fontSize: 12,
        fontWeight: 700,
        color,
        background: `${color}14`,
        border: `1px solid ${color}44`,
        whiteSpace: 'nowrap',
      }}
    >
      <span
        style={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: color,
          display: 'inline-block',
        }}
      />
      {Math.round(value * 100)}%
    </span>
  );
};

const CorrectionBadge: React.FC = () => (
  <span
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      padding: '2px 9px',
      borderRadius: 999,
      fontSize: 12,
      fontWeight: 800,
      color: '#8A5300',
      background: C.amber,
      whiteSpace: 'nowrap',
      letterSpacing: 0.2,
    }}
  >
    ⟳ Self-corrected
  </span>
);

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

/* ============================================================================
 * LEGEND
 * ==========================================================================*/

const Legend: React.FC = () => (
  <div
    style={{
      display: 'flex',
      flexWrap: 'wrap',
      gap: 12,
      padding: '10px 14px',
      background: C.white,
      border: `1px solid ${C.line}`,
      borderRadius: 12,
      fontSize: 12,
      color: C.sub,
    }}
  >
    <LegendItem swatch={C.amber} label="Self-correction / Reflect" />
    <LegendItem swatch={C.red} label="Escalation" />
    <LegendItem swatch={C.green} label="High confidence ≥ 85%" />
    <LegendItem swatch={C.blueSoft} label="Standard agent step" />
  </div>
);

const LegendItem: React.FC<{ swatch: string; label: string }> = ({ swatch, label }) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
    <span
      style={{
        width: 11,
        height: 11,
        borderRadius: 3,
        background: swatch,
        display: 'inline-block',
        border: `1px solid ${swatch}88`,
      }}
    />
    {label}
  </span>
);

/* ============================================================================
 * TIMELINE ROW
 * ==========================================================================*/

const LedgerRow: React.FC<{ d: Decision; isLast: boolean }> = ({ d, isLast }) => {
  const meta = STEP_META[d.step];
  const isEscalate = d.step === 'escalate';
  const highlightAmber = d.wasCorrection || d.step === 'reflect';

  // Card styling: amber wash for corrections/reflect, red wash for escalate.
  const cardBg = d.wasCorrection
    ? C.amberSoft
    : isEscalate
    ? '#FCEDEB'
    : C.white;
  const cardBorder = d.wasCorrection
    ? C.amber
    : isEscalate
    ? C.red
    : C.line;

  return (
    <li style={{ position: 'relative', paddingLeft: 52, paddingBottom: isLast ? 0 : 22 }}>
      {/* Connector line */}
      {!isLast && (
        <span
          style={{
            position: 'absolute',
            left: 19,
            top: 40,
            bottom: -4,
            width: 2,
            background: `linear-gradient(${meta.accent}55, ${C.line})`,
          }}
        />
      )}

      {/* Step node / icon */}
      <span
        style={{
          position: 'absolute',
          left: 0,
          top: 0,
          width: 40,
          height: 40,
          borderRadius: '50%',
          background: C.white,
          border: `2px solid ${meta.accent}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 19,
          boxShadow: highlightAmber
            ? `0 0 0 4px ${C.amber}33`
            : isEscalate
            ? `0 0 0 4px ${C.red}22`
            : `0 1px 3px rgba(11,61,145,0.12)`,
        }}
        aria-hidden
      >
        {meta.icon}
      </span>

      {/* Card */}
      <div
        style={{
          background: cardBg,
          border: `1px solid ${cardBorder}`,
          borderLeft: `4px solid ${highlightAmber ? C.amber : isEscalate ? C.red : meta.accent}`,
          borderRadius: 12,
          padding: '12px 14px',
          boxShadow: '0 1px 2px rgba(16,34,63,0.05)',
        }}
      >
        {/* Header line */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            marginBottom: 6,
          }}
        >
          <span
            style={{
              fontSize: 11,
              fontWeight: 800,
              textTransform: 'uppercase',
              letterSpacing: 0.6,
              color: highlightAmber ? '#8A5300' : isEscalate ? C.red : meta.accent,
              background: `${highlightAmber ? C.amber : isEscalate ? C.red : meta.accent}1A`,
              padding: '2px 8px',
              borderRadius: 6,
            }}
          >
            {meta.label}
          </span>
          <span style={{ fontWeight: 700, color: C.ink, fontSize: 14 }}>{d.agent}</span>
          <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 8, alignItems: 'center' }}>
            {d.wasCorrection && <CorrectionBadge />}
            <ConfidenceChip value={d.confidence} />
          </span>
        </div>

        {/* Goal */}
        <div style={{ fontSize: 12.5, color: C.sub, marginBottom: 8, fontStyle: 'italic' }}>
          Goal: {d.goal}
        </div>

        {/* Tool */}
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            fontSize: 12,
            fontFamily:
              'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace',
            color: C.blue,
            background: '#EEF3FD',
            border: `1px solid ${C.line}`,
            borderRadius: 7,
            padding: '3px 9px',
            marginBottom: 8,
          }}
        >
          <span aria-hidden>🛠️</span>
          <span style={{ fontWeight: 600 }}>Tool:</span> {d.toolChosen}
        </div>

        {/* Result */}
        <div
          style={{
            fontSize: 13.5,
            color: C.ink,
            fontWeight: 600,
            marginBottom: 8,
            lineHeight: 1.45,
          }}
        >
          {typeof d.result === 'string' ? d.result : JSON.stringify(d.result)}
        </div>

        {/* Reasoning — THE STAR */}
        <div
          style={{
            position: 'relative',
            fontSize: 13,
            color: C.ink,
            lineHeight: 1.55,
            background: highlightAmber ? '#FFFBF2' : C.bg,
            border: `1px dashed ${highlightAmber ? C.amber : C.line}`,
            borderRadius: 9,
            padding: '9px 11px 9px 13px',
          }}
        >
          <span
            style={{
              display: 'block',
              fontSize: 10.5,
              fontWeight: 800,
              letterSpacing: 0.8,
              textTransform: 'uppercase',
              color: highlightAmber ? '#8A5300' : C.blueSoft,
              marginBottom: 3,
            }}
          >
            ★ Reasoning
          </span>
          {d.reasoning}
        </div>

        {/* Timestamp */}
        <div style={{ marginTop: 8, fontSize: 11, color: C.sub, textAlign: 'right' }}>
          {formatTime(d.createdAt)}
        </div>
      </div>
    </li>
  );
};

/* ============================================================================
 * MAIN COMPONENT
 * ==========================================================================*/

const AccountabilityLedger: React.FC<AccountabilityLedgerProps> = ({ caseId }) => {
  const { decisions, loading } = useDecisions(caseId);

  // Defensive ordering: ledger is always chronological by createdAt.
  const ordered = useMemo(
    () =>
      [...decisions].sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
      ),
    [decisions],
  );

  const correctionCount = ordered.filter((d) => d.wasCorrection).length;
  const escalationCount = ordered.filter((d) => d.step === 'escalate').length;

  return (
    <section
      style={{
        maxWidth: 560,
        margin: '0 auto',
        padding: 16,
        background: C.bg,
        borderRadius: 18,
        fontFamily:
          '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
        color: C.ink,
        boxSizing: 'border-box',
      }}
    >
      {/* Header */}
      <header
        style={{
          background: `linear-gradient(135deg, ${C.blue}, ${C.blueSoft})`,
          color: C.white,
          borderRadius: 14,
          padding: '16px 18px',
          marginBottom: 14,
          boxShadow: '0 4px 14px rgba(11,61,145,0.25)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 22 }} aria-hidden>
            📒
          </span>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800, letterSpacing: 0.2 }}>
            Accountability Ledger
          </h2>
        </div>
        <p style={{ margin: '6px 0 0', fontSize: 12.5, opacity: 0.92 }}>
          Every decision the AI Caseworker made — in public, append-only. The whole city can watch.
        </p>
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            marginTop: 12,
            fontSize: 11.5,
            fontWeight: 600,
          }}
        >
          <StatPill label="Case" value={caseId} />
          <StatPill label="Decisions" value={String(ordered.length)} />
          {correctionCount > 0 && (
            <StatPill label="Self-corrections" value={String(correctionCount)} amber />
          )}
          {escalationCount > 0 && (
            <StatPill label="Escalations" value={String(escalationCount)} amber />
          )}
        </div>
      </header>

      {/* Legend */}
      <div style={{ marginBottom: 14 }}>
        <Legend />
      </div>

      {/* Timeline */}
      {ordered.length === 0 && loading ? (
        <div
          style={{
            textAlign: 'center',
            color: C.sub,
            fontSize: 13,
            padding: '28px 0',
          }}
        >
          <span style={{ fontSize: 22, display: 'block', marginBottom: 6 }}>⏳</span>
          The Caseworker is opening the case…
        </div>
      ) : ordered.length === 0 ? (
        <div
          style={{
            textAlign: 'center',
            color: C.sub,
            fontSize: 13,
            padding: '28px 0',
          }}
        >
          No decisions logged yet for this case.
        </div>
      ) : (
        <ol style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {ordered.map((d, i) => (
            <LedgerRow key={d.id} d={d} isLast={i === ordered.length - 1} />
          ))}
        </ol>
      )}

      {/* Footer note */}
      <footer
        style={{
          marginTop: 14,
          fontSize: 11,
          color: C.sub,
          textAlign: 'center',
          lineHeight: 1.5,
        }}
      >
        Decisions are append-only — original routes are never overwritten, only corrected on the record.
        <br />
        Powered by Gemini gemini-3.5-flash · Google Search grounding · Cloud Firestore (realtime).
      </footer>
    </section>
  );
};

const StatPill: React.FC<{ label: string; value: string; amber?: boolean }> = ({
  label,
  value,
  amber,
}) => (
  <span
    style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      background: amber ? C.amber : 'rgba(255,255,255,0.16)',
      color: amber ? '#5A3A00' : C.white,
      padding: '3px 10px',
      borderRadius: 999,
      border: amber ? 'none' : '1px solid rgba(255,255,255,0.28)',
    }}
  >
    <span style={{ opacity: amber ? 0.85 : 0.8 }}>{label}</span>
    <strong style={{ fontWeight: 800 }}>{value}</strong>
  </span>
);

export default AccountabilityLedger;
