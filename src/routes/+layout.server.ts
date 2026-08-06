import { aiProvider } from '$lib/server/ai';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async () => ({ ai: aiProvider() });
