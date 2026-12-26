# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and versions follow [Semantic Versioning](https://semver.org/). The running version is shown at `/healthz`.

## [Unreleased]

## [2.4.1] - 2026-12-26

Fixes only. No database migration.

### Fixed
- **Connecting Claude Code on a second computer no longer disconnects the first one.** The same goes for other AI apps
  whose id is a web address, because that id is the same on every computer. Connecting such an app again on one computer
  now adds an entry to the list (at most 20 connections); revoke the old one there.
- "Ask me first" could show ON while it was off: when creating a token or connection failed after the switch was saved,
  switching it back on and trying again did not save it. "Ask me first for every account" also stayed ON on screen when
  saving failed.
- A session that ends while the app is open leads to the sign-in page. The app showed an error every second instead.
- Opening the app without a network waits for the connection instead of showing the sign-in page.
- The approval page notices when the request was already answered on another device, and a failed check no longer hides
  the banner of a waiting request.
- The one-time token window does not close on a tap outside it.
- Codes: a code that was calculated just before it changed could be shown for a whole period too long, and the
  placeholder dots could be copied as a code. After a one-time approval the code is good for at least 10 seconds,
  unless the agent sets `min_validity_seconds`.
- Adding accounts: the camera stops when a code was refused and can try again, typed text stays when you look at another tab, and a
  service name with a colon survives an otpauth link. More than 50 links are no longer cut without a word.
- Pressing Restore again after an interruption continues where it stopped instead of adding the accounts twice, as long
  as the window stays open.
- Agents: a request cancelled while the agent waits is no longer reported as pending, and `requires_approval` in the
  account list also says yes when the connection always asks.
- Activity shows what became of a request also on an account's own page, and an answered request no longer turns into
  "expired" when its time is up.
- "Signed-in devices" leaves out browsers whose session ended after 7 days without use.
- Setup: the root secret can be replaced before setup is finished, as the page says; only the newest setup link works; and
  an `ORIGIN` with a slash at the end works.
- `scripts/backup.mjs` no longer overwrites the backup made earlier the same day.
- Short screens can scroll inside every dialog, and the fields of "Add account" have names for screen readers.

## [2.4.0] - 2026-12-26

This release has two database migrations: 0007 adds a column, and 0008 allows one active connection per user and OAuth
app. Where the same app was connected twice, 0008 keeps the newest connection and revokes the others. The previous version
keeps working on the new schema.

### Security
- **An approval counts only for the request you saw.** Requests with different reasons used to share one approval, and
  only the first reason was shown. Each reason now gets its own request. Agents can send `approval_id` when they call
  again (REST and MCP): the retry then uses the answer to that request and no other, so a reworded reason still matches.
- **Settings are checked at the moment a code is released.** Revoking a connection, removing an account from it, turning
  on "Ask me first" or "always ask", and ending a "don't ask again" period now also apply to a request that is already
  running.
- The approval page always shows and answers the same request. Opening a second notification could leave the first
  request on screen while the buttons answered the second.
- Two changes made at the same moment no longer undo each other: saving one account setting cannot turn another one off,
  and a "don't ask again" period cannot start from a request that was already cancelled.
- A device that is signed out, or whose user is disabled, cannot finish a sign-in, passkey, connection, token, invite,
  approval, share or loosened setting it had already started.
- Recovery is one step: the link is used up, the new passkey added and the old devices removed together, or nothing
  changes. Two links used at the same moment could leave a user without any passkey. Recovery links stop working when the
  user is disabled, and cannot be made for a disabled user.
- Connecting the same OAuth app twice at the same moment leaves one connection instead of two.
- Removing a passkey, signing out other devices, using a recovery link and disabling a user now cancel unused
  add-device links. A device you removed could use one to add a new passkey. A recovery also cancels the user's other
  unused recovery links.
- The same four actions, and taking the admin role away, now cancel the unused invite and recovery links that the user made
  as an admin. A removed device or a former admin could still use them, also to add a new admin. If you invited someone
  shortly before, send a new link.
- "Don't ask again" ends when the account is removed from the connection, or when "Ask me first" or "always ask" is
  turned back on. It used to come back.
