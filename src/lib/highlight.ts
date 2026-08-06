// Lazy, best-effort syntax highlighting.
//
// Prism's language components assign onto a global `Prism`, so the global has
// to exist before they are imported — which means dynamic imports, after the
// assignment. Everything is wrapped so a highlighting failure degrades to plain
// text instead of blanking the diff.

type PrismLike = {
	manual: boolean;
	languages: Record<string, unknown>;
	highlight: (code: string, grammar: unknown, language: string) => string;
};

let prism: PrismLike | null = null;
let loading: Promise<void> | null = null;

// Dependency order matters: clike before the C-family, markup before markdown.
const LANGUAGE_LOADERS: Array<() => Promise<unknown>> = [
	() => import('prismjs/components/prism-markup'),
	() => import('prismjs/components/prism-clike'),
	() => import('prismjs/components/prism-c'),
	() => import('prismjs/components/prism-cpp'),
	() => import('prismjs/components/prism-javascript'),
	() => import('prismjs/components/prism-typescript'),
	() => import('prismjs/components/prism-jsx'),
	() => import('prismjs/components/prism-tsx'),
	() => import('prismjs/components/prism-python'),
	() => import('prismjs/components/prism-go'),
	() => import('prismjs/components/prism-rust'),
	() => import('prismjs/components/prism-java'),
	() => import('prismjs/components/prism-csharp'),
	() => import('prismjs/components/prism-ruby'),
	() => import('prismjs/components/prism-bash'),
	() => import('prismjs/components/prism-json'),
	() => import('prismjs/components/prism-yaml'),
	() => import('prismjs/components/prism-toml'),
	() => import('prismjs/components/prism-css'),
	() => import('prismjs/components/prism-sql'),
	() => import('prismjs/components/prism-lisp'),
	() => import('prismjs/components/prism-markdown')
];

export async function loadHighlighter(): Promise<void> {
	if (prism || typeof window === 'undefined') return;
	if (!loading) {
		loading = (async () => {
			try {
				const mod = await import('prismjs');
				const P = ((mod as { default?: PrismLike }).default ?? mod) as PrismLike;
				// Stop Prism from scanning the document on load; we call it directly.
				P.manual = true;
				(globalThis as unknown as { Prism: PrismLike }).Prism = P;
				for (const load of LANGUAGE_LOADERS) {
					try {
						await load();
					} catch {
						// A missing grammar just means that language renders plain.
					}
				}
				prism = P;
			} catch {
				prism = null;
			}
		})();
	}
	await loading;
}

/** Returns highlighted HTML, or null when the caller should render plain text. */
export function highlight(code: string, language: string | null): string | null {
	if (!prism || !language) return null;
	const grammar = prism.languages[language];
	if (!grammar) return null;
	try {
		return prism.highlight(code, grammar, language);
	} catch {
		return null;
	}
}

export function highlighterReady(): boolean {
	return prism !== null;
}
