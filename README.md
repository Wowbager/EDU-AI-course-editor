# EDU-AI — editor kurzu

A teacher-facing editor whose only output is a valid `CourseV2` JSON document, as
defined by `docs/spec/COURSE-AUTHORING-SPEC.md`. See `docs/spec/PLAN.md` for the brief and
`docs/DECISIONS.md` for what was decided and what is still open.

## Running it

```bash
npm install
npm run dev
```

Then open http://localhost:5173. After a pull, `npm run dev` may stop with "node_modules
does not match package-lock.json": someone added a dependency, and `npm install` fixes it.

To check that a running editor really loads, with any of the ways below:

```bash
npm run smoke -- http://localhost:5173/
```

CI does this for `npm run dev` on every push, and checks that the Docker image starts and
serves the page.

### The preview

The preview column is the **real player from the app**, not a lookalike, so it needs
the Flutter web build served on this origin.

The player lives in a fork: <https://github.com/Wowbager/EDU-AI-asistent-APP>. The
preview half of it — `lib/preview/`, the channel the editor talks to — is not in
`edu-ai-00/EDU-AI-asistent-APP`, so the fork is where the editor's player actually
comes from. `Dockerfile` pins the exact commit it builds against (`PLAYER_REF`);
bump that deliberately when the player changes, so the preview's claim about what a
student sees stays a fact recorded in this repository.

For development, check the fork out anywhere and point the dev server at its build:

```bash
git clone https://github.com/Wowbager/EDU-AI-asistent-APP.git
cd EDU-AI-asistent-APP && flutter build web --release --base-href /player/ --no-web-resources-cdn
cd ../editor && PLAYER_BUILD=../EDU-AI-asistent-APP/build/web npm run dev
```

`PLAYER_BUILD` defaults to `../EDU-AI-asistent-APP/build/web`, so a checkout beside
the editor needs no variable at all. Without any build the editor runs fine and the
preview column says what is missing.

Images in the preview do **not** go through the app's `/api/proxy/image`: the editor
serves the player's page and splices in `src/lib/preview/player-shim.js`, which
redirects those requests to the editor's own `/preview-image`. That endpoint fetches
the image server-side, where there is no CORS to fight, and falls back to the Laravel
proxy. The app's proxy 502s for hosts that redirect or that refuse its requests —
Wikimedia among them — which is why a pasted image URL used to come back broken.

### Building the image

```bash
docker build -t edu-editor .
```

The context is this directory; the player is cloned and built from the pinned commit,
so nothing has to be checked out beside it.

The image is built for a teacher's first load, which is mostly the player:

- **A preview-only player.** The image builds the player from
  `player/preview_main.dart` (copied into the app checkout, `-t lib/preview_main.dart`):
  the app's preview page and nothing else, so the rest of the app is not in
  `main.dart.js` (11.1 → 9.2 MB). `npm run dev` serves whatever player build you point it
  at, usually the whole app; to run the suites against what the image ships, build the
  fork with that file:
  ```bash
  cp ../editor/player/preview_main.dart lib/
  flutter build web --release --base-href /player/ --no-web-resources-cdn -t lib/preview_main.dart
  ```
- **Compressed once, at build time.** `scripts/precompress.mjs` writes `.br` and `.gz`
  copies of the player's files and nginx serves them as they are (`brotli_static`,
  `gzip_static`). In Chrome the preview's first load goes from about 5.3 MB to 3.2 MB;
  it adds about a minute to `docker build`.
- **The Markdown source view loads when it is first opened**, in every build, not only
  the image (`src/lib/ui/codemirror.ts`): CodeMirror is a quarter of the editor's
  script, and most teachers never open it.
- **Kept for good, under a versioned path.** No Flutter file has a version in its name,
  so `scripts/version-player.mjs` moves every file but `index.html` to
  `/player/<hash>/`, the hash taken from the files, and points the page's `<base href>`
  there. nginx revalidates the page and sends the rest `immutable`: a returning teacher
  asks for one page, and a new build can never run on an old CanvasKit.
- **No sign-in scripts.** The player's page loads Microsoft's sign-in library and its
  plugin's script; the preview signs nobody in, so both are dropped when the page is
  served (`scripts/inject-player-shim.mjs`, in `npm run dev` too).

Two modes, and they are different things rather than two spellings of one:

- **Náhled** — the selected card with every step expanded at once, and nothing to
  click through. It is inert: a click anywhere lands on the field that produced it.
  It also shows what a student would not see yet — every option's feedback, the
  solution, and where each branch leads — so a branching card can be read at a glance.
