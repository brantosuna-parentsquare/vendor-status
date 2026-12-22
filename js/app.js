// Dashboard page. The vendor list lives in vendors.json; feed readers and status rules
// live in js/feeds.js (shared with the Worker and the backup workflow). See README.md.
//
// Each vendor is read live in the browser. When that fails, the page uses the Worker's
// 5-minute snapshot ("relay"), and when that fails too, the workflow's data.json ("backup").
import { initSpeedTest } from "./speedtest.js";
import { initBrowserCheck } from "./browser-check.js";
import { initBackToTop } from "./back-to-top.js";
import { summarize } from "./summary.js";
import { readFeed, evaluate, openIncidents, trimUrl, HISTORY_DAYS, UPCOMING_DAYS, RESOLVED_STATUSES, OLDER_AFTER_DAYS } from "./feeds.js";

// The Cloudflare Worker (worker/status-relay.js). Its /status path serves the 5-minute snapshot.
const RELAY_URL = "https://aws-status.brant-osuna.workers.dev";

const STALE_AFTER_MIN = 30;     // fallback data older than this is flagged
const MAX_COMPONENTS_SHOWN = 3;
const SYNC_EVERY_MS = 5 * 60 * 1000;

// Full class names (not built from pieces) so the Tailwind build can find them.
const COLOR = {
    emerald: { dot: "bg-emerald-500", text: "text-emerald-400", banner: "bg-emerald-500/10 border-emerald-500/40", bannerText: "text-emerald-300", border: "border-emerald-500/50", ring: "ring-emerald-400" },
    blue:    { dot: "bg-blue-500",    text: "text-blue-400",    banner: "bg-blue-500/10 border-blue-500/40",       bannerText: "text-blue-300",    border: "border-blue-500/50",    ring: "ring-blue-400" },
    amber:   { dot: "bg-amber-500",   text: "text-amber-400",   banner: "bg-amber-500/10 border-amber-500/40",     bannerText: "text-amber-300",   border: "border-amber-500/50",   ring: "ring-amber-400" },
    rose:    { dot: "bg-rose-500",    text: "text-rose-400",    banner: "bg-rose-500/10 border-rose-500/40",       bannerText: "text-rose-300",    border: "border-rose-500/50",    ring: "ring-rose-400" },
    slate:   { dot: "bg-slate-500",   text: "text-slate-400",   banner: "bg-slate-500/10 border-slate-500/40",     bannerText: "text-slate-300",   border: "border-slate-500/50",   ring: "ring-slate-400" }
};
const DOT_COLORS = { emerald: "#10b981", blue: "#3b82f6", amber: "#f59e0b", rose: "#f43f5e", slate: "#64748b" };

