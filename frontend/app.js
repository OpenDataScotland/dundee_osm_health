import L from "leaflet";
// Stylesheets are emitted as public/build/app.css, in this order so the app's own styles override the libraries'
import "bootstrap/dist/css/bootstrap.css";
import "leaflet/dist/leaflet.css";
import "./app.css";
import { getFixmes } from "./lib/fixme.js";
import { getSafeWebUrl } from "./lib/url.js";

// Report definitions, populated from /api/reports on load
const reportTableFields = {};
const reportsById = {};
let defaultReportId = null; // The first report, shown when the URL has no fragment

// Quality pins: a dark pin with three stars in its head, one filled per completeness level, so the
// level reads from the number of filled stars rather than from colour
const PIN_PATH = "M12.5 0C5.6 0 0 5.6 0 12.5c0 9.4 12.5 28.5 12.5 28.5S25 21.9 25 12.5C25 5.6 19.4 0 12.5 0z";
const STAR_PATH = "M10 1l2.6 5.6 6.1.7-4.5 4.2 1.2 6L10 14.6 4.6 17.5l1.2-6L1.3 7.3l6.1-.7z";
// Top centre, bottom left, bottom right
const STAR_POSITIONS = [
  [8.3, 2.4],
  [3.3, 11.2],
  [13.3, 11.2],
];
const QUALITY_LABELS = ["None", "Under half", "Half or more", "All fields"];

function starPinSvg(stars, { picked = false } = {}) {
  const starsSvg = STAR_POSITIONS.map(([x, y], index) => {
    const filled = index < stars;
    return `<path transform="translate(${x} ${y}) scale(0.42)" d="${STAR_PATH}" fill="${filled ? "#ffc233" : "none"}" stroke="${filled ? "#7a5200" : "#fff"}" stroke-width="1.3" stroke-linejoin="round"/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="25" height="41" viewBox="-0.5 -0.5 26 42" aria-hidden="true" focusable="false"><path d="${PIN_PATH}" fill="${picked ? "#0d6efd" : "#3b4a5a"}" stroke="rgba(0,0,0,.4)" stroke-width="1"/>${starsSvg}</svg>`;
}

// Custom Legend Control
L.Control.Legend = L.Control.extend({
  onAdd: function (map) {
    const container = L.DomUtil.create("div", "leaflet-control-legend");

    container.innerHTML = `
      <div class="legend-header">
        <div class="legend-title">Legend</div>
        <button class="legend-toggle" type="button" aria-label="Toggle legend">
          <span class="toggle-icon">−</span>
        </button>
      </div>
      <div class="legend-content">
        <div class="legend-subtitle">Data completeness</div>
        ${[3, 2, 1, 0]
          .map(
            (stars) => `
        <div class="legend-item">
          <span class="legend-marker">${starPinSvg(stars)}</span>
          <span>${QUALITY_LABELS[stars]}</span>
        </div>`
          )
          .join("")}
        <div class="legend-groups" id="legendGroups" style="display: none"></div>
        <div class="filter-checkbox">
          <div class="form-check">
            <input class="form-check-input" type="checkbox" id="hideIncomplete" />
            <label class="form-check-label" for="hideIncomplete"> Hide incomplete entries </label>
          </div>
        </div>
      </div>
    `;

    // Add toggle functionality
    const toggleBtn = container.querySelector(".legend-toggle");
    const content = container.querySelector(".legend-content");
    const toggleIcon = container.querySelector(".toggle-icon");

    // Auto-collapse on mobile devices
    const isMobile = window.innerWidth <= 480;
    if (isMobile) {
      content.style.display = "none";
      toggleIcon.textContent = "+";
      container.classList.add("legend-collapsed");
    }

    toggleBtn.addEventListener("click", function () {
      const isVisible = content.style.display !== "none";
      content.style.display = isVisible ? "none" : "block";
      toggleIcon.textContent = isVisible ? "+" : "−";
      container.classList.toggle("legend-collapsed", isVisible);
    });

    return container;
  },
});

L.control.legend = function (opts) {
  return new L.Control.Legend(opts);
};

// The view, bounds and zoom limits are applied from /api/config on load (see applyMapConfig)
const map = L.map("map", { maxBoundsViscosity: 1.0 });

L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
  attribution: '&copy; <a href="https://www.openstreetmap.org/">OpenStreetMap</a> contributors',
}).addTo(map);

// Add the custom legend control to the map
L.control.legend({ position: "topright" }).addTo(map);

