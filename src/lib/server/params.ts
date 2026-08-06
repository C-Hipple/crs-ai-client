import { error } from '@sveltejs/kit';
import type { PRRef } from './crs';

/** Validate an {owner, repo, number} triple coming from a request body. */
export function prRefFrom(body: unknown): PRRef {
	if (typeof body !== 'object' || body === null) throw error(400, 'expected a JSON object');
	const { owner, repo, number } = body as Record<string, unknown>;
	if (typeof owner !== 'string' || !owner) throw error(400, 'owner is required');
	if (typeof repo !== 'string' || !repo) throw error(400, 'repo is required');
	const n = typeof number === 'string' ? Number(number) : number;
	if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
		throw error(400, 'number must be a positive integer');
	}
	return { owner, repo, number: n };
}

export function messageOf(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}
