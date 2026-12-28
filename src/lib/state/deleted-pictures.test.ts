import { expect, it, vi } from 'vitest';

const restoreImage = vi.hoisted(() => vi.fn(async (_id: string) => {}));
vi.mock('$lib/api/images', () => ({ restoreImage }));

import { pictureDeleted, restoreShown } from './deleted-pictures';

it('a deleted picture is asked back once the course shows it again, and again if that failed', async () => {
	pictureDeleted('a.png');
	pictureDeleted('b.png');
	await restoreShown({ text: 'nic' });
	expect(restoreImage).not.toHaveBeenCalled();
	restoreImage.mockRejectedValueOnce(new Error('offline'));
	await restoreShown({ image: '/images/file/a.png' });
	await restoreShown({ image: '/images/file/a.png' });
	await restoreShown({ image: '/images/file/a.png' });
	expect(restoreImage.mock.calls).toEqual([['a.png'], ['a.png']]);
});
