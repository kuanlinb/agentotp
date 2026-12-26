# AgentOTP

**2FA codes for AI agents, approved on your phone.**

Your agent hits a login that asks for a 2FA code. With AgentOTP it asks for the code over MCP or REST, you get a push
notification. Tap it to see the agent's reason, and allow or deny with Face ID. Agents only see the accounts you
picked, and every code they read is logged.

It is a self-hosted TOTP vault on the Cloudflare Workers free plan, with a passkey-only web app for people.

![An AI agent asks AgentOTP for a GitHub code with a reason, the phone shows the request, the owner allows it with a passkey, and the agent gets the code](docs/demo.gif)

[繁體中文說明](README.zh-TW.md) · [Deploy guide](docs/deploy.md) · [Threat model](THREAT_MODEL.md) · [Backup and key rotation](docs/backup.md) · [Security policy](SECURITY.md)

## Get started

**You need:** a free Cloudflare account (no credit card), a GitHub account, a password manager, and the phone you
will approve requests on. It takes about 10 minutes. Protect your Cloudflare and GitHub accounts with a passkey or
2FA first: whoever controls them controls your vault.

**1. Make your root secret and save it in your password manager.** It is the one key behind your vault. You paste it
into Cloudflare in step 2 and once more on your new site in step 3. If you lose it, the codes in your vault cannot be
recovered; anyone who gets it can take over your site, so keep it like a master password and never paste it into a
chat or an issue.

<details>
<summary><b>Four ways to make it:</b> in your browser, on a Mac, on Windows, or with your password manager</summary>

Pick one, then save the secret in a new password-manager item, for example "AgentOTP root secret".

1. **In your browser (easiest):** open [the generator page](https://kuanlinb.github.io/agentotp/secret/) and press
   **Copy**. The secret is made in your browser and the page sends nothing ([source](docs/secret/)).
2. **On a Mac:** press <kbd>Cmd</kbd>+<kbd>Space</kbd>, type `Terminal`, press <kbd>Return</kbd>. Paste this line and
   press <kbd>Return</kbd>. Nothing is shown; the secret is now on your clipboard.

   ```bash
   openssl rand -base64 32 | pbcopy
   ```

3. **On Windows:** press the <kbd>Windows</kbd> key, type `PowerShell`, press <kbd>Enter</kbd>. Paste this line
   (<kbd>Ctrl</kbd>+<kbd>V</kbd>) and press <kbd>Enter</kbd>. Nothing is shown; the secret is now on your clipboard.

   ```powershell
   $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b) | Set-Clipboard
   ```

4. **With your password manager:** generate a new password of at least 43 characters.

On Linux, `openssl rand -base64 32` prints one. When it is saved, copy something else so the secret leaves your
clipboard (clipboard history and sync can keep it).

</details>

**2. Deploy.** Click the button and sign in to Cloudflare.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/kuanlinb/agentotp)

