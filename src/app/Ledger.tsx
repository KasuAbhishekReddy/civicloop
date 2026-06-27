import { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { Category, Decision, DecisionStep } from '../types';
import { EASE, SPRING, decisionV } from '../motion-tokens';
import { CATEGORY_LABEL } from '../ui';

const ICON: Record<DecisionStep, string> = {
  plan: '🧭', intake: '🔍', geo: '📍', dedup: '🧬', route: '🏛️', reflect: '⟳', escalate: '⏫', resolve: '✅',
};
const LABEL: Record<DecisionStep, string> = {
  plan: 'PLAN', intake: 'INTAKE', geo: 'GEO', dedup: 'DEDUP', route: 'ROUTE', reflect: 'REFLECT', escalate: 'ESCALATE', resolve: 'RESOLVE',
};

// Internal/technical result keys that aren't useful for the public to read.
const HIDE_KEYS = new Set([
  'hasphoto', 'sample', 'schema', 'radiusmeters', 'cosinethreshold', 'threshold', 'plan', 'image',
  'lat', 'lng', 'embedding', 'confidence', 'reason', 'contact', 'fromdepartment', 'fromcategory',
  'withinsla', 'guardengaged', 'mergedreportsummary', 'skipped', 'skippedsearch', 'bestcosine',
  'nearestmeters', 'cosine', 'distancemeters', 'tier',
]);
const KEY_LABEL: Record<string, string> = {
  category: 'Category', severity: 'Severity', hazardflags: 'Hazards', department: 'Department',
  slahours: 'SLA', address: 'Address', ward: 'Ward', neighborhood: 'Area', action: 'Decision',
  matches: 'Nearby reports', iscorrect: 'Verdict', correcteddepartment: 'Corrected to',
  escalatedto: 'Escalated to', newstatus: 'Status', votecount: 'Confirmations',
  decision: 'Decision', mergedvotes: 'Merged reports', mergedinto: 'Merged into',
};

function friendlyValue(key: string, v: unknown): string {
  const k = key.toLowerCase();
  if (Array.isArray(v)) return v.map(String).join(', ').replace(/_/g, ' ');
  if (k === 'category') return CATEGORY_LABEL[v as Category] || String(v);
  if (k === 'severity') return `${v}/5`;
  if (k === 'slahours') return `${v}h`;
  if (k === 'iscorrect') return v ? 'Consistent ✓' : 'Correction needed';
  if (k === 'action' || k === 'decision') {
    const s = String(v);
    return s === 'create_new' ? 'New case created' : s === 'merge' ? 'Merged as confirmation' : s.replace(/_/g, ' ');
  }
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v).replace(/_/g, ' ');
}

/** Curate a decision result into clean, user-facing chips (hide technical noise). */
function cleanResult(result: unknown): { label: string; value: string }[] {
  if (result == null) return [];
  if (typeof result === 'string') return result.length <= 90 ? [{ label: '', value: result }] : [];
  if (typeof result !== 'object') return [{ label: '', value: String(result) }];
  const out: { label: string; value: string }[] = [];
  for (const [k, v] of Object.entries(result as Record<string, unknown>)) {
    if (v == null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (HIDE_KEYS.has(k.toLowerCase())) continue;
    out.push({ label: KEY_LABEL[k.toLowerCase()] || k.replace(/_/g, ' '), value: friendlyValue(k, v) });
  }
  return out.slice(0, 4);
}

/** Friendly name for the tool/model used (hide raw model IDs from the public). */
function prettyTool(t?: string): string | null {
  if (!t) return null;
  const s = t.toLowerCase();
  if (s.includes('embedding')) return 'Gemini embeddings';
  if (s.startsWith('gemini')) return 'Gemini AI';
  if (s.includes('maps')) return 'Google Maps';
  if (s.includes('internal') || s.includes('planner') || s.includes('resolver') || s.includes('watcher') || s.includes('branch') || s.includes('human')) return 'Caseworker engine';
  return t;
}

export default function Ledger({ decisions, working = false }: { decisions: Decision[]; working?: boolean }) {
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [decisions.length]);

  if (decisions.length === 0) {
    return <div className="ledger-waiting">⏳ The caseworker is starting… decisions will stream in here.</div>;
  }

  return (
    <ol className={`ledger ${working ? 'live-frame' : ''}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        {decisions.map((d, i) => (
          <motion.li
            key={`${d.step}-${d.createdAt}-${i}`}
            layout
            variants={decisionV}
            initial="initial"
            animate="animate"
            exit="exit"
            transition={{ layout: SPRING.layout, ...SPRING.gentle }}
            className={['ledger-item', `step-${d.step}`, d.wasCorrection ? 'correction' : ''].join(' ').trim()}
          >
            <motion.span className="ledger-line" initial={{ scaleY: 0 }} animate={{ scaleY: 1 }} transition={{ duration: 0.4, ease: EASE.out, delay: 0.1 }} />
            <motion.span className="ledger-dot" initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ ...SPRING.pop, delay: 0.08 }}>
              {ICON[d.step] || '•'}
            </motion.span>
            <div className="ledger-body">
              <div className="ledger-head">
                <span className="ledger-step">{LABEL[d.step] || d.step}</span>
                <span className="ledger-agent">{d.agent}</span>
                {d.wasCorrection && <span className="ledger-correction-badge">⟳ Self-corrected</span>}
                <span className="ledger-conf">{Math.round(d.confidence * 100)}%</span>
              </div>
              <div className="ledger-conf-bar"><i style={{ width: `${Math.round(d.confidence * 100)}%` }} /></div>
              <div className="ledger-reason">{d.reasoning}</div>
              {prettyTool(d.toolChosen) && <div className="ledger-tool">🔧 {prettyTool(d.toolChosen)}</div>}
              {cleanResult(d.result).length > 0 && (
                <div className="ledger-result">
                  {cleanResult(d.result).map((c, idx) => (
                    <span className="ledger-chip" key={idx}>
                      {c.label && <b>{c.label}: </b>}
                      {c.value}
                    </span>
                  ))}
                </div>
              )}
            </div>
            {d.wasCorrection && (
              <motion.span className="reflect-ring" initial={{ scale: 0.6, opacity: 0.9 }} animate={{ scale: 1.9, opacity: 0 }} transition={{ duration: 0.9, ease: EASE.out }} />
            )}
          </motion.li>
        ))}
      </AnimatePresence>

      {working && (
        <li className="thinking-row">
          <span className="thinking-dot">⋯</span>
          <span className="thinking-lines"><i /><i /><i /></span>
        </li>
      )}
      <div ref={endRef} />
    </ol>
  );
}
