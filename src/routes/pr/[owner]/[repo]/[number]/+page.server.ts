import { error } from '@sveltejs/kit';
import { crs } from '$lib/server/crs';
import { aiProvider } from '$lib/server/ai';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ params }) => {
	const number = Number(params.number);
	if (!Number.isInteger(number) || number <= 0) throw error(400, 'Invalid PR number');

	const ref = { owner: params.owner, repo: params.repo, number };

	try {
		// A read path: this returns cached state and never blocks on GitHub when
		// the server already has the PR.
		const pr = await crs.getPR(ref);
		return { ref, pr, ai: aiProvider() };
	} catch (err) {
		throw error(502, err instanceof Error ? err.message : 'Failed to load the pull request');
	}
};
