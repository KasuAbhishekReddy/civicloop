// CivicLoop — single source of truth for motion. Import everywhere so the feel stays consistent.
import type { Transition, Variants } from 'motion/react';

/* ---- DURATIONS (seconds) ---- */
export const D = {
  micro: 0.12,
  chip: 0.18,
  std: 0.22,
  card: 0.32,
  enter: 0.38,
  page: 0.34,
} as const;

/* ---- EASES (cubic-bezier) ---- */
export const EASE = {
  out: [0.16, 1, 0.3, 1] as [number, number, number, number],
  inOut: [0.65, 0, 0.35, 1] as [number, number, number, number],
  back: [0.34, 1.56, 0.64, 1] as [number, number, number, number],
};

/* ---- SPRINGS ---- */
export const SPRING = {
  snappy: { type: 'spring', stiffness: 400, damping: 30, mass: 0.8 } as Transition,
  gentle: { type: 'spring', stiffness: 260, damping: 26 } as Transition,
  layout: { type: 'spring', stiffness: 500, damping: 38 } as Transition,
  pop: { type: 'spring', stiffness: 600, damping: 18 } as Transition,
  celebrate: { type: 'spring', stiffness: 500, damping: 18 } as Transition,
};

/* ---- PRESETS ---- */
export const pageV: Variants = {
  initial: { opacity: 0, y: 12, filter: 'blur(6px)' },
  enter: { opacity: 1, y: 0, filter: 'blur(0px)', transition: { duration: D.page, ease: EASE.out } },
  exit: { opacity: 0, y: -8, filter: 'blur(6px)', transition: { duration: 0.22, ease: EASE.out } },
};

export const listV: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.06, delayChildren: 0.08 } },
};
export const itemV: Variants = {
  hidden: { opacity: 0, y: 16, scale: 0.98 },
  show: { opacity: 1, y: 0, scale: 1, transition: SPRING.snappy },
};

export const decisionV: Variants = {
  initial: { opacity: 0, x: -24, scale: 0.96 },
  animate: { opacity: 1, x: 0, scale: 1, transition: SPRING.gentle },
  exit: { opacity: 0, x: 24, scale: 0.96, transition: { duration: 0.2 } },
};

export const revealV: Variants = {
  hidden: { opacity: 0, y: 28 },
  show: { opacity: 1, y: 0, transition: { duration: D.enter, ease: EASE.out } },
};

/* ---- GESTURE PRESETS ---- */
export const hoverLift = {
  whileHover: { y: -4, scale: 1.02 },
  whileTap: { scale: 0.96 },
  transition: SPRING.snappy,
} as const;

export const hoverCard = {
  whileHover: { y: -3 },
  whileTap: { scale: 0.98 },
  transition: SPRING.snappy,
} as const;

export const tapTab = { whileTap: { scale: 0.9 }, transition: SPRING.snappy } as const;
