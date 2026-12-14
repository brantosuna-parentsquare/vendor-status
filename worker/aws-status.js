// Cloudflare Worker: relays the AWS Health Dashboard's open-events feed to the
// dashboard page with CORS headers, since AWS doesn't let browsers read it directly.
//
// It fetches one fixed URL and nothing else, so it can't be used as an open proxy.
// AWS serves the feed as UTF-16; the Worker returns it as plain UTF-8 JSON.
// Responses are cached at Cloudflare's edge for CACHE_SECONDS.
// Setup steps: see worker/README.md.

const AWS_FEED = "https://health.aws.amazon.com/public/currentevents";
const CACHE_SECONDS = 60;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

// Decode bytes that may be UTF-16 (LE or BE, with a BOM) or UTF-8.
function decode(buf) {
  const b = new Uint8Array(buf);
  const le = b[0] === 0xff && b[1] === 0xfe;
  const be = b[0] === 0xfe && b[1] === 0xff;
  if (!le && !be) return new TextDecoder("utf-8").decode(b).replace(/^﻿/, "");
  let out = "";
  const CHUNK = 8192;
  for (let i = 2; i + 1 < b.length; i += CHUNK * 2) {
    const codes = [];
    for (let j = i; j + 1 < b.length && j < i + CHUNK * 2; j += 2) {
      codes.push(le ? b[j] | (b[j + 1] << 8) : (b[j] << 8) | b[j + 1]);
    }
    out += String.fromCharCode(...codes);
  }
  return out;
}

function json(body, status, extra = {}) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...CORS, ...extra },
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "GET") return json('{"error":"method not allowed"}', 405);

    // One cache entry regardless of query string (the page adds ?t=... to bust browser caches).
    const cacheKey = new Request(new URL("/", request.url).toString());
    const cache = caches.default;
    const hit = await cache.match(cacheKey);
    if (hit) return hit;

    let upstream;
    try {
      upstream = await fetch(AWS_FEED, {
        headers: { "User-Agent": "vendor-status-dashboard (Cloudflare Worker)", "Accept": "application/json" },
      });
    } catch (err) {
      return json(JSON.stringify({ error: "upstream fetch failed" }), 502);
    }
    if (!upstream.ok) return json(JSON.stringify({ error: `upstream HTTP ${upstream.status}` }), 502);

    let events;
    try {
      events = JSON.parse(decode(await upstream.arrayBuffer()));
    } catch (err) {
      return json(JSON.stringify({ error: "upstream returned invalid JSON" }), 502);
    }
    if (!Array.isArray(events)) return json(JSON.stringify({ error: "unexpected feed format" }), 502);

    const res = json(JSON.stringify(events), 200, { "Cache-Control": `public, max-age=${CACHE_SECONDS}` });
    ctx.waitUntil(cache.put(cacheKey, res.clone()));
    return res;
  },
};
