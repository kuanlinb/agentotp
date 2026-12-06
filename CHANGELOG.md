# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and versions follow [Semantic Versioning](https://semver.org/). The running version is shown at `/healthz`.

## [Unreleased]

### Fixed
- A root secret made by a password manager (43 or more letters and digits) now works at any length. Before, some
  lengths (45, 49, …) failed on the setup page; the Node scripts already read them, and still get the same key.

### Changed
- The deploy page, READMEs and `docs/deploy.md` suggest a password-manager password as the root secret and give a
  Windows PowerShell command next to `openssl`.
- `vite.config.ts` no longer uses `__dirname`, so builds (including Cloudflare's) stop printing Vite's config-loader
  warning four times.

### Added
- `npm run deploy` ends with "AgentOTP is deployed", the site's address and the next step. The Deploy to Cloudflare
  button leaves people on the build log, which used to end without saying what to do.
- docs/deploy.md has a short "If the button's deploy fails" section for the two errors seen while testing the
  Deploy to Cloudflare button.
- A root-secret generator page (`docs/secret/`, served by GitHub Pages) that makes the secret in the browser and sends
  nothing. It picks English or Traditional Chinese from the browser, and an English / 中文 button switches between
  them (`?lang=en` or `?lang=zh` in the link also works). Right under the deploy button, the READMEs now list four ways to make the secret: that page, a Mac
  Terminal command, a Windows PowerShell command, or a password manager, each with step-by-step instructions.
- After you allow a request, the message now says that an AI still waiting gets the code right away; before, it
  said the AI would only get it on its next call.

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

[Unreleased]: https://github.com/kuanlinb/agentotp/compare/v2.2.0...HEAD
[2.2.0]: https://github.com/kuanlinb/agentotp/releases/tag/v2.2.0
