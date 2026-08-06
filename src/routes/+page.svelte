<script lang="ts">
	import { parseTags, reviewState, type ReviewItem } from '$lib/types';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	type State = 'all' | 'open' | 'draft' | 'merged' | 'closed';

	let query = $state('');
	let repoFilter = $state('');
	let authorFilter = $state('');
	let stateFilter = $state<State>('open');

	const repos = $derived([...new Set(data.items.map((i) => i.repo))].sort());
	const authors = $derived([...new Set(data.items.map((i) => i.author))].sort());

	const counts = $derived.by(() => {
		const c: Record<State, number> = { all: data.items.length, open: 0, draft: 0, merged: 0, closed: 0 };
		for (const item of data.items) c[reviewState(item)] += 1;
		return c;
	});

	const filtered = $derived(
		data.items.filter((item) => {
			if (repoFilter && item.repo !== repoFilter) return false;
			if (authorFilter && item.author !== authorFilter) return false;
			if (stateFilter !== 'all' && reviewState(item) !== stateFilter) return false;
			if (query.trim()) {
				const q = query.toLowerCase();
				const hay = `${item.title} ${item.repo} ${item.author} ${item.number}`.toLowerCase();
				if (!hay.includes(q)) return false;
			}
			return true;
		})
	);

	// Sections keep the server's own priority ordering.
	const sections = $derived.by(() => {
		const bySection = new Map<string, { priority: number; items: ReviewItem[] }>();
		for (const item of filtered) {
			let entry = bySection.get(item.section);
			if (!entry) {
				entry = { priority: item.section_priority, items: [] };
				bySection.set(item.section, entry);
			}
			entry.items.push(item);
		}
		return [...bySection.entries()]
			.map(([title, v]) => ({ title, ...v }))
			.sort((a, b) => a.priority - b.priority || a.title.localeCompare(b.title));
	});

	let collapsed = $state<Record<string, boolean>>({});

	const STATES: Array<{ key: State; label: string; icon: string }> = [
		{ key: 'open', label: 'Open', icon: 'adjust' },
		{ key: 'draft', label: 'Draft', icon: 'edit_note' },
		{ key: 'merged', label: 'Merged', icon: 'merge' },
		{ key: 'closed', label: 'Closed', icon: 'cancel' },
		{ key: 'all', label: 'Everything', icon: 'reorder' }
	];

	function relative(iso: string): string {
		const then = new Date(iso).getTime();
		if (!Number.isFinite(then)) return '';
		const days = Math.floor((Date.now() - then) / 86_400_000);
		if (days <= 0) return 'today';
		if (days === 1) return 'yesterday';
		if (days < 30) return `${days}d ago`;
		if (days < 365) return `${Math.floor(days / 30)}mo ago`;
		return `${Math.floor(days / 365)}y ago`;
	}
</script>

<svelte:head><title>Reviews · crs-ai</title></svelte:head>

