import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseCourse } from '../document';
import type { CourseV2 } from '../schema';
import { INLINE, SNIFFED } from '../markdown/doc';
import { buildIndex, isGoToKeyword } from '../index-doc';
import {
	appendPicture,
	addBlock,
	addLesson,
	addOption,
	addStep,
	bindBlock,
	CommandError,
	deleteBlock,
	deleteStep,
	duplicateBlock,
	deleteLesson,
	duplicateLesson,
	duplicateStep,
	moveBlockToLesson,
	planDeleteBlock,
	planDeleteStep,
	renameBlock,
	moveBlockInLesson,
	moveLesson,
	moveStep,
	reorderBindings,
	reorderOptions,
	markCorrect,
	setAllowMultiple,
	reorderSteps,
	setField,
	setPractice,
	setQuestionType,
	unbindBlock,
	setTopics,
	blockTopics,
	type Repair,
	isImageReference,
	imageInUse,
	removeImageReferences,
	removeStepImage
} from '../commands';
import { bindingFlagsPractice, isPracticeBlock } from '../derive';
import { nextStepId, nextStepIds, stepReservation, type Reservations } from '../ids';

const fixture = (name: string): unknown =>
	JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), 'utf8'));

const base = () => parseCourse(fixture('spec-16-course.json'));

// ────────────────────────────── invariant checks ──────────────────────────────

function expectNoDanglingGoTo(doc: CourseV2) {
	const index = buildIndex(doc);
	for (const block of doc.blocks) {
		const ownSteps = index.stepsByBlock.get(block.block_id)!;
		for (const step of block.steps) {
			for (const option of step.question?.options ?? []) {
				const target = option.go_to;
				if (typeof target !== 'string' || target === '') continue;
				if (isGoToKeyword(target)) continue;
				const resolves = ownSteps.has(target) || index.blocksById.has(target);
				expect(resolves, `${block.block_id}/${step.id}/${option.id} → ${target}`).toBe(true);
			}
		}
	}
}

function expectUniqueIds(doc: CourseV2) {
	expect(new Set(doc.blocks.map((b) => b.block_id)).size).toBe(doc.blocks.length);
	expect(new Set(doc.lessons.map((l) => l.lesson_id)).size).toBe(doc.lessons.length);
	for (const block of doc.blocks) {
		expect(new Set(block.steps.map((s) => s.id)).size, block.block_id).toBe(block.steps.length);
	}
}

function expectOrderIsDense(doc: CourseV2) {
	doc.lessons.forEach((lesson, i) => {
		expect(lesson.order).toBe(i + 1);
		lesson.blocks.forEach((binding, j) => expect(binding.order).toBe(j + 1));
	});
	for (const block of doc.blocks) {
		block.steps.forEach((step, i) => expect(step.order).toBe(i + 1));
	}
}

/** Mirrors what the document store keeps: every id this session has handed out. */
function reservations() {
	const blocks = new Set<string>();
	const lessons = new Set<string>();
	const steps = new Set<string>();
	const record = (doc: CourseV2) => {
		for (const lesson of doc.lessons) lessons.add(lesson.lesson_id);
		for (const block of doc.blocks) {
			blocks.add(block.block_id);
			for (const step of block.steps) steps.add(stepReservation(block.block_id, step.id));
		}
	};
	return { value: { blocks, lessons, steps } as Reservations, record };
}

// ────────────────────────────────── unit behaviour ──────────────────────────────────

describe('step ids', () => {
	it('are minted as s + random digits and never reuse a deleted id', () => {
		const reserved = reservations();
		let doc = base();
		reserved.record(doc);
		const blockId = 'L1_B1_uvod';
		const ids = () => doc.blocks.find((b) => b.block_id === blockId)!.steps.map((s) => s.id);

		doc = addStep(doc, blockId, 'text', undefined, reserved.value).doc;
		reserved.record(doc);
		const added = ids()[2];
		expect(added).toMatch(/^s\d{6}$/);

		doc = deleteStep(doc, blockId, added).doc;
		doc = addStep(doc, blockId, 'text', undefined, reserved.value).doc;
		expect(ids()).toHaveLength(3);
		expect(ids()[2]).not.toBe(added);
	});

	it('loop on a collision with existing steps and reservations', () => {
		const draws = [0, 0, 0.5];
		const random = () => draws.shift() ?? 0.9;
		const reserved = {
			steps: new Set(['B/s100000']),
			blocks: new Set<string>(),
			lessons: new Set<string>()
		};
		// 0 -> s100000 (reserved), 0 -> s100000 again, 0.5 -> s550000
		expect(nextStepId([], 'B', reserved, random)).toBe('s550000');
		const again = [0, 0, 0.5];
		expect(nextStepId([{ id: 's100000' }], undefined, undefined, () => again.shift() ?? 0.9)).toBe(
			's550000'
		);
		const many = [0, 0, 0.1];
		expect(nextStepIds([], 2, undefined, undefined, () => many.shift() ?? 0.9)).toEqual([
			's100000',
			's190000'
		]);
	});

	it('survive a reorder untouched — only `order` moves', () => {
		let doc = base();
		const blockId = 'L1_B3_poznej';
		doc = reorderSteps(doc, blockId, ['s4', 's1', 's3', 's2']).doc;
		const steps = doc.blocks.find((b) => b.block_id === blockId)!.steps;
		expect(steps.map((s) => s.id)).toEqual(['s4', 's1', 's3', 's2']);
		expect(steps.map((s) => s.order)).toEqual([1, 2, 3, 4]);
		// The branch that pointed at s4 still points at s4.
		const options = steps.find((s) => s.id === 's2')!.question!.options!;
		expect(options.find((o) => o.id === 'a')!.go_to).toBe('s4');
		expectNoDanglingGoTo(doc);
	});
});

describe('a reorder that changes nothing', () => {
	it('returns the same document, so the store records no undo entry', () => {
		const doc = base();
		const block = doc.blocks.find((b) => b.block_id === 'L1_B3_poznej')!;
		expect(
			reorderSteps(
				doc,
				block.block_id,
				block.steps.map((s) => s.id)
			).doc
		).toBe(doc);
		// A partial list is completed with the rest in their current order.
		expect(reorderSteps(doc, block.block_id, [block.steps[0].id]).doc).toBe(doc);
		const lesson = doc.lessons[0];
		expect(
			reorderBindings(
				doc,
				lesson.lesson_id,
				lesson.blocks.map((b) => b.block_id)
			).doc
		).toBe(doc);
	});

	it('still renumbers when something moved', () => {
		const doc = base();
		const block = doc.blocks.find((b) => b.block_id === 'L1_B3_poznej')!;
		const ids = block.steps.map((s) => s.id).reverse();
		expect(reorderSteps(doc, block.block_id, ids).doc).not.toBe(doc);
	});
});

describe('reordering answers', () => {
	const optionIds = (doc: CourseV2) =>
		doc.blocks
			.find((b) => b.block_id === 'L1_B3_poznej')!
			.steps.find((s) => s.id === 's2')!
			.question!.options!.map((o) => o.id);

	it('swaps two neighbours and keeps every answer with its own fields', () => {
		const doc = base();
		const ids = optionIds(doc);
		expect(ids.length).toBeGreaterThan(2);
		const swapped = [ids[1], ids[0], ...ids.slice(2)];
		const next = reorderOptions(doc, 'L1_B3_poznej', 's2', swapped).doc;
		expect(optionIds(next)).toEqual(swapped);
		const before = doc.blocks
			.find((b) => b.block_id === 'L1_B3_poznej')!
			.steps.find((s) => s.id === 's2')!
			.question!.options!.find((o) => o.id === ids[0]);
		const after = next.blocks
			.find((b) => b.block_id === 'L1_B3_poznej')!
			.steps.find((s) => s.id === 's2')!
			.question!.options!.find((o) => o.id === ids[0]);
		expect(after).toEqual(before);
	});

	it('completes a partial list with the rest in their current order', () => {
		const ids = optionIds(base());
		const next = reorderOptions(base(), 'L1_B3_poznej', 's2', [ids[ids.length - 1]]).doc;
		expect(optionIds(next)).toEqual([ids[ids.length - 1], ...ids.slice(0, -1)]);
	});

	it('leaves the document alone when nothing moved — a drop in place is not an edit', () => {
		const doc = base();
		const ids = optionIds(doc);
		expect(reorderOptions(doc, 'L1_B3_poznej', 's2', ids).doc).toBe(doc);
	});
});

