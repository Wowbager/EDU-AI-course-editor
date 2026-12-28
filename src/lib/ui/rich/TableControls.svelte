<script lang="ts">
	/**
	 * The controls of a table in the visual editor, on the table itself: a handle on the row
	 * and on the column the teacher is in or points at (a click opens its actions, a drag
	 * moves it), and a + along the right and the bottom edge.
	 *
	 * They are laid over the text, not inside it: the editor owns its DOM, and nothing here
	 * can end up in what is saved. So their places are measured, again after every edit,
	 * scroll and change of size.
	 */
	import type { Editor } from '@tiptap/core';
	import type { Transaction } from '@tiptap/pm/state';
	import { isInTable, selectedRect } from '@tiptap/pm/tables';
	import {
		BetweenHorizontalEnd,
		BetweenHorizontalStart,
		BetweenVerticalEnd,
		BetweenVerticalStart,
		GripHorizontal,
		GripVertical,
		Plus,
		Trash
	} from '@lucide/svelte';
	import { untrack } from 'svelte';
	import { startReorder, type DragState } from '../drag-reorder';
	import Menu from '../Menu.svelte';
	import MenuItem from '../MenuItem.svelte';
	import MenuSeparator from '../MenuSeparator.svelte';
	import { deleteLine, deleteTableAt, insertLine, moveLine, showDrag, type Axis } from './table';

	interface Props {
		editor: Editor;
		/** The element the editor is mounted in. */
		host: HTMLElement;
		/** Changes with every editor transaction. */
		tick: number;
		/** Send an edit of the table: an undo step of its own. */
		act: (transaction: Transaction) => void;
	}
	let { editor: shownEditor, host: shownHost, tick, act }: Props = $props();
	// Kept: when the field changes to its source view, both are gone before this is.
	const editor = untrack(() => shownEditor);
	const host = untrack(() => shownHost);

	/** The table (its position in the text), and the row and column the handles are for. */
	interface Spot {
		pos: number;
		row: number;
		column: number;
	}
	interface Box {
		left: number;
		top: number;
		width: number;
		height: number;
	}
	interface Places {
		rows: number;
		columns: number;
		row: Box | null;
		column: Box | null;
		addRow: Box | null;
		addColumn: Box | null;
		/** All that is on screen of the row and of the column. */
		wholeRow: Box;
		wholeColumn: Box;
	}

	let overlay = $state<HTMLElement | null>(null);
	let pointed = $state.raw<Spot | null>(null);
	let spot = $state.raw<Spot | null>(null);
	let places = $state.raw<Places | null>(null);
	let rowMenu = $state(false);
	let columnMenu = $state(false);
	let drag = $state.raw<{ axis: Axis; state: DragState } | null>(null);
	/** While a menu is open or a line is carried, the handles stay with what they are for. */
	const held = $derived(rowMenu || columnMenu || drag !== null);

	const tableDom = (pos: number) => {
		const dom = editor.view.nodeDOM(pos);
		return dom instanceof HTMLElement ? dom.querySelector('table') : null;
	};

	/** The table's place in the text, for the cell the pointer is over. */
	function spotAt(target: EventTarget | null): Spot | null {
		const cell = target instanceof Element ? target.closest('td, th') : null;
		if (!(cell instanceof HTMLTableCellElement) || !host.contains(cell)) return null;
		const resolved = editor.state.doc.resolve(editor.view.posAtDOM(cell, 0));
		for (let depth = resolved.depth; depth > 0; depth--)
			if (resolved.node(depth).type.name === 'table')
				return {
					pos: resolved.before(depth),
					row: (cell.parentElement as HTMLTableRowElement).rowIndex,
					column: cell.cellIndex
				};
		return null;
	}

	function spotOfCaret(): Spot | null {
		if (!isInTable(editor.state)) return null;
		const rect = selectedRect(editor.state);
		return { pos: rect.tableStart - 1, row: rect.top, column: rect.left };
	}

	/** The thickness of a handle and of a +. */
	const HANDLE = 14;
	const EDGE = 14;

	function measure() {
		if (drag) return;
		place();
		// A handle scrolled out of sight takes its open menu with it.
		if (!places?.row) rowMenu = false;
		if (!places?.column) columnMenu = false;
	}

	function place() {
		spot = pointed ?? spotOfCaret();
		const table = spot && tableDom(spot.pos);
		const content = host.querySelector('.rich-content');
		const row = table?.rows[spot!.row];
		const column = table?.rows[0]?.cells[spot!.column];
		if (!table || !content || !row || !column || !overlay) {
			places = null;
			return;
		}
		const origin = overlay.getBoundingClientRect();
		const box = table.getBoundingClientRect();
		const seen = content.getBoundingClientRect();
		const sideways = table.parentElement!.getBoundingClientRect();
		// What is on screen of the table: the text scrolls down, a wide table sideways.
		const left = Math.max(box.left, sideways.left);
		const right = Math.min(box.right, sideways.right);
		const top = Math.max(box.top, seen.top);
		const bottom = Math.min(box.bottom, seen.bottom);
		const boxAt = (x: number, y: number, width: number, height: number): Box => ({
			left: x - origin.left,
			top: y - origin.top,
			width,
			height
		});
		const r = row.getBoundingClientRect();
		const c = column.getBoundingClientRect();
		const rowMiddle = (r.top + r.bottom) / 2;
		const columnMiddle = (c.left + c.right) / 2;
		const shown = bottom > top;
		const lastRow = table.rows[table.rows.length - 1].getBoundingClientRect().height;
		places = {
			rows: table.rows.length,
			wholeRow: boxAt(
				left,
				Math.max(r.top, top),
				Math.max(right - left, 0),
				Math.max(Math.min(r.bottom, bottom) - Math.max(r.top, top), 0)
			),
			wholeColumn: boxAt(
				Math.max(c.left, left),
				top,
				Math.max(Math.min(c.right, right) - Math.max(c.left, left), 0),
				Math.max(bottom - top, 0)
			),
			columns: table.rows[0].cells.length,
			row:
				shown && rowMiddle >= top && rowMiddle <= bottom
					? boxAt(left - 8, rowMiddle - 12, HANDLE, 24)
					: null,
			column:
				shown && columnMiddle >= left && columnMiddle <= right
					? boxAt(columnMiddle - 12, top - 10, 24, HANDLE)
					: null,
			// A table as wide as the field, or cut off at the bottom, has the + on its edge.
			addColumn: shown
				? boxAt(Math.min(right + 2, origin.right - EDGE - 1), top, EDGE, bottom - top)
				: null,
			addRow:
				shown && box.bottom - lastRow / 2 <= seen.bottom
					? boxAt(left, Math.min(box.bottom + 1, seen.bottom - EDGE), right - left, EDGE)
					: null
		};
	}

	// An edit moves positions, so what the pointer was over is forgotten until it moves.
	let known: unknown = null;
	$effect(() => {
		void tick;
		void pointed;
		void overlay;
		untrack(() => {
			if (editor.state.doc !== known) {
				known = editor.state.doc;
				pointed = null;
			}
			measure();
		});
	});

	// A drawn formula, a loaded picture, a scroll: the table changes without an edit.
	const table = $derived.by(() => {
		void tick;
		return spot && tableDom(spot.pos);
	});
	$effect(() => {
		const sizes = new ResizeObserver(() => measure());
		sizes.observe(host);
		if (table) sizes.observe(table);
		const scrolled = () => measure();
		host.addEventListener('scroll', scrolled, true);
		return () => {
			sizes.disconnect();
			host.removeEventListener('scroll', scrolled, true);
		};
	});

	$effect(() => {
		const field = host.closest('.rich-field');
		if (!field) return;
		const move = (event: Event) => {
			// On a handle or a +, the handles stay where they are.
			if (held || overlay?.contains(event.target as Node)) return;
			const next = spotAt(event.target);
			if (
				next?.pos !== pointed?.pos ||
				next?.row !== pointed?.row ||
				next?.column !== pointed?.column
			)
				pointed = next;
		};
		const leave = () => {
			if (!held) pointed = null;
		};
		field.addEventListener('pointermove', move);
		field.addEventListener('pointerleave', leave);
		return () => {
			field.removeEventListener('pointermove', move);
			field.removeEventListener('pointerleave', leave);
		};
	});

	const add = (axis: Axis, index: number) =>
		spot && act(insertLine(editor.state, spot.pos, axis, index));
	const remove = (axis: Axis, index: number) =>
		spot && act(deleteLine(editor.state, spot.pos, axis, index));
	const removeTable = () => spot && act(deleteTableAt(editor.state, spot.pos));

	/** The release of a drag is also a click on the handle, which would open its menu. */
	let swallowClick = false;
	function onclickcapture(event: MouseEvent) {
		if (!swallowClick) return;
		swallowClick = false;
		event.stopPropagation();
		event.preventDefault();
	}

	function carry(event: PointerEvent, axis: Axis) {
		const dom = spot && tableDom(spot.pos);
		if (!spot || !dom || !(event.target as Element).closest('.menu-trigger')) return;
		const { pos, row, column } = spot;
		const lines = axis === 'row' ? [...dom.rows] : [...dom.rows[0].cells];
		const from = axis === 'row' ? row : column;
		const { doc } = editor.state;
		const edges = (el: Element) => {
			const box = el.getBoundingClientRect();
			return axis === 'row' ? [box.top, box.bottom] : [box.left, box.right];
		};
		// A line is carried along the table, not out of it, where it would be cut off.
		const least = edges(lines[0])[0] - edges(lines[from])[0];
		const most = edges(lines[lines.length - 1])[1] - edges(lines[from])[1];
		startReorder(
			event,
			lines,
			from,
			(next) => {
				// The text changed under the drag (an undo, a picture that arrived): it is over.
				const state = next &&
					editor.state.doc === doc && {
						...next,
						offset: Math.min(Math.max(next.offset, least), most)
					};
				if (next === null && drag?.state.moved) {
					swallowClick = true;
					setTimeout(() => (swallowClick = false));
				}
				drag = state ? { axis, state } : null;
				if (editor.isDestroyed) return;
				editor.view.dispatch(showDrag(editor.state, state ? { pos, axis, drag: state } : null));
			},
			(from, to) => {
				if (editor.state.doc !== doc) return;
				const moved = moveLine(editor.state, pos, axis, from, to);
				if (moved) act(moved);
			},
			0,
			axis === 'row' ? 'y' : 'x'
		);
	}

	const carried = $derived(drag?.state.moved ? drag : null);
	const style = (box: Box, axis?: Axis) => {
		const offset = axis && carried?.axis === axis ? carried.state.offset : 0;
		const x = box.left + (axis === 'column' ? offset : 0);
		const y = box.top + (axis === 'row' ? offset : 0);
		return `left:${x}px;top:${y}px;width:${box.width}px;height:${box.height}px`;
	};
	const HANDLE_TITLE = 'Klepnutím otevřeš možnosti, tažením přesuneš';
	const keepFocus = (event: MouseEvent) => event.preventDefault();
