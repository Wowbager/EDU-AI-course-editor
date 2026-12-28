<script lang="ts">
	/**
	 * The things a card can be told to do, as a row of round buttons. It is the body
	 * of the rail's peek panel and sits at the right of a tree row, so both say the
	 * same thing in the same order: Nastavení, Duplikovat, on a card with two
	 * questions or more „Všechny otázky v jedné kartě“ (a toggle, like the ⋯ menu's
	 * item), Odebrat z lekce, and, behind a hairline, Smazat.
	 *
	 * **Smazat takes two clicks.** Hover or focus rings it in red; the first click
	 * fills the circle (it is armed and says so in its name and in the caption); the
	 * second deletes. It disarms when the pointer or focus leaves the row, on Escape
	 * and after four seconds. The deletion is undoable from the toast anyway, so this
	 * is not a wall: it is a small speed bump against a slip of the hand, and it costs
	 * nothing when you mean it.
	 *
	 * The buttons are out of the tab order, like everything inside a card's row: the
	 * card is the one tab stop, → goes into the actions, ← and Escape come back.
	 */
	import { fromAction } from 'svelte/attachments';
	import { Copy, ListChecks, ListX, Settings, Trash } from '@lucide/svelte';

	interface Props {
		/** The card's 1-based place in its lesson: the number every name here carries. */
		position: number;
		/** How many cards the lesson has. With `caption`, the line's resting text. */
		total?: number;
		size?: 'm' | 's';
		/**
		 * A line under the row that names the button under the pointer or focus. It is
		 * always there and keeps its height, so nothing moves when it changes. Without
		 * it the buttons carry a native title instead.
		 */
		caption?: boolean;
		onsettings: () => void;
		onduplicate: () => void;
		/** Whether the card's questions are in one card; absent where that is not offered. */
		together?: boolean;
		ontoggleTogether?: () => void;
		onremoveFromLesson: () => void;
		onremove: () => void;
		/** Escape, or ← from the first button: focus goes back to the card. */
		onexit?: () => void;
	}
	let {
		position,
		total,
		size = 'm',
		caption = false,
		onsettings,
		onduplicate,
		together,
		ontoggleTogether,
		onremoveFromLesson,
		onremove,
		onexit
	}: Props = $props();

	/** How long an armed Smazat waits for its second click. */
	const ARMED_MS = 4000;

	let row = $state<HTMLElement | null>(null);
	let armed = $state(false);
	/** The short name of the button that has the pointer or focus, for the caption. */
	let hint = $state<string | null>(null);

	const names = $derived({
		settings: `Nastavení ${position}. karty`,
		duplicate: `Duplikovat ${position}. kartu`,
		together: `Všechny otázky ${position}. karty v jedné kartě`,
		remove: `Odebrat ${position}. kartu z lekce`,
		delete: `Smazat ${position}. kartu`
	});
	const deleteName = $derived(
		armed ? `Opravdu smazat ${position}. kartu? Klikni znovu` : names.delete
	);
	const captionText = $derived(
		armed
			? 'Klikni znovu pro smazání'
			: (hint ?? (total === undefined ? `${position}. karta` : `${position}. karta z ${total}`))
	);

	$effect(() => {
		if (!armed) return;
		const timer = setTimeout(() => (armed = false), ARMED_MS);
		return () => clearTimeout(timer);
	});

	function clickDelete() {
		if (!armed) {
			armed = true;
			return;
		}
		armed = false;
		onremove();
	}

	const buttons = () =>
		row === null ? [] : [...row.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			armed = false;
			onexit?.();
			return;
		}
		const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
		if (!keys.includes(event.key)) return;
		event.preventDefault();
		event.stopPropagation();
		const all = buttons();
		const at = all.indexOf(document.activeElement as HTMLButtonElement);
		if (event.key === 'ArrowLeft' && at <= 0) {
			onexit?.();
			return;
		}
		const next =
			event.key === 'Home'
				? 0
				: event.key === 'End'
					? all.length - 1
					: Math.min(all.length - 1, at + (event.key === 'ArrowLeft' ? -1 : 1));
		all[next]?.focus();
	}

	function onfocusout(event: FocusEvent) {
		if (!(event.relatedTarget instanceof Node && row?.contains(event.relatedTarget))) {
			armed = false;
			hint = null;
		}
	}

	/**
	 * A press on the row must not reach the card's drag: svelte-dnd-action starts a
	 * drag from any press inside the item that is not on a form control, and the icon
	 * inside a button is not one. A real listener, not `onmousedown`: Svelte delegates
	 * that to the root, after the item has already taken the press.
	 */
	function noDrag(node: HTMLElement) {
		const stop = (event: Event) => event.stopPropagation();
		node.addEventListener('mousedown', stop);
		node.addEventListener('touchstart', stop, { passive: true });
		return {
			destroy() {
				node.removeEventListener('mousedown', stop);
				node.removeEventListener('touchstart', stop);
			}
		};
	}

	const label = (short: string, full: string) => ({
		title: caption ? undefined : full,
		'aria-label': full,
		onpointerenter: () => (hint = short),
		onpointerleave: () => (hint = null),
		onfocus: () => (hint = short)
	});
