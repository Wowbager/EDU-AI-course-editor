import { describe, expect, it } from 'vitest';
import {
	ALWAYS_MARKDOWN,
	INLINE,
	SNIFFED,
	canEditVisually,
	escapePlainLines,
	unescapePlainLines,
	typedText,
	looksLikeHtml,
	looksLikeMarkdown,
	parseMarkdown,
	serializeMarkdown,
	toOneLine,
	plainLineStarts,
	type DocNode,
	type Mark
} from '../index';
import { doc, hardBreak, paragraph, text } from '../doc';

const roundTrip = (md: string, dialect = SNIFFED) =>
	serializeMarkdown(parseMarkdown(md, dialect).doc, dialect);
const parse = (md: string, dialect = SNIFFED) => parseMarkdown(md, dialect).doc;
const p = (...content: DocNode[]) => doc([paragraph(content)]);

describe('reading Markdown the way the app does', () => {
	it('makes every single newline a line break (_addHardLineBreaks)', () => {
		expect(parse('**a**\nb')).toEqual(p(text('a', [{ type: 'bold' }]), hardBreak(), text('b')));
	});

	it('shows a text with no Markdown marker as written (content_format.dart)', () => {
		const typed = 'Teplota > 30\nout-of-the-box: 5 * 3 a 1.5 kg';
		expect(parse(typed)).toEqual(
			p(text('Teplota > 30'), hardBreak(), text('out-of-the-box: 5 * 3 a 1.5 kg'))
		);
	});

	it('reads a list, a number, a quote or a link alone as Markdown, as the app does', () => {
		expect(parse('- a').content?.[0].type).toBe('bulletList');
		expect(parse('1. b').content?.[0].type).toBe('orderedList');
		expect(parse('> c').content?.[0].type).toBe('blockquote');
		expect(parse('[d](https://example.com)').content?.[0].content?.[0].marks?.[0].type).toBe(
			'link'
		);
	});

	it('takes only a real tag for HTML', () => {
		expect(looksLikeHtml('5 < 10 a 20 > 15')).toBe(false);
		expect(looksLikeHtml('a <b>tučně</b>')).toBe(true);
	});

	it('always reads hint and help as Markdown', () => {
		expect(parse('- a', ALWAYS_MARKDOWN).content?.[0].type).toBe('bulletList');
	});

	it('keeps math whole, underscores and stars included', () => {
		expect(parse('Je $x_1*y_2$ dost?')).toEqual(
			p(text('Je '), { type: 'math', attrs: { latex: 'x_1*y_2', display: false } }, text(' dost?'))
		);
	});

	it('writes a formula still empty as nothing, never as two dollar signs', () => {
		const empty = (display: boolean) => ({ type: 'math', attrs: { latex: '', display } });
		expect(serializeMarkdown(p(text('Plocha '), empty(false)), SNIFFED)).toBe('Plocha');
		expect(serializeMarkdown(p(empty(true)), SNIFFED)).toBe('');
	});

	it('reads $$…$$ before $…$, across lines', () => {
		const math = parse('$$\\frac{a}{b}\n= c$$').content?.[0].content?.[0];
		expect(math).toEqual({ type: 'math', attrs: { latex: '\\frac{a}{b}\n= c', display: true } });
	});

	it('promotes a $\\begin…\\end$ environment to display math', () => {
		const math = parse('$\\begin{aligned}x&=1\\end{aligned}$').content?.[0].content?.[0];
		expect(math?.attrs?.display).toBe(true);
	});

	it('gives a line that is only $$…$$ its own paragraph (_isolateBlockMath)', () => {
		expect(parse('a *b*\n$$x$$\nc').content?.map((n) => n.type)).toEqual([
			'paragraph',
			'paragraph',
			'paragraph'
		]);
	});

	it('reads an escaped dollar as a dollar, not as math', () => {
		expect(parse('Stojí \\$5 a *víc*').content?.[0].content?.[0]).toEqual(text('Stojí $5 a '));
	});
});

