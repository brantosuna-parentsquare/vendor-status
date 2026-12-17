import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, openIncidents, OLDER_AFTER_DAYS } from "../js/feeds.js";

const now = new Date().toISOString();
const daysAgo = d => new Date(Date.now() - d * 24 * 3600e3).toISOString();
const old = daysAgo(OLDER_AFTER_DAYS + 20);   // e.g. a month-old incident

test("Cloudflare: a month-old minor incident is set aside and the tile is Operational", () => {
    const cf = { name: "Cloudflare", key: "cloudflare", type: "statuspage", url: "https://cf.test", components: false };
    const r = evaluate(cf, {
        indicator: "minor", description: "Minor Service Outage", updated: now, components: [], maintenances: [],
        incidents: [{ id: "w", name: "Workers changes not producing events", status: "identified", impact: "minor", time: old, components: [] }],
    }, "live");
    assert.equal(r.rank, 0);
    assert.equal(r.status, "Operational");
    assert.deepEqual(r.incidents, []);
    assert.deepEqual(openIncidents(r), []);
    assert.deepEqual(r.olderIncidents.map(i => i.title), ["Workers changes not producing events"]);
});

test("statuspage: a recent minor incident still counts next to an older one", () => {
    const v = { name: "X", key: "x", type: "statuspage", url: "https://x.test" };
    const r = evaluate(v, {
        indicator: "minor", description: "Minor Service Outage", updated: now, maintenances: [],
        components: [
            { name: "Webhooks", status: "degraded_performance", group: false },
            { name: "API", status: "degraded_performance", group: false },
        ],
        incidents: [
            { id: "a", name: "Old webhook delays", status: "monitoring", impact: "minor", time: old, components: ["Webhooks"] },
            { id: "b", name: "API errors", status: "investigating", impact: "minor", time: now, components: ["API"] },
        ],
    }, "live");
    assert.equal(r.rank, 2);
    assert.deepEqual(r.incidents.map(i => i.title), ["API errors"]);
    assert.deepEqual(r.olderIncidents.map(i => i.title), ["Old webhook delays"]);
    assert.deepEqual(r.affected, ["API"]);   // the component only the older incident lists is set aside
});

test("statuspage: major outages always count, however old", () => {
    const v = { name: "X", key: "x", type: "statuspage", url: "https://x.test" };
    const critical = evaluate(v, {
        indicator: "critical", description: "Major Outage", updated: now, components: [], maintenances: [],
        incidents: [{ id: "a", name: "Long outage", status: "identified", impact: "critical", time: old, components: [] }],
    }, "live");
    assert.equal(critical.rank, 4);
    assert.equal(critical.olderIncidents.length, 0);

    // A "minor" incident that lists a component in major outage counts as major.
    const viaComponent = evaluate(v, {
        indicator: "major", description: "Partial Outage", updated: now, maintenances: [],
        components: [{ name: "API", status: "major_outage", group: false }],
        incidents: [{ id: "a", name: "API down", status: "identified", impact: "minor", time: old, components: ["API"] }],
    }, "live");
    assert.equal(viaComponent.rank, 4);
    assert.equal(viaComponent.olderIncidents.length, 0);
});

test("incidents just under the cutoff still count", () => {
    const v = { name: "X", key: "x", type: "statuspage", url: "https://x.test", components: false };
    const r = evaluate(v, {
        indicator: "minor", description: "Minor", updated: now, components: [], maintenances: [],
        incidents: [{ id: "a", name: "Recent-ish", status: "identified", impact: "minor", time: daysAgo(OLDER_AFTER_DAYS - 1), components: [] }],
    }, "live");
    assert.equal(r.rank, 2);
    assert.equal(r.olderIncidents.length, 0);
});

test("Slack, Google and AWS set aside older non-major items too", () => {
    const s = { name: "Slack", key: "slack", type: "slack", url: "https://s.test" };
    const sl = evaluate(s, { status: "active", updated: now, incidents: [
        { id: 1, title: "Old notice", type: "notice", status: "active", time: old, services: [] },
        { id: 2, title: "Old outage", type: "outage", status: "active", time: old, services: ["Calls"] },
    ] }, "live");
    assert.equal(sl.rank, 4);
    assert.deepEqual(sl.incidents.map(i => i.title), ["Old outage"]);
    assert.deepEqual(sl.olderIncidents.map(i => i.title), ["Old notice"]);

    const g = { name: "Google Cloud", key: "gcp", type: "gcp", url: "https://g.test" };
    const gc = evaluate(g, { updated: now, incidents: [
        { id: 1, title: "Old disruption", begin: old, end: null, impact: "SERVICE_DISRUPTION", products: ["GKE"] },
        { id: 2, title: "Old outage", begin: old, end: null, impact: "SERVICE_OUTAGE", products: ["BigQuery"] },
    ] }, "live");
    assert.equal(gc.rank, 4);
    assert.deepEqual(gc.affected, ["BigQuery"]);
    assert.deepEqual(gc.olderIncidents.map(i => i.title), ["Old disruption"]);

    const a = { name: "AWS", key: "aws", type: "aws", url: "https://a.test" };
    const aws = evaluate(a, { updated: now, events: [
        { service: "ec2-us-east-1", service_name: "Amazon EC2", region_name: "N. Virginia", status: 3,
          summary: "Old disruption", date: String(Math.floor(new Date(old).getTime() / 1000)) },
    ] }, "live");
    assert.equal(aws.rank, 0);
    assert.equal(aws.olderIncidents.length, 1);
});
