/**
 * Commands — the only way the document changes (plan §4).
 *
 * Each command is a pure function `(doc, args) => CommandResult`: a new document,
 * the `Ref` the editor should select afterwards, and a Czech description for the
 * undo log. Keeping them pure is what makes the §3 invariants testable as properties
 * rather than hoped for.
 *
 * Deletion is deliberately two-step. `planDelete*` returns everything that points at
 * the target; `delete*` refuses to run until each of those pointers has a repair.
 * Deleting without repair is a bug, not a warning (§3 invariant 3).
 */
import { applyVisibility, visibilityOf, VISIBILITY_LABEL, type Visibility } from './versions';
import type {
	BlockStep,
	BlockV2,
	CourseV2,
	LessonBlockBinding,
	LessonV2,
	QuestionConfig,
	QuestionOption,
	StepType
} from './schema';
import type { Ref } from './ref';
import { canEditVisually, parseMarkdown, serializeMarkdown } from './markdown';
import { ALWAYS_MARKDOWN, text as textNode, type MarkdownDialect } from './markdown/doc';
import { lessonLabel } from './naming';
import { deepCopy } from './clone';
import { MEMBERS_KEY, membersOf } from './card-view';
import { ELO_BASELINE } from './skill-config';
import {
	buildIndex,
	isGoToKeyword,
	referencesToBlock,
	referencesToStep,
	type Reference
} from './index-doc';
import {
	duplicateBlockValue,
	newBlockId,
	newLessonId,
	nextBlockId,
	nextLessonId,
	nextOptionId,
	nextStepId,
	type Reservations
} from './ids';

export interface CommandResult {
	doc: CourseV2;
	/** Where the editor should put the selection after the change. */
	ref?: Ref;
	/**
	 * Where the selection goes when the change is undone, when not `ref`: a change that
	 * removed the thing that was selected puts it back there.
	 */
	undoRef?: Ref;
	/** Shown in the undo log, in Czech. */
	description: string;
	/** Set by the command that writes the AI's text (`authoring.ts`), and by no other. */
	origin?: 'ai';
}

export class CommandError extends Error {
	constructor(
		message: string,
		readonly ref?: Ref
	) {
		super(message);
		this.name = 'CommandError';
	}
}

// ───────────────────────────────── immutable helpers ─────────────────────────────────

const mapLesson = (doc: CourseV2, lessonId: string, fn: (l: LessonV2) => LessonV2): CourseV2 => ({
	...doc,
	lessons: doc.lessons.map((l) => (l.lesson_id === lessonId ? fn(l) : l))
});

const mapBlock = (doc: CourseV2, blockId: string, fn: (b: BlockV2) => BlockV2): CourseV2 => ({
	...doc,
	blocks: doc.blocks.map((b) => (b.block_id === blockId ? fn(b) : b))
});

const mapStep = (
	doc: CourseV2,
	blockId: string,
	stepId: string,
	fn: (s: BlockStep) => BlockStep
): CourseV2 =>
	mapBlock(doc, blockId, (block) => ({
		...block,
		steps: block.steps.map((s) => (s.id === stepId ? fn(s) : s))
	}));

const requireBlock = (doc: CourseV2, blockId: string): BlockV2 => {
	const block = doc.blocks.find((b) => b.block_id === blockId);
	if (block === undefined) throw new CommandError(`Karta „${blockId}“ v kurzu není.`, { blockId });
	return block;
};

const requireLesson = (doc: CourseV2, lessonId: string): LessonV2 => {
	const lesson = doc.lessons.find((l) => l.lesson_id === lessonId);
	if (lesson === undefined)
		throw new CommandError(`Lekce „${lessonId}“ v kurzu není.`, { lessonId });
	return lesson;
};

/** Rewrite `order` to match array position. Never touches ids (§3 invariant 2). */
const renumberOrder = <T extends { order?: number }>(items: T[]): T[] =>
	items.map((item, i) => ({ ...item, order: i + 1 }));

/**
 * Whether a reorder left every item where it was. A drag dropped where it started
 * is not an edit: it must not leave an undo entry behind or mark the course dirty,
 * and renumbering would still "change" an imported file whose `order` has gaps.
 */
const sameSequence = <T>(before: readonly T[], after: readonly T[]): boolean =>
	before.length === after.length && before.every((item, i) => item === after[i]);

// ──────────────────────────────────── generic field ────────────────────────────────────

const ID_FIELDS = new Set(['course_id', 'lesson_id', 'block_id', 'id']);

/**
 * Set one field, addressed by `Ref`. `ref.field` may be a dotted path inside the
 * addressed node, e.g. `gpf.relation_vector` or `question.solution`.
 *
 * Ids are refused: renaming one has to rewrite every reference, which is what
 * `renameBlock` / `renameLesson` / `renameStep` are for.
 */
export function setField(doc: CourseV2, ref: Ref, value: unknown): CommandResult {
	const field = ref.field;
	if (field === undefined) throw new CommandError('Chybí název pole.', ref);
	const head = field.split('.')[0];
	if (ID_FIELDS.has(head) && field === head) {
		throw new CommandError(
			`Pole „${field}“ je identifikátor — použij přejmenování, aby se přepsaly i všechny odkazy.`,
			ref
		);
	}

	const apply = <T extends object>(node: T): T => deepSet(node, field.split('.'), value) as T;
	return { doc: mapAt(doc, ref, apply), ref, description: `Změna pole ${field}` };
}

/** The node a ref addresses, whatever its level, changed by `apply`. */
function mapAt(doc: CourseV2, ref: Ref, apply: <T extends object>(node: T) => T): CourseV2 {
	if (ref.optionId !== undefined && ref.blockId !== undefined && ref.stepId !== undefined)
		return mapOption(doc, ref.blockId, ref.stepId, ref.optionId, apply);
	if (ref.stepId !== undefined && ref.blockId !== undefined)
		return mapStep(doc, ref.blockId, ref.stepId, apply);
	if (ref.lessonId !== undefined && ref.blockId !== undefined)
		return mapLesson(doc, ref.lessonId, (lesson) => ({
			...lesson,
			blocks: lesson.blocks.map((b) => (b.block_id === ref.blockId ? apply(b) : b))
		}));
	if (ref.blockId !== undefined) return mapBlock(doc, ref.blockId, apply);
	if (ref.lessonId !== undefined) return mapLesson(doc, ref.lessonId, apply);
	return apply(doc);
}

/**
 * A picture at the end of the text `ref` addresses: for one whose upload ended after the
 * teacher had left the field it was pasted into. The document comes back as it is when
 * that text's place is gone.
 */
export function appendPicture(
	doc: CourseV2,
	ref: Ref & { field: string },
	src: string,
	dialect: MarkdownDialect
): CommandResult {
	const path = ref.field.split('.');
	let placed = false;
	const next = mapAt(doc, ref, (node) => {
		placed = true;
		const text = path.reduce<unknown>(
			(at, key) => (at as Record<string, unknown> | undefined)?.[key],
			node
		);
		return deepSet(
			node,
			path,
			withPicture(typeof text === 'string' ? text : '', src, dialect)
		) as typeof node;
	});
	// The teacher is somewhere else and stays there; an undo shows them what it took back.
	return { doc: placed ? next : doc, undoRef: ref, description: 'Obrázek vložen' };
}

/**
 * Written the way the visual editor writes it, because a picture turns a plain text into
 * Markdown and `2*3*4` then has to be escaped. A text that editor cannot hold is left as
 * it is, with the picture after it.
 */
