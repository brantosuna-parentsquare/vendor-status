// "Your connection" panel: a speed test that runs in the browser against Cloudflare's
// network, so someone can tell whether a slow vendor is really their own connection.
//
// Uses Cloudflare's open-source engine (@cloudflare/speedtest, MIT), copied into
// vendor/cloudflare-speedtest/ so the page doesn't depend on a CDN. It's only loaded
// when someone clicks "Run speed test". Results stay in this browser: they aren't sent
// to Cloudflare's results log or anywhere else.

const ENGINE_URL = "../vendor/cloudflare-speedtest/speedtest.js";
const LAST_RESULT_KEY = "speedTestLast";

// A lighter sequence than the library's default (which goes up to 250 MB files).
// Each direction stops moving to bigger files once a request takes over a second,
// so a slow connection finishes early and uses little data. A fast one uses up to
// about 190 MB. No packet-loss step: it needs a TURN server.
export const MEASUREMENTS = [
    { type: "latency", numPackets: 1 },                          // warm up the connection
    { type: "download", bytes: 1e5, count: 1, bypassMinDuration: true },
    { type: "latency", numPackets: 20 },
    { type: "download", bytes: 1e5, count: 9 },
    { type: "download", bytes: 1e6, count: 8 },
    { type: "upload", bytes: 1e5, count: 8 },
    { type: "upload", bytes: 1e6, count: 6 },
    { type: "download", bytes: 1e7, count: 6 },
    { type: "upload", bytes: 1e7, count: 4 },
    { type: "download", bytes: 25e6, count: 4 },
];
const MAX_TEST_MS = 60000;   // stop with what we have after a minute

// Rough limits for "is it me?". A connection below the Poor line will make most web
// apps feel slow; one above the Good line is unlikely to be the problem.
export const LIMITS = {
    good: { down: 25, up: 5, latency: 100, jitter: 30 },   // Mbps, Mbps, ms, ms
    poor: { down: 5, up: 1, latency: 250, jitter: 75 },
};

// bps -> Mbps, ms -> ms, rounded for display. Returns null when there's no value yet.
export function formatMbps(bps) {
    if (!Number.isFinite(bps) || bps < 0) return null;
    const mbps = bps / 1e6;
    return mbps >= 100 ? mbps.toFixed(0) : mbps >= 10 ? mbps.toFixed(1) : mbps.toFixed(2);
}
export function formatMs(ms) {
    if (!Number.isFinite(ms) || ms < 0) return null;
    return ms >= 10 ? ms.toFixed(0) : ms.toFixed(1);
}

// Which metrics are poor / not great. Input in bps and ms (as the engine reports).
// Returns { level: "good" | "fair" | "poor" | "unknown", poor: [...], fair: [...] }.
export function verdict({ download, upload, latency, jitter } = {}) {
    const vals = { down: download / 1e6, up: upload / 1e6, latency, jitter };
    const known = Object.entries(vals).filter(([, v]) => Number.isFinite(v));
    if (!Number.isFinite(vals.down) || !Number.isFinite(vals.latency)) return { level: "unknown", poor: [], fair: [] };
    const higherIsBetter = k => k === "down" || k === "up";
    const worse = (k, v, limit) => higherIsBetter(k) ? v < limit : v > limit;
    const poor = known.filter(([k, v]) => worse(k, v, LIMITS.poor[k])).map(([k]) => k);
    const fair = known.filter(([k, v]) => !poor.includes(k) && worse(k, v, LIMITS.good[k])).map(([k]) => k);
    return { level: poor.length ? "poor" : fair.length ? "fair" : "good", poor, fair };
}

const METRIC_LABEL = { down: "download", up: "upload", latency: "latency", jitter: "jitter" };
const listOf = keys => {
    const names = keys.map(k => METRIC_LABEL[k]);
    return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
};

export function verdictText(v) {
    switch (v.level) {
        case "good": return "Your connection looks fine. If a vendor feels slow, the problem is more likely on their side.";
        case "fair": return `Your connection is usable but not great (${listOf(v.fair)}). Heavy pages or video calls may struggle.`;
        case "poor": return `Your connection looks slow (${listOf(v.poor)}). That could be why things feel slow, even when the vendor is fine.`;
        default: return "Couldn't measure enough to tell. Try again, or check another network.";
    }
}

// ---------- page ----------

const VERDICT_STYLE = {
    good:    { icon: "✅", cls: "bg-emerald-500/10 border-emerald-500/40 text-emerald-300" },
    fair:    { icon: "⚠️", cls: "bg-amber-500/10 border-amber-500/40 text-amber-300" },
    poor:    { icon: "🐢", cls: "bg-rose-500/10 border-rose-500/40 text-rose-300" },
    unknown: { icon: "❔", cls: "bg-slate-500/10 border-slate-500/40 text-slate-300" },
};
const METRICS = [
    { key: "download", label: "Download", unit: "Mbps", fmt: formatMbps },
    { key: "upload",   label: "Upload",   unit: "Mbps", fmt: formatMbps },
    { key: "latency",  label: "Latency",  unit: "ms",   fmt: formatMs },
    { key: "jitter",   label: "Jitter",   unit: "ms",   fmt: formatMs },
];

