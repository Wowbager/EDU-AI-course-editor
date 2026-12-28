# Decisions taken

Per plan §5, each milestone ends with a short written record of what was decided and
why. Read this with `docs/spec/PLAN.md` and `docs/spec/COURSE-AUTHORING-SPEC.md`.
This file records why the code is the way it is. It is not the design target: for what
the UI should become, `DESIGN.md` wins.

---

## M1 — Domain

**"Byte-stable round-trip" is held as value-stability.** Byte-stability at the text
level is not a property JSON has: whitespace and key order are the source file's own
choices. The invariant enforced instead is stronger where it matters and testable:
`serialise(parse(x))` deep-equals `x`, and serialising twice is byte-identical
(`roundtrip.test.ts`). Key order on output is canonical and deterministic, which also
makes the publish diff readable.

**Parsing never injects defaults.** A field absent from the source stays absent. This
is what keeps "import → no-op edit → export" from growing the document, and it is why
`show_solution: true` is not written into every question on load.

**Unknown keys are preserved; legacy keys are not.** Real documents carry
`_comment_structure`, `expected_input` and other fields the editor does not model, and
losing them on a round trip would be a data loss the author never asked for. They are
emitted after the known keys. The exception is the legacy shapes of §3 invariant 7
(`content`/`image`/`video`/`question` flat on a block, `block_ids`, `modes.static`,
`evaluation_config`, `step_id`, `next_actions`, …), which are migrated on import and
deliberately never written back. `import.test.ts` asserts this over the whole corpus.

**Explicit `null` is read as absence.** Ten blocks in the corpus carry
`"author": null`, `"domain": null` and so on, and the app reads them as absent.
Carrying a third state around would leak into every field component, so nulls are
dropped on import. `gpf.grade` keeps its null, where the spec gives it a meaning.

**Validation returns a flat `Issue[]` split into errors and warnings, exactly as §14
draws the line.** Nothing is promoted or demoted. One check was *added* as a warning
because §14 does not mention it: `W_DUPLICATE_OPTION_ID`. Duplicate option ids break
saved answers (§8.2), but inventing a new blocking rule would violate §3 invariant 5 —
so it warns, and is flagged as an open question below.

**Messages are Czech and written as consequences for the student.** "Žák se nedozví,
kde udělal chybu" rather than "missing feedback". `validate.test.ts` enforces that
every message is long enough to be a sentence and is actually in Czech.

**The dimension count comes from the skill configuration or nowhere.** When no config
has loaded, vector length is not checked at all rather than checked against a guess.
`validate.test.ts` runs the same document against a 35-dimension config, a
12-dimension config and none, and expects three different outcomes.

**Fixtures.** The §16 worked course validates completely clean against the app's real
`dimensions_cs.json` — a good sign the validator matches the spec's own example. Its
broken twin (`spec-16-course-broken.json`) is generated so that every §14 rule has
exactly one cause in it, and the test asserts the exact code tallies.

---

## M2 — Document store and commands

**Commands are pure functions, the store is a thin shell.** `(doc, args) =>
{doc, ref, description}`. The invariants are therefore testable as properties without
a component runtime: `commands.test.ts` runs 40 seeded random sequences of
add/duplicate/delete/reorder and asserts after every single step that there are no
dangling `go_to`s, no duplicate ids, dense `order`, and no id ever handed to two
different things.

**Deletion is two-step and cannot be bypassed.** `planDelete*` returns every pointer at
the target; `delete*` throws unless each one carries a repair. There is no
"delete anyway" path in the domain layer, which is what §3 invariant 3 asks for.

**Ids are reserved for the session, not just for the document.** Two real holes turned
up under the property test, both invisible to a document-only implementation:

- delete every step of a block and add one, and `s{max+1}` mints `s1` again;
- delete a duplicated block and duplicate again, and `_copy` is minted again.

A student's answers, completion and practice card are keyed by `(block_id, step id)`,
so a reused id silently inherits them. Nothing in the format can record a deleted id,
so the **store** carries the set of ids it has handed out and passes it to the minting
functions. The fix is inside the editor's lifetime, which is the scope available; it
is called out below as something the format itself cannot currently solve.

**Renaming an id is a command of its own.** `setField` refuses id fields outright and
says why, because a rename has to rewrite every binding, `go_to` and prerequisite in
the same step.

**Undo stores documents, not patches.** The documents share structure, the entries are
cheap, and undo cannot drift from the forward operation.

---

## M3 / M4 — Shell and card editors

**Tokens are ported, not invented.** `src/lib/styles/tokens.css` is transcribed from
`assets/themes/default.json`, `app_decorations.dart` and `app_text_styles.dart`. The
only additions are `--e-` prefixed: the sizes the plan fixes in §4, and the semantic
roles the editor needs and the player does not.

**There is no Figma draft for the editor**, so the layout follows the numbers §4
states — sidebar 260 collapsing to a 56 rail, flexible editor column, 400 preview —
and the focus-reveal behaviour follows its written description: values read as text,
the input appears on focus. The styling is taken from the published theme guide
(`app-admin.edu-ai.eu/docs/design-tokens.html`), including its **named type scale**:
the tokens in `tokens.css` keep the app's own names (`--type-card-title`,
`--type-meta`, `--type-chip-label`) so that a change in `app_text_styles.dart` has an
obvious counterpart here.

**Focus-reveal is a real button, not a div.** The text state is a `<button>`, so the
pattern is keyboard-reachable and announced as editable; Enter or a click opens the
input, Escape abandons, blur commits.

**Teacher mode hides every id.** A step shows "Krok 3", the `go_to` picker offers
"Krok 3: Připomenutí", and `block_id` appears only under author mode. This was caught
by a browser test, not by review — and then turned into one (`a teacher is never shown
an id they must not change`).

**`go_to` is a `<select>` of keywords, steps and blocks.** There is no code path that
writes a free-text target. The control is hidden entirely for exercise blocks and
`exercise_v2` courses, where the player ignores branching.

**Block type is chosen by which card you add** ("Výklad / Otázka / Cvičení"), never
edited as a raw field.

---

## M5 — Preview

**Both halves are built, and they talk.** The player boots in the iframe, renders the
selected card, and a click on its rendered text comes back as
`{blockId, stepId, field}` — which the editor turns into a highlighted step. Three
browser tests cover it; they skip when no Flutter build is present.

**Messages are JSON strings in both directions.** The first version posted structured
objects from the editor and strings from the player, and nothing arrived. Structured
clone would work one way, but Dart hands a cloned object back as an opaque JS value,
so one encoding for both legs is what stays debuggable.

**Flutter draws to a canvas, so the tests assert the contract, not the pixels.**
There is no DOM inside the frame. What can be asserted is that the player announced
itself, that a click returns the ref of the block that was on screen, and that an
edit never produces a second `ready` — which is how "never reload the iframe" is
held to.

**The engine re-mounts, the frame does not.** `bridge.ts` debounces updates by 250 ms
and re-mounts only when the step ids change, restoring to the nearest surviving step
(`bridge.test.ts`). A reload would cost seconds of Flutter boot while the author is
mid-sentence.

**Clicking answers, clicking content edits.** The hit-targets in the player wrap the
*passive* leaves — text, media, the solution, an option's feedback. Options keep their
own tap behaviour, because "Vyzkoušet" has to mean actually trying it.

**The player URL is probed before the iframe is mounted.** Without that the frame
renders whatever the origin serves at that path — in development, a 404 page, styled
with the editor's own stylesheet. When the probe fails the column explains what is
missing instead.

**A `vite-plugin-player` serves the Flutter build at `/player/` in development**, the
same place nginx puts it in production, because the two must share an origin for the
message channel to work at all.

---

## M7 / M8 — Import, export, validation UX

**Import covers everything §15 lists** — `course_v2` / `exercise_v2` / `quiz_v2`, a
single `block_v2` file, legacy flat blocks, steps-as-a-map, `lesson.block_ids`, legacy
type names, `evaluation_config`, `next_actions`, and V1 `course` / `lecture`. Ten real
documents from the three repositories are in the corpus and each is asserted to import,
to write no legacy field back, and to be a fixed point.

**V1 import maps one lecture to one lesson holding one block**, so that a V1
`following_action: "lecture"` becomes a cross-block `go_to` that resolves — all nine of
them do, and the test checks it.

**Nothing V1 could not carry is dropped silently.** Nested sub-answers and base64
inline images have no V2 equivalent; the import report names each one, and the editor
shows the notes as a banner.

**Errors block export, warnings never do.** The download button is disabled exactly
when `validation.errors` is non-empty. The validation panel jumps to the ref behind
each issue, and warnings can be dismissed for the session.

---

## M6 — Didactics, as far as the data allows

**The GPF taxonomy is the admin's own export.** `GPF - Matematika.json` — domains →
constructs → subconstructs — is flattened in document order into the dimension list
the vectors index into. That order reproduces the ranges §6.3 states (N 0–16, M 17–21,
G 22–24, S 25–28, A 29–34) exactly, which is the check that the two documents agree;
`skill-config.test.ts` asserts it.

**The count still comes from the data.** Nothing reads 35. A taxonomy with a different
number of subconstructs — another subject — needs no change, and the test proves it by
validating the same course against a 17-dimension slice.

**Where the dimension set comes from, in order:** the course's own skill configuration
from the API, then the platform's canonical list, then the shipped taxonomy. The last
is marked `is_default` and the vector editor says so, because an author editing a
course on a different vector must load that course's own — which they can do by
dropping the admin's export onto the same **Načíst** control that takes a course.

**The subconstruct picker is the front door.** Choosing what a card trains writes
`gpf.domain`, `gpf.construct` and `gpf.subconstruct`, and marks that dimension as a
strong relation with a baseline difficulty — because a classification with no vector
behind it measures nothing (§6.3).

---

## M9 — Two preview modes, three editing modes

**The preview had three states that were one state.** *Jak to vidí žák*, *Vyzkoušet*
and *Celá hodina* all mounted the same `BlockStepEngine` on the same single block,
differing only in the `exportMode` string. So "how the student sees it" was not a
preview at all — reading a card meant clicking through it like a pupil. There are now
two modes, and they are genuinely different things:

- **Náhled** stacks one `StepContentRenderer` per step, with no engine. The check and
  continue buttons live in the engine, not the renderer, so leaving the engine out is
  what makes the view inert: there is no button because none was built. It also
  reuses the app's own renderer, so an app upgrade carries over with nothing to
  re-implement.
- **Vyzkoušet** plays the whole lesson from the selected card, mirroring
  `lesson_detail_page`'s grammar — a growing list, one current block, auto-advance on
  completion — without its auth, Drift and API dependencies. *Celá hodina* is gone
  because this subsumes it: you can now try a lesson end to end, which the old
  lesson view could not do.

**Inert does not mean untouchable.** `IgnorePointer` would have killed click-to-edit
along with the interaction. Instead `PreviewMode` gained `interactive`, and the three
option tap handlers in `step_content_renderer.dart` consult it: a tap either answers
or reports where that answer is authored. Outside preview mode the flag is `true` and
a student's session is byte-identical. The side benefit is that **answer options are
addressable for the first time** — clicking one lands on its row in the answer table.

**The expanded view shows what the student would not see yet.** Every question is
rendered as though answered (`StepAnswerState(isAnswered: true)`, nothing selected),
so per-option feedback and the worked solution are on screen without anyone answering;
branch targets and hints are drawn as preview-only markers. This is plan §5 M5's
"markers for content that exists but is not currently rendered", and it is the single
most useful thing here: a branching card's whole logic is readable at a glance.

**Back lives outside the engine.** `BlockStepEngine._currentStepIndex` only ever
increments or is assigned from `savedProgress`; rewriting its navigation would make
every future app upgrade a merge. So `PreviewLessonPlayer` keeps a history of
`(blockIndex, stepIndex)` and a back re-mounts at a place already visited. Answers
after that point are lost — which is the honest outcome, since the reason to go back
is to give different ones.

**Two bugs the browser found, not review.** `_restoreProgress` returned `null` for
index 0, so going back to the first step silently did nothing. And click-to-edit in
play mode fed the clicked card back in as the lesson's start point, restarting the run
on every click — the preview column now pins the start when the mode is entered.

**The player is told what to call other cards.** It holds one block and cannot look
another up; left alone its branch markers printed a `block_id`, which a teacher must
never be shown (§8). The editor sends a label map and decides per mode whether a label
is a name or an id. A browser test asserts it on the wire, because the frame is a
canvas with nothing to read.

---

## M10 — One card on screen, and a preview that stops remembering the wrong thing

**"It is hard to tell what is going on in a lesson."** The editor column stacked every
card of the lesson, one expanded and the rest collapsed to a summary line. That was an
improvement on rendering all of them open, but it solved the wrong problem: the shape
of a lesson — how many cards, of what kind, in what order, which are broken — was
still buried in the same column as the work, and readable only by scrolling past the
work. The shape now lives in the tree on the left, where it fits on one screen, and
the column holds exactly one card. Selection lives in the tree and nowhere else;
`Card` lost its `selected` state, because two "you are here" markers for one fact is
how a screen stops being scannable.

**Settings are containers' business, so they are one click away.** Course, lesson and
card settings are modals. `Modal.svelte` is a native `<dialog>` with `showModal()`,
which is what gives the focus trap, Escape, `inert` behind and the top layer — the
first dialog in this codebase hand-rolled all four and got three of them wrong, and
`RepairDialog` was converted first precisely because it is the one with browser
coverage.

**But "in a modal" and "expose everything in teacher mode" contradict each other, so
the line is content versus configuration.** What the *student reads* stays in the
column, always visible: the steps, `hint`, `help`, the solution. What describes the
card to the *platform* — duration, practice enrolment, GPF, FSRS, ids — is in the
modal. The consequence is testable and tested: teacher mode has no disclosure anywhere
in the editor column.

**`help` was advanced-only, and the app needs it.** The hint sheet's second rung,
"Nerozumím tomu", shows `step.help ?? block.help`. A teacher could not reach either
field in any mode they would ever use, so the button led nowhere and nothing in the
tool said so. Both moved to teacher mode, which took the teacher's field count from 28
to 30 — and `fields.test.ts`'s bound was 30 exactly, so it moved to 32 in the same
commit rather than failing a suite that has nothing to do with it.

**The card-wide ladder then moved into card settings.** `block.hint` and `block.help`
are only the fallback the app uses when a step has none of its own, and as a section
under the last step they read as one more step. They are still teacher-mode fields,
now in the first section of `CardSettings`. The preview's "?" and validation jumps
that name them open that dialog. The steps' own ladders stay in the column.

**Nothing looked editable.** `FocusField` drew `border: 1px solid transparent;
background: none` until hover, which is the honest cause of "I can't tell what is a
field and what is a caption". A field at rest now carries a faint tint and a writing
line; empty adds a dashed line and italics; invalid keeps its red bar and wins. The
colours are tokens rather than literals, which is what lets the answer table invert
them — its hovered row paints the same 6 % tint, so the fields inside flip to the
surface colour and pop out of the row instead of dissolving into it. Empty is
deliberately *not* alarming: most optional fields are empty most of the time, and a
screen where every unfilled hint glows amber teaches authors to ignore the colour that
means "this is wrong".

**`FieldGroup` passed the hint as the placeholder**, so the sentence explaining what a
field does to the student vanished the moment anyone used the field — and where a spec
had no hint, the empty string fell through to the label and printed it twice.

**A chip meant nothing because everything was a chip.** Twelve of the thirty-eight
call sites are `quiet` now. A filled chip claims something: this is the card's type,
this is shared, this is broken. A number reported back to you is quiet.

**Twelve components each wrote out `.ghost`**, in three sizes that did not agree, and
the one button that gets a course out of the tool looked like a hover-only icon.
`Button.svelte` is the hierarchy. Dashed borders went with it: dashed is the drop-zone
idiom, and a button that adds a card is not a hole waiting to be filled.

### Náhled gets its buttons back

**The overturned argument, named.** M5 and M9 above say: *"leaving the engine out is
what makes the view inert: there is no button because none was built."* That is a
consequence mistaken for a cause. Inertness comes from where the callbacks go. The
engine is still not mounted, so `_currentStepIndex`, `_stepAnswers`, `onStepProgress`
and `onBlockCompleted` are not in the tree — `stepChanged` and `completed` are
impossible in Náhled *by construction*, and every tap terminates in `clicked`. The
browser test that asserts it still passes, and now passes for a stated reason.

**What it cost to be wrong about it.** A preview of a card that omits the card's own
controls is not a preview of the card: the author could not see whether the question
mark appears at all, how much vertical room the action row takes, or what a quiz card
looks like with the thumbs stripped out.

**Extraction, not a second drawing**, and it is verified rather than asserted:
`flutter analyze` is clean, `test/widgets/` still passes (it pumps a real engine and
asserts on the button labels, so it fails if the move changed what a student sees),
`test/preview/expanded_block_buttons_test.dart` covers the new row, and the browser
suite's "the expanded view is inert" now runs against a player build that *has* the
buttons. `widgets/block_action_buttons.dart` now holds
`BlockActionButton`, `BlockActionBar` and `BlockMainButton`, used by the engine and by
Náhled. The engine keeps the *decision* — which label, enabled, complete, the
`switch (_state)` — and the new file keeps the *drawing*. A hand-drawn copy in the
preview would drift from the app's, which is the same argument that put
`StepContentRenderer` into Náhled to begin with. Two near-duplicates were left alone
deliberately: `lesson_detail/action_button.dart` is a different 48 px button, and
`lesson_detail/action_button_row.dart` is the lesson's row, not the block's.

**The row is drawn completed.** Náhled already renders every question as though
answered, with its feedback and solution showing. The engine's own name for a step in
that state is a *history* step, and `_buildHistoryBottomRow` is the row it pairs with
one — action bar plus green check. A greyed "Zkontrolovat" underneath the answer's own
feedback would make the card contradict itself.

**The question mark is the hint's first front door.** Gated per step on
`step.hint ?? block.hint` / `step.help ?? block.help` rather than the engine's
block-level `hasHint`, because every step is on screen at once here. It reports
`{blockId, stepId?, field}` — and a *block*-level hint is sent without a `stepId`,
because the editor reads a ref carrying one as addressing the step and would write the
card's hint onto a step that never had one. The truncated one-line markers survive,
untruncated and tappable: the button goes and edits the text, so the marker is what
shows it.

### The preview stopped inheriting the played run

**The rule: nothing the player reports from a played run may decide what the expanded
view shows.** `#lastStepId` had exactly one writer — the `stepChanged` case, which only
*Vyzkoušet* emits — and exactly one reader, `showBlock`, which only *Náhled* calls. A
one-way channel from one mode into the other, with no handler on the editor side to
justify it. `showLesson` cleared the step *graph* and not this, so after a run the
expanded view restored to the step the run ended on; step ids are unique per block, not
per course, so a run that finished on the third step of card seven sent the expanded
view to the third step of whatever card was open. `bridge.reset()` would have cleared
it and is called from nowhere. The restore point is now owned by `showBlock`, cleared
by `showLesson`, and a requested step id that is not in the card on screen is ignored.

**A second bug wearing the same coat.** `setBlock` carried `stepId: undefined` on every
debounced content update, and the player assigns the outline from that field
unconditionally — so the outline died 250 ms after the author stopped typing. It came
back only because the highlight effect fired on every keystroke: its comment said it
depended on the reveal counter and not the selection, and its body read
`store.selection`, which Svelte tracks, and which `apply` reassigns to a fresh ref on
every `setField`. The editor now sends its selection with every `setBlock`, so the
outline and the restore point are one value; `highlight` went back to being what it was
for, the undebounced response to a jump.

**A queued card could be dropped by a button press.** `#post` parked *any* message in
`#pending` when the player was not ready, so a `highlight` or `back` issued during boot
overwrote the `setBlock` behind it and the player came up empty. Only content waits
now; navigation that precedes the run it would navigate means nothing.

**`CodeMirror` reported its own writes back as edits.** A programmatic dispatch raises
`docChanged` exactly like typing, so every externally-set value came straight back
through `onchange`. On import that was one spurious `setField` per visible step: undo
entries for changes nobody made, and a selection dragged to a ref with no `lessonId` —
which is what made the new tree open on the wrong lesson and is how it was found.

**Two latent bugs the restructure forced into the open.** A card in no lesson was
unselectable: the click registered and the "always keep a card open" effect threw the
selection straight back, and `CardEditor` required a binding it could not have.
`PreviewLessonPlayer` indexes its history by block *position*, so deleting cards during
a run threw a `RangeError` inside `build`, outside the message handler's try/catch — a
red error widget rather than the placeholder a broken draft is promised. The indices
are clamped; keying `_Visit` by `blockId` is the real fix and is still open.

## M9 — Three cumulative modes, and one table that decides them

**Učitel ⊂ Metodik ⊂ Pokročilý.** Cumulative, so nobody is stranded: a metodik can
still fix a typo, and the advanced author sees everything. The split follows one
question — what does the student experience because of this field? Direct, visible
consequences are the teacher's; what shapes how the platform *measures* the student is
the metodik's; the rest is the advanced author's.

**`src/lib/ui/fields.ts` is the only opinion about it.** Every editor renders from
that table rather than keeping a second view of who sees what — which is how the old
`CourseSettings` came to hide `emoji` behind author mode while nothing else did.

**`fields.test.ts` makes "Pokročilý exposes everything else" a property, not a
promise.** It walks every key in `KEY_ORDER` and fails unless each has a mode or a
written reason for having none. It caught three stub reasons and a field declared both
editable and not on its first run. Roughly forty fields had **no UI at all** —
`fsrs`, `adaptation`, `prerequisites`, `competencies`, `gpf.grade`/`level`, block
provenance, media positions — so the topbar's promise of "vektorů, FSRS a předpokladů"
was false. `FieldGroup` renders them generically; that is how forty fields arrive
without forty hand-written rows.

**Lesson name and description were unreachable.** `addLesson` hard-coded
"Nová lekce" and no component could change it. They are teacher-level fields now.

**The clutter was structural, not decorative.** Every card of the lesson rendered
every step with every settings row open. Only the selected card expands now; the rest
are one summary line. A card is always selected, or the editor would open on a list of
closed rows with nothing to type into.

**Many topics, one classification.** `relation_vector` has always been multi-valued —
the spec expects "one or two `2`s and perhaps a couple of `1`s" — but the picker was a
single `<select>` with three real bugs: picking a second topic rewrote
`gpf.subconstruct` and left the first topic's `2` behind, so the name and the vector
disagreed; "— nevybráno —" could not clear anything; and one pick wrote five undo
entries. `TopicPicker` shows a row per topic, and `setTopics` is one command that
rewrites the classification from the resulting set every time.

**Every live relation gets a difficulty.** `EloEngine.updateTask` skips any dimension
whose `elo_vector` entry is null or ≤ 0, so a relation written without one is a card
that claims to measure something and then measures nothing. `VectorEditor.setRelation`
wrote exactly that; it now routes through `setTopics`, which guarantees the pair.

**Two crashes fixed on the way.** A step's deriveds run once more after its card is
deleted, throwing on a torn-down prop. And the sidebar's keyed `{#each}` threw on two
lessons sharing an id — the exact document the validator exists to complain about, so
the tool broke on the error it was meant to report.

**Recorded, not surfaced: `relation_vector: 1` does nothing at runtime.**
`elo_engine.dart:122` is `if (relationVector[k] <= 1) continue;`, so a weak relation is
skipped entirely — the authoring spec's "updates with reduced weight" is intent, not
implementation. The editor keeps offering "okrajově" and says nothing, by decision;
this note is the record. Worth reconciling in the app or in the spec.

## Feedback round 1 — persistence, and the fields a teacher actually types into

**Autosave writes to localStorage, and every way it can fail says so instead of
staying quiet.** `DraftSession` (`src/lib/state/draft-session.svelte.ts`) debounces
400 ms behind a single `$effect` in `+page.svelte` that tracks `store.doc`,
`store.selection` and `store.mode`; `beforeunload` forces a synchronous `flush()` and
only then decides whether to warn, so the guard is never a stale guess about whether
the last edit made it out. The envelope (`src/lib/state/draft.ts`) is a zod schema
around `courseSchema`, and `readDraft` is commented on purpose: *"Recovery checks
shape, not publish validation: unfinished cards must survive."* A card mid-sentence —
missing feedback, an empty option — is exactly the state a reload must not discard,
so recovery only has to parse, never to pass `validate()`. Three failure modes are
refusals rather than silent overwrites, matching `e2e/recovery.spec.ts`: a draft that
fails `draftSchema.parse` (corrupt JSON, a future format) flips `status` to
`'blocked'` and leaves the stored value untouched until the author explicitly calls
`replace()`, which archives the old text under a timestamped backup key before
writing over it; a second tab is detected through the `storage` event and also lands
on `'blocked'`, pausing writes rather than letting two tabs race the same key; and a
`setItem` throw (quota, private mode) sets `status = 'error'` and shows "Koncept se
nepodařilo uložit" in the topbar instead of failing inside a `catch` nobody sees.
"Pause and tell the author" beats "overwrite and hope" for the same reason the corrupt
case does: a stopgap that occasionally destroys the thing it was built to protect is
worse than one that sometimes asks for help.

