import { json } from '@sveltejs/kit';
import { crs } from '$lib/server/crs';
import { getSummary } from '$lib/server/summarize';
import { messageOf, prRefFrom } from '$lib/server/params';
import type { RequestHandler } from './$types';

// Generation takes tens of seconds, so this endpoint never blocks: it returns
// the cached result if there is one, otherwise starts a background run and
// reports `pending` for the client to poll.
export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json();
	const ref = prRefFrom(body);
	const force = Boolean((body as { force?: boolean }).force);

	try {
		const pr = await crs.getPR(ref);
		const state = getSummary({ ...ref, pr, force });
		return json(state);
	} catch (err) {
		return json({ status: 'error', message: messageOf(err) });
	}
};
