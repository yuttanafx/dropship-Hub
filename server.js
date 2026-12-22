// Dropship + Affiliate Hub backend (alpha)
// Run: npm start   (needs Node 20.6+ and a .env file, see .env.example)
import express from "express";
import fs from "node:fs";

const PORT = process.env.PORT || 3000;
const DB_FILE = "./db.json";
const MODEL = process.env.CLAUDE_MODEL || "claude-sonnet-5-6";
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
// Vercel ignores express.static, so send the page explicitly (before the password check)
app.get(["/", "/index.html"], (_req, res) => {
  res.type("html").send(fs.readFileSync(new URL("./public/index.html", import.meta.url), "utf8"));
});

// ---------- simple auth: set APP_API_KEY in .env, send it as x-api-key ----------
app.use((req, res, next) => {
  const key = process.env.APP_API_KEY;
  if (req.path === "/api/health") return next();
  if (!key) {
    if (process.env.VERCEL) return res.status(503).json({ error: "set APP_API_KEY in Vercel Environment Variables, then redeploy" });
    return next();
  }
  if (req.get("x-api-key") !== key) return res.status(401).json({ error: "unauthorized" });
  next();
});

// ---------- storage: Upstash Redis if configured (required on Vercel), else local JSON files ----------
const REDIS_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const REDIS_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
async function redis(command) {
  const r = await fetch(REDIS_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${REDIS_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify(command),
  });
  const d = await r.json();
  if (!r.ok || d.error) throw new Error("storage error: " + (d.error || r.status));
  return d.result;
}
async function readStore(name, file, empty) {
  if (REDIS_URL && REDIS_TOKEN) {
    const v = await redis(["GET", "hub:" + name]);
    return v ? JSON.parse(v) : empty;
  }
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return empty; }
}
async function writeStore(name, file, value) {
  if (REDIS_URL && REDIS_TOKEN) return redis(["SET", "hub:" + name, JSON.stringify(value)]);
  if (process.env.VERCEL) throw new Error("no storage: connect Upstash Redis to this Vercel project, then redeploy");
  fs.writeFileSync(file, JSON.stringify(value, null, 2), { mode: 0o600 });
}
const load = () => readStore("db", DB_FILE, { products: [] });
const save = (db) => writeStore("db", DB_FILE, db);
// pass errors from async routes to the error handler
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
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
const loadKeys = () => readStore("keys", KEYS_FILE, { keys: {}, provider: null });
const saveKeys = (s) => writeStore("keys", KEYS_FILE, s);
const getKey = (s, p) => s.keys[p] || process.env[ENVKEY[p]] || "";
function pickProvider(s) {
  if (s.provider && getKey(s, s.provider)) return s.provider;
  return Object.keys(ENVKEY).find((p) => getKey(s, p)) || null;
}

