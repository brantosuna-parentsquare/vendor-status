// Writes data.json: the backup copy of every vendor's status, used by the page only when both
// the live check and the Worker's snapshot fail. Run by the "Sync Vendor Status" workflow.
//
// Usage: node scripts/snapshot.mjs [vendors.json] [data.json]
// Leaves data.json untouched when nothing but timestamps changed, so the workflow
// doesn't commit a new copy every run.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { readAll } from "../js/feeds.js";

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

// Compare without the "updated" stamps; keep the old stamp for unchanged vendors.
const strip = d => JSON.stringify(d, (k, val) => (k === "updated" ? undefined : val));
let changed = !previous || !previous.vendors;
for (const v of vendors) {
    const before = prevVendors[v.key];
    if (before && strip(before) === strip(snapshot.vendors[v.key])) snapshot.vendors[v.key] = before;
    else changed = true;
}
if (previous && previous.vendors && Object.keys(prevVendors).some(k => !(k in snapshot.vendors))) changed = true;

if (changed) {
    writeFileSync(outPath, JSON.stringify(snapshot, null, 2) + "\n");
    console.log(`Wrote ${outPath}`);
} else {
    console.log("No status changes; data.json left as is.");
}

function safeParse(text) {
    try { return JSON.parse(text); } catch { return null; }
}
