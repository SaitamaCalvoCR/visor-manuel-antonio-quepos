const TILE_URL = "tiles/{z}/{x}/{y}.pbf";
const LAYER_ID = "predios";
const MAXZOOM = 20;
const DEFAULT_CENTER = [9.3882, -84.1350];
const DEFAULT_ZOOM = 12;
const numberCR = new Intl.NumberFormat("es-CR", { maximumFractionDigits: 2 });

const $ = (id) => document.getElementById(id);
const fmt = (value) => value === null || value === undefined || value === "" ? "Sin dato" : String(value);
const fmtNum = (value, suffix = "") => value === null || value === undefined || Number.isNaN(Number(value)) ? "Sin dato" : `${numberCR.format(Number(value))}${suffix}`;
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#039;" }[char]));

const USE_COLORS = {
  "Residencial": "#2563eb",
  "Comercial": "#f97316",
  "Otro / Sin clasificar": "#64748b"
};
const RISK_COLORS = {
  "Muy baja": "#16a34a",
  "Baja": "#84cc16",
  "Media": "#eab308",
  "Alta": "#f97316",
  "Muy alta": "#dc2626",
  "Sin dato": "#94a3b8"
};

let records = [];
let recordsByFid = new Map();
let rasterDefs = [];
let vectorDefs = [];
let rasterLayers = new Map();
let vectorLayers = new Map();
let activeAux = new Set();
let selectedId = null;
let activeStyle = "uso";
let prediosOpacity = 0.58;

function setStatus(text, color) {
  const el = $("status");
  if (!el) return;
  el.textContent = text;
  if (color) el.style.color = color;
}

const map = L.map("map", { minZoom: 8, maxZoom: MAXZOOM, zoomControl: true }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
map.createPane("raster-pane");
map.getPane("raster-pane").style.zIndex = 360;
map.createPane("predios-pane");
map.getPane("predios-pane").style.zIndex = 580;
map.createPane("vector-pane");
map.getPane("vector-pane").style.zIndex = 640;

const baseLayers = {
  osm: L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: MAXZOOM,
    attribution: "&copy; OpenStreetMap"
  }),
  carto: L.tileLayer("https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png", {
    maxZoom: MAXZOOM,
    subdomains: "abcd",
    attribution: "&copy; OpenStreetMap, &copy; CARTO"
  }),
  satelite: L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: MAXZOOM,
    attribution: "Imagenes &copy; Esri, Maxar, Earthstar Geographics"
  }),
  hibrido: L.layerGroup([
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: MAXZOOM,
      attribution: "Imagenes &copy; Esri, Maxar, Earthstar Geographics"
    }),
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: MAXZOOM
    }),
    L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: MAXZOOM
    })
  ])
};
let activeBase = "hibrido";
baseLayers[activeBase].addTo(map);

function useColor(value) {
  return USE_COLORS[value] || USE_COLORS["Otro / Sin clasificar"];
}
function riskColor(value) {
  return RISK_COLORS[value] || RISK_COLORS["Sin dato"];
}
function fillColor(props) {
  if (activeStyle === "riesgo") return riskColor(props.riesgo_mean || "Sin dato");
  return useColor(props.uso_probable || "Otro / Sin clasificar");
}
function predioStyle(props) {
  return {
    weight: 0.55,
    color: "#0f172a",
    fill: true,
    fillColor: fillColor(props || {}),
    fillOpacity: prediosOpacity
  };
}
const highlightStyle = {
  weight: 2.8,
  color: "#0f172a",
  fill: true,
  fillColor: "#ffffff",
  fillOpacity: 0.42
};

const predios = L.vectorGrid.protobuf(TILE_URL, {
  rendererFactory: L.svg.tile,
  pane: "predios-pane",
  interactive: true,
  maxNativeZoom: 16,
  getFeatureId: (feature) => feature.properties.fid,
  vectorTileLayerStyles: { [LAYER_ID]: predioStyle }
}).addTo(map);

