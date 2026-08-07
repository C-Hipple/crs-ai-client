// Turns a PR payload into the structured review briefing the UI is built around.
//
// Generation is slow (tens of seconds), so callers never block on it: they ask
// for a summary, get `pending`, and poll. Results are cached on disk keyed by a
// hash of the exact content that was summarised, so a push invalidates the
// summary automatically and a reload never re-pays for one.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseDiff, type DiffFile } from '$lib/diff';
import { summarySchema, type SummaryRecord, type SummaryState } from '$lib/summary';
import type { PRPayload } from '$lib/types';
import { AiUnavailableError, aiProvider, generateJson } from './ai';

/** Bump when the prompt or schema changes so stale cache entries are ignored. */
const PROMPT_VERSION = 5;

/** Roughly 40k tokens of diff; large enough for almost every PR. */
const DIFF_BUDGET_CHARS = 160_000;

const CACHE_DIR = process.env.CRS_AI_CACHE_DIR ?? join(process.cwd(), '.cache', 'summaries');

// JSON Schema handed to the API's structured-output mode. Structured outputs
// reject numeric/length constraints, so every field is plain and `required`;
// "not applicable" is expressed as "" / 0 by prompt instruction instead.
const jsonSchema: Record<string, unknown> = {
	type: 'object',
	additionalProperties: false,
	required: [
		'tldr',
		'risk',
		'review_minutes',
		'key_points',
		'questions',
		'files',
		'hotspots',
		'diagram'
	],
	properties: {
		tldr: { type: 'string', description: 'One or two sentences: what this PR actually does.' },
		risk: {
			type: 'object',
			additionalProperties: false,
			required: ['level', 'reason'],
			properties: {
				level: { type: 'string', enum: ['low', 'medium', 'high'] },
				reason: { type: 'string' }
			}
		},
		review_minutes: {
			type: 'integer',
			description: 'Realistic minutes a competent reviewer needs for this PR.'
		},
		key_points: {
			type: 'array',
			description: 'The things that actually matter, most important first. 2-6 entries.',
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['title', 'detail', 'severity', 'file', 'line'],
				properties: {
					title: { type: 'string' },
					detail: { type: 'string' },
					severity: { type: 'string', enum: ['blocker', 'concern', 'note'] },
					file: { type: 'string', description: 'Repo-relative path, or "" if not specific.' },
					line: { type: 'integer', description: 'New-side line number, or 0 if not specific.' }
				}
			}
		},
		questions: {
			type: 'array',
			description: 'Concrete things to verify or ask the author. 2-5 entries.',
			items: { type: 'string' }
		},
		files: {
			type: 'array',
			description: 'One entry per changed file, in the order given.',
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['path', 'verdict', 'summary'],
				properties: {
					path: { type: 'string' },
					verdict: { type: 'string', enum: ['needs-attention', 'skim', 'skip'] },
					summary: { type: 'string' }
				}
			}
		},
		hotspots: {
			type: 'array',
			description:
				'Regions of the diff where the reading effort belongs, most demanding first. 0-5 entries.',
			items: {
				type: 'object',
				additionalProperties: false,
				required: ['title', 'file', 'line', 'end_line', 'heat', 'kind', 'why', 'watch_for'],
				properties: {
					title: {
						type: 'string',
						description: 'Short name for the region, e.g. "Backoff reset on retry".'
					},
					file: { type: 'string', description: 'Repo-relative path holding the region.' },
					line: { type: 'integer', description: 'New-side line the region starts at.' },
					end_line: {
						type: 'integer',
						description: 'New-side line it ends at; same as line for a single spot.'
					},
					heat: { type: 'string', enum: ['critical', 'high', 'moderate'] },
					kind: {
						type: 'string',
						enum: [
							'logic',
							'state',
							'error-handling',
							'concurrency',
							'interface',
							'data',
							'security',
							'performance'
						],
						description: 'What kind of attention the region demands.'
					},
					why: {
						type: 'string',
						description: 'What makes reading this region demanding, 1-2 sentences.'
					},
					watch_for: {
						type: 'string',
						description: 'The one concrete thing to check while reading it.'
					}
				}
			}
		},
		diagram: {
			type: 'object',
			additionalProperties: false,
			required: ['mermaid', 'nodes'],
			properties: {
				mermaid: { type: 'string', description: 'A mermaid flowchart of the changed logic.' },
				nodes: {
					type: 'array',
					items: {
						type: 'object',
						additionalProperties: false,
						required: ['id', 'title', 'explanation', 'file', 'line'],
						properties: {
							id: { type: 'string', description: 'Must match a node id in the mermaid source.' },
							title: { type: 'string' },
							explanation: {
								type: 'string',
								description: 'How this step works logically, 1-3 sentences.'
							},
							file: { type: 'string' },
							line: { type: 'integer' }
						}
					}
				}
			}
		}
	}
};

