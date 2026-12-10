# BDCoder Review (GitHub Action)

A composite action that runs **BDCoder AI** on a pull request in read-only
mode and posts **one** comment with the real bugs it finds (file, line,
severity, why). On every new push to the PR the same comment is updated, so
the PR never fills up with bot comments.

The agent cannot change your code here: `bdcoder review` always runs with
Blueprint (plan mode) rules, so every tool that writes, edits or runs a
command is refused before any permission prompt.

## Quick start

1. Add your model key as a repository secret, for example `BDCODER_API_KEY`
   (Settings → Secrets and variables → Actions). Never put a key in a file.
2. Copy [`examples/bdcoder-review.yml`](examples/bdcoder-review.yml) to
   `.github/workflows/bdcoder-review.yml` in your repository.
3. Open a pull request.

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
- uses: jhfarhanyt20-coder/BDCoder-AI/action@v0.3.34
  with:
    api-key: ${{ secrets.BDCODER_API_KEY }}
    model: anthropic/claude-sonnet-4-5
```

The job needs `permissions: pull-requests: write` (and `contents: read`).

## Inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `api-key` | — (required) | Model key, from a secret. Exposed to the CLI only as `BDCODER_API_KEY`. |
| `model` | — (required) | A BDCoder profile or `provider/model` (`anthropic/…`, `openai/…`), or the model name your `base-url` serves. |
| `base-url` | empty | Any OpenAI- or Anthropic-compatible endpoint (OpenRouter, a gateway, a self-hosted server). |
| `format` | guessed | `openai-chat`, `openai-responses` or `anthropic`, for `base-url`. |
| `version` | `latest` | CLI release to install (`0.3.34`), `latest`, or `source` (pack the CLI from the action's own checkout). If the release has no CLI archive, the action packs it from source. |
| `base` | `origin/<PR base>` | Git ref to diff against. |
| `max-steps` | `30` | Most agent steps. |
| `fail-on` | `none` | Fail the check when a finding is at least `high`, `medium` or `low`. |
| `github-token` | `github.token` | Token `gh` uses to post the comment. |

Outputs: `findings` (count), `worst` (`high`/`medium`/`low`/`none`) and
`review-file` (the JSON from `bdcoder review`).

## Security notes

- **Forks:** GitHub does not give secrets to `pull_request` runs from forks,
  so the example skips fork PRs. Do not switch to `pull_request_target` with a
  checkout of the PR head: that hands your key to untrusted code.
- The key is passed as an environment variable only. BDCoder saves a
  `bdcoder-env` profile that *names* `BDCODER_API_KEY`; the key itself is never
  written to disk or printed.
- The comment text from the model is escaped (no HTML, no `@mentions`).

## Same thing without the action

The CLI runs anywhere Node.js 20+ runs:

```bash
npm install -g ./BDCoder-CLI-<version>.tgz
export BDCODER_API_KEY=...            # from your CI secret store
export BDCODER_MODEL=anthropic/claude-sonnet-4-5
bdcoder review --base origin/main --output json > review.json
```

Headless runs of any prompt:

```bash
bdcoder run -p "Explain the failing test in test/app.test.js" --output json --access readonly
git log -5 --oneline | bdcoder run - --output text      # prompt from stdin
bdcoder run --prompt-file task.md --access auto --max-steps 20 --output stream-json
```

| Flag | Meaning |
| --- | --- |
| `-p, --prompt <text>` / `--prompt-file <file>` / stdin | The prompt. `bdcoder run -` reads stdin; with no prompt, piped stdin is used. |
| `--output text\|json\|stream-json` | `json`: one result object. `stream-json`: one JSON event per line, then the result line. |
| `--access ask\|auto\|full\|readonly` | `readonly` uses plan-mode rules and never edits; it is not saved. |
| `--max-steps <n>` | Step limit (same as `--steps`). |
| `--model <id>` | Or `BDCODER_MODEL`. `BDCODER_API_KEY` and `BDCODER_BASE_URL` (+ `BDCODER_FORMAT`) set the provider with no config file. |

Exit codes: `0` done, `1` error, `2` a permission was needed and nobody could
answer it (the run stops instead of waiting), `130` interrupted.

`bdcoder review [--base <ref>] [--pr <n>]` reads the diff (`--pr` uses `gh pr
diff`), asks the agent in read-only mode for real bugs only, and prints the
findings as text or, with `--output json`:

```json
{"type":"review","base":"origin/main","status":"done","exitCode":0,
 "files":["src/sum.js"],"summary":"…",
 "findings":[{"file":"src/sum.js","line":3,"severity":"high","title":"off-by-one","why":"…"}]}
```
