// Vendor feed readers and status rules, shared by three places:
//   - the page (js/app.js), which reads vendors live in the browser,
//   - the Cloudflare Worker (worker/status-relay.js), which checks every vendor every 5 minutes,
//   - the backup script (scripts/snapshot.mjs), run hourly by the "Sync Vendor Status" workflow.
// To support a new kind of status page, add one reader to READERS and one evaluator to EVALUATORS.
//
// readFeed(vendor) fetches a vendor's feed and returns a small, normalized object.
// evaluate(vendor, data, source) turns that object into what a tile shows.

export const HISTORY_DAYS = 7;
export const UPCOMING_DAYS = 7;
export const FETCH_TIMEOUT_MS = 8000;

const DAY_MS = 24 * 60 * 60 * 1000;

// Severity ranks: -1 fetch error, 0 operational, 1 maintenance/notice, 2 minor, 3 partial, 4 major
const COMPONENT_STATUS = {
    under_maintenance:    { rank: 1, label: "Under Maintenance" },
    degraded_performance: { rank: 2, label: "Degraded Performance" },
    partial_outage:       { rank: 3, label: "Partial Outage" },
    major_outage:         { rank: 4, label: "Major Outage" }
};
const INDICATOR_RANK = { none: 0, maintenance: 1, minor: 2, major: 3, critical: 4 };
const SLACK_TYPE = {
    notice:   { rank: 1, label: "Notice" },
    incident: { rank: 2, label: "Incident" },
    outage:   { rank: 4, label: "Outage" }
};
const GCP_IMPACT = {
    SERVICE_INFORMATION: { rank: 0, label: "Operational" },   // advisories only; shown in history
    SERVICE_DISRUPTION:  { rank: 3, label: "Service Disruption" },
    SERVICE_OUTAGE:      { rank: 4, label: "Service Outage" }
};
// AWS Health Dashboard event status codes (currentevents lists open events only)
const AWS_STATUS = {
    1: { rank: 1, label: "Informational" },
    2: { rank: 2, label: "Degraded" },
    3: { rank: 3, label: "Service Disruption" }
};

export const RESOLVED_STATUSES = ["resolved", "postmortem", "completed"];

// ---------- helpers ----------

export function trimUrl(url) {
    return String(url || "").replace(/\/+$/, "");
}

function ageMs(iso) {
    const t = new Date(iso).getTime();
    return isNaN(t) ? Infinity : Date.now() - t;
}

export function withinHistory(iso) {
    return ageMs(iso) <= HISTORY_DAYS * DAY_MS;
}

function withinUpcoming(iso) {
    const t = new Date(iso).getTime();
    return !isNaN(t) && t - Date.now() <= UPCOMING_DAYS * DAY_MS;
}

async function fetchBytes(url, headers = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
        const res = await fetch(url, { signal: ctrl.signal, cache: "no-store", headers });
        if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
        return await res.arrayBuffer();
    } finally {
        clearTimeout(timer);
    }
}

// Decode bytes that may be UTF-16 (LE or BE, with a BOM) or UTF-8. AWS serves UTF-16.
// Done by hand because Cloudflare Workers' TextDecoder only handles UTF-8.
export function decodeText(buf) {
    const b = new Uint8Array(buf);
    const le = b[0] === 0xff && b[1] === 0xfe;
    const be = b[0] === 0xfe && b[1] === 0xff;
    if (!le && !be) return new TextDecoder("utf-8").decode(b).replace(/^﻿/, "");
    let out = "";
    const CHUNK = 8192;
    for (let i = 2; i + 1 < b.length; i += CHUNK * 2) {
        const codes = [];
        for (let j = i; j + 1 < b.length && j < i + CHUNK * 2; j += 2) {
            codes.push(le ? b[j] | (b[j + 1] << 8) : (b[j] << 8) | b[j + 1]);
        }
        out += String.fromCharCode(...codes);
    }
    return out;
}

async function fetchJSON(url, headers) {
    return JSON.parse(decodeText(await fetchBytes(url, headers)));
}

// ---------- readers: fetch a feed and keep only what the dashboard uses ----------

