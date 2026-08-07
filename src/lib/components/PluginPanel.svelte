<script lang="ts">
	// Server-side plugin output (the crs config runs Gemini-backed summarisers and
	// checks). Complementary to the AI briefing, not a replacement for it — and
	// secondary to it, so this lives collapsed in the sidebar rather than taking a
	// column of the review page. A failing plugin still shows a dot while closed:
	// hidden by default should not mean silently swallowed.
	import Markdown from './Markdown.svelte';
	import type { PluginResult } from '$lib/types';

	let {
		output,
		loading,
		error,
		onRerun
	}: {
		output: Record<string, PluginResult>;
		loading: boolean;
		error: string | null;
		onRerun: () => void;
	} = $props();

	const entries = $derived(Object.entries(output).sort(([a], [b]) => a.localeCompare(b)));
	const failed = $derived(entries.filter(([, p]) => p.status === 'error').length);

	let open = $state(false);
	let expanded = $state<Record<string, boolean>>({});

	/**
	 * Newer servers return a typed body; older ones only have `result`. Fall back
	 * to the raw string only when the body type is missing or unrecognised — an
	 * empty body with a known type is a legitimate "nothing to report".
	 */
	function bodyFor(p: PluginResult): { kind: 'markdown' | 'html' | 'raw'; text: string } {
		const type = p.body?.body_type;
		if (type === 'markdown') return { kind: 'markdown', text: p.body?.body_content ?? '' };
		if (type === 'html') return { kind: 'html', text: p.body?.body_content ?? '' };
		return { kind: 'raw', text: p.result ?? '' };
	}
</script>

<section class="plugins">
	<button class="head" onclick={() => (open = !open)} aria-expanded={open}>
		<span class="material-symbols-outlined sm chev">{open ? 'expand_more' : 'chevron_right'}</span>
		<span class="label">Server plugins</span>
		{#if error || failed}
			<span class="dot bad" title={error ?? `${failed} plugin${failed === 1 ? '' : 's'} failed`}
			></span>
		{/if}
		<span class="count mono">{loading && entries.length === 0 ? '…' : entries.length}</span>
	</button>

	{#if open}
		<div class="body">
			<div class="tools">
				{#if loading}<span class="faint">refreshing…</span>{/if}
				<button class="tiny" onclick={onRerun} disabled={loading}>
					<span class="material-symbols-outlined sm">refresh</span> Rerun
				</button>
			</div>

			{#if error}
				<p class="err">{error}</p>
			{:else if entries.length === 0}
				<p class="faint">{loading ? 'Waiting for plugin output…' : 'No plugin output yet.'}</p>
			{:else}
				{#each entries as [name, plugin] (name)}
					{@const content = bodyFor(plugin)}
					<article>
						<button
							class="row"
							onclick={() => (expanded = { ...expanded, [name]: !expanded[name] })}
							aria-expanded={!!expanded[name]}
						>
							<span class="material-symbols-outlined sm">
								{expanded[name] ? 'expand_more' : 'chevron_right'}
							</span>
							<strong>{name}</strong>
							<span class="status {plugin.status}">{plugin.status}</span>
						</button>
						{#if expanded[name]}
							<div class="detail">
								{#if content.kind === 'markdown'}
									<Markdown source={content.text} />
								{:else if content.kind === 'html'}
									<!-- Rendered as text: plugin HTML is not sanitised upstream. -->
									<pre class="mono">{content.text}</pre>
								{:else if content.text.trim()}
									<pre class="mono">{content.text}</pre>
								{:else}
									<p class="faint">No output.</p>
								{/if}
								{#if plugin.annotations?.length}
									<ul class="annotations">
										{#each plugin.annotations as a (a.filename + a.line + a.content)}
											<li>
												<span class="sev {a.severity}">{a.severity}</span>
												<span class="mono loc">{a.filename}:{a.line}</span>
												{a.content}
											</li>
										{/each}
									</ul>
								{/if}
							</div>
						{/if}
					</article>
				{/each}
			{/if}
		</div>
	{/if}
</section>

<style>
	.plugins {
		border-top: 1px solid var(--outline-variant);
		padding-top: 14px;
		margin-top: 20px;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		background: none;
		padding: 2px 4px;
		border-radius: var(--radius-lg);
		color: var(--on-surface-faint);
	}
	.head:hover {
		color: var(--on-surface);
		background: var(--surface-variant);
	}
	.label {
		font-size: 11px;
		font-weight: 600;
		letter-spacing: 0.08em;
		text-transform: uppercase;
	}
	.chev {
		margin-left: -4px;
	}
	.count {
		margin-left: auto;
		font-size: 11px;
	}
	.dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		flex: none;
	}
	.dot.bad {
		background: var(--error);
	}
	.body {
		margin-top: 8px;
		font-size: 12px;
		color: var(--on-surface-variant);
	}
	.tools {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 6px;
		font-size: 11px;
	}
	.tools button {
		margin-left: auto;
	}
	.err {
		color: var(--error);
	}
	.body > p {
		margin: 0 0 6px;
		font-size: 11.5px;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 6px;
		width: 100%;
		background: none;
		padding: 5px 4px;
		border-radius: var(--radius-lg);
		font-size: 12px;
		color: var(--on-surface-variant);
		text-align: left;
	}
	.row:hover {
		background: var(--surface-variant);
		color: var(--on-surface);
	}
	.row strong {
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.status {
		margin-left: auto;
		font-size: 9.5px;
		text-transform: uppercase;
		font-weight: 600;
		letter-spacing: 0.04em;
		color: var(--on-surface-faint);
		font-family: var(--mono);
		flex: none;
	}
	.status.success {
		color: var(--success);
	}
	.status.error {
		color: var(--error);
	}
	.status.pending {
		color: var(--warning);
	}
	.detail {
		padding: 4px 4px 10px 14px;
		font-size: 12px;
		/* Plugin output is arbitrary text — a stack trace or a URL must not push
		   the sidebar wider than its 260px, and a long one must not push the
		   changed-file list off the bottom of it. */
		overflow-wrap: anywhere;
		max-height: 260px;
		overflow-y: auto;
	}
	pre {
		background: var(--surface-dim);
		border: 1px solid var(--outline-variant);
		padding: 7px 8px;
		border-radius: var(--radius-lg);
		overflow-x: auto;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		font-size: 11px;
		margin: 6px 0 0;
	}
	.annotations {
		list-style: none;
		margin: 8px 0 0;
		padding: 0;
		font-size: 11.5px;
	}
	.annotations li {
		padding: 4px 0;
		border-top: 1px solid var(--outline-variant);
	}
	.sev {
		font-size: 9.5px;
		text-transform: uppercase;
		font-weight: 600;
		margin-right: 6px;
		color: var(--on-surface-faint);
		font-family: var(--mono);
	}
	.sev.error {
		color: var(--error);
	}
	.sev.warning {
		color: var(--warning);
	}
	.loc {
		font-size: 10.5px;
	}
</style>
