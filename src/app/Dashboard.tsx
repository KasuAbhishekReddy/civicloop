import { useEffect, useState } from 'react';
import { AnimatePresence, animate, motion, useMotionValue, useTransform } from 'motion/react';
import type { View } from '../App';
import type { CivicCase } from '../types';
import { useCases, useUserLocation, setUserLocation, runWatcher } from '../store';
import { getUserCoords, reverseGeocode } from '../geo';
import { EASE, hoverLift, itemV, listV } from '../motion-tokens';
import { dashboardStats, gridCity } from '../ui';
import MiniMap from './MiniMap';
import CaseCard from './CaseCard';

function Counter({ value, suffix = '', className }: { value: number; suffix?: string; className?: string }) {
  const mv = useMotionValue(0);
  const out = useTransform(mv, (v) => Math.round(v).toLocaleString() + suffix);
  useEffect(() => {
    const controls = animate(mv, value, { duration: 0.9, ease: EASE.out });
    return () => controls.stop();
  }, [value]);
  return <motion.span className={className}>{out}</motion.span>;
}

export default function Dashboard({ go }: { go: (v: View) => void }) {
  const cases = useCases();
  const userLocation = useUserLocation();
  const [toast, setToast] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'critical' | 'active' | 'resolved'>('all');
  const [visible, setVisible] = useState(6);

  // Detect the user's real location once and record it (drives the "you are here"
  // pin, the GRID compass label, and the report form's default spot).
  useEffect(() => {
    if (userLocation) return;
    let cancelled = false;
    (async () => {
      const coords = await getUserCoords();
      if (cancelled || !coords) return;
      const place = await reverseGeocode(coords.lat, coords.lng);
      if (cancelled) return;
      setUserLocation({ ...coords, ...place });
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onRunWatcher = () => {
    const n = runWatcher();
    setToast(n > 0 ? `SLA-Watcher escalated ${n} overdue case${n > 1 ? 's' : ''} — no human prompt.` : 'No overdue open cases right now.');
    setTimeout(() => setToast(null), 4200);
  };

  const s = dashboardStats(cases);
  const stats = [
    { key: 'issues', tone: 'blue', ic: '📋', value: s.activeIssues, label: 'Active Issues' },
    { key: 'resolved', tone: 'green', ic: '✅', value: s.resolvedCases, label: 'Resolved Cases' },
    { key: 'hazards', tone: 'red', ic: '⚠️', value: s.activeHazards, label: 'Active Hazards' },
    { key: 'sla', tone: 'amber', ic: '⏱️', value: s.slaWarnPct, suffix: '%', label: 'SLA Warnings' },
  ] as const;

  // Active dispatch first (just-submitted, then hazards/unresolved on top), resolved last.
  const now = Date.now();
  const ranked = [...cases].sort((a, b) => {
    const w = (c: CivicCase) =>
      (now - new Date(c.createdAt).getTime() < 120000 ? 1000 : 0) + // a just-filed report floats to the top
      (c.status === 'resolved' ? 0 : 1) * 100 +
      (c.sla?.breached ? 50 : 0) +
      c.severity;
    return w(b) - w(a);
  });

  const isCritical = (c: CivicCase) => c.severity >= 4 || !!c.sla?.breached || c.status === 'escalated';
  const matches = (c: CivicCase) =>
    filter === 'all' ? true
    : filter === 'critical' ? isCritical(c)
    : filter === 'active' ? c.status !== 'resolved'
    : c.status === 'resolved';
  const filtered = ranked.filter(matches);
  const shown = filtered.slice(0, visible);
  const FILTERS = [
    { key: 'all' as const, label: 'All', count: cases.length },
    { key: 'critical' as const, label: '🔴 Critical', count: cases.filter(isCritical).length },
    { key: 'active' as const, label: '🛰️ Active', count: cases.filter((c) => c.status !== 'resolved').length },
    { key: 'resolved' as const, label: '✅ Resolved', count: cases.filter((c) => c.status === 'resolved').length },
  ];
  const pickFilter = (f: typeof filter) => { setFilter(f); setVisible(6); };

  return (
    <div className="screen dispatch">
      <motion.section className="intro" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.4, ease: EASE.out }}>
        <div className="intro-main">
          <h1 className="intro-title">Grid Dispatch &amp; Analytics</h1>
          <p className="intro-sub">
            Telemetry and intelligent routing of local city hazards. An autonomous AI caseworker
            categorizes, routes, self-corrects and escalates every report — and shows its reasoning to everyone.
          </p>
        </div>
        <div className="intro-actions">
          <motion.button className="btn primary" onClick={() => go({ name: 'report' })} {...hoverLift}>📸 Report an issue</motion.button>
          <motion.button className="btn ghost" onClick={onRunWatcher} {...hoverLift}>⏱️ Run SLA-Watcher</motion.button>
        </div>
      </motion.section>

      <AnimatePresence>
        {toast && (
          <motion.div className="toast" initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }}>
            <span>⏰</span> {toast}
          </motion.div>
        )}
      </AnimatePresence>

      <motion.section className="stats" variants={listV} initial="hidden" animate="show">
        {stats.map((st) => (
          <motion.div key={st.key} className={`stat ${st.tone}`} variants={itemV} {...hoverLift}>
            <span className="stat-ic">{st.ic}</span>
            <span className="stat-body">
              <Counter className="stat-num" value={st.value} suffix={'suffix' in st ? st.suffix : ''} />
              <span className="stat-label">{st.label}</span>
            </span>
          </motion.div>
        ))}
      </motion.section>

      <div className="sec-label">
        <span className="sl-left"><span className="sl-ic">🗺️</span> Grid Monitor</span>
        <span className="sl-note">Tap pins to display dispatcher cards</span>
      </div>
      <div className="gridmon">
        <span className="grid-pill"><span className="gp-ic">🧭</span> GRID: {gridCity(userLocation)}</span>
        <MiniMap cases={cases} userLocation={userLocation} onSelect={(id) => go({ name: 'case', caseId: id })} />
      </div>

      <div className="sec-label">
        <span className="sl-left"><span className="sl-ic">🛰️</span> Active Dispatch <span className="sl-count">{filtered.length}</span></span>
        <span className="sl-note">Live civic hazard feed</span>
      </div>
      <div className="dispatch-filters">
        {FILTERS.map((f) => (
          <button key={f.key} type="button" className={`opt ${filter === f.key ? 'sel' : ''}`} onClick={() => pickFilter(f.key)}>
            {f.label}<span className="opt-count">{f.count}</span>
          </button>
        ))}
      </div>
      <motion.div className="hcards" variants={listV} initial="hidden" animate="show">
        <AnimatePresence>
          {shown.map((c) => (
            <CaseCard key={c.caseId} c={c} onOpen={() => go({ name: 'case', caseId: c.caseId })} />
          ))}
        </AnimatePresence>
      </motion.div>
      {filtered.length === 0 && (
        <p className="dispatch-empty">
          {cases.length === 0
            ? 'No reports yet — tap 📸 Report an issue to file the first one.'
            : 'No cases match this filter.'}
        </p>
      )}
      {filtered.length > visible && (
        <button type="button" className="show-more" onClick={() => setVisible((v) => v + 6)}>
          Show {Math.min(6, filtered.length - visible)} more · {filtered.length - visible} remaining
        </button>
      )}
    </div>
  );
}
