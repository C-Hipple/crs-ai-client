import type { ServerInit } from '@sveltejs/kit';
import { logAiProvider } from '$lib/server/ai';

// Runs once before the first request is served, in dev and in the built server.
export const init: ServerInit = () => {
	logAiProvider();
};