describe('writing Markdown the app shows the same way', () => {
	const cases: [string, string][] = [
		['bold and italic', '**tučně** a *kurzíva*'],
		['line breaks are bare newlines', '**a**\nb\nc'],
		['bullets use * so the app renders them', '* jedna\n* dvě\n  * vnořená'],
		['numbered list', '1. a *x*\n2. b'],
		['heading', '## Nadpis *s* důrazem'],
		['quote', '> citace *x*\n> další řádek'],
		['inline math', 'Spočítej $\\frac{1}{2} + \\frac{1}{3}$.'],
		['display math', 'Vzorec *zní*:\n\n$$a^2 + b^2 = c^2$$'],
		['table', '| a | *b* |\n| --- | --- |\n| 1 | $x$ |'],
		['image', '![Kruh](https://example.com/kruh.png)'],
		['code', 'Napiš `x * y` *teď*'],
		['strike', '~~špatně~~ *dobře*'],
		['italic inside bold', '**V obou je slovo *ráno* stejným druhem.**'],
		['italic at the start of bold', '***Ráno* je slovo**'],
		['italic at the end of bold', '**Které slovo je *ráno***'],
		['bold inside italic', '*V obou je **ráno** stejným*'],
		['bold at the start of italic', '***ráno** stejným*'],
		['two italics inside bold', '**slovo *ráno* a *večer* stejným**'],
		['three deep', '**a ~~b *c* d~~ e**'],
		['a formula inside bold', '**Kolik je $x^2$ dnes?**'],
		['code inside bold', '**Napiš `x` teď**'],
		['formatting inside a link', '[viz *tento **velký** web*](https://a.cz)'],
		['intraword underscore', 'proměnná a_b je *x*'],
		['escaped star', 'a \\* b je *x*']
	];
	it.each(cases)('%s survives a round trip unchanged', (_, md) => {
		expect(roundTrip(md)).toBe(md);
	});

	it('writes a plain text exactly as typed, with no escapes', () => {
		const typed = p(text('Úkol #1: a_b, [poznámka] ~ 3 < 5'));
		expect(serializeMarkdown(typed, SNIFFED)).toBe('Úkol #1: a_b, [poznámka] ~ 3 < 5');
	});

	it('keeps a blank to fill in as typed, and an entity-like text as text', () => {
		expect(serializeMarkdown(p(text('Doplň: ____ .')), SNIFFED)).toBe('Doplň: ____ .');
		const md = serializeMarkdown(p(text('&amp;__')), SNIFFED);
		expect(parse(md)).toEqual(p(text('&amp;__')));
		expect(looksLikeMarkdown(md)).toBe(true);
	});

	it('keeps a blank as typed after a typed backslash', () => {
		// Found by fast-check in CI: the backslash's own escape hid the run from the rule above.
		for (const typed of ['\\__Ř', 'a \\\\____ b']) {
			const md = serializeMarkdown(p(text(typed)), SNIFFED);
			expect(parse(md), md).toEqual(p(text(typed)));
			expect(looksLikeMarkdown(md)).toBe(true);
		}
	});

	it('keeps an answer that is only a blank, and it is no horizontal rule', () => {
		// fast-check: `____` alone on a line is a rule; escaped, the app prints backslashes.
		for (const typed of ['___', '____']) {
			const md = serializeMarkdown(p(text(typed)), INLINE);
			expect(parseMarkdown(md, INLINE), md).toEqual({ doc: p(text(typed)), unsupported: [] });
			expect(looksLikeMarkdown(md)).toBe(true);
		}
	});

	it('keeps a typed `![` where the app looks for it, and it is no image', () => {
		// fast-check: escaping `[` hid the `![` that makes the app read Markdown.
		const typed = '\\|0![1.';
		const md = serializeMarkdown(p(text(typed)), SNIFFED);
		expect(parse(md), md).toEqual(p(text(typed)));
		expect(looksLikeMarkdown(md)).toBe(true);
	});

	it('a line `:-` under another is text, not a table', () => {
		// fast-check: GFM reads `Ž` over `:-` as a one-column table, with no pipe at all.
		const typed = doc([
			paragraph([
				text('Ž'),
				hardBreak(),
				text(':-'),
				hardBreak(),
				text('-:'),
				hardBreak(),
				text('-|')
			])
		]);
		const md = serializeMarkdown(typed, ALWAYS_MARKDOWN);
		expect(parseMarkdown(md, ALWAYS_MARKDOWN).doc, md).toEqual(typed);
	});

	it('writes a star between spaces as typed, and escapes one the app reads', () => {
		// The app takes `*` for Markdown only before a character (`(?<!\w)\*\S`).
		expect(serializeMarkdown(p(text('a * b')), SNIFFED)).toBe('a * b');
		expect(serializeMarkdown(p(text('a *b')), SNIFFED)).toBe('a \\*b');
		expect(looksLikeMarkdown('a \\*b')).toBe(true);
	});

	it('escapes what would start a block at the start of a line', () => {
		const typed = p(text('**x'), hardBreak(), text('# ne'), hardBreak(), text('1. ne'));
		const md = serializeMarkdown(typed, ALWAYS_MARKDOWN);
		expect(md).toBe('\\*\\*x\n\\# ne\n1\\. ne');
		expect(parse(md, ALWAYS_MARKDOWN)).toEqual(
			p(text('**x'), hardBreak(), text('# ne'), hardBreak(), text('1. ne'))
		);
	});

	it('moves spaces out of formatting', () => {
		expect(
			serializeMarkdown(p(text('a'), text(' tučně ', [{ type: 'bold' }]), text('b')), SNIFFED)
		).toBe('a **tučně** b');
	});

	it('keeps a space bold only where bold goes on around it', () => {
		const bold: Mark[] = [{ type: 'bold' }];
		const both: Mark[] = [{ type: 'bold' }, { type: 'italic' }];
		const link: Mark = { type: 'link', attrs: { href: 'https://a.cz' } };
		const write = (...content: DocNode[]) => serializeMarkdown(p(...content), SNIFFED);
		expect(write(text('a ', bold), text(' ', both), text('b'))).toBe('**a**  b');
		expect(write(text('a ', bold), text(' '), text('b', bold))).toBe('**a**  **b**');
		expect(write(text('a ', bold), hardBreak(), text('b', both))).toBe('**a** \n***b***');
		expect(write(text('a ', bold), text('b', [...bold, link]))).toBe('**a** [**b**](https://a.cz)');
		const empty = { type: 'math', attrs: { latex: '', display: false }, marks: bold };
		expect(write(text('a ', bold), empty, text('b'))).toBe('**a** b');
	});

	it('writes runs apart where marked cannot read them nested', () => {
		// fast-check: read as `**a ~~b *c*~~**`, the outer stars came back as text.
		const bold: Mark = { type: 'bold' };
		const strike: Mark = { type: 'strike' };
		const typed = p(
			text('a ', [bold]),
			text('b ', [bold, strike]),
			text('c', [bold, strike, { type: 'italic' }])
		);
		const md = serializeMarkdown(typed, SNIFFED);
		expect(md).toBe('**a** **~~b~~** ***~~c~~***');
	});

	it('keeps formatting that changes inside a word as it was written before nesting', () => {
		const strike: Mark = { type: 'strike' };
		const italic: Mark = { type: 'italic' };
		const bold: Mark = { type: 'bold' };
		expect(
			serializeMarkdown(p(text('.', [italic, strike]), text('ráno', [strike])), ALWAYS_MARKDOWN)
		).toBe('*~~.~~*~~ráno~~');
		expect(
			serializeMarkdown(
				p(text('ráno', [bold, italic]), text('ráno.', [italic]), text(', x', [bold, italic])),
				ALWAYS_MARKDOWN
			)
		).toBe('***ráno****ráno.**, x***');
	});

	it('nests beside a line break in bold and an address that is rewritten', () => {
		const bold: Mark = { type: 'bold' };
		const sentence = [
			text('a ', [bold]),
			text('b', [bold, { type: 'italic' }]),
			text(' c', [bold])
		];
		expect(
			serializeMarkdown(
				p(...sentence, { ...hardBreak(), marks: [bold] }, text('d', [bold])),
				SNIFFED
			)
		).toBe('**a *b* c**\n**d**');
		const link: Mark = { type: 'link', attrs: { href: 'https://a.cz/x_(y)' } };
		expect(serializeMarkdown(p(...sentence, text(' '), text('web', [link])), SNIFFED)).toBe(
			'**a *b* c** [web](https://a.cz/x_%28y%29)'
		);
	});

	it('writes formatting that overlaps without nesting so that every word keeps its own', () => {
		const md = serializeMarkdown(
			p(
				text('a ', [{ type: 'bold' }]),
				text('b', [{ type: 'bold' }, { type: 'italic' }]),
				text(' c', [{ type: 'italic' }])
			),
			SNIFFED
		);
		expect(md).toBe('**a *b*** *c*');
	});

	it('escapes a literal dollar so it is not read as math', () => {
		const md = serializeMarkdown(p(text('Stojí $5 a $7')), SNIFFED);
		expect(parse(md)).toEqual(p(text('Stojí $5 a $7')));
	});

	it('never writes an empty paragraph', () => {
		expect(
			serializeMarkdown(doc([paragraph(), paragraph([text('*a*')]), paragraph()]), SNIFFED)
		).toBe('\\*a\\*');
	});
});