function readResults(results) {
    // Each getter throws or returns undefined until its measurement has data. When every
    // request failed the engine reports 0, which isn't a real measurement either.
    const get = fn => { try { const v = fn(); return v > 0 ? v : undefined; } catch { return undefined; } };
    return {
        download: get(() => results.getDownloadBandwidth()),
        upload:   get(() => results.getUploadBandwidth()),
        latency:  get(() => results.getUnloadedLatency()),
        jitter:   get(() => results.getUnloadedJitter()),
    };
}

function timeAgo(ms) {
    const min = Math.round((Date.now() - ms) / 60000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    if (h < 24) return `${h} hr ago`;
    return new Date(ms).toLocaleDateString();
}

export function initSpeedTest(root) {
    const $ = sel => root.querySelector(sel);
    const button = $("[data-st-run]");
    const status = $("[data-st-status]");
    const verdictBox = $("[data-st-verdict]");
    let engine = null;

    function renderValues(vals, running) {
        for (const m of METRICS) {
            const el = $(`[data-st-value="${m.key}"]`);
            const text = m.fmt(vals[m.key]);
            el.textContent = text ?? (running ? "…" : "—");
            el.classList.toggle("text-slate-500", text == null);
            el.classList.toggle("text-white", text != null);
        }
    }

    function renderVerdict(vals) {
        const v = verdict(vals);
        showMessage(v.level, verdictText(v));
    }

    function setRunning(running) {
        button.textContent = running ? "Stop" : "Run speed test";
        button.setAttribute("aria-pressed", String(running));
        root.setAttribute("aria-busy", String(running));
    }

    function finish(vals, stopped) {
        renderValues(vals, false);
        renderVerdict(vals);
        const at = Date.now();
        status.textContent = stopped ? "Stopped early · partial results" : `Tested ${timeAgo(at)}`;
        try { localStorage.setItem(LAST_RESULT_KEY, JSON.stringify({ at, ...vals })); } catch { /* private mode */ }
    }

    function showMessage(level, text) {
        const s = VERDICT_STYLE[level];
        verdictBox.className = `mt-4 flex items-start gap-2 p-3 rounded-xl border text-sm ${s.cls}`;
        verdictBox.innerHTML = `<span aria-hidden="true">${s.icon}</span><span></span>`;
        verdictBox.lastElementChild.textContent = text;
        verdictBox.hidden = false;
    }

    function unreachable() {
        renderValues({}, false);
        status.textContent = "Test failed";
        showMessage("unknown", "Couldn't reach Cloudflare's test servers. You may be offline, or this network blocks speed.cloudflare.com.");
    }

    async function start() {
        button.disabled = true;
        status.textContent = "Loading…";
        verdictBox.hidden = true;
        renderValues({}, true);
        let SpeedTest;
        try {
            SpeedTest = (await import(ENGINE_URL)).default;
        } catch (err) {
            console.warn("Speed test failed to load", err);
            status.textContent = "Test failed";
            showMessage("unknown", "Couldn't load the speed test. Reload the page and try again.");
            button.disabled = false;
            renderValues({}, false);
            return;
        }
        let errors = 0;
        engine = new SpeedTest({
            autoStart: false,
            measurements: MEASUREMENTS,
            abortTestDuration: MAX_TEST_MS,
            logAimApiUrl: null,          // don't send results to Cloudflare's results log
        });
        engine.onRunningChange = setRunning;
        engine.onResultsChange = () => {
            renderValues(readResults(engine.results), true);
        };
        engine.onError = err => {
            errors++;
            console.warn("Speed test:", err);
            // Nothing is getting through (offline, or a network blocking speed.cloudflare.com).
            if (engine && errors >= 5 && readResults(engine.results).latency === undefined) {
                engine.pause();
                engine = null;
                setRunning(false);
                unreachable();
            }
        };
        engine.onFinish = results => {
            engine = null;
            setRunning(false);
            const vals = readResults(results);
            if (errors && verdict(vals).level === "unknown") return unreachable();
            finish(vals, false);
        };
        status.textContent = "Testing… this takes up to a minute";
        button.disabled = false;
        engine.play();
    }

    function stop() {
        if (!engine) return;
        const e = engine;
        engine = null;
        e.pause();
        setRunning(false);
        finish(readResults(e.results), true);
    }

    button.addEventListener("click", () => (engine ? stop() : start()));

    // Show the last result from this browser, if any.
    try {
        const last = JSON.parse(localStorage.getItem(LAST_RESULT_KEY));
        if (last?.at) {
            renderValues(last, false);
            renderVerdict(last);
            status.textContent = `Last tested ${timeAgo(last.at)}`;
        }
    } catch { /* nothing saved */ }
}
