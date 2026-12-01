/*
 * Solik Admin — dashboard (vanilla JS, zero build step).
 *
 * Product analytics (GA4 / Firebase Analytics) and crash health (Crashlytics → BigQuery) for the
 * app, read with the signed-in user's own Google token (Google Identity Services token flow). The
 * "Server & data" card reads the public Solik API and needs no sign-in. No server of our own, no
 * keys in the page.
 *
 * Data loading lives in sources.js (loadReal / loadServer → MODEL); this file owns filters, sign-in,
 * demo data and rendering. Demo mode fills the same MODEL from demo-data.json.
 */

const cfg = window.SOLIK_CONFIG;
const $ = (sel) => document.querySelector(sel);
const PREFS_KEY = "solik.admin.prefs.v1";
const TOKEN_KEY = "solik.admin.token.v1";
const NOT_SET_UP = "OAuth client not set up yet — see README Setup";

// ── State ─────────────────────────────────────────────────────────────────────

const prefs = Object.assign(
  { range: "7d", start: "", end: "", platform: "all", includeQa: false, demo: true },
  readJson(localStorage, PREFS_KEY),
);
let auth = readJson(sessionStorage, TOKEN_KEY); // { token, exp, email, missing } | null
if (auth && auth.exp < Date.now() + 60_000) auth = null;
let tokenClient = null;
let demoData = null;
let loadSeq = 0;

function readJson(storage, key) {
  try { return JSON.parse(storage.getItem(key)) || null; } catch { return null; }
}
function writeJson(storage, key, value) {
  try { value == null ? storage.removeItem(key) : storage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}
const savePrefs = () => writeJson(localStorage, PREFS_KEY, prefs);

// ── Dates ─────────────────────────────────────────────────────────────────────

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d; };

// → { start, end } as YYYY-MM-DD plus the number of days.
function currentRange() {
  let start, end = iso(new Date());
  if (prefs.range === "today") start = end;
  else if (prefs.range === "30d") start = iso(daysAgo(29));
  else if (prefs.range === "custom" && prefs.start && prefs.end) {
    [start, end] = prefs.start <= prefs.end ? [prefs.start, prefs.end] : [prefs.end, prefs.start];
  } else start = iso(daysAgo(6));
  const days = Math.round((new Date(end) - new Date(start)) / 86_400_000) + 1;
  return { start, end, days };
}

// "2 h ago", red-flag logic lives in the caller.
function ageText(ms) {
  const mins = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  if (mins < 2) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}
const isStale = (ms) => (Date.now() - ms) / 3_600_000 > cfg.staleAfterHours;

// ── Formatting ────────────────────────────────────────────────────────────────

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const nf = new Intl.NumberFormat("en");
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const fmt = (n) => (n >= 10_000 ? compact.format(n) : nf.format(Math.round(n)));
const pct = (a, b, digits = 0) => (b ? `${((a / b) * 100).toFixed(digits)}%` : "—");
const mb = (bytes) => `${(bytes / 1_000_000).toFixed(1)} MB`;
const langNames = (() => { try { return new Intl.DisplayNames(["en"], { type: "language" }); } catch { return null; } })();
const PLATFORM_NAME = { all: "Android + iOS", android: "Android", ios: "iOS" };

