# Release audit (chunk 10c, 2026-12-05)

Scope: every commit on every ref (`git log -p --all`, 46 commits at audit time), the current files,
and every version of the screenshots that show the settings page or an ingest token.

**Result: clean.** No secrets, tokens or personal health data in the history. One minor item (a
domain name in an old GOAL.md line) is noted below for John to decide; nothing needs a history rewrite.

## What was checked

| Check | Result |
|---|---|
| Token patterns (GitHub, Notion, AWS, OpenAI-style `sk-`, Slack, Google API, private keys, JWTs) | none |
| Runs of 32+ hex chars outside `package-lock.json` / generated `worker-configuration.d.ts` | none |
| Long opaque strings outside generated files | only two public help-centre URLs (AGENTS.md) and a fake long test string (UI audit) |
| `.dev.vars` tracked or its values in history | never tracked; local values not found (`checks/run.sh secrets`) |
| `OWNER_PASSPHRASE=` with a value | none; `.dev.vars.example` has it empty |
| Reference repo ids (health-mcp KV ids, Notion data source ids, old bloodwork data source id) | none |
| Reference repo domain | see "Domain" below |
| Tailscale / public IP, host name, home paths | none |
| E-mail addresses | only the commit author e-mail (accepted) and `@evil.example` test values |
| Owner name / GitHub user | LICENSE copyright, repo URL, deploy button URL: intended for a public repo |
| Medication and supplement names | only generic fake ones (vitamin D3, magnesium, creatine, fish oil, zinc, metformin in examples); seed check confirms no e-mails, phones or author name in demo data |
| Health values | only the fake demo persona and test fixtures (`checks/fixtures`, `src/demo-seed.js`) |
| Screenshots with a token (`docs/ui-audit/shots/*token*`, `full/*settings*`, `docs/screenshots/settings-*`, all 24 historical versions) | token always shown as "(redacted)" or "(test token redacted)"; earlier settings shots are the demo with no token; all tokens were throwaway local test tokens anyway |

Medication names were compared against the health-mcp reference repo's docs and scripts only, not
John's live health data.

## Domain (John decides)

- A GOAL.md decision line (added in commit `4c9b83e`) named the domain of John's own health-mcp
  instance. Not a secret, but it links this public repo to John's private instance.
- Fixed in the current GOAL.md (now says "its own domain"). The old line stays in git history.
- Options: leave it (low risk: a domain name, the instance is behind sign-in), or rewrite history
  before making the repo public. Not done here: history rewrites are John's call.

## Release readiness

- `wrangler.jsonc`: D1 and KV bindings carry default names and placeholder ids. The Deploy to
  Cloudflare docs ask for default resource names and ids per binding; the button provisions new
  resources and writes their ids. `npm run deploy` applies D1 migrations by binding (`DB`) before
  `wrangler deploy`, as the docs show.
- `.dev.vars.example`: only `OWNER_PASSPHRASE`, with a description; `package.json`
  `cloudflare.bindings.OWNER_PASSPHRASE.description` gives the button's prompt text.
- `package.json`: `license` MIT, `repository`, `engines.node >=22.12`.
- `SECURITY.md`: private reporting via GitHub. When the repo goes public, turn on
  Settings -> Code security -> Private vulnerability reporting so the button exists.
- CI: `.github/workflows/ci.yml` runs typecheck and `bash checks/run.sh all` offline; no secrets, no
  Cloudflare login, no AI keys.
- The Deploy button only works once the repo is public (Cloudflare requirement).