// One icon per star count (0 to 3), plus the highlighted variants used by "Pick a place"
function makeQualityIcon(stars, picked) {
  return L.divIcon({
    html: starPinSvg(stars, { picked }),
    className: "quality-pin",
    iconSize: [25, 41],
    iconAnchor: [12, 41],
    popupAnchor: [1, -34],
  });
}
const QUALITY_ICONS = [0, 1, 2, 3].map((stars) => makeQualityIcon(stars, false));
const PICKED_QUALITY_ICONS = [0, 1, 2, 3].map((stars) => makeQualityIcon(stars, true));

// Area outlines repeat the star level as a line pattern, so they do not rely on colour either
const QUALITY_OUTLINE_DASHES = ["1 5", "4 4", "8 4", null];

const OSM_TYPE_MAP = { N: "node", W: "way", R: "relation" };

function getFeatureLatLng(feature) {
  if (!feature || !feature.geometry) return null;
  const geometry = feature.geometry;
  if (geometry.type === "Point" && Array.isArray(geometry.coordinates) && geometry.coordinates.length >= 2) {
    return {
      lat: geometry.coordinates[1],
      lon: geometry.coordinates[0],
    };
  }

  const layer = L.geoJSON(feature);
  const bounds = layer.getBounds();
  if (bounds.isValid()) {
    const center = bounds.getCenter();
    return {
      lat: center.lat,
      lon: center.lng,
    };
  }

  return null;
}

function getOsmEditType(osmType) {
  if (!osmType) return "node";
  const upperType = osmType.toUpperCase();
  return OSM_TYPE_MAP[upperType] || osmType.toLowerCase();
}

// iD opens on openstreetmap.org. JOSM is driven through its Remote Control, which listens on the
// user's own machine: https://josm.openstreetmap.de/wiki/Help/RemoteControlCommands
const JOSM_REMOTE_CONTROL_URL = "http://127.0.0.1:8111";
// Points are loaded with this much (in metres) around them, so their surroundings can be edited too
const JOSM_POINT_AREA_METRES = 200;

function getIdEditUrl(osmType, osmId) {
  return `https://www.openstreetmap.org/edit?editor=id&${getOsmEditType(osmType)}=${osmId}`;
}

// Downloads the bounding box into JOSM, zooms to it and selects the feature
function getJosmLoadUrl(osmType, osmId, bounds) {
  const params = new URLSearchParams({
    left: bounds.getWest(),
    right: bounds.getEast(),
    top: bounds.getNorth(),
    bottom: bounds.getSouth(),
    select: `${getOsmEditType(osmType)}${osmId}`,
  });
  return `${JOSM_REMOTE_CONTROL_URL}/load_and_zoom?${params}`;
}

function getEditBounds(feature, latLng) {
  if (feature?.geometry && feature.geometry.type !== "Point") {
    const bounds = L.geoJSON(feature).getBounds();
    if (bounds.isValid()) return bounds.pad(0.1);
  }
  return L.latLng(latLng.lat, latLng.lon).toBounds(JOSM_POINT_AREA_METRES);
}

// "Edit with iD" and "Edit with JOSM" buttons; `compact` gives the short labels used in the table
function renderEditButtons({ osmType, osmId, bounds, name, compact = false }) {
  if (!osmId) return "";
  const editor = (label, title) => ({
    text: compact ? label : `Edit with ${label}`,
    aria: compact ? ` aria-label="${escapeHtml(`Edit ${name || "this place"} with ${label}`)}"` : "",
    title: title ? ` title="${escapeHtml(title)}"` : "",
  });
  const id = editor("iD");
  const josm = editor("JOSM", "Opens in JOSM, which must be running with Remote Control enabled");
  return `<div class="d-flex gap-1 ${compact ? "" : "flex-wrap mt-2"}">
    <a href="${escapeHtml(getIdEditUrl(osmType, osmId))}" target="_blank" rel="noopener" class="btn btn-sm btn-primary"${id.aria}><span aria-hidden="true">✎</span> ${id.text}</a>
    <button type="button" class="btn btn-sm btn-primary edit-josm" data-josm-url="${escapeHtml(getJosmLoadUrl(osmType, osmId, bounds))}"${josm.aria}${josm.title}><span aria-hidden="true">✎</span> ${josm.text}</button>
  </div>`;
}

// JOSM's Remote Control answers on localhost, so this only works with JOSM open on the same machine
async function openInJosm(button) {
  button.disabled = true;
  try {
    const res = await fetch(button.dataset.josmUrl);
    if (!res.ok) throw new Error(`JOSM responded with ${res.status}: ${await res.text()}`);
  } catch (err) {
    console.error("Failed to send to JOSM", err);
    alert(
      "Could not open this in JOSM. Check that JOSM is running and that Remote Control is enabled " +
        "(Preferences › Remote Control). Some browsers, such as Safari, block this connection."
    );
  } finally {
    button.disabled = false;
  }
}

