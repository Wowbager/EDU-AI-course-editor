import { readFileSync } from 'node:fs';
import { expect, openEditor, test, type Page } from './fixtures';

/**
 * What the editor says stays where it belongs: a notice with the page or the dialog that
 * raised it, a field's own line and its picture with the card they are about. Which
 * place draws a notice, in any order of dialogs, is `state/notice.test.ts`; here is that
 * the dialogs and the fields are wired to it.
 */

const fixture = readFileSync(
	new URL('../src/lib/domain/__tests__/fixtures/corpus/zlomky-5-trida.json', import.meta.url),
	'utf8'
);
const PNG =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const toast = (page: Page) => page.locator('.toast');
const lessons = (page: Page) => page.locator('.tree-lesson > button.lesson');
const cards = (page: Page) => page.locator('.cards > li');
const text = (page: Page) => page.locator('main .rich-content').first();
const pictures = (page: Page) => text(page).locator('img:not(.ProseMirror-separator)');

test.beforeEach(async ({ page }) => {
	await openEditor(page);
	await page.setInputFiles('input[type=file]', {
		name: 'zlomky.json',
		mimeType: 'application/json',
		buffer: Buffer.from(fixture)
	});
	await expect(lessons(page)).toHaveCount(5);
});

async function deleteSecondLesson(page: Page) {
	await lessons(page).nth(1).hover();
	await page.getByRole('button', { name: 'Nastavení lekce Porovnávání zlomků' }).click();
	await page.getByRole('button', { name: 'Smazat lekci' }).click();
	await page.getByRole('button', { name: 'Opravdu smazat lekci? Klikni znovu' }).click();
	await expect(toast(page)).toContainText('Lekce smazána');
}

async function pastePictures(page: Page, count: number, field = text(page)) {
	await field.click();
	await field.evaluate(
		(element, { count, png }) => {
			const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
			const clipboardData = new DataTransfer();
			for (let i = 0; i < count; i++)
				clipboardData.items.add(new File([bytes], `${i}.png`, { type: 'image/png' }));
			element.dispatchEvent(
				new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
			);
		},
		{ count, png: PNG }
	);
}

/** Hold the upload until the returned function is called. */
async function holdUpload(page: Page) {
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/images/upload', async (route) => {
		await held;
		await route.continue();
	});
	return release;
}

test('a notice waits under a dialog that has nothing to do with it, and comes back', async ({
	page
}) => {
	await deleteSecondLesson(page);
	// One dialog with a place for notices and one that used to swallow them.
	for (const [open, name] of [
		['Nastavení karty', 'Nastavení karty'],
		[/Stáhnout/, /kurz/]
	] as const) {
		const button =
			typeof open === 'string'
				? page.locator('main').getByRole('button', { name: open, exact: true })
				: page.getByRole('button', { name: open }).first();
		await button.click();
		const dialog = page.getByRole('dialog', { name });
		await expect(dialog).toBeVisible();
		await expect(toast(page)).toHaveCount(0);
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(toast(page)).toContainText('Lekce smazána');
	}
	await toast(page).getByRole('button', { name: 'Vrátit zpět' }).click();
	await expect(lessons(page)).toHaveCount(5);
});

test('a notice about one course does not stay over another', async ({ page }) => {
	await deleteSecondLesson(page);
	await page.getByRole('button', { name: /kurzy/i }).first().click();
	await page
		.getByRole('button', { name: /Nový kurz/ })
		.last()
		.click();
	await expect(lessons(page)).toHaveCount(1);
	await expect(toast(page)).toHaveCount(0);
});

test("a field's own line does not go on under the next card", async ({ page }) => {
	await cards(page).nth(0).click();
	await pastePictures(page, 2);
	const line = page.locator('main').getByText('Vyber jen jeden obrázek.');
	await expect(line).toBeVisible();
	await cards(page).nth(1).click();
	await expect(text(page)).toContainText('Každý zlomek se skládá');
	await expect(line).toHaveCount(0);
});