- Revoking a connection cancels its waiting requests, and an agent that was already waiting gets no code.
- Denying a request also denies the other requests that connection has waiting for the same account, and ends a "don't
  ask again" period for it. Identical requests sent at the same moment share one approval and one notification.
- Disabling a user revokes their AI connections and "don't ask again" periods for good. They used to work again after
  the user was enabled. Enabling a user who was disabled by an older version revokes them too.
- `expires_days` must be a whole number from 0 to 3650, or left out. Text such as `30 days` used to create a token that
  never expires.
- Characters that people cannot see but an AI can read are removed from AI reasons and from new account, connection
  and user names.

### Added
- After signing in with a recovery link, the app says once that the AI connections from before the recovery still work
  and offers to revoke all of your AI connections.
- The banner for a waiting request shows the agent's reason.
- The activity log links each approved code to its approval.

### Changed
- `npm run deploy` stops when a migration fails, instead of deploying new code on the old schema. Only a first deploy,
  where the database does not exist yet, continues.
- An agent's `reason` can be at most 200 characters. A longer one is refused; it used to be cut.
- `next_code` is left out when you approved just that one request. It is still there when no approval is needed or a
  "don't ask again" period applies.
- The MCP tool `get_2fa_code` is no longer marked read-only, because it can notify you and use up an approval. Some MCP
  clients may now ask you before they call it.
- Allowing a request with a "don't ask again" period also settles the other requests that connection has waiting for the
  same account. They leave the list, and an agent still waiting gets its code.
- Dependencies: Hono 4.13.28, exact versions for every runtime package, and two unused packages (`cn`, `next-themes`)
  removed.

### Fixed
- Two passkeys removed at the same moment could leave you with none. Removing an unknown passkey is now a 404.
- Malformed request bodies get a 400 instead of a server error.
- One account without a usable name no longer stops the accounts after it in a Google Authenticator export.
- The READMEs say which requests the activity log merges and how often access notifications are sent.
- Settings and the threat model say that a removed device keeps getting notifications until you remove it under "Devices
  that get notifications".
- The READMEs said the push notification contains the agent's reason. It does not: tap it to see the reason.
- The comparison with other tools is checked again and links its sources. SECURITY.md describes every way to update.

## [2.3.0] - 2026-12-07

A round of first-time-user fixes: deploying, the first sign-in, adding a phone, connecting an AI and approving it.

### Added
- **Add a device by QR code.** Settings and the vault show a QR code for a one-time link (10 minutes, needs a fresh
  identity check, 20 a day). Opening it on the phone adds a passkey there and signs in. Your other devices get a
  notification, and the activity log shows "created an add-device link" and "added a passkey on a new device".
- **Root secret problems get their own page.** When `AGENTOTP_SECRET` is missing or can't be read, the site says so
  and how to fix it instead of failing on setup. The setup page explains what to do when the pasted secret is
  wrong, and accepts a pasted `AGENTOTP_SECRET="..."` line.
- A get-started checklist on the vault (hide it once done), and a notice when an account has "Ask me first" on but
  no device has notifications turned on.
- **Updating a copy made by the Deploy button.** Those copies are clones, not forks, so GitHub has no Sync fork.
  Actions → Update AgentOTP (`.github/workflows/update.yml`) installs a release, keeps your Worker name, vars and
  D1/KV ids, drops the upstream Dependabot config and refuses to go back to an older version.
- When you create an API token or allow a connector, you can turn on "Ask me first" for each account right there.
- Every AI setup tab ends with a "Try it" step.
- `npm run deploy` ends with "AgentOTP is deployed", the site's address and the next step. The Deploy to Cloudflare
  button leaves people on the build log, which used to end without saying what to do.
- A root-secret generator page (`docs/secret/`, served by GitHub Pages) that makes the secret in the browser and sends
  nothing, in English or Traditional Chinese. The READMEs list four ways to make the secret: that page, a Mac Terminal
  command, a Windows PowerShell command, or a password manager.

### Changed
- The READMEs start with a numbered "Get started" (what you need, make the secret, deploy, open on your phone,
  notifications, connect your AI). docs/deploy.md explains every field on Cloudflare's deploy page, including not
  turning on Cloudflare Access, and what to do when the deploy fails.
