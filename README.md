# PSQ Vendor Health Dashboard

A single-page dashboard (`index.html`, served by GitHub Pages) showing the status of the vendors we depend on.

- The page reads each vendor's status **live** in the browser every 5 minutes.
- `.github/workflows/fetch-status.yml` saves a backup copy to `data.json`. The page uses it for any vendor whose live check fails.
- **`vendors.json` is the single list of vendors.** Both the page and the workflow read it.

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
| `components` | Optional. Set to `false` to ignore per-component states and use only the page's overall status. Use this for pages with hundreds of components (e.g. Cloudflare's data centers) |

Supported `type` values:

- **`statuspage`**: Atlassian Statuspage. Most vendor status pages run on it; look for "Powered by Atlassian Statuspage" in the page footer. Only `url` is needed.
- **`slack`**: Slack's status API.
- **`gcp`**: Google's `incidents.json` feed. Google Cloud and Google Workspace publish separate status pages in the same format, so both use this type with their own `url` and `api`:
  - Google Cloud: `url` `https://status.cloud.google.com`, `api` `https://status.cloud.google.com/incidents.json`
  - Google Workspace: `url` `https://www.google.com/appsstatus/dashboard`, `api` `https://www.google.com/appsstatus/dashboard/incidents.json`

- **`aws`**: the AWS Health Dashboard's open-events feed. `url` `https://health.aws.amazon.com/health/status`, `api` `https://health.aws.amazon.com/public/currentevents`. AWS doesn't let browsers read this feed from other sites, so the page reads it live through a small Cloudflare Worker set in `proxy` ([setup steps](worker/README.md)). Without a `proxy`, or when the Worker fails, the AWS tile uses the workflow's copy in `data.json` and is labelled "synced"; that copy is as fresh as the last workflow run. The feed lists only events that are still open, so resolved AWS events don't appear in the 7-day history.

A vendor on a different platform needs a new reader: one function in `index.html` and one in the workflow.

The new tile appears on the next page load. Run **Actions → Sync Vendor Status → Run workflow** to fill in its backup data.

## Remove a vendor

Delete its line from `vendors.json`. Its backup data drops out of `data.json` on the next workflow run.

Keep the file valid JSON: entries are separated by commas, and there's no comma after the last one.

## Checking the vendor list

Every change to `vendors.json` runs the **Check vendors.json** workflow, which fails with a clear message on invalid JSON, a missing field, a duplicate `key`, an unknown `type`, or a missing `api`. To run the same check locally: `scripts/check-vendors.sh` (needs `jq`).