predios.on("click", (event) => {
  const fid = String(event.layer.properties.fid);
  const record = recordsByFid.get(fid) || event.layer.properties;
  selectRecord(record, { centerMap: false });
  L.DomEvent.stop(event);
});
predios.on("load", () => setStatus("Listo", "#86efac"));
predios.on("tileerror", () => setStatus("Revisa servidor local", "#fca5a5"));

function redrawPredios() {
  if (typeof predios.redraw === "function") predios.redraw();
  if (selectedId !== null) predios.setFeatureStyle(selectedId, highlightStyle);
}

async function fetchJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  return response.json();
}

function layerRow(def, type) {
  const detail = type === "raster" ? "raster georreferenciado" : `${numberCR.format(def.features || 0)} elementos`;
  const checked = ["dem", "uso_suelo", "riesgo", "areas_silvestres"].includes(def.id) ? "checked" : "";
  const opacity = Math.round(Number(def.opacity || 0.7) * 100);
  return `<div class="layer-item">
    <label class="check-row">
      <input type="checkbox" ${checked} data-layer-toggle="${escapeHtml(def.id)}" data-layer-type="${type}" />
      <span><strong>${escapeHtml(def.title)}</strong><small>${escapeHtml(detail)}</small></span>
    </label>
    <label>
      Opacidad
      <input type="range" min="15" max="100" value="${opacity}" data-layer-opacity="${escapeHtml(def.id)}" data-layer-type="${type}" />
    </label>
  </div>`;
}

function renderLayerControls() {
  $("layer-count").textContent = `${rasterDefs.length + vectorDefs.length} capas`;
  $("layer-controls").innerHTML = [
    ...rasterDefs.map((def) => layerRow(def, "raster")),
    ...vectorDefs.map((def) => layerRow(def, "vector"))
  ].join("");
  document.querySelectorAll("[data-layer-toggle]").forEach((input) => {
    input.addEventListener("change", (event) => toggleLayer(event.target.dataset.layerToggle, event.target.dataset.layerType, event.target.checked));
  });
  document.querySelectorAll("[data-layer-opacity]").forEach((input) => {
    input.addEventListener("input", (event) => setLayerOpacity(event.target.dataset.layerToggle || event.target.dataset.layerOpacity, event.target.dataset.layerType, Number(event.target.value) / 100));
  });
}

async function ensureRaster(def) {
  if (!rasterLayers.has(def.id)) {
    rasterLayers.set(def.id, L.imageOverlay(def.url, def.bounds, {
      pane: "raster-pane",
      opacity: Number(def.opacity || 0.7),
      interactive: false
    }));
  }
  return rasterLayers.get(def.id);
}

function vectorStyle(feature, def) {
  return {
    color: "#0f766e",
    weight: 2.3,
    opacity: Number(def.opacity || 0.82),
    fill: true,
    fillColor: "#14b8a6",
    fillOpacity: Number(def.opacity || 0.82) * 0.28
  };
}

function vectorPopup(feature) {
  const p = feature.properties || {};
  const rows = [
    ["Nombre", fmt(p.nombre_asp)],
    ["Categoria", fmt(p.cat_manejo)],
    ["Estatus", fmt(p.estatus)],
    ["Area", fmtNum(p.area_hecta, " ha")]
  ];
  return `<strong>Area silvestre protegida</strong>` + rows.map(([label, value]) => `<br><span>${escapeHtml(label)}:</span> ${escapeHtml(value)}`).join("");
}

async function ensureVector(def) {
  if (!vectorLayers.has(def.id)) {
    const data = await fetchJson(def.url);
    const layer = L.geoJSON(data, {
      pane: "vector-pane",
      style: (feature) => vectorStyle(feature, def),
      onEachFeature: (feature, featureLayer) => featureLayer.bindPopup(vectorPopup(feature))
    });
    vectorLayers.set(def.id, layer);
  }
  return vectorLayers.get(def.id);
}

