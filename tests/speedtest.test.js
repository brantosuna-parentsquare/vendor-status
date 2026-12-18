import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { verdict, verdictText, formatMbps, formatMs, MEASUREMENTS } from "../js/speedtest.js";

const Mbps = n => n * 1e6;

test("formatting", () => {
    assert.equal(formatMbps(Mbps(250.4)), "250");
    assert.equal(formatMbps(Mbps(42.37)), "42.4");
    assert.equal(formatMbps(Mbps(3.456)), "3.46");
    assert.equal(formatMbps(undefined), null);
    assert.equal(formatMs(23.6), "24");
    assert.equal(formatMs(4.24), "4.2");
    assert.equal(formatMs(NaN), null);
});

test("a fast, steady connection is good", () => {
    const v = verdict({ download: Mbps(300), upload: Mbps(40), latency: 12, jitter: 2 });
    assert.equal(v.level, "good");
    assert.match(verdictText(v), /looks fine/);
});

test("high latency or low upload is fair, and says which", () => {
    const v = verdict({ download: Mbps(80), upload: Mbps(3), latency: 140, jitter: 10 });
    assert.equal(v.level, "fair");
    assert.deepEqual(v.fair, ["up", "latency"]);
    assert.match(verdictText(v), /\(upload and latency\)/);
});

test("very slow download is poor, even if the rest is fine", () => {
    const v = verdict({ download: Mbps(2), upload: Mbps(20), latency: 30, jitter: 5 });
    assert.equal(v.level, "poor");
    assert.deepEqual(v.poor, ["down"]);
    assert.match(verdictText(v), /looks slow \(download\)/);
});

test("missing download or latency can't be judged; missing upload/jitter is ignored", () => {
    assert.equal(verdict({ latency: 20 }).level, "unknown");
    assert.equal(verdict({}).level, "unknown");
    assert.equal(verdict({ download: Mbps(100), latency: 20 }).level, "good");
});

test("the test sequence measures all four and stays light (no 100 MB+ files, no packet loss)", () => {
    const types = new Set(MEASUREMENTS.map(m => m.type));
    assert.deepEqual([...types].sort(), ["download", "latency", "upload"]);
    assert.ok(MEASUREMENTS.find(m => m.type === "latency" && m.numPackets >= 2), "jitter needs 2+ latency points");
    assert.ok(MEASUREMENTS.every(m => !m.bytes || m.bytes <= 25e6));
});

test("the vendored engine is present and turns off results logging when asked", () => {
    const src = readFileSync(new URL("../vendor/cloudflare-speedtest/speedtest.js", import.meta.url), "utf8");
    assert.match(src, /export \{ SpeedTestEngine as default \}/);
    assert.match(src, /const apiUrl = this\.config\.logAimApiUrl;\s*if \(!apiUrl/);
});
