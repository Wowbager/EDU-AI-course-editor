import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { describe, expect, it } from 'vitest';
import { enterInTable, shapeTables, tableExtensions } from './table';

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
