/** Stable DOM ids so the AI briefing can jump into the diff. */
export function fileSlug(path: string): string {
	return path.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export function fileAnchor(path: string): string {
	return `file-${fileSlug(path)}`;
}

export function lineAnchor(path: string, newLine: number): string {
	return `line-${fileSlug(path)}-${newLine}`;
}