function withPicture(before: string, src: string, dialect: MarkdownDialect): string {
	const picture = `![](${src})`;
	if (before.trim() === '') return picture;
	if (!canEditVisually(before, dialect))
		return `${before.trimEnd()}${dialect.inline ? ' ' : '\n\n'}${picture}`;
	const root = parseMarkdown(before, dialect).doc;
	const [image] = parseMarkdown(picture, ALWAYS_MARKDOWN).doc.content ?? [];
	const blocks = root.content ?? [];
	const last = blocks.at(-1);
	const content =
		dialect.inline && last !== undefined
			? [
					...blocks.slice(0, -1),
					{ ...last, content: [...(last.content ?? []), textNode(' '), ...(image.content ?? [])] }
				]
			: [...blocks, image];
	return serializeMarkdown({ ...root, content }, dialect);
}

function mapOption(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	optionId: string,
	fn: (o: QuestionOption) => QuestionOption
): CourseV2 {
	return mapStep(doc, blockId, stepId, (step) => {
		if (step.question === undefined) return step;
		return {
			...step,
			question: {
				...step.question,
				options: (step.question.options ?? []).map((o) => (o.id === optionId ? fn(o) : o))
			}
		};
	});
}

/** Immutable set along a dotted path. `undefined` deletes the key. */
function deepSet(node: object, path: string[], value: unknown): object {
	const [head, ...rest] = path;
	if (rest.length === 0) {
		const next = { ...(node as Record<string, unknown>) };
		if (value === undefined) delete next[head];
		else next[head] = value;
		return next;
	}
	const child = (node as Record<string, unknown>)[head];
	const childObject = typeof child === 'object' && child !== null ? (child as object) : {};
	return { ...(node as Record<string, unknown>), [head]: deepSet(childObject, rest, value) };
}

// ──────────────────────────────────────── lessons ────────────────────────────────────────

export const DEFAULT_LESSON_NAME = 'Nová lekce';

/**
 * "Nová lekce", then "Nová lekce 2", "Nová lekce 3" …
 *
 * The number comes from the names already in the course, never from
 * `doc.lessons.length`: a course whose lessons are called "Úvod" and "Fotosyntéza"
 * has no "Nová lekce" in it, so the next one is "Nová lekce" and not "Nová lekce 3".
 * The point of the suffix is to tell the placeholder names apart in the sidebar —
 * numbering the ones that are already named would be noise, and would also drift
 * the moment a lesson is renamed or deleted.
 *
 * It is a suggestion, not an identity: two lessons may end up with the same name
 * after a rename and nothing in the format minds, because a lesson is keyed by
 * `lesson_id`.
 */
export function nextDefaultLessonName(doc: CourseV2, base = DEFAULT_LESSON_NAME): string {
	const taken = new Set(doc.lessons.map((lesson) => (lesson.name ?? '').trim()));
	if (!taken.has(base)) return base;
	for (let n = 2; ; n++) {
		const candidate = `${base} ${n}`;
		if (!taken.has(candidate)) return candidate;
	}
}

/**
 * `name` stays optional and an explicit one still wins — the import path and the
 * tests name lessons themselves. Only the *default* is derived.
 */
export function addLesson(doc: CourseV2, name?: string, reserved?: Reservations): CommandResult {
	const lessonId = newLessonId(doc, reserved);
	const lessonName = name ?? nextDefaultLessonName(doc);
	const lesson: LessonV2 = {
		lesson_id: lessonId,
		version: 1,
		name: lessonName,
		order: doc.lessons.length + 1,
		blocks: []
	};
	return {
		doc: { ...doc, lessons: renumberOrder([...doc.lessons, lesson]) },
		ref: { lessonId },
		description: `Přidána lekce „${lessonName}“`
	};
}

/** Rewrite a block's cross-block `go_to` targets and prerequisite blocks. */
function retargetBlockRefs(block: BlockV2, to: (value: string) => string): BlockV2 {
	const steps = block.steps.map((step) => {
		const options = step.question?.options;
		if (options === undefined) return step;
		return {
			...step,
			question: {
				...step.question!,
				options: options.map((o) =>
					typeof o.go_to === 'string' && !isGoToKeyword(o.go_to) ? { ...o, go_to: to(o.go_to) } : o
				)
			}
		};
	});
	const rules = block.learning?.prerequisites;
	const learning =
		rules === undefined
			? block.learning
			: {
					...block.learning!,
					prerequisites: rules.map((r) =>
						typeof r.block_id === 'string' ? { ...r, block_id: to(r.block_id) } : r
					)
				};
	return { ...block, steps, ...(learning === undefined ? {} : { learning }) };
}

export function duplicateLesson(
	doc: CourseV2,
	lessonId: string,
	reserved?: Reservations
): CommandResult {
	const lesson = requireLesson(doc, lessonId);
	const copyId = nextLessonId(lessonId, doc, reserved);
	// The duplicate owns copies of its cards (OPEN-PROBLEMS #4): editing it never changes
	// the original. A card bound twice in the lesson is copied once and bound twice, so
	// sharing *inside* the lesson stays as it was.
	const copyOf = new Map<string, string>();
	const copies: BlockV2[] = [];
	/** Whether a copy lost a practice flag, so the description can say so. */
	let leftPractice = false;
	const unflag = <T extends { default_practice?: boolean }>(node: T): T => {
		const next = withoutPractice(node);
		if (next !== node) leftPractice = true;
		return next;
	};
	for (const binding of lesson.blocks) {
		if (copyOf.has(binding.block_id)) continue;
		const original = doc.blocks.find((b) => b.block_id === binding.block_id);
		if (original === undefined) continue; // dangling binding: kept as it is
		const id = nextBlockId(binding.block_id, { blocks: [...doc.blocks, ...copies] }, reserved);
		copyOf.set(binding.block_id, id);
		// A copy is not in daily practice: the pupil would get the same card twice there.
		// Its block, steps and bindings all lose the flag (`isPracticeBlock` reads each).
		const copy = unflag(duplicateBlockValue(original, id));
		copies.push({ ...copy, steps: copy.steps.map(unflag) });
	}
	// A jump or prerequisite from one copied card to another card of the lesson follows
	// the copies; one that leaves the lesson still points at the original.
	const follow = (value: string) => copyOf.get(value) ?? value;
	const blocks = copies.map((block) => retargetBlockRefs(block, follow));
	const copy: LessonV2 = {
		...lesson,
		lesson_id: copyId,
		name: `${lessonLabel(doc, lesson)} (kopie)`,
		blocks: lesson.blocks.map((binding) => {
			const copied = copyOf.get(binding.block_id);
			return copied === undefined ? binding : { ...unflag(binding), block_id: copied };
		})
	};
	const at = doc.lessons.findIndex((l) => l.lesson_id === lessonId);
	const lessons = [...doc.lessons];
	lessons.splice(at + 1, 0, copy);
	return {
		doc: { ...doc, blocks: [...doc.blocks, ...blocks], lessons: renumberOrder(lessons) },
		ref: { lessonId: copyId },
		description: `Duplikována lekce „${lessonLabel(doc, lesson)}“ i s kopiemi karet${leftPractice ? ', mimo opakování' : ''}`
	};
}

/**
 * The lesson goes with its bindings; its cards stay in the course, so a card held by
 * no other lesson is now in "Karty mimo lekce". `ref` is the neighbouring lesson (the
 * next, else the previous), for an editor that was on the deleted one.
 */
