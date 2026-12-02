import { reports, site } from './reports.generated.json';

const POSTPASS_URL = 'https://postpass.geofabrik.de/api/interpreter';
const USER_AGENT = 'OSM Dundee Health (https://osm.dundee.opendata.scot)';
const DATA_MAX_AGE = 86400; // 24 hours

const corsHeaders = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
	'Access-Control-Allow-Headers': 'Content-Type',
};

const reportsById = new Map(reports.map((report) => [report.id, report]));

function json(body, init = {}) {
	return new Response(JSON.stringify(body, null, 2), {
		...init,
		headers: { 'Content-Type': 'application/json', ...corsHeaders, ...init.headers },
	});
}

function text(body, status) {
	return new Response(body, { status, headers: corsHeaders });
}

async function sha256Hex(input) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function handleReportData(report, url, ctx) {
	// Include a hash of the query so editing a report's SQL invalidates its cached data
	const queryHash = (await sha256Hex(report.query)).slice(0, 16);
	const cacheKey = new Request(`${url.origin}${url.pathname}?v=${queryHash}`);
	const cache = caches.default;

	const cached = await cache.match(cacheKey);
	if (cached) {
		const response = new Response(cached.body, cached);
		response.headers.set('X-Cache-Status', 'HIT');
		return response;
	}

	const postpassRes = await fetch(POSTPASS_URL, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/x-www-form-urlencoded',
			'User-Agent': USER_AGENT,
		},
		body: new URLSearchParams({ data: report.query }).toString(),
	});

	if (!postpassRes.ok) {
		console.log(`Postpass API Error: ${postpassRes.status} ${postpassRes.statusText}`);
		return text(`Postpass API Error: ${postpassRes.status}`, 502);
	}

	const response = json(await postpassRes.json(), {
		headers: {
			'Cache-Control': `public, max-age=${DATA_MAX_AGE}`,
			'X-Cache-Status': 'MISS',
		},
	});

	ctx.waitUntil(cache.put(cacheKey, response.clone()));
	return response;
}

async function handleApi(request, url, ctx) {
	if (request.method === 'OPTIONS') {
		return new Response(null, { status: 204, headers: corsHeaders });
	}
	if (request.method !== 'GET' && request.method !== 'HEAD') {
		return text('Method not allowed', 405);
	}

	// /api/config, /api/reports[/:id[/data]]
	const [, resource, id, sub, ...rest] = url.pathname.split('/').filter(Boolean);

	if (resource === 'config' && !id) {
		return json(site);
	}
	if (resource !== 'reports' || rest.length > 0) {
		return text('Not found', 404);
	}
	if (!id) {
		return json(reports);
	}

	const report = reportsById.get(decodeURIComponent(id));
	if (!report) {
		return text(`Report not found: ${id}`, 404);
	}
	if (!sub) {
		return json(report);
	}
	if (sub === 'data') {
		return handleReportData(report, url, ctx);
	}
	return text('Not found', 404);
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);

		if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
			try {
				return await handleApi(request, url, ctx);
			} catch (err) {
				console.error(err);
				return text(`Error: ${err.message}`, 500);
			}
		}

		return env.ASSETS.fetch(request);
	},
};
