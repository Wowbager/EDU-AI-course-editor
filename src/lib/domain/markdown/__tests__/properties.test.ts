/**
 * Properties of the Markdown conversion over generated documents, not hand-picked
 * cases: whatever a teacher can build in the visual editor is written as Markdown that
 * reads back as the same document, and a written text does not change when it is read
 * and written again. A failing run prints the smallest document that breaks it.
 *
 * The generator builds what the editor produces — words, formatting that starts and
 * ends on a word, formulas, links, images, line breaks, headings, lists, quotes — and
 * plain text full of the characters Markdown treats as syntax, so escaping is tested
 * where it matters. It leaves out the shapes Markdown cannot hold and the editor
 * normalises on purpose (a formatted run starting with a space, two spaces at a line's
 * edge), which `serialize.ts` documents.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	ALWAYS_MARKDOWN,
	INLINE,
	SNIFFED,
	looksLikeHtml,
	looksLikeMarkdown,
	parseMarkdown,
	sameDoc,
	serializeMarkdown,
	toOneLine,
	type DocNode,
	type Mark,
	type MarkdownDialect
} from '../index';
import { doc, paragraph, pushInline } from '../doc';

const RUNS = { numRuns: 400 };

const word = fc.stringMatching(/^[a-zA-Z0-9áčďéěíňóřšťúůýžÁČŘŠŽ]{1,8}$/);
const words = fc.array(word, { minLength: 1, maxLength: 4 }).map((list) => list.join(' '));
/** Plain text with the characters Markdown reads as syntax, never at a line's edge as space. */
const syntaxy = fc
	.array(
		fc.oneof(
			word,
			fc.constantFrom(
				' ',
				'*',
				'**',
				'_',
				'__',
				'$',
				'[',
				']',
				'(',
				')',
				'\\',
				'#',
				'##',
				'>',
				'-',
				'+',
				'.',
				'1.',
				'2)',
				'!',
				'|',
				'~',
				'~~',
				'<',
				'<b>',
				'&',
				'&amp;',
				'`',
				'=',
				':',
				'"'
			)
		),
		{ minLength: 1, maxLength: 6 }
	)
	.map((parts) => parts.join(''))
	.filter((value) => value.trim() === value && value !== '');

const href = fc.constantFrom('https://a.cz/x', 'https://b.cz/y?z=1', 'https://c.cz/');
const title = fc.constantFrom(null, 'jedna', 'dvě');
const markSet = fc
	.record({
		bold: fc.boolean(),
		italic: fc.boolean(),
		strike: fc.boolean(),
		link: fc.option(fc.record({ href, title }), { nil: undefined })
	})
	.map(({ bold, italic, strike, link }) => {
		const marks: Mark[] = [];
		if (bold) marks.push({ type: 'bold' });
		if (italic) marks.push({ type: 'italic' });
		if (strike) marks.push({ type: 'strike' });
		if (link) marks.push({ type: 'link', attrs: { href: link.href, title: link.title } });
		return marks;
	});

const latex = fc
	.stringMatching(/^[a-z0-9+=^_{}\\ ]{1,10}$/)
	.filter((value) => value.trim() === value);

const inlineNode: fc.Arbitrary<DocNode> = fc.oneof(
	{ weight: 3, arbitrary: syntaxy.map((value) => ({ type: 'text', text: value })) },
	{
		weight: 3,
		arbitrary: fc
			.tuple(words, markSet)
			.map(([value, marks]) =>
				marks.length ? { type: 'text', text: value, marks } : { type: 'text', text: value }
			)
	},
	{
		weight: 1,
		arbitrary: words.map((value) => ({
			type: 'text',
			text: value,
			marks: [{ type: 'code' as const }]
		}))
	},
	{
		weight: 1,
		arbitrary: latex.map((value) => ({ type: 'math', attrs: { latex: value, display: false } }))
	},
	{
		weight: 1,
		arbitrary: word.map((alt) => ({
			type: 'image',
			attrs: { src: `https://example.com/${alt}.png`, alt, title: null }
		}))
	}
);

/** A line of inline content, merged the way the editor holds it, with a word at each edge. */
const line = fc
	.array(fc.tuple(inlineNode, fc.boolean()), { minLength: 1, maxLength: 6 })
	.map((nodes) => {
		const merged: DocNode[] = [];
		// Neighbouring runs are usually apart by a space; sometimes they touch, as when
		// half a word is bold or two links sit side by side.
		const delimiters = (node?: DocNode) =>
			(node?.marks ?? []).filter((m) => ['bold', 'italic', 'strike'].includes(m.type)).length;
		nodes.forEach(([node, spaced], i) => {
			// Known limit of Markdown, not of the editor: two different emphases ending on
			// the same letter, a letter straight after (`~~a**b**~~c`), cannot close.
			const doubleEnd = delimiters(nodes[i - 1]?.[0]) > 1;
			if (i > 0 && (spaced || doubleEnd)) pushInline(merged, { type: 'text', text: ' ' });
			pushInline(merged, node);
		});
		return merged;
	});