const SYSTEM_PROMPT = `You are briefing an experienced engineer who is about to review a pull request. They will read your briefing instead of reading the diff line by line, so it has to carry the real signal: what changed, what could break, and where to actually look.

Ground every claim in the diff you are given. Do not speculate about code you cannot see, and do not invent file paths or line numbers. When something is not tied to a specific location, use "" for file and 0 for line.

Write for a peer, not a manager. Be specific and concrete — "the retry loop no longer resets the backoff timer, so a flapping host is hammered every 50ms" beats "improved error handling". Skip praise, skip restating the PR title, skip generic advice that would apply to any PR.

Severity means: "blocker" — this looks wrong and should change before merge; "concern" — plausible bug, missing test, or risky assumption worth a conversation; "note" — worth knowing while reading, not an objection.

File verdicts mean: "needs-attention" — real logic to check; "skim" — read quickly to confirm it is what it claims; "skip" — mechanical, generated, or trivially correct.

## Code hotspots

Also pick out the regions of this diff where the reading effort actually belongs — the places a reviewer has to slow down because the logic is dense, subtle, or load-bearing. This is not the findings list: nothing has to be wrong with a hotspot. It answers "if I only have fifteen minutes, which parts of this change do I read?".

A hotspot is one contiguous region of one file. Give the new-side start and end lines as they appear in the diff you were shown, and use the same number for both when it is a single spot. Never point at a line that is not in the diff.

Do not nominate tests, fixtures, generated or vendored files, config, lockfiles, imports, renames, formatting, or straight-line boilerplate — unless the test itself is where a tricky contract is written down, in which case say that in "why". A file being large or heavily changed is not on its own a hotspot; a twenty-line state machine outranks a four-hundred-line mechanical rename. Give 0-5 entries, most demanding first, and prefer fewer — if the whole PR is mechanical, return an empty array rather than inventing one.

"heat" means: "critical" — subtle and load-bearing, getting it wrong breaks something that matters; "high" — real logic to hold in your head while reading; "moderate" — worth a careful read, but self-contained.

"why" says what makes the region demanding: the invariant it holds, the state it mutates, the ordering or lifetime it depends on. "watch_for" is the single most useful thing to check while reading it — concrete enough to act on.

## The logic diagram

Also produce a mermaid flowchart showing how the changed code works logically — the control and data flow a reviewer needs in their head, not a file tree and not a class diagram. Model the path through the new behaviour: entry points, branches, loops, error paths, and what each step hands to the next. Every node carries an explanation the reviewer sees on hover, so the explanation should say what that step does and why it matters, not just repeat the label.

The mermaid source must parse. Follow these rules exactly:
- Start with the single line "flowchart TD".
- Node ids are short and alphanumeric with no spaces: A, B, C1, D2.
- Every node label is double quoted inside its shape: A["Parse the request"], B{"Cache hit?"}, C(["Return response"]).
- Labels contain only letters, digits, spaces, and these marks: . , ' : / _ -
  Never put parentheses, square brackets, braces, angle brackets, quotes, semicolons, backticks, or # inside a label.
- Edge labels are quoted too: A -->|"miss"| B
- Use at most 14 nodes. Prefer one clear path over an exhaustive one.
- Do not use subgraph, style, classDef, click, or comments.
- Every node id used in the flowchart must appear exactly once in the nodes array, and every entry in the nodes array must be a node id used in the flowchart.`;

function budgetedDiff(files: DiffFile[]): { text: string; truncated: boolean } {
	const parts: string[] = [];
	let used = 0;
	let truncated = false;

	for (const file of files) {
		const header = `\n=== ${file.path}${
			file.status === 'renamed' ? ` (renamed from ${file.oldPath})` : ` (${file.status})`
		} +${file.additions}/-${file.deletions} ===\n`;

		if (file.isBinary) {
			parts.push(`${header}[binary file]\n`);
			continue;
		}

		const body: string[] = [];
		for (const hunk of file.hunks) {
			body.push(`@@ ${hunk.headerText.trim() || `lines ${hunk.newStart}+`} @@`);
			for (const line of hunk.lines) {
				// Show new-side line numbers so the model can cite real anchors.
				const marker = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
				const num = line.newLine ?? line.oldLine;
				body.push(`${marker}${String(num ?? '').padStart(5)} | ${line.text}`);
			}
		}
		const rendered = header + body.join('\n') + '\n';

		if (used + rendered.length > DIFF_BUDGET_CHARS) {
			parts.push(`${header}[omitted from this briefing: too large to include]\n`);
			truncated = true;
			continue;
		}
		parts.push(rendered);
		used += rendered.length;
	}

	return { text: parts.join(''), truncated };
}