describe('moving a card with the keyboard', () => {
	const ids = (doc: CourseV2, lessonId: string) =>
		doc.lessons.find((l) => l.lesson_id === lessonId)!.blocks.map((b) => b.block_id);

	it('moves a card one place and renumbers', () => {
		const doc = base();
		const lesson = doc.lessons[0];
		const [a, b, c] = lesson.blocks.map((x) => x.block_id);
		const down = moveBlockInLesson(doc, lesson.lesson_id, a, 1).doc;
		expect(ids(down, lesson.lesson_id).slice(0, 3)).toEqual([b, a, c]);
		expect(down.lessons[0].blocks.map((x) => x.order)).toEqual(
			down.lessons[0].blocks.map((_, i) => i + 1)
		);
		const up = moveBlockInLesson(down, lesson.lesson_id, a, -1).doc;
		expect(ids(up, lesson.lesson_id)).toEqual(ids(doc, lesson.lesson_id));
		// The input is not touched.
		expect(ids(doc, lesson.lesson_id).slice(0, 3)).toEqual([a, b, c]);
	});

	it('leaves the document alone at either edge', () => {
		const doc = base();
		const lesson = doc.lessons[0];
		const first = lesson.blocks[0].block_id;
		const last = lesson.blocks[lesson.blocks.length - 1].block_id;
		expect(moveBlockInLesson(doc, lesson.lesson_id, first, -1).doc).toBe(doc);
		expect(moveBlockInLesson(doc, lesson.lesson_id, last, 1).doc).toBe(doc);
	});

	it('leaves the document alone for a card the lesson does not hold', () => {
		const doc = base();
		expect(moveBlockInLesson(doc, doc.lessons[0].lesson_id, 'NO_SUCH_CARD', 1).doc).toBe(doc);
	});

	it('handles a card bound twice: neighbouring bindings are indistinguishable, and the first one moves', () => {
		const doc = base();
		const lesson = doc.lessons[0];
		const a = lesson.blocks[0].block_id;
		const b = lesson.blocks[1].block_id;
		const withOrder = (order: string[]): CourseV2 => ({
			...doc,
			lessons: [
				{
					...lesson,
					blocks: order.map((block_id, i) => ({ ...lesson.blocks[0], block_id, order: i + 1 }))
				},
				...doc.lessons.slice(1)
			]
		});
		// Nothing to tell the two apart, so nothing to record.
		const twice = withOrder([a, a, b]);
		expect(moveBlockInLesson(twice, lesson.lesson_id, a, 1).doc).toBe(twice);
		expect(ids(moveBlockInLesson(twice, lesson.lesson_id, b, -1).doc, lesson.lesson_id)).toEqual([
			a,
			b,
			a
		]);
		expect(
			ids(moveBlockInLesson(withOrder([a, b, a]), lesson.lesson_id, a, 1).doc, lesson.lesson_id)
		).toEqual([b, a, a]);
	});
});

describe('duplicating a lesson', () => {
	const withTwoLessons = () => {
		const doc = base();
		const lesson = doc.lessons[0];
		// L1_B3_poznej jumps to L1_B2_casti (same lesson) and requires it; point one more
		// option outside the lesson to prove an outside target is kept.
		return {
			doc: {
				...doc,
				lessons: [
					lesson,
					{ lesson_id: 'L2', version: 1, name: 'Druhá', blocks: [{ block_id: 'L1_B3_poznej' }] }
				]
			},
			lessonId: lesson.lesson_id
		};
	};

	it('gives the duplicate its own copies of the cards, bound with the same settings', () => {
		const doc = base();
		const lessonId = 'L1_INTRO';
		const before = doc.lessons[0];
		const next = duplicateLesson(doc, lessonId).doc;
		const copy = next.lessons[1];
		expect(copy.blocks).toHaveLength(before.blocks.length);
		copy.blocks.forEach((binding, i) => {
			expect(binding.block_id).toBe(`${before.blocks[i].block_id}_copy`);
			expect(next.blocks.some((b) => b.block_id === binding.block_id)).toBe(true);
			expect({ ...binding, block_id: '' }).toEqual({ ...before.blocks[i], block_id: '' });
		});
		expect(next.lessons[0]).toEqual(before);
		expectUniqueIds(next);
		expectNoDanglingGoTo(next);
	});

	it('leaves the original untouched when a copied card is edited', () => {
		const { doc, lessonId } = withTwoLessons();
		const next = duplicateLesson(doc, lessonId).doc;
		const edited = setField(
			next,
			{ blockId: 'L1_B1_uvod_copy', stepId: 's1', field: 'text' },
			'Změněno'
		).doc;
		const original = edited.blocks.find((b) => b.block_id === 'L1_B1_uvod')!;
		expect(original).toEqual(doc.blocks.find((b) => b.block_id === 'L1_B1_uvod'));
		expect(edited.blocks.find((b) => b.block_id === 'L1_B1_uvod_copy')!.steps[0].text).toBe(
			'Změněno'
		);
	});

	it('remaps go_to and prerequisites inside the lesson, keeps those that leave it', () => {
		const { doc, lessonId } = withTwoLessons();
		const next = duplicateLesson(doc, lessonId).doc;
		const copy = next.blocks.find((b) => b.block_id === 'L1_B3_poznej_copy')!;
		const goTos = copy.steps.flatMap((s) => s.question?.options ?? []).map((o) => o.go_to);
		expect(goTos).toContain('L1_B2_casti_copy');
		expect(goTos).not.toContain('L1_B2_casti');
		expect(copy.learning?.prerequisites?.[0].block_id).toBe('L1_B2_casti_copy');

		// Only the first of the lesson's cards is in it: a target outside stays.
		const lone = {
			...doc,
			lessons: [{ ...doc.lessons[0], blocks: [{ block_id: 'L1_B3_poznej' }] }, doc.lessons[1]]
		};
		const kept = duplicateLesson(lone, lessonId).doc.blocks.find(
			(b) => b.block_id === 'L1_B3_poznej_copy'
		)!;
		const keptGoTos = kept.steps.flatMap((s) => s.question?.options ?? []).map((o) => o.go_to);
		expect(keptGoTos).toContain('L1_B2_casti');
		expect(kept.learning?.prerequisites?.[0].block_id).toBe('L1_B2_casti');
	});

	it('copies a card bound twice once, and binds the copy twice', () => {
		const { doc, lessonId } = withTwoLessons();
		const twice = {
			...doc,
			lessons: [
				{ ...doc.lessons[0], blocks: [{ block_id: 'L1_B1_uvod' }, { block_id: 'L1_B1_uvod' }] },
				doc.lessons[1]
			]
		};
		const next = duplicateLesson(twice, lessonId).doc;
		expect(next.lessons[1].blocks.map((b) => b.block_id)).toEqual([
			'L1_B1_uvod_copy',
			'L1_B1_uvod_copy'
		]);
		expect(next.blocks.filter((b) => b.block_id === 'L1_B1_uvod_copy')).toHaveLength(1);
	});

	it('keeps the copies out of daily practice, and the originals in it', () => {
		const { doc: plain, lessonId } = withTwoLessons();
		const id = 'L1_B3_poznej';
		const stepId = plain.blocks.find((b) => b.block_id === id)!.steps[0].id;
		let doc = setField(plain, { blockId: id, field: 'default_practice' }, true).doc;
		doc = setField(doc, { blockId: id, stepId, field: 'default_practice' }, true).doc;
		doc = {
			...doc,
			lessons: doc.lessons.map((l) => ({
				...l,
				blocks: l.blocks.map((b) => (b.block_id === id ? { ...b, default_practice: true } : b))
			}))
		};
		const next = duplicateLesson(doc, lessonId).doc;
		const inPractice = (blockId: string) =>
			isPracticeBlock(
				next.blocks.find((b) => b.block_id === blockId)!,
				bindingFlagsPractice(next, blockId)
			);
		expect(inPractice(id)).toBe(true);
		expect(inPractice(`${id}_copy`)).toBe(false);
		expect(duplicateLesson(doc, lessonId).description).toMatch(/, mimo opakování$/);
		// Nothing in practice, nothing to say about it.
		const none = JSON.parse(
			JSON.stringify(doc, (key, value) => (key === 'default_practice' ? undefined : value))
		) as CourseV2;
		expect(duplicateLesson(none, lessonId).description).not.toMatch(/opakování/);
	});

	it('mints ids that avoid existing and reserved ones, and leaves the input course as it was (undo is a snapshot)', () => {
		const { doc, lessonId } = withTwoLessons();
		const reserved: Reservations = {
			steps: new Set(),
			blocks: new Set(['L1_B1_uvod_copy']),
			lessons: new Set()
		};
		const next = duplicateLesson(doc, lessonId, reserved).doc;
		expect(next.lessons[1].blocks[0].block_id).toBe('L1_B1_uvod_copy2');
		expectUniqueIds(next);

		expect(doc).toEqual(withTwoLessons().doc);
	});
});

