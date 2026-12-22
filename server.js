// Dropship + Affiliate Hub backend (alpha)
// Run: npm start   (needs Node 20.6+ and a .env file, see .env.example)
import express from "express";
import fs from "node:fs";

const PORT = process.env.PORT || 3000;
const DB_FILE = "./db.json";
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-5";
const MODES = ["dropship", "affiliate"];

const app = express();
app.use(express.json({ limit: "1mb" }));

// ---------- CORS: set ALLOWED_ORIGIN to the address of your web app ----------
app.use((req, res, next) => {
  const o = process.env.ALLOWED_ORIGIN;
  if (o) {
    res.set("Access-Control-Allow-Origin", o);
    res.set("Access-Control-Allow-Headers", "content-type,x-api-key");
    res.set("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
    if (req.method === "OPTIONS") return res.sendStatus(204);
  }
  next();
});

// ---------- serve the web app (public/index.html) from the same server ----------
app.use(express.static("public"));

// ---------- simple auth: set APP_API_KEY in .env, send it as x-api-key ----------
app.use((req, res, next) => {
  const key = process.env.APP_API_KEY;
  if (!key || req.path === "/api/health") return next();
  if (req.get("x-api-key") !== key) return res.status(401).json({ error: "unauthorized" });
  next();
});

// ---------- tiny JSON "database" ----------
function load() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, "utf8")); }
  catch { return { products: [] }; }
}
function save(db) { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }
const uid = () => Math.random().toString(36).slice(2, 9);

// ---------- Claude API (key stays on the server) ----------
async function askClaude(system, user, apiKey) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2000,
      system,
      messages: [{ role: "user", content: user }],
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data?.error?.message || "Claude API error");
  return data.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
}
function parseJson(text) {
  return JSON.parse(text.replace(/```json|```/g, "").trim());
}

// ---------- AI keys: saved from the web app (keys.json) or from .env ----------
const KEYS_FILE = "./keys.json";
const ENVKEY = { claude: "ANTHROPIC_API_KEY", gemini: "GEMINI_API_KEY", openai: "OPENAI_API_KEY" };
function loadKeys() {
  try { return JSON.parse(fs.readFileSync(KEYS_FILE, "utf8")); }
  catch { return { keys: {}, provider: null }; }
}
function saveKeys(s) { fs.writeFileSync(KEYS_FILE, JSON.stringify(s), { mode: 0o600 }); }
const getKey = (p) => loadKeys().keys[p] || process.env[ENVKEY[p]] || "";
function pickProvider() {
  const s = loadKeys();
  if (s.provider && getKey(s.provider)) return s.provider;
  return Object.keys(ENVKEY).find((p) => getKey(p)) || null;
}

// Model names change often: set GEMINI_MODEL / OPENAI_MODEL / CLAUDE_MODEL in .env to current ones.
async function ask(system, user, provider) {
  const p = provider || pickProvider();
  if (!p || !getKey(p)) throw new Error("no AI key set: add one in Settings > AI");
  const key = getKey(p);
  if (p === "claude") return askClaude(system, user, key);
  if (p === "gemini") {
    const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
      }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d?.error?.message || "Gemini API error");
    return (d.candidates?.[0]?.content?.parts || []).map((x) => x.text || "").join("\n");
  }
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || "gpt-4o",
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
    }),
  });
  const d = await r.json();
  if (!r.ok) throw new Error(d?.error?.message || "OpenAI API error");
  return d.choices?.[0]?.message?.content || "";
}

// ---------- profit math ----------
// dropship : you are the seller. profit = price - cost - fees - shipping - ads
// affiliate: you earn commission only. profit = price * commission - ads
function calc(b) {
  const n = (k) => Number(b[k]) || 0;
  const price = n("price"), ret = n("returnPct") / 100, ads = n("adsPerOrder");
  let profit, maxAds, fees = 0;
  if (b.mode === "affiliate") {
    const commission = price * n("commissionPct") / 100;
    profit = commission * (1 - ret) - ads;
    maxAds = commission * (1 - ret);
  } else {
    const cost = n("cost"), ship = n("shipOut");
    fees = price * (n("feePct") + n("payPct")) / 100;
    const ok = price - cost - fees - ship - ads;
    profit = ok * (1 - ret) - (cost + ship + ads) * ret;
    maxAds = Math.max(0, ((price - cost - fees - ship) * (1 - ret) - (cost + ship) * ret) / (1 + ret));
  }
  return {
    mode: b.mode,
    profitPerOrder: round(profit),
    marginPct: price ? round((profit / price) * 100) : 0,
    fees: round(fees),
    maxAdsPerOrder: round(maxAds),
    profitPer100Orders: round(profit * 100),
  };
}
const round = (x) => Math.round(x * 100) / 100;

function needMode(req, res, next) {
  if (!MODES.includes(req.body.mode)) return res.status(400).json({ error: "mode must be dropship or affiliate" });
  next();
}

