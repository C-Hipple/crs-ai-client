import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findByPosition, languageForPath, matchDiffFile, parseDiff, rangeStats } from './diff';

const here = dirname(fileURLToPath(import.meta.url));
const realDiff = readFileSync(join(here, '__fixtures__', 'diff-lsp-1.diff'), 'utf8');

describe('parseDiff — against real server output', () => {
	// This fixture is the verbatim `diff` field returned by a live `crs --server`
	// for C-Hipple/diff-lsp#1. That PR carries two GitHub review comments whose
	// positions the server reports as 2 and 4, and whose diff_hunk text tells us
	// exactly which line each one points at. Those two facts pin the position
	// algorithm to GitHub's own accounting.
	const files = parseDiff(realDiff);

	it('finds the single changed file', () => {
		expect(files).toHaveLength(1);
		expect(files[0].path).toBe('src/main.rs');
		expect(files[0].status).toBe('modified');
	});

	it('parses the hunk range', () => {
		const [hunk] = files[0].hunks;
		expect(hunk.origStart).toBe(77);
		expect(hunk.origLength).toBe(5);
		expect(hunk.newStart).toBe(77);
		expect(hunk.newLength).toBe(4);
		expect(hunk.headerText).toBe(' async fn main() {');
		// A file's first hunk header is the origin, so it holds no position.
		expect(hunk.headerPosition).toBeNull();
	});

	it('position 2 lands on the line GitHub says it does', () => {
		const line = findByPosition(files[0], 2);
		expect(line?.text).toBe('        .serve(diff_lsp_service)');
		expect(line?.type).toBe('context');
	});

	it('position 4 lands on the deleted println!', () => {
		const line = findByPosition(files[0], 4);
		expect(line?.text).toBe('    println!("Goodbye world.");');
		expect(line?.type).toBe('del');
	});

	it('strips the renderer padding space, preserving source indentation', () => {
		// The rendered diff writes `marker + " " + content`; the original Rust
		// source indents these by 4 and 8 spaces respectively.
		const lines = files[0].hunks[0].lines;
		expect(lines[0].text).toBe('    Server::new(stdin, stdout, socket)');
		expect(lines[1].text).toBe('        .serve(diff_lsp_service)');
	});

	it('numbers positions consecutively from 1', () => {
		expect(files[0].hunks[0].lines.map((l) => l.position)).toEqual([1, 2, 3, 4, 5]);
	});

	it('tracks old and new line numbers across the deletion', () => {
		const lines = files[0].hunks[0].lines;
		expect(lines.map((l) => l.oldLine)).toEqual([77, 78, 79, 80, 81]);
		// The deleted line consumes no new-side number.
		expect(lines.map((l) => l.newLine)).toEqual([77, 78, 79, null, 80]);
	});

	it('counts additions and deletions', () => {
		expect(files[0].additions).toBe(0);
		expect(files[0].deletions).toBe(1);
	});
});

describe('parseDiff — position accounting rules', () => {
	// Two hunks in one file, then a second file. Written in the server's rendered
	// form (marker + padding space).
	const diff = [
		'diff --git a/a.go b/a.go',
		'index 111..222 100644',
		'--- a/a.go',
		'+++ b/a.go',
		'',
		'@@ -1,3 +1,3 @@ func one() {',
		'  alpha', // position 1
		'- beta', // position 2
		'+ gamma', // position 3
		'@@ -20,2 +20,3 @@ func two() {', // position 4 — the header itself
		'  delta', // position 5
		'+ epsilon', // position 6
		'diff --git a/b.go b/b.go',
		'index 333..444 100644',
		'--- a/b.go',
		'+++ b/b.go',
		'',
		'@@ -5,1 +5,2 @@',
		'  zeta', // position 1 — counter reset with the new file
		'+ eta' // position 2
	].join('\n');

	const files = parseDiff(diff);

	it('splits on diff --git', () => {
		expect(files.map((f) => f.path)).toEqual(['a.go', 'b.go']);
	});

	it('charges a position to every hunk header after the first', () => {
		const [first, second] = files[0].hunks;
		expect(first.headerPosition).toBeNull();
		expect(second.headerPosition).toBe(4);
	});

	it('continues numbering across hunks within a file', () => {
		expect(files[0].hunks[0].lines.map((l) => l.position)).toEqual([1, 2, 3]);
		expect(files[0].hunks[1].lines.map((l) => l.position)).toEqual([5, 6]);
	});

	it('resets the counter at each file', () => {
		expect(files[1].hunks[0].lines.map((l) => l.position)).toEqual([1, 2]);
	});

	it('gives no position to the pre-hunk header block', () => {
		// `index`, `---`, `+++` and the blank separator are dropped entirely —
		// if any of them were counted, `alpha` would not be at position 1.
		expect(findByPosition(files[0], 1)?.text).toBe('alpha');
	});
});

