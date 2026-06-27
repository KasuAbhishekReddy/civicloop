# CivicLoop — Architecture

> **Tagline:** _Snap it. We'll work the case. The whole city can watch._
>
> **One-liner:** An agentic civic-issue platform where a citizen snaps one photo and an autonomous AI **Caseworker** categorizes, dedups, routes, tracks, and auto-escalates the issue — with every decision shown on a public **Accountability Ledger**.

CivicLoop is built and deployed entirely on **Google AI Studio** (React frontend + Node.js server-side runtime) and shipped to **Cloud Run**. The agentic core runs a **Sense → Plan → Act → Reflect** loop with a **real confidence branch** in the orchestrator, a **deterministic self-correction** beat, and a **proactive SLA-Watcher**. Transparency is the hero: the **public Ledger** is rendered from an append-only `decisions` subcollection on every case.

---

## 1. System Flowchart — Sense → Plan → Act → Reflect

```mermaid
flowchart TD
    %% ===== SENSE =====
    subgraph SENSE["SENSE — citizen capture (~3 taps)"]
        CITIZEN["Citizen (mobile React app)<br/>Firebase Auth: anonymous"]
        PHOTO["1 photo + GPS coords"]
        CITIZEN --> PHOTO
        GCS["Cloud Storage<br/>photoUrl"]
        PHOTO -->|upload| GCS
    end

    %% ===== ORCHESTRATOR =====
    PHOTO --> ORCH{{"ORCHESTRATOR — Caseworker<br/>writes step=plan decision"}}

    %% ===== PLAN / ACT AGENTS =====
    subgraph AGENTS["PLAN + ACT — agents (Node.js server runtime)"]
        INTAKE["Intake Agent<br/>1 multimodal call → JSON<br/>{category, severity, hazardFlags,<br/>description, confidence}"]
        GEO["Geo Agent<br/>reverse-geocode → address,<br/>neighborhood, ward"]
        DEDUP["Dedup Agent<br/>embed + haversine(150m)<br/>+ cosine threshold"]
        ROUTE["Routing Agent<br/>reason over routingKB +<br/>grounding → dept + contact + SLA"]
        REFLECT["Reflection / Verifier<br/>re-read facts vs route<br/>self-correct mis-routes"]
    end

    %% ===== GOOGLE TOOLS =====
    subgraph TOOLS["Google tools"]
        GEMINI["Gemini gemini-3.5-flash<br/>multimodal + structured output"]
        EMBED["gemini-embedding-2<br/>embeddings"]
        SEARCH["Grounding with Google Search"]
        MAPSG["Maps grounding"]
        MAPSSDK["Maps JS SDK geocoding"]
    end

    %% ===== ORCHESTRATOR CONFIDENCE BRANCH =====
    ORCH --> INTAKE
    INTAKE --> CONF{"intake confidence?"}
    CONF -->|"< 0.6"| HUMAN["needs_human_review<br/>(human-in-the-loop queue)"]
    CONF -->|">= 0.85"| SKIPDEDUP["skip Dedup<br/>(high-confidence fast path)"]
    CONF -->|"0.6 – 0.85"| GEO

    HUMAN -.->|approved| GEO
    SKIPDEDUP --> GEO
    GEO --> DEDUP
    SKIPDEDUP --> ROUTE
    DEDUP -->|"match: MERGE (+vote)"| MERGED["existing OPEN case<br/>voteCount++ / confirmations[]"]
    DEDUP -->|"no match: create new"| ROUTE
    ROUTE --> REFLECT
    REFLECT -->|"isCorrect=false → re-route<br/>(wasCorrection=true)"| ROUTE
    REFLECT -->|"isCorrect=true"| DONE["status=routed"]

    %% ===== TOOL WIRING =====
    INTAKE --- GEMINI
    DEDUP --- EMBED
    GEO --- MAPSSDK
    ROUTE --- SEARCH
    ROUTE --- MAPSG
    REFLECT --- GEMINI

    %% ===== FIRESTORE =====
    subgraph FS["Cloud Firestore (realtime)"]
        CASES["cases/{caseId}"]
        LEDGER["cases/{caseId}/decisions/{id}<br/>APPEND-ONLY ledger"]
        KB["routingKB/{id}"]
        METRICS["metrics/global<br/>routingAccuracy"]
    end

    ORCH -.writes.-> LEDGER
    INTAKE -.writes.-> LEDGER
    GEO -.writes.-> LEDGER
    DEDUP -.writes.-> LEDGER
    ROUTE -.writes.-> LEDGER
    REFLECT -.writes.-> LEDGER
    DONE --> CASES
    MERGED --> CASES
    ROUTE --- KB

    %% ===== PROACTIVE ENGINE =====
    subgraph PROACTIVE["PROACTIVE — SLA-Watcher"]
        WATCHER["runWatcherNow callable<br/>+ Dashboard 'Run Now' button<br/>(cron if AI Studio supports it)"]
    end
    WATCHER -->|"scan open overdue → escalate tier"| CASES
    WATCHER -.->|"step=escalate, public update"| LEDGER

    %% ===== PUBLIC LEDGER UI =====
    subgraph UI["PUBLIC UI — the hero screen"]
        LEDGERUI["Accountability Ledger<br/>(realtime Firestore listener)"]
        MAPUI["City map (Maps JS SDK)"]
    end
    LEDGER -->|onSnapshot| LEDGERUI
    CASES -->|onSnapshot| MAPUI
    METRICS --> LEDGERUI

    classDef google fill:#0B3D91,stroke:#0B3D91,color:#fff;
    classDef accent fill:#F5A623,stroke:#F5A623,color:#000;
    class GEMINI,EMBED,SEARCH,MAPSG,MAPSSDK google;
    class REFLECT,WATCHER,LEDGERUI accent;
```