const READERS = {
    async statuspage(v, opts) {
        const base = trimUrl(v.url);
        const [summary, recent] = await Promise.all([
            fetchJSON(`${base}/api/v2/summary.json`, opts.headers),
            fetchJSON(`${base}/api/v2/incidents.json`, opts.headers).catch(() => null)
        ]);
        if (!summary || !summary.status || !summary.status.indicator) throw new Error("no status in summary.json");
        const byId = new Map();
        [...(summary.incidents || []), ...((recent && recent.incidents) || [])].forEach(i => {
            if (!i || !i.id || byId.has(i.id)) return;
            const time = i.started_at || i.created_at;
            if (!RESOLVED_STATUSES.includes(i.status) || withinHistory(time)) {
                byId.set(i.id, { id: i.id, name: i.name, status: i.status, time });
            }
        });
        return {
            indicator: summary.status.indicator,
            description: summary.status.description,
            components: (summary.components || [])
                .filter(c => c.status !== "operational")
                .map(c => ({ name: c.name, status: c.status, group: !!c.group })),
            incidents: [...byId.values()],
            // summary.json lists maintenance that is scheduled or in progress
            maintenances: (summary.scheduled_maintenances || [])
                .filter(m => m.status === "in_progress" || (m.status === "scheduled" && withinUpcoming(m.scheduled_for)))
                .map(m => ({ id: m.id, name: m.name, status: m.status, start: m.scheduled_for, end: m.scheduled_until }))
        };
    },

    async slack(v, opts) {
        const data = await fetchJSON(v.api, opts.headers);
        if (!data || !data.status) throw new Error("no status in Slack feed");
        return {
            status: data.status,
            incidents: (data.active_incidents || []).map(i => ({
                id: i.id, title: i.title, type: i.type, status: i.status, url: i.url,
                time: i.date_created, services: i.services || []
            }))
        };
    },

    async gcp(v, opts) {
        const list = await fetchJSON(v.api, opts.headers);
        if (!Array.isArray(list)) throw new Error("Google feed is not a list");
        return {
            incidents: list
                .filter(i => !i.end || withinHistory(i.begin))
                .map(i => ({
                    id: i.id, title: i.external_desc, begin: i.begin, end: i.end || null,
                    impact: i.status_impact, uri: i.uri,
                    products: (i.affected_products || []).map(p => typeof p === "string" ? p : p.title)
                }))
        };
    },

    // Browsers can't read AWS's feed directly, so the page passes useProxy to go through the Worker.
    async aws(v, opts) {
        const url = opts.useProxy ? v.proxy : v.api;
        if (!url) throw new Error("no proxy set for AWS");
        const sep = url.includes("?") ? "&" : "?";
        const list = await fetchJSON(opts.useProxy ? `${url}${sep}t=${Date.now()}` : url, opts.headers);
        if (!Array.isArray(list)) throw new Error("AWS feed is not a list");
        return {
            events: list.map(e => ({
                service: e.service, service_name: e.service_name, region_name: e.region_name,
                status: Number(e.status), summary: e.summary, date: e.date
            }))
        };
    }
};

export const KNOWN_TYPES = Object.keys(READERS);

// opts: { headers, useProxy }. Returns normalized data with an "updated" time, or throws.
export async function readFeed(v, opts = {}) {
    const reader = READERS[v.type];
    if (!reader) throw new Error(`unknown vendor type "${v.type}"`);
    const data = await reader(v, opts);
    data.updated = new Date().toISOString();
    return data;
}

// ---------- evaluators: normalized data -> tile ----------

function baseResult(v, data, source) {
    return { key: v.key, name: v.name, url: trimUrl(v.url), status: "Unknown", color: "slate", rank: -1,
             affected: [], incidents: [], maintenance: [], updated: (data && data.updated) || null, source };
}

function setSeverity(result, rank, label) {
    Object.assign(result, {
        rank,
        status: label,
        color: rank < 0 ? "slate" : rank === 0 ? "emerald" : rank === 1 ? "blue" : rank >= 4 ? "rose" : "amber"
    });
}

function worstOf(items, lookup) {
    return items.reduce((w, item) => {
        const s = lookup(item);
        return s && (!w || s.rank > w.rank) ? s : w;
    }, null);
}