// Store markers for filtering
let allMarkers = [];
let filteredMarkers = [];
let currentCategory = null; // Set to the first report once reports have loaded
let currentPickedItem = null; // Track the currently picked place

// Table filters: the ids of the columns filtered to rows with missing data (or, for the Fixme column,
// rows with a fixme). A row must match every active filter.
const FIXME_COLUMN_ID = "fixme-notes";
const activeTableFilters = new Set();

// Area reports: features inside each area (and points on its outline) are drawn as small dots
// from this zoom level, so the citywide view is not cluttered
const CONTENTS_MIN_ZOOM = 16;
const GROUP_COLOURS = ["#6f42c1", "#0dcaf0", "#6c757d", "#d63384", "#20c997", "#ffc107"];

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function humanise(value) {
  return String(value).replace(/_/g, " ");
}

// Fields with `quality: false` are shown but do not count towards completeness
function isQualityField(field) {
  return field.quality !== false;
}

// The contents and boundary groups an area report draws on the map, each with its own colour
function getMapGroups(report) {
  if (report?.type !== "area") return [];
  const groups = [
    ...(report.contents || []).map((group) => ({ ...group, section: "contents" })),
    ...(report.boundary || []).filter((group) => group.measure === "count").map((group) => ({ ...group, section: "boundary" })),
  ];
  return groups.map((group, index) => ({ ...group, colour: GROUP_COLOURS[index % GROUP_COLOURS.length] }));
}

function updateLegendGroups(report) {
  const container = document.getElementById("legendGroups");
  if (!container) return;
  const groups = getMapGroups(report);
  container.style.display = groups.length ? "block" : "none";
  container.innerHTML = groups.length
    ? groups
        .map((group) => `<div class="legend-item"><span class="legend-dot" style="background: ${group.colour}"></span><span>${escapeHtml(group.label)}</span></div>`)
        .join("") + `<div class="legend-note">Zoom in to see these</div>`
    : "";
}

// e.g. ["swing ×3", "slide ×2", "roundabout"]
function summariseBy(items, key) {
  const counts = new Map();
  items.forEach((item) => {
    const value = item.tags?.[key] || "unspecified";
    counts.set(value, (counts.get(value) || 0) + 1);
  });
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([value, count]) => (count > 1 ? `${humanise(value)} ×${count}` : humanise(value)));
}

// Fields with `table: false` appear in the popup only
function isTableColumn(field) {
  return field.table !== false;
}

function renderDetailList(detail, className) {
  if (!detail.length) return "";
  return `<ul class="${className}">${detail.map((line) => `<li>${escapeHtml(line)}</li>`).join("")}</ul>`;
}

/**
 * Works out a table field for one feature: whether it is present, its plain text value, and
 * any extra detail lines (such as an equipment breakdown).
 * Fields are a tag, the features inside an area (`contents`), or features on its outline (`boundary`).
 */
function getFieldState(field, { tags, properties, addressValue, report }) {
  if (field.contents) {
    const items = properties.contents?.[field.contents] || [];
    const group = (report?.contents || []).find((g) => g.id === field.contents);
    const detail = group?.group_by && items.length ? summariseBy(items, group.group_by) : [];
    return { present: items.length > 0, text: String(items.length), detail };
  }

  if (field.boundary) {
    const value = properties.boundary?.[field.boundary];
    const group = (report?.boundary || []).find((g) => g.id === field.boundary);
    if (value === null || value === undefined) return { present: false, text: "n/a", detail: [] };
    if (group?.measure === "coverage") {
      return { present: value > 0, text: `${Math.round(value * 100)}%`, detail: [] };
    }
    return { present: value.length > 0, text: String(value.length), detail: [] };
  }

  return { present: hasTableField(field, tags), text: getTableFieldValue(field, tags, addressValue), detail: [] };
}

// 3 stars when nothing is missing, 0 when every field is missing, otherwise 2 if at least half the
// fields are present and 1 if fewer
function getStarCount(missingCount, fieldCount) {
  if (missingCount === 0) return 3;
  if (missingCount >= fieldCount) return 0;
  return (fieldCount - missingCount) / fieldCount >= 0.5 ? 2 : 1;
}

// The fixme notes in a map popup
function renderPopupFixmes(fixmes) {
  if (!fixmes.length) return "";
  return `<div class="popup-fixme"><strong><span aria-hidden="true">🔧</span> Fixme</strong>${fixmes
    .map((message) => `<div>${escapeHtml(message)}</div>`)
    .join("")}</div>`;
}

