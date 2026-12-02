import { describe, expect, it } from 'vitest';
import { composeAreaQuery, matchToSql, validateAreaReport, validateTableFields } from '../scripts/lib/area-query.mjs';

const parentQuery = `WITH dundee AS (SELECT geom FROM postpass_polygon WHERE osm_id = 1)
SELECT p.osm_id, p.osm_type, p.tags, p.geom FROM postpass_pointpolygon AS p CROSS JOIN dundee;`;

const groups = {
	contents: [
		{ id: 'equipment', label: 'Equipment', match: { playground: '*' }, group_by: 'playground' },
		{ id: 'benches', label: 'Benches', match: { amenity: 'bench' } },
	],
	boundary: [
		{ id: 'gates', label: 'Gates', match: { barrier: ['gate', 'kissing_gate'] }, measure: 'count' },
		{ id: 'fencing', label: 'Fencing', match: { barrier: ['fence', 'wall'] }, measure: 'coverage' },
	],
};

describe('matchToSql', () => {
	it('matches any value, one value or a list of values', () => {
		expect(matchToSql({ playground: '*' }, 'c')).toBe("c.tags->>'playground' IS NOT NULL");
		expect(matchToSql({ amenity: 'bench' }, 'c')).toBe("c.tags->>'amenity' = 'bench'");
		expect(matchToSql({ barrier: ['gate', 'stile'] }, 'b')).toBe("b.tags->>'barrier' IN ('gate', 'stile')");
	});

	it('requires every key to match', () => {
		expect(matchToSql({ amenity: 'bench', backrest: 'yes' }, 'c')).toBe("(c.tags->>'amenity' = 'bench' AND c.tags->>'backrest' = 'yes')");
	});

	it('escapes quotes in values', () => {
		expect(matchToSql({ name: "O'Neill's" }, 'c')).toBe("c.tags->>'name' = 'O''Neill''s'");
	});
});

describe('composeAreaQuery', () => {
	const sql = composeAreaQuery(parentQuery, groups);

	it('wraps the report query as the parent areas, without its trailing semicolon', () => {
		expect(sql.startsWith('WITH parents AS (\nWITH dundee AS')).toBe(true);
		expect(sql).not.toMatch(/CROSS JOIN dundee;/);
		expect(sql).toMatch(/FROM parents\s*$/);
	});

	it('aggregates each contents group by its own match', () => {
		expect(sql).toContain("'equipment', COALESCE(jsonb_agg(item.item) FILTER (WHERE c.tags->>'playground' IS NOT NULL), '[]'::jsonb)");
		expect(sql).toContain("'benches', COALESCE(jsonb_agg(item.item) FILTER (WHERE c.tags->>'amenity' = 'bench'), '[]'::jsonb)");
		expect(sql).toContain('ST_Intersects(parents.geom, s.pt)');
		expect(sql).toContain('NOT (c.osm_type = parents.osm_type AND c.osm_id = parents.osm_id)');
	});

	it('adds boundary counts and coverage', () => {
		expect(sql).toContain("'gates', CASE WHEN");
		expect(sql).toContain("b.tags->>'barrier' IN ('gate', 'kissing_gate')");
		expect(sql).toContain("'fencing', CASE WHEN");
		expect(sql).toContain("CASE WHEN parents.tags->>'barrier' IN ('fence', 'wall') THEN 1");
		expect(sql).toContain('ST_Perimeter(parents.geom::geography)');
	});

	it('avoids index-friendly tag operators that make Postpass scan the whole planet', () => {
		const generated = sql.slice(sql.indexOf('SELECT\n\tparents.osm_id'));
		expect(generated).not.toMatch(/tags (\?|@>)/);
	});
});

describe('validation', () => {
	it('accepts a valid area report', () => {
		expect(validateAreaReport(groups, 'reports/x.yaml')).toEqual(groups);
	});

	it('rejects an area report with nothing to collect', () => {
		expect(() => validateAreaReport({}, 'reports/x.yaml')).toThrow('reports/x.yaml: an area report needs');
	});

	it('rejects bad keys, missing matches and unknown measures', () => {
		expect(() => validateAreaReport({ contents: [{ id: 'a', label: 'A', match: { "bad'key": '*' } }] })).toThrow('invalid tag key');
		expect(() => validateAreaReport({ contents: [{ id: 'a', label: 'A' }] })).toThrow('"match" must be a map');
		expect(() => validateAreaReport({ boundary: [{ id: 'a', label: 'A', match: { barrier: 'fence' }, measure: 'area' }] })).toThrow(
			'"measure" must be one of count, coverage',
		);
		expect(() => validateAreaReport({ contents: [{ id: 'a', label: 'A', match: { barrier: ['*'] } }] })).toThrow('must be "*", a value');
	});

	it('rejects table fields that reference unknown groups', () => {
		expect(() => validateTableFields([{ display_name: 'Swings', contents: 'swings' }], groups)).toThrow('does not match any contents group');
		expect(() => validateTableFields([{ display_name: 'Both', tag: 'name', contents: 'equipment' }], groups)).toThrow('exactly one of');
		expect(() => validateTableFields([{ display_name: 'Equipment', contents: 'equipment', quality: 'no' }], groups)).toThrow(
			'"quality" must be true or false',
		);
		expect(() => validateTableFields([{ display_name: 'Equipment', contents: 'equipment', table: 'no' }], groups)).toThrow(
			'"table" must be true or false',
		);
		expect(() => validateTableFields([{ display_name: 'Equipment', contents: 'equipment', table: false }], groups)).toThrow(
			'at least one field shown in the table',
		);
	});
});
