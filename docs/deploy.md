# Deploying AgentOTP

Everything fits in the Cloudflare Workers free plan: one Worker, one D1 database, one KV namespace and a daily cron.
You need a Cloudflare account and, for the button, a GitHub or GitLab account.

**Before anything else:** protect the Cloudflare account with a passkey or hardware key. Whoever controls it can read
every secret in your vault ([THREAT_MODEL.md](../THREAT_MODEL.md)).

## Option 1: Deploy to Cloudflare button

1. Make the root secret and save it in your password manager **first**. Pick one of these; each makes 32 random
   bytes.

   - **In your browser (easiest):** open [the generator page](https://kuanlinb.github.io/agentotp/secret/) and press **Copy**. The secret is made in your
     browser with `crypto.getRandomValues`, and the page sends nothing ([source](secret/)).
   - **On a Mac:** press Cmd+Space, type `Terminal`, press Return, then paste this line and press Return. Nothing is
     shown; the secret is now on your clipboard.

     ```bash
     openssl rand -base64 32 | pbcopy
     ```

   - **On Windows:** press the Windows key, type `PowerShell`, press Enter, then paste this line (right-click) and
     press Enter. Nothing is shown; the secret is now on your clipboard.

     ```powershell
     $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard
     ```

   - **On Linux:** `openssl rand -base64 32` prints one.
   - **With your password manager:** create a new password of at least 43 characters with only letters and digits
     (turn symbols off).

   Paste it into a new password-manager item before you go on.

2. Click the button in the [README](../README.md#deploy). Cloudflare:
   - copies the repository into your GitHub or GitLab account,
   - shows one setup page where you can change the Worker, D1 and KV names (the defaults are fine),
   - asks for `AGENTOTP_SECRET`: paste the value from step 1,
   - runs `npm run deploy`, which builds the app, deploys it (creating D1 and KV) and applies the D1 migrations.

3. When the build finishes, Cloudflare stays on the build log. Its last lines say **AgentOTP is deployed** and give
   the Worker URL, `https://<worker-name>.<your-subdomain>.workers.dev/` (also under Workers & Pages → your Worker →
   Visit). Open it. The setup page asks for the root
   secret. It is used in the browser to answer a one-time challenge and is never sent. Then name yourself and create
   a passkey. The URL you used is now the instance's permanent URL (passkeys are bound to it).

4. Install the app: on iPhone, Safari → Share → Add to Home Screen, then turn on notifications in Settings inside
   the app. On desktop, the browser's install button.

### If the button's deploy fails

- **"Cloudflare could not create the Git repository"**: usually a repository with that name already exists in your
  GitHub account, for example because you forked AgentOTP. Change the repository name at the top of the setup page
  and try again.
- **The build log ends with "D1 binding 'DB' references database '…' which was not found"**: the setup page handed
  the build a database that does not exist. We have seen this after retrying on the same page following an error.
  Close the tab and start again from the Deploy button, so Cloudflare creates a fresh database. Then delete what the
  failed try left behind: its Worker (Workers & Pages), its KV namespace (Storage & databases → KV) and the
  repository it created.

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

`npm run deploy` runs [`scripts/deploy.mjs`](../scripts/deploy.mjs): it applies migrations if the database already
exists, builds, runs `wrangler deploy` (which creates the D1 database and KV namespace on the first run), and applies
migrations again. Then continue with step 3 above.

If you deployed before putting the secret, the setup page cannot continue. Run `npx wrangler secret put AGENTOTP_SECRET`
and reload; nothing is stored until setup succeeds.

## Configuration

| Name | Kind | Required | Meaning |
|---|---|---|---|
| `AGENTOTP_SECRET` | secret | yes | Root secret, ≥ 32 bytes, base64 or hex; a password of 43 or more letters and digits also works. All keys are derived from it. Instances set up before the rename may keep the old name `AUTHBOX_SECRET`. |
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

Add a custom domain to the Worker in the Cloudflare dashboard **before** running setup, and set `ORIGIN` to it.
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

The overlay is merged over `wrangler.jsonc`: objects merge, binding lists merge by `binding` or `name`, everything
else is replaced. The merged file is written to `wrangler.prod.generated.json` (gitignored), and the other remote
scripts (`bootstrap.mjs`, `backup.mjs`, `cleanup-after-test.sh`) use it automatically. Those scripts take the instance
URL from `ORIGIN` in the environment, or from `vars.ORIGIN` in the overlay.

## Updating

- **Deploy button / your own fork:** sync the fork with upstream on GitHub (Sync fork → Update branch). Workers
  Builds redeploys, and `npm run deploy` applies new migrations first.
- **Command line:** `git pull`, `npm ci`, `npm run deploy` (or `node scripts/deploy.mjs --migrate` with an overlay).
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
- **Recovery page turned off:** `node scripts/bootstrap.mjs recover <user_id>` writes a recovery invite straight into
  D1 (needs `wrangler login` to the account).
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
