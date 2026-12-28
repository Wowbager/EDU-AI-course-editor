/**
 * Uploaded image storage on the editor's server.
 *
 * Layout under DATA_DIR:
 *
 *     images/<id>                          — the raw files, publicly accessible
 *     owners/<owner>/images/index.json     — owner's gallery index
 *
 * Images are stored in the public images directory so they can be loaded from
 * anywhere (student app, Flutter player, browser <img>, other origins) without
 * authentication. The owner index tracks who uploaded which image for the gallery.
 *
 * This is a temporary backend: when a Cloudflare service takes over, the upload
 * endpoint and this module are swapped out. The client and modal see the same
 * `ImageMeta` shape either way.
 */
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join, extname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { IMAGE_TYPES, MAX_IMAGE_BYTES } from '../../images/limits';
import { sniffImage } from './sniff';
import { disk, DISK_FULL } from '../disk';

export { MAX_IMAGE_BYTES };
/** Per workspace: with pictures of at most 1 MB, about 100 MB at most. */
export const MAX_IMAGES_PER_OWNER = 100;
/**
 * How long a deleted picture's file stays: the teacher's other courses may still show it.
 * After that it goes with the owner's next upload or deletion, unless one of the owner's
 * saved versions has it. „Vrátit“ in the course takes it out of the trash (`restore`).
 */
export const TRASH_DAYS = 30;
/** Deleted pictures kept at once, the oldest going first, so deleting still makes room. */
export const MAX_TRASH_PER_OWNER = 100;

export const ALLOWED_MIME = new Set<string>(IMAGE_TYPES.map((type) => type.mime));

/** Extension to serve back for each MIME type. */
export const MIME_TO_EXT: Record<string, string> = Object.fromEntries(
	IMAGE_TYPES.map((type) => [type.mime, type.ext])
);

export const EXT_TO_MIME: Record<string, string> = {
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.png': 'image/png',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	// Uploaded before SVG was refused: still served, as an untrusted file (`server/untrusted.ts`).
	'.svg': 'image/svg+xml',
	'.avif': 'image/avif',
	'.bmp': 'image/bmp'
};

export class ImageError extends Error {
	constructor(
		readonly status: 400 | 404 | 413 | 415 | 429 | 503 | 507,
		message: string
	) {
		super(message);
	}
}

export interface ImageMeta {
	id: string;
	name: string;
	/** Relative URL path to load the image: `/images/file/<id>` */
	url: string;
	size: number;
	uploadedAt: string;
	mimeType: string;
}

interface ImageIndex {
	items: ImageMeta[];
	/** Taken out of the gallery, their files still served (`TRASH_DAYS`). */
	trash?: (ImageMeta & { deletedAt: string })[];
}

export interface ServedFile {
	/** Readable stream of the file bytes. */
	stream: ReturnType<typeof createReadStream>;
	contentType: string;
	size: number;
}

/** Owner id validation — same pattern as VersionFiles. */
const OWNER_RE = /^ws_[0-9a-f]{64}$|^user_[A-Za-z0-9_-]{1,64}$/;

/** Public image ID validation: UUID with optional sanitized filename slug + extension. */
export const IMAGE_ID_RE = /^[0-9a-f-]{36}(?:-[A-Za-z0-9_-]{1,60})?\.[a-z0-9]{2,5}$/i;

export class ImageFiles {
	#root: string;
	#queues = new Map<string, Promise<unknown>>();

	#inVersion: (owner: string, id: string) => Promise<boolean>;

	constructor(
		root: string,
		/** Whether a saved version of the owner's courses shows the picture. */
		inVersion: (owner: string, id: string) => Promise<boolean> = async () => false
	) {
		this.#root = root;
		this.#inVersion = inVersion;
	}

