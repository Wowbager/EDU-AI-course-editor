import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import {
	deleteLine,
	enterInTable,
	insertLine,
	moveLine,
	shapeTables,
	tableExtensions
} from './table';

const schema = getSchema([StarterKit, ...tableExtensions]);

/** `['a|b', 'c|d']` as a table; the caret at the start of cell `at`. */
function tableState(rows: string[], at = 0, after: object[] = []) {
	const doc = schema.nodeFromJSON({
		type: 'doc',
		content: [
			{
				type: 'table',
				content: rows.map((row) => ({
					type: 'tableRow',
					content: row.split('|').map((value) => ({
						type: 'tableCell',
						content: [{ type: 'paragraph', content: value ? [{ type: 'text', text: value }] : [] }]
					}))
				}))
			},
			...after
		]
	});
	const cells: number[] = [];
	doc.descendants((node, pos) => void (node.type.name === 'tableCell' && cells.push(pos)));
	return EditorState.create({ doc, selection: TextSelection.create(doc, cells[at] + 2) });
}

function enter(state: EditorState) {
	let next = state;
	expect(enterInTable(state, (tr) => (next = state.apply(tr)))).toBe(true);
	return next;
}

describe('the shape of a table', () => {
	it('makes the first row the heading, and only the first', () => {
		const state = tableState(['a|b', 'c|d']);
		const shaped = state.apply(shapeTables(state)!);
		const types = (row: number) => {
			const names: string[] = [];
			shaped.doc
				.child(0)
				.child(row)
				.forEach((cell) => void names.push(cell.type.name));
			return names;
		};
		expect(types(0)).toEqual(['tableHeader', 'tableHeader']);
		expect(types(1)).toEqual(['tableCell', 'tableCell']);
		expect(shapeTables(shaped)).toBeNull();
	});

	it('turns line breaks in a cell into spaces', () => {
		const state = tableState(['ab']);
		const broken = state.apply(state.tr.insert(5, schema.nodes.hardBreak.create()));
		expect(broken.apply(shapeTables(broken)!).doc.textContent).toBe('a b');
	});
});

describe('Enter in a table', () => {
	it('goes to the cell below', () => {
		const next = enter(tableState(['a|b', 'c|d'], 1));
		expect(next.doc.textBetween(next.selection.from, next.selection.to)).toBe('d');
	});

	it('leaves the last row for the text below, adding a line only when there is none', () => {
		const text = { type: 'paragraph', content: [{ type: 'text', text: 'dál' }] };
		const there = enter(tableState(['a', 'c'], 1, [text]));
		expect(there.selection.$from.parent.textContent).toBe('dál');
		expect(there.doc.childCount).toBe(2);
		const none = enter(tableState(['a', 'c'], 1));
		expect(none.doc.childCount).toBe(2);
		expect(none.selection.$from.parent).toBe(none.doc.child(1));
	});

	it('is left alone outside a table', () => {
		const doc = schema.nodeFromJSON({ type: 'doc', content: [{ type: 'paragraph' }] });
		expect(enterInTable(EditorState.create({ doc }))).toBe(false);
	});
});

describe('rows and columns', () => {
	const rows = (state: EditorState) => {
		const out: string[] = [];
		state.doc.child(0).forEach((row) => {
			const cells: string[] = [];
			row.forEach((cell) => void cells.push(cell.textContent));
			out.push(cells.join('|'));
		});
		return out;
	};
	const state = tableState(['a|b|c', 'd|e|f', 'g|h|i']);

	it('are added where asked, with the caret in the new one', () => {
		const row = state.apply(insertLine(state, 0, 'row', 0));
		expect(rows(row)).toEqual(['||', 'a|b|c', 'd|e|f', 'g|h|i']);
		expect(row.selection.$from.index(1)).toBe(0);
		const column = state.apply(insertLine(state, 0, 'column', 3));
		expect(rows(column)).toEqual(['a|b|c|', 'd|e|f|', 'g|h|i|']);
		expect(column.selection.$from.index(2)).toBe(3);
	});

	it('are deleted, and the caret stays in the table', () => {
		const row = state.apply(deleteLine(state, 0, 'row', 2));
		expect(rows(row)).toEqual(['a|b|c', 'd|e|f']);
		expect(row.selection.$from.index(1)).toBe(1);
		expect(rows(state.apply(deleteLine(state, 0, 'column', 0)))).toEqual(['b|c', 'e|f', 'h|i']);
	});

	it('take the table with them when the last one goes', () => {
		const one = tableState(['a|b'], 0, [{ type: 'paragraph' }]);
		expect(one.apply(deleteLine(one, 0, 'row', 0)).doc.child(0).type.name).toBe('paragraph');
		// A table that is all there is leaves an empty text behind.
		const only = tableState(['a']);
		expect(only.apply(deleteLine(only, 0, 'column', 0)).doc.textContent).toBe('');
	});

	it('move both ways, one place or more', () => {
		const move = (axis: 'row' | 'column', from: number, to: number) =>
			rows(state.apply(moveLine(state, 0, axis, from, to)!));
		expect(move('row', 0, 1)).toEqual(['d|e|f', 'a|b|c', 'g|h|i']);
		expect(move('row', 2, 0)).toEqual(['g|h|i', 'a|b|c', 'd|e|f']);
		expect(move('column', 0, 2)).toEqual(['b|c|a', 'e|f|d', 'h|i|g']);
		expect(move('column', 2, 1)).toEqual(['a|c|b', 'd|f|e', 'g|i|h']);
	});
});
