import { expect, it, vi } from 'vitest';
import { DocStore } from './doc-store.svelte';
import { emptyCourse } from '$lib/domain/document';

it('undo and redo both tell who keeps things outside the course', () => {
	const store = new DocStore();
	store.load(emptyCourse('KURZ_A', 'A'));
	store.apply((d) => ({ doc: { ...d, name: 'B' }, description: 'Název' }));
	const onstep = vi.fn();
	store.onstep = onstep;
	store.undo();
	store.redo();
	store.redo();
	expect(onstep).toHaveBeenCalledTimes(2);
});