async function toggleLayer(id, type, enabled) {
  const defs = type === "raster" ? rasterDefs : vectorDefs;
  const def = defs.find((item) => item.id === id);
  if (!def) return;
  const layer = type === "raster" ? await ensureRaster(def) : await ensureVector(def);
  if (enabled) {
    layer.addTo(map);
    if (layer.bringToFront) layer.bringToFront();
    activeAux.add(id);
  } else {
    if (map.hasLayer(layer)) map.removeLayer(layer);
    activeAux.delete(id);
  }
  buildLegend();
}

function setLayerOpacity(id, type, opacity) {
  const defs = type === "raster" ? rasterDefs : vectorDefs;
  const def = defs.find((item) => item.id === id);
  if (!def) return;
  def.opacity = opacity;
  const layer = type === "raster" ? rasterLayers.get(id) : vectorLayers.get(id);
  if (!layer) return;
  if (type === "raster" && layer.setOpacity) layer.setOpacity(opacity);
  if (type === "vector" && layer.setStyle) layer.setStyle((feature) => vectorStyle(feature, def));
  buildLegend();
}

function buildLegend() {
  const sections = [];
  const predioLegend = activeStyle === "riesgo"
    ? Object.entries(RISK_COLORS).map(([label, color]) => [label, color])
    : Object.entries(USE_COLORS).map(([label, color]) => [label, color]);
  sections.push(`<div class="legend-section"><p class="legend-title">Predios</p>${predioLegend.map(([label, color]) => `<div class="lg-row"><span class="sw" style="background:${color}"></span>${escapeHtml(label)}</div>`).join("")}</div>`);
  rasterDefs.forEach((def) => {
    if (!activeAux.has(def.id)) return;
    sections.push(`<div class="legend-section"><p class="legend-title">${escapeHtml(def.title)}</p>${(def.legend || []).map(([label, color]) => `<div class="lg-row"><span class="sw" style="background:${color}"></span>${escapeHtml(label)}</div>`).join("")}</div>`);
  });
  vectorDefs.forEach((def) => {
    if (!activeAux.has(def.id)) return;
    sections.push(`<div class="legend-section"><p class="legend-title">${escapeHtml(def.title)}</p>${(def.legend || []).map(([label, color]) => `<div class="lg-row"><span class="sw" style="background:${color}"></span>${escapeHtml(label)}</div>`).join("")}</div>`);
  });
  $("legend").innerHTML = sections.join("");
}

function bannerClass(record) {
  const uso = record.uso_probable || "";
  if (uso.includes("Residencial")) return "use-residencial";
  if (uso.includes("Comercial")) return "use-comercial";
  return "use-otro";
}

function field(label, value) {
  return `<div class="field"><span>${escapeHtml(label)}</span><strong>${escapeHtml(fmt(value))}</strong></div>`;
}

function renderFicha(record) {
  $("ficha-body").innerHTML = `<div class="use-banner ${bannerClass(record)}">
    <h3>${escapeHtml(fmt(record.uso_probable))}</h3>
    <p>${escapeHtml(fmt(record.zona_ont))}</p>
  </div>
  <div class="field-grid">
    ${field("Codigo predial", record.id_predial)}
    ${field("Plano / carne", record.plano)}
    ${field("Area", fmtNum(record.area_m2, " m2"))}
    ${field("Codigo ONT", record.codigo_ont)}
    ${field("Traslape ONT", fmtNum(record.pct_traslape_zh, "%"))}
    ${field("Riesgo medio", record.riesgo_mean)}
    ${field("Riesgo maximo", record.riesgo_max)}
    ${field("Indice medio", record.susc_mean)}
    ${field("Pendiente media", fmtNum(record.pend_mean, " grados"))}
    ${field("Inclinacion", record.inclinacion)}
  </div>`;
}

function selectRecord(record, options = {}) {
  if (!record) return;
  if (selectedId !== null) predios.resetFeatureStyle(selectedId);
  selectedId = Number(record.fid);
  predios.setFeatureStyle(selectedId, highlightStyle);
  renderFicha(record);
  if (options.centerMap !== false && Array.isArray(record.center)) {
    map.setView(record.center, Math.max(map.getZoom(), 17), { animate: true });
  }
}

