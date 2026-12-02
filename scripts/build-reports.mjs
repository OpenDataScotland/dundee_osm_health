// Compiles reports/*.yaml into src/reports.generated.json so the Worker can bundle them.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parse } from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportsDir = path.join(root, 'reports');
const outFile = path.join(root, 'src', 'reports.generated.json');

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

	reports.push({
		id,
		title: config.title,
		description: config.description ?? '',
		query: config.query,
		table_fields: config.table_fields ?? defaultTableFields,
	});
}

await writeFile(outFile, JSON.stringify({ default_table_fields: defaultTableFields, reports }, null, '\t') + '\n');
console.log(`Built ${reports.length} reports into ${path.relative(root, outFile)}`);
