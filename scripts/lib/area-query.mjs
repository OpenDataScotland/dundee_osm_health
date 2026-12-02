// Composes the SQL for "area" reports: each result of the report's own query is an area
// (e.g. a playground), and the build adds the features found inside it and along its outline.
//
// Pure functions with no Node imports, so they can also be unit tested in the Workers test pool.

const KEY_PATTERN = /^[A-Za-z0-9_:.-]+$/;
const ID_PATTERN = /^[a-z][a-z0-9_]*$/;
const MEASURES = ['count', 'coverage'];

// Distance treated as "on the outline", in degrees (~3 m at Dundee's latitude)
export const BOUNDARY_TOLERANCE_DEG = 0.00003;

const IS_AREA = "GeometryType(parents.geom) IN ('POLYGON', 'MULTIPOLYGON')";

function sqlString(value) {
	return `'${String(value).replaceAll("'", "''")}'`;
}

/**
 * SQL condition for a match rule such as { playground: "*" } or { barrier: [gate, stile] },
 * against the tags of the table alias given. Several keys must all match.
 *
 * Deliberately uses `tags->>'key'` rather than `@>` or `?`: those can use Postpass's planet-wide
 * tags index, and the planner then scans every matching feature on the planet for each area
 * instead of using the spatial index (minutes rather than seconds).
 */
export function matchToSql(match, alias) {
	const conditions = Object.entries(match).map(([key, value]) => {
		const tag = `${alias}.tags->>${sqlString(key)}`;
		if (value === '*') return `${tag} IS NOT NULL`;
		const values = Array.isArray(value) ? value : [value];
		return values.length === 1 ? `${tag} = ${sqlString(values[0])}` : `${tag} IN (${values.map(sqlString).join(', ')})`;
	});
	return conditions.length === 1 ? conditions[0] : `(${conditions.join(' AND ')})`;
}

function validateMatch(match, where, fail) {
	if (!match || typeof match !== 'object' || Array.isArray(match) || Object.keys(match).length === 0) {
		fail(`${where}: "match" must be a map of tag keys to values, e.g. { amenity: bench }`);
	}
	for (const [key, value] of Object.entries(match)) {
		if (!KEY_PATTERN.test(key)) fail(`${where}: invalid tag key "${key}"`);
		const values = Array.isArray(value) ? value : [value];
		const valid =
			values.length > 0 &&
			values.every((v) => (typeof v === 'string' && v !== '') || typeof v === 'number' || typeof v === 'boolean') &&
			!(Array.isArray(value) && value.includes('*'));
		if (!valid) fail(`${where}: "${key}" must be "*", a value or a list of values`);
	}
}

function validateGroups(groups, section, fail) {
	if (groups === undefined) return [];
	if (!Array.isArray(groups)) fail(`"${section}" must be a list`);

	const ids = new Set();
	for (const [index, group] of groups.entries()) {
		const where = `${section}[${index}]`;
		if (!group || typeof group !== 'object') fail(`${where} must be a map`);
		if (typeof group.id !== 'string' || !ID_PATTERN.test(group.id)) {
			fail(`${where}: "id" must be lower case letters, numbers and underscores`);
		}
		if (ids.has(group.id)) fail(`${where}: duplicate id "${group.id}"`);
		ids.add(group.id);
		if (typeof group.label !== 'string' || !group.label.trim()) fail(`${where}: missing "label"`);
		validateMatch(group.match, where, fail);

		if (section === 'contents' && group.group_by !== undefined && !KEY_PATTERN.test(group.group_by)) {
			fail(`${where}: invalid "group_by" key "${group.group_by}"`);
		}
		if (section === 'boundary' && !MEASURES.includes(group.measure)) {
			fail(`${where}: "measure" must be one of ${MEASURES.join(', ')}`);
		}
	}
	return groups;
}

/**
 * Validates the area-specific parts of a report config. Throws with a message naming the file.
 */
export function validateAreaReport(config, file = 'report') {
	const fail = (message) => {
		throw new Error(`${file}: ${message}`);
	};
	const contents = validateGroups(config.contents, 'contents', fail);
	const boundary = validateGroups(config.boundary, 'boundary', fail);
	if (contents.length + boundary.length === 0) fail('an area report needs "contents" and/or "boundary"');
	return { contents, boundary };
}

/**
 * Validates table_fields for any report. Fields reference a tag, or (for area reports) a
 * contents/boundary group by id.
 */
