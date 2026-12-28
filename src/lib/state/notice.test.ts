import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOTICE_MS, Notices } from './notice.svelte';

describe('the shared notice', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	it('holds one notice at a time, the newest', () => {
		const notices = new Notices();
		notices.show({ text: 'první' });
		notices.show({ text: 'druhá' });
		expect(notices.current?.text).toBe('druhá');
	});

	it('goes by itself after six seconds', () => {
		const notices = new Notices();
		notices.show({ text: 'Karta smazána' });
		vi.advanceTimersByTime(NOTICE_MS - 1);
		expect(notices.current).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(notices.current).toBeNull();
	});

	it('stays while it is paused and gets its full time again after', () => {
		const notices = new Notices();
		notices.show({ text: 'Karta smazána' });
		vi.advanceTimersByTime(NOTICE_MS - 100);
		notices.pause();
		vi.advanceTimersByTime(NOTICE_MS * 3);
		expect(notices.current).not.toBeNull();
		notices.resume();
		vi.advanceTimersByTime(NOTICE_MS - 1);
		expect(notices.current).not.toBeNull();
		vi.advanceTimersByTime(1);
		expect(notices.current).toBeNull();
	});

	it('a newer notice restarts the clock, and the older one cannot take it away early', () => {
		const notices = new Notices();
		notices.show({ text: 'první' });
		vi.advanceTimersByTime(NOTICE_MS - 10);
		notices.show({ text: 'druhá' });
		vi.advanceTimersByTime(20);
		expect(notices.current?.text).toBe('druhá');
	});

	it('can be dismissed', () => {
		const notices = new Notices();
		notices.show({ text: 'x' });
		notices.dismiss();
		expect(notices.current).toBeNull();
	});
});

/**
 * Where a notice is drawn, for the page and any pile of dialogs. `Modal` is the only
 * dialog there is (`notice-places.test.ts`), so what holds here holds for each of them.
 */
describe('a notice belongs to the place that raised it', () => {
	beforeEach(() => vi.useFakeTimers());
	afterEach(() => vi.useRealTimers());

	const shown = (...places: Notices[]) => places.map((place) => place.shown?.text ?? null);

	it("a dialog opened later does not take the page's notice; it waits and comes back with its full time", () => {
		const page = new Notices();
		page.show({ text: 'Lekce smazána.' });
		vi.advanceTimersByTime(NOTICE_MS - 100);
		const dialog = page.dialog();
		const close = dialog.open();
		expect(shown(page, dialog)).toEqual([null, null]);
		vi.advanceTimersByTime(NOTICE_MS * 5);
		close();
		expect(shown(page)).toEqual(['Lekce smazána.']);
		vi.advanceTimersByTime(NOTICE_MS - 1);
		expect(shown(page)).toEqual(['Lekce smazána.']);
		vi.advanceTimersByTime(1);
		expect(shown(page)).toEqual([null]);
	});

	it('what the page says while a dialog is open waits too', () => {
		const page = new Notices();
		const close = page.dialog().open();
		page.show({ text: 'Karta dopsána.' });
		vi.advanceTimersByTime(NOTICE_MS * 5);
		expect(shown(page)).toEqual([null]);
		close();
		expect(shown(page)).toEqual(['Karta dopsána.']);
	});

	it('a dialog leaves its notice to the place beneath it, newer than what waited there', () => {
		const page = new Notices();
		page.show({ text: 'starší' });
		const dialog = page.dialog();
		const close = dialog.open();
		dialog.show({ text: 'Pojem odebrán.' });
		expect(shown(page, dialog)).toEqual([null, 'Pojem odebrán.']);
		close();
		expect(shown(page, dialog)).toEqual(['Pojem odebrán.', null]);
	});

	it('what a closed dialog says late goes where its notice went', () => {
		const page = new Notices();
		const dialog = page.dialog();
		dialog.open()();
		dialog.show({ text: 'pozdě' });
		expect(shown(page, dialog)).toEqual(['pozdě', null]);
	});

	it('a cleared notice is gone from the page and from every dialog', () => {
		const page = new Notices();
		page.show({ text: 'a' });
		const dialog = page.dialog();
		const close = dialog.open();
		dialog.show({ text: 'b' });
		page.clear();
		close();
		expect(shown(page, dialog)).toEqual([null, null]);
	});

	it('in any order of opening, closing and saying, one place at most shows a notice, and it is the top one', () => {
		// Every sequence of five moves; a dialog may close under another one.
		const MOVES = ['open', 'close top', 'close first', 'page says', 'top says'] as const;
		const sequences = (length: number): (typeof MOVES)[number][][] =>
			length === 0 ? [[]] : sequences(length - 1).flatMap((s) => MOVES.map((m) => [...s, m]));
		for (const sequence of sequences(5)) {
			const page = new Notices();
			const all = [page];
			let open: { place: Notices; close: () => void }[] = [];
			let said = 0;
			/** Which notice was raised while which dialogs were open: those it may be seen in. */
			const allowed = new Map<string, Notices[]>();
			const say = (place: Notices, beneath: Notices[]) => {
				const text = `n${said++}`;
				allowed.set(text, [...beneath, place]);
				place.show({ text });
			};
			for (const move of sequence) {
				if (move === 'open') {
					const place = page.dialog();
					all.push(place);
					open = [...open, { place, close: place.open() }];
				} else if (move === 'page says') say(page, []);
				else if (move === 'top says') {
					const places = [page, ...open.map((o) => o.place)];
					say(places.at(-1)!, places.slice(0, -1));
				} else {
					const gone = move === 'close top' ? open.at(-1) : open[0];
					gone?.close();
					open = open.filter((o) => o !== gone);
				}
				const top = open.at(-1)?.place ?? page;
				for (const place of all) {
					if (place.shown === null) continue;
					expect(place, sequence.join(', ')).toBe(top);
					expect(allowed.get(place.shown.text), sequence.join(', ')).toContain(place);
				}
			}
			// What was said last is never lost: with every dialog closed the page shows it.
			for (const { close } of [...open].reverse()) close();
			if (said > 0) expect(page.shown?.text, sequence.join(', ')).toBe(`n${said - 1}`);
			page.clear();
		}
	});
});
