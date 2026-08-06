import { error, json } from '@sveltejs/kit';
import { crs } from '$lib/server/crs';
import { messageOf, prRefFrom } from '$lib/server/params';
import type { RequestHandler } from './$types';

// Comments written here are local drafts held by the server; nothing reaches
// GitHub. This client deliberately has no SubmitReview path.
export const POST: RequestHandler = async ({ request }) => {
	const body = (await request.json()) as Record<string, unknown>;
	const ref = prRefFrom(body);
	const action = body.action;

	try {
		if (action === 'add') {
			const filename = body.filename;
			const position = body.position;
			const text = body.body;
			if (typeof filename !== 'string' || !filename) throw error(400, 'filename is required');
			if (typeof position !== 'number') throw error(400, 'position must be a number');
			if (typeof text !== 'string' || !text.trim()) throw error(400, 'body is required');
			const replyTo = typeof body.replyToId === 'number' ? body.replyToId : undefined;
			const pr = await crs.addComment(ref, filename, position, text, replyTo);
			return json({ ok: true, pr });
		}

		if (action === 'edit') {
			const id = Number(body.id);
			const text = body.body;
			if (!Number.isFinite(id)) throw error(400, 'id is required');
			if (typeof text !== 'string' || !text.trim()) throw error(400, 'body is required');
			const pr = await crs.editComment(ref, id, text);
			return json({ ok: true, pr });
		}

		if (action === 'delete') {
			const id = Number(body.id);
			if (!Number.isFinite(id)) throw error(400, 'id is required');
			const pr = await crs.deleteComment(ref, id);
			return json({ ok: true, pr });
		}

		throw error(400, `unknown action: ${String(action)}`);
	} catch (err) {
		if (typeof err === 'object' && err !== null && 'status' in err) throw err;
		return json({ ok: false, message: messageOf(err) }, { status: 500 });
	}
};