**FocusField stopped being a placeholder that swaps into an input.** The reported bug
— a click landing slightly off-target leaves `document.activeElement` on `<body>` and
loses every keystroke typed afterward — was inherent to the old design: the resting
state was a `<button>` that had to be clicked exactly, then unmounted in favour of a
real `<input>`. `FocusField` is now an always-mounted native `input`/`textarea` whose
full rectangle is the editable surface; there is no swap for a click to miss. It
commits `onchange` on every `oninput`, which is what makes the draft above capture an
edit that never reached blur — but committing per keystroke would also mean one undo
entry per character. `DocStore.beginEdit()` and `endEdit()` exist to absorb that:
`begin()` opens a session on focus, `apply()` folds every commit into the same
`UndoEntry` while the session is open by rewriting its `after` in place instead of
pushing a new entry, and `endEdit()` drops the entry entirely if the document nets out
unchanged — Escape reverts `draft` to `baseline` and closes the session, so a typed
line abandoned with Escape leaves no undo trace at all. The undo model had to change
because the input model did: grouping keystrokes is the price of fixing the fragility.

**Answer-table columns are shared tracks plus a container query, not fixed pixels.**
The old grid was `minmax(140px, 1.4fr) 80px auto minmax(160px, 1.6fr) auto auto` on
both `.head` and `.row` independently, so a long "Co se žák dozví" value could push
its own row's `auto` feedback track wide while the header and the other row kept
their own separately-computed width — which is what let `.cell.feedback` settle at
~60px for the whole column. `AnswerTable.svelte` now derives one `tracks` string from
the card's actual columns (marks, branching, advanced score) and applies it to every
`.head`/`.row` through a single `--answer-tracks` custom property, so there is exactly
one layout computation to get right instead of one per row. The container query
(`container: answers / inline-size`, `@container answers (max-width: 760px)`) is the
other half: below 760px of *available* width — which the feedback report already hit
at normal browser width once both sidebars and a wide preview were open — the grid
collapses to one column per row and each `.cell::before` prints its own label
("Odpověď", "Co se žák dozví", "Kam dál", "Známka"), so a narrow card stacks with
labels instead of squeezing six tracks into less space than they need.

**Course settings wrap instead of overflowing.** `CourseSettings.svelte`'s `.grid`
moved from a hard `repeat(2, minmax(0, 1fr))` to `repeat(auto-fit, minmax(min(100%,
20rem), 1fr))` inside its own `container: course-settings / inline-size`, and `.row`
drops to a single column under its own `@container … (max-width: 560px)` — which is
what stops "Zamčeno" from being clipped at 1316px, since the modal's *content* width
at that viewport was already below two 20rem columns. `Segmented` gained a `wrap`
prop for exactly the "Typ kurzu" and "Stav" rows, because a status list with five
options has nowhere to go but a second line on a narrow modal; the toolbar's mode
switch in `Topbar.svelte` does not pass `wrap`, so a compact control that must stay a
single row keeps its old non-wrapping layout. `FieldGroup`'s label column also gave
up its 160px fixed width for the same `auto-fit` treatment, and the hint text — which
used to truncate to one line with the full sentence hiding in `title` — now wraps,
because a hint nobody can read without hovering was not actually communicating.

**The XP counter explains itself.** `derivedBlockXp` in `src/lib/domain/derive.ts`
sums 8 XP per question step and 1 per content step. `addBlock` (`commands.ts`) always
seeds a new card with exactly one step, so a freshly added question card is a single
8-XP question step — which, added to the course's existing 1-XP display card, is
exactly the tester's "jumped from 1 XP to 9 XP before any content was written". That
arithmetic is unchanged; what changed is that it no longer looks accidental. The chip
now reads "8 XP · automaticky" or "5 XP · vlastní hodnota" instead of a bare number
with a trailing `*`, and next to it a note spells out the rule — "8 XP za každý krok
s otázkou, 1 XP za obsahový krok" — and says explicitly that it "platí hned, i když je
karta ještě rozepsaná", because the counter is correct for an unfinished card too and
a teacher watching it jump needs to know that before concluding something is broken.

**"Odebrat" became "Odebrat z lekce", and the orphan bucket got a way back.** The
feedback literally asked for a confirmation dialog before unlinking. What got built
instead is an undo notice after the fact: `removeFromLesson` in `CardEditor.svelte`
unbinds immediately and calls `showNotice()`, which pins the new `UndoEntry` and
shows a message naming exactly what happened — "Karta je nyní v části Karty mimo
lekci" or, when the card is still bound elsewhere, "Karta zůstává v lekcích (N): …" —
with a "Vrátit zpět" button. `activeNotice` is guarded against staleness: it only
renders while `store.undoStack.at(-1)` is still the entry it captured, so a notice
from one unbind can never undo a content edit made afterward
(`e2e/card-actions.spec.ts`'s "an undo notice cannot undo a later content edit"
pins exactly this). Two more pieces close the gap the feedback actually described:
a separate "Smazat kartu…" button now always opens `RepairDialog` — real deletion,
with its existing repair-and-confirm flow, whether the card is bound or already an
orphan — and a "Zařadit do lekce…" picker lets an orphaned card be reattached to any
lesson that doesn't already hold it (through the now-idempotent `bindBlock`, which
returns the document unchanged, same object identity, if the binding already exists)
without going through Undo at all. The argument for undo-after over confirm-before is
that unbinding is not destructive — the block, its steps and every incoming reference
survive untouched, only one lesson's binding changes — and a confirmation dialog on a
reversible action mostly trains authors to click through it. This is a deliberate
divergence from the literal ask, recorded as one.

**"živý náhled" is now just "Náhled" — and the behaviour was fixed, not just the
label.** Because `FocusField` commits on every keystroke instead of on blur, the
preview genuinely updates while typing now, which it did not before. The word "živý"
was dropped anyway: `bridge.ts` still debounces `setBlock` by 250 ms and re-sends the
whole step on a document change rather than tracking a caret or diffing the edit, so
calling it "live" would still overclaim a little even though it is no longer wrong.
The footer hint was changed to match — "Náhled se aktualizuje během psaní" — which is
now an accurate description rather than an aspiration.

Verification leans on properties rather than a test count. `e2e/recovery.spec.ts`
pins that an unblurred, invalid field survives a reload; that typing groups into one
undo entry and Escape leaves no trace; that a `setItem` throw both shows an error
status and still blocks unload; that a corrupt stored draft is never touched without
an explicit, backed-up replacement; and that a second tab pauses writes rather than
racing them. `e2e/card-actions.spec.ts` pins that unbinding touches only the one
binding and leaves every other lesson and reference intact, that the picker can only
bind to a lesson that doesn't already hold the card, that a stale undo notice cannot
swallow a later edit, and that the XP chip's arithmetic and wording stay in sync
across derived and authored values.
`e2e/feedback-layout.spec.ts` measures actual `gridTemplateColumns` and
`scrollWidth`/`clientWidth` at the viewport width from the report (1316px) and at
narrower ones, rather than asserting on a screenshot. And
`src/lib/domain/__tests__/card-actions.test.ts` holds the same `bindBlock` idempotence
and object-identity properties at the domain level, with no component runtime needed
to check them.

**The suite that proves all of the above had to be made deterministic first.** Run at
Playwright's default worker count, the e2e suite failed one or two tests per run and a
*different* one each time — `preview.spec.ts` timing out on a navigation, then
`card-actions.spec.ts` timing out on the first card appearing. Every spec passed in
isolation, and two consecutive full runs at `workers: 4` passed clean in the same
wall-clock time as the flaky ones, so the cause was the machine, not the code: each
page in this suite boots the Flutter/CanvasKit player, which makes a worker far more
expensive than a normal DOM test and lets half the cores' worth of them starve each
other. The cap is in `playwright.config.ts` with that reasoning written down, because
the next person to see a green suite on a smaller box will otherwise remove it.

**`data-hydrated` now means what its comment always claimed.** It was assigned at the
*top* of `onMount`, above the draft restore and the seed it says have finished. As
written this was not actually reachable — the whole function is straight-line
synchronous, so no test could observe the flag mid-flight — but a signal whose contract
is a comment rather than a fact is one refactor away from lying, and the comment was
the reason to trust it. It is set last now, after the seed and after the listeners are
attached. The four specs that were still waiting on DOM proxies (`section` count, the
starter card becoming visible) wait on the flag instead: counting sections is a weaker
guarantee, because SSR can satisfy it before any handler is wired.

**One real race turned up while chasing a flake that was not one.** `loadConfig()` in
`+page.svelte` is fired without `await` from both the initial seed and the import path,
so two requests to `/api` can be in flight at once — and it read `store.doc.course_id`
before the await but assigned the answer unconditionally after it. A slow response for
the pre-import course could therefore land last and leave the imported course being
measured against another course's dimensions. It now captures the id it asked about and
drops an answer the document has already moved past.

---

## Feedback round 2 — the preview's images, and never showing a teacher an id

**The reported bug was real; its reported shape was not.** "Images render in Náhled
but not in Vyzkoušet" turned out to be "images never render in the *player*, in either
mode". What the tester was seeing in "Náhled" was the editor column's own `<img>`,
which loads the authored URL directly and works; the Flutter player put every image
through `resolveImageUrl`, i.e. the Laravel proxy at `/api/proxy/image`, which was
answering 502 for the host in question. Both preview modes were equally broken, and every image
in the student's app with them. Four scripted reproductions of the literal report all
*passed* before the real cause showed up in a network trace — worth remembering the
next time a report names two states and one of them is the developer's own preview.

**Images are loaded direct-first, with the proxy as the fallback.** The proxy exists
to dodge CORS in CanvasKit, which is a real problem for the hosts that block
cross-origin reads — but most public image hosts send `access-control-allow-origin: *`,
so routing every image through one service made that service a single point of failure
for content it was not needed for.

The proxy is not uniformly broken, and the first version of this note said it was.
Measured directly: it returns a correct PNG for `placehold.co`, and **502** for
`picsum.photos` and `upload.wikimedia.org` — hosts that redirect, or that refuse the
API server's own requests. That is worse than a clean outage, because it works often
enough to look fine and then fails on exactly the kind of URL a teacher reaches for. `NetworkImageWithFallback` tries the authored URL,
and only an `errorBuilder` promotes the request to the proxied one. On native there is
no CORS and no second attempt. `isSvg` moved to the raw URL in the same change: the
proxied URL is `…/proxy/image?url=<encoded>`, which never ends in `.svg`, so every
proxied SVG had been mis-dispatched to the raster branch.

**Click-to-edit claims the whole card, and still loses to its own leaves.**
`PreviewTarget` shrink-wraps its child, so the hit target for a short line was the
glyphs. `_StepCard` now wraps its whole body in a second target with
`HitTestBehavior.opaque` and `outline: false`. Nesting is safe rather than lucky: a
descendant's arena entry is added before its ancestor's and `sweep` defaults to
`members.first`, so a leaf always wins a tap it was actually given — the outer target
only picks up the padding nobody else claimed.

**A destructive type switch asks, but only when there is something to lose.**
`setQuestionType` discards options, feedback and branching, and did so silently.
The confirmation is computed from what the *target type* would actually drop given the
question in hand, counting only authored content — a two-option scaffold with no text
is the type's own bookkeeping, and nagging about it would teach the author to click
through the dialog that matters.

**The media preview is debounced in the component, not in the field.** `FocusField`
writes on every keystroke on purpose (§ recovery, round 1), so the fix could not live
there: the `<img>`/`<video>`/`<audio>` `src` follows the value after a pause or
immediately on blur, and an external change — undo, import, a different step — is
distinguished from a typed echo by a stamp, so navigation never lags behind by half a
second.

**An empty media URL is an error, not a warning.** §14's media rule is already read
expansively here (HTTPS is checked on image and audio, not only video), and a step with
no address at all is a more basic failure of "media must be playable" than the two
cases already blocking export. It is the same failure as `E_DISPLAY_NO_TEXT`: the
student gets a card with nothing on it. This does mean a freshly added Video step is
invalid before its address is typed, which is intended and why the messages are written
as guidance ("zatím nemá žádnou adresu") rather than accusation.

**Ids are resolved to what the teacher sees, except where the id is the subject.**
`naming.ts` is the one place that answers "what is this thing called": a lesson by its
name, a card by `blockPreview` (so an authored title, then its first line, then its
position — one rule, already shared by the tree, the heading and the branch labels), a
step by its 1-based position, an option by its text. Validation messages and the
validation panel's breadcrumb both go through it. The exceptions are deliberate: a
duplicate-id message is *about* the id, and a dangling `go_to`/binding/prerequisite
target has nothing to resolve to — those print the id and name the thing that points
at it.

**A card gets an optional `name`, and nothing is written for one that has none.**
No block in the corpus and neither spec's block table carries a title field.
`learning.objective` was the near-candidate and was rejected: the app renders it as the
card's heading to students, so borrowing it would push an author's sidebar shorthand
onto the student's screen. `name` matches what the format already calls this at course
and lesson level. An untitled card falls back to its text and then to "Karta 3" by
position — computed for display only, because writing a default title into every card
would export it and go stale on the first reorder.

**"Uloženo v tomto prohlížeči" was reading as "saved".** The draft is in
`localStorage` and nowhere else, so the top bar now also says whether the work on
screen has ever left the browser, and the state is derived by comparing the serialised
document with the last downloaded text — type a sentence and undo it and the file on
disk is current again.

---

## Feedback round 2, second pass — what a scripted teacher found afterwards

Two simulated authors then drove the editor end to end: one building a lesson from
scratch, one importing a colleague's course and revising it. Three of their findings
were real and are fixed here; two were not, and the difference is worth recording.

**Repairing a binding could bind one card into a lesson twice.** Deleting a card and
redirecting its lesson binding to a card the lesson *already* held rewrote the id in
place, leaving two bindings for one card: the tree showed it twice and a student walked
it twice. Nothing downstream caught it, because §14's uniqueness check reads `blocks[]`
and the duplicates were in `lessons[].blocks` — the course exported clean. A redirect
onto a card already in the lesson is a *removal*, not a rename, and `applyRepairs` now
treats it as one.

**The delete dialog was the last place still speaking in ids** — „Smazat kartu
‚L1_B2_casti‘“, „Lekce ‚L1_INTRO‘“, „Odpověď ‚c‘ v kroku ‚s2‘“, and a redirect
menu listing raw block ids — and it was doing it while asking for the one irreversible
decision in the editor. It goes through `naming.ts` like everything else now, and shows
ids only in the mode allowed to see them.

**A card's name ate the author's own characters, and then the whole card.** `#` and `>`
were stripped wherever they appeared, so a card opening "Cena je > 2 Kč" was called
"Cena je 2 Kč" — not a truncation of what the author wrote but a different claim. They
are Markdown only at the start of a line, and are stripped only there now. The same
function also flattened every line into the name, so a card whose text was a paragraph
followed by a table was called "Části zlomku | Pozice | Název | Co říká | |---…". It
takes the first non-empty line, which is what its own doc comment always claimed.

**Counted nouns were not Czech.** The chips printed „1 chyb“ and the tree „1 kroků“.
Czech takes three forms after a number — 1, 2–4, and 0 or 5+ — and `domain/plural.ts` is
now the one place that knows them, shared by the chips, the tree, the lesson settings
and the question-type dialog.

**The `draft` chip was promising something nothing performs.** It told the author
"Blok, který není publikovaný, se žákovi v kurzu přeskočí". `block.status` is carried
through the format, but `block_model.dart` never parses it and the API does not filter
on it, so no such skip happens anywhere. The chip now says what is true — the card is
not marked finished — and leaves the consequence to whoever starts honouring the field.
Listed below as something to reconcile rather than a behaviour to build.

**Two reported findings were not defects, and checking beat believing.** "There is no
way to set a card title" was a false negative: the control is the editable heading above
the card, and the tester looked only in the settings dialog. "Duplicating a lesson
shares its cards rather than copying them" and "a no-op import/export reorders keys" are
both deliberate, recorded decisions (§5 shared blocks; canonical key order, M1 above) —
values round-trip deep-equal, which the tester confirmed. Two of five reports from the
first simulated author, and two of six from the second, did not survive verification;
a report that names a symptom is a place to start looking, not a fact.

---

## Round 3 — when a problem is worth saying out loud

The icon pass (Libertas, Sep 20–24) moved validation messages from lists at the bottom
of a card, step or answer to the field each one is about. That was the right direction
and it exposed the real problem: the editor said everything the moment it became true.
A new card is, by definition, full of errors — no text, no correct answer — and
painting those red while the teacher is still typing tells them nothing they do not
know. The decision was to change *when* an issue shows, and to leave `validate()`,
its severities and invariant 5 exactly where they were.

**Each code has a timing** (`ui/issue-visibility.ts`). *Immediate* for a contradiction
the author just caused — a YouTube link in the video field, a branch to a deleted step,
a duplicate id. *On leave* for unfinished content: silent until the author has blurred
that field or moved to another card, at which point it is plainly something skipped.
*Review* for advice: never inline while writing. A unit test reads the codes out of
`validate.ts`, so a new check cannot ship without someone deciding which it is, and no
error may be review-only.

**Leaving is tracked in the store, not in components.** The `selection` setter marks
the previous card as touched when the selected `blockId` changes — selection also moves
on every edit, so "changed ref" would have meant "touched on the first keystroke" —
and `FocusField` marks its own ref on blur. `issuesAt()` and the sidebar counts read
the filtered `shown`; the validation panel and the export review read `validation`,
which is always everything. An empty text step now carries the card-level
`E_DISPLAY_NO_TEXT`, because that is where it is fixed.

**Export is where everything is said.** „Stáhnout“ is never disabled. A clean course
downloads; otherwise it opens a review grouped by card (`domain/issue-groups.ts`), each
row with „Přejít“. With errors the dialog has no download in it, and `download()`
refuses on its own as a backstop; with warnings only it offers „Stáhnout i tak“.
Having seen the review sets `reviewing`, after which every issue shows inline and the
top-bar count turns red — before that it is a grey "N k dokončení". This dialog is
where per-row AI repair will attach.

**An imported or restored course is not "untouched".** Its problems were not made in
this session, so the on-leave rule would hide all of them. Rather than mark everything
touched and turn the screen red, one banner says "V kurzu je ještě N věcí k dokončení ·
Zobrazit", which opens the review.

Also fixed from the icon pass: a global `transition: all` was animating
`grid-template-columns` and misaligning the answer table; `$inspect` left in
`FocusField`; the XP explanation commented out (it is the XP chip's tooltip now);
lost accessible names on the validation chip, answer toggle and delete buttons; a
second status-label list that disagreed with the settings field.

---

## Round 4 — things that looked finished and were not

The owner's review found three problems that were half-specified rather than broken,
and each hid real defects underneath. They are one class: **something the teacher
sees that nothing behind it supports** — a warning they cannot clear, a fold the
code forgets, a preview that re-lays itself out when focused. The fixes are aimed at
the class, and each has a test that fails on the old code.

### Card status is gone; publishing is the course's business

**Every new card was born with a warning.** `addBlock` wrote `status: "draft"`, the
card header showed a warning chip for anything not `published`, and the only way to
change the status was a select in Pokročilý whose hint ("a draft card is skipped for
the student") was false: neither `block_model.dart` nor the API reads `block.status`
(`docs/spec/COURSE-EDITOR-SPEC.md` §3.5). The status is no longer written, shown or
offered; a value in an imported file survives the round trip (`NOT_EDITABLE` says
why). *Rejected:* making the app honour it — that is an upstream change this repo
cannot ship, and a per-card publish switch is exactly the thing the owner asked to
replace with course-level versions.

**"Bez délky" was the same bug.** A card with no `duration` showed a warning chip and
put a dot on the settings button. The app then estimates ~4 min a card
(`course_model.dart`), just as XP is derived from the steps when not set, so the chip
now says "délka odhadem", quietly. The one case that misleads a student — only some
cards of a lesson have a length — is still `W_PARTIAL_DURATION`, in the review.
`W_EMPTY_LESSON` joins `W_ORPHAN_BLOCK`: the app lists an empty lesson and advertises
it at five minutes. The editor's arithmetic still mirrors the app's (an empty lesson
*is* "5 min" to a student), which is why the fix is a warning and not a different sum.

**Prevention:** `issue-visibility.test.ts` builds every card type with every step type
and asserts nothing is shown before the card is left. No chip may compute its own
warning; warnings come from `validate()`, with a timing.

### A folded step stays folded, and focus opens it

`collapsed` was `$state` inside `StepEditor`. `svelte-dnd-action` swaps the dragged
item for a placeholder with another id (`id:dnd-shadow-placeholder-0000`), so the
keyed `{#each}` destroyed the folded instance and mounted a fresh, open one: an
expanded-height hole while carrying, an open step after the drop. It also leaked
between cards, because step ids repeat per card and the column reuses its
components.

- Folding lives in `StepView` (`state/step-view.svelte.ts`), keyed `blockId/stepKey`,
  and one pure rule decides open or folded (`ui/step-expansion.ts`, truth-table
  tested): dragging folds everything; otherwise a step is open unless folded; a
  folded step opens while the selection is in it; folding it *while* focused holds
  until the selection is set again.
- "Focused" is the selection. Working in a step's body selects it (it did not
  before — only typing moved the selection), and a preview click, a validation jump
  or the export review's "Přejít" already did, so all of them now open a folded step
  instead of scrolling to a header whose field was not rendered.
- Steps move by a grip handle. The press folds every step *before* the library
  measures the list, and scrolls the column by however far the handle moved, so the
  step is picked up from under the pointer (Round 9 made that hold at the top and
  bottom of the column too, see "The handle goes back under the pointer").
  *Rejected:* folding on the first
  `consider` — by then `preventShrinking` has fixed the zone's height and the clone
  has been sized to the old placeholder. *Rejected:* keeping the whole row as the
  handle — a press on a chevron and 3 px of movement started a drag.
- A reveal is consumed once (`StepView.revealHandled`), so a remount mid-drag no
  longer scrolls the page back to the selected step.
- A folded row shows `stepSummary()` — plain text, a picture's description or file
  name — never `https://upload.wiki…`. The card's derived name is its first sentence
  when its first line is a whole paragraph.

A drag dropped where it started is not an edit: the reorder commands return the same
document, so no undo entry and no dirty flag. Keys that repeat in a broken document
(`E_DUPLICATE_STEP_ID`, `W_DUPLICATE_OPTION_ID`) go through `uniqueKeys()` instead of
crashing the keyed `{#each}`.

### Náhled is read, Vyzkoušet is taken — and the preview never re-lays itself out

Fork commit `9789fd5`, pinned by `PLAYER_REF`.

**Focus reflowed the card.** The outline widened the step's border from 1 to 2 px,
and a `Container` adds its border to its padding, so the focused step was laid out
2 px narrower and its text wrapped at a different word. It is a `foregroundDecoration`
now, painted over the card. **Hover did the same everywhere:** every `PreviewTarget`
carried a permanent transparent 1.5 px border for its hover outline, so all wrapped
text in the preview was 3 px narrower than in the app. The hover is gone (it was the
old click-to-focus affordance); the pointer cursor is the only sign of a target.
`test/preview/preview_fidelity_test.dart` asserts, per paragraph, the same size and
the same line breaks with and without focus, and with and without a target around the
app's own renderer. It fails on the previous player.

**Vyzkoušet is the pupil's app.** `PreviewTarget` is inert when `interactive` is true,
so a click on text or a picture does nothing, as for a pupil; nothing marks a focused
step. The question mark is wired as `lesson_detail_page` wires it and opens the app's
own hint sheet (`preview_hint.dart`) — it was never passed to the engine, which is why
"help did not work". *Rejected:* keeping click-to-edit in Vyzkoušet — it competes with
following the run, and the owner chose "like a student".

**The editor follows the run.** `stepChanged` used to be sent only for moves within a
card. The engine now has an optional `onStepShown`, fired after the frame from the
single setter every write to `_currentStepIndex` goes through, and the lesson player
turns it into `stepChanged {blockId, stepId}` on every move — mount, next card,
branch, back, restart. *Rejected:* a report at each transition in the player — the
bug was exactly a transition nobody remembered. The editor selects the reported step
with `store.follow()`, which does not count the card left behind as touched (playing
is not finishing), and the step opens and scrolls into view.

**The run's inputs are pinned, the selection is its output.** Following the run moves
the selection, so the lesson and start card are fixed when Vyzkoušet is entered. That
also fixes a branch into a card shared by another lesson switching the lesson (and
restarting the run), and "Od začátku", which re-pinned the start to the card the run
had reached and so restarted twice.

**M10's rule, refined rather than dropped.** "Nothing the player reports from a played
run may decide what the expanded view shows" was about hidden state in the bridge.
It still holds: Náhled shows the editor's selection and nothing else. What changed is
that the run now *moves* the selection, openly, so after a run Náhled outlines the
step the run reached. Relatedly, Náhled outlined step 1 of any card when nothing was
focused — the restore point doubled as the outline; in Náhled the outline is now the
selection or nothing.

**The "?" in Náhled promised hints the app never shows.** It was gated per step on
`step.hint ?? block.hint`. The app gates on `block.hasHint`, which reads
`ContentBlock.currentHint` at `currentStepIndex`, and nothing in a lesson moves that
off 0: every step of a card offers the *first* step's hint, or the card's, and help
only as the second rung of a hint. Náhled now draws what the app does, marks a later
step's own hint "žák ji neuvidí", and `W_HINT_UNREACHABLE` says it in the review. The
spec's own example course has one such hint (the quiz card's question), so its
"clean" tests now expect exactly that warning. The app bug is in OPEN-PROBLEMS.