const lines = fc.array(line, { minLength: 1, maxLength: 3 }).map((list) => {
	const content: DocNode[] = [];
	list.forEach((nodes, i) => {
		if (i > 0) content.push({ type: 'hardBreak' });
		nodes.forEach((node) => pushInline(content, node));
	});
	return content;
});

const block: fc.Arbitrary<DocNode> = fc.oneof(
	{ weight: 4, arbitrary: lines.map((content) => paragraph(content)) },
	{
		weight: 1,
		arbitrary: fc
			.tuple(fc.integer({ min: 1, max: 3 }), line)
			.map(([level, content]) => ({ type: 'heading', attrs: { level }, content }))
	},
	{
		weight: 1,
		arbitrary: fc
			.tuple(fc.boolean(), fc.array(lines, { minLength: 1, maxLength: 3 }))
			.map(([ordered, items]) => ({
				type: ordered ? 'orderedList' : 'bulletList',
				...(ordered ? { attrs: { start: 1 } } : {}),
				content: items.map((content) => ({ type: 'listItem', content: [paragraph(content)] }))
			}))
	},
	{
		weight: 1,
		arbitrary: lines.map((content) => ({ type: 'blockquote', content: [paragraph(content)] }))
	}
);

/**
 * A table cell: one line, whose formulas, code and picture texts may hold the `|` that cuts
 * a row. Left out are the two spellings a row cannot hold: LaTeX's `\\|` (written `\\Vert`)
 * and a backslash before a bar in code.
 */
const barred = fc
	.stringMatching(/^[a-z0-9+=\\ |]{1,10}$/)
	.filter((value) => value.trim() === value && !/(^|[^\\])(\\\\)*\\\|/.test(value));
const cell = fc
	.array(
		fc.oneof(
			{ weight: 3, arbitrary: line },
			{
				weight: 1,
				arbitrary: barred.map((value): DocNode[] => [
					{ type: 'math', attrs: { latex: value, display: false } }
				])
			},
			{
				weight: 1,
				arbitrary: barred
					.filter((value) => !value.includes('\\'))
					.map((value): DocNode[] => [{ type: 'text', text: value, marks: [{ type: 'code' }] }])
			},
			{
				weight: 1,
				arbitrary: word.map((value): DocNode[] => [
					{ type: 'image', attrs: { src: 'https://a.cz/x.png', alt: `${value}|b`, title: null } }
				])
			}
		),
		{ maxLength: 2 }
	)
	.map((parts) => {
		const content: DocNode[] = [];
		parts.forEach((nodes, i) => {
			if (i > 0) pushInline(content, { type: 'text', text: ' ' });
			nodes.forEach((node) => pushInline(content, node));
		});
		return content;
	});
const table = fc
	.tuple(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }))
	.chain(([rows, columns]) =>
		fc.array(fc.array(cell, { minLength: columns, maxLength: columns }), {
			minLength: rows,
			maxLength: rows
		})
	)
	.map((rows): DocNode => ({
		type: 'table',
		content: rows.map((cells, i) => ({
			type: 'tableRow',
			content: cells.map((content) => ({
				type: i === 0 ? 'tableHeader' : 'tableCell',
				content: [paragraph(content)]
			}))
		}))
	}));

const document = fc.array(block, { minLength: 1, maxLength: 4 }).map((blocks) => doc(blocks));
const oneLine = line.map((content) => doc([paragraph(content)]));

function roundTrip(input: DocNode, dialect: MarkdownDialect) {
	const markdown = serializeMarkdown(input, dialect);
	const read = parseMarkdown(markdown, dialect);
	return { markdown, read };
}

/** A plain document's text, as the serializer would write it unescaped. */
const plainText = (root: DocNode) =>
	(root.content ?? [])
		.map((p) => (p.content ?? []).map((n) => (n.type === 'hardBreak' ? '\n' : n.text)).join(''))
		.join('\n\n');

const isPlain = (root: DocNode) =>
	(root.content ?? []).every(
		(block) =>
			block.type === 'paragraph' &&
			(block.content ?? []).every(
				(n) => n.type === 'hardBreak' || (n.type === 'text' && !n.marks?.length)
			)
	);

/**
 * The app shows a sniffed text as Markdown only when it holds a Markdown marker
 * (`looksLikeMarkdown`, ported from `content_format.dart`). A formatted text without
 * one — a link with no `(`-address, a strikethrough alone — is plain to the app, and
 * to the editor once reloaded, by design.
 */
