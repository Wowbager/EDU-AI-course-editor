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
	await toolbar(page).getByRole('button', { name: 'Další formátování' }).click();
	await page.getByRole('menuitem', { name: 'Tabulka' }).click();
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