// One table field in a map popup. Missing values are flagged as they are in the table.
function renderPopupField(field, state, { tags, partialAddress, report }) {
  const isCoverage = (report?.boundary || []).some((g) => g.id === field.boundary && g.measure === "coverage");
  const website = field.tag === "website" ? getSafeWebUrl(tags.website) : null;
  let value;
  if (website) {
    value = `<a href="${escapeHtml(website)}" class="text-break" target="_blank" rel="noopener">${escapeHtml(state.text)}</a>`;
  } else if (state.present || field.contents || field.boundary) {
    value = `${escapeHtml(state.text)}${isCoverage && state.text !== "n/a" ? " of outline (estimated)" : ""}`;
  } else if (field.tag === "addr:*" && partialAddress) {
    value = `${escapeHtml(partialAddress)} (${isQualityField(field) ? "⚠ " : ""}incomplete)`;
  } else {
    value = isQualityField(field) ? "⚠ Missing" : "–";
  }
  return `${escapeHtml(field.display_name)}: ${value}${state.detail.length ? renderDetailList(state.detail, "popup-detail") : "<br/>"}`;
}

function getTableFields(category) {
  return reportTableFields[category] || [];
}

function getFieldId(field) {
  const key = field.contents ? `contents-${field.contents}` : field.boundary ? `boundary-${field.boundary}` : field.tag;
  return key.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
}

function hasTableField(field, tags) {
  if (field.tag === "addr:*") {
    return !!((tags["addr:street"] || tags["addr:place"]) && tags["addr:postcode"]);
  }
  return !!tags[field.tag];
}

function getTableFieldValue(field, tags, addressValue) {
  if (field.tag === "addr:*") return addressValue;
  return tags[field.tag] || "";
}

// The toggle under a column heading; its count is filled in once the data has loaded
function renderFilterButton(columnId, label, title) {
  return `<button type="button" class="column-filter" data-filter-id="${columnId}" aria-pressed="false" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}" disabled>${label} <span class="column-filter-count"></span></button>`;
}

function renderTableHeaders(fields) {
  const header = document.getElementById("quality-fields-header");
  header.innerHTML = fields
    .map((field) => {
      const id = getFieldId(field);
      return `<th data-field-id="${id}">${escapeHtml(field.display_name)}<div class="quality-bar"><div id="${id}-bar" class="quality-fill"><span id="${id}-quality-count" class="quality-count"></span></div></div>${renderFilterButton(id, "Missing", `Only show rows with missing data: ${field.display_name}`)}</th>`;
    })
    .join("") +
    `<th class="col-fixme" data-field-id="${FIXME_COLUMN_ID}">Fixme${renderFilterButton(FIXME_COLUMN_ID, "Has fixme", "Only show rows with a fixme")}</th>` +
    '<th class="col-quality">Quality</th><th class="col-edit">Edit</th>';
}

// Sets the count on a column's filter button. Columns with nothing to filter to stay disabled.
function setFilterCount(columnId, count) {
  const button = document.querySelector(`.column-filter[data-filter-id="${columnId}"]`);
  button.disabled = count === 0;
  button.setAttribute("aria-label", `${button.title} (${count})`);
  button.querySelector(".column-filter-count").textContent = count;
}

function matchesTableFilters(item) {
  return [...activeTableFilters].every((id) => item.filterIds.has(id));
}

// Shows the rows and map features matching every active column filter, and how many that is
function applyTableFilters() {
  document.querySelectorAll(".column-filter").forEach((button) => {
    button.setAttribute("aria-pressed", String(activeTableFilters.has(button.dataset.filterId)));
  });

  let shown = 0;
  allMarkers.forEach((item) => {
    const visible = matchesTableFilters(item);
    // Not the `hidden` attribute: the stacked mobile layout sets `display` on rows, which overrides it
    item.row.classList.toggle("d-none", !visible);
    updateItemLayers(item);
    if (visible) shown++;
  });

  const filtering = activeTableFilters.size > 0;
  document.getElementById("tableFilterStatus").textContent = filtering ? `Showing ${shown} of ${allMarkers.length}` : "";
  document.getElementById("clearTableFilters").classList.toggle("d-none", !filtering);
  document.getElementById("tableNoMatches").classList.toggle("d-none", !filtering || shown > 0);
}