History and position in the lesson player are card ids, not indices (Still open #12).

**The protocol says when, not only what.** `lib/preview/README.md` → "The contract"
has a table of when each player message is sent, and the editor's `receive()` is an
exhaustive `switch` that fails to compile on a new message type. A second `ready`
(the frame reloaded) re-sends the last content instead of leaving a placeholder.

**Said where it is typed, not at export.** The owner put a hint on step 2 and found
no "?" in Vyzkoušet — correctly, because no student would get one (OPEN-PROBLEMS C).
`W_HINT_UNREACHABLE` was review-only; it is `immediate` now, under the field, like a
YouTube link in the video field: text written into a field nobody will read is a
contradiction the author is causing right now, not advice. A later step's empty hint
field no longer promises "žák uvidí otazník jen když tu něco je".

**A question card is one bubble.** Also from the owner: a question card with two
questions "joins the steps and cannot continue". It continues — the questions are
answered strictly top to bottom, and a field below the current question takes no input
while looking as if it would (OPEN-PROBLEMS C2). The preview is right to show that;
the card now says so in one quiet line when it has two or more questions. *Rejected:*
making Vyzkoušet draw the later questions differently — the preview would then disagree
with the app, which is the one thing it may not do.

### Version control replaces card status

The owner asked for a version button that opens every version, lets the teacher pick
which is published, and sets who sees the course — private, public, signed-in only in
teacher mode, more from Metodik, without bloat.

**What upstream allows decided the model** (`domain/versions.ts`). The API keeps one
row per course and takes an upload only with a strictly higher `version`; the app
offers students an update only when the number grows. So a version is a numbered,
frozen copy of the whole course, numbers only grow, and "make version 3 the published
one" after 5 was out becomes **version 6 with version 3's content** — the dialog says
"Zveřejnit znovu jako verzi 6" before it happens. *Rejected:* pointing "published" back
at 3 — the API would refuse it and every app that has 5 would ignore it.

**Visibility is the two keys the platform reads.** Soukromý = `status: private` (not in
the library, open with the PIN), Veřejný = `published`, Jen pro přihlášené =
`published` + `logged_only`. Metodik adds Rozpracovaný, Schválený and K revizi — the
spec's `locked`, "frozen for review, hidden from students". *Rejected:* calling
"signed-in only" *locked*, which the owner's wording suggested: the spec already
means something else by it, and one word for two states is how a course gets hidden
by accident.

**The working copy stays the document.** Saving freezes it as the next number;
restoring is an undoable edit (`restoreVersion` keeps the course's id and current
visibility); nothing replaces the document behind the author's back. The top bar says
`v3`, `v3 · upraveno` or `v1 · neuloženo`, and the working copy's download carries the
number it will be saved as. An imported file is recorded as the version it came with,
so the next save cannot reuse a number it was published under.

**Where versions live: this browser and the editor's server.** IndexedDB first, always;
the editor's own server (`routes/versions/`, files under `DATA_DIR`) second. A store
merges both and copies a version to whichever lacks it, so a history written offline
reaches the server later, and one on the server comes back to a browser whose
IndexedDB was cleared. There is no login, so the owner is a random per-browser key; the
server keeps only its SHA-256. The interface answers for "the current owner" so that a
signed-in owner (`lib/server/versions/owner.ts`) and a per-course access list for
collaboration slot in without changing the client. *Rejected:* keying by course id
alone — every new course used to be `NOVY_KURZ`, and anyone who could reach the editor
could have replaced anyone's history.

**Publishing is still a download.** The API upload's sign-in is unresolved ("Still
open" 2 and 3), so a published version is marked, and downloaded for the
administration. `W_VERSION_NOT_BUMPED` stays for a hand-edited `version` in Pokročilý;
the editor's own numbering cannot produce it.

### How this class of problem is caught from now on

Each of these fails on the code as it was before this round:

- **A field names its consumer.** `fields.test.ts` reads `COURSE-EDITOR-SPEC.md`'s
  ✅/🟡/⚪ markers and requires `unread: true` on exactly the fields nothing reads — both
  ways, so the flag goes when the platform starts reading a key. None may be in teacher
  mode; wherever one is shown its help starts "Zatím bez účinku" (`hintFor`). It found
  38, some promising effects outright. *Rejected:* a hand-maintained `readBy` on every
  field — a second record of the same fact, and the spec is the one that cites code.
- **An issue is fixable where it is shown.** `fixModeOf` knows the mode that draws the
  field behind any issue; the review and the panel say so and switch on "Přejít". A
  test fails when an issue names a field the registry does not know.
- **A card is born quiet.** Every card type with every step type shows nothing before
  it is left. No chip computes its own warning — warnings come from `validate()`, with
  a timing.
- **View state outlives components.** Folding is keyed in `StepView`; the rule is a
  truth table; e2e drags a folded step.
- **The preview is measured.** Line breaks are compared with and without focus, and
  with and without a click target around the app's own renderer
  (`test/preview/preview_fidelity_test.dart` in the fork).
- **The protocol says when.** Every player message has a "sent when" line, the lesson
  player test asserts each emission point, and `receive()` fails to compile on a new
  message type.

### Mode parity

What each surface does, so that a preview change can be checked against it:

| | App (student) | Vyzkoušet | Náhled |
|---|---|---|---|
| Layout of content | — | identical to app | identical to app, focus included |
| Tap on text / picture | nothing | nothing | selects the field in the editor |
| Tap on an answer | answers | answers | selects the answer's row |
| Hover | nothing | nothing | pointer cursor only |
| Focus mark | — | none | outline over the focused step |
| "?" | the step on screen's hint, else the card's (fork fix, Round 5) | same, app's sheet | same rule per step; unreachable text marked |
| Question card | grows question by question (fork fix) | same | every step at once |
| A finished card | keeps its answers and visited steps | same | — |
| Where the editor is | — | follows the run; steps not reached yet are folded | wherever the author is |

### Smaller finds from the same pass

- Every new course was `course_id: "NOVY_KURZ"`, so two new courses were one course to
  the API and to any version history. Ids are minted per course (`KURZ_` + 10 random
  characters, never shown), and the download is named from the course name.
- The branch picker named cards and steps its own way (a table's syntax as a card
  name, `(question)` in English for an empty step). It uses `blockPreview` and
  `stepSummary` now.
- At the 1280 floor a folded step's summary was squeezed to nothing and "Smazat" ran
  off the card; a step's Duplikovat/Smazat fold to icons when the step is narrow.

## Round 5 — fixing the app in the fork, until upstream catches up

The owner: the app code on GitHub is older than the app in production, with bugs the
newer one fixes, such as the per-step hint; that newer version lands in days. Until
then, fix the fork so the preview is right now. The joined steps in a question card
are the same kind of bug. And Vyzkoušet opened every step of the next card in the
editor, which is not how the pupil sees it.

Round 4 treated the app as fixed and made the editor honest about it: a warning per
unreachable hint, and a note on every question card with two questions. Both said
true things about code that is about to be replaced. The fork now carries the fixes
instead, in the app's own files, so Vyzkoušet and Náhled show the corrected app. The
warnings that described the old bugs are gone or rewritten. The fork's
`lib/preview/README.md` → "Fixes to the app" lists them for the upstream merge, and
`test/widgets/block_step_engine_reveal_test.dart` states what the merged code must
still do.

**The hint is the step on screen's.** The engine's index setter keeps
`ContentBlock.currentStepIndex` on the step it draws, so every reader of `currentHint`
(the hint sheet, the AI chat context, the quiz bar) is right without being touched.
The engine also decides whether to draw the "?". Owners used to gate it on
`block.hasHint` once, at build, so they only ever saw step 1. *Rejected:* passing the
step index through `onHintRequested`. It changes four call sites' signatures and
still leaves `currentHint` wrong for the chat context. The "?" is on the current step
only, not on history cards: a hint is for the step being worked on, and the sheet
shows the current one.

`W_HINT_UNREACHABLE` now warns only about what the fixed app really never shows:
- help with no hint to open it;
- a card hint or help that every step overrides;
- the hint or help of a text step in a question card, which is never the step on
  screen. The editor stops offering the ladder on such a step unless it already
  has text.

The spec's example course is clean again, and the e2e workaround that stripped its
hint is gone.

**A question card reveals its questions as they come.** The bubble stays one bubble.
That is the app's design, and a card that should stop between questions is a Výklad
card. Only the question to answer is drawn, with the text before it, and the answered
ones stay above. *Rejected:* drawing later questions greyed out. They would still
look like part of the task before their turn. The disabled check button now says
"Nejprve napiš odpověď" for a typed answer. The editor's note about one bubble is
removed, because it described the bug.

**A skipped step is not history.** Found while doing the above: a `go_to` over a step
still drew it, because the history was "every index below the current one". The engine
records visits (`StepProgressData.visitedSteps`, optional, so older saved progress
restores as before).

**The editor follows the run the way the pupil sees it.** `stepChanged` now carries
`shownStepIds`, the steps of that card on the pupil's screen. `StepView` folds the
played card's other steps (`unreached` in the `stepExpanded` truth table). Focus and
the chevron still open one, and leaving Vyzkoušet gives the author's own folding back.
Round 4 selected and opened the current step but left every other step of the new
card open. *Rejected:* computing "reached" from positions in the editor. With
branching, the player is the only one that knows.

**A finished card keeps its engine.** The lesson player keyed a card's engine by "the
run's generation while current, else `done`". So a finished card was re-created as
merely completed: its answers and feedback were lost, and every step was drawn.
Each card keeps the key it was mounted with now, until the run goes back past it.
A card a branch jumped over is drawn unfinished, on its first step, as the app draws
it, not as history with every step open.

**An empty preview on a plain page open.** The owner opened the editor on a saved
course and got an empty preview. Reproduced: a player whose download is interrupted
("WebAssembly compilation aborted") never boots, and the column stayed blank. Two of
its downloads came from other origins. CanvasKit came from gstatic, and Microsoft's
sign-in library was a blocking script in the page's `<head>` that the preview never
uses. Three changes:
- the player is built with `--no-web-resources-cdn`, and the dev server warns about a
  build made without it;
- the shim injection drops every external `<script>` from the player's page;
- a player that does not announce itself within 20 s is loaded again, up to three
  times. Only then does the column say it did not start, with "Zkusit znovu".

It used to say that the build was missing, which was false for a player that was
served but stalled. It was reproduced on a connection that drops requests every few
minutes, localhost included (`net::ERR_NETWORK_CHANGED`).

Fork commits `f90a384`, `8ec5352` and `2ea48b4`, pinned by `PLAYER_REF`.

---

## Round 6 — a preview the tests can see into

The owner: problems with the preview were slow and complicated to fix. Looking at what
recent agents ran into, the loop was the problem as much as any bug. The browser tests
could not see inside the canvas, so they clicked guessed pixels with fixed sleeps.
Every page of every suite booted the whole Flutter app in its iframe. And the suite
ran on a cold dev server, where a dropped connection during a page load left the
page dead. A red run said little about the code. The goal is a preview that
stays the real Flutter render, with a test loop that says what is wrong.

**The preview keeps Flutter's accessibility layer on.** The owner's choice: always, not
only for tests. `PreviewPage` holds `ensureSemantics()`, so the frame holds an
invisible element with a role and a name for every answer option, marker and button.
Tests find a target by name and click it with the real mouse at its box, so the click
still goes through Flutter's hit-testing. Nothing is painted differently. *Rejected:*
a test-only "tap this ref" message. It would skip the hit-testing that the preview's
click-to-edit depends on. *Rejected:* on only when a test asks. That is a second
configuration of the player to keep working, and a screen reader is served by it too.

**The card's icons have names.** The bookmark, thumbs, "?" and the round button were
bare icons with nothing for a screen reader or a test to find. The owner chose to name
them in the app's own `block_action_buttons.dart` (a file the fork created). The
student's app gets the names too. Upstream's inline buttons need the same labels when
it is merged (the fork's README says so). *Rejected:* finding them by position in the
row, which breaks on the next icon added.

**The player answers `inspect`.** The reply, `inspected`, says what is on screen: the
view, whether it shows a card, a lesson, the placeholder or an error, the card, the
step, the steps shown and whether back is possible. It comes after the next painted
frame, so it also means "everything sent before this is showing". Tests wait on it
instead of sleeping. It reports state the page already holds; the editor ignores it.

**Most suites get a fake player.** `e2e/fake-player.html` speaks the smallest part of
the contract. It announces itself, keeps what it is sent and answers `inspect`. The
`editor` project uses it, fully parallel, and the `player` project runs
`preview*.spec.ts` against the real build on two workers. So only the suites about the
preview prove the preview. One new test covers the case the others do not: the real
player on a plain page open, with nothing imported. *Rejected:* keeping the real
player everywhere. 41 suites paid a Flutter boot to test nothing about it.

**The suite runs against the built editor.** `vite preview` serves the player the same
way the dev server does (`vite-plugin-player.ts`). A cold dev server compiles every
module on the first load, which gave a dropped connection a long window. `E2E_DEV=1`
keeps the dev server for a quick loop.

**A dropped page load is loaded once more, and says so.** `openEditor` loads the page
again when the first load has neither hydrated nor come back within 15 s, and records
`load retried` on the test. *Rejected:* `retries: 2` for the whole suite, which would
also retry a real assertion failure until it passed by chance.

Measured locally, on a connection that drops every 10 to 30 s: `main` before this, one run without retries, 49 of 52 passed
in 3 min 25 s, with all three failures at page load. After, 53 of 53 in 1 min 24 s
including the build, and 159 of 159 with `--repeat-each=3`. The `editor` project takes
22 s. Fork commit `06662c2`, pinned by `PLAYER_REF`.

---

## Round 7 — every question is its own card, and the teacher still sees one

The owner: Náhled and Vyzkoušet rendered cards differently, and cards behaved differently
by type. Looking at the official admin, multi-question cards seemed to be the source of
errors. But one card per question bloats the tree, and a teacher does not need to know.
So: split questions into their own cards under the hood, the same in Učitel and Metodik
at all times, and let the advanced author turn the old multi-question behaviour back on.

What the code says (COURSE-EDITOR-SPEC §6.2a): the format and the admin allow several
questions per block, and the admin's own test course has seven such blocks. The app,
though, grades a block as one item — best score, last mark, one Kvíz answer, one ELO
update, one practice card. Several questions in a block are not an error; they are
graded wrong.

**The document holds one block per question; the teacher edits cards.**
`domain/groups.ts` is a lens: `toView` merges the blocks sharing a `group` key into one
card, `fromView` writes an edit of that card back, one block per question. The store
keeps the course as exported (`source`) and derives what the editor shows (`doc`), so
every existing command and component works on cards unchanged, and undo, drafts,
versions, export and the player work on what the pupil gets. *Rejected:* keeping
multi-question blocks in the document and splitting only at export. The document would
no longer be what is exported (AGENTS.md rule 6), refs from the player would name blocks
the editor does not have, and a version would not be what was published. *Rejected:*
a card concept stored beside the course. It would be a second source of truth.

The lens's laws are what the tests hold: an edit that changes nothing changes nothing,
a card nobody touched keeps its blocks object for object, and 300 seeded random edits
never leave two questions in a block, a card split across its lesson, or a step lost.

**A block's id follows its question.** When a card's questions are reordered, each
block moves with its question, so a pupil's saved answers stay with the question they
belong to. When the first question is deleted, the card keeps its `group` key as its id
in the view, and what pointed at the card is pointed at its new first block.

**Where a card breaks.** Before each question, with the text before it; text after the
last question stays with it. In a `question` card a step something jumps to also starts
a block, because a jump into another block lands on its first step; a stretch with no
question becomes a `display` block. *Rejected:* forbidding jumps inside a card. The
spec's "remediate then rejoin" pattern is exactly that, and it keeps working, as jumps
between the card's blocks.

**Imports are split, except what would change the pupil's path.** The owner's choice.
An import, a restored draft and a restored version are split as one undoable edit, and
the import report says so in one line. A block that jumps to its own steps, or ends
(`END`) before its last question, is kept whole and marked `multi_question`: split, a
jump would land on a block's first step and the blocks it skipped would stay in the
lesson, drawn unfinished, and an `END` would end only its own question.

**Pokročilý sees the blocks.** The tree shows each block with "část 2/3", and card
settings offer "Více otázek v jedné kartě": on merges the card into one block kept
together, off splits it again. An edit in Pokročilý that gives a block a second question
is split too (`resplitChanged`), so "each question is its own card" holds in every mode
unless the author turned it off for a card. Učitel and Metodik see a note on such a card.

**Náhled shows a card's blocks one under another** (fork `10ca89c`), as the pupil meets
them. Vyzkoušet plays the exported course; the editor maps each reported block back to
the teacher's card, and counts the earlier blocks' steps as reached when it folds.

**Validation runs on what the editor shows.** In Učitel and Metodik that is the card,
so messages name steps by their place in the card the teacher sees. A test checks that
the view and the document raise the same errors for the admin's course.

---

## Round 8 — focus on the flow: hide what the pupil is told aside from the question

The owner: when a teacher creates a course they don't need all the feedback; they want
to focus on the flow of the course. So hide everything they don't need, like feedback to
the student, to minimise the visual load and the distance to scroll through in the first
phase of creating the course.

### One global flag, and the line between hidden and kept

**Zpětná vazba is one switch on the topbar**, on by default, for the whole course. Off,
the editor does not draw what the pupil is told after or aside from the question: each
option's feedback (and its image), a step's hint and help, the card-wide hint and help
("Nápověda pro celou kartu"), the solution ("Řešení") and its image, and the advanced
"Ukázat řešení po odpovědi". **It keeps everything a question needs to be correct**: the
correct-answer marker, the option text, the correct answer and number, the tolerance,
"Víc správných možností", "Vyhodnocovat odpovědi", the branch target and a quiz's
mark. A teacher who hides feedback must still be able to fix `E_MC_NO_CORRECT`.
*Rejected:* a per-card map of who shows feedback, and a small eye on each card: the
teacher is in one phase for the whole course, and per-card state is state to forget,
persist and explain. *Rejected:* gating in export or `validate()`: hiding is a view, the
exported document and its errors are what they were. *Rejected:* hiding the quiz mark
and the correct marker: the mark is a grade the pupil gets for the answer, not
explanation, and a question with no visible correct answer cannot be authored.
*Rejected:* a list of what to hide inside each component: a second copy of the mode
table. Which fields count is the next decision.

### Declared once, as `feedback: true` in `fields.ts`

A `FieldSpec` says it is feedback, and `visible`, `fieldsFor` and `allows` take the flag,
so a component asks the registry the way it already does for the mode. `isFeedbackRef`
answers the same for an issue's ref, built on `fieldOf`. `fields.test.ts` pins the exact
set and that the fields a question needs are never in it. *Rejected:*
`store.feedbackVisibleFor(cardId)`: it invites the per-card map above, and puts the
knowledge of which field is feedback in the store instead of the table.

### Warnings about hidden fields are held back; errors never are

A warning whose only fix is a hidden field would be a count the teacher cannot act on.
While feedback is off, `heldBack` leaves out a warning that points at a feedback field or
has a code in `HELD_WITH_FEEDBACK` (`W_HINT_UNREACHABLE`, `W_NO_WRONG_OPTION_FEEDBACK`,
whose ref is the option list, not a feedback field). The store's `listed` is that
filtered list; the topbar count, the validation panel and the inline markers read it.
The panel says once, quietly, "Skryto N doporučení ke zpětné vazbě." with a "Ukázat"
button. Errors are never held. **The export review, the banner and the download check
still read the whole `validation`**: a file leaves with everything the teacher was told
about, whatever they were looking at. *Rejected:* dropping the warnings in `validate()`,
which would make the export review a different question from the editor's. *Rejected:* a
collapsed heading in the panel for the held ones: it is still a list to scroll past.
*Rejected:* un-holding them during a review: the review already lists them all.

### A jump onto a hidden field turns feedback back on, and it stays on

`DocStore.revealAt` sets the flag first if the ref is a feedback field. There is nothing
to scroll to in a field that is not drawn, and the teacher asked to go there. It stays
on: the teacher is now fixing feedback, and hiding it again under them is a second
surprise. Following a played run (`follow`) does not, since it is not a request. The
same rule as "Přejít" switching the mode (OPEN-PROBLEMS 16). *Rejected:* a temporary
reveal for one jump: the field would vanish on the next click.

### The flag is kept with the draft, on format 1

`feedbackVisible` is an optional field of the draft, and an absent one reads as on.
`load` does not reset it: like the mode, it is how the teacher looks at the editor, not
part of a course. *Rejected:* bumping the draft to format 2. An older build would refuse
a draft it could read, and a teacher who opens the editor from two builds would lose the
draft to a preference.

### A toggle keeps one label, and `aria-pressed` says the state

The button is always "Zpětná vazba" (accessible name and visible text), with an eye or a
crossed-out eye and a title that says what the state is. `Button` takes `pressed`, drawn
as a tinted ghost button. *Rejected:* a label that flips between "Skrýt zpětnou vazbu" and
"Ukázat zpětnou vazbu" alongside `aria-pressed`: a screen reader hears the state twice,
in two words that can disagree, and every test finds it by a name that changes. *Rejected:*
a `Segmented` like the mode: the mode is a choice of three; this is on or off. *Rejected:*
a control on each card (see above).

### The step header shows its actions on the step being worked on

The owner wanted less visual load and less to scroll. A step's header was two chips (the
type, then "Krok N"), a chevron, and two labelled buttons, on every step, all the time.
Now it is one quiet label, "Krok 2 · Text" with the type's icon (the number in its own
span, so a test and a reader find the step by its place; the advanced mode shows the id
there as before), the chevron and the inbound-branch chip. Duplikovat and Smazat are
icon-only and appear on hover, on focus inside the step and on the step the selection is
on, always on a screen with no hover (`@media (hover: none)`), because there is no other
way to reach them there. The drag grip is faint until then. *Rejected:* an always visible
red Smazat on every step: a column of red buttons is the loudest thing on the screen for
the action least often meant. *Rejected:* hiding the grip until hover: it is how a step is
moved, and a keyboard user needs to find it; a faint grip keeps that. The 620px container
query that folded the labels is gone with the labels.

### Add step is one menu, plus a + between two steps

Five "Přidat krok:" buttons on every card become one "Přidat krok" menu (Text, Otázka,
Obrázek, Video, Audio, each with its title), secondary while the card has no steps and
ghost after. A + on the bottom edge of every step but the last inserts after it, with the
same items (`addStep(..., at)`). It is inside the step's own drag item, never beside it,
because every direct child of the drag zone is an item; it is not drawn while a step is
carried. It stays a tab stop rather than `tabindex="-1"`: the menu at the foot only adds
at the end, so a keyboard has no other way to insert in the middle. The cost is one more
Tab stop per gap, which the reveal on focus makes visible. *Rejected:* five buttons: they
are five decisions on every card before one is wanted. *Rejected:* taking the between-steps
+ out of the tab order: an insert only a mouse can do. *Rejected:* dragging a new step in
from a palette: a second drag interaction to build and explain.

### A card's other actions live in a ⋯ menu

Nastavení karty stays a visible button, since a setting that appears on hover is a
setting nobody finds. Duplikovat kartu, Zařadit do lekce / Odebrat z lekce and Smazat
kartu are items of a "Další akce s kartou" menu, on the same row as the card's chips and
XP (the second header row is gone), with Smazat kartu last behind a separator and in the
error colour. **Odebrat z lekce is not red any more**: it is undoable and keeps the
content, and a red action next to Smazat taught teachers that the two were alike.
*Rejected:* Odebrat staying red; a menu with the settings in it, for the reason above.

### A quieter card header and top bar

Each of these repeated something on screen or said something about nothing:

- The card's issue count chip repeated the tree's chip and the inline markers. Dropped.
- The length chip said "délka odhadem" on every card. It shows only when a length is set.
- The XP chip read "N XP · automaticky" on nearly every card. It reads "N XP", and
  "N XP · vlastní hodnota" only for a value someone typed (OPEN-PROBLEMS 15).
- The crumb "lekce › typ" repeated the tree and the type chip. A card in a lesson has
  none; a card in no lesson keeps its warning line.
- The text under the title ("Jak se karta jmenuje…") took a line of every card. It shows
  while the title is focused, laid over what is below it, so nothing moves.
- The top bar's minutes and XP for the course repeated the sidebar footer. Only the
  sidebar has them, and a collapsed sidebar hides them.
- The save status is one line chosen by state: "Koncept se nepodařilo uložit" (error),
  "Ukládání pozastaveno" (warning), "Bez zálohy v souboru" (warning only when there are
  unsaved changes) or "Stáhnuto do souboru". "Ukládání…" flickered on every keystroke and
  said nothing to act on, so it is only in the button's name, with the rest of the state;
  a hidden live region beside it announces failure. A step's image description field also
  waits for an address, and `W_IMAGE_NO_ALT` with it.

*Rejected:* keeping the totals in both places "for the collapsed sidebar": a number that is
only an occasional convenience does not earn a permanent slot in the one bar every screen
has.

### A menu holds actions, never fields

The rule for the new `Menu` (and written in its doc comment): an item does something when
pressed and closes. A choice that needs a value, such as a name or a number, is a dialog.
That is why "Zařadit do lekce" opens its dialog from the menu instead of listing the
lessons in it, and why nothing in the ⋯ menu is a toggle. *Rejected:* a menu of lessons to
pick from: it grows with the course, and a menu that scrolls is a dialog without the
title.

### The layout is remembered in its own key, not in the draft