function human(key) {
  if (key === "(not set)") return "(not set)";
  const s = String(key).replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function language(code) {
  try { return langNames?.of(code) || code; } catch { return code; }
}
// Chain ids from the `chain` event parameter (see server chain ids).
const CHAINS = {
  shufersal: "Shufersal", ramilevi: "Rami Levy", victory: "Victory", osherad: "Osher Ad",
  tivtaam: "Tiv Taam", hazihinam: "Hazi Hinam", yochananof: "Yochananof", superpharm: "Super-Pharm",
};
const chainName = (id) => CHAINS[id] || human(id);
// Event names used as row labels in the bar lists.
const EVENT_LABELS = {
  share_product: "Product shared", share_basket: "Basket shared", share_list: "Shared list made",
  open_shared_list: "Shared list opened", recipe_open: "Recipe opened", recipe_add_to_basket: "Added to basket",
  recipe_save: "Recipe saved",
};
const eventLabel = (k) => EVENT_LABELS[k] || human(k);
const KIND_LABELS = { product: "One product", type: "Product type" };
const PROVIDER_LABELS = { google: "Google", apple: "Apple" };
const SOURCE_LABELS = { product: "Product screen", search: "Search", home: "Home", deal: "Deal", basket: "Basket", deals: "Deals" };
const PLAN_LABELS = {
  one_store_near: "One store, nearest", one_store_cheapest: "One store, cheapest", balanced: "Balanced",
  max_savings: "Max savings", urgent: "Urgent",
};
function relDate(isoStr) {
  const d = new Date(isoStr), days = Math.floor((Date.now() - d) / 86_400_000);
  const when = days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} d ago`;
  return `<span title="${esc(d.toLocaleString())}">${when}</span>`;
}

// Sums a map under new keys (e.g. both Instagram ids → "Instagram").
function regroup(obj, keyFn) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) out[keyFn(k)] = (out[keyFn(k)] || 0) + v;
  return out;
}

// ── Demo data ────────────────────────────────────────────────────────────────

// Sums numeric leaves of two same-shaped models (maps union their keys).
function addModels(a, b) {
  if (typeof a === "number" || typeof b === "number") return (a || 0) + (b || 0);
  if (Array.isArray(a)) return a.map((x, i) => (x.key ? { key: x.key, users: x.users + (b[i]?.users || 0) } : x));
  const out = {};
  for (const k of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) out[k] = addModels(a?.[k], b?.[k]);
  return out;
}
function scaleModel(m, f) {
  if (typeof m === "number") return Math.round(m * f);
  if (Array.isArray(m)) return m.map((x) => ({ ...x, users: Math.round(x.users * f) }));
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, scaleModel(v, f)]));
}

async function ensureDemo() {
  demoData ||= await (await fetch("demo-data.json", { cache: "no-cache" })).json();
  return demoData;
}

async function loadDemo(range) {
  await ensureDemo();
  const base = prefs.platform === "all" ? addModels(demoData.android, demoData.ios) : demoData[prefs.platform];
  const model = scaleModel(base, range.days / demoData.days);
  const platforms = prefs.platform === "all" ? ["android", "ios"] : [prefs.platform];
  model.crashes = Object.fromEntries(platforms.map((p) => [p, demoData.crashes[p]]));
  return { model, errors: {} };
}

// Fake server data with the same shape as loadServer(); ages are relative to now so the red flag shows.
function demoServer() {
  const s = demoData.server;
  return {
    health: s.health,
    regions: s.regions.map((r) => ({
      id: r.id, title: r.title, stores: r.stores, chains: r.chains, bundleBytes: r.bundleBytes,
      generatedAt: Date.now() - r.ageHours * 3_600_000,
    })),
  };
}

// The server card loads separately: it needs no sign-in, so it also works signed out.
async function loadServerSection() {
  try {
    if (prefs.demo) { await ensureDemo(); return { value: demoServer() }; }
    return { value: await loadServer(cfg.apiBase) };
  } catch (e) {
    return { value: null, error: e };
  }
}

// ── Sign-in (Google Identity Services, token flow) ───────────────────────────

function initAuth() {
  if (!cfg.clientId) return; // not set up: Sign in shows a message, demo data still works
  const ready = () => {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: cfg.clientId,
      scope: cfg.scopes.join(" "),
      callback: onToken,
      error_callback: (e) => toast(e.message || "Sign-in was cancelled"),
    });
  };
  if (window.google?.accounts?.oauth2) ready();
  else {
    const t = setInterval(() => { if (window.google?.accounts?.oauth2) { clearInterval(t); ready(); } }, 100);
  }
}

function signIn() {
  if (!cfg.clientId) return toast(NOT_SET_UP + ".");
  if (!tokenClient) return toast("Google sign-in is still loading — try again in a second.");
  tokenClient.requestAccessToken({ prompt: "select_account" });
}

// Google's consent screen has a checkbox per scope; unticked ones aren't granted.
function regrant() {
  tokenClient?.requestAccessToken({ prompt: "consent" });
}

const SCOPE_NAMES = {
  "https://www.googleapis.com/auth/analytics.readonly": "Google Analytics",
  "https://www.googleapis.com/auth/bigquery.readonly": "BigQuery",
};

async function onToken(resp) {
  if (resp.error) return toast(`Sign-in failed: ${resp.error}`);
  const missing = cfg.scopes.filter((s) => s.startsWith("https://") && !google.accounts.oauth2.hasGrantedAllScopes(resp, s));
  auth = {
    token: resp.access_token, exp: Date.now() + Number(resp.expires_in) * 1000, email: "",
    missing: missing.map((s) => SCOPE_NAMES[s] || s),
  };
  try {
    const me = await (await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: `Bearer ${auth.token}` } })).json();
    auth.email = me.email || "";
  } catch { /* email is cosmetic */ }
  writeJson(sessionStorage, TOKEN_KEY, auth);
  if (prefs.demo) { prefs.demo = false; savePrefs(); }
  syncControls();
  load();
}

// Sessions saved before `missing` existed: ask Google which scopes the token has.
async function checkScopes() {
  if (!auth || auth.missing) return;
  try {
    const info = await (await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(auth.token)}`)).json();
    const granted = new Set((info.scope || "").split(" "));
    auth.missing = Object.keys(SCOPE_NAMES).filter((s) => !granted.has(s)).map((s) => SCOPE_NAMES[s]);
    writeJson(sessionStorage, TOKEN_KEY, auth);
    syncControls();
  } catch { /* the cards still say what failed */ }
}

