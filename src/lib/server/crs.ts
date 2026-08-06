// Bridge to the Go backend.
//
// `crs --server` speaks JSON-RPC 1.0 over stdio: one JSON object per line in
// each direction (Go's net/rpc/jsonrpc codec uses encoding/json's Encoder,
// which appends exactly one newline and escapes any newline inside a string).
// Splitting stdout on "\n" therefore frames the stream exactly.
//
// One process is shared by the whole app, cached on globalThis so Vite's HMR
// doesn't leave orphaned children behind on every server-module reload.

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type {
	GetPluginOutputReply,
	GetReviewsReply,
	PRPayload,
	RateLimitStatus
} from '$lib/types';

const SERVER_BIN = process.env.CRS_BIN ?? 'crs';
const CALL_TIMEOUT_MS = Number(process.env.CRS_TIMEOUT_MS ?? 120_000);

interface JsonRpcResponse {
	id: number | string;
	result?: unknown;
	error?: unknown;
}

interface Pending {
	resolve: (value: unknown) => void;
	reject: (reason: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

class CrsBridge {
	private proc: ChildProcessWithoutNullStreams;
	private pending = new Map<number, Pending>();
	private buffer = '';
	private nextId = 1;

	constructor() {
		this.proc = spawn(SERVER_BIN, ['--server'], {
			stdio: ['pipe', 'pipe', 'pipe'],
			env: process.env
		});

		this.proc.stdout.setEncoding('utf8');
		this.proc.stdout.on('data', (chunk: string) => this.onStdout(chunk));

		// The backend logs to stderr; surface it prefixed so it is obvious which
		// process a line came from when reading the dev-server console.
		this.proc.stderr.setEncoding('utf8');
		this.proc.stderr.on('data', (chunk: string) => {
			for (const line of chunk.split('\n')) {
				if (line.trim()) console.error(`[crs] ${line}`);
			}
		});

		this.proc.on('exit', (code, signal) => {
			const err = new Error(`crs exited (code=${code} signal=${signal})`);
			for (const [id, p] of this.pending) {
				clearTimeout(p.timer);
				p.reject(err);
				this.pending.delete(id);
			}
		});

		this.proc.on('error', (err) => {
			console.error(`[crs] failed to spawn "${SERVER_BIN}":`, err.message);
		});
	}

	private onStdout(chunk: string) {
		this.buffer += chunk;
		let idx: number;
		while ((idx = this.buffer.indexOf('\n')) !== -1) {
			const line = this.buffer.slice(0, idx).trim();
			this.buffer = this.buffer.slice(idx + 1);
			if (!line) continue;
			let msg: JsonRpcResponse;
			try {
				msg = JSON.parse(line);
			} catch {
				console.error(`[crs] unparseable response line: ${line.slice(0, 200)}`);
				continue;
			}
			const p = this.pending.get(msg.id as number);
			if (!p) continue;
			clearTimeout(p.timer);
			this.pending.delete(msg.id as number);
			if (msg.error !== null && msg.error !== undefined) {
				p.reject(new Error(typeof msg.error === 'string' ? msg.error : JSON.stringify(msg.error)));
			} else {
				p.resolve(msg.result);
			}
		}
	}

	call<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`${method} timed out after ${CALL_TIMEOUT_MS}ms`));
			}, CALL_TIMEOUT_MS);
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
			// JSON-RPC 1.0: params is a positional array; Go's handlers take a
			// single args struct, so it is always a one-element array.
			this.proc.stdin.write(`${JSON.stringify({ method, params: [args], id })}\n`);
		});
	}

	kill() {
		this.proc.kill();
	}
}

// Vite reloads server modules on edit; reuse the child across reloads.
const globalRef = globalThis as unknown as { __crsBridge?: CrsBridge };

function bridge(): CrsBridge {
	if (!globalRef.__crsBridge) {
		globalRef.__crsBridge = new CrsBridge();
	}
	return globalRef.__crsBridge;
}

