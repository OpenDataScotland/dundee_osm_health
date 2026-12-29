# Dundee OSM Data Quality Dashboard

A web application that helps identify and improve the quality of OpenStreetMap data in Dundee. The tool visualizes the completeness of place data (cafes, supermarkets, etc.) and provides an interactive way to discover places that need updating.

You can see the site at <https://osm.dundee.opendata.scot/>.

## Features

- **Interactive Map**: Visualize places across Dundee with colour-coded markers indicating data quality
- **Quality Assessment**: Evaluate completeness of name, address, and opening hours data
- **Category Filtering**: Switch between different place reports (cafes, supermarkets, etc.)
- **Smart Place Picker**: Randomly select places with missing data to visit and update
- **Fixme Notes**: Shows the message from `fixme` tags (including subkeys such as `fixme:addr1`) in the table and map popups
- **Table Filters**: Filter the table by missing data in any column, or to places with a fixme; filters combine, and the map shows only the matching places
- **Summary Statistics**: View overall data quality metrics for each category
- **Direct OSM Editing**: Quick links to edit places in the iD editor, or to load them in JOSM through its Remote Control
- **Mobile-Friendly**: Responsive design that works on all devices

## 🗺️ Data Quality Indicators

These are currently fixed but will be dynamic per report type

- **🟢 Green**: Complete data (name, address, and opening hours)
- **🟠 Orange**: Partial data (missing 1-2 fields)
- **🔴 Red**: Missing data (missing 2-3 fields)

## Getting Started

