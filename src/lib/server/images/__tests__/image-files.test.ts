/**
 * Unit tests for ImageFiles.
 *
 * Uses a real temp directory (os.tmpdir()) so the atomic-write logic runs against
 * a real filesystem — the same approach as `version-files.test.ts`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
	ImageFiles,
	ImageError,
	MAX_IMAGE_BYTES,
	MAX_IMAGES_PER_OWNER,
	TRASH_DAYS
} from '../files';

const FAKE_OWNER = 'ws_' + '0'.repeat(64);
const PNG_1PX = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
	0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
	0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
	0x00, 0x00, 0x02, 0x00, 0x01, 0xe2, 0x21, 0xbc, 0x33, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
	0x44, 0xae, 0x42, 0x60, 0x82
]);

let dir: string;
let store: ImageFiles;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), 'image-files-test-'));
	store = new ImageFiles(dir);
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('ImageFiles', () => {
	describe('list', () => {
		it('returns an empty items array when no images have been uploaded', async () => {
			const result = await store.list(FAKE_OWNER);
			expect(result.items).toEqual([]);
		});
	});

	describe('upload', () => {
		it('stores an image and returns metadata with a URL', async () => {
			const meta = await store.upload(FAKE_OWNER, PNG_1PX, 'test.png', 'image/png');
			expect(meta.name).toBe('test.png');
			expect(meta.url).toMatch(/^\/images\/file\//);
			expect(meta.size).toBe(PNG_1PX.byteLength);
			expect(meta.mimeType).toBe('image/png');
			expect(meta.uploadedAt).toBeTruthy();
		});

		it('appears in the list after upload', async () => {
			await store.upload(FAKE_OWNER, PNG_1PX, 'a.png', 'image/png');
			const { items } = await store.list(FAKE_OWNER);
			expect(items).toHaveLength(1);
			expect(items[0].name).toBe('a.png');
		});

		it('prepends new uploads (most recent first)', async () => {
			await store.upload(FAKE_OWNER, PNG_1PX, 'first.png', 'image/png');
			await store.upload(FAKE_OWNER, PNG_1PX, 'second.png', 'image/png');
			const { items } = await store.list(FAKE_OWNER);
			expect(items[0].name).toBe('second.png');
			expect(items[1].name).toBe('first.png');
		});

		it('rejects an unsupported MIME type with a 415 error', async () => {
			await expect(
				store.upload(FAKE_OWNER, PNG_1PX, 'doc.pdf', 'application/pdf')
			).rejects.toMatchObject({ status: 415 });
		});

		it('keeps a picture as what its bytes are, and refuses what is no picture', async () => {
			const asJpeg = await store.upload(FAKE_OWNER, PNG_1PX, 'photo.jpg', 'image/jpeg');
			expect(asJpeg.mimeType).toBe('image/png');
			expect(asJpeg.id).toMatch(/\.png$/);
			const page = new TextEncoder().encode('<html><script>alert(1)</script></html>');
			await expect(store.upload(FAKE_OWNER, page, 'x.png', 'image/png')).rejects.toMatchObject({
				status: 415
			});
			const svg = new TextEncoder().encode(
				'<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'
			);
			await expect(store.upload(FAKE_OWNER, svg, 'x.svg', 'image/svg+xml')).rejects.toMatchObject({
				status: 415
			});
			await expect(store.upload(FAKE_OWNER, svg, 'x.png', 'image/png')).rejects.toMatchObject({
				status: 415
			});
		});

		it('rejects a file that exceeds the size cap with a 413 error', async () => {
			const tooBig = new Uint8Array(MAX_IMAGE_BYTES + 1);
			await expect(store.upload(FAKE_OWNER, tooBig, 'big.png', 'image/png')).rejects.toMatchObject({
				status: 413
			});
		});

		it('rejects when the per-owner count is at the maximum (429)', async () => {
			// Patch the constant with a tiny limit to avoid actually uploading 500 files.
			const tinyStore = new (class extends ImageFiles {
				async upload(owner: string, bytes: Uint8Array, name: string, mime: string) {
					// Fill the index to the limit without touching disk.
					const fakeItems = Array.from({ length: MAX_IMAGES_PER_OWNER }, (_, i) => ({
						id: `${i}.png`,
						name: `${i}.png`,
						url: `/images/file/${i}.png`,
						size: 1,
						uploadedAt: new Date().toISOString(),
						mimeType: 'image/png'
					}));
					// Write the fake index then call the real upload.
					const { writeFile, mkdir } = await import('node:fs/promises');
					const { join: j } = await import('node:path');
					const imgDir = j(dir, 'owners', owner, 'images');
					await mkdir(imgDir, { recursive: true });
					await writeFile(j(imgDir, 'index.json'), JSON.stringify({ items: fakeItems }));
					return super.upload(owner, bytes, name, mime);
				}
			})(dir);

			await expect(
				tinyStore.upload(FAKE_OWNER, PNG_1PX, 'over.png', 'image/png')
			).rejects.toMatchObject({ status: 429 });
		});

		it('sanitises a dangerous filename', async () => {
			const meta = await store.upload(FAKE_OWNER, PNG_1PX, '../../../etc/passwd', 'image/png');
			expect(meta.name).not.toContain('..');
			expect(meta.name).not.toContain('/');
		});
	});

	describe('delete', () => {
		const later = (days: number) =>
			vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + days * 86_400_000 });
		afterEach(() => vi.useRealTimers());

		it('takes the image out of the gallery; its file stays, so Ctrl+Z still shows it', async () => {
			const meta = await store.upload(FAKE_OWNER, PNG_1PX, 'to-delete.png', 'image/png');
			const servedBefore = await store.serveFile(meta.id);
			expect(servedBefore).not.toBeNull();

			const deleted = await store.delete(FAKE_OWNER, meta.id);
			expect(deleted).toBe(true);

			const { items } = await store.list(FAKE_OWNER);
			expect(items).toHaveLength(0);

			const served = await store.serveFile(meta.id);
			expect(served).not.toBeNull();
			served!.stream.destroy();
			servedBefore!.stream.destroy();
		});

		it('removes the file with the next upload once its time is up, not before', async () => {
			const meta = await store.upload(FAKE_OWNER, PNG_1PX, 'old.png', 'image/png');
			await store.delete(FAKE_OWNER, meta.id);
			later(TRASH_DAYS - 1);
			await store.upload(FAKE_OWNER, PNG_1PX, 'a.png', 'image/png');
			expect(await store.picture(meta.id)).not.toBeNull();
			later(2);
			await store.upload(FAKE_OWNER, PNG_1PX, 'b.png', 'image/png');
			expect(await store.picture(meta.id)).toBeNull();
			expect((await store.list(FAKE_OWNER)).items).toHaveLength(2);
		});

		it('a restored image is in the gallery again and outlives the trash', async () => {
			const meta = await store.upload(FAKE_OWNER, PNG_1PX, 'back.png', 'image/png');
			await store.delete(FAKE_OWNER, meta.id);
			expect(await store.restore(FAKE_OWNER, meta.id)).toBe(true);
			expect(await store.restore(FAKE_OWNER, meta.id)).toBe(false);
			expect((await store.list(FAKE_OWNER)).items).toEqual([meta]);
			later(TRASH_DAYS + 1);
			await store.upload(FAKE_OWNER, PNG_1PX, 'a.png', 'image/png');
			expect(await store.picture(meta.id)).not.toBeNull();
		});

		it('keeps the file for as long as a saved version shows it', async () => {
			const versioned = new ImageFiles(dir, async () => true);
			const meta = await versioned.upload(FAKE_OWNER, PNG_1PX, 'used.png', 'image/png');
			await versioned.delete(FAKE_OWNER, meta.id);
			later(TRASH_DAYS + 1);
			await versioned.upload(FAKE_OWNER, PNG_1PX, 'a.png', 'image/png');
			expect(await versioned.picture(meta.id)).not.toBeNull();
		});

		it('returns false when deleting a nonexistent image id', async () => {
			const fakeUuid = '00000000-0000-0000-0000-000000000000.png';
			const result = await store.delete(FAKE_OWNER, fakeUuid);
			expect(result).toBe(false);
		});

		it('returns false for an invalid id', async () => {
			const result = await store.delete(FAKE_OWNER, '../../../etc/passwd');
			expect(result).toBe(false);
		});
	});

	describe('serveFile', () => {
		it('returns the file stream for an uploaded image', async () => {
			const meta = await store.upload(FAKE_OWNER, PNG_1PX, 'serve.png', 'image/png');
			const served = await store.serveFile(meta.id);
			expect(served).not.toBeNull();
			expect(served!.contentType).toBe('image/png');
			// Read the stream to verify content
			const chunks: Uint8Array[] = [];
			for await (const chunk of served!.stream) {
				chunks.push(chunk as Uint8Array);
			}
			const bytes = Buffer.concat(chunks);
			expect(bytes).toEqual(Buffer.from(PNG_1PX));
		});

		it('returns null for an unknown id', async () => {
			const result = await store.serveFile('nonexistent-id');
			expect(result).toBeNull();
		});

		it('returns null for a path-traversal id attempt', async () => {
			const result = await store.serveFile('../../../etc/passwd');
			expect(result).toBeNull();
		});
	});

	describe('ImageError', () => {
		it('carries the HTTP status', () => {
			const e = new ImageError(400, 'test');
			expect(e.status).toBe(400);
			expect(e.message).toBe('test');
		});
	});
});
