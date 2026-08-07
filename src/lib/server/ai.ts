// LLM access with a graceful ladder of providers.
//
//   1. Gemini API               — used when GEMINI_API_KEY is set. Structured
//      outputs via `responseSchema`, so the JSON always matches the schema.
//   2. Anthropic Messages API   — used when Anthropic credentials are
//      resolvable. Structured outputs too.
//   3. `claude` CLI subprocess  — used when neither key is present. No
//      structured-output support, so we ask for JSON in the prompt and extract
//      it defensively.
//   4. Nothing                  — the UI says so and falls back to the server's
//      own plugin output.
//
// The ladder picks one rung per process: it is a preference order over the
// credentials you have, not a retry chain. A rung that is chosen and then fails
// surfaces its error rather than silently re-running the whole briefing
// somewhere else — an unusable key should be visible, not paid for twice.
//
// Note that an unset ANTHROPIC_API_KEY does not mean "no credentials": the SDK
// also resolves ANTHROPIC_AUTH_TOKEN, an `ant auth login` profile, and workload
// identity federation. We only claim the API path when one of the env vars is
// actually present, because a bare constructor that finds nothing throws at
// call time rather than construction time, and we would rather pick the CLI.

import Anthropic from '@anthropic-ai/sdk';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export type AiProviderKind = 'gemini-api' | 'anthropic-api' | 'claude-cli' | 'none';

export interface AiProviderInfo {
	kind: AiProviderKind;
	label: string;
	detail: string;
	/** Why the ladder stopped here — printed at startup and shown in the UI. */
	reason: string;
}

const CLAUDE_MODEL = process.env.CRS_AI_MODEL ?? 'claude-opus-5';
const GEMINI_MODEL = process.env.CRS_GEMINI_MODEL ?? 'gemini-3.1-pro-preview';
const GEMINI_BASE_URL =
	process.env.CRS_GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta';
const CLI_TIMEOUT_MS = Number(process.env.CRS_AI_CLI_TIMEOUT_MS ?? 300_000);
const HTTP_TIMEOUT_MS = Number(process.env.CRS_AI_HTTP_TIMEOUT_MS ?? 600_000);

