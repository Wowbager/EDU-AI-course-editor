<script lang="ts">
	/**
	 * The editor shell: tree · one card · preview (plan §4).
	 *
	 * The centre column holds exactly one card. It used to stack every card in the
	 * lesson, with one expanded and the rest collapsed to a summary line, and the
	 * honest report was that you could not tell what was going on in a lesson: the
	 * shape of the lesson was buried in the same column as the work. The shape now
	 * lives in the tree on the left, where it can be read at a glance, and this
	 * column is only ever the thing being written.
	 *
	 * Desktop only, targeting 1440 and degrading to 1280 — a teacher builds a lesson
	 * at a desk, and the preview column is what makes the tool honest.
	 */
	import { onMount, untrack } from 'svelte';
	import { DraftSession } from '$lib/state/draft-session.svelte';
	import { readDraft } from '$lib/state/draft';
	import {
		draftKeyFor,
		listLocalCourses,
		mergeCourses,
		readMeta,
		readOpenCourse,
		type CourseEntry,
		type CourseMeta
	} from '$lib/state/courses';
	import { listArchivedDrafts, readArchivedDraft } from '$lib/state/draft-archive';
	import type { CourseSummary } from '$lib/domain/versions';
	import { readLayout, writeLayout } from '$lib/state/layout-prefs';
	import { restoreShown } from '$lib/state/deleted-pictures';
	import { DocStore } from '$lib/state/doc-store.svelte';
	import { ai } from '$lib/state/ai.svelte';
	import { aiPanel } from '$lib/state/ai-panel.svelte';
	import { setNotices, setStepView, setStore, setVersions } from '$lib/ui/context';
	import { StepView } from '$lib/state/step-view.svelte';
	import { VersionStore } from '$lib/state/versions/version-store.svelte';
	import { BrowserBackend } from '$lib/state/versions/browser';
	import { ServerBackend, workspaceKey } from '$lib/state/versions/server-backend';
	import { browser } from '$app/env';
	import Sidebar from '$lib/editor/Sidebar.svelte';
	import Topbar from '$lib/editor/Topbar.svelte';
	import CardEditor from '$lib/editor/CardEditor.svelte';
	import PreviewColumn from '$lib/editor/PreviewColumn.svelte';
	import ValidationPanel from '$lib/editor/ValidationPanel.svelte';
	import RepairDialog from '$lib/editor/RepairDialog.svelte';
	import Toast from '$lib/editor/Toast.svelte';
	import CourseSettings from '$lib/editor/CourseSettings.svelte';
	import LessonSettings from '$lib/editor/LessonSettings.svelte';
	import CardSettings from '$lib/editor/CardSettings.svelte';
	import FocusField from '$lib/ui/FocusField.svelte';
	import { importOver, pasteBlock, pasteStep, setField } from '$lib/domain/commands';
	import { withStarter } from '$lib/domain/starter';
	import { fromClipboard, toClipboard } from '$lib/domain/clipboard';
	import { pageNotices as notices } from '$lib/state/notice.svelte';
	import { firstField, focusSelectedCard } from '$lib/ui/focus-after';
	import { tick } from 'svelte';
	import { importCourseJson, emptyCourse, ParseError, summariseIssues } from '$lib/domain/document';
	import { newCourseId } from '$lib/domain/ids';
	import { looksLikeGpfTaxonomy, skillConfigFromGpfTaxonomy } from '$lib/domain/skill-config';
	import { derivedBlockName } from '$lib/domain/derive';
	import { lessonLabel } from '$lib/domain/naming';
	import { fieldSpec } from '$lib/ui/fields';
	import { loadSkillConfig } from '$lib/api/client';
	import type { ImportNote } from '$lib/domain/legacy';
	import { X } from '@lucide/svelte';
	import { cardsCount, counted } from '$lib/domain/plural';

	const store = new DocStore();
	const restorePictures = () => void restoreShown(store.source);
	store.onstep = restorePictures;
	setStore(store);
	setNotices(notices);
	setStepView(new StepView());
	/**
	 * The open course's version history (`state/versions/`). Loaded whenever the
	 * course changes — a new course, an import, a restored draft — and nothing else:
	 * an edit changes the working copy, never the history.
	 */
	const key = browser ? workspaceKey() : null;
	const versions = new VersionStore([
		new BrowserBackend(),
		...(key !== null ? [new ServerBackend(key)] : [])
	]);
	setVersions(versions);
	const courseId = $derived(store.doc.course_id);
	$effect(() => {
		const id = courseId;
		untrack(() => void versions.load(id));
	});
	let recovery = $state<DraftSession | null>(null);

	$effect(() => {
		const session = recovery;
		// Track all durable values; the writer reads the freshest state at flush time.
		void JSON.stringify(store.source);
		void JSON.stringify(store.selection);
		void store.mode;
		void store.showFeedback;
		if (session) untrack(() => session.schedule());
	});

	/** The notice has buttons when saving is stuck; those stay until dealt with. */
	const recoveryStuck = $derived(recovery?.status === 'blocked' || recovery?.status === 'error');
	// "Obnoven koncept…" is news for a moment, not a state: it goes by itself unless
	// it carries a button. Only the message is tracked, so typing (which flips the
	// status) does not restart the clock.
	$effect(() => {
		const session = recovery;
		const message = session?.message;
		if (!session || !message) return;
		const timer = setTimeout(() => {
			const stuck = session.status === 'blocked' || session.status === 'error';
			if (!stuck && session.message === message) session.message = '';
		}, 8000);
		return () => clearTimeout(timer);
	});

	let sidebarCollapsed = $state(false);
	/**
	 * `null` until the remembered layout has been read on mount; the preview shows
	 * as expanded meanwhile. Nothing is written back while it is `null`, so the
	 * defaults of a page that has not looked yet never overwrite what was saved.
	 */
	let previewCollapsed = $state<boolean | null>(null);
	/** The right side shows AI pomocník rather than the preview (remembered with the layout). */
	let aiTab = $state(false);
	/** Set two frames after mount, so restoring a folded panel does not animate. */
	let settled = $state(false);

	$effect(() => {
		const preview = previewCollapsed;
		const sidebar = sidebarCollapsed;
		const tab = aiTab;
		if (preview === null) return;
		writeLayout(localStorage, {
			sidebarCollapsed: sidebar,
			previewCollapsed: preview,
			aiTab: tab
		});
	});

	let showValidation = $state(false);
	let repairTarget = $state<{ blockId: string; stepId?: string } | null>(null);
	let importNotes = $state<ImportNote[]>([]);
	let reviewOpen = $state(false);

	/**
	 * „Moje kurzy“: the local drafts are known at once; the server's histories and
	 * the durable copies arrive async and merge in while the box may already be
	 * open. A place that cannot be reached contributes nothing, never an error.
	 */
	let courseEntries = $state<CourseEntry[]>([]);
	let serverCourses = $state<CourseSummary[]>([]);
	function refreshCourses() {
		courseEntries = mergeCourses(listLocalCourses(localStorage), serverCourses);
	}
	function refreshRemoteCourses() {
		void Promise.all([versions.listAll(), listArchivedDrafts().catch(() => [] as CourseMeta[])])
			.then(([histories, archived]) => {
				serverCourses = histories;
				courseEntries = mergeCourses([...listLocalCourses(localStorage), ...archived], histories);
			})
			.catch(() => {});
	}

	/**
	 * Set when a file was imported. Nothing in it has been "touched", so its
	 * unfinished parts would stay quiet (`ui/issue-visibility.ts`); one calm line
	 * says there is something left, instead of painting it all red. A restored draft
	 * does not set it: its unfinished parts are the teacher's own, and the top bar's
	 * "N k dokončení" already counts them.
	 */
	let inherited = $state(false);
	let importError = $state<string | null>(null);
	/** What a file that failed to load got wrong, for whoever has to fix the file. */
	let importDetails = $state<string[]>([]);

	/**
	 * Which settings panel is open, if any. One variable rather than three booleans,
	 * because the three are mutually exclusive and a modal stack is not a thing this
	 * screen should be able to produce. It lives here and not in `DocStore`: the
	 * store carries what the domain reads, and no command has an opinion about
	 * dialogs.
	 */
	let modal = $state<
		| { kind: 'course' }
		| { kind: 'lesson'; lessonId: string; focusName?: boolean }
		| { kind: 'card'; blockId: string }
		| null
	>(null);

	const doc = $derived(store.doc);
	/**
	 * Which lesson is being worked on.
	 *
	 * A ref does not always carry a `lessonId` — `setField` returns one addressed at
	 * the block, and a click in the preview reports what it can see. So the lesson is
	 * resolved from the selected card when the ref is silent about it, and only then
	 * from the first lesson in the course. Everything else on the screen reads this
	 * one value, including the tree, which is what keeps the highlight on the left
	 * and the card in the middle from ever disagreeing.
	 */
	const lesson = $derived.by(() => {
		const selection = store.selection;
		if (selection?.lessonId !== undefined) {
			return doc.lessons.find((l) => l.lesson_id === selection.lessonId);
		}
		if (selection?.blockId !== undefined) {
			const owner = (store.index.lessonsByBlock.get(selection.blockId) ?? [])[0];
			if (owner !== undefined) return doc.lessons.find((l) => l.lesson_id === owner);
			// A card in no lesson at all. Belonging to the first lesson would be a lie.
			if (doc.blocks.some((b) => b.block_id === selection.blockId)) return undefined;
		}
		return doc.lessons[0];
	});
	const selectedBlock = $derived(
		store.selection?.blockId !== undefined
			? doc.blocks.find((b) => b.block_id === store.selection?.blockId)
			: undefined
	);
	/** The card in the editor column, and the card the preview shows. */
	const card = $derived(
		selectedBlock ??
			(lesson !== undefined
				? doc.blocks.find((b) => b.block_id === lesson.blocks[0]?.block_id)
				: undefined)
	);
	const binding = $derived(
		card === undefined ? undefined : lesson?.blocks.find((b) => b.block_id === card.block_id)
	);
	/** A card in no lesson at all: editable, but the student never reaches it. */
	const orphaned = $derived(
		card !== undefined && (store.index.lessonsByBlock.get(card.block_id) ?? []).length === 0
	);

	/**
	 * The card's place in its lesson, used only to name a card that has no text yet.
	 * It has to be the same number the tree shows, or the placeholder in the heading
	 * and the line in the sidebar would name one card two ways.
	 */
	const cardPosition = $derived.by(() => {
		if (card === undefined || lesson === undefined) return undefined;
		const i = lesson.blocks.findIndex((b) => b.block_id === card.block_id);
		return i < 0 ? undefined : i + 1;
	});
	const nameSpec = fieldSpec('block', 'name');

	async function onimport(file: File) {
		importError = null;
		importDetails = [];
		try {
			const text = await file.text();

			// The same control takes the taxonomy export from the admin page. It is a
			// list of domains, not a course, and it replaces the dimension set rather
			// than the document.
			const parsed: unknown = JSON.parse(text);
			if (looksLikeGpfTaxonomy(parsed)) {
				store.skillConfig = skillConfigFromGpfTaxonomy(parsed, file.name.replace(/\.json$/i, ''));
				importNotes = [
					{
						code: 'IMPORT_SKILL_CONFIG',
						message: `Načtena sada dovedností „${file.name}“ — ${store.skillConfig.vector?.dimension_count} dovedností. Vektory se nově kontrolují proti ní.`
					}
				];
				return;
			}

			const { doc: imported, report } = importCourseJson(text);
			const id = imported.course_id;
			// A file never replaces work behind a confirm: it adds a course, opens
			// one this browser already knows, or updates the open one as a single
			// undoable edit. Nothing is lost, so nothing asks.
			const known =
				id === store.doc.course_id ||
				readMeta(localStorage, id) !== null ||
				localStorage.getItem(draftKeyFor(id)) !== null ||
				serverCourses.some((c) => c.courseId === id) ||
				(await readArchivedDraft(id).catch(() => null)) !== null;
			// A course that is known but cannot be opened comes from the file, as a new one does.
			let opened = id === store.doc.course_id;
			if (id !== store.doc.course_id) {
				if (recovery?.leave() === false) return;
				if (known) opened = await openCourse(id);
				if (!opened) {
					store.load(imported);
					recovery?.use(id);
				}
			}
			if (opened) store.applySource((d) => importOver(d, imported));
			inherited = true;
			// Every question gets its own card in the app; the teacher's cards stay
			// as they were written (`domain/groups.ts`).
			const { split, keptTogether } = store.splitQuestions();
			if (!opened) {
				// A file brings its number with it: recorded as a version, so the next
				// save cannot reuse the number it was already published under. Recorded
				// after the split, as the editor holds the course: before it, the split
				// itself made the new version read "upraveno" before any edit was made.
				void versions.recordImport($state.snapshot(store.source));
				store.selection =
					imported.lessons[0] !== undefined ? { lessonId: imported.lessons[0].lesson_id } : null;
			}
			importNotes = [...report.notes, ...splitNotes(split, keptTogether)];
			// `replace` keeps a copy of a draft that could not be read before writing over it.
			if (known && !opened) recovery?.replace();
			else recovery?.flush();
			notices.show({ text: opened ? 'Kurz aktualizován ze souboru.' : 'Kurz načten ze souboru.' });
			void loadConfig();
			refreshCourses();
		} catch (error) {
			importError = error instanceof Error ? error.message : String(error);
			if (error instanceof ParseError) {
				importDetails = summariseIssues(error.issues).map(
					(i) => `${i.path}: ${i.message}${i.count > 1 ? ` (${i.count}×)` : ''}`
				);
			}
		}
	}

	/** What splitting an imported course's questions did, said once and calmly. */
	function splitNotes(split: string[], keptTogether: string[]): ImportNote[] {
		const cards = cardsCount;
		return [
			...(split.length > 0
				? [
						{
							code: 'IMPORT_QUESTIONS_SPLIT',
							message: `${cards(split.length)} s více otázkami: každá otázka se teď žákovi hodnotí zvlášť. V editoru vypadají stejně.`
						}
					]
				: []),
			...(keptTogether.length > 0
				? [
						{
							code: 'IMPORT_QUESTIONS_KEPT_TOGETHER',
							message: `${cards(keptTogether.length)} s větvením mezi vlastními otázkami ${keptTogether.length === 1 ? 'zůstává celá' : 'zůstávají celé'} a hodnotí se jako celek, aby se nezměnila cesta žáka.`
						}
					]
				: [])
		];
	}

	/**
	 * Open another course. The current one is flushed first, so switching never
	 * loses a keystroke; the target opens from its draft, its durable copy, or its
	 * newest saved version — in that order. Undo belongs to a course: `store.load`
	 * starts it empty, so Zpět never walks into another course's work.
	 */
	async function openCourse(id: string): Promise<boolean> {
		if (id === store.doc.course_id) return true;
		if (recovery?.leave() === false) return false;
		const local = localStorage.getItem(draftKeyFor(id));
		const archived = local === null ? await readArchivedDraft(id).catch(() => null) : null;
		const text = local ?? archived?.text ?? null;
		let draft: ReturnType<typeof readDraft> | null = null;
		if (text !== null) {
			try {
				draft = readDraft(text);
			} catch {
				draft = null;
			}
		}
		if (draft !== null) {
			store.load(draft.doc);
			store.restoreReservations(draft.reserved);
			store.mode = draft.mode;
			store.showFeedback = draft.feedbackVisible ?? true;
			store.selection = draft.selection;
			store.dirty = true;
			store.splitQuestions();
		} else {
			await versions.load(id);
			const newest = versions.latest;
			const saved = newest === undefined ? null : await versions.get(newest.version);
			if (saved === null) {
				notices.show({ text: 'Kurz se nepodařilo otevřít.' });
				return false;
			}
			store.load(saved.doc);
			store.splitQuestions();
			store.selection =
				saved.doc.lessons[0] !== undefined ? { lessonId: saved.doc.lessons[0].lesson_id } : null;
		}
		recovery?.use(id);
		if (archived !== null) recovery?.markArchived(id);
		// A draft that could not be read is kept aside before the saved version replaces it.
		if (local !== null && draft === null) recovery?.replace();
		else recovery?.flush();
		inherited = false;
		importNotes = [];
		importError = null;
		importDetails = [];
		void loadConfig();
		refreshCourses();
		return true;
	}

	/** A fresh course beside the current one; the title is focused so naming happens now. */
	function newCourse() {
		if (recovery?.leave() === false) return;
		const id = newCourseId();
		store.load(emptyCourse(id, 'Nový kurz'));
		store.apply((d, r) => withStarter(d, r));
		store.dirty = false;
		recovery?.use(id);
		recovery?.flush();
		inherited = false;
		importNotes = [];
		importError = null;
		importDetails = [];
		void loadConfig();
		refreshCourses();
		void tick().then(() => {
			document.querySelector<HTMLInputElement>('.topbar input[aria-label="Název kurzu"]')?.focus();
		});
	}

	async function loadConfig() {
		// Both the initial seed and an import fire this without awaiting it, so two
		// requests can be in flight at once. Without the recheck the slower answer
		// wins, and the course is measured against another course's dimensions.
		const courseId = store.doc.course_id;
		const config = await loadSkillConfig(courseId);
		if (config !== null && store.doc.course_id === courseId) store.skillConfig = config;
	}

	// A card is always open — the editor column has nothing else to show. Without
	// this, entering a lesson would land on an empty column with nothing to type into.
	$effect(() => {
		const current = lesson;
		if (current === undefined || current.blocks.length === 0) return;
		const selected = store.selection?.blockId;
		if (selected !== undefined && current.blocks.some((b) => b.block_id === selected)) return;
		// A card that belongs to no lesson was selected on purpose, from the tree's
		// orphan list. Taking the selection away from it is how that list used to be
		// unusable: the click registered and the editor immediately jumped back.
		if (
			selected !== undefined &&
			doc.blocks.some((b) => b.block_id === selected) &&
			(store.index.lessonsByBlock.get(selected) ?? []).length === 0
		) {
			return;
		}
		store.selection = {
			lessonId: current.lesson_id,
			blockId: current.blocks[0].block_id
		};
	});

	// The cards the AI queue has yet to write show no complaints (`issue-visibility.ts`), and
	// the one the teacher opens is written next.
	store.awaiting = () => aiPanel.queue.pending;
	$effect(() => {
		const opened = store.selection?.blockId;
		if (opened !== undefined) untrack(() => aiPanel.queue.prioritise(opened));
	});

	onMount(() => {
		void ai.detect();
		const session = new DraftSession(store);
		recovery = session;
		const layout = readLayout(localStorage);
		sidebarCollapsed = layout.sidebarCollapsed;
		previewCollapsed = layout.previewCollapsed;
		aiTab = layout.aiTab;
		const flush = () => session.flush();
		const hidden = () => {
			if (document.visibilityState === 'hidden') flush();
		};
		const unload = (event: BeforeUnloadEvent) => {
			// Force a current write, including input in this same event turn.
			if (session.status !== 'blocked') session.schedule();
			flush();
			if (session.status !== 'saved') {
				event.preventDefault();
				event.returnValue = '';
			}
		};
		const changed = (event: StorageEvent) => {
			// Only the open course's draft key (and a cleared storage) count as another
			// tab's edit; another course's key and the layout are not conflicts.
			if (event.key === session.key || event.key === null) session.conflict();
		};
		window.addEventListener('beforeunload', unload);
		window.addEventListener('pagehide', flush);
		window.addEventListener('storage', changed);
		document.addEventListener('visibilitychange', hidden);
		let frame = 0;
		// Restore, or seed, before hydration is announced: a test (or a teacher)
		// typing at first sight must land in the course that will be saved. The only
		// async step is the durable copy's read, reached when the pointer's
		// localStorage key is gone (quota eviction); everything else is synchronous.
		void (async () => {
			// Typing that landed before hydration finished already made the document
			// dirty; seeding or restoring now would silently discard it.
			const restored = !store.dirty && session.restore();
			if (restored) {
				store.splitQuestions();
			}
			// A stored draft that could not be read pauses saving (`restore`), and nothing
			// here may switch it back on: the durable copy and the seed both `use` + `flush`,
			// which would write over the unread draft. The seed is then in memory only, and
			// only „Zálohovat původní a uložit tento kurz“ writes, after a backup.
			const blocked = session.status === 'blocked';
			if (!store.dirty && !restored && !blocked) {
				const open = readOpenCourse(localStorage);
				const archived = open !== null ? await readArchivedDraft(open).catch(() => null) : null;
				if (!store.dirty && archived !== null) {
					try {
						const draft = readDraft(archived.text);
						store.load(draft.doc);
						store.restoreReservations(draft.reserved);
						store.mode = draft.mode;
						store.showFeedback = draft.feedbackVisible ?? true;
						store.selection = draft.selection;
						store.dirty = true;
						store.splitQuestions();
						session.use(open!);
						session.markArchived(open!);
						session.flush();
						session.message = 'Obnoven koncept uložený v tomto prohlížeči.';
					} catch {
						// A corrupt copy falls through to the seed, like a corrupt key.
					}
				}
			}
			if (!store.dirty && !restored) {
				store.load(emptyCourse(newCourseId(), 'Nový kurz'));
				store.apply((d, r) => withStarter(d, r));
				store.dirty = false;
				if (!blocked) {
					session.use(store.doc.course_id);
					session.flush();
				}
			}
			void loadConfig();
			refreshCourses();
			refreshRemoteCourses();
			// Deterministic signal for tests (and the trace viewer) that hydration,
			// including draft restore and the initial seed, has finished. Set last,
			// so that it cannot be observed before the thing it claims to announce.
			document.documentElement.dataset.hydrated = 'true';
			frame = requestAnimationFrame(() => requestAnimationFrame(() => (settled = true)));
		})();
		return () => {
			cancelAnimationFrame(frame);
			flush();
			session.dispose();
			window.removeEventListener('beforeunload', unload);
			window.removeEventListener('pagehide', flush);
			window.removeEventListener('storage', changed);
			document.removeEventListener('visibilitychange', hidden);
		};
	});

	let preview = $state<ReturnType<typeof PreviewColumn>>();
	const flipPreview = () => (previewCollapsed = previewCollapsed !== true);

	function onkeydown(event: KeyboardEvent) {
		if (event.defaultPrevented) return;
		const meta = event.metaKey || event.ctrlKey;
		if (!meta) return;
		// AltGr arrives as Ctrl+Alt on Czech keyboards; it types characters, not commands.
		if (event.altKey) return;
		// A plain text input keeps no store state of its own (FocusField, which does, has
		// already consumed its Ctrl+Z), so its Ctrl+Z / Ctrl+Y are the browser's: they
		// undo the characters typed there, not the last edit of the course (#37).
		const undoKey = event.key === 'z' || event.key === 'y';
		if (undoKey && typesPlainText(event.target)) return;
		if (event.key === 'z' && !event.shiftKey) {
			event.preventDefault();
			store.undo();
		} else if ((event.key === 'z' && event.shiftKey) || event.key === 'y') {
			event.preventDefault();
			store.redo();
		} else if (event.key.toLowerCase() === 'b') {
			// Plain Ctrl+B is "bold" to anyone typing; only Ctrl+Shift+B is ours there.
			if (!event.shiftKey && typing(event.target)) return;
			event.preventDefault();
			if (event.shiftKey) void preview?.toggle();
			else sidebarCollapsed = !sidebarCollapsed;
		} else if (event.key.toLowerCase() === 'e') {
			event.preventDefault();
			showValidation = !showValidation;
		} else if (event.key.toLowerCase() === 'f') {
			// Allow Ctrl+F to open the browser's search.
			if (!event.shiftKey) return;
			event.preventDefault();

			store.showFeedback = !store.showFeedback;
		}
	}

	/** The step of the card in the editor column that `target` is in. */
	const stepAt = (target: EventTarget | null): string | undefined => {
		const id =
			target instanceof Element
				? target.closest<HTMLElement>('[data-step-id]')?.dataset.stepId
				: undefined;
		return card?.steps.some((s) => s.id === id) ? id : undefined;
	};

	/** Whether there is text selected for the browser's own copy to take. */
	const selectsText = (target: EventTarget | null) => {
		if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
			try {
				return target.selectionStart !== target.selectionEnd;
			} catch {
				return false; // an input type without a text selection
			}
		}
		const selection = window.getSelection();
		return selection !== null && !selection.isCollapsed && selection.toString() !== '';
	};

	/**
	 * Ctrl+C with no text selected copies what the teacher is in: the step when the
	 * cursor is in one, else the card. Selected text copies as text, as anywhere.
	 * Silent, as a copy is anywhere else (DESIGN.md: no toast nobody asked for).
	 */
	function oncopy(event: ClipboardEvent) {
		if (event.defaultPrevented || event.clipboardData === null || card === undefined) return;
		if (notices.covered) return;
		const target = event.target;
		// A formula field copies its own selection, from inside its shadow root.
		if (target instanceof Element && target.closest('math-field') !== null) return;
		if (selectsText(target)) return;
		const stepId = stepAt(target);
		const text = toClipboard(doc.course_id, card, stepId);
		if (text === null) return;
		event.preventDefault();
		event.clipboardData.setData('text/plain', text);
	}

	/**
	 * Ctrl+V of a copied card puts it after the card in the editor column; of a step,
	 * after the step the cursor is in, else at the end of the card. Runs before the
	 * fields' own paste, so a copied card never lands in a field as text. Anything
	 * else on the clipboard is pasted by the field as before.
	 */
	async function onpaste(event: ClipboardEvent) {
		if (event.defaultPrevented || notices.covered) return;
		const copied = fromClipboard(event.clipboardData?.getData('text/plain') ?? '');
		if (copied === null) return;
		event.preventDefault();
		event.stopPropagation();

		if (copied.kind === 'card') {
			const lessonId = lesson?.lesson_id;
			const after = card?.block_id;
			store.apply((d, r) => pasteBlock(d, copied.block, lessonId, after, r, copied.from));
			void focusSelectedCard();
			return;
		}
		if (card === undefined) {
			notices.show({ text: 'Vyber kartu, kam krok vložit.' });
			return;
		}
		const blockId = card.block_id;
		const after =
			stepAt(event.target) ??
			(store.selection?.blockId === blockId ? store.selection.stepId : undefined);
		const result = store.apply((d, r) => pasteStep(d, blockId, copied.step, after, r, copied.from));
		const stepId = result?.ref?.stepId;
		if (stepId === undefined) return;
		await tick();
		firstField(document.querySelector(`[data-step-id="${CSS.escape(stepId)}"]`))?.focus();
	}

	/**
	 * A text-entry `input` or `textarea`: the element's own undo applies to it. A field
	 * that writes into the course as it is typed (the formula row) says
	 * `data-undo="course"` and keeps the course's undo.
	 */
	const typesPlainText = (target: EventTarget | null) => {
		if (target instanceof Element && target.closest('[data-undo="course"]')) return false;
		if (target instanceof HTMLTextAreaElement) return !target.readOnly;
		return (
			target instanceof HTMLInputElement &&
			!target.readOnly &&
			['text', 'search', 'number', 'url', 'email', 'tel', 'password'].includes(target.type)
		);
	};

	/** Whether the keys go into a text: a field, a menu of choices, or the Markdown editor. */
	const typing = (target: EventTarget | null) =>
		target instanceof HTMLElement &&
		(target.isContentEditable || target.closest('input, textarea, select') !== null);