- **Vyzkoušet** — the whole lesson from the selected card onward, exactly as a pupil
  takes it, with **Zpět** so a branch can be tried and then the other one. Going back
  re-mounts the card, so answers after that point are re-entered.

### The API

The editor expects the API on the same origin under `/api`. In development that is
proxied (`vite.config.ts`); set `API_URL` to point somewhere else:

```bash
API_URL=http://localhost:8000 npm run dev
```

It works without the API too. What it cannot do then is check vector length against
the course's own skill configuration — it falls back to the GPF taxonomy shipped in
`src/lib/gpf/`, marks it as the default in the UI, and you can load a different one
by dropping the admin's export onto **Načíst**.

## Tests

Agents: read `AGENTS.md` first, especially the git routine and which checks count.


```bash
npm test         # domain: the invariants live here
npm run test:e2e # the flows of plan §7, in a real browser
npm run check    # types
```

The browser suite runs against the built editor, in two Playwright projects. `editor`
tests the editor with a stand-in for the player. `player` (`e2e/preview*.spec.ts`)
drives the real Flutter player through its accessibility layer, and skips when the
Flutter build is absent. `AGENTS.md` → "Playwright" has the details.

## Layout

```
src/lib/domain/     headless: schema, ids, Ref, index, validation, commands, import
src/lib/state/      the document store: undo, id reservations, derived validation
src/lib/ui/         primitives built on the ported tokens, and `fields.ts`
src/lib/editor/     the shell, the card editors, the validation panel
src/lib/preview/    the editor half of the postMessage contract with the player
src/lib/api/        the API client
```

The domain layer has no UI imports and no Svelte dependency. That is deliberate: the
invariants in plan §3 are tested there as properties, not hoped for in components.

### The screen

```
Topbar          course name, totals, validation, mode, import/export
Sidebar         the tree: lessons, and the cards inside the open one
main            exactly one card — the one selected in the tree
PreviewColumn   the real player, showing that card
```

**One card at a time.** The tree carries the shape of the lesson so the editor column
does not have to; selection lives in the tree and nowhere else.

**Content is in the column, configuration is in a modal.** What the student reads —
the steps, the hint, the detailed help, the solution — is always visible. What
describes the card to the platform is behind `Nastavení karty`, next to
`Nastavení lekce` and `Nastavení kurzu`. In teacher mode there is no disclosure
anywhere in the editor column; `editor.spec.ts` asserts it.

### The three modes

**Učitel ⊂ Metodik ⊂ Pokročilý** — cumulative, so nothing becomes unreachable by
switching up a level. Teacher mode is content and answers; metodik adds practice
enrolment and the knowledge vector; pokročilý adds everything else the format carries,
identifiers included.

Which fields belong to which mode is declared once, in `src/lib/ui/fields.ts`. No
component keeps a second opinion about it, and `fields.test.ts` fails if a key in
`KEY_ORDER` has neither a mode nor a written reason for having none — which is what
makes "pokročilý shows everything else" a tested property rather than an intention.

## Deployment

`Dockerfile` builds both halves and serves them on one origin — the editor from
`adapter-node`, the Flutter player under `/player/` — because the preview is an
iframe that has to talk to the page around it. The player is cloned at the pinned
`PLAYER_REF`, so the build context is this directory alone (see "Building the image"
above).

### Writing cards with AI

