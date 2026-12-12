import { describe, expect, it } from 'vitest';
import { mediaPositionApplies } from '../media';
import type { BlockStep, CourseV2 } from '../schema';
import { validate } from '../validate';

const step = (fields: Partial<BlockStep> & Record<string, unknown>): BlockStep =>
	({ id: 's1', type: 'text', content: 'Text', ...fields }) as BlockStep;
const image = (position?: 'above' | 'below' | 'inline') => ({ url: 'https://x/a.png', position });

describe('media position (step_content_renderer.dart)', () => {
	it('applies only around the text of a text step', () => {
		expect(mediaPositionApplies(step({ image: image() }), 'image')).toBe(true);
		expect(mediaPositionApplies(step({ type: 'image', image: image() }), 'image')).toBe(false);
		expect(mediaPositionApplies(step({}), 'image')).toBe(false);
	});

	it('says nothing about media placed inline: the app draws it above the text (BR-TFCS5D)', () => {
		const doc = {
			export_type: 'course_v2',
			course_id: 'c',
			name: 'Kurz',
			lessons: [{ lesson_id: 'l', name: 'Lekce', blocks: [{ block_id: 'b' }] }],
			blocks: [
				{
					block_id: 'b',
					type: 'display',
					steps: [step({ image: image('inline'), video: { url: 'https://x/v.mp4' } })]
				}
			]
		} as unknown as CourseV2;
		const codes = validate(doc).warnings.map((i) => i.code);
		expect(codes).not.toContain('W_MEDIA_HIDDEN');
		expect(codes.filter((c) => c.startsWith('W_MEDIA'))).toEqual([]);
	});
});