- One name for the approval setting everywhere: "Ask me first" / 「先問我」. Vault cards show "Asks you first".
- Approval page: a live countdown, an Allow button that stays put, "Ask me again" choices under it, and "always
  allow" as a separate step you confirm.
- Activity: denials have a red mark, repeated denials are merged, and rows name the account or connection.
- Claude Code setup commands use `--scope user`, so the server works in every folder.
- The consent page shows the AgentOTP name and who is signed in, and warns about ticking an account only after you
  press Allow.
- Settings has an Advanced section for key rotation; toasts sit bottom-right on desktop; the sign-in button is
  shorter.
- `npm run deploy` hides the expected migration error on a first deploy and skips a second `vite build` on
  Cloudflare's build servers.
- CI and CodeQL run only in kuanlinb/agentotp, not in copies, so copies don't spend Actions minutes on them.
- Dependabot no longer opens pull requests: the project's Dependabot config is gone, so copies made by the Deploy
  button don't get it either, and the first Update AgentOTP run removes it from older copies even when there is no
  new version (merging one of those pull requests would deploy straight to the site). Security alerts stay on, and
  dependency updates are committed by hand.
- Updated Hono 4.13.23, zxing-wasm 3.1.8, Radix UI 1.8.3, axe-core 4.14.1 and the two fonts.
- The setup steps no longer say to open the site on your phone first: set it up where you have the root secret,
  then add the phone from Settings with a QR code.
- `vite.config.ts` no longer uses `__dirname`, so builds stop printing Vite's config-loader warning four times.

### Fixed
- Any root secret of 43 or more characters now works, such as a password-manager password. Before, some lengths
  failed on the setup page. Secrets that worked before give the same key; the Node scripts match.
- When no device of the approver has notifications on, the AI is no longer told a notification was sent; it is told
  to have them open the site.
- After you allow a request, the message now says that an AI still waiting gets the code right away.
- Cancelling a passkey prompt shows "cancelled" instead of a generic error.
- Cancelling the passkey prompt on the sign-in page no longer suggests you haven't registered.
- Turning on "Ask me first" warns about notifications only when no device has them on, not just this one.
- The API token dialog says why Create is greyed out (tick an account first).
- The add-phone link says that closing its window cancels it; the phone's error page says so too.
- On a phone, the passkey help no longer points to an "Add your phone" button that only computers show.
- When an AI asks for an account its connection can't use, the message says so instead of "no account matches".
- A failed test notification says what to do next. Settings explains the difference between passkeys, notification
  devices and signed-in devices, and that removing a passkey signs its device out.
- Backup settings point to where restoring is (Add account → Backup file).
- iPhone instructions mention that on iOS 26 Share is under ⋯. After adding an iPhone that isn't on the Home Screen
  yet, the main button no longer opens Settings, where notifications can't be turned on.
- Activity shows what became of each approval request: approved, denied, or expired with no answer. Requests nobody
  answered stay under "Needs attention"; handled ones leave it.
- The "Try it" example after creating an API token uses an account the token can reach, and on Windows the script
  example uses `curl.exe`, which works in Windows PowerShell.
- On the consent page, the "pick an account" warning shows above the buttons, where a phone can see it.
- Notification help says "AgentOTP's Settings tab", so iPhone users don't look in the iOS Settings app. The vault
  checklist says the phone step is checked once the phone has notifications on, and no longer mentions ChatGPT,
  which has no setup tab yet.

## [2.2.0] - 2026-12-07

First public release. Since 2.1.0 it closes many security gaps found in review, and sharing an account now needs
the other user to accept.

**Upgrading from 2.1.0:** this release adds migrations `0005_session_passkey.sql` and `0006_share_accept.sql`.
`npm run deploy` applies them before the new code goes live; with a `wrangler.prod.jsonc` overlay, run
`npm run deploy -- --migrate`. Existing shares count as accepted.

### Security
- Removing a passkey now signs out the sessions that signed in with it (for example a lost phone). Sessions
  created before this version did not record their passkey, so removing any passkey signs those out too, except
  the current one. Needs migration `0005_session_passkey.sql`.
