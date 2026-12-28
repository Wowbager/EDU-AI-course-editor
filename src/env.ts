/**
 * The settings the server reads, by name. SvelteKit hands over only what is declared
 * here, when the server starts (never at build), so a setting missing from this list is
 * silently ignored: `env.test.ts` checks the AI ones. All are optional; the code that
 * reads one holds its default. `lib/server/disk.ts` reads its own from `process.env`.
 */
import { defineEnvVars } from '@sveltejs/kit/env';

const optional = { schema: (value: string | undefined) => value };

export const variables = defineEnvVars({
	/** Where versions, pictures and materials are kept. */
	DATA_DIR: optional,
	/** The Laravel API the picture proxy asks. */
	API_URL: optional,
	// lib/server/ai/config.ts
	AI_PROVIDER: optional,
	AI_API_KEY: optional,
	AI_MODEL: optional,
	AI_BASE_URL: optional,
	AI_REASONING_EFFORT: optional,
	AI_MAX_OUTPUT_TOKENS: optional,
	AI_DAILY_TOKEN_BUDGET: optional,
	AI_MAX_REQUESTS_PER_MINUTE: optional,
	AI_DAILY_TOKEN_BUDGET_PER_IP: optional,
	AI_MAX_REQUESTS_PER_MINUTE_PER_IP: optional,
	AI_DAILY_TOKEN_BUDGET_TOTAL: optional,
	AI_MAX_REQUESTS_PER_MINUTE_TOTAL: optional
});