An empty card can be written by AI („Dopsat kartu“), and a card you started can have
its empty parts written („Dopsat, co chybí“ in the card's ⋯ menu). AI writes the whole
card, as many steps as it needs: a Výklad of several screens, an exercise of several
questions. What is already written is never changed. Before each card the model reads a
text of the whole course (about 150 000 tokens at most) so that it builds on the earlier
lessons. Without a provider on the server the editor shows nothing
about AI. The provider is set by environment variables on the editor's server; the
key never reaches the browser.

| Variable | Meaning |
|---|---|
| `AI_API_KEY` | The provider's key. Without it there is no AI in the editor. |
| `AI_PROVIDER` | `openrouter` (default), `deepseek`, or `fake` (no key, no network, canned answers; the e2e suite uses it). |
| `AI_MODEL`, `AI_BASE_URL`, `AI_REASONING_EFFORT` | Optional overrides of the provider's defaults (`src/lib/server/ai/config.ts`). The default model is `deepseek/deepseek-v4.1-flash:nitro` (OpenRouter's fastest host for it) with reasoning `low`; requests carry `provider.max_price` of $0.5 / $2 per million tokens (prompt / completion) and ask for hosts that do not keep or train on the text. |
| `AI_DAILY_TOKEN_BUDGET`, `AI_MAX_REQUESTS_PER_MINUTE` | Limits per workspace, kept in memory (default 300 requests a minute, only a stop for a runaway loop). The budget (default 20 000 000 a day) counts the prompt tokens the provider served from its cache at a tenth, because the course text is sent with every card and is cached after the first one. |
| `AI_DAILY_TOKEN_BUDGET_PER_IP`, `AI_MAX_REQUESTS_PER_MINUTE_PER_IP` | The same per client address (default 60 000 000 and 900): a workspace key is made up by the browser, so this is what stops one machine. A school shares one address. |
| `AI_DAILY_TOKEN_BUDGET_TOTAL`, `AI_MAX_REQUESTS_PER_MINUTE_TOTAL` | The same for the whole server (default 200 000 000 and 3000): the ceiling on a day's bill. Set a credit limit on the provider's key as well. |
| `AI_MAX_OUTPUT_TOKENS` | `max_tokens` of every text call, thinking included. Unset: 32000 on OpenRouter, none elsewhere (a host whose own limit is lower would refuse every call). OpenRouter reserves each running call's price at this many tokens, so a higher value lets fewer lessons run at once. |

```bash
AI_API_KEY=… npm run dev
docker run -p 8080:8080 -e AI_API_KEY=… -v edu-editor-data:/data edu-editor
```

#### The AI tab

The right column has an **AI** button beside the Náhled | Vyzkoušet switch (and in the
folded strip). The teacher writes what to create; the model answers with a proposal,
either a course structure (lessons with cards) or cards for the selected lesson, as
names and card types only, and the proposal stays in the panel (ticks, renaming,
reordering, „Co změnit?“) until „Vytvořit vybrané“ puts the ticked part into the course
as empty named cards. The browser then writes those cards with the same request as
„Dopsat kartu“, four at a time, in course order, with „Zastavit“ and „Dopsat zbytek“; a
card the teacher opens is written next, and shows no errors while it waits. The
proposal is `POST /ai/outline` (`src/lib/server/ai/outline.ts`, shape in
`src/lib/domain/outline.ts`) and **streams**: the route sends one JSON object per line
(`application/x-ndjson`) as the model writes each lesson, so a reverse proxy in front of the
editor must not buffer `/ai/` (`nginx.conf` sets `proxy_buffering off`; the route also sends
`X-Accel-Buffering: no`). A structure's request is saved on the course (`authoring_request`,
a key the app ignores) and told to every card. The panel uses the same provider, key and
limits as the card writer. The player keeps running under the panel.

What the model may write where (Markdown and `$…$` only in fields the app draws as
Markdown; plain text for an open question's correct answer and for names) is derived from
`src/lib/ui/fields.ts` by `src/lib/ui/ai-format.ts`, and plain-text fields are checked on
the server.

The text of the course (the dossier of the card being written) and the course's audience
are sent to the provider. With OpenRouter the request asks for hosts that do not keep or train on
it (`data_collection: deny`). The AI panel says so to the teacher before the first proposal,
without naming the service; keep that line true when the provider changes.

### Version history

Saved versions of a course (the version button in the top bar) are kept in two places:
the browser's IndexedDB, and the editor's own server under `DATA_DIR` — `/data` in the
image, declared as a volume, so mount it:

```bash
docker run -p 8080:8080 -v edu-editor-data:/data edu-editor
```

In development `DATA_DIR` defaults to `.data/` in the checkout (gitignored). There is no
login yet: each browser makes a random key, the server stores only its hash, and a
browser that loses its site data loses its way to its server history too. When sign-in
exists, `lib/server/versions/owner.ts` is the one place that changes.

Since a key costs nothing to make, the server also bounds each client address: pictures
60 a minute and 1000 MB a day, materials 120 and 1000 MB (`lib/server/upload-limits.ts`).
Uploads stop while less than `DATA_MIN_FREE_MB` (default 1024) is free in `DATA_DIR`,
saving a version only below a quarter of it.

What the editor keeps in all is bounded by `DATA_MAX_MB` (default 900, `0` for no
bound), counted as the files take on disk: uploads stop at 85 % of it, saving a version
at all of it (`lib/server/disk.ts`). The browser shrinks a picture to at most 1 MB and
2048 px before it is sent, and the server refuses a bigger one; a workspace keeps at
most 100 pictures. Nothing is deleted on its own;
removing a material also removes its pictures from the gallery, unless the open course
or a saved version shows them.
