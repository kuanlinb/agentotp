# Deploying AgentOTP

Everything fits in the Cloudflare Workers free plan: one Worker, one D1 database, one KV namespace and a daily cron.
You need a Cloudflare account and, for the button, a GitHub or GitLab account.

**Before anything else:** protect the Cloudflare account with a passkey or hardware key. Whoever controls it can read
every secret in your vault ([THREAT_MODEL.md](../THREAT_MODEL.md)).

## Option 1: Deploy to Cloudflare button

1. Make the root secret and save it in your password manager **first**. Pick one of these:

   - **In your browser (easiest):** open [the generator page](https://kuanlinb.github.io/agentotp/secret/) and press
     **Copy**. The secret (32 random bytes) is made in your browser with `crypto.getRandomValues`, and the page sends
     nothing ([source](secret/)).
   - **On a Mac:** press Cmd+Space, type `Terminal`, press Return, then paste this line and press Return. Nothing is
     shown; the secret is now on your clipboard.

     ```bash
     openssl rand -base64 32 | pbcopy
     ```

   - **On Windows:** press the Windows key, type `PowerShell`, press Enter, then paste this line (Ctrl+V) and press
     Enter. Nothing is shown; the secret is now on your clipboard.

     ```powershell
     $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard
     ```

   - **On Linux:** `openssl rand -base64 32` prints one.
   - **With your password manager:** generate a new password of at least 43 characters.

   Paste it into a new password-manager item before you go on, then copy something else so it leaves your clipboard.
   Anyone who has the root secret can take over the instance (from `/recover`, which notifies every admin) and, with
   a copy of the database, decrypt it. Treat it like a master password.

2. Click the button in the [README](../README.md#get-started). The first time, Cloudflare asks to connect to your
   GitHub (or GitLab) account through its app, so it can create your copy of the repository and build every push to
   it. Then fill in the page below and press **Deploy**. Cloudflare copies the repository into a new repository in
   your account (a clone, not a fork), creates the D1 database and KV namespace, and runs `npm run deploy`, which
   deploys the Worker and applies the D1 migrations. It takes two or three minutes. Anyone who can push to that
   repository can change your instance, so keep it private or limit who can write to it.

3. When the build finishes, Cloudflare stays on the build log. Near its end, in a box of `====`, it says **AgentOTP is
   deployed** and gives the Worker URL, `https://<worker-name>.<your-subdomain>.workers.dev/` (also under Workers &
   Pages → your Worker → Visit). Open it where you can paste the root secret; the computer you deployed from is fine.
   The setup page asks for the root secret;
   it is used in the browser to answer a one-time challenge and is not sent. Then name yourself and create a passkey.
   The URL you used is now the instance's permanent URL (passkeys are bound to it), so set up a
   [custom domain](#custom-domain) before this step if you want one.

4. Add your phone: if you set up on a computer, open **Settings → Passkey → Add your phone** there; scanning its QR
   code with the phone gives the phone its own passkey (the link works once, for 10 minutes). Install the app: on iPhone (iOS 16.4 or later), Safari → Share (on iOS 26, tap ⋯ first) → Add to Home Screen, then open it from the home
   screen and turn on notifications in Settings inside the app. On Android and desktop, the browser's install button.

### The Cloudflare page, field by field

| On the page | What to do |
|---|---|
| Worker name (project name) | Becomes the start of your address: `https://<name>.<your-subdomain>.workers.dev`. Keep `agentotp` or pick your own. |
| Git account, repository name | Keep the suggested name, unless a repository with that name already exists in your account (for example a fork of AgentOTP). Then pick another name. |
| Create private Git repository | Either is fine; the repository holds no secrets. Private keeps your copy to yourself. |
| KV namespace "Select KV namespace: new", D1 database "Select D1 database: new" | Leave on **new**. Cloudflare creates them. |
| Enable read replication | Leave off. |
| `AGENTOTP_SECRET` | Paste the root secret from step 1. |
| `RP_NAME` | Optional. The name shown in passkey prompts; leave `AgentOTP` or type your own. |
| Enable Preview builds | Leave off. |
| Protect with Cloudflare Access | **Leave off.** Access puts a Cloudflare sign-in page in front of the whole site, which blocks your AI agents' MCP and REST requests. |
| Advanced settings (build and deploy commands) | Leave as they are: `npm run build` and `npm run deploy`. |

### If the button's deploy fails

- **"Cloudflare could not create the Git repository"**: usually a repository with that name already exists in your
  GitHub account, for example because you forked AgentOTP. Change the repository name at the top of the setup page
  and try again.
- **The build log ends with "The migrations failed, so nothing was deployed", and the error above it says "The database …
  could not be found" with code 7404** (up to 2.3.0: "D1 binding 'DB' references database '…' which was not found"): the
  setup page handed the build a database that does not exist. We have seen this after retrying on the same page following
  an error. The failed try already created the repository on GitHub, so first delete it (the new repository → Settings →
  Delete this repository) or plan to pick another repository name; otherwise the retry fails with the name clash
  above. Then close the tab and start again from the Deploy button, so Cloudflare creates a fresh database. Delete
  the rest of what the failed try left behind, or leave it: unused leftovers cost nothing but clutter. In the
  Cloudflare dashboard, Workers & Pages → the Worker → Settings → Delete; Storage & databases → Workers KV → the
  namespace → Delete.
- **Your new site says the root secret is missing or not valid**: follow the steps on that page to replace
  `AGENTOTP_SECRET` in Cloudflare. Before setup is finished, replacing it loses nothing.
- **A brand-new site shows a sign-in page instead of the setup page**: the build log says that the Worker was deployed but
  its migrations failed. Run the deploy again: **Retry build** in Cloudflare, or `npm run deploy`.

## Option 2: command line

```bash
git clone https://github.com/kuanlinb/agentotp agentotp && cd agentotp
npm ci
npx wrangler login
npx wrangler secret put AGENTOTP_SECRET        # paste the root secret
npm run deploy
```

On a first deploy the Worker does not exist yet, so `wrangler secret put` asks whether to create it: answer yes.
It creates an empty Worker that `npm run deploy` then replaces. The first deploy creates a Worker named `agentotp`,
a D1 database `agentotp` and a KV namespace `agentotp-oauth-kv` (change `name` and `database_name` in
`wrangler.jsonc` to use other names). From a fresh clone it takes about a minute.

`npm run deploy` cannot ask you questions, so settle two things first:

- **New Cloudflare account:** it needs a workers.dev address. If the deploy stops at "register a workers.dev subdomain",
  open the link in that message, choose a name and run it again.
- **Several Cloudflare accounts:** set the environment variable `CLOUDFLARE_ACCOUNT_ID` to the one to use, also when you
  update.

`npm run deploy` runs [`scripts/deploy.mjs`](../scripts/deploy.mjs): it applies migrations if the database already
exists, builds, runs `wrangler deploy` (which creates the D1 database and KV namespace on the first run), and applies
migrations again. If the first of these steps fails, nothing is deployed and the running version stays as it is. The one
exception is a first deploy: `wrangler.jsonc` has a `database_name` but no `database_id`, and Cloudflare has no database
with that name yet. Then continue with step 3 above.

If you deployed before putting the secret, the setup page cannot continue. Run `npx wrangler secret put AGENTOTP_SECRET`
and reload; nothing is stored until setup succeeds.

## Configuration

| Name | Kind | Required | Meaning |
|---|---|---|---|
| `AGENTOTP_SECRET` | secret | yes | Root secret: 32 or more bytes as base64 or hex, or any password of 43 or more characters. All keys are derived from it. Instances set up before the rename may keep the old name `AUTHBOX_SECRET`. |
| `ORIGIN` | var | no | Fix the instance URL, e.g. `https://2fa.example.com`. Without it, the URL `/setup` was completed on is used. |
| `RP_ID` | var | no | Passkey domain. Defaults to the host of `ORIGIN`. |
| `RP_NAME` | var | no | Name in passkey prompts. Default `AgentOTP`. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | secret | no | Web Push keys. Generated at setup and stored encrypted if not set. |
| `BREAK_GLASS` | var | no | `0` turns off the `/recover` page. |
| `DCR_DAILY_LIMIT` | var | no | New OAuth clients per day for the whole instance (default `100`). `0` turns dynamic registration off; clients that use a URL as their client id and `abx_` tokens still work. |
| `AGENTOTP_SECRET_PREVIOUS` | secret | no | Only while rotating the root secret ([docs/backup.md](backup.md)). |
| `ENC_KEYS`, `ENC_KEY_CURRENT` | secret | no | Keys of deployments made before the root secret existed. Leave them until a rekey is done. |
| `TEST_MODE` | var | never in production | Opens `/test/*` endpoints for the local e2e test. |

### Custom domain

The domain has to be on your Cloudflare account (its DNS managed by Cloudflare). Add it to the Worker in the
Cloudflare dashboard (Workers & Pages → your Worker → Settings → Domains &
Routes) **before** running setup, then open the site at that domain to do setup. The instance keeps the address setup
was done on, so you do not need to set `ORIGIN`. If you do set it, put it under `vars` in your repository's
`wrangler.jsonc`, not as a variable in the dashboard: the next deploy from Git replaces dashboard variables, and
an instance set up with `ORIGIN` relies on it to keep its address.
Moving an existing instance to another domain means everyone has to register new passkeys, because passkeys are
bound to the old domain.

### Your own resources: `wrangler.prod.jsonc`

If you already have a D1 database and KV namespace, or want to keep your account ids and URL out of the repository,
copy `wrangler.prod.example.jsonc` to `wrangler.prod.jsonc` (gitignored) and fill it in. Then:

```bash
node scripts/deploy.mjs --dry-run      # build and show the bindings, upload nothing
node scripts/deploy.mjs                # list pending migrations, build, deploy code only
node scripts/deploy.mjs --migrate      # apply pending migrations first, then deploy
```

Without `--migrate`, look at the list it prints: new code on a database with pending migrations can lose features until you
apply them, and `/healthz` reports the schema as `behind`.

The overlay is merged over `wrangler.jsonc`: objects merge, binding lists merge by `binding` or `name`, everything
else is replaced. The merged file is written to `wrangler.prod.generated.json` (gitignored), and the other remote
scripts (`bootstrap.mjs`, `backup.mjs`, `cleanup-after-test.sh`) use it automatically. Those scripts take the instance
URL from `ORIGIN` in the environment, or from `vars.ORIGIN` in the overlay.

## Updating

- **Deploy button:** your repository is a clone, not a fork, so GitHub has no "Sync fork" for it. Open it on GitHub →
  **Actions** → **Update AgentOTP** → **Run workflow** (keep `latest`, or type a release tag such as `v2.3.0`). The
  workflow replaces the code with that release, keeps your Worker name, vars and database ids in `wrangler.jsonc`,
  removes the Dependabot config that copies made before 2.3.0 got from AgentOTP, and pushes to `main`. Workers
  Builds then redeploys, and `npm run deploy` applies new migrations first. It refuses to install an older version.
  If `/healthz` still shows the old version, the build failed: open it in Cloudflare (Workers & Pages → your Worker →
  Deployments → View build history) and press **Retry build**. Running the workflow again does nothing.
  If your copy was made before this workflow existed, add it once: create `.github/workflows/update.yml` in your
  repository with the contents of [ours](../.github/workflows/update.yml).
- **GitLab, or without GitHub Actions:** in a clone of your repository, run
  `node scripts/update-from-upstream.mjs --ref latest`, then commit and push to `main`. It does what the workflow
  does.
- The workflow always runs the updater script from AgentOTP's current `main`, also when you type an older tag, and it
  can write to your repository. See [root of trust](../THREAT_MODEL.md#root-of-trust-the-cloudflare-account).
- **Your own fork:** Sync fork → Update branch on GitHub.
- **New versions:** click **Watch → Custom → Releases** on [kuanlinb/agentotp](https://github.com/kuanlinb/agentotp)
  to get an email for each release. If GitHub opens Dependabot pull requests in your copy, close them and update
  with the workflow instead: merging one deploys straight to your site.
- **Command line:** `git pull`, `npm ci`, `npm run deploy` (or `node scripts/deploy.mjs --migrate` with an overlay). With
  several Cloudflare accounts, set `CLOUDFLARE_ACCOUNT_ID` first.
- Read [CHANGELOG.md](../CHANGELOG.md) first. Migrations are additive, so the previous code keeps working with the new
  schema and `npx wrangler rollback` is safe.
- Before a migration on an instance with real data, take a D1 Time Travel bookmark:
  `npx wrangler d1 time-travel info DB`.

## Checking an instance

- `https://<instance>/healthz` returns the version and whether the schema is up to date.
- `npx wrangler tail` shows live logs.
- Settings → Instance (admins) shows key versions and lets you rekey after a root-secret rotation.

## Lost access

- **Lost every passkey, still have the root secret:** open `/recover`, paste the root secret, and register a new
  passkey. Every admin gets a push notification and the event is logged.
- **Recovery page turned off:** these write a recovery invite straight into D1 (needs `wrangler login` to the account).
  The first one lists the user ids. In PowerShell, set the address with `$env:ORIGIN="https://<your-instance>"` first.

  ```bash
  npx wrangler d1 execute DB --remote --command "SELECT id, display_name, role FROM users"
  ORIGIN=https://<your-instance> node scripts/bootstrap.mjs recover <user_id>
  ```

- **Lost the root secret:** the stored TOTP secrets cannot be decrypted. Restore from an encrypted backup file
  ([docs/backup.md](backup.md)) into a fresh instance.

## Removing an instance

Export your accounts first. Then delete the Worker, the D1 database and the KV namespace in the Cloudflare dashboard,
or from the command line (these are the default names):

```bash
npx wrangler delete --name agentotp
npx wrangler d1 delete agentotp
npx wrangler kv namespace list                  # find the id of agentotp-oauth-kv
npx wrangler kv namespace delete --namespace-id <id>
```
