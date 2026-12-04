/*
 * Data sources — GA4 Data API and BigQuery (Crashlytics export), called straight from the
 * browser with the signed-in user's OAuth token. The server card reads the public Solik API
 * with no token at all.
 *
 * Every section loads on its own: one failing query (e.g. a custom dimension not registered
 * yet, or no Crashlytics table yet) turns only that card into an error.
 *
 * MODEL — the shape both the real loader and demo-data.json produce (numbers are counts):
 *   topline       { activeUsers, newUsers, events }
 *   funnel        [{ key, users }]                          (FUNNEL order)
 *   basketSources { <source>: n }                           basket_item_added by `source`
 *   plans         { <kind>: n }                             plan_selected by `type`
 *   deals         { opened: { <chain>: n }, added: { <chain>: n } }
 *   recipes       { recipe_open, recipe_add_to_basket, recipe_save }
 *   priceAlerts   { follows: { <kind>: n }, unfollows: n }
 *   sharing       { events: { share_product, share_basket, share_list, open_shared_list }, modes: { view, edit } }
 *   sync          { providers: { <provider>: n }, deleted: n }
 *   stock         { reports: { <source>: n }, notOnShelf: { <chain>: n } }
 *   versions      { <appVersion>: activeUsers }
 *   languages     { <app_language>: users }      countries { <country>: users }
 *   crashes       { android|ios: { versions:[{version, activeUsers, crashedUsers}],
 *                                  issues:[{id, title, subtitle, type, events, users, lastSeen}] } }
 *   server        { health: { status, version, db },
 *                   regions: [{ id, title, stores, chains, bundleBytes, generatedAt }] }   (loadServer, no GA)
 *
 * Shops (moderation, open market P2 S4) are not part of MODEL: app.js keeps them apart, because they use the
 * operator's Google ID token for the Solik API (loadShops / loadShop / shopAction / loadChecks / loadCheck below), not the GA token.
 *   list   { operator, shops: [{ id, status, since, origin, nameHe, nameEn, legalName, businessKind, cities[],
 *            branches, createdAt, submittedAt, decidedAt, rejectReason, registry: { at, outcome, nameMatch, status } | null,
 *            possibleDuplicate, missing[], ownerConsent, publication }] }
 *   detail { shop (a list row), businessNumber, contactName, contactEmail, contactPhone, termsVersion, note,
 *            branches: [{ code, name, address, cityCode, city, lat, lon }], checks: [{ at, source, outcome, evidence,
 *            registryName, registryType, registryStatus, registryCity, nameMatch, nextCheckAt }],
 *            log: [{ at, actor, actorRef, action, detail }], duplicates[], publication: { status, reason, since, hidesAt } | null }
 */

// An open funnel: users who fired each event in the range. onboarding_completed is the first step.
const FUNNEL = [
  { key: "onboarding_completed", label: "Onboarded" },
  { key: "search", label: "Searched" },
  { key: "basket_item_added", label: "Added to basket" },
  { key: "plan_generated", label: "Plan generated" },
  { key: "plan_selected", label: "Plan chosen" },
  { key: "trip_started", label: "Trip started" },
  { key: "trip_completed", label: "Trip completed" },
];

// Every Solik event from docs/analytics.md: the "Solik events" tile counts only these
// (not Firebase's own session_start, screen_view, first_open …).
const SOLIK_EVENTS = [
  "onboarding_completed", "search", "basket_item_added", "deal_opened", "deal_added_to_basket",
  "share_product", "share_basket", "recipe_open", "recipe_add_to_basket", "recipe_save", "recipe_unsave",
  "plan_generated", "plan_selected", "trip_started", "trip_completed", "item_unavailable_reported",
  "stock_report", "price_follow", "price_unfollow", "share_list", "open_shared_list",
  "sync_sign_in", "sync_sign_out", "account_delete",
];

async function eventCounts(ctx, names) {
  const ev = tally(await runReport(ctx, { dimensions: ["eventName"], metrics: ["eventCount"], eventNames: names }));
  return Object.fromEntries(names.map((n) => [n, ev[n] || 0]));
}

const PLATFORM_VALUE = { android: "Android", ios: "iOS" };

// ── HTTP ──────────────────────────────────────────────────────────────────────

class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function api(token, url, body) {
  const res = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(json.error?.message || `HTTP ${res.status}`, res.status);
  return json;
}

// ── Public Solik API (server card) ───────────────────────────────────────────

