import { motion } from 'motion/react';
import type { CivicCase } from '../types';
import { deleteCase, isMine } from '../store';
import { CATEGORY_LABEL, caseImage, fallbackImage, isHazard, severityBadge, slaBreached, STATUS_LABEL } from '../ui';
import { hoverCard, itemV } from '../motion-tokens';

function PinIcon() {
  return (
    <svg className="i-pin" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M12 21s7-6.4 7-11a7 7 0 1 0-14 0c0 4.6 7 11 7 11Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <circle cx="12" cy="10" r="2.4" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}

/** Image-forward "dispatcher" hazard card (matches the Grid Dispatch UI). */
export default function CaseCard({ c, onOpen }: { c: CivicCase; onOpen: () => void }) {
  const sev = severityBadge(c.severity);
  const breached = slaBreached(c);
  const owned = isMine(c);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); }
  };
  const onDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (window.confirm('Delete this report? This cannot be undone.')) deleteCase(c.caseId);
  };

  return (
    <motion.article
      className="hcard"
      layout
      variants={itemV}
      {...hoverCard}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={onKey}
      aria-label={`Open case ${c.title}`}
    >
      <div className="hcard-media">
        <img
          src={caseImage(c)}
          alt={c.title}
          loading="lazy"
          onError={(e) => {
            const img = e.currentTarget;
            if (img.src.startsWith('data:') || img.dataset.fb) return; // never replace the user's uploaded photo
            img.dataset.fb = '1';
            img.src = fallbackImage(c);
          }}
        />
        {isHazard(c) && <span className="hcard-tag">⚠ HAZARD</span>}
        {owned && (
          <button
            type="button"
            className="hcard-del"
            title="Delete your report"
            aria-label="Delete your report"
            onClick={onDelete}
            onKeyDown={(e) => e.stopPropagation()}
          >
            🗑
          </button>
        )}
      </div>

      <div className="hcard-body">
        <div className="hcard-badges">
          <span className={`pill sev-${sev.tone}`}>{sev.label}</span>
          <span className={`pill st st-${c.status}`}>{STATUS_LABEL[c.status]}</span>
          <span className="hcard-cat">{CATEGORY_LABEL[c.category]}</span>
        </div>

        <h3 className="hcard-title">{c.title}</h3>
        <p className="hcard-desc">{c.description}</p>

        <span className="hcard-loc">
          <PinIcon />
          {c.location?.address || c.location?.neighborhood || 'Location pending'}
        </span>

        <div className="hcard-foot">
          {breached && <span className="pill sla-breached">⚠ SLA BREACHED</span>}
          {c.voteCount > 1 && <span className="pill votes-pill">👍 {c.voteCount}</span>}
          <span className="hcard-go" aria-hidden>→</span>
        </div>
      </div>
    </motion.article>
  );
}
