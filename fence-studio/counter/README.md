# Standalone Cloudflare view counter

This folder is an independent Cloudflare Worker package. It exposes one endpoint:

- POST /api/view with no request body increments the counter and returns {"total": 123}.
- OPTIONS /api/view handles the narrow browser preflight.
- Other paths return 404. Other methods on /api/view return 405.

The counter records no IP address, user agent, referrer, cookie, page URL, or geolocation. The Worker does not log request or database details. Its only stored values are one cumulative integer and, when enabled, integer totals keyed by UTC calendar date. Responses use Cache-Control: no-store.

## Local setup and tests

Use Node.js 22.5 or later. From this folder:

    npm install
    npm test
    npm run dev

The default test command runs the Worker handler against Node's built-in SQLite using a small D1-compatible adapter. It exercises the real SQL, response contract, origin checks, and atomic batch rollback without authenticating to Cloudflare.

The optional npm run test:workers command uses Cloudflare's current Workers Vitest plugin and local Miniflare D1 with remote bindings disabled. It provides a closer workerd integration check when that local runtime can be launched on the machine.

## Configure and deploy

1. Create a D1 database in your Cloudflare account and copy its returned database name and UUID into wrangler.jsonc. Replace the all-zero database UUID and the REPLACE_WITH_D1_DATABASE_NAME value.
2. Replace ALLOWED_ORIGINS with a comma-separated list of exact origins, including scheme and port when present. For example: https://fence.example.com,https://www.fence.example.com. Do not use paths, trailing slashes, wildcard origins, or a broad parent domain.
3. Keep DAILY_ENABLED as false for cumulative-only storage, or set it to true to also keep UTC-day totals.
4. Apply the schema to the named D1 database, then deploy:

       npx wrangler d1 migrations apply REPLACE_WITH_D1_DATABASE_NAME --remote
       npm run deploy

The D1 migration file migrations/0001_init.sql is the initialization SQL. Applying migrations with --remote and deploying both change Cloudflare account resources. Review the database name, ID, and allowed origins before running those commands.

For a local-only database, use npx wrangler d1 migrations apply REPLACE_WITH_D1_DATABASE_NAME --local. Wrangler local development uses local storage; it does not initialize the hosted database.

## Frontend call

Copy client.example.js into the site and replace the full endpoint URL with the deployed Worker URL. Configure the site origin in Wrangler to match the page's exact origin.

The request is intentionally bodyless:

    const response = await fetch(
      "https://YOUR_WORKER.YOUR_ACCOUNT_SUBDOMAIN.workers.dev/api/view",
      {
        method: "POST",
        mode: "cors",
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer"
      }
    );
    const { total } = await response.json();

The response contains only total. A failed request returns null from the example client and does not display a fabricated count.

## Origin and abuse notes

CORS returns Access-Control-Allow-Origin only for an exact configured origin. The Worker requires that Origin on POST and rejects missing, null, malformed, or unlisted origins. It permits no credentials, custom request headers, or request body.

CORS is enforced by browsers and is not authentication: a non-browser client can forge an Origin header and call this public endpoint. The service counts accepted requests, so it should be treated as an approximate public view counter, not a trusted billing or security signal. No per-visitor identifiers are collected to deduplicate visits.

If daily totals are enabled, they are aggregates only and contain no visitor identifiers. To remove older daily aggregates manually, run SQL such as:

    DELETE FROM view_counter_daily WHERE day < date('now', '-90 days');

## Cloudflare references

- [D1 SQL transactions and atomic updates](https://developers.cloudflare.com/d1/sql-api/sql-statements/)
- [D1 Worker binding and batch API](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Wrangler D1 binding configuration](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [Workers Vitest integration](https://developers.cloudflare.com/workers/testing/vitest-integration/)
- [Workers CORS example](https://developers.cloudflare.com/workers/examples/cors-header-proxy/)
