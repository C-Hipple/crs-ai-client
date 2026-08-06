import { crs } from '$lib/server/crs';
import type { PageServerLoad } from './$types';

// `ai` comes from the root layout load and is merged into this page's data.
export const load: PageServerLoad = async () => {
	const [reviews, rate] = await Promise.all([
		crs.getAllReviews(),
		crs.getRateLimitStatus().catch(() => null)
	]);

	return { items: reviews.items ?? [], rate };
};
