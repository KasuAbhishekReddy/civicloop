// CivicLoop — view-layer UI helpers for the "Grid Dispatch" redesign.
// Pure presentation: maps the domain model (types.ts) onto labels, tones,
// imagery and derived dashboard stats. No store/engine changes.

import type { Category, CivicCase, Status } from './types';
import type { UserLocation } from './geo';

/* ---- Category presentation ---- */
export const CATEGORY_LABEL: Record<Category, string> = {
  pothole: 'Roads & Potholes',
  water_leak: 'Water & Drainage',
  streetlight: 'Power & Streetlights',
  waste: 'Sanitation & Waste',
  other: 'General Civic',
};

export const CATEGORY_EMOJI: Record<Category, string> = {
  pothole: '🕳️', water_leak: '💧', streetlight: '💡', waste: '🗑️', other: '📍',
};

/* ---- Imagery (real photos via Unsplash/Pexels CDNs, no API key) ---- */
// Category-accurate, hand-verified photos (each one was opened & confirmed to
// depict the right subject). Picked deterministically per case for variety.
const CATEGORY_PHOTOS: Record<Category, string[]> = {
  water_leak: [
    'https://images.pexels.com/photos/31560723/pexels-photo-31560723.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop', // jeep through flooded road
    'https://images.pexels.com/photos/28447761/pexels-photo-28447761.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop', // car in standing floodwater
    'https://images.pexels.com/photos/28447770/pexels-photo-28447770.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop', // flooded lane, submerged cars
  ],
  pothole: [
    'https://images.pexels.com/photos/5688465/pexels-photo-5688465.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop',   // textbook pothole + cracks
    'https://images.pexels.com/photos/11849379/pexels-photo-11849379.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop', // severe road collapse, rebar
    'https://images.pexels.com/photos/6018646/pexels-photo-6018646.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop',   // freshly patched pothole
  ],
  streetlight: [
    'https://images.unsplash.com/photo-1655130538261-24db1d3c038c?auto=format&fit=crop&w=640&h=440&q=70', // lit lamp at night
    'https://images.pexels.com/photos/2569861/pexels-photo-2569861.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop', // double-arm civic streetlight
    'https://images.unsplash.com/photo-1760783319282-61dbd911b2ee?auto=format&fit=crop&w=640&h=440&q=70', // dusk twin-panel street lamp
  ],
  waste: [
    'https://images.pexels.com/photos/15847992/pexels-photo-15847992.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop', // overflowing street bin
    'https://images.unsplash.com/photo-1748368426672-9ec462933576?auto=format&fit=crop&w=640&h=440&q=70', // overflowing wheelie bin
    'https://images.unsplash.com/photo-1762187547870-83fbeef1afcf?auto=format&fit=crop&w=640&h=440&q=70', // overflowing communal dumpster
  ],
  other: [
    'https://images.pexels.com/photos/16592683/pexels-photo-16592683.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop', // busy city street
    'https://images.pexels.com/photos/8200445/pexels-photo-8200445.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop',   // residential sidewalk
    'https://images.pexels.com/photos/16150796/pexels-photo-16150796.jpeg?auto=compress&cs=tinysrgb&w=640&h=440&fit=crop', // pedestrian crossing infra
  ],
};

// Deterministic per-case so a card always shows the same photo across renders.
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Category-accurate photo for a case (uploaded photo wins). */
export function caseImage(c: { caseId: string; category: Category; photoDataUrl?: string }): string {
  if (c.photoDataUrl) return c.photoDataUrl;
  const pool = CATEGORY_PHOTOS[c.category] || CATEGORY_PHOTOS.other;
  return pool[hash(c.caseId) % pool.length];
}

/** Always-available fallback if the topical CDN image fails to load. */
export function fallbackImage(c: { caseId: string }): string {
  return `https://picsum.photos/seed/${encodeURIComponent(c.caseId)}/640/440`;
}

/* ---- Severity → CRITICAL/HIGH/MEDIUM/LOW pill ---- */
export type SeverityTone = 'critical' | 'high' | 'medium' | 'low';
export function severityBadge(sev: number): { label: string; tone: SeverityTone } {
  if (sev >= 4) return { label: 'CRITICAL', tone: 'critical' };
  if (sev === 3) return { label: 'HIGH', tone: 'high' };
  if (sev === 2) return { label: 'MEDIUM', tone: 'medium' };
  return { label: 'LOW', tone: 'low' };
}

/* ---- Status → display label (the outlined status pill) ---- */
export const STATUS_LABEL: Record<Status, string> = {
  new: 'OPEN',
  routed: 'ROUTED',
  in_progress: 'IN PROGRESS',
  escalated: 'ESCALATED',
  resolved: 'RESOLVED',
  needs_human_review: 'NEEDS REVIEW',
};

export function isHazard(c: { hazardFlags?: string[] }): boolean {
  return (c.hazardFlags?.length ?? 0) > 0;
}

export function slaBreached(c: CivicCase): boolean {
  return !!c.sla?.breached;
}

/* ---- Derived dashboard stat tiles ---- */
export interface DashStats {
  activeIssues: number;
  resolvedCases: number;
  activeHazards: number;
  slaWarnPct: number;
}

export function dashboardStats(cases: CivicCase[]): DashStats {
  const active = cases.filter((c) => c.status !== 'resolved');
  const resolvedCases = cases.filter((c) => c.status === 'resolved').length;
  const activeHazards = active.filter(isHazard).length;
  const now = Date.now();
  const warn = active.filter((c) => {
    if (!c.sla) return false;
    if (c.sla.breached) return true;
    const due = new Date(c.sla.dueAt).getTime();
    return Number.isFinite(due) && due - now < 12 * 3600 * 1000; // due within 12h
  }).length;
  const slaWarnPct = active.length ? Math.round((warn / active.length) * 100) : 0;
  return { activeIssues: active.length, resolvedCases, activeHazards, slaWarnPct };
}

/** Uppercased grid label for the Grid Monitor compass pill. */
export function gridCity(userLocation?: UserLocation | null): string {
  const name = userLocation?.city || userLocation?.label;
  return (name || 'Local Grid').toUpperCase();
}