test('a picture whose upload ends after the card was left goes into that card', async ({
	page
}) => {
	const release = await holdUpload(page);
	await cards(page).nth(0).click();
	await pastePictures(page, 1);
	await expect(page.locator('main').getByText('Nahrávám obrázek…')).toBeVisible();
	await cards(page).nth(1).click();
	await expect(text(page)).toContainText('Každý zlomek se skládá');
	const done = page.waitForResponse('**/images/upload');
	release();
	await done;
	// The teacher stays on the card they went to, and it gets no picture.
	await cards(page).nth(0).click();
	await expect(pictures(page)).toHaveCount(1);
	await expect(pictures(page)).toHaveAttribute('src', /\/images\/file\//);
	await cards(page).nth(1).click();
	await expect(text(page)).toContainText('Každý zlomek se skládá');
	await expect(pictures(page)).toHaveCount(0);
});

test("a picture pasted into the card's own hint gets there after the dialog is closed", async ({
	page
}) => {
	const release = await holdUpload(page);
	await cards(page).nth(0).click();
	const settings = page
		.locator('main')
		.getByRole('button', { name: 'Nastavení karty', exact: true });
	const dialog = page.getByRole('dialog', { name: 'Nastavení karty' });
	const hint = dialog.locator('.rich-content').first();
	await settings.click();
	await dialog.getByText('Nápověda pro celou kartu').click();
	await pastePictures(page, 1, hint);
	await expect(dialog.getByText('Nahrávám obrázek…')).toBeVisible();
	await dialog.getByRole('button', { name: 'Hotovo' }).click();
	await expect(dialog).toHaveCount(0);
	const done = page.waitForResponse('**/images/upload');
	release();
	await done;
	await settings.click();
	if (!(await hint.isVisible())) await dialog.getByText('Nápověda pro celou kartu').click();
	await expect(hint.locator('img:not(.ProseMirror-separator)')).toHaveCount(1);
});

test('an upload that fails after the card was left is still said', async ({ page }) => {
	let release = () => {};
	const held = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/images/upload', async (route) => {
		await held;
		await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
	});
	await cards(page).nth(0).click();
	await pastePictures(page, 1);
	await cards(page).nth(1).click();
	await expect(text(page)).toContainText('Každý zlomek se skládá');
	release();
	await expect(toast(page)).toContainText('Obrázek se do textu nevložil. Nahrání se nepovedlo.');
});

for (const kind of ['a plain field', 'a formatted text', 'the source view'] as const) {
	test(`typing in ${kind} goes on as one undo step when another card's picture arrives`, async ({
		page
	}) => {
		const release = await holdUpload(page);
		await cards(page).nth(0).click();
		await pastePictures(page, 1);
		await cards(page).nth(1).click();
		await expect(text(page)).toContainText('Každý zlomek se skládá');
		const field =
			kind === 'a plain field'
				? page.getByRole('textbox', { name: 'Název karty' })
				: kind === 'a formatted text'
					? text(page)
					: page.locator('main [data-source] .cm-content').first();
		if (kind === 'the source view') {
			await text(page).click();
			await page.getByRole('button', { name: 'Další formátování' }).click();
			await page.getByRole('menuitem', { name: 'Upravit jako text (Markdown)' }).click();
		}
		await field.click();
		await page.keyboard.press('Control+End');
		await page.keyboard.type('Před');
		release();
		// Nothing on this card shows it: the picture is in the course once the draft has it.
		await page.waitForFunction(() =>
			Object.values(localStorage).some(
				(draft) => draft.includes('![](') && draft.includes('/images/file/')
			)
		);
		await page.keyboard.type('Potom');
		const written = () =>
			field.evaluate((e) => (e instanceof HTMLInputElement ? e.value : (e.textContent ?? '')));
		await expect.poll(written).toContain('PředPotom');
		await page.keyboard.press('Control+z');
		await expect.poll(written).not.toContain('Po');
		// One step took back all that was typed since, and nothing before it.
		expect(await written()).toMatch(/Před$/);
	});
}

test('duplicating the open card from its menu keeps the keyboard in the list', async ({ page }) => {
	await cards(page).nth(0).click();
	await page.getByRole('button', { name: 'Další akce s kartou' }).click();
	await page.getByRole('menuitem', { name: /^Duplikovat/ }).click();
	await expect(cards(page)).toHaveCount(6);
	await expect(page.locator('.tree-card.selected')).toBeFocused();
});
