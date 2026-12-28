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
	PluginKey,
	TextSelection,
	type Command,
	type EditorState,
	type Transaction
} from '@tiptap/pm/state';
import {
	TableMap,
	__pastedCells as pastedCells,
	addColumn,
	addRow,
	handlePaste as pasteCells,
	isInTable,
	moveTableColumn,
	moveTableRow,
	removeColumn,
	removeRow,
	selectedRect
} from '@tiptap/pm/tables';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { shiftOf, type DragState } from '../drag-reorder';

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

// ─── Rows and columns ───────────────────────────────────────────────────────

export type Axis = 'row' | 'column';

/** A table's grid; `pos` is the position just before the table. */
function rectOf(tr: Transaction, pos: number) {
	const table = tr.doc.nodeAt(pos)!;
	const map = TableMap.get(table);
	return { table, map, tableStart: pos + 1, top: 0, left: 0, bottom: map.height, right: map.width };
}

/** The caret into a cell; past the last row or column, into the last one. */
function caretInCell(tr: Transaction, pos: number, row: number, column: number): Transaction {
	const { map, tableStart } = rectOf(tr, pos);
	const at =
		Math.min(row, map.height - 1) * map.width + Math.min(Math.max(column, 0), map.width - 1);
	return tr.setSelection(TextSelection.create(tr.doc, tableStart + map.map[at] + 2));
}

/** An empty row or column that will be the `index`-th, with the caret in it. */
export function insertLine(
	state: EditorState,
	pos: number,
	axis: Axis,
	index: number
): Transaction {
	const tr = state.tr;
	const rect = rectOf(tr, pos);
	if (axis === 'row') return caretInCell(addRow(tr, rect, index), pos, index, 0);
	return caretInCell(addColumn(tr, rect, index), pos, 0, index);
}

/** Without a row or a column; without its last one, the table goes too. */
export function deleteLine(
	state: EditorState,
	pos: number,
	axis: Axis,
	index: number
): Transaction {
	const tr = state.tr;
	const rect = rectOf(tr, pos);
	if ((axis === 'row' ? rect.map.height : rect.map.width) === 1) return deleteTableAt(state, pos);
	if (axis === 'row') {
		removeRow(tr, rect, index);
		return caretInCell(tr, pos, index, 0);
	}
	removeColumn(tr, rect, index);
	return caretInCell(tr, pos, 0, index);
}

export function deleteTableAt(state: EditorState, pos: number): Transaction {
	const tr = state.tr;
	tr.delete(pos, pos + tr.doc.nodeAt(pos)!.nodeSize);
	return tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size))));
}

/** A row or a column at another place, the caret going with it. */
export function moveLine(
	state: EditorState,
	pos: number,
	axis: Axis,
	from: number,
	to: number
): Transaction | null {
	let moved: Transaction | null = null;
	const options = { from, to, pos: pos + 1, select: false };
	(axis === 'row' ? moveTableRow : moveTableColumn)(options)(state, (tr) => (moved = tr));
	return moved && caretInCell(moved, pos, axis === 'row' ? to : 0, axis === 'row' ? 0 : to);
}

/** A row or a column being carried; the table is drawn in the order a drop would give. */
export interface LineDrag {
	pos: number;
	axis: Axis;
	drag: DragState;
}

const lineDrag = new PluginKey<LineDrag | null>('lineDrag');

export const showDrag = (state: EditorState, drag: LineDrag | null): Transaction =>
	state.tr.setMeta(lineDrag, drag);

function dragged(state: EditorState): DecorationSet | null {
	const carried = lineDrag.getState(state);
	if (!carried?.drag.moved) return null;
	const { pos, axis, drag } = carried;
	const table = state.doc.nodeAt(pos);
	if (table?.type.spec.tableRole !== 'table') return null;
	const { map, width } = TableMap.get(table);
	return DecorationSet.create(
		state.doc,
		map.map((offset, i) => {
			const index = axis === 'row' ? Math.floor(i / width) : i % width;
			const from = pos + 1 + offset;
			return Decoration.node(from, from + table.nodeAt(offset)!.nodeSize, {
				class: index === drag.from ? `carried ${axis}` : 'aside',
				style: `transform: translate${axis === 'row' ? 'Y' : 'X'}(${shiftOf(drag, index)}px)`
			});
		})
	);
}

/** What Tiptap's horizontal rule is typed with. */
const LINE_ACROSS = /^(---|—-|___\s|\*\*\*\s)$/;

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
				props: {
					// A dash for "nothing" is what a teacher writes in a cell. Elsewhere `---` draws
					// a line across the text; here that would cut the table in two, so it goes in as
					// typed, before the rule for it is asked.
					handleTextInput(view, from, to, typed) {
						if (!isInTable(view.state)) return false;
						const $from = view.state.doc.resolve(from);
						const line = $from.parent.textBetween(0, $from.parentOffset, null, '\ufffc') + typed;
						if (!LINE_ACROSS.test(line)) return false;
						view.dispatch(view.state.tr.insertText(typed, from, to).scrollIntoView());
						return true;
					}
				}
			}),
			new Plugin({
				appendTransaction: (transactions, _, state) =>
					transactions.some((tr) => tr.docChanged) ? shapeTables(state) : null
			}),
			new Plugin<LineDrag | null>({
				key: lineDrag,
				state: {
					init: () => null,
					apply(tr, value) {
						const next = tr.getMeta(lineDrag) as LineDrag | null | undefined;
						return next !== undefined ? next : tr.docChanged ? null : value;
					}
				},
				props: { decorations: dragged }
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
 * Whether cells were copied. They come as a table or as rows; loose cells are paragraphs
 * that ProseMirror wrapped, each in a cell of its own, to fit where they land.
 */
function holdsCells(slice: Slice): boolean {
	const role = slice.content.firstChild?.type.spec.tableRole;
	return role !== 'cell' && role !== 'header_cell' && pastedCells(slice) !== null;
}

/**
 * A paste into a cell. Copied cells go in as cells; anything else as one line (`line`),
 * or its second paragraph would break the table in two.
 */
export function pasteIntoCell(view: EditorView, slice: Slice, line: () => Slice): boolean {
	if (!isInTable(view.state) || slice.size === 0 || holdsCells(slice)) return false;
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

/** The same for a drop: `pos` is where it lands, `moved` that it leaves its old place. */
export function dropIntoCell(
	view: EditorView,
	slice: Slice,
	pos: number,
	moved: boolean,
	line: () => Slice
): boolean {
	const $pos = view.state.doc.resolve(pos);
	let depth = $pos.depth;
	while (depth > 0 && !/cell/.test($pos.node(depth).type.spec.tableRole ?? '')) depth--;
	// A single formula or picture is already one line.
	if (depth === 0 || slice.size === 0 || slice.content.firstChild?.isInline || holdsCells(slice))
		return false;
	// In a cell's padding the place is beside its text, where a drop would split the table.
	const inText = Math.min(Math.max(pos, $pos.start(depth) + 1), $pos.end(depth) - 1);
	const tr = view.state.tr;
	if (moved) tr.deleteSelection();
	const at = tr.mapping.map(inText);
	const size = tr.doc.content.size;
	tr.replace(at, at, line());
	// What was dropped is selected, as after any other drop.
	tr.setSelection(TextSelection.create(tr.doc, at, at + tr.doc.content.size - size));
	view.focus();
	view.dispatch(tr.setMeta('uiEvent', 'drop'));
	return true;
}