// ---------- routes ----------
app.get("/api/health", (_req, res) => res.json({ ok: true, version: "alpha" }));

app.post("/api/calc", needMode, (req, res) => res.json(calc(req.body)));

// Score candidate products with AI.
// body: { mode, candidates: [{ name, price, cost?, commissionPct?, notes? }] }
// The candidates come from you: copy bestsellers / trends you found, or later from an official feed.
app.post("/api/products/analyze", needMode, async (req, res) => {
  try {
    const { mode, candidates } = req.body;
    if (!Array.isArray(candidates) || !candidates.length) return res.status(400).json({ error: "candidates required" });
    const criteria = mode === "dropship"
      ? "net margin >= 25% or >= 50 THB, price 150-800 THB, Thai supplier shipping in 1-3 days, light and unbreakable, real demand, easy to show in a short video"
      : "commission per sale is meaningful, price 150-1500 THB, strong demand, low return rate, easy to show in a short video";
    const text = await ask(
      "You are an e-commerce analyst for the Thai market. Reply with JSON only, no markdown.",
      `Mode: ${mode}. Criteria: ${criteria}.\nCandidates: ${JSON.stringify(candidates)}\n` +
      `Return a JSON array, one item per candidate, same order: {"name": string, "score": 0-6, "verdict": "try"|"maybe"|"skip", "reasons": [short Thai strings], "risks": [short Thai strings]}. ` +
      `Do not invent sales numbers. If you lack data, say so in risks.`
    );
    res.json({ results: parseJson(text) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Generate post / ad copy / short-video script.
// body: { mode, channel: "tiktok"|"facebook"|"instagram", product: { name, price, points: [..] } }
app.post("/api/content", needMode, async (req, res) => {
  try {
    const { mode, channel, product } = req.body;
    if (!product?.name) return res.status(400).json({ error: "product.name required" });
    const note = mode === "affiliate"
      ? "Say it is a recommendation and include a short affiliate disclosure line in Thai."
      : "You are the seller; mention shipping and return terms only if given.";
    const text = await ask(
      "You write Thai social commerce copy. No false claims, no invented reviews or numbers, no medical or guaranteed-result claims.",
      `Channel: ${channel || "facebook"}. ${note}\nProduct: ${JSON.stringify(product)}\n` +
      `Write: (1) a post using Problem -> how it helps -> proof the seller can actually show -> offer -> call to action, ` +
      `(2) three ad headlines under 40 characters, (3) a 20-second video script with shot list. All in Thai.`
    );
    res.json({ content: text });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Saved products (shared by both modes)
app.get("/api/products", (_req, res) => res.json(load().products));
app.post("/api/products", needMode, (req, res) => {
  const db = load();
  const p = { id: uid(), createdAt: new Date().toISOString(), ...req.body };
  db.products.push(p); save(db);
  res.status(201).json(p);
});
app.delete("/api/products/:id", (req, res) => {
  const db = load();
  db.products = db.products.filter((p) => p.id !== req.params.id);
  save(db); res.json({ ok: true });
});

// ---------- settings: save AI keys from the web app ----------
// Needs APP_API_KEY set, otherwise anyone could overwrite your keys. Keys are never sent back.
app.post("/api/settings/keys", (req, res) => {
  if (!process.env.APP_API_KEY) return res.status(403).json({ error: "set APP_API_KEY in .env first" });
  const { provider, key } = req.body;
  if (!ENVKEY[provider] || typeof key !== "string" || key.trim().length < 10) return res.status(400).json({ error: "invalid provider or key" });
  const s = loadKeys();
  s.keys[provider] = key.trim();
  if (!s.provider) s.provider = provider;
  saveKeys(s);
  res.json({ ok: true });
});
app.delete("/api/settings/keys/:provider", (req, res) => {
  const s = loadKeys();
  delete s.keys[req.params.provider];
  if (s.provider === req.params.provider) s.provider = null;
  saveKeys(s);
  res.json({ ok: true });
});
app.post("/api/settings/provider", (req, res) => {
  if (!ENVKEY[req.body.provider]) return res.status(400).json({ error: "invalid provider" });
  const s = loadKeys(); s.provider = req.body.provider; saveKeys(s);
  res.json({ ok: true });
});

// ---------- integrations: placeholders until you have API access ----------
app.get("/api/integrations/status", (_req, res) => res.json({
  claude: !!getKey("claude"), gemini: !!getKey("gemini"), openai: !!getKey("openai"), defaultProvider: pickProvider(),
  lazada: !!(process.env.LAZADA_APP_KEY && process.env.LAZADA_APP_SECRET),
  facebook: !!process.env.META_APP_ID,
}));
app.all(["/api/lazada/*", "/api/facebook/*"], (_req, res) =>
  res.status(501).json({ error: "not implemented in alpha: needs Lazada Open Platform / Meta app approval first" }));

app.listen(PORT, () => console.log(`Hub backend (alpha) on http://localhost:${PORT}`));
