import { expect, openEditor, test, type Page } from './fixtures';

/**
 * Tables in the visual text editor. What a cell can hold on screen is what a Markdown
 * table can hold, so nothing a teacher sees in one is lost when it is saved.
 */

const text = (page: Page) => page.locator('.rich-content').first();
const toolbar = (page: Page) => page.getByRole('toolbar', { name: 'Formátování textu' });
const cells = (page: Page) => text(page).locator('th, td');

async function insertTable(page: Page) {
	await text(page).click();
	await toolbar(page).getByRole('button', { name: 'Tabulka' }).click();
	await page.getByRole('menuitem', { name: '2 sloupce, 3 řádky' }).click();
	await expect(cells(page)).toHaveCount(6);
}

/** What the field stores, read through its own source view. */
async function markdownOf(page: Page): Promise<string> {
	await toolbar(page).getByRole('button', { name: 'Další formátování' }).click();
	await page.getByRole('menuitem', { name: 'Upravit jako text (Markdown)' }).click();
	const source = page.locator('[data-source] .cm-content').first();
	await expect(source).toBeVisible();
	return (await source.locator('.cm-line').allTextContents()).join('\n');
}

async function pasteHtml(page: Page, html: string) {
	await page.evaluate((value) => {
		const transfer = new DataTransfer();
		transfer.setData('text/html', value);
		document.activeElement!.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
		);
	}, html);
}

test.beforeEach(async ({ page }) => {
	await openEditor(page);
});

test('Tab and Enter move between cells, and Enter leaves the last row', async ({ page }) => {
	await insertTable(page);
	await page.keyboard.type('a');
	await page.keyboard.press('Tab');
	await page.keyboard.type('b');
	await page.keyboard.press('Enter');
	await page.keyboard.type('- 1');
	await page.keyboard.press('Shift+Enter');
	await page.keyboard.type('$|x|$');
	await page.keyboard.press('Enter');
	await page.keyboard.type('pod tabulkou');
	expect(await markdownOf(page)).toBe(
		'| a | b |\n| --- | --- |\n|  | \\- 1 |\n|  | $\\|x\\|$ |\n\npod tabulkou'
	);
	// Read back, the formula is whole.
	await page.getByRole('button', { name: 'Upravit vizuálně' }).click();
	await expect(cells(page).nth(5).locator('.math')).toHaveAttribute('aria-label', 'Vzorec |x|');
});

test('what a cell cannot hold is not offered in one', async ({ page }) => {
	await insertTable(page);
	for (const name of ['Nadpis', 'Seznam', 'Citace'])
		await expect(toolbar(page).getByRole('button', { name })).toBeDisabled();
	await expect(toolbar(page).getByRole('button', { name: 'Tučně' })).toBeEnabled();
});

test('a list pasted into a cell becomes one line, in that cell', async ({ page }) => {
	await insertTable(page);
	await pasteHtml(page, '<p>Zvířata:</p><ul><li><b>pes</b></li><li>kočka</li></ul>');
	await expect(cells(page)).toHaveCount(6);
	await expect(cells(page).first()).toHaveText('Zvířata: pes kočka');
	await expect(cells(page).first().locator('strong')).toHaveText('pes');
	await page.keyboard.press('Enter');
	await pasteHtml(page, '<p>X</p><p>Y</p>');
	await expect(cells(page)).toHaveCount(6);
	await expect(cells(page).nth(2)).toHaveText('X Y');
});

test('cells copied in a table are pasted as cells', async ({ page }) => {
	await pasteTable(page, 'ab', 'cd', 'ef');
	await cells(page).first().click();
	await cells(page)
		.nth(3)
		.click({ modifiers: ['Shift'] });
	await expect(text(page).locator('.selectedCell')).toHaveCount(4);
	const html = await text(page).evaluate((el) => {
		const transfer = new DataTransfer();
		el.dispatchEvent(
			new ClipboardEvent('copy', { clipboardData: transfer, bubbles: true, cancelable: true })
		);
		return transfer.getData('text/html');
	});
	await cells(page).nth(2).click();
	await pasteHtml(page, html);
	await expect.poll(() => shown(page)).toEqual(['ab', 'ab', 'cd']);
});

test('a dash typed for an empty value stays in its cell', async ({ page }) => {
	await insertTable(page);
	await page.keyboard.type('a');
	await page.keyboard.press('Enter');
	await page.keyboard.type('--- x');
	await expect(text(page).locator('table')).toHaveCount(1);
	await expect(cells(page).nth(2)).toHaveText('--- x');
	// Outside a table it still draws a line.
	await page.keyboard.press('Enter');
	await page.keyboard.press('Enter');
	await page.keyboard.type('---');
	await expect(text(page).locator('hr')).toHaveCount(1);
});