	/** The trash without what is due to go; the files of those are removed. */
	async #emptied(owner: string, trash: NonNullable<ImageIndex['trash']>) {
		const oldest = Date.now() - TRASH_DAYS * 86_400_000;
		const kept: typeof trash = [];
		// Newest first, as they were added.
		for (const [i, entry] of trash.entries()) {
			const due = i >= MAX_TRASH_PER_OWNER || !(Date.parse(entry.deletedAt) > oldest);
			if (!due || (await this.#inVersion(owner, entry.id))) kept.push(entry);
			else await rm(join(this.#publicDir(), entry.id), { force: true }).catch(() => {});
		}
		return kept;
	}

	#ownerDir(owner: string): string {
		if (!OWNER_RE.test(owner)) throw new ImageError(400, 'Neplatný vlastník.');
		return join(this.#root, 'owners', owner, 'images');
	}

	#publicDir(): string {
		return join(this.#root, 'images');
	}

	/** Run writes for one owner's images serially. */
	#serial<T>(key: string, work: () => Promise<T>): Promise<T> {
		const previous = this.#queues.get(key) ?? Promise.resolve();
		const next = previous.catch(() => {}).then(work);
		this.#queues.set(key, next);
		next
			.finally(() => {
				if (this.#queues.get(key) === next) this.#queues.delete(key);
			})
			.catch(() => {});
		return next;
	}

	/** List all uploaded images for the owner. */
	async list(owner: string): Promise<ImageIndex> {
		const dir = this.#ownerDir(owner);
		const index = await readIndex(dir);
		return index;
	}

	/**
	 * Store one uploaded image.
	 *
	 * Saved in `DATA_DIR/images/<id>` so it is publicly reachable from anywhere.
	 * Indexed under the owner's gallery index.
	 */
	async upload(
		owner: string,
		bytes: Uint8Array,
		originalName: string,
		declaredType: string
	): Promise<ImageMeta> {
		if (!ALLOWED_MIME.has(declaredType)) {
			throw new ImageError(415, `Nepodporovaný typ souboru: ${declaredType}`);
		}
		if (bytes.byteLength > MAX_IMAGE_BYTES) {
			// The editor shrinks a picture before it is sent (`images/shrink.ts`).
			throw new ImageError(413, `Obrázek je větší než ${MAX_IMAGE_BYTES / 1024 / 1024} MB.`);
		}
		// Kept as what the bytes are: a page or a script named `.png` is not a picture.
		const mimeType = sniffImage(bytes);
		if (mimeType === null || !ALLOWED_MIME.has(mimeType)) {
			throw new ImageError(415, `Nepodporovaný typ souboru: ${declaredType}`);
		}

		const ownerDir = this.#ownerDir(owner);
		const publicDir = this.#publicDir();
		return this.#serial(owner, async () => {
			const index = await readIndex(ownerDir);
			if (index.items.length >= MAX_IMAGES_PER_OWNER) {
				throw new ImageError(429, `Galerie je plná (maximum ${MAX_IMAGES_PER_OWNER} obrázků).`);
			}
			// Before the room is measured: a full server is when old files should go.
			index.trash = await this.#emptied(owner, index.trash ?? []);
			// Last, so that only a picture that is then written is counted as using room.
			if (!(await disk().roomFor(this.#root, 'upload', bytes.byteLength)))
				throw new ImageError(507, DISK_FULL);
			try {
				return await this.#write(ownerDir, publicDir, index, bytes, originalName, mimeType);
			} catch (e) {
				disk().release(this.#root, bytes.byteLength);
				throw e;
			}
		});
	}

	async #write(
		ownerDir: string,
		publicDir: string,
		index: ImageIndex,
		bytes: Uint8Array,
		originalName: string,
		mimeType: string
	): Promise<ImageMeta> {
		const ext = MIME_TO_EXT[mimeType];
		const safeSlug = sanitiseName(originalName)
			.replace(/\.[^.]+$/, '')
			.replace(/[^a-zA-Z0-9_-]/g, '_')
			.slice(0, 40);
		const id = safeSlug ? `${randomUUID()}-${safeSlug}${ext}` : `${randomUUID()}${ext}`;

		const filePath = join(publicDir, id);
		await mkdir(publicDir, { recursive: true });
		await atomicWriteBinary(filePath, bytes);

		const meta: ImageMeta = {
			id,
			name: sanitiseName(originalName),
			url: `/images/file/${encodeURIComponent(id)}`,
			size: bytes.byteLength,
			uploadedAt: new Date().toISOString(),
			mimeType
		};

		await mkdir(ownerDir, { recursive: true });
		const updated: ImageIndex = {
			...index,
			items: [meta, ...index.items]
		};
		await atomicWriteJson(join(ownerDir, 'index.json'), updated);
		return meta;
	}

	/**
	 * Take an image out of the owner's gallery. Its file stays for `TRASH_DAYS`.
	 */
	async delete(owner: string, id: string): Promise<boolean> {
		if (!IMAGE_ID_RE.test(id)) return false;
		const ownerDir = this.#ownerDir(owner);

		return this.#serial(owner, async () => {
			const index = await readIndex(ownerDir);
			const idx = index.items.findIndex((item) => item.id === id);
			if (idx === -1) {
				return false;
			}
			const [removed] = index.items.splice(idx, 1);
			index.trash = await this.#emptied(owner, [
				{ ...removed, deletedAt: new Date().toISOString() },
				...(index.trash ?? [])
			]);
			await mkdir(ownerDir, { recursive: true });
			await atomicWriteJson(join(ownerDir, 'index.json'), index);

			return true;
		});
	}

