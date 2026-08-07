# crs-ai-client

A web client for [code-review-server](https://code-review-server.readthedocs.io/) built around the
idea that you shouldn't have to read a pull request line by line to review it. Every PR opens with an
AI briefing — what changed, what could break, which files deserve your attention, and a hover-able
flowchart of the changed logic — with the diff underneath for when you want it.

![The review page: a flowchart of the changed logic, server plugin output and the diff in the centre
column, risk-ranked findings anchored to file:line in the right rail, and the changed-file list with
attention verdicts on the left.](docs/review-page.png)

## Running it

```bash
npm install
npm run dev          # http://localhost:5180
```

The app spawns `crs --server` itself and talks JSON-RPC 1.0 to it over stdio, so nothing else needs
to be running. It reads your existing `~/.config/codereviewserver.toml` and `~/.crs` database.

```bash
npm test             # diff-parser unit tests
npm run check        # svelte-check
npm run build && npm run preview   # production build on :3000
```

## AI providers

Summaries come from the first available of:

1. **Gemini API** — used when `GEMINI_API_KEY` is set. Structured outputs via `responseSchema`, so
   the response always matches the schema.
2. **Anthropic API** — used when `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`) is set. Gets real
   structured outputs too.
3. **`claude` CLI** — used when neither key is set, via your existing Claude Code auth. No setup,
   slightly slower, and the JSON contract is enforced by parsing rather than by the API.
4. **Nothing** — the briefing panel says so and the server's own plugin output still renders.

This is a preference order over the credentials you have, not a retry chain: whichever rung is
picked is the one that runs, and its failures are reported rather than quietly re-run on the next
rung. Set only the key for the provider you want.

The choice is printed to stdout once at startup, with the reason it landed there:

```
[crs-ai] AI backend: Claude CLI — /home/you/.local/bin/claude (no GEMINI_API_KEY or ANTHROPIC_API_KEY set — using your local Claude Code auth)
[crs-ai]   why: no GEMINI_API_KEY, ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN; found `claude` on PATH at /home/you/.local/bin/claude
[crs-ai]   model: claude-opus-5 (default)
```

Briefings are cached on disk under `.cache/summaries/`, keyed by a hash of the PR title, body, and
diff. Pushing new commits invalidates the cache; reopening a PR you've already reviewed is instant.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `CRS_BIN` | `crs` | Path to the code-review-server binary |
| `CRS_TIMEOUT_MS` | `120000` | Per-RPC timeout |
| `CRS_AI_MODEL` | `claude-opus-5` | Model used by both Claude paths |
| `CRS_GEMINI_MODEL` | `gemini-3.6-flash` | Model used by the Gemini path |
| `CRS_GEMINI_BASE_URL` | *(Google's endpoint)* | Gemini API base, for a proxy or a stub |
| `CRS_CLAUDE_BIN` | *(PATH lookup)* | Explicit path to the `claude` CLI |
| `CRS_AI_CLI_TIMEOUT_MS` | `300000` | Timeout for a CLI generation |
| `CRS_AI_HTTP_TIMEOUT_MS` | `600000` | Timeout for a Gemini API generation |
| `CRS_AI_CACHE_DIR` | `.cache/summaries` | Where briefings are cached |

## What it does

**Review list** (`/`) — every review the server tracks, in its configured sections, filterable by
state, repo, author, and text.

**Review page** (`/pr/:owner/:repo/:number`)

- **AI briefing** — TL;DR, risk level, realistic review time, risk-ranked findings anchored to
  `file:line`, things worth verifying, and a per-file `needs-attention / skim / skip` verdict. Every
  anchor scrolls the diff to that exact line.
- **Logic flow** — a mermaid flowchart of the control and data flow through the changed code. Hover
  any step for an explanation of what it does and why it matters; click to pin it. If the model emits
  mermaid that won't parse, the explanations render as a list instead.
- **Code peek** — directly under the flowchart, the hunk behind whichever step is hovered or pinned,
  scrolled to the `file:line` that step points at. Reading the flow costs no trip into the diff;
  clicking any line in it — or `Open in diff` — jumps to that line in the diff below when you do
  want the full context.
- **Code hotspots** — under the peek, the regions of the diff that actually cost attention to read,
  ranked `critical / high / moderate` and tagged with the kind of attention they want (logic, state,
  concurrency, …). Distinct from the findings rail: a hotspot needs nothing wrong with it, it is an
  answer to "if I only have fifteen minutes, what do I read?" — tests, generated files and
  boilerplate are excluded, and a mechanical PR gets an empty list rather than an invented one. Each
  card carries what to watch for, `+n/−n` counted from the diff itself, and expands into the code.
- **Server plugins** — output from whatever the crs config runs, collapsed in the left sidebar above
  the changed-file list. It is reference material rather than something you read every time, so it
  stays shut until clicked; a red dot on the header means a plugin failed.
- **Diff** — syntax-highlighted, with existing GitHub comment threads inline, and drafting of new
  inline comments and a top-level review note.

## Design

The UI follows the Stitch design **"AI-First Dashboard - Gruvbox Dark Edition"** (project
`13816121129141275770`): a 48px fixed toolbar, a 260px left sidebar, a 320px findings rail, Gruvbox
Dark tokens, Inter + JetBrains Mono, Material Symbols, and tight 2/4/8px radii. Tokens live in
`src/app.css` under the design's own Material-style role names, so the mapping back to the source
stays legible.

Four deliberate deviations, all because the design's control would otherwise be fake or unsafe:

| Design | Here | Why |
| --- | --- | --- |
| `Approve` / `Merge PR` buttons | `Sync` | This client has no GitHub write path; a merge button would be dead or dangerous. |
| `Repositories` / `Analytics` / `Settings` tabs | dropped | No such features — they would be dead links. |
| `Review Status: 85% Healthy` | risk-level meter | The model reports a risk *level*, not a score. A percentage would be a number nobody computed. |
| Sidebar `Files / Commits / Checks / AI Audit / Activity` | jump links + the real changed-file list | Same silhouette, but every row does something. |

## Writes

This client is **read plus local drafts**. Comments and review notes are stored by the server as
local drafts; there is no `SubmitReview` path, so nothing it does can reach GitHub. `Sync` refetches
a PR from GitHub and is the only outbound call it makes.

## Layout

```
src/lib/diff.ts              Pure diff parser + GitHub position accounting (unit tested)
src/lib/summary.ts           Briefing schema, shared by server and client
src/lib/server/crs.ts        JSON-RPC bridge to the crs subprocess
src/lib/server/ai.ts         Provider ladder: Gemini API -> Anthropic API -> claude CLI -> none
src/lib/server/summarize.ts  Prompt, JSON schema, disk cache, job dedupe
src/lib/components/          Briefing, logic diagram, code peek, hotspots, diff view, plugin panel
src/routes/                  List page, review page, /api/* endpoints
```

### The part worth knowing about

Comment positions are **diff positions, not line numbers**. GitHub counts from the first `@@` header
in each file — the next line is position 1, later `@@` headers each consume a position, and the
counter resets at every `diff --git`. The server also renders its diff as `marker + " " + content`
(one extra space after the `+`/`-`/space), so stripping only the marker leaves everything indented
by one. `src/lib/diff.ts` handles both, and `src/lib/diff.test.ts` pins the behaviour against a real
server payload whose two GitHub comments have known positions.