export function validateTableFields(fields, { contents = [], boundary = [] } = {}, file = 'report') {
	const fail = (message) => {
		throw new Error(`${file}: ${message}`);
	};
	if (!Array.isArray(fields) || fields.length === 0) fail('"table_fields" must be a non-empty list');

	const contentIds = new Set(contents.map((g) => g.id));
	const boundaryIds = new Set(boundary.map((g) => g.id));

	for (const [index, field] of fields.entries()) {
		const where = `table_fields[${index}]`;
		if (typeof field?.display_name !== 'string' || !field.display_name.trim()) fail(`${where}: missing "display_name"`);

		const kinds = ['tag', 'contents', 'boundary'].filter((kind) => field[kind] !== undefined);
		if (kinds.length !== 1) fail(`${where}: needs exactly one of "tag", "contents" or "boundary"`);

		if (field.tag !== undefined && (typeof field.tag !== 'string' || !field.tag)) fail(`${where}: invalid "tag"`);
		if (field.contents !== undefined && !contentIds.has(field.contents)) {
			fail(`${where}: "contents: ${field.contents}" does not match any contents group`);
		}
		if (field.boundary !== undefined && !boundaryIds.has(field.boundary)) {
			fail(`${where}: "boundary: ${field.boundary}" does not match any boundary group`);
		}
		if (field.quality !== undefined && typeof field.quality !== 'boolean') fail(`${where}: "quality" must be true or false`);
		if (field.table !== undefined && typeof field.table !== 'boolean') fail(`${where}: "table" must be true or false`);
	}
	if (!fields.some((field) => field.table !== false)) fail('"table_fields" needs at least one field shown in the table');
}

function contentsSql(contents) {
	if (contents.length === 0) return "'{}'::jsonb";

	const emptyGroups = contents.map((g) => `${sqlString(g.id)}, '[]'::jsonb`).join(', ');
	const groups = contents
		.map((g) => `\t\t\t\t${sqlString(g.id)}, COALESCE(jsonb_agg(item.item) FILTER (WHERE ${matchToSql(g.match, 'c')}), '[]'::jsonb)`)
		.join(',\n');
	const anyMatch = contents.map((g) => matchToSql(g.match, 'c')).join('\n\t\t\t\tOR ');

	return `CASE WHEN ${IS_AREA} THEN (
			SELECT jsonb_build_object(
${groups}
			)
			FROM postpass_pointlinepolygon AS c
			CROSS JOIN LATERAL (SELECT ST_PointOnSurface(c.geom) AS pt) AS s
			CROSS JOIN LATERAL (
				SELECT jsonb_build_object('osm_type', c.osm_type, 'osm_id', c.osm_id, 'tags', c.tags, 'lat', ST_Y(s.pt), 'lon', ST_X(s.pt)) AS item
			) AS item
			WHERE (
				${anyMatch}
			)
				AND NOT (c.osm_type = parents.osm_type AND c.osm_id = parents.osm_id)
				AND c.geom && parents.geom
				AND ST_Intersects(parents.geom, s.pt)
		) ELSE jsonb_build_object(${emptyGroups}) END`;
}

function boundaryGroupSql(group) {
	const near = `ST_Expand(parents.geom, ${BOUNDARY_TOLERANCE_DEG * 4})`;

	if (group.measure === 'count') {
		// Matching points on (or within the tolerance of) the outline
		return `CASE WHEN ${IS_AREA} THEN (
			SELECT COALESCE(jsonb_agg(jsonb_build_object('osm_type', b.osm_type, 'osm_id', b.osm_id, 'tags', b.tags, 'lat', ST_Y(b.geom), 'lon', ST_X(b.geom))), '[]'::jsonb)
			FROM postpass_point AS b
			WHERE ${matchToSql(group.match, 'b')}
				AND b.geom && ${near}
				AND ST_DWithin(b.geom, ST_Boundary(parents.geom), ${BOUNDARY_TOLERANCE_DEG})
		) END`;
	}

	// coverage: share of the outline running alongside matching lines (1 if the area itself matches)
	return `CASE WHEN ${IS_AREA} THEN (
			CASE WHEN ${matchToSql(group.match, 'parents')} THEN 1 ELSE (
				SELECT ROUND(LEAST(1,
					COALESCE(SUM(ST_Length(ST_Intersection(l.geom, ST_Buffer(ST_Boundary(parents.geom), ${BOUNDARY_TOLERANCE_DEG}))::geography)), 0)
					/ NULLIF(ST_Perimeter(parents.geom::geography), 0)
				)::numeric, 2)
				FROM postpass_line AS l
				WHERE ${matchToSql(group.match, 'l')}
					AND l.geom && ${near}
			) END
		) END`;
}

function boundarySql(boundary) {
	if (boundary.length === 0) return "'{}'::jsonb";
	const entries = boundary.map((g) => `\t\t${sqlString(g.id)}, ${boundaryGroupSql(g)}`).join(',\n');
	return `jsonb_build_object(\n${entries}\n\t)`;
}

/**
 * Wraps the report's own query (which must return osm_id, osm_type, tags and geom for each area)
 * with the contents and boundary columns. Postpass returns these as GeoJSON feature properties.
 */
export function composeAreaQuery(query, { contents = [], boundary = [] }) {
	const parentQuery = query.trim().replace(/;\s*$/, '');

	return `WITH parents AS (
${parentQuery}
)
SELECT
	parents.osm_id,
	parents.osm_type,
	parents.tags,
	${contentsSql(contents)} AS contents,
	${boundarySql(boundary)} AS boundary,
	parents.geom
FROM parents
`;
}
