import { json } from '@sveltejs/kit';
import { crs } from '$lib/server/crs';
import { messageOf, prRefFrom } from '$lib/server/params';
import type { RequestHandler } from './$types';

/** Force a refetch from GitHub for this PR. */
export const POST: RequestHandler = async ({ request }) => {
	const ref = prRefFrom(await request.json());
	try {
		const pr = await crs.syncPR(ref);
		return json({ ok: true, pr, updated: pr.updated });
	} catch (err) {
		return json({ ok: false, message: messageOf(err) }, { status: 500 });
	}
};
