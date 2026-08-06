// Wire types for the code-review-server protocol.
//
// Field names come from the protocol documentation and were confirmed against a
// live `crs --server` process. Anything the running binary may or may not send
// (the docs describe a newer build than some deployments ship) is optional here
// so the client keeps working across server versions.

export interface ReviewItem {
	section: string;
	section_priority: number;
	/** Org-mode keyword: TODO (open/draft) or DONE (merged/closed). */
	status: string;
	/** JSON-encoded string array, e.g. `["code-review-server"]`. Parse with parseTags(). */
	tags: string;
	title: string;
	owner: string;
	repo: string;
	number: number;
	author: string;
	url: string;
	release_status: string;
	/** LLM rating: easy | medium | hard. Empty unless the server has it enabled. */
	review_ease: string;
	created_at: string;
}

export interface GetReviewsReply {
	content: string;
	items: ReviewItem[];
}

export interface PRMetadata {
	number: number;
	title: string;
	author: string;
	base_ref: string;
	head_ref: string;
	state: string;
	milestone: string;
	labels: string[];
	assignees: string[];
	reviewers: string[];
	requested_teams: string[];
	approved_by: string[];
	changes_requested_by: string[];
	commented_by: string[];
	draft: boolean;
	ci_status: string;
	ci_failures: string[];
	body: string;
	url: string;
	repo_path: string;
	worktree_path: string;
	release_status: string;
	review_ease?: string;
	changed_files?: number;
	additions?: number;
	deletions?: number;
}

export interface CommentJSON {
	id: string;
	/** GitHub login, or the literal "local" for a pending client-side comment. */
	author: string;
	body: string;
	path: string;
	/** Diff position as a string; "0" means file-level. */
	position: string;
	in_reply_to: number;
	created_at: string;
	outdated: boolean;
	diff_hunk?: string;
}

export interface ReviewJSON {
	id: number;
	user: string;
	body: string;
	state: string;
	submitted_at: string;
	html_url: string;
}

export interface CommitJSON {
	sha: string;
	message: string;
	author: string;
	date: string;
	url: string;
}

export interface PRAnnotation {
	plugin: string;
	filename: string;
	line: number;
	severity: string;
	content: string;
}

export interface PRPayload {
	okay: boolean;
	content: string;
	metadata: PRMetadata;
	diff: string;
	comments: CommentJSON[];
	outdated_comments: CommentJSON[];
	reviews: ReviewJSON[];
	commits: CommitJSON[];
	feedback: string;
	annotations?: PRAnnotation[];
}

export interface PluginBody {
	body_type?: string;
	body_content?: string;
}

export interface PluginResult {
	result: string;
	status: 'pending' | 'success' | 'error' | 'deferred' | string;
	body?: PluginBody;
	annotations?: PRAnnotation[];
}

export interface GetPluginOutputReply {
	output: Record<string, PluginResult>;
}

export interface RateLimitStatus {
	remaining: number;
	limit: number;
	reset_at: string;
	total_requests: number;
	throttled_count: number;
	rate_limited_count: number;
}

/** `tags` arrives as a JSON-encoded array in a string; be forgiving about it. */
export function parseTags(tags: string): string[] {
	if (!tags) return [];
	try {
		const parsed = JSON.parse(tags);
		if (Array.isArray(parsed)) return parsed.map(String);
	} catch {
		// Fall through to the org-mode `:tag1:tag2:` form.
	}
	return tags.split(':').filter(Boolean);
}

/** Human-facing state derived from the org keyword plus tags. */
export function reviewState(item: ReviewItem): 'open' | 'draft' | 'merged' | 'closed' {
	if (item.status === 'WAITING') return 'draft';
	if (item.status === 'DONE') {
		return parseTags(item.tags).includes('merged') ? 'merged' : 'closed';
	}
	return 'open';
}
