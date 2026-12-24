# auburnumcva.org

Website for **Auburn United Methodist Church**, 3940 Five Points Road, Riner,
Virginia.

A plain static site (no build step) served by one Cloudflare Worker, which
also handles the contact form and the facilities use form. Same deployment
model as `smartwebusa-website` and `knoxtaxes-website`.

**Changing words or photos?** Read [EDITING.md](EDITING.md) instead. This
file is for whoever looks after the hosting.

## Layout

| Path | What it is |
|------|------------|
| `index.html`, `*/index.html` | The site. Hand-written HTML, one folder per page, clean URLs (`/about/`). |
| `assets/css/styles.css` | Every style on the site. Colors and fonts are variables at the top. |
| `assets/img/` | Photos, favicon, social preview image. Sources are listed in [CREDITS.md](CREDITS.md). |
| `assets/docs/` | Documents people download (the facilities use guidelines go here). |
| `404.html` | Served for unknown paths (`not_found_handling: "404-page"`). |
| `src/index.js` | The Worker: redirects, static assets, `/api/contact`, `/api/facilities-use`. |
| `wrangler.jsonc` | Worker config, non-secret vars, rate limits. |
| `.assetsignore` | Files that must never be served as static assets. |

## How requests are handled

`run_worker_first` is on, so every request goes through `src/index.js`:

| Request | Result |
|---------|--------|
| `www.auburnumcva.org/*` | 301 to `https://auburnumcva.org` + same path (`REDIRECT_HOSTS`, `CANONICAL_HOST`). |
| `/events/`, `/event/*`, `/hello-world*`, `/category/*`, `/author/*`, `/feed/` | 301 to `/`. These existed on the old WordPress site. |
| `/sitemap_index.xml` and the other old sitemap names | 301 to `/sitemap.xml`. |
| `GET /api/contact`, `GET /api/facilities-use` | JSON: a signed form token and the Turnstile site key. |
| `POST /api/contact`, `POST /api/facilities-use` | Validates, emails `MAIL_TO` through Microsoft Graph, redirects back to the form. |
| Anything else | The static file, or `404.html`. |

On any hostname other than `CANONICAL_HOST` (a `workers.dev` preview), pages
carry `X-Robots-Tag: noindex` so a preview copy is never indexed.

`run_worker_first` matters: with a `compatibility_date` of 2025-04-01 or
later and `not_found_handling` set, Cloudflare sends browser navigations
(page loads and form posts) straight to the static files unless it is on.
Without it a visitor's form post gets a 405 and the redirects above only work
for non-browser clients. The cost is that the Worker now runs for every
request, static files included, so each one most likely counts against the
Workers request allowance (100,000 a day on the free plan). That is far more
than this site uses.

## Deploying

```sh
export CLOUDFLARE_ACCOUNT_ID=<account that owns the auburnumcva.org zone>
export CLOUDFLARE_API_TOKEN=<token: Workers Scripts:Edit, Workers Routes:Edit, DNS:Edit, Zone:Read>
npx wrangler deploy
```

Or connect this repository under Workers Builds (Cloudflare's Git
integration) in the same account: **Workers & Pages > Create application >
GitHub**, pick this repository, and leave the deploy command as
`npx wrangler deploy`. The Worker's name in the dashboard must be
`auburnumc-website`, matching `name` in `wrangler.jsonc`, or the build fails.
Pushes to `main` then deploy on their own.

For a preview link on every pull request, turn on **Enable Preview Builds**
(Settings > Build > Branch control) and leave the preview command as
`npx wrangler preview`. Do not switch it to `npx wrangler versions upload`:
Cloudflare does not generate version URLs for a Worker that has a Durable
Object, and this one does (the per-IP form limiter).

Until the `routes` block in `wrangler.jsonc` is uncommented, a deploy only
publishes to the Worker's `workers.dev` address. Nothing changes on
auburnumcva.org.

### One-time setup for the forms

The forms send mail through the church's Microsoft 365 tenant, so the SPF
record (`include:spf.protection.outlook.com`) already covers them.

1. In the church tenant, create a shared mailbox for `MAIL_SENDER`
   (`noreply@auburnumcva.org`).
2. Register a single-tenant app in Entra. Do **not** add the `Mail.Send`
   permission there: an Entra grant covers every mailbox in the tenant and
   overrides the limit set in the next step.
