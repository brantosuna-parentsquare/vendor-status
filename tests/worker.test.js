import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { changes, slackLine, checkAll } from "../worker/status-relay.js";
import { mockFetch } from "./fixtures.js";

function fakeKV() {
    const store = new Map();
    let writes = 0;
    return {
        async get(k, type) { const v = store.get(k); return v == null ? null : type === "json" ? JSON.parse(v) : v; },
        async put(k, v) { writes++; store.set(k, v); },
        get writes() { return writes; },
    };
}

test("alert rules: worse, recovered, ignore errors and small changes", () => {
    const r = (key, rank) => ({ key, rank, name: key, url: "https://x", status: "S", affected: [], incidents: [] });
    const list = changes([r("a", 3), r("b", 0), r("c", -1), r("d", 1), r("e", 2)], { a: 0, b: 4, c: 0, d: 0, e: 3 });
    assert.deepEqual(list.map(x => `${x.r.key}:${x.kind}`), ["a:worse", "b:recovered"]);
    assert.match(slackLine(list[0]), /<https:\/\/x\|a>/);
});

test("scheduled check stores one snapshot per run and posts to Slack on a change", async () => {
    const kv = fakeKV();
    const env = { STATE: kv, SLACK_WEBHOOK_URL: "https://hooks.slack.test/x", DASHBOARD_URL: "https://dash.test/" };

    mockFetch({});                       // first run: everything fails
    await checkAll(env);
    assert.equal(kv.writes, 1);

    const calls = mockFetch({            // second run: ParentSquare reports a major outage
        "https://status.parentsquare.com/api/v2/summary.json": {
            status: { indicator: "major" }, components: [{ name: "Messaging", status: "major_outage" }],
            incidents: [{ id: "i", name: "Messages delayed", status: "investigating", created_at: new Date().toISOString() }],
        },
    });
    await checkAll(env);
    assert.equal(kv.writes, 2);
    assert.equal(calls.filter(c => c.init.method === "POST").length, 0, "no alert from an error -> issue change");

    // third run: recovers. Before was rank 4, now operational -> one alert
    const third = mockFetch({
        "https://status.parentsquare.com/api/v2/summary.json": { status: { indicator: "none" }, components: [], incidents: [] },
    });
    await checkAll(env);
    const posts = third.filter(c => c.init.method === "POST");
    assert.equal(posts.length, 1);
    assert.match(JSON.parse(posts[0].init.body).text, /ParentSquare.*recovered/);

    // GET /status serves the snapshot
    const res = await worker.fetch(new Request("https://w.test/status"), env, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Access-Control-Allow-Origin"), "*");
    const snap = await res.json();
    assert.equal(snap.ranks.parentsquare, 0);
    // vendors that failed keep no data (never had good data) but are present
    assert.ok(snap.vendors.slack.error);
});

test("unknown paths 404 and POST is refused", async () => {
    const env = { STATE: fakeKV() };
    assert.equal((await worker.fetch(new Request("https://w.test/anything"), env, {})).status, 404);
    assert.equal((await worker.fetch(new Request("https://w.test/", { method: "POST" }), env, {})).status, 405);
    assert.equal((await worker.fetch(new Request("https://w.test/status"), env, {})).status, 503);
});