// Function to pick a random place with low quality data
function pickRandomPlace() {
  // Get markers with missing data, leaving out any hidden by the table filters
  const lowQualityMarkers = allMarkers.filter((item) => item.missingCount > 0 && matchesTableFilters(item));

  if (lowQualityMarkers.length === 0) {
    alert(
      activeTableFilters.size > 0
        ? "No places with missing data match the table filters!"
        : "No places with missing data found in this category!"
    );
    return;
  }

  // Pick a random marker
  const randomIndex = Math.floor(Math.random() * lowQualityMarkers.length);
  const pickedItem = lowQualityMarkers[randomIndex];

  // Remove previous picked marker highlight
  if (currentPickedItem) {
    currentPickedItem.marker.setIcon(currentPickedItem.icon);
    currentPickedItem.marker.getElement()?.classList.remove("pulse-marker");
  }

  // Highlight the picked marker with a pulsing effect
  const pickedMarker = pickedItem.marker;
  pickedMarker.setIcon(PICKED_QUALITY_ICONS[pickedItem.stars]);

  currentPickedItem = pickedItem;

  // Center map on the picked marker
  map.setView(pickedMarker.getLatLng(), 16);

  // Open the popup
  pickedMarker.openPopup();

  // Update the pick place info
  const issues = pickedItem.missingFields;

  document.getElementById("pickedPlaceName").textContent = pickedItem.name || "Unknown place";
  document.getElementById("pickedPlaceAddress").textContent = pickedItem.address;
  document.getElementById("pickedPlaceIssues").textContent = `Missing: ${issues.join(", ")}`;
  document.getElementById("pickPlaceInfo").style.display = "block";

  // Add pulsing animation class
  pickedMarker.getElement()?.classList.add("pulse-marker");
}

function setQualityClass(el, percent) {
  el.classList.remove("quality-complete", "quality-partial", "quality-missing");
  if (percent === 100) {
    el.classList.add("quality-complete");
  } else if (percent >= 50) {
    el.classList.add("quality-partial");
  } else {
    el.classList.add("quality-missing");
  }
}

// Shows or hides everything drawn for one place (marker, area outline, contents dots), following
// the table filters, the "Hide incomplete" filter and the zoom level at which contents appear
function updateItemLayers(item) {
  const hideIncomplete = document.getElementById("hideIncomplete")?.checked;
  const visible = matchesTableFilters(item) && (!hideIncomplete || item.missingCount === 0);
  const layers = [
    [item.marker, visible],
    [item.outline, visible],
    [item.contentsLayer, visible && map.getZoom() >= CONTENTS_MIN_ZOOM],
  ];
  layers.forEach(([layer, show]) => {
    if (!layer) return;
    if (show && !map.hasLayer(layer)) layer.addTo(map);
    if (!show && map.hasLayer(layer)) map.removeLayer(layer);
  });
}

function removeItemLayers(item) {
  [item.marker, item.outline, item.contentsLayer].forEach((layer) => layer && map.removeLayer(layer));
}

// Small dots for the features inside an area and the points on its outline (e.g. gates)
function buildContentsLayer(properties, groups) {
  const layer = L.layerGroup();
  groups.forEach((group) => {
    const items = group.section === "contents" ? properties.contents?.[group.id] : properties.boundary?.[group.id];
    (items || []).forEach((child) => {
      if (typeof child.lat !== "number" || typeof child.lon !== "number") return;
      const value = group.group_by ? child.tags?.[group.group_by] : null;
      const editButtons = renderEditButtons({
        osmType: child.osm_type,
        osmId: child.osm_id,
        bounds: getEditBounds(null, child),
      });
      L.circleMarker([child.lat, child.lon], {
        radius: 5,
        color: "#fff",
        weight: 1,
        fillColor: group.colour,
        fillOpacity: 0.95,
      })
        .bindPopup(
          `<strong>${escapeHtml(group.label)}</strong>${value ? `<br/>${escapeHtml(humanise(value))}` : ""}` +
            `${child.tags?.name ? `<br/>${escapeHtml(child.tags.name)}` : ""}` +
            renderPopupFixmes(getFixmes(child.tags)) +
            editButtons
        )
        .addTo(layer);
    });
  });
  return layer;
}

