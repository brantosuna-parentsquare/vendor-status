// Fake vendor feeds, served by a stand-in for fetch(), so tests run without the network.
const hoursAgo = h => new Date(Date.now() - h * 3600e3).toISOString();
const hoursAhead = h => new Date(Date.now() + h * 3600e3).toISOString();

export const VENDORS = [
    { name: "Acme", key: "acme", type: "statuspage", url: "https://status.acme.test/" },
    { name: "Calm", key: "calm", type: "statuspage", url: "https://status.calm.test", components: false },
    { name: "Slack", key: "slack", type: "slack", url: "https://slack-status.test", api: "https://slack-status.test/api" },
    { name: "Google Cloud", key: "gcp", type: "gcp", url: "https://gcp.test", api: "https://gcp.test/incidents.json" },
    { name: "AWS", key: "aws", type: "aws", url: "https://aws.test/status", api: "https://aws.test/currentevents", proxy: "https://relay.test/", regions: ["us-east-1"] },
];

export function feeds() {
    return {
        "https://status.acme.test/api/v2/summary.json": {
            status: { indicator: "minor", description: "Minor Service Outage" },
            components: [
                { name: "API", status: "partial_outage", group: false },
                { name: "Web", status: "operational" },
                { name: "Group", status: "degraded_performance", group: true },
            ],
            incidents: [{ id: "inc1", name: "API errors", status: "investigating", created_at: hoursAgo(1) }],
            scheduled_maintenances: [
                { id: "m1", name: "DB upgrade", status: "scheduled", scheduled_for: hoursAhead(24), scheduled_until: hoursAhead(26) },
                { id: "m2", name: "Far future", status: "scheduled", scheduled_for: hoursAhead(24 * 30) },
            ],
        },
        "https://status.acme.test/api/v2/incidents.json": {
            incidents: [
                { id: "inc0", name: "Old login issue", status: "resolved", created_at: hoursAgo(48) },
                { id: "incX", name: "Ancient", status: "resolved", created_at: hoursAgo(24 * 30) },
            ],
        },
        "https://status.calm.test/api/v2/summary.json": {
            status: { indicator: "none", description: "All Systems Operational" },
            components: [{ name: "Some DC", status: "major_outage" }],
            incidents: [], scheduled_maintenances: [],
        },
        // calm's incidents.json is missing: a failed second call must not break the vendor
        "https://slack-status.test/api": {
            status: "active",
            active_incidents: [{ id: 1, title: "Huddles failing", type: "incident", status: "active", url: "https://slack-status.test/1", date_created: hoursAgo(2), services: ["Huddles"] }],
        },
        "https://gcp.test/incidents.json": [
            { id: "g1", external_desc: "BigQuery errors", begin: hoursAgo(3), end: null, status_impact: "SERVICE_OUTAGE", uri: "incidents/g1", affected_products: [{ title: "BigQuery" }] },
            { id: "g2", external_desc: "Old", begin: hoursAgo(24 * 20), end: hoursAgo(24 * 19), status_impact: "SERVICE_DISRUPTION" },
        ],
        // AWS serves UTF-16LE with a BOM
        "https://aws.test/currentevents": utf16le(JSON.stringify([
            { service: "ec2-us-east-1", service_name: "Amazon EC2", region_name: "N. Virginia", status: "2", summary: "Increased errors", date: String(Math.floor(Date.now() / 1000) - 600) },
            { service: "ec2-eu-west-1", service_name: "Amazon EC2", region_name: "Ireland", status: "3", summary: "Outage elsewhere", date: String(Math.floor(Date.now() / 1000) - 600) },
        ])),
    };
}

function utf16le(text) {
    const out = new Uint8Array(2 + text.length * 2);
    out[0] = 0xff; out[1] = 0xfe;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); out[2 + i * 2] = c & 0xff; out[3 + i * 2] = c >> 8; }
    return out.buffer;
}

// Replaces global fetch. Unknown URLs return 404. Returns the list of requested URLs.
export function mockFetch(table = feeds()) {
    const calls = [];
    globalThis.fetch = async (url, init = {}) => {
        const u = String(url).replace(/[?&]t=\d+$/, "");
        calls.push({ url: u, init });
        if (u in table) {
            const body = table[u];
            const bytes = body instanceof ArrayBuffer ? body : new TextEncoder().encode(JSON.stringify(body)).buffer;
            return new Response(bytes, { status: 200 });
        }
        if (init.method === "POST") return new Response("ok", { status: 200 });
        return new Response("not found", { status: 404 });
    };
    return calls;
}
