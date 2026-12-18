// "Your connection" panel: a speed test that runs in the browser, so someone can tell
// whether a slow vendor is really their own connection.
//
// Default: Cloudflare's open-source engine (@cloudflare/speedtest, MIT), copied into
// vendor/cloudflare-speedtest/. Its results stay in this browser: they aren't sent to
// Cloudflare's results log or anywhere else.
//
// Fallback: M-Lab's ndt7 test (@m-lab/ndt7, Apache-2.0, the test behind Google's speed
// test), copied into vendor/mlab-ndt7/. It's offered when Cloudflare reports a partial or
// major outage on the dashboard (its test would then blame the user's connection), or
// when Cloudflare's test servers can't be reached. M-Lab publishes every test, including
// the user's IP address, as open data, so it only runs after the user clicks to accept.
//
// Both engines are only downloaded when a test starts.

const CLOUDFLARE_URL = "../vendor/cloudflare-speedtest/speedtest.js";   // relative to this module
const MLAB_DIR = new URL("../vendor/mlab-ndt7/", import.meta.url).href;
const MLAB_POLICY_URL = "https://www.measurementlab.net/privacy/";
const LAST_RESULT_KEY = "speedTestLast";
// A result is shown for this long, then cleared (on screen and in storage). Reloading the
// page also clears it: a page can't tell a hard refresh from a normal one, so any reload counts.
export const RESULT_TTL_MIN = 30;

// Cloudflare's dashboard rank at or above which its own test isn't trusted:
// 3 = partial outage / service disruption, 4 = major outage (see js/feeds.js).
export const CLOUDFLARE_UNTRUSTED_RANK = 3;
export const PROVIDER_LABEL = { cloudflare: "Cloudflare", mlab: "M-Lab" };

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
const MAX_TEST_MS = 60000;   // Cloudflare: stop with what we have after a minute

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

// ---------- engines ----------
// Each runner takes { onProgress(vals) } and returns { promise, stop }. The promise
// resolves to { vals, reachable }; vals are bps and ms, missing ones undefined.

const positive = v => (Number.isFinite(v) && v > 0 ? v : undefined);

function readCloudflare(results) {
    // Each getter throws or returns undefined until its measurement has data. When every
    // request failed the engine reports 0, which isn't a real measurement either.
    const get = fn => { try { return positive(fn()); } catch { return undefined; } };
    return {
        download: get(() => results.getDownloadBandwidth()),
        upload:   get(() => results.getUploadBandwidth()),
        latency:  get(() => results.getUnloadedLatency()),
        jitter:   get(() => results.getUnloadedJitter()),
    };
}

async function runCloudflare({ onProgress }) {
    const SpeedTest = (await import(CLOUDFLARE_URL)).default;
    let engine, errors = 0, done;
    const promise = new Promise(resolve => { done = resolve; });
    // stopped: the user pressed Stop, so show what we have rather than calling it unreachable.
    const finish = stopped => {
        if (!engine) return;
        const vals = readCloudflare(engine.results);
        engine = null;
        done({ vals, reachable: stopped || verdict(vals).level !== "unknown" });
    };
    engine = new SpeedTest({
        autoStart: false,
        measurements: MEASUREMENTS,
        abortTestDuration: MAX_TEST_MS,
        logAimApiUrl: null,          // don't send results to Cloudflare's results log
    });
    engine.onResultsChange = () => engine && onProgress(readCloudflare(engine.results));
    engine.onError = err => {
        errors++;
        console.warn("Speed test (Cloudflare):", err);
        // Nothing is getting through (offline, outage, or a network blocking speed.cloudflare.com).
        if (engine && errors >= 5 && readCloudflare(engine.results).latency === undefined) {
            engine.pause();
            const vals = readCloudflare(engine.results);
            engine = null;
            done({ vals, reachable: false });
        }
    };
    engine.onFinish = () => finish(false);
    engine.play();
    return { promise, stop: () => { if (engine) { engine.pause(); finish(true); } } };
}

// ndt7.js is a classic script that sets window.ndt7; load it once.
let ndt7Loading;
function loadNdt7() {
    if (window.ndt7) return Promise.resolve(window.ndt7);
    ndt7Loading ??= new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = MLAB_DIR + "ndt7.js";
        s.onload = () => (window.ndt7 ? resolve(window.ndt7) : reject(new Error("ndt7 missing")));
        s.onerror = () => { ndt7Loading = null; reject(new Error("ndt7 failed to load")); };
        document.head.appendChild(s);
    });
    return ndt7Loading;
}

