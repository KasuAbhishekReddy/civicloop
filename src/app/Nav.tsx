import { motion } from 'motion/react';
import type { View } from '../App';
import { SPRING, hoverLift } from '../motion-tokens';

export default function Nav({ view, go }: { view: View; go: (v: View) => void }) {
  return (
    <header className="nav">
      <button className="brand" onClick={() => go({ name: 'dashboard' })} aria-label="CivicLoop home">
        <span className="brand-mark">◎</span>
        <span className="brand-text">
          <strong>CivicLoop</strong>
          <small>Snap it. We'll work the case. The whole city can watch.</small>
        </span>
      </button>
      <nav className="nav-links">
        <span
          className="pill navlink"
          aria-hidden
          style={{
            color: '#0E9F6E',
            background: 'rgba(16,185,129,0.12)',
            padding: '5px 11px',
            fontSize: '10.5px',
            fontWeight: 800,
            letterSpacing: '0.06em',
            pointerEvents: 'none',
          }}
        >
          ● GRID ONLINE
        </span>
        <button className={view.name === 'dashboard' ? 'navlink active' : 'navlink'} onClick={() => go({ name: 'dashboard' })}>
          {view.name === 'dashboard' && <motion.span layoutId="navPillDesktop" className="nav-pill" transition={SPRING.snappy} />}
          Dashboard
        </button>
        <motion.button className="navlink primary" onClick={() => go({ name: 'report' })} {...hoverLift}>
          + Report an issue
        </motion.button>
      </nav>
    </header>
  );
}