const EVALUATORS = {
    statuspage(v, data, result) {
        const useComponents = v.components !== false;
        const nonOperational = useComponents ? data.components.filter(c => COMPONENT_STATUS[c.status]) : [];
        const worst = worstOf(nonOperational, c => COMPONENT_STATUS[c.status]);
        const ind = data.indicator;
        if (ind === "none" && !worst) {
            setSeverity(result, 0, "Operational");
        } else {
            // Prefer the specific component state (e.g. "Partial Outage");
            // fall back to the page summary when the affected component is hidden.
            const rank = Math.max(worst ? worst.rank : 0, INDICATOR_RANK[ind] || 0);
            setSeverity(result, rank, worst ? worst.label : (data.description || "Issue Detected"));
        }
        result.affected = nonOperational.filter(c => !c.group).map(c => c.name);
        result.incidents = data.incidents.map(i => ({
            title: i.name, time: i.time, status: i.status, vendor: v.name,
            url: `${result.url}/incidents/${encodeURIComponent(i.id)}`
        }));
        (data.maintenances || []).forEach(m => {
            const item = { title: m.name, time: m.start, end: m.end, status: m.status, vendor: v.name,
                           url: `${result.url}/incidents/${encodeURIComponent(m.id)}` };
            if (m.status === "in_progress") result.incidents.push(item);
            else result.maintenance.push(item);
        });
    },

    slack(v, data, result) {
        const active = data.incidents.filter(i => i.status === "active");
        if (data.status === "ok" || active.length === 0) {
            setSeverity(result, 0, "Operational");
        } else {
            const worst = worstOf(active, i => SLACK_TYPE[i.type] || SLACK_TYPE.incident);
            setSeverity(result, worst.rank, worst.label);
            result.affected = [...new Set(active.flatMap(i => i.services))];
        }
        result.incidents = data.incidents.map(i => ({
            title: i.title, time: i.time,
            status: i.status === "active" ? (i.type === "notice" ? "advisory" : "active") : i.status,
            vendor: v.name, url: i.url || result.url
        }));
    },

    gcp(v, data, result) {
        const open = data.incidents.filter(i => !i.end);
        const worst = worstOf(open, i => GCP_IMPACT[i.impact] || GCP_IMPACT.SERVICE_DISRUPTION);
        setSeverity(result, worst ? worst.rank : 0, worst ? worst.label : "Operational");
        result.affected = [...new Set(open
            .filter(i => (GCP_IMPACT[i.impact] || {}).rank !== 0)
            .flatMap(i => i.products))];
        result.incidents = data.incidents.map(i => ({
            title: i.title, time: i.begin,
            status: i.end ? "resolved" : (i.impact === "SERVICE_INFORMATION" ? "advisory" : "active"),
            vendor: v.name,
            url: i.uri ? `${result.url}/${String(i.uri).replace(/^\//, "")}` : result.url
        }));
    },

    aws(v, data, result) {
        let list = data.events;
        // Optional "regions" in vendors.json: only count events in those regions (global events always count).
        if (Array.isArray(v.regions) && v.regions.length) {
            list = list.filter(e => { const r = awsRegion(e); return !r || v.regions.includes(r); });
        }
        const worst = worstOf(list, e => AWS_STATUS[e.status]);
        setSeverity(result, worst ? worst.rank : 0, worst ? worst.label : "Operational");
        const label = e => {
            const name = e.service_name && !/^multiple services$/i.test(e.service_name) ? e.service_name : "Multiple services";
            return e.region_name ? `${name} (${e.region_name})` : name;
        };
        result.affected = [...new Set(list.filter(e => e.status >= 2).map(label))];
        result.incidents = list.map(e => ({
            title: `${label(e)}: ${e.summary || "Service event"}`,
            time: new Date(Number(e.date) * 1000).toISOString(),
            status: e.status >= 2 ? "active" : "advisory",
            vendor: v.name, url: result.url
        }));
    }
};

// Region code of an AWS event, from its service id (e.g. "ec2-us-east-1"); null for global services.
function awsRegion(e) {
    const m = String(e.service || "").match(/-([a-z]{2}(?:-gov)?-[a-z]+-\d+)$/);
    return m ? m[1] : null;
}

// source: "live", "relay" (the Worker's 5-minute snapshot) or "backup" (data.json).
export function evaluate(v, data, source) {
    const result = baseResult(v, data, source);
    const evaluator = EVALUATORS[v.type];
    if (!evaluator || !data || data.error) { setSeverity(result, -1, "Fetch Error"); return result; }
    try {
        evaluator(v, data, result);
    } catch (err) {
        // Data in an older or unexpected shape
        setSeverity(result, -1, "Fetch Error");
    }
    return result;
}

// Newest open incident first; resolved ones are history only.
export function openIncidents(result) {
    return result.incidents
        .filter(i => !RESOLVED_STATUSES.includes(i.status))
        .sort((a, b) => new Date(b.time) - new Date(a.time));
}

// Reads every vendor in parallel. Returns { updated, vendors: { key: data | {error} } }.
export async function readAll(vendors, opts = {}) {
    const entries = await Promise.all(vendors.map(async v => {
        try {
            return [v.key, await readFeed(v, opts)];
        } catch (err) {
            return [v.key, { error: String(err && err.message || err), updated: new Date().toISOString() }];
        }
    }));
    return { updated: new Date().toISOString(), vendors: Object.fromEntries(entries) };
}