// Function to load data for a specific category
function loadCategoryData(category) {
  const tableFields = getTableFields(category);
  const tableColumns = tableFields.filter(isTableColumn);
  renderTableHeaders(tableColumns);

  const report = reportsById[category];
  const isArea = report?.type === "area";
  const mapGroups = getMapGroups(report);
  const qualityFieldCount = tableFields.filter(isQualityField).length;
  updateLegendGroups(report);

  // Clear existing data
  allMarkers.forEach(removeItemLayers);
  allMarkers = [];
  filteredMarkers = [];
  currentPickedItem = null; // Reset picked place
  activeTableFilters.clear();
  applyTableFilters();
  document.getElementById("quality-body").innerHTML = "";
  document.getElementById("pickPlaceInfo").style.display = "none"; // Hide picked place info

  // Show loading state
  const loadingDiv = document.createElement("div");
  loadingDiv.innerHTML = `<tr><td colspan="${tableColumns.length + 3}" class="text-center">Loading...</td></tr>`;
  document.getElementById("quality-body").appendChild(loadingDiv);

  fetch(`/api/reports/${encodeURIComponent(category)}/data`)
    .then((res) => {
      if (!res.ok) throw new Error(`Report data request failed: ${res.status}`);
      return res.json();
    })
    .then((data) => {
      // Clear loading state
      document.getElementById("quality-body").innerHTML = "";

      const features = (data.features || []).filter((feature) => {
        const osmType = feature?.properties?.osm_type?.toUpperCase?.();
        return feature?.geometry && ["N", "W", "R"].includes(osmType);
      });
      const fieldStats = tableFields.map(() => ({ missing: 0, present: 0 }));

      features.forEach((el) => {
        const latLng = getFeatureLatLng(el);
        if (!latLng) return;
        const { lat, lon } = latLng;
        const properties = el.properties || {};
        const tags = properties.tags || {};

        const name = tags.name || `Unnamed ${category.slice(0, -1)}`; // Remove 's' for singular
        const street = tags["addr:street"] || "";
        const housenumber = tags["addr:housenumber"] || "";
        const unit = tags["addr:unit"] || "";
        const housename = tags["addr:housename"] || "";
        const postcode = tags["addr:postcode"] || "";

        // Format the house/unit part for display
        let houseDisplay = "";
        if (housenumber) {
          houseDisplay = housenumber;
        } else if (unit) {
          houseDisplay = `Unit ${unit}`;
        } else if (housename) {
          houseDisplay = housename;
        }

        const streetOrPlace = tags["addr:street"] || tags["addr:place"] || "";
        const addressValue = `${houseDisplay} ${streetOrPlace}, ${postcode}`.trim();
        // Whatever parts of the address there are, for places without a complete one
        const partialAddress = [`${houseDisplay} ${streetOrPlace}`.trim(), postcode].filter(Boolean).join(", ");

        const fieldStates = tableFields.map((field, fieldIndex) => {
          const state = getFieldState(field, { tags, properties, addressValue, report });
          if (state.present) fieldStats[fieldIndex].present++;
          else fieldStats[fieldIndex].missing++;
          return state;
        });

        // Choose the star count from the fields that count towards quality
        const missingFields = tableFields
          .filter((field, fieldIndex) => isQualityField(field) && !fieldStates[fieldIndex].present)
          .map((field) => field.display_name);
        const missingCount = missingFields.length;
        const stars = getStarCount(missingCount, qualityFieldCount);
        const icon = QUALITY_ICONS[stars];
        const completeCount = qualityFieldCount - missingCount;
        const qualityText = `${completeCount} of ${qualityFieldCount} fields complete`;

        const fixmes = getFixmes(tags);
        const popupFixmes = renderPopupFixmes(fixmes);

        const editTarget = {
          osmType: properties.osm_type,
          osmId: properties.osm_id || el.id,
          bounds: getEditBounds(el, latLng),
          name,
        };
        const editButton = renderEditButtons(editTarget);
        const popupContent = `
  <strong>${escapeHtml(name)}</strong><br/>
  ${tableFields
    .map((field, fieldIndex) => ({ field, state: fieldStates[fieldIndex] }))
    .filter(({ field }) => field.tag !== "name") // Already the heading
    .map(({ field, state }) => renderPopupField(field, state, { tags, partialAddress, report }))
    .join("")}
  ${popupFixmes}
  ${editButton}
  `;

        // The title gives the pin an accessible name; aria-label is set again on add because Leaflet
        // only applies `alt` to image icons
        const markerLabel = `${name || "Unnamed place"}: ${qualityText}`;
        const marker = L.marker([lat, lon], { icon, title: markerLabel, alt: markerLabel }).bindPopup(popupContent);
        marker.on("add", () => marker.getElement()?.setAttribute("aria-label", markerLabel));

        // Area reports also draw the area's outline and the features inside it
        let outline = null;
        let contentsLayer = null;
        if (isArea && el.geometry.type !== "Point") {
          outline = L.geoJSON(el, {
            style: { color: "#2f3e4e", weight: 2, fillOpacity: 0.12, dashArray: QUALITY_OUTLINE_DASHES[stars] },
          }).on("click", () => marker.openPopup());
          contentsLayer = buildContentsLayer(properties, mapGroups);
        }

        // The column filters this row matches
        const filterIds = new Set(
          tableFields.filter((field, fieldIndex) => isTableColumn(field) && !fieldStates[fieldIndex].present).map(getFieldId)
        );
        if (fixmes.length) filterIds.add(FIXME_COLUMN_ID);
        const row = document.createElement("tr");

        const markerIndex = allMarkers.length;
        allMarkers.push({
          marker: marker,
          outline: outline,
          contentsLayer: contentsLayer,
          icon: icon,
          stars: stars,
          name: name,
          address: isArea ? "" : `${houseDisplay} ${streetOrPlace} ${postcode}`.trim() || "Address not available",
          missingFields: missingFields,
          missingCount: missingCount,
          row: row,
          filterIds: filterIds,
        });

        // Add to quality table
        const fieldCells = tableFields
          .map((field, fieldIndex) => ({ field, state: fieldStates[fieldIndex] }))
          .filter(({ field }) => isTableColumn(field))
          .map(({ field, state }, columnIndex) => {
          const { present, text, detail } = state;
          const quality = isQualityField(field);
          // Counts and percentages are always shown; a missing tag is a warning only if it counts towards quality
          let value = present || field.contents || field.boundary ? escapeHtml(text) : quality ? "⚠ Missing" : "–";
          if (columnIndex === 0) {
            const label = present ? escapeHtml(text) : quality ? "⚠ Missing" : escapeHtml(name);
            value = `<a href="#" class="btn btn-link p-0 m-0 fw-semibold text-start pan-to-marker" data-marker-idx="${markerIndex}">${label}</a>`;
          }
          // One wrapper, so the count stays above the list in the stacked mobile layout
          if (detail.length) value = `<div>${value}${renderDetailList(detail, "table-detail")}</div>`;
          const cellClass = present ? "" : quality ? "text-danger fw-bold" : "text-muted";
          return `<td data-label="${escapeHtml(field.display_name)}" class="${cellClass}">${value}</td>`;
        }).join("");
        row.innerHTML = `${fieldCells}
    <td data-label="Fixme" class="col-fixme${fixmes.length ? "" : " text-muted"}">${fixmes.length ? `<div>${fixmes.map((message) => `<div class="table-fixme">${escapeHtml(message)}</div>`).join("")}</div>` : "–"}</td>
    <td data-label="Quality" class="col-quality">
      <div class="quality-row">
        <div class="quality-bar" role="img" aria-label="${qualityText}">
          <div class="quality-fill ${missingCount === 0 ? "quality-complete" : missingCount === qualityFieldCount ? "quality-missing" : "quality-partial"}"
               style="width: ${qualityFieldCount ? 100 - (missingCount / qualityFieldCount) * 100 : 0}%"></div>
        </div>
        <span class="quality-fraction" aria-hidden="true">${completeCount}/${qualityFieldCount}</span>
      </div>
    </td>
    <td data-label="Edit" class="col-edit">${renderEditButtons({ ...editTarget, compact: true })}</td>
    `;
        document.getElementById("quality-body").appendChild(row);
      });

      // Reset the filter, then add everything to the map
      document.getElementById("hideIncomplete").checked = false;
      allMarkers.forEach((item) => {
        updateItemLayers(item);
        filteredMarkers.push(item);
      });

      const total = features.length;

      // Update quality bars and per-column quality counts.
      const safeTotal = total || 0;
      tableFields.forEach((field, fieldIndex) => {
        if (!isTableColumn(field)) return;
        const percent = safeTotal ? Math.round(100 * fieldStats[fieldIndex].present / safeTotal) : 0;
        const id = getFieldId(field);
        const bar = document.getElementById(`${id}-bar`);
        bar.style.width = `${percent}%`;
        setQualityClass(bar, percent);
        document.getElementById(`${id}-quality-count`).textContent = `${fieldStats[fieldIndex].present}/${total}`;
        setFilterCount(id, fieldStats[fieldIndex].missing);
      });
      setFilterCount(FIXME_COLUMN_ID, allMarkers.filter((item) => item.filterIds.has(FIXME_COLUMN_ID)).length);
    })
    .catch((err) => {
      console.error("Failed to load or process data", err);
      document.getElementById("quality-body").innerHTML = `<tr><td colspan="${tableColumns.length + 3}" class="text-center text-danger">Failed to load data</td></tr>`;
    });
}