3. Let the app send as that one mailbox only, using RBAC for Applications in
   Exchange Online PowerShell. Take both IDs from the app's page under
   **Enterprise applications** (App registrations shows a different Object
   ID). Leave off `-DelegatedOrganization` when signing in with an account in
   the church tenant itself.

   ```powershell
   Connect-ExchangeOnline -DelegatedOrganization <church tenant ID>

   $appId  = "<Application ID>"
   $objId  = "<Object ID>"
   $mbx    = Get-Mailbox noreply@auburnumcva.org
   $filter = "Guid -eq '$($mbx.Guid)'"
   Get-Recipient -RecipientPreviewFilter $filter   # must list only noreply

   New-ServicePrincipal -AppId $appId -ObjectId $objId -DisplayName "Auburn UMC Website Forms"
   New-ManagementScope -Name "Website Forms noreply only" -RecipientRestrictionFilter $filter
   New-ManagementRoleAssignment -App $objId -Role "Application Mail.Send" -CustomResourceScope "Website Forms noreply only"

   # InScope must be True for noreply and False for office
   Test-ServicePrincipalAuthorization -Identity $objId -Resource noreply@auburnumcva.org | Format-Table
   Test-ServicePrincipalAuthorization -Identity $objId -Resource office@auburnumcva.org | Format-Table
   ```

   The scope follows the mailbox's GUID, so if the mailbox is ever deleted
   and recreated, update the scope.
4. Create a client secret, then store the three values as Worker secrets:

```sh
npx wrangler secret put TENANT_ID
npx wrangler secret put CLIENT_ID
npx wrangler secret put CLIENT_SECRET
npx wrangler secret put TURNSTILE_SECRET   # optional, see below
```

`MAIL_TO` (where submissions go; several addresses may be separated by
commas) and `MAIL_SENDER` are vars in `wrangler.jsonc`. The client secret
expires; put its renewal date on a calendar.

**Turnstile** is off until both `TURNSTILE_SITEKEY` (var) and
`TURNSTILE_SECRET` (secret) are set. Create a widget for auburnumcva.org in
the Cloudflare dashboard, paste the site key into `wrangler.jsonc`, then put
the secret. Until then the forms are protected by the honeypot, signed form
token, origin check, flood guard and per-IP hourly cap. To test a form on the
`workers.dev` address with Turnstile on, add that hostname to both the widget
and `TURNSTILE_HOSTNAMES`.

### Going live

The domain's DNS is already on Cloudflare. Before this, the old WordPress
site at Hostinger answered on the apex `A` record (`194.163.46.197`) and a
proxied `www` record.

1. Take a full backup of the WordPress site at Hostinger.
2. Send a test through each form on the `workers.dev` address and confirm it
   arrives at `MAIL_TO`.
3. In Cloudflare DNS, note the current `A` record for `auburnumcva.org` and
   the record for `www`, then delete both. A custom-domain deploy refuses to
   overwrite existing records.
4. Uncomment `routes` in `wrangler.jsonc` and deploy. The deploy creates the
   DNS records and certificates for both hostnames.
5. Do not touch `MX`, the SPF `TXT` record, `_dmarc`, or any `autodiscover`
   record. Email is on Microsoft 365 and is independent of the website.
6. Load `https://auburnumcva.org/` and `https://www.auburnumcva.org/about/`
   (should redirect to the apex), and submit both forms once more.

**To roll back:** comment `routes` out again and deploy (or remove the two
custom domains in the dashboard), then recreate the `A` record and the `www`
record exactly as noted in step 3. Leave the Hostinger plan running for a few
weeks after go-live so this stays possible.

## Local preview

```sh
npx wrangler dev
```

Then open http://localhost:8787/. The forms' GET config endpoints work
locally; a POST fails at the Graph step without secrets and redirects back
with `?error=mail`, which is expected. Put test secrets in `.dev.vars`
(ignored by git) to send for real.

## Content that lives outside this repository

- **Giving:** the Give links go to the church's Vanco page.
- **Calendar:** the home page has a commented-out Google Calendar embed,
  waiting for the church's public calendar ID. See EDITING.md.
- **Email:** Microsoft 365.

## Editing content

Every page carries its own header and footer, so a navigation change means
editing each `index.html` (there are eight, counting `404.html`). Keep
`<title>`, `description`, `og:*`, and `canonical` in sync when adding a page,
and add it to `sitemap.xml`. Service times appear in three places: twice on
the home page and once on the contact page; each is marked with an `EDIT`
comment.