// Model names change often: set GEMINI_MODEL / OPENAI_MODEL / CLAUDE_MODEL in .env to current ones.
async function ask(system, user, provider) {
  const s = await loadKeys();
  const p = provider || pickProvider(s);
  if (!p || !getKey(s, p)) throw new Error("no AI key set: add one in Settings > AI");
  const key = getKey(s, p);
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
app.get("/api/products", wrap(async (_req, res) => res.json((await load()).products)));
app.post("/api/products", needMode, wrap(async (req, res) => {
  const db = await load();
  const p = { id: uid(), createdAt: new Date().toISOString(), ...req.body };
  db.products.push(p); await save(db);
  res.status(201).json(p);
}));
app.delete("/api/products/:id", wrap(async (req, res) => {
  const db = await load();
  db.products = db.products.filter((p) => p.id !== req.params.id);
  await save(db); res.json({ ok: true });
}));

// ---------- settings: save AI keys from the web app ----------
// Needs APP_API_KEY set, otherwise anyone could overwrite your keys. Keys are never sent back.
app.post("/api/settings/keys", wrap(async (req, res) => {
  if (!process.env.APP_API_KEY) return res.status(403).json({ error: "set APP_API_KEY in .env first" });
  const { provider, key } = req.body;
  if (!ENVKEY[provider] || typeof key !== "string" || key.trim().length < 10) return res.status(400).json({ error: "invalid provider or key" });
  const s = await loadKeys();
  s.keys[provider] = key.trim();
  if (!s.provider) s.provider = provider;
  await saveKeys(s);
  res.json({ ok: true });
}));
app.delete("/api/settings/keys/:provider", wrap(async (req, res) => {
  const s = await loadKeys();
  delete s.keys[req.params.provider];
  if (s.provider === req.params.provider) s.provider = null;
  await saveKeys(s);
  res.json({ ok: true });
}));
app.post("/api/settings/provider", wrap(async (req, res) => {
  if (!ENVKEY[req.body.provider]) return res.status(400).json({ error: "invalid provider" });
  const s = await loadKeys(); s.provider = req.body.provider; await saveKeys(s);
  res.json({ ok: true });
}));

// Lazada App Key / Secret saved from the web app. The secret is never sent back.
const LAZADA_FILE = "./lazada.json";
const loadLazada = () => readStore("lazada", LAZADA_FILE, {});
app.post("/api/settings/lazada", wrap(async (req, res) => {
  if (!process.env.APP_API_KEY) return res.status(403).json({ error: "set APP_API_KEY first" });
  const appKey = String(req.body.appKey || "").trim(), appSecret = String(req.body.appSecret || "").trim();
  if (!appKey || !appSecret) return res.status(400).json({ error: "appKey and appSecret required" });
  await writeStore("lazada", LAZADA_FILE, { appKey, appSecret });
  res.json({ ok: true });
}));

// ---------- CJdropshipping: API key saved from the web app, token cached server-side ----------
const CJ_FILE = "./cj.json";
const CJ_BASE = process.env.CJ_BASE_URL || "https://developers.cjdropshipping.com/api2.0/v1";
const loadCj = () => readStore("cj", CJ_FILE, {});
const saveCj = (v) => writeStore("cj", CJ_FILE, v);
async function cjToken(cj) {
  const r = await fetch(CJ_BASE + "/authentication/getAccessToken", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ apiKey: cj.apiKey }),
  });
  const d = await r.json();
  if (!d?.data?.accessToken) throw new Error("CJ: " + (d?.message || "cannot get access token"));
  await saveCj({ apiKey: cj.apiKey, token: d.data.accessToken });
  return d.data.accessToken;
}
app.post("/api/settings/cj", wrap(async (req, res) => {
  if (!process.env.APP_API_KEY) return res.status(403).json({ error: "set APP_API_KEY first" });
  const apiKey = String(req.body.apiKey || "").trim();
  if (!apiKey) return res.status(400).json({ error: "apiKey required" });
  await saveCj({ apiKey });
  res.json({ ok: true });
}));
app.get("/api/cj/products", wrap(async (req, res) => {
  const cj = await loadCj();
  if (!cj.apiKey) return res.status(400).json({ error: "save your CJ API key first" });
  const q = new URLSearchParams({ page: "1", size: "20" });
  if (req.query.q) q.set("keyWord", String(req.query.q).slice(0, 200));
  if (req.query.country) q.set("countryCode", String(req.query.country).slice(0, 2));
  const search = async (token) => (await fetch(`${CJ_BASE}/product/listV2?${q}`, { headers: { "CJ-Access-Token": token } })).json();
  let d = await search(cj.token || (await cjToken(cj)));
  if (d.code === 1600001) d = await search(await cjToken(cj)); // token expired
  if (d.code !== 200) throw new Error("CJ: " + (d.message || "search failed"));
  const list = (d.data?.content || []).flatMap((c) => c.productList || []);
  res.json(list.map((p) => ({
    id: p.id, name: p.nameEn, sku: p.sku, image: p.bigImage,
    priceUsd: p.nowPrice || p.sellPrice, stock: p.warehouseInventoryNum,
  })));
}));