</script>

<div class="controls" bind:this={overlay}>
	{#if places && spot}
		{const at = $derived(spot)}
		<!-- What an open menu acts on. -->
		{#if rowMenu}<div class="target" style={style(places.wholeRow)}></div>{/if}
		{#if columnMenu}<div class="target" style={style(places.wholeColumn)}></div>{/if}
		{#if places.row && carried?.axis !== 'column'}
			<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
			<div
				class={['handle', { carried }]}
				style={style(places.row, 'row')}
				onpointerdown={(event) => carry(event, 'row')}
				{onclickcapture}
			>
				<Menu
					label="Řádek {at.row + 1}"
					title={HANDLE_TITLE}
					icon={GripVertical}
					placement="right-start"
					bind:open={rowMenu}
				>
					<MenuItem icon={BetweenHorizontalEnd} onclick={() => add('row', at.row)}
						>Vložit řádek nad</MenuItem
					>
					<MenuItem icon={BetweenHorizontalStart} onclick={() => add('row', at.row + 1)}
						>Vložit řádek pod</MenuItem
					>
					<MenuSeparator />
					{#if places.rows > 1}
						<MenuItem icon={Trash} danger onclick={() => remove('row', at.row)}
							>Smazat řádek</MenuItem
						>
						<MenuSeparator />
					{/if}
					<MenuItem icon={Trash} danger onclick={removeTable}>Smazat tabulku</MenuItem>
				</Menu>
			</div>
		{/if}
		{#if places.column && carried?.axis !== 'row'}
			<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
			<div
				class={['handle', { carried }]}
				style={style(places.column, 'column')}
				onpointerdown={(event) => carry(event, 'column')}
				{onclickcapture}
			>
				<Menu
					label="Sloupec {at.column + 1}"
					title={HANDLE_TITLE}
					icon={GripHorizontal}
					bind:open={columnMenu}
				>
					<MenuItem icon={BetweenVerticalEnd} onclick={() => add('column', at.column)}
						>Vložit sloupec vlevo</MenuItem
					>
					<MenuItem icon={BetweenVerticalStart} onclick={() => add('column', at.column + 1)}
						>Vložit sloupec vpravo</MenuItem
					>
					<MenuSeparator />
					{#if places.columns > 1}
						<MenuItem icon={Trash} danger onclick={() => remove('column', at.column)}
							>Smazat sloupec</MenuItem
						>
						<MenuSeparator />
					{/if}
					<MenuItem icon={Trash} danger onclick={removeTable}>Smazat tabulku</MenuItem>
				</Menu>
			</div>
		{/if}
		{#if !carried}
			{const count = $derived(places)}
			{#if places.addColumn}
				<button
					type="button"
					class="add"
					style={style(places.addColumn)}
					title="Přidat sloupec"
					aria-label="Přidat sloupec"
					onmousedown={keepFocus}
					onclick={() => add('column', count.columns)}><Plus size={12} /></button
				>
			{/if}
			{#if places.addRow}
				<button
					type="button"
					class="add"
					style={style(places.addRow)}
					title="Přidat řádek"
					aria-label="Přidat řádek"
					onmousedown={keepFocus}
					onclick={() => add('row', count.rows)}><Plus size={12} /></button
				>
			{/if}
		{/if}
	{/if}
</div>

<style>
	.controls {
		position: absolute;
		inset: 0;
		z-index: 1;
		pointer-events: none;
	}
	.target {
		position: absolute;
		background: var(--primary-dark-08);
	}
	.handle,
	.add {
		position: absolute;
		pointer-events: auto;
	}
	.handle :global(.menu) {
		width: 100%;
		height: 100%;
	}
	.handle :global(.menu-trigger) {
		width: 100%;
		height: 100%;
		padding: 0;
		justify-content: center;
		border: 1px solid var(--e-border-strong);
		border-radius: 4px;
		background: var(--surface);
		color: var(--e-text-muted);
		cursor: grab;
		/* A finger drags the handle, not the page. */
		touch-action: none;
	}
	.handle :global(.menu-trigger svg) {
		width: 12px;
		height: 12px;
		flex: none;
	}
	.handle :global(.menu-trigger:hover),
	.handle :global(.menu-trigger[aria-expanded='true']) {
		border-color: var(--primary);
		color: var(--e-text);
	}
	.handle.carried :global(.menu-trigger) {
		cursor: grabbing;
	}
	.add {
		display: flex;
		align-items: center;
		justify-content: center;
		padding: 0;
		border: 0;
		border-radius: 4px;
		background: none;
		color: var(--e-text-muted);
		cursor: pointer;
	}
	.add:hover,
	.add:focus-visible {
		background: var(--primary-dark-16);
		color: var(--e-text);
	}
</style>
