<script lang="ts">
	// Where the reading effort belongs. The findings rail holds specific
	// objections; a hotspot needs nothing to be wrong with it — it is a region
	// dense enough in logic that skimming it is the mistake. Sits under the code
	// peek because it answers the same question one step out: not "what is this
	// step", but "which parts of the change do I read at all".
	import CodePeek from './CodePeek.svelte';
	import { matchDiffFile, rangeStats, type DiffFile } from '$lib/diff';
	import type { Hotspot } from '$lib/summary';

	let {
		hotspots,
		files,
		onJump
	}: {
		hotspots: Hotspot[];
		files: DiffFile[];
		onJump: (file: string, line: number) => void;
	} = $props();

	const HEAT_RANK = { critical: 0, high: 1, moderate: 2 } as const;

	// The model is asked for most-demanding-first, but ranking here means a
	// hotter region can never end up below a cooler one when it doesn't comply.
	const ranked = $derived([...hotspots].sort((a, b) => HEAT_RANK[a.heat] - HEAT_RANK[b.heat]));

	const keyOf = (spot: Hotspot) => `${spot.file}:${spot.line}-${spot.end_line}:${spot.title}`;

	let openKey = $state<string | null>(null);

	/**
	 * How much of the diff the region actually covers, counted from the diff
	 * rather than taken from the model — a size nobody measured would be the one
	 * number on this page that isn't real.
	 */
	function churn(spot: Hotspot): { additions: number; deletions: number } | null {
		if (spot.line <= 0) return null;
		const file = matchDiffFile(files, spot.file);
		if (!file) return null;
		const stats = rangeStats(file, spot.line, Math.max(spot.end_line, spot.line));
		return stats.additions + stats.deletions > 0 ? stats : null;
	}

	function span(spot: Hotspot): string {
		if (spot.line <= 0) return '';
		return spot.end_line > spot.line ? `:${spot.line}-${spot.end_line}` : `:${spot.line}`;
	}
</script>

<div class="hotspots">
	{#if ranked.length === 0}
		<p class="empty faint small">
			<span class="material-symbols-outlined sm">done_all</span>
			No hotspots — the model found nothing in this change dense enough to slow down for.
		</p>
	{:else}
		<p class="lede small faint">
			Ranked by how much reading they demand; tests and boilerplate are left out. Click one for its
			code.
		</p>

		<ol class="list">
			{#each ranked as spot (keyOf(spot))}
				{@const key = keyOf(spot)}
				{@const open = openKey === key}
				{@const stats = churn(spot)}
				<li>
					<article class="spot {spot.heat}" class:open>
						<span class="bar"></span>
						<button
							class="head"
							aria-expanded={open}
							onclick={() => (openKey = open ? null : key)}
						>
							<span class="heat mono">{spot.heat}</span>
							<span class="title">{spot.title}</span>
							<span class="kind mono">{spot.kind}</span>
							{#if stats}
								<span class="counts mono">
									<span class="plus">+{stats.additions}</span><span class="minus"
										>−{stats.deletions}</span
									>
								</span>
							{/if}
							<span class="material-symbols-outlined sm chevron" class:flip={open}>
								expand_more
							</span>
						</button>

						<div class="body">
							<p class="why">{spot.why}</p>
							<p class="watch">
								<span class="material-symbols-outlined sm">visibility</span>
								<span><span class="label">Watch for</span> {spot.watch_for}</span>
							</p>
							<div class="foot">
								<span class="loc mono faint">{spot.file}{span(spot)}</span>
								<button class="tiny" onclick={() => onJump(spot.file, spot.line)}>
									<span class="material-symbols-outlined sm">my_location</span> Open in diff
								</button>
							</div>
						</div>
					</article>

					{#if open}
						<CodePeek
							{files}
							target={{ title: spot.title, file: spot.file, line: spot.line }}
							{onJump}
						/>
					{/if}
				</li>
			{/each}
		</ol>
	{/if}
</div>

<style>
	.hotspots {
		background: var(--surface-dim);
		border: 1px solid var(--outline-variant);
		border-radius: var(--radius-xl);
		padding: 12px;
	}
	.empty {
		display: flex;
		align-items: center;
		gap: 7px;
		margin: 0;
	}
	.lede {
		margin: 0 0 10px;
	}
	.list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.spot {
		position: relative;
		background: var(--surface-container-high);
		border: 1px solid var(--outline-variant);
		border-radius: var(--radius-lg);
		overflow: hidden;
	}
	.spot.critical {
		border-color: var(--error);
	}
	.spot.high {
		border-color: var(--primary);
	}
	/* Above the header button's own hover background, which paints later. */
	.bar {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		z-index: 1;
		width: 3px;
		background: var(--on-surface-faint);
	}
	.spot.critical .bar {
		background: var(--error);
	}
	.spot.high .bar {
		background: var(--primary);
	}
	.head {
		display: flex;
		align-items: center;
		gap: 9px;
		width: 100%;
		text-align: left;
		background: none;
		border-radius: 0;
		padding: 7px 10px 7px 14px;
	}
	.head:hover:not(:disabled) {
		background: var(--surface-container-highest);
	}
	.heat {
		font-size: 10.5px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--on-surface-faint);
		flex: none;
	}
	.spot.critical .heat {
		color: var(--error);
	}
	.spot.high .heat {
		color: var(--primary);
	}
	.title {
		font-size: 13px;
		font-weight: 500;
		/* The one flexible cell: everything else keeps its width and this ellipses. */
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.kind {
		flex: none;
		font-size: 10.5px;
		color: var(--on-surface-variant);
		background: var(--surface-container);
		border-radius: var(--radius-full);
		padding: 1px 8px;
	}
	.counts {
		flex: none;
		display: flex;
		gap: 5px;
		font-size: 10.5px;
	}
	.plus {
		color: var(--success);
	}
	.minus {
		color: var(--error);
	}
	.chevron {
		flex: none;
		color: var(--on-surface-faint);
		transition: transform 0.12s;
	}
	.chevron.flip {
		transform: rotate(180deg);
	}
	.body {
		padding: 0 12px 10px 14px;
	}
	.why {
		margin: 0 0 7px;
		font-size: 12.5px;
		line-height: 1.5;
		color: var(--on-surface-variant);
	}
	.watch {
		display: flex;
		gap: 6px;
		margin: 0 0 9px;
		font-size: 12.5px;
		line-height: 1.45;
		color: var(--on-surface-variant);
	}
	.watch .material-symbols-outlined {
		color: var(--warning);
		flex: none;
		margin-top: 2px;
	}
	.label {
		font-weight: 600;
		color: var(--on-surface);
	}
	.foot {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.loc {
		font-size: 11px;
		overflow-wrap: anywhere;
	}
	.foot button {
		margin-left: auto;
		flex: none;
	}
</style>