---

## 2. Sequence Diagram — one report end-to-end (with self-correction re-route)

This traces the **hero demo beat**: a "water on road / standing water, no surface crack" photo is first routed to **Roads**, the Reflection agent catches the mis-route, and re-routes to the **Water Board** — every step appended to the Ledger.

```mermaid
sequenceDiagram
    autonumber
    actor Citizen
    participant App as React App
    participant GCS as Cloud Storage
    participant Orch as Orchestrator (Caseworker)
    participant Intake as Intake Agent
    participant Geo as Geo Agent
    participant Dedup as Dedup Agent
    participant Route as Routing Agent
    participant Reflect as Reflection/Verifier
    participant Gem as Gemini / grounding
    participant FS as Firestore (cases + ledger)
    participant UI as Public Ledger UI

    Citizen->>App: snap photo + GPS (tap 1-2-3)
    App->>GCS: upload photo → photoUrl
    App->>Orch: submitReport({photoUrl, coords})

    Orch->>FS: decisions += {step:plan, agent:Caseworker}
    Note over Orch: SENSE → PLAN

    Orch->>Intake: classify(photo)
    Intake->>Gem: gemini-3.5-flash multimodal (structured JSON)
    Gem-->>Intake: {category:"water_leak"? OR mislabel, severity, hazardFlags, confidence:0.78}
    Intake->>FS: decisions += {step:intake, confidence:0.78}

    Note over Orch: confidence branch — 0.6 ≤ 0.78 < 0.85 → run Dedup
    Orch->>Geo: reverseGeocode(coords)
    Geo->>FS: decisions += {step:geo, result:{address,neighborhood,ward}}

    Orch->>Dedup: findDuplicates(report)
    Dedup->>Gem: gemini-embedding-2 → embedding
    Dedup->>FS: query OPEN cases within 150m (haversine) + cosine
    FS-->>Dedup: no match
    Dedup->>FS: decisions += {step:dedup, result:"no match → create new"}
    Dedup->>FS: cases/{caseId} created (status:new)

    Orch->>Route: route(case)
    Note over Route: DETERMINISM GUARD — staged case pinned to Roads
    Route->>Gem: reason over routingKB + Search/Maps grounding
    Gem-->>Route: dept = "Roads" (initial, mis-routed)
    Route->>FS: decisions += {step:route, result:"Roads", SLA 72h}
    Route->>FS: cases/{caseId}.status = routed
    FS-->>UI: onSnapshot → Ledger shows "Routed to Roads"

    Note over Reflect: REFLECT — re-read facts vs route
    Orch->>Reflect: verify(case, route)
    Reflect->>Gem: standing water + no surface crack ⇒ Water issue?
    alt model returns isCorrect=false (expected)
        Gem-->>Reflect: isCorrect=false → Water Board
    else model wrongly returns isCorrect=true (guard)
        Note over Reflect: DETERMINISM GUARD fires<br/>deterministic correction → Water Board
    end
    Reflect->>FS: decisions += {step:reflect, wasCorrection:true,<br/>reasoning:"standing water, no crack → Water Board"}
    Reflect->>Route: re-route → Water Board (SLA 24h urgent)
    Route->>FS: cases/{caseId}.routedDepartment = Water Board, sla.dueAt updated
    FS-->>UI: onSnapshot → Ledger shows ⚠ SELF-CORRECTED: Roads → Water Board
    UI-->>Citizen: live case timeline + public accountability trail
```

