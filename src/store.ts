// CivicLoop — tiny reactive store (no external state lib).
// Holds cases + metrics + the user's real location in memory, seeded from /data.

import { useSyncExternalStore } from 'react';
import type { CivicCase, Decision, GeoLocation, Metrics, Status } from './types';
import type { UserLocation } from './geo';
import { cloneCases, cloneMetrics, primaryRule } from './seed';
import { buildPipeline, ReportInput, PipelineStep } from './engine';
import {
  supabaseEnabled,
  loadAllFromSupabase,
  upsertCaseRemote,
  deleteCaseRemote,
  upsertMetricsRemote,
  subscribeRealtime,
} from './backend';

interface State {
  cases: CivicCase[];
  metrics: Metrics;
  userLocation: UserLocation | null;
}

// ---- Persistence (survive a page refresh) ----
const STORAGE_KEY = 'civicloop:v4'; // bump invalidates older cached seeds (v4 = demo data removed, boots empty)
const hasLS = typeof localStorage !== 'undefined';

// Stable anonymous identity for THIS viewer, persisted across reloads so the same
// browser is recognized as the AUTHOR of its own reports. There is no real login,
// so an "account" here is this browser's stored id: a different browser/device gets
// a different id and therefore cannot delete reports it didn't file.
const VIEWER_KEY = 'civicloop:viewerId';
function loadViewerId(): string {
  const fresh = 'anon-' + Math.random().toString(16).slice(2, 10);
  if (!hasLS) return fresh;
  try {
    const existing = localStorage.getItem(VIEWER_KEY);
    if (existing) return existing;
    localStorage.setItem(VIEWER_KEY, fresh);
  } catch { /* ignore */ }
  return fresh;
}
const viewerId = loadViewerId();

function loadPersisted(): State | null {
  if (!hasLS) return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const j = JSON.parse(raw);
    if (!j || !Array.isArray(j.cases) || j.cases.length === 0) return null;
    return {
      // Locally-persisted cases were all filed in THIS browser, so adopt them under
      // the current viewer id — keeps them deletable by their author now that
      // ownership is persistent.
      cases: (j.cases as CivicCase[]).map((c) => ({ ...c, createdBy: viewerId })),
      metrics: (j.metrics as Metrics) || cloneMetrics(),
      userLocation: (j.userLocation as UserLocation) || null,
    };
  } catch {
    return null;
  }
}

const restored = loadPersisted();
let state: State = restored || { cases: cloneCases(), metrics: cloneMetrics(), userLocation: null };
const listeners = new Set<() => void>();
const streamingIds = new Set<string>(); // case ids whose decisions are actively streaming right now
function setStreaming(id: string, on: boolean) {
  if (on) streamingIds.add(id);
  else streamingIds.delete(id);
  emit();
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
function doPersist() {
  if (!hasLS) return;
  const payload = { cases: state.cases, metrics: state.metrics, userLocation: state.userLocation };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Quota exceeded (uploaded photos are large) — save a slim copy without photo data URLs.
    try {
      const slim = { ...payload, cases: state.cases.map((c) => ({ ...c, photoDataUrl: undefined })) };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
    } catch { /* give up silently */ }
  }
}
function persist() {
  if (!hasLS) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(doPersist, 300); // coalesce rapid updates (decision streaming)
}

function emit() { listeners.forEach((l) => l()); }
function subscribe(l: () => void) { listeners.add(l); return () => { listeners.delete(l); }; }
function getState() { return state; }
function set(next: Partial<State>) { state = { ...state, ...next }; persist(); emit(); }
function nowIso() { return new Date().toISOString(); }

/** Clear persisted state + reload the seed demo (handy to reset between demos). */
export function resetDemo() {
  if (hasLS) localStorage.removeItem(STORAGE_KEY);
  set({ cases: cloneCases(), metrics: cloneMetrics(), userLocation: null });
}

// ---- local writes (no backend) ----
function writeCaseLocal(next: CivicCase) {
  const exists = state.cases.some((c) => c.caseId === next.caseId);
  const cases = exists ? state.cases.map((c) => (c.caseId === next.caseId ? next : c)) : [next, ...state.cases];
  set({ cases });
}

