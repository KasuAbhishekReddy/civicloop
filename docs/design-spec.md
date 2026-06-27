# CivicLoop — Motion + Visual Design Spec

**Implementation-ready.** Build directly against the existing files. **Do not change the public APIs of `store.ts` or `engine.ts`** — every animation in this spec is driven by state those modules already expose (`useCases`, `useCase`, `useMetrics`, `submitReport`, `runWatcher`, `confirmCase`, and the `decisions[]` / `metrics` shape). All work is at the view layer. Stays runnable on Vite + React 19 dev server, no build-config changes.

Ground-truth notes from the current code that this spec respects:
- `App.tsx` is a state router (`view: { name: 'dashboard' | 'report' | 'case'; caseId? }`) with a `go()` navigator and a mobile `.tabbar` (Home / Report). Keep this contract.
- The store streams `Decision` objects onto `case.decisions` via `setTimeout` (over ~5s). Each decision lands exactly once. **Animate off the array, never off a mount counter** (StrictMode-safe).
- `Decision.step` ∈ `plan | intake | geo | dedup | route | reflect | escalate | resolve`; `wasCorrection` flags the self-correction; `escalate` decisions arrive via `runWatcher()`.
- `Metrics` keys: `reported, deduped, routed, resolved, escalated, avgTimeToRouteMins, routingAccuracy` (note: `routingAccuracy` is a **string**, others numeric).
- `CaseDetail` already computes `working` and shows a `● live` badge.
- `MiniMap` is Leaflet — it must stay outside any `layout`/transform subtree.

---

## 1. LIBRARY DECISION

**Add `motion@^12` (the renamed Framer Motion).** Import from `motion/react`.

```bash
npm i motion
```