describe('parseDiff — file statuses', () => {
	it('detects an added file', () => {
		const files = parseDiff(
			['diff --git a/new.txt b/new.txt', '--- /dev/null', '+++ b/new.txt', '', '@@ -0,0 +1 @@', '+ hi'].join('\n')
		);
		expect(files[0].status).toBe('added');
		expect(files[0].path).toBe('new.txt');
	});

	it('detects a deleted file and reports its old path', () => {
		const files = parseDiff(
			['diff --git a/old.txt b/old.txt', '--- a/old.txt', '+++ /dev/null', '', '@@ -1 +0,0 @@', '- bye'].join('\n')
		);
		expect(files[0].status).toBe('deleted');
		expect(files[0].path).toBe('old.txt');
	});

	it('detects a rename', () => {
		const files = parseDiff(
			[
				'diff --git a/from.go b/to.go',
				'rename from from.go',
				'rename to to.go',
				'--- a/from.go',
				'+++ b/to.go',
				'',
				'@@ -1 +1 @@',
				'  same'
			].join('\n')
		);
		expect(files[0].status).toBe('renamed');
		expect(files[0].oldPath).toBe('from.go');
		expect(files[0].newPath).toBe('to.go');
	});

	it('handles a hunk header with no comma in the range', () => {
		const files = parseDiff(['diff --git a/x b/x', '--- a/x', '+++ b/x', '', '@@ -3 +3 @@', '  one'].join('\n'));
		const [hunk] = files[0].hunks;
		expect(hunk.origStart).toBe(3);
		expect(hunk.origLength).toBe(1);
		expect(hunk.newStart).toBe(3);
		expect(hunk.newLength).toBe(1);
	});

	it('returns nothing for an empty diff', () => {
		expect(parseDiff('')).toEqual([]);
	});
});

describe('rangeStats — sizing a hotspot region', () => {
	// New-side numbering: 10 alpha, 11 gamma, 12 delta, 13 epsilon.
	const files = parseDiff(
		[
			'diff --git a/a.go b/a.go',
			'--- a/a.go',
			'+++ b/a.go',
			'',
			'@@ -10,3 +10,4 @@',
			'  alpha', //   new 10
			'- beta', //    no new number — attributed to 10
			'+ gamma', //   new 11
			'  delta', //   new 12
			'+ epsilon' //  new 13
		].join('\n')
	);

	it('counts only the change lines inside the range', () => {
		expect(rangeStats(files[0], 11, 12)).toEqual({ additions: 1, deletions: 0 });
	});

	it('attributes a deleted line to the new-side line above it', () => {
		expect(rangeStats(files[0], 10, 10)).toEqual({ additions: 0, deletions: 1 });
		expect(rangeStats(files[0], 11, 13)).toEqual({ additions: 2, deletions: 0 });
	});

	it('is empty for a range outside the diff', () => {
		expect(rangeStats(files[0], 100, 200)).toEqual({ additions: 0, deletions: 0 });
	});
});

describe('matchDiffFile — widening a model-supplied path', () => {
	const files = parseDiff(
		[
			'diff --git a/src/lib/server/ai.ts b/src/lib/server/ai.ts',
			'--- a/src/lib/server/ai.ts',
			'+++ b/src/lib/server/ai.ts',
			'',
			'@@ -1 +1 @@',
			'  one',
			'diff --git a/src/lib/client/ai.ts b/src/lib/client/ai.ts',
			'--- a/src/lib/client/ai.ts',
			'+++ b/src/lib/client/ai.ts',
			'',
			'@@ -1 +1 @@',
			'  two',
			'diff --git a/docs/ai.md b/docs/ai.md',
			'--- a/docs/ai.md',
			'+++ b/docs/ai.md',
			'',
			'@@ -1 +1 @@',
			'  three'
		].join('\n')
	);

	it('matches exactly, then by suffix', () => {
		expect(matchDiffFile(files, 'src/lib/server/ai.ts')?.path).toBe('src/lib/server/ai.ts');
		expect(matchDiffFile(files, './src/lib/server/ai.ts')?.path).toBe('src/lib/server/ai.ts');
		expect(matchDiffFile(files, 'server/ai.ts')?.path).toBe('src/lib/server/ai.ts');
	});

	it('falls back to a unique basename', () => {
		expect(matchDiffFile(files, 'lib/ai.md')?.path).toBe('docs/ai.md');
	});

	it('gives up rather than guessing between two matches', () => {
		expect(matchDiffFile(files, 'ai.ts')).toBeNull();
		expect(matchDiffFile(files, 'nowhere.rs')).toBeNull();
		expect(matchDiffFile(files, '')).toBeNull();
	});
});

describe('languageForPath', () => {
	it('maps known extensions', () => {
		expect(languageForPath('src/main.rs')).toBe('rust');
		expect(languageForPath('a/b/server.go')).toBe('go');
		expect(languageForPath('x.tsx')).toBe('tsx');
	});

	it('returns null for unknown or extensionless files', () => {
		expect(languageForPath('Makefile')).toBeNull();
		expect(languageForPath('data.unknownext')).toBeNull();
	});
});
