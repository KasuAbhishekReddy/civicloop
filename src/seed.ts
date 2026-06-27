// Seed data loaders. The JSON files live in /data at the repo root and are the
// same seed used by the real app (so the preview matches the submission demo).
import rawCases from '../data/seed-cases.json';
import rawMetrics from '../data/seed-metrics.json';
import rawKB from '../data/routingKB.json';
import type { CivicCase, Metrics } from './types';

export interface KBRule {
  id: string;
  issueType: string;
  keywords: string[];
  department: { name: string; contact: string; jurisdictionHint: string };
  slaHours: number;
  escalationTiers: { name: string; contact: string; tier: number }[];
  routingNotes: string;
}

export const SEED_CASES = rawCases as unknown as CivicCase[];
export const SEED_METRICS = rawMetrics as unknown as Metrics;
export const ROUTING_KB = rawKB as unknown as KBRule[];

export function cloneCases(): CivicCase[] {
  return JSON.parse(JSON.stringify(SEED_CASES));
}

export function cloneMetrics(): Metrics {
  return JSON.parse(JSON.stringify(SEED_METRICS));
}

/** Primary routing rule for a category (prefers the canonical `kb_<category>` rule). */
export function primaryRule(category: string): KBRule {
  return (
    ROUTING_KB.find((r) => r.id === `kb_${category}`) ||
    ROUTING_KB.find((r) => r.issueType === category) ||
    ROUTING_KB.find((r) => r.id === 'kb_other')!
  );
}