// ---- local + remote writes (mirror to Supabase when configured) ----
function upsertCase(next: CivicCase) {
  writeCaseLocal(next);
  scheduleRemoteCaseUpsert(next);
}
function bumpMetric(key: keyof Metrics, by = 1) {
  const m = state.metrics;
  const next: Metrics = { ...m, [key]: (m[key] as number) + by, lastUpdated: nowIso() };
  set({ metrics: next });
  void upsertMetricsRemote(next);
}

// ============================================================================
// Supabase backend wiring (active only when VITE_SUPABASE_* env is set).
// Local state stays the animation source of truth; we mirror writes to Supabase
// (debounced per case so decision-streaming bursts coalesce) and merge realtime
// changes from other clients back in. See src/backend.ts.
// ============================================================================

function tsMs(iso?: string | null): number {
  if (!iso) return 0;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? 0 : t;
}

const remoteTimers = new Map<string, ReturnType<typeof setTimeout>>();
function scheduleRemoteCaseUpsert(c: CivicCase) {
  if (!supabaseEnabled) return;
  const existing = remoteTimers.get(c.caseId);
  if (existing) clearTimeout(existing);
  remoteTimers.set(
    c.caseId,
    setTimeout(() => {
      remoteTimers.delete(c.caseId);
      const latest = state.cases.find((x) => x.caseId === c.caseId);
      void upsertCaseRemote(latest || c);
    }, 350),
  );
}

// Apply changes that ORIGINATED remotely — local-only writes (never echo back).
function applyRemoteCaseUpsert(next: CivicCase) {
  const local = state.cases.find((c) => c.caseId === next.caseId);
  // Ignore a stale echo that would clobber newer local state (e.g. mid-stream).
  if (local && tsMs(next.updatedAt) < tsMs(local.updatedAt)) return;
  writeCaseLocal(next);
}
function applyRemoteCaseDelete(caseId: string) {
  if (!state.cases.some((c) => c.caseId === caseId)) return;
  set({ cases: state.cases.filter((c) => c.caseId !== caseId) });
}
function applyRemoteMetrics(m: Metrics) {
  if (tsMs(m.lastUpdated) < tsMs(state.metrics.lastUpdated)) return;
  set({ metrics: m });
}

async function hydrateFromSupabase() {
  const data = await loadAllFromSupabase();
  if (!data) return; // disabled or load error — keep local state
  // Supabase is the shared source of truth: adopt its cases (may be empty).
  const patch: Partial<State> = { cases: data.cases };
  if (data.metrics) patch.metrics = data.metrics;
  set(patch);
}

if (supabaseEnabled) {
  void hydrateFromSupabase();
  subscribeRealtime({
    onCaseUpsert: applyRemoteCaseUpsert,
    onCaseDelete: applyRemoteCaseDelete,
    onMetrics: applyRemoteMetrics,
  });
}

// ---- Hooks ----
export function useAppState(): State { return useSyncExternalStore(subscribe, getState, getState); }
export function useCases(): CivicCase[] { return useAppState().cases; }
export function useCase(id?: string): CivicCase | undefined { return useAppState().cases.find((c) => c.caseId === id); }
export function useMetrics(): Metrics { return useAppState().metrics; }
export function useUserLocation(): UserLocation | null { return useAppState().userLocation; }
/** True only while a case's decisions are actively streaming in (drives the live ledger indicator). */
export function useIsStreaming(id?: string): boolean {
  return useSyncExternalStore(subscribe, () => !!id && streamingIds.has(id), () => false);
}

// ---- Location: record the viewer's real place ----
// Drives the "you are here" map pin, the GRID compass label, and the report
// form's default spot. We intentionally do NOT move any cases here — every case
// carries its own real, citizen-picked location. (This used to translate the 18
// demo seed cases to sit around the user; that re-anchoring was removed with the
// demo data, because on a real report it dragged the pin off the spot the
// citizen actually picked.)
export function setUserLocation(loc: UserLocation) {
  set({ userLocation: loc });
}

// ---- Actions ----
let counter = 2000;
function newCaseId() { counter += 1; return `CASE-${counter}`; }