describe('duplicating a block', () => {
	it('mints a fresh id, restarts step ids and drops inward `go_to`', () => {
		const doc = duplicateBlock(base(), 'L1_B3_poznej', 'L1_INTRO').doc;
		const copy = doc.blocks.find((b) => b.block_id === 'L1_B3_poznej_copy')!;

		expect(copy.steps.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4']);
		const options = copy.steps.find((s) => s.id === 's2')!.question!.options!;
		// Internal targets are remapped onto the copy's own steps…
		expect(options.find((o) => o.id === 'a')!.go_to).toBe('s4');
		expect(options.find((o) => o.id === 'b')!.go_to).toBe('s3');
		// …a cross-block target and a keyword still mean the same thing.
		expect(options.find((o) => o.id === 'c')!.go_to).toBe('L1_B2_casti');
		expect(options.find((o) => o.id === 'd')!.go_to).toBe('CHAT');
		expectNoDanglingGoTo(doc);
		expectUniqueIds(doc);
	});

	it('drops a target that the copy cannot have', () => {
		let doc = base();
		// Point an option at a step id that exists in the original but will not exist
		// in a copy whose ids restart at s1: add s5, then point at it, then trim.
		doc = addStep(doc, 'L1_B3_poznej', 'text').doc;
		const extra = doc.blocks.find((b) => b.block_id === 'L1_B3_poznej')!.steps.at(-1)!.id;
		doc = setField(
			doc,
			{ blockId: 'L1_B3_poznej', stepId: 's2', optionId: 'd', field: 'go_to' },
			extra
		).doc;
		doc = deleteStep(doc, 'L1_B3_poznej', extra, [
			{
				reference: planDeleteStep(doc, 'L1_B3_poznej', extra)[0],
				action: 'clear'
			}
		]).doc;

		const copy = duplicateBlock(doc, 'L1_B3_poznej').doc.blocks.at(-1)!;
		expect(copy.steps.map((s) => s.id)).toEqual(['s1', 's2', 's3', 's4']);
		expect(
			copy.steps.find((s) => s.id === 's2')!.question!.options!.find((o) => o.id === 'd')!.go_to
		).toBeUndefined();
	});

	it('inserts the copy right after the original in the lesson', () => {
		const doc = duplicateBlock(base(), 'L1_B1_uvod', 'L1_INTRO').doc;
		expect(doc.lessons[0].blocks.map((b) => b.block_id)).toEqual([
			'L1_B1_uvod',
			'L1_B1_uvod_copy',
			'L1_B2_casti',
			'L1_B3_poznej'
		]);
	});
});

describe('delete safety', () => {
	it('refuses to delete a step that a branch points at', () => {
		const doc = base();
		expect(planDeleteStep(doc, 'L1_B3_poznej', 's3')).toHaveLength(1);
		expect(() => deleteStep(doc, 'L1_B3_poznej', 's3')).toThrow(CommandError);
	});

	it('deletes once each pointer is repaired', () => {
		const doc = base();
		const references = planDeleteStep(doc, 'L1_B3_poznej', 's3');
		const repairs: Repair[] = references.map((reference) => ({
			reference,
			action: 'redirect',
			to: 'AGAIN'
		}));
		const next = deleteStep(doc, 'L1_B3_poznej', 's3', repairs).doc;

		expect(next.blocks.find((b) => b.block_id === 'L1_B3_poznej')!.steps.map((s) => s.id)).toEqual([
			's1',
			's2',
			's4'
		]);
		const options = next.blocks
			.find((b) => b.block_id === 'L1_B3_poznej')!
			.steps.find((s) => s.id === 's2')!.question!.options!;
		expect(options.find((o) => o.id === 'b')!.go_to).toBe('AGAIN');
		expectNoDanglingGoTo(next);
	});

	it('refuses to delete a block that a lesson binds or a branch targets', () => {
		const doc = base();
		const references = planDeleteBlock(doc, 'L1_B2_casti');
		// One lesson binding, one cross-block `go_to`, one prerequisite.
		expect(references.map((r) => r.kind).sort()).toEqual(['binding', 'go_to', 'prerequisite']);
		expect(() => deleteBlock(doc, 'L1_B2_casti')).toThrow(CommandError);
	});

	it('clears binding, branch and prerequisite together', () => {
		const doc = base();
		const repairs: Repair[] = planDeleteBlock(doc, 'L1_B2_casti').map((reference) => ({
			reference,
			action: 'clear'
		}));
		const next = deleteBlock(doc, 'L1_B2_casti', repairs).doc;

		expect(next.blocks.some((b) => b.block_id === 'L1_B2_casti')).toBe(false);
		expect(next.lessons[0].blocks.map((b) => b.block_id)).toEqual(['L1_B1_uvod', 'L1_B3_poznej']);
		expect(next.blocks.find((b) => b.block_id === 'L1_B3_poznej')!.learning!.prerequisites).toEqual(
			[]
		);
		expectNoDanglingGoTo(next);
		expectOrderIsDense(next);
	});
});

describe('renaming a block', () => {
	it('rewrites every pointer at it', () => {
		const doc = renameBlock(base(), 'L1_B2_casti', 'L1_B2_nove').doc;
		expect(doc.lessons[0].blocks.map((b) => b.block_id)).toContain('L1_B2_nove');
		expect(
			doc.blocks.find((b) => b.block_id === 'L1_B3_poznej')!.learning!.prerequisites![0].block_id
		).toBe('L1_B2_nove');
		const options = doc.blocks
			.find((b) => b.block_id === 'L1_B3_poznej')!
			.steps.find((s) => s.id === 's2')!.question!.options!;
		expect(options.find((o) => o.id === 'c')!.go_to).toBe('L1_B2_nove');
		expectNoDanglingGoTo(doc);
	});

	it('is refused through setField, which cannot repair references', () => {
		expect(() => setField(base(), { blockId: 'L1_B1_uvod', field: 'block_id' }, 'X')).toThrow(
			CommandError
		);
	});
});

describe('setField', () => {
	it('writes a nested path', () => {
		const doc = setField(base(), { blockId: 'L1_B3_poznej', field: 'learning.difficulty' }, 4).doc;
		expect(doc.blocks.find((b) => b.block_id === 'L1_B3_poznej')!.learning!.difficulty).toBe(4);
	});

	it('removes a field when given undefined', () => {
		const doc = setField(base(), { blockId: 'L1_B1_uvod', field: 'xp' }, undefined).doc;
		expect(doc.blocks.find((b) => b.block_id === 'L1_B1_uvod')).not.toHaveProperty('xp');
	});

	it('leaves the rest of the document untouched', () => {
		const before = base();
		const after = setField(before, { field: 'name' }, 'Nový název').doc;
		expect(after.name).toBe('Nový název');
		expect(after.blocks).toBe(before.blocks);
	});
});

describe('setPractice', () => {
	const id = 'L1_B3_poznej';
	const blockOf = (doc: CourseV2) => doc.blocks.find((b) => b.block_id === id)!;
	const practice = (doc: CourseV2) => isPracticeBlock(blockOf(doc), bindingFlagsPractice(doc, id));

	/** The card is in practice three ways at once, and a second lesson binds it too. */
	function flaggedEverywhere() {
		let doc = base();
		const lessonId = doc.lessons.find((l) => l.blocks.some((b) => b.block_id === id))!.lesson_id;
		const stepId = blockOf(doc).steps[0].id;
		doc = setField(doc, { blockId: id, field: 'default_practice' }, true).doc;
		doc = setField(doc, { blockId: id, stepId, field: 'default_practice' }, true).doc;
		doc = setField(doc, { lessonId, blockId: id, field: 'default_practice' }, true).doc;
		const other = addLesson(doc, 'Druhá lekce').doc;
		doc = bindBlock(other, other.lessons.at(-1)!.lesson_id, id).doc;
		doc = setField(
			doc,
			{ lessonId: doc.lessons.at(-1)!.lesson_id, blockId: id, field: 'default_practice' },
			true
		).doc;
		return doc;
	}

	it('switching off clears the flag on the block, its steps and every binding', () => {
		const doc = flaggedEverywhere();
		expect(practice(doc)).toBe(true);
		const off = setPractice(doc, id, false).doc;
		expect(practice(off)).toBe(false);
		expect(blockOf(off)).not.toHaveProperty('default_practice');
		for (const step of blockOf(off).steps) expect(step).not.toHaveProperty('default_practice');
		for (const lesson of off.lessons) {
			for (const binding of lesson.blocks) expect(binding).not.toHaveProperty('default_practice');
		}
	});

	it('clearing only the block flag would have left the card in practice', () => {
		const doc = flaggedEverywhere();
		const naive = setField(doc, { blockId: id, field: 'default_practice' }, undefined).doc;
		expect(practice(naive)).toBe(true);
	});

	it('switching off leaves every other card and every other field alone', () => {
		const doc = flaggedEverywhere();
		const off = setPractice(doc, id, false).doc;
		for (const block of doc.blocks) {
			if (block.block_id !== id)
				expect(off.blocks.find((b) => b.block_id === block.block_id)).toBe(block);
		}
		expect(blockOf(off).steps.map((st) => st.id)).toEqual(blockOf(doc).steps.map((st) => st.id));
		expect(off.lessons.map((l) => l.blocks.map((b) => b.block_id))).toEqual(
			doc.lessons.map((l) => l.blocks.map((b) => b.block_id))
		);
	});

	it('switching off a card that is not in practice changes nothing', () => {
		const doc = setPractice(flaggedEverywhere(), id, false).doc;
		expect(practice(doc)).toBe(false);
		expect(setPractice(doc, id, false).doc).toBe(doc);
	});

	it('switching on flags the block', () => {
		const doc = setPractice(flaggedEverywhere(), id, false).doc;
		const on = setPractice(doc, id, true).doc;
		expect(blockOf(on).default_practice).toBe(true);
		expect(practice(on)).toBe(true);
	});

	it('refuses a card that is not there', () => {
		expect(() => setPractice(base(), 'nope', false)).toThrow(CommandError);
	});
});

describe('the default name of a new lesson', () => {
	it('numbers itself against the lessons already in the course', () => {
		let doc = base();
		expect(addLesson(doc).doc.lessons.at(-1)!.name).toBe('Nová lekce');
		doc = addLesson(doc).doc;
		expect(addLesson(doc).doc.lessons.at(-1)!.name).toBe('Nová lekce 2');
		doc = addLesson(doc).doc;
		expect(addLesson(doc).doc.lessons.at(-1)!.name).toBe('Nová lekce 3');
	});

	it('counts the placeholders, not the lessons', () => {
		// A course of named lessons has no "Nová lekce" in it, so the next one is the
		// first — numbering from `lessons.length` would call it "Nová lekce 3".
		const doc: CourseV2 = {
			...base(),
			lessons: [
				{ lesson_id: 'A', name: 'Úvod', order: 1, blocks: [] },
				{ lesson_id: 'B', name: 'Fotosyntéza', order: 2, blocks: [] }
			]
		};
		expect(addLesson(doc).doc.lessons.at(-1)!.name).toBe('Nová lekce');
	});

	it('fills the gap a rename leaves behind', () => {
		let doc = base();
		doc = addLesson(doc).doc; // Nová lekce
		doc = addLesson(doc).doc; // Nová lekce 2
		doc = {
			...doc,
			lessons: doc.lessons.map((l) => (l.name === 'Nová lekce' ? { ...l, name: 'Sčítání' } : l))
		};
		expect(addLesson(doc).doc.lessons.at(-1)!.name).toBe('Nová lekce');
	});

	it('still lets an explicit name win', () => {
		let doc = addLesson(base(), 'Opakování').doc;
		expect(doc.lessons.at(-1)!.name).toBe('Opakování');
		doc = addLesson(doc, 'Opakování').doc;
		expect(doc.lessons.at(-1)!.name).toBe('Opakování');
	});

	it('names the lesson the same way in the undo log', () => {
		const doc = addLesson(base()).doc;
		expect(addLesson(doc).description).toContain('Nová lekce 2');
	});
});

describe('switching question type', () => {
	it('seeds true/false with exactly two options and one correct', () => {
		const doc = setQuestionType(base(), 'L1_B3_poznej', 's2', 'true_false').doc;
		const question = doc.blocks
			.find((b) => b.block_id === 'L1_B3_poznej')!
			.steps.find((s) => s.id === 's2')!.question!;
		expect(question.options!.map((o) => o.id)).toEqual(['true', 'false']);
		expect(question.options!.filter((o) => o.is_correct).length).toBe(1);
	});

	it('drops options a numeric question must not carry', () => {
		const doc = setQuestionType(base(), 'L1_B3_poznej', 's2', 'numeric').doc;
		const question = doc.blocks
			.find((b) => b.block_id === 'L1_B3_poznej')!
			.steps.find((s) => s.id === 's2')!.question!;
		expect(question.options).toBeUndefined();
	});
});

const question = (doc: CourseV2) =>
	doc.blocks.find((b) => b.block_id === 'L1_B3_poznej')!.steps.find((s) => s.id === 's2')!
		.question!;
const correctIds = (doc: CourseV2) =>
	question(doc)
		.options!.filter((o) => o.is_correct)
		.map((o) => o.id);

describe('which answers are right', () => {
	it('seeds true/false with one correct when the first answer was wrong', () => {
		const wrongFirst = markCorrect(base(), 'L1_B3_poznej', 's2', 'b').doc;
		const doc = setQuestionType(wrongFirst, 'L1_B3_poznej', 's2', 'true_false').doc;
		expect(correctIds(doc)).toEqual(['false']);
	});

	it('makes the clicked answer the only right one where the pupil picks one', () => {
		const doc = markCorrect(base(), 'L1_B3_poznej', 's2', 'c').doc;
		expect(correctIds(doc)).toEqual(['c']);
	});

	it('leaves exactly one right answer even when an import had several', () => {
		const several = setField(
			base(),
			{ blockId: 'L1_B3_poznej', stepId: 's2', optionId: 'b', field: 'is_correct' },
			true
		).doc;
		expect(correctIds(markCorrect(several, 'L1_B3_poznej', 's2', 'a').doc)).toEqual(['a']);
	});

	it('is no edit to click the only right answer', () => {
		const doc = base();
		expect(markCorrect(doc, 'L1_B3_poznej', 's2', 'a').doc).toBe(doc);
	});

	it('toggles where several may be picked, but keeps the last right one', () => {
		let doc = setAllowMultiple(base(), 'L1_B3_poznej', 's2', true).doc;
		doc = markCorrect(doc, 'L1_B3_poznej', 's2', 'c').doc;
		expect(correctIds(doc)).toEqual(['a', 'c']);
		doc = markCorrect(doc, 'L1_B3_poznej', 's2', 'a').doc;
		expect(correctIds(doc)).toEqual(['c']);
		expect(markCorrect(doc, 'L1_B3_poznej', 's2', 'c').doc).toBe(doc);
	});

	it('keeps the first right answer when several are no longer allowed', () => {
		let doc = setAllowMultiple(base(), 'L1_B3_poznej', 's2', true).doc;
		doc = markCorrect(doc, 'L1_B3_poznej', 's2', 'd').doc;
		doc = markCorrect(doc, 'L1_B3_poznej', 's2', 'b').doc;
		doc = markCorrect(doc, 'L1_B3_poznej', 's2', 'a').doc;
		expect(correctIds(doc)).toEqual(['b', 'd']);
		doc = setAllowMultiple(doc, 'L1_B3_poznej', 's2', false).doc;
		expect(correctIds(doc)).toEqual(['b']);
		expect(question(doc)).not.toHaveProperty('allow_multiple');
	});
});

describe('moving a block between lessons', () => {
	it('keeps its per-lesson presentation and renumbers both lessons', () => {
		let doc = base();
		doc = {
			...doc,
			lessons: [...doc.lessons, { lesson_id: 'L2', name: 'Druhá', order: 2, blocks: [] }]
		};
		doc = moveBlockToLesson(doc, 'L1_B2_casti', 'L1_INTRO', 'L2').doc;

		expect(doc.lessons[0].blocks.map((b) => b.block_id)).toEqual(['L1_B1_uvod', 'L1_B3_poznej']);
		expect(doc.lessons[1].blocks[0]).toEqual({
			block_id: 'L1_B2_casti',
			order: 1,
			bg_color: '#FFF7E6'
		});
		expectOrderIsDense(doc);
	});

	it('puts the card at the given place in the target lesson', () => {
		let doc = addLesson(base(), 'Druhá').doc;
		const target = doc.lessons.at(-1)!.lesson_id;
		doc = bindBlock(doc, target, 'L1_B1_uvod').doc;
		doc = bindBlock(doc, target, 'L1_B3_poznej').doc;
		doc = moveBlockToLesson(doc, 'L1_B2_casti', 'L1_INTRO', target, 1).doc;

		expect(doc.lessons.at(-1)!.blocks.map((b) => b.block_id)).toEqual([
			'L1_B1_uvod',
			'L1_B2_casti',
			'L1_B3_poznej'
		]);
		expectOrderIsDense(doc);
	});

	it('does not list a card twice when the target lesson already has it', () => {
		let doc = base();
		doc = addLesson(doc, 'Druhá').doc;
		const target = doc.lessons.at(-1)!.lesson_id;
		doc = bindBlock(doc, target, 'L1_B2_casti').doc;
		doc = moveBlockToLesson(doc, 'L1_B2_casti', 'L1_INTRO', target).doc;

		expect(doc.lessons[0].blocks.map((b) => b.block_id)).not.toContain('L1_B2_casti');
		expect(doc.lessons.at(-1)!.blocks.map((b) => b.block_id)).toEqual(['L1_B2_casti']);
		expectOrderIsDense(doc);
	});

	it('changes nothing when the card is dropped on its own lesson', () => {
		const doc = base();
		expect(moveBlockToLesson(doc, 'L1_B2_casti', 'L1_INTRO', 'L1_INTRO').doc).toBe(doc);
	});
});

// ─────────────────────────────── property test ───────────────────────────────

/** Small deterministic PRNG, so a failure is reproducible from its seed. */
function rng(seed: number) {
	let state = seed >>> 0;
	return () => {
		state = (state * 1664525 + 1013904223) >>> 0;
		return state / 0x100000000;
	};
}

describe('random command sequences keep the invariants', () => {
	const seeds = Array.from({ length: 40 }, (_, i) => i + 1);

	it.each(seeds)('seed %i', (seed) => {
		const random = rng(seed);
		const pick = <T>(xs: T[]): T | undefined =>
			xs.length === 0 ? undefined : xs[Math.floor(random() * xs.length)];

		let doc = base();
		const reserved = reservations();
		reserved.record(doc);

		// An id, once handed out, belongs to that thing for the rest of the session —
		// even after it is deleted. Reusing one would silently inherit a student's
		// completion state, practice card and saved answers (§3 invariants 1 and 2).
		const stepIdentity = new Map<string, string>();
		const observe = (d: CourseV2) => {
			for (const block of d.blocks) {
				for (const step of block.steps) {
					const key = stepReservation(block.block_id, step.id);
					const identity = JSON.stringify([step.type, step.content ?? null]);
					const known = stepIdentity.get(key);
					if (known === undefined) stepIdentity.set(key, identity);
					else expect(identity, `${key} was handed to a different step`).toBe(known);
				}
			}
			reserved.record(d);
		};
		observe(doc);

		for (let i = 0; i < 60; i++) {
			const lesson = pick(doc.lessons);
			const block = pick(doc.blocks);
			const operation = Math.floor(random() * 10);

			try {
				switch (operation) {
					case 0:
						if (lesson)
							doc = addBlock(
								doc,
								lesson.lesson_id,
								random() < 0.5 ? 'display' : 'question',
								undefined,
								reserved.value
							).doc;
						break;
					case 1:
						if (block)
							doc = duplicateBlock(doc, block.block_id, lesson?.lesson_id, reserved.value).doc;
						break;
					case 2: {
						if (!block) break;
						const repairs: Repair[] = planDeleteBlock(doc, block.block_id).map((reference) => ({
							reference,
							action: 'clear'
						}));
						doc = deleteBlock(doc, block.block_id, repairs).doc;
						break;
					}
					case 3:
						if (block)
							doc = addStep(
								doc,
								block.block_id,
								random() < 0.5 ? 'text' : 'question',
								undefined,
								reserved.value
							).doc;
						break;
					case 4: {
						if (!block) break;
						const step = pick(block.steps);
						if (step) doc = duplicateStep(doc, block.block_id, step.id, reserved.value).doc;
						break;
					}
					case 5: {
						if (!block) break;
						const step = pick(block.steps);
						if (!step) break;
						const repairs: Repair[] = planDeleteStep(doc, block.block_id, step.id).map(
							(reference) => ({
								reference,
								action: 'clear'
							})
						);
						doc = deleteStep(doc, block.block_id, step.id, repairs).doc;
						break;
					}
					case 6: {
						if (!block) break;
						const ids = block.steps.map((s) => s.id).sort(() => random() - 0.5);
						doc = reorderSteps(doc, block.block_id, ids).doc;
						break;
					}
					case 7: {
						if (!lesson) break;
						const ids = lesson.blocks.map((b) => b.block_id).sort(() => random() - 0.5);
						doc = reorderBindings(doc, lesson.lesson_id, ids).doc;
						break;
					}
					case 8: {
						if (!lesson || !block) break;
						const bound = lesson.blocks.some((b) => b.block_id === block.block_id);
						doc = bound
							? unbindBlock(doc, lesson.lesson_id, block.block_id).doc
							: bindBlock(doc, lesson.lesson_id, block.block_id).doc;
						break;
					}
					case 9: {
						if (!block) break;
						const step = pick(block.steps.filter((s) => s.question !== undefined));
						if (step) doc = addOption(doc, block.block_id, step.id).doc;
						break;
					}
				}
			} catch (error) {
				// A command may legitimately refuse (deleting a block that a repair plan
				// did not cover because the document moved on). It must never corrupt.
				expect(error).toBeInstanceOf(CommandError);
			}

			expectUniqueIds(doc);
			expectNoDanglingGoTo(doc);
			expectOrderIsDense(doc);
			observe(doc);
		}
	});
});

describe('knowledge vector: many topics', () => {
	const DIMENSIONS = 35;
	const naming = (index: number) => ({
		domain: `D${index}`,
		construct: `C${index}`,
		subconstruct: `N${index} téma`
	});
	const base = (): CourseV2 => ({
		export_type: 'course_v2',
		course_id: 'C',
		lessons: [{ lesson_id: 'L1', blocks: [{ block_id: 'B1', order: 1 }] }],
		blocks: [{ block_id: 'B1', type: 'question', steps: [] }]
	});
	const gpfOf = (doc: CourseV2) => doc.blocks[0].gpf;

	it('carries more than one topic at a time', () => {
		const { doc } = setTopics(
			base(),
			'B1',
			[
				{ dimensionIndex: 2, relation: 2, elo: 4.5 },
				{ dimensionIndex: 7, relation: 1, elo: 7 }
			],
			DIMENSIONS,
			naming
		);
		expect(gpfOf(doc)?.relation_vector?.[2]).toBe(2);
		expect(gpfOf(doc)?.relation_vector?.[7]).toBe(1);
		expect(gpfOf(doc)?.elo_vector?.[2]).toBe(4.5);
		expect(gpfOf(doc)?.elo_vector?.[7]).toBe(7);
	});

	it('gives every live relation a difficulty, or the engine ignores it', () => {
		// EloEngine.updateTask skips any dimension whose elo is null or <= 0, so a
		// relation without a difficulty is a card that measures nothing.
		const { doc } = setTopics(
			base(),
			'B1',
			[{ dimensionIndex: 3, relation: 2, elo: 6 }],
			DIMENSIONS,
			naming
		);
		const relation = gpfOf(doc)?.relation_vector ?? [];
		const elo = gpfOf(doc)?.elo_vector ?? [];
		relation.forEach((value, index) => {
			if (value > 0) expect(elo[index]).toBeGreaterThan(0);
		});
	});

	it('names the card after its strongest topic, not the last one picked', () => {
		const { doc } = setTopics(
			base(),
			'B1',
			[
				{ dimensionIndex: 9, relation: 1, elo: 6 },
				{ dimensionIndex: 4, relation: 2, elo: 6 }
			],
			DIMENSIONS,
			naming
		);
		expect(gpfOf(doc)?.subconstruct).toBe('N4 téma');
	});

	it('never lets the classification drift from the vector', () => {
		// The old picker rewrote the name but left the previous topic's 2 behind, so
		// a card claimed one subconstruct and trained two.
		let doc = setTopics(
			base(),
			'B1',
			[{ dimensionIndex: 2, relation: 2, elo: 6 }],
			DIMENSIONS,
			naming
		).doc;
		doc = setTopics(
			doc,
			'B1',
			[{ dimensionIndex: 5, relation: 2, elo: 6 }],
			DIMENSIONS,
			naming
		).doc;

		expect(gpfOf(doc)?.subconstruct).toBe('N5 téma');
		expect(gpfOf(doc)?.relation_vector?.[2]).toBe(0);
		expect(gpfOf(doc)?.relation_vector?.[5]).toBe(2);
	});

	it('clears the classification when the last topic is removed', () => {
		let doc = setTopics(
			base(),
			'B1',
			[{ dimensionIndex: 2, relation: 2, elo: 6 }],
			DIMENSIONS,
			naming
		).doc;
		doc = setTopics(doc, 'B1', [], DIMENSIONS, naming).doc;

		expect(gpfOf(doc)?.subconstruct).toBeUndefined();
		expect(gpfOf(doc)?.domain).toBeUndefined();
		expect(gpfOf(doc)?.relation_vector).toBeUndefined();
		expect(gpfOf(doc)?.elo_vector).toBeUndefined();
	});

	it('keeps a difficulty the author tuned on a dimension they did not touch', () => {
		let doc = setTopics(
			base(),
			'B1',
			[
				{ dimensionIndex: 2, relation: 2, elo: 8.5 },
				{ dimensionIndex: 6, relation: 1, elo: 3 }
			],
			DIMENSIONS,
			naming
		).doc;
		doc = setTopics(
			doc,
			'B1',
			[{ dimensionIndex: 2, relation: 2, elo: 8.5 }],
			DIMENSIONS,
			naming
		).doc;
		expect(gpfOf(doc)?.elo_vector?.[2]).toBe(8.5);
		expect(gpfOf(doc)?.relation_vector?.[6]).toBe(0);
	});

	it('round-trips through blockTopics', () => {
		const topics = [
			{ dimensionIndex: 1, relation: 2 as const, elo: 5 },
			{ dimensionIndex: 8, relation: 1 as const, elo: 7.5 }
		];
		const { doc } = setTopics(base(), 'B1', topics, DIMENSIONS, naming);
		expect(blockTopics(doc.blocks[0])).toEqual(topics);
	});
});

describe('repairing a binding never binds one card twice', () => {
	/**
	 * Deleting a card that a lesson holds, and redirecting its binding to a card the
	 * same lesson already holds, used to rewrite the id in place and leave two
	 * bindings for one card. Nothing catches it afterwards: §14's uniqueness check
	 * reads `blocks[]`, not `lessons[].blocks`, so the course still exported clean
	 * while the student walked the same card twice.
	 */
	const twoCardLesson = (): CourseV2 =>
		({
			export_type: 'course_v2',
			course_id: 'C',
			version: 1,
			name: 'Kurz',
			lessons: [
				{
					lesson_id: 'L1',
					version: 1,
					name: 'Lekce',
					order: 1,
					blocks: [
						{ block_id: 'A', order: 1 },
						{ block_id: 'B', order: 2 }
					]
				}
			],
			blocks: [
				{
					export_type: 'block_v2',
					block_id: 'A',
					version: 1,
					type: 'display',
					steps: [{ id: 's1', type: 'text', order: 1, content: 'Ano' }]
				},
				{
					export_type: 'block_v2',
					block_id: 'B',
					version: 1,
					type: 'display',
					steps: [{ id: 's1', type: 'text', order: 1, content: 'Ne' }]
				}
			]
		}) as CourseV2;

	it('drops the binding instead of duplicating the card it points at', () => {
		const doc = twoCardLesson();
		const repairs = planDeleteBlock(doc, 'B').map((reference) => ({
			reference,
			action: 'redirect' as const,
			to: 'A'
		}));
		const next = deleteBlock(doc, 'B', repairs).doc;
		const bound = next.lessons[0].blocks.map((b) => b.block_id);
		expect(bound).toEqual(['A']);
		expect(next.lessons[0].blocks[0].order).toBe(1);
	});

	it('still renames the binding when the target is not already in the lesson', () => {
		const doc = twoCardLesson();
		doc.blocks.push({
			export_type: 'block_v2',
			block_id: 'C',
			version: 1,
			type: 'display',
			steps: [{ id: 's1', type: 'text', order: 1, content: 'Třetí' }]
		} as never);
		const repairs = planDeleteBlock(doc, 'B').map((reference) => ({
			reference,
			action: 'redirect' as const,
			to: 'C'
		}));
		const next = deleteBlock(doc, 'B', repairs).doc;
		expect(next.lessons[0].blocks.map((b) => b.block_id)).toEqual(['A', 'C']);
	});
});

describe('a lesson without a name is never called by its id', () => {
	const unnamed = () => {
		const doc = base();
		const lessons = doc.lessons.map((l, i) => (i === 0 ? { ...l, name: undefined } : l));
		return { doc: { ...doc, lessons }, lessonId: doc.lessons[0].lesson_id };
	};

	it('the undo description of deleting it says "Lekce 1"', () => {
		const { doc, lessonId } = unnamed();
		const description = deleteLesson(doc, lessonId).description;
		expect(description).toBe('Smazána lekce „Lekce 1“');
		expect(description).not.toContain(lessonId);
	});

	it('so does duplicating it, and the copy is called by the same name, not by an id', () => {
		const { doc, lessonId } = unnamed();
		const result = duplicateLesson(doc, lessonId);
		expect(result.description).toBe(
			'Duplikována lekce „Lekce 1“ i s kopiemi karet, mimo opakování'
		);
		expect(result.doc.lessons[1].name).toBe('Lekce 1 (kopie)');
	});

	it('a name of only spaces counts as none', () => {
		const { doc, lessonId } = unnamed();
		const blank = {
			...doc,
			lessons: doc.lessons.map((l, i) => (i === 0 ? { ...l, name: '  ' } : l))
		};
		expect(deleteLesson(blank, lessonId).description).toBe('Smazána lekce „Lekce 1“');
	});
});

describe('deleting a lesson', () => {
	const three = () => {
		const doc = base();
		const lesson = (id: string) => ({ lesson_id: id, version: 1, name: id, blocks: [] });
		return { ...doc, lessons: [doc.lessons[0], lesson('B'), lesson('C')] };
	};

	it('points at the next lesson, else the previous, and at none when it was the only one', () => {
		const doc = three();
		expect(deleteLesson(doc, doc.lessons[0].lesson_id).ref).toEqual({ lessonId: 'B' });
		expect(deleteLesson(doc, 'B').ref).toEqual({ lessonId: 'C' });
		expect(deleteLesson(doc, 'C').ref).toEqual({ lessonId: 'B' });
		const only = { ...doc, lessons: [doc.lessons[0]] };
		expect(deleteLesson(only, only.lessons[0].lesson_id).ref).toBeUndefined();
	});

	it('keeps the lesson’s cards in the course', () => {
		const doc = three();
		const next = deleteLesson(doc, doc.lessons[0].lesson_id).doc;
		expect(next.blocks).toBe(doc.blocks);
		expect(next.lessons.map((l) => l.order)).toEqual([1, 2]);
	});
});

// ──────────────────── reactive documents ────────────────────

/** What a Svelte `$state` document is to a command: every object behind a Proxy. */
function reactive<T>(value: T): T {
	if (typeof value !== 'object' || value === null) return value;
	return new Proxy(value as object, {
		get: (target, key, receiver) => reactive(Reflect.get(target, key, receiver))
	}) as T;
}

describe('commands on a reactive (Proxy) document', () => {
	it('structuredClone really cannot copy it, which is what broke Duplikovat krok', () => {
		expect(() => structuredClone(reactive({ a: 1 }))).toThrow();
	});

	it('duplicateStep copies a step it was handed through a Proxy, independently', () => {
		const doc = reactive(base());
		const block = doc.blocks.find((b) => b.steps.length > 0)!;
		const source = block.steps[0];
		const result = duplicateStep(doc, block.block_id, source.id);
		const updated = result.doc.blocks.find((b) => b.block_id === block.block_id)!;
		expect(updated.steps).toHaveLength(block.steps.length + 1);
		const copy = updated.steps.find((s) => s.id === result.ref!.stepId)!;
		expect(copy.id).not.toBe(source.id);
		expect({ ...copy, id: source.id, order: source.order }).toEqual(
			JSON.parse(JSON.stringify({ ...source }))
		);
		copy.content = 'změněno';
		expect(source.content).not.toBe('změněno');
	});
});

describe('moveLesson and moveStep', () => {
	it('moves a lesson one place and renumbers order', () => {
		const doc = addLesson(base(), 'Druhá').doc;
		const ids = doc.lessons.map((l) => l.lesson_id);
		expect(ids.length).toBeGreaterThan(1);
		const down = moveLesson(doc, ids[0], 1).doc;
		expect(down.lessons.map((l) => l.lesson_id).slice(0, 2)).toEqual([ids[1], ids[0]]);
		expect(down.lessons.map((l) => l.order)).toEqual(down.lessons.map((_, i) => i + 1));
		expect(moveLesson(down, ids[0], -1).doc.lessons.map((l) => l.lesson_id)).toEqual(ids);
	});

	it('leaves the document alone for a lesson at either edge', () => {
		const doc = addLesson(base(), 'Druhá').doc;
		expect(moveLesson(doc, doc.lessons[0].lesson_id, -1).doc).toBe(doc);
		expect(moveLesson(doc, doc.lessons[doc.lessons.length - 1].lesson_id, 1).doc).toBe(doc);
	});

	it('moves a step one place without touching ids', () => {
		const doc = base();
		const block = doc.blocks.find((b) => b.steps.length > 1)!;
		const ids = block.steps.map((s) => s.id);
		const moved = moveStep(doc, block.block_id, ids[0], 1).doc;
		const after = moved.blocks.find((b) => b.block_id === block.block_id)!;
		expect(after.steps.map((s) => s.id).slice(0, 2)).toEqual([ids[1], ids[0]]);
		expect(after.steps.map((s) => s.order)).toEqual(after.steps.map((_, i) => i + 1));
	});

	it('leaves the document alone for a step at either edge', () => {
		const doc = base();
		const block = doc.blocks.find((b) => b.steps.length > 1)!;
		expect(moveStep(doc, block.block_id, block.steps[0].id, -1).doc).toBe(doc);
		expect(moveStep(doc, block.block_id, block.steps[block.steps.length - 1].id, 1).doc).toBe(doc);
	});
});
describe('removeImageReferences', () => {
	it('matches image by direct URL, relative path, or filename ID', () => {
		const id = '12345678-1234-1234-1234-123456789abc-obrazek.png';
		const fullUrl = `https://example.com/images/file/${id}`;
		const relUrl = `/images/file/${id}`;

		expect(isImageReference(fullUrl, id)).toBe(true);
		expect(isImageReference(relUrl, id)).toBe(true);
		expect(isImageReference(id, id)).toBe(true);
		expect(isImageReference(`http://localhost:5178/images/file/${id}?v=1`, id)).toBe(true);
		expect(isImageReference('https://example.com/other.png', id)).toBe(false);
		expect(isImageReference('', id)).toBe(false);
		expect(isImageReference(undefined, id)).toBe(false);
	});

	it('clears image references from image step, leaving empty image object', () => {
		const doc = base();
		const id = '12345678-1234-1234-1234-123456789abc-fotka.png';
		const url = `http://localhost:5178/images/file/${id}`;

		doc.blocks[0].steps.push({
			id: 'step_img',
			type: 'image',
			image: { url, alt: 'Popis' }
		});

		const result = removeImageReferences(doc, id, url);
		const step = result.doc.blocks[0].steps.find((s) => s.id === 'step_img')!;
		expect(step.image).toEqual({ url: '', alt: '' });
	});

	it('removes image references from text steps, course/lesson headers, and question feedback', () => {
		const doc = base();
		const id = '12345678-1234-1234-1234-123456789abc-diagram.png';
		const url = `http://localhost:5178/images/file/${id}`;

		doc.header_image = { url, alt: 'Kurz' };
		doc.lessons[0].header_image = { url, alt: 'Lekce' };
		doc.lessons[0].blocks[0].bg_image = url;
		doc.blocks[0].steps[0].image = { url, alt: 'Textový krok s obrázkem' };

		doc.blocks[0].steps.push({
			id: 'step_q',
			type: 'question',
			question: {
				type: 'multiple_choice',
				solution: 'řešení',
				solution_image: { url, alt: 'Řešení' },
				options: [{ id: 'opt1', text: 'Možnost', feedback_image: { url, alt: 'Feedback' } }]
			}
		});

		const result = removeImageReferences(doc, id, url);
		expect(result.doc.header_image).toBeUndefined();
		expect(result.doc.lessons[0].header_image).toBeUndefined();
		expect(result.doc.lessons[0].blocks[0].bg_image).toBeUndefined();
		expect(result.doc.blocks[0].steps[0].image).toBeUndefined();

		const qStep = result.doc.blocks[0].steps.find((s) => s.id === 'step_q')!;
		expect(qStep.question?.solution_image).toBeUndefined();
		expect(qStep.question?.options?.[0].feedback_image).toBeUndefined();
	});

	it('returns the same doc reference if no references were found', () => {
		const doc = base();
		const result = removeImageReferences(doc, 'nonexistent.png');
		expect(result.doc).toBe(doc);
	});

	it('takes a deleted picture out of the texts it was placed in, and leaves other pictures', () => {
		const doc = base();
		const id = '12345678-1234-1234-1234-123456789abc-diagram.png';
		const url = `https://editor.example/images/file/${id}`;
		const other = 'https://example.com/jiny.png';
		const step = doc.blocks[0].steps[0];
		step.content = `Před ![graf](${url}) po a ![jiný](${other}).`;
		step.hint = `![graf \\[1\\]](${url} "řekl \\"ano\\"")`;
		doc.blocks[0].steps.push({
			id: 'step_q',
			type: 'question',
			question: {
				type: 'multiple_choice',
				text: `Co ukazuje ![graf](${url})?`,
				solution: 'řešení',
				options: [{ id: 'opt1', text: 'Možnost', feedback: `Viz ![graf](${url})` }]
			}
		});

		expect(imageInUse(doc, id, url)).toBe(true);
		const result = removeImageReferences(doc, id, url).doc;
		expect(result.blocks[0].steps[0].content).toBe(`Před  po a ![jiný](${other}).`);
		expect(result.blocks[0].steps[0].hint).toBe('');
		const question = result.blocks[0].steps.find((s) => s.id === 'step_q')!.question!;
		expect(question.text).toBe('Co ukazuje ?');
		expect(question.options?.[0].feedback).toBe('Viz ');
		expect(imageInUse(result, id, url)).toBe(false);
		// The document it was asked about is not written to.
		expect(doc.blocks[0].steps[0].content).toContain(url);
	});

	it("takes a deleted picture out of the card's own hint and help", () => {
		const doc = base();
		const id = '12345678-1234-1234-1234-123456789abc-diagram.png';
		const url = `https://editor.example/images/file/${id}`;
		doc.blocks[0].hint = `Podívej se: ![graf](${url})`;
		doc.blocks[0].help = `![graf](${url}) a text`;

		expect(imageInUse(doc, id, url)).toBe(true);
		const result = removeImageReferences(doc, id, url).doc;
		expect(result.blocks[0].hint).toBe('Podívej se: ');
		expect(result.blocks[0].help).toBe(' a text');
		expect(imageInUse(result, id, url)).toBe(false);
	});
});

describe('appendPicture', () => {
	it('puts the picture at the end of the text the ref addresses, and nowhere else', () => {
		const doc = base();
		const [first, second] = doc.blocks;
		const ref = { blockId: first.block_id, stepId: first.steps[0].id, field: 'content' };
		const result = appendPicture(doc, ref, '/images/file/a.png', SNIFFED);
		expect(result.doc.blocks[0].steps[0].content).toBe(
			`${first.steps[0].content!.trimEnd()}\n\n![](/images/file/a.png)`
		);
		// The next card has a step with the same id.
		expect(second.steps[0].id).toBe(first.steps[0].id);
		expect(result.doc.blocks[1]).toBe(second);
		// The teacher is elsewhere by now, and stays there.
		expect(result.ref).toBeUndefined();
		expect(result.undoRef).toEqual(ref);
	});

	it('keeps an answer on its one line, and starts an empty text with the picture', () => {
		const doc = base();
		const block = doc.blocks.find((b) => b.steps.some((s) => s.question?.options?.length))!;
		const step = block.steps.find((s) => s.question?.options?.length)!;
		const option = step.question!.options![0];
		const at = { blockId: block.block_id, stepId: step.id };
		const answer = appendPicture(
			doc,
			{ ...at, optionId: option.id, field: 'text' },
			'a.png',
			INLINE
		).doc;
		const solution = appendPicture(
			setField(doc, { ...at, field: 'question.solution' }, undefined).doc,
			{ ...at, field: 'question.solution' },
			'a.png',
			SNIFFED
		).doc;
		const question = (d: CourseV2) =>
			d.blocks.find((b) => b.block_id === block.block_id)!.steps.find((s) => s.id === step.id)!
				.question!;
		expect(question(answer).options![0].text).toBe(`${option.text} ![](a.png)`);
		expect(question(solution).solution).toBe('![](a.png)');
	});

	it('keeps a plain text reading as it did, though the picture makes it Markdown', () => {
		const doc = base();
		const ref = { blockId: doc.blocks[0].block_id, stepId: doc.blocks[0].steps[0].id };
		doc.blocks[0].steps[0].content = 'Spočítej 2*3*4';
		const result = appendPicture(doc, { ...ref, field: 'content' }, 'a.png', SNIFFED).doc;
		expect(result.blocks[0].steps[0].content).toBe('Spočítej 2\\*3\\*4\n\n![](a.png)');
	});

	it('changes nothing when the step is gone', () => {
		const doc = base();
		const ref = { blockId: doc.blocks[0].block_id, stepId: 'nope', field: 'content' };
		expect(appendPicture(doc, ref, 'a.png', SNIFFED).doc).toBe(doc);
	});
});

describe('removeStepImage', () => {
	it('empties the picture of an image step, description included, and keeps the step', () => {
		const doc = base();
		const block = doc.blocks[0];
		block.steps.push({
			id: 'step_img',
			type: 'image',
			image: { url: 'https://x.cz/a.png', alt: 'A' }
		});
		const result = removeStepImage(doc, { blockId: block.block_id, stepId: 'step_img' });
		const step = result.doc.blocks[0].steps.find((s) => s.id === 'step_img')!;
		expect(step.image).toEqual({ url: '', alt: '' });
		expect(step.type).toBe('image');
	});
});