function buildUserPrompt(pr: PRPayload, files: DiffFile[]): { text: string; truncated: boolean } {
	const m = pr.metadata;
	const { text: diff, truncated } = budgetedDiff(files);

	const head = [
		`Pull request: ${m.title}`,
		`Author: ${m.author}`,
		`Branch: ${m.head_ref} into ${m.base_ref}`,
		m.labels?.length ? `Labels: ${m.labels.join(', ')}` : '',
		m.ci_status ? `CI: ${m.ci_status}` : '',
		m.ci_failures?.length ? `Failing checks: ${m.ci_failures.join('; ')}` : '',
		`Changed files: ${files.length}`,
		'',
		'Description as written by the author:',
		m.body?.trim() ? m.body.trim() : '(none)',
		'',
		'Existing review comments:',
		pr.comments?.length
			? pr.comments.map((c) => `- ${c.author} on ${c.path}: ${c.body}`).join('\n')
			: '(none)',
		'',
		'Diff (leading +/- marks the change; the number is the new-file line):',
		diff
	]
		.filter((l) => l !== '')
		.join('\n');

	return { text: head, truncated };
}

function cacheKey(pr: PRPayload): string {
	const h = createHash('sha256');
	h.update(String(PROMPT_VERSION));
	h.update('\0');
	h.update(pr.metadata?.title ?? '');
	h.update('\0');
	h.update(pr.metadata?.body ?? '');
	h.update('\0');
	h.update(pr.diff ?? '');
	return h.digest('hex').slice(0, 32);
}

function cachePath(owner: string, repo: string, number: number, key: string): string {
	const safe = `${owner}__${repo}__${number}`.replace(/[^A-Za-z0-9_.-]/g, '_');
	return join(CACHE_DIR, `${safe}__${key}.json`);
}

function readCache(path: string): SummaryRecord | null {
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8'));
		const summary = summarySchema.safeParse(parsed.summary);
		if (!summary.success) return null;
		return { ...parsed, summary: summary.data } as SummaryRecord;
	} catch {
		return null;
	}
}

function writeCache(path: string, record: SummaryRecord) {
	try {
		mkdirSync(CACHE_DIR, { recursive: true });
		writeFileSync(path, JSON.stringify(record, null, 2));
	} catch (err) {
		console.error('[ai] failed to write summary cache:', err);
	}
}

// In-flight generations, shared across HMR reloads so a poll storm never starts
// two runs for the same PR.
const globalRef = globalThis as unknown as {
	__summaryJobs?: Map<string, Promise<SummaryRecord>>;
	__summaryErrors?: Map<string, string>;
};
const jobs = (globalRef.__summaryJobs ??= new Map());
const errors = (globalRef.__summaryErrors ??= new Map());

export interface SummaryRequest {
	owner: string;
	repo: string;
	number: number;
	pr: PRPayload;
	/** Discard any cached result and regenerate. */
	force?: boolean;
}

export function getSummary(req: SummaryRequest): SummaryState {
	const key = cacheKey(req.pr);
	const path = cachePath(req.owner, req.repo, req.number, key);
	const jobKey = `${req.owner}/${req.repo}#${req.number}:${key}`;

	if (req.force) {
		jobs.delete(jobKey);
		errors.delete(jobKey);
	} else {
		const cached = readCache(path);
		if (cached) return { status: 'ready', record: cached };
	}

	const provider = aiProvider();
	if (provider.kind === 'none') {
		return { status: 'unavailable', message: provider.detail };
	}

	const failed = errors.get(jobKey);
	if (failed && !req.force) return { status: 'error', message: failed };

	if (!jobs.has(jobKey)) {
		const run = generate(req)
			.then((record) => {
				writeCache(path, record);
				jobs.delete(jobKey);
				return record;
			})
			.catch((err: unknown) => {
				const message = err instanceof Error ? err.message : String(err);
				errors.set(jobKey, message);
				jobs.delete(jobKey);
				throw err;
			});
		// Nothing awaits this promise on the request path; swallow the rejection
		// here so Node does not treat it as unhandled.
		run.catch(() => {});
		jobs.set(jobKey, run);
	}

	return { status: 'pending' };
}

async function generate(req: SummaryRequest): Promise<SummaryRecord> {
	const files = parseDiff(req.pr.diff ?? '');
	const { text: user, truncated } = buildUserPrompt(req.pr, files);

	const result = await generateJson({
		system: SYSTEM_PROMPT,
		user,
		schema: jsonSchema,
		maxTokens: 32_000
	});

	const parsed = summarySchema.safeParse(result.value);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		throw new Error(
			`Model returned a summary that did not match the schema (${issue?.path?.join('.') || 'root'}: ${issue?.message ?? 'invalid'}).`
		);
	}

	return {
		summary: parsed.data,
		provider: result.provider,
		generatedAt: new Date().toISOString(),
		truncated
	};
}

export { AiUnavailableError };
