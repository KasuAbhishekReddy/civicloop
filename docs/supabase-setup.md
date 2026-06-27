# Supabase backend — setup (5 minutes)

CivicLoop uses **Supabase** (Postgres + Realtime) as its shared, live backend for
`cases` and `metrics`. It's **optional**: with no Supabase env vars the app runs
local-only (localStorage), exactly as before. Once the two env vars are set,
Supabase becomes the source of truth and the Accountability Ledger updates live
across every connected device.

## 1. Create a project

1. Go to <https://supabase.com> → **New project** (the free tier is plenty).
2. Pick a name + a strong database password, choose a region near you, create it.
3. Wait ~2 min for it to provision.

## 2. Create the tables

1. In the project, open **SQL Editor → New query**.
2. Paste the entire contents of [`supabase/schema.sql`](../supabase/schema.sql) and **Run**.
   - Creates `cases` + `metrics`, enables Row Level Security with permissive demo
     policies, seeds the single `metrics` row, and enables Realtime on both tables.
   - It's idempotent — safe to re-run.

## 3. Get your keys

**Project Settings → API**, copy:

- **Project URL** → `VITE_SUPABASE_URL`
- **anon / public** key → `VITE_SUPABASE_ANON_KEY`

Both are **public / browser-safe** (the anon key is meant to ship in the client;
RLS is what protects the data). Do **not** use the `service_role` key in the app.

## 4. Wire your `.env`

In the project root `.env` (copy from `.env.example` if you don't have one):

```
VITE_SUPABASE_URL=https://YOUR-PROJECT-ref.supabase.co
VITE_SUPABASE_ANON_KEY=eyJhbGciOi...your-anon-key...
```

Restart the dev server (`npm run dev`) — Vite only reads `.env` at startup. On
boot the browser console should log:

```
[CivicLoop] Supabase backend enabled → https://YOUR-PROJECT-ref.supabase.co
```

(If it logs "Supabase not configured", the values are still placeholders.)

## 5. Verify

1. `npm run dev`, open the app, file a report.
2. In Supabase → **Table Editor → cases**, you should see the new row, with its
   `decisions` JSONB Ledger filling in.
3. Open the app in a **second browser/tab** — the new case and live Ledger appear
   there too, via Realtime. That's the "the whole city can watch" loop, now real.

---

## What's stored

| Table     | Shape | Notes |
|-----------|-------|-------|
| `cases`   | one row per case; the append-only Ledger lives in the `decisions` JSONB column | mirrors `src/types.ts` `CivicCase` |
| `metrics` | a single row keyed `global` | dashboard counters |

`routingKB` stays as static client JSON (`data/routingKB.json`) for now.

## How it behaves

- **Local state is still the animation source of truth.** The store mirrors writes
  to Supabase (debounced per case so decision-streaming bursts coalesce) and merges
  realtime changes from other clients back in (`src/backend.ts`, `src/store.ts`).
- **Graceful fallback:** any Supabase error is logged, never thrown — the UI keeps
  working. Remove the env vars to go fully local again.
- **Source of truth:** on load the app adopts whatever cases are in Supabase (may be
  empty on a fresh project — that's expected; seeding demo data is a separate task).

## Known v1 limitations / later hardening

- **Auth:** there's no real login yet — a viewer is identified by a localStorage
  `viewerId`, and RLS is permissive (anon can read + write). Tighten to real
  Supabase **anonymous auth** + `created_by = auth.uid()` policies later.
- **Photos:** `photo_data_url` (base64) is stored inline in the row. Move large
  photos to **Supabase Storage** and keep only a URL.
- **Metrics:** updates are last-write-wins. For high concurrency, switch to a
  Postgres `increment` RPC for atomic counters.