function whichClaude(): string | null {
	if (process.env.CRS_CLAUDE_BIN) {
		return existsSync(process.env.CRS_CLAUDE_BIN) ? process.env.CRS_CLAUDE_BIN : null;
	}
	for (const dir of (process.env.PATH ?? '').split(delimiter)) {
		if (!dir) continue;
		const candidate = join(dir, 'claude');
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

/** The keys the two API rungs look for, in ladder order. */
const NO_KEYS = 'no GEMINI_API_KEY, ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN';

export function aiProvider(): AiProviderInfo {
	if (process.env.GEMINI_API_KEY) {
		return {
			kind: 'gemini-api',
			label: 'Gemini API',
			detail: `${GEMINI_MODEL} via the Gemini API`,
			reason: 'GEMINI_API_KEY is set, which takes the top rung of the ladder'
		};
	}

	const credential = process.env.ANTHROPIC_API_KEY
		? 'ANTHROPIC_API_KEY'
		: process.env.ANTHROPIC_AUTH_TOKEN
			? 'ANTHROPIC_AUTH_TOKEN'
			: null;

	if (credential) {
		return {
			kind: 'anthropic-api',
			label: 'Anthropic API',
			detail: `${CLAUDE_MODEL} via the Messages API`,
			reason: `no GEMINI_API_KEY, and ${credential} is set — the API path has real structured outputs`
		};
	}

	// A CRS_CLAUDE_BIN that points nowhere is a typo, not an absent CLI; say which
	// of the two happened rather than reporting a bare "not found".
	const pinned = process.env.CRS_CLAUDE_BIN;
	const cli = whichClaude();
	if (cli) {
		return {
			kind: 'claude-cli',
			label: 'Claude CLI',
			detail: `${cli} (no GEMINI_API_KEY or ANTHROPIC_API_KEY set — using your local Claude Code auth)`,
			reason: pinned
				? `${NO_KEYS}; CRS_CLAUDE_BIN points at ${cli}`
				: `${NO_KEYS}; found \`claude\` on PATH at ${cli}`
		};
	}

	return {
		kind: 'none',
		label: 'Unavailable',
		detail:
			'Set GEMINI_API_KEY or ANTHROPIC_API_KEY, or install the `claude` CLI, to enable AI summaries.',
		reason: pinned
			? `${NO_KEYS}, and CRS_CLAUDE_BIN=${pinned} does not exist`
			: `${NO_KEYS}, and no \`claude\` binary on PATH`
	};
}

let announced = false;

/**
 * Print the resolved backend once per process. The ladder in this file picks
 * silently, and "why is the briefing coming from the CLI / not at all" is the
 * question that costs the most time when the environment is not what you think.
 * Vite re-imports modules on HMR, hence the guard.
 */
export function logAiProvider(): void {
	if (announced) return;
	announced = true;

	const provider = aiProvider();

	console.log(`[crs-ai] AI backend: ${provider.label} — ${provider.detail}`);
	console.log(`[crs-ai]   why: ${provider.reason}`);

	// Report the model of the rung that was actually picked, and where it came
	// from — a CRS_AI_MODEL that is being ignored because Gemini won the ladder
	// is exactly the kind of surprise this banner exists to prevent.
	if (provider.kind === 'gemini-api') {
		const source = process.env.CRS_GEMINI_MODEL ? 'from CRS_GEMINI_MODEL' : 'default';
		console.log(`[crs-ai]   model: ${GEMINI_MODEL} (${source})`);
	} else if (provider.kind !== 'none') {
		const source = process.env.CRS_AI_MODEL ? 'from CRS_AI_MODEL' : 'default';
		console.log(`[crs-ai]   model: ${CLAUDE_MODEL} (${source})`);
	} else {
		console.log('[crs-ai]   briefings are disabled; only crs plugin output will be shown');
	}
}

export interface GenerateJsonRequest {
	system: string;
	user: string;
	/** JSON Schema the response must satisfy (used verbatim by the API path). */
	schema: Record<string, unknown>;
	maxTokens?: number;
}

export interface GenerateJsonResult {
	value: unknown;
	provider: AiProviderKind;
	/** Raw model text, kept so a schema failure can be shown to the user. */
	raw: string;
}

export class AiUnavailableError extends Error {}
export class AiRefusalError extends Error {}

export async function generateJson(req: GenerateJsonRequest): Promise<GenerateJsonResult> {
	const provider = aiProvider();
	if (provider.kind === 'gemini-api') {
		return generateViaGemini(req);
	}
	if (provider.kind === 'anthropic-api') {
		return generateViaApi(req);
	}
	if (provider.kind === 'claude-cli') {
		return generateViaCli(req);
	}
	throw new AiUnavailableError(provider.detail);
}

interface GeminiPart {
	text?: string;
	/** Set on thought-summary parts, which are commentary and not the answer. */
	thought?: boolean;
}

interface GeminiResponse {
	candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
	promptFeedback?: { blockReason?: string };
}

async function generateViaGemini(req: GenerateJsonRequest): Promise<GenerateJsonResult> {
	const key = process.env.GEMINI_API_KEY;
	if (!key) throw new AiUnavailableError('GEMINI_API_KEY is not set.');

	const body = {
		systemInstruction: { parts: [{ text: req.system }] },
		contents: [{ role: 'user', parts: [{ text: req.user }] }],
		generationConfig: {
			responseMimeType: 'application/json',
			responseSchema: toGeminiSchema(req.schema)
			// maxOutputTokens is deliberately unset: Gemini charges thinking to the
			// same budget, so a caller's answer-sized cap would truncate the
			// briefing mid-JSON. The schema already bounds the response.
		}
	};

	const data = await callGemini(
		`${GEMINI_BASE_URL}/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`,
		key,
		body
	);

	const candidate = data.candidates?.[0];
	if (!candidate) {
		const blocked = data.promptFeedback?.blockReason;
		if (blocked) {
			throw new AiRefusalError(`The model declined to analyse this diff (category: ${blocked}).`);
		}
		throw new Error('Gemini returned no candidates.');
	}

	const finish = candidate.finishReason;
	if (finish === 'MAX_TOKENS') {
		throw new Error('The model hit its output limit before finishing the summary.');
	}
	if (finish && finish !== 'STOP') {
		// SAFETY, RECITATION, PROHIBITED_CONTENT and friends all mean the same
		// thing to a reviewer: no briefing, and not because of a bug here.
		throw new AiRefusalError(`The model declined to analyse this diff (category: ${finish}).`);
	}

	const text = (candidate.content?.parts ?? [])
		.filter((p) => !p.thought && typeof p.text === 'string')
		.map((p) => p.text)
		.join('');

	return { value: extractJson(text), provider: 'gemini-api', raw: text };
}

/** Keywords Gemini's `responseSchema` accepts; everything else is rejected. */
const GEMINI_SCHEMA_KEYS = new Set([
	'type',
	'format',
	'description',
	'nullable',
	'enum',
	'items',
	'properties',
	'required',
	'minItems',
	'maxItems',
	'anyOf'
]);

/**
 * Translate plain JSON Schema into Gemini's OpenAPI-3.0 subset, so the one
 * schema in `summarize.ts` can drive both API paths instead of drifting into
 * two copies. Two things bite: unknown keywords are a 400 (`additionalProperties`,
 * which every object in our schema sets), and `type` is a proto enum, so it has
 * to be upper-cased.
 */
function toGeminiSchema(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(toGeminiSchema);
	if (typeof schema !== 'object' || schema === null) return schema;

	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(schema as Record<string, unknown>)) {
		if (!GEMINI_SCHEMA_KEYS.has(k)) continue;

		if (k === 'type' && typeof v === 'string') {
			out.type = v.toUpperCase();
		} else if (k === 'properties' && typeof v === 'object' && v !== null) {
			const props: Record<string, unknown> = {};
			for (const [name, sub] of Object.entries(v as Record<string, unknown>)) {
				props[name] = toGeminiSchema(sub);
			}
			out.properties = props;
			// Field order in our schema is the order the briefing is meant to be
			// reasoned in (tldr first, diagram last); Gemini emits keys in an
			// arbitrary order unless told otherwise.
			out.propertyOrdering = Object.keys(props);
		} else if (k === 'items' || k === 'anyOf') {
			out[k] = toGeminiSchema(v);
		} else {
			out[k] = v;
		}
	}
	return out;
}

const GEMINI_RETRIES = 2;

async function callGemini(url: string, key: string, body: unknown): Promise<GeminiResponse> {
	let lastError: Error | null = null;

	for (let attempt = 0; attempt <= GEMINI_RETRIES; attempt++) {
		if (attempt > 0) await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));

		let res: Response;
		try {
			res = await fetch(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
			});
		} catch (err) {
			// A timeout has already cost the full budget; retrying just makes the
			// user wait for it again. Transport errors are worth another go.
			if (err instanceof Error && err.name === 'TimeoutError') {
				throw new Error(`Gemini API timed out after ${HTTP_TIMEOUT_MS}ms`);
			}
			lastError = err instanceof Error ? err : new Error(String(err));
			continue;
		}

		if (res.ok) return (await res.json()) as GeminiResponse;

		const detail = (await res.text().catch(() => '')).trim().slice(0, 500);
		const error = new Error(`Gemini API ${res.status}: ${detail || res.statusText}`);
		// 429 and 5xx are transient. A 400/403/404 means a bad key, an unknown
		// model, or a schema the API won't take — retrying only delays the report.
		if (res.status !== 429 && res.status < 500) throw error;
		lastError = error;
	}

	throw lastError ?? new Error('Gemini API request failed.');
}

