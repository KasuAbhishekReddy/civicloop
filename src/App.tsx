import { useState } from 'react';
import { AnimatePresence, LayoutGroup, MotionConfig, motion } from 'motion/react';
import Nav from './app/Nav';
import Dashboard from './app/Dashboard';
import ReportFlow from './app/ReportFlow';
import CaseDetail from './app/CaseDetail';
import ErrorBoundary from './app/ErrorBoundary';
import { SPRING, pageV, tapTab } from './motion-tokens';

export type View =
  | { name: 'dashboard' }
  | { name: 'report' }
  | { name: 'case'; caseId: string };

export default function App() {
  const [view, setView] = useState<View>({ name: 'dashboard' });

  const go = (v: View) => {
    setView(v);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const key = view.name === 'case' ? `case-${view.caseId}` : view.name;

  return (
    <MotionConfig reducedMotion="user" transition={SPRING.gentle}>
      <LayoutGroup>
        <div className="app">
          <Nav view={view} go={go} />

          <main className="main">
            <AnimatePresence mode="wait">
              <motion.div key={key} variants={pageV} initial="initial" animate="enter" exit="exit">
                <ErrorBoundary>
                  {view.name === 'dashboard' && <Dashboard go={go} />}
                  {view.name === 'report' && <ReportFlow go={go} />}
                  {view.name === 'case' && <CaseDetail caseId={view.caseId} go={go} />}
                </ErrorBoundary>
              </motion.div>
            </AnimatePresence>
          </main>

          <nav className="tabbar">
            <motion.button className={`tab ${view.name === 'dashboard' ? 'active' : ''}`} onClick={() => go({ name: 'dashboard' })} {...tapTab}>
              {view.name === 'dashboard' && <motion.span layoutId="navPillMobile" className="tab-pill" transition={SPRING.snappy} />}
              <span>🏠</span><span>Home</span>
            </motion.button>
            <motion.button className={`tab ${view.name === 'report' ? 'active' : ''}`} onClick={() => go({ name: 'report' })} {...tapTab}>
              {view.name === 'report' && <motion.span layoutId="navPillMobile" className="tab-pill" transition={SPRING.snappy} />}
              <span>📸</span><span>Report</span>
            </motion.button>
          </nav>

          <footer className="footer">
            <span>
              CivicLoop · <strong>Demo mode</strong> — simulated AI Caseworker (no API keys).
              The deployed Google AI Studio build uses real Gemini.
            </span>
          </footer>
        </div>
      </LayoutGroup>
    </MotionConfig>
  );
}