	/** Put a deleted image back in the gallery. `false` when it is not in the trash. */
	async restore(owner: string, id: string): Promise<boolean> {
		if (!IMAGE_ID_RE.test(id)) return false;
		const ownerDir = this.#ownerDir(owner);
		return this.#serial(owner, async () => {
			const index = await readIndex(ownerDir);
			const found = index.trash?.find((entry) => entry.id === id);
			if (found?.url === undefined) return false;
			const { deletedAt: _, ...meta } = found;
			await atomicWriteJson(join(ownerDir, 'index.json'), {
				items: [meta, ...index.items],
				trash: index.trash!.filter((entry) => entry !== found)
			} satisfies ImageIndex);
			return true;
		});
	}

	/**
	 * One uploaded image as the model is sent it: its type and its bytes in base64. `null`
	 * for a missing or invalid id.
	 */
	async picture(id: string): Promise<{ mime: string; base64: string } | null> {
		if (!IMAGE_ID_RE.test(id)) return null;
		try {
			const bytes = await readFile(join(this.#publicDir(), id));
			const mime = EXT_TO_MIME[extname(id).toLowerCase()];
			// Only the raster types a model takes; an SVG is text, not a picture to it.
			if (mime === undefined || !/^image\/(png|jpeg|webp|gif)$/.test(mime)) return null;
			return { mime, base64: bytes.toString('base64') };
		} catch {
			return null;
		}
	}

	/**
	 * Serve the raw bytes of one uploaded image publicly by its ID.
	 * Returns `null` for a missing or invalid id.
	 */
	async serveFile(id: string): Promise<ServedFile | null> {
		if (!IMAGE_ID_RE.test(id)) return null;

		const publicPath = join(this.#publicDir(), id);
		try {
			const info = await stat(publicPath);
			const ext = extname(id).toLowerCase();
			const contentType = EXT_TO_MIME[ext] ?? 'application/octet-stream';
			return {
				stream: createReadStream(publicPath),
				contentType,
				size: info.size
			};
		} catch {
			// Fallback check in legacy owner dirs if needed
			return null;
		}
	}
}

// ── helpers ──────────────────────────────────────────────────────────────────

async function readIndex(dir: string): Promise<ImageIndex> {
	try {
		const text = await readFile(join(dir, 'index.json'), 'utf8');
		const parsed = JSON.parse(text) as unknown;
		if (
			typeof parsed === 'object' &&
			parsed !== null &&
			Array.isArray((parsed as ImageIndex).items)
		) {
			return parsed as ImageIndex;
		}
	} catch {
		// Missing or corrupt — start fresh.
	}
	return { items: [] };
}

async function atomicWriteJson(path: string, value: unknown) {
	const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(temp, JSON.stringify(value), 'utf8');
	await rename(temp, path);
}

async function atomicWriteBinary(path: string, bytes: Uint8Array) {
	const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
	await writeFile(temp, bytes);
	await rename(temp, path);
}

/** Strip path traversal attempts and control characters from the original filename. */
export function sanitiseName(raw: string): string {
	const base = basename(raw.replace(/\\/g, '/'));
	return (
		base
			.replace(/[/\\<>:"|?*\x00-\x1f]/g, '_')
			.replace(/\.{2,}/g, '_')
			.replace(/^\.+/, '_')
			.slice(0, 200) || 'image'
	);
}