function signOut() {
  if (auth?.token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(auth.token, () => {});
  auth = null;
  writeJson(sessionStorage, TOKEN_KEY, null);
  syncControls();
  load();
}

// ── Loading ──────────────────────────────────────────────────────────────────

async function loadAnalytics(range) {
  if (prefs.demo) return loadDemo(range);
  const filters = { start: range.start, end: range.end, platform: prefs.platform, includeQa: prefs.includeQa };
  const result = await loadReal(auth.token, cfg, filters, range);
  if (Object.values(result.errors).some((e) => e.status === 401)) {
    toast("Your Google session expired — sign in again.");
    auth = null;
    writeJson(sessionStorage, TOKEN_KEY, null);
    syncControls();
  }
  return result;
}

async function load() {
  const seq = ++loadSeq;
  const range = currentRange();
  $("#range-label").textContent = range.start === range.end ? range.start : `${range.start} → ${range.end}`;
  const analyticsOn = prefs.demo || !!auth;
  $("#signin-hint").hidden = analyticsOn;

  document.body.classList.add("loading");
  const analyticsP = analyticsOn
    ? loadAnalytics(range).catch((e) => ({ model: {}, errors: { _all: e } }))
    : Promise.resolve({ model: {}, errors: {} });
  const [analytics, server] = await Promise.all([analyticsP, loadServerSection()]);
  if (seq !== loadSeq) return; // a newer load started meanwhile
  document.body.classList.remove("loading");

  const errors = { ...analytics.errors };
  if (server.error) errors.server = server.error;
  render({ ...analytics.model, server: server.value }, errors, range, analyticsOn);
}

// ── Rendering helpers ────────────────────────────────────────────────────────

function card(title, body, { span = 4, sub = "", key = "", errors = {}, empty = false, data = true } = {}) {
  const err = errors[key] || errors._all;
  let content = body;
  if (err) {
    const msg = err.status === 403 && /insufficient authentication scopes/i.test(err.message)
      ? "Google access for this card wasn’t granted at sign-in. Use “Grant access” above and tick every box."
      : err.message;
    content = `<div class="card-error"><strong>Couldn’t load.</strong> ${esc(msg)}</div>`;
  }
  else if (empty) content = `<div class="card-empty">No data in this range yet.</div>`;
  return `<section class="card span-${span}">
    <header class="card-head"><h2>${esc(title)}</h2>${prefs.demo && data ? '<span class="demo-pill">demo</span>' : ""}</header>
    ${sub ? `<p class="card-sub">${sub}</p>` : ""}
    ${content}
  </section>`;
}

const isEmpty = (obj) => !obj || Object.values(obj).every((v) => !v);

// Horizontal bar list, one series. `order` fixes row order (else by value), `limit` keeps the top N.
function barList(obj, { order, label = human, total, limit } = {}) {
  let entries = order ? order.map((k) => [k, obj[k] || 0]) : Object.entries(obj).sort((a, b) => b[1] - a[1]);
  if (limit) entries = entries.slice(0, limit);
  const max = Math.max(1, ...entries.map((e) => e[1]));
  const sum = total ?? entries.reduce((s, e) => s + e[1], 0);
  return `<div class="bars">${entries.map(([k, v]) => `
    <div class="bar-row" title="${esc(label(k))}: ${nf.format(v)} (${pct(v, sum, 1)})">
      <span class="bar-label">${esc(label(k))}</span>
      <span class="bar-track"><span class="bar" style="width:${(v / max) * 100}%"></span></span>
      <span class="bar-value">${fmt(v)} <small>${pct(v, sum)}</small></span>
    </div>`).join("")}</div>`;
}

// ── Cards ────────────────────────────────────────────────────────────────────

// crashes.{android,ios}.versions → one share of crash-free users across both platforms.
function crashFreeTotal(crashes) {
  let active = 0, crashed = 0;
  for (const p of Object.values(crashes || {})) {
    for (const v of p.versions || []) { active += v.activeUsers; crashed += v.crashedUsers; }
  }
  return active ? Math.max(0, 1 - crashed / active) : null;
}
function crashPct(r) {
  return `${(r * 100).toFixed(r >= 0.9995 ? 1 : 2)}%`;
}

function toplineHtml(t, crashes) {
  const cf = crashFreeTotal(crashes);
  const tiles = [
    ["Active users", fmt(t.activeUsers), "Users who opened the app in the range"],
    ["New users", fmt(t.newUsers), "First opens in the range (GA4 newUsers)"],
    ["Solik events", fmt(t.events), "Solik’s own events, not Firebase’s automatic ones"],
    ["Crash-free users", cf == null ? "—" : crashPct(cf), "1 − users with a fatal crash ÷ active users, both platforms"],
  ];
  return `<div class="tiles">${tiles.map(([l, v, hint]) => `<div class="tile" title="${esc(hint)}"><span class="tile-label">${l}</span><span class="tile-value">${v}</span></div>`).join("")}</div>`;
}

// Bars share one scale, the biggest step: an open funnel can grow from one step to the next (people who
// installed before the range still reach later steps in it), and then "% of prev" means nothing.
function funnelHtml(steps) {
  const max = Math.max(1, ...steps.map((s) => s.users));
  return `<div class="funnel">${steps.map((s, i) => {
    const meta = FUNNEL.find((f) => f.key === s.key);
    const prev = i ? steps[i - 1].users : null;
    return `<div class="funnel-row" title="${esc(meta.label)}: ${nf.format(s.users)} users">
      <span class="funnel-label">${esc(meta.label)}<small><code>${esc(s.key)}</code></small></span>
      <span class="bar-track"><span class="bar" style="width:${(s.users / max) * 100}%"></span></span>
      <span class="funnel-value">${fmt(s.users)} <small>${i ? (prev && s.users <= prev ? `${pct(s.users, prev)} of prev` : "— of prev") : "users"}</small></span>
    </div>`;
  }).join("")}</div>`;
}

function dealsHtml(d) {
  const chains = Object.keys({ ...d.opened, ...d.added })
    .sort((a, b) => (d.opened[b] || 0) - (d.opened[a] || 0) || (d.added[b] || 0) - (d.added[a] || 0))
    .slice(0, 10);
  return `<div class="table-wrap"><table class="tbl">
    <thead><tr><th>Chain</th><th class="num">Opened</th><th class="num">Added to basket</th><th class="num">Add rate</th></tr></thead>
    <tbody>${chains.length ? chains.map((c) => {
      const o = d.opened[c] || 0, a = d.added[c] || 0;
      return `<tr><td>${esc(chainName(c))}</td><td class="num">${fmt(o)}</td><td class="num">${fmt(a)}</td><td class="num">${pct(a, o)}</td></tr>`;
    }).join("") : `<tr><td colspan="4" class="muted">No deals in this range.</td></tr>`}</tbody>
  </table></div>`;
}

function versionsHtml(versions) {
  const order = Object.keys(versions).sort(semverDesc);
  return barList(versions, { order, label: String });
}
function semverDesc(a, b) {
  const pa = String(a).split(/[.\-]/).map(Number), pb = String(b).split(/[.\-]/).map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pb[i] || 0) - (pa[i] || 0);
    if (d) return d;
  }
  return 0;
}

