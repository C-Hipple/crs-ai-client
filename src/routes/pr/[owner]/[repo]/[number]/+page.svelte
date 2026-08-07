<script lang="ts">
	import { onDestroy } from 'svelte';
	import { fileAnchor, lineAnchor } from '$lib/anchors';
	import { parseDiff } from '$lib/diff';
	import CodeHotspots from '$lib/components/CodeHotspots.svelte';
	import CodePeek from '$lib/components/CodePeek.svelte';
	import DiffView from '$lib/components/DiffView.svelte';
	import FindingsRail from '$lib/components/FindingsRail.svelte';
	import LogicDiagram from '$lib/components/LogicDiagram.svelte';
	import Markdown from '$lib/components/Markdown.svelte';
	import PluginPanel from '$lib/components/PluginPanel.svelte';
	import type { DiagramNode, SummaryState } from '$lib/summary';
	import type { CommentJSON, PRPayload, PluginResult } from '$lib/types';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const refKey = $derived(`${data.ref.owner}/${data.ref.repo}#${data.ref.number}`);

	// Mutations return a fresh PR payload. Hold it beside the loaded one and key
	// it to the route, so navigating to another PR drops the override rather than
	// briefly showing the previous PR's state.
	let override = $state<{ key: string; pr: PRPayload } | null>(null);
	const pr = $derived(override?.key === refKey ? override.pr : data.pr);
	const setPr = (next: PRPayload) => (override = { key: refKey, pr: next });

	const meta = $derived(pr.metadata);
	const files = $derived(parseDiff(pr.diff ?? ''));
	const allComments = $derived<CommentJSON[]>([
		...(pr.comments ?? []),
		...(pr.outdated_comments ?? [])
	]);
	const localCount = $derived((pr.comments ?? []).filter((c) => c.author === 'local').length);

	// --- AI briefing ------------------------------------------------------------
	let summary = $state<SummaryState | null>(null);
	let elapsed = $state(0);
	let poll: ReturnType<typeof setTimeout> | null = null;
	let ticker: ReturnType<typeof setInterval> | null = null;

	const verdicts = $derived.by(() => {
		if (summary?.status !== 'ready') return {} as Record<string, string>;
		return Object.fromEntries(summary.record.summary.files.map((f) => [f.path, f.verdict]));
	});
	const diagram = $derived(summary?.status === 'ready' ? summary.record.summary.diagram : null);
	const hotspots = $derived(summary?.status === 'ready' ? summary.record.summary.hotspots : null);

	// Which step the code peek under the diagram is showing. Until a step is
	// hovered it rests on the first one that carries a location, so the panel
	// opens with code in it rather than an empty prompt.
	let peekNode = $state<DiagramNode | null>(null);
	const peekTarget = $derived(
		peekNode ?? diagram?.nodes?.find((n) => n.file && n.line > 0) ?? null
	);

	async function fetchSummary(force = false) {
		try {
			const res = await fetch('/api/summary', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...data.ref, force })
			});
			summary = (await res.json()) as SummaryState;
		} catch (err) {
			summary = { status: 'error', message: err instanceof Error ? err.message : String(err) };
		}

		if (summary?.status === 'pending') poll = setTimeout(() => fetchSummary(false), 2500);
		else stopTimers();
	}

	function stopTimers() {
		if (poll) clearTimeout(poll);
		if (ticker) clearInterval(ticker);
		poll = null;
		ticker = null;
	}

	function regenerate() {
		stopTimers();
		summary = { status: 'pending' };
		peekNode = null;
		elapsed = 0;
		ticker = setInterval(() => (elapsed += 1), 1000);
		fetchSummary(true);
	}

	$effect(() => {
		// Reading refKey registers the dependency: this re-runs on navigation.
		void refKey;
		stopTimers();
		summary = null;
		peekNode = null;
		elapsed = 0;
		feedback = pr.feedback ?? '';
		ticker = setInterval(() => (elapsed += 1), 1000);
		fetchSummary(false);
		loadPlugins(false);
		return stopTimers;
	});

	onDestroy(stopTimers);

	// --- plugins ----------------------------------------------------------------
	let plugins = $state<Record<string, PluginResult>>({});
	let pluginsLoading = $state(true);
	let pluginsError = $state<string | null>(null);

	async function loadPlugins(rerun: boolean) {
		pluginsLoading = true;
		pluginsError = null;
		try {
			const res = await fetch('/api/plugins', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...data.ref, ...(rerun ? { rerun: [] } : {}) })
			});
			const payload = await res.json();
			if (payload.ok) plugins = payload.output ?? {};
			else pluginsError = payload.message ?? 'Failed to load plugin output';
		} catch (err) {
			pluginsError = err instanceof Error ? err.message : String(err);
		} finally {
			pluginsLoading = false;
		}
	}

	// --- mutations --------------------------------------------------------------
	let busy = $state(false);
	let banner = $state<string | null>(null);

	async function mutate(url: string, body: Record<string, unknown>) {
		busy = true;
		try {
			const res = await fetch(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...data.ref, ...body })
			});
			const payload = await res.json();
			if (!payload.ok) throw new Error(payload.message ?? 'Request failed');
			if (payload.pr) setPr(payload.pr as PRPayload);
			return payload;
		} finally {
			busy = false;
		}
	}

	const addComment = (file: string, position: number, body: string, replyToId?: number) =>
		mutate('/api/comment', { action: 'add', filename: file, position, body, replyToId }).then(
			() => undefined
		);
	const editComment = (id: number, body: string) =>
		mutate('/api/comment', { action: 'edit', id, body }).then(() => undefined);
	const deleteComment = (id: number) =>
		mutate('/api/comment', { action: 'delete', id }).then(() => undefined);

	// --- review draft -----------------------------------------------------------
	// Seeded by the navigation effect above so switching PRs loads the right draft.
	let feedback = $state('');
	let feedbackSaved = $state(false);

	async function saveFeedback() {
		await mutate('/api/feedback', { body: feedback });
		feedbackSaved = true;
		setTimeout(() => (feedbackSaved = false), 2000);
	}

	async function sync() {
		busy = true;
		banner = null;
		try {
			const res = await fetch('/api/sync', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(data.ref)
			});
			const payload = await res.json();
			if (!payload.ok) throw new Error(payload.message ?? 'Sync failed');
			setPr(payload.pr as PRPayload);
			banner = payload.updated ? 'Updated from GitHub.' : 'Already up to date.';
			// A new head SHA means the cached briefing no longer describes this diff.
			if (payload.updated) regenerate();
		} catch (err) {
			banner = err instanceof Error ? err.message : String(err);
		} finally {
			busy = false;
			setTimeout(() => (banner = null), 4000);
		}
	}

	// --- navigation -------------------------------------------------------------
	function jump(file: string, line: number) {
		const id = line > 0 ? lineAnchor(file, line) : fileAnchor(file);
		const el = document.getElementById(id) ?? document.getElementById(fileAnchor(file));
		if (!el) return;
		el.scrollIntoView({ behavior: 'smooth', block: 'center' });
		history.replaceState(null, '', `#${el.id}`);
		el.classList.add('flash');
		setTimeout(() => el.classList.remove('flash'), 1400);
	}

	function scrollTo(id: string) {
		document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	async function copyMermaid() {
		if (!diagram) return;
		try {
			await navigator.clipboard.writeText(diagram.mermaid);
			banner = 'Diagram source copied.';
			setTimeout(() => (banner = null), 2000);
		} catch {
			banner = 'Could not copy to the clipboard.';
			setTimeout(() => (banner = null), 2500);
		}
	}

	const ciTone = $derived(
		meta.ci_status?.startsWith('success')
			? 'ok'
			: meta.ci_status?.includes('fail')
				? 'bad'
				: 'quiet'
	);
	const prState = $derived(meta.draft ? 'draft' : meta.state);
</script>

<svelte:head><title>{meta.title} · #{meta.number}</title></svelte:head>

<div class="shell">
	<aside class="sidebar">
		<div class="project">
			<span class="material-symbols-outlined lg">account_tree</span>
			<div>
				<div class="project-name">{data.ref.repo}</div>
				<div class="faint small mono">{meta.head_ref} → {meta.base_ref}</div>
			</div>
		</div>

		<button class="primary new-analysis" onclick={regenerate} disabled={busy}>
			<span class="material-symbols-outlined sm">auto_awesome</span>
			Regenerate briefing
		</button>

		<nav>
			<button class="nav-item" onclick={() => scrollTo('logic-flow')}>
				<span class="material-symbols-outlined lg">account_tree</span> Logic flow
			</button>
			<button class="nav-item" onclick={() => scrollTo('hotspots')}>
				<span class="material-symbols-outlined lg">local_fire_department</span> Hotspots
				{#if hotspots?.length}<span class="count">{hotspots.length}</span>{/if}
			</button>
			<button class="nav-item" onclick={() => scrollTo('files')}>
				<span class="material-symbols-outlined lg">folder_open</span> Files
				<span class="count">{files.length}</span>
			</button>
		</nav>

		<PluginPanel
			output={plugins}
			loading={pluginsLoading}
			error={pluginsError}
			onRerun={() => loadPlugins(true)}
		/>

		<div class="files">
			<p class="section-label">Changed files</p>
			<ul>
				{#each files as file (file.path)}
					<li>
						<button class="file-link" onclick={() => jump(file.path, 0)} title={file.path}>
							<span class="dot {verdicts[file.path] ?? ''}"></span>
							<span class="name mono">{file.path.split('/').pop()}</span>
							<span class="counts mono">
								<span class="plus">+{file.additions}</span><span class="minus">−{file.deletions}</span
								>
							</span>
						</button>
					</li>
				{/each}
			</ul>
		</div>

		<div class="foot">
			<a class="nav-item" href={meta.url} target="_blank" rel="noreferrer">
				<span class="material-symbols-outlined lg">open_in_new</span> Open on GitHub
			</a>
		</div>
	</aside>

	<main>
		<div class="pr-bar">
			<div>
				<h1>
					{meta.title}
					<span class="num">#{meta.number}</span>
				</h1>
				<div class="sub">
					<span class="badge {prState}">
						<span class="material-symbols-outlined sm">adjust</span>{prState}
					</span>
					<span class="faint small">
						{data.ref.owner}/{data.ref.repo} · by {meta.author}
					</span>
					{#if meta.ci_status}
						<span class="chip {ciTone}">
							<span class="material-symbols-outlined sm">fact_check</span>{meta.ci_status}
						</span>
					{/if}
					{#each meta.labels ?? [] as label (label)}
						<span class="chip quiet">{label}</span>
					{/each}
					{#if meta.approved_by?.length}
						<span class="chip ok">approved: {meta.approved_by.join(', ')}</span>
					{/if}
					{#if meta.changes_requested_by?.length}
						<span class="chip bad">changes requested: {meta.changes_requested_by.join(', ')}</span>
					{/if}
				</div>
			</div>
			<div class="bar-actions">
				{#if summary?.status === 'ready'}
					<span class="chip {summary.record.summary.risk.level === 'low' ? 'ok' : summary.record.summary.risk.level === 'high' ? 'bad' : 'warn'}">
						<span class="material-symbols-outlined sm">auto_awesome</span>
						AI review: {summary.record.summary.risk.level} risk
					</span>
				{/if}
				<button onclick={sync} disabled={busy}>
					<span class="material-symbols-outlined sm">sync</span> Sync
				</button>
			</div>
		</div>

		{#if banner}<p class="banner">{banner}</p>{/if}

		<div class="scroll content">
			{#if meta.body?.trim()}
				<details class="desc">
					<summary><span class="material-symbols-outlined sm">notes</span> Author's description</summary>
					<div class="desc-body"><Markdown source={meta.body} /></div>
				</details>
			{/if}

			<section id="logic-flow" class="block">
				<header>
					<h3>
						<span class="material-symbols-outlined">account_tree</span>
						{diagram ? 'Logic flow of the change' : 'Logic flow'}
					</h3>
					{#if diagram}
						<button class="tiny" onclick={copyMermaid}>
							<span class="material-symbols-outlined sm">content_copy</span> Copy source
						</button>
					{/if}
				</header>
				{#if diagram?.mermaid?.trim()}
					<LogicDiagram
						mermaidSource={diagram.mermaid}
						nodes={diagram.nodes ?? []}
						onJump={jump}
						onPeek={(node) => (peekNode = node)}
					/>
					<CodePeek {files} target={peekTarget} onJump={jump} />
				{:else}
					<div class="placeholder">
						<span class="material-symbols-outlined">pending</span>
						<p class="small faint">
							{summary?.status === 'unavailable' || summary?.status === 'error'
								? 'No diagram — the AI briefing is unavailable.'
								: 'The logic diagram appears once the briefing finishes.'}
						</p>
					</div>
				{/if}
			</section>

			<section id="hotspots" class="block">
				<header>
					<h3>
						<span class="material-symbols-outlined">local_fire_department</span>
						Code hotspots
					</h3>
					{#if hotspots?.length}
						<span class="chip quiet">{hotspots.length} to read closely</span>
					{/if}
				</header>
				{#if hotspots}
					<CodeHotspots {hotspots} {files} onJump={jump} />
				{:else}
					<div class="placeholder">
						<span class="material-symbols-outlined">pending</span>
						<p class="small faint">
							{summary?.status === 'unavailable' || summary?.status === 'error'
								? 'No hotspots — the AI briefing is unavailable.'
								: 'Hotspots appear once the briefing finishes.'}
						</p>
					</div>
				{/if}
			</section>

			<section id="files" class="block">
				<DiffView
					{files}
					comments={allComments}
					{verdicts}
					{busy}
					onAdd={addComment}
					onEdit={editComment}
					onDelete={deleteComment}
				/>
			</section>
		</div>
	</main>

	<aside class="rail">
		<FindingsRail state={summary} {elapsed} onJump={jump} onRegenerate={regenerate} />

		<div class="draft">
			<h3><span class="material-symbols-outlined sm">edit_note</span> Review draft</h3>
			<textarea rows="5" bind:value={feedback} placeholder="Top-level review notes…"></textarea>
			<div class="draft-actions">
				<button class="tiny" onclick={saveFeedback} disabled={busy}>Save draft</button>
				{#if feedbackSaved}<span class="ok small">Saved</span>{/if}
			</div>
			<p class="faint" style="font-size: 11px; margin: 8px 0 0">
				{localCount} pending inline comment{localCount === 1 ? '' : 's'}. Drafts stay on your machine
				— this client has no submit path to GitHub.
			</p>
		</div>
	</aside>
</div>

<style>
	main {
		flex: 1;
		display: flex;
		flex-direction: column;
		overflow: hidden;
		background: var(--surface-container-lowest);
		min-width: 0;
	}
	.pr-bar {
		display: flex;
		align-items: flex-start;
		gap: 16px;
		padding: 12px var(--margin-page);
		background: var(--surface-container-low);
		border-bottom: 1px solid var(--outline-variant);
		flex: none;
	}
	h1 {
		font-size: 17px;
		font-weight: 600;
		margin: 0 0 5px;
		line-height: 1.25;
	}
	.num {
		color: var(--on-surface-faint);
		font-weight: 400;
	}
	.sub {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.bar-actions {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 8px;
		flex: none;
	}
	.banner {
		background: var(--surface-container-high);
		border-left: 3px solid var(--primary);
		color: var(--on-surface-variant);
		padding: 7px 14px;
		font-size: 13px;
		margin: 0;
		flex: none;
	}
	.content {
		flex: 1;
		padding: var(--gutter) var(--margin-page) var(--margin-page);
	}
	.block {
		margin-bottom: 22px;
	}
	.block header {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 10px;
	}
	.block h3 {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 14px;
		font-weight: 600;
		margin: 0;
	}
	.block h3 .material-symbols-outlined {
		color: var(--primary);
	}
	.block header button {
		margin-left: auto;
	}
	.placeholder {
		display: flex;
		align-items: center;
		gap: 10px;
		background: var(--surface-dim);
		border: 1px dashed var(--outline-variant);
		border-radius: var(--radius-xl);
		padding: 18px;
		color: var(--on-surface-faint);
	}
	.placeholder p {
		margin: 0;
	}
	.desc {
		background: var(--surface-container-low);
		border: 1px solid var(--outline-variant);
		border-radius: var(--radius-xl);
		padding: 9px 14px;
		margin-bottom: 20px;
	}
	.desc summary {
		cursor: pointer;
		font-size: 12px;
		font-weight: 600;
		letter-spacing: 0.06em;
		text-transform: uppercase;
		color: var(--on-surface-faint);
		display: flex;
		align-items: center;
		gap: 7px;
	}
	.desc-body {
		margin-top: 12px;
		font-size: 13px;
		color: var(--on-surface-variant);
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
		word-break: break-all;
	}
	.new-analysis {
		width: 100%;
		justify-content: center;
		padding: 7px;
		margin-bottom: 18px;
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
	.files {
		margin-top: 20px;
		padding-top: 14px;
		border-top: 1px solid var(--outline-variant);
	}
	.files ul {
		list-style: none;
		margin: 8px 0 0;
		padding: 0;
	}
	.file-link {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		background: none;
		padding: 4px 6px;
		border-radius: var(--radius-lg);
		font-size: 12px;
		color: var(--on-surface-variant);
	}
	.file-link:hover {
		background: var(--surface-variant);
		color: var(--on-surface);
	}
	.dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--outline);
		flex: none;
	}
	.dot.needs-attention {
		background: var(--error);
	}
	.dot.skim {
		background: var(--primary);
	}
	.dot.skip {
		background: var(--outline-variant);
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 11.5px;
	}
	.counts {
		margin-left: auto;
		font-size: 10.5px;
		display: flex;
		gap: 4px;
		flex: none;
	}
	.plus {
		color: var(--success);
	}
	.minus {
		color: var(--error);
	}
	.foot {
		margin-top: auto;
		padding-top: 16px;
	}
	.draft h3 {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12.5px;
		font-weight: 600;
		margin: 0 0 8px;
	}
	.draft-actions {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 7px;
	}
	:global(.flash) {
		animation: flash 1.4s ease-out;
	}
	@keyframes flash {
		0%,
		40% {
			background-color: rgb(254 128 25 / 0.22);
		}
		100% {
			background-color: transparent;
		}
	}
</style>
