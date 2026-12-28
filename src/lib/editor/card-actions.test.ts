import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DocStore } from '$lib/state/doc-store.svelte';
import { Notices } from '$lib/state/notice.svelte';
import { importCourse, parseCourse } from '$lib/domain/document';
import { splitQuestionCards } from '$lib/domain/groups';
import { lessonLabel } from '$lib/domain/naming';
import { cardActions } from './card-actions';
import { removeLesson } from './lesson-actions';

const notices = new Notices();

const course = () =>
	parseCourse(
		JSON.parse(
			readFileSync(
				new URL('../domain/__tests__/fixtures/spec-16-course.json', import.meta.url),
				'utf8'
			)
		)
	);

/** The dialogue's fixture, with two more lessons after the first: the neighbours to move to. */
const threeLessons = () => {
	const doc = JSON.parse(
		readFileSync(
			new URL('../domain/__tests__/fixtures/spec-16-course.json', import.meta.url),
			'utf8'
		)
	);
	doc.lessons.push(
		{ lesson_id: 'L2', version: 1, name: 'Druhá lekce', order: 2, blocks: [] },
		{ lesson_id: 'L3', version: 1, name: 'Třetí lekce', order: 3, blocks: [] }
	);
	return parseCourse(doc);
};

function open() {
	const store = new DocStore();
	store.load(course());
	const lessonId = store.doc.lessons[0].lesson_id;
	const ids = store.doc.lessons[0].blocks.map((b) => b.block_id);
	const onsettings = vi.fn();
	const onrepair = vi.fn();
	return {
		store,
		lessonId,
		ids,
		onsettings,
		onrepair,
		actions: cardActions(store, notices, { onsettings, onrepair })
	};
}

describe('the card actions the rail, the tree and the ⋯ menu share', () => {
	beforeEach(() => notices.dismiss());

	it('deletes a card only its lesson holds, selects the next one, and undo puts the card back and selected', () => {
		const { store, lessonId, ids, actions, onrepair } = open();
		store.selection = { lessonId, blockId: ids[0] };
		actions.remove(ids[0], lessonId);
		expect(onrepair).not.toHaveBeenCalled();
		expect(store.doc.blocks.map((b) => b.block_id)).not.toContain(ids[0]);
		expect(store.selection?.blockId).toBe(ids[1]);
		expect(notices.current?.text).toBe('Karta smazána.');
		expect(notices.current?.entry).toBe(store.undoStack.at(-1));

		store.undo();
		store.selection = notices.current!.ref!;
		expect(store.doc.blocks.map((b) => b.block_id)).toContain(ids[0]);
		expect(store.selection?.blockId).toBe(ids[0]);
	});

	it('deleting a card that is not selected leaves the selection alone', () => {
		const { store, lessonId, ids, actions } = open();
		store.selection = { lessonId, blockId: ids[0] };
		actions.remove(ids[2], lessonId);
		expect(store.selection?.blockId).toBe(ids[0]);
		expect(notices.current?.ref).toBeUndefined();
	});

	it('asks the repair dialog instead when another card points at the card', () => {
		const { store, ids, lessonId, actions, onrepair } = open();
		const before = store.source;
		actions.remove(ids[1], lessonId);
		expect(onrepair).toHaveBeenCalledWith(ids[1]);
		expect(store.source).toBe(before);
		expect(notices.current).toBeNull();
	});

	it('removing from the lesson keeps the card and says where it is; the selection follows only the selected card', () => {
		const { store, lessonId, ids, actions } = open();
		store.selection = { lessonId, blockId: ids[0] };
		actions.removeFromLesson(lessonId, ids[2], { follow: false });
		expect(store.selection?.blockId).toBe(ids[0]);
		expect(store.doc.blocks.map((b) => b.block_id)).toContain(ids[2]);
		expect(store.doc.lessons[0].blocks.map((b) => b.block_id)).not.toContain(ids[2]);
		expect(notices.current?.text).toContain('Karta je teď v batohu, v části Z tohoto kurzu.');

		actions.removeFromLesson(lessonId, ids[0], { follow: false });
		expect(store.selection?.blockId).toBe(ids[0]);
		expect(notices.current?.ref).toEqual({ lessonId, blockId: ids[0] });
	});

	it('names a lesson without a name by its number, never by its id', () => {
		const { store, lessonId, ids, actions } = open();
		store.apply((d) => ({
			doc: { ...d, lessons: d.lessons.map((l, i) => (i === 0 ? { ...l, name: undefined } : l)) },
			description: 'x'
		}));
		actions.removeFromLesson(lessonId, ids[0], { follow: false });
		expect(notices.current?.text).toContain('„Lekce 1“');
		expect(notices.current?.text).not.toContain(lessonId);
	});

	it('duplicating selects the copy right after the card', () => {
		const { store, lessonId, ids, actions } = open();
		actions.duplicate(ids[0], lessonId);
		const bound = store.doc.lessons[0].blocks.map((b) => b.block_id);
		expect(bound).toHaveLength(ids.length + 1);
		expect(store.selection?.blockId).toBe(bound[1]);
		expect(bound[1]).not.toBe(ids[0]);
	});

	it('settings selects the card first, then opens the dialog', () => {
		const { store, lessonId, ids, actions, onsettings } = open();
		actions.settings(lessonId, ids[2]);
		expect(store.selection).toEqual({ lessonId, blockId: ids[2] });
		expect(onsettings).toHaveBeenCalledWith(ids[2]);
	});
});

