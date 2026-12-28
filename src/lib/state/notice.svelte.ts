import type { Ref } from '$lib/domain/ref';
import type { UndoEntry } from './doc-store.svelte';

/** How long a notice stays before it goes by itself. */
export const NOTICE_MS = 6000;

export interface Notice {
	/** A new one for every `show`, so a repeat of the same text restarts the timer and the animation. */
	id: number;
	text: string;
	/**
	 * The undo entry the action recorded. "Vrátit zpět" is offered only while it is
	 * still the top of the store's stack, so a notice can never undo a later edit.
	 */
	entry?: UndoEntry;
	/** Selected after the undo, so the teacher lands where the action took place. */
	ref?: Ref;
}

let count = 0;

/** The open dialogs, the last one on top. The page is under all of them. */
class Dialogs {
	open = $state.raw<Notices[]>([]);
}

/**
 * What one place of the editor says about what it has just done: "Karta smazána",
 * "Karta odebrána z lekce …". One at a time, and it goes by itself. A notice that has
 * to be read carefully belongs in a dialog.
 *
 * A place is the page or one open dialog, and a notice belongs to the place that
 * raised it (`useNotices` in `ui/context.ts`). Only the place on top shows its notice,
 * because everything under a modal dialog is inert:
 *  - under a dialog a notice waits, its clock stopped, and shows when the dialog closes;
 *  - a dialog that closes leaves its notice to the place beneath it, unless that has a
 *    newer one;
 *  - so a notice never goes up, into a dialog opened after it.
 */
export class Notices {
	/** The notice this place holds, on screen or waiting. Drawing reads `shown`. */
	current = $state<Notice | null>(null);
	#timer: ReturnType<typeof setTimeout> | undefined;
	#dialogs: Dialogs;
	/** The page; for the page itself, itself. */
	#page: Notices;
	/** Once closed, the place that got this dialog's notice, and gets any that comes late. */
	#heir: Notices | undefined;

	/** Without a `page` this is one. A dialog's is made by `dialog()`. */
	constructor(page?: Notices) {
		this.#page = page ?? this;
		this.#dialogs = page === undefined ? new Dialogs() : page.#dialogs;
	}

	get #top(): Notices {
		return this.#dialogs.open.at(-1) ?? this.#page;
	}

	/** A dialog is open over this place. */
	get covered(): boolean {
		return this.#top !== this;
	}

	/** The notice to draw here now. */
	get shown(): Notice | null {
		return this.covered ? null : this.current;
	}

	/** The notices of a dialog about to open over the page. */
	dialog(): Notices {
		return new Notices(this.#page);
	}

	/** The dialog is on screen, over everything else. Returns what to call when it closes. */
	open(): () => void {
		this.#top.pause();
		this.#heir = undefined;
		this.#dialogs.open = [...this.#dialogs.open, this];
		this.resume();
		return () => this.#close();
	}

	#close(): void {
		const at = this.#dialogs.open.indexOf(this);
		if (at < 0) return;
		const beneath = this.#dialogs.open[at - 1] ?? this.#page;
		this.#dialogs.open = this.#dialogs.open.filter((place) => place !== this);
		this.#heir = beneath;
		// Whichever was said last: the page may have said something under the dialog since.
		if (this.current !== null && this.current.id > (beneath.current?.id ?? 0))
			beneath.current = this.current;
		this.dismiss();
		this.#top.resume();
	}

	show(input: { text: string; entry?: UndoEntry; ref?: Ref }): void {
		if (this.#heir !== undefined) return this.#heir.show(input);
		this.current = { id: ++count, ...input };
		this.resume();
	}

	dismiss(): void {
		this.pause();
		this.current = null;
	}

	/** Another course is open: what was said about the last one goes, wherever it is. */
	clear(): void {
		for (const place of [this.#page, ...this.#dialogs.open]) place.dismiss();
	}

	/** While the pointer or focus is on the notice it is being read, so it stays. */
	pause(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
	}

	/** Start the clock, from the beginning. It stands while the notice cannot be seen. */
	resume(): void {
		this.pause();
		if (this.current === null || this.covered) return;
		this.#timer = setTimeout(() => this.dismiss(), NOTICE_MS);
	}
}

/**
 * The page's own notices, for work that belongs to no dialog: the AI queue, the
 * backpack. A component asks `useNotices()` instead, which knows the dialog it is in
 * (`notice-places.test.ts` lists who may import this).
 */
export const pageNotices = new Notices();
