# Threat model

AgentOTP holds TOTP secrets: the second factor for other people's accounts. This document says what it protects,
what it does not, and who you have to trust. It has not been reviewed by a professional auditor.

## Root of trust: the Cloudflare account

**Whoever controls the Cloudflare account that runs the Worker can read every TOTP secret in the instance.**
They can read the Worker secrets (`AGENTOTP_SECRET`, or `ENC_KEYS` on older deployments), read the D1 database,
and deploy code that logs whatever it decrypts. Nothing in AgentOTP can defend against that, so:

- Protect the Cloudflare account with a hardware security key or passkey, and keep the number of members small.
- Scope API tokens narrowly and delete the ones you no longer use. Run `wrangler logout` on machines you don't deploy from.
- If you deployed with the Deploy to Cloudflare button, your GitHub repository is also part of the root of trust:
  anyone who can push to it can change the code Workers Builds deploys.
- Updating means trusting the AgentOTP repository. The Update AgentOTP workflow in such a copy fetches the updater
  script from the current `main` of `kuanlinb/agentotp` and runs it with write access to your repository, even when
  you pick an older release tag. Whoever controls that repository controls what the workflow installs. It runs only
  when you start it.
- If you make the root secret with [the generator page](https://kuanlinb.github.io/agentotp/secret/), you trust that
  page at that moment. It is served by GitHub Pages from `docs/` on `main`, and shares the `kuanlinb.github.io` origin
  with that account's other Pages sites. The page sends nothing, but a changed page could. The other ways in the
  README (a terminal command or your password manager) do not involve it.
- Other users of an instance (family, friends, a small team) are trusting the instance admin and Cloudflare.

The second root is the **root secret** `AGENTOTP_SECRET`. It exists only as a Worker secret and in the admin's
offline copy (a password manager). The data key, the login HMAC key and the setup proof key are derived from it
with HKDF; the OAuth consent cookie key is a SHA-256 hash of the login HMAC key. Without a root secret the Worker
refuses every API, sign-in, MCP and OAuth request (503) instead of falling back to a guessable key. Losing it means losing every secret in the vault; leaking it together with a database
copy means losing all of them to the attacker.

## Assets

| Asset | Where it lives | Protection |
|---|---|---|
| TOTP secrets | D1, `accounts.secret_ct` | AES-256-GCM. The additional data binds the account id, owner and key version, so a ciphertext moved to another row fails to decrypt. |
| Root secret | Worker secret | Never sent to the browser or stored in D1. Setup and recovery prove possession with an HMAC over a server nonce, computed in the browser. |
| Sessions | `__Host-` cookie | HttpOnly, Secure, SameSite=Strict. 7 days idle, 30 days maximum. Sensitive actions need a passkey check within the last 5 minutes. |
| Agent credentials | D1 (`abx_` tokens as SHA-256), KV (OAuth tokens) | 256-bit random tokens; only hashes stored. Malformed tokens are rejected before any database read. |
| Audit log | D1 | Written for every code issued to an agent, every approval, export and admin action. Refused lookups are merged, at most one entry a minute per connection. Kept 180 days. |

## Threats and mitigations

| Threat | Mitigation |
|---|---|
| Database copy leaks (backup, D1 export) | Secrets are encrypted with keys derived from a root secret that is not in the database. |
| Password guessing and phishing | No passwords. Passkeys only, bound to the instance's domain, with user verification required. |
| Stolen session cookie | Short idle timeout, `__Host-` cookie, and fresh passkey verification for exports, tokens, sharing, approvals and admin actions. Anything that weakens a protection or could mislead the owner also needs it: turning off approval, access notifications or a connection's "always ask", widening a connection (including switching it to all accounts), renaming an account, connection or passkey, removing a push device from the list, adding a sixth push device, and signing out other devices. Such a session can still read the current codes in the app. |
| Lost or stolen signed-in device | Removing the device's passkey signs out the other sessions that signed in with it. The session you remove it from stays signed in, also if it used that passkey: use "Sign out" there. "Sign out other devices" ends all other sessions. Both, and a recovery link, also cancel add-device links and passkey setups that were not finished, and the unused invite and recovery links that this user made as an admin, so the device cannot use them to come back. Two things stay. A recovery link that another admin or the root secret made for the user works until it is used or expires: signing out other devices from the lost device does not cancel it. (An admin's lost device can still revoke it under "Unused invites" while it is signed in.) If the device was an admin's, users it already added stay: check the user list. A sign-in, passkey, connection, token, invite, approval or loosened setting that the device had already sent is checked again when it is saved, and refused. Other requests it had already sent, such as an export, can still finish. None of them revokes AI connections, API tokens or "don't ask again" periods: if a token was on the device, revoke its connection under AI connections. After a recovery the app says so once and offers to revoke them all. Removing the passkey and signing out other devices do not stop push notifications to the device: it keeps getting them, with account and connection names, until you remove it under "Devices that get notifications" in Settings. A recovery link removes every notification device. |
| CSRF | Every non-GET request to `/auth` and `/app-api` must carry an `Origin` equal to the instance URL and a JSON body. |
| XSS | React escaping and a strict CSP (same-origin scripts only, `frame-ancestors 'none'`). Agent-supplied `reason` text is shown as plain, labelled untrusted text. |
| Leaked agent token | A connection only sees the accounts chosen for it; per-minute and per-day code limits; every released code logged; optional approval per account. The connection, its accounts, the approval settings and the approval itself are checked again at the moment a code is released, so revoking a connection or turning approval on also applies to a request that is already running. |
| Prompt-injected agent asks for other codes | Same as above: connection scope, approval for important accounts, the activity log and access notifications (at most one per connection and account in each 10-minute window). |
| Agent uses an approval for something else | An approval counts for one connection, one account and the reason you saw. A request with another reason is a separate request with its own notification, up to 30 a day per connection. A retry may carry the `approval_id` it was given: then only that request's answer counts, and its reason can be worded differently. One approval releases one code, without the next one. The reason is written by the agent and nothing checks that it is true. Denying a request denies everything that connection has waiting for the account and new requests for 5 minutes, and ends a "don't ask again" period. A single request you had already allowed stays allowed. A "don't ask again" period covers every reason until it ends, including requests that connection already has waiting for the account; it ends early when the account leaves the connection, or when "Ask me first" or "always ask" is turned back on. |
| Malicious OAuth client (consent phishing) | The consent page shows the client name and redirect host, warns about hosts it doesn't recognise, and needs a passkey to allow. |
| Token brute force | 256-bit tokens; per-IP limits on failed attempts. |
| Abuse of sharing | A share takes effect only after the other user accepts it; until then the account is not in their vault and nothing about them is logged for the owner. Each user can send 30 share invitations a day. A user an account is shared with can view codes, leave the share, and add the account to their own AI connections. They cannot export, delete, re-share or change it. If the owner turns on "require approval" for the account, every code their AI asks for needs the owner's approval; if only the grantee's connection has "always ask", the grantee approves it. Unsharing removes the account from their connections and revokes any "don't ask again" grants for it. Each side sees who did what in the activity log, but not the other user's IP address, location or browser. Accounts shared by a disabled user stop working for everyone they were shared with. The owner writes the account's name, and the grantee's AI reads it; characters that people cannot see are removed from new names, but the visible text could still try to instruct that AI. |
| Disabled user | Disabling signs the user out and revokes their AI connections, "don't ask again" periods, add-device links and recovery links, and the unused invites they made as an admin. Taking the admin role away cancels those invites too. A recovery link cannot be made for a disabled user. Enabling them again brings back their passkeys, accounts and shares, not their connections: those have to be set up again. |
| Account taken over with a recovery link | Creating a recovery link notifies the user and is in their activity log; using it signs out their old devices and notifies them one last time. Disabling a user or changing their role is in their activity log too. |
| Instance claimed by a stranger before the owner | `/setup` only succeeds with an HMAC proof from the root secret, and each nonce works once. It stays open until the first admin finishes registering a passkey, and opens again only if every admin is disabled; both cases still need the proof. |
| Admin loses every passkey | Break-glass `/recover` with the root secret. It is audited and sends a push to every admin. Set `BREAK_GLASS=0` to turn it off and use `scripts/bootstrap.mjs recover` (needs Cloudflare access) instead. |
| Push notification opens an attacker URL | The service worker only opens same-origin URLs from a notification. |
| Worker used to send requests to arbitrary URLs | Push subscriptions are accepted only for the browser push services (Google, Mozilla, Apple, Microsoft), and outbound fetches are limited to public addresses. |
| Request to a preview or other hostname | Once the URL is pinned, other hosts get a 308 redirect (GET) or HTTP 421, so passkeys and cookies only work on one origin. |

