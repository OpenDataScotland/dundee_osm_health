// Bundles frontend/app.js (with Bootstrap, Leaflet and the app's own CSS) into public/build/ for Workers static assets.
// Minified unless BUNDLE_MODE=development, so deploys and CI always get a production build.
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outdir = path.join(root, 'public', 'build');
const production = process.env.BUNDLE_MODE !== 'development';

// Clear old output so stale hashed assets are not served or deployed
await rm(outdir, { recursive: true, force: true });

const result = await esbuild.build({
	absWorkingDir: root,
	entryPoints: ['frontend/app.js'],
	bundle: true,
	format: 'iife',
	target: 'es2020',
	outdir,
	// Leaflet's CSS images and the app's own images
	loader: { '.png': 'file', '.svg': 'file' },
	assetNames: 'assets/[name]-[hash]',
	sourcemap: 'linked',
	minify: production,
	legalComments: production ? 'linked' : 'inline',
	define: { 'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development') },
	metafile: true,
	logLevel: 'warning',
});

const sizes = Object.entries(result.metafile.outputs)
	.filter(([file]) => /\.(js|css)$/.test(file))
	.map(([file, { bytes }]) => `${path.basename(file)} ${(bytes / 1024).toFixed(1)} KiB`)
	.join(', ');
console.log(`Built frontend (${production ? 'production' : 'development'}): ${sizes}`);