// ndt7 measurement -> our values. Server TCPInfo times are in microseconds.
export function mlabValues(m) {
    const tcp = m.downServer?.TCPInfo;
    const upTcp = m.upServer?.TCPInfo;
    // Upload: the server's byte count is more accurate than the client's (browser buffering).
    const upServerBps = upTcp?.BytesReceived && upTcp?.ElapsedTime ? (upTcp.BytesReceived * 8) / (upTcp.ElapsedTime / 1e6) : undefined;
    return {
        download: positive(m.downClient?.MeanClientMbps * 1e6),
        upload:   positive(upServerBps) ?? positive(m.upClient?.MeanClientMbps * 1e6),
        latency:  positive(tcp?.MinRTT / 1000),
        jitter:   positive(tcp?.RTTVar / 1000),
    };
}

async function runMlab({ onProgress }) {
    const ndt7 = await loadNdt7();
    let stopped = false;
    const m = {};
    const progress = () => !stopped && onProgress(mlabValues(m));
    const promise = ndt7.test({
        userAcceptedDataPolicy: true,      // only called after the user clicks to accept
        downloadworkerfile: MLAB_DIR + "ndt7-download-worker.js",
        uploadworkerfile: MLAB_DIR + "ndt7-upload-worker.js",
        metadata: { client_name: "status-dashboard-speed-check" },
    }, {
        error: err => console.warn("Speed test (M-Lab):", err),
        downloadMeasurement: ({ Source, Data }) => { m[Source === "server" ? "downServer" : "downClient"] = Data; progress(); },
        uploadMeasurement:   ({ Source, Data }) => { m[Source === "server" ? "upServer" : "upClient"] = Data; progress(); },
    }).catch(err => { console.warn("Speed test (M-Lab):", err); }).then(() => {
        const vals = mlabValues(m);
        return { vals, reachable: verdict(vals).level !== "unknown" };
    });
    // ndt7 can't be cancelled; Stop keeps what we have and ignores the rest (it ends within ~20 s).
    let stopResolve;
    const stopPromise = new Promise(r => { stopResolve = r; });
    return {
        promise: Promise.race([promise, stopPromise]),
        stop: () => { stopped = true; stopResolve({ vals: mlabValues(m), reachable: true }); },
    };
}

const RUNNERS = { cloudflare: runCloudflare, mlab: runMlab };

// ---------- page ----------

const VERDICT_STYLE = {
    good:    { icon: "✅", cls: "bg-emerald-500/10 border-emerald-500/40 text-emerald-300" },
    fair:    { icon: "⚠️", cls: "bg-amber-500/10 border-amber-500/40 text-amber-300" },
    poor:    { icon: "🐢", cls: "bg-rose-500/10 border-rose-500/40 text-rose-300" },
    unknown: { icon: "❔", cls: "bg-slate-500/10 border-slate-500/40 text-slate-300" },
};
const METRICS = [
    { key: "download", fmt: formatMbps },
    { key: "upload",   fmt: formatMbps },
    { key: "latency",  fmt: formatMs },
    { key: "jitter",   fmt: formatMs },
];

function timeAgo(ms) {
    const min = Math.round((Date.now() - ms) / 60000);
    if (min < 1) return "just now";
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    if (h < 24) return `${h} hr ago`;
    return new Date(ms).toLocaleDateString();
}