describe('on one line', () => {
	it('code of several lines joins with spaces', () => {
		const code = parse('```\na\nb\n```', ALWAYS_MARKDOWN);
		expect(toOneLine(code)).toEqual(p(text('a b')));
	});
});

describe('a table cell', () => {
	const cellOf = (...content: DocNode[]): DocNode =>
		doc([
			{
				type: 'table',
				content: [
					{
						type: 'tableRow',
						content: [
							{ type: 'tableHeader', content },
							{ type: 'tableHeader', content: [paragraph([text('b')])] }
						]
					}
				]
			}
		]);
	const formula = (latex: string): DocNode => ({ type: 'math', attrs: { latex, display: false } });
	const written = (...content: DocNode[]) =>
		serializeMarkdown(cellOf(...content), ALWAYS_MARKDOWN).split('\n')[0];

	it('keeps a formula with a bar whole, where the bar used to cut the row', () => {
		expect(written(paragraph([formula('|x|')]))).toBe('| $\\|x\\|$ | b |');
		expect(parse('| $\\|x\\|$ | b |\n| --- | --- |', ALWAYS_MARKDOWN)).toEqual(
			cellOf(paragraph([formula('|x|')]))
		);
	});

	it("writes LaTeX's double bar by its name, which a row can hold", () => {
		expect(written(paragraph([formula('\\|x\\| = \\|a')]))).toBe(
			'| $\\Vert x\\Vert = \\Vert a$ | b |'
		);
		// A row break before a bar is not a double bar.
		expect(written(paragraph([formula('a\\\\|b')]))).toBe('| $a\\\\\\|b$ | b |');
		// Outside a table it stays as typed.
		expect(serializeMarkdown(p(formula('\\|x\\|')), ALWAYS_MARKDOWN)).toBe('$\\|x\\|$');
	});

	it('keeps the words of a list or of two paragraphs, with no bullets left in', () => {
		const item = (value: string): DocNode => ({
			type: 'listItem',
			content: [paragraph([text(value)])]
		});
		expect(written({ type: 'bulletList', content: [item('x'), item('y')] })).toBe('| x y | b |');
		expect(written(paragraph([text('x')]), paragraph([text('y')]))).toBe('| x y | b |');
	});
});

