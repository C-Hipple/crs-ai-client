<script lang="ts">
	// The design's right rail: Critical Findings, AI Summary, Review Status.
	import type { SummaryState } from '$lib/summary';

	let {
		state,
		elapsed,
		onJump,
		onRegenerate
	}: {
		state: SummaryState | null;
		elapsed: number;
		onJump: (file: string, line: number) => void;
		onRegenerate: () => void;
	} = $props();

	const severityRank = { blocker: 0, concern: 1, note: 2 } as const;

	const points = $derived(
		state?.status === 'ready'
			? [...state.record.summary.key_points].sort(
					(a, b) => severityRank[a.severity] - severityRank[b.severity]
				)
			: []
	);

	const tally = $derived.by(() => {
		const t = { blocker: 0, concern: 0, note: 0 };
		for (const p of points) t[p.severity] += 1;
		return t;
	});

	// The design shows a "% healthy" bar. The model reports a risk level, not a
	// score, so the meter reflects that level rather than inventing a number.
	const RISK_FILL = { low: 25, medium: 60, high: 90 } as const;
</script>

<!-- Rendered as a fragment; the page owns the `.rail` container so it can add
     the review draft below these blocks. -->
{#if true}
	{#if !state || state.status === 'pending'}
		<div>
			<h3><span class="material-symbols-outlined sm">auto_awesome</span> AI Review</h3>
			<div class="working">
				<span class="spinner" aria-hidden="true"></span>
				<span class="small muted">
					Reading the diff…{#if elapsed > 0}<span class="faint"> {elapsed}s</span>{/if}
				</span>
			</div>
			<p class="small faint">
				Runs once per revision and is cached, so revisiting this PR is instant.
			</p>
		</div>
	{:else if state.status === 'unavailable'}
		<div>
			<h3><span class="material-symbols-outlined sm">auto_awesome</span> AI Review</h3>
			<p class="notice small">{state.message}</p>
		</div>
	{:else if state.status === 'error'}
		<div>
			<h3><span class="material-symbols-outlined sm">auto_awesome</span> AI Review</h3>
			<p class="notice bad small">{state.message}</p>
			<button class="tiny" onclick={onRegenerate}>Try again</button>
		</div>
	{:else}
		{@const s = state.record.summary}

		{#if points.length}
			<div>
				<h3 class="danger">
					<span class="material-symbols-outlined sm">warning</span> Critical Findings
				</h3>
				<div class="cards">
					{#each points as point (point.title + point.file + point.line)}
						<article class="finding {point.severity}">
							<span class="bar"></span>
							<div class="top">
								<span class="sev mono">{point.severity}</span>
								{#if point.line}
									<span class="faint small">Line {point.line}</span>
								{/if}
							</div>
							<p class="headline">{point.title}</p>
							<p class="detail">{point.detail}</p>
							{#if point.file}
								<button class="tiny mono" onclick={() => onJump(point.file, point.line)}>
									<span class="material-symbols-outlined sm">my_location</span>
									{point.file}
								</button>
							{/if}
						</article>
					{/each}
				</div>
			</div>
		{/if}

		<div>
			<h3 class="accent">
				<span class="material-symbols-outlined sm">summarize</span> AI Summary
			</h3>
			<p class="summary">{s.tldr}</p>
			<p class="reason small faint">{s.risk.reason}</p>
			{#if state.record.truncated}
				<p class="notice small">Diff was too large to analyse in full.</p>
			{/if}
		</div>

		{#if s.questions?.length}
			<div>
				<h3><span class="material-symbols-outlined sm">checklist</span> Worth checking</h3>
				<ul class="questions">
					{#each s.questions as q (q)}<li>{q}</li>{/each}
				</ul>
			</div>
		{/if}

		<div class="status">
			<div class="status-row">
				<span class="small faint">Review status</span>
				<span class="badge {s.risk.level}">{s.risk.level} risk</span>
			</div>
			<div class="meter {s.risk.level}">
				<span style="width: {RISK_FILL[s.risk.level]}%"></span>
			</div>
			<p class="small faint tally">
				{tally.blocker} blocker{tally.blocker === 1 ? '' : 's'} ·
				{tally.concern} concern{tally.concern === 1 ? '' : 's'} ·
				~{s.review_minutes} min
			</p>
			<p class="small faint gen">
				{state.record.provider} · {new Date(state.record.generatedAt).toLocaleString()}
			</p>
			<button class="tiny" onclick={onRegenerate}>
				<span class="material-symbols-outlined sm">refresh</span> Regenerate
			</button>
		</div>
	{/if}
{/if}

<style>
	h3 {
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12.5px;
		font-weight: 600;
		margin: 0 0 10px;
		color: var(--on-surface);
	}
	h3.danger .material-symbols-outlined {
		color: var(--error);
	}
	h3.accent {
		color: var(--primary);
	}
	.working {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 8px;
	}
	.spinner {
		width: 12px;
		height: 12px;
		border: 2px solid var(--outline-variant);
		border-top-color: var(--primary);
		border-radius: 50%;
		animation: spin 0.8s linear infinite;
		flex: none;
	}
	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
	.notice {
		background: var(--surface-container-high);
		border-left: 3px solid var(--warning);
		color: var(--on-surface-variant);
		padding: 7px 10px;
		border-radius: var(--radius-lg);
		margin: 0 0 8px;
	}
	.notice.bad {
		border-left-color: var(--error);
	}
	.cards {
		display: flex;
		flex-direction: column;
		gap: 10px;
	}
	.finding {
		position: relative;
		background: var(--surface-container-high);
		border: 1px solid var(--outline-variant);
		border-radius: var(--radius-lg);
		padding: 9px 11px 9px 14px;
		overflow: hidden;
	}
	.finding .bar {
		position: absolute;
		left: 0;
		top: 0;
		bottom: 0;
		width: 3px;
		background: var(--on-surface-faint);
	}
	.finding.blocker {
		border-color: var(--error);
	}
	.finding.blocker .bar {
		background: var(--error);
	}
	.finding.concern {
		border-color: var(--primary);
	}
	.finding.concern .bar {
		background: var(--primary);
	}
	.top {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		margin-bottom: 3px;
	}
	.sev {
		font-size: 10.5px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--on-surface-faint);
	}
	.finding.blocker .sev {
		color: var(--error);
	}
	.finding.concern .sev {
		color: var(--primary);
	}
	.headline {
		margin: 0 0 5px;
		font-size: 13px;
		font-weight: 500;
	}
	.detail {
		margin: 0 0 8px;
		font-size: 12px;
		line-height: 1.45;
		color: var(--on-surface-variant);
	}
	.summary {
		margin: 0 0 8px;
		font-size: 13px;
		line-height: 1.5;
		color: var(--on-surface-variant);
	}
	.reason {
		margin: 0;
		line-height: 1.45;
	}
	.questions {
		list-style: none;
		margin: 0;
		padding: 0;
		font-size: 12.5px;
		color: var(--on-surface-variant);
	}
	.questions li {
		position: relative;
		padding-left: 18px;
		margin-bottom: 7px;
		line-height: 1.45;
	}
	.questions li::before {
		content: 'check_box_outline_blank';
		font-family: 'Material Symbols Outlined';
		font-size: 14px;
		position: absolute;
		left: 0;
		top: 1px;
		color: var(--on-surface-faint);
	}
	.status {
		padding-top: 14px;
		border-top: 1px solid var(--outline-variant);
	}
	.status-row {
		display: flex;
		justify-content: space-between;
		align-items: center;
		margin-bottom: 7px;
	}
	.tally,
	.gen {
		margin: 7px 0 0;
	}
	.gen {
		font-size: 11px;
		margin-bottom: 9px;
	}
</style>
