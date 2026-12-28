/**
 * Pictures deleted from the gallery on this page. „Vrátit“ puts one back into the course, and
 * then the server is asked to put it back too: otherwise its file would go for good later.
 * Undo does not outlive the page, so neither does this.
 */
import { restoreImage } from '$lib/api/images';

const deleted = new Set<string>();

export function pictureDeleted(id: string) {
	deleted.add(id);
}

/** Called after an undo or redo, and when the connection is back, with the course as it is now. */
export async function restoreShown(course: unknown): Promise<void> {
	if (deleted.size === 0) return;
	const text = JSON.stringify(course);
	await Promise.all(
		[...deleted]
			.filter((id) => text.includes(id) || text.includes(encodeURIComponent(id)))
			.map(async (id) => {
				deleted.delete(id);
				// Failed (offline, say): the next call asks again.
				await restoreImage(id).catch(() => deleted.add(id));
			})
	);
}