- Unsharing an account now revokes the grantee's "don't ask again" grants and pending approvals for it, so a
  later re-share asks the owner again.
- Without a root secret (`AGENTOTP_SECRET`, or legacy `ENC_KEYS`) every API, sign-in, MCP and OAuth route now
  returns 503 `no_root_secret` instead of running with a guessable login-signing key. `/healthz`, `/auth/setup/*`
  and the static app still load.
- Push subscriptions are accepted only for the browser push services (Google, Mozilla, Apple, Microsoft), so a
  signed-in user cannot make the Worker POST to any URL. A subscription moved from another user is logged.
- The login challenge signature is compared in constant time.
- Key rotation: the admin key panel now counts the stored push key, so the old secret is not removed while push
  still depends on it. Accounts whose key is no longer configured are reported instead of stalling the
  re-encryption, and a damaged row is skipped instead of failing the whole batch.
- `scripts/offline-decrypt.mjs` no longer shows the backup passphrase as you type, and refuses backups whose key
  settings are outside the range the web app accepts.
- New activity-log events: `invite.revoke`, `session.revoke_others`, `push.add`, `push.remove`.
- Turning off an account's approval or access notifications, or a connection's "always ask", always needs passkey
  re-authentication. These switches now accept only `true` or `false`; before, sending `0`, `null` or `""` turned
  approval off without re-authentication.
- OTP algorithm names are checked against the three supported names only. Before, names such as `constructor` passed
  the check, and sharing such an account broke the other user's vault page. The vault page now also shows one
  unreadable account as dashes instead of failing as a whole.
- Adding a sixth push device, which removes the oldest one, needs passkey re-authentication, so a stolen session
  cannot replace the owner's devices with its own.
- The activity log no longer shows another user's IP address, location or browser (for example the person you share
  an account with); it still shows who did what.
- Sharing an account now needs the other user to accept it (migration `0006_share_accept.sql`; existing shares count
  as accepted). Until then it is not in their vault and their activity is not logged for the owner. Each user can send
  30 share invitations a day.
- Accounts shared by a disabled user stop working for everyone they were shared with.
- When only the grantee's connection has "always ask", the grantee approves the request instead of the account owner.
  Approvals and "don't ask again" grants count only when they come from the person who has to approve.
- More actions need passkey re-authentication: renaming an account, connection or passkey, removing a push device
  from the list, switching a connection to all accounts, and signing out other devices. Several push subscriptions sent
  at once can no longer push out the owner's devices.
- Creating a recovery link notifies the user, and using it notifies their old devices before they are removed.
  Recovery links, disabling a user and role changes appear in the affected user's activity log.
- Approval requests from another user's AI no longer show that AI's IP address or browser.
- Key rotation pages through accounts, so damaged rows no longer stop it partway. The admin disable switch and OAuth
  consent accept only `true` or `false`. Opening `/authorize` repeatedly no longer piles up consent cookies.
- New `DCR_DAILY_LIMIT` setting for the daily dynamic-registration limit; `0` turns registration off.
- Invalid tokens on `/mcp` are counted in D1 like on `/api/v1`. The in-memory rate limiter no longer resets every
  counter when it fills up. IPv6 addresses are grouped by prefix after expanding `::`, and new-connector registration
  is limited per IPv6 /48. When the daily registration limit is reached, the error names the alternatives (URL-based
  client ids, `abx_` tokens).
- Accepting a share invitation needs passkey re-authentication. A user can hold at most 20 pending invitations, apart
  from the 100 accepted shares, so unanswered invitations cannot fill up the limit.
- When the grantee approves a request on a shared account (their connection has "always ask"), the owner still gets
  the access notification, and the approval appears in the owner's activity log. A grantee's denial no longer blocks
  the owner's approval flow for five minutes, and the other way round. "Don't ask again" grants the owner gave
  earlier no longer count when only the grantee's connection has "always ask"; the grantee has to grant again.
- Removing a share that does not exist returns 404 and writes nothing to the owner's activity log.
- Revoking a recovery link appears in the affected user's activity log.
- Export skips accounts that cannot be decrypted and names them, instead of failing the whole backup; a failed export
  no longer counts toward the daily limit. An empty `DCR_DAILY_LIMIT` means the default (100) instead of 0.