export async function submitReport(
  input: ReportInput,
): Promise<{ ok: true; caseId: string } | { ok: false; reason: string }> {
  const caseId = newCaseId();
  const { base, steps } = buildPipeline(caseId, input);

  // Anchor the new report at the user's REAL location when we have it.
  let location: GeoLocation = base.location || { lat: 12.9611, lng: 77.6387, address: 'Bengaluru', neighborhood: '', ward: '' };
  const u = state.userLocation;
  if (u && !input.location) {
    const jitter = input.sampleKey ? 0.0045 : 0; // samples land "nearby", custom reports land exactly on you
    const exact = !input.sampleKey; // a custom report is filed at the user's precise spot
    location = {
      lat: u.lat + (Math.random() - 0.5) * jitter * 2,
      lng: u.lng + (Math.random() - 0.5) * jitter * 2,
      address: exact && u.address ? u.address : u.city ? `Near ${u.label}, ${u.city}` : `Near ${u.label}`,
      neighborhood: u.label,
      ward: u.ward || location.ward || 'Local ward',
    };
  }

  // REAL AI first: validate relevance + fetch decisions BEFORE creating the case,
  // so an irrelevant photo is rejected and never shows up as a case.
  const real = await fetchReal(input, location);
  if (real) {
    if (real.rejected || real.case?.isCivicIssue === false) {
      return {
        ok: false,
        reason: real.case?.rejectReason || 'That photo doesn’t look like a civic issue. Please upload a photo of the actual problem.',
      };
    }
    createFreshCase(caseId, base, location);
    bumpMetric('reported');
    void streamRealDecisions(caseId, real);
    return { ok: true, caseId };
  }

  // Fallback: simulated pipeline (keyless / offline) — photo validation isn't possible here.
  createFreshCase(caseId, base, location);
  bumpMetric('reported');
  streamSimulated(caseId, steps);
  return { ok: true, caseId };
}

function createFreshCase(caseId: string, base: Partial<CivicCase>, location: GeoLocation) {
  const fresh: CivicCase = {
    caseId,
    title: base.title || 'New civic report',
    category: base.category || 'other',
    severity: base.severity ?? 3,
    hazardFlags: base.hazardFlags || [],
    description: base.description || '',
    status: 'in_progress',
    confidence: base.confidence ?? 0.7,
    photoDataUrl: base.photoDataUrl,
    location,
    voteCount: 1,
    confirmations: [],
    createdBy: viewerId,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    resolvedAt: null,
    decisions: [],
  };
  upsertCase(fresh);
}