test('paragraphs dropped anywhere in a cell become one line there', async ({ page }) => {
	const drop = (at: 'middle' | 'start' | 'end') =>
		cells(page)
			.nth(3)
			.evaluate((cell, at) => {
				const transfer = new DataTransfer();
				transfer.setData('text/html', '<p>X</p><p>Y</p>');
				const box = cell.getBoundingClientRect();
				const part = { start: 2, middle: 0, end: -2 }[at];
				const along = (from: number, size: number) =>
					part === 0 ? from + size / 2 : part > 0 ? from + part : from + size + part;
				cell.dispatchEvent(
					new DragEvent('drop', {
						dataTransfer: transfer,
						clientX: along(box.x, box.width),
						clientY: along(box.y, box.height),
						bubbles: true,
						cancelable: true
					})
				);
			}, at);
	await pasteTable(page, 'ab', 'cd', 'ef');
	await cells(page).first().click();
	// The edges are the cell's padding, beside its text.
	await drop('start');
	await expect.poll(() => shown(page)).toEqual(['ab', 'cX Yd', 'ef']);
	// What was dropped is selected: typing replaces it.
	await page.keyboard.type('1');
	await expect.poll(() => shown(page)).toEqual(['ab', 'c1d', 'ef']);
	await drop('end');
	await expect.poll(() => shown(page)).toEqual(['ab', 'c1dX Y', 'ef']);
	await drop('middle');
	await expect(cells(page)).toHaveCount(6);
});

test('a pasted table keeps its columns where cells were merged or held a list', async ({
	page
}) => {
	await text(page).click();
	await pasteHtml(
		page,
		`<table><tr><td>A</td><td>B</td><td>C</td></tr>
		<tr><td colspan="2">AB</td><td>c1<br>c2</td></tr>
		<tr><td rowspan="2"><p>x</p><p>y</p></td><td>b</td><td><ul><li>1</li><li>2</li></ul></td></tr>
		<tr><td>b2</td><td>c3</td></tr></table>`
	);
	await expect(text(page).locator('th')).toHaveText(['A', 'B', 'C']);
	expect(await markdownOf(page)).toBe(
		'| A | B | C |\n| --- | --- | --- |\n| AB |  | c1 c2 |\n| x y | b | 1 2 |\n|  | b2 | c3 |'
	);
});

/** A table of the given rows, put in through the Markdown a teacher could paste. */
async function pasteTable(page: Page, ...rows: string[]) {
	const line = (row: string) => `| ${row.split('').join(' | ')} |`;
	const [head, ...body] = rows;
	const divider = `|${' --- |'.repeat(head.length)}`;
	await text(page).click();
	await page.evaluate(
		(value) => {
			const transfer = new DataTransfer();
			transfer.setData('text/plain', value);
			document.activeElement!.dispatchEvent(
				new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
			);
		},
		[line(head), divider, ...body.map(line)].join('\n')
	);
	await expect(cells(page)).toHaveCount(rows.join('').length);
}
/** The table on screen, row by row: `['ab', 'cd']`. */
const shown = (page: Page) =>
	text(page)
		.locator('tr')
		.evaluateAll((rows) =>
			rows.map((row) => [...(row as HTMLTableRowElement).cells].map((c) => c.textContent).join(''))
		);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('the size of a new table is picked on a grid, by keyboard too', async ({ page }) => {
	await text(page).click();
	await toolbar(page).getByRole('button', { name: 'Tabulka' }).click();
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await expect(text(page).locator('th')).toHaveCount(3);
	await expect(text(page).locator('td')).toHaveCount(3);
	await page.keyboard.type('první');
	await expect(cells(page).first()).toHaveText('první');
	await expect(toolbar(page).getByRole('button', { name: 'Tabulka' })).toBeDisabled();
});

test('a + on the edge adds a row or a column, and typing goes on in it', async ({ page }) => {
	await pasteTable(page, 'ab', 'cd');
	await cells(page).first().click();
	await button(page, 'Přidat sloupec').click();
	await page.keyboard.type('X');
	await expect.poll(() => shown(page)).toEqual(['abX', 'cd']);
	await button(page, 'Přidat řádek').click();
	await page.keyboard.type('Y');
	await expect.poll(() => shown(page)).toEqual(['abX', 'cd', 'Y']);
	// The typing and the new row are undo steps of their own.
	await page.keyboard.press('Control+z');
	await expect.poll(() => shown(page)).toEqual(['abX', 'cd', '']);
	await page.keyboard.press('Control+z');
	await expect.poll(() => shown(page)).toEqual(['abX', 'cd']);
});

test('the + stays in reach on a table taller and wider than the field', async ({ page }) => {
	await pasteTable(page, 'ab', 'cd');
	await cells(page).first().click();
	for (let i = 0; i < 9; i++) {
		await button(page, 'Přidat sloupec').click();
		await page.keyboard.type('sloupec');
	}
	for (let i = 0; i < 24; i++) await button(page, 'Přidat řádek').click();
	await expect(cells(page)).toHaveCount(11 * 26);
	const last = (await text(page).locator('tr').last().boundingBox())!;
	const add = (await button(page, 'Přidat řádek').boundingBox())!;
	expect(add.y).toBeGreaterThanOrEqual(last.y + last.height);
});