</script>

<svelte:window {onkeydown} {oncopy} onpastecapture={onpaste} ononline={restorePictures} />

<div class="shell">
	<Topbar
		{doc}
		{recovery}
		onvalidation={() => (showValidation = !showValidation)}
		{onimport}
		bind:reviewOpen
		courses={courseEntries}
		onopencourse={(id) => void openCourse(id)}
		onnewcourse={newCourse}
		onrefreshcourses={() => {
			refreshCourses();
			refreshRemoteCourses();
		}}
	/>
	{#if recovery?.message}
		<div class={['recovery', { stuck: recoveryStuck }]} role="status">
			<p>
				{recovery.message}
			</p>
			{#if recovery.status === 'blocked'}
				<button
					type="button"
					onclick={() => {
						if (confirm('Zálohovat původní koncept a ukládat místo něj tento kurz?'))
							recovery?.replace();
					}}>Zálohovat původní a uložit tento kurz</button
				>
			{:else if recovery.status === 'error'}
				<button type="button" onclick={() => recovery?.flush()}>Zkusit uložit znovu</button>
			{/if}

			<button
				type="button"
				class="close"
				aria-label="Skrýt oznámení"
				title="Skrýt oznámení"
				onclick={() => (recovery!.message = '')}><X size={16}></X></button
			>
		</div>
	{/if}

	{#if showValidation}
		<ValidationPanel onclose={() => (showValidation = false)} />
	{/if}

	<div class={['columns', { settled }]}>
		<Sidebar
			{doc}
			activeLessonId={lesson?.lesson_id}
			activeBlockId={card?.block_id}
			collapsed={sidebarCollapsed}
			ontoggle={() => (sidebarCollapsed = !sidebarCollapsed)}
			oncourseSettings={() => (modal = { kind: 'course' })}
			onlessonSettings={(lessonId, options) =>
				(modal = { kind: 'lesson', lessonId, focusName: options?.focusName })}
			oncardSettings={(blockId) => (modal = { kind: 'card', blockId })}
			onrepairBlock={(blockId) => (repairTarget = { blockId })}
		/>

		<main class="editor">
			{#if importError !== null}
				<div class="banner error">
					<strong>Soubor se nepodařilo načíst.</strong>
					{importError}
					{#if importDetails.length > 0}
						<details class="import-details">
							<summary>Podrobnosti</summary>
							<ul>
								{#each importDetails as line (line)}<li>{line}</li>{/each}
							</ul>
						</details>
					{/if}
					<button type="button" aria-label="Zavřít" onclick={() => (importError = null)}
						><X size={16} aria-hidden="true"></X></button
					>
				</div>
			{/if}

			{#if inherited && !showValidation && !store.reviewing && store.counted.errors.length > 0}
				<div class="banner unfinished" role="status">
					V kurzu je ještě {counted(store.counted.errors.length, 'věc', 'věci', 'věcí')} k dokončení.
					<button
						type="button"
						class="show"
						onclick={() => {
							// The same list the top bar's count opens.
							showValidation = true;
							inherited = false;
						}}>Zobrazit</button
					>
					<button type="button" aria-label="Skrýt oznámení" onclick={() => (inherited = false)}
						><X size={16} aria-hidden="true"></X></button
					>
				</div>
			{/if}

			{#if importNotes.length > 0}
				<div class="banner">
					<strong>Při načtení se něco převedlo ({importNotes.length}):</strong>
					<ul>
						{#each importNotes.slice(0, 8) as note (note.code + (note.ref?.blockId ?? '') + note.message)}
							<li>{note.message}</li>
						{/each}
						{#if importNotes.length > 8}<li>
								…a dalších {importNotes.length - 8}.
							</li>{/if}
					</ul>
					<button type="button" aria-label="Zavřít" onclick={() => (importNotes = [])}
						><X size={16} aria-hidden="true"></X></button
					>
				</div>
			{/if}

			{#if lesson === undefined && card === undefined}
				<p class="empty">Začni přidáním lekce vlevo.</p>
			{:else if card === undefined}
				<p class="empty">
					Lekce „{lesson === undefined ? '' : lessonLabel(doc, lesson)}“ zatím nemá kartu. Přidej ji
					v seznamu vlevo — bez karty žák v lekci nic neuvidí.
				</p>
			{:else}
				<!--
					A card is a place of its own: another card, or another course's card with the
					same id, gets new fields. Step ids repeat from card to card (`s1`), so without
					the key a field went on under the next card with the last one's message, open
					picker and picture on its way.
				-->
				{#key `${doc.course_id}/${card.block_id}`}
					<header class="card-head">
						<!--
	                        A card in a lesson is named by the tree and the heading below, so
	                        there is nothing to say above it. The one thing worth saying is
	                        that no lesson holds it.
	                    -->
						{#if orphaned}
							<p class="crumb">
								<span class="warn">Karta mimo lekce — žák se k ní nedostane</span>
							</p>
						{/if}
						<!--
							The card's heading is the field that names it. It was read-only text
							derived from the first line of the card, which is why a card with a
							paragraph of content showed up in the tree as a truncated sentence
							with no way to shorten it. The placeholder is that derived name, so
							an empty field still says what the card is called today and clearing
							the field visibly returns to it — `FocusField` emits `undefined` for
							an empty value, so clearing deletes the key rather than writing "".
						-->
						<h1>
							<FocusField
								label={nameSpec?.label ?? 'Název karty'}
								value={card.name}
								ref={{ blockId: card.block_id, field: 'name' }}
								placeholder={derivedBlockName(card, 70, cardPosition)}
								placeholderKind="stand-in"
								density="compact"
								onchange={(v) =>
									store.apply((d) =>
										setField(
											d,
											{
												blockId: card.block_id,
												field: 'name'
											},
											v
										)
									)}
							/>
						</h1>
						<!-- Out of flow: it appears over what is below, so focusing the title moves nothing. -->
						<p class="card-head-hint">{nameSpec?.hint}</p>
					</header>

					<CardEditor
						{doc}
						block={card}
						{binding}
						lessonId={orphaned ? undefined : lesson?.lesson_id}
						onsettings={() => (modal = { kind: 'card', blockId: card.block_id })}
						onrepairBlock={(blockId) => (repairTarget = { blockId })}
						onrepairStep={(blockId, stepId) => (repairTarget = { blockId, stepId })}
					/>
				{/key}
			{/if}
		</main>

		<PreviewColumn
			bind:this={preview}
			{doc}
			block={card}
			lessonId={lesson?.lesson_id}
			collapsed={previewCollapsed}
			ontoggle={flipPreview}
			{aiTab}
			onaiTab={(on) => (aiTab = on)}
		/>

		<!-- Over the editor column, bottom left: where the eye is after clicking a card. -->
		<div class={['toast-slot', { folded: sidebarCollapsed }]}>
			<Toast />
		</div>
	</div>

	{#if modal?.kind === 'course'}
		<CourseSettings {doc} onclose={() => (modal = null)} />
	{:else if modal?.kind === 'lesson'}
		<LessonSettings
			{doc}
			lessonId={modal.lessonId}
			focusName={modal.focusName}
			onclose={() => (modal = null)}
		/>
	{:else if modal?.kind === 'card' && card !== undefined && card.block_id === modal.blockId}
		<CardSettings
			{doc}
			block={card}
			{binding}
			lessonId={orphaned ? undefined : lesson?.lesson_id}
			onclose={() => (modal = null)}
		/>
	{/if}

	{#if repairTarget !== null}
		<RepairDialog {doc} target={repairTarget} onclose={() => (repairTarget = null)} />
	{/if}
</div>

<style>
	.shell {
		position: relative;
		display: flex;
		flex-direction: column;
		height: 100vh;
		background: var(--background);
	}

	.columns {
		position: relative;
		display: flex;
		flex: 1;
		min-height: 0;
	}

	.toast-slot {
		position: absolute;
		bottom: 16px;
		left: calc(var(--e-sidebar-width) + 16px);
		z-index: 5;
		transition: left 0.5s;
		pointer-events: none;
	}

	.toast-slot.folded {
		left: calc(var(--e-sidebar-rail) + 16px);
	}

	.columns:not(.settled) .toast-slot {
		transition: none;
	}

	/* A folded panel restored on load is already folded; it does not slide shut. */
	.columns:not(.settled) :global(.sidebar) {
		transition: none;
	}

	/*
	 * The scrollbar's room is always kept, so the card does not shift sideways when a
	 * change makes the column tall enough to scroll, or short enough not to.
	 */
	.editor {
		flex: 1;
		min-width: 0;
		padding: var(--e-gutter);
		overflow-y: auto;
		scrollbar-gutter: stable;
	}

	/*
	 * On a wide screen the card stays a comfortable width and sits in the middle of
	 * the column, instead of stretching lines of text across it. A dialog is left
	 * out: it is drawn by the browser over the whole page, not in the column.
	 */
	.editor > :global(:not(dialog)) {
		max-width: var(--e-editor-max);
		margin-inline: auto;
	}

	.card-head {
		position: relative;
		margin-bottom: 14px;
	}

	.crumb {
		display: flex;
		align-items: center;
		gap: 6px;
		margin: 0 0 4px;
		color: var(--e-text-faint);
		font: var(--type-caption);
	}

	.crumb .warn {
		color: var(--e-warning-text);
	}

	h1 {
		margin: 0;
		font: var(--type-heading-3);
		color: var(--e-text);
	}

	/*
	 * The heading field inherits the h1's type, so it reads as a title and not as a
	 * form control; the negative inset cancels FocusField's own padding so the text
	 * keeps the alignment it had when it was a plain `<h1>`.
	 */
	h1 :global(.field) {
		padding-left: 0;
		padding-right: 0;
	}

	/* Only while the title is being edited, and over the layout rather than in it. */
	.card-head-hint {
		position: absolute;
		top: 100%;
		left: 0;
		z-index: 2;
		margin: 2px 0 0;
		padding: 2px 8px;
		border-radius: var(--radius-s);
		background: var(--surface);
		box-shadow: var(--shadow-light);
		color: var(--e-text-muted);
		font: var(--type-caption);
		opacity: 0;
		pointer-events: none;
		transition: opacity 120ms;
	}

	.card-head:focus-within .card-head-hint {
		opacity: 1;
	}

	.banner {
		position: relative;
		margin-bottom: 16px;
		padding: 12px 36px 12px 14px;
		border-radius: var(--radius-s);
		background: var(--hint-bg);
		color: var(--e-text);
		font: var(--type-body-small);
	}

	.banner.unfinished {
		background: var(--surface);
		border: 1px solid var(--e-border);
	}

	.banner button.show {
		position: static;
		margin-left: 6px;
		padding: 0;
		color: var(--primary);
		font: inherit;
		font-weight: var(--weight-semibold);
		text-decoration: underline;
	}

	.banner.error {
		background: var(--e-error-bg);
		color: var(--e-error-text);
	}

	.banner ul {
		margin: 6px 0 0;
		padding-left: 18px;
	}

	.import-details {
		margin-top: 6px;
	}

	.import-details summary {
		cursor: pointer;
	}

	.import-details ul {
		color: var(--e-text-muted);
	}

	.import-details li {
		overflow-wrap: anywhere;
	}

	.banner button {
		position: absolute;
		top: 8px;
		right: 10px;
		border: none;
		background: none;
		color: inherit;
		font-size: var(--text-l);
		cursor: pointer;
	}

	.empty {
		color: var(--e-text-faint);
		line-height: 1.6;
	}

	.recovery {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 12px 36px 12px 14px;
		border-radius: var(--radius-s);
		background: var(--surface);
		border: 1px solid var(--e-border);
		color: var(--e-text-muted);
		font: var(--type-body-small);
	}

	.recovery.stuck {
		border-color: transparent;
		background: var(--e-warning-bg);
		color: var(--e-warning-text);
	}

	.recovery p {
		margin: 0;
	}

	.recovery button {
		margin-left: auto;
		border: none;
		background: none;
		color: inherit;
		font-size: var(--text-l);
		cursor: pointer;
	}
</style>
