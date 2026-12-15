import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluate, textLocation } from "../js/feeds.js";

const now = new Date().toISOString();
const soon = new Date(Date.now() + 3600e3).toISOString();
const cf = { name: "Cloudflare", key: "cloudflare", type: "statuspage", url: "https://cf.test", components: false };

const cfData = {
    indicator: "minor", description: "Partially Degraded Service", updated: now,
    components: [
        { name: "Seoul, South Korea - (ICN)", status: "partial_outage", group: false },
        { name: "Luoyang Beijiao, China - (LYA)", status: "major_outage", group: false },
    ],
    incidents: [
        { id: "a", name: "Network Performance Issues in Luoyang Beijiao, China", status: "investigating", impact: "minor", time: now, components: ["Luoyang Beijiao, China - (LYA)"] },
        { id: "b", name: "Degraded performance in EU region", status: "identified", impact: "major", time: now, components: [] },
        { id: "c", name: "Issues in Seoul", status: "monitoring", impact: "minor", time: now, components: ["Seoul, South Korea - (ICN)", "Ashburn, VA, United States - (IAD)"] },
    ],
    maintenances: [
        { id: "m1", name: "ICN (Seoul) on 2026-12-16", status: "scheduled", start: soon, components: ["Seoul, South Korea - (ICN)"] },
        { id: "m2", name: "IAD (Ashburn) on 2026-12-16", status: "scheduled", start: soon, components: ["Ashburn, VA, United States - (IAD)"] },
    ],
};

test("Cloudflare: overseas data centers and incidents are hidden; status comes from what's left", () => {
    const r = evaluate(cf, cfData, "live");
    assert.deepEqual(r.incidents.map(i => i.title), ["Issues in Seoul"]);   // also lists a US data center
    assert.deepEqual(r.maintenance.map(m => m.title), ["IAD (Ashburn) on 2026-12-16"]);
    assert.equal(r.rank, 2);
    assert.equal(r.status, "Degraded Service");
});

test("Cloudflare: nothing left in the US means Operational, even though the page says degraded", () => {
    const data = { ...cfData, incidents: cfData.incidents.slice(0, 2), maintenances: [] };
    const r = evaluate(cf, data, "live");
    assert.equal(r.rank, 0);
    assert.equal(r.incidents.length, 0);
});

test("all_regions: true shows everything as before", () => {
    const r = evaluate({ ...cf, all_regions: true }, cfData, "live");
    assert.equal(r.incidents.length, 3);
    assert.equal(r.status, "Partially Degraded Service");
});

test("components are filtered when the vendor uses them", () => {
    const v = { name: "X", key: "x", type: "statuspage", url: "https://x.test" };
    const data = { ...cfData, incidents: [], maintenances: [], components: [...cfData.components, { name: "Dallas, TX, United States - (DFW)", status: "degraded_performance", group: false }] };
    const r = evaluate(v, data, "live");
    assert.deepEqual(r.affected, ["Dallas, TX, United States - (DFW)"]);
    assert.equal(r.status, "Degraded Performance");
});

test("vendors with nothing regional keep the page's overall status", () => {
    const v = { name: "Y", key: "y", type: "statuspage", url: "https://y.test" };
    const r = evaluate(v, { indicator: "major", description: "Partial System Outage", components: [], incidents: [], maintenances: [], updated: now }, "live");
    assert.equal(r.rank, 3);
    assert.equal(r.status, "Partial System Outage");
});

test("Google: by location, then by title; AWS: US regions and global only; Slack: by title", () => {
    const g = { name: "Google Cloud", key: "gcp", type: "gcp", url: "https://g.test" };
    const r = evaluate(g, { updated: now, incidents: [
        { id: 1, title: "Outage", begin: now, end: null, impact: "SERVICE_OUTAGE", locations: ["asia-northeast3"], products: ["GKE"] },
        { id: 2, title: "Errors", begin: now, end: null, impact: "SERVICE_DISRUPTION", locations: ["us-central1", "europe-west1"], products: ["BigQuery"] },
        { id: 3, title: "Gmail delays in Japan", begin: now, end: null, impact: "SERVICE_OUTAGE", locations: [], products: ["Gmail"] },
        { id: 4, title: "Global login errors", begin: now, end: null, impact: "SERVICE_DISRUPTION", products: ["IAM"] },
    ] }, "live");
    assert.deepEqual(r.incidents.map(i => i.title), ["Errors", "Global login errors"]);
    assert.equal(r.rank, 3);

    const a = { name: "AWS", key: "aws", type: "aws", url: "https://a.test" };
    const t = String(Math.floor(Date.now() / 1000));
    const aws = evaluate(a, { updated: now, events: [
        { service: "multipleservices-me-central-1", service_name: "Multiple services", region_name: "UAE", status: 3, summary: "Region Availability", date: t },
        { service: "ec2-us-west-2", service_name: "Amazon EC2", region_name: "Oregon", status: 2, summary: "Errors", date: t },
        { service: "iam", service_name: "IAM", status: 1, summary: "Info", date: t },
    ] }, "live");
    assert.equal(aws.rank, 2);
    assert.equal(aws.incidents.length, 2);

    const s = { name: "Slack", key: "slack", type: "slack", url: "https://s.test" };
    const sl = evaluate(s, { status: "active", updated: now, incidents: [
        { id: 1, title: "Connectivity issues for users in India", type: "outage", status: "active", time: now, services: [] },
    ] }, "live");
    assert.equal(sl.rank, 0);
});

test("text hints", () => {
    assert.equal(textLocation("Elevated R2 error rates in Eastern North America region"), "us");
    assert.equal(textLocation("Delays for users in the UK and US"), "us");
    assert.equal(textLocation("Outage in New Mexico"), null);
    assert.equal(textLocation("Let us know"), null);
    assert.equal(textLocation("Phone issues in China Region"), "abroad");
    assert.equal(textLocation("Network Maintenance in Chennai Datacenter"), "abroad");
});
