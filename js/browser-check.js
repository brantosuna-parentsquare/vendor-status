// Browser update check, shown in the "Your connection" panel. An out-of-date browser (or one
// with an update waiting for a restart) can make a vendor's site look broken.
//
// A page can't see that an update is downloaded and waiting. It can see which browser and
// version is running, and this compares that with browsers.json, the latest stable versions,
// refreshed daily by the "Browser Versions" workflow (scripts/browser-versions.mjs).
//
// Precision depends on the browser: Chrome and Edge give their full version (so point updates
// are caught); Firefox only its major version; Safari its major.minor.

// A new major version gets this many days to roll out before being one behind is flagged.
export const ROLLOUT_GRACE_DAYS = 7;
// Same for a point update (they also roll out in stages).
export const MINOR_GRACE_DAYS = 3;

export function compareVersions(a, b) {
    const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d > 0 ? 1 : -1;
    }
    return 0;
}

const NAMES = { chrome: "Chrome", edge: "Edge", firefox: "Firefox", safari: "Safari", brave: "Brave" };

// ua: navigator.userAgent. brands: the userAgentData full version list, if the browser has
// one ([{ brand, version }]). Returns { key, name, version, precision, platform, mobile }
// or { key: null, name } for a browser we don't check. precision = how many version parts
// the browser really reports (the rest may be zeros).
export function detectBrowser(ua = "", brands = null) {
    const platform = /iPhone|iPad|iPod/.test(ua) ? "ios"
        : /Android/.test(ua) ? "android"
        : /Macintosh|Mac OS X/.test(ua) ? (/Mobile\//.test(ua) ? "ios" : "mac")   // iPadOS asks for the desktop site
        : /Windows/.test(ua) ? "win"
        : /Linux|CrOS/.test(ua) ? "linux" : "other";
    const mobile = platform === "ios" || platform === "android";
    const make = (key, version, precision) => ({ key, name: NAMES[key], version, precision, platform, mobile });
    const m = re => ua.match(re)?.[1];

    // Chromium browsers with userAgentData report their full version.
    if (Array.isArray(brands) && brands.length) {
        const brand = name => brands.find(b => b.brand === name)?.version;
        if (brand("Microsoft Edge")) return make("edge", brand("Microsoft Edge"), 4);
        if (brand("Brave")) return make("brave", brand("Chromium") || brand("Brave"), 1);   // compared by Chromium major
        if (brand("Opera") || brand("Opera GX") || brand("Vivaldi") || brand("Yandex")) return { key: null, name: brands.find(b => /Opera|Vivaldi|Yandex/.test(b.brand)).brand };
        if (brand("Google Chrome")) return make("chrome", brand("Google Chrome"), 4);
    }
    // iOS: every browser runs on Safari's engine and has its own token.
    if (m(/CriOS\/([\d.]+)/)) return make("chrome", m(/CriOS\/([\d.]+)/), 4);
    if (m(/EdgiOS\/([\d.]+)/)) return make("edge", m(/EdgiOS\/([\d.]+)/), 4);
    if (m(/FxiOS\/([\d.]+)/)) return make("firefox", m(/FxiOS\/([\d.]+)/), 1);
    if (m(/Edg(?:A)?\/([\d.]+)/)) return make("edge", m(/Edg(?:A)?\/([\d.]+)/), fullOrMajor(m(/Edg(?:A)?\/([\d.]+)/)));
    if (/OPR\/|Opera|Vivaldi|YaBrowser|SamsungBrowser/.test(ua)) return { key: null, name: ua.match(/(OPR|Opera|Vivaldi|YaBrowser|SamsungBrowser)/)[1].replace("OPR", "Opera").replace("YaBrowser", "Yandex").replace("SamsungBrowser", "Samsung Internet") };
    if (m(/Firefox\/([\d.]+)/)) return make("firefox", m(/Firefox\/([\d.]+)/), 1);
    if (m(/Chrome\/([\d.]+)/)) return make("chrome", m(/Chrome\/([\d.]+)/), fullOrMajor(m(/Chrome\/([\d.]+)/)));
    if (m(/Version\/([\d.]+).*Safari\//)) return make("safari", m(/Version\/([\d.]+).*Safari\//), 2);
    return { key: null, name: "your browser" };
}
// Chrome's reduced user agent string says "131.0.0.0": only the major version is real.
const fullOrMajor = v => (/^\d+\.0\.0\.0$/.test(v) ? 1 : 4);

const cut = (v, n) => String(v).split(".").slice(0, n).join(".");
const major = v => Number(String(v).split(".")[0]);
const daysSince = date => (Date.now() - Date.parse(date)) / 864e5;

// How to update, per browser and platform.
function howTo(b) {
    if (b.key === "safari") return b.platform === "ios" ? "Settings > General > Software Update" : "System Settings > General > Software Update";
    if (b.platform === "ios") return "the App Store";
    if (b.platform === "android") return "Google Play";
    return {
        chrome: "⋮ menu > Help > About Google Chrome, then Relaunch",
        edge: "… menu > Help and feedback > About Microsoft Edge, then Restart",
        firefox: "☰ menu > Help > About Firefox, then Restart",
        brave: "☰ menu > About Brave, then Relaunch",
    }[b.key];
}

// Returns { level, text, how }. level: current | rolling | minor | update | outdated | unknown.
export function checkBrowser(b, latest) {
    if (!b.key) return { level: "unknown", text: `Using ${b.name}. Couldn't check whether it's up to date.` };
    const shown = cut(b.version, b.precision);
    const label = `${b.name} ${shown}`;
    const how = howTo(b);

    if (b.key === "safari") {
        const cycles = latest?.safari || {};
        const newestMajor = Math.max(...Object.keys(cycles).map(Number).filter(Number.isFinite));
        const same = cycles[String(major(b.version))]?.version;
        if (!same && !Number.isFinite(newestMajor)) return { level: "unknown", text: `${label}. Couldn't check for the latest version.` };
        if (same && compareVersions(shown, cut(same, 2)) < 0)
            return { level: "update", text: `${label}, latest is ${cut(same, 2)}. Update macOS / iOS to get it.`, how };
        if (major(b.version) < newestMajor)
            return { level: "minor", text: `${label} is current for this system. Safari ${newestMajor} comes with a newer macOS / iOS.`, how };
        return { level: "current", text: `${label} is up to date.` };
    }

    // Brave's own versions differ from Chrome's; compare its Chromium major version.
    const source = b.key === "brave" ? "chrome" : b.key;
    const platformKey = b.platform === "other" ? "linux" : b.platform;
    const entry = latest?.[source]?.[platformKey] || latest?.[source]?.win;
    if (!entry?.version) return { level: "unknown", text: `${label}. Couldn't check for the latest version.` };
    const mine = b.version, precision = b.precision;
    const newest = cut(entry.version, precision);
    const behind = major(entry.version) - major(mine);
    const latestLabel = b.key === "brave" ? `Chromium ${major(entry.version)}` : `${b.name} ${newest}`;

    if (compareVersions(cut(mine, precision), newest) >= 0) return { level: "current", text: `${label} is up to date.` };
    if (behind === 0 && entry.since && daysSince(entry.since) < MINOR_GRACE_DAYS)
        return { level: "rolling", text: `${label}. A small update (${newest}) is rolling out and should arrive within a few days.`, how };
    if (behind === 0)
        return { level: "minor", text: `${label}, latest is ${newest}. A small update is available: restart ${b.name} to finish it.`, how };
    if (behind === 1 && entry.since && daysSince(entry.since) < ROLLOUT_GRACE_DAYS)
        return { level: "rolling", text: `${label}. ${latestLabel} is rolling out and should arrive within a few days.`, how };
    if (behind === 1)
        return { level: "update", text: `${label}, latest is ${major(entry.version)}. Update and restart recommended.`, how };
    return { level: "outdated", text: `${label} is out of date (latest is ${major(entry.version)}). Some sites may not work properly until you update.`, how };
}

// ---------- page ----------

const STYLE = {
    current:  { icon: "✅", cls: "text-emerald-300" },
    rolling:  { icon: "🔄", cls: "text-blue-300" },
    minor:    { icon: "ℹ️", cls: "text-blue-300" },
    update:   { icon: "⚠️", cls: "text-amber-300" },
    outdated: { icon: "⛔", cls: "text-rose-300" },
    unknown:  { icon: "❔", cls: "text-slate-300" },
};

async function readBrands() {
    const d = navigator.userAgentData;
    if (!d?.getHighEntropyValues) return null;
    try {
        const { fullVersionList } = await d.getHighEntropyValues(["fullVersionList"]);
        return fullVersionList || d.brands;
    } catch {
        return d.brands;
    }
}

export async function initBrowserCheck(el) {
    const brands = await readBrands();
    const b = detectBrowser(navigator.userAgent, brands);
    let latest = null;
    try {
        const res = await fetch(`./browsers.json?t=${Date.now()}`, { cache: "no-store" });
        if (res.ok) latest = await res.json();
    } catch (err) {
        console.warn("Browser versions unavailable", err);
    }
    const r = checkBrowser(b, latest);
    const s = STYLE[r.level];
    el.className = `mt-4 pt-4 border-t border-slate-800 flex items-start gap-2 text-sm ${s.cls}`;
    el.innerHTML = `<span aria-hidden="true">${s.icon}</span><div class="min-w-0"><p></p>${r.how && r.level !== "current" ? `<p class="text-xs text-slate-400 mt-0.5"></p>` : ""}</div>`;
    const [text, how] = el.querySelectorAll("p");
    text.textContent = `Browser: ${r.text}`;
    if (how) how.textContent = `To update: ${r.how}.`;
    el.dataset.level = r.level;
    el.hidden = false;
}
