import { cardMenu, expect, test, openEditor, openMenu } from './fixtures';

const COURSE = 'src/lib/domain/__tests__/fixtures/corpus/zlomky-5-trida.json';

test.beforeEach(async ({ page }) => {
	await openEditor(page);
	await page.setInputFiles('input[type=file]', COURSE);
	await expect(page.locator('.tree-card').first()).toBeVisible();
});

test('removing a step or an answer offers "Vrátit zpět", like removing a card', async ({
	page
}) => {
	await page.locator('.tree-card').nth(1).click();
	const del = page.getByRole('button', { name: 'Smazat krok' });
	await expect(del).toHaveCount(3);
	await del.last().click();
	const toast = page.locator('.toast');
	await expect(toast).toContainText('Krok smazán.');
	await expect(del).toHaveCount(2);
	await toast.getByRole('button', { name: 'Vrátit zpět' }).click();
	await expect(del).toHaveCount(3);

	await page.locator('.tree-card').nth(2).click();
	const answer = page.getByRole('button', { name: /^Smazat odpověď/ });
	const before = await answer.count();
	await answer.first().click();
	await expect(toast).toContainText('Odpověď smazána.');
	await expect(answer).toHaveCount(before - 1);
	await toast.getByRole('button', { name: 'Vrátit zpět' }).click();
	await expect(answer).toHaveCount(before);
});

test('a card, a step and a lesson move without dragging', async ({ page }) => {
	const snippets = page.locator('.tree-card .snippet');
	await page.locator('.tree-card').nth(1).click();
	const second = await snippets.nth(1).innerText();
	let menu = await cardMenu(page);
	await menu.getByRole('menuitem', { name: 'Posunout nahoru' }).click();
	await expect(snippets.nth(0)).toHaveText(second);
	// At the top it cannot go further up.
	menu = await cardMenu(page);
	await expect(menu.getByRole('menuitem', { name: 'Posunout nahoru' })).toBeDisabled();
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();

	// A step: the handle answers the arrow keys, the menu has the same two actions.
	const grips = page.getByRole('button', { name: /^Přesunout krok/ });
	// Compared by content: the header's "Krok N" follows the position, as it should.
	const content = (i: number) =>
		page
			.getByRole('group', { name: /^Obsah kroku/ })
			.nth(i)
			.getByRole('textbox')
			.first();
	const firstText = (await content(0).textContent()) ?? '';
	await grips.first().focus();
	await page.keyboard.press('ArrowDown');
	await expect(content(1)).toHaveText(firstText);
	const stepMenu = page.getByRole('menu', { name: 'Další akce s krokem', exact: true });
	await openMenu(
		page,
		page.getByRole('button', { name: 'Další akce s krokem' }).first(),
		'Další akce s krokem',
		stepMenu.getByRole('menuitem', { name: 'Posunout nahoru' })
	);
	await expect(stepMenu.getByRole('menuitem', { name: 'Posunout nahoru' })).toBeDisabled();
	await page.keyboard.press('Escape');

	// A lesson, from the keyboard: the list's own keyboard drag. Space picks the lesson
	// up, an arrow moves it, Space puts it down. Its settings no longer move it.
	const names = page.locator('.tree-lesson > button.lesson .name');
	const firstLesson = await names.nth(0).innerText();
	await page.locator('li.tree-lesson').first().focus();
	await page.keyboard.press('Space');
	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Space');
	await expect(names.nth(1)).toHaveText(firstLesson);
});

test('a new lesson opens with its name selected, so typing renames it', async ({ page }) => {
	await page.getByRole('button', { name: 'Nová lekce' }).click();
	const dialog = page.getByRole('dialog', { name: 'Nastavení lekce' });
	await expect(dialog.getByRole('textbox').first()).toBeFocused();
	await page.keyboard.type('Moje lekce');
	await dialog.getByRole('button', { name: 'Hotovo' }).click();
	await expect(page.locator('.tree-lesson > button.lesson .name').last()).toHaveText('Moje lekce');
});

test('a card keeps the full width for its name while its actions show', async ({ page }) => {
	const row = page.locator('.tree-row').nth(1);
	const name = row.locator('.snippet');
	const actions = row.getByRole('group', { name: 'Akce 2. karty' });
	const text = () =>
		name.evaluate((el) => el.clientWidth - parseFloat(getComputedStyle(el).paddingRight));
	const full = await text();
	await row.locator('.tree-card').click();
	await expect(row).toHaveClass(/selected/);
	await expect(actions).toBeVisible();
	expect(await text()).toBe(full);
	// The buttons are under the name, not over its end.
	const [above, below] = [await name.boundingBox(), await actions.boundingBox()];
	expect(below!.y).toBeGreaterThanOrEqual(above!.y + above!.height - 1);
});

test('the button that folds the lesson panel is beside the course, not over it', async ({
	page
}) => {
	const course = await page.locator('button.course').boundingBox();
	const toggle = await page.getByRole('button', { name: 'Sbalit panel lekcí' }).boundingBox();
	expect(toggle!.x).toBeGreaterThanOrEqual(course!.x + course!.width);
});