## Not protected

- **An agent that has the code and the password.** For that site, two-factor authentication becomes one factor for
  the agent. That is what this service is for; approvals and scoping limit it, they do not remove it.
- **A malicious or compromised Cloudflare account, Cloudflare itself, or a malicious instance admin.**
- **A fully compromised user device** that can drive the signed-in app and its passkey.
- **Availability on the free plan.** The daily quotas (100,000 requests; D1 and KV write limits) can be used up by a
  flood of requests, which stops the service until UTC midnight. Mitigations:
  - Rate limiting uses in-memory counters (Cloudflare's rate-limit binding did not block in tests on the free plan);
    only failures (bad tokens, failed sign-ins) and authenticated code requests write counters to D1.
  - Sign-in challenges are HMAC-signed instead of stored; only a successful sign-in is recorded for replay protection.
  - OAuth consent state lives in an encrypted cookie, so `/authorize` does not write to D1.
  - If the audit log cannot be written, people can still see their codes (the failure is logged), so a quota
    exhaustion does not lock you out of your own accounts in the app.
  - IPv6 clients are limited per /64 (per /48 for new OAuth clients). New OAuth clients are limited to 5 per IP per day
    and 100 per instance; a few dozen addresses can use up the instance limit for the day. Clients that use a URL as
    their client id and `abx_` tokens are not affected. Set `DCR_DAILY_LIMIT` to change the limit, or to `0` to turn
    dynamic registration off.
- **Side channels in the Workers runtime** and bugs in dependencies (`@simplewebauthn/server`,
  `@cloudflare/workers-oauth-provider`, Hono). Dependabot security alerts and CodeQL run on the repository; the maintainer reviews and commits dependency
  updates by hand.

## Reporting

See [SECURITY.md](SECURITY.md).
