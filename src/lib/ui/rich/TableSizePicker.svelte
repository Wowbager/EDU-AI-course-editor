<script lang="ts">
	/**
	 * The size of a new table, picked on a grid of squares inside the toolbar's table menu.
	 * Every square is a menu item of its own; the arrows move over the grid both ways.
	 */
	import { counted } from '$lib/domain/plural';
	import { useMenu } from '../context';

	let { onpick }: { onpick: (rows: number, cols: number) => void } = $props();

	const COLUMNS = 6;
	const ROWS = 6;
	const menu = useMenu();

	let rows = $state(1);
	let cols = $state(1);
	let grid = $state<HTMLElement | null>(null);

	const size = (r: number, c: number) =>
		`${counted(c, 'sloupec', 'sloupce', 'sloupců')}, ${counted(r, 'řádek', 'řádky', 'řádků')}`;

	function onkeydown(event: KeyboardEvent) {
		const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[
			event.key
		];
		if (!step) return;
		// The menu's own arrows go through its items one by one.
		event.preventDefault();
		event.stopPropagation();
		const r = Math.min(Math.max(rows + step[0], 1), ROWS);
		const c = Math.min(Math.max(cols + step[1], 1), COLUMNS);
		grid?.querySelectorAll('button')[(r - 1) * COLUMNS + c - 1].focus();
	}
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="grid" bind:this={grid} {onkeydown}>
	{#each { length: ROWS * COLUMNS }, i (i)}
		{const r = Math.floor(i / COLUMNS) + 1}
		{const c = (i % COLUMNS) + 1}
		<button
			type="button"
			role="menuitem"
			tabindex="-1"
			class={{ on: r <= rows && c <= cols }}
			aria-label={size(r, c)}
			onpointerenter={() => ((rows = r), (cols = c))}
			onfocus={() => ((rows = r), (cols = c))}
			onclick={() => {
				menu.close();
				onpick(r, c);
			}}
		></button>
	{/each}
</div>
<p aria-hidden="true">{size(rows, cols)}</p>

<style>
	.grid {
		display: grid;
		grid-template-columns: repeat(6, 26px);
		justify-content: center;
		padding: 4px 4px 0;
	}
	button {
		height: 26px;
		padding: 2px;
		border: 0;
		background: none;
		cursor: pointer;
		outline: none;
	}
	button::before {
		content: '';
		display: block;
		height: 100%;
		border: 1px solid var(--e-border-strong);
		border-radius: 3px;
		box-sizing: border-box;
	}
	button.on::before {
		border-color: var(--primary);
		background: var(--primary-dark-12);
	}
	p {
		margin: 4px 0 2px;
		text-align: center;
		font-size: var(--text-s);
		color: var(--e-text-muted);
	}
</style>