async function generateViaApi(req: GenerateJsonRequest): Promise<GenerateJsonResult> {
	const client = new Anthropic();

	const base = {
		model: CLAUDE_MODEL,
		max_tokens: req.maxTokens ?? 32_000,
		// Adaptive thinking: let the model decide how deep to go per PR. On
		// claude-opus-5 this is also the default, but be explicit.
		thinking: { type: 'adaptive' as const },
		output_config: {
			effort: 'high',
			format: { type: 'json_schema', schema: req.schema }
		},
		// The instructions are identical for every PR, so cache them.
		system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
		messages: [{ role: 'user' as const, content: req.user }]
	};

	// Safety classifiers can decline a request; `fallbacks: "default"` has the
	// API re-serve it on the recommended fallback model inside the same call.
	const withFallbacks = {
		...base,
		betas: ['server-side-fallback-2026-07-01'],
		fallbacks: 'default'
	};

	let message;
	try {
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		message = await (client.beta.messages.stream as any)(withFallbacks).finalMessage();
	} catch (err) {
		// Older API surfaces reject the beta or the parameter; retry plainly
		// rather than losing the summary over an optional resilience feature.
		if (!isBadRequest(err)) throw err;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		message = await (client.beta.messages.stream as any)(base).finalMessage();
	}

	if (message.stop_reason === 'refusal') {
		const category = message.stop_details?.category ?? 'unspecified';
		throw new AiRefusalError(`The model declined to analyse this diff (category: ${category}).`);
	}

	const text = (message.content ?? [])
		.filter((b: { type: string }) => b.type === 'text')
		.map((b: { text: string }) => b.text)
		.join('');

	if (message.stop_reason === 'max_tokens') {
		throw new Error('The model hit its output limit before finishing the summary.');
	}

	return { value: extractJson(text), provider: 'anthropic-api', raw: text };
}