const esc = str => String(str ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// getCloudflare() returns the dashboard's Cloudflare result ({ rank, status }) or null.
export function initSpeedTest(root, { getCloudflare = () => null } = {}) {
    const $ = sel => root.querySelector(sel);
    const button = $("[data-st-run]");
    const status = $("[data-st-status]");
    const box = $("[data-st-verdict]");
    let run = null;   // { stop } while a test is running

    function renderValues(vals, running) {
        for (const m of METRICS) {
            const el = $(`[data-st-value="${m.key}"]`);
            const text = m.fmt(vals[m.key]);
            el.textContent = text ?? (running ? "…" : "—");
            el.classList.toggle("text-slate-500", text == null);
            el.classList.toggle("text-white", text != null);
        }
    }

    // level picks the color; html is trusted markup built here (dynamic text is escaped).
    function showBox(level, html) {
        const s = VERDICT_STYLE[level];
        box.className = `mt-4 flex items-start gap-2 p-3 rounded-xl border text-sm ${s.cls}`;
        box.innerHTML = `<span aria-hidden="true">${s.icon}</span><div class="min-w-0">${html}</div>`;
        box.hidden = false;
    }
    const showVerdict = vals => { const v = verdict(vals); showBox(v.level, esc(verdictText(v))); };

    // Ask before falling back to M-Lab: its data policy needs the user's OK.
    function offerMlab(reason, { allowCloudflare = false } = {}) {
        showBox("unknown", `
            <p>${esc(reason)}</p>
            <p class="mt-1 text-slate-400">The backup test runs on <a href="https://www.measurementlab.net/" target="_blank" rel="noopener noreferrer" class="underline hover:text-white">M-Lab</a>, the test Google uses. M-Lab publishes every result, including your IP address, as open data (<a href="${MLAB_POLICY_URL}" target="_blank" rel="noopener noreferrer" class="underline hover:text-white">privacy policy</a>).</p>
            <div class="mt-3 flex flex-wrap gap-2">
                <button type="button" data-st-provider="mlab" class="bg-slate-800 hover:bg-slate-700 text-white font-bold py-1.5 px-3 rounded-lg text-xs">Accept and run backup test</button>
                ${allowCloudflare ? `<button type="button" data-st-provider="cloudflare" class="bg-transparent hover:bg-slate-800 text-slate-300 font-bold py-1.5 px-3 rounded-lg text-xs border border-slate-700">Use Cloudflare anyway</button>` : ""}
            </div>`);
    }

    function setRunning(running) {
        button.textContent = running ? "Stop" : "Run speed test";
        button.setAttribute("aria-pressed", String(running));
        root.setAttribute("aria-busy", String(running));
    }

    async function start(provider) {
        button.disabled = true;
        status.textContent = "Loading…";
        box.hidden = true;
        renderValues({}, true);
        let handle;
        try {
            handle = await RUNNERS[provider]({ onProgress: vals => renderValues(vals, true) });
        } catch (err) {
            console.warn("Speed test failed to load", err);
            button.disabled = false;
            renderValues({}, false);
            status.textContent = "Test failed";
            if (provider === "cloudflare") offerMlab("Couldn't load Cloudflare's speed test.");
            else showBox("unknown", esc("Couldn't load the backup speed test. Reload the page and try again."));
            return;
        }
        run = handle;
        setRunning(true);
        button.disabled = false;
        status.textContent = `Testing with ${PROVIDER_LABEL[provider]}… up to a minute`;
        const result = await handle.promise;   // also resolves on Stop
        const wasStopped = handle.wasStopped;
        run = null;
        setRunning(false);

        if (!result.reachable) {
            renderValues({}, false);
            status.textContent = "Test failed";
            if (provider === "cloudflare") {
                offerMlab("Couldn't reach Cloudflare's test servers. Cloudflare may be having problems, you may be offline, or this network may block speed tests.");
            } else {
                showBox("poor", esc("Couldn't reach Cloudflare or M-Lab. If other sites also fail to load, you're probably offline. Otherwise this network may block speed tests."));
            }
            return;
        }
        renderValues(result.vals, false);
        showVerdict(result.vals);
        const at = Date.now();
        status.textContent = wasStopped ? `Stopped early · partial results · ${PROVIDER_LABEL[provider]}` : `Tested ${timeAgo(at)} · ${PROVIDER_LABEL[provider]}`;
        try { localStorage.setItem(LAST_RESULT_KEY, JSON.stringify({ at, provider, ...result.vals })); } catch { /* private mode */ }
    }

    function stop() {
        if (!run) return;
        run.wasStopped = true;
        run.stop();
    }

    button.addEventListener("click", () => {
        if (run) return stop();
        const cf = getCloudflare();
        if (cf && cf.rank >= CLOUDFLARE_UNTRUSTED_RANK) {
            status.textContent = "";
            renderValues({}, false);
            offerMlab(`Cloudflare is reporting "${cf.status}", so its speed test could make your connection look slow when it isn't.`, { allowCloudflare: true });
            return;
        }
        start("cloudflare");
    });
    box.addEventListener("click", e => {
        const b = e.target.closest("[data-st-provider]");
        if (b && !run) start(b.dataset.stProvider);
    });

    // Clear the shown result once it's older than RESULT_TTL_MIN (checked every minute, and
    // when coming back to the tab). Leaves a running test, or a fallback offer, alone.
    function expireIfOld() {
        let last = null;
        try { last = JSON.parse(localStorage.getItem(LAST_RESULT_KEY)); } catch { /* none */ }
        if (run || !last?.at || !isExpired(last.at)) return;
        clearSaved();
        if (box.querySelector("[data-st-provider]")) return;
        renderValues({}, false);
        box.hidden = true;
        status.textContent = "";
    }
    setInterval(expireIfOld, 60000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) expireIfOld(); });

    // Show the last result from this browser, unless the page was reloaded or it's too old.
    if (pageWasReloaded()) clearSaved();
    try {
        const last = JSON.parse(localStorage.getItem(LAST_RESULT_KEY));
        if (last?.at && isExpired(last.at)) clearSaved();
        else if (last?.at) {
            renderValues(last, false);
            showVerdict(last);
            status.textContent = `Last tested ${timeAgo(last.at)} · ${PROVIDER_LABEL[last.provider] || "Cloudflare"}`;
        }
    } catch { /* nothing saved */ }
}

export const isExpired = (at, now = Date.now()) => !(now - at < RESULT_TTL_MIN * 60000);

function clearSaved() {
    try { localStorage.removeItem(LAST_RESULT_KEY); } catch { /* private mode */ }
}

function pageWasReloaded() {
    const nav = performance.getEntriesByType?.("navigation")?.[0];
    return nav ? nav.type === "reload" : performance.navigation?.type === 1;
}
