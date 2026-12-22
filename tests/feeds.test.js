import { test } from "node:test";
import assert from "node:assert/strict";
import { readFeed, readAll, evaluate, openIncidents } from "../js/feeds.js";
import { VENDORS, mockFetch } from "./fixtures.js";

const byKey = k => VENDORS.find(v => v.key === k);

test("statuspage: worst component wins, trailing slash ignored, history and maintenance split", async () => {
    const calls = mockFetch();
    const data = await readFeed(byKey("acme"));
    assert.ok(calls.every(c => !c.url.includes("//api")), "no double slash");
    const r = evaluate(byKey("acme"), data, "live");
    assert.equal(r.rank, 3);
    assert.equal(r.status, "Partial Outage");
    assert.deepEqual(r.affected, ["API"]);             // grouped components are hidden
    assert.deepEqual(r.incidents.map(i => i.title).sort(), ["API errors", "Old login issue"]);
    assert.equal(r.incidents[0].url.startsWith("https://status.acme.test/incidents/"), true);
    assert.deepEqual(r.maintenance.map(m => m.title), ["DB upgrade"]);   // 30 days out is dropped
    assert.equal(openIncidents(r)[0].title, "API errors");
});

test("statuspage with components:false uses only the overall status; missing incidents.json is fine", async () => {
    mockFetch();
    const r = evaluate(byKey("calm"), await readFeed(byKey("calm")), "live");
    assert.equal(r.rank, 0);
    assert.equal(r.status, "Operational");
});

test("slack, gcp and aws", async () => {
    mockFetch();
    const slack = evaluate(byKey("slack"), await readFeed(byKey("slack")), "live");
    assert.equal(slack.rank, 2);
    assert.deepEqual(slack.affected, ["Huddles"]);

    const gcp = evaluate(byKey("gcp"), await readFeed(byKey("gcp")), "live");
    assert.equal(gcp.rank, 4);
    assert.deepEqual(gcp.affected, ["BigQuery"]);
    assert.equal(gcp.incidents.length, 1);              // 20-day-old one is outside history
    assert.equal(gcp.incidents[0].url, "https://gcp.test/incidents/g1");

    // UTF-16 decoding and the regions filter (the eu-west-1 outage doesn't count)
    const aws = evaluate(byKey("aws"), await readFeed(byKey("aws")), "live");
    assert.equal(aws.rank, 2);
    assert.deepEqual(aws.affected, ["Amazon EC2 (N. Virginia)"]);
});

test("aws through the proxy when asked", async () => {
    const calls = mockFetch({ "https://relay.test/": [] });
    const r = evaluate(byKey("aws"), await readFeed(byKey("aws"), { useProxy: true }), "live");
    assert.equal(r.rank, 0);
    assert.equal(calls[0].url, "https://relay.test/");
});

test("errors become Couldn't check tiles, not exceptions", async () => {
    mockFetch({});
    const snap = await readAll(VENDORS);
    for (const v of VENDORS) {
        assert.ok(snap.vendors[v.key].error, v.key);
        assert.equal(evaluate(v, snap.vendors[v.key], "relay").rank, -1);
    }
    assert.equal(evaluate(byKey("acme"), { unexpected: true }, "backup").rank, -1);
    assert.equal(evaluate(byKey("acme"), undefined, "backup").rank, -1);
});
