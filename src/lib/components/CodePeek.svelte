<script lang="ts">
	// The panel under the logic flow: the hunk behind whichever step is hovered or
	// pinned, scrolled so the line the model called out sits in the middle. It
	// reuses the reference a step click already carried (`file:line`), so reading
	// the flow no longer costs a scroll down into the diff and back.
	import { onMount } from 'svelte';
	import { highlight, highlighterReady, loadHighlighter } from '$lib/highlight';
	import { languageForPath, type DiffFile, type DiffHunk, type DiffLine } from '$lib/diff';

	let {
		files,
		target,
		onJump
	}: {
		files: DiffFile[];
		target: { title?: string; file: string; line: number } | null;
		onJump?: (file: string, line: number) => void;
	} = $props();

	let box = $state<HTMLDivElement | null>(null);
	let highlightReady = $state(false);

	onMount(async () => {
		await loadHighlighter();
		highlightReady = highlighterReady();
	});

	/**
	 * The model's path does not always match the diff's verbatim — it drops a
	 * leading `./`, or names the file relative to a subdirectory. Widen from exact
	 * to suffix to basename, and give up rather than guess between two matches.
	 */
	function matchFile(path: string): DiffFile | null {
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

	/**
	 * The hunk holding `line`, focused on that row. New-file numbering first, then
	 * old — for a deleted file the model can only be quoting the old side, and a
	 * removed line has no new number at all. Focus is carried as a diff position,
	 * which is unique within a file and identifies the row on either side.
	 */
	function locate(file: DiffFile, line: number): { hunk: DiffHunk; focus: number | null } | null {
		if (file.hunks.length === 0) return null;
		if (line > 0) {
			for (const side of ['newLine', 'oldLine'] as const) {
				for (const hunk of file.hunks) {
					const hit = hunk.lines.find((l) => l[side] === line);
					if (hit) return { hunk, focus: hit.position };
				}
			}
		}

		// The line is outside the diff (unchanged code the model still points at).
		// Show the nearest hunk rather than nothing, and focus no row.
		let nearest = file.hunks[0];
		let best = Infinity;
		for (const hunk of file.hunks) {
			const start = file.status === 'deleted' ? hunk.origStart : hunk.newStart;
			const length = file.status === 'deleted' ? hunk.origLength : hunk.newLength;
			const end = start + Math.max(length, 1) - 1;
			const distance = line < start ? start - line : line > end ? line - end : 0;
			if (distance < best) {
				nearest = hunk;
				best = distance;
			}
		}
		return { hunk: nearest, focus: null };
	}

	type Resolution =
		| { kind: 'ok'; file: DiffFile; hunk: DiffHunk; focus: number | null }
		| { kind: 'unknown-file'; path: string }
		| { kind: 'no-hunks'; file: DiffFile };

	const resolved = $derived.by<Resolution | null>(() => {
		if (!target) return null;
		const file = matchFile(target.file);
		if (!file) return { kind: 'unknown-file', path: target.file };
		const found = locate(file, target.line);
		if (!found) return { kind: 'no-hunks', file };
		return { kind: 'ok', file, hunk: found.hunk, focus: found.focus };
	});

	const lang = $derived(resolved?.kind === 'ok' ? languageForPath(resolved.file.path) : null);

	function rendered(line: DiffLine): { html: string | null; text: string } {
		if (!highlightReady) return { html: null, text: line.text };
		return { html: highlight(line.text, lang), text: line.text };
	}

	/**
	 * The diff anchors rows by their new-file line, so a deleted line has none of
	 * its own. Borrow the nearest surrounding line that does, which lands you on
	 * the same change in a modified file; when a whole file was deleted there is
	 * no such line anywhere and 0 sends you to its header instead.
	 */
	function anchorLine(hunk: DiffHunk, index: number): number {
		for (let i = index; i >= 0; i--) {
			if (hunk.lines[i].newLine !== null) return hunk.lines[i].newLine!;
		}
		for (let i = index + 1; i < hunk.lines.length; i++) {
			if (hunk.lines[i].newLine !== null) return hunk.lines[i].newLine!;
		}
		return 0;
	}

	function openInDiff(path: string, hunk: DiffHunk, index: number) {
		// A click that ends a text selection is someone copying code, not asking
		// to navigate away from it.
		if (window.getSelection()?.toString()) return;
		onJump?.(path, anchorLine(hunk, index));
	}

	// Centre the called-out line inside the box only — scrollIntoView would drag
	// the whole page along with it, which is exactly what this panel exists to
	// avoid. Re-runs when highlighting lands, since that shifts row heights.
	$effect(() => {
		void resolved;
		void highlightReady;
		const container = box;
		if (!container) return;
		const row = container.querySelector<HTMLElement>('tr.focus');
		if (!row) {
			container.scrollTop = 0;
			return;
		}
		const boxTop = container.getBoundingClientRect().top;
		const rect = row.getBoundingClientRect();
		container.scrollTop += rect.top - boxTop - (container.clientHeight - rect.height) / 2;
	});
</script>

<div class="peek">
	<header>
		<span class="material-symbols-outlined sm">code_blocks</span>
		{#if resolved?.kind === 'ok'}
			{#if target?.title}<span class="step">{target.title}</span>{/if}
			<span class="loc mono">{resolved.file.path}{target?.line ? `:${target.line}` : ''}</span>
			{#if resolved.focus === null && target?.line}
				<span class="note faint">not in the diff — nearest hunk</span>
			{/if}
			<button class="tiny" onclick={() => onJump?.(resolved.file.path, target?.line ?? 0)}>
				<span class="material-symbols-outlined sm">my_location</span> Open in diff
			</button>
		{:else}
			<span class="step">Code for this step</span>
		{/if}
	</header>

	{#if !target}
		<p class="empty faint small">Hover a step in the flow above to see its code here.</p>
	{:else if resolved?.kind === 'unknown-file'}
		<p class="empty faint small">
			The briefing points at <code class="mono">{resolved.path}</code>, which is not one of this
			PR's changed files.
		</p>
	{:else if resolved?.kind === 'no-hunks'}
		<p class="empty faint small">
			<code class="mono">{resolved.file.path}</code> has no textual diff to show.
		</p>
	{:else if resolved?.kind === 'ok'}
		<div class="code-box" bind:this={box}>
			<table>
				<tbody>
					<tr class="hunk"><td colspan="3" class="mono">{resolved.hunk.header}</td></tr>
					{#each resolved.hunk.lines as line, i (line.position)}
						{@const r = rendered(line)}
						<tr
							class="line {line.type}"
							class:focus={line.position === resolved.focus}
							role="button"
							tabindex="0"
							title="Show this line in the diff"
							onclick={() => openInDiff(resolved.file.path, resolved.hunk, i)}
							onkeydown={(e) => {
								if (e.key === 'Enter' || e.key === ' ') {
									e.preventDefault();
									onJump?.(resolved.file.path, anchorLine(resolved.hunk, i));
								}
							}}
						>
							<td class="num">{line.oldLine ?? ''}</td>
							<td class="num">{line.newLine ?? ''}</td>
							<td class="code">
								<span class="marker"
									>{line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}</span
								><span>{#if r.html}{@html r.html}{:else}{r.text}{/if}</span>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	{/if}
</div>

<style>
	.peek {
		margin-top: 10px;
		border: 1px solid var(--outline-variant);
		border-radius: var(--radius-xl);
		background: var(--surface);
		overflow: hidden;
	}
	header {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 10px;
		background: var(--surface-container-highest);
		border-bottom: 1px solid var(--outline-variant);
		font-size: 12px;
	}
	header .material-symbols-outlined {
		color: var(--on-surface-faint);
	}
	.step {
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.loc {
		font-size: 11.5px;
		color: var(--on-surface-faint);
		overflow-wrap: anywhere;
	}
	.note {
		font-size: 11px;
	}
	header button {
		margin-left: auto;
		flex: none;
	}
	.empty {
		margin: 0;
		padding: 14px 12px;
	}
	.code-box {
		max-height: 260px;
		overflow: auto;
	}
	table {
		width: 100%;
		border-collapse: collapse;
		font-family: var(--mono);
		font-size: 12px;
		background: var(--surface-container-lowest);
	}
	tr.hunk td {
		background: var(--surface-container);
		color: var(--on-surface-faint);
		padding: 3px 12px;
		font-size: 11px;
	}
	td.num {
		width: 1%;
		min-width: 44px;
		text-align: right;
		padding: 0 8px;
		color: var(--on-surface-faint);
		user-select: none;
		font-size: 11px;
		vertical-align: top;
		border-right: 1px solid var(--outline-variant);
		opacity: 0.75;
	}
	td.code {
		padding: 0 8px 0 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		line-height: 1.55;
	}
	tr.line {
		cursor: pointer;
	}
	tr.line:hover td {
		background: var(--surface-variant);
	}
	tr.line:focus-visible {
		outline: 2px solid var(--primary);
		outline-offset: -2px;
	}
	.marker {
		display: inline-block;
		width: 1.3em;
		padding-left: 5px;
		color: var(--on-surface-faint);
		user-select: none;
	}
	tr.add {
		background: var(--diff-add-bg);
	}
	tr.add td.num {
		background: var(--diff-add-gutter);
	}
	tr.add .marker {
		color: var(--success);
	}
	tr.del {
		background: var(--diff-del-bg);
	}
	tr.del td.num {
		background: var(--diff-del-gutter);
	}
	tr.del .marker {
		color: var(--error);
	}
	tr.focus td {
		background: rgb(254 128 25 / 0.16);
		box-shadow: inset 0 1px 0 var(--primary), inset 0 -1px 0 var(--primary);
	}
	tr.focus td.num:first-child {
		box-shadow:
			inset 0 1px 0 var(--primary),
			inset 0 -1px 0 var(--primary),
			inset 2px 0 0 var(--primary);
		color: var(--primary);
		opacity: 1;
	}
</style>
