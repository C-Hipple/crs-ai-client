<script lang="ts">
	// The design's "Authentication Logic Flow" panel: a bordered dark canvas with
	// the flowchart, and an explanation card that fills in as you hover a step.
	// Mermaid is loaded lazily in the browser only; any parse failure degrades to
	// the explanation list rather than swallowing the analysis.
	import { browser } from '$app/environment';
	import type { DiagramNode } from '$lib/summary';

	let {
		mermaidSource,
		nodes,
		onJump,
		onPeek
	}: {
		mermaidSource: string;
		nodes: DiagramNode[];
		onJump?: (file: string, line: number) => void;
		onPeek?: (node: DiagramNode) => void;
	} = $props();

	let host = $state<HTMLDivElement | null>(null);
	let renderError = $state<string | null>(null);
	let rendering = $state(true);
	let unbound = $state(false);
	let fullSize = $state(false);
	let activeId = $state<string | null>(null);
	let pinnedId = $state<string | null>(null);

	const byId = $derived(new Map(nodes.map((n) => [n.id, n])));
	const shownId = $derived(activeId ?? pinnedId);
	const shown = $derived(shownId ? (byId.get(shownId) ?? null) : null);
	/** A diagram is on screen: the overlay card and the footbar have something to sit on. */
	const drawn = $derived(!rendering && !renderError);

	// Feed the code peek below the canvas. Nothing is emitted when the pointer
	// leaves a step: the last step's code stays up, which reads as a peek that
	// follows you rather than one that blinks empty between hovers.
	$effect(() => {
		const node = shown;
		if (node?.file) onPeek?.(node);
	});

	// Mermaid ids look like `<renderId>-flowchart-<key>-<n>`, e.g.
	// `logic-oqwl7v45-flowchart-A-0`. The render id prefix is why this is not
	// anchored at the start.
	function nodeKeyFromId(el: Element): string | null {
		const dataId = el.getAttribute('data-id');
		if (dataId) return dataId;
		const m = /flowchart-(.+?)-\d+$/.exec(el.getAttribute('id') ?? '');
		return m ? m[1] : null;
	}

	const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();

	/**
	 * Fallback for when mermaid changes its id scheme: recover the id from the
	 * source by matching each node's rendered label back to its declaration.
	 */
	function labelIndex(source: string): Map<string, string> {
		const index = new Map<string, string>();
		const re = /([A-Za-z0-9_]+)\s*(?:\[\[|\[\(|\(\[|\{\{|\[|\(|\{|>)\s*"([^"]*)"/g;
		let m: RegExpExecArray | null;
		while ((m = re.exec(source)) !== null) index.set(normalize(m[2]), m[1]);
		return index;
	}

	function bindNodes(svg: SVGElement): number {
		const byLabel = labelIndex(mermaidSource);
		let bound = 0;

		for (const el of Array.from(svg.querySelectorAll('g.node'))) {
			const key = nodeKeyFromId(el) ?? byLabel.get(normalize(el.textContent ?? '')) ?? null;
			if (!key) continue;
			const node = byId.get(key);
			if (!node) continue;
			bound++;

			el.classList.add('has-explanation');
			el.setAttribute('tabindex', '0');
			el.setAttribute('role', 'button');
			el.setAttribute('aria-label', `${node.title}. ${node.explanation}`);

			// Pin only: the code is already below the canvas, so scrolling the page
			// down to the diff on click would move it out from under you. The
			// explanation card's file:line button is the way into the full diff.
			const activate = () => {
				pinnedId = pinnedId === key ? null : key;
			};

			el.addEventListener('mouseenter', () => (activeId = key));
			el.addEventListener('mouseleave', () => (activeId = null));
			el.addEventListener('focus', () => (activeId = key));
			el.addEventListener('blur', () => (activeId = null));
			el.addEventListener('click', activate);
			el.addEventListener('keydown', (ev) => {
				const e = ev as KeyboardEvent;
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					activate();
				}
			});
		}
		return bound;
	}

	$effect(() => {
		if (!browser || !host) return;
		const source = mermaidSource;
		const target = host;
		let cancelled = false;

		rendering = true;
		renderError = null;

		(async () => {
			try {
				const mermaid = (await import('mermaid')).default;
				mermaid.initialize({
					startOnLoad: false,
					securityLevel: 'strict',
					theme: 'base',
					// useMaxWidth would stretch the svg to the container width and,
					// with the height left to follow, blow a six-node chart up to
					// most of a screen. Keep the intrinsic size and let CSS shrink it.
					flowchart: {
						curve: 'basis',
						useMaxWidth: false,
						nodeSpacing: 28,
						rankSpacing: 38,
						padding: 8
					},
					fontFamily: 'Inter, sans-serif',
					// Gruvbox, matching the rest of the app.
					themeVariables: {
						fontSize: '13px',
						background: '#1d2021',
						primaryColor: '#32302f',
						primaryTextColor: '#ebdbb2',
						primaryBorderColor: '#fe8019',
						secondaryColor: '#3c3836',
						tertiaryColor: '#282828',
						lineColor: '#a89984',
						textColor: '#ebdbb2',
						mainBkg: '#32302f',
						nodeBorder: '#fe8019',
						clusterBkg: '#282828',
						clusterBorder: '#504945',
						edgeLabelBackground: '#1d2021',
						nodeTextColor: '#ebdbb2'
					}
				});

				// parse() throws with a readable message on bad syntax, which is a
				// much better failure than a half-drawn diagram.
				await mermaid.parse(source);
				const id = `logic-${Math.random().toString(36).slice(2, 10)}`;
				const { svg } = await mermaid.render(id, source);
				if (cancelled) return;

				target.innerHTML = svg;
				const rendered = target.querySelector('svg');
				if (rendered) {
					const bound = bindNodes(rendered as unknown as SVGElement);
					// Say so rather than silently rendering a diagram that does
					// nothing on hover — that failure is otherwise invisible.
					unbound = nodes.length > 0 && bound === 0;
				}
			} catch (err) {
				if (cancelled) return;
				renderError = err instanceof Error ? err.message : String(err);
				target.innerHTML = '';
			} finally {
				if (!cancelled) rendering = false;
			}
		})();

		return () => {
			cancelled = true;
		};
	});
</script>

<div class="canvas" class:full={fullSize}>
	<!-- Only the diagram scrolls. The card and the footbar are siblings of the
	     scroller, not children, so a tall flowchart cannot carry them out of
	     sight — the card is useless if you have to scroll back up to read it. -->
	<div class="scroller">
		<div class="stage" bind:this={host}></div>

		{#if rendering}
			<p class="hint faint">Drawing the logic flow…</p>
		{/if}

		{#if renderError}
			<div class="failure">
				<p class="err small">
					<span class="material-symbols-outlined sm">error</span>
					The model produced a diagram mermaid could not parse.
				</p>
				<details>
					<summary class="small faint">Show the source and the error</summary>
					<p class="small mono err">{renderError}</p>
					<pre class="mono small">{mermaidSource}</pre>
				</details>
			</div>
		{/if}
	</div>

	<!-- The card only exists while a step is hovered or pinned, so it never sits
	     on top of the diagram at rest. -->
	{#if drawn && shown}
		<aside class="explain">
			<h4>{shown.title}</h4>
			<p>{shown.explanation}</p>
			{#if shown.file}
				<button class="tiny mono" onclick={() => onJump?.(shown.file, shown.line)} disabled={!shown.line}>
					<span class="material-symbols-outlined sm">my_location</span>
					{shown.file}{shown.line ? `:${shown.line}` : ''}
				</button>
			{/if}
			{#if pinnedId}
				<p class="faint pinned">Pinned — click the step again to unpin.</p>
			{/if}
		</aside>
	{/if}

	{#if drawn}
		<div class="footbar">
			<span class="hint faint">
				{#if unbound}
					<span class="err">Steps could not be matched to their explanations — listed below.</span>
				{:else}
					<span class="material-symbols-outlined sm">pan_tool_alt</span>
					Hover a step for its explanation and its code below; click to pin it.
				{/if}
			</span>
			<button class="ghost tiny" onclick={() => (fullSize = !fullSize)}>
				<span class="material-symbols-outlined sm"
					>{fullSize ? 'close_fullscreen' : 'open_in_full'}</span
				>
				{fullSize ? 'Fit' : 'Full size'}
			</button>
		</div>
	{/if}
</div>

{#if renderError || unbound}
	<ol class="fallback">
		{#each nodes as node (node.id)}
			<li><strong>{node.title}</strong> — {node.explanation}</li>
		{/each}
	</ol>
{/if}

<style>
	.canvas {
		position: relative;
		display: flex;
		flex-direction: column;
		background: var(--surface-dim);
		border: 1px solid var(--outline-variant);
		border-radius: var(--radius-xl);
		/* Clips the scroller's corners; the frame itself never scrolls. */
		overflow: hidden;
	}
	.scroller {
		overflow: auto;
		max-height: 520px;
		min-height: 140px;
		padding: 16px;
	}
	.canvas.full .scroller {
		max-height: none;
	}
	.stage {
		display: flex;
		justify-content: center;
	}
	.hint {
		margin: 0;
		font-size: 12px;
	}
	.explain {
		position: absolute;
		top: 12px;
		right: 12px;
		z-index: 2;
		width: 250px;
		max-height: calc(100% - 60px);
		overflow-y: auto;
		background: var(--surface-container-high);
		border: 1px solid var(--outline-variant);
		border-radius: var(--radius-lg);
		padding: 10px 12px;
		font-size: 12.5px;
		box-shadow: 0 4px 18px rgb(0 0 0 / 0.45);
	}
	.explain h4 {
		margin: 0 0 5px;
		font-size: 12.5px;
		color: var(--primary);
	}
	.explain p {
		margin: 0 0 8px;
		color: var(--on-surface-variant);
		line-height: 1.45;
	}
	.pinned {
		font-size: 11px;
		margin: 7px 0 0;
	}
	.footbar {
		display: flex;
		align-items: center;
		gap: 10px;
		flex: none;
		padding: 6px 12px;
		background: var(--surface-container);
		border-top: 1px solid var(--outline-variant);
		font-size: 11.5px;
	}
	.footbar .hint {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.footbar button {
		margin-left: auto;
		flex: none;
	}
	.failure {
		padding: 4px;
	}
	.failure p {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	pre {
		background: var(--surface-container);
		padding: 8px;
		border-radius: var(--radius-lg);
		overflow-x: auto;
		white-space: pre-wrap;
		font-size: 11.5px;
	}
	.fallback {
		margin: 12px 0 0;
		padding-left: 1.3em;
		font-size: 13px;
		color: var(--on-surface-variant);
	}
	.fallback li {
		margin-bottom: 6px;
	}

	/* Mermaid renders into this subtree, so these rules must not be scoped away. */
	:global(.canvas svg) {
		max-width: 100%;
		height: auto;
	}
	:global(.canvas g.node.has-explanation) {
		cursor: pointer;
	}
	:global(.canvas g.node.has-explanation:hover rect),
	:global(.canvas g.node.has-explanation:hover polygon),
	:global(.canvas g.node.has-explanation:hover circle),
	:global(.canvas g.node.has-explanation:hover path),
	:global(.canvas g.node.has-explanation:focus rect),
	:global(.canvas g.node.has-explanation:focus polygon),
	:global(.canvas g.node.has-explanation:focus circle),
	:global(.canvas g.node.has-explanation:focus path) {
		stroke: var(--success);
		stroke-width: 2.5px;
	}
	:global(.canvas g.node:focus) {
		outline: none;
	}
</style>
