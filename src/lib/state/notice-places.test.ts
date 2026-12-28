import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * `notice.test.ts` proves where a notice is drawn for the page and `Modal`. These keep
 * that proof true of the whole editor: there is no other kind of dialog, no other place
 * that draws a notice, and no component that raises one without its place. So a new
 * dialog or notice needs no test of the pairs it makes with the others.
 */
const SRC = fileURLToPath(new URL('../../', import.meta.url));
const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
	.map((path) => path.replaceAll('\\', '/'))
	.filter((path) => /\.(svelte|ts)$/.test(path) && !path.endsWith('.test.ts'))
	.map((path) => ({
		path,
		// Comments talk about dialogs and notices; only code makes them.
		code: readFileSync(SRC + path, 'utf8')
			.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, '')
			.replace(/^\s*\/\/.*$/gm, '')
	}));
const containing = (pattern: RegExp) =>
	files
		.filter((file) => pattern.test(file.code))
		.map((file) => file.path)
		.sort();

describe('every notice has a place', () => {
	it('a modal dialog is made only by Modal', () => {
		expect(containing(/<dialog\b|\bshowModal\b|aria-modal/)).toEqual(['lib/ui/Modal.svelte']);
	});

	it('a notice is drawn only by the page and by Modal', () => {
		expect(containing(/<Toast\b/)).toEqual(['lib/ui/Modal.svelte', 'routes/+page.svelte']);
	});

	it('a place is made only by Modal, and named only by it and the page', () => {
		expect(containing(/\bnew Notices\b/)).toEqual(['lib/state/notice.svelte.ts']);
		expect(containing(/\bsetNotices\(/)).toEqual(['lib/ui/Modal.svelte', 'routes/+page.svelte']);
	});

	it('only work that belongs to no dialog says things as the page; a component asks useNotices()', () => {
		expect(containing(/\bpageNotices\b/)).toEqual([
			'lib/state/ai.svelte.ts',
			'lib/state/backpack.svelte.ts',
			// Opening a course clears what was said about the last one.
			'lib/state/doc-store.svelte.ts',
			'lib/state/notice.svelte.ts',
			'routes/+page.svelte'
		]);
	});
});