function crashFree(v) {
  if (!v.activeUsers) return { text: "—", cls: "", icon: "" };
  const r = Math.max(0, 1 - v.crashedUsers / v.activeUsers);
  const [cls, icon] = r >= 0.995 ? ["ok", "✓"] : r >= 0.98 ? ["warn", "!"] : ["bad", "✕"];
  return { text: crashPct(r), cls, icon };
}

function crashPlatformHtml(p, data) {
  const name = p === "android" ? "Android" : "iOS";
  if (!data) return "";
  const versions = [...data.versions].sort((a, b) => semverDesc(a.version, b.version));
  const issueUrl = (id) => prefs.demo
    ? `${cfg.firebaseConsole}/${cfg.firebaseApps[p]}/issues`
    : `${cfg.firebaseConsole}/${cfg.firebaseApps[p]}/issues/${encodeURIComponent(id)}`;
  return `<div class="crash-col">
    <h3>${name}</h3>
    ${data.note ? `<p class="card-empty">${esc(data.note)}</p>` : ""}
    <div class="table-wrap"><table class="tbl">
      <thead><tr><th>Version</th><th class="num">Users</th><th class="num">Crashed</th><th class="num">Crash-free</th></tr></thead>
      <tbody>${versions.length ? versions.map((v) => {
        const cf = crashFree(v);
        return `<tr><td>${esc(v.version)}</td><td class="num">${fmt(v.activeUsers)}</td><td class="num">${fmt(v.crashedUsers)}</td>
          <td class="num"><span class="status ${cf.cls}">${cf.icon ? `<i>${cf.icon}</i>` : ""}${cf.text}</span></td></tr>`;
      }).join("") : `<tr><td colspan="4" class="muted">No versions in this range.</td></tr>`}</tbody>
    </table></div>
    <h4>Top issues</h4>
    <div class="table-wrap"><table class="tbl issues">
      <thead><tr><th>Issue</th><th class="num">Events</th><th class="num">Users</th><th class="num">Last seen</th></tr></thead>
      <tbody>${data.issues.length ? data.issues.map((i) => `<tr>
        <td><a href="${issueUrl(i.id)}" target="_blank" rel="noopener">${esc(i.title)}</a>
          <span class="type type-${esc((i.type || "").toLowerCase())}">${esc(human((i.type || "").toLowerCase()))}</span>
          <small>${esc(i.subtitle)}</small></td>
        <td class="num">${fmt(i.events)}</td><td class="num">${fmt(i.users)}</td><td class="num">${relDate(i.lastSeen)}</td></tr>`).join("")
        : `<tr><td colspan="4" class="muted">No crashes in this range.</td></tr>`}</tbody>
    </table></div>
  </div>`;
}