export function deleteLesson(doc: CourseV2, lessonId: string): CommandResult {
	const lesson = requireLesson(doc, lessonId);
	const at = doc.lessons.indexOf(lesson);
	const neighbour = doc.lessons[at + 1] ?? doc.lessons[at - 1];
	return {
		doc: { ...doc, lessons: renumberOrder(doc.lessons.filter((l) => l.lesson_id !== lessonId)) },
		ref: neighbour === undefined ? undefined : { lessonId: neighbour.lesson_id },
		description: `Smazána lekce „${lessonLabel(doc, lesson)}“`
	};
}

export function reorderLessons(doc: CourseV2, orderedIds: string[]): CommandResult {
	const byId = new Map(doc.lessons.map((l) => [l.lesson_id, l]));
	const reordered = orderedIds
		.map((id) => byId.get(id))
		.filter((l): l is LessonV2 => l !== undefined);
	for (const lesson of doc.lessons)
		if (!orderedIds.includes(lesson.lesson_id)) reordered.push(lesson);
	if (sameSequence(doc.lessons, reordered))
		return { doc, description: 'Pořadí lekcí se nezměnilo' };
	return {
		doc: { ...doc, lessons: renumberOrder(reordered) },
		description: 'Změněno pořadí lekcí'
	};
}

/**
 * Move a lesson one place up (`-1`) or down (`1`) — the button's version of a drag.
 * At either edge nothing moves and the same document comes back.
 */
export function moveLesson(doc: CourseV2, lessonId: string, delta: -1 | 1): CommandResult {
	requireLesson(doc, lessonId);
	const ids = doc.lessons.map((l) => l.lesson_id);
	const from = ids.indexOf(lessonId);
	const to = from + delta;
	if (to < 0 || to >= ids.length) return { doc, description: 'Pořadí lekcí se nezměnilo' };
	[ids[from], ids[to]] = [ids[to], ids[from]];
	return reorderLessons(doc, ids);
}

// ──────────────────────────────────────── bindings ────────────────────────────────────────

/** Bind an existing block into a lesson — the shared-block case (§5). */
export function bindBlock(
	doc: CourseV2,
	lessonId: string,
	blockId: string,
	at?: number
): CommandResult {
	const lesson = requireLesson(doc, lessonId);
	requireBlock(doc, blockId);
	// Repeated assignment is a no-op, preserving binding settings and undo history.
	if (lesson.blocks.some((binding) => binding.block_id === blockId)) {
		return { doc, ref: { lessonId, blockId }, description: 'Karta už je v této lekci' };
	}
	return {
		doc: mapLesson(doc, lessonId, (lesson) => {
			const bindings = [...lesson.blocks];
			const binding: LessonBlockBinding = { block_id: blockId, order: bindings.length + 1 };
			bindings.splice(at ?? bindings.length, 0, binding);
			return { ...lesson, blocks: renumberOrder(bindings) };
		}),
		ref: { lessonId, blockId },
		description: `Karta „${blockId}“ vložena do lekce „${lessonId}“`
	};
}

export function unbindBlock(doc: CourseV2, lessonId: string, blockId: string): CommandResult {
	return {
		doc: mapLesson(doc, lessonId, (lesson) => ({
			...lesson,
			blocks: renumberOrder(lesson.blocks.filter((b) => b.block_id !== blockId))
		})),
		description: `Karta „${blockId}“ odebrána z lekce „${lessonId}“`
	};
}

export function reorderBindings(
	doc: CourseV2,
	lessonId: string,
	orderedIds: string[]
): CommandResult {
	const lesson = requireLesson(doc, lessonId);
	const remaining = [...lesson.blocks];
	const reordered: LessonBlockBinding[] = [];
	for (const id of orderedIds) {
		const at = remaining.findIndex((b) => b.block_id === id);
		if (at >= 0) reordered.push(...remaining.splice(at, 1));
	}
	reordered.push(...remaining);
	if (sameSequence(lesson.blocks, reordered))
		return { doc, description: 'Pořadí karet se nezměnilo' };
	return {
		doc: mapLesson(doc, lessonId, (l) => ({ ...l, blocks: renumberOrder(reordered) })),
		description: 'Změněno pořadí karet v lekci'
	};
}

/**
 * Move a card one place up (`-1`) or down (`1`) in its lesson — the keyboard's
 * version of a drag. At either edge, or for a card the lesson does not hold, nothing
 * moves and the same document comes back, so it is not an edit. If the lesson binds
 * the same card twice, the first binding is the one that moves.
 */
export function moveBlockInLesson(
	doc: CourseV2,
	lessonId: string,
	blockId: string,
	delta: -1 | 1
): CommandResult {
	const lesson = requireLesson(doc, lessonId);
	const ids = lesson.blocks.map((b) => b.block_id);
	const from = ids.indexOf(blockId);
	const to = from + delta;
	if (from < 0 || to < 0 || to >= ids.length)
		return { doc, description: 'Pořadí karet se nezměnilo' };
	[ids[from], ids[to]] = [ids[to], ids[from]];
	return reorderBindings(doc, lessonId, ids);
}

/**
 * Move a block from one lesson to another, keeping its per-lesson presentation. A card
 * the target lesson already shows is only taken out of the first one: a lesson never
 * lists one card twice.
 */
export function moveBlockToLesson(
	doc: CourseV2,
	blockId: string,
	fromLessonId: string,
	toLessonId: string,
	at?: number
): CommandResult {
	const from = requireLesson(doc, fromLessonId);
	const to = requireLesson(doc, toLessonId);
	if (fromLessonId === toLessonId) return { doc, description: 'Karta už je v této lekci' };
	const binding = from.blocks.find((b) => b.block_id === blockId);
	if (binding === undefined) {
		throw new CommandError(`Karta „${blockId}“ v lekci „${fromLessonId}“ není.`, {
			lessonId: fromLessonId,
			blockId
		});
	}

	let next = mapLesson(doc, fromLessonId, (lesson) => ({
		...lesson,
		blocks: renumberOrder(lesson.blocks.filter((b) => b.block_id !== blockId))
	}));
	if (to.blocks.some((b) => b.block_id === blockId)) {
		return {
			doc: next,
			ref: { lessonId: toLessonId, blockId },
			description: `Karta „${blockId}“ odebrána z lekce „${fromLessonId}“`
		};
	}
	next = mapLesson(next, toLessonId, (lesson) => {
		const bindings = [...lesson.blocks];
		bindings.splice(at ?? bindings.length, 0, { ...binding });
		return { ...lesson, blocks: renumberOrder(bindings) };
	});

	return {
		doc: next,
		ref: { lessonId: toLessonId, blockId },
		description: `Karta „${blockId}“ přesunuta do lekce „${toLessonId}“`
	};
}

// ───────────────────────────────────────── blocks ─────────────────────────────────────────

/** `node` without its practice flag; the same object when it has none set. */
function withoutPractice<T extends { default_practice?: boolean }>(node: T): T {
	if (node.default_practice !== true) return node;
	const { default_practice: _flag, ...rest } = node;
	void _flag;
	return rest as T;
}

/**
 * Put a card into daily practice, or take it out (§11). A card is in practice when
 * the block, any of its steps or a lesson's binding of it says so
 * (`isPracticeBlock`), so switching it off clears all of them: clearing only the
 * block's own flag would leave the card in practice, and the switch that just went
 * off would be lying. Only a flag that is set is removed; nothing else is written.
 * Switching on flags the block, which is where the spec says new content sets it.
 */