test('the handles act on the row and column under the pointer', async ({ page }) => {
	await pasteTable(page, 'ab', 'cd', 'ef');
	await cells(page).first().click();
	await expect(button(page, 'Řádek 1')).toBeVisible();
	await cells(page).nth(3).hover();
	await button(page, 'Řádek 2').click();
	await page.getByRole('menuitem', { name: 'Vložit řádek nad' }).click();
	await page.keyboard.type('X');
	await expect.poll(() => shown(page)).toEqual(['ab', 'X', 'cd', 'ef']);
	await cells(page).nth(1).hover();
	await button(page, 'Sloupec 2').click();
	await page.getByRole('menuitem', { name: 'Smazat sloupec' }).click();
	await expect.poll(() => shown(page)).toEqual(['a', 'X', 'c', 'e']);
	await button(page, 'Sloupec 1').click();
	await expect(page.getByRole('menuitem', { name: 'Smazat sloupec' })).toHaveCount(0);
	await page.getByRole('menuitem', { name: 'Smazat tabulku' }).click();
	await expect(cells(page)).toHaveCount(0);
	await expect(button(page, 'Přidat řádek')).toHaveCount(0);
	await page.keyboard.press('Control+z');
	await expect.poll(() => shown(page)).toEqual(['a', 'X', 'c', 'e']);
});

test('dragging a handle moves the row or the column; Escape puts it back', async ({ page }) => {
	await pasteTable(page, 'abc', 'def', 'ghi');
	await cells(page).first().click();
	const drag = async (handle: string, onto: number, release = true) => {
		const from = (await button(page, handle).boundingBox())!;
		const to = (await cells(page).nth(onto).boundingBox())!;
		const x = from.x + from.width / 2;
		const y = from.y + from.height / 2;
		const row = handle.startsWith('Řádek');
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x + (row ? 0 : 8), y + (row ? 8 : 0));
		await page.mouse.move(row ? x : to.x + to.width / 2 + 4, row ? to.y + to.height / 2 + 4 : y);
		await expect(text(page).locator('.carried')).toHaveCount(3);
		if (release) await page.mouse.up();
	};
	await drag('Řádek 1', 6);
	await expect.poll(() => shown(page)).toEqual(['def', 'ghi', 'abc']);
	await expect(text(page).locator('th')).toHaveText(['d', 'e', 'f']);
	// The release is not a click: no menu opened.
	await expect(page.getByRole('menu')).toHaveCount(0);
	await cells(page).first().hover();
	await drag('Sloupec 1', 1);
	await expect.poll(() => shown(page)).toEqual(['edf', 'hgi', 'bac']);
	await cells(page).first().hover();
	await drag('Sloupec 1', 2, false);
	await page.keyboard.press('Escape');
	await page.mouse.up();
	await expect(text(page).locator('.carried')).toHaveCount(0);
	await expect.poll(() => shown(page)).toEqual(['edf', 'hgi', 'bac']);
	expect(await markdownOf(page)).toBe(
		'| e | d | f |\n| --- | --- | --- |\n| h | g | i |\n| b | a | c |'
	);
});

test('an undo while a row is carried ends the drag', async ({ page }) => {
	await pasteTable(page, 'ab', 'cd', 'ef');
	// Leaving the field ends the undo step of the paste.
	await page.getByRole('heading', { level: 1 }).click();
	await cells(page).first().click();
	await page.keyboard.press('End');
	await page.keyboard.type('X');
	const handle = (await button(page, 'Řádek 1').boundingBox())!;
	const x = handle.x + handle.width / 2;
	const y = handle.y + handle.height / 2;
	await page.mouse.move(x, y);
	await page.mouse.down();
	await page.mouse.move(x, y + 30);
	await expect(text(page).locator('.carried')).toHaveCount(2);
	await page.keyboard.press('Control+z');
	await page.mouse.move(x, y + 60);
	await expect(text(page).locator('.carried')).toHaveCount(0);
	await page.mouse.up();
	await expect.poll(() => shown(page)).toEqual(['ab', 'cd', 'ef']);
});

test('a menu goes with its handle when the row scrolls out of sight', async ({ page }) => {
	await pasteTable(page, ...Array.from({ length: 30 }, () => 'ab'));
	await cells(page).first().click();
	await button(page, 'Řádek 1').click();
	await expect(page.getByRole('menuitem', { name: 'Smazat řádek' })).toBeVisible();
	await text(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
	await expect(page.getByRole('menuitem', { name: 'Smazat řádek' })).toHaveCount(0);
	await text(page).evaluate((el) => (el.scrollTop = 0));
	await cells(page).first().click();
	await expect(button(page, 'Řádek 1')).toBeVisible();
	await expect(page.getByRole('menu')).toHaveCount(0);
});