// Restrict the map to the configured area. Unless min_zoom is set, users can zoom out
// until the whole (padded) area fits the screen, and no further.
function applyMapConfig(mapConfig) {
  const bounds = L.latLngBounds(mapConfig.bounds).pad(mapConfig.bounds_padding || 0);

  const updateMinZoom = () => {
    map.setMinZoom(mapConfig.min_zoom ?? map.getBoundsZoom(bounds));
  };

  map.setMaxBounds(bounds);
  updateMinZoom();
  map.setView(mapConfig.center, mapConfig.zoom);
  map.on("resize", updateMinZoom);
}

// Load report definitions, render the category tabs, then load the first report
function renderCategoryTabs(reports) {
  const tabs = document.getElementById("categoryTabs");
  tabs.replaceChildren(
    ...reports.map((report) => {
      const tab = document.createElement("a");
      // Real links, so a report can be opened in a new tab or have its link copied
      tab.href = `#${encodeURIComponent(report.id)}`;
      tab.className = "category-tab";
      tab.dataset.reportId = report.id;
      tab.textContent = report.title;
      return tab;
    })
  );
}

// The report named in the URL fragment (e.g. #playgrounds), if it exists
function getReportIdFromHash() {
  let id = "";
  try {
    id = decodeURIComponent(location.hash.slice(1));
  } catch (e) {
    return null;
  }
  return reportsById[id] ? id : null;
}