// Incident status badges
const INCIDENT_BADGE = {
    investigating: { label: "Investigating", cls: "bg-rose-500/15 text-rose-300 border-rose-500/40" },
    identified:    { label: "Identified",    cls: "bg-amber-500/15 text-amber-300 border-amber-500/40" },
    monitoring:    { label: "Monitoring",    cls: "bg-blue-500/15 text-blue-300 border-blue-500/40" },
    active:        { label: "Active",        cls: "bg-amber-500/15 text-amber-300 border-amber-500/40" },
    advisory:      { label: "Advisory",      cls: "bg-blue-500/15 text-blue-300 border-blue-500/40" },
    in_progress:   { label: "Maintenance",   cls: "bg-blue-500/15 text-blue-300 border-blue-500/40" },
    scheduled:     { label: "Scheduled",     cls: "bg-slate-500/15 text-slate-300 border-slate-500/40" },
    resolved:      { label: "Resolved",      cls: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" },
    postmortem:    { label: "Postmortem",    cls: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" },
    completed:     { label: "Completed",     cls: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30" }
};
// Where a tile's data came from; shown when hovering its "Updated" text.
const SOURCE_LABEL = { live: "Read live", relay: "From the 5-minute check", backup: "From the backup copy" };

let vendors = [];
let lastResults = null;
let previousRanks = null;   // for desktop alerts: vendor key -> rank at the previous sync
let syncing = false;
let lastSyncAt = 0;
let lastBanner = "";

// History view state
let filterKey = null;       // show only this vendor's incidents
let hideResolved = localStorage.getItem("hideResolved") === "on";
let showOlder = false;      // list long-running minor incidents (open 14+ days) too

const $ = id => document.getElementById(id);

// ---------- helpers ----------

function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function minutesSince(iso) {
    if (!iso) return Infinity;
    const t = new Date(iso).getTime();
    return isNaN(t) ? Infinity : (Date.now() - t) / 60000;
}

function timeAgo(iso) {
    const mins = minutesSince(iso);
    if (!isFinite(mins)) return "unknown";
    if (mins < 1) return "just now";
    if (mins < 60) return `${Math.round(mins)}m ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 48) return `${hrs}h ago`;
    return `${Math.round(hrs / 24)}d ago`;
}

function formatDate(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " +
           d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function formatRange(start, end) {
    const s = formatDate(start);
    if (!end) return s;
    const a = new Date(start), b = new Date(end);
    const sameDay = a.toDateString() === b.toDateString();
    return `${s} – ${sameDay ? b.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : formatDate(end)}`;
}

async function getJSON(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
        const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
    } finally {
        clearTimeout(timer);
    }
}

function isStale(r) {
    return r.source !== "live" && !!r.updated && minutesSince(r.updated) > STALE_AFTER_MIN;
}

// ---------- loading ----------

async function loadVendorList() {
    const list = await getJSON('./vendors.json?t=' + Date.now());
    if (!Array.isArray(list) || !list.length) throw new Error("vendors.json is empty or not a list");
    vendors = list.filter(v => v && v.key && v.name && v.url && v.type)
        // Drop trailing slashes so "https://x.com/" and "https://x.com" build the same links.
        .map(v => ({ ...v, url: trimUrl(v.url) }));
    renderSkeleton();
}

// Fallback sources are fetched at most once per sync, and only if some vendor needs them.
function lazy(fn) {
    let p = null;
    return () => (p ||= fn().catch(err => { console.warn(err); return null; }));
}

async function loadVendor(v, relay, backup) {
    try {
        // AWS can't be read from a browser directly, so it goes through the Worker ("proxy").
        const data = await readFeed(v, { useProxy: v.type === "aws" });
        return evaluate(v, data, "live");
    } catch (err) {
        console.warn(`Live check failed for ${v.name}`, err);
    }
    const snap = await relay();
    const fromRelay = snap && snap.vendors && snap.vendors[v.key];
    if (fromRelay && !fromRelay.error) {
        const r = evaluate(v, fromRelay, "relay");
        if (r.rank >= 0) return r;
    }
    const back = await backup();
    return evaluate(v, back && back.vendors && back.vendors[v.key], "backup");
}

async function fetchAllData() {
    if (syncing) return;
    syncing = true;
    lastSyncAt = Date.now();
    const btn = $('refresh-btn');
    const icon = $('refresh-icon');
    if (btn) btn.setAttribute('aria-disabled', 'true');   // not "disabled", which would drop keyboard focus
    if (icon) icon.classList.add('loading-spin');

    try {
        if (!vendors.length) await loadVendorList();
        const relay = lazy(() => getJSON(`${RELAY_URL}/status?t=${Date.now()}`));
        const backup = lazy(() => getJSON(`./data.json?t=${Date.now()}`));
        const results = await Promise.all(vendors.map(v => loadVendor(v, relay, backup)));

        const debugContent = $('debug-content');
        if (debugContent) debugContent.textContent = JSON.stringify(results, null, 2);

        notifyChanges(results);
        lastResults = results;
        renderDashboard(results);
        $('last-update').innerText = `Last refreshed: ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
    } catch (err) {
        console.error("Dashboard error:", err);
        $('status-container').innerHTML = `<div class="col-span-full p-4 bg-rose-900/20 border border-rose-500 text-rose-400 rounded-xl text-sm font-mono">ERROR: Failed to load vendor status (${escapeHtml(err.message)}). Check vendors.json and GitHub Actions.</div>`;
    } finally {
        syncing = false;
        if (btn) btn.removeAttribute('aria-disabled');
        if (icon) icon.classList.remove('loading-spin');
    }
}

// ---------- browser tab + desktop alerts ----------

function updateTab(results) {
    const issues = results.filter(r => r.rank >= 2);
    const worst = results.reduce((w, r) => (r.rank > w.rank ? r : w), results[0]);
    const unchecked = results.some(r => r.rank < 0);   // no all-clear when something couldn't be checked
    document.title = issues.length
        ? `⚠ ${issues.length} issue${issues.length > 1 ? "s" : ""} · Vendor Health`
        : unchecked ? "? Vendor Health" : "✓ Vendor Health";
    const color = DOT_COLORS[issues.length ? worst.color : unchecked ? "slate" : "emerald"];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="13" fill="${color}"/></svg>`;
    const link = $('favicon');
    if (link) { link.type = "image/svg+xml"; link.href = "data:image/svg+xml," + encodeURIComponent(svg); }
}

function alertsEnabled() {
    return typeof Notification !== "undefined" && Notification.permission === "granted" &&
           localStorage.getItem("vendorAlerts") === "on";
}

function renderAlertsButton() {
    const btn = $('alerts-btn');
    if (!btn) return;
    if (typeof Notification === "undefined") { btn.style.display = "none"; return; }
    btn.textContent = alertsEnabled() ? "🔔 Alerts on" : "🔕 Alerts off";
}

async function toggleAlerts() {
    if (typeof Notification === "undefined") return;
    if (alertsEnabled()) {
        localStorage.setItem("vendorAlerts", "off");
    } else {
        const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
        if (perm === "granted") localStorage.setItem("vendorAlerts", "on");
        else alert("Notifications are blocked for this site. Allow them in your browser's site settings to turn on alerts.");
    }
    renderAlertsButton();
}

// Notify when a vendor goes into trouble, gets worse, or recovers. Fetch errors are ignored.
function notifyChanges(results) {
    const ranks = Object.fromEntries(results.map(r => [r.key, r.rank]));
    if (previousRanks && alertsEnabled()) {
        results.forEach(r => {
            const before = previousRanks[r.key];
            if (before === undefined || before < 0 || r.rank < 0 || before === r.rank) return;
            if (r.rank >= 2 && r.rank > before) {
                new Notification(`${r.name}: ${r.status}`, { body: r.affected.length ? `Affected: ${r.affected.join(", ")}` : "Status page reports an issue.", tag: r.key });
            } else if (before >= 2 && r.rank < 2) {
                new Notification(`${r.name} recovered`, { body: `Now: ${r.status}`, tag: r.key });
            }
        });
    }
    previousRanks = ranks;
}

// ---------- rendering ----------

function renderBanner(results) {
    const { color, icon, text, notes } = summarize(results, isStale);
    const noteHtml = notes.length
        ? `<span class="block sm:inline sm:ml-2 text-sm font-medium text-slate-400">· ${escapeHtml(notes.join(" · "))}</span>`
        : "";
    const html = `
        <div class="flex items-center gap-3 p-4 rounded-2xl border ${COLOR[color].banner}">
            <span class="text-xl" aria-hidden="true">${icon}</span>
            <p class="${COLOR[color].bannerText} font-bold text-base">${escapeHtml(text)}${noteHtml}</p>
        </div>`;
    // Only touch the page when the message changed, so screen readers don't repeat it every minute.
    if (html !== lastBanner) $('overall-banner').innerHTML = lastBanner = html;
}

function renderTile(res) {
    const c = COLOR[res.color];
    const open = res.rank >= 1 ? openIncidents(res) : [];
    const headlineHtml = open.length ? `
        <p class="mt-2 text-sm text-slate-100 font-medium leading-snug line-clamp-2" title="${escapeHtml(open[0].title)}">
            ${escapeHtml(open[0].title)}${open.length > 1 ? ` <span class="text-xs text-slate-400 font-normal">+${open.length - 1} more</span>` : ""}
        </p>` : "";
    const shown = res.affected.slice(0, MAX_COMPONENTS_SHOWN);
    const more = res.affected.length - shown.length;
    const affectedHtml = res.rank >= 1 && shown.length ? `
        <p class="mt-2 text-xs text-slate-300 leading-snug">
            <span class="text-slate-400">Affected:</span> ${escapeHtml(shown.join(", "))}${more > 0 ? ` <span class="text-slate-400">+${more} more</span>` : ""}
        </p>` : "";
    const stale = isStale(res);
    const footer = !res.updated
        ? "No data yet"
        : stale
            ? `<span class="text-amber-400">⚠ Data ${timeAgo(res.updated).replace(" ago", "")} old</span>`
            : `Updated ${timeAgo(res.updated)}`;
    const footerTitle = res.updated ? `${SOURCE_LABEL[res.source] || res.source}, ${new Date(res.updated).toLocaleString()}` : "";
    // On phones, a healthy vendor is one compact row (its footer only shows when the data is old).
    const compact = res.rank === 0;
    const selected = filterKey === res.key;
    const count = res.incidents.length;

    // The tile filters the incident history; the ↗ link opens the vendor's status page.
    return `
        <div role="button" tabindex="0" data-key="${escapeHtml(res.key)}" aria-pressed="${selected}"
             title="${selected ? "Show all vendors' incidents" : `Show only ${escapeHtml(res.name)} incidents`}"
             class="tile cursor-pointer bg-slate-900 border ${res.rank >= 2 ? c.border : 'border-slate-800'} ${selected ? `ring-2 ${c.ring}` : ''} ${compact ? 'px-5 py-2 sm:p-5 sm:min-h-[130px]' : 'p-5 min-h-[130px]'} rounded-2xl flex flex-col justify-between transition-all hover:border-slate-500 hover:bg-slate-800/50 group focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-300">
            <div class="${compact ? 'flex items-center gap-3 sm:block' : ''}">
                <div class="${compact ? 'contents sm:flex' : 'flex'} justify-between items-start gap-2">
                    <span class="${compact ? 'order-1 mr-auto' : ''} text-sm font-black uppercase text-slate-300 tracking-wider group-hover:text-white transition-colors">${escapeHtml(res.name)}</span>
                    <a href="${escapeHtml(res.url)}" target="_blank" rel="noopener noreferrer" class="vendor-link ${compact ? 'order-3' : ''} -my-2 -mr-2.5 h-9 w-9 shrink-0 flex items-center justify-center rounded-lg text-slate-400 hover:text-white hover:bg-slate-700 text-base" title="Open ${escapeHtml(res.name)} status page" aria-label="Open ${escapeHtml(res.name)} status page">↗</a>
                </div>
                <div class="flex items-center ${compact ? 'order-2 sm:mt-3' : 'mt-3'}">
                    <span class="h-2.5 w-2.5 rounded-full ${c.dot} mr-2 shrink-0 ${res.rank >= 4 ? 'pulse-red' : ''}" aria-hidden="true"></span>
                    <span class="${c.text} font-mono ${compact ? 'text-xs sm:text-sm' : 'text-sm'} font-bold uppercase tracking-wide">${escapeHtml(res.status)}</span>
                </div>
                ${headlineHtml}
                ${affectedHtml}
            </div>
            <div class="${!compact ? 'flex mt-4' : stale ? 'flex mt-1 mb-1 sm:mb-0 sm:mt-4' : 'hidden sm:flex mt-4'} flex-wrap justify-between gap-x-2 text-xs font-mono text-slate-400">
                <span title="${escapeHtml(footerTitle)}">${footer}</span>
                ${count ? `<span class="text-slate-400 shrink-0" title="Incidents in the history below">${count} incident${count > 1 ? "s" : ""}</span>` : ""}
            </div>
        </div>`;
}

function renderSkeleton() {
    $('status-container').innerHTML = vendors.map(v => `
        <div class="bg-slate-900 border border-slate-800 p-5 rounded-2xl min-h-[130px] animate-pulse">
            <span class="text-sm font-black uppercase text-slate-400 tracking-wider">${escapeHtml(v.name)}</span>
            <div class="mt-4 h-3 w-28 rounded bg-slate-800"></div>
            <div class="mt-8 h-2 w-20 rounded bg-slate-800"></div>
        </div>`).join('');
    $('history-container').innerHTML =
        `<div class="p-8 text-center text-slate-400 italic text-sm">Loading incidents…</div>`;
}

function incidentRow(inc, timeText, older = false) {
    const badge = INCIDENT_BADGE[inc.status];
    return `
        <a href="${escapeHtml(inc.url)}" target="_blank" rel="noopener noreferrer" class="block p-4 hover:bg-slate-800/40 transition-colors group no-underline ${older ? "opacity-80" : ""}"
           ${older ? `title="Open ${OLDER_AFTER_DAYS}+ days and not a major outage: doesn't affect the tile color or alerts"` : ""}>
            <div class="flex flex-wrap justify-between items-center gap-x-2 mb-1">
                <span class="text-xs font-bold text-blue-300 uppercase tracking-wide">${escapeHtml(inc.vendor)}</span>
                <span class="text-xs font-mono text-slate-400">${escapeHtml(timeText)}</span>
            </div>
            <p class="text-slate-200 group-hover:text-white font-medium text-sm leading-snug">
                ${badge ? `<span class="inline-block align-middle mr-2 px-2 py-0.5 rounded-full border text-[11px] font-bold uppercase tracking-wide ${badge.cls}">${badge.label}</span>` : ''}${escapeHtml(inc.title)}
                <span class="text-slate-400 group-hover:text-slate-300 text-xs" aria-hidden="true">↗</span>
            </p>
        </a>`;
}

function renderMaintenance(results) {
    const items = results.flatMap(r => r.maintenance)
        .sort((a, b) => new Date(a.time) - new Date(b.time));
    $('maintenance-section').hidden = !items.length;
    $('maintenance-container').innerHTML = items.map(m => incidentRow(m, formatRange(m.time, m.end))).join('');
}

function renderHistory(results) {
    const filtered = results.find(r => r.key === filterKey);
    if (filterKey && !filtered) filterKey = null;

    const shownResults = filtered ? [filtered] : results;
    let list = shownResults.flatMap(r => r.incidents);
    const resolvedCount = list.filter(i => RESOLVED_STATUSES.includes(i.status)).length;
    if (hideResolved) list = list.filter(i => !RESOLVED_STATUSES.includes(i.status));
    list.sort((a, b) => new Date(b.time) - new Date(a.time));
    // Long-running minor incidents go after the rest, newest first, only when asked for.
    const older = shownResults.flatMap(r => r.olderIncidents || [])
        .sort((a, b) => new Date(b.time) - new Date(a.time));

    $('history-filter').innerHTML = filtered ? `
        <button type="button" id="clear-filter" class="normal-case tracking-normal font-medium text-xs px-2 py-1 rounded-full bg-slate-800 text-slate-200 hover:bg-slate-700">
            ${escapeHtml(filtered.name)} only <span aria-hidden="true">✕</span><span class="sr-only">, show all vendors</span>
        </button>` : "";
    const toggle = $('hide-resolved');
    toggle.checked = hideResolved;

    const who = filtered ? `${filtered.name} has` : "No vendor has";
    const empty = hideResolved && resolvedCount
        ? `${filtered ? `${filtered.name} has` : "There are"} no open incidents (${resolvedCount} resolved hidden).`
        : `${who} reported incidents in the last ${HISTORY_DAYS} days.`;
    const olderNote = older.length ? `
        <div class="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>${older.length} older minor incident${older.length > 1 ? "s" : ""} ${showOlder ? "shown" : "hidden"}
                <span class="text-slate-400">· open ${OLDER_AFTER_DAYS}+ days, not a major outage, so not counted in the status</span></span>
            <button type="button" id="toggle-older" aria-expanded="${showOlder}" class="px-2 py-1 rounded-full bg-slate-800 text-slate-200 hover:bg-slate-700">${showOlder ? "Hide" : "Show"}</button>
        </div>` : "";
    const rows = list.map(inc => incidentRow(inc, formatDate(inc.time)));
    if (showOlder) rows.push(...older.map(inc => incidentRow(inc, formatDate(inc.time), true)));
    $('history-container').innerHTML = (rows.length
        ? rows.join('')
        : `<div class="p-8 text-center text-slate-400 italic text-sm">${escapeHtml(empty)}</div>`) + olderNote;
}

// Rendering replaces the tiles and lists, which would drop keyboard focus. This puts it back on
// the same tile, link or button, so Tab carries on from where the person was.
function keepFocus(render) {
    const el = document.activeElement;
    const area = el && el.closest('#status-container, #history-section, #maintenance-section');
    let find = null;
    if (area) {
        const tile = el.closest('.tile');
        const same = tile
            ? n => n.closest('.tile')?.dataset.key === tile.dataset.key && n.matches('.vendor-link') === el.matches('.vendor-link')
            : el.id ? n => n.id === el.id
            : n => n.href && n.href === el.href;
        find = () => [...area.querySelectorAll('.tile, a, button')].find(same);
    }
    render();
    if (area && !el.isConnected) (find() || (area.id === 'history-section' ? $('history-title') : null))?.focus({ preventScroll: true });
}

function renderDashboard(results) {
    keepFocus(() => renderAll(results));
}

function renderAll(results) {
    renderBanner(results);
    updateTab(results);

    // Status cards, most severe first (fetch errors after issues, before operational)
    const order = r => r.rank < 0 ? 1.5 : r.rank;
    const sorted = [...results].sort((a, b) => order(b) - order(a));
    $('status-container').innerHTML = sorted.map(renderTile).join('');

    renderMaintenance(results);
    renderHistory(results);
}

// ---------- interaction ----------

function toggleFilter(key) {
    filterKey = filterKey === key ? null : key;
    if (lastResults) renderDashboard(lastResults);
    if (filterKey) $('history-section').scrollIntoView({ behavior: "smooth", block: "start" });
}

$('status-container').addEventListener('click', e => {
    if (e.target.closest('.vendor-link')) return;   // let the ↗ link open the status page
    const tile = e.target.closest('.tile');
    if (tile) toggleFilter(tile.dataset.key);
});
$('status-container').addEventListener('keydown', e => {
    const tile = e.target.closest('.tile');
    if (tile && e.target === tile && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        toggleFilter(tile.dataset.key);
    }
});
$('history-container').addEventListener('click', e => {
    if (!e.target.closest('#toggle-older')) return;
    showOlder = !showOlder;
    if (lastResults) keepFocus(() => renderHistory(lastResults));
});
$('history-filter').addEventListener('click', e => {
    if (e.target.closest('#clear-filter')) toggleFilter(filterKey);
});
$('hide-resolved').addEventListener('change', e => {
    hideResolved = e.target.checked;
    localStorage.setItem("hideResolved", hideResolved ? "on" : "off");
    if (lastResults) keepFocus(() => renderHistory(lastResults));
});
$('alerts-btn').addEventListener('click', toggleAlerts);
$('refresh-btn').addEventListener('click', fetchAllData);

// ---------- start ----------

// Raw data log is for troubleshooting: open the page with ?debug to show it
if (new URLSearchParams(location.search).has("debug")) $('debug-log').classList.add('active');

$('history-days').textContent = HISTORY_DAYS;
$('upcoming-days').textContent = UPCOMING_DAYS;
renderAlertsButton();
initSpeedTest($('speed-test'), { getCloudflare: () => lastResults?.find(r => r.key === "cloudflare") ?? null });
initBrowserCheck($('browser-check'));
initBackToTop($('back-to-top'), { focusTarget: $('page-title') });
fetchAllData();

// Auto-sync every 5 minutes. While the tab is hidden, skip it unless desktop alerts
// are on (alerts need background checks to fire).
setInterval(() => {
    if (document.hidden && !alertsEnabled()) return;
    if (Date.now() - lastSyncAt < SYNC_EVERY_MS - 10000) return;  // synced recently (tab return or button)
    fetchAllData();
}, SYNC_EVERY_MS);

// Coming back to the tab: sync right away if the data is more than a minute old.
document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    if (Date.now() - lastSyncAt > 60000) fetchAllData();
    else if (lastResults) renderDashboard(lastResults);
});

// Keep the "Updated X ago" labels current between syncs
setInterval(() => { if (lastResults && !document.hidden) renderDashboard(lastResults); }, 60000);
