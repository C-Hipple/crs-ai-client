<script lang="ts">
	// PR bodies and comments are untrusted GitHub content, so the rendered HTML
	// is sanitised before it goes anywhere near {@html}. DOMPurify needs a real
	// DOM, so during SSR we emit the source as plain text and upgrade on hydrate.
	import { browser } from '$app/environment';
	import DOMPurify from 'dompurify';
	import { marked } from 'marked';

	let { source = '' }: { source?: string } = $props();

	const html = $derived.by(() => {
		if (!browser || !source.trim()) return '';
		try {
			const raw = marked.parse(source, { async: false, gfm: true, breaks: true }) as string;
			return DOMPurify.sanitize(raw, { ADD_ATTR: ['target'] });
		} catch {
			return '';
		}
	});
</script>

{#if html}
	<div class="md">{@html html}</div>
{:else if source.trim()}
	<div class="md"><p style="white-space: pre-wrap">{source}</p></div>
{/if}