/**
 * Shows a report: highlights its tab, updates the heading and loads its data.
 * With updateUrl, also adds it to the browser history as #<report id>, so the URL can be shared
 * and the back button returns to the previous report.
 */
function selectReport(reportId, { updateUrl = false, updateTitle = true } = {}) {
  const report = reportsById[reportId];
  if (!report) return;

  document.querySelectorAll(".category-tab").forEach((tab) => {
    tab.classList.toggle("active", tab.dataset.reportId === reportId);
  });

  if (updateTitle) {
    document.querySelector(".app-title").textContent = `${report.title} in Dundee`;
  }

  if (updateUrl && getReportIdFromHash() !== reportId) {
    history.pushState(null, "", `#${encodeURIComponent(reportId)}`);
  }

  currentCategory = reportId;
  loadCategoryData(reportId);
}

function fetchJson(url) {
  return fetch(url).then((res) => {
    if (!res.ok) throw new Error(`Request to ${url} failed: ${res.status}`);
    return res.json();
  });
}

Promise.all([fetchJson("/api/config"), fetchJson("/api/reports")])
  .then(([config, reports]) => {
    applyMapConfig(config.map);

    if (reports.length === 0) throw new Error("No reports defined");
    reports.forEach((report) => {
      reportTableFields[report.id] = report.table_fields;
      reportsById[report.id] = report;
    });
    renderCategoryTabs(reports);
    defaultReportId = reports[0].id;

    // Open the report in the URL fragment, or the first report. An unknown fragment is dropped.
    const hashReportId = getReportIdFromHash();
    if (!hashReportId && location.hash) {
      history.replaceState(null, "", location.pathname + location.search);
    }
    selectReport(hashReportId || defaultReportId, { updateTitle: !!hashReportId });
  })
  .catch((err) => {
    console.error("Failed to load reports", err);
    document.getElementById("quality-body").innerHTML = '<tr><td class="text-center text-danger">Failed to load reports</td></tr>';
  });

// Handle filter checkbox - use event delegation since the checkbox is created dynamically
document.addEventListener("change", function (e) {
  if (e.target && e.target.id === "hideIncomplete") {
    allMarkers.forEach(updateItemLayers);
  }
});

// Area contents only appear when zoomed in
map.on("zoomend", () => allMarkers.forEach(updateItemLayers));

// Handle category tab clicks - use event delegation since the tabs are rendered from the API
document.getElementById("categoryTabs").addEventListener("click", function (e) {
  const tab = e.target.closest(".category-tab");
  if (!tab) return;
  // Leave modified clicks (new tab, new window) to the browser
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();

  if (tab.dataset.reportId === currentCategory) return;
  selectReport(tab.dataset.reportId, { updateUrl: true });
});

// Back/forward buttons, or the fragment being edited by hand
window.addEventListener("hashchange", () => {
  const reportId = location.hash ? getReportIdFromHash() : defaultReportId;
  if (reportId && reportId !== currentCategory) selectReport(reportId);
});

// Handle "Pick a place" button click - use event delegation
document.addEventListener("click", function (e) {
  if (e.target && e.target.id === "pickPlaceBtn") {
    pickRandomPlace();
  }
});

// "Edit with JOSM" buttons, in both the table and map popups
document.addEventListener("click", function (e) {
  const button = e.target.closest?.(".edit-josm");
  if (button) openInJosm(button);
});

// Column filters: use event delegation since the headers are rendered per report
document.getElementById("quality-fields-header").addEventListener("click", function (e) {
  const button = e.target.closest(".column-filter");
  if (!button) return;
  const id = button.dataset.filterId;
  if (!activeTableFilters.delete(id)) activeTableFilters.add(id);
  applyTableFilters();
});

document.getElementById("clearTableFilters").addEventListener("click", () => {
  activeTableFilters.clear();
  applyTableFilters();
});

// Add event delegation for pan-to-marker links
document.getElementById("quality-body").addEventListener("click", function (e) {
  if (e.target && e.target.classList.contains("pan-to-marker")) {
    e.preventDefault();
    const idx = parseInt(e.target.getAttribute("data-marker-idx"), 10);
    const item = allMarkers[idx];
    if (item && item.marker) {
      map.flyTo(item.marker.getLatLng(), 17);
      item.marker.openPopup();
    }
  }
});