export function setPractice(doc: CourseV2, blockId: string, on: boolean): CommandResult {
	requireBlock(doc, blockId);
	const ref: Ref = { blockId };
	if (on) {
		return {
			...setField(doc, { blockId, field: 'default_practice' }, true),
			ref,
			description: 'Karta zařazena do opakování'
		};
	}
	const cleared = withoutPractice;
	const each = <T>(items: T[], fn: (item: T) => T): T[] => {
		const next = items.map(fn);
		return next.some((item, i) => item !== items[i]) ? next : items;
	};
	const blocks = each(doc.blocks, (b) => {
		if (b.block_id !== blockId) return b;
		const own = cleared(b);
		const steps = each(own.steps, cleared);
		return steps === own.steps ? own : { ...own, steps };
	});
	const lessons = each(doc.lessons, (lesson) => {
		const bindings = each(lesson.blocks, (b) => (b.block_id === blockId ? cleared(b) : b));
		return bindings === lesson.blocks ? lesson : { ...lesson, blocks: bindings };
	});
	if (blocks === doc.blocks && lessons === doc.lessons) {
		return { doc, ref, description: 'Karta v opakování není' };
	}
	return {
		doc: { ...doc, blocks, lessons },
		ref,
		description: 'Karta vyřazena z opakování'
	};
}

/**
 * Add a block and bind it into a lesson. The block type follows from the card the
 * teacher chose to add; it is never edited as a raw field (plan §5, M4).
 *
 * Deliberately *not* given a default `name` the way `addLesson` is. A lesson has
 * nothing but its name in the tree, so an unnamed one is unreadable; a card has its
 * own first line, and the only case where several cards look alike is the few
 * seconds between adding them and typing into them. Writing "Karta 3" into the
 * document to cover that would put a title on every card an author never asked for,
 * would be exported, and would go stale the moment the card moved. `blockPreview`
 * takes the card's position instead and shows it only while the card is empty —
 * same legibility, nothing written.
 */
export function addBlock(
	doc: CourseV2,
	lessonId: string,
	type: BlockV2['type'],
	at?: number,
	reserved?: Reservations
): CommandResult {
	requireLesson(doc, lessonId);
	const blockId = newBlockId(doc, lessonId, reserved);
	const block: BlockV2 = {
		export_type: 'block_v2',
		block_id: blockId,
		version: 1,
		// No `status`: nothing in the app or the API reads a card's status, and a new
		// card carrying "draft" made every card open with a warning chip the teacher
		// had no way to clear. Whether a course is out is the course's business.
		type,
		steps:
			type === 'display'
				? [{ id: 's1', type: 'text', order: 1, content: '' }]
				: [{ id: 's1', type: 'question', order: 1, question: emptyQuestion() }]
	};
	if (doc.language !== undefined) block.language = doc.language;

	const withBlock: CourseV2 = { ...doc, blocks: [...doc.blocks, block] };
	const bound = bindBlock(withBlock, lessonId, blockId, at);
	return {
		doc: bound.doc,
		ref: { lessonId, blockId },
		description: `Přidána karta typu ${type}`
	};
}

const emptyQuestion = (): QuestionConfig => ({
	type: 'multiple_choice',
	show_answers: true,
	show_solution: true,
	options: [
		{ id: 'a', text: '', is_correct: true },
		{ id: 'b', text: '', is_correct: false }
	]
});

/**
 * §3 invariant 4 — the copy gets a fresh `block_id`, its step ids restart at `s1`,
 * and `go_to` targets that pointed inside the original are dropped.
 */
export function duplicateBlock(
	doc: CourseV2,
	blockId: string,
	lessonId?: string,
	reserved?: Reservations
): CommandResult {
	const block = requireBlock(doc, blockId);
	const copyId = nextBlockId(blockId, doc, reserved);
	const copy = duplicateBlockValue(block, copyId);

	let next: CourseV2 = { ...doc, blocks: [...doc.blocks, copy] };
	if (lessonId !== undefined) {
		const lesson = requireLesson(next, lessonId);
		const at = lesson.blocks.findIndex((b) => b.block_id === blockId);
		next = bindBlock(next, lessonId, copyId, at >= 0 ? at + 1 : undefined).doc;
	}
	return {
		doc: next,
		ref: { lessonId, blockId: copyId },
		description: `Duplikována karta „${blockId}“`
	};
}

/** Where a copied card or step came from: its course, and for a step its card. */
export interface CopiedFrom {
	courseId?: string;
	blockId?: string;
}

/**
 * Paste a card copied from this course or another one, after `afterBlockId` in the
 * lesson (at its end when that card isn't in it). The copy is a new card in every way
 * `duplicateBlock` makes one: a fresh id, steps from `s1`. A branch or prerequisite to
 * another card is kept only when the card came from this course and that card is still
 * here: another course's card ids name other cards, even when one happens to match.
 */
export function pasteBlock(
	doc: CourseV2,
	card: BlockV2,
	lessonId?: string,
	afterBlockId?: string,
	reserved?: Reservations,
	from: CopiedFrom = {}
): CommandResult {
	const copyId = nextBlockId(card.block_id, doc, reserved);
	// A copied block of a question card is its own card here, never a member of the
	// group it came from (`groups.ts`). The view's member list is the source's business.
	const {
		group: _group,
		[MEMBERS_KEY]: _members,
		...rest
	} = deepCopy(card) as BlockV2 & Record<string, unknown>;
	void _group;
	void _members;
	const copy = duplicateBlockValue(rest as BlockV2, copyId);

	const known = from.courseId === doc.course_id ? blockIdsOf(doc) : new Set<string>();
	const own = new Set(copy.steps.map((s) => s.id));
	copy.steps = copy.steps.map((step) => dropDanglingGoTo(step, own, known));
	const prerequisites = copy.learning?.prerequisites;
	if (prerequisites !== undefined) {
		copy.learning = {
			...copy.learning,
			prerequisites: prerequisites.filter((p) => p.block_id === undefined || known.has(p.block_id))
		};
	}

	let next: CourseV2 = { ...doc, blocks: [...doc.blocks, copy] };
	if (lessonId !== undefined) {
		const lesson = requireLesson(next, lessonId);
		const at = lesson.blocks.findIndex((b) => b.block_id === afterBlockId);
		next = bindBlock(next, lessonId, copyId, at >= 0 ? at + 1 : undefined).doc;
	}
	return { doc: next, ref: { lessonId, blockId: copyId }, description: 'Vložena karta' };
}

/** Every id a `go_to` or prerequisite here can name: cards, and the blocks behind them. */
function blockIdsOf(doc: CourseV2): Set<string> {
	const ids = new Set<string>();
	for (const block of doc.blocks) {
		ids.add(block.block_id);
		for (const m of membersOf(block) ?? []) ids.add(String(m));
	}
	return ids;
}

/** Drop option jumps to a step not in `steps` or a card not in `blocks`. */
function dropDanglingGoTo(step: BlockStep, steps: Set<string>, blocks: Set<string>): BlockStep {
	const options = step.question?.options;
	if (options === undefined) return step;
	const resolves = (to: string) => isGoToKeyword(to) || steps.has(to) || blocks.has(to);
	if (options.every((o) => typeof o.go_to !== 'string' || resolves(o.go_to))) return step;
	return {
		...step,
		question: {
			...step.question!,
			options: options.map((o) => {
				if (typeof o.go_to !== 'string' || resolves(o.go_to)) return o;
				const { go_to: _dropped, ...kept } = o;
				void _dropped;
				return kept as QuestionOption;
			})
		}
	};
}

