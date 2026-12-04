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
 *
 * The "Shops" card (open market P2 S4) is the moderation queue; its "Price checks" tab (open market P5 S2) only shows the
 * checks of the shops' prices (recording them stays a command on the laptop, decision 69 (а)). The card signs the
 * operator in a second way — Sign in with Google's ID token of the same OAuth client — and sends that token to the Solik
 * server's /v1/admin/shops and /v1/admin/checks API. Its "Reports" tab (open market P8 S4) reads the shoppers' reports
 * from /v1/admin/reports, read only: every decision stays `server reports` on the laptop.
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
  initOperatorAuth();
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

/** The GA4 property the cards last read (the configured one, or the one found for the Firebase project). */
let lastPropertyId = null;

// The cards' custom dimensions, created in GA4 with a one-off token that may edit the property's settings.
function registerMissingDims() {
  if (!cfg.clientId || !window.google?.accounts?.oauth2) return toast(NOT_SET_UP + ".");
  google.accounts.oauth2.initTokenClient({
    client_id: cfg.clientId,
    scope: "https://www.googleapis.com/auth/analytics.edit",
    callback: async (resp) => {
      if (resp.error) return toast(`Not granted: ${resp.error}`);
      try {
        const created = await registerDims(resp.access_token, lastPropertyId || cfg.ga4PropertyId);
        toast(created.length ? `Registered in GA4: ${created.join(", ")}. Data for them starts from now, within a day.` : "All dimensions were already registered.");
        load();
      } catch (e) { toast(`GA4 refused: ${e.message}`); }
    },
  }).requestAccessToken({ prompt: "consent" });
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
  dropOperator();
  shops.list = null;
  syncControls();
  load();
}

// ── Loading ──────────────────────────────────────────────────────────────────

