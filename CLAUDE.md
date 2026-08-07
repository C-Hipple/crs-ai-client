# crs-ai-client

## Goal

A web client for [code-review-server](https://code-review-server.readthedocs.io/) (`crs`) built on
one premise: **a reviewer should not have to read a PR line by line to review it.** The AI briefing
is the product — the diff is the appendix you drop into when the briefing points you somewhere.

Everything on the review page is in service of "where do I actually need to look": risk-ranked
findings anchored to `file:line`, a hover-able flowchart of the changed logic, ranked code hotspots,
and per-file needs-attention/skim/skip verdicts that also drive the sidebar and the diff file
headers.

Findings and hotspots answer different questions and must not be collapsed into one list: a finding
is a specific objection ("this is wrong"), a hotspot is a region that costs attention to read
("slow down here"), and a region can be a hotspot with nothing wrong in it at all.

## Commands

```bash
npm run dev      # http://localhost:5180 — spawns `crs --server` itself
npm test         # vitest; the diff parser is the only unit-tested module and should stay that way
npm run check    # svelte-check — must stay at 0 errors, 0 warnings
npm run build    # vite build via adapter-node; `npm run preview` serves it on :3000
```

There is no separate bridge process to start. The app spawns and owns `crs --server` as a child.

## Architecture

```
browser  ──HTTP──>  SvelteKit server  ──JSON-RPC 1.0 over stdio──>  crs --server
                          │
                          └──> Anthropic API  or  `claude` CLI subprocess
```

| Path | Role |
| --- | --- |
| `src/lib/server/crs.ts` | Spawns `crs --server`, multiplexes newline-framed JSON-RPC. Singleton cached on `globalThis` so Vite HMR doesn't orphan children. |
| `src/lib/server/ai.ts` | Provider ladder: Gemini API → Anthropic API → `claude` CLI → none. Also `extractJson`, which salvages JSON from CLI prose. |
| `src/lib/server/summarize.ts` | Prompt, JSON Schema, disk cache, in-flight job dedupe. |
| `src/lib/diff.ts` | **Pure.** Diff → files/hunks/lines + GitHub comment positions. Also the helpers that turn a model-supplied `file:line` into something real: `matchDiffFile`, `rangeStats`. |
| `src/lib/summary.ts` | Briefing zod schema + types. Shared by server and client — deliberately **not** under `$lib/server`, which SvelteKit forbids client code from importing. |
| `src/routes/api/*` | Thin JSON pass-throughs to `crs`. Each returns `{ok, ...}` or `{status, ...}`. |
| `src/lib/components/` | `FindingsRail` (right rail), `LogicDiagram` (mermaid + hover), `CodePeek` (hunk under the diagram), `CodeHotspots` (ranked regions, each expanding its own `CodePeek`), `DiffView`, `PluginPanel` (collapsed sidebar disclosure), `Markdown`. |

### Read/write split

Reads never block. `GetPR` returns cached server state; the briefing and plugin output arrive by
polling `/api/summary` and `/api/plugins` from the client.

**This client has no `SubmitReview` path, by design.** Comments and the review note are local drafts
held by the server. `SyncPR` is the only call that reaches GitHub. Do not add a submit/merge/approve
control without asking — the UI states in two places that nothing is sent to GitHub.

## Protocol traps

These cost real debugging time. Both are pinned by `src/lib/diff.test.ts` against a verbatim server
payload (`src/lib/__fixtures__/diff-lsp-1.diff`) whose two GitHub comments have known positions.

1. **Comment positions are diff positions, not line numbers.** GitHub counts from the first `@@` in
   each file: the next line is position 1, every later line increments, *later `@@` headers each
   consume a position too*, and the counter resets at each `diff --git`. Lines in the file header
   block before the first `@@` have no position at all.
2. **The server's rendered diff is not a raw git patch.** It writes `marker + " " + content` — one
   extra space after the `+`/`-`/space. Stripping only the marker leaves every line indented by one.
3. The payload ends with a newline; splitting naively appends a phantom commentable row.
4. `ReviewItem.tags` is a JSON-encoded array **inside a string**. Use `parseTags()`.
5. Prefer the [protocol docs](https://code-review-server.readthedocs.io/en/latest/protocol/) over
   any local `code-review-server` checkout — the installed binary has been newer than the source on
   disk. Fields the docs describe but an older binary omits (`annotations`, `review_ease`,
   `changed_files`) are optional in `src/lib/types.ts`; keep new ones optional too.

## AI layer

- The ladder is a preference order over the credentials present, chosen once per call — **not** a
  retry chain. A rung that fails reports its error; it does not silently re-run the briefing on the
  next rung. `GEMINI_API_KEY` wins over Anthropic when both are set. `logAiProvider()` prints the
  chosen rung, its `reason`, and the model to stdout once per process, from `src/hooks.server.ts` —
  keep every rung's `reason` filled in, since that banner is how a surprising backend gets diagnosed.
- Models default to `gemini-3.6-flash` (`CRS_GEMINI_MODEL`) and `claude-opus-5`
  (`CRS_AI_MODEL`, both Claude paths). Structured outputs on both API paths — `responseSchema` for
  Gemini, `output_config.format` for Anthropic; the CLI path has no such mode, so the schema goes in
  the prompt and `extractJson` parses defensively. All are validated with zod before anything
  reaches the UI.
- The one JSON Schema in `summarize.ts` drives every path. `toGeminiSchema` translates it into
  Gemini's OpenAPI-3.0 subset at call time rather than keeping a second copy that could drift: it
  drops keywords Gemini rejects (`additionalProperties`, which every object there sets), upper-cases
  `type` because it is a proto enum, and adds `propertyOrdering` so fields come back in the order
  the briefing is meant to be reasoned in.
- The Gemini path leaves `maxOutputTokens` unset — thinking tokens come out of the same budget, so
  an answer-sized cap truncates the briefing mid-JSON.
- Thought-summary parts (`part.thought`) are filtered out of the Gemini response before parsing.
- The cache key does **not** include the provider, so switching providers serves an existing
  briefing. Use the regenerate control (`force`) to re-run one against the other provider.
- **Bump `PROMPT_VERSION` in `summarize.ts` whenever the prompt or schema changes** — it is part of
  the cache key, so stale briefings are otherwise served forever.
- The cache key hashes title + body + diff, so a push invalidates it automatically.
- Diffs are budgeted to ~160k chars; oversized files are stubbed and `truncated` is surfaced in the UI.
- Prompt rules for the mermaid diagram (quoted labels, no parens/brackets in labels, ≤14 nodes, no
  `subgraph`/`style`/`click`) exist because the model reliably breaks mermaid without them. Invalid
  mermaid degrades to an explanation list rather than blanking the panel.

### Mermaid node binding

`LogicDiagram` maps rendered SVG nodes back to their explanations by parsing ids of the form
`<renderId>-flowchart-<key>-<n>` — note the render-id **prefix**, which is why the regex is not
anchored at the start. A label-text fallback covers id-scheme changes, and if nothing binds the
component says so instead of rendering a diagram that silently does nothing on hover. That failure
mode is invisible to unit tests; verify it in a browser.

## UI

Gruvbox Dark, from the Stitch design "AI-First Dashboard - Gruvbox Dark Edition"
(project `13816121129141275770`). Tokens in `src/app.css` use the design's Material-style role names
(`--surface-container-high`, `--on-surface-variant`, …) so the mapping back to the source stays
legible. Dark only. Inter + JetBrains Mono + Material Symbols. Radii are tight: 2/4/8px.

Shell is `.shell` → `.sidebar` (260px) + `main` + `.rail` (320px), under a 48px fixed toolbar. Each
region scrolls independently; `body` does not scroll.

`main` is for what you read every time — briefing, logic flow, code peek, diff. Plugin output is
reference material, so it sits collapsed in the sidebar instead. Anything put in that column has to
survive 260px: give expanded output `overflow-wrap: anywhere` and a `max-height`, or it pushes the
changed-file list off the bottom.

Hotspot cards show `+n/−n` for their region. That is counted from the parsed diff by `rangeStats`,
never taken from the model — the model supplies the region, the diff supplies the size. Keep it that
way, for the same reason the risk meter is a level and not a percentage.

The design shows `Approve`/`Merge PR` buttons, extra nav tabs, and an "85% Healthy" score. Those are
deliberately not implemented — the first two have no backing feature, and the model reports a risk
*level*, not a score, so a percentage would be invented. See the deviations table in `README.md`.

## Conventions

- Svelte 5 runes. Don't name a variable `state` in a component — it breaks `$state` resolution in
  svelte-check.
- Untrusted GitHub markdown goes through `Markdown.svelte` (marked + DOMPurify, browser-only). Never
  `{@html}` server-fetched content directly.
- Comments explain *why*, not what. Match surrounding density.
- `npm run check` must be clean before committing.

## Testing

`src/lib/diff.test.ts` covers the only logic subtle enough to need it. Everything else is verified by
driving headless Chrome over CDP — the mermaid binding bug above got through typecheck and unit
tests and was only caught in a real browser. When changing the review page, load it and check the
console before calling it done.
