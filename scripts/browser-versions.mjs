// Writes browsers.json: the latest stable version of each major browser, per platform.
// The page's browser check (js/browser-check.js) compares the viewer's browser to it.
// Run daily by the "Browser Versions" workflow.
//
// Usage: node scripts/browser-versions.mjs [browsers.json]
// A source that fails keeps its previous values. Each version keeps the date it was first
// seen ("since"), so the page can give a few days' grace while a new release rolls out.
// Leaves the file untouched when no version changed.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { compareVersions } from "../js/browser-check.js";

const [outPath = "browsers.json"] = process.argv.slice(2);

const SOURCES = {
    // Google's Version History API, one call per platform.
    chrome: async () => {
        const out = {};
        for (const p of ["win", "mac", "linux", "android", "ios"]) {
            const j = await getJSON(`https://versionhistory.googleapis.com/v1/chrome/platforms/${p}/channels/stable/versions?pageSize=1`);
            const v = j.versions?.[0]?.version;
            if (v) out[p] = v;
        }
        return out;
    },
    // Microsoft's Edge update feed: the highest Stable version per platform.
    edge: async () => {
        const products = await getJSON("https://edgeupdates.microsoft.com/api/products");
        const stable = products.find(p => p.Product === "Stable");
        const map = { Windows: "win", MacOS: "mac", Linux: "linux", Android: "android", iOS: "ios" };
        const out = {};
        for (const r of stable?.Releases || []) {
            const p = map[r.Platform];
            if (p && r.ProductVersion && (!out[p] || compareVersions(r.ProductVersion, out[p]) > 0)) out[p] = r.ProductVersion;
        }
        return out;
    },
    // Mozilla's product-details: one desktop version for all platforms, plus mobile.
    firefox: async () => {
        const desktop = await getJSON("https://product-details.mozilla.org/1.0/firefox_versions.json");
        const mobile = await getJSON("https://product-details.mozilla.org/1.0/mobile_versions.json").catch(() => ({}));
        const out = {};
        if (desktop.LATEST_FIREFOX_VERSION) for (const p of ["win", "mac", "linux"]) out[p] = desktop.LATEST_FIREFOX_VERSION;
        if (mobile.version) out.android = mobile.version;
        if (mobile.ios_version) out.ios = mobile.ios_version;
        return out;
    },
    // Safari has no official feed; endoflife.date lists the latest release of each major
    // version. Safari only updates with macOS / iOS, so the page compares within a major
    // version and treats an older major as "needs a system update".
    safari: async () => {
        // v1 API: { result: { releases: [{ name: "26", latest: { name: "26.2" } }] } }.
        // The old /api/safari.json ([{ cycle, latest }]) now returns 404; kept as a fallback.
        const out = {};
        try {
            const j = await getJSON("https://endoflife.date/api/v1/products/safari");
            for (const r of j.result?.releases || []) if (r.name && r.latest?.name) out[String(r.name)] = String(r.latest.name);
        } catch (err) {
            console.log(`safari: v1 API failed (${err.message}), trying the old API`);
            const cycles = await getJSON("https://endoflife.date/api/safari.json");
            for (const c of cycles) if (c.cycle && c.latest) out[String(c.cycle)] = String(c.latest);
        }
        return out;
    },
};

async function getJSON(url) {
    const res = await fetch(url, { headers: { "User-Agent": "status-dashboard-browser-versions" }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
    return res.json();
}

function safeParse(text) { try { return JSON.parse(text); } catch { return null; } }

const previous = existsSync(outPath) ? safeParse(readFileSync(outPath, "utf8")) : null;
const today = new Date().toISOString().slice(0, 10);
const next = { updated: new Date().toISOString() };
let changed = !previous;

for (const [browser, fetchIt] of Object.entries(SOURCES)) {
    const before = previous?.[browser] || {};
    let fresh = null;
    try {
        fresh = await fetchIt();
        if (!Object.keys(fresh).length) throw new Error("no versions found");
        console.log(`${browser}: ${JSON.stringify(fresh)}`);
    } catch (err) {
        console.log(`::warning::${browser}: ${err.message} (keeping previous values)`);
    }
    next[browser] = {};
    for (const [key, version] of Object.entries(fresh || {})) {
        const old = before[key];
        next[browser][key] = old?.version === version ? old : { version, since: today };
        if (old?.version !== version) changed = true;
    }
    // Keep anything this run couldn't fetch.
    for (const [key, old] of Object.entries(before)) if (!(key in next[browser])) next[browser][key] = old;
}

if (changed) {
    writeFileSync(outPath, JSON.stringify(next, null, 2) + "\n");
    console.log(`Wrote ${outPath}`);
} else {
    console.log("No version changes.");
}
