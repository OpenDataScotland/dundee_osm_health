// Report definitions, populated from /api/reports on load
const reportTableFields = {};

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
        <div class="legend-item">
          <img src="https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-green.png" class="legend-marker" alt="Complete" />
          <span>Complete</span>
        </div>
        <div class="legend-item">
          <img src="https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-orange.png" class="legend-marker" alt="Partial" />
          <span>Partial</span>
        </div>
        <div class="legend-item">
          <img src="https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-red.png" class="legend-marker" alt="Missing" />
          <span>Missing</span>
        </div>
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

// Define colour-coded icons
const iconRed = L.icon({
  iconUrl: "https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-red.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

const iconOrange = L.icon({
  iconUrl: "https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-orange.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

const iconGreen = L.icon({
  iconUrl: "https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-green.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
});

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

// Store markers for filtering
let allMarkers = [];
let filteredMarkers = [];
let currentCategory = null; // Set to the first report once reports have loaded
let currentPickedItem = null; // Track the currently picked place

// Green when nothing is missing, red when every field is missing, orange otherwise
function getQualityIcon(missingCount, fieldCount) {
  if (missingCount === 0) return iconGreen;
  if (missingCount >= fieldCount) return iconRed;
  return iconOrange;
}

function getTableFields(category) {
  return reportTableFields[category] || [];
}

function getFieldId(field) {
  return field.tag.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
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

function renderTableHeaders(fields) {
  const header = document.getElementById("quality-fields-header");
  header.innerHTML = fields
    .map((field) => {
      const id = getFieldId(field);
      return `<th data-field-id="${id}">${field.display_name}<div class="quality-bar"><div id="${id}-bar" class="quality-fill"><span id="${id}-quality-count" class="quality-count"></span></div></div></th>`;
    })
    .join("") + '<th>Quality</th><th>Edit</th>';
}

// Function to pick a random place with low quality data
function pickRandomPlace() {
  // Get markers with missing data (red or orange)
  const lowQualityMarkers = allMarkers.filter((item) => item.missingCount > 0);

  if (lowQualityMarkers.length === 0) {
    alert("No places with missing data found in this category!");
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
  pickedMarker.setIcon(
    L.icon({
      iconUrl: "https://raw.githubusercontent.com/pointhi/leaflet-color-markers/master/img/marker-icon-blue.png",
      shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
      iconSize: [25, 41],
      iconAnchor: [12, 41],
      popupAnchor: [1, -34],
      shadowSize: [41, 41],
    })
  );

  currentPickedItem = pickedItem;

  // Center map on the picked marker
  map.setView(pickedMarker.getLatLng(), 16);

  // Open the popup
  pickedMarker.openPopup();

  // Update the pick place info
  const popupContent = pickedMarker.getPopup().getContent();
  const tempDiv = document.createElement("div");
  tempDiv.innerHTML = popupContent;

  const name = tempDiv.querySelector("strong")?.textContent || "Unknown place";
  const address = tempDiv.querySelector("br")?.nextSibling?.textContent?.trim() || "Address not available";

  // Determine missing issues
  const issues = pickedItem.missingFields;

  document.getElementById("pickedPlaceName").textContent = name;
  document.getElementById("pickedPlaceAddress").textContent = address;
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

// Function to load data for a specific category
function loadCategoryData(category) {
  const tableFields = getTableFields(category);
  renderTableHeaders(tableFields);

  // Clear existing data
  allMarkers.forEach((item) => {
    map.removeLayer(item.marker);
  });
  allMarkers = [];
  filteredMarkers = [];
  currentPickedItem = null; // Reset picked place
  document.getElementById("quality-body").innerHTML = "";
  document.getElementById("pickPlaceInfo").style.display = "none"; // Hide picked place info

  // Show loading state
  const loadingDiv = document.createElement("div");
  loadingDiv.innerHTML = `<tr><td colspan="${tableFields.length + 2}" class="text-center">Loading...</td></tr>`;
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

      features.forEach((el, idx) => {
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
        const hours = tags.opening_hours || null;
        const website = tags.website;

        // Format the house/unit part for display
        let houseDisplay = "";
        if (housenumber) {
          houseDisplay = housenumber;
        } else if (unit) {
          houseDisplay = `Unit ${unit}`;
        } else if (housename) {
          houseDisplay = housename;
        }

        const fieldPresence = tableFields.map((field, fieldIndex) => {
          const present = hasTableField(field, tags);
          if (present) fieldStats[fieldIndex].present++;
          else fieldStats[fieldIndex].missing++;
          return present;
        });

        // Choose icon colour
        const missingFields = tableFields.filter((field, fieldIndex) => !fieldPresence[fieldIndex]).map((field) => field.display_name);
        const missingCount = missingFields.length;
        const icon = getQualityIcon(missingCount, tableFields.length);

        const streetOrPlace = tags["addr:street"] || tags["addr:place"] || "";

        const osmEditType = getOsmEditType(properties.osm_type);
        const osmId = properties.osm_id || el.id;
        const editUrl = `https://www.openstreetmap.org/edit?editor=id&${osmEditType}=${osmId}`;
        const popupContent = `
  <strong>${name}</strong><br/>
  ${houseDisplay} ${streetOrPlace}<br/>
  ${postcode}<br/>
  ${website ? `<a href="${website}" target="_blank">Website</a><br/>` : ""}
  ${hours ? `Opening hours: ${hours}<br/>` : ""}
  ${osmId ? `<a href="${editUrl}" target="_blank" class="btn btn-sm btn-primary mt-2">Update this</a>` : ""}
  `;

        const marker = L.marker([lat, lon], { icon }).bindPopup(popupContent);
        allMarkers.push({
          marker: marker,
          icon: icon,
          missingFields: missingFields,
          missingCount: missingCount,
          tableRowIndex: idx, // Track index for table row
        });

        // Add to quality table
        const row = document.createElement("tr");
        const fieldCells = tableFields.map((field, fieldIndex) => {
          const present = fieldPresence[fieldIndex];
          const value = getTableFieldValue(field, tags, `${houseDisplay} ${streetOrPlace}, ${postcode}`.trim());
          const cellValue = fieldIndex === 0
            ? `<a href="#" class="btn btn-link p-0 m-0 fw-semibold pan-to-marker" data-marker-idx="${idx}">${present ? value : "⚠ Missing"}</a>`
            : (present ? value : "⚠ Missing");
          return `<td data-label="${field.display_name}" class="${present ? "" : "text-danger fw-bold"}">${cellValue}</td>`;
        }).join("");
        row.innerHTML = `${fieldCells}
    <td data-label="Quality">
      <div class="quality-bar">
        <div class="quality-fill ${missingCount === 0 ? "quality-complete" : missingCount === tableFields.length ? "quality-missing" : "quality-partial"}" 
             style="width: ${tableFields.length ? 100 - (missingCount / tableFields.length) * 100 : 0}%"></div>
      </div>
    </td>
    <td data-label="Edit">
      <a href="${editUrl}" target="_blank"
      style="display:inline-block; padding:4px 8px; background-color:#0d6efd; color:#fff; text-decoration:none; border-radius:4px; font-size:0.875rem; font-weight:500;">
      Update this
      </a>
    </td>
    `;
        document.getElementById("quality-body").appendChild(row);
      });

      // Add all markers to map initially
      allMarkers.forEach((item) => {
        item.marker.addTo(map);
        filteredMarkers.push(item);
      });

      const total = features.length;

      // Update quality bars and per-column quality counts.
      const safeTotal = total || 0;
      tableFields.forEach((field, fieldIndex) => {
        const percent = safeTotal ? Math.round(100 * fieldStats[fieldIndex].present / safeTotal) : 0;
        const id = getFieldId(field);
        const bar = document.getElementById(`${id}-bar`);
        bar.style.width = `${percent}%`;
        setQualityClass(bar, percent);
        document.getElementById(`${id}-quality-count`).textContent = `${fieldStats[fieldIndex].present}/${total}`;
      });

      // Reset filter checkbox
      document.getElementById("hideIncomplete").checked = false;
    })
    .catch((err) => {
      console.error("Failed to load or process data", err);
      document.getElementById("quality-body").innerHTML = `<tr><td colspan="${tableFields.length + 2}" class="text-center text-danger">Failed to load data</td></tr>`;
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
    ...reports.map((report, index) => {
      const tab = document.createElement("a");
      tab.href = "#";
      tab.className = `category-tab${index === 0 ? " active" : ""}`;
      tab.dataset.reportId = report.id;
      tab.textContent = report.title;
      return tab;
    })
  );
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
    });
    renderCategoryTabs(reports);
    currentCategory = reports[0].id;
    loadCategoryData(currentCategory);
  })
  .catch((err) => {
    console.error("Failed to load reports", err);
    document.getElementById("quality-body").innerHTML = '<tr><td class="text-center text-danger">Failed to load reports</td></tr>';
  });

// Handle filter checkbox - use event delegation since the checkbox is created dynamically
document.addEventListener("change", function (e) {
  if (e.target && e.target.id === "hideIncomplete") {
    const hideIncomplete = e.target.checked;

    // Remove all markers from map
    allMarkers.forEach((item) => {
      map.removeLayer(item.marker);
    });

    // Add back filtered markers
    allMarkers.forEach((item) => {
      if (!hideIncomplete || item.missingCount === 0) {
        item.marker.addTo(map);
      }
    });
  }
});

// Handle category tab clicks - use event delegation since the tabs are rendered from the API
document.getElementById("categoryTabs").addEventListener("click", function (e) {
  const tab = e.target.closest(".category-tab");
  if (!tab) return;
  e.preventDefault();

  // Remove active class from all tabs
  document.querySelectorAll(".category-tab").forEach((t) => t.classList.remove("active"));

  // Add active class to clicked tab
  tab.classList.add("active");

  // Get the category ID and load data
  const categoryId = tab.getAttribute("data-report-id");
  currentCategory = categoryId;

  // Update the title
  const categoryTitle = tab.textContent;
  document.querySelector(".app-title").textContent = `${categoryTitle} in Dundee`;

  // Load data for the selected category
  loadCategoryData(categoryId);
});

// Handle "Pick a place" button click - use event delegation
document.addEventListener("click", function (e) {
  if (e.target && e.target.id === "pickPlaceBtn") {
    pickRandomPlace();
  }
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