<div class="shell">
	<aside class="sidebar">
		<div class="project">
			<span class="material-symbols-outlined lg">inventory_2</span>
			<div>
				<div class="project-name">All repositories</div>
				<div class="faint small">{data.items.length} reviews tracked</div>
			</div>
		</div>

		<nav>
			{#each STATES as s (s.key)}
				<button
					class="nav-item"
					class:active={stateFilter === s.key}
					onclick={() => (stateFilter = s.key)}
				>
					<span class="material-symbols-outlined lg">{s.icon}</span>
					{s.label}
					<span class="count">{counts[s.key]}</span>
				</button>
			{/each}
		</nav>

		<div class="filters">
			<p class="section-label">Narrow</p>
			<select bind:value={repoFilter}>
				<option value="">All repos</option>
				{#each repos as repo (repo)}<option value={repo}>{repo}</option>{/each}
			</select>
			<select bind:value={authorFilter}>
				<option value="">All authors</option>
				{#each authors as author (author)}<option value={author}>{author}</option>{/each}
			</select>
			{#if repoFilter || authorFilter}
				<button
					class="ghost tiny"
					onclick={() => {
						repoFilter = '';
						authorFilter = '';
					}}>Clear</button
				>
			{/if}
		</div>

		<div class="foot">
			{#if data.rate}
				<div class="quota">
					<div class="flex-between small faint">
						<span>GitHub quota</span>
						<span>{data.rate.remaining}/{data.rate.limit}</span>
					</div>
					<div class="meter">
						<span style="width: {(data.rate.remaining / Math.max(1, data.rate.limit)) * 100}%"></span>
					</div>
					<p class="faint" style="font-size: 11px; margin: 5px 0 0">
						resets {data.rate.reset_at}
					</p>
				</div>
			{/if}
		</div>
	</aside>

	<main>
		<div class="head">
			<div class="search">
				<span class="material-symbols-outlined sm">search</span>
				<input type="search" placeholder="Filter by title, repo, author, number…" bind:value={query} />
			</div>
			<span class="small faint">
				{filtered.length} of {data.items.length}
			</span>
		</div>

		{#if data.ai.kind === 'none'}
			<p class="notice">{data.ai.detail}</p>
		{/if}

		<div class="scroll body">
			{#each sections as section (section.title)}
				<section>
					<button
						class="section-head"
						onclick={() => (collapsed = { ...collapsed, [section.title]: !collapsed[section.title] })}
					>
						<span class="material-symbols-outlined sm chev" class:closed={collapsed[section.title]}
							>expand_more</span
						>
						{section.title}
						<span class="count">{section.items.length}</span>
					</button>

					{#if !collapsed[section.title]}
						<ul>
							{#each section.items as item (item.owner + item.repo + item.number)}
								{@const st = reviewState(item)}
								<li>
									<a class="row" href="/pr/{item.owner}/{item.repo}/{item.number}">
										<span class="badge {st}">{st}</span>
										<span class="title">{item.title}</span>
										<span class="meta">
											<span class="mono repo">{item.repo}</span>
											<span class="faint">#{item.number}</span>
											<span class="faint">{item.author}</span>
											{#if item.review_ease}
												<span class="chip quiet">{item.review_ease}</span>
											{/if}
											{#each parseTags(item.tags).filter((t) => t !== item.repo) as tag (tag)}
												<span class="chip quiet">{tag}</span>
											{/each}
											<span class="faint">{relative(item.created_at)}</span>
										</span>
									</a>
								</li>
							{/each}
						</ul>
					{/if}
				</section>
			{:else}
				<p class="muted empty">No reviews match these filters.</p>
			{/each}
		</div>
	</main>
</div>

<style>
	main {
		flex: 1;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: var(--surface-container-lowest);
	}
	.head {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px var(--margin-page);
		border-bottom: 1px solid var(--outline-variant);
		background: var(--surface-container-low);
		flex: none;
	}
	.search {
		display: flex;
		align-items: center;
		gap: 8px;
		flex: 1;
		background: var(--surface-container);
		border: 1px solid var(--outline-variant);
		border-radius: var(--radius-lg);
		padding: 0 10px;
		color: var(--on-surface-faint);
	}
	.search input {
		border: none;
		background: none;
		flex: 1;
		padding: 6px 0;
	}
	.search input:focus {
		outline: none;
	}
	.search:focus-within {
		border-color: var(--primary);
	}
	.body {
		flex: 1;
		padding: var(--gutter) var(--margin-page) var(--margin-page);
	}
	.project {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 0 4px 14px;
		color: var(--primary);
	}
	.project-name {
		font-size: 13px;
		font-weight: 600;
		color: var(--on-surface);
		line-height: 1.2;
	}
	nav {
		display: flex;
		flex-direction: column;
		gap: 2px;
	}
	.count {
		margin-left: auto;
		font-size: 11px;
		color: var(--on-surface-faint);
		font-family: var(--mono);
	}
	.filters {
		display: flex;
		flex-direction: column;
		gap: 7px;
		margin-top: 22px;
		padding-top: 14px;
		border-top: 1px solid var(--outline-variant);
	}
	.filters select {
		font-size: 12.5px;
	}
	.foot {
		margin-top: auto;
		padding-top: 16px;
	}
	.quota {
		border-top: 1px solid var(--outline-variant);
		padding-top: 10px;
	}
	.flex-between {
		display: flex;
		justify-content: space-between;
		margin-bottom: 5px;
	}
	.notice {
		background: var(--surface-container-high);
		border-left: 3px solid var(--warning);
		color: var(--on-surface-variant);
		padding: 8px 12px;
		font-size: 13px;
		margin: var(--gutter) var(--margin-page) 0;
		border-radius: var(--radius-lg);
	}
	section {
		margin-bottom: 20px;
	}
	.section-head {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		background: none;
		padding: 4px 2px;
		border-radius: 0;
		border-bottom: 1px solid var(--outline-variant);
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--on-surface-faint);
	}
	.section-head:hover {
		background: none;
		color: var(--on-surface);
	}
	.chev {
		transition: transform 0.12s;
	}
	.chev.closed {
		transform: rotate(-90deg);
	}
	ul {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.row {
		display: grid;
		grid-template-columns: 76px 1fr;
		gap: 3px 12px;
		padding: 9px 8px;
		border-bottom: 1px solid var(--outline-variant);
		color: var(--on-surface);
	}
	.row:hover {
		background: var(--surface-container-low);
		text-decoration: none;
	}
	.row .badge {
		grid-row: span 2;
		align-self: start;
		justify-self: start;
	}
	.title {
		font-weight: 500;
		font-size: 13.5px;
	}
	.meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		font-size: 12px;
		color: var(--on-surface-variant);
	}
	.repo {
		font-size: 11.5px;
		color: var(--secondary);
	}
	.empty {
		padding: 20px 2px;
	}
</style>