Which panels are folded is kept in `edu-editor:ui:v1` (`state/layout-prefs.ts`), read on
mount and written by one effect that stays quiet until it has read
(`previewCollapsed` is `null` until then). A damaged value, or storage that throws, is
the default layout. *Rejected:* keeping it in the draft, next to the mode and the
feedback flag: the draft's key is the one every other tab watches to detect a conflicting
edit, so folding a panel in one tab would freeze saving in the next with "Koncept se
změnil v jiné kartě". A layout is not a course, and it is per browser anyway. *Rejected:*
restoring it before hydration finishes: the sidebar's width transition would then play on
every load, so the transition is off until two frames after mount (`.columns.settled`).

### Ctrl+B folds the lesson panel, Ctrl+Shift+B the preview

The buttons say so in their titles, and their names say what they fold ("Sbalit panel
lekcí", "Skrýt náhled"), because a bare "Sbalit" next to "Sbalit krok" was ambiguous.
Both shortcuts skip a chord that has Alt: on a Czech keyboard AltGr arrives as Ctrl+Alt.
*Rejected:* Ctrl+\, the usual "toggle sidebar" in editors: it is AltGr+Q or a dead
sequence on Czech layouts, so a teacher typing a character would fold the panel.
*Rejected:* one shortcut for both panels: they are opened and closed independently.

### Tree cards are `div role="button"` inside the drag item

`svelte-dnd-action` will not start a drag from an element that has a `value` unless it is
the draggable itself, and every `<button>` has one, so only a press on the text inside
the button grabbed the card (OPEN-PROBLEMS 2, fixed). The row is now a `div` with
`role="button"` and `tabindex="0"`; Enter and Space select it, claimed in the capture
phase because Svelte delegates a plain `onkeydown` to the root, after the `<li>` has
handed the key to the library's keyboard drag. The zone sets `zoneItemTabIndex: -1`, so a
card is one tab stop, and its items are keyed by the card's id (`uniqueKeys`), so a card
keeps its DOM and focus when it moves. *Rejected:* `pointer-events: none` on the button:
it would make the whole row inert to a click on its padding, the opposite of the fix.
*Rejected:* a drag handle: it adds a target to hit for the sake of a library rule, and
the row is the affordance. The orphan list is not a drag zone and keeps buttons.

### Alt+Arrow moves a card

`moveBlockInLesson(doc, lessonId, blockId, delta)` swaps a card with its neighbour, built
on `reorderBindings` so renumbering and the "nothing moved" rule are the drag's. At an
edge, or for an unknown card, it returns the same document, and `store.apply` records
nothing. In the tree, Alt+ArrowUp/Down on a card calls it and gives the card its focus
back after the DOM has moved it. *Rejected:* the library's own keyboard drag (pick up,
arrows, drop): two more keys to learn and a mode to be stuck in, when one chord does the
one thing a teacher wants, and the drag's aria announcements are the library's English.

### The folded lesson panel is a rail of circles and tiles, not a smaller tree

64px wide (`--e-sidebar-rail`, `SidebarRail.svelte`): a circle per lesson (its name, card
count, minutes and XP in the tooltip, an error dot from the same `errorsIn` the tree
uses) and, under the open lesson, a tile per card (type icon and position, its name and
error count as the accessible name, never an id). A tile is a drag item like the tree's
row, moves with Alt+Arrow, and has a gear beside it (not inside: a button in a button)
that opens the card's settings; "Přidat kartu" is a `Menu` of the three card types.
The gears are drawn with `opacity`, so a keyboard reaches them as a mouse does; only the
selected tile's is a tab stop. The card zone's state stays in `Sidebar` and is handed
down, so a card is reordered by the same code from either. *Rejected:* a rail of
lesson numbers only (what it was): it left the teacher one click from every card, and the
rail is exactly where a lesson is worked on with the editor column wide. *Rejected:*
a second copy of the drag handlers in the rail: two reorder paths to keep equal.

### The preview folds to a rail, and the player stays mounted, whole and running

