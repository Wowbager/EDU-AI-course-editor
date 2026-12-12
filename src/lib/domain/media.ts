import type { BlockStep } from './schema';

type Media = 'image' | 'video';

/**
 * Whether where a step's picture or video sits changes anything. Only a text step
 * draws its media around its text (`step_content_renderer.dart`, `_buildTextStep`);
 * an image or video step always draws it first, whatever `position` says.
 *
 * A text step's media goes under the text only with `below`; every other value,
 * `inline` included, puts it above (BR-TFCS5D). Before the 2026-11-19 app, `inline`
 * was never drawn, and the editor warned about it (`W_MEDIA_HIDDEN`).
 */
export const mediaPositionApplies = (step: BlockStep, media: Media): boolean =>
	step.type === 'text' && step[media] !== undefined;
