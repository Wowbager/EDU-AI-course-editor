<script lang="ts">
	/**
	 * A Markdown + LaTeX field, edited as formatted text: bold looks bold, a formula is
	 * a formula. The document keeps Markdown (`$lib/domain/markdown` converts it the
	 * way the app reads it), and a text the visual editor cannot hold exactly — legacy
	 * HTML, a video tag — opens as source instead, so it is never rewritten.
	 *
	 * Formatting buttons show only while the field has focus, in a row inside its
	 * bottom edge: the text the teacher clicked never moves, and an untouched field is
	 * just a field. The formula and image editors open in that same row.
	 */
	import { fromAction } from 'svelte/attachments';
	import { onDestroy, onMount, tick as settled, untrack } from 'svelte';
	import {
		Bold,
		CodeXml,
		Ellipsis,
		Heading,
		Image as ImageIcon,
		Italic,
		Keyboard,
		List,
		ListOrdered,
		Sigma,
		Table,
		Type,
		CircleQuestionMark
	} from '@lucide/svelte';
	import { canEditVisually, type MarkdownDialect } from '$lib/domain/markdown';
	import { appendPicture, setField } from '$lib/domain/commands';
	import type { Ref } from '$lib/domain/ref';
	import type { Transaction } from '@tiptap/pm/state';
	import { markdownEditor } from './codemirror';
	import { useNotices, useStore } from './context';
	import Menu from './Menu.svelte';
	import MenuItem from './MenuItem.svelte';
	import { pagePress } from './press';
	import { FORMULA_ROW, createRichEditor, type RichEditor } from './rich/editor';
	import { EditRun } from '$lib/state/edit-run';
	import { mathField, type MathFieldApi } from './rich/mathfield';
	import MathKeypad from './rich/MathKeypad.svelte';
	import TableControls from './rich/TableControls.svelte';
	import TableSizePicker from './rich/TableSizePicker.svelte';
	import type { ProfileId } from './rich/keypad-data';
	import { mathSettingsOf } from '$lib/domain/math-settings';
	import ImagePickerModal from './ImagePickerModal.svelte';
	import { imageAddress, imageErrorText, uploadImage } from '$lib/api/images';
	import { IMAGE_PROBLEM_TEXT } from '$lib/images/limits';

	interface Field {
		value: string | undefined;
		label: string;
		/** How the app reads this field: sniffed, always Markdown, or one inline line. */
		dialect: MarkdownDialect;
		/** The cue in an empty field. */
		emptyText?: string;
		disabled?: boolean;
		invalid?: boolean;
		onchange: (value: string | undefined) => void;
		/** The teacher left the field. */
		onblur?: () => void;
		/** Enter in a one-line field, after it has ended the edit (the field blurs first). */
		onenter?: () => void;
		describedby?: string;
	}

	/**
	 * `ref` is the text's address in the course, and marks its issues and that it was
	 * visited. A field that does neither here gives the address as `home`. One of them has
	 * to be there: a picture still on its way when the field goes is put at that address.
	 */
	type Props = Field & ({ ref: Ref; home?: Ref } | { ref?: Ref; home: Ref });

	let {
		value,
		label,
		dialect,
		emptyText,
		disabled = false,
		invalid = false,
		onchange,
		onblur,
		onenter,
		ref,
		home,
		describedby
	}: Props = $props();

	const store = useStore();
	const notices = useNotices();

	/** Leaving waits for a press that took the focus away; set while it does. */
	let leaving = false;
	// Listening from the start: the press that takes the focus away comes before `focusout`.
	$effect(() => void pagePress());

	const inline = untrack(() => dialect.inline === true);

	let wrapper = $state<HTMLElement | null>(null);
	let host = $state<HTMLElement | null>(null);
	let rich = $state.raw<RichEditor | null>(null);
	let ready = $state(false);
	/** Bumped on every editor transaction, so the toolbar redraws its pressed buttons. */
	let tick = $state(0);
	let focused = $state(false);
	/** One line under the field for what it could not take, until the next edit. */
	let refused = $state<string | null>(null);

	/** The teacher chose the source view in the ⋯ menu. */
	let chosenSource = $state(false);
	/** The value last written by this field, so it is never pushed back in. */
	let emitted: string | undefined = untrack(() => value);
	let visualOk = $state(untrack(() => canEditVisually(value ?? '', dialect)));
	const source = $derived(chosenSource || !visualOk);

	$effect(() => {
		const next = value;
		untrack(() => {
			if (next === emitted) return;
			emitted = next;
			visualOk = canEditVisually(next ?? '', dialect);
			if (!source) rich?.setValue(next ?? '');
		});
	});

	// The editor is mounted, not rendered: it owns its DOM.
	$effect(() => {
		const element = host;
		if (!element || source) return;
		untrack(() => {
			rich = createRichEditor({
				element,
				value: value ?? '',
				dialect,
				label,
				placeholder: emptyText ?? label,
				describedby,
				editable: !disabled,
				onchange: (markdown) => emit(markdown),
				onbeginedit: begin,
				onendedit: () => typing.end(),
				onmath: openMath,
				onimage: () => openImage(),
				onrefused: (message) => (refused = message),
				onimagefiles: (files) => void uploadInto(files),
				onstate: (transaction) => {
					tick++;
					followRows(transaction);
				},
				onundo: (redo) => {
					// The run ends here; what is typed after the undo is a run of its own.
					typing.end();
					if (redo) store.redo();
					else store.undo();
				},
				onescape: revert,
				onenter: (shift) => {
					rich?.editor.commands.blur();
					// Shift+Enter only ends the edit, as it always did.
					if (!shift) onenter?.();
				}
			});
			ready = true;
		});
		return () => {
			rich?.destroy();
			rich = null;
			ready = false;
		};
	});

	$effect(() => {
		const editable = !disabled;
		untrack(() => rich?.setEditable(editable));
	});

	/** The field is no longer on screen; what it still has to say goes to the notice. */
	let gone = false;
	onDestroy(() => {
		gone = true;
		rich?.destroy();
	});

	/** This field's run of typing, in whichever view: one undo entry, Escape's target. */
	const typing = new EditRun(store);
	const begin = () => typing.begin(value);

	function emit(markdown: string) {
		refused = null;
		const next = markdown.trim() === '' ? undefined : markdown;
		// Against what was last sent, not `value`: the prop catches up only after the tick,
		// and an input rule sends twice in one. `1. ` sent `\1. `, then the list's `1.`,
		// which matched the stale prop and was dropped; `\1. ` then came back over the list.
		const changed = next !== emitted;
		emitted = next;
		if (changed) onchange(next);
	}

	/**
	 * The text the teacher is in. Leaving may wait for a press to end (`onfocusout`), and
	 * when that press opened another card, `ref` is the next card's by then.
	 */
	let entered: Ref | undefined;

	function leave() {
		closeMath();
		imagePanel = null;
		rich?.end();
		typing.end();
		if (entered) store.touchField(entered);
		onblur?.();
	}

	function onfocusin(event: FocusEvent) {
		focused = true;
		entered = ref;
		// Focus coming back into the text from the image row is leaving the row, even when
		// the click lands where the caret already was and no transaction follows.
		if (imagePanel !== null && event.target instanceof Node && host?.contains(event.target))
			imagePanel = null;
	}

	function finishLeaving() {
		leaving = false;
		if (wrapper?.contains(document.activeElement)) return;
		focused = false;
		leave();
	}

	function onfocusout(event: FocusEvent) {
		const next = event.relatedTarget as Node | null;
		if (next && wrapper?.contains(next)) return;
		// A menu or a panel inside the field takes focus for a moment; check again once
		// the browser has settled where it went.
		queueMicrotask(() => {
			if (wrapper?.contains(document.activeElement)) return;
			// A press that took the focus away has not ended yet. The toolbar going now
			// would shift what is under the pointer, and the release would land on
			// something else: the click on „Přidat krok“ right after typing was lost.
			const press = pagePress();
			if (!press.down) finishLeaving();
			else if (!leaving) {
				leaving = true;
				press.afterPress(finishLeaving);
			}
		});
	}

	/**
	 * Escape in the formula or image row closes it. In the source view it takes back the
	 * run of typing; the visual editor does that itself (`onescape`), before its own
	 * key bindings can claim the key.
	 */
	function onkeydown(event: KeyboardEvent) {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		if (mathPos !== null || imagePanel) {
			event.preventDefault();
			event.stopPropagation();
			closeMath();
			imagePanel = null;
			focusText();
		} else if (source && revert()) {
			event.preventDefault();
			event.stopPropagation();
		}
	}

	/** Take back the run of typing, in whichever view is showing. */
	function revert(): boolean {
		return typing.revert((back) => {
			emitted = back;
			if (back !== value) onchange(back);
			rich?.setValue(back ?? '');
		});
	}

	// ─── Toolbar ────────────────────────────────────────────────────────────

	const editor = () => rich?.editor ?? null;
	const active = (name: string, attrs?: Record<string, unknown>) => {
		void tick;
		return editor()?.isActive(name, attrs) ?? false;
	};
	/**
	 * Back into the text at once. Tiptap's own `focus()` waits a frame, and a row that
	 * closes in between would look like the teacher leaving the field.
	 */
	const focusText = () => rich?.editor.view.focus();
	const run = (
		command: (chain: ReturnType<NonNullable<ReturnType<typeof editor>>['chain']>) => unknown
	) => {
		const e = editor();
		if (!e) return;
		e.view.focus();
		command(e.chain().focus().setMeta('teacher', true));
	};
	/** Keep the editor's selection when a toolbar button is pressed. */
	const keepFocus = (event: MouseEvent) => event.preventDefault();

	/** The list button cycles: none → bullets → numbers → none. Its name says where it is. */
	const LIST_STEPS = {
		none: { title: 'Odrážky (napiš - a mezeru)', label: 'Seznam' },
		bullet: { title: 'Změnit na číslování (napiš 1. a mezeru)', label: 'Seznam: odrážky' },
		ordered: { title: 'Zrušit seznam', label: 'Seznam: číslování' }
	} as const;
	const list = $derived.by((): keyof typeof LIST_STEPS => {
		void tick;
		if (active('orderedList')) return 'ordered';
		return active('bulletList') ? 'bullet' : 'none';
	});
	function cycleList() {
		// Bullets → numbers converts the list in place; numbers → none lifts it out.
		if (list === 'none') run((c) => c.toggleBulletList().run());
		else run((c) => c.toggleOrderedList().run());
	}

	const inTable = $derived.by(() => {
		void tick;
		return active('table');
	});

	/** An edit of a table made by its controls: an undo step of its own. */
	function actOnTable(transaction: Transaction) {
		const e = editor();
		if (!e) return;
		endRun();
		e.view.focus();
		e.view.dispatch(transaction.setMeta('teacher', true).scrollIntoView());
		endRun();
	}

	function insertTable(rows: number, cols: number) {
		endRun();
		run((c) => c.insertTable({ rows, cols, withHeaderRow: true }).run());
		endRun();
	}

	// ─── Formula row ────────────────────────────────────────────────────────

	let mathPos = $state<number | null>(null);
	let mathLatex = $state('');
	let mathDisplay = $state(false);
	let mathInput = $state<HTMLTextAreaElement | null>(null);
	let mathHost = $state<HTMLElement | null>(null);
	/** The keypad's API into the MathLive field, bound once the field has loaded. */
	let mathApi = $state<MathFieldApi | null>(null);
	/** Whether the on-screen keypad is open: inside the row, under the formula. Open by default. */
	let keyboardOpen = $state(false);
	/** The same field as raw LaTeX, for whoever wants it (the row's ⋯). */
	let latexMode = $state(false);

	/**
	 * The keypad's subject profile (§4.2): the course's `math.profile`, overridden for
	 * this teacher's session in the keypad's ⋯ menu (kept in localStorage).
	 */
	const PROFILE_OVERRIDE_KEY = 'edu-editor:math-keypad:profile';
	let profileOverride = $state<string | null>(null);
	onMount(() => {
		try {
			profileOverride = globalThis.localStorage?.getItem(PROFILE_OVERRIDE_KEY) ?? null;
		} catch {
			profileOverride = null;
		}
	});
	const keypadProfile = $derived(
		(profileOverride ?? mathSettingsOf(store.source).profile ?? 'vse') as ProfileId
	);
	function setKeypadProfile(profile: ProfileId) {
		profileOverride = profile;
		try {
			globalThis.localStorage?.setItem(PROFILE_OVERRIDE_KEY, profile);
		} catch {
			// Private mode: the override just lives for this edit.
		}
	}
	/** The keypad's search palette, opened with `\` in the formula (§5.3). */
	function openKeypadSearch() {
		keyboardOpen = true;
		searchOpen = true;
	}
	let searchOpen = $state(false);

	function openMath(pos: number) {
		const node = editor()?.state.doc.nodeAt(pos);
		if (node?.type.name !== 'math') return;
		imagePanel = null;
		mathPos = pos;
		mathLatex = node.attrs.latex;
		mathDisplay = node.attrs.display === true;
		latexMode = false;
		// Most teachers type with the keypad: it opens with the formula; ⌨ hides it.
		searchOpen = false;
		keyboardOpen = true;
	}

	function closeKeyboard() {
		keyboardOpen = false;
		searchOpen = false;
	}

	/** Whether the keypad was open when the LaTeX view took its place. */
	let keypadBeforeLatex = true;
	function setLatexMode(on: boolean) {
		// Back in the visual field, the keypad is as the teacher left it.
		if (on) keypadBeforeLatex = keyboardOpen;
		closeKeyboard();
		keyboardOpen = !on && keypadBeforeLatex;
		latexMode = on;
		// The visual field focuses itself once it is mounted.
		if (on) queueMicrotask(() => mathInput?.focus());
	}

	function toggleDisplay() {
		mathDisplay = !mathDisplay;
		updateMath();
	}

	function insertMath() {
		const e = editor();
		if (!e) return;
		const pos = e.state.selection.from;
		const selected = e.state.doc.textBetween(e.state.selection.from, e.state.selection.to);
		// A formula is an undo step of its own, from here until it is closed.
		endRun();
		run((c) => c.insertContent({ type: 'math', attrs: { latex: selected, display: false } }).run());
		openMath(pos);
	}

	function updateMath() {
		const e = editor();
		if (!e || mathPos === null) return;
		const node = e.state.doc.nodeAt(mathPos);
		if (node?.type.name !== 'math') return;
		// A formula has no dollars inside, and an inline one no line break. The visual
		// editor writes a dollar as `\$`: it goes whole, not leaving its backslash. A `\\`
		// row break is read first, so its second backslash is not taken for that one.
		const latex = mathLatex.replace(/(\\\\)|\\?\$/g, (_, rowBreak?: string) => rowBreak ?? '');
		begin();
		e.view.dispatch(
			e.state.tr
				.setNodeMarkup(mathPos, undefined, {
					latex: mathDisplay ? latex : latex.replace(/\n/g, ' '),
					display: mathDisplay
				})
				.setMeta('teacher', true)
				.setMeta(FORMULA_ROW, true)
		);
	}

	/**
	 * `caret`: put the caret back after the formula. Not when the teacher has already
	 * put it somewhere else — that would undo their click.
	 */
	function closeMath(caret = true) {
		const e = editor();
		const pos = mathPos;
		// Cleared first: what is dispatched below comes back through `followFormula`.
		mathPos = null;
		closeKeyboard();
		if (!e || pos === null) return;
		const node = e.state.doc.nodeAt(pos);
		// An empty formula is no formula.
		if (node?.type.name === 'math' && String(node.attrs.latex).trim() === '')
			e.view.dispatch(
				e.state.tr
					.delete(pos, pos + 1)
					.setMeta('teacher', true)
					.setMeta(FORMULA_ROW, true)
			);
		else if (node && caret) e.commands.setTextSelection(pos + 1);
		// The formula's undo step ends with it; an empty one leaves none at all.
		endRun();
	}

	/** Close the run of typing: what comes next is an undo step of its own. */
	function endRun() {
		rich?.end();
		typing.end();
	}

	/**
	 * The row edits one formula while the teacher is on it. A click or an arrow back
	 * into the text, or a change made elsewhere (undo), is leaving it: focus stays
	 * inside the field, so `onfocusout` never sees it. The position is mapped first,
	 * since the text around the formula may have just moved.
	 */
	function followFormula(transaction: Transaction) {
		if (mathPos === null || transaction.getMeta(FORMULA_ROW)) return;
		mathPos = transaction.mapping.map(mathPos);
		if (transaction.selectionSet || transaction.docChanged) closeMath(false);
	}

	/**
	 * One rule for every inline row (OPEN-PROBLEMS #58): a transaction that moves the
	 * selection or changes the text is the teacher leaving it. The image row's own focus
	 * is outside the editor, so a click back into the text reaches here, not `onfocusout`.
	 */
	function followRows(transaction: Transaction) {
		followFormula(transaction);
		if (imagePanel !== null && (transaction.selectionSet || transaction.docChanged))
			imagePanel = null;
	}

	function mathKeys(event: KeyboardEvent) {
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault();
			closeMath();
			focusText();
		}
	}

	// ─── Image row ──────────────────────────────────────────────────────────

	/**
	 * A picture is chosen in the picker, the same one an image step opens. The row under
	 * the text is for a picture already there: its description, and a way to change it.
	 */
	let imagePanel = $state<{ alt: string } | null>(null);
	/** The picker is open: for a new picture, or to change the selected one. */
	let picking = $state<'new' | 'change' | null>(null);

	function openImage() {
		closeMath();
		const e = editor();
		if (e?.isActive('image')) imagePanel = { alt: e.getAttributes('image').alt ?? '' };
		else picking = 'new';
	}

	function saveImage(event: SubmitEvent) {
		event.preventDefault();
		if (!imagePanel) return;
		const alt = imagePanel.alt.trim();
		run((c) => c.updateAttributes('image', { alt }).run());
		imagePanel = null;
	}

	function placeImage(src: string) {
		const change = picking === 'change';
		picking = null;
		run((c) =>
			change
				? c.updateAttributes('image', { src }).run()
				: c.insertContent({ type: 'image', attrs: { src, alt: '' } }).run()
		);
	}

	/** Uploads on their way; the line under the field stays until the last one is done. */
	let uploads = 0;
	const UPLOADING = 'Nahrávám obrázek…';

	/**
	 * A picture file pasted or dropped into the text: uploaded, then placed where the
	 * caret is by then. The teacher may have gone on writing; the picture follows them.
	 * If they have left the card, or gone to the source view, there is no caret, and it
	 * goes to the end of the text it was pasted into. That text is noted now: by then the
	 * props of a field that is gone read as the next card's.
	 */
	async function uploadInto(files: File[]) {
		if (files.length > 1) {
			refused = IMAGE_PROBLEM_TEXT.several;
			return;
		}
		const target = home ?? ref;
		const courseId = store.doc.course_id;
		uploads++;
		refused = UPLOADING;
		let failed: string | null = null;
		try {
			const src = imageAddress(await uploadImage(files[0]));
			if (rich !== null)
				run((c) => c.insertContent({ type: 'image', attrs: { src, alt: '' } }).run());
			else if (store.doc.course_id === courseId && !appendTo(target, src))
				notices.show({ text: 'Obrázek se do textu nevložil. Najdeš ho v galerii obrázků.' });
		} catch (e) {
			failed = imageErrorText(e, 'upload');
			if (gone && store.doc.course_id === courseId)
				notices.show({ text: `Obrázek se do textu nevložil. ${failed}` });
		} finally {
			uploads--;
		}
		// What went wrong stays to be read; only the "on its way" line is taken down.
		if (failed) refused = failed;
		else if (refused === UPLOADING && uploads === 0) refused = null;
	}

	/** The picture at the end of the text at `target`; false when that is no longer there. */
	function appendTo(target: Ref | undefined, src: string): boolean {
		if (target?.field === undefined) return false;
		const place = { ...target, field: target.field };
		const before = store.doc;
		store.endEdit();
		return store.apply((d) => appendPicture(d, place, src, dialect)).doc !== before;
	}

	// ─── Source view ────────────────────────────────────────────────────────

	/**
	 * Whether the source editor has mounted. It loads on first use (`codemirror.ts`),
	 * so a tick after the source view opens it may not be there yet.
	 */
	let sourceReady = $state(false);
	/** The teacher asked for the source view, so it takes focus once it is there. */
	let focusSource = false;
	$effect(() => {
		if (!source) sourceReady = false;
	});
	function sourceMounted() {
		sourceReady = true;
		if (!focusSource) return;
		focusSource = false;
		wrapper?.querySelector<HTMLElement>('.cm-content')?.focus();
	}

	function showSource() {
		chosenSource = true;
		focusSource = true;
	}

	function showVisual() {
		chosenSource = false;
		queueMicrotask(() => rich?.editor.commands.focus('end'));
	}

	let issues = $derived(ref ? store.issuesAt(ref) : { errors: [], warnings: [] });
	const flagged = $derived(invalid || issues.errors.length > 0);

	// The text is the editor's DOM; it carries the field's state for assistive tech.
	$effect(() => {
		const invalidNow = flagged;
		void source;
		void ready;
		void sourceReady;
		// The visual editor's text, or the Markdown view's: whichever is showing, once
		// its editor has mounted.
		void settled().then(() => {
			const surface = wrapper?.querySelector('.rich-content, .cm-content');
			if (invalidNow) surface?.setAttribute('aria-invalid', 'true');
			else surface?.removeAttribute('aria-invalid');
		});
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	class={['rich-field', { focused, inline, invalid: flagged, disabled }]}
	bind:this={wrapper}
	{onfocusin}
	{onfocusout}
	{onkeydown}
>
	{#if source}
		<div
			class="source"
			data-source="markdown"
			{@attach fromAction(markdownEditor, () => ({
				value: value ?? '',
				placeholder: emptyText ?? label,
				label,
				describedby,
				onchange: (v) => emit(v),
				onbeginedit: begin,
				onendedit: () => typing.end(),
				onready: sourceMounted
			}))}
		></div>
	{:else}
		<div class="surface" bind:this={host}>
			{#if !ready}
				<!-- Until the editor is mounted: the same words, so nothing jumps. -->
				<div class="rich-content waiting" aria-hidden="true">{value ?? ''}</div>
			{/if}
		</div>
	{/if}

	{#if focused && !disabled && ready && !inline && host && rich}
		<TableControls editor={rich.editor} {host} {tick} act={actOnTable} />
	{/if}

	{#if focused && !disabled}
		{#if mathPos !== null}
			{#key mathPos}
				<div class="row formula" role="group" aria-label="Vzorec">
					{#if latexMode}
						<textarea
							class="math-latex"
							aria-label="Vzorec v LaTeXu"
							bind:this={mathInput}
							bind:value={mathLatex}
							rows={mathDisplay ? 2 : 1}
							spellcheck="false"
							data-undo="course"
							oninput={updateMath}
							onkeydown={mathKeys}></textarea>
					{:else}
						<div
							class="math-field"
							bind:this={mathHost}
							{@attach fromAction(mathField, () => ({
								latex: mathLatex,
								label: 'Vzorec',
								math: mathSettingsOf(store.source),
								onsearch: openKeypadSearch,
								oninput: (latex) => {
									mathLatex = latex;
									updateMath();
								},
								ondone: () => {
									closeMath();
									focusText();
								},
								onunreadable: () => setLatexMode(true),
								onbind: (api) => (mathApi = api)
							}))}
						></div>
						<button
							type="button"
							class={['tool', { on: keyboardOpen }]}
							aria-pressed={keyboardOpen}
							disabled={mathApi === null}
							title="Klávesnice se značkami"
							aria-label="Klávesnice se značkami"
							onmousedown={keepFocus}
							onclick={() => (keyboardOpen = !keyboardOpen)}><Keyboard size={16} /></button
						>
					{/if}
					<Menu label="Další možnosti vzorce" icon={Ellipsis} placement="bottom-end">
						{#if !inline}
							<MenuItem checked={mathDisplay} onclick={toggleDisplay}>Na samostatný řádek</MenuItem>
						{/if}
						{#if latexMode}
							<MenuItem icon={Type} onclick={() => setLatexMode(false)}>Upravit vizuálně</MenuItem>
							<MenuItem
								icon={CircleQuestionMark}
								onclick={() =>
									window.open('https://katex.org/docs/supported.html', '_blank', 'noopener')}
								>Nápověda k LaTeXu</MenuItem
							>
						{:else}
							<MenuItem icon={CodeXml} onclick={() => setLatexMode(true)}
								>Upravit jako LaTeX</MenuItem
							>
						{/if}
					</Menu>
					<button
						type="button"
						class="text-button primary"
						onclick={() => {
							closeMath();
							focusText();
						}}>Hotovo</button
					>
					{#if keyboardOpen}
						<MathKeypad
							profile={keypadProfile}
							onprofile={setKeypadProfile}
							search={searchOpen}
							onsearchclose={() => (searchOpen = false)}
							oninsert={(latex) => mathApi?.insert(latex)}
							oncommand={(command) => mathApi?.command(command)}
							onchemstart={() => mathApi?.chem.start()}
							onchem={(token) => mathApi?.chem.type(token)}
							onchembackspace={() => mathApi?.chem.backspace()}
							onchemstop={() => mathApi?.chem.stop()}
							math={mathSettingsOf(store.source)}
							onmath={(patch) =>
								store.apply((d) =>
									setField(d, { field: 'math' }, { ...mathSettingsOf(d), ...patch })
								)}
							ondone={() => {
								// As the Enter key in the field: keys it still held arrive first;
								// `done` is the next placeholder, and closes the row after the last one.
								mathApi?.flush();
								mathApi?.done();
							}}
						/>
					{/if}
				</div>
			{/key}
		{:else if imagePanel}
			<form class="row panel" aria-label="Obrázek" onsubmit={saveImage}>
				<label class="grow">
					<span>Popis obrázku</span>
					<!-- svelte-ignore a11y_autofocus -->
					<input bind:value={imagePanel.alt} placeholder="Popiš, co je na obrázku" autofocus />
				</label>
				<div class="panel-actions">
					<button type="submit" class="text-button primary">Uložit</button>
					<button type="button" class="text-button" onclick={() => (picking = 'change')}
						>Změnit obrázek</button
					>
					<button
						type="button"
						class="text-button"
						onclick={() => {
							imagePanel = null;
							focusText();
						}}>Zrušit</button
					>
				</div>
			</form>
		{:else if source}
			{#if chosenSource}
				<div class="row">
					<button
						type="button"
						class="text-button"
						disabled={!visualOk}
						title={visualOk
							? undefined
							: 'Text obsahuje něco, co se dá upravit jen jako text (například HTML).'}
						onclick={showVisual}><Type size={14} aria-hidden="true" /> Upravit vizuálně</button
					>
				</div>
			{/if}
		{:else}
			<div class="row" role="toolbar" aria-label="Formátování textu">
				<button
					type="button"
					class={['tool', { on: active('bold') }]}
					aria-pressed={active('bold')}
					title="Tučně (Ctrl+B)"
					aria-label="Tučně"
					onmousedown={keepFocus}
					onclick={() => run((c) => c.toggleBold().run())}><Bold size={16} /></button
				>
				<button
					type="button"
					class={['tool', { on: active('italic') }]}
					aria-pressed={active('italic')}
					title="Kurzíva (Ctrl+I)"
					aria-label="Kurzíva"
					onmousedown={keepFocus}
					onclick={() => run((c) => c.toggleItalic().run())}><Italic size={16} /></button
				>
				{#if !inline}
					<button
						type="button"
						class={['tool', { on: active('heading') }]}
						aria-pressed={active('heading')}
						title="Nadpis (napiš ## a mezeru)"
						aria-label="Nadpis"
						disabled={inTable}
						onmousedown={keepFocus}
						onclick={() => run((c) => c.toggleHeading({ level: 2 }).run())}
						><Heading size={16} /></button
					>
					<button
						type="button"
						class={['tool', { on: list !== 'none' }]}
						title={LIST_STEPS[list].title}
						aria-label={LIST_STEPS[list].label}
						disabled={inTable}
						onmousedown={keepFocus}
						onclick={cycleList}
						>{#if list === 'ordered'}<ListOrdered size={16} />{:else}<List size={16} />{/if}</button
					>
					<button
						type="button"
						class={['tool', { on: active('blockquote') }]}
						aria-pressed={active('blockquote')}
						title="Citace (napiš > a mezeru)"
						aria-label="Citace"
						disabled={inTable}
						onmousedown={keepFocus}
						onclick={() => run((c) => c.toggleBlockquote().run())}
						><span class="quote-glyph" aria-hidden="true">„“</span></button
					>
				{/if}
				<button
					type="button"
					class="tool"
					title="Vzorec (napiš $x^2$)"
					aria-label="Vzorec"
					onmousedown={keepFocus}
					onclick={insertMath}><Sigma size={16} /></button
				>
				{#if !inline}
					<button
						type="button"
						class={['tool', { on: active('image') }]}
						title="Obrázek"
						aria-label="Obrázek"
						onmousedown={keepFocus}
						onclick={openImage}><ImageIcon size={16} /></button
					>
					<Menu label="Tabulka" icon={Table} class="table-menu" disabled={inTable}>
						<TableSizePicker onpick={insertTable} />
					</Menu>
				{/if}
				<Menu label="Další formátování" icon={Ellipsis} placement="bottom-end">
					<MenuItem icon={CodeXml} onclick={showSource}>Upravit jako text (Markdown)</MenuItem>
				</Menu>
			</div>
		{/if}
	{/if}

	<!-- Inside the field, so that the focus the dialog takes is not the teacher leaving it. -->
	{#if picking}
		<ImagePickerModal onselect={placeImage} onclose={() => (picking = null)} />
	{/if}

	{#if refused}<p class="note quiet" role="status">{refused}</p>{/if}
	{#each issues.errors as error, i (i)}
		<p class="note error">{error.message}</p>
	{/each}
	{#each issues.warnings as warning, i (i)}
		<p class="note warning">{warning.message}</p>
	{/each}
</div>

<style>
	.rich-field {
		position: relative;
		display: flex;
		flex-direction: column;
		min-width: 0;
		border: 1px solid transparent;
		border-bottom-color: var(--e-field-rest-rule);
		border-radius: var(--radius-xs);
		background: var(--e-field-rest);
		color: var(--e-text);
	}
	.rich-field:hover:not(.disabled):not(.focused) {
		background: var(--e-field-hover);
	}
	.rich-field.focused {
		background: var(--surface);
		border-color: var(--e-focus-ring);
		outline: 2px solid var(--primary);
		outline-offset: 0;
	}
	.rich-field.invalid {
		box-shadow: inset 2px 0 0 var(--e-error);
	}

	.surface,
	.source {
		min-width: 0;
		padding: 0 8px;
	}
	.source {
		padding: 0 8px;
	}

	/* The text itself: the editor's DOM, so styled through :global. */
	.surface :global(.rich-content) {
		min-height: calc(3lh + 12px);
		max-height: 60vh;
		overflow-y: auto;
		padding: 6px 0;
		outline: none;
		line-height: 1.5;
		overflow-wrap: anywhere;
		white-space: pre-wrap;
	}
	.inline .surface :global(.rich-content) {
		min-height: 0;
		padding: 6px 0;
	}
	.surface :global(.rich-content > :first-child) {
		margin-top: 0;
	}
	.surface :global(.rich-content > :last-child) {
		margin-bottom: 0;
	}
	.surface :global(.rich-content p) {
		margin: 0 0 0.6em;
	}
	.surface :global(.rich-content [data-level]) {
		margin: 0.6em 0 0.3em;
		line-height: 1.3;
	}
	.surface :global(.rich-content [data-level='1']) {
		font-size: 1.35em;
	}
	.surface :global(.rich-content [data-level='2']) {
		font-size: 1.2em;
	}
	.surface :global(.rich-content [data-level='3']) {
		font-size: 1.05em;
	}
	.surface :global(.rich-content ul),
	.surface :global(.rich-content ol) {
		margin: 0 0 0.6em;
		padding-left: 1.4em;
	}
	.surface :global(.rich-content li p) {
		margin: 0;
	}
	.surface :global(.rich-content blockquote) {
		margin: 0 0 0.6em;
		padding-left: 10px;
		border-left: 3px solid var(--e-border);
		font-style: italic;
		color: var(--e-text-muted);
	}
	.surface :global(.rich-content code) {
		font-family: var(--font-code);
		font-size: 0.9em;
		background: var(--e-field-rest);
		border-radius: 3px;
		padding: 0 3px;
	}
	.surface :global(.rich-content pre) {
		font-family: var(--font-code);
		background: var(--e-field-rest);
		border-radius: var(--radius-xs);
		padding: 6px 8px;
		white-space: pre-wrap;
	}
	.surface :global(.rich-content pre code) {
		background: none;
		padding: 0;
	}
	/* Room under and beside a table for its +, always there, so that nothing moves when it shows. */
	.surface :global(.rich-content .tableWrapper) {
		margin: 0;
		padding: 0 18px 20px 0;
		overflow-x: auto;
	}
	/* Each cell draws its own lines: collapsed ones stay behind when a row is carried. */
	.surface :global(.rich-content table) {
		border-collapse: separate;
		border-spacing: 0;
		border: solid var(--e-border);
		border-width: 1px 0 0 1px;
	}
	.surface :global(.rich-content td),
	.surface :global(.rich-content th) {
		border: solid var(--e-border);
		border-width: 0 1px 1px 0;
		padding: 4px 8px;
		min-width: 3em;
		vertical-align: top;
		/* As in the app: a column is as wide as its longest word, and a wide table scrolls. */
		overflow-wrap: break-word;
	}
	.surface :global(.rich-content .selectedCell) {
		background: var(--primary-dark-08);
	}
	.surface :global(.rich-content .aside) {
		transition: transform 0.15s;
	}
	.surface :global(.rich-content .carried) {
		position: relative;
		z-index: 1;
		background: var(--surface);
		box-shadow: var(--shadow-medium);
	}
	/* One lifted line, not a row of lifted cells: no shadow where they meet. */
	.surface :global(.rich-content .carried.row) {
		clip-path: inset(-20px 0);
	}
	.surface :global(.rich-content .carried.column) {
		clip-path: inset(0 -20px);
	}
	.surface :global(.rich-content th) {
		font-weight: 600;
		text-align: left;
	}
	.surface :global(.rich-content td p),
	.surface :global(.rich-content th p) {
		margin: 0;
	}
	.surface :global(.rich-content img) {
		max-width: 100%;
		max-height: 220px;
		vertical-align: middle;
		border-radius: var(--radius-xs);
	}
	.surface :global(.rich-content img.ProseMirror-selectednode),
	.surface :global(.rich-content .math.ProseMirror-selectednode) {
		outline: 2px solid var(--primary);
	}
	.surface :global(.rich-content hr) {
		border: 0;
		border-top: 1px solid var(--e-border);
	}
	.surface :global(.math) {
		cursor: pointer;
		border-radius: 3px;
		padding: 0 1px;
	}
	.surface :global(.math:hover) {
		background: var(--e-field-hover);
	}
	.surface :global(.math-display) {
		display: block;
		text-align: center;
		margin: 0.3em 0;
	}
	/* An empty box of a template, still to fill: in the accent, so it reads as a gap. */
	.surface :global(.math .math-slot) {
		color: var(--e-accent-text);
	}
	.surface :global(.math-empty),
	.surface :global(.math-error) {
		font-family: var(--font-code);
		font-size: 0.9em;
		color: var(--e-text-muted);
	}
	/* A placeholder is a cue, not something the teacher wrote: faint and italic. */
	.surface :global(.rich-content p.is-editor-empty:first-child::before) {
		content: attr(data-placeholder);
		float: left;
		height: 0;
		pointer-events: none;
		color: var(--e-text-faint);
		font-style: italic;
	}
	.waiting {
		color: var(--e-text);
	}

	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px;
		padding: 3px 4px;
		border-top: 1px solid var(--e-border);
	}
	.tool {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border: 0;
		border-radius: var(--radius-xs);
		background: none;
		color: var(--e-text-muted);
		cursor: pointer;
	}
	.tool:hover:not(:disabled) {
		background: var(--e-field-hover);
		color: var(--e-text);
	}
	.tool:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.quote-glyph {
		font-family: Georgia, 'Times New Roman', serif;
		font-size: 20px;
		font-weight: 400;
		line-height: 1;
		letter-spacing: -1px;
		/* The low „ and the high “ together sit centred, like an icon. */
		transform: translateY(-1px);
	}
	.tool.on {
		background: var(--e-field-rest);
		color: var(--primary);
	}
	.row :global(.menu) {
		margin-left: auto;
	}
	/* One of the tools, though it opens a panel: it looks and sits like them. */
	.row :global(.table-menu) {
		margin-left: 0;
	}
	.row :global(.table-menu .menu-trigger) {
		justify-content: center;
		width: 28px;
		height: 28px;
		padding: 0;
		border: 0;
		border-radius: var(--radius-xs);
	}

	.panel {
		gap: 8px 12px;
		padding: 8px;
		align-items: end;
	}
	.panel label {
		display: flex;
		flex-direction: column;
		gap: 2px;
		font-size: var(--text-xs);
		color: var(--e-text-muted);
	}
	.panel label.grow {
		flex: 1 1 12rem;
	}
	/* The formula row: one field in the text's own look, then ⌨, ⋯ and Hotovo. */
	.formula {
		gap: 2px 4px;
		padding: 4px 4px 4px 8px;
	}
	.formula :global(.menu) {
		margin-left: 0;
	}
	.math-field,
	.math-latex {
		flex: 1 1 12rem;
		min-width: 0;
	}
	.math-field :global(math-field) {
		display: block;
		width: 100%;
		min-height: 28px;
		padding: 2px 0;
		border: 0;
		outline: 0;
		background: transparent;
		color: var(--e-text);
		font-size: 1.05em;
		--caret-color: var(--primary);
		--selection-background-color: var(--primary-dark-12);
		--contains-highlight-background-color: transparent;
		--placeholder-color: var(--e-text-faint);
		--smart-fence-color: var(--e-text-faint);
	}
	/* One keyboard button and no menu: the row's own controls. */
	.math-field :global(math-field::part(virtual-keyboard-toggle)),
	.math-field :global(math-field::part(menu-toggle)) {
		display: none;
	}
	.math-latex {
		font: inherit;
		font-family: var(--font-code);
		font-size: var(--text-m);
		padding: 4px 0;
		border: 0;
		outline: 0;
		background: transparent;
		color: var(--e-text);
		resize: none;
	}

	.panel input {
		font: inherit;
		font-size: var(--text-s);
		padding: 4px 6px;
		border: 1px solid var(--e-border);
		border-radius: var(--radius-xs);
		background: var(--surface);
		color: var(--e-text);
	}
	.panel-actions {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-left: auto;
	}
	.text-button {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		font: inherit;
		font-size: var(--text-s);
		padding: 4px 10px;
		border: 1px solid var(--e-border);
		border-radius: var(--radius-xs);
		background: var(--surface);
		color: var(--e-text);
		cursor: pointer;
	}
	.text-button.primary {
		background: var(--primary);
		border-color: var(--primary);
		color: var(--e-text);
	}
	.text-button:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.note {
		margin: 0;
		padding: 2px 8px 4px;
		font-size: var(--text-xs);
		line-height: 1.45;
	}
	.note.quiet {
		color: var(--e-text-muted);
	}
	.note.error {
		color: var(--e-error-text);
	}
	.note.warning {
		color: var(--e-warning-text);
	}
	.disabled {
		background: none;
		color: var(--e-text-muted);
	}
</style>