- **Why this package:** Framer Motion became the standalone **Motion** project in 2025; the npm package is `motion`, React entrypoint `motion/react`. Current major **v12** declares `react` peer dep `^18.0.0 || ^19.0.0` — **React 19 is officially supported**. `framer-motion` still installs but is no longer the actively developed line; new code should use `motion/react`.
- **Why not pure CSS:** we need shared-layout (`layoutId`) magic-move (nav pill, card→header), FLIP reordering (SLA escalation float-to-top), `AnimatePresence` exit choreography (route swaps, reflect chip), and `useMotionValue` count-ups. CSS can't do FLIP or exit animations cleanly.
- **Ships ESM, tree-shakes under Vite/Rollup.** No Vite config change. Do **not** import from `motion/react-client` (that's for RSC; this is a pure SPA).

**Optional second dependency (only for the resolve celebration):**

```bash
npm i canvas-confetti && npm i -D @types/canvas-confetti
```

- Plain-canvas, framework-agnostic, no React peer dep, works under React 19/Vite. Supports `disableForReducedMotion: true`. If you want zero extra deps, skip it — the SVG checkmark draw-on alone is enough; confetti is the cherry.

**Total added bundle:** `motion` (~tree-shaken to what we use) + optional `canvas-confetti` (~6kb). Acceptable for a demo.

---

## 2. DESIGN TOKENS

Paste into the top of `src/styles.css` inside `:root`. This is a refined **civic-dark** system (data/maps pop harder; the Ledger glows). Neutrals are a cool, slightly blue-tinted gray ramp; borders are low-alpha (the Linear/Vercel "premium edge" tell). Brand blue + amber are **meaning-bearing only** — amber is reserved for self-correction and escalation so it carries emotional weight.

```css
:root {
  /* ---- Brand (meaning-bearing) ---- */
  --brand-700:#0B2A6B; --brand-600:#1D4ED8; --brand-500:#2563EB; --brand-400:#3B82F6;
  --accent-500:#F59E0B; --accent-400:#FBBF24;   /* amber = reflect + escalate/warn ONLY */

  /* ---- Cool-gray ramp (blue-tinted = civic) ---- */
  --gray-50:#F6F8FB; --gray-100:#EDF1F7; --gray-200:#DCE3ED; --gray-300:#C2CCDA;
  --gray-400:#94A3B8; --gray-500:#64748B; --gray-600:#475569; --gray-700:#334155;
  --gray-800:#1E293B; --gray-900:#0F1A2E; --gray-950:#0A1322;

  /* ---- Surfaces + alpha borders ---- */
  --bg:#0A1322; --surface:#0F1A2E; --surface-2:#13213A; --surface-3:#1A2A47;
  --border:rgba(148,163,184,0.12); --border-strong:rgba(148,163,184,0.22);
  --hairline:rgba(255,255,255,0.06);

  /* ---- Text ---- */
  --text:#EDF1F7; --text-dim:#94A3B8; --text-mute:#64748B; --on-brand:#F6F8FB;

  /* ---- Status (saturated only for severity) ---- */
  --ok:#10B981; --info:#2563EB; --warn:#F59E0B; --danger:#EF4444;
  --escalate:#F97316; --review:#7C3AED; --intake:#64748B;

  /* ---- Gradients & glass (signature-only) ---- */
  --hero-mesh:
    radial-gradient(120% 120% at 0% 0%, #1D4ED8 0%, #0B2A6B 45%, #0A1322 100%);
  --hero-bloom: radial-gradient(60% 50% at 100% 0%, rgba(245,158,11,0.08), transparent 70%);
  --glass-bg: rgba(15,26,46,0.72);
  --glass-blur: blur(16px) saturate(140%);
  --glass-top: inset 0 1px 0 rgba(255,255,255,0.12);

  /* ---- Typography ---- */
  --font-ui: 'Geist','Inter Tight',Inter,system-ui,-apple-system,sans-serif;
  --font-mono: 'Geist Mono','JetBrains Mono',ui-monospace,'SF Mono',monospace;
  /* size / line-height / letter-spacing */
  --t-xs:   12px;  --lh-xs:16px;  --ls-xs:.005em;
  --t-sm:   14px;  --lh-sm:20px;  --ls-sm:0;
  --t-base: 16px;  --lh-base:24px;--ls-base:-.006em;
  --t-lg:   18px;  --lh-lg:26px;  --ls-lg:-.01em;
  --t-xl:   24px;  --lh-xl:30px;  --ls-xl:-.02em;
  --t-2xl:  32px;  --lh-2xl:38px; --ls-2xl:-.025em;
  --t-display:48px;--lh-display:52px;--ls-display:-.03em;

  /* ---- Spacing (4px base / 8pt grid) ---- */
  --s1:4px; --s2:8px; --s3:12px; --s4:16px; --s5:20px; --s6:24px;
  --s8:32px; --s10:40px; --s12:48px; --s16:64px;

  /* ---- Radii (dashboard tier) ---- */
  --r-sm:6px; --r-md:10px; --r-lg:14px; --r-xl:20px; --r-pill:9999px;

  /* ---- Elevation (soft, layered, low-alpha; crisp 1px edge baked in) ---- */
  --e1:0 1px 2px rgba(0,0,0,.30), 0 0 0 1px var(--border);
  --e2:0 4px 16px -4px rgba(0,0,0,.45), 0 0 0 1px var(--border);
  --e3:0 16px 48px -12px rgba(0,0,0,.60), 0 0 0 1px var(--border-strong);

  /* ---- Premium glows (active / streaming / escalation) ---- */
  --glow-brand:0 0 0 1px rgba(37,99,235,.40), 0 0 24px -4px rgba(37,99,235,.35);
  --glow-amber:0 0 0 1px rgba(245,158,11,.50), 0 0 28px -4px rgba(245,158,11,.40);
  --glow-ok:0 0 0 1px rgba(16,185,129,.45), 0 0 26px -4px rgba(16,185,129,.40);

  /* ---- Focus ring (designed, never browser default) ---- */
  --focus:0 0 0 2px var(--bg), 0 0 0 4px var(--brand-500);
}

body {
  background: var(--bg); color: var(--text);
  font-family: var(--font-ui);
  font-feature-settings:'tnum' 1,'cv11' 1;     /* tabular figures by default */
  -webkit-font-smoothing: antialiased;
}
```

**Typography rules:** mono (`--font-mono`) on **all** data — case IDs, timestamps, metric numbers, Ledger step labels/tools — that's what makes the agent log read as engineered. KPI numbers use `--t-2xl`, weight 600, mono, `font-variant-numeric: tabular-nums`. Hero headline `--t-display`/700. Negative letter-spacing scales with size (already in tokens).

> Load Geist + Geist Mono via `@fontsource/geist-sans` + `@fontsource/geist-mono` (npm) **or** a `<link>` to a CDN. If you'd rather add nothing, the fallbacks (`Inter Tight` for UI, `JetBrains Mono` → system mono for data) are fine — the spec only depends on the *pairing*, not the exact face.

---

## 3. MOTION TOKENS

Create **`src/motion-tokens.ts`** — the single source of truth. Everything imports from here so the feel stays consistent.

```ts
// src/motion-tokens.ts
import type { Transition, Variants } from 'motion/react';

/* ---- DURATIONS (seconds) ---- */
export const D = {
  micro: 0.12,     // buttons, taps
  chip:  0.18,     // toggles, chips, status pills
  std:   0.22,     // standard state change
  card:  0.32,     // cards, list items, page swap content
  enter: 0.38,     // section entrance
  page:  0.34,     // route transition
  // hard rule: no single sequence exceeds ~0.7s
} as const;

/* ---- EASES (cubic-bezier arrays) ---- */
export const EASE = {
  out:   [0.16, 1, 0.30, 1] as const,   // expo-out — the reveal workhorse
  inOut: [0.65, 0, 0.35, 1] as const,   // symmetric (modals)
  back:  [0.34, 1.56, 0.64, 1] as const,// decisive snap (self-correction settle)
} as const;

/* ---- SPRINGS ---- */
export const SPRING = {
  snappy: { type: 'spring', stiffness: 400, damping: 30, mass: 0.8 } as Transition, // buttons, chips, tab pill
  gentle: { type: 'spring', stiffness: 260, damping: 26 } as Transition,            // cards, panels, modals
  layout: { type: 'spring', stiffness: 500, damping: 38 } as Transition,            // FLIP reorder / list insert
  pop:    { type: 'spring', stiffness: 600, damping: 18 } as Transition,            // dots, node pops
  celebrate: { type: 'spring', stiffness: 500, damping: 18 } as Transition,         // resolve only (high bounce)
} as const;

/* ---- PRESETS (reusable variants) ---- */

// Page / route transition (App router)
export const pageV: Variants = {
  initial: { opacity: 0, y: 12, filter: 'blur(6px)' },
  enter:   { opacity: 1, y: 0,  filter: 'blur(0px)', transition: { duration: D.page, ease: EASE.out } },
  exit:    { opacity: 0, y: -8, filter: 'blur(6px)', transition: { duration: 0.22, ease: EASE.out } },
};

// Staggered list container + child (recent cases, samples, metric row)
export const listV: Variants = {
  hidden: {},
  show:   { transition: { staggerChildren: 0.06, delayChildren: 0.08 } },
};
export const itemV: Variants = {
  hidden: { opacity: 0, y: 16, scale: 0.98 },
  show:   { opacity: 1, y: 0, scale: 1, transition: SPRING.snappy },
};

// Ledger decision row (streams in; pushes others down via layout/FLIP)
export const decisionV: Variants = {
  initial: { opacity: 0, x: -24, scale: 0.96 },
  animate: { opacity: 1, x: 0,  scale: 1, transition: SPRING.gentle },
  exit:    { opacity: 0, x: 24, scale: 0.96, transition: { duration: 0.2 } },
};

// Section reveal (below-the-fold panels via useInView once)
export const revealV: Variants = {
  hidden: { opacity: 0, y: 28 },
  show:   { opacity: 1, y: 0, transition: { duration: D.enter, ease: EASE.out } },
};

/* ---- GESTURE PRESETS (spread onto motion elements) ---- */
export const hoverLift = {
  whileHover: { y: -4, scale: 1.02 },
  whileTap:   { scale: 0.96 },
  transition: SPRING.snappy,
} as const;

export const hoverCard = {           // softer, for metric/case cards
  whileHover: { y: -3 },
  whileTap:   { scale: 0.98 },
  transition: SPRING.snappy,
} as const;

export const tapTab = { whileTap: { scale: 0.9 }, transition: SPRING.snappy } as const;
```

**Root config** (one wrap, in `App.tsx`):

```tsx
import { MotionConfig } from 'motion/react';
// <MotionConfig reducedMotion="user" transition={SPRING.gentle}> … </MotionConfig>
```

`reducedMotion="user"` makes every transform/spring auto-reduce to opacity for accessibility — important for a civic app. Also add the CSS guard in §6.

---

## 4. PER-COMPONENT SPEC

Conventions below: a "motion element" means swap the DOM tag for `motion.<tag>`. Reuse the named presets from §3 (`hoverLift`, `pageV`, `decisionV`, etc.). Keep all existing class names/handlers.

### Nav (`src/app/Nav.tsx`)
- **Visual:** make the header glass — `background: var(--glass-bg); backdrop-filter: var(--glass-blur); box-shadow: var(--glass-top), 0 1px 0 var(--border); position: sticky;`. Brand mark `◎` gets a slow idle rotate-pulse (CSS, optional) and a brand glow on hover.
- **Active link pill (the signature):** wrap the two `navlink`s; under the active one render a single `<motion.span layoutId="navPill" className="nav-pill" transition={SPRING.snappy} />`. As the active view changes the pill **slides** between links instead of cutting. This is shared with the mobile tabbar (same `layoutId`).
- **Buttons:** brand "Report" link gets `{...hoverLift}`; secondary link `whileTap={{ scale:0.96 }}`.
- **Focus:** `:focus-visible { box-shadow: var(--focus); }` on all `navlink`s.

### Hero (in `src/app/Dashboard.tsx`)
- **Visual:** replace flat gradient with `background: var(--hero-bloom), var(--hero-mesh);` plus an animated drift — add class `.hero` keyframes (§6) `heroFlow 14s ease infinite` on `background-position`. Add a faint film-grain/noise overlay (`::after`, low-opacity SVG noise data-URI) to kill banding. Radius `--r-xl`, elevation `--e3`.
- **Headline:** `--t-display`/700, letter-spacing `--ls-display`. Entrance: `motion.h1` `initial={{opacity:0,y:14}} animate={{opacity:1,y:0}}` `transition={{duration:D.enter,ease:EASE.out}}`; subhead delays `+0.08`.
- **CTAs:** both are `motion.button` with `{...hoverLift}` + ripple on tap (origin = pointer). Optionally make the primary CTA **magnetic**: track pointer within ~80px, translate the button a few px toward it via `useMotionValue` + `SPRING.snappy`, spring back on leave.
- **"Run SLA-Watcher now":** on click also fire the radar-sweep set-piece (see §5.3) — keep the existing `onRunWatcher` handler; just add visual layers.

### Metrics — animated counters (in `src/app/Dashboard.tsx`)
- **Hierarchy split:** promote `routingAccuracy` to a **full-width summary** card (2–3× larger) with a large progress ring (animated SVG `pathLength` arc to the % value) + big mono number. The six numeric cards sit in a grid below.
- **Count-up:** build a `Counter` component using `useMotionValue` + `animate` + `useTransform`, re-running on store value change:

```tsx
function Counter({ value, suffix='' }: { value:number; suffix?:string }) {
  const mv = useMotionValue(0);
  const text = useTransform(mv, v => Math.round(v).toLocaleString() + suffix);
  useEffect(() => { const c = animate(mv, value, { duration: 0.9, ease: EASE.out }); return c.stop; }, [value]);
  return <motion.span className="metric-value">{text}</motion.span>;
}
```
`routingAccuracy` is a **string** in the store — parse with `parseFloat` for the ring/counter, render the original string as the label suffix (`%`). `avgTimeToRouteMins` → `Counter value suffix="m"`.
- **Reveal + hover:** wrap the grid in `motion.section variants={listV} initial="hidden" animate="show"`; each card `motion.div variants={itemV}` with `{...hoverCard}`. Stagger `from: 'center'` feel via ordering is optional.
- **Glow-on-change:** when a metric value increases, flash `--glow-brand` for ~600ms and pop a small `+N` delta chip. Detect via a `usePrevious(value)` ref; animate an `AnimatePresence` chip. (Escalated card uses `--glow-amber`.)
- **Cursor spotlight:** each card tracks pointer x/y → CSS `radial-gradient` overlay var (`--mx/--my`) for a Linear-style highlight.

### MiniMap — pin drop / pulse (`src/app/MiniMap.tsx`)
- **Hard constraint:** do **not** put `layout` or any CSS transform on the map container or any ancestor — Leaflet positions tiles via transforms and Motion will fight it. Wrap `.map` in a `motion.div` that animates **opacity only** for fade-in.
- **Tiles:** switch to CARTO **dark-matter (no-labels)** so data is the only color: `https://{s}.basemaps.cartocdn.com/dark_nolabels/{z}/{x}/{y}{r}.png` (keep the existing `subdomains`/attribution). This matches civic-dark.
- **Pins:** the `.pin-div` markers get a CSS **drop-in** on first paint (`@keyframes pinDrop`: translateY(-12px)+scale(0)→rest, `cubic-bezier(.34,1.56,.64,1)`, stagger via `animation-delay` indexed in the marker loop). Escalated/severe pins (`big`) get a looping **breathing halo** (`@keyframes pinPulse` on a `::after` ring in the status color). Selected pin: larger + stronger glow.
- **New report pin:** when a freshly streamed case appears, its pin plays `pinDrop` + one expanding ripple ring (CSS, one-shot).
- **Legend & popups:** glass treatment (`--glass-bg`, `--glass-blur`), `--surface-2` popup card, `--r-md`. Add a subtle brand-tinted edge vignette over the map so it reads as one surface, not an iframe.

### Recent-cases list — stagger + hover (in `src/app/Dashboard.tsx`)
- **Container/child:** `motion.ul variants={listV}` → `motion.li variants={itemV}` keyed by `c.caseId`. Wrap in `<AnimatePresence>` so new streamed cases animate in and reordering (SLA float-to-top) uses `layout`.
- **Row hover:** `{...hoverCard}` + cursor-spotlight overlay + a chevron that slides in from the right (`whileHover` on a child). Background lifts to `--surface-2`.
- **Status pill:** tinted-not-filled — `background: color/10%; border: 1px solid color/25%; color: <color>-400;` with a 6px leading dot; live/working states pulse the dot.
- **Shared element:** give each row's status pill `layoutId={`case-${c.caseId}`}` so it can morph into the CaseDetail header (see CaseDetail).

### Ledger — live spring streaming + self-correction emphasis (`src/app/Ledger.tsx`)
This is the hero. Rewrite the `<ol>` body:

```tsx
<ol className="ledger live-frame">
  <AnimatePresence mode="popLayout" initial={false}>
    {decisions.map((d, i) => (
      <motion.li
        key={`${d.step}-${d.createdAt}-${i}`}   // stable per landed decision (NOT bare index reuse)
        layout
        variants={decisionV}
        initial="initial" animate="animate" exit="exit"
        transition={{ layout: SPRING.layout, ...SPRING.gentle }}
        className={['ledger-item', `step-${d.step}`, d.wasCorrection ? 'correction' : ''].join(' ').trim()}
        data-kind={d.step}
      >
        <motion.span className="ledger-dot" initial={{ scale: 0 }} animate={{ scale: 1 }}
          transition={{ ...SPRING.pop, delay: 0.08 }}>{ICON[d.step]}</motion.span>
        {/* body unchanged: head/agent/conf, tool, reasoning, result */}
        {d.wasCorrection && (
          <motion.span className="reflect-ring"
            initial={{ scale: 0.6, opacity: 0.9 }} animate={{ scale: 1.8, opacity: 0 }}
            transition={{ duration: 0.9, ease: EASE.out }} />
        )}
      </motion.li>
    ))}
  </AnimatePresence>
</ol>
```
- `mode="popLayout"` + `layout` → as each decision lands, existing rows **spring to new positions** ("the agent is writing"). `initial={false}` → already-present rows don't re-animate on mount (StrictMode-safe; matches the store streaming exactly once).
- **Connecting rail draws on:** a `motion.span.ledger-line` per row with `initial={{scaleY:0}} animate={{scaleY:1}} style={{originY:0}} transition={{duration:0.4,ease:EASE.out}}` so the timeline visibly grows downward into the next node.
- **Thinking shimmer:** when `CaseDetail.working` is true and a row hasn't fully "settled," show a `ThinkingRow` skeleton (3 mono lines, decreasing width) with the CSS `shimmer` sweep + a blinking caret. Cheaper as CSS than JS.
- **Reflect emphasis:** `.ledger-item.correction` → amber node, `--glow-amber`, a left-edge amber accent bar that flashes, and the `reflect-ring` ripple above. The route chip uses `layoutId` so it **moves** from the wrong category to the corrected one (choreography in §5.2).
- **Live frame:** the `<ol>` gets the conic animated border (`.live-frame`, §6) only while `working`.
- Keep `Ledger`'s props/signature unchanged (`{ decisions }`).

### ReportFlow — sample cards, submit transition (`src/app/ReportFlow.tsx`)
- **Sample cards:** `motion.div variants={listV}` container → each `.sample` is `motion.button variants={itemV}` with `{...hoverLift}`. The water-on-road self-correction card gets an amber "self-correction demo" pill and a faint `--glow-amber` on hover so users anticipate the beat.
- **Custom form submit:** on `sendCustom`/`sendSample`, before `go(case)`, play a brief **submit transition**: button `whileTap` → morph to a spinner → success checkmark draw-on (§5.4 choreography), then navigate. Since navigation is immediate in code, do the checkmark on the **CaseDetail** side as the first ledger step lands (cleaner) — or add a ~700ms staged overlay here. Keep `submitReport(...)` call unchanged.
- **Photo attach → categorization:** when `photo` is set, run the "analyzing" skeleton-shimmer overlay on `.preview-img` (~700ms), then no further store change — this is purely a perceptual flourish that sells "the AI saw it." (Real categorization happens in the streamed decisions on CaseDetail.)
- **Hazard/category chips** that appear on the resulting case stagger-pop with `snappy` (handled in CaseDetail).

### CaseDetail — header, live badge (`src/app/CaseDetail.tsx`)
- **Shared-element header:** the status badge in the header carries `layoutId={`case-${c.caseId}`}` matching the dashboard row pill → clicking a row **morphs** the pill up into the header (continuous space, no screen cut).
- **Header entrance:** title block `initial={{opacity:0,y:10}} animate` with `EASE.out`; photo fades+scales from 0.98.
- **KV + hazard chips:** wrap in `motion` container with `listV`; each `kv` / `hazard` is `itemV` (stagger-pop). Hazard chips draw their `⚠` icon on.
- **Live badge:** the existing `● live` dot gets a pulsing halo (`@keyframes glow` in amber→brand) while `working`. The whole ledger panel gets the `live-frame` conic border while `working`.
- **Confirm button:** `{...hoverLift}`; on click, the `👍 {voteCount}` count-up bumps (reuse `Counter`).
- **Resolve celebration:** if `c.status === 'resolved'` (or transitions to it), fire §5.5.

### App — page transitions, mobile tab bar (`src/App.tsx`)
- **Root wrap:** `<MotionConfig reducedMotion="user" transition={SPRING.gentle}>` around everything.
- **Route transitions:** wrap the `<main>` switch in `<AnimatePresence mode="wait">`; render a single `motion.main key={view.name} variants={pageV} initial="initial" animate="enter" exit="exit"`. (`mode="wait"` → old screen fully exits first; cleaner full-screen swaps; blur = focus-pull.) Keep `ErrorBoundary` inside.
- **Mobile tabbar:** wrap with `LayoutGroup`; the active `.tab` renders `<motion.span layoutId="navPill" className="tab-pill" transition={SPRING.snappy} />` — **same `layoutId` as the desktop Nav pill** so the indicator is one shared element across breakpoints. Each tab `{...tapTab}`.
- **Footer:** untouched.

---

## 5. SIGNATURE WOW MOMENTS

Precise interaction choreography for the five set-pieces. Each is driven by existing store state.

### 5.1 Live Ledger stream (the centerpiece)
**Trigger:** any `submitReport()` — decisions land via the store's `setTimeout` cascade (~5s).
**Choreography (per landed decision):**
1. Row enters: `decisionV.initial → animate` (slide from left −24px, scale 0.96→1, `SPRING.gentle`).
2. Existing rows below FLIP-spring downward (`layout` + `SPRING.layout`) — the "agent is writing" feel.
3. The row's dot pops (`scale 0→1`, `SPRING.pop`, `delay 0.08`).
4. The connector rail above grows in (`scaleY 0→1`, `D.std`, `EASE.out`).
5. Auto-scroll the ledger to the active node (`scrollIntoView({behavior:'smooth',block:'nearest'})` in a `useEffect` keyed on `decisions.length`).
6. Between steps, a `ThinkingRow` shimmer skeleton + blinking caret previews the next step. Step label in mono with a moving gradient sweep while "thinking."
Locks: completed nodes show filled brand dot + check; the `working` badge stays `● live`.

### 5.2 Self-correction beat (the unforgettable one)
**Trigger:** a decision with `wasCorrection === true` / `step === 'reflect'` lands (the water-on-road sample, `stagedCorrection`).
**Choreography:**
1. The previously-rendered **wrong route chip** (e.g. "Roads") animates out: slide + fade + `scale 0.9`.
2. An **amber pulse ripples down the rail** — the `reflect-ring` (`scale 0.6→1.8`, `opacity 0.9→0`, 0.9s `EASE.out`) plus the left-edge amber accent bar flashing once.
3. The **corrected route chip** ("Water Board") springs in with `EASE.back` overshoot. Use a shared `layoutId="routeChip"` so the chip **physically moves** from the wrong category to the corrected one rather than cutting.
4. A one-line caption types/shimmers in: *"Re-routed: water-on-road → Water Board, not Roads."*
5. The reflect node + its glow are amber (`--glow-amber`); everything else stays blue — amber is *earned* here.
**Reduced-motion:** cross-fade chips, skip ripple/overshoot.

### 5.3 Proactive SLA escalation (system "heartbeat")
**Trigger:** "Run SLA-Watcher now" → `runWatcher()` (returns count; existing toast stays).
**Choreography:**
1. A **radar sweep** (conic gradient, one rotation) passes over the MiniMap (CSS `.radar::after`, fired once on click via a state flag).
2. Overdue pins **pulse amber then escalate** — color morphs to `--escalate`, pin lifts/enlarges, breathing halo starts.
3. The **Escalated metric counts up** with an `--glow-amber` flash and a `+N` delta chip.
4. Affected case rows **reorder to the top** via shared-layout FLIP (`layout` on the `motion.li`, `AnimatePresence` on the list) — they visibly float up.
5. The existing toast slides in from top (`motion`, `SPRING.gentle`) and auto-dismisses (keep the 4.2s timeout).
Feels agentic and alive. All data already comes from `runWatcher`'s store mutation.

### 5.4 Report → instant categorization (snap)
**Trigger:** photo attach in ReportFlow, and the resulting case's `intake`/`route` decisions.
**Choreography:**
1. On photo attach: a **skeleton-shimmer "analyzing" overlay** sweeps over `.preview-img` (~700ms) with a scanning line.
2. On navigate to CaseDetail, as `intake` + `route` decisions land, **category + hazard chips stagger-pop in** (`SPRING.snappy`), each drawing its icon on.
3. A **confidence ring** (animated SVG `pathLength` arc) fills to `decision.confidence` — communicates AI certainty.
Sells "the AI just saw this and understood it." No store change; reads `decision.confidence` / `hazardFlags` already present.

### 5.5 Resolve celebration (optional, the one high-bounce moment)
**Trigger:** `c.status === 'resolved'`.
**Choreography:**
1. **SVG checkmark draws on** — circle `pathLength 0→1` (brand), then check stroke `pathLength 0→1` (amber), `EASE.out`.
2. A single **radial-glow pulse** (`--glow-ok`) blooms from the header badge.
3. The **Resolved metric counts up** with a glow.
4. **Optional confetti** — `canvas-confetti`, `particleCount:80, spread:60, origin:{y:0.7}`, brand colors, **fired once** (ref-guarded for StrictMode), `disableForReducedMotion:true`.
This is the only place `SPRING.celebrate` (high bounce) is allowed.

---

## 6. BUILD CHECKLIST

Ordered, concrete file edits. Each step is independently runnable on the dev server.

1. **`package.json` / install** — `npm i motion`; (optional) `npm i canvas-confetti && npm i -D @types/canvas-confetti`. (Optional fonts: `npm i @fontsource/geist-sans @fontsource/geist-mono` and import in `main.tsx`, or rely on fallbacks.)

2. **`src/styles.css`** — paste the §2 token block into `:root`; set `body` font/background. Add keyframe utilities at the bottom: `shimmer`, `heroFlow`, `glow` (amber/brand/ok), `pinDrop`, `pinPulse`, `spin` + `@property --bd` for `.live-frame` conic border, `.radar::after` sweep, `.nav-pill`/`.tab-pill` styles, status-pill tinted styles, cursor-spotlight overlay vars (`--mx/--my`), and the reduced-motion guard:
   ```css
   @media (prefers-reduced-motion: reduce) {
     *,*::before,*::after { animation:none!important; transition:none!important; }
   }
   ```

3. **`src/motion-tokens.ts`** — create with the full §3 contents (D, EASE, SPRING, pageV, listV, itemV, decisionV, revealV, hoverLift, hoverCard, tapTab).

4. **`src/App.tsx`** — wrap root in `<MotionConfig reducedMotion="user">`; wrap the `<main>` switch in `<AnimatePresence mode="wait">` with a keyed `motion.main` using `pageV`; wrap the `.tabbar` in `LayoutGroup` and add the `layoutId="navPill"` active pill + `{...tapTab}`. **Do not change `View` type or `go()`.**

5. **`src/app/Nav.tsx`** — glass header; add the `layoutId="navPill"` active pill under the active `navlink`; `{...hoverLift}` on Report, focus rings. Keep props/handlers.

6. **`src/app/Dashboard.tsx`** — add `Counter` (useMotionValue/animate/useTransform); promote `routingAccuracy` to a full-width ring summary; wrap metric grid + recent-cases in `listV`/`itemV` with `{...hoverCard}`, cursor-spotlight, glow-on-change delta chips; animate hero headline; make CTAs `motion.button` with `{...hoverLift}` (+ optional magnetic primary); add toast as `motion` slide-in; trigger radar-sweep flag in `onRunWatcher`. Status pill `layoutId={`case-${id}`}`. Keep `runWatcher`/`useCases`/`useMetrics` usage intact.

7. **`src/app/Ledger.tsx`** — rewrite the `<ol>` per §4 (AnimatePresence `popLayout`, `layout`, `decisionV`, dot pop, draw-on rail, reflect ring + amber correction styling, `ThinkingRow` shimmer, `.live-frame`). Add auto-scroll `useEffect` on `decisions.length`. **Keep the `{ decisions }` prop signature.**

8. **`src/app/CaseDetail.tsx`** — shared `layoutId` header badge; header/photo entrance; stagger KV + hazard chips with `itemV` (icon draw-on); pulsing live badge + `live-frame` while `working`; `{...hoverLift}` confirm with count-up; resolve celebration (checkmark draw + glow + optional confetti, ref-guarded). Keep `useCase`/`confirmCase`/`Ledger` wiring.

9. **`src/app/MiniMap.tsx`** — switch tiles to `dark_nolabels`; wrap `.map` in **opacity-only** `motion.div` (no transforms/layout); add `pinDrop` stagger (`animation-delay` per marker index), `pinPulse` breathing halo on `big`/escalated pins, new-report ripple, selected-pin emphasis; glass legend + popup; edge vignette. **Never add `layout` here.**

10. **`src/app/ReportFlow.tsx`** — stagger sample cards with `{...hoverLift}`; amber-glow the self-correction sample; photo "analyzing" shimmer overlay; submit transition (checkmark/spinner) before `go(case)`. Keep `submitReport`/`SAMPLES` usage.

11. **Verify** — `npm run dev`; check: route swaps blur-slide; nav pill morphs desktop↔mobile; metrics count up; Ledger streams with FLIP + reflect amber beat; SLA-Watcher radar + reorder; map pins drop/pulse with dark tiles; reduced-motion (OS toggle) collapses to opacity. `npm run typecheck` clean. Confirm **no edits to `store.ts` / `engine.ts`**.

---

### Guardrails recap
- All motion reads existing store/engine state — **zero API changes**. The streaming Ledger "just works" because we animate off `case.decisions` as items append.
- Centralize every duration/spring/curve in `motion-tokens.ts`; reuse the named presets — consistency is what makes it read as *designed*.
- Gate all decorative motion behind `MotionConfig reducedMotion="user"` + the CSS reduced-motion guard.
- Keep Leaflet free of `layout`/transforms; keep `AnimatePresence` keys stable (decision/case **ids**, never bare reused indices); drive entrance from state (StrictMode-safe).