/** Everything that would break if this block went away. */
export function planDeleteBlock(doc: CourseV2, blockId: string): Reference[] {
	const index = buildIndex(doc);
	return referencesToBlock(index, blockId);
}

export interface Repair {
	reference: Reference;
	/** `clear` removes the pointer; `redirect` rewrites it to `to`. */
	action: 'clear' | 'redirect';
	to?: string;
}

/**
 * Delete a block. Every inbound reference must be covered by a repair — a binding, a
 * cross-block `go_to`, or a prerequisite. Nothing is left dangling.
 */
export function deleteBlock(doc: CourseV2, blockId: string, repairs: Repair[] = []): CommandResult {
	requireBlock(doc, blockId);
	const outstanding = planDeleteBlock(doc, blockId).filter(
		(reference) => !repairs.some((r) => sameReference(r.reference, reference))
	);
	if (outstanding.length > 0) {
		throw new CommandError(
			`Na kartu „${blockId}“ odkazuje ${outstanding.length} míst(o) v kurzu. Nejdřív je přesměruj nebo zruš, jinak by žák uvízl.`,
			{ blockId }
		);
	}

	const repaired = applyRepairs(doc, repairs);
	return {
		doc: { ...repaired, blocks: repaired.blocks.filter((b) => b.block_id !== blockId) },
		description: `Smazána karta „${blockId}“`
	};
}

/** Rename a block and rewrite every pointer at it, so nothing dangles. */
export function renameBlock(
	doc: CourseV2,
	blockId: string,
	newBlockIdValue: string
): CommandResult {
	requireBlock(doc, blockId);
	if (doc.blocks.some((b) => b.block_id === newBlockIdValue)) {
		throw new CommandError(`Karta s id „${newBlockIdValue}“ už v kurzu je.`, { blockId });
	}

	const next: CourseV2 = {
		...doc,
		lessons: doc.lessons.map((lesson) => ({
			...lesson,
			blocks: lesson.blocks.map((b) =>
				b.block_id === blockId ? { ...b, block_id: newBlockIdValue } : b
			)
		})),
		blocks: doc.blocks.map((block) => {
			const renamed =
				block.block_id === blockId ? { ...block, block_id: newBlockIdValue } : { ...block };
			const prerequisites = renamed.learning?.prerequisites;
			if (prerequisites !== undefined) {
				renamed.learning = {
					...renamed.learning,
					prerequisites: prerequisites.map((rule) =>
						rule.block_id === blockId ? { ...rule, block_id: newBlockIdValue } : rule
					)
				};
			}
			return {
				...renamed,
				steps: renamed.steps.map((step) =>
					rewriteStepGoTo(
						step,
						(target, ownStepIds) =>
							!ownStepIds.has(target) && target === blockId ? newBlockIdValue : target,
						new Set(renamed.steps.map((s) => s.id))
					)
				)
			};
		})
	};

	return {
		doc: next,
		ref: { blockId: newBlockIdValue },
		description: `Karta „${blockId}“ přejmenována na „${newBlockIdValue}“`
	};
}

export function renameLesson(
	doc: CourseV2,
	lessonId: string,
	newLessonIdValue: string
): CommandResult {
	requireLesson(doc, lessonId);
	if (doc.lessons.some((l) => l.lesson_id === newLessonIdValue)) {
		throw new CommandError(`Lekce s id „${newLessonIdValue}“ už v kurzu je.`, { lessonId });
	}
	return {
		doc: mapLesson(doc, lessonId, (lesson) => ({ ...lesson, lesson_id: newLessonIdValue })),
		ref: { lessonId: newLessonIdValue },
		description: `Lekce „${lessonId}“ přejmenována na „${newLessonIdValue}“`
	};
}

// ────────────────────────────────────────── steps ──────────────────────────────────────────

export function addStep(
	doc: CourseV2,
	blockId: string,
	type: StepType,
	at?: number,
	reserved?: Reservations
): CommandResult {
	const block = requireBlock(doc, blockId);
	const id = nextStepId(block.steps, blockId, reserved);
	const step: BlockStep = { id, type, order: block.steps.length + 1 };
	if (type === 'text') step.content = '';
	if (type === 'question') step.question = emptyQuestion();
	if (type === 'image') step.image = { url: '', alt: '' };
	if (type === 'video') step.video = { url: '' };
	if (type === 'audio') step.audio = { url: '' };

	return {
		doc: mapBlock(doc, blockId, (b) => {
			const steps = [...b.steps];
			steps.splice(at ?? steps.length, 0, step);
			return { ...b, steps: renumberOrder(steps) };
		}),
		ref: { blockId, stepId: id },
		description: `Přidán krok „${id}“`
	};
}

/** A copy of a step gets a fresh id — ids are never reused (§3 invariant 2). */
export function duplicateStep(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	reserved?: Reservations
): CommandResult {
	const block = requireBlock(doc, blockId);
	const source = block.steps.find((s) => s.id === stepId);
	if (source === undefined)
		throw new CommandError(`Krok „${stepId}“ v kartě není.`, { blockId, stepId });

	const id = nextStepId(block.steps, blockId, reserved);
	const copy: BlockStep = deepCopy(source);
	copy.id = id;

	return {
		doc: mapBlock(doc, blockId, (b) => {
			const steps = [...b.steps];
			steps.splice(steps.findIndex((s) => s.id === stepId) + 1, 0, copy);
			return { ...b, steps: renumberOrder(steps) };
		}),
		ref: { blockId, stepId: id },
		description: `Duplikován krok „${stepId}“`
	};
}

/**
 * Paste a copied step into a card, after `afterStepId` (at the end when that step
 * isn't in the card). It gets a fresh id. Step ids are the card's own, so a jump to a
 * step is kept only when pasting into the card the step came from, and a jump to a
 * card only within the course it came from; anything else is dropped.
 */
export function pasteStep(
	doc: CourseV2,
	blockId: string,
	step: BlockStep,
	afterStepId?: string,
	reserved?: Reservations,
	from: CopiedFrom = {}
): CommandResult {
	const block = requireBlock(doc, blockId);
	const id = nextStepId(block.steps, blockId, reserved);
	const sameCourse = from.courseId === doc.course_id;
	const own =
		sameCourse && from.blockId === blockId
			? new Set(block.steps.map((s) => s.id))
			: new Set<string>();
	const cards = sameCourse ? blockIdsOf(doc) : new Set<string>();
	const copy = dropDanglingGoTo({ ...deepCopy(step), id }, own, cards);

	return {
		doc: mapBlock(doc, blockId, (b) => {
			const steps = [...b.steps];
			const after = steps.findIndex((s) => s.id === afterStepId);
			steps.splice(after >= 0 ? after + 1 : steps.length, 0, copy);
			return { ...b, steps: renumberOrder(steps) };
		}),
		ref: { blockId, stepId: id },
		description: 'Vložen krok'
	};
}

export function planDeleteStep(doc: CourseV2, blockId: string, stepId: string): Reference[] {
	const index = buildIndex(doc);
	return referencesToStep(index, blockId, stepId);
}

