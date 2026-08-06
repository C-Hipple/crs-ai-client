import { error, json } from '@sveltejs/kit';
import { crs } from '$lib/server/crs';
import { messageOf, prRefFrom } from '$lib/server/params';
import type { RequestHandler } from './$types';

/** Saves the top-level review draft locally. Nothing is sent to GitHub. */
export const POST: RequestHandler = async ({ request }) => {
	const body = (await request.json()) as Record<string, unknown>;
	const ref = prRefFrom(body);
	const text = body.body;
	if (typeof text !== 'string') throw error(400, 'body is required');

	try {
		const pr = await crs.setFeedback(ref, text);
		return json({ ok: true, pr });
	} catch (err) {
		return json({ ok: false, message: messageOf(err) }, { status: 500 });
	}
};
