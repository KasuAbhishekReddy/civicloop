// CivicLoop — Supabase data access (cases + metrics).
//
// All functions are no-ops that resolve to null when Supabase isn't configured,
// so callers (the store) can fire-and-forget without guarding. Errors are logged,
// never thrown — a backend hiccup must never break the live demo UI.

import { supabase, supabaseEnabled } from './supabase';
import type { CivicCase, Decision, Department, GeoLocation, Metrics, Sla } from './types';

export { supabaseEnabled };

// ---- row <-> domain mappers ------------------------------------------------
// DB columns are snake_case; the app types are camelCase. JSONB columns come back
// already parsed. Postgres `numeric` (confidence) can arrive as a string via
// PostgREST, so numeric fields are coerced defensively.

type CaseRow = Record<string, any>;
type MetricsRow = Record<string, any>;

function rowToCase(r: CaseRow): CivicCase {
  return {
    caseId: r.case_id,
    title: r.title ?? 'New civic report',
    category: r.category ?? 'other',
    severity: Number(r.severity ?? 3),
    hazardFlags: (r.hazard_flags ?? []) as string[],
    description: r.description ?? '',
    status: r.status ?? 'new',
    confidence: Number(r.confidence ?? 0.7),
    photoUrl: r.photo_url ?? undefined,
    photoDataUrl: r.photo_data_url ?? undefined,
    location: (r.location ?? {}) as GeoLocation,
    routedDepartment: (r.routed_department ?? undefined) as Department | undefined,
    sla: (r.sla ?? undefined) as Sla | undefined,
    voteCount: Number(r.vote_count ?? 1),
    confirmations: (r.confirmations ?? []) as string[],
    createdBy: r.created_by ?? undefined,
    createdAt: r.created_at ?? new Date().toISOString(),
    updatedAt: r.updated_at ?? new Date().toISOString(),
    resolvedAt: r.resolved_at ?? null,
    decisions: (r.decisions ?? []) as Decision[],
  };
}

function caseToRow(c: CivicCase): CaseRow {
  return {
    case_id: c.caseId,
    title: c.title,
    category: c.category,
    severity: c.severity,
    hazard_flags: c.hazardFlags ?? [],
    description: c.description ?? '',
    status: c.status,
    confidence: c.confidence,
    photo_url: c.photoUrl ?? null,
    photo_data_url: c.photoDataUrl ?? null,
    location: c.location ?? {},
    routed_department: c.routedDepartment ?? null,
    sla: c.sla ?? null,
    vote_count: c.voteCount,
    confirmations: c.confirmations ?? [],
    created_by: c.createdBy ?? null,
    created_at: c.createdAt,
    updated_at: c.updatedAt,
    resolved_at: c.resolvedAt ?? null,
    decisions: c.decisions ?? [],
  };
}

function rowToMetrics(r: MetricsRow): Metrics {
  return {
    reported: Number(r.reported ?? 0),
    deduped: Number(r.deduped ?? 0),
    routed: Number(r.routed ?? 0),
    resolved: Number(r.resolved ?? 0),
    escalated: Number(r.escalated ?? 0),
    avgTimeToRouteMins: Number(r.avg_time_to_route_mins ?? 0),
    routingAccuracy: r.routing_accuracy ?? 'No cases routed yet',
    lastUpdated: r.last_updated ?? new Date().toISOString(),
  };
}

function metricsToRow(m: Metrics): MetricsRow {
  return {
    id: 'global',
    reported: m.reported,
    deduped: m.deduped,
    routed: m.routed,
    resolved: m.resolved,
    escalated: m.escalated,
    avg_time_to_route_mins: m.avgTimeToRouteMins,
    routing_accuracy: m.routingAccuracy,
    last_updated: m.lastUpdated,
  };
}

// ---- reads -----------------------------------------------------------------

/** Load all cases + the global metrics row. Returns null if disabled or on error. */
export async function loadAllFromSupabase(): Promise<{ cases: CivicCase[]; metrics: Metrics | null } | null> {
  if (!supabase) return null;
  try {
    const [casesRes, metricsRes] = await Promise.all([
      supabase.from('cases').select('*').order('created_at', { ascending: false }),
      supabase.from('metrics').select('*').eq('id', 'global').maybeSingle(),
    ]);
    if (casesRes.error) throw casesRes.error;
    const cases = (casesRes.data ?? []).map(rowToCase);
    const metrics = metricsRes.data ? rowToMetrics(metricsRes.data) : null;
    return { cases, metrics };
  } catch (e) {
    console.warn('[CivicLoop] Supabase load failed:', (e as Error)?.message || e);
    return null;
  }
}

// ---- writes (fire-and-forget) ----------------------------------------------

/** Insert or update a case row. */
export async function upsertCaseRemote(c: CivicCase): Promise<void> {
  if (!supabase) return;
  try {
    const { error } = await supabase.from('cases').upsert(caseToRow(c), { onConflict: 'case_id' });
    if (error) throw error;
  } catch (e) {
    console.warn('[CivicLoop] Supabase upsert case failed:', (e as Error)?.message || e);
  }
}

/** Delete a case row by id. */
export async function deleteCaseRemote(caseId: string): Promise<void> {
  if (!supabase) return;
  try {
    const { error } = await supabase.from('cases').delete().eq('case_id', caseId);
    if (error) throw error;
  } catch (e) {
    console.warn('[CivicLoop] Supabase delete case failed:', (e as Error)?.message || e);
  }
}

/** Upsert the single global metrics row. */
export async function upsertMetricsRemote(m: Metrics): Promise<void> {
  if (!supabase) return;
  try {
    const { error } = await supabase.from('metrics').upsert(metricsToRow(m), { onConflict: 'id' });
    if (error) throw error;
  } catch (e) {
    console.warn('[CivicLoop] Supabase upsert metrics failed:', (e as Error)?.message || e);
  }
}

// ---- realtime --------------------------------------------------------------

export interface RealtimeHandlers {
  onCaseUpsert: (c: CivicCase) => void;
  onCaseDelete: (caseId: string) => void;
  onMetrics: (m: Metrics) => void;
}

/**
 * Subscribe to live row changes so every connected client sees the Ledger update.
 * Returns an unsubscribe function (no-op when disabled).
 */
export function subscribeRealtime(h: RealtimeHandlers): () => void {
  const client = supabase;
  if (!client) return () => {};
  const channel = client
    .channel('civicloop-db')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'cases' }, (payload) => {
      try {
        if (payload.eventType === 'DELETE') {
          const id = (payload.old as CaseRow)?.case_id;
          if (id) h.onCaseDelete(id);
        } else {
          h.onCaseUpsert(rowToCase(payload.new as CaseRow));
        }
      } catch (e) {
        console.warn('[CivicLoop] realtime case handler error:', (e as Error)?.message || e);
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'metrics' }, (payload) => {
      try {
        if (payload.new) h.onMetrics(rowToMetrics(payload.new as MetricsRow));
      } catch (e) {
        console.warn('[CivicLoop] realtime metrics handler error:', (e as Error)?.message || e);
      }
    })
    .subscribe();

  return () => {
    try {
      client.removeChannel(channel);
    } catch {
      /* ignore */
    }
  };
}