export function deleteStep(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	repairs: Repair[] = []
): CommandResult {
	const block = requireBlock(doc, blockId);
	if (!block.steps.some((s) => s.id === stepId)) {
		throw new CommandError(`Krok „${stepId}“ v kartě není.`, { blockId, stepId });
	}
	const outstanding = planDeleteStep(doc, blockId, stepId).filter(
		(reference) => !repairs.some((r) => sameReference(r.reference, reference))
	);
	if (outstanding.length > 0) {
		throw new CommandError(
			`Na krok „${stepId}“ vede ${outstanding.length} větvení. Nejdřív je přesměruj, jinak by žák uvízl.`,
			{ blockId, stepId }
		);
	}

	const repaired = applyRepairs(doc, repairs);
	return {
		doc: mapBlock(repaired, blockId, (b) => ({
			...b,
			steps: renumberOrder(b.steps.filter((s) => s.id !== stepId))
		})),
		description: `Smazán krok „${stepId}“`
	};
}

/** Reordering rewrites `order` only — ids stay put (§3 invariant 2). */
export function reorderSteps(doc: CourseV2, blockId: string, orderedIds: string[]): CommandResult {
	const block = requireBlock(doc, blockId);
	const remaining = [...block.steps];
	const reordered: BlockStep[] = [];
	for (const id of orderedIds) {
		const at = remaining.findIndex((s) => s.id === id);
		if (at >= 0) reordered.push(...remaining.splice(at, 1));
	}
	reordered.push(...remaining);
	if (sameSequence(block.steps, reordered))
		return { doc, description: 'Pořadí kroků se nezměnilo' };
	return {
		doc: mapBlock(doc, blockId, (b) => ({ ...b, steps: renumberOrder(reordered) })),
		description: 'Změněno pořadí kroků'
	};
}

/** Move a step one place up (`-1`) or down (`1`); at an edge the same document comes back. */
export function moveStep(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	delta: -1 | 1
): CommandResult {
	const block = requireBlock(doc, blockId);
	const ids = block.steps.map((s) => s.id);
	const from = ids.indexOf(stepId);
	const to = from + delta;
	if (from < 0 || to < 0 || to >= ids.length)
		return { doc, description: 'Pořadí kroků se nezměnilo' };
	[ids[from], ids[to]] = [ids[to], ids[from]];
	return reorderSteps(doc, blockId, ids);
}

// ───────────────────────────────────────── options ─────────────────────────────────────────

export function addOption(doc: CourseV2, blockId: string, stepId: string): CommandResult {
	const block = requireBlock(doc, blockId);
	const step = block.steps.find((s) => s.id === stepId);
	if (step?.question === undefined) {
		throw new CommandError(`Krok „${stepId}“ není otázka.`, { blockId, stepId });
	}
	const id = nextOptionId(step.question.options ?? []);
	return {
		doc: mapStep(doc, blockId, stepId, (s) => ({
			...s,
			question: {
				...s.question!,
				options: [...(s.question!.options ?? []), { id, text: '', is_correct: false }]
			}
		})),
		ref: { blockId, stepId, optionId: id },
		description: 'Přidána odpověď'
	};
}

export function deleteOption(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	optionId: string
): CommandResult {
	return {
		doc: mapStep(doc, blockId, stepId, (step) => {
			if (step.question === undefined) return step;
			return {
				...step,
				question: {
					...step.question,
					options: (step.question.options ?? []).filter((o) => o.id !== optionId)
				}
			};
		}),
		description: 'Smazána odpověď'
	};
}

/**
 * Reorder a question's options by id, like `reorderSteps`. A drop that left every
 * answer where it was returns the same document, so it is not an edit — no undo
 * entry and no dirty flag.
 */
export function reorderOptions(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	orderedIds: string[]
): CommandResult {
	const block = requireBlock(doc, blockId);
	const step = block.steps.find((s) => s.id === stepId);
	const current = step?.question?.options ?? [];
	const remaining = [...current];
	const reordered: QuestionOption[] = [];
	for (const id of orderedIds) {
		const at = remaining.findIndex((o) => o.id === id);
		if (at >= 0) reordered.push(...remaining.splice(at, 1));
	}
	reordered.push(...remaining);
	if (sameSequence(current, reordered)) return { doc, description: 'Pořadí odpovědí se nezměnilo' };
	return {
		doc: mapStep(doc, blockId, stepId, (s) =>
			s.question === undefined ? s : { ...s, question: { ...s.question, options: reordered } }
		),
		description: 'Změněno pořadí odpovědí'
	};
}

/**
 * Switch a question's type, seeding the shape that type requires (§14.1) so the
 * document is never briefly invalid in a way the author has to repair by hand.
 */
export function setQuestionType(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	type: QuestionConfig['type']
): CommandResult {
	return {
		doc: mapStep(doc, blockId, stepId, (step) => {
			const previous = step.question ?? emptyQuestion();
			const next: QuestionConfig = { ...previous, type };

			if (type === 'true_false') {
				// Exactly one of the two is right, whatever the options were before.
				const yes = previous.options?.[0]?.is_correct ?? true;
				next.options = [
					{ id: 'true', text: 'Ano', is_correct: yes },
					{ id: 'false', text: 'Ne', is_correct: !yes }
				];
				delete next.allow_multiple;
			} else if (type === 'multiple_choice') {
				if ((previous.options?.length ?? 0) < 2) next.options = emptyQuestion().options;
			} else {
				// open and numeric take no options.
				delete next.options;
				delete next.allow_multiple;
			}
			if (type !== 'numeric') {
				delete next.correct_number;
				delete next.tolerance;
			}
			if (type !== 'open') {
				delete next.correct_answer;
				delete next.allow_photo;
			}
			return { ...step, question: next };
		}),
		ref: { blockId, stepId },
		description: `Typ otázky změněn na ${type}`
	};
}

/**
 * Allow several right answers, or go back to one. Going back keeps the first answer
 * marked right and clears the others, so a one-pick question never has several.
 */
export function setAllowMultiple(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	on: boolean
): CommandResult {
	return {
		doc: mapStep(doc, blockId, stepId, (step) => {
			if (step.question === undefined) return step;
			const next: QuestionConfig = { ...step.question };
			if (on) {
				next.allow_multiple = true;
				return { ...step, question: next };
			}
			delete next.allow_multiple;
			const first = next.options?.findIndex((o) => o.is_correct === true) ?? -1;
			if (next.options !== undefined && first >= 0) {
				next.options = next.options.map((o, i) =>
					o.is_correct === true && i !== first ? { ...o, is_correct: false } : o
				);
			}
			return { ...step, question: next };
		}),
		ref: { blockId, stepId, field: 'question.allow_multiple' },
		description: on ? 'Víc správných odpovědí' : 'Jedna správná odpověď'
	};
}

/**
 * The author clicks an answer's mark. Where the pupil picks one answer (choice, Ano/Ne)
 * it becomes the only right one. Where several may be picked it toggles, but the last
 * right answer stays: a question nobody can get right is not a question.
 */
export function markCorrect(
	doc: CourseV2,
	blockId: string,
	stepId: string,
	optionId: string
): CommandResult {
	const step = requireBlock(doc, blockId).steps.find((s) => s.id === stepId);
	const options = step?.question?.options ?? [];
	const option = options.find((o) => o.id === optionId);
	const unchanged = { doc, description: 'Správnost odpovědi se nezměnila' };
	if (step?.question === undefined || option === undefined) return unchanged;

	const several = step.question.type === 'multiple_choice' && step.question.allow_multiple === true;
	const next = several
		? options.map((o) => (o.id === optionId ? { ...o, is_correct: !o.is_correct } : o))
		: options.map((o) => {
				const right = o.id === optionId;
				return (o.is_correct === true) === right ? o : { ...o, is_correct: right };
			});
	if (!next.some((o) => o.is_correct === true) || sameSequence(options, next)) return unchanged;
	return {
		doc: mapStep(doc, blockId, stepId, (s) => ({
			...s,
			question: { ...s.question!, options: next }
		})),
		ref: { blockId, stepId, optionId, field: 'is_correct' },
		description: 'Změněna správná odpověď'
	};
}

