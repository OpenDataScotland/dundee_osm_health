// Compiles config/site.yaml and reports/*.yaml into src/reports.generated.json so the Worker can bundle them.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parse } from 'yaml';
import { composeAreaQuery, validateAreaReport, validateTableFields } from './lib/area-query.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportsDir = path.join(root, 'reports');
const siteConfigFile = path.join(root, 'config', 'site.yaml');
const outFile = path.join(root, 'src', 'reports.generated.json');

function isLatLng(value) {
	return Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function buildSiteConfig(raw) {
	const map = raw?.map;
	const fail = (message) => {
		throw new Error(`config/site.yaml: ${message}`);
	};

	if (!map) fail('missing "map" section');
	if (!isLatLng(map.center)) fail('"map.center" must be [lat, lon]');
	if (!Number.isInteger(map.zoom)) fail('"map.zoom" must be an integer');

	const { bounds } = map;
	if (!Array.isArray(bounds) || bounds.length !== 2 || !bounds.every(isLatLng)) {
		fail('"map.bounds" must be [[south, west], [north, east]]');
	}
	const [[south, west], [north, east]] = bounds;
	if (south >= north || west >= east) fail('"map.bounds" must be [[south, west], [north, east]] with south < north and west < east');

	const [lat, lon] = map.center;
	if (lat < south || lat > north || lon < west || lon > east) fail('"map.center" must be inside "map.bounds"');

	const padding = map.bounds_padding ?? 0;
	if (typeof padding !== 'number' || padding < 0) fail('"map.bounds_padding" must be a number >= 0');

	if (map.min_zoom !== undefined && !Number.isInteger(map.min_zoom)) fail('"map.min_zoom" must be an integer');

	return {
		map: {
			center: map.center,
			zoom: map.zoom,
			bounds,
			bounds_padding: padding,
			min_zoom: map.min_zoom ?? null,
		},
	};
}

const site = buildSiteConfig(parse(await readFile(siteConfigFile, 'utf8')));

const { default_table_fields: defaultTableFields } = parse(await readFile(path.join(reportsDir, '_defaults.yaml'), 'utf8'));

const files = (await readdir(reportsDir)).filter((f) => f.endsWith('.yaml') && !f.startsWith('_')).sort();

const reports = [];
for (const file of files) {
	const id = path.basename(file, '.yaml');
	const config = parse(await readFile(path.join(reportsDir, file), 'utf8')) ?? {};

	for (const key of ['title', 'query']) {
		if (typeof config[key] !== 'string' || !config[key].trim()) {
			throw new Error(`reports/${file}: missing required "${key}"`);
		}
	}

	const where = `reports/${file}`;
	const type = config.type ?? 'point';
	if (!['point', 'area'].includes(type)) {
		throw new Error(`${where}: "type" must be "point" or "area"`);
	}

	// Area reports: the query returns areas, and the build adds what is inside and on the outline of each
	const groups = type === 'area' ? validateAreaReport(config, where) : { contents: [], boundary: [] };
	if (type === 'point' && (config.contents || config.boundary)) {
		throw new Error(`${where}: "contents" and "boundary" need "type: area"`);
	}

	const tableFields = config.table_fields ?? defaultTableFields;
	validateTableFields(tableFields, groups, where);

	reports.push({
		id,
		title: config.title,
		description: config.description ?? '',
		type,
		query: type === 'area' ? composeAreaQuery(config.query, groups) : config.query,
		table_fields: tableFields,
		...(type === 'area' && {
			contents: groups.contents.map(({ id, label, group_by }) => ({ id, label, group_by: group_by ?? null })),
			boundary: groups.boundary.map(({ id, label, measure }) => ({ id, label, measure })),
		}),
	});
}

await writeFile(outFile, JSON.stringify({ site, default_table_fields: defaultTableFields, reports }, null, '\t') + '\n');
console.log(`Built ${reports.length} reports into ${path.relative(root, outFile)}`);