The first time, Cloudflare asks to install its app on your GitHub account: allow it. It needs that to create your
copy of the repository and to rebuild your site when the copy changes. On Cloudflare's page, paste the secret into `AGENTOTP_SECRET` and leave everything else as it is. In particular, do
not turn on **Protect with Cloudflare Access**: it would block your AI agents. If you already have a repository called
`agentotp` (for example a fork), change the repository name at the top. [Every field on that page,
explained](docs/deploy.md#the-cloudflare-page-field-by-field). If the deploy fails, see
[what to do](docs/deploy.md#if-the-buttons-deploy-fails).

**3. Open your site and become its admin.** When the build finishes, Cloudflare stays on the build log. Near its end,
in a box of `====`, it says **AgentOTP is deployed** and gives your address,
`https://<name>.<your-subdomain>.workers.dev`, where `<name>` is the Worker name from Cloudflare's page. Open it on the device where you can paste the root secret (the computer
you are on is fine), paste it, and create your passkey. Nobody else can do this step before you: without the root
secret the setup page refuses. Want your own domain instead? It has to be a domain on your Cloudflare account; set it up before this
step ([custom domain](docs/deploy.md#custom-domain)); passkeys are bound to the address you set up on.

**4. Add your phone, install the app and turn on notifications.** If you set up on a computer, open **Settings → Passkey → Add
your phone** there and scan the QR code with the phone you will approve with, and it gets its own passkey. iPhone (iOS 16.4 or later): in Safari, Share (on iOS 26, tap ⋯ first) → Add to Home Screen,
then open AgentOTP from the home screen and turn on notifications in its Settings tab. Android and desktop: use the browser's
install button.

**5. Add your accounts and connect your AI** from the app: the vault walks you through both.

**Later: updates.** Your copy on GitHub is a clone, so there is no "Sync fork" button. Instead open your copy →
**Actions** → **Update AgentOTP** → **Run workflow**; Cloudflare redeploys by itself. To hear about new versions,
click **Watch → Custom → Releases** on this repository. Details in [docs/deploy.md](docs/deploy.md#updating).

## What it does

**For people** (an installable web app that works well as an iPhone home-screen app)

- Passkey sign-in only (Face ID, Touch ID, Windows Hello, a password manager). No passwords. Invite-only.
- Codes with a countdown ring, tap to copy, search, English and Traditional Chinese.
- Add accounts by camera QR scan, screenshot upload, pasted `otpauth://` links, manual entry, or a Google Authenticator export QR.
- Each user has their own vault. Share a single account with another user; once they accept, they see codes, never the secret.
- Export any time: encrypted backup file, Google Authenticator QR codes, or plain `otpauth://` links. An offline
  decrypt script needs nothing but Node.js. See [docs/backup.md](docs/backup.md).

**For AI agents**

- Remote MCP server at `https://<your-instance>/mcp` with OAuth (claude.ai, the Claude apps, Claude Code and other
  MCP clients), or a static `abx_…` token.
- REST: `GET /api/v1/accounts` and `GET /api/v1/code?query=github` with `Authorization: Bearer abx_…`.
- Each connection only sees the accounts you chose. The activity log records every code that is released, and a request
  that waits for your approval once. Lookups that are refused before anyone is asked (no such account, too many requests)
  are merged: at most one entry a minute per connection.

**Approvals**

- Mark an account "ask me first". An agent's request sends you a push notification; tap it to see the agent's
  stated reason, and approve with a passkey. An approval counts only for the reason you saw,
  except that a retry which sends back that request's `approval_id` may word it differently.
- Grant once, for 15 minutes, 1 hour or 8 hours, or always. Revoke grants and connections at any time.
- Optional notification when an agent gets a code without asking you, per account: at most one per connection and
  account in each 10-minute window.

## Agent API in one minute

```bash
curl -H "Authorization: Bearer abx_..." \
  "https://<your-instance>/api/v1/code?query=github&reason=deploy%20PR%2012&wait_seconds=20&min_validity_seconds=10"
```

| Parameter | Range | Meaning |
|---|---|---|
| `query` | | Account id, exact label, or a partial match on issuer or label |
| `reason` | up to 200 characters | Shown to you, marked as untrusted text, when approval is needed. A different reason needs its own approval; a longer one is refused |
| `approval_id` | from the last response | Pass it when you call again after `pending_approval`: the retry then uses that request's answer and no other, even if the reason is reworded |
| `wait_seconds` | 0–25, default 20 | How long the request waits for your approval before it returns |
| `min_validity_seconds` | 0–20, default 0, or 10 after a one-time approval | If the current code expires sooner than this, wait for the next one |

The response is either `status: "ok"` with `code`, `expires_in` and `next_code`, or `status: "pending_approval"`
(HTTP 202 with a `Retry-After` header) with `approval_id` and `retry_after_seconds`. Pending approval is not an
error: call again with the same arguments plus `approval_id` after `retry_after_seconds`. When you approved just that
one request (`approval: "approved"`), `next_code` is left out: one approval releases one code. The MCP tools `list_2fa_accounts` and
`get_2fa_code` take the same arguments and return the same fields.

## How it compares

| | AgentOTP | Phone authenticator apps | 1Password | Bitwarden | 2FAuth |
|---|---|---|---|---|---|
| Runs on | Your Cloudflare account | Your phone ([Google Authenticator][ga], [Aegis][aegis], [2FAS][2fas]) | Vendor cloud | Vendor cloud, or [your server][bw-host] | [Your server][2fauth-host] (PHP and a database) |
| AI agent access | MCP (OAuth) and REST, limited per connection | None described | [1Password for Claude][1p-claude] and [Agentic Autofill][1p-agentic] fill in logins, one-time codes included; [CLI][1p-cli] prints codes | [MCP server][bw-mcp] on your own computer and [CLI][bw-cli], both can read codes; [Agent Access SDK][bw-agent] (early alpha) | [REST API][2fauth-api] with a personal access token |
| A person approves the agent's request | Per account: each request, or for a period you choose; on any signed-in device, with a push notification | Not for agents. 2FAS asks on the phone when [its browser extension][2fas] wants a code | 1Password for Claude: [each request, in the desktop app][1p-claude]. With Browserbase: [on mobile or desktop][1p-browserbase] | MCP server and CLI: none described. Agent Access SDK: [in the CLI][bw-agent] | None described |
| Does the agent see the code? | Yes | | [No][1p-claude] with 1Password for Claude; yes with the CLI | Yes with the MCP server and CLI | Yes |
| Stores passwords | No | No | Yes | Yes | No |
| Cost | Free plan | Free | [Paid, 14-day trial][1p-price] | [Paid plan][bw-totp] for TOTP codes | Free, plus hosting |

Based on the linked vendor pages, read in December 2026. "None described" means those pages do not mention it.
Corrections are welcome in an issue.

[ga]: https://support.google.com/accounts/answer/1066447
[aegis]: https://github.com/beemdevelopment/Aegis
[2fas]: https://2fas.com/support/2fas-auth-browser-extension/how-does-the-browser-extension-work/
[1p-claude]: https://support.1password.com/1password-claude-security/
[1p-agentic]: https://www.1password.dev/security-for-ai
[1p-browserbase]: https://1password.com/press/2025/oct/browserbase-ai-security-partnership
[1p-cli]: https://www.1password.dev/cli/reference/management-commands/item
[1p-price]: https://1password.com/pricing/personal
[bw-host]: https://bitwarden.com/help/self-host-bitwarden/
[bw-mcp]: https://github.com/bitwarden/mcp-server
[bw-cli]: https://bitwarden.com/help/cli/
[bw-agent]: https://bitwarden.com/blog/introducing-agent-access-sdk/
[bw-totp]: https://bitwarden.com/help/integrated-authenticator/
[2fauth-host]: https://docs.2fauth.app/getting-started/installation/self-hosted-server/
[2fauth-api]: https://docs.2fauth.app/api/

## Limitations

- **Free-plan CPU.** A Worker request gets 10 ms of CPU on the free plan. Opening the vault page decrypts every
  account and computes its codes, which fits roughly **150 accounts per user**. Above that the page can fail with a
  CPU-limit error.
- **Daily free-plan quotas** (100,000 requests, D1 and KV write limits) can be used up by a flood of requests. That
  stops the service until UTC midnight; it does not leak data. See [THREAT_MODEL.md](THREAT_MODEL.md).
- **OAuth client registration** (Dynamic Client Registration) is limited to 5 new clients per IP (per /48 for IPv6) per
  day and 100 per instance. Change the instance limit with `DCR_DAILY_LIMIT`, or set it to `0` to turn registration off.
- **MCP versions:** `2026-07-28` (no `initialize`; the version travels in each request's `_meta`) plus the legacy
  `2025-11-25`, `2025-06-18` and `2025-03-26` handshake.
- **Agent limits:** 20 codes per minute and 500 per day per connection; 30 approval requests per day per connection.
- **TOTP only.** No HOTP, Steam Guard or password storage. No offline mode.
- **One URL per instance.** Passkeys are bound to the domain. After setup, other hostnames redirect (GET) or get HTTP 421.
- **iPhone push** needs iOS 16.4 or later and the app added to the home screen.
- **No professional security audit.** Read the [threat model](THREAT_MODEL.md): whoever controls the Cloudflare
  account can read every secret.

## Deploy from the command line

Instead of the button ([docs/deploy.md](docs/deploy.md#option-2-command-line) has the details). Needs Node.js 22.12 or
later and git.

```bash
git clone https://github.com/kuanlinb/agentotp && cd agentotp
npm ci
npx wrangler login
npx wrangler secret put AGENTOTP_SECRET   # paste the root secret (ways to make one: "Get started" above)
npm run deploy                           # builds, creates D1 and KV on the first run, applies migrations
```

Then continue with step 3 of [Get started](#get-started). To update: `git pull`, `npm ci`, `npm run deploy`.

## Develop

```bash
npm ci
npm run dev:setup          # writes .dev.vars with a throwaway root secret and TEST_MODE=1
npm run dev                # http://localhost:5173
npm run typecheck && npm test
npm run e2e                # resets the local database, starts Vite, runs the Playwright e2e and the MCP SDK test
```

The e2e test needs Playwright's Chromium (`npx playwright install chromium`, or point `PW_CHROME` at a Chrome
binary). The MCP SDK test needs a Python venv in `.venv` with `tests/requirements.txt`. See [CONTRIBUTING.md](CONTRIBUTING.md).

| Part | Where |
|---|---|
| Worker entry: security headers, routing, OAuth provider, daily cleanup | `worker/index.ts` |
| Passkeys, invites, sessions, first-run setup and break-glass recovery | `worker/routes/auth.ts`, `session.ts`, `setup.ts` |
| Web app API | `worker/routes/app.ts` |
| MCP and REST | `worker/routes/agent.ts` |
| Permissions, audit, rate limits, approvals | `worker/lib/core.ts` |
| Encryption (AES-256-GCM, versioned keyring, HKDF from one root secret) | `worker/lib/crypto.ts`, `worker/lib/keys.ts`, `shared/keys.ts` |
| TOTP, otpauth, Google Authenticator migration format | `shared/otp.ts` |
| Schema | `migrations/` |
| Web app (React and shadcn/ui) | `web/src/` |

## License

[Apache-2.0](LICENSE)
