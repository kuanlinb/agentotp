# Contributing

Thanks for helping. Bug reports, docs fixes and translations are as welcome as code.

## Before you start

- For anything bigger than a small fix, open an issue first so we can agree on the approach.
- Security problems go through [SECURITY.md](SECURITY.md), not public issues.
- By contributing you agree that your work is licensed under [Apache-2.0](LICENSE), and you follow the
  [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

Node.js 22 and npm. Python 3.12 only for the MCP SDK test.

```bash
npm ci
npm run dev:setup                     # .dev.vars with a throwaway root secret and TEST_MODE=1
npm run dev                           # http://localhost:5173
npx playwright install chromium       # once, for the e2e test
python -m venv .venv && .venv/bin/pip install -r tests/requirements.txt   # Windows: .venv\Scripts\pip
```

## Checks (CI runs all of them)

```bash
npm run typecheck
python3 scripts/check-i18n.py         # UI and server strings belong in the i18n dictionaries
npm test                              # unit tests
npm run build
npm run e2e                           # resets the LOCAL database, then runs the browser e2e and the MCP SDK test
```

The e2e test only talks to `http://localhost:<port>` unless you pass another URL. Never point it at an instance you
don't own.

## Guidelines

- Keep the free plan in mind: 10 ms CPU and 50 subrequests (including D1 queries) per request. Measure with
  `tests/cpu_report.mjs` if you touch the vault or approval paths.
- Migrations are additive only (`migrations/000N_*.sql`); existing instances apply them before the new code runs.
- Text people see goes into `web/src/i18n/*` (English and Traditional Chinese). Agent-facing text and server error
  messages are English with a stable `error` code.
- New behaviour needs a test: a unit test in `test/unit/` or a step in `tests/e2e.mjs`.
- Don't add dependencies for small things. Prefer exact versions in `package.json`.
- Commit messages: a short imperative subject line, then why the change is needed.