> **Later (proactive):** if the case passes `sla.dueAt` without resolution, the **SLA-Watcher** (`runWatcherNow` callable / Dashboard "Run Now") sets `status=escalated`, advances to the next escalation tier, and appends `{step:escalate}` + a public update to the Ledger.

---

## 3. Component narrative

### 3.1 Sense — citizen capture
A mobile-first React app authenticates the user via **Firebase Auth (anonymous)** so reporting is frictionless. The citizen takes **one photo + GPS** in ~3 taps; the image goes to **Cloud Storage** (`photoUrl`) and the report is handed to the Orchestrator running in the **Node.js server runtime** (the Gemini key is auto-wired server-side via `process.env`).

### 3.2 Orchestrator (Caseworker) — the calibrated-autonomy brain
The Orchestrator writes a `step:plan` decision, then performs a **real runtime confidence branch** on the Intake confidence — this is what separates CivicLoop from "multi-agent theater":

| Intake confidence | Action |
|---|---|
| `>= 0.85` | **Skip Dedup** (high-confidence fast path), go straight to routing |
| `0.6 – 0.85` | Normal path — run **Dedup** before creating the case |
| `< 0.6` | Send to **`needs_human_review`** queue **before routing** (human-in-the-loop) |

This is **calibrated autonomy**: the agent acts autonomously when confident and escalates to a human when it is not.

### 3.3 Agents (Plan + Act)
- **Intake Agent** — a single **Gemini `gemini-3.5-flash`** multimodal call returns structured JSON `{category, severity, hazardFlags, description, confidence}`. No separate Vision API. `category` is the enum `pothole | water_leak | streetlight | waste | other`.
- **Geo Agent** — reverse-geocodes the coordinates into `{address, neighborhood, ward}` using the **Maps JS SDK** (and/or Maps grounding).
- **Dedup Agent** — embeds the report with **`gemini-embedding-2`**, then finds **OPEN** cases **within 150m (haversine)** AND above a **cosine threshold**. A match becomes a **community confirmation** (`voteCount++`, append to `confirmations[]`) instead of a new case. **Runs before the case is created.**
- **Routing Agent** — reasons over the `routingKB` collection plus **Grounding with Google Search** / **Maps grounding** to pick the correct **department + real contact + SLA**. At runtime, real municipal contacts come from Search grounding; seeded contacts in `routingKB` are **illustrative**.
- **Reflection / Verifier** — re-reads the case facts against the chosen route and **self-corrects mis-routes**, appending a `step:reflect` decision with `wasCorrection:true`.

### 3.4 Canonical departments, tiers, and SLAs
Used verbatim everywhere for consistency:

| Category | Department | SLA | Tier 1 → Tier 2 → Tier 3 |
|---|---|---|---|
| `pothole` (road damage) | **Roads** | 72h | Roads Dept – Ward Maintenance → City PWD Executive Engineer → Municipal Commissioner's Office |
| `water_leak` | **Water Board** | 24h (urgent) | Water Supply Dept – Zonal Office → Water Board Executive Engineer → Municipal Commissioner's Office |
| `streetlight` | **Electrical** | 96h (24h if live-wire hazard) | Street Lighting Dept – Ward → Electrical Maintenance Engineer → Municipal Commissioner's Office |
| `waste` | **Sanitation** | 48h | Solid Waste Mgmt – Ward Sanitation → Sanitation Zonal Officer → Health & Sanitation Director |
| `other` | **Public Grievance Cell** | 120h | Public Grievance Cell → Grievance Nodal Officer → Municipal Commissioner's Office |

### 3.5 Self-correction determinism guard (the hero beat)
For the staged **"water on road / standing water, no surface crack"** case, the initial route is **pinned to Roads** and Reflection must flip it to **Water Board**. If the model ever returns `isCorrect=true` on this staged case, a **deterministic fallback** forces the correction so the demo beat **never no-shows**. The Ledger renders this as a visible `⚠ SELF-CORRECTED: Roads → Water Board` entry.

### 3.6 Proactive Engine — SLA-Watcher
The SLA-Watcher scans **open overdue** cases (`sla.dueAt < now` and not resolved), **escalates** to the next tier (`status=escalated`), and posts a **public update** to the Ledger. It is exposed as:
- a **`runWatcherNow` callable**, and
- a Dashboard **"Run Now"** button (the manual trigger that **is** the proactive demo).

