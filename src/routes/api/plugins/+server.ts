import { json } from '@sveltejs/kit';
import { crs } from '$lib/server/crs';
import { messageOf, prRefFrom } from '$lib/server/params';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json();
	const ref = prRefFrom(body);
	const rerun = (body as { rerun?: string[] }).rerun;

	try {
		if (rerun) await crs.rerunPlugins(ref, rerun);
		const reply = await crs.getPluginOutput(ref);
		return json({ ok: true, output: reply.output ?? {} });
	} catch (err) {
		return json({ ok: false, message: messageOf(err) }, { status: 500 });
	}
};