function isBadRequest(err: unknown): boolean {
	return typeof err === 'object' && err !== null && (err as { status?: number }).status === 400;
}

async function generateViaCli(req: GenerateJsonRequest): Promise<GenerateJsonResult> {
	const bin = whichClaude();
	if (!bin) throw new AiUnavailableError('`claude` CLI not found on PATH.');

	// The CLI has no structured-output mode, so the JSON contract lives in the
	// prompt and we parse defensively on the way back.
	const prompt = [
		req.system,
		'',
		'Reply with a single JSON object and nothing else — no prose, no markdown fences.',
		'It must conform to this JSON Schema:',
		JSON.stringify(req.schema),
		'',
		req.user
	].join('\n');

	const stdout = await runCli(
		bin,
		['-p', '--output-format', 'json', '--model', CLAUDE_MODEL, '--strict-mcp-config'],
		prompt
	);

	// `--output-format json` wraps the answer in a result envelope.
	let text = stdout;
	try {
		const envelope = JSON.parse(stdout);
		if (envelope && typeof envelope === 'object') {
			if (typeof envelope.result === 'string') text = envelope.result;
			if (envelope.is_error) {
				throw new Error(`claude CLI reported an error: ${String(envelope.result ?? '')}`);
			}
		}
	} catch (err) {
		if (err instanceof Error && err.message.startsWith('claude CLI reported')) throw err;
		// Not an envelope — treat stdout as the answer itself.
	}

	return { value: extractJson(text), provider: 'claude-cli', raw: text };
}

function runCli(bin: string, args: string[], stdin: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(bin, args, {
			stdio: ['pipe', 'pipe', 'pipe'],
			env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: 'crs-ai-client' }
		});

		let out = '';
		let err = '';
		let settled = false;

		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			child.kill('SIGKILL');
			reject(new Error(`claude CLI timed out after ${CLI_TIMEOUT_MS}ms`));
		}, CLI_TIMEOUT_MS);

		child.stdout.setEncoding('utf8');
		child.stdout.on('data', (c: string) => (out += c));
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', (c: string) => (err += c));

		child.on('error', (e) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(e);
		});

		child.on('close', (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (code === 0) resolve(out);
			else reject(new Error(`claude CLI exited ${code}: ${err.trim().slice(0, 500) || '(no stderr)'}`));
		});

		child.stdin.write(stdin);
		child.stdin.end();
	});
}

/**
 * Pull a JSON object out of model text. The API path returns bare JSON, but the
 * CLI path may wrap it in prose or a markdown fence, so scan for the first
 * balanced object rather than trusting the whole string.
 */
export function extractJson(text: string): unknown {
	const trimmed = text.trim();
	try {
		return JSON.parse(trimmed);
	} catch {
		// Keep looking.
	}

	const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
	if (fence) {
		try {
			return JSON.parse(fence[1].trim());
		} catch {
			// Keep looking.
		}
	}

	const start = trimmed.indexOf('{');
	if (start === -1) throw new Error('Model response contained no JSON object.');

	let depth = 0;
	let inString = false;
	let escaped = false;
	for (let i = start; i < trimmed.length; i++) {
		const ch = trimmed[i];
		if (inString) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === '"') inString = false;
			continue;
		}
		if (ch === '"') inString = true;
		else if (ch === '{') depth++;
		else if (ch === '}') {
			depth--;
			if (depth === 0) {
				return JSON.parse(trimmed.slice(start, i + 1));
			}
		}
	}
	throw new Error('Model response contained an unterminated JSON object.');
}
