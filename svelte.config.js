import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
export default {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter(),
		// The review page is entirely dynamic (it talks to a live crs process),
		// so nothing here is prerenderable.
		prerender: { entries: [] }
	}
};