describe('deleting a lesson from its settings dialog', () => {
	beforeEach(() => notices.dismiss());

	const openThree = () => {
		const store = new DocStore();
		store.load(threeLessons());
		return store;
	};

	it('says one thing about the cards it left behind, and offers the undo', () => {
		const store = openThree();
		store.selection = { lessonId: 'L1_INTRO' };
		removeLesson(store, notices, 'L1_INTRO');
		expect(notices.current?.text).toBe(
			'Lekce smazána. Její karty jsou v batohu, v části Z tohoto kurzu.'
		);
		expect(notices.current?.entry).toBe(store.undoStack.at(-1));
		expect(store.doc.lessons.map((l) => lessonLabel(store.doc, l))).toEqual([
			'Druhá lekce',
			'Třetí lekce'
		]);
	});

	it('moves the editor to the next lesson, and the undo back into the deleted one', () => {
		const store = openThree();
		store.selection = { lessonId: 'L1_INTRO', blockId: store.doc.lessons[0].blocks[0].block_id };
		removeLesson(store, notices, 'L1_INTRO');
		expect(store.selection).toEqual({ lessonId: 'L2' });
		expect(notices.current?.ref).toEqual({ lessonId: 'L1_INTRO' });

		store.undo();
		// The toast's own undo: the store goes back, then the notice's ref is selected.
		store.selection = notices.current!.ref!;
		expect(store.selection).toEqual({ lessonId: 'L1_INTRO' });
		expect(store.doc.lessons.map((l) => l.lesson_id)).toEqual(['L1_INTRO', 'L2', 'L3']);
	});

	it('stays where it was when the deleted lesson was not the open one', () => {
		const store = openThree();
		store.selection = { lessonId: 'L3' };
		removeLesson(store, notices, 'L1_INTRO');
		expect(store.selection).toEqual({ lessonId: 'L3' });
		expect(notices.current?.ref).toBeUndefined();
	});
});

describe('„Všechny otázky v jedné kartě“, offered alike by the ⋯ menu, the rail and the tree', () => {
	/** The corpus course as the editor holds it after import: one question per block. */
	function zlomky() {
		const store = new DocStore();
		const file = readFileSync(
			new URL('../domain/__tests__/fixtures/corpus/zlomky-5-trida.json', import.meta.url),
			'utf8'
		);
		store.load(splitQuestionCards(importCourse(JSON.parse(file)).doc).doc);
		return {
			store,
			actions: cardActions(store, notices, { onsettings: vi.fn(), onrepair: vi.fn() })
		};
	}
	const card = (store: DocStore, id: string) => store.doc.blocks.find((b) => b.block_id === id)!;

	it('is offered on a card with two questions, and says when it is on', () => {
		const { store, actions } = zlomky();
		expect(actions.together(card(store, 'L1_B4_cviceni'))).toEqual({
			on: false,
			key: 'L1_B4_cviceni',
			locked: false
		});
		actions.toggleTogether(card(store, 'L1_B4_cviceni'), store.doc.lessons[0].lesson_id);
		expect(actions.together(card(store, 'L1_B4_cviceni'))?.on).toBe(true);
	});

	it('a card kept whole for its own jumps is offered only in Pokročilý', () => {
		const { store, actions } = zlomky();
		expect(actions.together(card(store, 'L3_B3_mc'))).toBeUndefined();
		store.mode = 'advanced';
		expect(actions.together(card(store, 'L3_B3_mc'))?.on).toBe(true);
	});
});
