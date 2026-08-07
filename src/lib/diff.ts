// Pure diff parsing. No DOM, no I/O — everything here is unit tested.
//
// Two things are easy to get wrong and both are load-bearing:
//
// 1. Comment positions are *diff positions*, not file line numbers. GitHub
//    counts from the first `@@` header in each file: the line right after it is
//    position 1, and every later line — including subsequent `@@` headers —
//    increments the counter. The counter resets at each `diff --git`. Lines in
//    the file header block (index / --- / +++ / rename …) before the first `@@`
//    have no position at all.
//
// 2. The server's rendered diff is *not* a raw git patch: it writes
//    `marker + " " + content`, i.e. one extra space after the +/-/space marker.
//    Verified against a live server: GitHub's own diff_hunk for a comment held
//    `-    println!(…)` where the rendered diff held `-     println!(…)`.
//    Stripping only the marker leaves every line indented by one.

export type DiffLineType = 'context' | 'add' | 'del' | 'meta';

export interface DiffLine {
	type: DiffLineType;
	/** Content with the marker and the renderer's padding space removed. */
	text: string;
	/** GitHub diff position, or null where a comment cannot be anchored. */
	position: number | null;
	oldLine: number | null;
	newLine: number | null;
}

export interface DiffHunk {
	/** The full `@@ -a,b +c,d @@ suffix` line. */
	header: string;
	/** Whatever followed the closing `@@` (usually the enclosing function). */
	headerText: string;
	origStart: number;
	origLength: number;
	newStart: number;
	newLength: number;
	/** Position consumed by the header line itself; null for a file's first hunk. */
	headerPosition: number | null;
	lines: DiffLine[];
}

export type FileStatus = 'added' | 'deleted' | 'renamed' | 'modified';