// ───────────────────────────────────────── repairs ─────────────────────────────────────────

const sameReference = (a: Reference, b: Reference): boolean =>
	a.kind === b.kind &&
	a.value === b.value &&
	a.from.blockId === b.from.blockId &&
	a.from.lessonId === b.from.lessonId &&
	a.from.stepId === b.from.stepId &&
	a.from.optionId === b.from.optionId &&
	a.from.field === b.from.field;

/** Apply a repair plan: clear or redirect each pointer, in one pass. */
export function applyRepairs(doc: CourseV2, repairs: Repair[]): CourseV2 {
	let next = doc;
	for (const repair of repairs) {
		const { reference } = repair;
		const to = repair.action === 'redirect' ? repair.to : undefined;
		if (repair.action === 'redirect' && (to === undefined || to === '')) {
			throw new CommandError('Přesměrování potřebuje cíl.', reference.from);
		}

		switch (reference.kind) {
			case 'binding': {
				const lessonId = reference.from.lessonId!;
				if (to === undefined) {
					next = unbindBlock(next, lessonId, reference.value).doc;
					break;
				}
				// Redirecting a binding to a card the lesson already holds is a *removal*,
				// not a rename. Rewriting the id in place produced two bindings for one
				// card in one lesson: the sidebar showed the card twice, the student was
				// taken through it twice, and nothing in §14 looks for it — the duplicate
				// ids are in `lessons[].blocks`, not in `blocks[]`, so `checkUniqueIds`
				// never sees them and the course still exported as valid.
				next = mapLesson(next, lessonId, (lesson) => {
					const alreadyBound = lesson.blocks.some((b) => b.block_id === to);
					const blocks = alreadyBound
						? lesson.blocks.filter((b) => b.block_id !== reference.value)
						: lesson.blocks.map((b) =>
								b.block_id === reference.value ? { ...b, block_id: to } : b
							);
					return { ...lesson, blocks: renumberOrder(blocks) };
				});
				break;
			}
			case 'go_to': {
				const { blockId, stepId, optionId } = reference.from;
				next = mapOption(next, blockId!, stepId!, optionId!, (option) => {
					if (to === undefined) {
						const { go_to: _cleared, ...rest } = option;
						void _cleared;
						return rest as QuestionOption;
					}
					return { ...option, go_to: to };
				});
				break;
			}
			case 'prerequisite': {
				const blockId = reference.from.blockId!;
				next = mapBlock(next, blockId, (block) => {
					const prerequisites = (block.learning?.prerequisites ?? []).flatMap((rule) => {
						if (rule.block_id !== reference.value) return [rule];
						return to === undefined ? [] : [{ ...rule, block_id: to }];
					});
					return { ...block, learning: { ...block.learning, prerequisites } };
				});
				break;
			}
		}
	}
	return next;
}

/** Rewrite every `go_to` in a step through `fn`. */
function rewriteStepGoTo(
	step: BlockStep,
	fn: (target: string, ownStepIds: Set<string>) => string,
	ownStepIds: Set<string>
): BlockStep {
	if (step.question?.options === undefined) return step;
	return {
		...step,
		question: {
			...step.question,
			options: step.question.options.map((option) =>
				typeof option.go_to === 'string' && option.go_to !== ''
					? { ...option, go_to: fn(option.go_to, ownStepIds) }
					: option
			)
		}
	};
}

// ─────────────────────────────────────────────────────────────────────────────
// Knowledge vector
// ─────────────────────────────────────────────────────────────────────────────

/** One topic a card trains: a dimension, how strongly, and how hard it is there. */
export interface BlockTopic {
	dimensionIndex: number;
	/** 1 weak, 2 strong. A topic with relation 0 is not a topic — remove it instead. */
	relation: 1 | 2;
	elo: number;
}

/** The descriptive classification the strongest topic implies. */
export interface TopicNaming {
	domain?: string;
	construct?: string;
	subconstruct?: string;
}

/**
 * Replace the whole set of topics a card trains, in one command.
 *
 * Three things this does that the old per-field writes could not:
 *
 *  - it is **one** undo entry, so picking a topic is one undo rather than five;
 *  - `gpf.domain` / `construct` / `subconstruct` are rewritten from the resulting
 *    set every time, so the human-readable classification cannot drift away from
 *    the vector the platform actually reads;
 *  - **every live relation gets an `elo_vector` entry.** `EloEngine.updateTask`
 *    skips any dimension whose difficulty is null or ≤ 0, so a relation written
 *    without a difficulty is a dimension that silently never moves — the card
 *    claims to measure something and then measures nothing.
 *
 * Passing an empty list clears the classification as well as the vectors, which is
 * the only way to say "this card trains nothing in particular".
 */
export function setTopics(
	doc: CourseV2,
	blockId: string,
	topics: readonly BlockTopic[],
	dimensionCount: number,
	naming: (index: number) => TopicNaming
): CommandResult {
	const ref: Ref = { blockId, field: 'gpf.relation_vector' };

	const sorted = [...topics].sort(
		(a, b) => b.relation - a.relation || a.dimensionIndex - b.dimensionIndex
	);

	const doc2 = mapBlock(doc, blockId, (block) => {
		const gpf = { ...(block.gpf ?? {}) };

		if (sorted.length === 0) {
			delete gpf.relation_vector;
			delete gpf.elo_vector;
			delete gpf.domain;
			delete gpf.construct;
			delete gpf.subconstruct;
		} else {
			const relation = Array.from({ length: dimensionCount }, () => 0);
			// Keep any difficulty the author has already tuned; only fill the gaps.
			const elo = Array.from(
				{ length: dimensionCount },
				(_, i) => block.gpf?.elo_vector?.[i] ?? ELO_BASELINE
			);
			for (const topic of sorted) {
				if (topic.dimensionIndex < 0 || topic.dimensionIndex >= dimensionCount) continue;
				relation[topic.dimensionIndex] = topic.relation;
				elo[topic.dimensionIndex] = topic.elo;
			}
			gpf.relation_vector = relation;
			gpf.elo_vector = elo;

			// The strongest topic names the card. Ties break on the lower index, so the
			// naming is stable as topics are added and removed.
			const { domain, construct, subconstruct } = naming(sorted[0].dimensionIndex);
			if (domain === undefined) delete gpf.domain;
			else gpf.domain = domain;
			if (construct === undefined) delete gpf.construct;
			else gpf.construct = construct;
			if (subconstruct === undefined) delete gpf.subconstruct;
			else gpf.subconstruct = subconstruct;
		}

		if (Object.keys(gpf).length === 0) {
			const next = { ...block };
			delete next.gpf;
			return next;
		}
		return { ...block, gpf };
	});

	const description =
		sorted.length === 0
			? 'Zrušení vazby karty na dovednosti'
			: `Dovednosti karty (${sorted.length})`;
	return { doc: doc2, ref, description };
}

/**
 * Read the topics off a block. The inverse of `setTopics`, and the single place
 * that decides what counts as a topic: a non-zero relation.
 */
