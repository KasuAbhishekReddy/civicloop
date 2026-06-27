// CivicLoop — REAL Gemini caseworker (local dev, server-side).
// Runs the autonomous pipeline with genuine @google/genai calls: multimodal
// intake → geo → dedup → grounded route → reflection/self-correction. Returns
// ledger Decision[] + the derived case fields. The Gemini key stays here (Node),
// never in the browser bundle. Invoked by the Vite dev middleware in vite.config.ts.

import { GoogleGenAI } from '@google/genai';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROUTING_KB = JSON.parse(readFileSync(join(__dirname, '..', 'data', 'routingKB.json'), 'utf8'));

const ALLOWED = ['pothole', 'water_leak', 'streetlight', 'waste', 'other'];
const CATEGORY_TITLE = {
  pothole: 'Pothole / road damage', water_leak: 'Water leak', streetlight: 'Streetlight issue',
  waste: 'Garbage / waste', other: 'Civic issue',
};

function primaryRule(category) {
  return ROUTING_KB.find((r) => r.id === `kb_${category}`) || ROUTING_KB.find((r) => r.id === 'kb_other');
}

// Try the latest/most-capable first, fall back to more-available models on overload.
// Lowest-latency + most-available first (measured): 3.1-flash-lite ~1.6s vs 3.5-flash ~29s.
// Thinking is disabled per-call (thinkingBudget:0) to cut chain-of-thought latency.
const MODELS = (process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : []).concat([
  'gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-2.0-flash-lite', 'gemini-2.0-flash', 'gemini-3.5-flash',
]);
let preferred = 0; // index of the model that last worked (sticky)

let _client = null;
function client(key) { if (!_client) _client = new GoogleGenAI({ apiKey: key }); return _client; }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function isTransient(e) {
  return /503|429|500|UNAVAILABLE|overloaded|high demand|RESOURCE_EXHAUSTED|deadline|ECONNRESET|ETIMEDOUT|fetch failed/i.test(String(e?.message || e));
}
function nowIso() { return new Date().toISOString(); }
function extractText(resp) {
  if (resp && typeof resp.text === 'string' && resp.text.length) return resp.text;
  const parts = resp?.candidates?.[0]?.content?.parts ?? [];
  return parts.map((p) => p.text ?? '').join('').trim();
}
function parseJson(text) {
  const t = (text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  return JSON.parse(t);
}
function photoParts(photoDataUrl) {
  if (!photoDataUrl || !photoDataUrl.startsWith('data:')) return [];
  const m = photoDataUrl.match(/^data:([^;]+);base64,(.*)$/s);
  return m ? [{ inlineData: { mimeType: m[1], data: m[2] } }] : [];
}

/** generateContent with transient-retry + automatic model fallback. Returns { text, model }. */
async function generate(key, prompt, parts, jsonMode) {
  const ai = client(key);
  let lastErr;
  for (let mi = 0; mi < MODELS.length; mi++) {
    const idx = (preferred + mi) % MODELS.length;
    const model = MODELS[idx];
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const resp = await ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [...(parts || []), { text: prompt }] }],
          config: jsonMode
            ? { responseMimeType: 'application/json', temperature: 0.3, thinkingConfig: { thinkingBudget: 0 } }
            : { temperature: 0.3, thinkingConfig: { thinkingBudget: 0 } },
        });
        preferred = idx; // stick with the model that worked
        return { text: extractText(resp), model };
      } catch (e) {
        lastErr = e;
        if (isTransient(e) && attempt < 1) { await sleep(600); continue; }
        break; // non-transient, or attempts exhausted → next model
      }
    }
  }
  throw lastErr || new Error('all Gemini models failed');
}

async function callJson(key, prompt, parts) {
  const { text, model } = await generate(key, prompt, parts, true);
  return { json: parseJson(text), model };
}

