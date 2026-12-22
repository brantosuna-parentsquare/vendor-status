// Writes data.json: the backup copy of every vendor's status, used by the page only when both
// the live check and the Worker's snapshot fail. Run by the "Sync Vendor Status" workflow.
//
// Usage: node scripts/snapshot.mjs [vendors.json] [data.json]
// Each vendor's "updated" is when it was last checked successfully. When nothing but those times
// changed, data.json is only rewritten every REFRESH_HOURS, so the workflow doesn't commit a new
// copy every run but the page never shows recently checked data as days old.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { readAll } from "../js/feeds.js";

const REFRESH_HOURS = 6;

const [vendorsPath = "vendors.json", outPath = "data.json"] = process.argv.slice(2);
const vendors = JSON.parse(readFileSync(vendorsPath, "utf8"));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const snapshot = await readAll(vendors, { headers: { "User-Agent": UA } });

// Keep the previous good copy for a vendor that failed this time.
const previous = existsSync(outPath) ? safeParse(readFileSync(outPath, "utf8")) : null;
const prevVendors = (previous && previous.vendors) || {};
for (const v of vendors) {
    const now = snapshot.vendors[v.key];
    if (now.error) {
        console.log(`::warning::${v.name}: ${now.error}`);
        if (prevVendors[v.key] && !prevVendors[v.key].error) snapshot.vendors[v.key] = prevVendors[v.key];
    } else {
        console.log(`${v.name}: ok`);
    }
}

// Compare without the "updated" stamps.
const strip = d => JSON.stringify(d, (k, val) => (k === "updated" ? undefined : val));
let changed = !previous || !previous.vendors;
for (const v of vendors) {
    const before = prevVendors[v.key];
    const now = snapshot.vendors[v.key];
    if (!before || strip(before) !== strip(now)) changed = true;
    // Same status, but the saved check time is getting old. (A failed check keeps its old copy
    // and time, so a vendor that keeps failing doesn't cause a rewrite.)
    else if (!now.error && now.updated !== before.updated && !(Date.parse(now.updated) - Date.parse(before.updated) < REFRESH_HOURS * 36e5)) changed = true;
}
if (previous && previous.vendors && Object.keys(prevVendors).some(k => !(k in snapshot.vendors))) changed = true;

if (changed) {
    writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + "\n");
    console.log(`Wrote ${outPath}`);
} else {
    console.log("No status changes, and the last check times are recent; data.json left as is.");
}

function safeParse(text) {
    try { return JSON.parse(text); } catch { return null; }
}