/** Call the dev /api/caseworker endpoint (real Gemini). Returns data, or null on no-key/error/timeout. */
async function fetchReal(input: ReportInput, location: GeoLocation): Promise<Record<string, any> | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch('/api/caseworker', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        note: input.note,
        photoDataUrl: input.photoDataUrl,
        category: input.category,
        severity: input.severity,
        location: { lat: location.lat, lng: location.lng, address: location.address, neighborhood: location.neighborhood, ward: location.ward },
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.mode === 'real' ? data : null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function patchCase(caseId: string, patch: Partial<CivicCase>) {
  const c = state.cases.find((x) => x.caseId === caseId);
  if (!c) return;
  upsertCase({ ...c, ...patch, updatedAt: nowIso() });
}

function appendDecision(caseId: string, d: Decision) {
  const c = state.cases.find((x) => x.caseId === caseId);
  if (!c) return;
  upsertCase({ ...c, decisions: [...c.decisions, d], updatedAt: nowIso() });
}

/** Stream the REAL Gemini decisions in with the live-ledger animation timing. */
async function streamRealDecisions(caseId: string, data: any) {
  setStreaming(caseId, true);
  const cf = data.case;
  const decisions = (data.decisions || []) as Decision[];
  for (let i = 0; i < decisions.length; i++) {
    await delay(i === 0 ? 250 : 700);
    const d = decisions[i];
    appendDecision(caseId, d);
    if (d.step === 'intake') {
      patchCase(caseId, {
        category: cf.category, severity: cf.severity, hazardFlags: cf.hazardFlags,
        description: cf.description, confidence: cf.confidence, title: cf.title,
      });
    }
    if (d.step === 'route' || d.step === 'reflect') {
      patchCase(caseId, { routedDepartment: cf.routedDepartment, sla: cf.sla, status: 'routed' });
    }
  }
  patchCase(caseId, { status: cf.status || 'routed', routedDepartment: cf.routedDepartment, sla: cf.sla });
  bumpMetric('routed');
  setStreaming(caseId, false);
}

/** Stream the deterministic simulated decisions (keyless demo / fallback). */
function streamSimulated(caseId: string, steps: PipelineStep[]) {
  setStreaming(caseId, true);
  let cumulative = 0;
  for (const step of steps) {
    cumulative += step.delayMs;
    setTimeout(() => {
      const current = state.cases.find((c) => c.caseId === caseId);
      if (!current) return;
      const updated: CivicCase = { ...current, ...(step.casePatch || {}), decisions: [...current.decisions, step.decision], updatedAt: nowIso() };
      upsertCase(updated);
      if (step.decision.step === 'route' && !step.decision.wasCorrection) bumpMetric('routed');
    }, cumulative);
  }
  setTimeout(() => setStreaming(caseId, false), cumulative + 150);
}

export function runWatcher(): number {
  const now = Date.now();
  const escalatable: Status[] = ['routed', 'in_progress'];
  let escalated = 0;

  state.cases.forEach((c) => {
    if (!c.sla || c.sla.breached) return;
    if (!escalatable.includes(c.status)) return;
    if (new Date(c.sla.dueAt).getTime() >= now) return;

    const rule = primaryRule(c.category);
    const curTier = c.routedDepartment?.tier ?? 1;
    const next = rule.escalationTiers.find((t) => t.tier === curTier + 1) || rule.escalationTiers[rule.escalationTiers.length - 1];
    const breachedHours = Math.max(1, Math.round((now - new Date(c.sla.dueAt).getTime()) / 3600000));

    const decision: Decision = {
      step: 'escalate',
      agent: 'SLA-Watcher (Proactive Engine)',
      goal: 'Detect SLA breaches with no human prompt and escalate to the next authority tier.',
      toolChosen: 'scheduled function / runWatcherNow',
      toolInput: { caseId: c.caseId, breachedHours },
      result: { escalatedTo: next.name, newTier: next.tier, newStatus: 'escalated' },
      reasoning: `SLA breached by ~${breachedHours}h. Auto-escalating ${c.routedDepartment?.name ?? 'department'} from Tier ${curTier} → ${next.name} (Tier ${next.tier}). No human prompt.`,
      confidence: 0.95,
      wasCorrection: false,
      createdAt: nowIso(),
    };

    upsertCase({
      ...c,
      status: 'escalated',
      routedDepartment: { name: c.routedDepartment?.name ?? rule.department.name, contact: next.contact, tier: next.tier },
      sla: { ...c.sla, tier: next.tier, breached: true },
      decisions: [...c.decisions, decision],
      updatedAt: nowIso(),
    });
    escalated += 1;
  });

  if (escalated > 0) bumpMetric('escalated', escalated);
  return escalated;
}

/** Has the current viewer already confirmed this case? */
export function isConfirmedByMe(c: CivicCase): boolean {
  return !!c.confirmations?.includes(viewerId);
}

/** Toggle the current viewer's "I see this too" confirmation — one vote per viewer. */
export function confirmCase(caseId: string): void {
  const c = state.cases.find((x) => x.caseId === caseId);
  if (!c) return;
  const has = !!c.confirmations?.includes(viewerId);
  const confirmations = has
    ? (c.confirmations || []).filter((x) => x !== viewerId)
    : [...(c.confirmations || []), viewerId];
  const voteCount = Math.max(0, c.voteCount + (has ? -1 : 1));
  upsertCase({ ...c, confirmations, voteCount, updatedAt: nowIso() });
}

/** True if the current viewer is the author who filed this case. */
export function isMine(c: CivicCase): boolean {
  return !!c.createdBy && c.createdBy === viewerId;
}

/**
 * Delete a report. Only the viewer who SUBMITTED it may remove it — a visitor on a
 * different browser/account can't. Returns true if the case was deleted.
 */
export function deleteCase(caseId: string): boolean {
  const c = state.cases.find((x) => x.caseId === caseId);
  if (!c || c.createdBy !== viewerId) return false;
  set({ cases: state.cases.filter((x) => x.caseId !== caseId) });
  void deleteCaseRemote(caseId);
  return true;
}
