import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs scripts/snapshot.mjs against a vendor with an unreachable URL (fails fast, no network needed)
test("snapshot keeps the old good copy when a vendor fails, and skips writing when nothing changed", () => {
    const dir = mkdtempSync(join(tmpdir(), "snap-"));
    const vendors = join(dir, "vendors.json"), out = join(dir, "data.json");
    writeFileSync(vendors, JSON.stringify([{ name: "X", key: "x", type: "statuspage", url: "http://127.0.0.1:9" }]));
    const good = { updated: "2026-01-01T00:00:00Z", vendors: { x: { indicator: "none", components: [], incidents: [], maintenances: [], updated: "2026-01-01T00:00:00Z" } } };
    writeFileSync(out, JSON.stringify(good));
    const before = statSync(out).mtimeMs;
    const log = execFileSync(process.execPath, ["scripts/snapshot.mjs", vendors, out], { encoding: "utf8" });
    assert.match(log, /No status changes/);
    assert.equal(statSync(out).mtimeMs, before);
    assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), good);
});
