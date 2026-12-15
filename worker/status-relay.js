// Cloudflare Worker for the vendor status dashboard. It does three things:
//
// 1. GET /        Relays the AWS Health Dashboard's open-events feed with CORS headers,
//                 since AWS doesn't let browsers read it directly. (Same as before.)
// 2. Every 5 min  Checks every vendor in vendors.json and saves the result to KV.
//    GET /status  Returns that saved snapshot. The page uses it for any vendor it can't read live.
// 3. Alerts       When a vendor gets worse (to Incident level or above) or recovers, posts to Slack
//                 if the SLACK_WEBHOOK_URL secret is set.
//
// It only fetches the feeds named in vendors.json (bundled in at deploy time), so it can't be
// used as an open proxy. Setup and deploy steps: see worker/README.md.

import vendorList from "../vendors.json" with { type: "json" };
import { readAll, readFeed, evaluate, openIncidents, decodeText } from "../js/feeds.js";

const VENDORS = vendorList.filter(v => v && v.key && v.name && v.url && v.type);
const AWS_VENDOR = VENDORS.find(v => v.type === "aws");
const SNAPSHOT_KEY = "snapshot";
const UA = { "User-Agent": "vendor-status-dashboard (Cloudflare Worker)" };

const CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Max-Age": "86400",
};

function json(body, status, extra = {}) {
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra },
    });
}

// ---------- 1. AWS relay ----------

async function relayAws() {
    if (!AWS_VENDOR) return json({ error: "no aws vendor in vendors.json" }, 404);
    let upstream;
    try {
        upstream = await fetch(AWS_VENDOR.api, { headers: { ...UA, Accept: "application/json" } });
    } catch (err) {
        return json({ error: "upstream fetch failed" }, 502);
    }
    if (!upstream.ok) return json({ error: `upstream HTTP ${upstream.status}` }, 502);
    let events;
    try {
        events = JSON.parse(decodeText(await upstream.arrayBuffer()));
    } catch (err) {
        return json({ error: "upstream returned invalid JSON" }, 502);
    }
    if (!Array.isArray(events)) return json({ error: "unexpected feed format" }, 502);
    return json(events, 200, { "Cache-Control": "public, max-age=60" });
}

// ---------- 2. scheduled check + snapshot ----------

async function checkAll(env) {
    const snapshot = await readAll(VENDORS, { headers: UA });

    // Keep the last good data for a vendor whose check failed this time, marked with its error.
    const previous = await env.STATE.get(SNAPSHOT_KEY, "json");
    for (const v of VENDORS) {
        const now = snapshot.vendors[v.key];
        const before = previous && previous.vendors && previous.vendors[v.key];
        if (now.error && before && !before.error) snapshot.vendors[v.key] = { ...before, lastError: now.error };
    }

    const results = VENDORS.map(v => evaluate(v, snapshot.vendors[v.key], "relay"));
    snapshot.ranks = Object.fromEntries(results.map(r => [r.key, r.rank]));

    // One KV write per run keeps us inside the free plan's 1,000 writes a day.
    await env.STATE.put(SNAPSHOT_KEY, JSON.stringify(snapshot));

    if (env.SLACK_WEBHOOK_URL && previous && previous.ranks) {
        await sendAlerts(env, results, previous.ranks);
    }
    return snapshot;
}

// ---------- 3. Slack alerts ----------

// Same rule as the page's desktop alerts: a vendor reaches Incident level (rank 2+) or gets worse
// from there, or drops back below it. Fetch errors are ignored.
function changes(results, before) {
    return results.flatMap(r => {
        const was = before[r.key];
        if (was === undefined || was < 0 || r.rank < 0 || was === r.rank) return [];
        if (r.rank >= 2 && r.rank > was) return [{ r, kind: "worse" }];
        if (was >= 2 && r.rank < 2) return [{ r, kind: "recovered" }];
        return [];
    });
}

function slackLine({ r, kind }) {
    const name = `<${r.url}|${r.name}>`;
    if (kind === "recovered") return `:large_green_circle: *${name} recovered*, now ${r.status}`;
    const icon = r.rank >= 4 ? ":red_circle:" : ":large_orange_circle:";
    const top = openIncidents(r)[0];
    const detail = top ? `: ${top.title}` : r.affected.length ? `: ${r.affected.slice(0, 3).join(", ")}` : "";
    return `${icon} *${name}: ${r.status}*${detail}`;
}

async function sendAlerts(env, results, before) {
    const list = changes(results, before);
    if (!list.length) return;
    const text = list.map(slackLine).join("\n") +
        (env.DASHBOARD_URL ? `\n<${env.DASHBOARD_URL}|Open the dashboard>` : "");
    const res = await fetch(env.SLACK_WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
    });
    if (!res.ok) console.error(`Slack webhook returned HTTP ${res.status}`);
}

// ---------- entry points ----------

export default {
    async fetch(request, env, ctx) {
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
        if (request.method !== "GET") return json({ error: "method not allowed" }, 405);

        const path = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
        if (path === "/") return relayAws();
        if (path === "/status") {
            const snapshot = await env.STATE.get(SNAPSHOT_KEY);
            if (!snapshot) return json({ error: "no snapshot yet; the first check runs within 5 minutes" }, 503);
            return json(snapshot, 200, { "Cache-Control": "public, max-age=60" });
        }
        return json({ error: "not found" }, 404);
    },

    async scheduled(event, env, ctx) {
        ctx.waitUntil(checkAll(env));
    },
};

// Exported for tests.
export { changes, slackLine, checkAll };
