/**
 * Tables as the app can show them: GFM pipe tables, where a cell is one line of text,
 * formulas and pictures, and the first row is always the heading. The schema holds
 * nothing else, so what the teacher sees in a cell is what is saved.
 */
import { Extension } from '@tiptap/core';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import type { Slice } from '@tiptap/pm/model';
import {
	Plugin,
	TextSelection,
	type Command,
	type EditorState,
	type Transaction
} from '@tiptap/pm/state';
import {
	__pastedCells as pastedCells,
	handlePaste as pasteCells,
	isInTable,
	selectedRect
} from '@tiptap/pm/tables';
import type { EditorView } from '@tiptap/pm/view';

/** The first row is headings and no other is; a line break inside a cell is a space. */
export function shapeTables(state: EditorState): Transaction | null {
	const { tableHeader, tableCell, hardBreak } = state.schema.nodes;
	const tr = state.tr;
	state.doc.descendants((table, tablePos) => {
		if (table.type.spec.tableRole !== 'table') return !table.isTextblock;
		table.forEach((row, rowOffset, rowIndex) => {
			const type = rowIndex === 0 ? tableHeader : tableCell;
			row.forEach((cell, cellOffset) => {
				const pos = tablePos + 1 + rowOffset + 1 + cellOffset;
				if (cell.type !== type) tr.setNodeMarkup(pos, type);
				cell.descendants((node, offset) => {
					// A space is as long as the break it replaces, so no position moves.
					if (node.type === hardBreak)
						tr.replaceWith(pos + 1 + offset, pos + 2 + offset, state.schema.text(' ', node.marks));
				});
			});
		});
		return false;
	});
	return tr.docChanged ? tr : null;
}

/**
 * Enter goes to the cell below, and from the last row out of the table, to the text
 * under it: a table at the end of a text would otherwise have no way out.
 */
export const enterInTable: Command = (state, dispatch) => {
	if (!isInTable(state)) return false;
	const { map, table, tableStart, bottom, left } = selectedRect(state);
	const tr = state.tr;
	if (bottom < map.height) {
		const pos = tableStart + map.map[bottom * map.width + left];
		const cell = tr.doc.nodeAt(pos)!;
		// The cell's text is selected, as Tab selects it.
		tr.setSelection(
			TextSelection.between(tr.doc.resolve(pos + 1), tr.doc.resolve(pos + cell.nodeSize - 1))
		);
	} else {
		const after = tableStart - 1 + table.nodeSize;
		if (!tr.doc.resolve(after).nodeAfter?.isTextblock)
			tr.insert(after, state.schema.nodes.paragraph.create());
		tr.setSelection(TextSelection.create(tr.doc, after + 1));
	}
	dispatch?.(tr.scrollIntoView());
	return true;
};

const TableRules = Extension.create({
	name: 'tableRules',
	// Before the paragraph's own Enter and the line break's Shift+Enter.
	priority: 1000,

	addKeyboardShortcuts() {
		const enter = () => enterInTable(this.editor.state, this.editor.view.dispatch);
		return { Enter: enter, 'Shift-Enter': enter, 'Mod-Enter': enter };
	},

	addProseMirrorPlugins() {
		return [
			new Plugin({
				appendTransaction: (transactions, _, state) =>
					transactions.some((tr) => tr.docChanged) ? shapeTables(state) : null
			})
		];
	}
});

export const tableExtensions = [
	Table.configure({ resizable: false }),
	TableRow,
	TableHeader.extend({ content: 'paragraph' }),
	TableCell.extend({ content: 'paragraph' }),
	TableRules
];

/**
 * A paste into a cell. Copied cells go in as cells; anything else as one line (`line`),
 * or its second paragraph would break the table in two.
 */
export function pasteIntoCell(view: EditorView, slice: Slice, line: () => Slice): boolean {
	if (!isInTable(view.state) || slice.size === 0 || pastedCells(slice)) return false;
	const flat = line();
	if (!pasteCells(view, new ClipboardEvent('paste'), flat))
		view.dispatch(
			view.state.tr
				.replaceSelection(flat)
				.scrollIntoView()
				.setMeta('paste', true)
				.setMeta('uiEvent', 'paste')
		);
	return true;
}