function appReadsIt(input: DocNode, markdown: string, dialect: MarkdownDialect): boolean {
	if (!dialect.sniffed) return true;
	// A plain text with a tag in it and no Markdown marker left once escaped goes to
	// the app's HTML renderer (`looksLikeHtml`); the editor opens it as source.
	if (isPlain(input)) {
		const typed = plainText(input);
		if (looksLikeMarkdown(markdown)) return true;
		// A typed tag goes to the app's HTML renderer (`looksLikeHtml`), which the editor
		// opens as source. A line that starts like a list is stored with a backslash the
		// editor undoes (`escapePlainLines`, OPEN-PROBLEMS #55).
		return !looksLikeHtml(typed);
	}
	return looksLikeMarkdown(markdown);
}

describe('what the visual editor writes reads back as the same document', () => {
	it.each([
		['hint and help (always Markdown)', ALWAYS_MARKDOWN],
		['text, question, solution, feedback (sniffed)', SNIFFED]
	] as const)('%s', (_, dialect) => {
		fc.assert(
			fc.property(document, (input) => {
				const { markdown, read } = roundTrip(input, dialect);
				fc.pre(appReadsIt(input, markdown, dialect));
				expect(read.unsupported, markdown).toEqual([]);
				expect(sameDoc(read.doc, input), `${markdown}\n${JSON.stringify(read.doc)}`).toBe(true);
			}),
			RUNS
		);
	});

	it('a table, whatever is in its cells', () => {
		fc.assert(
			fc.property(table, block, (input, after) => {
				const { markdown, read } = roundTrip(doc([input, after]), ALWAYS_MARKDOWN);
				expect(read.unsupported, markdown).toEqual([]);
				expect(
					sameDoc(read.doc, doc([input, after])),
					`${markdown}\n${JSON.stringify(read.doc)}`
				).toBe(true);
			}),
			RUNS
		);
	});

	it('an answer, one line', () => {
		fc.assert(
			fc.property(oneLine, (input) => {
				const { markdown, read } = roundTrip(input, INLINE);
				fc.pre(appReadsIt(input, markdown, INLINE));
				expect(read.unsupported, markdown).toEqual([]);
				expect(sameDoc(read.doc, input), `${markdown}\n${JSON.stringify(read.doc)}`).toBe(true);
			}),
			RUNS
		);
	});
});

/**
 * A sentence formatted the way the toolbar does it: each mark covers a range of words,
 * the spaces between them included. The lines above always put an unformatted space
 * between two runs, so nesting is tested here.
 */
const formatted = fc
	.record({
		words: fc.array(
			fc.oneof(
				{ weight: 4, arbitrary: word.map((value): DocNode => ({ type: 'text', text: value })) },
				{
					weight: 1,
					arbitrary: fc
						.tuple(word, fc.constantFrom(',', '.', '?', '!'))
						.map(([value, end]): DocNode => ({ type: 'text', text: value + end }))
				},
				{
					weight: 1,
					arbitrary: word.map((value): DocNode => ({
						type: 'text',
						text: value,
						marks: [{ type: 'code' }]
					}))
				},
				{
					weight: 1,
					arbitrary: word.map((value): DocNode => ({
						type: 'math',
						attrs: { latex: value, display: false }
					}))
				}
			),
			{ minLength: 1, maxLength: 7 }
		),
		ranges: fc.array(
			fc.record({
				type: fc.constantFrom('bold' as const, 'italic' as const, 'strike' as const),
				from: fc.nat(6),
				length: fc.integer({ min: 1, max: 7 })
			}),
			{ maxLength: 4 }
		)
	})
	.map(({ words, ranges }) => {
		const marksAt = (i: number): Mark[] =>
			(['bold', 'italic', 'strike'] as const)
				.filter((type) =>
					ranges.some((r) => r.type === type && r.from <= i && i < r.from + r.length)
				)
				.map((type) => ({ type }));
		const content: DocNode[] = [];
		words.forEach((node, i) => {
			const marks = marksAt(i);
			if (i > 0) {
				const before = marksAt(i - 1);
				const shared = marks.filter((m) => before.some((b) => b.type === m.type));
				pushInline(content, { type: 'text', text: ' ', ...(shared.length && { marks: shared }) });
			}
			const all = [...marks, ...(node.marks ?? [])];
			pushInline(content, all.length ? { ...node, marks: all } : node);
		});
		// Where each mark starts and ends: Markdown holds only marks that nest.
		const spans = (['bold', 'italic', 'strike'] as const).flatMap((type) => {
			const on = words.map((_, i) => marksAt(i).some((m) => m.type === type));
			const found: [number, number][] = [];
			on.forEach((is, i) => {
				if (is && !on[i - 1]) found.push([i, i]);
				else if (is) found[found.length - 1][1] = i;
			});
			return found;
		});
		const nested = spans.every(([a, b]) =>
			spans.every(([c, d]) => b < c || d < a || (a <= c && d <= b) || (c <= a && b <= d))
		);
		// marked reads `***a* b *c***` as one run with stars in it, so it is written apart.
		const starsAtBothEnds = spans.some(([a, b]) => {
			const inside = spans.filter(([c, d]) => a <= c && d <= b && d - c < b - a);
			return inside.some(([c]) => c === a) && inside.some(([, d]) => d === b);
		});
		return { input: doc([paragraph(content)]), nested: nested && !starsAtBothEnds };
	});

