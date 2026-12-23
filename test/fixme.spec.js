import { describe, expect, it } from 'vitest';
import { getFixmes } from '../frontend/lib/fixme.js';

describe('getFixmes', () => {
	it('returns the message of a fixme tag, whatever its case', () => {
		expect(getFixmes({ name: 'A', fixme: 'Might be closed?' })).toEqual(['Might be closed?']);
		expect(getFixmes({ FIXME: ' survey ' })).toEqual(['survey']);
	});

	it('labels subkeys with the part they are about', () => {
		expect(getFixmes({ fixme: 'Check', 'fixme:addr1': '32 Nethergate' })).toEqual(['Check', 'addr1: 32 Nethergate']);
	});

	it('ignores other tags, empty messages and missing tags', () => {
		expect(getFixmes({ note: 'fixme', not_fixme: 'x', fixmes: 'x', fixme: ' ' })).toEqual([]);
		expect(getFixmes(undefined)).toEqual([]);
	});
});