// ---------- CJ orders: created UNPAID (payType 3). You review and pay on the CJ website. ----------
const CJ_ORDERS_FILE = "./cj-orders.json";
const loadCjOrders = () => readStore("cjorders", CJ_ORDERS_FILE, []);
async function cjCall(path, body) {
  const cj = await loadCj();
  if (!cj.apiKey) throw new Error("save your CJ API key first");
  const send = async (token) => (await fetch(CJ_BASE + path, {
    method: body ? "POST" : "GET",
    headers: { "CJ-Access-Token": token, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  })).json();
  let d = await send(cj.token || (await cjToken(cj)));
  if (d.code === 1600001) d = await send(await cjToken(cj));
  if (d.code !== 200) throw new Error("CJ: " + (d.message || "request failed"));
  return d.data;
}
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const qtyOf = (v) => (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 50 ? Number(v) : 0);
app.get("/api/cj/variants", wrap(async (req, res) => {
  const d = await cjCall("/product/query?" + new URLSearchParams({ pid: str(req.query.pid, 200) }));
  res.json((d?.variants || []).map((v) => ({ vid: v.vid, name: v.variantKey || v.variantNameEn || v.variantSku, priceUsd: v.variantSellPrice })));
}));
app.post("/api/cj/freight", wrap(async (req, res) => {
  const quantity = qtyOf(req.body.qty), vid = str(req.body.vid, 200);
  if (!vid || !quantity) return res.status(400).json({ error: "vid and qty (1-50) required" });
  const d = await cjCall("/logistic/freightCalculate", {
    startCountryCode: str(req.body.from, 2) || "CN", endCountryCode: "TH", zip: str(req.body.zip, 20),
    products: [{ quantity, vid }],
  });
  res.json(d || []);
}));
app.post("/api/cj/orders", wrap(async (req, res) => {
  const b = req.body, quantity = qtyOf(b.qty);
  const order = {
    orderNumber: str(b.orderNumber, 50),
    shippingCountryCode: "TH", shippingCountry: "Thailand",
    shippingCustomerName: str(b.name, 50), shippingPhone: str(b.phone, 20),
    shippingAddress: str(b.address, 500), shippingCity: str(b.city, 50),
    shippingProvince: str(b.province, 50), shippingZip: str(b.zip, 20),
    logisticName: str(b.logisticName, 50), fromCountryCode: str(b.from, 2),
    payType: 3, // create only, never charge from here
    products: [{ vid: str(b.vid, 50), quantity }],
  };
  const need = ["orderNumber", "shippingCustomerName", "shippingPhone", "shippingAddress", "shippingCity", "shippingProvince", "shippingZip", "logisticName", "fromCountryCode"];
  if (need.some((k) => !order[k]) || !order.products[0].vid || !quantity) return res.status(400).json({ error: "please fill in every field" });
  const list = await loadCjOrders(); // also fails early when there is no storage
  const d = await cjCall("/shopping/order/createOrderV2", order);
  const rec = { orderNumber: order.orderNumber, orderId: d?.orderId || "", product: str(b.productName, 200), createdAt: new Date().toISOString() };
  await writeStore("cjorders", CJ_ORDERS_FILE, [rec, ...list.filter((o) => o.orderNumber !== rec.orderNumber)].slice(0, 500));
  res.status(201).json(rec);
}));
app.get("/api/cj/orders", wrap(async (_req, res) => res.json(await loadCjOrders())));
app.get("/api/cj/orders/:id", wrap(async (req, res) => {
  const d = await cjCall("/shopping/order/getOrderDetail?" + new URLSearchParams({ orderId: str(req.params.id, 200) }));
  res.json({ status: d?.orderStatus || "", tracking: d?.trackNumber || "", carrier: d?.logisticName || "" });
}));

// ---------- integrations: placeholders until you have API access ----------
app.get("/api/integrations/status", wrap(async (_req, res) => {
  const s = await loadKeys(), lz = await loadLazada(), cj = await loadCj();
  res.json({
    claude: !!getKey(s, "claude"), gemini: !!getKey(s, "gemini"), openai: !!getKey(s, "openai"), defaultProvider: pickProvider(s),
    lazada: !!((lz.appKey && lz.appSecret) || (process.env.LAZADA_APP_KEY && process.env.LAZADA_APP_SECRET)),
    facebook: !!process.env.META_APP_ID,
    cj: !!cj.apiKey,
  });
}));
app.all(["/api/lazada/*", "/api/facebook/*"], (_req, res) =>
  res.status(501).json({ error: "not implemented in alpha: needs Lazada Open Platform / Meta app approval first" }));

app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));

// Vercel imports the app; anywhere else we listen on a port
export default app;
if (!process.env.VERCEL) app.listen(PORT, () => console.log(`Hub backend (alpha) on http://localhost:${PORT}`));