/** The same text with formatting taken off its spaces, where it cannot be seen. */
const bareSpaces = (root: DocNode): DocNode => {
	const content: DocNode[] = [];
	for (const node of root.content?.[0].content ?? []) {
		if (node.type !== 'text' || node.marks?.some((m) => m.type === 'code')) {
			content.push(node);
			continue;
		}
		for (const part of node.text!.split(/( +)/))
			pushInline(
				content,
				/^ *$/.test(part) ? { type: 'text', text: part } : { ...node, text: part }
			);
	}
	return doc([paragraph(content)]);
};

/** How many of bold, italic and strike a line uses. */
const marksIn = (root: DocNode) =>
	new Set(
		(root.content?.[0].content ?? []).flatMap((n) =>
			(n.marks ?? []).map((m) => m.type).filter((type) => type !== 'code')
		)
	).size;

describe('formatting inside formatting', () => {
	it('two marks, one inside the other, read back as the same document', () => {
		fc.assert(
			fc.property(formatted, ({ input, nested }) => {
				fc.pre(nested && marksIn(input) <= 2);
				const { markdown, read } = roundTrip(input, ALWAYS_MARKDOWN);
				expect(read.unsupported, markdown).toEqual([]);
				expect(sameDoc(read.doc, input), `${markdown}\n${JSON.stringify(read.doc)}`).toBe(true);
			}),
			{ numRuns: 2000 }
		);
	});

	it('any marks, overlapping too, keep every word as it was, and the text is then stable', () => {
		fc.assert(
			fc.property(formatted, ({ input }) => {
				const { markdown, read } = roundTrip(input, ALWAYS_MARKDOWN);
				expect(read.unsupported, markdown).toEqual([]);
				expect(sameDoc(bareSpaces(read.doc), bareSpaces(input)), markdown).toBe(true);
				expect(sameDoc(roundTrip(read.doc, ALWAYS_MARKDOWN).read.doc, read.doc), markdown).toBe(
					true
				);
			}),
			{ numRuns: 2000 }
		);
	});
});

describe('a written text is stable', () => {
	it('reading and writing it again changes nothing', () => {
		fc.assert(
			fc.property(document, fc.constantFrom(ALWAYS_MARKDOWN, SNIFFED), (input, dialect) => {
				const once = serializeMarkdown(input, dialect);
				fc.pre(appReadsIt(input, once, dialect));
				const twice = serializeMarkdown(parseMarkdown(once, dialect).doc, dialect);
				expect(twice).toBe(once);
			}),
			RUNS
		);
	});
});

describe('pasting into an answer', () => {
	it('keeps one line of content exactly as it was', () => {
		fc.assert(
			fc.property(oneLine, (input) => {
				expect(sameDoc(toOneLine(input), input)).toBe(true);
			}),
			RUNS
		);
	});

	it('joins blocks and line breaks with one space, and nothing else', () => {
		fc.assert(
			fc.property(document, (input) => {
				const flat = toOneLine(input).content![0].content ?? [];
				const words = (nodes: DocNode[]): string =>
					nodes.map((n) => n.text ?? (n.type === 'hardBreak' ? ' \u0002 ' : `\u0001`)).join('');
				// Every block's own text survives, in order, with single spaces between.
				const expected: string[] = [];
				const collect = (node: DocNode) => {
					if (node.type === 'paragraph' || node.type === 'heading') {
						expected.push(
							...words(node.content ?? [])
								.split(' ')
								.filter((w) => w && w !== '\u0002')
						);
					} else node.content?.forEach(collect);
				};
				collect(input);
				expect(words(flat).split(' ').filter(Boolean)).toEqual(expected);
				// The lines here start and end on a word, so they join with exactly one space.
				const lines: string[] = [];
				const lineTexts = (node: DocNode) => {
					if (node.type === 'paragraph' || node.type === 'heading')
						lines.push(...words(node.content ?? []).split(' \u0002 '));
					else node.content?.forEach(lineTexts);
				};
				lineTexts(input);
				expect(words(flat)).toBe(lines.join(' '));
			}),
			RUNS
		);
	});
});
