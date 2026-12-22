# Vendor Health Dashboard

A single-page dashboard (`index.html`, served by GitHub Pages) showing the status of the vendors we depend on.

- The page reads each vendor's status **live** in the browser every 5 minutes, and right away when you come back to the tab.
- When a live check fails, the page uses the **Cloudflare Worker's** snapshot (`worker/`), which checks every vendor every 5 minutes and also sends the **Slack alerts**. See [`worker/README.md`](worker/README.md).
- When the Worker can't be reached either, the page uses `data.json`, a backup written hourly by `.github/workflows/fetch-status.yml` (only committed when something changed, or every 6 hours to refresh the check times).
- Tiles say when their data was last checked, with a warning when it's more than 30 minutes old. Hover that text to see which of the three sources it came from. The banner is only green when every vendor could be checked.
- **`vendors.json` is the single list of vendors.** The page, the Worker and the workflow all read it.
- **`js/feeds.js` holds the feed readers and status rules**, shared by all three.
- **Your connection**: a "Run speed test" button at the bottom of the page measures download, upload, latency and jitter from the viewer's browser to Cloudflare's network (or M-Lab's, as a backup when Cloudflare is down), so they can tell whether a slow vendor is really their own internet. See [Speed test](#speed-test).
- Click a tile to show only that vendor's incidents. Upcoming maintenance from Statuspage vendors is listed beside the history on wide screens (below it on narrow ones).

## Files

| File | What it is |
|---|---|
| `index.html` | The page layout |
| `js/app.js` | The page's behaviour: loading, tiles, history, alerts |
| `js/summary.js` | The summary line in the banner |
| `js/feeds.js` | Feed readers and status rules (shared) |
| `js/speedtest.js` | The "Your connection" speed test panel |
| `js/browser-check.js` | The browser update check in that panel |
| `browsers.json` | Latest browser versions, refreshed by the **Browser Versions** workflow |
| `vendor/` | The speed test engines (Cloudflare and M-Lab), copied in |
| `css/app.css` | Built styles. Don't edit: change `css/input.css` or the classes in the HTML/JS, and the **Build CSS** workflow rebuilds it |
| `worker/` | The Cloudflare Worker |
| `scripts/` | The backup script and the `vendors.json` check |
| `tests/` | Tests, run with `npm test` (no network needed) |

## Speed test

The **Your connection** panel (`js/speedtest.js`) measures download, upload, latency and jitter from the viewer's browser, then gives a one-line verdict: fine, usable but not great, or slow. The limits are in `LIMITS` in `js/speedtest.js`. It only runs when someone clicks **Run speed test**, and the test code is only downloaded then.

**Cloudflare (default).** Cloudflare's open-source engine, [`@cloudflare/speedtest`](https://github.com/cloudflare/speedtest) (MIT), against `speed.cloudflare.com`. No account or key.

- It steps up file sizes and stops once requests take over a second, so a slow connection uses little data and a fast one uses up to about 190 MB. The steps are `MEASUREMENTS`. It's capped at a minute and can be stopped early.
- Results aren't saved or sent anywhere (Cloudflare's results log is off). They're only on screen: reloading the page or opening a new tab starts blank, and a result left on screen clears after 30 minutes (`RESULT_TTL_MIN`).

**M-Lab (backup).** [M-Lab](https://www.measurementlab.net/)'s ndt7 test, [`@m-lab/ndt7`](https://github.com/m-lab/ndt7-js) (Apache-2.0), the test behind Google's speed test. It's offered instead of Cloudflare when:

- the dashboard shows Cloudflare with a **partial or major outage** (rank 3 or higher, `CLOUDFLARE_UNTRUSTED_RANK`), because Cloudflare's own test would then make the viewer's connection look slow. A "Use Cloudflare anyway" button is offered too. Minor "degraded" Cloudflare incidents don't count.
- Cloudflare's test servers can't be reached or its test fails to load.

M-Lab publishes every test result, including the viewer's IP address, as open data ([privacy policy](https://www.measurementlab.net/privacy/)), and its client refuses to run until the user accepts that. So the backup never starts on its own: the panel explains why and shows **Accept and run backup test**. It takes about 20 seconds (10 s download, 10 s upload). Its latency is the server's minimum TCP round-trip time and its jitter is the TCP RTT variation, so they're close to, but not the same as, Cloudflare's figures. If both fail, the panel says the viewer is probably offline or on a network that blocks speed tests.

Neither is Speedtest.net: an embedded Ookla test needs a paid plan.

Both engines are copied in so the page doesn't depend on a CDN:

| Folder | Package | Version | To update |
|---|---|---|---|
| `vendor/cloudflare-speedtest/` | `@cloudflare/speedtest` | 1.17.0 | `npm pack @cloudflare/speedtest`, copy `dist/speedtest.js` and `LICENSE` |
| `vendor/mlab-ndt7/` | `@m-lab/ndt7` | 0.1.5 | `npm pack @m-lab/ndt7`, copy `src/ndt7.js`, `src/ndt7-download-worker.js`, `src/ndt7-upload-worker.js` and `LICENSE` |

## Browser check

Below the speed test, the **Your connection** panel says whether the viewer's browser is up to date, because an old browser, or one with an update waiting for a restart, can make a vendor's site look broken. It runs on page load (`js/browser-check.js`).

- A page can't see that an update is downloaded and waiting. It reads which browser and version is running and compares it with `browsers.json`.
- `browsers.json` holds the latest stable Chrome, Edge and Firefox for each platform. The **Browser Versions** workflow refreshes it every 6 hours with `scripts/browser-versions.mjs`, from Google's Version History API, Microsoft's Edge update feed and Mozilla's product-details. A source that fails keeps its previous values.
- How exact it is depends on the browser. Chrome and Edge report their full version, so a point update waiting for a restart is caught. Firefox only gives its major version.
- Results: up to date (green), a small update or a new version rolling out (blue), one major version behind (amber, "update and restart recommended"), two or more behind (red). Each non-green result says how to update, for example "⋮ menu > Help > About Google Chrome".
- New releases roll out over days, so being behind isn't flagged straight away: 7 days for a new major version (`ROLLOUT_GRACE_DAYS`) and 3 days for a point update (`MINOR_GRACE_DAYS`), counted from when the workflow first saw it.
- **Safari** isn't compared: there's no public feed of its latest version, and it only updates with macOS / iOS. Safari users get a blue tip to keep the system updated, with where to find Software Update.
- Brave is compared by its Chromium version. Other browsers (Opera, Vivaldi, Samsung Internet and so on) show "couldn't check".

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