### Changed
- Dependencies updated: `@cloudflare/workers-oauth-provider` 1.4.0, `@simplewebauthn/server` 14.1.0, wrangler 4.171,
  TypeScript 7, Vite 8.4, Vitest 5.1, lucide-react 1.88, Playwright 1.65, and the GitHub Actions in CI. `npm audit`
  reports no known issues; the PWA build pins `glob` 15 under `workbox-build` until workbox drops `glob` 11.
- `scripts/gen-secrets.mjs` now generates `AGENTOTP_SECRET` (and an optional `VAPID_SUBJECT`) instead of the
  legacy `ENC_KEYS`, and refuses to overwrite an existing file.
- Renamed from Authbox to AgentOTP. The root secret is now `AGENTOTP_SECRET` (and `AGENTOTP_SECRET_PREVIOUS`); the
  old `AUTHBOX_SECRET` names keep working, and if both are set the old one still decrypts existing data. Cookie
  names, `abx_` tokens, key derivation and the backup file format are unchanged, so existing data, sessions, tokens
  and backups keep working.
- Remote scripts (`bootstrap.mjs`, `backup.mjs`, `cleanup-after-test.sh`) read the instance URL and database from the
  overlay or the `ORIGIN` environment variable instead of a hard-coded deployment.
- `tests/e2e.mjs` also accepts the target URL from `E2E_BASE`.
- Scripts run wrangler with node directly instead of through a shell (`backup.mjs` used to split its SQL on Windows),
  and create secret files with an exclusive create.
- THREAT_MODEL.md: corrected the cookie-key derivation and the `/setup` claim rules, and documented that a user an
  account is shared with can add it to their own AI connections. READMEs no longer mention dark mode.

### Added
- Open-source packaging: Apache-2.0 license, security policy and `/.well-known/security.txt`, contributing guide,
  code of conduct, issue and PR templates, English and Traditional Chinese READMEs, English threat model.
- Deploy to Cloudflare button. The public `wrangler.jsonc` has no account-specific ids; `npm run deploy` creates
  D1 and KV on the first run and applies migrations.
- `scripts/deploy.mjs` with an optional, gitignored `wrangler.prod.jsonc` overlay for existing instances;
  `docs/deploy.md`; binding descriptions in `package.json`; `.dev.vars.example`.
- Dependabot and CodeQL.
- README demo animation (`docs/demo.gif`), recorded from a local instance with test accounts by `scripts/demo/`.


## 2.1.0 - 2026-11-02

Prepared for public release but not published; the public history starts at 2.2.0.

### Added
- Passkey-only web app (PWA) with invites, per-user vaults, sharing, QR scan / screenshot / paste / manual import,
  Google Authenticator export import, English and Traditional Chinese.
- One root secret (`AGENTOTP_SECRET`) with HKDF-derived keys, first-run `/setup` and break-glass `/recover`.
  Deployments that use `ENC_KEYS` keep working.
- Remote MCP (`2026-07-28` plus the legacy handshake) with OAuth, `abx_` tokens and REST. `pending_approval` is a
  normal result with `retry_after_seconds`; `reason`, `wait_seconds` and `min_validity_seconds` parameters.
- Approvals by push notification, time-boxed and "always" grants, per-connection "always ask", notify on access.
- Encrypted backup and restore, Google Authenticator and `otpauth://` export, offline decrypt script, root-secret
  rotation with rekey.
- Admin tools: users, roles, invite expiry, instance health and `/healthz`.
- OAuth consent state in an encrypted cookie, so `/authorize` does not write to D1.
- Unit tests, a portable e2e runner and CI.

### Fixed
- Push subscriptions are only removed on 404/410; other push errors are recorded instead of silently dropping devices.
- Notification clicks only open same-origin URLs.

[Unreleased]: https://github.com/kuanlinb/agentotp/compare/v2.4.1...HEAD
[2.4.1]: https://github.com/kuanlinb/agentotp/compare/v2.4.0...v2.4.1
[2.4.0]: https://github.com/kuanlinb/agentotp/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/kuanlinb/agentotp/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/kuanlinb/agentotp/releases/tag/v2.2.0