describe('canEditVisually', () => {
	/** Reported from a course: one italic word in a bold sentence opened the step as source. */
	const NESTED =
		'Porovnej slovo *ráno* ve dvou větách:\n\n- *Ráno bylo chladné.*\n- *Ráno vstávám brzy.*\n\n**V obou větách je slovo *ráno* stejným slovním druhem.**';

	it.each([
		['legacy HTML', "<div style='x'><p>a</p></div>", SNIFFED],
		['HTML inside Markdown', '**a** <b>b</b>', SNIFFED],
		['a video', '$x$ <video src="https://a.cz/v.mp4"></video>', SNIFFED],
		['h4', '#### malý', ALWAYS_MARKDOWN],
		['an entity', '**a** &nbsp; b', SNIFFED],
		['a task list', '* [ ] úkol', SNIFFED],
		['an aligned table', '| a |\n|:-:|\n| *b* |', SNIFFED],
		['two paragraphs in an answer', '*a*\n\nb', INLINE]
	] as const)('sends %s to the source view', (_, md, dialect) => {
		expect(canEditVisually(md, dialect)).toBe(false);
	});

	it.each(['', 'Prostý text', '**a**\nb', '$x$ je *y*', '* a\n* b', NESTED])(
		'opens %j visually',
		(md) => {
			expect(canEditVisually(md, SNIFFED)).toBe(true);
		}
	);
});

