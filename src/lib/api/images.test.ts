import { afterEach, expect, it, vi } from 'vitest';

vi.mock('$lib/state/versions/server-backend', () => ({ workspaceKey: () => 'k'.repeat(43) }));

import { deleteImage } from './images';

afterEach(() => vi.unstubAllGlobals());

it('a deletion says a content type, or SvelteKit may take it for a foreign form', async () => {
	const fetched = vi.fn(async (_path: string, _init?: RequestInit) => Response.json({ ok: true }));
	vi.stubGlobal('fetch', fetched);
	await deleteImage('a.png');
	const headers = new Headers(fetched.mock.calls[0][1]!.headers);
	expect(headers.get('content-type')).toBe('application/json');
	expect(headers.get('x-editor-workspace')).toBe('k'.repeat(43));
});