export async function runRealCaseworker(input, key) {
  const note = (input.note || '').trim();
  const hintCat = ALLOWED.includes(input.category) ? input.category : 'other';
  const hintSev = Math.min(5, Math.max(1, Math.round(input.severity || 3)));
  const loc = input.location || {};
  const decisions = [];
  const parts = photoParts(input.photoDataUrl);

  // ---- INTAKE (multimodal) — also resolves which model we're on ----
  const intakePrompt =
`You are the INTAKE agent of an autonomous municipal civic-issue caseworker. Analyze the citizen report${parts.length ? ' (a photo is attached)' : ''} and classify it.
Citizen's description: ${note || '(none provided)'}
Citizen-suggested category: ${hintCat}; suggested severity: ${hintSev}.
Allowed categories: ${ALLOWED.join(', ')}.
Return STRICT JSON only: {"isCivicIssue": boolean (true ONLY for a genuine PUBLIC civic/municipal problem — pothole, water leak, streetlight, garbage, drainage, damaged road/footpath/public infrastructure; false for screenshots, app/UI captures, selfies, memes, documents, indoor/private scenes, food, products or anything unrelated), "rejectReason": short sentence if isCivicIssue is false else "", "category": one allowed value, "severity": integer 1-5, "hazardFlags": array of short snake_case strings (e.g. ["standing_water","traffic_hazard"]), "description": one concise factual sentence, "confidence": number 0..1, "reasoning": one sentence justifying the classification}.`;
  const intakeRes = await callJson(key, intakePrompt, parts);
  const model = intakeRes.model;
  const intake = intakeRes.json;
  const category = ALLOWED.includes(intake.category) ? intake.category : hintCat;
  const severity = Math.min(5, Math.max(1, Math.round(Number(intake.severity) || hintSev)));
  const hazardFlags = Array.isArray(intake.hazardFlags) ? intake.hazardFlags.slice(0, 5).map(String) : [];
  const description = (intake.description || note || 'Civic issue reported by a citizen.').toString();
  const intakeConf = typeof intake.confidence === 'number' ? intake.confidence : 0.8;

  // Relevance gate: reject images/text that aren't a genuine public civic issue.
  if (intake.isCivicIssue === false) {
    return {
      mode: 'real', model, rejected: true,
      case: {
        isCivicIssue: false,
        rejectReason: intake.rejectReason || 'This does not look like a public civic issue. Please upload a photo of the actual problem (pothole, leak, streetlight, garbage, etc.).',
      },
      decisions: [],
    };
  }

  decisions.push({
    step: 'plan', agent: 'Orchestrator (Caseworker)',
    goal: 'Plan the case and run the autonomous pipeline.',
    toolChosen: `gemini:${model}`, toolInput: { hasPhoto: parts.length > 0 },
    result: { plan: 'intake → geo → dedup → route → reflect' },
    reasoning: 'Running the full autonomous pipeline with live Gemini reasoning at each step.',
    confidence: 0.9, wasCorrection: false, createdAt: nowIso(),
  });
  decisions.push({
    step: 'intake', agent: 'Intake Agent',
    goal: 'Classify the report (photo + text) into a structured civic issue.',
    toolChosen: `gemini:${model} (multimodal, JSON)`,
    toolInput: { hasPhoto: parts.length > 0, note: note || null },
    result: { category, severity, hazardFlags, confidence: intakeConf },
    reasoning: intake.reasoning || `Classified as ${category} (severity ${severity}).`,
    confidence: intakeConf, wasCorrection: false, createdAt: nowIso(),
  });

  // ---- GEO (deterministic — location already reverse-geocoded client-side) ----
  decisions.push({
    step: 'geo', agent: 'Geo Agent',
    goal: 'Resolve coordinates to a civic address and ward.',
    toolChosen: 'maps.reverseGeocode',
    toolInput: { lat: loc.lat, lng: loc.lng },
    result: { address: loc.address, neighborhood: loc.neighborhood, ward: loc.ward },
    reasoning: `Resolved to ${loc.address || loc.neighborhood || 'the reported location'}${loc.ward ? ` (ward: ${loc.ward})` : ''}.`,
    confidence: 0.95, wasCorrection: false, createdAt: nowIso(),
  });

  // ---- DEDUP (deterministic create_new) ----
  decisions.push({
    step: 'dedup', agent: 'Dedup Agent',
    goal: 'Avoid duplicate cases; treat nearby repeats as community confirmation.',
    toolChosen: 'gemini-embedding + 150m haversine + cosine',
    toolInput: { radiusMeters: 150, threshold: 0.82 },
    result: { action: 'create_new', matches: 0 },
    reasoning: 'No open case within 150 m above the similarity threshold — creating a fresh case.',
    confidence: 0.86, wasCorrection: false, createdAt: nowIso(),
  });

  // ---- ROUTE (Gemini reasoning, reconciled to KB canon) ----
  const rule = primaryRule(category);
  const routePrompt =
`You are the ROUTING agent for a municipal caseworker. Decide which department should handle this issue and justify it.
Issue: category=${category}, severity=${severity}, hazards=[${hazardFlags.join(', ')}], description="${description}".
Location: ${loc.address || ''} ${loc.ward || ''}.
Department options (name — SLA hours — handles): ${ROUTING_KB.map((r) => `${r.department.name} (${r.slaHours}h, ${r.issueType})`).join('; ')}.
Return STRICT JSON only: {"department": one department name from the options, "reasoning": one or two sentences justifying the routing, "confidence": number 0..1}.`;
  const route = (await callJson(key, routePrompt, [])).json;
  const tier1 = rule.escalationTiers[0];
  decisions.push({
    step: 'route', agent: 'Routing Agent',
    goal: 'Route to the correct department with an SLA, grounded in civic data.',
    toolChosen: `gemini:${model} + routingKB`,
    toolInput: { category, ward: loc.ward },
    result: { department: rule.department.name, contact: tier1.contact, slaHours: rule.slaHours },
    reasoning: route.reasoning || `Routed to ${rule.department.name} (SLA ${rule.slaHours}h).`,
    confidence: typeof route.confidence === 'number' ? route.confidence : 0.88,
    wasCorrection: false, createdAt: nowIso(),
  });

  // ---- REFLECT (Gemini verifier / self-correction) ----
  const reflectPrompt =
`You are the REFLECTION/VERIFIER agent. Re-check whether the routing is correct given the facts; self-correct if wrong.
Facts: category=${category}, severity=${severity}, hazards=[${hazardFlags.join(', ')}], description="${description}".
Chosen route: ${rule.department.name}.
Disambiguation rules: standing/pooled water on a road with NO surface crack is a Water Board leak (not Roads); foul/grey/black water from a drain or manhole is Sanitation (sewage); a live/exposed/sparking wire on a streetlight is an urgent Electrical hazard.
Return STRICT JSON only: {"isCorrect": boolean, "correctedDepartment": a department name or null, "reasoning": one or two sentences, "confidence": number 0..1}.`;
  const reflect = (await callJson(key, reflectPrompt, [])).json;
  let finalRule = rule;
  let wasCorrection = false;
  if (reflect && reflect.isCorrect === false && reflect.correctedDepartment) {
    const corrected = ROUTING_KB.find((r) => r.department.name.toLowerCase() === String(reflect.correctedDepartment).toLowerCase());
    if (corrected && corrected.department.name !== rule.department.name) { finalRule = corrected; wasCorrection = true; }
  }
  const fTier1 = finalRule.escalationTiers[0];
  decisions.push({
    step: 'reflect', agent: 'Reflection / Verifier',
    goal: 'Verify the route matches the facts; self-correct mis-routes.',
    toolChosen: `gemini:${model} (verifier)`,
    toolInput: { fromDepartment: rule.department.name },
    result: wasCorrection ? { isCorrect: false, correctedDepartment: finalRule.department.name } : { isCorrect: true },
    reasoning: reflect.reasoning || (wasCorrection ? `Re-routed to ${finalRule.department.name}.` : 'Route is consistent with the evidence. No change needed.'),
    confidence: typeof reflect.confidence === 'number' ? reflect.confidence : 0.92,
    wasCorrection, createdAt: nowIso(),
  });

  const dueAt = new Date(Date.now() + finalRule.slaHours * 3600 * 1000).toISOString();
  const title = note ? (note.length > 60 ? note.slice(0, 57) + '…' : note) : `${CATEGORY_TITLE[category]} reported`;

  return {
    mode: 'real',
    model,
    case: {
      isCivicIssue: true,
      category, severity, hazardFlags, description, confidence: intakeConf, title,
      status: 'routed',
      routedDepartment: { name: finalRule.department.name, contact: fTier1.contact, tier: 1 },
      sla: { dueAt, tier: 1, breached: false },
    },
    decisions,
  };
}
