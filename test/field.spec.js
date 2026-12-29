import { describe, expect, it } from 'vitest';
import { getTableFieldValue, hasTableField } from '../frontend/lib/field.js';

const name = { tag: 'name' };

describe('table fields', () => {
	it('uses the name when there is one, even alongside noname', () => {
		expect(hasTableField(name, { name: 'A' })).toBe(true);
		expect(getTableFieldValue(name, { name: 'A', noname: 'yes' })).toBe('A');
	});

	it('does not treat a name as missing when noname=yes', () => {
		expect(hasTableField(name, { noname: 'yes' })).toBe(true);
		expect(getTableFieldValue(name, { noname: 'yes' })).toBe('No name');
	});

	it('treats a name as missing without noname=yes', () => {
		expect(hasTableField(name, {})).toBe(false);
		expect(hasTableField(name, { noname: 'no' })).toBe(false);
		expect(getTableFieldValue(name, { noname: 'no' })).toBe('');
	});

	it('only applies noname to the name field', () => {
		expect(hasTableField({ tag: 'website' }, { noname: 'yes' })).toBe(false);
		expect(hasTableField({ tag: 'addr:*' }, { noname: 'yes' })).toBe(false);
	});
});
