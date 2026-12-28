import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sectionsOf, type MaterialFile } from '$lib/domain/materials';
import { materials } from './materials.svelte';

vi.mock('$lib/state/versions/server-backend', () => ({ workspaceKey: () => 'k'.repeat(43) }));

// Reading is held by the test, which decides when a file is done being read.
let finishReading: ((file: MaterialFile) => void) | undefined;
vi.mock('$lib/materials/browser', () => ({ browserIO: {}, libraries: {} }));
vi.mock('$lib/materials/read', async (original) => ({
	...(await original<typeof import('$lib/materials/read')>()),
	readMaterial: () => new Promise<MaterialFile>((resolve) => (finishReading = resolve))
}));

const stored = (hash: string, name: string, pages = 1): MaterialFile => ({
	hash,
	name,
	pages,
	unread: [],
	sections: sectionsOf(hash, name, [{ title: 'Jedna', text: 'Text.' }])
});

const calls: [string, RequestInit | undefined][] = [];
function server(files: MaterialFile[]) {
	calls.length = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit) => {
			calls.push([url, init]);
			return init?.method === 'DELETE' ? Response.json({ ok: true }) : Response.json({ files });
		})
	);
}

beforeEach(async () => {
	server([]);
	await materials.load('other');
});
afterEach(() => vi.unstubAllGlobals());

describe('the course’s materials in the browser', () => {
	it('loads the course’s files from the server, under the workspace key, and forgets them for another course', async () => {
		server([stored('abcdef0123456789', 'a.docx')]);
		await materials.load('kurz');
		expect(materials.files.map((f) => f.name)).toEqual(['a.docx']);
		expect(materials.sections).toHaveLength(1);
		const [url, init] = calls[0];
		expect(url).toBe('/materials/kurz');
		expect((init?.headers as Record<string, string>)['x-editor-workspace']).toHaveLength(43);

		server([]);
		await materials.load('jiny');
		expect(materials.files).toEqual([]);
	});

	it('ignores a stored file that is not in the shape it expects', async () => {
		server([{ hash: 'x' } as unknown as MaterialFile, stored('abcdef0123456789', 'a.docx')]);
		await materials.load('kurz');
		expect(materials.files.map((f) => f.name)).toEqual(['a.docx']);
	});

	it('removes a file at once, and asks the server to forget it', async () => {
		server([stored('abcdef0123456789', 'a.docx'), stored('1234567890abcdef', 'b.pdf')]);
		await materials.load('kurz');
		await materials.remove('kurz', 'abcdef0123456789');
		expect(materials.files.map((f) => f.name)).toEqual(['b.pdf']);
		expect(calls.at(-1)![0]).toBe('/materials/kurz/abcdef0123456789');
		expect(calls.at(-1)![1]?.method).toBe('DELETE');
	});

	it('takes a removed file’s pictures out of the gallery, unless the course shows them', async () => {
		const used = '11111111-0000-4000-8000-000000000000.jpg';
		const unused = '22222222-0000-4000-8000-000000000000.jpg';
		const photos = stored('cccccccc00000000', 'fotky.zip');
		photos.sections = [
			{ ...photos.sections[0], key: 'cccccccc.0', text: '', picture: used },
			{ ...photos.sections[0], key: 'cccccccc.1', text: '', picture: unused }
		];
		server([photos]);
		await materials.load('kurz');
		await materials.remove('kurz', 'cccccccc00000000', (id) => id === used);
		const deletes = calls.filter(([, init]) => init?.method === 'DELETE');
		// Without a type SvelteKit takes the request for a foreign form's and may refuse it.
		for (const [, init] of deletes)
			expect(new Headers(init!.headers).get('content-type')).toBe('application/json');
		const deleted = deletes.map(([url]) => url);
		expect(deleted).toEqual([
			'/materials/kurz/cccccccc00000000',
			`/images/gallery/${unused}?unless=saved`
		]);
	});

	it('brings the file back when the server could not forget it', async () => {
		server([stored('abcdef0123456789', 'a.docx')]);
		await materials.load('kurz');
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('', { status: 500 }))
		);
		await materials.remove('kurz', 'abcdef0123456789');
		expect(materials.files).toHaveLength(1);
	});

	it('refuses a file it cannot read, and one that is too big, in one line each, and reads nothing', async () => {
		server([]);
		await materials.load('kurz');
		await materials.add('kurz', [new File(['x'], 'archiv.zip')]);
		expect(materials.message).toBe(
			'Soubor archiv.zip neumím přečíst. Zkus Word, PowerPoint, PDF, tabulku, text nebo obrázek.'
		);
		const huge = new File(['x'], 'velky.pdf');
		Object.defineProperty(huge, 'size', { value: 51 * 1024 * 1024 });
		await materials.add('kurz', [huge]);
		expect(materials.message).toBe('Soubor velky.pdf je větší než 50 MB.');
		expect(materials.reading).toEqual([]);
		expect(materials.files).toEqual([]);
	});

	it('puts back only the file whose removal failed, at its place, and keeps what was added meanwhile', async () => {
		server([stored('aaaaaaaa00000000', 'a.docx'), stored('bbbbbbbb00000000', 'b.pdf')]);
		await materials.load('kurz');
		let fail!: () => void;
		vi.stubGlobal(
			'fetch',
			vi.fn(
				() =>
					new Promise<Response>((_, reject) => {
						fail = () => reject(new Error('offline'));
					})
			)
		);
		const removing = materials.remove('kurz', 'aaaaaaaa00000000');
		// Another file arrives while the server is asked.
		materials.files = [...materials.files, stored('cccccccc00000000', 'c.png')];
		fail();
		await removing;
		expect(materials.files.map((f) => f.name)).toEqual(['a.docx', 'b.pdf', 'c.png']);
	});

	it('a file read for a course that is no longer on screen is stored for its own course and says nothing here', async () => {
		server([]);
		await materials.load('kurz');
		const posted: string[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (init?.method === 'POST') posted.push(url);
				return init?.method === 'POST' ? Response.json({}) : Response.json({ files: [] });
			})
		);
		const adding = materials.add('kurz', [new File(['x'], 'a.docx')]);
		await vi.waitFor(() => expect(finishReading).toBeDefined());
		// The teacher opens another course while the file is read.
		await materials.load('jiny');
		finishReading!(stored('aaaaaaaa00000000', 'a.docx'));
		await adding;
		expect(posted).toEqual(['/materials/kurz']);
		expect(materials.files).toEqual([]);
		expect(materials.message).toBe('');
		expect(materials.reading).toEqual([]);
	});

	it('a read that fails for a course that is no longer on screen says nothing here', async () => {
		server([]);
		await materials.load('kurz');
		finishReading = undefined;
		const adding = materials.add('kurz', [new File(['x'], 'a.docx')]);
		await vi.waitFor(() => expect(finishReading).toBeDefined());
		await materials.load('jiny');
		// Reading rejects: the promise the mock handed out is never settled with a file.
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('', { status: 500 }))
		);
		finishReading!(undefined as unknown as MaterialFile);
		await adding;
		expect(materials.message).toBe('');
		expect(materials.files).toEqual([]);
	});
});
