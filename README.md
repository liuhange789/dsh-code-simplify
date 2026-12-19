# dsh-code-simplify

**Find the dead weight in the code you just changed — and delete it safely.**

Simplify scans only your recent changes (not the whole repo), points at concrete lines worth removing, and applies the safe mechanical fixes with a backup and a test-gated rollback.

- **No config, no API key.** Pure static analysis, offline.
- **Scoped to your diff.** `diff`, `staged`, a single `file`, or a `dir`.
- **Safe by default.** Read-only until `simplify_apply({confirm:true})`; every touched file gets a `.bak`; `run_tests:true` restores backups when tests fail.

## Install

```bash
dsh plugin --profile web add dsh-code-simplify
```

## Rules

| Rule | What it finds | Auto-fix |
| --- | --- | --- |
| `boolean-return` | `if (x) return true; else return false;` | ✅ → `return Boolean(x);` / `return !(x);` |
| `duplicate-branch` | `if (c) { A } else { A }` with identical bodies | manual |
| `unused-import` | Named imports never referenced in the file | manual |
| `long-function` | Function body longer than 40 lines | — |
| `deep-nesting` | Function nesting 5+ blocks deep | — |

Every finding carries `file:line`, estimated lines saved, risk (`info` / `low` / `medium`) and a stable id like `util.js:2:boolean-return`.

## Tools & commands

| Tool | Purpose |
| --- | --- |
| `simplify_scan` | Scan `diff` (default) / `staged` / `file` / `dir`, cap with `max_findings` |
| `simplify_plan` | Order the findings into a plan; blocks exported-API changes unless `allow_api_change:true` |
| `simplify_apply` | Apply auto-fixes with `confirm:true`, optional `run_tests:true` → rollback on failure |
| `simplify_report` | Summarize the last scan by rule and estimated deletion |

```
/simplify
/simplify staged
/simplify file src/util.js
/simplify plan
/simplify apply
```

## Safety

- Never writes without `confirm:true`.
- `.bak` written before every modified file; restored automatically if `npm test` fails.
- Never edits exported APIs automatically.
- Zero dependencies, no network, no telemetry.

If Code Simplify saved you a cleanup, ⭐ [github.com/liuhange789/dsh-code-simplify](https://github.com/liuhange789/dsh-code-simplify)

MIT © liuhange