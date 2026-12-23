import { describe, expect, it } from 'vitest';
import { getSafeWebUrl } from '../frontend/lib/url.js';

describe('getSafeWebUrl', () => {
	it('keeps http and https links', () => {
		expect(getSafeWebUrl('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
		expect(getSafeWebUrl('http://example.com/')).toBe('http://example.com/');
	});

	it('assumes https when the scheme is missing', () => {
		expect(getSafeWebUrl('www.example.com/menu')).toBe('https://www.example.com/menu');
	});

	it('rejects other schemes, plain text and missing values', () => {
		for (const value of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'not a url', '', undefined]) {
			expect(getSafeWebUrl(value)).toBeNull();
		}
	});
});
