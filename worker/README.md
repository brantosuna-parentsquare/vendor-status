# AWS status relay (Cloudflare Worker)

AWS doesn't let browsers read its status feed from other sites, so the dashboard reads it
through this small Worker. It fetches only `https://health.aws.amazon.com/public/currentevents`,
adds CORS headers, converts AWS's UTF-16 to plain JSON, and caches the result for 60 seconds.
The free Cloudflare plan (100,000 requests a day) is far more than the dashboard needs.

If the Worker is missing or down, the AWS tile falls back to the workflow's copy in `data.json`
and is labelled "synced", as before.

## Set it up (about 5 minutes)

1. Sign up for a free account at https://dash.cloudflare.com/sign-up and verify your email.
   No domain or payment details are needed.
2. In the dashboard, open **Compute (Workers) → Workers & Pages**, then **Create → Create Worker**
   (choose the "Hello World" starter if asked).
3. Name it `aws-status`, then click **Deploy**.
4. Click **Edit code**. Delete everything in the editor, paste the whole of
   [`aws-status.js`](aws-status.js), then click **Deploy**.
5. Copy the Worker's URL, shown at the top. It looks like
   `https://aws-status.<your-subdomain>.workers.dev`. Open it in a browser: you should see
   `[]` (no open AWS events) or a list of events.
6. In this repository, edit `vendors.json` and add the URL to the AWS line as `"proxy"`:

   ```json
   { "name": "AWS", "key": "aws", "type": "aws", "url": "https://health.aws.amazon.com/health/status", "api": "https://health.aws.amazon.com/public/currentevents", "proxy": "https://aws-status.<your-subdomain>.workers.dev" }
   ```

   Commit it. After GitHub Pages redeploys (a minute or two), the AWS tile says "live".

## Updating the Worker

Edit `aws-status.js` here and merge it to `main`. The **Deploy Worker** workflow
(`.github/workflows/deploy-worker.yml`) deploys it to Cloudflare with the settings in `wrangler.toml`.

The workflow needs two repository secrets, added once under
**Settings → Secrets and variables → Actions → New repository secret**:

- `CLOUDFLARE_API_TOKEN`: in Cloudflare, open **My Profile → API Tokens → Create Token** and use the
  **Edit Cloudflare Workers** template.
- `CLOUDFLARE_ACCOUNT_ID`: shown on the **Workers & Pages** overview page.

Until both are set, the workflow skips the deploy with a warning, and you can still paste the code
in by hand as in step 4. To redeploy without a code change, run **Actions → Deploy Worker → Run workflow**.