The whole app (static frontend and report API) is a single [Cloudflare Worker](https://developers.cloudflare.com/workers/) project.

### Prerequisites

- Node.js (LTS)

### Installation

```bash
git clone https://github.com/opendatascotland/dundee_osm_health.git
cd dundee_osm_health
npm install
```

### Running locally

```bash
npm run dev
```

The site and API are both served on `http://localhost:8787`. Changes to files in `config/`, `reports/` and `frontend/` trigger a rebuild automatically; refresh the browser to see frontend changes.

The frontend is bundled with [esbuild](https://esbuild.github.io/) by `scripts/build-frontend.mjs`. `npm run dev` sets `BUNDLE_MODE=development` for an unminified bundle; every other build, including deploys, is minified. Both include source maps.

### Running the tests

```bash
npm test
```

## How It Works

### Project layout

| Path | Purpose |
| --- | --- |
| `frontend/` | Frontend source: `app.js`, `app.css` and images. Bootstrap and Leaflet come from npm and are bundled in |
| `public/` | Static files served by Workers static assets, including `index.html` and the generated bundle in `public/build/` |
| `src/index.js` | Worker handling `/api/*` |
| `reports/*.yaml` | One file per report |
| `scripts/lib/area-query.mjs` | Builds the SQL for area reports (see [Area reports](#area-reports)) |
| `reports/_defaults.yaml` | Default table fields for reports that do not set their own |
| `config/site.yaml` | Site settings, such as the map's starting view and the area it is restricted to |
| `scripts/build-frontend.mjs` | Bundles `frontend/` into `public/build/` |
| `scripts/build-reports.mjs` | Compiles `config/site.yaml` and `reports/*.yaml` into `src/reports.generated.json`, which is bundled into the Worker |

### Frontend

- Uses Leaflet.js for interactive mapping and Bootstrap for layout
- Loads the list of reports from `/api/reports` to build the category tabs and table columns
- Custom legend control with toggle functionality
- Responsive design with mobile-first approach

### API

| Endpoint | Description |
| --- | --- |
| `GET /api/config` | Site settings from `config/site.yaml` |
| `GET /api/reports` | All report definitions |
| `GET /api/reports/:id` | A single report definition |
| `GET /api/reports/:id/data` | GeoJSON results of the report's query from the [Postpass](https://github.com/woodpeck/postpass) API |

- Report data is cached at the edge for 24 hours. Editing a report's query changes its cache key, so new data is fetched after the next deploy
- The API sends CORS headers, so the data can be reused by other sites and tools

### Data Quality Assessment

The application evaluates three key data fields by default:

1. **Name**: Presence of a proper business name (or `noname=yes`, for places confirmed to have no name)
2. **Address**: Complete address (street or place, and postcode)
3. **Opening Hours**: Business operating hours

The website is also shown in the map popups, but does not count towards completeness.

Reports can override these with their own `table_fields`, which set both the table columns and the contents of the map popups.

## Usage

### Basic Navigation

1. **Select a Category**: Use the tabs at the top to switch between different place type reports
2. **View the Map**: See colour-coded markers indicating data quality
3. **Use the Legend**: Toggle the legend to understand marker colours and filter options

Each report has its own link, using the report's file name as the URL fragment, for example <https://osm.dundee.opendata.scot/#playgrounds>. The fragment updates as you switch reports, so the browser's back and forward buttons move between them.

### Finding Places to Update

1. **Click "Pick a place to visit and update"**: The button below the map will randomly select a place with missing data
2. **Review Details**: The selected place will be highlighted and its details shown
3. **Visit and Update**: Use the "Edit with iD" or "Edit with JOSM" buttons to edit the place in OpenStreetMap. JOSM must be running with Remote Control enabled

### Filtering Options

- **Hide Incomplete**: Toggle to show only places with complete data
- **Legend Toggle**: Collapse/expand the legend on mobile devices

## Configuration

### Adding New Reports

Create a new `.yaml` file in `reports/`. The filename (without `.yaml`) becomes the report id used in the URL, and reports are shown in alphabetical order of filename.

```yaml
title: "Cafes" # Your report name - determines the name of the tab in the app
description: "A list of cafes in Dundee" # A description of what the report pulls
query: | # A Postpass (PostGIS SQL) query
  WITH dundee AS (
      SELECT geom
      FROM postpass_polygon
      WHERE
          osm_type = 'R'
          AND tags @> '{
              "boundary": "administrative",
              "admin_level": "6",
              "name": "Dundee City"
          }'::jsonb
  )
  SELECT
      cafes.osm_id,
      cafes.osm_type,
      cafes.tags,
      cafes.geom
  FROM postpass_pointpolygon AS cafes
  CROSS JOIN dundee
  WHERE
      cafes.tags @> '{"amenity": "cafe"}'::jsonb
      AND cafes.geom && dundee.geom
      AND ST_Intersects(cafes.geom, dundee.geom)
# Optional: override the default table columns and popup fields in reports/_defaults.yaml
table_fields:
  - display_name: "Name"
    tag: "name"
  - display_name: "Website"
    tag: "website"
```

Table fields can also set:

- `quality: false`: shown, but not counted towards a place's completeness (marker colour, "Pick a place" and the "Missing" list).
- `table: false`: shown in the map popup only, not as a table column.

Every field appears in the map popup, in the order listed, with the name as the heading. Missing fields are flagged there as they are in the table.

### Area reports

Most reports treat each result as a single place. A report with `type: area` treats each result as an area, such as a playground, and also inventories the features **inside** it and **on its outline**. The map then shows each area's outline and, when zoomed in, a dot for each feature inside it.

The `query` is written exactly as for other reports and must return `osm_id`, `osm_type`, `tags` and `geom` for each area. The build step (`scripts/lib/area-query.mjs`) wraps it with the extra lookups, so no further SQL is needed:

```yaml
type: area
query: | # returns the areas, e.g. leisure=playground
  ...
contents: # features whose centre lies inside each area
  - id: equipment
    label: "Equipment"
    match: { playground: "*" } # tag key -> "*" (any value), a value, or a list of values; several keys must all match
    group_by: playground # optional: list the distinct values, one per line, e.g. "swing ×3", "slide ×2"
  - id: benches
    label: "Benches"
    match: { amenity: bench }
boundary: # features on each area's outline (within about 3 m)
  - id: gates
    label: "Gates"
    match: { barrier: [gate, kissing_gate] }
    measure: count # number of matching points on the outline
  - id: fencing
    label: "Fencing"
    match: { barrier: [fence, wall, hedge] }
    measure: coverage # share of the outline running alongside matching lines (100% if the area itself is tagged with a match)
table_fields:
  - display_name: "Surface"
    tag: "surface"
  - display_name: "Equipment"
    contents: "equipment" # count of a contents group; missing when 0
  - display_name: "Gates"
    boundary: "gates" # count or coverage of a boundary group
    quality: false
    table: false # popup only
```

Fencing coverage is an estimate: it measures fences, walls and so on mapped as separate lines along the outline, so an area whose outline is itself the fence but is not tagged as one shows a low figure. See `reports/playgrounds.yaml` for a complete example.

### Customising the Map

The map's starting view and the area it is restricted to are set in `config/site.yaml`:

```yaml
map:
  center: [56.462, -2.97] # Initial view [lat, lon]
  zoom: 13
  bounds: [[56.4436, -3.0980], [56.5040, -2.8322]] # [[south, west], [north, east]]
  bounds_padding: 0.1 # Extra room around the bounds (0.1 = 10% each side)
  # min_zoom: 11 # Optional: defaults to the zoom at which the padded bounds fit the screen
```

Users cannot pan outside the padded bounds or zoom out further than the minimum zoom. The default bounds are those of the Dundee City council area (OSM relation 1921173).

Tile layers and marker icons are set in `frontend/app.js`.

## Data Sources

- **OpenStreetMap**: Primary data source via the Postpass API
- **Geographic Scope**: Dundee, Scotland
- **Update Frequency**: Queried from Postpass and cached for up to 24 hours

## Deployment

Pushes to `main` are tested and then deployed to the Open Data Scotland Cloudflare account by GitHub Actions (`.github/workflows/deploy.yml`), using the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repository secrets. The Worker is attached to `osm.dundee.opendata.scot` as a custom domain (see `routes` in `wrangler.jsonc`).
