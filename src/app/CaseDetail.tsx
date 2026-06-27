import { motion } from 'motion/react';
import type { View } from '../App';
import { useCase, confirmCase, isConfirmedByMe, isMine, deleteCase, useIsStreaming } from '../store';
import { EASE, hoverLift, itemV, listV } from '../motion-tokens';
import {
  CATEGORY_LABEL,
  caseImage,
  fallbackImage,
  isHazard,
  severityBadge,
  slaBreached,
  STATUS_LABEL,
} from '../ui';
import { hasGoogleMaps } from '../googleMaps';
import Ledger from './Ledger';
import StreetView from './StreetView';

function fmt(dt?: string | null) {
  if (!dt) return '—';
  try {
    return new Date(dt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
  } catch {
    return dt;
  }
}

export default function CaseDetail({ caseId, go }: { caseId: string; go: (v: View) => void }) {
  const c = useCase(caseId);
  const streaming = useIsStreaming(caseId);

  if (!c) {
    return (
      <div className="screen dispatch">
        <button className="back" onClick={() => go({ name: 'dashboard' })}>← Dashboard</button>
        <p>Case not found.</p>
      </div>
    );
  }

  const working = streaming; // live "thinking" only while decisions are actively streaming
  const sev = severityBadge(c.severity);
  const breached = slaBreached(c);
  const mine = isConfirmedByMe(c);
  const owned = isMine(c);
  const onDelete = () => {
    if (window.confirm('Delete this report? This cannot be undone.')) {
      deleteCase(c.caseId);
      go({ name: 'dashboard' });
    }
  };

  return (
    <div className="screen dispatch">
      <button className="back" onClick={() => go({ name: 'dashboard' })}>← Dashboard</button>

      <motion.div
        className="hcard-media"
        style={{
          flex: 'unset',
          width: '100%',
          height: 270,
          minHeight: 0,
          borderRadius: 'var(--r-lg)',
          boxShadow: 'var(--e1)',
          marginTop: 6,
        }}
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.4, ease: EASE.out }}
      >
        <img
          src={caseImage(c)}
          alt={c.title}
          onError={(e) => {
            const img = e.currentTarget;
            if (img.src.startsWith('data:') || img.dataset.fb) return; // never replace the user's uploaded photo
            img.dataset.fb = '1';
            img.src = fallbackImage(c);
          }}
        />
        {isHazard(c) && <span className="hcard-tag">⚠ HAZARD</span>}
      </motion.div>

      <motion.div
        className="case-header"
        style={{ display: 'block' }}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.38, ease: EASE.out }}
      >
        <h1 style={{ margin: '14px 0 4px', letterSpacing: '-0.02em' }}>{c.title}</h1>
        <p className="mono muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
          {c.caseId} · {c.location?.address}
        </p>
        <div className="hcard-badges">
          <span className={`pill sev-${sev.tone}`}>{sev.label}</span>
          <span className={`pill st st-${c.status}`}>{STATUS_LABEL[c.status]}</span>
          <span className="hcard-cat">{CATEGORY_LABEL[c.category]}</span>
          {breached && <span className="pill sla-breached">⚠ SLA BREACHED</span>}
        </div>
      </motion.div>

      <motion.div className="case-grid" variants={listV} initial="hidden" animate="show">
        <motion.div className="kv" variants={itemV}><span>Category</span><strong>{CATEGORY_LABEL[c.category]}</strong></motion.div>
        <motion.div className="kv" variants={itemV}><span>Severity</span><strong>{'●'.repeat(c.severity)}<span className="dim">{'●'.repeat(5 - c.severity)}</span></strong></motion.div>
        <motion.div className="kv" variants={itemV}><span>Routed to</span><strong>{c.routedDepartment?.name ? `${c.routedDepartment.name} (T${c.routedDepartment.tier})` : c.status === 'needs_human_review' ? 'Awaiting human review' : '—'}</strong></motion.div>
        <motion.div className="kv" variants={itemV}><span>SLA due</span><strong className={c.sla?.breached ? 'breached' : ''}>{c.sla ? `${fmt(c.sla.dueAt)}${c.sla.breached ? ' · breached' : ''}` : c.status === 'needs_human_review' ? 'Set after review' : '—'}</strong></motion.div>
        <motion.div className="kv" variants={itemV}><span>Ward</span><strong>{c.location?.ward || '—'}</strong></motion.div>
        <motion.div className="kv" variants={itemV}><span>Confirmations</span><strong>👍 {c.voteCount}</strong></motion.div>
      </motion.div>

      {c.hazardFlags.length > 0 && (
        <motion.div className="hazards" variants={listV} initial="hidden" animate="show">
          {c.hazardFlags.map((h) => <motion.span key={h} className="hazard" variants={itemV}>⚠ {h.replace(/_/g, ' ')}</motion.span>)}
        </motion.div>
      )}

      <div className="case-actions">
        <motion.button
          className={`btn ${mine ? 'primary' : 'ghost'}`}
          onClick={() => confirmCase(c.caseId)}
          {...hoverLift}
          aria-pressed={mine}
        >
          {mine ? `✓ You confirmed this · ${c.voteCount} total` : '👍 Confirm I see this too'}
        </motion.button>
        {mine && <span className="muted small" style={{ marginLeft: 10 }}>Tap again to undo</span>}
        {owned && (
          <motion.button className="btn btn-danger" style={{ marginLeft: 10 }} onClick={onDelete} {...hoverLift}>
            🗑 Delete report
          </motion.button>
        )}
      </div>

      {hasGoogleMaps && c.location && Number.isFinite(c.location.lat) && (
        <section className="panel">
          <h2>🧭 360° Street View <small>drag to look around the location</small></h2>
          <StreetView lat={c.location.lat} lng={c.location.lng} />
        </section>
      )}

      <section className="panel ledger-panel">
        <h2>★ Accountability Ledger {working && <span className="live-dot">live</span>}</h2>
        <p className="muted small">Every decision the AI caseworker makes — goal, tool, reasoning — public and append-only.</p>
        <Ledger decisions={c.decisions} working={working} />
      </section>
    </div>
  );
}
