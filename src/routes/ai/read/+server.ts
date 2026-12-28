/**
 * Reading one picture of a teacher's material with AI. Not under `/api/`: the proxy sends
 * that to the Laravel API.
 *
 *   POST /ai/read   the picture itself (image/png, image/jpeg or image/webp) → { text }
 *
 * The browser sends a scanned page, a photo, or a slide that is only a picture; the text
 * that comes back is Markdown with maths in `$…$` (`server/ai/read.ts`). Same provider,
 * key and limits as the other AI routes (`server/ai/limits.ts`).
 */
import { env } from '$lib/server/env';
import { error } from '@sveltejs/kit';
import { isConfigured, readAiConfig } from '$lib/server/ai/config';
import { sharedLimits } from '$lib/server/ai/limits';
import { ProviderError, visionist } from '$lib/server/ai/provider';
import { ESTIMATED_READ_TOKENS, MAX_PICTURE_BYTES, readPicture } from '$lib/server/ai/read';
import { whoOf } from '$lib/server/ai/route';
import type { RequestHandler } from './$types';

const TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export const POST: RequestHandler = async (event) => {
	const { request } = event;
	const who = whoOf(event);
	const config = readAiConfig(env);
	if (!isConfigured(config)) {
		if (config.problem !== null) console.error('[ai]', config.problem);
		error(503, 'AI není nastavena.');
	}
	const mime = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
	if (!TYPES.includes(mime)) error(415, 'Obrázek musí být PNG, JPEG nebo WebP.');
	const declared = Number(request.headers.get('content-length') ?? '0');
	if (declared > MAX_PICTURE_BYTES) error(413, 'Obrázek je příliš velký.');
	const bytes = Buffer.from(await request.arrayBuffer());
	if (bytes.length > MAX_PICTURE_BYTES) error(413, 'Obrázek je příliš velký.');
	if (bytes.length === 0) error(400, 'Chybí obrázek.');

	const limits = sharedLimits(config);
	const verdict = limits.check(who);
	if (!verdict.ok)
		return Response.json(
			{ reason: verdict.reason },
			{ status: 429, headers: { 'retry-after': String(verdict.retryAfterSeconds) } }
		);

	try {
		const { text, tokens } = await readPicture(visionist(config), {
			mime,
			base64: bytes.toString('base64')
		});
		// A host that does not say what it used is counted by estimate, not as nothing.
		limits.record(who, tokens > 0 ? tokens : ESTIMATED_READ_TOKENS);
		return Response.json({ text }, { headers: { 'cache-control': 'no-store' } });
	} catch (e) {
		// A call that failed was still sent, and parallel pages must not overrun the budget
		// unseen; a host that turned it away as busy did no work.
		if (!(e instanceof ProviderError) || e.kind !== 'busy')
			limits.record(who, ESTIMATED_READ_TOKENS);
		if (!(e instanceof ProviderError)) throw e;
		console.error('[ai] provider call failed:', e.kind, e.message);
		// Only a busy host is worth waiting for: the client retries a 503 that says when.
		if (e.kind === 'busy')
			return new Response('busy', { status: 503, headers: { 'retry-after': '5' } });
		error(502, e.kind);
	}
};