export interface DiffFile {
	oldPath: string;
	newPath: string;
	/** The path to show and to send with AddComment. */
	path: string;
	status: FileStatus;
	hunks: DiffHunk[];
	additions: number;
	deletions: number;
	isBinary: boolean;
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

function emptyFile(): DiffFile {
	return {
		oldPath: '',
		newPath: '',
		path: '',
		status: 'modified',
		hunks: [],
		additions: 0,
		deletions: 0,
		isBinary: false
	};
}

/** Strip the diff marker plus the renderer's one padding space. */
function stripMarker(raw: string): string {
	// `raw[0]` is the marker; `raw[1]` is the padding space the renderer adds.
	// Guard short lines (a rendered blank context line can be "" or " ").
	if (raw.length <= 2) return '';
	return raw.slice(2);
}

function finalize(file: DiffFile): DiffFile {
	if (!file.path) file.path = file.newPath || file.oldPath;
	if (file.oldPath === '/dev/null' || (!file.oldPath && file.newPath)) file.status = 'added';
	else if (file.newPath === '/dev/null') {
		file.status = 'deleted';
		file.path = file.oldPath;
	} else if (file.oldPath && file.newPath && file.oldPath !== file.newPath) file.status = 'renamed';
	return file;
}

export function parseDiff(diff: string): DiffFile[] {
	const files: DiffFile[] = [];
	if (!diff) return files;

	let file: DiffFile | null = null;
	let hunk: DiffHunk | null = null;
	// null until this file's first `@@`; header lines before it have no position.
	let position: number | null = null;
	let oldLine = 0;
	let newLine = 0;

	// The payload ends with a newline; splitting naively would append a phantom
	// empty line that gets counted as context and shifts nothing but still shows
	// up as a bogus commentable row at the end of the last hunk.
	const body = diff.endsWith('\n') ? diff.slice(0, -1) : diff;

	for (const raw of body.split('\n')) {
		if (raw.startsWith('diff --git ')) {
			if (file) files.push(finalize(file));
			file = emptyFile();
			hunk = null;
			position = null;
			// Provisional; the ---/+++ lines below are authoritative (they survive
			// paths containing spaces, which this regex cannot disambiguate).
			const m = /^diff --git a\/(.*) b\/(.*)$/.exec(raw);
			if (m) {
				file.oldPath = m[1];
				file.newPath = m[2];
			}
			continue;
		}

		if (!file) continue;

		// File header block — only meaningful before the first hunk.
		if (position === null) {
			if (raw.startsWith('--- ')) {
				const p = raw.slice(4);
				file.oldPath = p === '/dev/null' ? '/dev/null' : p.replace(/^a\//, '');
				continue;
			}
			if (raw.startsWith('+++ ')) {
				const p = raw.slice(4);
				file.newPath = p === '/dev/null' ? '/dev/null' : p.replace(/^b\//, '');
				continue;
			}
			if (raw.startsWith('rename from ')) {
				file.oldPath = raw.slice('rename from '.length);
				continue;
			}
			if (raw.startsWith('rename to ')) {
				file.newPath = raw.slice('rename to '.length);
				continue;
			}
			if (raw.startsWith('Binary files ') || raw.startsWith('GIT binary patch')) {
				file.isBinary = true;
				continue;
			}
			if (!raw.startsWith('@@')) {
				// index / mode / similarity / blank separator — no position, no display.
				continue;
			}
		}

		const hm = HUNK_RE.exec(raw);
		if (hm) {
			// The first `@@` in a file establishes the origin: the next line is 1.
			// Every later `@@` is itself a position.
			const headerPosition = position === null ? null : ++position;
			if (position === null) position = 0;

			hunk = {
				header: raw,
				headerText: hm[5] ?? '',
				origStart: Number(hm[1]),
				origLength: hm[2] === undefined ? 1 : Number(hm[2]),
				newStart: Number(hm[3]),
				newLength: hm[4] === undefined ? 1 : Number(hm[4]),
				headerPosition,
				lines: []
			};
			file.hunks.push(hunk);
			oldLine = hunk.origStart;
			newLine = hunk.newStart;
			continue;
		}

		if (!hunk || position === null) continue;

		// Past the first `@@`, every line consumes a position.
		position += 1;

		const marker = raw[0] ?? ' ';
		let type: DiffLineType;
		let lo: number | null = null;
		let ln: number | null = null;

		if (marker === '+') {
			type = 'add';
			ln = newLine++;
			file.additions++;
		} else if (marker === '-') {
			type = 'del';
			lo = oldLine++;
			file.deletions++;
		} else if (marker === '\\') {
			// "\ No newline at end of file" — occupies a position but is not code.
			type = 'meta';
		} else {
			type = 'context';
			lo = oldLine++;
			ln = newLine++;
		}

		hunk.lines.push({
			type,
			text: type === 'meta' ? raw : stripMarker(raw),
			position,
			oldLine: lo,
			newLine: ln
		});
	}

	if (file) files.push(finalize(file));
	return files;
}

/** Total number of change (non-context) lines, for a quick "size" read. */
export function diffStats(files: DiffFile[]) {
	return files.reduce(
		(acc, f) => {
			acc.files += 1;
			acc.additions += f.additions;
			acc.deletions += f.deletions;
			return acc;
		},
		{ files: 0, additions: 0, deletions: 0 }
	);
}

/**
 * Change lines inside a new-side line range, for sizing a region of one file.
 * A deleted line has no new-side number of its own, so it is attributed to the
 * last new-side line seen before it — which is where it is drawn in the diff.
 */
export function rangeStats(file: DiffFile, startLine: number, endLine: number) {
	let additions = 0;
	let deletions = 0;

	for (const hunk of file.hunks) {
		let cursor = hunk.newStart;
		for (const line of hunk.lines) {
			if (line.newLine !== null) cursor = line.newLine;
			if (cursor < startLine || cursor > endLine) continue;
			if (line.type === 'add') additions++;
			else if (line.type === 'del') deletions++;
		}
	}

	return { additions, deletions };
}

/**
 * Find the file a model-supplied path refers to. The model's path does not
 * always match the diff's verbatim — it drops a leading `./`, or names the file
 * relative to a subdirectory. Widen from exact to suffix to basename, and give
 * up rather than guess between two matches.
 */
export function matchDiffFile(files: DiffFile[], path: string): DiffFile | null {
	if (!path) return null;
	const exact = files.find((f) => f.path === path);
	if (exact) return exact;

	const wanted = path.replace(/^\.?\//, '');
	const suffix = files.filter(
		(f) => f.path === wanted || f.path.endsWith(`/${wanted}`) || wanted.endsWith(`/${f.path}`)
	);
	if (suffix.length === 1) return suffix[0];

	const base = wanted.split('/').pop();
	const byBase = files.filter((f) => f.path.split('/').pop() === base);
	return byBase.length === 1 ? byBase[0] : null;
}

/** Look up a rendered line by the position a comment is anchored to. */
export function findByPosition(file: DiffFile, position: number): DiffLine | null {
	for (const h of file.hunks) {
		for (const l of h.lines) {
			if (l.position === position) return l;
		}
	}
	return null;
}

const EXT_LANG: Record<string, string> = {
	ts: 'typescript',
	tsx: 'tsx',
	js: 'javascript',
	jsx: 'jsx',
	mjs: 'javascript',
	cjs: 'javascript',
	svelte: 'markup',
	html: 'markup',
	xml: 'markup',
	css: 'css',
	scss: 'css',
	go: 'go',
	rs: 'rust',
	py: 'python',
	rb: 'ruby',
	java: 'java',
	kt: 'java',
	c: 'c',
	h: 'c',
	cc: 'cpp',
	cpp: 'cpp',
	hpp: 'cpp',
	cs: 'csharp',
	php: 'php',
	sh: 'bash',
	bash: 'bash',
	zsh: 'bash',
	sql: 'sql',
	json: 'json',
	yml: 'yaml',
	yaml: 'yaml',
	toml: 'toml',
	md: 'markdown',
	el: 'lisp'
};

/** Prism language id inferred from a file extension, or null to render plain. */
export function languageForPath(path: string): string | null {
	const base = path.split('/').pop() ?? '';
	const ext = base.includes('.') ? base.split('.').pop()!.toLowerCase() : '';
	return EXT_LANG[ext] ?? null;
}