async function loadAnalytics(range) {
  if (prefs.demo) return loadDemo(range);
  const filters = { start: range.start, end: range.end, platform: prefs.platform, includeQa: prefs.includeQa, email: auth?.email || "" };
  const result = await loadReal(auth.token, cfg, filters, range);
  if (result.propertyId) lastPropertyId = result.propertyId;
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
  refreshShops(); // on its own: its own token, its own errors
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

function card(title, body, { span = 4, sub = "", key = "", errors = {}, empty = false, data = true, id = "" } = {}) {
  const err = errors[key] || errors._all;
  let content = body;
  if (err) {
    const msg = err.status === 403 && /insufficient authentication scopes/i.test(err.message)
      ? "Google access for this card wasn’t granted at sign-in. Use “Grant access” above and tick every box."
      : err.message;
    content = `<div class="card-error"><strong>Couldn’t load.</strong> ${esc(msg)}${
      /^Register GA4 custom dimension/.test(err.message) ? ` <button class="btn small" data-register-dims>Register them in GA4</button>` : ""}</div>`;
  }
  else if (empty) content = `<div class="card-empty">No data in this range yet.</div>`;
  return `<section class="card span-${span}"${id ? ` id="${id}"` : ""}>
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
  const optIn = "From app 1.1.1 (decision 57) basic statistics come from everyone; detailed cards (deals, recipes, alerts, sharing, sync, stock) miss users who turned detailed statistics off. Before 1.1.1 only users who opted in counted.";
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
  const parts = [serverCard(m.server, errors.server), shopsCard()];
  if (analyticsOn) parts.push(...analyticsCards(m, errors, range));
  let host = $("#cards");
  if (!host) { host = document.createElement("div"); host.id = "cards"; host.className = "cards"; $("#dashboard").append(host); }
  host.innerHTML = parts.join("");
  mountShopsButton();
}

// ── Shops: moderation queue (open market P2 S4) ──────────────────────────────
//
// Uses the operator's Google *ID token* of this page's own OAuth client (Sign in with Google, `openid email`, no new
// scopes, no key): the Solik server checks it and the email against SAL_OPERATOR_EMAILS. Only three actions exist on
// the web (decision 67 (з)): approve, reject, block. Publishing, unblocking and deleting stay CLI commands on the laptop.

const OP_KEY = "solik.admin.operator.v1";
const SHOP_TABS = [
  { key: "waiting", label: "Waiting", statuses: ["SUBMITTED"] },
  { key: "active", label: "Active", statuses: ["ACTIVE"] },
  { key: "closed", label: "Rejected and blocked", statuses: ["REJECTED", "BLOCKED"] },
  { key: "drafts", label: "Drafts", statuses: ["DRAFT"] },
  { key: "checks", label: "Price checks", statuses: null },
  { key: "reports", label: "Reports", statuses: null },
];
const EVIDENCE = { visit: "Visited the shop", certificate_seen: "Saw the registration certificate", phone_callback: "Called back the shop’s public phone" };
const REJECT_REASONS = {
  not_found: "Not found in the registry", inactive: "Business not active", not_entitled: "Applicant can’t speak for the business",
  duplicate: "Duplicate application", incomplete: "Application incomplete", not_a_shop: "Not a shop", other: "Other",
};
const KIND_NAMES = { COMPANY: "Company", PARTNERSHIP: "Partnership", COOPERATIVE: "Cooperative", NONPROFIT: "Non-profit", DEALER: "Sole proprietor" };
const REGISTRY = {
  FOUND_ACTIVE: ["ok", "Registry: active"], FOUND_INACTIVE: ["bad", "Registry: not active"], FOUND_UNKNOWN: ["warn", "Registry: unknown status"],
  NOT_FOUND: ["bad", "Not in the registry"], UNAVAILABLE: ["warn", "Registry didn’t answer"], NOT_APPLICABLE: ["", "Checked by hand"],
};
const NAME_MATCH = { EXACT: ["ok", "name matches"], SIMILAR: ["warn", "name similar"], DIFFERENT: ["bad", "name differs"] };
// data.gov.il «מאגר חברות - רשם החברות» (LLD P2 §5.2): the registry's own record of a company number.
const REGISTRY_RESOURCE = "f004176c-b85f-4542-8901-7b3176f9a054";
const DEMO_TIME_KEYS = new Set(["since", "createdAt", "submittedAt", "decidedAt", "at", "nextCheckAt", "hidesAt", "openUntil", "startedAt", "seenAt", "closedAt"]);

let opAuth = readJson(sessionStorage, OP_KEY); // { token, exp, email } | null — Google's ID token, an hour long
if (opAuth && opAuth.exp < Date.now() + 60_000) opAuth = null;
const shops = { tab: "waiting", open: null, list: null, operator: "", details: {}, error: null, loading: false, busy: false, demo: null };
// Price checks (open market P5 S2): read only. `list` is every task the server gave (newest first), `filter` a view of it.
const checks = { list: null, details: {}, open: null, filter: "due", due: 0, overdue: 0, error: null };

function decodeJwt(token) {
  try {
    const b64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(decodeURIComponent(escape(atob(b64))));
  } catch { return {}; }
}

function onIdToken(resp) {
  if (!resp?.credential) return toast("Sign-in for moderation was cancelled.");
  const claims = decodeJwt(resp.credential);
  opAuth = { token: resp.credential, exp: (claims.exp || 0) * 1000, email: claims.email || "" };
  writeJson(sessionStorage, OP_KEY, opAuth);
  shops.error = null;
  refreshShops();
}

function dropOperator(message) {
  opAuth = null;
  writeJson(sessionStorage, OP_KEY, null);
  if (message) toast(message);
}

// Demo: day offsets in demo-data.json become times relative to now (like the server card's ages).
function demoTimes(v) {
  if (Array.isArray(v)) return v.map(demoTimes);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) =>
      [k, DEMO_TIME_KEYS.has(k) && typeof x === "number" ? Math.round(Date.now() - x * 86_400_000) : demoTimes(x)]));
  }
  return v;
}

async function refreshShops() {
  shops.loading = true;
  renderShops();
  try {
    if (prefs.demo) {
      await ensureDemo();
      shops.demo ||= demoTimes(demoData.shops);
      shops.list = shops.demo.list.map((d) => d.shop);
      shops.operator = shops.demo.operator;
      shops.details = Object.fromEntries(shops.demo.list.map((d) => [d.shop.id, d]));
      shops.error = null;
      const c = shops.demo.checks || { list: [], details: {}, due: 0, overdue: 0 };
      Object.assign(checks, { list: c.list, details: c.details, due: c.due, overdue: c.overdue, error: null });
    } else if (opAuth) {
      if (opAuth.exp < Date.now() + 60_000) { dropOperator("Your moderation sign-in expired (Google gives it an hour) — sign in again."); shops.list = null; }
      else {
        const res = await loadShops(cfg.apiBase, opAuth.token);
        shops.list = res.shops;
        shops.operator = res.operator;
        shops.details = {};
        shops.error = null;
        if (shops.open) await openShop(shops.open, false);
        await refreshChecks();
      }
    } else {
      shops.list = null;
      shops.error = null;
      checks.list = null;
    }
    await refreshReports();
  } catch (e) {
    shopsFailed(e);
  }
  shops.loading = false;
  renderShops();
}

function shopsFailed(e) {
  if (e.status === 401) { dropOperator(); shops.error = { message: "This Google account is not an operator on the server (SAL_OPERATOR_EMAILS), or its sign-in expired." }; }
  else if (e.status === 404 && !e.code?.startsWith("no_shop")) shops.error = { message: "The moderation API is off on the server: SAL_OPERATOR_EMAILS is empty, or the server is older than open market P2 S4." };
  else if (e.status === 403 && e.code === "origin") shops.error = { message: `The server doesn’t accept this page’s origin (${location.origin}); add it to SAL_ADMIN_ORIGINS.` };
  else if (e.status === 429) shops.error = { message: "Too many requests — wait a little and refresh." };
  else shops.error = { message: e.message || String(e) };
}

// The checks load on their own: an older server (before P5 S2) only loses this tab, not the queue.
async function refreshChecks() {
  try {
    const res = await loadChecks(cfg.apiBase, opAuth.token);
    Object.assign(checks, { list: res.checks, details: {}, due: res.due, overdue: res.overdue, error: null });
    if (checks.open) await openCheck(checks.open, false);
  } catch (e) {
    checks.list = null;
    if (e.status === 404) checks.error = "The server has no price checks API yet (it is older than open market P5 S2).";
    else if (e.status === 401) { shopsFailed(e); checks.error = shops.error.message; }
    else checks.error = e.message || String(e);
  }
}

async function openCheck(id, render = true) {
  checks.open = id;
  if (!prefs.demo && !checks.details[id]) {
    if (render) renderShops();
    try { checks.details[id] = await loadCheck(cfg.apiBase, opAuth.token, id); } catch (e) { checks.error = e.message || String(e); }
  }
  if (render) renderShops();
}

async function openShop(id, render = true) {
  shops.open = id;
  if (!prefs.demo && !shops.details[id]) {
    if (render) renderShops();
    try { shops.details[id] = await loadShop(cfg.apiBase, opAuth.token, id); } catch (e) { shopsFailed(e); }
  }
  if (render) renderShops();
}

// The three web actions. Demo mode changes only the page's copy and says so.
async function runShopAction(id, action, body) {
  if (shops.busy) return;
  const done = { approve: "Approved", reject: "Rejected", block: "Blocked" }[action];
  if (prefs.demo) {
    const d = shops.details[id];
    const status = { approve: "ACTIVE", reject: "REJECTED", block: "BLOCKED" }[action];
    d.shop.status = status; d.shop.since = Date.now(); d.shop.decidedAt = Date.now();
    if (action === "reject") d.shop.rejectReason = body.reason;
    d.log.push({ at: Date.now(), actor: "operator", actorRef: shops.operator, action, detail: body.evidence || body.reason || null });
    toast(`${done} ${id} — demo only, nothing was sent.`);
    renderShops();
    return;
  }
  shops.busy = true;
  renderShops();
  try {
    const d = await shopAction(cfg.apiBase, opAuth.token, id, action, body);
    shops.details[id] = d;
    shops.list = shops.list.map((s) => (s.id === id ? d.shop : s));
    toast(`${done} ${id}.`);
  } catch (e) {
    if (e.code === "wrong_status") toast(`Not done: ${id} is ${e.detail || "in another status"} now. Refreshing.`);
    else if (e.code === "invalid") toast(`Not done: check “${e.detail}”.`);
    else { shopsFailed(e); toast(shops.error.message); }
    shops.busy = false;
    return refreshShops();
  }
  shops.busy = false;
  renderShops();
}

const shopName = (s) => s.nameHe || s.nameEn || s.legalName || s.id;
const badge = (cls, text, title = "") => `<span class="badge ${cls}"${title ? ` title="${esc(title)}"` : ""}>${esc(text)}</span>`;
const when = (ms) => (ms ? `<span title="${esc(new Date(ms).toLocaleString())}">${ageText(ms)}</span>` : "—");

function registryBadge(r) {
  if (!r) return badge("", "Not checked yet");
  const [cls, text] = REGISTRY[r.outcome] || ["", human(r.outcome.toLowerCase())];
  const m = r.nameMatch && NAME_MATCH[r.nameMatch];
  return badge(cls, text, r.status ? `Registry status: ${r.status}` : "") + (m ? " " + badge(m[0], m[1]) : "");
}

function shopRow(s) {
  const open = shops.open === s.id;
  const flags = [
    s.possibleDuplicate ? badge("bad", "Possible duplicate") : "",
    s.missing.length ? badge("warn", `Missing ${s.missing.length}`, s.missing.join(", ")) : "",
    s.status === "ACTIVE" && !s.ownerConsent ? badge("warn", "Owner consent pending", "Decision 67 (в): not listed until the owner accepts the rules in the system") : "",
    s.rejectReason ? badge("", REJECT_REASONS[s.rejectReason] || s.rejectReason) : "",
    s.legalFilledAt ? badge("warn", "Owner filled legal data", "Decision 72 (в): first fill after a visit, not reviewed again; see the log") : "",
  ].join(" ");
  return `<tr class="shop-row${open ? " open" : ""}">
    <td><button class="row-toggle" data-shop-open="${esc(s.id)}" aria-expanded="${open}">
      <span class="chev" aria-hidden="true">${open ? "▾" : "▸"}</span>
      <span><bdi class="shop-name">${esc(shopName(s))}</bdi><small>${esc(s.id)}${s.origin === "self" ? "" : ` · ${esc(s.origin)}`}</small></span></button></td>
    <td>${esc(KIND_NAMES[s.businessKind] || "—")}</td>
    <td>${esc(s.cities.join(", ") || "—")}${s.branches > 1 ? ` <small class="muted">${s.branches} branches</small>` : ""}</td>
    <td class="num">${when(s.status === "SUBMITTED" ? s.submittedAt : s.since)}</td>
    <td>${registryBadge(s.registry)}</td>
    <td>${flags}</td>
  </tr>${open ? `<tr class="shop-detail-row"><td colspan="6">${shopDetailHtml(s.id)}</td></tr>` : ""}`;
}

function registryLink(number) {
  const filters = encodeURIComponent(JSON.stringify({ "מספר חברה": Number(number) }));
  return `https://data.gov.il/api/3/action/datastore_search?resource_id=${REGISTRY_RESOURCE}&filters=${filters}`;
}

function shopDetailHtml(id) {
  const d = shops.details[id];
  if (!d) return `<p class="card-empty">Loading the application…</p>`;
  const s = d.shop;
  const dealer = s.businessKind === "DEALER";
  const number = dealer
    ? `<span class="muted">Sole proprietor: his ID number, never stored (HMAC only). Check the certificate by hand.</span>`
    : d.businessNumber
      ? `<code>${esc(d.businessNumber)}</code> · <a href="${esc(registryLink(d.businessNumber))}" target="_blank" rel="noopener">registry record</a>`
      : "—";
  const field = (label, value) => `<dt>${label}</dt><dd>${value}</dd>`;
  const pub = d.publication
    ? `${esc(human(d.publication.status.toLowerCase()))}${d.publication.reason ? ` · ${esc(human(d.publication.reason.toLowerCase()))}` : ""}${d.publication.hidesAt ? ` · hides ${esc(new Date(d.publication.hidesAt).toLocaleDateString())}` : ""}`
    : `<span class="muted">no price list yet</span>`;
  const checks = d.checks.slice().reverse().map((c) => `<li>${when(c.at)} · ${esc(c.source)} · ${c.source === "registry" ? registryBadge(c) : esc(human(c.outcome.toLowerCase()))}${c.evidence ? ` · ${esc(EVIDENCE[c.evidence] || c.evidence)}` : ""}
      ${c.registryName ? `<small><bdi>${esc(c.registryName)}</bdi>${c.registryType ? ` · ${esc(c.registryType)}` : ""}${c.registryStatus ? ` · ${esc(c.registryStatus)}` : ""}${c.registryCity ? ` · ${esc(c.registryCity)}` : ""}</small>` : ""}
      ${c.nextCheckAt && c.outcome === "UNAVAILABLE" ? `<small>asked again ${esc(new Date(c.nextCheckAt).toLocaleString())}</small>` : ""}</li>`).join("");
  const branches = d.branches.map((b) => {
    const q = encodeURIComponent(`${b.address}, ${b.city || ""}`);
    return `<li><bdi>${esc(b.name)}</bdi> <small><bdi>${esc(b.address)}</bdi>, ${esc(b.city || b.cityCode || "?")} · <a href="https://www.openstreetmap.org/search?query=${q}" target="_blank" rel="noopener">map</a>${b.lat != null ? " · point set" : ""}</small></li>`;
  }).join("");
  const log = d.log.slice(-12).reverse().map((l) => `<li>${when(l.at)} · <b>${esc(l.action)}</b> · ${esc(l.actor)}${l.actorRef ? ` <small>${esc(l.actorRef)}</small>` : ""}${l.detail ? ` <small>${esc(l.detail)}</small>` : ""}</li>`).join("");
  return `<div class="shop-detail">
    <div>
      <h3>Application</h3>
      <dl class="facts">
        ${field("Legal name", s.legalName ? `<bdi>${esc(s.legalName)}</bdi>` : "—")}
        ${field("Sign", `<bdi>${esc(s.nameHe || "—")}</bdi>${s.nameEn && s.nameEn !== s.nameHe ? ` · ${esc(s.nameEn)}` : ""}`)}
        ${field("Kind", esc(KIND_NAMES[s.businessKind] || "—"))}
        ${field("Number", number)}
        ${field("Contact", [d.contactName, d.contactEmail, d.contactPhone].filter(Boolean).map(esc).join(" · ") || "—")}
        ${field("Rules", s.ownerConsent ? `accepted (${esc(d.termsVersion || "?")})` : "not accepted by the owner in the system")}
        ${field("Publication", pub)}
        ${d.duplicates.length ? field("Same number", d.duplicates.map(esc).join(", ")) : ""}
        ${s.missing.length ? field("Missing", esc(s.missing.join(", "))) : ""}
        ${s.legalFilledAt ? field("Owner filled", `legal data ${when(s.legalFilledAt)}, kept active (decision 72 (в)); check it against the visit`) : ""}
        ${d.note ? field("Note", esc(d.note)) : ""}
      </dl>
      <h3>Branches</h3><ul class="plain">${branches || "<li class='muted'>none</li>"}</ul>
    </div>
    <div>
      <h3>Business checks</h3><ul class="plain">${checks || "<li class='muted'>none yet</li>"}</ul>
      <h3>Log</h3><ul class="plain">${log}</ul>
    </div>
    <div class="shop-actions">${shopActionsHtml(s)}</div>
  </div>`;
}

function shopActionsHtml(s) {
  const dis = shops.busy ? " disabled" : "";
  const id = esc(s.id);
  const note = `<input name="note" maxlength="256" placeholder="Note (only you see it)" aria-label="Note" />`;
  const opts = (map, only) => Object.entries(map).filter(([k]) => !only || only.includes(k)).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
  const forms = [];
  if (s.status === "SUBMITTED" || s.status === "DRAFT") {
    const draft = s.status === "DRAFT";
    forms.push(`<form class="act" data-shop-action="approve" data-shop="${id}">
      <h4>Approve</h4>
      <p class="muted">${draft ? "A draft is activated only after a visit (decision 68): it can send price lists; it is listed only after the owner accepts the rules." : "Always by hand, even when the registry says active (decision 67 (е))."}</p>
      <select name="evidence" aria-label="Evidence" required>${draft ? opts(EVIDENCE, ["visit"]) : `<option value="">What is it based on?</option>${opts(EVIDENCE)}`}</select>
      ${note}<button class="btn btn-primary"${dis}>Approve</button></form>`);
  }
  if (s.status === "SUBMITTED") {
    forms.push(`<form class="act" data-shop-action="reject" data-shop="${id}">
      <h4>Reject</h4><p class="muted">The shop sees the reason in its language; it can fix the application and send it again.</p>
      <select name="reason" aria-label="Reason" required><option value="">Reason</option>${opts(REJECT_REASONS)}</select>
      ${note}<button class="btn btn-ghost"${dis}>Reject</button></form>`);
  }
  if (s.status === "ACTIVE") {
    forms.push(`<form class="act" data-shop-action="block" data-shop="${id}">
      <h4>Block</h4><p class="muted">Stops its price lists and signs every member out; a listed shop is suspended.</p>
      <input name="confirm" required autocomplete="off" spellcheck="false" placeholder="Type ${id} to confirm" aria-label="Type the shop id to confirm" />
      ${note}<button class="btn btn-danger"${dis}>Block</button></form>`);
  }
  forms.push(`<p class="cli muted">Publishing, unblocking and deleting stay on the laptop: <code>server shop-accounts --show=${id}</code>, <code>--unblock=${id}</code>, <code>server shops --publish=${id}</code>.</p>`);
  return forms.join("");
}

function shopsBody() {
  if (!prefs.demo && !opAuth) {
    return `<div class="op-signin">
      <p>Sign in with an operator’s Google account to see the applications. The page sends Google’s ID token to the Solik server, which checks the email against <code>SAL_OPERATOR_EMAILS</code>; no key is stored here.</p>
      <div id="shops-gsi" class="gsi-slot">${cfg.clientId ? "" : esc(NOT_SET_UP)}</div>
      ${shops.error ? `<div class="card-error"><strong>Couldn’t load.</strong> ${esc(shops.error.message)}</div>` : ""}
    </div>`;
  }
  if (shops.error) return `<div class="card-error"><strong>Couldn’t load.</strong> ${esc(shops.error.message)}</div>`;
  if (!shops.list) return `<p class="card-empty">Loading…</p>`;
  const tab = SHOP_TABS.find((t) => t.key === shops.tab) || SHOP_TABS[0];
  const count = (t) => (t.statuses ? shops.list.filter((s) => t.statuses.includes(s.status)).length : t.key === "reports" ? reportsOpenTotal() : checks.list ? checks.due : "–");
  const tabs = `<div class="shop-tabs seg" role="tablist" aria-label="Applications">${SHOP_TABS.map((t) =>
      `<button role="tab" data-shop-tab="${t.key}" aria-selected="${t.key === tab.key}" class="${t.key === tab.key ? "active" : ""}">${t.label} <span class="count">${count(t)}</span></button>`).join("")}</div>`;
  if (!tab.statuses) return tabs + (tab.key === "reports" ? reportsHtml() : checksHtml());
  const rows = shops.list.filter((s) => tab.statuses.includes(s.status));
  return `${tabs}
    <div class="table-wrap"><table class="tbl shops">
      <thead><tr><th>Shop</th><th>Kind</th><th>City</th><th class="num">${tab.key === "waiting" ? "Applied" : "Since"}</th><th>Registry</th><th></th></tr></thead>
      <tbody>${rows.length ? rows.map(shopRow).join("") : `<tr><td colspan="6" class="muted">Nothing here.</td></tr>`}</tbody>
    </table></div>`;
}

// ── Price checks (open market P5 S2): read only ───────────────────────────────

const CHECK_FILTERS = [
  { key: "due", label: "Due", test: (c) => c.kind !== "USER" && (c.status === "OPEN" || c.status === "STARTED") },
  { key: "open", label: "Open", test: (c) => ["OPEN", "STARTED", "SUBMITTED", "REVIEW"].includes(c.status) },
  { key: "all", label: "All", test: () => true },
];
const CHECK_KIND = { INITIAL: "Initial", RECHECK: "Re-check", USER: "Users’" };
const CHECK_CAUSE = {
  FIRST_FEED: "First price list", FAILED_FOLLOWUP: "New list after a failure", RETURN_AFTER_STALE: "Back after a stale list", RETURN_AFTER_DELIST: "Back after taking itself off",
  EXPIRING: "Check ends soon", RANDOM: "Random day", PRICE_JUMP: "Many prices changed", USER_FAIL: "Users found differences",
  USER_ROUND: "Users’ round", OPERATOR: "By hand",
};
const CHECK_STATUS = {
  OPEN: ["", "Open"], STARTED: ["warn", "Started"], SUBMITTED: ["warn", "Submitted"], REVIEW: ["warn", "Review"],
  PASSED: ["ok", "Passed"], FAILED: ["bad", "Failed"], INCONCLUSIVE: ["warn", "Inconclusive"], EXPIRED: ["", "Expired"], CANCELLED: ["", "Cancelled"],
};
const OUTCOME = {
  MATCH: ["ok", "Matches"], PROMO_MATCH: ["ok", "Promotion matches"], MISMATCH: ["bad", "Differs"],
  NOT_FOUND: ["", "Not on the shelf"], NO_TAG: ["warn", "No tag"],
};
const money = (agorot) => (agorot == null ? "—" : `₪${(agorot / 100).toFixed(2)}`);
const per = (weighed) => (weighed ? "/kg" : "");
const checkBadge = (status) => badge(...(CHECK_STATUS[status] || ["", human(status.toLowerCase())]));
const share = (permille) => `${(permille / 10).toFixed(permille % 10 ? 1 : 0)}%`;

function checkResult(c) {
  if (c.checked == null) return c.status === "STARTED" ? `<span class="muted">on the shelf now</span>` : "—";
  return `${c.matched} of ${c.checked} match${c.applied ? ` ${badge("", "written", "Written to the branch’s label")}` : ""}`;
}

function checkRow(c) {
  const open = checks.open === c.id;
  return `<tr class="shop-row${open ? " open" : ""}">
    <td><button class="row-toggle" data-check-open="${esc(c.id)}" aria-expanded="${open}">
      <span class="chev" aria-hidden="true">${open ? "▾" : "▸"}</span>
      <span><bdi class="shop-name">${esc(c.shopName || c.shop)}</bdi><small><bdi>${esc(c.branch || c.store)}</bdi> · ${esc(c.id)}</small></span></button></td>
    <td>${esc(CHECK_KIND[c.kind] || c.kind)}<small class="muted block">${esc(CHECK_CAUSE[c.cause] || human(c.cause.toLowerCase()))}</small></td>
    <td>${checkBadge(c.status)}${c.overdue ? " " + badge("bad", "Overdue", "Open longer than the policy’s days: shop-check-due") : ""}</td>
    <td class="num">${when(c.createdAt)}${c.openUntil && c.status === "OPEN" ? `<small class="muted block">until ${esc(new Date(c.openUntil).toLocaleDateString())}</small>` : ""}</td>
    <td>${checkResult(c)}</td>
  </tr>${open ? `<tr class="shop-detail-row"><td colspan="5">${checkDetailHtml(c.id)}</td></tr>` : ""}`;
}

function checksHtml() {
  if (checks.error && !checks.list) return `<div class="card-error"><strong>Couldn’t load the price checks.</strong> ${esc(checks.error)}</div>`;
  if (!checks.list) return `<p class="card-empty">Loading…</p>`;
  const f = CHECK_FILTERS.find((x) => x.key === checks.filter) || CHECK_FILTERS[0];
  const rows = checks.list.filter(f.test);
  const sub = CHECK_FILTERS.map((x) => `<button data-check-filter="${x.key}" aria-pressed="${x.key === f.key}" class="${x.key === f.key ? "active" : ""}">${x.label} <span class="count">${checks.list.filter(x.test).length}</span></button>`).join("");
  return `<div class="checks-head">
      <div class="seg seg-small" role="group" aria-label="Which checks">${sub}</div>
      <p class="muted">The server creates checks by itself (first price list, a check that ends, a random day). You see them here; you do them at the shop with <code>server price-check</code> on the laptop.${checks.overdue ? ` ${badge("bad", `${checks.overdue} overdue`)}` : ""}</p>
    </div>
    <div class="table-wrap"><table class="tbl shops checks">
      <thead><tr><th>Branch</th><th>Kind</th><th>Status</th><th class="num">Created</th><th>Result</th></tr></thead>
      <tbody>${rows.length ? rows.map(checkRow).join("") : `<tr><td colspan="5" class="muted">${f.key === "due" ? "Nothing to check now." : "Nothing here."}</td></tr>`}</tbody>
    </table></div>`;
}

function checkLine(i) {
  const [cls, text] = i.outcome ? OUTCOME[i.outcome] || ["", human(i.outcome.toLowerCase())] : ["", ""];
  const shelf = i.outcome === "MISMATCH"
    ? `${money(i.seenPrice)}${per(i.weighed)} <small class="muted">${i.direction === "HIGHER" ? "dearer on the shelf" : "cheaper on the shelf"}</small>`
    : i.outcome ? badge(cls, text) : `<span class="muted">not answered</span>`;
  const list = i.expectedPrice == null ? `<span class="muted" title="Shown once answered: you don’t fit the answer to the list">hidden</span>`
    : `${money(i.expectedPrice)}${per(i.weighed)}${i.expectedPromo != null ? `<small class="muted block">promotion ${money(i.expectedPromo)}</small>` : ""}`;
  return `<tr><td class="num">${i.ord}</td><td><bdi>${esc(i.name)}</bdi><small class="muted block"><code>${esc(i.productCode)}</code> · ${esc(i.stratum.toLowerCase())}</small></td>
    <td class="num">${list}</td><td>${shelf}</td></tr>`;
}

function checkCli(c) {
  const id = esc(c.id);
  if (c.status === "OPEN") return `At the shop: <code>server price-check --sheet=${id}</code> picks and freezes the items (print it or keep it on the phone).`;
  if (c.status === "STARTED") return `Answers: <code>server price-check --record=${id} --item=N --match</code> (or <code>--seen=12.90</code>, <code>--not-found</code>, <code>--no-tag</code>), then <code>--close=${id}</code>.`;
  return `On the laptop: <code>server price-check --show=${id}</code>.`;
}

function checkDetailHtml(id) {
  const d = checks.details[id];
  if (!d) return `<p class="card-empty">Loading the check…</p>`;
  const c = d.check;
  const field = (label, value) => `<dt>${label}</dt><dd>${value}</dd>`;
  const answered = d.items.filter((i) => i.outcome).length;
  const items = d.items.length
    ? `<div class="table-wrap"><table class="tbl items">
        <thead><tr><th class="num">№</th><th>Item</th><th class="num">List</th><th>On the tag</th></tr></thead>
        <tbody>${d.items.map(checkLine).join("")}</tbody></table></div>`
    : `<p class="muted">No items yet: the server picks them when the check starts (<code>--sheet</code>), so nobody knows them before.</p>`;
  const written = d.written.map((w) => `<li>${when(w.at)} · ${checkBadge(w.result === "VERIFIED" ? "PASSED" : "FAILED")} ${esc(CHECK_KIND[w.kind] || w.kind)} · ${w.matched} of ${w.checked} <small>${esc(w.tasks)} · ${esc(w.actor)}</small></li>`).join("");
  const notices = d.notices.map((n) => `<li>${when(n.createdAt)} · <code>${esc(n.code)}</code>${n.seenAt ? " · seen" : ` <small>not seen by the shop yet</small>`}</li>`).join("");
  const others = d.branchTasks.map((t) => `<li><button class="linkish" data-check-open="${esc(t.id)}">${esc(t.id)}</button> · ${esc(CHECK_KIND[t.kind] || t.kind)} · ${checkBadge(t.status)} · ${when(t.createdAt)}${t.checked != null ? ` · ${t.matched} of ${t.checked}` : ""}</li>`).join("");
  return `<div class="shop-detail">
    <div>
      <h3>Check</h3>
      <dl class="facts">
        ${field("Branch", `<bdi>${esc(c.branch || c.store)}</bdi> <small class="muted">${esc(c.store)}</small>`)}
        ${field("Why", esc(CHECK_CAUSE[c.cause] || c.cause))}
        ${field("Sample", `${c.sampleSize} items${c.extended ? ` + ${c.extendSize}` : ""} · at least ${c.minChecked} found`)}
        ${field("Passes", `≥ ${share(c.passPermille)} match · fails below ${share(c.failPermille)}`)}
        ${c.openUntil ? field("Open until", esc(new Date(c.openUntil).toLocaleString())) : ""}
        ${c.startedAt ? field("Started", when(c.startedAt)) : ""}
        ${c.submittedAt ? field("On the shelf", esc(new Date(c.submittedAt).toLocaleString())) : ""}
        ${c.checked != null ? field("Counted", `${c.matched} match, ${c.mismatched} differ · ${c.notFound} not found · ${c.noTag} without a tag`) : ""}
        ${c.status === "STARTED" ? field("Answered", `${answered} of ${d.items.length}`) : ""}
        ${c.feedChanged ? field("Note", "A new price list arrived during the check; the verdict is on the list as it was at the start.") : ""}
        ${c.note ? field("Note", esc(c.note)) : ""}
      </dl>
      <h3>Written to the branch</h3><ul class="plain">${written || "<li class='muted'>nothing yet</li>"}</ul>
      <h3>Notices to the shop</h3><ul class="plain">${notices || "<li class='muted'>none for this check</li>"}</ul>
      ${others ? `<h3>Other checks of the branch</h3><ul class="plain">${others}</ul>` : ""}
    </div>
    <div>
      <h3>Items</h3>${items}
    </div>
    <p class="cli muted">${checkCli(c)} Recording stays on the laptop (decision 69): this page only shows.</p>
  </div>`;
}

// --- Reports (P8 S4): read only ---
// Shoppers' reports (open market P8 S4): the operator's queues, read from the Solik server's /v1/admin/reports API with the
// same ID token as the queue. Reads only: every decision (confirm, reject, count or reject a bursting shop's reports) is
// `server reports` on the laptop (decision 73 (з)). Demo mode reads demo-data.json and sends nothing.

const REPORT_QUEUES = [
  { key: "frozen", label: "Frozen", note: "A shop’s reports held back by a burst: they count only once the operator counts them." },
  { key: "gone", label: "Closed or moved", note: "Shoppers say the branch closed or moved." },
  { key: "disputed", label: "Disputed", note: "The shop answered “not agreed”. Its text is shown in the case, to the operator only." },
  { key: "hours", label: "Hours", note: "Branches whose hours shoppers question: shown as estimated until the shop saves its hours." },
  { key: "recheck", label: "Re-check", note: "Price cases waiting for the planner’s re-check budget." },
];
const REPORT_KIND = { price: "Price", missing: "Not on the shelf", promo: "Promotion", hours: "Hours", closed: "Closed that day", gone: "Closed or moved" };
const REPORT_STATE = { OPEN: ["", "Open"], ANSWERED: ["warn", "Answered"], CLOSED: ["", "Closed"] };
const REPORT_OUTCOME = { CONFIRMED: ["bad", "Confirmed"], NOT_CONFIRMED: ["ok", "Not confirmed"], FIXED: ["ok", "Fixed"], EXPIRED: ["", "Expired"] };
const REPORT_RESPONSE = { FIXED: "Says: fixed", DISPUTED: "Says: not agreed", NOTED: "Says: noted" };
const REPORT_DAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const reportsView = { queue: "frozen", data: null, summary: null, open: null, details: {}, error: null };

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const reportHours = (day, opens, closes) => `${REPORT_DAYS[day] || day} ${opens == null || closes == null ? "closed" : `${hhmm(opens)}–${hhmm(closes)}`}`;
const reportCount = (key) => (reportsView.summary ? reportsView.summary.queues[key] ?? 0 : "–");
const reportsOpenTotal = () => (reportsView.summary ? Object.values(reportsView.summary.queues).reduce((a, b) => a + b, 0) : "–");

function reportStateBadge(c) {
  const [cls, text] = REPORT_STATE[c.state] || ["", human(c.state.toLowerCase())];
  if (!c.outcome) return badge(cls, text);
  const [ocls, otext] = REPORT_OUTCOME[c.outcome] || ["", human(c.outcome.toLowerCase())];
  return `${badge(cls, text)} ${badge(ocls, otext)}`;
}

function reportProposed(c) {
  if (c.proposedPrice != null) return money(c.proposedPrice);
  if (c.proposedDay != null) return esc(reportHours(c.proposedDay, c.proposedOpens, c.proposedCloses));
  return `<span class="muted">—</span>`;
}

async function refreshReports() {
  reportsView.error = null;
  try {
    if (prefs.demo) {
      await ensureDemo();
      const r = (shops.demo ||= demoTimes(demoData.shops)).reports;
      reportsView.summary = r.summary;
      reportsView.details = r.cases;
      reportsView.data = r.queues[reportsView.queue] || null;
    } else if (opAuth) {
      reportsView.summary = await operatorApi(cfg.apiBase, opAuth.token, "/v1/admin/reports/summary");
      reportsView.data = await operatorApi(cfg.apiBase, opAuth.token, `/v1/admin/reports?queue=${reportsView.queue}&limit=500`);
    } else {
      reportsView.summary = null;
      reportsView.data = null;
    }
  } catch (e) {
    reportsView.summary = null;
    reportsView.data = null;
    reportsView.error = e.status === 404 ? "The reports API is off on this server (SAL_REPORTS)." : e.message || String(e);
  }
}

async function selectReportQueue(key) {
  reportsView.queue = key;
  reportsView.open = null;
  await refreshReports();
  renderShops();
}

async function openReportCase(id) {
  if (reportsView.open === id) { reportsView.open = null; return renderShops(); }
  reportsView.open = id;
  if (!prefs.demo && !reportsView.details[id]) {
    renderShops();
    try { reportsView.details[id] = await operatorApi(cfg.apiBase, opAuth.token, `/v1/admin/reports/cases/${encodeURIComponent(id)}`); }
    catch (e) { reportsView.error = e.message || String(e); }
  }
  renderShops();
}

function reportCaseRow(c) {
  const open = reportsView.open === c.id;
  return `<tr class="shop-row${open ? " open" : ""}">
    <td><button class="row-toggle" data-report-open="${esc(c.id)}" aria-expanded="${open}">
      <span class="chev" aria-hidden="true">${open ? "▾" : "▸"}</span>
      <span><bdi class="shop-name">${esc(c.shopName)}</bdi><small><bdi>${esc(c.store)}</bdi> · ${esc(c.id)}</small></span></button></td>
    <td>${esc(REPORT_KIND[c.kind] || human(c.kind))}${c.product ? `<small class="muted block"><code>${esc(c.product)}</code></small>` : ""}</td>
    <td>${reportStateBadge(c)}${c.response ? `<small class="muted block">${esc(REPORT_RESPONSE[c.response] || c.response)}</small>` : ""}</td>
    <td class="num">${c.reports} · ${c.reporters}<small class="muted block">reports · senders</small></td>
    <td>${reportProposed(c)}</td>
    <td class="num">${esc(c.lastDay)}</td>
  </tr>${open ? `<tr class="shop-detail-row"><td colspan="6">${reportCaseDetailHtml(c.id)}</td></tr>` : ""}`;
}

function reportCaseDetailHtml(id) {
  const d = reportsView.details[id];
  if (!d) return `<p class="card-empty">Loading the case…</p>`;
  const c = d.case;
  const field = (label, value) => `<dt>${label}</dt><dd>${value}</dd>`;
  const days = d.days.map((x) => `<li>${esc(x.day)} · ${x.reports} reports · ${x.senders} senders</li>`).join("");
  const rows = d.reports.map((r) => {
    const what = [r.price != null ? `price ${money(r.price)}` : "", r.shown != null ? `shelf ${money(r.shown)}` : "", r.hours ? `hours ${esc(r.hours)}` : ""].filter(Boolean).join(" · ");
    return `<tr><td>${when(r.at)}</td><td class="num">${r.sender ?? "—"}</td><td>${esc(REPORT_KIND[r.kind] || r.kind)}${what ? `<small class="muted block">${what}</small>` : ""}</td>
      <td>${r.onSite == null ? "—" : r.onSite ? "yes" : "no"}</td><td>${esc(r.status.toLowerCase())}${r.attested ? ` ${badge("ok", "attested")}` : ""}</td></tr>`;
  }).join("");
  const answer = d.response
    ? `<p>${esc(REPORT_RESPONSE[d.response.kind] || d.response.kind)} · ${when(d.response.at)}</p><blockquote>${esc(d.response.text || "(no text)")}</blockquote><small class="muted">Only the operator reads this text.</small>`
    : `<p class="muted">The shop has not answered.</p>`;
  return `<div class="shop-detail">
    <div>
      <h3>Case</h3>
      <dl class="facts">
        ${field("Branch", `<bdi>${esc(c.shopName)}</bdi> <small class="muted">${esc(c.store)}</small>`)}
        ${field("State", reportStateBadge(c) + (c.decidedBy ? ` <small class="muted">by ${esc(c.decidedBy)}</small>` : ""))}
        ${field("Opened", esc(d.openedDay))}
        ${d.visibleDay ? field("Visible to the shop from", esc(d.visibleDay)) : ""}
        ${d.closedAt ? field("Closed", when(d.closedAt)) : ""}
        ${d.filePrice != null ? field("Price in the file", money(d.filePrice)) : ""}
        ${c.task ? field("Price check", `<code>${esc(c.task)}</code>`) : ""}
      </dl>
      <h3>Days</h3><ul class="plain">${days || "<li class='muted'>none</li>"}</ul>
      <h3>The shop’s answer</h3>${answer}
    </div>
    <div>
      <h3>Reports</h3>
      ${rows ? `<div class="table-wrap"><table class="tbl items"><thead><tr><th>Time</th><th class="num">Sender</th><th>Report</th><th>On site</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="muted">No reports.</p>`}
    </div>
    <p class="cli muted">Decide on the laptop: <code>server reports --case=${esc(c.id)} --confirm</code> or <code>--reject</code>. This page only shows.</p>
  </div>`;
}

function reportsHtml() {
  const q = REPORT_QUEUES.find((x) => x.key === reportsView.queue) || REPORT_QUEUES[0];
  const seg = `<div class="seg seg-small" role="group" aria-label="Which queue">${REPORT_QUEUES.map((x) =>
    `<button data-report-queue="${x.key}" aria-pressed="${x.key === q.key}" class="${x.key === q.key ? "active" : ""}">${x.label} <span class="count">${reportCount(x.key)}</span></button>`).join("")}</div>`;
  const head = `<div class="checks-head">${seg}
    <p class="muted">${esc(q.note)} Read only: decide on the laptop with <code>server reports --case=ID --confirm | --reject</code>, or <code>server reports --shop=CHAIN --unfreeze | --reject-frozen</code>. Nothing here changes a price, the hours or a shop.</p></div>`;
  if (reportsView.error) return `${head}<div class="card-error"><strong>Couldn’t load the reports.</strong> ${esc(reportsView.error)}</div>`;
  if (!reportsView.data) return `${head}<p class="card-empty">Loading…</p>`;
  const d = reportsView.data;
  if (q.key === "frozen") {
    const rows = d.frozen.map((f) => `<tr><td><bdi class="shop-name">${esc(f.shopName)}</bdi><small><code>${esc(f.shop)}</code></small></td><td class="num">${fmt(f.reports)}</td><td class="num">${when(f.since)}</td></tr>`).join("");
    return `${head}<div class="table-wrap"><table class="tbl shops"><thead><tr><th>Shop</th><th class="num">Reports</th><th class="num">Since</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="3" class="muted">Nothing here.</td></tr>`}</tbody></table></div>`;
  }
  if (q.key === "hours") {
    const rows = d.hours.map((h) => `<tr><td><bdi class="shop-name">${esc(h.shopName)}</bdi><small><code>${esc(h.store)}</code></small></td><td>${esc(h.wasSource || "osm")}</td><td class="num">${h.openCases}</td></tr>`).join("");
    return `${head}<div class="table-wrap"><table class="tbl shops"><thead><tr><th>Branch</th><th>Hours came from</th><th class="num">Open cases</th></tr></thead>
      <tbody>${rows || `<tr><td colspan="3" class="muted">Nothing here.</td></tr>`}</tbody></table></div>`;
  }
  const rows = d.cases.map(reportCaseRow).join("");
  return `${head}<div class="table-wrap"><table class="tbl shops reports"><thead><tr><th>Case</th><th>Kind</th><th>State</th><th class="num">Reports</th><th>Proposed</th><th class="num">Last day</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="6" class="muted">Nothing here.</td></tr>`}</tbody></table></div>`;
}

// --- end Reports (P8 S4) ---

function shopsCard() {
  const who = prefs.demo ? "" : opAuth ? ` Signed in to the server as <b>${esc(shops.operator || opAuth.email)}</b> · <button class="linkish" data-shop-signout>sign out</button>` : "";
  const sub = `Applications from shops (open market) and the checks of their prices. Approve, reject or block here; everything else, price checks included, stays a command on the laptop.${who}`;
  return card("Shops", shopsBody(), { span: 12, sub, data: prefs.demo, id: "shops-card" });
}

function renderShops() {
  const el = $("#shops-card");
  if (!el) return;
  el.outerHTML = shopsCard();
  mountShopsButton();
}

// Google renders its own button into the slot (Sign in with Google, ID token flow).
function mountShopsButton() {
  const slot = $("#shops-gsi");
  if (!slot || !cfg.clientId || slot.childElementCount) return;
  if (!window.google?.accounts?.id) { setTimeout(mountShopsButton, 300); return; }
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  google.accounts.id.renderButton(slot, { type: "standard", theme: dark ? "filled_black" : "outline", size: "large", text: "signin_with", shape: "pill" });
}

function initOperatorAuth() {
  if (!cfg.clientId) return;
  const ready = () => google.accounts.id.initialize({ client_id: cfg.clientId, callback: onIdToken, auto_select: false, cancel_on_tap_outside: true });
  if (window.google?.accounts?.id) ready();
  else { const t = setInterval(() => { if (window.google?.accounts?.id) { clearInterval(t); ready(); mountShopsButton(); } }, 100); }
}

function wireShops() {
  $("#dashboard").addEventListener("click", (e) => {
    const tab = e.target.closest("[data-shop-tab]");
    if (tab) { shops.tab = tab.dataset.shopTab; shops.open = null; return renderShops(); }
    const filter = e.target.closest("[data-check-filter]");
    if (filter) { checks.filter = filter.dataset.checkFilter; checks.open = null; return renderShops(); }
    const reportQueue = e.target.closest("[data-report-queue]");
    if (reportQueue) return selectReportQueue(reportQueue.dataset.reportQueue);
    const reportCase = e.target.closest("[data-report-open]");
    if (reportCase) return openReportCase(reportCase.dataset.reportOpen);
    const check = e.target.closest("[data-check-open]");
    if (check) { const id = check.dataset.checkOpen; return checks.open === id ? (checks.open = null, renderShops()) : openCheck(id); }
    const row = e.target.closest("[data-shop-open]");
    if (row) { const id = row.dataset.shopOpen; return shops.open === id ? (shops.open = null, renderShops()) : openShop(id); }
    if (e.target.closest("[data-register-dims]")) return registerMissingDims();
    if (e.target.closest("[data-shop-signout]")) {
      if (window.google?.accounts?.id) google.accounts.id.disableAutoSelect();
      dropOperator(); shops.list = null; shops.open = null; checks.list = null; checks.open = null; renderShops();
    }
  });
  $("#dashboard").addEventListener("submit", (e) => {
    const form = e.target.closest("form[data-shop-action]");
    if (!form) return;
    e.preventDefault();
    const f = Object.fromEntries(new FormData(form));
    const id = form.dataset.shop, action = form.dataset.shopAction;
    const note = (f.note || "").trim() || undefined;
    if (action === "approve") runShopAction(id, "approve", { evidence: f.evidence, note });
    else if (action === "reject") runShopAction(id, "reject", { reason: f.reason, note });
    else if (action === "block") {
      if ((f.confirm || "").trim() !== id) return toast(`Type ${id} exactly to block it.`);
      runShopAction(id, "block", { confirm: f.confirm.trim(), note });
    }
  });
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
  wireShops();
}

wire();
syncControls();
initAuth();
checkScopes();
load();
