/**
 * The visual editor's document → Markdown the app shows the same way.
 *
 * - Every line break is a bare newline: the app turns each one into a break itself
 *   (`_addHardLineBreaks`), so no trailing spaces or backslashes.
 * - Bullets are `*` and the toolbar's heading is `##`. A list, a heading, a quote or a
 *   table at the start of a line is what the app looks for before it renders Markdown
 *   at all (`looksLikeMarkdown`), so each is shown as one even in a text with nothing
 *   else formatted.
 * - A text with no formatting, whose words hold none of those characters, is written
 *   exactly as typed. The app shows it as plain text, where a backslash escape would be
 *   printed rather than read.
 * - Escapes only where the character would otherwise be read as syntax.
 */
import { escapePlainLines, looksLikeHtml, looksLikeMarkdown } from './app-dialect';
import {
	ALWAYS_MARKDOWN,
	doc,
	hardBreak,
	paragraph,
	pushInline,
	sameDoc,
	sameMark,
	sameMarks,
	toOneLine,
	type DocNode,
	type Mark,
	type MarkdownDialect
} from './doc';
import { parseMarkdown } from './parse';

export function serializeMarkdown(root: DocNode, dialect: MarkdownDialect): string {
	const content = root.content ?? [];
	const markdown = blocks(content, { table: false }).trim();
	const plain = typedText(root);
	if (!dialect.sniffed || plain === undefined) return markdown;
	if (!looksLikeMarkdown(plain) && !looksLikeHtml(plain)) return escapePlainLines(plain);
	// Escaping can take away the very character that makes the app read Markdown
	// (`__` becomes `\_\_`, `![` becomes `!\[`), and the app would then print the
	// backslashes. Of the ways to write a plain text, keep the first that reads back as
	// what was typed. One run of underscores left as typed keeps `__` — a blank to fill
	// in, "Doplň: ____" — where the app looks for it. Alone, with every other `_`
	// escaped, it has nothing to pair with, so it can never be emphasis; a `![` with
	// every bracket after it escaped can never be an image. A typed backslash before the
	// run is an escaped `\\` that stays (`\__` is written `\\__`), so pairs of them are
	// stepped over.
	const asTyped = TRIGGERS.map((escaped) =>
		markdown.replace(
			escaped,
			(_, backslashes: string, run: string) => backslashes + run.replace(/\\(?=[_[`])/g, '')
		)
	);
	for (const candidate of [markdown, ...asTyped, escapePlainLines(plain)]) {
		const read = parseMarkdown(candidate, dialect);
		if (read.unsupported.length === 0 && sameDoc(read.doc, root)) return candidate;
	}
	return markdown;
}

/**
 * The app's inline Markdown markers (`looksLikeMarkdown`) that escaping takes away, as
 * escaping writes them; group 1 is kept, group 2 is written as typed. The others
 * survive their escape: `\\*a`, `` \\` ``, `\\$` and `\\[a\\](` still match. A line-start
 * marker never comes back as typed: unescaped it is a list, a heading, a quote or a
 * number, and `| a` reads back as typed already, as the plain candidate. A run alone
 * on a line, `____`, is a horizontal rule as typed, so it is also tried with its first
 * underscore still escaped.
 */
const TRIGGERS = [
	/(?<!\\)((?:\\\\)*)((?:\\_){2,})/,
	/(?<!\\)((?:\\\\)*\\_)((?:\\_){2,})/,
	/()(!\\\[)/
];

/**
 * A document with no formatting, as the teacher typed it. A copy puts this on the
 * clipboard: the stored `\\- a` would show its backslash anywhere else.
 */
export function typedText(root: DocNode): string | undefined {
	const content = root.content ?? [];
	if (!isPlain(content)) return undefined;
	return content
		.map((p) => (p.content ?? []).map((n) => (n.type === 'hardBreak' ? '\n' : n.text)).join(''))
		.filter((p) => p.trim() !== '')
		.join('\n\n');
}

/** Paragraphs of unformatted text and line breaks: what the app could show as plain text. */
function isPlain(content: DocNode[]): boolean {
	return content.every(
		(block) =>
			block.type === 'paragraph' &&
			(block.content ?? []).every(
				(n) => n.type === 'hardBreak' || (n.type === 'text' && !n.marks?.length)
			)
	);
}

interface Context {
	table: boolean;
	/** This list follows one of its own kind, so it takes the other marker. */
	alternate?: boolean;
}

/** A list's own items start afresh: the alternation is about siblings only. */
const inner = (ctx: Context): Context => ({ ...ctx, alternate: false });

function blocks(content: DocNode[], ctx: Context): string {
	let alternate = false;
	return content
		.map((node, i) => {
			// Two lists of a kind one after another are one list in Markdown, whatever
			// separates them; a different marker keeps the second its own.
			const previous = content[i - 1];
			alternate = previous?.type === node.type && LISTS.includes(node.type) ? !alternate : false;
			return block(node, { ...ctx, alternate });
		})
		.filter((out) => out.trim() !== '')
		.join('\n\n');
}

const LISTS = ['bulletList', 'orderedList'];

function block(node: DocNode, ctx: Context): string {
	const content = node.content ?? [];
	switch (node.type) {
		case 'paragraph':
			return inline(content, ctx);
		case 'heading': {
			const level = Math.min(Math.max(Number(node.attrs?.level) || 2, 1), 6);
			// A heading is one line; the app does not break it.
			const body = inline(content, ctx)
				.replace(/\n/g, ' ')
				// `# Úkol #` would lose its last `#` as a closing sequence.
				.replace(/(\s)(#+)(\s*)$/, '$1\\$2$3');
			return body.trim() === '' ? '' : `${'#'.repeat(level)} ${body}`;
		}
		case 'bulletList': {
			const marker = ctx.alternate ? '- ' : '* ';
			return content.map((item) => listItem(item, marker, inner(ctx))).join('\n');
		}
		case 'orderedList': {
			const start = Number(node.attrs?.start ?? 1) || 1;
			const delimiter = ctx.alternate ? ')' : '.';
			return content
				.map((item, i) => listItem(item, `${start + i}${delimiter} `, inner(ctx)))
				.join('\n');
		}
		case 'blockquote':
			return blocks(content, ctx)
				.split('\n')
				.map((line) => (line === '' ? '>' : `> ${line}`))
				.join('\n');
		case 'codeBlock': {
			const code = content.map((n) => n.text ?? '').join('');
			const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
			const fence = '`'.repeat(Math.max(3, longest + 1));
			const language = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
			return `${fence}${language}\n${code}\n${fence}`;
		}
		case 'horizontalRule':
			return '***';
		case 'table':
			return table(content);
		default:
			// An unknown block: keep its text rather than lose it.
			return content.length ? blocks(content, ctx) : '';
	}
}

function listItem(item: DocNode, marker: string, ctx: Context): string {
	const indent = ' '.repeat(marker.length);
	const children = item.content ?? [];
	const parts: string[] = [];
	children.forEach((child, i) => {
		const out = block(child, ctx);
		if (i === 0) {
			parts.push(out);
			return;
		}
		// A nested list follows its paragraph directly; a second paragraph needs a
		// blank line, as it would in any Markdown.
		const isList = child.type === 'bulletList' || child.type === 'orderedList';
		parts.push(isList ? '\n' : '\n\n', out);
	});
	const body = parts.join('');
	return (
		marker.trimEnd() +
		(body === '' ? '' : ' ') +
		body
			.split('\n')
			.map((line, i) => (i === 0 || line === '' ? line : indent + line))
			.join('\n')
	);
}

function table(rows: DocNode[]): string {
	const cells = rows.map((row) => (row.content ?? []).map((cell) => cellText(cell.content ?? [])));
	const width = Math.max(1, ...cells.map((row) => row.length));
	const line = (row: string[]) =>
		'| ' + Array.from({ length: width }, (_, i) => row[i] ?? '').join(' | ') + ' |';
	const [header = [], ...body] = cells;
	return [line(header), line(Array(width).fill('---')), ...body.map(line)].join('\n');
}

/** A cell is one line of inline text: whatever else it was given keeps its words and formulas. */
function cellText(content: DocNode[]): string {
	const line =
		content.length === 1 && content[0].type === 'paragraph'
			? content
			: toOneLine(doc(content)).content!;
	return escapePipes(blocks(line, { table: true }).replace(/\n+/g, ' ').trim());
}

/**
 * A row is cut at every `|` before anything inside a cell is read, in a formula, code or
 * an address too, and the `\|` that stops the cut is then read as a bare `|` (GFM, and the
 * app's `table_syntax.dart`). Backslashes pair up from the left, so a `|` after an even
 * number of them still cuts.
 */
function escapePipes(markdown: string): string {
	return markdown.replace(/(\\*)\|/g, (whole, slashes: string) =>
		slashes.length % 2 === 0 ? `${slashes}\\|` : whole
	);
}

/**
 * LaTeX's own `\|`, the double bar of a norm, cannot be written in a table row: it would
 * be read as a single bar. `\Vert` is the same sign by name.
 */
function namedDoubleBars(latex: string): string {
	return latex.replace(/\\([^])([a-zA-Z])?/g, (whole, sign: string, letter = '') =>
		sign === '|' ? `\\Vert${letter && ' ' + letter}` : whole
	);
}

// ─── Inline ──────────────────────────────────────────────────────────────────

/** Opening order of marks that end together, outermost first; code is always innermost. */
const ORDER: Mark['type'][] = ['link', 'bold', 'italic', 'strike', 'code'];
const DELIMITER: Record<string, string> = { bold: '**', italic: '*', strike: '~~' };

/**
 * Formatting nested as the teacher has it, `**a *b* c**`. Where that would not read back
 * — `**a ~~b *c*~~**`, three marks closing at once, is too much for marked — every run is
 * written apart, `**a** ***b***`, which looks the same: only its spaces lose formatting.
 */
function inline(content: DocNode[], ctx: Context): string {
	const apart = write(splitEdgeSpace(content, false), ctx, false);
	const nested = write(splitEdgeSpace(content, true), ctx, true);
	if (nested === apart) return apart;
	const read = words(nested);
	// Or it reads as well as `apart` does: an address written with `%28` for `(` never
	// comes back as it was, and says nothing about the formatting beside it.
	return read !== undefined && (sameDoc(read, withoutSpaces(content)) || same(read, words(apart)))
		? nested
		: apart;
}

const same = (a: DocNode, b: DocNode | undefined) => b !== undefined && sameDoc(a, b);

/** What one paragraph of Markdown reads as, without its spaces; undefined when it is not one. */
function words(markdown: string): DocNode | undefined {
	const read = parseMarkdown(markdown, ALWAYS_MARKDOWN);
	const content = read.doc.content ?? [];
	if (read.unsupported.length > 0 || content.length !== 1) return undefined;
	return withoutSpaces(content[0].content ?? []);
}

/** Every word, formula and picture with its own formatting: what the pupil can see of it. */
function withoutSpaces(content: DocNode[]): DocNode {
	const out: DocNode[] = [];
	for (const node of content) {
		if (node.type === 'text' && !isCode(node))
			pushInline(out, { ...node, text: (node.text ?? '').replace(/\s+/g, '') });
		else if (node.type === 'hardBreak') out.push(hardBreak());
		else if (!isEmptyMath(node)) pushInline(out, node);
	}
	return paragraph(out);
}

function write(pieces: DocNode[], ctx: Context, nested: boolean): string {
	let out = '';
	let stack: Mark[] = [];
	let atLineStart = true;

	const close = (keep: number) => {
		while (stack.length > keep) {
			const mark = stack.pop()!;
			if (mark.type === 'link')
				out += `](${destination(String(mark.attrs?.href ?? ''))}${title(mark)})`;
			else if (mark.type !== 'code') out += DELIMITER[mark.type];
		}
	};
	/** How many pieces from `at` on carry the mark: nested, the one that goes on longest opens first. */
	const reach = (mark: Mark, at: number) => {
		if (!nested) return 0;
		let end = at;
		while (pieces[end]?.marks?.some((m) => sameMark(m, mark))) end++;
		return end - at;
	};
	const transition = (target: Mark[], at: number) => {
		let keep = 0;
		while (keep < stack.length && target.some((m) => sameMark(m, stack[keep]))) keep++;
		// A link's edge is a clean break. Emphasis closed right after `](…)` and before a
		// letter cannot close at all (`*a[b](u)*c` is not italic), so formatting is
		// closed before a link starts or ends and opened again on the other side.
		const linkOf = (marks: Mark[]) => marks.find((m) => m.type === 'link');
		const before = linkOf(stack);
		const after = linkOf(target);
		if ((before || after) && !(before && after && sameMark(before, after))) keep = 0;
		close(keep);
		// Emphasis may not start on a space: one that had to close here opens after it.
		const space = isSpace(pieces[at]);
		const opening = target
			.filter((m) => !stack.some((s) => sameMark(s, m)) && (!space || m.type === 'link'))
			.sort(
				(a, b) =>
					Number(b.type === 'link') - Number(a.type === 'link') ||
					reach(b, at) - reach(a, at) ||
					ORDER.indexOf(a.type) - ORDER.indexOf(b.type)
			);
		for (const mark of opening) {
			if (mark.type === 'link') out += '[';
			else if (mark.type !== 'code') out += DELIMITER[mark.type];
			stack.push(mark);
			atLineStart = false;
		}
	};

	for (const [at, node] of pieces.entries()) {
		switch (node.type) {
			case 'hardBreak':
				close(0);
				out += '\n';
				atLineStart = true;
				break;
			case 'text': {
				const marks = node.marks ?? [];
				const value = node.text ?? '';
				const code = marks.some((m) => m.type === 'code');
				const link = marks.find((m) => m.type === 'link');
				// A bare address the author typed or pasted: GFM links it by itself, and
				// escaping would break it.
				if (
					link &&
					!code &&
					marks.length === 1 &&
					link.attrs?.href === value &&
					/^https?:\/\/\S+$/.test(value)
				) {
					transition([], at);
					out += value;
					atLineStart = false;
					break;
				}
				transition(
					marks.filter((m) => m.type !== 'code'),
					at
				);
				if (code) {
					out += codeSpan(value);
				} else {
					out += escapeText(value, atLineStart);
				}
				atLineStart = false;
				break;
			}
			case 'math': {
				const source = String(node.attrs?.latex ?? '').replace(/\$/g, '');
				const latex = ctx.table ? namedDoubleBars(source) : source;
				transition(node.marks ?? [], at);
				out += node.attrs?.display ? `$$${latex}$$` : `$${latex.replace(/\n/g, ' ')}$`;
				atLineStart = false;
				break;
			}
			case 'image': {
				transition(
					(node.marks ?? []).filter((m) => m.type !== 'code'),
					at
				);
				const alt = String(node.attrs?.alt ?? '').replace(/([[\]\\])/g, '\\$1');
				const src = destination(String(node.attrs?.src ?? ''));
				out += `![${alt}](${src}${title(node)})`;
				atLineStart = false;
				break;
			}
			default:
				if (node.text) out += escapeText(node.text, atLineStart);
		}
	}
	close(0);
	return out;
}

/**
 * `** bold**` is not bold in Markdown: emphasis may not start or end on a space. Spaces
 * at a formatted run's edges become pieces of their own. With `nested` they keep the
 * formatting that goes on after them, so `**a *b* c**` stays one bold sentence; any other
 * moves outside the formatting, where it looks the same.
 */
function splitEdgeSpace(content: DocNode[], nested: boolean): DocNode[] {
	const out: DocNode[] = [];
	for (const node of content) {
		const marks = node.marks ?? [];
		// A formula still empty is not written, so nothing goes on through it.
		if (isEmptyMath(node)) continue;
		if (node.type !== 'text' || !marks.length || isCode(node)) {
			out.push(node);
			continue;
		}
		const match = /^(\s*)([\s\S]*?)(\s*)$/.exec(node.text ?? '')!;
		for (const part of match.slice(1)) if (part) out.push({ ...node, text: part });
	}
	// From the end, so a space followed by another knows what goes on after both.
	let after: Mark[] = [];
	for (let i = out.length - 1; i >= 0; i--) {
		const node = out[i];
		if (isSpace(node) && node.marks) {
			// Formatting closes at a link's edge (`transition`), so it cannot go on past one.
			const link = (marks: Mark[]) => marks.filter((m) => m.type === 'link');
			const same = sameMarks(link(node.marks), link(after));
			const marks = node.marks.filter(
				(m) => m.type === 'link' || (nested && same && after.some((a) => sameMark(a, m)))
			);
			out[i] = marks.length ? { ...node, marks } : { type: 'text', text: node.text };
		}
		after = out[i].marks ?? [];
	}
	return out;
}

const isCode = (node: DocNode) => node.marks?.some((m) => m.type === 'code') ?? false;

/**
 * A formula just added, not typed yet, is nothing: written as `$$` it would read back as
 * two dollar signs — in the card's name, on undo.
 */
const isEmptyMath = (node: DocNode) =>
	node.type === 'math' &&
	String(node.attrs?.latex ?? '')
		.replace(/\$/g, '')
		.trim() === '';

/** A piece that is only spaces; in code, spaces are content. */
const isSpace = (node: DocNode) =>
	node.type === 'text' && !isCode(node) && /^\s*$/.test(node.text ?? '');

function codeSpan(value: string): string {
	const longest = Math.max(0, ...(value.match(/`+/g) ?? []).map((run) => run.length));
	const fence = '`'.repeat(longest + 1);
	const pad = value.startsWith('`') || value.endsWith('`') || /^ .* $/.test(value) ? ' ' : '';
	return `${fence}${pad}${value}${pad}${fence}`;
}

function destination(url: string): string {
	return url
		.replace(/ /g, '%20')
		.replace(/\(/g, '%28')
		.replace(/\)/g, '%29')
		.replace(/</g, '%3C')
		.replace(/>/g, '%3E');
}

function title(node: { attrs?: Record<string, unknown> }): string {
	const value = node.attrs?.title;
	return typeof value === 'string' && value !== '' ? ` "${value.replace(/"/g, '\\"')}"` : '';
}

const WORD = /[\p{L}\p{N}]/u;

/** Escape what Markdown would read as syntax, and nothing else. */
export function escapeText(value: string, atLineStart: boolean): string {
	let out = '';
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		const prev = value[i - 1] ?? '';
		const next = value[i + 1] ?? '';
		switch (c) {
			case '\\':
			case '*':
			case '`':
			case '$':
			case '[':
			case ']':
			case '~':
				out += '\\' + c;
				break;
			case '_':
				// `a_b` is never emphasis; `_a_` is.
				out += WORD.test(prev) && WORD.test(next) ? c : '\\_';
				break;
			// `<` and `>` around other text read as an HTML tag, which hides the
			// formatting between them (marked masks `<…>` before it reads emphasis).
			case '<':
				out += /\s/.test(next) ? c : '\\<';
				break;
			case '>':
				out += /\s/.test(prev) ? c : '\\>';
				break;
			// A `!` just before a link would make it an image.
			case '!':
				out += next === '' ? '\\!' : c;
				break;
			case '&':
				out += /^&(#\d+|#x[\da-f]+|[a-z][a-z\d]*);/i.test(value.slice(i)) ? '\\&' : c;
				break;
			default:
				out += c;
		}
	}
	if (!atLineStart) return out;
	// Leading spaces are dropped by Markdown, and four of them make a code block.
	out = out.replace(/^[ \t]+/, '');
	return (
		out
			.replace(/^(#|>|\||[-+=](?=\s|$)|-{2,}\s*$|={2,}\s*$)/, '\\$1')
			.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
			// Under a line of text, `:-`, `-:` or `-|` starts a table's divider row.
			.replace(/^(:?-+:?)(?=\s*(\||$))/, '\\$1')
	);
}
