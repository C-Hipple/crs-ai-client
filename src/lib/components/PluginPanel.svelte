<script lang="ts">
	// Server-side plugin output (the crs config runs Gemini-backed summarisers and
	// checks). Complementary to the AI briefing, not a replacement for it.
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
	let open = $state<Record<string, boolean>>({});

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

<header class="head">
	<h3>
		<span class="material-symbols-outlined">extension</span>
		Server plugins
	</h3>
	{#if loading}<span class="faint small">refreshing…</span>{/if}
	<button class="tiny" onclick={onRerun} disabled={loading}>
		<span class="material-symbols-outlined sm">refresh</span> Rerun
	</button>
</header>

<div class="panel body">
	{#if error}
		<p class="err small pad">{error}</p>
	{:else if entries.length === 0}
		<p class="faint small pad">
			{loading ? 'Waiting for plugin output…' : 'No plugin output for this PR yet.'}
		</p>
	{:else}
		{#each entries as [name, plugin] (name)}
			{@const content = bodyFor(plugin)}
			<article>
				<button class="row" onclick={() => (open = { ...open, [name]: !open[name] })}>
					<span class="material-symbols-outlined sm">
						{open[name] ? 'expand_more' : 'chevron_right'}
					</span>
					<strong>{name}</strong>
					<span class="status {plugin.status}">{plugin.status}</span>
				</button>
				{#if open[name]}
					<div class="detail">
						{#if content.kind === 'markdown'}
							<Markdown source={content.text} />
						{:else if content.kind === 'html'}
							<!-- Rendered as text: plugin HTML is not sanitised upstream. -->
							<pre class="mono">{content.text}</pre>
						{:else if content.text.trim()}
							<pre class="mono">{content.text}</pre>
						{:else}
							<p class="faint small">No output.</p>
						{/if}
						{#if plugin.annotations?.length}
							<ul class="annotations">
								{#each plugin.annotations as a (a.filename + a.line + a.content)}
									<li>
										<span class="sev {a.severity}">{a.severity}</span>
										<span class="mono small">{a.filename}:{a.line}</span>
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

<style>
	.head {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-bottom: 10px;
	}
	h3 {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 14px;
		font-weight: 600;
		margin: 0;
	}
	h3 .material-symbols-outlined {
		color: var(--primary);
	}
	.head button {
		margin-left: auto;
	}
	.small {
		font-size: 12px;
	}
	.err {
		color: var(--error);
	}
	.body {
		overflow: hidden;
	}
	.pad {
		padding: 12px 14px;
		margin: 0;
	}
	.row {
		display: flex;
		align-items: center;
		gap: 8px;
		width: 100%;
		background: none;
		border-radius: 0;
		padding: 8px 14px;
		font-size: 13px;
		color: var(--on-surface-variant);
	}
	.row:hover {
		background: var(--surface-container);
	}
	article + article .row {
		border-top: 1px solid var(--outline-variant);
	}
	.status {
		margin-left: auto;
		font-size: 10px;
		text-transform: uppercase;
		font-weight: 600;
		letter-spacing: 0.04em;
		border-radius: var(--radius);
		padding: 1px 6px;
		background: var(--surface-container);
		color: var(--on-surface-faint);
		font-family: var(--mono);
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
		padding: 4px 14px 14px;
		font-size: 13px;
		color: var(--on-surface-variant);
		border-top: 1px solid var(--outline-variant);
	}
	pre {
		background: var(--surface-dim);
		border: 1px solid var(--outline-variant);
		padding: 10px 12px;
		border-radius: var(--radius-lg);
		overflow-x: auto;
		white-space: pre-wrap;
		font-size: 12px;
		margin: 10px 0 0;
	}
	.annotations {
		list-style: none;
		margin: 10px 0 0;
		padding: 0;
		font-size: 12.5px;
	}
	.annotations li {
		padding: 4px 0;
		border-top: 1px solid var(--outline-variant);
	}
	.sev {
		font-size: 10px;
		text-transform: uppercase;
		font-weight: 600;
		margin-right: 7px;
		color: var(--on-surface-faint);
		font-family: var(--mono);
	}
	.sev.error {
		color: var(--error);
	}
	.sev.warning {
		color: var(--warning);
	}
</style>
