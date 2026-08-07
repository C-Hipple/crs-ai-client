// Shape of the AI briefing, shared by the server that produces it and the
// components that render it. Deliberately outside $lib/server so client code
// can import it without pulling server-only modules into the browser bundle.

import { z } from 'zod';

export const diagramNodeSchema = z.object({
	id: z.string(),
	title: z.string(),
	explanation: z.string(),
	file: z.string(),
	line: z.number()
});

// A region of the diff that carries review effort — distinct from a key point,
// which is a specific objection. A hotspot needs nothing to be wrong with it.
export const hotspotSchema = z.object({
	title: z.string(),
	file: z.string(),
	line: z.number(),
	end_line: z.number(),
	heat: z.enum(['critical', 'high', 'moderate']),
	kind: z.enum([
		'logic',
		'state',
		'error-handling',
		'concurrency',
		'interface',
		'data',
		'security',
		'performance'
	]),
	why: z.string(),
	watch_for: z.string()
});

export const summarySchema = z.object({
	tldr: z.string(),
	risk: z.object({
		level: z.enum(['low', 'medium', 'high']),
		reason: z.string()
	}),
	review_minutes: z.number(),
	key_points: z.array(
		z.object({
			title: z.string(),
			detail: z.string(),
			severity: z.enum(['blocker', 'concern', 'note']),
			file: z.string(),
			line: z.number()
		})
	),
	questions: z.array(z.string()),
	files: z.array(
		z.object({
			path: z.string(),
			verdict: z.enum(['needs-attention', 'skim', 'skip']),
			summary: z.string()
		})
	),
	hotspots: z.array(hotspotSchema),
	diagram: z.object({
		mermaid: z.string(),
		nodes: z.array(diagramNodeSchema)
	})
});

export type DiagramNode = z.infer<typeof diagramNodeSchema>;
export type Hotspot = z.infer<typeof hotspotSchema>;
export type Summary = z.infer<typeof summarySchema>;
export type KeyPoint = Summary['key_points'][number];

export interface SummaryRecord {
	summary: Summary;
	provider: string;
	generatedAt: string;
	/** True when the diff was too large to send in full. */
	truncated: boolean;
}

export type SummaryState =
	| { status: 'ready'; record: SummaryRecord }
	| { status: 'pending' }
	| { status: 'error'; message: string }
	| { status: 'unavailable'; message: string };