If AI Studio supports scheduled Cloud Functions, the same logic runs on **cron**; otherwise the button is the proactive demo. (See Day-1 validation.)

### 3.7 Transparency — the public Accountability Ledger (hero screen)
Every agent appends to the **append-only** `cases/{caseId}/decisions/{id}` subcollection — this is the **single source of truth for the Ledger**. The public UI is a **realtime Firestore `onSnapshot` listener** that streams every `plan | intake | geo | dedup | route | reflect | escalate | resolve` decision, including corrections. The `metrics/global` document is **seeded from `data/seed-metrics.json`** so the Dashboard is populated on first load (reported 18, deduped 5, routed 15, resolved 4, escalated 0→1 live, avgTimeToRouteMins 3); its `routingAccuracy` figure (e.g. **"15/15 routed correctly (1 self-corrected)"**) headlines the screen.

---

## 4. Data flow summary

```
photo+GPS → Cloud Storage(photoUrl) → Orchestrator(plan)
  → Intake[Gemini multimodal] → confidence branch
      (<0.6 human review | 0.6–0.85 dedup | ≥0.85 skip dedup)
  → Geo[Maps] → Dedup[gemini-embedding-2 + haversine 150m + cosine]
      (match → MERGE +vote | no match → create cases/{caseId})
  → Route[routingKB + Search/Maps grounding] → status=routed
  → Reflect[Gemini] → self-correct (deterministic guard) → re-route
  → SLA-Watcher → escalate tier → public update
  → every step appended to decisions[] → realtime Ledger UI
```

Firestore is **document-shaped, no joins**. Key collections: `cases/{caseId}`, `cases/{caseId}/decisions/{id}` (ledger), `routingKB/{id}`, `votes/{id}`, `metrics/global`, `users/{uid}`. Statuses: `new | routed | in_progress | escalated | resolved | needs_human_review`.

---

## 5. AI Studio → Cloud Run deploy path

1. **Build in AI Studio (Build mode)** — React frontend + Node.js server runtime; the Gemini API key is auto-wired server-side via `process.env` (no key in client code).
2. **Wire Firebase** — Firestore (realtime + ledger), Auth (anonymous), Cloud Storage (photos). Seed `routingKB` and the demo cases for the spine.
3. **Deploy to Cloud Run** directly from AI Studio. The Node runtime hosts the orchestrator + agent callables (`submitReport`, `runWatcherNow`).
4. **Cloud Functions for Firebase** host the SLA-Watcher; schedule via cron **if** AI Studio supports scheduled Cloud Functions, else rely on the "Run Now" trigger.

**Load-bearing Google tech (the safe three):** Gemini `gemini-3.5-flash` multimodal + structured output · Grounding with Google Search · Cloud Firestore (realtime ledger). **Also used:** `gemini-embedding-2`, Maps grounding, Maps JS SDK, Firebase Auth (anonymous), Cloud Storage, Cloud Run, AI Studio Build mode, Cloud Functions for Firebase. **Stretch:** Nano Banana (`gemini-3.1-flash-image`), `gemini-3.1-pro-preview`, Sheets API.

---

## 6. Day-1 validation notes

> **Verify all of the following in AI Studio on Day 1 — do not assume.**

1. **Model IDs** — confirm the exact 2026 model IDs are live in AI Studio: core reasoning + multimodal **`gemini-3.5-flash`**, embeddings **`gemini-embedding-2`**, stretch reasoning **`gemini-3.1-pro-preview`**, image / Nano Banana **`gemini-3.1-flash-image`**. If any ID has changed, update it in one config constant and cross-check against AI Studio's generated code.
2. **Maps grounding on Flash** — verify whether **Maps grounding works on `gemini-3.5-flash`**. If it requires a **Pro** model, **fall back** to **Maps JS SDK geocoding** (Geo Agent) + **Google Search grounding** (Routing Agent department lookup). The architecture already keeps Maps JS SDK as the primary geocoder so this fallback is low-risk.
3. **Scheduled functions** — verify whether **AI Studio supports scheduled Cloud Functions (cron)**. If yes, schedule the SLA-Watcher. If no, the **`runWatcherNow` callable + Dashboard "Run Now" button** is the proactive demo (already the primary path).
4. **Structured output** — confirm `gemini-3.5-flash` honors the Intake JSON schema (`{category, severity, hazardFlags, description, confidence}`) via the `@google/genai` SDK structured-output mode.
5. **Build the spine first** — intake + route + reflect + ledger + seeds must work end-to-end before adding dedup, proactive cron, or stretch (Nano Banana before/after) features.
```