export interface PRRef {
	owner: string;
	repo: string;
	number: number;
}

export const crs = {
	hello: () => bridge().call<{ Count: number; Content: string }>('RPCHandler.Hello'),

	getAllReviews: () => bridge().call<GetReviewsReply>('RPCHandler.GetAllReviews'),

	getPR: (ref: PRRef, skipCache = false) =>
		bridge().call<PRPayload>('RPCHandler.GetPR', {
			Owner: ref.owner,
			Repo: ref.repo,
			Number: ref.number,
			SkipCache: skipCache
		}),

	syncPR: (ref: PRRef) =>
		bridge().call<PRPayload & { updated: boolean }>('RPCHandler.SyncPR', {
			Owner: ref.owner,
			Repo: ref.repo,
			Number: ref.number
		}),

	getAdjacentPR: (ref: PRRef, previous: boolean) =>
		bridge().call<PRPayload & { adjacent_owner: string; adjacent_repo: string; adjacent_number: number }>(
			'RPCHandler.GetAdjacentPR',
			{ Owner: ref.owner, Repo: ref.repo, Number: ref.number, Previous: previous }
		),

	addComment: (ref: PRRef, filename: string, position: number, body: string, replyToId?: number) =>
		bridge().call<PRPayload & { id: number }>('RPCHandler.AddComment', {
			Owner: ref.owner,
			Repo: ref.repo,
			Number: ref.number,
			Filename: filename,
			Position: position,
			Body: body,
			...(replyToId ? { ReplyToID: replyToId } : {})
		}),

	editComment: (ref: PRRef, id: number, body: string) =>
		bridge().call<PRPayload>('RPCHandler.EditComment', {
			Owner: ref.owner,
			Repo: ref.repo,
			Number: ref.number,
			ID: id,
			Body: body
		}),

	deleteComment: (ref: PRRef, id: number) =>
		bridge().call<PRPayload>('RPCHandler.DeleteComment', {
			Owner: ref.owner,
			Repo: ref.repo,
			Number: ref.number,
			ID: id
		}),

	setFeedback: (ref: PRRef, body: string) =>
		bridge().call<PRPayload & { id: number }>('RPCHandler.SetFeedback', {
			Owner: ref.owner,
			Repo: ref.repo,
			Number: ref.number,
			Body: body
		}),

	getPluginOutput: (ref: PRRef) =>
		bridge().call<GetPluginOutputReply>('RPCHandler.GetPluginOutput', {
			Owner: ref.owner,
			Repo: ref.repo,
			Number: ref.number
		}),

	rerunPlugins: (ref: PRRef, plugins: string[] = []) =>
		bridge().call<{ okay: boolean; message: string }>('RPCHandler.RerunPlugins', {
			Owner: ref.owner,
			Repo: ref.repo,
			Number: ref.number,
			Plugins: plugins
		}),

	getHunkContext: (args: {
		ref: PRRef;
		filename: string;
		side: 'old' | 'new';
		anchorLine: number;
		direction: 'before' | 'after';
		count?: number;
		origStart: number;
		origLength: number;
		newStart: number;
		newLength: number;
		hunkHeader?: string;
	}) =>
		bridge().call<{ lines: string[]; start_line: number; end_line: number; range_header: string }>(
			'RPCHandler.GetHunkContext',
			{
				Owner: args.ref.owner,
				Repo: args.ref.repo,
				Number: args.ref.number,
				Filename: args.filename,
				Side: args.side,
				AnchorLine: args.anchorLine,
				Direction: args.direction,
				Count: args.count ?? 20,
				OrigStart: args.origStart,
				OrigLength: args.origLength,
				NewStart: args.newStart,
				NewLength: args.newLength,
				HunkHeader: args.hunkHeader ?? ''
			}
		),

	getRateLimitStatus: () => bridge().call<RateLimitStatus>('RPCHandler.GetRateLimitStatus')
};
