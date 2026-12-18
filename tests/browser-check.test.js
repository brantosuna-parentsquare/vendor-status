import { test } from "node:test";
import assert from "node:assert/strict";
import { detectBrowser, checkBrowser, compareVersions, ROLLOUT_GRACE_DAYS } from "../js/browser-check.js";

const UA = {
    chromeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36",
    edgeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0",
    firefoxMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0",
    safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
    safariIphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
    chromeIphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.8100.20 Mobile/15E148 Safari/604.1",
    opera: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36 OPR/112.0.0.0",
};
const daysAgo = d => new Date(Date.now() - d * 864e5).toISOString().slice(0, 10);
const old = daysAgo(30);
const LATEST = {
    chrome: { win: { version: "160.0.8195.45", since: old }, mac: { version: "160.0.8195.45", since: old }, ios: { version: "160.0.8195.43", since: old } },
    edge: { win: { version: "160.0.3100.10", since: daysAgo(2) } },
    firefox: { mac: { version: "146.0.1", since: old } },
    safari: { "26": { version: "26.2", since: old }, "18": { version: "18.6", since: old } },
};
const chromeBrands = v => [{ brand: "Chromium", version: v }, { brand: "Google Chrome", version: v }, { brand: "Not_A Brand", version: "99.0.0.0" }];

test("compareVersions", () => {
    assert.equal(compareVersions("160.0.8195.45", "160.0.8195.9"), 1);
    assert.equal(compareVersions("159", "160.0"), -1);
    assert.equal(compareVersions("26.1", "26.1.0"), 0);
});

test("detects browsers, using the full version list when Chrome or Edge has one", () => {
    assert.deepEqual(detectBrowser(UA.chromeWin, chromeBrands("160.0.8195.20")), { key: "chrome", name: "Chrome", version: "160.0.8195.20", precision: 4, platform: "win", mobile: false });
    const reduced = detectBrowser(UA.chromeWin);
    assert.equal(reduced.precision, 1);   // "160.0.0.0": only the major is real
    assert.equal(detectBrowser(UA.edgeWin).key, "edge");
    assert.equal(detectBrowser(UA.firefoxMac).key, "firefox");
    assert.equal(detectBrowser(UA.safariMac).key, "safari");
    assert.equal(detectBrowser(UA.safariIphone).platform, "ios");
    assert.equal(detectBrowser(UA.chromeIphone).key, "chrome");
    assert.equal(detectBrowser(UA.opera).key, null);
    assert.equal(detectBrowser(UA.opera).name, "Opera");
});

test("Chrome: current, small update, one behind, well behind", () => {
    const at = v => checkBrowser(detectBrowser(UA.chromeWin, chromeBrands(v)), LATEST);
    assert.equal(at("160.0.8195.45").level, "current");
    const minor = at("160.0.8195.20");
    assert.equal(minor.level, "minor");
    assert.match(minor.text, /restart Chrome/);
    assert.match(minor.how, /About Google Chrome/);
    assert.equal(at("159.0.8154.112").level, "update");
    assert.equal(at("157.0.1.1").level, "outdated");
    assert.equal(at("161.0.1.1").level, "current");   // beta / dev is ahead
});

test("a point update gets a few days to roll out too", () => {
    const fresh = { chrome: { win: { version: "160.0.8195.45", since: daysAgo(1) } } };
    assert.equal(checkBrowser(detectBrowser(UA.chromeWin, chromeBrands("160.0.8195.20")), fresh).level, "rolling");
});

test("reduced user agent: only the major version is compared", () => {
    assert.equal(checkBrowser(detectBrowser(UA.chromeWin), LATEST).level, "current");
});

test(`a new major version gets ${ROLLOUT_GRACE_DAYS} days to roll out`, () => {
    const r = checkBrowser(detectBrowser(UA.edgeWin), LATEST);   // Edge 160 came out 2 days ago
    assert.equal(r.level, "rolling");
    assert.match(r.text, /rolling out/);
});

test("Firefox compares by major version (its user agent hides point releases)", () => {
    assert.equal(checkBrowser(detectBrowser(UA.firefoxMac), LATEST).level, "current");
});

test("Safari: behind within its version is an update; an older major needs a system update", () => {
    const mac = checkBrowser(detectBrowser(UA.safariMac), LATEST);
    assert.equal(mac.level, "update");
    assert.match(mac.how, /Software Update/);
    const phone = checkBrowser(detectBrowser(UA.safariIphone), LATEST);
    assert.equal(phone.level, "minor");
    assert.match(phone.text, /Safari 26 comes with a newer macOS \/ iOS/);
});

test("iPhone Chrome is compared with the iOS release", () => {
    const r = checkBrowser(detectBrowser(UA.chromeIphone), LATEST);
    assert.equal(r.level, "outdated");
    assert.equal(r.how, "the App Store");
});

test("unknown browser or missing data: says it couldn't check", () => {
    assert.equal(checkBrowser(detectBrowser(UA.opera), LATEST).level, "unknown");
    assert.equal(checkBrowser(detectBrowser(UA.firefoxMac), null).level, "unknown");
    assert.equal(checkBrowser(detectBrowser(UA.safariMac), { safari: {} }).level, "unknown");
});
