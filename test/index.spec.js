import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.js';
import generated from '../src/reports.generated.json';

const POSTPASS_URL = 'https://postpass.geofabrik.de/api/interpreter';
const BASE = 'https://osm.dundee.opendata.scot';
const SELF = exports.default;

// Calls the handler directly and waits for ctx.waitUntil() work (such as cache writes) to finish
async function fetchAndWait(url) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(new Request(url), env, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

// Outbound requests from the Worker are mocked here; anything unexpected fails the test
let fetchSpy;
beforeEach(() => {
	fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
		throw new Error(`Unexpected outbound fetch: ${input instanceof Request ? input.url : input}`);
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

function mockPostpass(response) {
	fetchSpy.mockImplementationOnce(async (input, init) => {
		expect(String(input)).toBe(POSTPASS_URL);
		expect(init.method).toBe('POST');
		return response;
	});
}

describe('report API', () => {
	it('lists every report with table fields', async () => {
		const res = await SELF.fetch(`${BASE}/api/reports`);
		expect(res.status).toBe(200);
		expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');

		const reports = await res.json();
		expect(reports.map((r) => r.id)).toEqual(generated.reports.map((r) => r.id));
		expect(reports[0].id).toBe('cafes');
		for (const report of reports) {
			expect(report.title).toBeTruthy();
			expect(report.query).toBeTruthy();
			expect(report.table_fields.length).toBeGreaterThan(0);
		}
	});

	it('applies default table fields when a report does not define its own', async () => {
		const petrolStations = await (await SELF.fetch(`${BASE}/api/reports/petrol-stations`)).json();
		expect(petrolStations.table_fields).toEqual(generated.default_table_fields);

		const shops = await (await SELF.fetch(`${BASE}/api/reports/shops`)).json();
		expect(shops.table_fields.map((f) => f.tag)).toContain('website');
	});

	it('exposes area report metadata for playgrounds and keeps other reports as points', async () => {
		const playgrounds = await (await SELF.fetch(`${BASE}/api/reports/playgrounds`)).json();
		expect(playgrounds.type).toBe('area');
		expect(playgrounds.contents.map((g) => g.id)).toEqual(['equipment', 'benches', 'bins']);
		expect(playgrounds.contents[0].group_by).toBe('playground');
		expect(playgrounds.boundary).toEqual([
			{ id: 'gates', label: 'Gates', measure: 'count' },
			{ id: 'fencing', label: 'Fencing', measure: 'coverage' },
		]);
		expect(playgrounds.query).toContain('WITH parents AS (');

		const cafes = await (await SELF.fetch(`${BASE}/api/reports/cafes`)).json();
		expect(cafes.type).toBe('point');
		expect(cafes.contents).toBeUndefined();
		expect(cafes.query).not.toContain('WITH parents AS (');
	});

	it('returns 404 for an unknown report', async () => {
		expect((await SELF.fetch(`${BASE}/api/reports/nope`)).status).toBe(404);
		expect((await SELF.fetch(`${BASE}/api/reports/nope/data`)).status).toBe(404);
		expect((await SELF.fetch(`${BASE}/api/whatever`)).status).toBe(404);
	});

	it('serves the site config with map bounds', async () => {
		const res = await SELF.fetch(`${BASE}/api/config`);
		expect(res.status).toBe(200);

		const { map } = await res.json();
		expect(map).toEqual(generated.site.map);

		const [[south, west], [north, east]] = map.bounds;
		expect(south).toBeLessThan(north);
		expect(west).toBeLessThan(east);
		expect(map.center[0]).toBeGreaterThanOrEqual(south);
		expect(map.center[0]).toBeLessThanOrEqual(north);
		expect(map.center[1]).toBeGreaterThanOrEqual(west);
		expect(map.center[1]).toBeLessThanOrEqual(east);
	});

	it('answers CORS preflight requests', async () => {
		const res = await SELF.fetch(`${BASE}/api/reports`, { method: 'OPTIONS' });
		expect(res.status).toBe(204);
		expect(res.headers.get('Access-Control-Allow-Methods')).toContain('GET');
	});

	it('queries Postpass and caches the result', async () => {
		const body = { type: 'FeatureCollection', features: [] };
		mockPostpass(Response.json(body));

		const first = await fetchAndWait(`${BASE}/api/reports/pubs/data`);
		expect(first.status).toBe(200);
		expect(first.headers.get('X-Cache-Status')).toBe('MISS');
		expect(await first.json()).toEqual(body);

		// Served from cache: a second outbound fetch would throw
		const second = await fetchAndWait(`${BASE}/api/reports/pubs/data`);
		expect(second.status).toBe(200);
		expect(second.headers.get('X-Cache-Status')).toBe('HIT');
		expect(await second.json()).toEqual(body);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
	});

	it('returns 502 when Postpass fails', async () => {
		mockPostpass(new Response('busy', { status: 503 }));

		const res = await SELF.fetch(`${BASE}/api/reports/gyms/data`);
		expect(res.status).toBe(502);
	});
});

describe('static frontend', () => {
	it('serves the dashboard at /', async () => {
		const res = await SELF.fetch(`${BASE}/`);
		expect(res.status).toBe(200);
		expect(await res.text()).toContain('Dundee OSM Data Quality Dashboard');
	});
});
