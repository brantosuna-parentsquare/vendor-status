# PSQ Vendor Health Dashboard

A single-page dashboard (`index.html`, served by GitHub Pages) showing the status of the vendors we depend on.

- The page reads each vendor's status **live** in the browser every 5 minutes, and right away when you come back to the tab.
- When a live check fails, the page uses the **Cloudflare Worker's** snapshot (`worker/`), which checks every vendor every 5 minutes and also sends the **Slack alerts**. Those tiles say "via relay". See [`worker/README.md`](worker/README.md).
- When the Worker can't be reached either, the page uses `data.json`, a backup written hourly by `.github/workflows/fetch-status.yml` (only committed when something changed). Those tiles say "backup".
- **`vendors.json` is the single list of vendors.** The page, the Worker and the workflow all read it.
- **`js/feeds.js` holds the feed readers and status rules**, shared by all three.
- **Your connection**: a "Run speed test" button below the tiles measures download, upload, latency and jitter from the viewer's browser to Cloudflare's network, so they can tell whether a slow vendor is really their own internet. See [Speed test](#speed-test).
- Click a tile to show only that vendor's incidents. Upcoming maintenance from Statuspage vendors is listed beside the history on wide screens (below it on narrow ones).

## Files

| File | What it is |
|---|---|
| `index.html` | The page layout |
| `js/app.js` | The page's behaviour: loading, tiles, history, alerts |
| `js/feeds.js` | Feed readers and status rules (shared) |
| `js/speedtest.js` | The "Your connection" speed test panel |
| `vendor/cloudflare-speedtest/` | Cloudflare's speed test engine (MIT), copied in |
| `css/app.css` | Built styles. Don't edit: change `css/input.css` or the classes in the HTML/JS, and the **Build CSS** workflow rebuilds it |
| `worker/` | The Cloudflare Worker |
| `scripts/` | The backup script and the `vendors.json` check |
| `tests/` | Tests, run with `npm test` (no network needed) |

## Speed test

The **Your connection** panel (`js/speedtest.js`) runs Cloudflare's open-source speed test engine, [`@cloudflare/speedtest`](https://github.com/cloudflare/speedtest) (MIT), against `speed.cloudflare.com`. It needs no account or key.

- It only runs when someone clicks **Run speed test**, and the engine is only downloaded then. It takes up to a minute and can be stopped early.
- It shows download and upload (Mbps), latency and jitter (ms, measured while idle), then a one-line verdict: fine, usable but not great, or slow. The limits are in `LIMITS` in `js/speedtest.js`.
- The test steps up file sizes and stops once requests take over a second, so a slow connection uses little data and a fast one uses up to about 190 MB. The steps are `MEASUREMENTS` in `js/speedtest.js`.
- Results stay in the viewer's browser (the last one is shown again on the next visit). They aren't sent to Cloudflare's results log or anywhere else.
- A network that blocks `speed.cloudflare.com` gets a "Couldn't reach Cloudflare's test servers" message.

The engine is copied into `vendor/cloudflare-speedtest/` (version 1.17.0) so the page doesn't depend on a CDN. To update it: `npm pack @cloudflare/speedtest`, then copy `dist/speedtest.js` and `LICENSE` from the package over the files there.

## Add a vendor

Add one line to `vendors.json`:

```json
{ "name": "Atlassian", "key": "atlassian", "type": "statuspage", "url": "https://status.atlassian.com" }
```

| Field | Meaning |
|---|---|
| `name` | Label shown on the tile |
| `key` | Short unique id: lowercase, no spaces |
| `type` | How to read the status page (see below) |
| `url` | The vendor's public status page. Tiles and incidents link here |
| `api` | Only for `slack`, `gcp` and `aws`: the JSON endpoint |
| `proxy` | Optional, `aws` only. The URL of the Cloudflare Worker that relays the AWS feed. See [`worker/README.md`](worker/README.md) |
| `regions` | Optional, `aws` only. A list of region codes such as `["us-east-1", "us-west-2"]`. Only events in those regions (plus global services) count toward the tile. Leave it out to count every region |
| `all_regions` | Optional. The dashboard only shows outages in the **United States** (see below). Set to `true` to show every region for this vendor |
| `components` | Optional. Set to `false` to ignore per-component states and use only the page's overall status. Use this for pages with hundreds of components (e.g. Cloudflare's data centers) |

### United States only

The dashboard hides components, incidents and maintenance that only affect places outside the United States, such as a Cloudflare data center in Seoul or "Degraded performance in EU region". Anything global, or that names no place, is still shown. Slack alerts follow the same rule. How each vendor is filtered:

- **Statuspage**: by the affected components when they are data centers named like `Ashburn, VA, United States - (IAD)` (Cloudflare), otherwise by place names in the incident title. When something was hidden, the tile's status is worked out from what's left instead of the page's overall status.
- **Google Cloud / Workspace**: by the incident's listed locations (`us-…`, `us` and `global` count as US), otherwise by the title.
- **AWS**: by region. Without a `regions` list, only `us-…` regions and global services count.
- **Slack**: by the incident title.

To show every region again, set `ONLY_US = false` in `js/feeds.js`, or `"all_regions": true` on one vendor.

### Older minor incidents

An incident that is still open after 14 days and isn't a major outage (red) is set aside, like a month-old Cloudflare "degraded" incident. It doesn't color the tile, count in the tab title, or trigger desktop or Slack alerts. The incident history ends with a note such as "1 older minor incident hidden" and a **Show** button that lists them, dimmed. Major outages always count, however old. A minor incident that lists a component in major outage counts as major. Change the cutoff with `OLDER_AFTER_DAYS` in `js/feeds.js`.

Supported `type` values:

- **`statuspage`**: Atlassian Statuspage. Most vendor status pages run on it; look for "Powered by Atlassian Statuspage" in the page footer. Only `url` is needed.
- **`slack`**: Slack's status API.
- **`gcp`**: Google's `incidents.json` feed. Google Cloud and Google Workspace publish separate status pages in the same format, so both use this type with their own `url` and `api`:
  - Google Cloud: `url` `https://status.cloud.google.com`, `api` `https://status.cloud.google.com/incidents.json`
  - Google Workspace: `url` `https://www.google.com/appsstatus/dashboard`, `api` `https://www.google.com/appsstatus/dashboard/incidents.json`

- **`aws`**: the AWS Health Dashboard's open-events feed. `url` `https://health.aws.amazon.com/health/status`, `api` `https://health.aws.amazon.com/public/currentevents`. AWS doesn't let browsers read this feed from other sites, so the page reads it live through the Cloudflare Worker set in `proxy` ([setup steps](worker/README.md)). The feed lists only events that are still open, so resolved AWS events don't appear in the 7-day history.

A vendor on a different platform needs a new reader and evaluator in `js/feeds.js` (one place for the page, the Worker and the workflow), plus its type added to `scripts/check-vendors.sh`.

The new tile appears on the next page load. Merging the change to `main` also redeploys the Worker and refreshes `data.json`.

## Remove a vendor

Delete its line from `vendors.json`. The Worker and `data.json` drop it on the next deploy and sync.

Keep the file valid JSON: entries are separated by commas, and there's no comma after the last one.

## Checking the vendor list

Every change to `vendors.json` runs the **Check vendors.json** workflow, which fails with a clear message on invalid JSON, a missing field, a duplicate `key`, an unknown `type`, or a missing `api`. To run the same check locally: `scripts/check-vendors.sh` (needs `jq`).
