import { expect, it } from 'vitest';
import { readAiConfig } from '$lib/server/ai/config';
import { variables } from './env';

it('every AI setting the server reads is declared, or SvelteKit would not pass it on', () => {
	const read = new Set<string>();
	readAiConfig(
		new Proxy({} as Record<string, string | undefined>, {
			get: (_target, name) => void read.add(String(name))
		})
	);
	expect(read.size).toBeGreaterThan(5);
	expect([...read].filter((name) => !(name in variables))).toEqual([]);
});
