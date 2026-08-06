<script lang="ts">
	import '../app.css';
	import { page } from '$app/state';
	import type { LayoutData } from './$types';

	let { children, data }: { children: import('svelte').Snippet; data: LayoutData } = $props();

	const onReviews = $derived(page.url.pathname === '/' || page.url.pathname.startsWith('/pr/'));
</script>

<header class="toolbar">
	<div class="left">
		<a class="brand" href="/">
			<span class="material-symbols-outlined">insights</span>
			<span>crs<span class="dot">·</span>ai</span>
		</a>
		<nav>
			<a href="/" class="tab" class:active={onReviews}>Pull Requests</a>
		</nav>
	</div>

	<div class="right">
		<span class="chip quiet" title={data.ai.detail}>
			<span class="material-symbols-outlined sm">auto_awesome</span>
			{data.ai.kind === 'none' ? 'AI unavailable' : data.ai.label}
		</span>
		<a
			class="icon-btn"
			href="https://code-review-server.readthedocs.io/en/latest/protocol/"
			target="_blank"
			rel="noreferrer"
			title="Protocol documentation"
		>
			<span class="material-symbols-outlined">help</span>
		</a>
	</div>
</header>

{@render children()}

<style>
	.toolbar {
		position: fixed;
		top: 0;
		left: 0;
		right: 0;
		height: var(--toolbar-height);
		z-index: 50;
		background: var(--surface);
		border-bottom: 1px solid var(--outline-variant);
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 var(--gutter);
	}
	.left {
		display: flex;
		align-items: center;
		gap: 24px;
		height: 100%;
	}
	.brand {
		display: flex;
		align-items: center;
		gap: 8px;
		font-weight: 700;
		font-size: 15px;
		color: var(--primary);
		letter-spacing: -0.01em;
	}
	.brand:hover {
		text-decoration: none;
	}
	.dot {
		color: var(--on-surface-faint);
	}
	nav {
		display: flex;
		align-items: center;
		height: 100%;
		gap: 4px;
	}
	.tab {
		display: flex;
		align-items: center;
		height: 100%;
		padding: 0 10px;
		font-size: 13px;
		color: var(--on-surface-variant);
		border-bottom: 2px solid transparent;
	}
	.tab:hover {
		background: var(--surface-variant);
		color: var(--on-surface);
		text-decoration: none;
	}
	.tab.active {
		color: var(--primary);
		border-bottom-color: var(--primary);
	}
	.right {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.icon-btn {
		display: flex;
		align-items: center;
		padding: 4px;
		border-radius: var(--radius-lg);
		color: var(--on-surface-variant);
	}
	.icon-btn:hover {
		background: var(--surface-variant);
		color: var(--on-surface);
		text-decoration: none;
	}
</style>