Folded, the column is `--e-preview-rail` wide and the player is *clipped*, not touched:
its column keeps its full size, is `inert`, and the aside has `overflow: hidden`. The boot
watchdog is paused while folded and starts a fresh 20 s when the column opens; Náhled
re-sends its card on opening, while a played lesson is never re-sent (that would restart
the run). *Rejected:* unmounting the iframe: a slow Flutter reboot on every unfold, and a
run in progress lost. *Rejected:* `display: none` or `visibility: hidden`: the frame's
animation callbacks pause, Flutter's boot waits on them, and the watchdog would report a
player that is only asleep as failed. *Rejected:* animating the width: Flutter lays the
whole page out again on every frame of it (the same reason as Round 4's "never re-lays
itself out").

### A column that starts folded does not boot the player until it is opened

A teacher who keeps the preview shut should not pay for eleven megabytes of player they
never look at. The iframe mounts the first time `collapsed` is `false` and stays. The
column's `collapsed` is `null` until the layout is read, so a folded preview cannot flash
open and start a boot on the way. *Rejected:* booting it in the background so that
opening is instant: it is the cost being avoided, and a boot that nobody waits on is the
one an aborted request kills unnoticed.

### The card column is capped at 880px

`--e-editor-max`. Past about 1440 the card stretched with the window and lines of text and
answers ran across it. The children of the column (card header, card, banners, empty
states) are capped and centred; a `dialog` is left alone, it is drawn over the page. The
step's container query (620px) and the answer table's (760px) look at their own
container, and at 1440 the column was already narrower than the cap, so nothing changes
there. *Rejected:* capping the whole column: the scrollbar would then sit against the
card and not at the window's edge.

## Round 9 — a quieter rail, steadier step drag, fewer rough edges

### Undo is owned by the store, and a run of typing in a text step is one entry

The Markdown editor kept a history of its own, and every keystroke also went through
`store.apply` as an undo entry of its own. Ctrl+Z inside the editor undid the editor's
history, which wrote a new store entry and cleared redo; outside it, the store undid one
character. The editor no longer has `history()` or its keymap, so Ctrl+Z and Ctrl+Y reach
the page. It opens a run of typing (`store.beginEdit`) on its first change and closes it
on blur or when it is destroyed, the pattern `FocusField` already uses. It does not open
one on focus: a value pushed in from outside (undo, redo, an import) closes the run in the
store, and the editor, still focused, must start a new one on the next keystroke. A value
pushed in replaces only the span that differs, so the cursor of an undone edit stays where
the edit was and does not fall to the start of the text. *Rejected:* keeping CodeMirror's
history and syncing it with the store: two undo stacks that disagree about what the last
step was. Opening the run on focus: after an undo in a focused field the next word would be
one entry per character again.

### A card two lessons share keeps the lesson the teacher is in

A ref from a command or an undo entry names a card and not the lesson it was reached
through (`setField` returns the ref it was given), so the screen fell back to the card's
first lesson after every edit of a shared card. `DocStore` keeps the selection's lesson
when the new ref names none and that lesson still binds the card; it does so for edits,
undo and redo. *Rejected:* making every command return a `lessonId`: commands do not know
which lesson the teacher is in, and the store does.

### `reviewing` is a snapshot of the issues the review listed

Opening the export review used to set a flag that showed every issue inline until the
next `load`, so a card added afterwards was red at birth. The store now keeps the keys
(`issueKey`: code plus ref, not the message) of the issues the review listed; only those
show early, whatever their timing says, and everything else follows its own timing. A
download ends the review. Closing the dialog without a download does not: the teacher is
still fixing. The snapshot is taken when the dialog opens, and again if it is opened
again. *Rejected:* clearing it when the dialog closes: the red they came to fix would
vanish when they went to fix it. Clearing it on the first edit: a teacher fixing five
things would lose the other four.

### The practice switch reads `isPracticeBlock`, and off clears every flag

A card is in practice when its block, any step or a lesson's binding says so, and the chip
"Opakování" reads that rule. The switch in Nastavení karty read and wrote only the
block's flag, so it showed off beside the chip and off did nothing to a card flagged on a
step. It reads the same rule now (`bindingFlagsPractice` covers every lesson that binds
the card, so the chip and the switch agree on a shared card too), and off is one command,
`setPractice`, that removes the flag from the block, its steps and every binding of it.
Only flags that are set are removed. Off also clears a legacy binding flag in another
lesson that binds the same card: a card that stays in practice after its switch went off
is the bug. *Rejected:* a switch that only shows the effective state and refuses to turn
off a step's flag: the teacher would be told to find it in Pokročilý. The per-step switch
in Metodik is still there (OPEN-PROBLEMS).

### Ctrl+B is left to the text while typing

Plain Ctrl/⌘+B does nothing when the event comes from an input, a text area, a select or
the Markdown editor, where it means bold to anyone who has used a word processor.
Ctrl+Shift+B, which means nothing to a text, keeps working everywhere. *Rejected:*
moving the panel shortcut to another key: Ctrl+\ is AltGr on Czech layouts (Round 8),
and any other letter is somebody's formatting key too. Ignoring the shortcut only where
text is typed costs nothing outside it.

### The type-change warning does not limit Zpět to the card

Undo is the course's, not the card's, so leaving the card does not end it. The warning
says only that Zpět brings the answers back.

### Less on screen: say a thing once, and say nothing when it is fine

The owner: using the app should feel good, with minimal visual overload. Five places
said the same thing twice or said something when nothing was wrong.

**The unfinished-count banner is for a file just loaded.** "V kurzu je ještě N věcí k
dokončení" showed on every page load, because a restored draft set the same flag as an
import, and it repeated the top bar's "N k dokončení". Now only Nahrát sets it. Its
"Zobrazit" opens the check list the top bar's count opens (`showValidation`), not the
download review, which also set `reviewing` and turned the count red behind the
teacher's back. *Rejected:* removing the banner altogether: after an import the
teacher has not touched anything, so the top bar count is quiet and nothing else says
the file has problems.

**The restore notice is neutral and goes by itself.** "Obnoven koncept…" is news, not
a warning: it uses the surface and border tone, and hides after 8 s unless it carries a
button (paused saving, failed saving keep the warning tone and stay). The timer tracks
only the message, so typing does not restart it. *Rejected:* dropping the notice: a
teacher who reopens the tab wants to know the page is their draft.

**The version button reads "v1".** "· neuloženo" beside every new course read as a
fault. The title and the accessible name ("v1, zatím neuloženo") say nothing is saved
yet; "· upraveno" stays, because it says something changed.

**"Bez zálohy v souboru" only when a download is possible.** While the course has
errors, Stáhnout shows what is left instead of downloading, so warning that no file
exists asks for something the teacher cannot do yet. Then the line says the calm,
true "Uloženo v tomto prohlížeči". The button's name keeps its prefixes
("Koncept uložen…", "Ukládání pozastaveno."), which the specs wait on. "Stáhnuto" is
now "Staženo".

**Nastavení karty is a gear in Učitel mode.** The dialog holds a few fields there
(`cardSettingsSummary` in `ui/fields.ts` lists them from the field table for the
tooltip); a text button announced a big surface. Metodik and Pokročilý keep the text,
where the dialog holds sections. *Rejected:* a hard-coded tooltip, which would drift
the day a field moves between modes.

**The preview header shows a chip only for states that need attention.** A running
player no longer has one: the green chip named the other mode ("Náhled" in Vyzkoušet)
and told nothing the picture did not (closes OPEN-PROBLEMS #10). "spouští se…" and
"přehrávač neběží" stay. The column carries `data-player="starting|ready|failed"` and
the preview specs wait on that, not on the chip. The permanent footer hint went; its
text is in the titles of the Náhled and Vyzkoušet options. *Rejected:* keeping the
hint until first use: it would need remembered state for a line of text.

**A placeholder that is a value is not italic.** The card title's placeholder is the
name the card has when left empty ("Karta 2"), and in 20 px heavy italic it read like
half-written content. `FocusField` takes `placeholderKind="stand-in"` for it: upright
and quieter. Invitations to write ("Napiš odpověď…") stay italic. The question prompt
placeholder lost its full stop and the text step's its `$LaTeX$` jargon.

### The handle goes back under the pointer

A press on a step's grip folds every step, and the grip moves up by what the folded
steps above it gave back. `svelte-dnd-action` measures the pointer from where it was
*pressed* but builds the clone from the grip's rect at the first move, so any grip that
did not end up where it was pressed left the clone offset from the pointer for the whole
drag, and the drop follows the clone. It failed three ways: near the top (`scrollTop`
cannot go below 0, so the scroll `grab()` made fell short), near the bottom (the folded
list is shorter, so the browser clamped `scrollTop` and moved the grip again) and with
the wrong scroller (`scrollParent()` ran after the fold, when a short list no longer
overflowed, and picked the document).

`CardEditor.grab()` now, before the fold, finds the scrolling column, records the grip's
top and pins `.steps` to its current height; after the fold it scrolls by the shift and,
if the scroll fell short, pads the top of `.steps` by what is left. Both inline styles
are cleared on drop (`onfinalize`, after the library's own min-height restore) and on a
release that never became a drag. Three e2e tests in `step-list.spec.ts` (column at the
top, column at the bottom, and the placeholder index a drag lands on) fail on the old
code and pass on the new.

*Rejected:* padding instead of scrolling, always: the list would start with a gap
whenever a drag begins, even where the scroll would have done. *Rejected:* the
library's `centreDraggedOnCursor`, which centres the clone on the pointer: it hides the
symptom by moving the element under the cursor, but it also moves it *horizontally*, so
the step would jump sideways out of its column on every drag, and it does nothing for
where the drop lands. *Rejected:* `useCursorForDetection`, which is the right idea —
detect by the cursor, not the clone's centre — but it is global to the zone and changes
the hit test for narrow steps that were landing correctly, so the compensation stays a
local fix in `grab()`. *Rejected:* moving the
library's recorded pointer start: it is private to the dragged-element helper, and
patching a dependency is not ours to ship.

### Errors about the answer list are said under the answer table

`E_MC_TOO_FEW_OPTIONS` and `E_MC_NO_CORRECT` point at `question.options`, which no field
drew, so they showed only in the topbar count and the panel. `AnswerTable` now prints
whatever `store.issuesAt({..., field: 'question.options'})` returns under the rows, with
the ordinary timing (an error once the card is left, a warning after a review). The
trash of an answer is disabled at `MIN_CHOICE_OPTIONS` (2, the number the check uses —
exported from `validate.ts` so the title and the check can never disagree) with a title
that says why. Its accessible name is unchanged.
*Rejected:* letting the last answers go and shouting about it afterwards; a teacher
who has deleted the second answer meant to type another.

### A question with several picks has no "Kam dál" and no grade

The app reads an answer's `go_to` and `mark` only in the single-select branch of
`BlockStepEngine._confirmAnswer` (`block_step_engine.dart:620-633`). The `allowMultiple`
branch (`:597-601`) judges the whole set and reads neither, `_continueAfterSolution`
follows `selectedOptionId` only (`:735-747`), and `QuizPage._checkAnswer`
(`quiz_page.dart:499-525`) reads no outcome on an option at all. So
`optionOutcomesApply(question)` (`domain/derive.ts`, tested) is false for "víc správných
možností", and `AnswerTable` drops the two columns. `validate()` says
`W_OPTION_OUTCOMES_IGNORED` (review timing) when such a question still carries values:
they stay in the document, since the author may switch the option off again, but the
columns that would let the author clear them are gone, so the warning says they are not used.
*Rejected:* deleting the values when the switch turns on: a mis-click would cost the
whole branching. *Rejected:* keeping the columns and only warning: the table would offer
a choice that does nothing.

### A calmer answer table

- The trash of an answer is a ghost button: it appears on the row's hover or
  `:focus-within` (so a keyboard reaches it), is red only under the pointer, and is
  always there on a screen without hover.
- Right and wrong are the shape of a radio button (circle), or of a checkbox (rounded
  square) where several answers may be picked, empty for wrong and filled with a tick
  for right. The table now shows the kind of question, and nothing beside the trash
  reads as "remove" (the X did). The buttons keep their names (`Správná odpověď: …`,
  `aria-pressed`).
- The heading row is dropped when "Odpověď" would be its only label, and so is the
  same label the narrow layout puts above the field.
- The "several picks" switch takes its label ("Víc správných možností") and its hint from
  `fieldSpec('question', 'allow_multiple')`, so the text is in `fields.ts` once, and the
  hint shows only while the switch is on. The old hand-written label ("Žák může vybrat víc
  možností") is gone.

---

## Round 9 — a quieter rail, and the card's actions where the teacher is

The owner: the folded sidebar is cluttered, each card tile carries an icon, a number, a
gear and an error dot, and the only card action anywhere is settings. So the tiles shed
everything but the icon, and one well-made panel beside the tile carries the four things
a card can be told to do. The same four appear on the tree's rows.

### A peek panel instead of four targets on a 52px tile

`RailPeek.svelte` opens beside the hovered or focused tile, in the top layer
(`popover="manual"`, placed with `placeMenu(..., 'right-start')`), and holds the card's
type and position, its error count, its text and `CardActions`. The tile itself is a
36×36 rounded square with one 18px icon.

A 52px rail has no room for four 32px targets — the gear that used to sit on the tile's
corner was about 14px, which is exactly why it was hard to hit (OPEN-PROBLEMS #29) — and
it has no room for a number beside the icon either. The panel is drawn outside the
sidebar's own box, so the tile's width is not the panel's width. *Rejected:* four
buttons on the tile, revealed on hover: at that size they overlap the icon and each
other, and every hover turns a quiet rail into a moving one. *Rejected:* a right-click
context menu alone: it is the only way on a touch screen and the fastest on a mouse, but
nothing on screen says it is there, so it opens the peek too (pinned, Shift+F10 and the
ContextMenu key as well).

The timing is the tooltip group's: 150 ms to open, at once if another panel closed within
400 ms, and 200 ms after the pointer leaves both the tile and the panel to close, with an
8px invisible bridge across the gap so the crossing does not close it. It never opens
while the button is down or during a drag, and it closes on scroll or resize, so it can
never float over a list that has moved. *Rejected:* a closing delay that ignores where
the pointer went: running down the tiles then flickers each panel shut and open again.

### One row of four actions, shared by the peek panel and the tree

`CardActions.svelte` is the only place the buttons are drawn, and `card-actions.ts` is
the only place they do anything, so the ⋯ menu, the rail and the tree cannot drift apart
in what they say — including the toast a deletion leaves behind. The tree shows the same
row, without the caption line and with 28px buttons, faded in on hover, on
`:focus-within` and on the selected row, never `display: none`, so `→` from a row reaches
them and Escape comes back. It sits beside the element that is `role=button`, not inside
it, so a press on a button does not start a card drag. *Rejected:* two implementations,
one for the rail and one for the tree: the same four actions with the same wording is
what makes either of them learnable.

### Smazat takes two clicks; Nastavení lekce is not confirmed

The button rings red on hover or focus, fills red on the first click (the aria-label
becomes "Opravdu smazat N. kartu? Klikni znovu", the caption "Klikni znovu pro smazání"),
and deletes on the second. It disarms when the pointer or focus leaves the row, on
Escape, and after 4 s. Deleting a lesson from Nastavení lekce is not confirmed at all.

The owner asked for "minimal and just a little unintuitive" on purpose: a dialog for
every deletion is the thing being avoided, and the delete is undoable either way, so the
second click is the smallest thing that stops a mis-click from being an edit. A lesson's
cards stay in the course and the notice says so, which is what makes a silent delete
honest there.

*Rejected:* a confirm dialog on every delete. It costs a click and a reading every time
for the case that matters least, and `domain/card-delete.ts` already knows when a
deletion is more than itself: a card another card branches to, needs first, or that a
second lesson holds still opens the repair dialog, which has something real to ask.
*Rejected:* an undo toast alone, with no arming click. It is fewer clicks, but the
deletion happens on the first press, and a toast that is already up when the teacher
notices the mistake has to be read and caught within 6 s.

### One notice, in one place, owned by the store's undo log

Everything the editor says about what it has just done goes through
`state/notice.svelte.ts` and is drawn once, by `Toast.svelte`, bottom-left of the editor
column, `aria-live="polite"`. It holds one message at a time, goes by itself after 6 s,
and stops while the pointer or focus is on it. "Vrátit zpět" is offered only while
`store.undoStack.at(-1) === entry`, so a notice can never undo an edit made after it.
*Rejected:* a notice per surface (the card's own, the rail's own). CardEditor had one
already, and a second is how "Odebrat z lekce" comes to say one thing in the ⋯ menu and
another in the rail.

### A lesson's deletion moves the editor, only when it was standing there

`deleteLesson` returns `ref` = the next lesson, else the previous, and
`editor/lesson-actions.ts` passes it through only if the selection was inside the deleted
lesson. Undoing puts the editor back into the restored lesson. The rule is the same one
the card actions use: an action taken from a list must not drag a teacher away from the
card they had open, and an action taken where they were standing should leave them
somewhere that exists. *Rejected:* the command always returning the neighbour. From the
tree, deleting a lesson that is not the open one would then move the editor for no
reason the teacher can see.

---

## Round 10 — advanced settings in folds, named by what they do

The owner found the advanced settings "really hard to use and too cluttered", and asked
for "the more advanced settings and features" of Nastavení karty, the step and answer
extras, and course and lesson settings to be simple and intuitive, "without big visual
load". Fields nothing reads yet "will have effect", so they are planned for and "I
wouldn't keep them in just one group". Containers: "Keep dialogs, restructure". The
design brief (`docs/DESIGN.md`) is proposed, not merged; principles 1, 3, 5, 6 and
8 were followed. This entry covers the dialogs and, below, the step and answer extras.

### The registry decides where a field sits, not only who sees it

`FieldSpec` has a `section`, and `SECTIONS` lists each level's sections in order, with
the label a teacher reads. `sectionsFor(level, mode, feedback)` returns the sections that
hold something the mode can see, so Metodik can add „Co karta procvičuje“ and Pokročilý
„Opakování“ but a heading never shows over nothing. The first section of a level, `main`,
has no heading and is always open (superseded in Round 11: it is „Základní“, and from
Metodik up the sections are a list). Hand-written components (topic picker, vector table,
prerequisites) are placed by the same sections as the generic fields.

Card: main (Délka, Zařadit do cvičení); Nápověda pro celou kartu; Co karta procvičuje;
Dovednosti a obtížnost; Opakování (the ten `fsrs.*` fields in two quiet rows, Začátek and
Plánování); Návaznost; V této lekci (the legacy binding fields, only for a card in a
lesson); Údaje o kartě. Course: main, Pro AI lektora, Průběh kurzu, Údaje o kurzu.
Lesson: main with one line, Didaktika lekce, Pro AI lektora, Údaje o lekci.

*Rejected:* naming sections after modes ("Didaktika", "Technické", as before). The same
fold would then change meaning between Metodik and Pokročilý, and the heading says who
the field is for, not what it does. *Rejected:* one "Nepoužívané" group for the fields
nothing reads: the owner plans to make them work, and a group of leftovers is the thing
that read as clutter.

### One fold primitive, and it opens when something points into it

`SettingsSection` is a quiet heading with a chevron and `aria-expanded`, over a region.
It opens with one click, and opens by itself when the selection or a visible issue
addresses one of its fields (`sectionTargeted`, from the field's registry entry). That is
what makes the preview's question mark and a review jump land on the card-wide hint in
its fold. It never closes by itself, and its state is local, so a dialog opens folded
every time. *Rejected:* remembering open folds across dialogs (proposed, not built).

### Hints are quieter

A field's hint shows under the control only while the field has focus; otherwise it is
the label's tooltip. A switch (`Toggle`) never draws it under itself, only as a tooltip
and for screen readers: a line that appears on focus moves the switch away from the
pointer, and a click that first blurs it is lost (the "Více otázek v jedné kartě" e2e
caught exactly that). `hintFor` no longer prefixes "Zatím bez účinku"; the `unread` flag
and its check against the spec stay (OPEN-PROBLEMS #41).

### The step's extras are one fold; the answer's three are one detail line

The always-open „Nastavení kroku“ block of every step is now a `SettingsSection`,
„Další nastavení kroku“, folded inside the open step and absent from a collapsed one. It
opens by itself when the selection or a visible issue points at a step or question field
of section `extras`. The step's „Zařadit do cvičení“ is offered by a new domain rule,
`stepPracticeOffered(doc, block, step)` in `derive.ts`: it is on offer when the step's own
flag is set (so it can be turned off) or when neither the card nor a lesson's binding
already puts the card in practice (`isPracticeBlock`'s two other sources). Otherwise the
switch would change nothing. A card whose only extra was that switch then has no fold at
all. A sibling step's flag does not hide the switch, since `setPractice` clears all of a
card's flags together. This closes the step part of OPEN-PROBLEMS #34.

The answer table keeps three tracks, mark, Odpověď and „Co se žák dozví“ (when feedback is
on), plus the row-end actions. „Kam dál“, „Známka“ and „Podíl bodů“ moved into a detail line
under the row, gated as before (`branching`, `quizMarks`, advanced), and the line exists
only if one of them is. A chevron at the row end opens it, drawn like the delete button
(visible on row hover or focus-within, always on a screen without hover), named „Podrobnosti
odpovědi“ with `aria-expanded`. A value that is set shows as quiet inert text under the
answer („→ Krok 3“, „známka 2“; ids only in Pokročilý), taken from the same names as the
picker (`goToSummary` beside `GoToPicker`); it gives way to the fields while the line is
open. A selection or issue on one of the three fields opens that row's line. The line then
stays closable by hand, even though the selection still points at it, because the opening
rule runs only when what is pointed at changes. *Rejected:* a `<details>` per row, whose
state is lost when the list re-renders.

The heading row of the table now exists only when „Co se žák dozví“ is on, since „Odpověď“
alone is not worth one.

### Changed without being asked

- The card's settings button is the same quiet gear icon in all three modes. Metodik and
  Pokročilý used to get a text button. Its tooltip lists the open fields and the folds
  by heading, instead of up to thirty field names.
- The lesson dialog says what is in the lesson on one quiet line ("12 karet · 25 min")
  instead of five chips; the two percentages stay in „Didaktika lekce“, from Metodik up.
- In course settings, "Kdo kurz uvidí" is one quiet link that opens the versions dialog
  (the dialog's open flag moved from the topbar to `VersionStore`), instead of a sentence
  telling the teacher where to go.
- The topic picker and the vector table both stay; the vector table no longer has its
  own Upravit / Skrýt, because its fold does that.

### Symbols are icons or words, never typed glyphs

The owner: unicode symbols "should be replaced by proper icons". A typed glyph draws in
the font's weight and size, not the icon set's, and a screen reader reads it out
("multiplication sign"). So:

- Close buttons draw lucide `X` instead of `×`, and the banners' close buttons got the
  accessible name they lacked („Zavřít“).
- A place in the review list and the export dialog is a list of parts drawn by
  `ui/Crumbs.svelte`, with `ChevronRight` between them; `issuePlace` and a row's
  `detail` return the parts instead of a string joined with ` › `.
- Where an answer leads is drawn with the branch icon (`CornerDownRight`, as on the
  step's inbound chip), not `→`.
- Where an icon cannot go — a tooltip, a validation sentence, a count — the glyph became
  words: „Alt+šipka nahoru nebo dolů“, „Bloky „A“ a „B“ na sebe čekají navzájem“,
  „Sdílený: 3 lekce“, „načíst 3krát“, „(z toho 2 s vysvětlením pro žáka)“.

Kept on purpose: `±` in „Tolerance ±“, which is the mathematical sign the field is about,
and punctuation — the quotes „“, dashes, `…` and the `·` separator. Text a course author
typed (a button label „Pokračovat →“) is content and is left as written. The preview's
„Zpět“ already went this way in `3103114`; its tests now find the preview's button, since
the topbar's undo is also named „Zpět“ (#33).

## Round 11 — settings you find by reading, and skills picked as skill, level, relation

The owner, after Round 10: the card and lesson settings, "mainly in the advanced mode,
[are] really long and not easy to navigate", and the knowledge vector "isn't user
friendly … the value should be either 1 or 2, based on whether the card/lection is about
given topic or whether it is used in it". On the shape: "keep the central box, add
sections to the left of the box", using the folded sidebar's hover box where it fits,
but "you don't have to force the boxes … everywhere". On skills: "selecting top level
skill, then the level of that skill and finally the 'je o tom' and 'využívá'
differentiation". The test the design answers: a teacher who is not technical, told to
"change something in the advanced settings", has to find it; an experienced author must
not be slowed down, but "they are never the main priority".

### The sections are listed by name down the dialog's left, one shown at a time

`SettingsNav` renders a dialog's sections (`SECTIONS` in `fields.ts`, Round 10) either
as one page with folds or as a list on the left with one section on the right, under its
name. The list's items copy the folded sidebar's tiles (tint and ring when selected) with
the name written beside the icon. It is a vertical `tablist`; the arrow keys, Home and
End move through it. A section with a visible problem has a dot; the dialog opens on the
section a jump or a problem points into (`sectionTargeted`), and never switches on its own
afterwards. At a narrow width the list becomes a row of names above the section.

**Which dialogs list is decided by the mode, not the section count** (`listsSections`):
never in Učitel, whose dialogs are one or two short sections, and always from Metodik up.
A count would let the Zpětná vazba switch, which adds „Nápověda pro celou kartu“,
rearrange the dialog. The first section is named „Základní“ now that it has a place in
the list.

*Rejected:* a strip of icons that names a section only in a hover box, like the folded
sidebar. It is compact, but it hides the one thing a newcomer needs, and the dialog has
the room. *Rejected:* a box anchored to the card's gear instead of the dialog: on a long
card it opens far from where the eye is, and seven sections do not fit a hover panel.
*Rejected:* keeping the folds in Pokročilý — it was the long scroll the owner described.

### Pokročilý can search its settings

„Hledat nastavení“ above the list narrows it to the sections whose name, keywords
(`SectionSpec.keywords`, for the hand-written controls) or a visible field's label or hint
contain every word typed, ignoring case and diacritics (`matchSections`). The fields it
found are marked in `FieldGroup`. It answers the teacher told what to change: they type its
name. Only Pokročilý has it, because only there is the list long. The FSRS section's
keywords include „jak často“ and „interval“, the words someone would use for fields
labelled „odstup“.

### Skills: one list, added in three steps in a box

The GPF taxonomy is area → skill → level: domain, construct, subconstruct, and a vector
has one entry per subconstruct. `skillTree` (`domain/skill-config.ts`) builds that tree
from the course's skill configuration; without construct names it groups by the code
before the dot, and without codes each dimension is its own skill. `TopicPicker` is the
only skill control: a row per chosen skill („Zlomky · Úroveň 2“ and the level's
description) with a two-way switch, *Je o tom* (2) or *Využívá* (1). „Přidat dovednost“
opens a box styled like the folded sidebar's hover panel, the one place in these dialogs
where a box fits: a short, one-off choice. Skill under its area, then level (skipped for
a skill with one), then Je o tom or Využívá, which adds the row and closes the box.

The 35-row table („Dovednosti a obtížnost“, three buttons per dimension) is gone, and with
it the third value, „—“: a skill the card does not relate to is simply not in the list.
Difficulty is a small number on the row in Pokročilý only; Metodik's new skills get the
baseline. The dimension code (N2.2) shows faintly, in Pokročilý only. The section reads
in two groups, Dovednosti and Zařazení karty, and the grade field `gpf.level` is labelled
„Úroveň zvládnutí“ so it is not read as one of the skills' levels.

### Opakování leads with how often the card comes back

An outside reviewer, given the screenshots and "change how often the card comes back",
found the gaps (Nejkratší / Nejdelší odstup) under four fields of the memory model and
gave up. The section now opens with „Kdy se karta vrací“, the two gaps first, and the
model's starting values follow under „Výchozí odhad paměti“.

### Every item can be added, seen, changed, removed and moved

The owner, looking at a card with one skill: "is there a way to delete the dovednost?",
and glyphs above the selected card in the sidebar; then: "the user must be able to add,
edit and remove items (basically just making sure that everything follows the CRUD)". A
subagent audited every settings and editor-column flow; what it found and what changed:

- **Broken:** „Duplikovat krok“ threw on every step. `structuredClone` cannot copy the
  `$state` proxy the UI hands a command, so commands copy through `deepCopy` (a JSON round
  trip, `domain/clone.ts`), tested on a Proxy document.
- **Removing is visible.** A skill's, an RVP output's and a prerequisite's delete is a
  faint icon that turns red on hover, never invisible. An answer's delete and its
  „Podrobnosti odpovědi“ sit at 0.45 opacity at rest instead of 0. Removing a skill, a step
  or an answer says so with „Vrátit zpět“, as removing a card always did
  (`withUndoNotice`). Lesson Smazat needs a second click, like a card's.
- **Moving needs no drag.** „Posunout nahoru / dolů“ in the card's ⋯ menu, in a step's new
  ⋯ menu, and as buttons in Nastavení lekce (`moveStep`, `moveLesson`); the step's handle
  answers the arrow keys.
- **Editing cannot write nonsense.** Ročník, Úroveň zvládnutí, Bloomova úroveň and Odhad
  obtížnosti are named options (`numeric` selects, still numbers in the document). An
  emptied number is unset (`parseNumberInput`), and an emptied skill difficulty returns to
  the baseline. An RVP code is edited in place, and adding one the card has is refused. A
  prerequisite starts from a card picker, so there is no empty rule; its threshold is a
  percentage. A prerequisite's threshold is required by the format, so emptying it keeps
  the old one and says so.
- **What a teacher reads.** Card names show formulas as text (`plainMath`: `\frac{5}{7}` →
  5/7), in display only. Empty FSRS fields say their default (`FieldSpec.default`).
  „Upraveno“ is a Czech date and read-only, since nothing in the editor writes it. The
  sidebar's action band covers the whole row, so no glyph shows above it.
- **Smaller:** a new lesson opens its settings with the name selected; „Více otázek v
  jedné kartě“ says how many cards it will merge or split; an imported course no longer
  reads „upraveno“ (version 1 is recorded after the import's question split, so it holds
  the form the editor works with rather than the file's bytes).

A second audit of the merged result found a regression and four gaps, fixed before
hand-back: adding an RVP output with a typed weight did nothing (a `type="number"` input
binds a number, which `parseNumberInput` now takes); „Podíl bodů“ read „0,5“ as NaN; a
step's own actions were still invisible at rest; removing an RVP output or a prerequisite
offered no undo; and a selected card's name was cut mid-letter under the action band
instead of ending in an ellipsis. Its other findings are OPEN-PROBLEMS #43.

**A notice raised in a dialog is drawn in the dialog.** A modal makes the rest of the page
inert, so the „Vrátit zpět“ of a skill removed in Nastavení karty showed behind the
backdrop and could not be clicked. `Modal` now counts itself open (`notices.modals`) and
draws the notice inside; the page's slot stays empty meanwhile. *Changed in Round 45:* only
a notice raised in that dialog.

*Rejected:* hover-only removal inside the dialogs, which the brief's "actions on hover"
suggested: a row of settings is not running content, and a delete the owner could not
find is not quiet, it is missing. *Not changed:* the amber „nenastaveno“ / „výchozí sada“
chips; ids in Pokročilý's „Údaje o …“ and step headers, which that mode exists to show.

### Changed without being asked

- Nastavení kurzu uses the same list, so the three dialogs work alike.
- The lesson dialog is the wide size while it lists its sections.
- Opakování's two groups are reordered and renamed (above).

**Found by the outside review, not changed here:** the amber „nenastaveno“ and „výchozí
sada“ chips on first open; the RVP block's codes and its „Aplikace je zatím nečte“ line;
four bare numbers (Ročník, Úroveň zvládnutí, Bloomova úroveň, Odhad obtížnosti) without
a unit; FSRS fields showing „nevyplněno“ where the default would say more; level
descriptions that do not use the teacher's words („porovnává“ is under „provádí operace
se zlomky“ or not at all — the taxonomy's text, not ours).

**Proposed, not built:** „Obnovit výchozí“ per section; a summary of a section's values
under its name; remembering the last open section; skills derived for a lesson from its
cards, read-only in the lesson dialog (the format has no lesson vector).

## Round 12 — settings a teacher can read, and change in place

The owner, testing Round 11: skills could only be added and removed, „Využívá“ wrapped its
neighbour, an open dropdown covered the help text, and Předpoklady was „exactly what I
wanted to avoid: super long dropdown menu“. Every setting stays (the public app is months
behind the one in development, so what it reads today decides nothing). Opakování's
explanations wait for the newer app: `OPEN-PROBLEMS.md` #44.

### Help text on screen, short choices as segments

- **A field's hint is always on screen, under its name in the label column**, small and
  faint, never gated on focus. A tooltip was read by nobody and a line under the control
  moved things (and an open select hid it). `Toggle` draws its hint the same way, and
  `Segmented` has `explain`, which prints the selected option's `title` under the row
  (moved out of VersionsDialog; also used for Typ kurzu). Both stay tied to the control
  with `aria-describedby`.
- **Short choices are `display: 'segmented'` on the spec**, set by hand, not inferred from
  the option count: Úroveň zvládnutí, Odhad obtížnosti, Umístění obrázku / videa.
  The segments drop the "3 – " prefix, so a scale fits one row. Ročník and Bloomova
  úroveň stay selects. Clicking the chosen segment again clears the
  field, so "nenastaveno" stays reachable without a button. Numeric specs still write numbers.
- **`Segmented` never wraps a label** and each button is as wide as the wider of its normal
  and bold text; a `wrap` group with several rows has a rounded-rectangle, not pill, shape.
- **Textareas grow with wrapped text** (`field-sizing: content`, measured fallback), three
  rows minimum, fourteen maximum. Umístění obrázku / videa appears only on a step that has
  an image / video.

### One way to pick from a list

**The picker (`ChoicePicker`).** „Přidat předpoklad“ was a select of every card and every
skill in the course, and „Kam dál“ and the repair dialog were selects of every card. One
shared box now does all of it, in the style of „Přidat dovednost“ and the rail's peek:
a native popover placed once with `placeMenu`, closed by Escape or a click outside,
two-line items under headings, a marked current choice, a disabled item that says why
(it is listed, not hidden), a search field only when a step has more than eight items
(every word must match, diacritics and case ignored), and a drill-down step with a „Zpět“
link for area → skill → level. Arrows move, Enter picks, typing goes to the search. The
data is plain `PickerStep`s and the rules (filtering, path walking) are in
`ui/choice-picker.ts`, tested without a browser. The component is only the box; the
owner has the trigger and calls `show(anchor, path)`, where the path opens it on the step
of a choice made earlier.

**Cards that tell themselves apart (`domain/card-names.ts`).** Two cards can be called
the same („Kolik je?“, or several empty „Karta 1“). A card whose name another shares
carries its place — „Lekce 2, karta 3“, or „mimo lekce“ — as a second line in the
picker and after the name in a summary. Nothing is written to the document. `GoToPicker`,
its row summary and the repair dialog use it; the repair dialog's step list stays a
select (it has a handful of items).

**Předpoklady.** Each rule is one sentence — „Nejdřív karta „Kolik je?“ (Lekce 2) · aspoň
50 %“ — with no selects; the sentence is the button that reopens the picker on the current
choice, so a rule's card or skill changes in place and the percentage stays. Switching
from a card to a skill is choosing the other branch. A card that already waits for this one
(`cardsWaitingFor`, which shares its edges with the Kontrola kurzu cycle check) cannot be
picked: „čeká na tuhle kartu, nemůže být před ní“. A card used by another rule of this card says „už je v
předpokladech“. Skill codes show only in Pokročilý, faint. The note that the app does not
enforce prerequisites is kept.

**Proposed, not built:** the search across steps (one query over area, skill and level at
once); showing the lesson's name on rule lines when a card sits in several lessons.

### Editing in place, and the gaps in create / read / update / delete

*Skills, answers, Pojmy, RVP outputs, Didaktika lekce.*

- **A skill row is the way to change it.** The row's name is a button that opens the
  same box as "Přidat dovednost" on the level step, the current level marked; "Jiná
  dovednost" goes back to the skill list. The change replaces the row's subconstruct
  and keeps its relation and difficulty, so there is no relation step; levels held by
  other rows are disabled with the reason. It is still one `setTopics()` call, so it is
  one undo. The two relations are explained by one visible line under the list, not a
  hover title per row.
- **Answers can be reordered.** "Posunout nahoru / dolů" in an answer's details call the
  existing `reorderOptions`, disabled at the ends, absent on true/false (its pair is
  fixed). The details line therefore exists for every choice question with more than
  one answer. Známka is a `Segmented` with an explicit "Bez známky", so "no mark" stays
  one click away.
- **Pojmy are chips** (`ConceptsEditor`): Enter or "Přidat", a pasted list splits on
  commas, semicolons and line breaks, a duplicate (case-insensitive) is refused in words,
  removal offers undo. It sits beside the RVP outputs and is not gated by `fields.ts`,
  because the `learning.concepts` entry there is `custom` and `fieldsFor` never lists
  custom fields.
- **RVP outputs: a list, plus an add action.** The empty code + weight row opens from
  "+ Přidat výstup" with Přidat / Zrušit and closes after a save, so it no longer looks
  like a saved row. Existing rows are unchanged.
- **Didaktika lekce** says in one line that the shares are computed from the lesson's
  cards and changed in each card, and hides the feedback share when Zpětná vazba is off
  (it is meaningless then).

## Round 13 — what the teacher test found

### Answers: the summary line is the way in, a cut-off step is said once, "Kam dál" loses no letters

(#45 items 3, 4 and 8.)

- **The line under an answer is a button.** "↳ Krok 3 · známka 4" looked like a link
  and was inert. It is now a button in the same quiet type, with a tint and an
  underline under the pointer and on focus. One click opens the answer's detail line
  with the first field focused, which for a branching question is "Kam dál". It does
  not open the picker itself: the line also says the mark, and a click on "známka 4"
  that threw a list of steps over the page would be wrong. One more click is the price
  for a click that always lands where the text was.
- **The chevron stays.** It is the only way in for an answer that has nothing set (no
  line to click), and the way to fold the line again. Both controls open the same
  line; they are not two ways to do two things.
- **"Kam dál" opens below its button.** If the list is taller than the room beneath,
  the box shrinks and scrolls while there are at least 180px; only below that does it
  open above. Before, it flipped as soon as the full height did not fit and covered
  the answers over the trigger.
- **A step that loses its last path is said once.** After a change of "Kam dál" or a
  removed answer, `madeUnreachable` (`ui/issue-visibility.ts`) runs `validate()` on
  the document before and after and keeps the "nothing leads here" warnings
  (`W_UNREACHABLE_STEP`, `W_ORPHAN_BLOCK`) that are new. The line sits under the answer
  that was changed ("Krok 3 teď nikam nevede — žák ho neuvidí · Vrátit zpět"), lasts
  while that change is the last edit, and "Vrátit zpět" is the store's undo. The two
  codes stay `review` in the timing table: this is a fourth case, a consequence of the
  edit just made, not a state of the card. Kontrola kurzu still lists them all.
  Rejected: a second reachability walk in the component (two rules would drift);
  making `W_UNREACHABLE_STEP` `immediate` (it would warn on every half-built card, and
  stay after the author had moved on).
- **"Kam dál" search keeps the first letters.** `ChoicePicker.show` no longer awaits a
  tick: it renders with `flushSync`, opens, places and focuses in the click itself.
  Typing without waiting after the click lands in the search field (e2e). Rejected:
  buffering keystrokes at the trigger; with nothing asynchronous there is nothing to
  buffer.

### Settings hidden by the mode, and the notice in a dialog (#45 points 1, 6, 10)

**One quiet line, derived.** A settings dialog ends with one faint line while a higher
mode has more in it: "Dovednosti, pojmy a zařazení do cvičení najdeš v režimu Metodik ·
Přepnout". It is `modeGain` in `ui/fields.ts`, a pure function over the same
`FIELDS`/`SECTIONS` tables the dialogs render (unit-tested), so it cannot say something
false. It names the *next* mode that adds anything, never the top one; it names sections
by their own `gain` wording (else their heading) and, while that is fewer than three
things, fields that join a section already shown; more than four become "… a další".
Absent in Pokročilý. "Přepnout" sets `store.mode` and opens on the first section the
mode adds (`SettingsSearch.show`, read by `SettingsNav`). Placement: under the section
list and the pane in list modes, at the end of the page in Učitel. The step's "Další
nastavení kroku" has no line: the step editor is not a dialog with a foot.

**Search in every mode.** `matchHigherModes` finds what only a higher mode has, one result
per section with the lowest mode that shows it: "Nejdelší odstup · je v režimu Pokročilý ·
Přepnout". Switching keeps the query, so the field lands marked by the existing
`FieldGroup` mark. In Učitel the dialog has no list and a handful of fields; a search
field standing open would be the loudest thing on it. It is one faint word, "Hledat
nastavení", at the top of the page that opens into the field when clicked (focus moves
in at once). It collapses again on blur while empty.

**The notice in the footer.** `Modal` hands its footer snippet the notice's slot and the
footer renders it left of its buttons (`{@render notice()}`): empty space that is always
there, with the toast made no taller than the buttons so the footer does not jump. It is
the same `Toast inModal` as before (`notices.modals`), so a notice raised in a dialog is
still clickable. A dialog without a footer keeps the old floating position. The course
dialog gets the footer with "Hotovo" (point 10). *Changed in Round 45:* `Modal` draws the
slot itself; a footer no longer has to.

Rejected: greyed or locked sections for the hidden modes (a list of things you cannot
use, in the dialog of the teacher who has no use for them yet); a banner at the top of the
dialog (loudest place, and the line is only wanted by someone who looks for a setting);
naming Pokročilý from Učitel (two steps away, and Metodik is the step that is asked for);
a search field always open in Učitel (visual load for a dialog of three fields).

### Cards: split parts, new skills, concept spelling, chips (#45 points 2, 5, 7, 9)

- **Split cards in Pokročilý (2).** The parts of one card are joined in the tree by a thin
  vertical line in the margin left of the rows (first part from its middle down, last part
  from the top to its middle), only for neighbours in the same lesson. The first time the
  tree shows split cards in Pokročilý, a small note above the lessons says why there are
  more cards than before, with "Rozumím"; once closed it is remembered in this browser
  (`localStorage`, guarded). Rejected: the toast mechanism (`notices`), because it goes by
  itself after six seconds and this has to be read; a banner in the editor column, because
  the teacher is looking at the tree when the counts change. The folded rail does not show
  parts, so it has no line.
- **A skill just added or changed (5).** Taxonomy order is kept; the row is scrolled into
  view (`nearest`, smooth unless reduced motion) and its background and border fade out over
  1.2 s. With reduced motion the scroll is instant; the fade is a colour change, not
  movement, so it stays. Nothing remains afterwards.
- **Concept spelling (7).** Terms other cards use (case-insensitive substring of what is
  typed, minus the ones this card has) are listed under the field, reachable with arrows,
  Enter and a click; picking one adds it in the course's spelling. A term typed out in full
  with another case is also written the way the course has it. Rejected: a native `datalist`,
  which cannot be picked into "added" (it only fills the field) and looks different per
  browser. The field is now a `combobox` for assistive technology.
- **Skill chips (9).** "výchozí sada" is a neutral grey chip with a short line beside it
  ("Kurz nemá vlastní seznam dovedností, karta vybírá z obecného."): it means the course
  came without its own skill configuration, so the general taxonomy is used. It was never
  a problem on the card. "nenastaveno" (amber) shows only while the card has no skills; the
  chips live only in `TopicPicker.svelte`.

## Round 14 — the AI assistant stays on its branch

The branch `claude/ai-surface` (merging `claude/screen-model`, `claude/ai-provider` and
`claude/ai-simulator`) built a "screen model" (one `store.screen` that both the UI and an
AI assistant read, replacing per-component derivations) and, on top of it, an in-app AI
chat: a provider adapter (OpenRouter/DeepSeek), tools in MCP shape gated by mode, size and
teacher confirmation, a pupil simulator for parity evals, and a drawer UI. All checks
green on the branch.

**Deferred, unmerged, for now.** Reviewed and not wanted yet — ship the editor without an
AI assistant while that is decided properly. Left as an open PR rather than closed outright
or deleted, so the work is there to re-review and land later, including the real bugs the
screen-model refactor found along the way (NaN stored by number fields, several
card-naming rules disagreeing, reachability not following the player). `main` ships
without any of it: the component-level rule AGENTS.md already had (one function per app
rule in `src/lib/domain/`) stands; there is no screen model and no AI surface here.
Rejected: merging just the screen-model half — its own tests assume the AI reads the same
data it derives, so separating the two is a review task of its own, not a quick cut.

## Formatting — one formatter, and the two places it is not allowed

The repo had a house style and no formatter: `useTabs` nearly everywhere (129 files to
10) and `singleQuote` nearly everywhere (102 files to 3). The outliers were real — ten
files indented with spaces, three of them also importing with double quotes, so
`src/lib/ui/Button.svelte` and `src/lib/editor/Topbar.svelte` read differently from the
`src/lib/ui/*.svelte` files beside them.

The fix was to describe the tree, not relocate it. A formatter run on its defaults
(spaces, double quotes, width 80) would have rewritten the majority of the repo to match
the *minority*; `.prettierrc.json` is written instead with `useTabs`, `singleQuote`,
`printWidth: 100` and `trailingComma: "none"`, so the ten outliers move and little else
does. Measured over the 106 tracked `.ts`/`.mjs` files, `npx prettier --list-different`
counts 93 files at width 80, 71 at 100 and 67 at 120 — the churn falls with the width,
and never reaches zero at any width, which is the evidence that the tree was never
Prettier-formatted and that treating this as "fixing the outliers" rather than
"adopting a formatter" was the only honest reading.

`prettier-plugin-svelte` is a dependency, not an extra: there are 35 `.svelte` files and
without it Prettier infers no parser for any of them.

**Two exclusions, each for a reason that is not aesthetic.**

- **Prose.** `docs/`, `*.md`. Prettier rewrites Markdown emphasis (`*x*` becomes `_x_`)
  and reflows paragraphs. These files' headings are citation keys — cited by number from
  the spec, from source comments and from earlier rounds of this file — and the wrapping
  and emphasis are hand-chosen. `OPEN-PROBLEMS.md` alone picks up 36 lines of emphasis
  churn and no improvement.
- **Course JSON.** `*.json`, and the fixture corpus specifically. Key order on output is
  canonical and deterministic *on purpose* (M1, and the round-trip test asserts it),
  so that a publish diff shows what a teacher changed rather than what the serialiser
  reordered. A formatter that rewrites that order is in direct conflict with a tested
  invariant.

**`npm run format` and `format:check` exist; neither is in CI.** A formatting failure
should never be what turns a build red — the checks that gate a push are the type check,
the unit tests and the e2e `editor` project. The rule for a person is in `AGENTS.md`:
format the files you touched, and if the whole tree is reformatted that is its own
commit with nothing else in it.

## Round 15 — text is written as formatted text, not Markdown

The owner: *"The editor needs easy to use WYSIWYG editor the current markdown isn't
suitable for most users, make sure it works well and supports things like using system
copy/paste. … ease of use and minimal visual load."* In answers to questions: a slim
toolbar that **must support images**; every Markdown field; raw Markdown only through the
⋯ menu; images by web address only, no upload (superseded in Round 28).

### What a teacher sees

Step text, question, solution, hint, help, answer text and answer feedback are edited
as formatted text (`src/lib/ui/RichField.svelte`). The field looks like every other field
at rest. While it has focus, one row of icons sits inside its bottom edge — Tučně,
Kurzíva, Nadpis, Seznam, Citace, Vzorec, Obrázek, ⋯ (Tabulka, Upravit jako text) — and
the formula and image editors open in that same row (round 25 merged the two list buttons
and moved Citace out of ⋯). An answer, one line,
gets Tučně, Kurzíva, Vzorec and ⋯. Markdown typed by hand still works (`## `, `- `,
`1. `, `> `, `**…**`, `$x^2$`).

**The row is inside the bottom edge, not above the field and not floating.** Above, it
covered the label or the step's header; floating over a selection (Notion, Medium) is
the least visual load but research and support threads agree that non-technical users
then believe formatting is missing. At the bottom, the text the teacher clicked never
moves when the row appears; only what is below shifts. Rejected: an always-visible
toolbar (DESIGN principle 1), a bubble menu as well as the row (two mechanisms for one
thing, principle 9), a slash menu (same).

### The document still holds Markdown, read the app's way

`src/lib/domain/markdown/` converts Markdown to the editor's document and back, headless
and tested, with the app's rules one function each (`app-dialect.ts`, citing
`markdown_latex_widget.dart` and `step_content_renderer.dart`): every newline a line break
(written back as a bare newline); `$…$`/`$$…$$` with the app's own regexes; a lone `$$…$$`
line its own paragraph; and — the surprising one — a sniffed field without a Markdown
character is plain text, written exactly as typed with no backslash escapes, because the
app would print the backslash. Bullets are written as `*` and the toolbar's heading as
`##` so the app's sniff still sees them (OPEN-PROBLEMS #47 for what it cannot help).

Rejected: `@tiptap/markdown` (marked-based like ours, but its hard breaks, escaping and
math are not the app's, and it needs the editor loaded to convert); Milkdown (best
Markdown fidelity, no Svelte binding, and the same dialect problem); CKEditor 5 (licence);
storing HTML or the editor's JSON (the app reads Markdown, and AGENTS rule 6).

**Nothing is rewritten by being opened.** A field is serialised only after the teacher
edits it. `canEditVisually` sends any text the editor cannot hold exactly — HTML, a
`<video>`, an entity, an h4, a task list, an aligned table — to the source view, where it
stays as written; on the corpus, 417 of 428 texts open visually and the 11 that do not
are the legacy HTML ones (`corpus.test.ts`). After a first edit, what normalises is
cosmetic: `-` bullets become `*`, a table's `|---|` becomes `| --- |`.

### Copy and paste

The schema is the whitelist. Before it, `rich/paste.ts` undoes how other programs encode
formatting the app has: Google Docs' `<b style="font-weight:normal" id="docs-internal-guid">`
wrapper and its `font-weight:700` spans, Word's `MsoListParagraph` lists and `mso-*`,
`<o:p>`, comments. Fonts, colours and sizes go. Plain text that reads as Markdown is
parsed as Markdown; Ctrl+Shift+V pastes words and line breaks. Copying out puts HTML on
the clipboard for Word and Markdown on the plain-text one, so a formula survives a trip
through a chat. A pasted image file is refused with one line saying how to copy the
image's address (superseded in Round 28: it is uploaded and placed).

### Keys and undo

The store keeps undo, as with CodeMirror before (Round 9): Ctrl+Z in the text undoes the
course, a run of typing is one entry, Escape takes the run back, and an undo ends the run.
Tiptap's own bindings are trimmed where they collide: Ctrl+Shift+B is the page's preview
toggle (Tiptap binds it to bold *and* to the quote), Ctrl+Alt+digit and Ctrl+Alt+C are
AltGr characters on a Czech keyboard, not a heading or a code block.

Headings inside a text are drawn two levels down (`h3`–`h5`, with `data-level` 1–3), so
the card's `<h1>` stays the page's only one; tests that ask for "the heading" kept
working, and so does a screen reader's outline.

### Images in Náhled

The app's Markdown renderer loads `![…](https://…)` straight from its host, which on the
web works only for hosts that send CORS headers. `player-shim.js` now sends a cross-origin
`https://` request for an image file through `/preview-image` too, like a step image.

### Review findings, and the checks that now catch their kind

A code review of the round's work found six defects; each now has a check that failed on the code
before its fix:

| Finding | Fix | Caught by |
|---|---|---|
| Pasting `A **B**` into an answer added spaces | `toOneLine` in the domain separates blocks only | `properties.test.ts` (fast-check) |
| Adjacent links with different titles merged | a link's identity includes its title | `properties.test.ts` |
| Switching to Markdown mid-run split typing into one undo entry per key | `EditRun`, shared by both views, asks the store for its session | `edit-contract.spec.ts`, `edit-run.test.ts` |
| Escape did nothing in the Markdown view | `EditRun.revert` in either view | `edit-contract.spec.ts` |
| The Markdown view was an unnamed textbox | the CodeMirror action takes `label`, `describedby` | `accessibility.spec.ts` (axe, WCAG A) |
| A formula could not be opened without a mouse | arrows select it, Enter/Space open it; announced as an image | keyboard test in `rich-text.spec.ts` |

The property tests found seven more on their first runs, all fixed in the same commit:
two lists in a row merging, emphasis hidden between `<` and `>`, `!` before a link making
an image, emphasis that could not close after a link, a heading's trailing `#`, and
escaping that removed the app's own Markdown trigger (`__`). One is a limit of Markdown
and is written into the generator: two different emphases ending on one letter with a
letter straight after.

Rejected: gating colour contrast now (it fails on the existing top bar, #52);
generating arbitrary Unicode (the generator builds what a teacher can make, plus every
Markdown syntax character, so a failure is a real one).

### Changed without being asked

- Placeholders in these fields are faint italic, distinct from written text (a known gap
  in DESIGN.md).
- An answer gets the same row as other fields, with fewer buttons, rather than no row.
- OPEN-PROBLEMS #39 closed: the brief is merged and `docs/DESIGN.md` is on `main`.

### Proposed, not built

- A link button (links are not tappable in the app, #49).
- Image upload (#48; built in Round 28).
- Giving focus back when the player takes it at boot (#46).
- Table row and column controls beyond the ⋯ menu's.

## Round 16 — every way to run the editor starts, in CI

The owner, after `npm run dev -- --host` answered the page with an error: *"add simple
check for every recommended way to run the server (docker, npm) for CI, so that every
way to run it is at least able to start the server and load the page."*

The error was a checkout whose `node_modules` predated a dependency change: Vite started, said
"Failed to run dependency scan" among its other lines, and every page was a 500
(`Cannot find module 'marked'`). `--host` had nothing to do with it.

- **`run-dev` and `run-docker` in CI**, each starting the editor as README says.
  `run-dev` loads the page in Chromium through `scripts/smoke.mjs`: a 200, hydration, no
  uncaught error. `run-docker` is a smoke test only, with `curl`: the page answers, and
  `/player/` serves the Flutter build with its shim and `canvaskit.wasm` as wasm, which is
  the guard #40 asked for. It first loaded the page in Chromium too; the owner: *"make the
  Docker CI test, just smoke test that it starts, it doesn't have to be full test run, it
  is adding lot of time"*. The browser and its install were half a minute of a job whose
  bulk is the image build itself (about 2 min with the Flutter stage cached, 7–8 without).
- **Four more texts the visual editor could not write back**, found by the round-15
  property tests: one turned this branch's CI red by chance, and a run of 20 000 cases
  instead of 400 found the rest. `\__` (a typed backslash before a blank), a typed `![`,
  an answer that is only `____`, and a line `:-` / `-:` / `-|` under text, which GFM reads
  as a table. Each has a test that failed before its fix; two runs of 20 000 cases are
  clean. A seed was not pinned: a property test that fails at random is reporting a
  real text a teacher can type.
- **`scripts/check-install.mjs` before `dev` and `build`**, because CI cannot see the
  failure that started this: a runner always installs from scratch. Only direct
  dependencies, by version — what a pull changes.
- Rejected for `run-dev`: a `curl` for a 200 alone. A page that renders on the server and
  then throws in the browser passes it. The image's client code is the same build that
  `e2e-editor` drives, so there a `curl` is enough. Rejected too: `vite preview` and `node build/index.js` as jobs of
  their own. README offers neither; `e2e-editor` runs the first, and the image runs the
  second.

## Round 17 — an answer is reordered by dragging its handle

The owner, on the answer table: *"Currently, when the teacher click the Expand button, it
shows them 2 buttons for moving the answer up or down. Make it so those answers can be
rearranged by dragging (similar to other components)."*

- **Reordering moved out of the detail line and onto each answer's own handle.** A faint
  grip at the row's edge carries the answer with pointer events (capture on the handle,
  the row whose midpoint the pointer passed, a line for the gap), and answers the arrow
  keys, like a step's grip; the two „Posunout nahoru / dolů“ buttons and the „Pořadí“
  field are gone. The detail line no longer keeps itself alive for reordering: it exists
  only for „Kam dál“, „Známka“ and „Podíl bodů“.
- **Why not `svelte-dnd-action`, which every other list uses.** An answer list is a drag
  zone nested inside a step, and a step is an item of the card's step zone. The library
  keeps one drag per page in module state, and a `dragHandleZone` subscribes to it: the
  inner zone reset that state on the step's handle press, so the step drag never started
  (`step-list.spec.ts` 54 and 228 failed). A plain `dndzone` does not subscribe and leaves
  the step drag alone, but it starts from any press in the row, and the right-answer
  marker is a `<span>` inside a `<button>`, so a press on the tick would drag the row.
  Pointer events on the handle touch nothing shared. *Rejected:* the whole row draggable,
  like a tree card: an answer row is mostly fields and buttons, and each press would have
  to be guarded by hand.
- **The build was red before this change, and that is its own concern.** `StepEditor`'s
  `header:not(+ .body)` (`239ac8a`) is not valid CSS — `:not()` takes a selector, not a
  relative one — and the CSS minifier refuses it, so `vite build` and the whole `editor`
  e2e project could not run. The body renders exactly when the step is not collapsed, so
  the rule is `.collapsed header`. Fixed here rather than under it, since nothing else
  could be checked until it was.
- **A drop where it started is not an edit, for answers too.** `reorderOptions` returned a
  new document even when nothing moved, unlike `reorderSteps` and `reorderBindings`; a
  drag always finalizes through it, so the no-op was about to leave an undo entry and a
  dirty flag behind. It now returns the same document when the order is unchanged, with a
  test that failed before the fix.
- **A step-drag test read one frame of a 200ms fold.** `step-list.spec.ts` "a folded step
  stays folded while it is carried" compared every step's height the instant the pointer
  moved. The fold animates (`transition: height 200ms`), and the answer table's extra DOM
  made the fold's first paint land a frame later, so the test caught an in-between height
  (955px instead of ≤134px). It now polls until the fold settles — the condition it means
  to assert (rule 7) — and passes again.
- Rejected: keeping the buttons beside the handle. The brief has actions appear where they
  are used, not a permanent row of buttons; a step does the same job with one grip, and
  its arrow keys are the keyboard's way to it.


## Round 18 — the round 17 commits reviewed: numbers, the step drag, and CI green again

CI's `e2e-editor` job was red on `main` from `e2230ca` to `3793332` (11 tests). A review
of the six commits found two defects a teacher hits and three deliberate UI changes
whose tests had not followed.

- **A numeric answer is shown as the document holds it, and written as it is typed.**
  `3793332` kept the field's text in `$state` seeded once from the step and wrote it on
  blur, formatted with `toLocaleString('cs-CZ')`. That rounded to three decimals, and
  leaving the field again wrote the rounded number back (−3.14159 became −3.142 with no
  edit); an undo left the old text in the field, and the next blur wrote it back; and a
  parser of its own read „pět“ as 0. Now the field keeps the teacher's text only while
  they type ("3," is half a number, not a wrong one), every text that reads as a number
  is written at once through the shared `parseNumberInput`, and out of the field it
  shows `formatNumberInput` of the document: a decimal comma and every digit, which
  `parseNumberInput` reads back to the same number (tested). Text that is no number
  leaves the answer unset, which the checks then report, like every other number field.
  `e2e/numeric-answer.spec.ts` covers the four cases; nothing covered numeric questions
  before. *Rejected:* keeping the write-on-blur — the preview and the checks would lag
  behind the field, and undo would still need the resync.
- **The fold a drag starts with is not animated.** `239ac8a` animates a step's height
  (200ms). `CardEditor`'s `grab` measures how far folding moved the handle right after
  the fold, and `svelte-dnd-action` builds the carried step and its gap from the list at
  the first move; mid-animation both were wrong, so the step hung off the pointer and
  dropped elsewhere, and a drop where it started reordered (`step-list.spec.ts` 85, 231,
  257). While `stepView.dragging` is on, a step has no height transition and its body no
  fade-out; folding with the chevron, and opening again after the drop, still animate.
  *Rejected:* compensating the scroll on every frame of the animation — the library still
  clones a half-folded step, so the gap and the drop would follow a step of the wrong
  height.
- **A lesson moves in the list, not in its settings.** `d9d215e` took „Posunout nahoru /
  dolů“ out of „Nastavení lekce“ and left the code behind; it is removed. A lesson moves
  by dragging it in the list, or from the keyboard with the list's own keyboard drag
  (Space, an arrow, Space), which `crud-column.spec.ts` now tests. `moveLesson` stays in
  the domain with its tests.
- **The settings search in Učitel is one faint word again** (Round 13, "Search in every
  mode"). `d9d215e` had put the open field there; the owner chose the word (2026-12-28).
- **An answer row has five columns** when its answers can be reordered: the drag handle
  is the first (Round 17). `feedback-layout.spec.ts` counted four.


## Round 19 — a smaller first load, in the Docker image

The owner: *"Look at the load size optimization work and add it to the repo when running
in deployment environment (docker)."* That work was a measurement from 2026-10-01 that
was never committed. Redone against the current code and measured again:

- **The source field loads only CodeMirror's Markdown parts** (`ui/codemirror.ts`).
  `markdown()` parses HTML inside Markdown with `lang-html`, which brings the HTML, CSS
  and JavaScript grammars; the field uses none of them. The page's script went from
  1.46 MB to 1.28 MB (387 → 329 KB brotli). This one is in every environment, not only
  the image: it is the same editor, with less in it. An e2e test holds the two things
  the field does with Markdown (a list continues on Enter, a pasted URL over a word
  makes a link); it fails without the keymap.
- **The image builds a preview-only player** (`player/preview_main.dart`): the app's
  `PreviewPage` in a `MaterialApp` framed as `MyApp` frames it, without the router,
  sign-in, sync, or the saved theme and language. `main.dart.js` 11.08 → 9.21 MB
  (1.53 → 1.25 MB brotli). The file lives here and is copied into the app checkout at
  build time, so the app repository is untouched; a rename there fails the image build
  at the next `PLAYER_REF` bump. All 16 `player` tests pass against it. *Rejected:* the
  same for `npm run dev` — the owner asked for the deployment, and a developer's player
  build stays what the README says; AGENTS.md says when to test the image's instead.
- **The image precompresses the player** (`scripts/precompress.mjs`, then nginx's
  `brotli_static` and `gzip_static` from `nginx-mod-http-brotli`). nginx gzipped every
  request at level 1. In Chrome, the preview's first load (`main.dart.js`, the Chromium
  CanvasKit wasm, sqlite and the drift worker) goes from about 5.3 MB to 3.2 MB with the
  preview-only build. It costs about a minute of `docker build`. *Rejected:* dynamic
  brotli in nginx — the same bytes recompressed per request, at a level low enough to
  be fast.
- **Nothing under /player/ is cached without asking.** `nginx.conf` sent CanvasKit's
  wasm, fonts and images as `immutable` for a year, but no player file has a version in
  its name; after a `PLAYER_REF` bump that changes the engine, a returning browser
  would run the new `main.dart.js` on the old CanvasKit. Everything there is `no-cache`
  now: kept, revalidated, a 304 when unchanged. *Proposed, not built:* the player under
  `/player/<PLAYER_REF>/`, which could be cached for good, at the cost of teaching the
  base href and the dev plugin the version.
- **Checked only by CI.** There is no Docker on the machine this was written on, so the
  image was not built here. `run-docker` now checks that `main.dart.js` comes as brotli
  or gzip as asked, the wasm as brotli and still `application/wasm`, and both with
  `no-cache`. What is left is the app's (OPEN-PROBLEMS G).


## Round 20 — the first load pushed further, and a returning teacher asks for one page

The owner, after the previous round was merged: *"Build the three further steps: versioned player path,
dropping the MSAL scripts from the image's player, and lazy-loading CodeMirror."*
Measured as a browser loads the editor with the preview open, before → after Round 19 →
now: 5.7 MB → 3.64 MB → 3.56 MB brotli on first load, 58 → 48 same-origin requests;
on a return visit, one revalidated page instead of every player file.

- **CodeMirror is a chunk of its own** (`ui/codemirror.ts` loads `codemirror-editor.ts`
  the first time a source view mounts). The page's script 1.28 → 0.97 MB (329 → 248 KB
  brotli); the editor chunk is 85 KB brotli, for the teachers who open „Upravit jako
  text (Markdown)“ or have a field the visual editor cannot show. Until it is there the
  field shows its text in the editor's type. `RichField` focused the source view and
  marked it invalid a tick after it opened, which no longer finds it: the action now
  says when the editor is there (`onready`). `lazy-source.spec.ts` fails when CodeMirror
  is back in the page. *Rejected:* fetching it when the page is idle — it would be
  downloaded by everyone again, only later.
- **The sign-in plugin's script is dropped from the player's page**, beside the MSAL
  library from Microsoft's CDN that `dropExternalScripts` already dropped (`a96c35e`).
  `aad_oauth/assets/msalv2.js` only wraps that library, so it could sign nobody in, but
  it was a blocking script before Flutter's bootstrap. It is dropped in the shared
  `injectPlayerShim`, so in `npm run dev` too: the module exists so the two pages
  cannot drift.
- **The player is served under `/player/<hash>/`** (`scripts/version-player.mjs`),
  built in Round 19 as *Proposed, not built*. The hash is of the build's files, not
  `PLAYER_REF`: the Dockerfile's Flutter is `stable`, so one commit can build different
  bytes. Only `index.html` stays at `/player/`, revalidated, with its `<base href>`
  naming the hash; everything under a hash is `immutable`, and a file missing there is
  a 404, never the page. It also settles what Round 19's `no-cache` could not: a browser
  that kept CanvasKit under the old year-long `immutable` header would still have used
  it, and now nothing asks for those URLs. The editor still opens `/player/preview`, and
  `npm run dev` serves the build as it is. All 16 `player` tests pass on a versioned
  build (through the dev plugin, so the browser half: `<base>`, workers, wasm);
  `run-docker` checks nginx's half.
- **Left, and where:** CanvasKit (1.57 MB) and `main.dart.js` (1.25 MB) are most of the
  rest, then 15 KaTeX fonts (348 KB) the app registers and Flutter loads at start even
  for a card without maths — all app-side (OPEN-PROBLEMS G). Google Fonts and Google's
  sign-in client are still fetched by the app's Dart code at run time (#17).


## Round 21 — the preview on the 2026-10-15 upstream

The app, API and admin upstreams each got one sync of production on 2026-10-15. The
preview player was the old upstream plus nine fork commits, so teachers previewed hints,
open answers and multi-question cards differently from how pupils get them. The fork was
ported, not rebased: `git merge-tree` conflicted in ten files, the step engine worst.

**What changed in the preview.** Fork branch `preview/upstream-2026-10-15`, commit
`a8a9528`, is upstream `12ca8ac` plus the preview layer.

| | App (student) | Vyzkoušet | Náhled |
|---|---|---|---|
| "?" | `display`: one per step card; question/exercise card: one, for the step the engine is on (`hintForStep`, BR-JHDNB3) | same, the app's mentor sheet without AI | same rule; unreachable text marked |
| Question card | every step from the start, all questions live; no open question → one tap grades all (BR-E4H835) | same | every step at once |
| Open answer | graded by the AI first; `correct_answer` (one answer per line) when offline (BR-N26ACB) | compared with `correct_answer`, as offline | — |
| Where the editor is | — | follows the run; in a `display` card the steps not reached yet are folded | wherever the author is |

- **Dropped from the fork**, because upstream now decides them: the hint fix, revealing
  questions one at a time (OPEN-PROBLEMS C and C2, closed), and the direct-first image
  loader. Kept: a step a `go_to` skipped is not drawn as history (`visitedSteps`), now
  for `display` cards only.
- **The AI is never asked from the preview.** The page overrides
  `aiAnswerEvaluatorProvider` with one that is always unavailable, so a teacher's draft
  never reaches the API and the engine falls back as it does offline. Rejected: letting
  the whole-app build call the API, which would grade with the production AI under no
  pupil and differ from the Docker build.
- **The `/preview` route stays in the app's router.** The image builds from
  `player/preview_main.dart`, but the whole-app build that README's local setup uses
  reaches the preview through that route.
- One e2e test changed with it: a question card in Vyzkoušet reports all four steps and
  folds none (`preview.spec.ts`, "Vyzkoušet moves the editor…").
- The fork's `main` still points at the old preview. Moving it means replacing its
  history and waits for the owner.

**The owner's decisions for the follow-ups** (2026-10-19):

- Questions are split one per card, as before. Only Pokročilý may merge a card's
  questions; an import always splits.
- AI grading settings (`ai_evaluation`, `ai_criteria_list`, `ai_guided`) are offered
  in Pokročilý only.
- The note in Učitel that a card's questions "se hodnotí jako jedna" goes.
- Courses already in the editor whose cards an older import kept whole stay as they
  are.

**Found and left for the next round** (editor side, no player change):
`app-dialect.ts` mirrors the old Markdown/HTML sniffing; `W_HINT_UNREACHABLE` counts
every question of a merged card as offering a "?", while the app offers only the first
and the last; a merged card with no open question ignores its per-question `go_to` and
nothing warns (warned since round 22); `allow_photo`, `fsrs.weight` and `fsrs.skip_condition` are marked unread
but are read; `E_OPEN_NO_CORRECT_ANSWER` and the open-answer hints describe exact
matching; `W_ONLY_ONCE_WITH_PRACTICE` warns about something the app no longer does.

## Round 22 — a card's questions together, from its ⋯ menu; Náhled joins a card as the app does

The owner: "In preview the steps aren't joined as they are in the app, splitting. Some
teachers want work with multiple questions on one card more, so there should be some
easy way to work with this … it shouldn't change the way the editor works now much and
it must be easy to use. The current setting is too hidden and isn't intuitive to use."
This reverses the 2026-10-19 decision that only Pokročilý may merge a card's questions.

**„Všechny otázky v jedné kartě“ is a checkbox in the card's ⋯ menu, in every mode.**
Offered only on a card with two questions or more (`togetherChoice`); one undoable
edit; the card stays one card in the tree either way. The switch in Nastavení karty →
Údaje o kartě, its consequence line and the Učitel note are gone. Splitting stays the
default. *Rejected:* a „zvlášť | naráz“ control under the card title once a second
question exists — easier to find, but one more element on every multi-question card;
the owner chose the menu after a walkthrough. *Rejected:* making "together" the
default (not asked).

- A card an import kept whole because it jumps between its own questions can be split
  only in Pokročilý, which shows the blocks the jumps would land on (OPEN-PROBLEMS #20).
- **The app ignores those jumps anyway** when the card has no open question
  (`_confirmAllAnswers`, BR-E4H835), which round 21 left unwarned. `W_GOTO_IN_ONE_TAP`
  now says so at export (timing `review`). It fires on the corpus's two imported cards.

## Round 23 — the editor's settings and texts checked against the app after its sync

The owner asked for every setting, option, default and line of help to be checked
against the schema and against what the app does with it, and for the recent bug fixes
to be checked for root cause. Export validity was not the question: the app accepting a
file says nothing about whether a label is true. Ground truth was the upstream app's
`origin/main`, fork code left out.

**What the app does, now said.**
- `exercise_v2` has no effect: `ExportMode.exerciseV2` is never consulted, and
  `GoToResolver` ignores `go_to` only in an `exercise` block. Kam dál shows again in such
  a course; `domain/navigation.ts` holds the rule. *Owner:* keep all three course types
  and tell the truth. *Rejected:* hiding Cvičení (celý kurz).
- A Test keeps its hint; it hides verdict and solution only without `quiz_evaluate`.
- An open answer is graded by the AI; `correct_answer` is the offline fallback, several
  lines allowed. The missing answer is a review warning, not an export-blocking error.
- „V textu“ is gone: the app never draws an `inline` image. Position fields show only on
  a text step carrying media (`domain/media.ts`). *Rejected:* rewriting `inline` to
  `below` on import (rule 6).
- A wrong answer always scores 0; `show_answers` uncolours single-choice only.
- XP is the steps' maximum everywhere (#15 closed). *Rejected:* showing a typed `xp`
  crossed out, as #15 suggested: the app never reads it.
- `fsrs.weight` (default 5) and `skip_condition` (`GPF_mastery <op> n`, checked by
  `W_SKIP_CONDITION_UNSUPPORTED`) and `allow_photo` are read. *Owner:* keep the spec's
  FSRS names and drop the defaults the app never applies. *Rejected:* writing the app's
  `stability`/`difficulty` (another scale, and a migration).
- The Markdown and HTML sniffing is ported from `content_format.dart` (#54, #47); a
  plain line starting like a list has no faithful form now (#55).
- Smaller hints: `header_image` is a square cover, `description` is not the subtitle,
  `estimated_minutes` is for courses not yet downloaded, relation 1 never moves the
  rating, an `elo_vector` value from 0 is valid.

**Built in Pokročilý** (*owner*, reversing the plan to list them as proposed): the
settings the sync added — `open_all_lessons`, `shuffle_answers`, `open_answer_score`,
`shuffle_options`, `ai_evaluation`, `ai_guided` with its attempts, `ai_criteria` and
`ai_criteria_list`. This builds the Round 21 decision to offer AI grading in Pokročilý.
`domain/question-settings.ts` says where each applies. The criteria weight's scale is
defined in no code available here, so the field calls it a weight and nothing more.

**From the commit review.** Fixes that patched one place where the rule lives elsewhere
were moved to the rule: the card-type chip titles into `ui/card-types.ts` (`da30c47`);
one write rule for every number field (`typedNumber`, `5d0e468`'s siblings). That
reverses one tested choice: unreadable text in Správný výsledek now keeps the number
instead of clearing it, as every other number field did. `b85b960` was built on the
stale sniffer; its triggers follow the port. Leftovers not reproduced: #58–#60.

**Proposed, not built.** `subtitle` and `badge` course fields (read by the app, absent
here); a script that lists the keys the app parses at `PLAYER_REF`, so `unread` flags are
checked against the app rather than against hand-kept spec markers.

**Decided by the owner, 2026-12-28.**
- **Branching on Výklad cards is Pokročilý only**, so a teacher's explanation card stays
  simple. A lower mode does not show a jump set there either. Rejected: the picker in every
  mode, as on Otázka.
- **The AI panel tells where the text goes**: one line under the box while the panel is
  empty, details unfolding in place. Rejected: a dialog to confirm.

## Round 24 — the owner's answers to the open list

The owner went through every open question and every app-side problem, explained without
jargon, and answered them. Where an answer was "use your recommendation", the
recommendation is what is recorded.

**Decided, nothing to build.**
- **No sign-in for now.** Versions stay per browser. The app's developers should give the
  editor an easy way to reuse the app's sign-in (asked of them). The mode stays the
  teacher's own choice, not a role. "Still open" 2 and 3 wait on that.
- **Publishing a Cvičení or Test, and image upload for teachers (#56, #48):** not a
  problem while most users are admins. They wait for sign-in. (Upload no longer does:
  Round 28.)
- **The Opakování fields stay** although the app reads other keys (#14): they are in the
  V2 schema and may be used later. Their hints say plainly which ones the app uses
  today (#44, #41).
- **The app is work in progress.** Its defects (#17, #19, #20, #49, #50, #57, G, #9) are
  assumed to be fixed there. The editor does not copy an app bug to match it; Náhled
  showing the app's quirk is fine (#55).
- **RVP → GPF mapping (Still open 1): dropped.** The subconstruct picker stays the way
  in; the manual „Výstupy RVP“ list stays (a schema field).
- **Codes stay in Pokročilý** (#43): step ids, ids in „Kam dál“, GPF codes. Učitel and
  Metodik never show them.
- **Folding stays per session (#11); re-export key order stays canonical (#5).**

**Built.**
- „Duplikovat lekci“ copies the cards (#4): one button, no question. Jumps and
  prerequisites between the lesson's own cards follow the copies.
- A plain line that starts like a list shows as typed in the editor; the stored form is
  unchanged (#55).
- New step ids are `s` + random digits, so a reopened course never re-mints one (Still
  open 5). Duplicate answer ids block export (Still open 6).
- A Test without evaluation does not ask for solutions or answer feedback (#25,
  `domain/course-feedback.ts`). The "?" reach follows the app for cards graded in one
  tap, judged per exported block (#54, `domain/hint-reach.ts`).
- Vyzkoušet: an XP counter beside Náhled / Vyzkoušet and a small overview when the run
  ends (Still open 9, `domain/run.ts`). Known limits: #26.
- Course subtitle and badge (Pokročilý); the validation panel closes on Escape, keeps a
  hidden warning hidden until the issues change, and says „zveřejnit“ (#32).
- Plain bugs: #22 (already fixed, now guarded), #28, #30, #31, #37, #46, #52, #53, #58,
  #59, #60, issues #8, #13, #14, #18.

**One word per thing (#33).** „Karta“ everywhere a teacher reads; Pokročilý's help for
card groups still says „bloky“, because it means exported blocks. „Vrátit“ is undo;
„Zpět“ only goes back. The practice flag is „Opakování“ (it feeds spaced repetition),
since „Cvičení“ is already a card type and a course type; the pupil's app names its own
practice tab „Cvičení“.

*Rejected:* changing a card's type (#35). The card's menu has five actions, and the
owner judges that enough.

**Waits for the owner.** „Kam dál“ on a Výklad card: the app reads a step-level
`go_to` (`block_model.dart`), but the format spec lists `go_to` only on options. That
needs a format decision first.

**Changed without asking.** The status „Publikováno“ reads „Zveřejněno“; a menu follows
its button while the column scrolls instead of closing; the image and formula rows
close when the selection moves away.

## Round 25 — the formatting row: one list button, Citace, formulas without LaTeX

The owner, trying the visual editor: Citace "shouldn't be hidden in the extra settings"
and wants a better symbol („“); typing `1. ` "didn't always" make a numbered list; maybe
one list button that cycles through three states; and "some sort of easier editor for
the LaTeX, something like GeoGebra has … most people won't" be fine with raw LaTeX.

**The numbered list.** Not the input rule: it fired every time. `RichField.emit`
compared each change with its `value` prop, which catches up only after the tick, and
the list rule sends two changes in one (`\1. ` as typed, then the list's `1.`). The
second matched the stale prop and was dropped, and the typed text came back over the
list. It worked whenever the list's Markdown differed from the line before the space
(bold on, another list around), which made it look random. `emit` now compares with what
it last sent. Also added (`rich/lists.ts`): `1. ` after a leading space, and `1. ` / `- `
on a line begun with Shift+Enter. Not changed: `## 1. ` stays a heading, and `1:` / `1,`
(Shift held, the numpad's decimal key on a Czech keyboard) stay text; a list from them
would also catch sentences.

**The row.** Tučně, Kurzíva, Nadpis, Seznam, Citace, Vzorec, Obrázek, ⋯: the same count.
Seznam cycles none → odrážky → číslování → none; its icon and name follow the list the
caret is in, the tooltip says what the next click does. Citace is drawn as „“ (a serif
glyph, not an icon). Rejected: keeping two list buttons (the owner's concern was the
count), a dropdown under one button (two clicks for every list).

**Formulas: MathLive.** The LaTeX box and the KaTeX preview become one MathLive field,
where `/` makes a fraction, `^` a power, `sqrt` a root. The row is that field, ⌨, ⋯ and
Hotovo. ⋯ holds „Na samostatný řádek“ and „Upravit jako LaTeX“, which shows the raw LaTeX
in the same place (and the help link while it does). ⌨ opens the on-screen keyboard
inside the row, as wide as the field, with two tabs of school keys, Čísla and Značky
(policy manual: it never opens by itself). MathLive keeps no undo of its own (Ctrl+Z is
the course's) and no menu. Rejected: a palette of buttons over the LaTeX
box (smaller, but the teacher still reads LaTeX); writing our own structural editor.
- What MathLive writes passes through `domain/app-latex.ts`: its `latex-expanded`
  output uses only commands flutter_math_fork 0.7.4 knows (checked for every key of its
  default keyboard), except the empty box `\placeholder{}` and three logic keys. Its ≠
  is stored as `\not=` (#50). LaTeX typed in the box is kept as typed.
- It writes `\sqrt9`, `\frac12` for one-character arguments, valid LaTeX; `plainMath`
  now reads them, so card names do not show "sqrt9".
- No CDN: MathLive's fonts are KaTeX's, already loaded by `katex.min.css`, so its own
  font loading and sounds are off. It is an 800 kB chunk fetched when a formula opens.
- MathLive takes keys a moment after focus and holds typed keys a moment before its
  `input` (shortcuts like `sqrt`). Enter and blur read the field directly, so a quick
  Enter keeps them; the e2e tests wait for its keyboard sink before typing. Only a real
  change is written: opening `\dfrac{1}{2}` and pressing Enter keeps it as written.
- The keyboard is laid out in the row (MathLive's `container`), in the editor's colours,
  one block at most 460 px wide; operators are labelled in the editor's font, since
  MathLive's maths font draws + − = hairline-thin.
  A pressed key sits five below the keyboard's z-index, so that stays above the row's;
  opening it scrolls it into view at once, so no key moves under a press. If MathLive
  fails to load, the row opens on the LaTeX instead.
- The first version put „LaTeX“, the checkbox and the help beside the field, the LaTeX
  in a second labelled box under it, and MathLive's own keyboard across the bottom of
  the page. The owner: it "looks really out of place", and "the UI gets complicated and
  creates a lot of visual load". Up to seven things showed at once; now four.

### Proposed, not built
- Czech decimal comma in the formula field (MathLive's `decimalSeparator`, which writes
  `{,}`): it changes how existing formulas are stored.
- Lists from `1) ` and `a. `.
- From the outside review of the reworked row: a soft highlight on the formula in the
  text while its row is open; Hotovo in the accent colour; „Symboly“ for „Značky“.

## Round 26 — the formula row's own keypad instead of MathLive's keyboard

The owner, using the math editor: the row did not look polished; the cursor, backspace
and enter keys were not centred in their buttons; holding Shift made it worse — MathLive's
keyboard switches to a shifted layer that draws backspace as a red delete-all glyph too
big for its keycap. Scope was the math editor only; the engine could be replaced.

**Decision: keep the MathLive field, replace its virtual keyboard with our own keypad**
(`src/lib/ui/rich/MathKeypad.svelte`). The field is the good part — `/` makes a fraction
as it is typed (round 25) — and the library keyboard in its shadow DOM was the source of
every reported defect: command-key SVG glyphs sized by `--keycap-glyph-size` (default
20 px + margins) inside 34 px keycaps, a Shift layer that redraws them, and operator
labels in MathLive's math font. Our keypad is plain buttons — lucide icons for delete,
arrows and enter at 16 px, flex-centred in 34 px keys — so every glyph fits and is
centred by construction, and there is no Shift layer to misdraw. It drives the field
through `mathField()`'s new `insert`/`command` API: `mf.insert('\\frac{#@}{#?}',
{ selectionMode: 'placeholder' })` and `mf.executeCommand('deleteBackward' | …)`, the same
strings and commands the old layout sent. `LAYOUTS`, `toggleMathKeyboard`/
`hideMathKeyboard`, the dock `ResizeObserver` and all `--keycap-*` CSS are gone;
`mathVirtualKeyboardPolicy` stays `manual`. The row keeps its contract: ⋯ → „Na
samostatný řádek“ / „Upravit jako LaTeX“ (+ help), Hotovo, the LaTeX fallback when
MathLive fails to load. Hotovo is now the primary button of the row (proposed by the
round-25 outside review; the owner asked for a polished rework).
Rejected: restyling MathLive's keyboard via its CSS variables (the Shift layer stays only
partly controllable), and replacing the MathLive engine itself (round 25: teachers want
structural editing, not raw LaTeX).

## Round 27 — Ctrl+C / Ctrl+V of whole cards and steps; admin exports load

The owner: copy and paste whole blocks and steps through the clipboard, with Ctrl+C and
Ctrl+V. And a course exported from the admin (`A2-Rovnice_c1-v168`) would not load.

**Copy-paste goes through the system clipboard as marked JSON** (`domain/clipboard.ts`),
so it works between tabs and courses. Ctrl+C with no text selected copies the step the
cursor is in, else the card in the editor column; selected text copies as text. Ctrl+V of
a copied card puts a new card after the open one (`pasteBlock`), of a step after the
step the cursor is in (`pasteStep`), even with the cursor in a field; any other text
pastes as before. The card is taken from the view (`store.doc`), so a card of several
questions pastes as one new card whose blocks `fromView` splits under fresh ids. A
pasted card is a new card the way a duplicate is. The clipboard says which course and
card the copy came from, because ids mean something only there: a jump to a step is kept
only when a step goes back into its own card, a jump or prerequisite to another card only
within its own course and while that card exists. Everything else is dropped. Neither says anything, like a copy anywhere else and
like Duplikovat: a „Karta zkopírována.“ notice was built and taken out after the outside
review (an unasked toast, DESIGN.md 9). Rejected: `navigator.clipboard`
(permission prompt, HTTPS only) and an in-page clipboard (would not cross tabs).

**Admin exports are PHP-encoded:** vector items as numeric strings, GPF taxonomy ids as
numbers, an empty `fsrs` as `[]`. The app reads all three; import now reads the strings
as numbers and `[]` as no `fsrs`, and the schema keeps the ids as numbers so they go back
out unchanged. A file that still fails shows its few kinds of problem under „Podrobnosti“.

## Round 28 — image upload and gallery picker (temporary server storage)

**Uploads live on the editor's own server, not the app's.** The files sit in
`DATA_DIR/images/<id>`, public so the app and any `<img>` can load them; each owner's
gallery index is `DATA_DIR/owners/<owner>/images/index.json`. Temporary until a storage
service takes over; `ImageMeta` is meant to stay the same. The stored address is built on
the browser's origin, not the one the server reports (`http://` behind a proxy).

**One picker serves the image step and the text's „Obrázek“ button** (`ui/ImagePickerModal`,
tabs by `Segmented`): „Z počítače“ (upload; drop anywhere on the dialog), „Galerie“ (the
opening tab when it has pictures), „Z webu“ (an https address). A picture file pasted or
dropped into a text is uploaded and placed; other files are still refused. Answer texts
take no pictures. Closing the dialog during an upload aborts it.

**Image step.** No red message on a new step: „Krok N zatím nemá obrázek…“ is
`E_IMAGE_NO_URL` from `validate()`, with its usual timing. The picture is shown with
„Změnit obrázek“ and „Odebrat obrázek“ (undo notice). „Popis obrázku pro čtečku obrazovky“
shows in every mode once there is a picture. „Adresa obrázku“ shows only where ids show
(Pokročilý), since an uploaded address carries its id; `fields.ts` is unchanged so the
export review never sends a teacher to another mode for a missing picture.

**Errors never show the server's text.** Kinds (too big, wrong type, gallery full, several
files, failed) map to Czech sentences in `images/limits.ts`; type and size are checked
before sending. The limit is one constant for server and client, 8 MB, because the
deployment's body limits are 8 MB (the dialog used to promise 10).

**Deleting from the gallery asks first**: the dialog says the picture leaves the gallery
and, if used, every place in this course, and cannot be undone.
`removeImageReferences` also clears Markdown texts. The trash button shows on hover or
focus of a thumbnail only.

Rejected: two image tools (an address row in text, the picker in the step); a file-name
pill; an address field in Učitel/Metodik („Z webu“ is the one place); raising the body
limit to keep "10 MB" (not verifiable without building the image); an undo toast for
gallery delete (the file is gone, so undo would restore dead links; a dialog is the rule
for what cannot be undone); hand-made tabs.

Open: OPEN-PROBLEMS #61–#66.

## Round 29 — AI writes a card's empty parts („Dopsat kartu“)

The first stage of AI authoring inside the editor. The brief was a specification for a
separate system that builds a course from blocks and hands the JSON over; the owner
chose to have it in the editor, with the lesson and card tree as the outline.

- **One rule: a filled part is never overwritten, an empty one is written.**
  `missingParts` (`domain/authoring.ts`) is the only definition of "empty". The button,
  the request, the server and `fillCard` all ask it, and `fillCard` asks again when
  the answer arrives, so what the teacher typed meanwhile stays. The server rejects an
  answer that fills a part that was not empty, and counts right answers itself.
- **Where it shows.** A card with nothing written shows one line („O čem karta je“) and
  „Dopsat kartu“. A card the teacher started has „Dopsat, co chybí“ in its ⋯ menu. A
  finished card shows nothing. Without a provider on the server, nothing anywhere.
  Rejected: an "AI" mark on written text (a status the teacher cannot act on), a
  progress panel (the tree row's icon turns instead), offering it in the tree's hover
  actions and the rail (two more places for a thing used once per card).
- **The document carries it.** `course.audience`, `block.brief` and
  `block.field_origin` are keys the app ignores; they survive export and import, and on
  a card of several blocks they stay on the first (`groups.ts`). A part the AI wrote
  becomes the teacher's when an edit changes it (`settleOrigins`, in the store).
- **Hint and help go on the question's step,** where the editor edits them, not on the
  block as the brief's output format has it. The app reads the step's first.
- **Not a chat.** One request per card, a JSON answer checked against a schema, two
  repeats, then "failed". The Round 14 assistant and its screen model stay unmerged;
  from that branch came only the provider settings and the per-workspace limits.
  Rejected: the `openai` SDK (one `fetch` does it, and there is no stream).
- **The AI writes a whole card, not one step** (after the first test of PR #66: "quite
  weak, it can't create multiple steps"). The answer is `eduai.gen-card/2`: the card's
  steps in order, each new, or `keep` of a step the teacher has with only its empty
  parts filled. The server checks that every existing step comes back once and in order;
  `fillCard` puts new steps next to the nearest kept one. The result goes into the
  view's card, and `fromView` splits the questions into blocks as for any edit, so a
  card of several questions is written like any other (the first stage refused them).
  Sizes: Výklad 1–6 text steps, Cvičení 2–8 questions, Otázka 1–4, linear; a number the
  teacher states wins, and the server's hard limits are wider (10 / 12 / 6).
- **The model reads the whole course first** (`dossier.ts`): a message of its own
  before the card's request, so the provider's prefix cache serves it for every later
  card of the course. Cached prompt tokens count a tenth against the daily budget
  (`limits.ts`), which is 20 M. Rejected: the model fetching more with tools; it is the
  planned next step for courses larger than the dossier's budget.
- **„Pro koho kurz je“** is a fold of the course settings in Učitel, four fields. It is
  the one teacher fold outside „Základní“ (`fields.test.ts` names the exception).
- **`AI_PROVIDER=fake`** answers from the request alone. The e2e server runs it.

Not built yet, in the order planned: writing a whole lesson and course (queue, cache,
call log, style examples); review comments and blocking findings in the export
review; source material and a proposed outline; the topic registry, topic-based card
ids and derived metadata.

## Round 30 — the AI tab: a proposal first, then the cards written in a queue

Stage A of the owner's request for courses from materials (materials themselves, changing
an existing card and streaming are later stages).

- **AI is a third choice of the existing switch** (Náhled · Vyzkoušet · AI), not a new
  control. The panel covers the player, which stays mounted and `inert` as when the column
  is folded; the choice is remembered with the layout (`aiTab`). The switch's buttons are
  tighter while AI is offered, so the header keeps its line; Vyzkoušet's Zpět now wraps
  with Od začátku (a third choice costs about 28 px).
- **The proposal lives only in the panel** (`state/ai-panel.svelte.ts`). Once accepted the
  left tree is the outline and every edit is an ordinary one. Rejected: a second lasting
  outline editor next to the tree (two places to edit one thing).
- **The model decides the shape** (`scope: 'lessons' | 'cards'`) from the prompt and where
  the teacher is. „Vytvořit vybrané“ is one command (`insertOutline`), one undo step; each
  written card stays its own. „Co změnit?“ sends the edited proposal with the instruction
  and replaces it; a card the teacher unticked stays unticked if the model kept it (same
  kind and name), anything else starts ticked; renames travel inside the proposal.
- **Whole cards, queued in the browser** (`state/write-queue.svelte.ts`): three at a time
  (the server allows 20 a minute), a 429 waits what the server said and tries that card
  once more, a spent day stops the queue. „Zastavit“ stops starting cards; the ones being
  written finish. Rejected: one call per step (loses coherence inside a card, multiplies
  the wait), and server jobs (only needed if a teacher must close the tab mid-course).
- **Reordering** is a handle on each row: dragged, or with the arrow keys on the handle.
  A card moves only inside its lesson; there is no moving a card to another lesson.
- **After the owner's test** (same round): AI is its own button between the fold button and
  the switch, and in the folded strip, not a third view (a switch with three choices crowded
  the header). Folding on the AI tab hides the panel (`visibility: hidden`, `inert`) so no
  piece shows by the strip; only the player stays painted.
- **Faster, measured.** Time went into tokens written, not into the host. The proposal is
  names and kinds only (no takeaway, no brief), streamed one lesson per line; the request is
  saved on the course (`authoring_request`) and told to each card. Model
  `deepseek/deepseek-v4.1-flash:nitro` with reasoning kept on (`low`) and a price ceiling;
  hint, help, solution and feedback have length limits; 4 cards at a time, 40 requests a
  minute. Rejected: reasoning off (the owner keeps it on), a description per card.
- **What may be written where** comes from `fields.ts` (`ai-format.ts`), not from a second
  copy in the prompts; an open answer or a name holding `$`, LaTeX or Markdown is sent back.
- **A card waiting for AI shows no errors** (`issue-visibility.ts`): the queue's set of
  waiting and writing cards makes their `onLeave` issues `review`; the topbar's „k dokončení“
  count and the export review still count them. The card the teacher opens goes first.
- **A queue is forgotten with the tab.** The cards already written stay; the empty ones
  left over are not offered „Dopsat zbytek“ after a reload (the document does not record
  that they were queued).

## Round 31 — materials in the AI tab (stage B)

A teacher attaches Word, PowerPoint, PDF and pictures; the proposal and the cards are
written from them.

- **Read in the browser, kept on the server.** `mammoth`, `jszip` and `pdf.js` load when a
  file of their kind is attached, so the first load does not carry them. A file becomes
  sections (a Word file's headings, a slide, a page) with a key made of the file's hash and
  the section's place, a title, where it came from and Markdown. They are stored per
  workspace and course (`server/materials/`, beside the versions); the document keeps only
  `source_refs` on a card. A page with no text layer, a picture-only slide and a photo go to
  `POST /ai/read` (the same provider, key and limits; a page is drawn to a PNG first) and
  come back as Czech Markdown with `$…$`. A page that fails is said once under its chip
  and the file's other pages are kept. Limits: 50 MB a file, 100 pages or slides a course.
- **Size decides what the model reads** (`renderMaterials`, one function): when all sections
  fit in about 60k tokens everything goes in full, which gave better cards than any
  selection; when not, a proposal gets the index and a card its own sections in full plus the
  others' titles. The proposed card's `sources` are checked against the real keys: a made-up
  key is dropped, not retried.
- **Order of messages:** system, materials, dossier, request. The materials are the same for
  every card of a course that fits, so as a prefix the provider's cache covers them for all
  cards (put after the dossier, which differs per card, they were never cached). When they do
  not fit, the part sent in full differs per card and only the system prompt is shared; the
  order stays the same.
- **Word equations** (`omml.ts`): mammoth drops OMML, so before it reads the file each
  equation is swapped for a word and becomes `$…$` (inline) or `$$…$$` (its own paragraph)
  again at its place. Not covered: `m:groupChr` and `m:box` style, `m:phant` hiding,
  alignment points beyond a plain `&`, equation numbering, and the letter shapes of
  `m:sty`; unknown elements keep their text.
- **What the teacher sees:** a paperclip in the box (or a file dropped on the panel), small
  chips above it („Čtu…“, × on hover), one quiet line under a proposed card that has
  sources („Z podkladů: Učebnice, str. 3–4“, „snímek 5“). Nothing else.
- **Rejected:** server-side parsing (a second set of libraries to deploy, a large upload for
  nothing), a materials section in course settings (this is the one place), showing the
  sections to the teacher.

## Round 32 — AI pomocník as its own panel, and an outline made by hand

- **Two panels, one side.** Náhled and AI pomocník each have a header and an icon tile on
  the right edge; one is open at a time and the player keeps running under the other.
  Rejected: the outline as a second view of the left sidebar (too narrow for the box, the
  chips and the drop zone), and both panels side by side (no room at 1440).
- **The outline stays a draft beside the course**, now also made by hand („+ lekce“,
  „+ karta“, a card's kind from its icon, Enter to the next card, cards carried between
  lessons). Rejected: letting the course tree be the outline (empty named cards the AI
  fills), which loses the look-and-tick step before anything enters the course.
- **The outline has its own undo history**, apart from the course's: Ctrl+Z in the panel
  takes back outline steps and falls through to the course only when there are none. It
  ends at „Vytvořit vybrané“. The draft, with the request it started from, is kept per
  course in the browser.
- **A placeholder is replaced, not kept beside the new cards** (`domain/starter.ts`): a
  lesson still named as the editor named it, with nothing set and at most one card equal
  to what `addBlock` makes. A lesson the teacher named „Nová lekce“ by hand cannot be told
  apart and counts as one. A placeholder something still points at stays.
- **Cards made by hand get their sources named** (`POST /ai/sources`) only when the
  materials do not fit whole (`fitsFully`), because only then does a card without sources
  get no material text. They are written to the cards with `DocStore.amend`, which is not
  an undo step. A failed request is not said: the cards are written without sources.
  Rejected: asking always (when everything fits the answer changes nothing).

## Round 33 — „Moje kurzy“: more than one course, switched without losing work

The owner asked for a better way to manage multiple courses, with the weight on
design and UX. Until now the browser held exactly one draft: starting a second
course meant downloading the first and importing the other behind „Nahradit
rozepsaný kurz…“, with the backup burden on the teacher. Per-course data already
existed (versions, outlines, materials) but no way to reach another course.

- **The course name is the door.** A chevron beside the topbar title appears on
  hover/focus and opens „Moje kurzy“, a native popover like the shared pickers:
  a row per course (name + one muted „upraveno včera“ line, a check on the open
  one), and „Nový kurz“ / „Nahrát ze souboru…“ below. The title stays editable in
  place. *Rejected:* a dedicated library screen (a whole navigation step between
  the teacher and the lesson, against one clear focus), courses listed in the
  sidebar (the owner has refused sidebar bloat before), and a permanent switcher
  control (DESIGN.md: nothing on screen unless acted on now).
- **Switching and importing never replace work, so nothing asks.** Each course
  keeps its own draft; switching flushes the one being left and opens the
  target's draft, its durable copy, or its newest saved version. A file adds a
  course, opens one the browser knows, or updates the open one as a single
  undoable edit (`importOver`, the number never lowered). The import confirm is
  gone. Undo belongs to a course: it starts empty on a switch, so Zpět never
  walks into another course's work (OPEN-PROBLEMS 43).
- **Drafts stay synchronous; the archive is IndexedDB.** The open course's draft
  lives under `edu-editor:draft:v1:<courseId>` in localStorage, flushed
  synchronously as before — the last keystroke before the tab closes is written
  in `beforeunload`, and a promise there is not a save. Every flush also copies
  the draft to IndexedDB (`draft-archive.ts`), best-effort. When the quota is
  full, other courses' drafts *with a confirmed copy* are evicted from
  localStorage (their meta stays; they open from the archive). *Rejected:*
  drafts wholly in IndexedDB — an async flush cannot honour the unload guarantee
  the recovery suite tests.
- **The conflict watch is per course.** Two tabs on two courses save
  independently; two tabs on one course keep the exact pause-and-back-up
  semantics (`DraftSession.use` re-anchors the watch; the storage event compares
  the open course's key). An evicted course's key vanishing pauses a tab still
  editing it — protective, rare (quota + two tabs), and nothing is lost.
- **A flush that changes nothing writes nothing.** The draft's durable values
  are compared in the domain's canonical form (`serialiseToJson`), timestamp
  aside. Restoring or opening a course is not an edit: rewriting it would bump
  its „upraveno“ time and pause another tab that merely opened the same course.
  *Rejected:* writing on every restore (the old single-key behaviour) — with
  per-course keys it made a second tab's quiet restore look like a conflicting
  edit to the first.
- **The list is merged from what exists** (`state/courses.ts`): local meta keys
  ∪ the IndexedDB archive ∪ every backend's histories (`VersionBackend.list`,
  new `GET /versions` naming each course by its newest version). A course whose
  draft this browser lost is still findable while the workspace key survives.
  The pointer `edu-editor:open-course:v1` says which course a reload opens; the
  legacy single draft migrates to its course's key on first restore, copy first.
- **Proposed, not built:** a per-row ⋯ menu („Vytvořit kopii“, „Smazat“), a full
  management dialog, search. The popover scrolls past ~8 rows instead.

## Round 34 — a plan first, then one conversation per lesson

Cards written one request each drifted: terms, notation, examples, difficulty and tone
were decided again for every card, and cards written at the same time in one lesson
did not see each other.

- **A plan between „Vytvořit vybrané“ and the writing** (`domain/plan.ts`, `/ai/plan`):
  one call at `high` effort that writes out the course's terms, notation, address and
  running examples, a note per lesson, and per card what it teaches, assumes, uses as
  example and which mistake its questions aim at. The prompt asks for every decision in
  writing: a model told only to decide did not carry it over. It is kept where the
  dossier already reads it, and only where the field is empty: the course's and the
  lesson's `ai_context` („Poznámka pro AI“) and the card's `brief` („Záměr karty“),
  through `DocStore.amend`, so the insert's undo takes it along. A later „Dopsat kartu“
  follows it from there. *Rejected:* a new course key for the conventions (invisible and
  not editable for the teacher; `ai_context` is read by nothing in the app yet). When the
  teacher already wrote the course's note, the plan's conventions are only in the
  conversation, not kept.
- **One conversation per lesson, one card a turn** (`server/ai/lesson.ts`, `/ai/lesson`):
  lessons in parallel (4), cards in a lesson in order, each earlier card and its
  reasoning in the conversation. A card arrives as a `write_card` tool call and the tool
  result is the check: "ok", or the reason (`cardProblem`), twice at most, then the card
  fails and the next one is written. Every request defines both tools: hosts keep the
  model's earlier reasoning only when the request has tools (measured on OpenRouter:
  dropped silently without them). Each turn is a non-streamed call; the route streams one
  event per card and an empty line every 15 s, so a long plan is not cut by a proxy.
- **The plan's reasoning is carried** by handing its turn back: the browser keeps the plan
  request and the model's answer in memory and sends them with each lesson, which opens
  with exactly that, so the opening is the same for every lesson of the course (prefix
  cache). After a reload only what the plan left in the document is followed.
- **„Dopsat kartu“ is a lesson of one card** on the same route and prompt; `/ai/block` is
  only the GET that says whether AI is offered. *Rejected:* keeping the one-shot JSON route
  beside it (two prompts to keep in step).
- **Limits count model calls, not requests.** The first call is checked before the answer
  starts (a 429 as before); every later call is checked in the conversation, and a refusal
  ends it with `stopped`: the queue waits and continues the lesson's unfinished cards, or
  stops on a spent day.
- **The queue takes a lesson at a time.** Opening a card moves its lesson ahead, not the
  card alone (a lesson is written front to back). „Zastavit“ lets each running lesson
  finish the card it is writing, then ends that conversation.
- **One line while the plan is made**: „Promýšlím karty…“ above the rows, which otherwise
  all say „Čeká na řadu“ for the plan's minute.
- **Text and spreadsheets are read in the browser, like the other files.** Text is UTF-8,
  or windows-1250 when the bytes are not UTF-8 (a page is 3000 characters). A spreadsheet
  is a table per sheet, with the values as shown; SheetJS is loaded on demand from its own
  CDN build, since the npm `xlsx` 0.18.5 has open advisories. Reading on the server was
  rejected: the original is never sent. SheetJS cannot show a date written `d.m.yyyy`, so
  that format is retried with its dots escaped (`sheets.ts`).

## Round 35 — more kinds of material, the request first, a whole course at once

- **GIF, BMP and AVIF** are read as pictures: the browser decodes them and `shrink` draws
  anything that is not PNG, JPEG or WebP into a JPEG, so `/ai/read` gets a type it takes
  (an animated GIF is its first frame).
- **TIFF** (`materials/tiff.ts`, `utif2` on demand): every page is drawn and read, counts
  as a page against `MAX_PAGES`, and a page that fails is an `unread` line, as in a PDF.
- **HEIC/HEIF** is tried in the browser first; only when that cannot decode it is it
  converted to JPEG with `heic2any`, loaded then (its own 1.3 MB chunk). *Rejected:*
  `heic-to` (LGPL libheif build, not something to ship in the editor's bundle).

- **More kinds of file are read in the browser** (`materials/html.ts`, `odf.ts`): web pages
  and e-books (turndown with its GFM plugin; an e-book is one page per chapter, in spine
  order) and OpenDocument texts and presentations (our own walk over `content.xml`, like
  `pptx.ts`; formulas are MathML objects, converted by `mathml-to-latex`). Each library is
  its own chunk, loaded when a file of its kind is read. *Rejected:* converting with
  LibreOffice on the server for now: the original file never leaves the browser, and only
  the text of its pictures does.

- **The teacher's request outranks the prompt's defaults** (`OUTLINE_SYSTEM_PROMPT`). „Jen
  test o zlomcích“ got an explanation card because "explain, practise, check" was an
  unconditional rule, and with no lesson selected the model had to propose a whole
  lesson to put it in. Now the order is request, then materials, then defaults; the
  default lesson shape and "cover every file" apply only to a request for a course or
  lesson in general, and a „lessons“ proposal may be one lesson with only the asked-for
  cards. The same wording is in the card prompt (`AUTHOR_SYSTEM_PROMPT`): a practice or
  quiz card opens with a question, not an explanation. *Rejected:* few-shot examples in
  the prompt (owner): the behaviour is described so the model adapts to the situation,
  not to the examples' wording.
- **The scope line states the request's limits**: `{"scope":"cards","only":[…],"count":N}`,
  present only when the prompt sets them. The server enforces them (`limitProblem`): a
  card of another kind goes back through the per-line retry; cards beyond `count` are
  dropped, a lesson too long for what is left is asked for again. They are never sent to
  the browser. Enforcement is the backstop; the prompt is what makes it rarely fire.
  `npm run eval:ai` runs about 20 Czech prompts against the real model (not in
  `npm test`), 16/23 on the old prompt, 23/23 on both runs of the new one.
- **Every lesson at once over HTTP/2 or HTTP/3** (`domain/write-concurrency.ts`): the
  queue's cap comes from the page's `nextHopProtocol`; HTTP/1.1 (local container, dev
  server) or unknown keeps 4, since the browser has 6 connections per host and a lesson
  holds one for minutes. The server's default limit rose from 40 to 300 requests a minute
  per workspace (a runaway loop only; the daily token budget guards the spending).
  *Rejected:* a fixed higher number (it would starve the editor's own requests on
  HTTP/1.1), and pinning an OpenRouter provider.
- **The plan and the unfinished cards survive a reload** (`domain/write-snapshot.ts`,
  IndexedDB `edu-editor-ai-queue`, one record per course): saved on „Vytvořit vybrané“,
  when the plan is made and at every card's result; removed when every card is done or
  gone, and ignored after 7 days. On load the rows come back failed, so „Dopsat zbytek“
  offers them and `#write` uses the restored plan like the in-memory one. *Rejected:*
  resuming by itself on load (a reload would spend tokens nobody asked for), and
  localStorage (the plan request carries the materials and can be large).
- **What the teacher edits during a lesson reaches the next card.** The conversation takes
  the lesson's text once, at its start, so later cards wrote as if the teacher's edits were
  not there. Now a lesson is one request a card (`resume`: the messages the earlier requests
  returned as `turn`, sent back unchanged), and before each card after the first the browser
  puts `changed_since_start` on that card's message: the cards the teacher edited, added or
  removed since the conversation last knew them, in full as the dossier shows a card, once
  (`lessonChanges`). A card the conversation wrote is known as written, so only the
  teacher's later edit to it is reported. A report holds at most 12 000 characters of card
  text; the rest comes with the next card. The server cannot ask the browser mid-stream and
  keeps nothing between requests, hence a request a card. *Rejected:* re-sending the whole
  lesson snapshot every turn (breaks the prefix cache, repeats what the model has);
  rewriting earlier messages (same); a server-side store of the conversation, or a second
  route the browser posts changes to (state on the server, racy). A moved card is not a
  change; the next card's own steps in the message are still those of the start, the report
  carries the teacher's current text.
- **The dossier shows empty cards**: `### Cvičení (zatím prázdná)` in the current lesson
  and the earlier ones, `- Cvičení (zatím prázdná)` in the outline, „+2 prázdné karty“ in
  lessons shown as lines; the model used to not know the slot existed.

## Round 36 — where a proposal goes, and the panel used more than once

- **The teacher chooses where a proposal goes, before it is made** („Kam“ above the box,
  `domain/placement.ts`). Owner: "it must be intuitive system that lets user be in control,
  but isn't in the way when user doesn't care, it should be also decided before creating
  the draft, because it could change the aim". The default is new lessons at the end of
  the course; the menu offers the places around the lesson and card open in the tree
  (new lesson after it, start/end of it, after the card) and the place chosen. The place
  decides the scope; the model no longer does, and it is told what comes before and after
  (`placeForModel`). Cards into a lesson the editor just made are a lesson in its place, so
  the AI names it. After „Vytvořit vybrané“ the place is the default again, and the tree
  shows for a moment where the content went, without moving the selection. A course with
  nothing of the teacher's has no „Kam“. *Rejected:* the selection deciding (content
  landed in whatever lesson was open), and the AI choosing between a new lesson and the
  open one (not in the teacher's control). Moving a proposal the AI made asks for it again
  for the new place; one made by hand just moves.
- **The panel is usable again once a batch is written**: „+ lekce“/„+ karta“ show under the
  finished cards, and an empty send proposes a course from the files only while the course
  has nothing of the teacher's (`hasNoContent`).

## Round 37 — the teacher's pictures go to the model as pictures

- **An attached picture is kept, not read into text.** Owner: "Remove the OCR of the
  images, that model supports images and understands them well, just make sure to limit
  the size of images." It is made at most 1568 px on its longest side and about 1 MB
  (`PICTURE_SIDE`, `PICTURE_BYTES`), kept in the image store, and is a section whose
  `picture` is its id there. At most `MAX_PICTURES` (10) per course. Scanned pages of a
  PDF, Word, PowerPoint or TIFF are still read into text: they are documents.
- **The model sees the picture itself.** A request names its pictures by key and id; the
  provider reads them from the store and sends them inline only at the call
  (`hostMessages`), so nothing else handles the bytes. A proposal and a plan get every
  picture; cards only the ones they draw on, and none after a plan, which showed them all.
- **A card may show one, as a picture step** (`write_card` `{"kind":"picture"}`), with an
  alt text the model writes. *Rejected:* a picture on a text or question step: the editor
  shows a step's picture only on a picture step, so the teacher would not see it.
- *Not built:* editing a picture (crop, annotate); pictures inside a Word or PDF file.
  A kept picture is in the teacher's image gallery too.

## Round 38 — the server's storage has a budget

**A picture is kept at most 1 MB.** The browser shrinks it before sending
(`images/shrink.ts`: 2048 px, a JPEG stays a JPEG, anything that may be transparent
becomes a WebP), so a teacher may still pick a 25 MB photo. A GIF is never redrawn, since
it would lose its animation; one over 1 MB is refused. This replaces the one 8 MB constant
of round 28. Server-side recompression was rejected for now: it needs a native image
library in the image, and the browser already had the code (material pictures).

**One budget for everything, not a per-kind quota** (`DATA_MAX_MB`, default 900). Uploads
stop at 85 %, versions at 100 %, as with the free-disk floor. Counted as blocks on disk:
the files are small, and a 1-byte file still takes 4 KB.

**Nothing is deleted on its own.** Removing abandoned workspaces was proposed and
rejected until a course can be published: an exported course points at pictures on the
editor's server (OPEN-PROBLEMS #63). Removing a material removes its pictures from the
gallery, unless the open course or a saved version shows them; an unsaved draft of
another course can still lose one, as with deleting from the gallery.

## Round 39 — an outline's shape before its names

**A row the teacher added stays when they click away without a name**, shown as „bez
názvu“, so a lesson's structure and card kinds can come first. A row Enter started and
nothing was done with still goes, or every typed list would end in a stray row; Enter and
Escape on a new empty row still end it. „Vytvořit vybrané“ creates nothing while a ticked
row has no name and says so once, under the button. Rejected: creating such rows as
„Karta 3“ or unnamed cards, since the card's name is what the AI writes it from.

## Round 40 — a large course no longer runs out of OpenRouter's in-flight budget

OpenRouter reserves each running call's price at its `max_tokens` (402
`in_flight_budget_exhausted`); with none sent and every lesson at once, a large course
ran out. **`max_tokens` is 32000 by default on OpenRouter** (the largest call writes about
6000; other hosts still get none unless `AI_MAX_OUTPUT_TOKENS` is set),
**six lessons at most run at once over HTTP/2** (supersedes "Every lesson at once"), and
**every provider call is made again** after a busy host (429, 503, 529, that 402), a
call that did not get through or a host's 500/502/504: up to 5 calls, waits doubling
from 2 s with jitter, `Retry-After` honoured, 90 s of waiting at most; a timed-out call
once only; a stream only before its first text. Each retry is logged, the teacher sees
only the last failure. **The model's reasoning is no longer sent back** with its turns
(smaller requests; the plan writes its decisions out), except DeepSeek's own API's
`reasoning_content`. Rejected: retrying in the browser (the server already holds the
conversation and the heartbeat keeps the stream open while it waits).

## Round 41 — Batoh: moving cards between lessons and courses

The owner asked for a backpack at the bottom of the lesson panel, small until clicked,
with the cards in no lesson in a part of their own. **„Z tohoto kurzu“ moves, „Moje
karty“ copies.** The first is the course's own loose cards (it replaces the Karty mimo
lekce list): a card dragged in leaves its lesson as Odebrat z lekce does, with its undo
notice, and one dragged out goes into a lesson. The second outlives a course, so it can
only hold copies: dropping a card in never changes the course, and taking one out pastes
a new card through `pasteBlock` (the Ctrl+V path), keeping the saved copy for next time.
Rejected: a real move between courses, because the cards pointing at the moved one and the
pupils' progress (keyed by block id) would break with no way to repair them from the
other course. It is stored in this browser's `localStorage`, like the drafts.

**Moving between lessons does not go through the backpack**: a card dropped on another
lesson's name (or rail circle) goes to its end, and ⋯ gains „Přesunout do lekce…“. Only
the open lesson is a drag zone (two nested card zones never coexist), so a closed lesson's name is
a target found by following the pointer (`card-drag.svelte.ts`). The pointer decides, not
the library: a card flicked onto a name is let go before the library sees it leave its
zone, and it then reports a drop back into that zone. Rejected for now: a lesson opening while a card is
held over it, since that unmounts the zone the drag started in. The selection stays put
unless the moved card was the open one. A selected loose card opens the backpack, so the
tree always shows where the open card is. On the rail the backpack button unfolds the
panel and opens the backpack, instead of a second, narrow backpack.

## Round 43 — a card's name and its actions share the row

A user's screenshot: the open card read „Porovnej slov…“, because its buttons covered both
lines of the row. **The buttons sit on the second line**, beside the number of steps, so
the name has the same width with and without them. **The button that folds the lesson
panel is beside the course's box**, not on its corner. Rejected: showing the buttons only
on hover (the open card's are there on purpose, Round 9).

## Round 44 — small open decisions, settled

The owner left the decisions that do not shape what a teacher sees to best practice.

- **A course whose edits could not be saved is not left** (`DraftSession.leave`): opening
  another, a new one or a file stops, and the draft banner says why. Rejected: a confirm
  that offers to lose the work.
- **„Vrátit“ brings a deleted picture back**, to the course and the gallery. Its file stays 30
  days for the teacher's other courses (`TRASH_DAYS`), and as long as a saved version shows
  it. Until then its address still works for whoever has it. Rejected: looking for its uses
  in every course, since drafts live in browsers the server cannot see.
- **„Zastavit“ holds**: a new batch does not start the cards the teacher stopped; „Dopsat
  zbytek“ does.
- **An empty skill vector is no vector** in validation, as in the app. The file keeps its `[]`.
- **The `fsrs.initial_*` names stay.** The format spec, the admin and its courses write them;
  only the app reads `stability` and `difficulty`, so the app is the side to change.

## Round 45 — a notice belongs to the place that raised it; a card's fields are its own

„Lekce smazána“ showed in the footer of Nastavení karty, because `Modal` drew whatever
notice there was while it was open. The same rule hid the notice under a dialog whose
footer forgot the slot (Stáhnout) and drew it twice in a pile of two.

**A place owns its notices.** The page and each `Modal` have their own `Notices`, and a
component gets the right one from context (`useNotices()`). Only the top place shows its
notice. Under a dialog a notice waits with its clock stopped; a closing dialog leaves its
notice to the place beneath, unless that has a newer one. Opening another course clears them all. The AI queue and the
backpack speak as the page, whatever dialog is open.

**No list of combinations to test.** `notice.test.ts` runs every short sequence of
opening, closing and saying against that rule, and `notice-places.test.ts` fails on a
dialog not made by `Modal`, on a second place that draws notices, and on a component that
raises one without its place.

*Rejected:* giving a notice to the dialog that happens to be open when it is raised, with
no context: an AI card finished meanwhile would land in it. *Rejected:* dropping the
page's notice when a dialog opens: its „Vrátit zpět“ would go with it.

**A card's fields are remade for each card** (`{#key}` in `+page.svelte`). Step ids repeat
from card to card, so a field went on under the next one: with the last card's „Vyber jen
jeden obrázek.“, and with its upload, which put the picture into the wrong card. A
picture whose upload ends after its field is gone goes to the end of the text it was
pasted into (`appendPicture`), and a failure is said in a notice.

## Round 46 — a table is edited on the table

Asked for in #110: the table's actions were hidden behind the text's ⋯.

**A cell is one line, in the schema.** A Markdown table cannot hold a list or a second
paragraph, so a cell cannot either, and what is pasted is made to fit where the teacher
sees it. *Rejected:* letting a cell hold anything and flattening it on save, as before:
the screen and the saved text said different things.

**The controls lie over the text, not in it** (`TableControls.svelte`). A handle on the
row and the column at hand (click for actions, drag to move), a + along two edges, only
while the field is being written in. *Rejected:* widgets inside the editor's own DOM, which
the caret and a copy would run into; a second toolbar, which is not where the row is.

**Enter in the last row leaves the table**, since a text that ends with a table had no
way out of it. Tab there adds a row.

**The table button is off inside a table**, with the heading, list and quote: none of
them fits in a cell. The first row is always the heading; Markdown has no other table.

## Still open

Blockers and questions, in the order they will bite. Defects a teacher can hit today
are listed separately in `docs/OPEN-PROBLEMS.md`, with what has and has not been
reproduced. Each entry is one of three kinds, and the kind is named: a **question for
the owner** (only the owner can answer it), a **blocker** (nothing can proceed), or a
**fork** (the editor could move, but not without a decision). Closed entries are not
deleted from the record — the closing round is named in the entry, and removed ones are
listed under *Closed from this list* at the end.

The numbering below is stable and is cited from `docs/spec/COURSE-EDITOR-SPEC.md`,
source comments and earlier rounds of this file. **There is no number 4** — no version
of this list ever had one (`git log -S'4. **'` finds only this note); the gap is a
long-standing slip, kept as a gap rather than renumbered, so that every existing
citation still resolves. `0` is one of the numbers, not a placeholder.

0. **Two copies of `COURSE-EDITOR-SPEC.md` used to disagree.** *Resolved as a tidy-up.*
   The canonical copy is `docs/spec/COURSE-EDITOR-SPEC.md` (in this repo, last edited
   Sep 26, 881 lines). An older snapshot (Sep 10, 845 lines) used to sit in a second
   `docs/` folder outside the repo, in the workspace next to the API and app checkouts —
   that folder is **not** a git repo, so the copy there was never the shipped one. The two
   differed; the outside copy was archived rather than reconciled, because deciding which
   wording is right is an authoring decision, not a tidy-up. `PLAN.md` and
   `COURSE-AUTHORING-SPEC.md` were byte-identical between the two locations, so only the
   editor spec ever drifted. The workspace copy is gone as of the 2026-09-30 tidy, so
   nothing is left to reconcile — kept here because `AGENTS.md` and the tidy's
   post-mortem both point at it.

1. **RVP → GPF mapping table (M6)** — *closed in Round 24:* dropped by the owner.
2. **Publish (M7)** — *blocker:* waits for sign-in, which waits for the app. `api/client.ts` has the upload; no button is wired.
3. **Auth and roles** — *closed in Round 24:* no editor login; the app's developers are asked for a shared sign-in. The mode stays a personal choice.
5. **Id reuse beyond a session** — *closed in Round 24:* new step ids are random (`ids.ts`).
6. **`W_DUPLICATE_OPTION_ID`** — *closed in Round 24:* now the error `E_DUPLICATE_OPTION_ID`.
7. **`relation_vector: 1` is inert in the app** — *settled in Round 23:* the editor
   and both specs now say so; the old text follows. The authoring spec defines it
   as a reduced-weight update (`elo_engine.dart:122`); the engine does not read it.
   Either the engine should honour it or the spec should drop it; until then the editor
   offers it without comment. This is the same disagreement as `OPEN-PROBLEMS.md` 14
   (FSRS keys) and 15 (authored XP), seen from the other side: where the app and the
   spec disagree, the editor writes what the spec says and this list carries the
   question.
8. **The app's lesson card always derives XP.** *Settled in Round 23:* the editor shows
   the derived figure everywhere, and the spec says `xp` is not read. `_calculateBlockMaxXp` in
   `course_model.dart` ignores an authored `blocks[].xp` when computing the lesson's
   advertised reward, while §10 says the authored value is the reward. The editor
   follows the spec and shows the derived figure with an asterisk. Worth reconciling —
   right now a course can promise one number and award another. **Teacher-visible, so
   the fuller write-up (including the mode-to-mode total it shifts) is
   `OPEN-PROBLEMS.md` 15**; this entry is the question, that one is the defect.
9. **A run's result is computed and thrown away.** *Closed in Round 24:* Vyzkoušet shows XP and an overview (`domain/run.ts`).
10. **`PreviewMode.sideEffectsSuppressed` guards nothing.** *Fork.* It is referenced
    nowhere in `lib/`; safety currently rests entirely on `PreviewPage` handing the
    engine inert callbacks. It stays as the documented pattern for a write that does not
    exist yet, which is a bet that the next author reads the README.

### Closed from this list

Kept so that a citation from an earlier round or a commit message still resolves.
Nothing here is open; the round that closed it is named, and the reasoning is in that
round's section above.

- **`block.status` is authored and read by nothing** — no longer offered (Round 4).
- **`PreviewLessonPlayer` keys its history by block index** — keyed by `blockId`
  (Round 4).

