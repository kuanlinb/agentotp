# Security policy

AgentOTP stores second factors for other accounts, so security reports get priority over everything else.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through GitHub:
<https://github.com/kuanlinb/agentotp/security/advisories/new>

Include what an attacker needs (for example: a signed-in user, an agent token, network access only), the steps to
reproduce, and the impact. A proof of concept against your own local instance (`npm run dev`) is ideal. Never test
against an instance you don't own.

What to expect:

- An acknowledgement within 3 days.
- An assessment and a fix plan within 14 days. Critical issues (secret disclosure, authentication bypass) are fixed first.
- Credit in the advisory and the changelog, unless you prefer not to be named.

## Supported versions

Only the latest release on the default branch gets security fixes. Update your instance as described in
[docs/deploy.md](docs/deploy.md#updating): a copy made by the Deploy button with **Actions → Update AgentOTP**, a fork
with **Sync fork**, a command-line install with `git pull`, `npm ci` and `npm run deploy`.

## Scope

In scope: the Worker, the web app, the service worker, the scripts in `scripts/`, and the documented deployment.

Out of scope:

- Attacks that need control of the Cloudflare account or the root secret. They are the root of trust by design;
  see [THREAT_MODEL.md](THREAT_MODEL.md).
- Using up the free-plan daily quotas with a flood of requests (a known limitation, documented in the threat model).
- Missing headers or best practices without a demonstrated impact.

## What AgentOTP already assumes

Read [THREAT_MODEL.md](THREAT_MODEL.md) before reporting, so we can talk about the same assumptions.