function renderSearch() {
  const query = $("search").value.trim().toLowerCase();
  const target = $("search-results");
  if (!query) {
    target.innerHTML = `<p class="empty-state">Sin filtro activo.</p>`;
    $("search-count").textContent = "-";
    return;
  }
  const hits = records.filter((record) => [
    record.id_predial,
    record.plano,
    record.uso_probable,
    record.riesgo_mean,
    record.riesgo_max,
    record.codigo_ont,
    record.zona_ont
  ].some((value) => String(value || "").toLowerCase().includes(query))).slice(0, 80);
  $("search-count").textContent = `${hits.length} visibles`;
  target.innerHTML = hits.length ? hits.map((record) => {
    const cls = (record.uso_probable || "").includes("Residencial") ? "residencial" : (record.uso_probable || "").includes("Comercial") ? "comercial" : "otro";
    return `<button class="result-item" type="button" data-fid="${record.fid}">
      <span class="result-main"><strong>${escapeHtml(fmt(record.id_predial))}</strong><span>${escapeHtml(fmt(record.zona_ont))}</span></span>
      <span class="pill ${cls}">${escapeHtml(fmt(record.etiqueta_uso || record.uso_probable))}</span>
    </button>`;
  }).join("") : `<p class="empty-state">Sin coincidencias.</p>`;
  target.querySelectorAll("[data-fid]").forEach((button) => {
    button.addEventListener("click", () => selectRecord(recordsByFid.get(button.dataset.fid)));
  });
}

async function init() {
  try {
    const [index, rasterManifest, vectorManifest] = await Promise.all([
      fetchJson("data/predios_index.json"),
      fetchJson("layers/rasters/rasters_manifest.json"),
      fetchJson("layers/vector_manifest.json")
    ]);
    records = index.records || [];
    recordsByFid = new Map(records.map((record) => [String(record.fid), record]));
    rasterDefs = rasterManifest.rasters || [];
    vectorDefs = vectorManifest.vectors || [];
    $("metric-total").textContent = numberCR.format(index.summary?.total || records.length);
    const usoEntries = Object.entries(index.summary?.uso || {}).sort((a, b) => Number(b[1]) - Number(a[1]));
    $("metric-use").textContent = usoEntries.length ? usoEntries[0][0] : "-";
    if (index.summary?.bounds) map.fitBounds(index.summary.bounds, { padding: [22, 22] });
    renderLayerControls();
    buildLegend();
    for (const item of document.querySelectorAll("[data-layer-toggle]:checked")) {
      await toggleLayer(item.dataset.layerToggle, item.dataset.layerType, true);
    }
    setStatus("Listo", "#86efac");
  } catch (error) {
    console.error(error);
    setStatus("Error de carga", "#fca5a5");
  }
}

$("base-layer-select").addEventListener("change", (event) => {
  map.removeLayer(baseLayers[activeBase]);
  activeBase = event.target.value;
  baseLayers[activeBase].addTo(map);
});
$("style-mode").addEventListener("change", (event) => {
  activeStyle = event.target.value;
  redrawPredios();
  buildLegend();
});
$("predios-opacity").addEventListener("input", (event) => {
  prediosOpacity = Number(event.target.value) / 100;
  redrawPredios();
});
$("predios-toggle").addEventListener("change", (event) => {
  if (event.target.checked) predios.addTo(map);
  else map.removeLayer(predios);
});
$("search").addEventListener("input", renderSearch);
$("ficha-close").addEventListener("click", () => {
  if (selectedId !== null) predios.resetFeatureStyle(selectedId);
  selectedId = null;
  $("ficha-body").innerHTML = `<p class="hint">Seleccione un predio para ver uso, riesgo y zona ONT.</p>`;
});
$("left-panel-toggle").addEventListener("click", () => {
  $("left-panel").classList.toggle("collapsed");
  setTimeout(() => map.invalidateSize(), 220);
});

init();