// No token and no CORS promise: a browser can read these only if the API sends
// Access-Control-Allow-Origin for this page's origin. The card shows the error and links.
async function loadServer(apiBase) {
  const get = async (path) => {
    const res = await fetch(apiBase + path, { cache: "no-store", headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`${path} answered HTTP ${res.status}`);
    return res.json();
  };
  const [health, regions] = await Promise.all([get("/health"), get("/v1/regions")]);
  return {
    health,
    regions: (regions.regions || []).map((r) => ({
      id: r.id, title: r.title, stores: r.stores, chains: r.chains,
      bundleBytes: r.bundleBytes, generatedAt: r.generatedAt,
    })),
  };
}

// ── Operator API (shops moderation) ──────────────────────────────────────────

// The Solik server's moderation API takes the operator's Google *ID token* (aud = this page's OAuth client) and checks
// the email against SAL_OPERATOR_EMAILS. Errors come back as { error, detail } codes; ApiError keeps the code in
// `.code` and the HTTP status in `.status`.
async function operatorApi(apiBase, idToken, path, body) {
  let res;
  try {
    res = await fetch(apiBase + path, {
      method: body ? "POST" : "GET",
      cache: "no-store",
      headers: { Authorization: `Bearer ${idToken}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError("The server didn’t answer (the laptop may be asleep).", 0);
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new ApiError(json.error || `HTTP ${res.status}`, res.status);
    err.code = json.error || "";
    err.detail = json.detail || "";
    throw err;
  }
  return json;
}

const loadShops = (apiBase, idToken) => operatorApi(apiBase, idToken, "/v1/admin/shops?status=all");
const loadShop = (apiBase, idToken, id) => operatorApi(apiBase, idToken, `/v1/admin/shops/${encodeURIComponent(id)}`);
// action: "approve" { evidence, note } · "reject" { reason, note } · "block" { confirm, note }. Nothing else exists.
const shopAction = (apiBase, idToken, id, action, body) =>
  operatorApi(apiBase, idToken, `/v1/admin/shops/${encodeURIComponent(id)}/${action}`, body);
// Price checks (open market P5 S2): read only — no call here changes a check.
const loadChecks = (apiBase, idToken) => operatorApi(apiBase, idToken, "/v1/admin/checks?status=all&limit=500");
const loadCheck = (apiBase, idToken, id) => operatorApi(apiBase, idToken, `/v1/admin/checks/${encodeURIComponent(id)}`);

// ── GA4 ───────────────────────────────────────────────────────────────────────

const GA_DATA = "https://analyticsdata.googleapis.com/v1beta";
const GA_ADMIN = "https://analyticsadmin.googleapis.com/v1beta";

// Finds the GA4 property linked to the Firebase project.
async function findPropertyId(token, projectNumber) {
  const { accountSummaries = [] } = await api(token, `${GA_ADMIN}/accountSummaries?pageSize=200`);
  const props = accountSummaries.flatMap((a) => a.propertySummaries || []);
  for (const p of props) {
    const { firebaseLinks = [] } = await api(token, `${GA_ADMIN}/${p.property}/firebaseLinks`);
    if (firebaseLinks.some((l) => l.project === `projects/${projectNumber}`)) return p.property.split("/")[1];
  }
  throw new Error("No GA4 property is linked to the Firebase project yet (Firebase → Project settings → Integrations → Google Analytics).");
}

// The custom dimensions the cards read: the app's event parameters and user properties (README "GA4 setup").
const NEEDED_DIMS = [
  { parameterName: "source", scope: "EVENT" }, { parameterName: "type", scope: "EVENT" },
  { parameterName: "chain", scope: "EVENT" }, { parameterName: "kind", scope: "EVENT" },
  { parameterName: "mode", scope: "EVENT" }, { parameterName: "provider", scope: "EVENT" },
  { parameterName: "app_language", scope: "USER" }, { parameterName: "qa", scope: "USER" },
];

/**
 * Registers the custom dimensions GA4 doesn't know yet (Alex 04.12: every card red after sign-in). Needs a token with
 * analytics.edit. Returns the names created. GA4 fills them only for events collected after this, within a day.
 */
async function registerDims(token, propertyId) {
  const known = await loadMetadata(token, propertyId);
  const missing = NEEDED_DIMS.filter((d) => !known.has(`${d.scope === "USER" ? "customUser" : "customEvent"}:${d.parameterName}`));
  const created = [];
  for (const d of missing) {
    await api(token, `https://analyticsadmin.googleapis.com/v1beta/properties/${propertyId}/customDimensions`,
      { parameterName: d.parameterName, displayName: d.parameterName, scope: d.scope });
    created.push(d.parameterName);
  }
  return created;
}

// Custom dimensions the property knows (customEvent:source, customUser:app_language, …).
async function loadMetadata(token, propertyId) {
  const meta = await api(token, `${GA_DATA}/properties/${propertyId}/metadata`);
  return new Set((meta.dimensions || []).map((d) => d.apiName));
}

// Test devices: QA (`qa=true`) and emulator/simulator models. The same models are dropped from Crashlytics.
// No model (Android SDK images often report none), the bare "iPhone"/"iPad" of the iOS simulator, an SDK image
// name, or the CPU name Crashlytics reports for a simulator.
const TEST_MODEL_RE = "^$|^\\(not set\\)$|^iPhone$|^iPad$|^(arm64|x86_64|i386)$|.*(sdk_gphone|Android SDK built for|Emulator|Simulator).*";

function gaFilter(f, known, { eventNames, test = !f.includeQa } = {}) {
  const ex = [];
  if (eventNames) ex.push({ filter: { fieldName: "eventName", inListFilter: { values: eventNames } } });
  if (f.platform !== "all") ex.push({ filter: { fieldName: "platform", stringFilter: { matchType: "EXACT", value: PLATFORM_VALUE[f.platform] } } });
  if (test) {
    ex.push({ notExpression: { filter: { fieldName: "deviceModel", stringFilter: { matchType: "FULL_REGEXP", value: TEST_MODEL_RE, caseSensitive: false } } } });
    if (known.has("customUser:qa")) ex.push({ notExpression: { filter: { fieldName: "customUser:qa", stringFilter: { matchType: "EXACT", value: "true" } } } });
  }
  return ex.length ? { andGroup: { expressions: ex } } : undefined;
}

function requireDims(known, dims) {
  const missing = dims.filter((d) => d.includes(":") && !known.has(d));
  if (missing.length) {
    const names = missing.map((d) => d.split(":")[1]).join(", ");
    throw new Error(`Register GA4 custom dimension${missing.length > 1 ? "s" : ""}: ${names} (Admin → Custom definitions). See README.`);
  }
}

async function runReport(ctx, { dimensions = [], metrics, eventNames, test }) {
  requireDims(ctx.known, dimensions);
  const res = await api(ctx.token, `${GA_DATA}/properties/${ctx.propertyId}:runReport`, {
    dateRanges: [{ startDate: ctx.f.start, endDate: ctx.f.end }],
    dimensions: dimensions.map((name) => ({ name })),
    metrics: metrics.map((name) => ({ name })),
    dimensionFilter: gaFilter(ctx.f, ctx.known, { eventNames, test }),
    limit: 1000,
  });
  return (res.rows || []).map((r) => ({
    d: (r.dimensionValues || []).map((v) => v.value),
    m: r.metricValues.map((v) => Number(v.value)),
  }));
}

// rows → { <dimension i>: sum of metric j }
function tally(rows, di = 0, mj = 0) {
  const out = {};
  for (const r of rows) {
    const k = r.d[di] || "(not set)";
    out[k] = (out[k] || 0) + r.m[mj];
  }
  return out;
}

const GA_SECTIONS = {
  async topline(ctx) {
    const [[users], events] = await Promise.all([
      runReport(ctx, { metrics: ["activeUsers", "newUsers"] }),
      runReport(ctx, { dimensions: ["eventName"], metrics: ["eventCount"], eventNames: SOLIK_EVENTS }),
    ]);
    const total = events.reduce((s, r) => s + r.m[0], 0);
    return {
      activeUsers: users ? users.m[0] : 0,
      newUsers: users ? users.m[1] : 0,
      events: total,
    };
  },

  // Users who fired each step's event in the range (an open funnel, not a strict sequence).
  async funnel(ctx) {
    const rows = await runReport(ctx, { dimensions: ["eventName"], metrics: ["totalUsers"], eventNames: FUNNEL.map((s) => s.key) });
    const users = tally(rows);
    return FUNNEL.map((s) => ({ key: s.key, users: users[s.key] || 0 }));
  },

  async basketSources(ctx) {
    return tally(await runReport(ctx, { dimensions: ["customEvent:source"], metrics: ["eventCount"], eventNames: ["basket_item_added"] }));
  },

  async plans(ctx) {
    return tally(await runReport(ctx, { dimensions: ["customEvent:type"], metrics: ["eventCount"], eventNames: ["plan_selected"] }));
  },

  async deals(ctx) {
    const [opened, added] = await Promise.all([
      runReport(ctx, { dimensions: ["customEvent:chain"], metrics: ["eventCount"], eventNames: ["deal_opened"] }),
      runReport(ctx, { dimensions: ["customEvent:chain"], metrics: ["eventCount"], eventNames: ["deal_added_to_basket"] }),
    ]);
    return { opened: tally(opened), added: tally(added) };
  },

  async recipes(ctx) {
    return eventCounts(ctx, ["recipe_open", "recipe_add_to_basket", "recipe_save"]);
  },

  async priceAlerts(ctx) {
    const [follows, unfollows] = await Promise.all([
      runReport(ctx, { dimensions: ["customEvent:kind"], metrics: ["eventCount"], eventNames: ["price_follow"] }),
      eventCounts(ctx, ["price_unfollow"]),
    ]);
    return { follows: tally(follows), unfollows: unfollows.price_unfollow };
  },

  async sharing(ctx) {
    const [events, modes] = await Promise.all([
      eventCounts(ctx, ["share_product", "share_basket", "share_list", "open_shared_list"]),
      runReport(ctx, { dimensions: ["customEvent:mode"], metrics: ["eventCount"], eventNames: ["share_list", "open_shared_list"] }),
    ]);
    return { events, modes: tally(modes) };
  },

  async sync(ctx) {
    const [providers, deleted] = await Promise.all([
      runReport(ctx, { dimensions: ["customEvent:provider"], metrics: ["eventCount"], eventNames: ["sync_sign_in"] }),
      eventCounts(ctx, ["account_delete"]),
    ]);
    return { providers: tally(providers), deleted: deleted.account_delete };
  },

  async stock(ctx) {
    const [reports, notOnShelf] = await Promise.all([
      runReport(ctx, { dimensions: ["customEvent:source"], metrics: ["eventCount"], eventNames: ["stock_report"] }),
      runReport(ctx, { dimensions: ["customEvent:chain"], metrics: ["eventCount"], eventNames: ["item_unavailable_reported"] }),
    ]);
    return { reports: tally(reports), notOnShelf: tally(notOnShelf) };
  },

  // Active users per app version, for the platform(s) the filter selects.
  async versions(ctx) {
    return tally(await runReport(ctx, { dimensions: ["appVersion"], metrics: ["activeUsers"] }));
  },

  async countries(ctx) {
    return tally(await runReport(ctx, { dimensions: ["country"], metrics: ["activeUsers"] }));
  },

  async languages(ctx) {
    return tally(await runReport(ctx, { dimensions: ["customUser:app_language"], metrics: ["activeUsers"] }));
  },
};

// ── BigQuery (Crashlytics) ───────────────────────────────────────────────────

async function bq(ctx, sql, params) {
  const res = await api(ctx.token, `https://bigquery.googleapis.com/bigquery/v2/projects/${ctx.cfg.gcpProject}/queries`, {
    query: sql,
    useLegacySql: false,
    parameterMode: "NAMED",
    queryParameters: Object.entries(params).map(([name, value]) => ({
      name, parameterType: { type: "DATE" }, parameterValue: { value },
    })),
    timeoutMs: 30000,
  });
  if (!res.jobComplete) throw new Error("BigQuery query did not finish in 30 s — press Refresh.");
  const fields = res.schema?.fields?.map((x) => x.name) || [];
  return (res.rows || []).map((r) => Object.fromEntries(r.f.map((c, i) => [fields[i], c.v])));
}

async function crashesFor(ctx, platform, gaUsersByVersion) {
  const table = `\`${ctx.cfg.gcpProject}.${ctx.cfg.crashlyticsDataset}.${ctx.cfg.crashlyticsTables[platform]}\``;
  const where = "DATE(event_timestamp) BETWEEN @start AND @end"
    + (ctx.f.includeQa ? "" : ` AND NOT REGEXP_CONTAINS(LOWER(IFNULL(device.model, '')), r'${TEST_MODEL_RE.toLowerCase()}')`);
  const params = { start: ctx.dates.start, end: ctx.dates.end };
  let versions, issues;
  try {
    [versions, issues] = await Promise.all([
      bq(ctx, `SELECT application.display_version AS version, COUNT(DISTINCT installation_uuid) AS crashed
               FROM ${table} WHERE ${where} AND is_fatal GROUP BY version`, params),
      bq(ctx, `SELECT issue_id, ANY_VALUE(issue_title) AS title, ANY_VALUE(issue_subtitle) AS subtitle,
                      ANY_VALUE(error_type) AS type, COUNT(*) AS events,
                      COUNT(DISTINCT installation_uuid) AS users, MAX(event_timestamp) AS last_seen
               FROM ${table} WHERE ${where} GROUP BY issue_id ORDER BY events DESC LIMIT 10`, params),
    ]);
  } catch (e) {
    // No table = the export is on but nothing has crashed (or been exported) yet.
    if (e.status === 404) return { versions: [], issues: [], note: `No Crashlytics export table yet (${ctx.cfg.crashlyticsTables[platform]}). It appears after the first exported event.` };
    throw e;
  }
  const crashed = Object.fromEntries(versions.map((v) => [v.version, Number(v.crashed)]));
  const all = new Set([...Object.keys(gaUsersByVersion), ...Object.keys(crashed)]);
  return {
    versions: [...all].filter((v) => v !== "(not set)").map((version) => ({
      version, activeUsers: gaUsersByVersion[version] || 0, crashedUsers: crashed[version] || 0,
    })),
    issues: issues.map((i) => ({
      id: i.issue_id, title: i.title, subtitle: i.subtitle, type: i.type,
      events: Number(i.events), users: Number(i.users),
      lastSeen: new Date(Number(i.last_seen) * 1000).toISOString(),
    })),
  };
}

async function loadCrashes(ctx) {
  // Crashlytics has no `qa`: test devices are dropped there by model only, and the GA user base below by
  // the same rule (plus `qa`), unless the toggle includes them.
  const rows = ctx.propertyId
    ? await runReport({ ...ctx, f: { ...ctx.f, platform: "all" } }, { dimensions: ["platform", "appVersion"], metrics: ["activeUsers"] })
    : [];
  const users = { android: {}, ios: {} };
  for (const r of rows) {
    const p = r.d[0] === "Android" ? "android" : r.d[0] === "iOS" ? "ios" : null;
    if (p) users[p][r.d[1]] = r.m[0];
  }
  const platforms = ctx.f.platform === "all" ? ["android", "ios"] : [ctx.f.platform];
  const data = await Promise.all(platforms.map((p) => crashesFor(ctx, p, users[p])));
  return Object.fromEntries(platforms.map((p, i) => [p, data[i]])); // Android first
}

// ── Public entry ─────────────────────────────────────────────────────────────

/**
 * Loads every analytics section. Returns { model, errors, propertyId } where errors[section] is an
 * Error for sections that failed; the rest of the model is filled.
 * `filters` = { start, end, platform: all|android|ios, includeQa } with GA date strings in start/end,
 * and `dates` = the same range as YYYY-MM-DD for BigQuery.
 */
async function loadReal(token, cfg, filters, dates, onProgress) {
  const model = {}, errors = {};
  let propertyId = cfg.ga4PropertyId, known = new Set(), gaError = null;
  try {
    propertyId = propertyId || await findPropertyId(token, cfg.firebaseProjectNumber);
    try {
      known = await loadMetadata(token, propertyId);
    } catch (e) {
      // Alex 04.12: "User does not have sufficient permissions for this property" on every card. The configured id may
      // not be the property this account sees for the Solik Firebase project: look it up among the account's own.
      if (e.status !== 403 || !cfg.ga4PropertyId) throw e;
      let found = null;
      try { found = await findPropertyId(token, cfg.firebaseProjectNumber); } catch { /* none visible */ }
      if (!found || found === propertyId) {
        throw new ApiError(`This Google account (${filters.email || "the one you signed in with"}) has no access to the GA4 property ` +
          `${propertyId} of the Solik Firebase project. Sign in with the account that owns Firebase project "${cfg.gcpProject}", ` +
          `or give this account Viewer access: Google Analytics → Admin → Property access management.`, 403);
      }
      propertyId = found;
      known = await loadMetadata(token, propertyId);
    }
  } catch (e) { gaError = e; propertyId = null; }

  const ctx = { token, cfg, f: filters, dates, propertyId, known };
  const jobs = Object.entries(GA_SECTIONS).map(([name, fn]) => async () => {
    try {
      if (gaError) throw gaError;
      model[name] = await fn(ctx);
    } catch (e) {
      errors[name] = e;
    }
    onProgress?.();
  });
  jobs.push(async () => {
    try { model.crashes = await loadCrashes(ctx); } catch (e) { errors.crashes = e; }
    onProgress?.();
  });

  // GA4 allows ~10 concurrent requests per property; stay well under it.
  const queue = [...jobs];
  await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await queue.shift()(); }));
  return { model, errors, propertyId };
}