describe('a plain text that starts like a list (OPEN-PROBLEMS #55)', () => {
	const typed = (value: string): DocNode => parseMarkdown(value, SNIFFED).doc;
	const plain = (value: string): DocNode => ({
		type: 'doc',
		content: value.split('\n\n').map((p) => ({
			type: 'paragraph',
			content: p
				.split('\n')
				.flatMap((line, i) => [
					...(i > 0 ? [{ type: 'hardBreak' }] : []),
					...(line ? [{ type: 'text', text: line }] : [])
				])
		}))
	});

	it.each([
		['- a', '\\- a'],
		['\\- a', '\\\\- a'],
		['\\\\- a', '\\\\\\- a'],
		['\\x', '\\x'],
		['a\\- b', 'a\\- b'],
		['1. krok', '\\1. krok'],
		['1) krok', '1) krok'],
		['>2)', '\\>2)'],
		['# a', '\\# a'],
		['| a', '\\| a'],
		['a\n- b\n\\- c\nd', 'a\n\\- b\n\\\\- c\nd'],
		['  - a', '\\  - a']
	])('stores %j as %j and reads it back', (shown, stored) => {
		expect(serializeMarkdown(plain(shown), SNIFFED)).toBe(stored);
		expect(typedText(parseMarkdown(stored, SNIFFED).doc)).toBe(shown);
		expect(unescapePlainLines(escapePlainLines(shown))).toBe(shown);
	});

	it('reads what older editors stored as the text the teacher typed', () => {
		expect(typedText(typed('\\- a'))).toBe('- a');
	});

	it('reads a text that is Markdown elsewhere back as typed too', () => {
		const md = serializeMarkdown(plain('- a **b**'), SNIFFED);
		expect(typedText(parseMarkdown(md, SNIFFED).doc)).toBe('- a **b**');
	});

	it('copies the typed text, not the stored one', () => {
		expect(typedText(plain('- a'))).toBe('- a');
	});

	it('opens it visually', () => {
		expect(canEditVisually('\\- a', SNIFFED)).toBe(true);
		expect(canEditVisually('\\\\- a', SNIFFED)).toBe(true);
	});
});

describe('plainLineStarts: a date or a number the AI writes at the start of a line', () => {
	const NB = '\u00a0';
	it.each([
		['14. 5. 2027', SNIFFED, `14.${NB}5. 2027`],
		['1. 3. 2027', INLINE, `1.${NB}3. 2027`],
		['\\22. 2. 2027', INLINE, `22.${NB}2. 2027`],
		['2. světová válka začala v roce 1939.', SNIFFED, `2.${NB}světová válka začala v roce 1939.`],
		['- 3', INLINE, `-${NB}3`],
		['  14. 5. 2027', SNIFFED, `  14.${NB}5. 2027`],
		['   2. světová válka', SNIFFED, `   2.${NB}světová válka`],
		['- 3', SNIFFED, `-${NB}3`],
		['+ 5', ALWAYS_MARKDOWN, `+${NB}5`],
		['- jedna', INLINE, `-${NB}jedna`],
		[
			'Termíny:\n14. 5. výsledky\n1. 3. test',
			ALWAYS_MARKDOWN,
			`Termíny:\n14.${NB}5. výsledky\n1.${NB}3. test`
		]
	])('%j in %o becomes plain text', (typed, dialect, stored) => {
		const out = plainLineStarts(typed, dialect);
		expect(out).toBe(stored);
		expect(plainLineStarts(out, dialect)).toBe(out);
		expect(canEditVisually(out, dialect)).toBe(true);
		if (dialect.sniffed) expect(looksLikeMarkdown(out)).toBe(false);
		expect(typedText(parseMarkdown(out, dialect).doc)).toBe(out);
	});

	it.each([
		'1. Vyděl dvěma.\n2. Zkontroluj.',
		'1. a\n\n2. b',
		'- jedna\n- dvě',
		'- jedna',
		'Postup:\n\n1. a\n2. b',
		'1. Vyděl dvěma.\n   pokračování\n2. Zkontroluj.',
		'1. a\n   - x\n2. b',
		'```\n- x\n14. 5.\n```',
		'\t- 3',
		'15.–31. 1. 2027',
		'> citát',
		'x = 5'
	])('leaves %j, a list or text meant as it is, alone', (text) => {
		expect(plainLineStarts(text, SNIFFED)).toBe(text);
		expect(plainLineStarts(text, ALWAYS_MARKDOWN)).toBe(text);
	});
});

it('a tab before a fence is code, not a fence: the line after it is still checked', () => {
	expect(plainLineStarts('\t```\n- 3', SNIFFED)).toBe('\t```\n-\u00a03');
});

describe('an answer option the AI writes with a comparison or an ampersand', () => {
	it.each(['x < 5', 'A & B', '5 < x < 10', 'Tom & Jerry'])(
		'opens %j in the visual editor',
		(text) => {
			expect(plainLineStarts(text, INLINE)).toBe(text);
			expect(canEditVisually(text, INLINE)).toBe(true);
		}
	);
});
