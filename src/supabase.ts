// CivicLoop — Supabase client (optional backend).
//
// If VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY are set in .env, the app uses
// Supabase as the shared, realtime source of truth (cases + metrics). If they're
// absent (or still the placeholder), `supabase` is null and the app falls back to
// local-only mode (localStorage) — exactly like today. Same graceful-degradation
// pattern the app already uses for Maps and Gemini.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

// Treat the .env.example placeholders as "unset" so a half-filled env never
// produces a broken client.
const isPlaceholder = (v: string) => !v || v.includes('your-') || v.includes('<');

export const supabaseEnabled = !isPlaceholder(url) && !isPlaceholder(anonKey);

export const supabase: SupabaseClient | null = supabaseEnabled
  ? createClient(url, anonKey, {
      auth: { persistSession: false },
      realtime: { params: { eventsPerSecond: 10 } },
    })
  : null;

if (supabaseEnabled) {
  // eslint-disable-next-line no-console
  console.info('[CivicLoop] Supabase backend enabled →', url);
} else {
  // eslint-disable-next-line no-console
  console.info('[CivicLoop] Supabase not configured — using local (localStorage) mode.');
}