export function blockTopics(block: BlockV2): BlockTopic[] {
	const relation = block.gpf?.relation_vector ?? [];
	const elo = block.gpf?.elo_vector ?? [];
	const topics: BlockTopic[] = [];
	for (let i = 0; i < relation.length; i++) {
		const value = relation[i];
		if (value !== 1 && value !== 2) continue;
		topics.push({ dimensionIndex: i, relation: value, elo: elo[i] ?? ELO_BASELINE });
	}
	return topics;
}

// ──────────────────────────────────────── versions ────────────────────────────────────────

/** Who can see the course once it is published (`domain/versions.ts`). */
export function setVisibility(doc: CourseV2, visibility: Visibility): CommandResult {
	if (visibilityOf(doc) === visibility) return { doc, description: 'Viditelnost se nezměnila' };
	return {
		doc: applyVisibility(doc, visibility),
		description: `Kurz: ${VISIBILITY_LABEL[visibility].label.toLowerCase()}`
	};
}

/**
 * Bring a saved version back as the working copy — an ordinary, undoable edit, so a
 * restore made by mistake is one "Zpět" away. The course keeps its identity and its
 * current visibility: those describe the course, not the version being returned to.
 */
export function restoreVersion(doc: CourseV2, saved: CourseV2, number: number): CommandResult {
	const restored: CourseV2 = {
		...deepCopy(saved),
		course_id: doc.course_id,
		version: doc.version
	};
	if (doc.status === undefined) delete restored.status;
	else restored.status = doc.status;
	if (doc.logged_only === undefined) delete restored.logged_only;
	else restored.logged_only = doc.logged_only;
	return { doc: restored, description: `Obnovena verze ${number}` };
}

/**
 * A file loaded into the course that is already open: the file's content as one
 * undoable edit, the course's identity and visibility kept (they describe the
 * course, not the file), and the number never lowered — a file published as 6
 * cannot come back as 1 (`nextVersion`).
 */
export function importOver(doc: CourseV2, imported: CourseV2): CommandResult {
	const next: CourseV2 = {
		...deepCopy(imported),
		course_id: doc.course_id,
		version: Math.max(doc.version ?? 1, imported.version ?? 1)
	};
	if (doc.status === undefined) delete next.status;
	else next.status = doc.status;
	if (doc.logged_only === undefined) delete next.logged_only;
	else next.logged_only = doc.logged_only;
	return { doc: next, description: 'Načteno ze souboru' };
}
// ──────────────────────────────────────── images ──────────────────────────────────────────

/**
 * Checks whether candidate URL points to the specified image (by ID or URL).
 */
export function isImageReference(
	candidate: string | undefined | null,
	id: string,
	url?: string
): boolean {
	if (!candidate || typeof candidate !== 'string') return false;
	const trimmed = candidate.trim();
	if (!trimmed) return false;
	if (url && (trimmed === url.trim() || trimmed === url)) return true;
	if (id) {
		if (trimmed === id) return true;
		if (trimmed.endsWith(`/images/file/${id}`)) return true;
		if (trimmed.includes(`/images/file/${id}`)) return true;
		const encoded = encodeURIComponent(id);
		if (trimmed.endsWith(`/images/file/${encoded}`)) return true;
		if (trimmed.includes(`/images/file/${encoded}`)) return true;
		const pathWithoutQuery = trimmed.split('?')[0].split('#')[0];
		if (pathWithoutQuery.endsWith(`/${id}`) || pathWithoutQuery.endsWith(`/${encoded}`))
			return true;
	}
	return false;
}

/** `![popis](adresa)` or `![popis](adresa "titulek")`, as the text editor writes it. */
const TEXT_IMAGE = /!\[(?:\\.|[^\]\\\n])*\]\(\s*<?([^)\s>]+)>?(?:\s+"(?:\\.|[^"\\\n])*")?\s*\)/g;

/** Takes matching pictures out of every text under `node`. Says whether it took any. */
function stripTextImages(node: unknown, match: (url: string) => boolean): boolean {
	if (node === null || typeof node !== 'object') return false;
	let changed = false;
	const holder = node as Record<string, unknown>;
	for (const key of Object.keys(holder)) {
		const value = holder[key];
		if (typeof value === 'string') {
			if (!value.includes('![')) continue;
			const next = value.replace(TEXT_IMAGE, (whole, url: string) => (match(url) ? '' : whole));
			if (next !== value) {
				holder[key] = next;
				changed = true;
			}
		} else if (stripTextImages(value, match)) changed = true;
	}
	return changed;
}

/** Whether deleting this picture would change the course: it is used somewhere in it. */
export function imageInUse(doc: CourseV2, id: string, url?: string): boolean {
	return removeImageReferences(doc, id, url).doc !== doc;
}

/** The picture of an image step is taken out; the step stays, asking for one again. */
export function removeStepImage(doc: CourseV2, ref: Ref): CommandResult {
	if (ref.blockId === undefined || ref.stepId === undefined)
		throw new CommandError('Chybí krok.', ref);
	return {
		doc: mapStep(doc, ref.blockId, ref.stepId, (step) => ({
			...step,
			image: { url: '', alt: '' }
		})),
		ref,
		description: 'Odebrání obrázku'
	};
}

/**
 * Remove all references to a deleted image from the course document:
 *  - Pictures placed in texts (Markdown)
 *  - Course header image
 *  - Lesson header images and binding background images
 *  - Steps with image media (cleared to empty for type === 'image', removed otherwise)
 *  - Question solution images
 *  - Option feedback images
 */
export function removeImageReferences(doc: CourseV2, id: string, url?: string): CommandResult {
	let changed = false;
	const match = (target: string | undefined | null) => isImageReference(target, id, url);

	const nextDoc: CourseV2 = deepCopy(doc);

	// 1. Course header image
	if (match(nextDoc.header_image?.url)) {
		delete nextDoc.header_image;
		changed = true;
	}

	// 2. Lessons
	if (Array.isArray(nextDoc.lessons)) {
		for (const lesson of nextDoc.lessons) {
			if (match(lesson.header_image?.url)) {
				delete lesson.header_image;
				changed = true;
			}
			if (Array.isArray(lesson.blocks)) {
				for (const binding of lesson.blocks) {
					if (match(binding.bg_image)) {
						delete binding.bg_image;
						changed = true;
					}
				}
			}
		}
	}

	// 3. Blocks & Steps
	if (Array.isArray(nextDoc.blocks)) {
		for (const block of nextDoc.blocks) {
			// Pictures placed in a text: the card's own hint and help, each step's
			// texts, its question's and its answers', wherever Markdown is written.
			if (stripTextImages(block, match)) changed = true;

			if (Array.isArray(block.steps)) {
				for (const step of block.steps) {
					// step.image
					if (match(step.image?.url)) {
						if (step.type === 'image') {
							step.image = { url: '', alt: '' };
						} else {
							delete step.image;
						}
						changed = true;
					}

					// step.question.solution_image
					if (step.question && match(step.question.solution_image?.url)) {
						delete step.question.solution_image;
						changed = true;
					}

					// step.question.options[].feedback_image
					if (step.question && Array.isArray(step.question.options)) {
						for (const opt of step.question.options) {
							if (match(opt.feedback_image?.url)) {
								delete opt.feedback_image;
								changed = true;
							}
						}
					}
				}
			}
		}
	}

	if (!changed) {
		return { doc, description: 'Smazání odkazu na obrázek' };
	}

	return {
		doc: nextDoc,
		description: 'Smazání odkazů na smazaný obrázek'
	};
}