</script>

<div class={['card-actions', { small: size === 's' }]}>
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions (the key handler is the toolbar's roving focus) -->
	<div
		class="row"
		role="group"
		aria-label={`Akce ${position}. karty`}
		bind:this={row}
		{@attach fromAction(noDrag)}
		{onkeydown}
		{onfocusout}
		onpointerleave={() => (armed = false)}
	>
		<button
			type="button"
			class="action"
			tabindex="-1"
			{...label('Nastavení', names.settings)}
			onclick={onsettings}
		>
			<Settings size={size === 's' ? 14 : 16} aria-hidden="true" />
		</button>
		<button
			type="button"
			class="action"
			tabindex="-1"
			{...label('Duplikovat', names.duplicate)}
			onclick={onduplicate}
		>
			<Copy size={size === 's' ? 14 : 16} aria-hidden="true" />
		</button>
		{#if together !== undefined}
			<button
				type="button"
				class="action"
				tabindex="-1"
				aria-pressed={together}
				{...label('Všechny otázky v jedné kartě', names.together)}
				onclick={ontoggleTogether}
			>
				<ListChecks size={size === 's' ? 14 : 16} aria-hidden="true" />
			</button>
		{/if}
		<button
			type="button"
			class="action"
			tabindex="-1"
			{...label('Odebrat z lekce', names.remove)}
			onclick={onremoveFromLesson}
		>
			<ListX size={size === 's' ? 14 : 16} aria-hidden="true" />
		</button>
		<span class="rule" aria-hidden="true"></span>
		<button
			type="button"
			class={['action danger', { armed }]}
			tabindex="-1"
			{...label('Smazat', deleteName)}
			onclick={clickDelete}
		>
			<Trash size={size === 's' ? 14 : 16} aria-hidden="true" />
		</button>
	</div>
	{#if caption}
		<!-- Polite: arming is announced here, as the button's name changes under focus. -->
		<p class={['caption', { armed }]} aria-live="polite">{captionText}</p>
	{/if}
</div>

<style>
	.card-actions {
		--size: 32px;
	}

	/* Five buttons at this size still leave the middle of a tree row to the card. */
	.card-actions.small {
		--size: 24px;
	}

	.row {
		display: flex;
		align-items: center;
		gap: 4px;
	}

	/* In a tree row the buttons stay in the right half, so the middle of the row is
	   still the card: a click there selects it, however the pointer got there. */
	.small .row {
		gap: 2px;
	}

	.small .rule {
		margin: 0;
	}

	.action {
		display: flex;
		flex: none;
		align-items: center;
		justify-content: center;
		width: var(--size);
		height: var(--size);
		padding: 0;
		border: none;
		border-radius: 50%;
		background: transparent;
		color: var(--e-text-muted);
		cursor: pointer;
		/* The ring is a shadow, not a border, so no state changes the button's size. */
		box-shadow: inset 0 0 0 1.5px transparent;
		transition:
			background-color 120ms ease,
			color 120ms ease,
			box-shadow 120ms ease;
	}

	.action:hover {
		background: var(--primary-dark-08);
		color: var(--e-text);
	}

	.action:focus-visible {
		outline: 2px solid var(--e-focus-ring);
		outline-offset: 1px;
	}

	/* A toggle that is on: filled with the accent, as the rail marks the open card,
	   so it does not read as the grey of a hover. */
	.action[aria-pressed='true'],
	.action[aria-pressed='true']:hover {
		background: color-mix(in srgb, var(--primary) 26%, var(--surface));
		color: var(--e-text);
		box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--primary) 60%, transparent);
	}

	.rule {
		flex: none;
		width: 1px;
		height: 18px;
		margin: 0 4px;
		background: var(--e-border-strong);
	}

	/* Smazat: outlined in red on hover and focus, filled once armed. */
	.danger:hover,
	.danger:focus-visible {
		background: transparent;
		color: var(--e-error-text);
		box-shadow: inset 0 0 0 1.5px var(--e-error);
		outline: none;
	}

	.danger.armed,
	.danger.armed:hover,
	.danger.armed:focus-visible {
		background: var(--e-error);
		color: var(--surface);
		box-shadow: inset 0 0 0 1.5px var(--e-error);
	}

	.caption {
		height: 16px;
		margin: 6px 0 0;
		overflow: hidden;
		color: var(--e-text-faint);
		font-size: var(--text-xs);
		line-height: 16px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.caption.armed {
		color: var(--e-error-text);
	}

	@media (prefers-reduced-motion: reduce) {
		.action {
			transition: none;
		}
	}
</style>