function storeHtml() {
  return `<div class="store-grid">
    <div class="store"><h3>App Store</h3><span class="not-connected">Not connected</span>
      <p>App Store Connect Analytics needs a JWT signed with the team’s .p8 key, which can’t live in a public page. Open App Store Connect → Analytics.</p>
      <a href="https://appstoreconnect.apple.com/analytics" target="_blank" rel="noopener">App Store Connect →</a></div>
    <div class="store"><h3>Google Play</h3><span class="not-connected">Not connected</span>
      <p>The Play Developer Reporting API only accepts a service account, so it can’t run in the browser. Open Play Console → Statistics.</p>
      <a href="https://play.google.com/console" target="_blank" rel="noopener">Play Console →</a></div>
  </div>`;
}

// "Server & data": public endpoints, no sign-in. Oldest region first so stale data is at the top.
function serverBody(s) {
  const regions = [...s.regions].sort((a, b) => a.generatedAt - b.generatedAt);
  const newest = regions.length ? regions[regions.length - 1].generatedAt : null;
  const oldest = regions.length ? regions[0].generatedAt : null;
  const healthy = s.health?.status === "ok";
  const dbOk = s.health?.db === "ok";
  const tile = (label, value, { cls = "", text = false, title = "" } = {}) =>
    `<div class="tile"${title ? ` title="${esc(title)}"` : ""}><span class="tile-label">${label}</span><span class="tile-value${text ? " text" : ""} ${cls}">${value}</span></div>`;
  return `<div class="tiles server-tiles">
      ${tile("Server", healthy ? "OK" : esc(s.health?.status || "Down"), { cls: healthy ? "ok" : "bad", text: true })}
      ${tile("Version", esc(s.health?.version || "—"), { text: true })}
      ${tile("Database", dbOk ? "OK" : esc(s.health?.db || "—"), { cls: dbOk ? "ok" : "bad", text: true })}
      ${tile("Regions", regions.length)}
      ${tile("Newest data", newest == null ? "—" : ageText(newest), { text: true, title: newest == null ? "" : new Date(newest).toLocaleString() })}
      ${tile("Oldest data", oldest == null ? "—" : ageText(oldest), { text: true, cls: oldest != null && isStale(oldest) ? "bad" : "", title: oldest == null ? "" : new Date(oldest).toLocaleString() })}
    </div>
    <div class="table-wrap"><table class="tbl">
      <thead><tr><th>Region</th><th class="num">Stores</th><th class="num">Chains</th><th class="num">Bundle</th><th class="num">Data built</th></tr></thead>
      <tbody>${regions.map((r) => {
        const stale = isStale(r.generatedAt);
        return `<tr>
          <td>${esc(r.title)}</td><td class="num">${fmt(r.stores)}</td><td class="num">${fmt(r.chains)}</td>
          <td class="num">${mb(r.bundleBytes)}</td>
          <td class="num"><span class="age${stale ? " bad" : ""}" title="${esc(new Date(r.generatedAt).toLocaleString())}">${ageText(r.generatedAt)}${stale ? " · stale" : ""}</span></td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>`;
}

function serverCard(server, error) {
  const sub = `Public API <code>${esc(cfg.apiBase)}</code>. No sign-in: the page reads it directly. Data older than ${cfg.staleAfterHours} h is red.`;
  if (error) {
    const body = `<div class="card-error"><strong>Couldn’t load.</strong> ${esc(error.message)}</div>
      <p class="card-sub">A browser reads the API only when it sends CORS headers for this page. Open the JSON directly:
      <a href="${esc(cfg.apiBase)}/health" target="_blank" rel="noopener">/health</a> ·
      <a href="${esc(cfg.apiBase)}/v1/regions" target="_blank" rel="noopener">/v1/regions</a></p>`;
    return card("Server & data", body, { span: 12, sub, data: false });
  }
  return card("Server & data", server ? serverBody(server) : "", { span: 12, sub, data: prefs.demo, empty: !server });
}

// Analytics cards. Order: the headline first, then product flows, then operations, then crashes.
function analyticsCards(m, errors, range) {
  const share = range.days === 1 ? "today" : `${range.days} days`;
  const crashes = m.crashes || {};
  const scope = `${share} · ${PLATFORM_NAME[prefs.platform]} · ${prefs.includeQa ? "test devices included" : "test devices excluded"}`;
  const optIn = "Only users who opted in count: Settings → Privacy → Usage statistics is off by default.";
  return [
    card("Top line", m.topline ? toplineHtml(m.topline, crashes) : "", { span: 12, key: "topline", errors,
      sub: `${scope}. ${optIn}` }),
    card("Funnel", m.funnel ? funnelHtml(m.funnel) : "", { span: 7, key: "funnel", errors, empty: m.funnel && !m.funnel[0].users,
      sub: "Users who fired each step’s event in the range. An open funnel, not a strict sequence." }),
    card("Basket adds by source", m.basketSources ? barList(m.basketSources, { label: (k) => SOURCE_LABELS[k] || human(k) }) : "", {
      span: 5, key: "basketSources", errors, empty: isEmpty(m.basketSources), sub: "basket_item_added · source" }),
    card("Plans chosen by type", m.plans ? barList(m.plans, { label: (k) => PLAN_LABELS[k] || human(k) }) : "", {
      span: 6, key: "plans", errors, empty: isEmpty(m.plans), sub: "plan_selected · type" }),
    card("Recipes", m.recipes ? barList(m.recipes, { order: ["recipe_open", "recipe_add_to_basket", "recipe_save"], label: eventLabel }) : "", {
      span: 6, key: "recipes", errors, empty: isEmpty(m.recipes), sub: "recipe_open, recipe_add_to_basket, recipe_save" }),
    card("Deals opened and added", m.deals ? dealsHtml(m.deals) : "", { span: 12, key: "deals", errors,
      empty: m.deals && isEmpty(m.deals.opened) && isEmpty(m.deals.added),
      sub: "Top 10 chains by deals opened (deal_opened · chain). Add rate = deals added to the basket ÷ opened." }),
    card("Price alerts", m.priceAlerts ? barList(m.priceAlerts.follows, { label: (k) => KIND_LABELS[k] || human(k) }) : "", {
      span: 6, key: "priceAlerts", errors, empty: m.priceAlerts && isEmpty(m.priceAlerts.follows) && !m.priceAlerts.unfollows,
      sub: `Follows by kind (price_follow · kind). Unfollows: <b>${fmt(m.priceAlerts?.unfollows || 0)}</b>` }),
    card("Sync", m.sync ? barList(m.sync.providers, { label: (k) => PROVIDER_LABELS[k] || human(k) }) : "", {
      span: 6, key: "sync", errors, empty: m.sync && isEmpty(m.sync.providers) && !m.sync.deleted,
      sub: `Sign-ins by provider (sync_sign_in · provider). Accounts deleted: <b>${fmt(m.sync?.deleted || 0)}</b>` }),
    card("Sharing", m.sharing ? barList(m.sharing.events, { order: ["share_product", "share_basket", "share_list", "open_shared_list"], label: eventLabel }) : "", {
      span: 6, key: "sharing", errors, empty: m.sharing && isEmpty(m.sharing.events),
      sub: `Lists by mode: view ${fmt(m.sharing?.modes?.view || 0)} · edit ${fmt(m.sharing?.modes?.edit || 0)}` }),
    card("App versions", m.versions ? versionsHtml(m.versions) : "", { span: 6, key: "versions", errors, empty: isEmpty(m.versions),
      sub: "Active users per app version (GA4 appVersion)." }),
    card("Stock and not-on-shelf reports", m.stock ? `<div class="split">
        <div><h3>Not in stock here?</h3>${barList(m.stock.reports, { label: (k) => SOURCE_LABELS[k] || human(k) })}</div>
        <div><h3>Not on shelf, by chain</h3>${barList(m.stock.notOnShelf, { label: chainName, limit: 10 })}</div>
      </div>` : "", { span: 12, key: "stock", errors,
      empty: m.stock && isEmpty(m.stock.reports) && isEmpty(m.stock.notOnShelf),
      sub: "stock_report · source and item_unavailable_reported · chain (top 10)." }),
    card("App languages", m.languages ? barList(m.languages, { label: language }) : "", { span: 6, key: "languages", errors,
      empty: isEmpty(m.languages), sub: "Active users by app_language (user property)." }),
    card("Countries", m.countries ? barList(m.countries, { label: String }) : "", { span: 6, key: "countries", errors,
      empty: isEmpty(m.countries), sub: "Active users by country (GA4, from the IP)." }),
    card("Crashes", Object.keys(crashes).map((p) => crashPlatformHtml(p, crashes[p])).join(""), { span: 12, key: "crashes", errors,
      sub: "Crash-free users = 1 − users with a fatal crash ÷ active users of that version (GA4; test devices as the toggle says). Crashlytics data arrives by daily BigQuery export." }),
    card("Store numbers", storeHtml(), { span: 12, data: false }),
  ];
}

function render(m, errors, range, analyticsOn) {
  // Signed out (and not demo): only the public server card, plus the sign-in hint above.
  const parts = [serverCard(m.server, errors.server)];
  if (analyticsOn) parts.push(...analyticsCards(m, errors, range));
  let host = $("#cards");
  if (!host) { host = document.createElement("div"); host.id = "cards"; host.className = "cards"; $("#dashboard").append(host); }
  host.innerHTML = parts.join("");
}

// ── Controls ─────────────────────────────────────────────────────────────────

function syncControls() {
  document.querySelectorAll("#range-seg button").forEach((b) => b.classList.toggle("active", b.dataset.range === prefs.range));
  document.querySelectorAll("#platform-seg button").forEach((b) => b.classList.toggle("active", b.dataset.platform === prefs.platform));
  $("#custom-range").hidden = prefs.range !== "custom";
  const r = currentRange();
  $("#date-start").value = prefs.start || r.start;
  $("#date-end").value = prefs.end || r.end;
  $("#qa-toggle").checked = prefs.includeQa;
  $("#demo-toggle").checked = prefs.demo;
  document.body.classList.toggle("demo", prefs.demo);
  $("#demo-banner").hidden = !prefs.demo;
  $("#btn-signin").hidden = !!auth;
  $("#btn-signout").hidden = !auth;
  $("#user-email").hidden = !auth;
  $("#user-email").textContent = auth?.email || "Signed in";
  $("#signin-hint").textContent = cfg.clientId
    ? "Sign in with the Google account that owns the Firebase project to load real analytics, or switch on demo data. The server card needs no sign-in."
    : `${NOT_SET_UP}. Demo data works without it.`;
  const missing = (!prefs.demo && auth?.missing) || [];
  $("#scope-notice").hidden = !missing.length;
  $("#scope-missing").textContent = missing.join(" and ");
}

let toastTimer;
function toast(msg) {
  let el = $("#toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; el.className = "toast"; document.body.append(el); }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 5000);
}

function wire() {
  $("#range-seg").addEventListener("click", (e) => {
    const r = e.target.dataset.range;
    if (!r) return;
    prefs.range = r;
    if (r === "custom" && !prefs.start) { const c = currentRange(); prefs.start = iso(daysAgo(13)); prefs.end = c.end; }
    savePrefs(); syncControls(); load();
  });
  for (const id of ["#date-start", "#date-end"]) {
    $(id).addEventListener("change", () => {
      prefs.start = $("#date-start").value; prefs.end = $("#date-end").value;
      savePrefs(); load();
    });
  }
  $("#platform-seg").addEventListener("click", (e) => {
    if (!e.target.dataset.platform) return;
    prefs.platform = e.target.dataset.platform;
    savePrefs(); syncControls(); load();
  });
  $("#qa-toggle").addEventListener("change", (e) => { prefs.includeQa = e.target.checked; savePrefs(); load(); });
  $("#demo-toggle").addEventListener("change", (e) => { prefs.demo = e.target.checked; savePrefs(); syncControls(); load(); });
  $("#btn-refresh").addEventListener("click", load);
  $("#btn-signin").addEventListener("click", signIn);
  $("#btn-signout").addEventListener("click", signOut);
  $("#btn-regrant").addEventListener("click", regrant);
}

wire();
syncControls();
initAuth();
checkScopes();
load();
