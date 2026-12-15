# Status relay (Cloudflare Worker)

`status-relay.js` runs on Cloudflare's free plan and does three jobs for the dashboard:

1. **AWS relay** (`GET /`): AWS doesn't let browsers read its status feed from other sites, so the
   page reads it through the Worker, which adds CORS headers and converts AWS's UTF-16 to plain JSON.
2. **5-minute check** (`GET /status`): every 5 minutes the Worker checks every vendor in
   `vendors.json` and saves the result in a KV namespace. The page uses this snapshot for any vendor
   it can't read live, and labels those tiles "via relay".
3. **Slack alerts**: when a vendor reaches Incident level or gets worse, or recovers, the Worker
   posts to a Slack channel. This works even when nobody has the dashboard open.

It only fetches the feeds listed in `vendors.json`, which is built into the Worker when it's
deployed, so it can't be used as an open proxy. The status rules come from `../js/feeds.js`,
the same file the page uses.

The Worker is still named `aws-status`, so its URL in `vendors.json` didn't change.

## Deploying

The **Deploy Worker** workflow (`.github/workflows/deploy-worker.yml`) deploys automatically when
`worker/`, `js/feeds.js` or `vendors.json` changes on `main`. On its first run it also creates the
KV namespace (`vendor-status-state`). You can run it by hand from **Actions → Deploy Worker → Run workflow**.

It needs these repository secrets, added under
**Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Required | Where to get it |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | yes | Cloudflare: **My Profile → API Tokens → Create Token**, template **Edit Cloudflare Workers** |
| `CLOUDFLARE_ACCOUNT_ID` | yes | Shown on the **Workers & Pages** overview page |
| `SLACK_WEBHOOK_URL` | no | Slack: create an app with **Incoming Webhooks** for the channel. Leave it out to turn alerts off |

Until the two required secrets are set, the workflow skips the deploy with a warning.

The Worker is now more than one file, so pasting it into Cloudflare's editor no longer works.
Deploy it with the workflow, or locally with `cd worker && npx wrangler@4 deploy` (after replacing
`KV_NAMESPACE_ID` in `wrangler.toml` with the namespace's id).

## Checking it

- `https://aws-status.<your-subdomain>.workers.dev/` shows the open AWS events (`[]` when there are none).
- `https://aws-status.<your-subdomain>.workers.dev/status` shows the latest snapshot. Right after the
  first deploy it returns an error for up to 5 minutes, until the first check has run.
- **Workers & Pages → aws-status → Logs** shows each scheduled run and any Slack errors.
