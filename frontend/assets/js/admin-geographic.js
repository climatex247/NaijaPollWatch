(() => {
  const $ = id => document.getElementById(id);

  async function apiFetch(url, options = {}) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await fetch(new URL(url, window.location.origin), {
          cache: "no-store",
          credentials: "same-origin",
          ...options
        });
      } catch (error) {
        lastError = error;
        if (attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
        }
      }
    }
    throw new Error("The geographic service cannot be reached. Check your connection and tap Refresh Data.");
  }

  const state = {
    map: null,
    markers: [],
    reports: [],
    states: [],
    pollingUnitLayer: null,
    pollingUnits: [],
    unitMarkers: [],
    roadRouteLayer: null,
    situationMarkers: [],
    situationPoints: [],
    lgaCodeToName: {},
    lgaNameToCode: {},
    boundaryLayers: [],
    boundaryRequest: 0,
    situationLayerVisible: false,
    pollingUnitRequest: 0
  };

  function hasValidMapCoordinates(unit) {
    if (!unit || unit.latitude == null || unit.longitude == null ||
        unit.latitude === '' || unit.longitude === '') return false;
    const lat = Number(unit.latitude);
    const lng = Number(unit.longitude);
    return Number.isFinite(lat) && Number.isFinite(lng) &&
      lat >= 4 && lat <= 14 && lng >= 2 && lng <= 15;
  }

  const markerColors = {
    pending: "#d97706",
    reviewing: "#0284c7",
    verified: "#16a34a",
    rejected: "#dc2626"
  };

  function notice(message, error = false) {
    const box = $("geoNotice");
    box.replaceChildren();

    if (!message) return;

    const item = document.createElement("div");
    item.className = error ? "notice error" : "notice";
    item.textContent = message;
    box.appendChild(item);
  }

  function number(id, value) {
    $(id).textContent = Number(value || 0).toLocaleString();
  }

  function addMarker(report) {
    const lat = Number(report.latitude ?? report.gps_latitude);
    const lng = Number(report.longitude ?? report.gps_longitude);

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return;

    const status = String(report.status || "pending").toLowerCase();
    const color = markerColors[status] || "#64748b";

    const marker = L.circleMarker([lat, lng], {
      radius: 8,
      color,
      fillColor: color,
      fillOpacity: 0.75
    });

    const details = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = report.reference || report.report_reference || "Election report";

    const location = document.createElement("p");
    location.textContent = [
      report.state,
      report.local_government || report.lga,
      report.ward
    ].filter(Boolean).join(", ");

    const pollingUnit = document.createElement("p");
    pollingUnit.textContent = `Polling unit: ${report.polling_unit || "Not recorded"}`;

    const category = document.createElement("p");
    category.textContent = `Category: ${report.category || "Not specified"}`;

    const recordType = document.createElement("p");
    recordType.textContent = `Record: ${report.record_type || "Election report"}`;

    const reportStatus = document.createElement("p");
    reportStatus.textContent = `Status: ${status}`;

    details.append(title, location, pollingUnit, category, recordType, reportStatus);

    marker.bindPopup(details);
    marker.addTo(state.map);
    state.markers.push(marker);
  }

  function renderTable(reports) {
    const body = $("locationRows");
    body.replaceChildren();

    if (!reports.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 8;
      cell.textContent = "No reports match these filters.";
      row.appendChild(cell);
      body.appendChild(row);
      return;
    }

    reports.forEach(report => {
      const row = document.createElement("tr");

      const values = [
        report.reference || report.report_reference,
        report.state,
        report.local_government || report.lga,
        report.ward,
        report.polling_unit,
        report.category,
        report.status,
        report.created_at
          ? new Date(report.created_at).toLocaleDateString()
          : "—"
      ];

      values.forEach(value => {
        const cell = document.createElement("td");
        cell.textContent = value == null ? "—" : String(value);
        row.appendChild(cell);
      });

      body.appendChild(row);
    });
  }

  function populateStates(reports) {
    const select = $("stateFilter");
    const current = select.value;

    const names = new Map();
    state.states.forEach(item => {
      if (item.name) names.set(normalizeArea(item.name), item.name);
    });
    reports.forEach(report => {
      if (report.state && !names.has(normalizeArea(report.state))) {
        names.set(normalizeArea(report.state), report.state);
      }
    });
    const states = [...names.values()].sort();

    select.replaceChildren();

    const all = document.createElement("option");
    all.value = "";
    all.textContent = "All States";
    select.appendChild(all);

    states.forEach(name => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    });

    const retained = states.find(name => normalizeArea(name) === normalizeArea(current));
    select.value = retained || "";
  }

  function stateForName(name) {
    const normalized = normalizeArea(name);
    return state.states.find(item => normalizeArea(item.name) === normalized) || null;
  }

  function clearPollingUnitLayer(message) {
    state.pollingUnitRequest++;
    if (state.pollingUnitLayer && state.map) state.map.removeLayer(state.pollingUnitLayer);
    if (state.roadRouteLayer && state.map) state.map.removeLayer(state.roadRouteLayer);
    state.pollingUnitLayer = null;
    state.roadRouteLayer = null;
    state.pollingUnits = [];
    state.unitMarkers = [];
    if (message) $("puNotice").textContent = message;
  }

  async function syncPollingMapToReportState() {
    const selectedName = $("stateFilter").value;
    const selected = selectedName ? stateForName(selectedName) : null;
    $("puState").value = selected ? String(selected.code) : "";
    if (selected) {
      await loadPollingUnits();
    } else {
      clearPollingUnitLayer(selectedName
        ? "No official state-code match for this report filter. Select the polling-unit state directly to load its register."
        : "All-state report view. Select a state to load its polling-unit register.");
    }
  }

  let lgaDirectoryRequest = 0;

  async function populateLGAs(reports) {
    const select = $("lgaFilter");
    const current = select.value;
    const selectedStateName = $("stateFilter").value;
    const requestId = ++lgaDirectoryRequest;
    let lgas = [];

    const selectedState = state.states.find(item =>
      normalizeArea(item.name) === normalizeArea(selectedStateName)
    );
    if (selectedState) {
      try {
        const response = await apiFetch("/api/geo/lgas?stateCode=" + encodeURIComponent(selectedState.code));
        const data = await response.json();
        if (!response.ok || !data.success || !Array.isArray(data.lgas)) {
          throw new Error(data.message || "Could not load the complete LGA directory.");
        }
        lgas = data.lgas.map(item => item.name).filter(Boolean);
        state.lgaCodeToName = {};
        state.lgaNameToCode = {};
        data.lgas.forEach(item => {
          if (item.code != null && item.name) {
            state.lgaCodeToName[String(item.code)] = item.name;
            state.lgaNameToCode[normalizeArea(item.name)] = String(item.code);
          }
        });
      } catch (error) {
        lgas = reports
          .filter(report => report.state === selectedStateName)
          .map(report => report.local_government || report.lga)
          .filter(Boolean);
        notice("The full LGA directory could not be reached; showing LGAs present in reports.", true);
      }
    } else if (!selectedStateName) {
      lgas = reports.map(report => report.local_government || report.lga).filter(Boolean);
    }

    lgas = [...new Set(lgas)].sort();
    if (requestId !== lgaDirectoryRequest) return;

    if (requestId !== lgaDirectoryRequest) return;

    select.replaceChildren();
    const all = document.createElement("option");
    all.value = "";
    all.textContent = "All LGAs";
    select.appendChild(all);
    lgas.forEach(name => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    });
    select.value = lgas.includes(current) ? current : "";
  }

  function normalizeArea(value) {
    return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function removeAdminBoundaries() {
    state.boundaryRequest++;
    state.boundaryLayers.forEach(layer => state.map?.removeLayer(layer));
    state.boundaryLayers = [];
  }

  // Administrative outlines are visual reference layers, separate from GPS markers.
  // ADM1 uses the lightweight SimpleMaps Nigeria state file; ADM2 uses the
  // pinned geoBoundaries LGA snapshot. Both are public datasets with attribution.
  const boundaryDataCache = { ADM1: null, ADM2: null };
  const boundaryDataPromises = { ADM1: null, ADM2: null };
  const boundarySnapshot = "9469f09";
  const boundaryMetadata = {
    ADM1: {
      boundarySource: "SimpleMaps Nigeria administrative map",
      boundaryYearRepresented: "Not stated in the source file",
      boundaryLicense: "SimpleMaps data terms"
    },
    ADM2: {
      boundarySource: "GRID3 via geoBoundaries",
      boundaryYearRepresented: "2022",
      boundaryLicense: "CC BY 4.0"
    }
  };

  async function fetchNigeriaBoundaryLevel(level) {
    if (!["ADM1", "ADM2"].includes(level)) throw new Error("Unsupported boundary level.");
    if (boundaryDataCache[level]) return boundaryDataCache[level];
    if (!boundaryDataPromises[level]) {
      boundaryDataPromises[level] = (async () => {
        const sources = level === "ADM1"
          ? ["https://simplemaps.com/static/svg/country/ng/admin1/ng.json"]
          : ["https://media.githubusercontent.com/media/wmgeolab/geoBoundaries/" +
             boundarySnapshot + "/releaseData/gbOpen/NGA/ADM2/geoBoundaries-NGA-ADM2_simplified.geojson"];
        let lastError = null;
        for (const url of sources) {
          try {
            const response = await fetch(url, {
              cache: "force-cache",
              signal: AbortSignal.timeout(15000)
            });
            if (!response.ok) throw new Error("HTTP " + response.status);
            const geojson = await response.json();
            if (!Array.isArray(geojson.features) || !geojson.features.length) {
              throw new Error("The boundary file was empty or invalid.");
            }
            boundaryDataCache[level] = { geojson, metadata: boundaryMetadata[level] };
            return boundaryDataCache[level];
          } catch (error) {
            lastError = error;
          }
        }
        throw lastError || new Error("No boundary source responded.");
      })().catch(error => {
        boundaryDataPromises[level] = null;
        throw new Error("Nigeria " + level + " boundary download failed: " + (error.message || "network timeout"));
      });
    }
    return boundaryDataPromises[level];
  }

  function boundaryProperty(properties, names) {
    for (const name of names) {
      const value = properties?.[name];
      if (value != null && String(value).trim()) return String(value).trim();
    }
    return "";
  }

  async function loadAdminBoundaries() {
    const requestId = ++state.boundaryRequest;
    state.boundaryLayers.forEach(layer => state.map?.removeLayer(layer));
    state.boundaryLayers = [];

    const stateName = $("stateFilter").value;
    const lgaName = $("lgaFilter").value;
    if (!stateName || !state.map) return;

    const normalizeBoundaryName = value => {
      const normalized = normalizeArea(value);
      if (normalized === "fct" || normalized === "federalcapitalterritory" ||
          normalized === "abuja" || normalized === "abuja municipal") return "federalcapitalterritory";
      if (normalized === "nasarawa" || normalized === "nassarawa") return "nassarawa";
      return normalized;
    };

    try {
      const stateResult = await fetchNigeriaBoundaryLevel("ADM1");
      let lgaResult = null;
      let lgaBoundaryError = null;
      if (lgaName) {
        try {
          lgaResult = await fetchNigeriaBoundaryLevel("ADM2");
        } catch (error) {
          lgaBoundaryError = error;
        }
      }
      if (requestId !== state.boundaryRequest) return;

      const wantedState = normalizeBoundaryName(stateName);
      const stateFeatures = stateResult.geojson.features.filter(feature => {
        const props = feature.properties || {};
        const name = boundaryProperty(props, ["shapeName", "ADM1_EN", "ADM1_NAME", "state_name", "STATE_NAME", "name"]);
        return normalizeBoundaryName(name) === wantedState;
      });
      if (!stateFeatures.length) {
        throw new Error("No matching state boundary in ADM1 for " + stateName + ".");
      }

      const stateLayer = L.geoJSON({ type: "FeatureCollection", features: stateFeatures }, {
        style: { color: "#0f766e", weight: 3, opacity: 0.95, fillColor: "#14b8a6", fillOpacity: 0.07 }
      }).addTo(state.map);
      state.boundaryLayers.push(stateLayer);
      let focusLayer = stateLayer;

      if (lgaName && lgaResult) {
        const lgaFeatures = lgaResult.geojson.features.filter(feature => {
          const props = feature.properties || {};
          const localName = boundaryProperty(props, ["shapeName", "ADM2_EN", "ADM2_NAME", "lga_name", "LGA_NAME", "name"]);
          if (normalizeArea(localName) !== normalizeArea(lgaName)) return false;
          // geoBoundaries ADM2 features identify Nigeria as shapeGroup, not
          // their parent state. Restrict same-named LGAs spatially to ADM1.
          const candidate = L.geoJSON(feature).getBounds();
          const parentBounds = stateLayer.getBounds();
          return candidate.isValid() && parentBounds.isValid() && parentBounds.intersects(candidate);
        });
        if (requestId !== state.boundaryRequest) return;
        if (lgaFeatures.length) {
          const lgaLayer = L.geoJSON({ type: "FeatureCollection", features: lgaFeatures }, {
            style: { color: "#b45309", weight: 3, opacity: 1, fillColor: "#f59e0b", fillOpacity: 0.13 }
          }).addTo(state.map);
          state.boundaryLayers.push(lgaLayer);
          focusLayer = lgaLayer;
        } else {
          notice("State boundary loaded, but geoBoundaries has no matching LGA named " + lgaName + " under " + stateName + ". GPS markers remain available.", true);
        }
      }

      if (lgaName && lgaBoundaryError) {
        notice("State boundary loaded. LGA outline is temporarily unavailable; polling-unit and incident GPS markers remain available.", true);
      }

      const bounds = focusLayer.getBounds();
      if (bounds.isValid()) {
        state.map.fitBounds(bounds, { padding: [28, 28], maxZoom: lgaName ? 11 : 8 });
      }
      const sourceYear = stateResult.metadata.boundaryYearRepresented || stateResult.metadata.boundaryYear || "unspecified";
      notice("Administrative boundaries loaded from " + stateResult.metadata.boundarySource +
        " (reference year " + sourceYear + "). Polling-unit and incident GPS layers remain separate.");
    } catch (error) {
      if (requestId === state.boundaryRequest) {
        notice("Administrative boundary service is temporarily unavailable. Polling-unit and incident GPS markers remain available where coordinates exist. " +
          (error.message || "Boundary query failed."), true);
      }
    }
  }

  function situationPointMatchesArea(point) {
    const selectedStateName = $("stateFilter").value;
    const selectedLGAName = $("lgaFilter").value;
    const selectedState = state.states.find(item =>
      normalizeArea(item.name) === normalizeArea(selectedStateName)
    );
    const pointStateCode = point.state_code == null ? "" : String(point.state_code);
    const stateMatches = !selectedStateName ||
      (selectedState && pointStateCode && String(selectedState.code) === pointStateCode) ||
      normalizeArea(point.state || point.state_name) === normalizeArea(selectedStateName);
    if (!stateMatches) return false;

    if (!selectedLGAName) return true;
    const pointLgaCode = point.lga_code == null ? "" : String(point.lga_code);
    const selectedLgaCode = state.lgaNameToCode[normalizeArea(selectedLGAName)];
    return (selectedLgaCode && pointLgaCode && selectedLgaCode === pointLgaCode) ||
      normalizeArea(point.lga || point.local_government || point.lga_name) === normalizeArea(selectedLGAName);
  }

  function focusFilteredArea(reports) {
    if (!state.map) return;
    const selectedState = $("stateFilter").value;
    const selectedLGA = $("lgaFilter").value;
    if (!selectedState) return;

    const bounds = [];
    reports.forEach(report => {
      const lat = Number(report.latitude ?? report.gps_latitude);
      const lng = Number(report.longitude ?? report.gps_longitude);
      if (Number.isFinite(lat) && Number.isFinite(lng) &&
          lat >= 4 && lat <= 14 && lng >= 2 && lng <= 15) bounds.push([lat, lng]);
    });
    if (state.situationLayerVisible) {
      state.situationPoints.filter(situationPointMatchesArea).forEach(point => {
        const lat = Number(point.latitude), lng = Number(point.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= 4 && lat <= 14 && lng >= 2 && lng <= 15) bounds.push([lat,lng]);
      });
    }
    if (bounds.length) {
      state.map.fitBounds(L.latLngBounds(bounds), { padding: [35, 35], maxZoom: selectedLGA ? 13 : 9 });
      return;
    }
    notice("Reports are filtered to " + selectedState +
      (selectedLGA ? " / " + selectedLGA : "") +
      ", but no GPS-backed report markers are available here. The administrative boundary overlay will still focus the map when its service responds.");
  }

  function applyFilters() {
    const selectedState = $("stateFilter").value;
    const selectedLGA = $("lgaFilter").value;
    const selectedCategory = $("categoryFilter").value;
    const selectedStatus = $("statusFilter").value;
    const from = $("dateFrom").value;
    const to = $("dateTo").value;

    const filtered = state.reports.filter(report => {
      const lga = report.local_government || report.lga || "";
      const reportDate = report.created_at
        ? new Date(report.created_at).toISOString().slice(0, 10)
        : "";
      return (!selectedState || normalizeArea(report.state) === normalizeArea(selectedState))
        && (!selectedLGA || normalizeArea(lga) === normalizeArea(selectedLGA))
        && (!selectedCategory || report.category === selectedCategory)
        && (!selectedStatus || report.status === selectedStatus)
        && (!from || (reportDate && reportDate >= from))
        && (!to || (reportDate && reportDate <= to));
    });

    state.markers.forEach(marker => marker.remove());
    state.markers = [];
    filtered.forEach(addMarker);
    renderTable(filtered);

    const uniqueLocations = new Set(filtered.map(report => [
      report.state, report.local_government || report.lga, report.ward
    ].filter(Boolean).join("|")).filter(Boolean));

    number("totalReports", filtered.length);
    number("pendingReports", filtered.filter(r => r.status === "pending").length);
    number("verifiedReports", filtered.filter(r => r.status === "verified").length);
    number("locationsCount", uniqueLocations.size);
    renderSituationMarkers();
    focusFilteredArea(filtered);
  }

  async function loadReports() {
    notice("Loading geographic report data...");

    try {
      const data = await window.NPW_API.get("/api/admin/geographic/reports");

      state.reports = Array.isArray(data)
        ? data
        : data.reports || [];

      populateStates(state.reports);
      populateLGAs(state.reports);
      applyFilters();

      const gpsCount = state.reports.filter(report => {
        const lat = Number(report.latitude);
        const lng = Number(report.longitude);
        return Number.isFinite(lat) && Number.isFinite(lng) &&
          lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
      }).length;
      notice(`Loaded ${state.reports.length.toLocaleString()} GPS records; ${gpsCount.toLocaleString()} have valid map coordinates.`);
    } catch (error) {
      notice(error.message || "Unable to load geographic report data.", true);
    }
  }


  function renderSituationMarkers() {
    const selectedState = $("stateFilter").value;
    const selectedLGA = $("lgaFilter").value;
    state.situationMarkers.forEach(({ marker, point }) => {
      if (situationPointMatchesArea(point)) marker.addTo(state.map);
      else marker.remove();
    });
  }

  async function toggleSituationGPS() {
    const button = $("toggleReportGPS");
    if (state.situationLayerVisible) {
      state.situationMarkers.forEach(entry => entry.marker.remove());
      state.situationMarkers = [];
      state.situationPoints = [];
      state.situationLayerVisible = false;
      button.textContent = "Show Incident & Observer GPS";
      return;
    }
    button.disabled = true;
    button.textContent = "Loading GPS records…";
    try {
      const data = await window.NPW_API.get("/api/admin/election-situation/map-points?limit=2000");
      const points = Array.isArray(data.points) ? data.points : [];
      state.situationPoints = points;
      points.forEach(point => {
        const lat = Number(point.latitude), lng = Number(point.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
        const color = point.record_type === "incident" ? "#dc2626" : point.record_type === "observer_attendance" ? "#0284c7" : "#7c3aed";
        const marker = L.circleMarker([lat,lng], {
          radius: point.severity === "critical" ? 10 : 7,
          color, fillColor: color, fillOpacity: 0.82, weight: 2
        });
        const popup = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = point.title || point.reference || "Election field record";
        const detail = document.createElement("p");
        detail.textContent = [
          point.record_type === "incident" ? "Incident" : point.record_type === "observer_attendance" ? "Observer attendance GPS" : "Polling-unit observation",
          point.reference,
          point.state_code, point.lga_code, point.ward_code, point.polling_unit_code
        ].filter(Boolean).join(" · ");
        const status = document.createElement("p");
        status.textContent = "Status: " + point.status + " | Severity: " + point.severity;
        const timestamp = document.createElement("small");
        timestamp.textContent = "Submitted GPS: " + lat.toFixed(5) + ", " + lng.toFixed(5);
        popup.append(title,detail,status,timestamp);
        marker.bindPopup(popup);
        state.situationMarkers.push({ marker, point });
      });
      state.situationLayerVisible = true;
      renderSituationMarkers();
      button.textContent = "Hide Incident & Observer GPS";
      $("puNotice").textContent = points.length.toLocaleString() + " GPS-backed incident/observation records loaded. Red = incidents; purple = polling-unit observations. These are not official polling-unit coordinates.";
      if (state.situationMarkers.length) {
        const bounds = L.featureGroup(state.situationMarkers).getBounds();
        if (bounds.isValid()) state.map.fitBounds(bounds, {padding:[25,25],maxZoom:12});
      }
    } catch (error) {
      $("puNotice").textContent = error.message || "Could not load GPS report layer.";
      button.textContent = "Show Incident & Observer GPS";
    } finally {
      button.disabled = false;
    }
  }

  async function loadINECStates() {
    const select = $("puState");
    if (!select) return;
    const previousStateCode = select.value;
    const previousReportState = $("stateFilter").value;
    select.replaceChildren(new Option("Choose a state to load polling units", ""));
    $("registerState").replaceChildren(new Option("Select state", ""));
    try {
      const response = await apiFetch("/api/geo/states");
      const result = await response.json();
      if (!response.ok || !result.success || !Array.isArray(result.states)) {
        throw new Error(result.message || "The electoral state directory is unavailable.");
      }
      state.states = result.states;
      state.states.forEach(item => {
        const option = document.createElement("option");
        option.value = item.code;
        option.textContent = item.name;
        select.appendChild(option);
        const registerOption = option.cloneNode(true);
        $("registerState").appendChild(registerOption);
      });
      populateStates(state.reports);
      populateLGAs(state.reports);
      const retainedCode = state.states.some(item => String(item.code) === String(previousStateCode))
        ? String(previousStateCode)
        : (stateForName(previousReportState)?.code || "");
      select.value = String(retainedCode);
      if (select.value) await loadPollingUnits();
    } catch (error) {
      $("puNotice").textContent = error.message || "Could not load the state list.";
      $("registerNotice").textContent = error.message || "Could not load the electoral state list.";
    }
  }

  async function loadPollingUnits() {
    const requestId = ++state.pollingUnitRequest;
    const stateId = $("puState").value;
    if (state.pollingUnitLayer) state.map.removeLayer(state.pollingUnitLayer);
    state.pollingUnitLayer = null;
    if (state.roadRouteLayer) state.map.removeLayer(state.roadRouteLayer);
    state.roadRouteLayer = null;
    state.pollingUnits = [];
    state.unitMarkers = [];
    if (!stateId) {
      $("puNotice").textContent = "Choose a state to load its polling-unit register.";
      return;
    }
    const info = $("puNotice");
    info.textContent = "Loading INEC polling-unit register and available locator coordinates...";
    try {
      const response = await apiFetch("/api/geo/polling-units-map?stateId=" + encodeURIComponent(stateId));
      const data = await response.json();
      if (requestId !== state.pollingUnitRequest || stateId !== $("puState").value) return;
      if (!response.ok || !data.success) throw new Error(data.message || "Unable to load polling units.");
      state.pollingUnits = data.pollingUnits || [];
      if (!Array.isArray(state.pollingUnits)) throw new Error("The polling-unit service returned an invalid list.");
      if (state.pollingUnitLayer) state.map.removeLayer(state.pollingUnitLayer);
      state.pollingUnitLayer = L.markerClusterGroup
        ? L.markerClusterGroup({ chunkedLoading: true, maxClusterRadius: 55 })
        : L.layerGroup();

      const bounds = [];
      state.unitMarkers = [];
      state.pollingUnits.forEach(unit => {
        if (!hasValidMapCoordinates(unit)) return;
        const latitude = Number(unit.latitude);
        const longitude = Number(unit.longitude);
        const marker = L.circleMarker([latitude, longitude], {
          radius: 5, color: "#1d4ed8", fillColor: "#3b82f6", fillOpacity: 0.8, weight: 1
        });
        const popup = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = unit.name || "Polling Unit";
        const details = document.createElement("p");
        details.textContent = [data.state, unit.lga, unit.ward, "PU code: " + (unit.code || unit.id)].filter(Boolean).join(" · ");
        const source = document.createElement("small");
        source.textContent = "Coordinate source: " + (unit.coordinateSource || "Public INEC CVR mirror") + ". Status: " + (unit.coordinateStatus || "published_unverified") + ". Not independently field-verified; confirm the exact polling-unit entrance before dispatch.";
        const directions = document.createElement("button");
        directions.type = "button";
        directions.textContent = "Get road directions from my GPS";
        directions.style.cssText = "display:block;margin-top:8px;padding:8px 10px;background:#14532d;color:#fff;border:0;border-radius:6px;cursor:pointer";
        directions.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          directions.disabled = true;
          directions.textContent = "Finding route…";
          if (!navigator.geolocation) {
            directions.disabled = false;
            directions.textContent = "GPS unavailable on this device";
            return;
          }
          navigator.geolocation.getCurrentPosition(async position => {
            try {
              const from = [position.coords.longitude, position.coords.latitude];
              const to = [longitude, latitude];
              const url = "https://router.project-osrm.org/route/v1/driving/"
                + from.join(",") + ";" + to.join(",")
                + "?overview=full&geometries=geojson&steps=true";
              const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
              const routeData = await response.json();
              if (!response.ok || routeData.code !== "Ok" || !routeData.routes?.length) {
                throw new Error("No drivable road route was returned for this location.");
              }
              if (state.roadRouteLayer) state.map.removeLayer(state.roadRouteLayer);
              const route = routeData.routes[0];
              state.roadRouteLayer = L.geoJSON(route.geometry, {
                style: { color: "#7c3aed", weight: 6, opacity: 0.85 }
              }).addTo(state.map);
              state.map.fitBounds(state.roadRouteLayer.getBounds(), { padding: [35, 35] });
              const km = (route.distance / 1000).toFixed(1);
              const mins = Math.round(route.duration / 60);
              directions.textContent = "Road route: " + km + " km · about " + mins + " min";
              directions.disabled = false;
              const routeNote = document.createElement("p");
              routeNote.textContent = "OSRM / OpenStreetMap road-network estimate. Confirm road conditions locally before dispatch.";
              routeNote.style.cssText = "font-size:12px;color:#475569;margin:6px 0 0";
              popup.appendChild(routeNote);
            } catch (error) {
              directions.disabled = false;
              directions.textContent = error.message || "Route unavailable";
            }
          }, error => {
            directions.disabled = false;
            directions.textContent = error.code === 1 ? "Allow GPS permission and try again" : "Could not get your GPS location";
          }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
        });
        popup.append(title, details, source, directions);
        marker.bindPopup(popup);
        marker.addTo(state.pollingUnitLayer);
        state.unitMarkers.push({ unit, marker });
        bounds.push([unit.latitude, unit.longitude]);
      });
      state.pollingUnitLayer.addTo(state.map);
      if (bounds.length) state.map.fitBounds(bounds, { padding: [25, 25], maxZoom: 13 });
      else state.map.setView([9.082, 8.6753], 6);
      const mappedCount = state.pollingUnits.filter(hasValidMapCoordinates).length;
      const unmappedCount = state.pollingUnits.length - mappedCount;
      info.textContent = data.state + ": " + state.pollingUnits.length.toLocaleString()
        + " polling units in the register; " + mappedCount.toLocaleString()
         + " have published coordinates (not independently field-verified); " + unmappedCount.toLocaleString()
        + " have no valid published coordinates. Only coordinate-backed units are pinned.";
    } catch (error) {
      if (requestId !== state.pollingUnitRequest || stateId !== $("puState").value) return;
      info.textContent = error.message || "Unable to load INEC polling units.";
    }
  }

  const puSearch = $("puSearch");
  if (puSearch) {
    puSearch.addEventListener("input", () => {
      const query = puSearch.value.trim().toLowerCase();
      if (!query) {
        $("puNotice").textContent = state.pollingUnits.length
          ? "Showing " + state.pollingUnits.length.toLocaleString() + " polling units. Search by name, code, ward or LGA."
          : "Select a state to load polling units.";
        return;
      }
      // Search the complete register, not just units with map pins. Never
      // substitute another polling unit when the requested unit lacks coordinates.
      const match = state.pollingUnits.find(unit =>
        [unit.name, unit.code, unit.id, unit.ward, unit.lga]
          .some(value => String(value || "").toLowerCase().includes(query))
      );
      if (!match) {
        $("puNotice").textContent = "No polling unit matched that search in the selected state.";
        return;
      }
      const locationText = [match.name, match.ward, match.lga].filter(Boolean).join(" · ");
      if (!hasValidMapCoordinates(match)) {
        $("puNotice").textContent = "Found in the register: " + locationText
          + ". This polling unit has no published locator coordinates, so no map pin or road route can safely be shown. Do not dispatch using an estimated point.";
        return;
      }
      const markerEntry = state.unitMarkers.find(({ unit }) => String(unit.id) === String(match.id));
      if (!markerEntry) {
        $("puNotice").textContent = "The polling unit has coordinates but its map marker is not currently available. Refresh the map and try again.";
        return;
      }
      state.map.setView([match.latitude, match.longitude], 16);
      markerEntry.marker.openPopup();
      $("puNotice").textContent = "Located on map: " + locationText
        + ". Coordinate source: " + (match.coordinateSource || "public INEC CVR mirror") + ". Coordinates are not independently field-verified; verify the exact entrance locally.";
    });
  }

  function initializeMap() {
    if (!window.L) {
      notice("The map service could not be loaded.", true);
      return;
    }

    state.map = L.map("map", { preferCanvas: true }).setView([9.082, 8.6753], 6);

    // Two independent no-key tile sources. Basemap tiles are only a visual
    // background; polling-unit and incident coordinates remain separate.
    const tileProviders = [
      {
        url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        options: {
          maxZoom: 19,
          attribution: "&copy; OpenStreetMap contributors",
          subdomains: "abc",
          crossOrigin: true
        },
        label: "OpenStreetMap"
      },
      {
        url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
        options: {
          maxZoom: 19,
          attribution: "Tiles &copy; Esri — Sources: Esri, HERE, Garmin, OpenStreetMap contributors, and the GIS user community",
          crossOrigin: true
        },
        label: "Esri World Street Map"
      }
    ];
    let tileProviderIndex = 0;
    let tileErrors = 0;
    let tileLayer = null;
    let tileStatusShown = false;
    const attachTileProvider = index => {
      if (tileLayer) state.map.removeLayer(tileLayer);
      const provider = tileProviders[index];
      tileErrors = 0;
      tileLayer = L.tileLayer(provider.url, provider.options);
      tileLayer.on("tileerror", () => {
        if (index !== tileProviderIndex) return;
        tileErrors++;
        if (tileErrors >= 4 && index < tileProviders.length - 1) {
          tileProviderIndex++;
          tileStatusShown = true;
          notice("OpenStreetMap tiles could not be loaded. Switching to the Esri map background; polling-unit and incident GPS records are unaffected.", true);
          attachTileProvider(tileProviderIndex);
        } else if (tileErrors >= 4 && index === tileProviders.length - 1 && !tileStatusShown) {
          tileStatusShown = true;
          notice("Map backgrounds are unavailable from both providers. Check the device connection or network restrictions; GPS records are not affected.", true);
        }
      });
      tileLayer.on("tileload", () => {
        if (index !== tileProviderIndex) return;
        tileErrors = 0;
        if (tileStatusShown) {
          tileStatusShown = false;
          notice("Map background loaded using " + provider.label + ".");
        }
      });
      tileLayer.addTo(state.map);
    };
    attachTileProvider(tileProviderIndex);

    // Leaflet needs a size refresh when this page is revealed inside the admin tab iframe.
    const mapElement = $("map");
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(() => {
        if (mapElement.clientWidth > 0 && mapElement.clientHeight > 0) {
          state.map.invalidateSize({ pan: false });
        }
      });
      observer.observe(mapElement);
    }
    window.addEventListener("message", event => {
      if (event.origin === window.location.origin && event.data?.type === "npw-map-resize") {
        state.map.invalidateSize({ pan: false });
      }
    });
    window.addEventListener("resize", () => state.map.invalidateSize({ pan: false }));
    requestAnimationFrame(() => {
      state.map.invalidateSize({ pan: false });
      // The admin page may be opened from a hidden menu/iframe. Recalculate
      // dimensions after the browser has completed its first layout pass.
      window.setTimeout(() => state.map?.invalidateSize({ pan: false }), 250);
      window.setTimeout(() => state.map?.invalidateSize({ pan: false }), 900);
    });
  }

  async function loadCoordinateReviews() {
    const noticeBox = $("coordinateReviewNotice");
    const rows = $("coordinateReviewRows");
    if (!noticeBox || !rows) return;
    noticeBox.textContent = "Loading coordinate submissions…";
    rows.replaceChildren();
    try {
      const status = $("coordinateReviewStatus").value || "pending";
      const data = await window.NPW_API.get("/api/admin/geographic/coordinate-submissions?status=" + encodeURIComponent(status));
      const submissions = data.submissions || [];
      if (!submissions.length) {
        const tr = document.createElement("tr"), td = document.createElement("td");
        td.colSpan = 6; td.textContent = "No " + status + " coordinate submissions.";
        tr.appendChild(td); rows.appendChild(tr);
      }
      submissions.forEach(item => {
        const tr = document.createElement("tr");
        const area = [item.state_name,item.lga_name,item.ward_name].filter(Boolean).join(" / ");
        const evidence = document.createElement("div");
        evidence.textContent = item.source_description || "No description";
        if (item.evidence_url) {
          const link = document.createElement("a");
          link.href = item.evidence_url; link.target = "_blank"; link.rel = "noopener";
          link.textContent = "Open evidence link"; evidence.appendChild(link);
        }
        const values = [
          item.polling_unit_name + " (" + item.polling_unit_code + ")",
          area,
          Number(item.latitude).toFixed(6) + ", " + Number(item.longitude).toFixed(6),
          evidence,
          item.created_at ? new Date(item.created_at).toLocaleString() : "—"
        ];
        values.forEach(value => {
          const td = document.createElement("td");
          if (value instanceof Node) td.appendChild(value);
          else td.textContent = String(value == null ? "—" : value);
          tr.appendChild(td);
        });
        const actionCell = document.createElement("td");
        if (status === "pending") {
          const approve = document.createElement("button");
          approve.type = "button"; approve.textContent = "Approve";
          const reject = document.createElement("button");
          reject.type = "button"; reject.textContent = "Reject";
          reject.style.marginLeft = "6px";
          approve.addEventListener("click", () => reviewCoordinate(item.id, "approved"));
          reject.addEventListener("click", () => reviewCoordinate(item.id, "rejected"));
          actionCell.append(approve,reject);
        } else {
          actionCell.textContent = item.status + (item.review_notes ? ": " + item.review_notes : "");
        }
        tr.appendChild(actionCell);
        rows.appendChild(tr);
      });
      noticeBox.textContent = submissions.length.toLocaleString() + " " + status + " submissions loaded. Approving makes coordinates eligible for route navigation.";
    } catch (error) {
      noticeBox.textContent = error.message || "Could not load coordinate review queue.";
    }
  }

  async function reviewCoordinate(id, decision) {
    let notes = window.prompt(decision === "approved"
      ? "Record the evidence check and why this location is acceptable:"
      : "Why is this coordinate evidence being rejected?");
    if (notes == null) return;
    notes = notes.trim();
    if (notes.length < 5) {
      $("coordinateReviewNotice").textContent = "Enter a review note of at least five characters.";
      return;
    }
    try {
      await window.NPW_API.patch("/api/admin/geographic/coordinate-submissions/" + encodeURIComponent(id), {
        status: decision, notes
      });
      $("coordinateReviewNotice").textContent = "Coordinate submission " + decision + ".";
      await loadCoordinateReviews();
      if ($("puState").value) await loadPollingUnits();
    } catch (error) {
      $("coordinateReviewNotice").textContent = error.message || "Could not save review decision.";
    }
  }


  $("applyFilters").addEventListener("click", applyFilters);

  $("clearFilters").addEventListener("click", () => {
    ["stateFilter", "lgaFilter", "categoryFilter", "statusFilter",
      "dateFrom", "dateTo"].forEach(id => {
      $(id).value = "";
    });

    if (state.situationLayerVisible) {
      state.situationMarkers.forEach(entry => entry.marker.remove());
      state.situationMarkers = [];
      state.situationPoints.forEach(point => {
        const lat = Number(point.latitude), lng = Number(point.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
        const color = point.record_type === "incident" ? "#dc2626" : point.record_type === "observer_attendance" ? "#0284c7" : "#7c3aed";
        const marker = L.circleMarker([lat,lng], { radius: point.severity === "critical" ? 10 : 7, color, fillColor: color, fillOpacity: 0.82, weight: 2 });
        const popup = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = point.title || point.reference || "Election field record";
        const detail = document.createElement("p");
        detail.textContent = [point.record_type, point.reference, point.state_code, point.lga_code, point.ward_code, point.polling_unit_code].filter(Boolean).join(" · ");
        popup.append(title, detail);
        marker.bindPopup(popup);
        state.situationMarkers.push({ marker, point });
      });
      renderSituationMarkers();
    }

    populateLGAs(state.reports);
    applyFilters();
    removeAdminBoundaries();
    state.map?.setView([9.082, 8.6753], 6);
  });

  $("stateFilter").addEventListener("change", async () => {
    $("lgaFilter").value = "";
    await populateLGAs(state.reports);
    applyFilters();
    await loadAdminBoundaries();
    await syncPollingMapToReportState();
  });

  $("lgaFilter").addEventListener("change", () => {
    applyFilters();
    loadAdminBoundaries();
  });

  $("refreshMap").addEventListener("click", async () => {
    await Promise.all([loadReports(), loadINECStates()]);
    if (state.pollingUnits.length && $("puState").value) await loadPollingUnits();
    state.map?.invalidateSize({ pan: false });
  });
  $("worldView").addEventListener("click", () => state.map?.setView([20, 0], 2));
  $("nigeriaView").addEventListener("click", () => state.map?.setView([9.082, 8.6753], 6));
  $("puState").addEventListener("change", async () => {
    const selected = state.states.find(item => String(item.code) === String($("puState").value));
    $("stateFilter").value = selected ? selected.name : "";
    $("lgaFilter").value = "";
    await populateLGAs(state.reports);
    applyFilters();
    await loadAdminBoundaries();
    if (selected) await loadPollingUnits();
    else clearPollingUnitLayer("Choose a state to load polling units.");
  });
  $("toggleReportGPS").addEventListener("click", toggleSituationGPS);
  $("clearPU").addEventListener("click", () => {
    clearPollingUnitLayer("Polling-unit layer cleared. The report-state filter remains unchanged.");
    $("puState").value = "";
  });

  if (!window.NPW_API) {
    notice("The Naija Poll Watch API client is unavailable.", true);
    return;
  }


  const registerLoadVersions = new WeakMap();

  function invalidateRegisterLoad(select) {
    registerLoadVersions.set(select, (registerLoadVersions.get(select) || 0) + 1);
  }

  async function loadRegisterOptions(path, select, key, placeholder) {
    invalidateRegisterLoad(select);
    const version = registerLoadVersions.get(select);
    select.replaceChildren();
    const first = document.createElement("option");
    first.value = "";
    first.textContent = placeholder;
    select.appendChild(first);
    select.disabled = true;
    const response = await apiFetch(path);
    const data = await response.json();
    if (registerLoadVersions.get(select) !== version) return [];
    if (!response.ok || !data.success) throw new Error(data.message || "Could not load geographic options.");
    const rows = Array.isArray(data[key]) ? data[key] : [];
    rows.forEach(item => {
      const option = document.createElement("option");
      option.value = item.code;
      option.textContent = item.name;
      select.appendChild(option);
    });
    select.disabled = rows.length === 0;
    return rows;
  }

  $("registerState").addEventListener("change", async () => {
    const code = $("registerState").value;
    invalidateRegisterLoad($("registerLga"));
    invalidateRegisterLoad($("registerWard"));
    invalidateRegisterLoad($("registerPollingUnit"));
    $("registerLga").replaceChildren(new Option("Select LGA",""));
    $("registerWard").replaceChildren(new Option("Select ward",""));
    $("registerPollingUnit").replaceChildren(new Option("Select polling unit",""));
    $("registerLga").disabled = $("registerWard").disabled = $("registerPollingUnit").disabled = true;
    $("registerDetails").replaceChildren();
    if (!code) return;
    try {
      const rows = await loadRegisterOptions("/api/geo/lgas?stateCode="+encodeURIComponent(code),$("registerLga"),"lgas","Select LGA");
      if (code !== $("registerState").value) return;
      $("registerNotice").textContent = rows.length.toLocaleString()+" LGAs loaded. Select an LGA.";
    } catch(e) { if (code === $("registerState").value) $("registerNotice").textContent=e.message; }
  });

  $("registerLga").addEventListener("change", async () => {
    const stateCode=$("registerState").value, lgaCode=$("registerLga").value;
    invalidateRegisterLoad($("registerWard"));
    invalidateRegisterLoad($("registerPollingUnit"));
    $("registerWard").replaceChildren(new Option("Select ward",""));
    $("registerPollingUnit").replaceChildren(new Option("Select polling unit",""));
    $("registerWard").disabled=$("registerPollingUnit").disabled=true;
    $("registerDetails").replaceChildren();
    if(!lgaCode)return;
    try {
      const rows=await loadRegisterOptions("/api/geo/wards?stateCode="+encodeURIComponent(stateCode)+"&lgaCode="+encodeURIComponent(lgaCode),$("registerWard"),"wards","Select ward");
      if (stateCode !== $("registerState").value || lgaCode !== $("registerLga").value) return;
      $("registerNotice").textContent=rows.length.toLocaleString()+" wards loaded. Select a ward.";
    } catch(e){ if (stateCode === $("registerState").value && lgaCode === $("registerLga").value) $("registerNotice").textContent=e.message; }
  });

  $("registerWard").addEventListener("change", async () => {
    const stateCode=$("registerState").value,lgaCode=$("registerLga").value,wardCode=$("registerWard").value;
    invalidateRegisterLoad($("registerPollingUnit"));
    $("registerPollingUnit").replaceChildren(new Option("Select polling unit",""));
    $("registerPollingUnit").disabled=true;
    $("registerDetails").replaceChildren();
    if(!wardCode)return;
    try {
      const rows=await loadRegisterOptions("/api/geo/polling-units?stateCode="+encodeURIComponent(stateCode)+"&lgaCode="+encodeURIComponent(lgaCode)+"&wardCode="+encodeURIComponent(wardCode),$("registerPollingUnit"),"pollingUnits","Select polling unit");
      if (stateCode !== $("registerState").value || lgaCode !== $("registerLga").value || wardCode !== $("registerWard").value) return;
      $("registerNotice").textContent=rows.length.toLocaleString()+" polling units loaded for this ward.";
    } catch(e){ if (stateCode === $("registerState").value && lgaCode === $("registerLga").value && wardCode === $("registerWard").value) $("registerNotice").textContent=e.message; }
  });

  $("registerPollingUnit").addEventListener("change", () => {
    const selected=$("registerPollingUnit");
    const option=selected.options[selected.selectedIndex];
    const row=document.createElement("tr");
    const values=[option?.textContent,option?.value,"Reference hierarchy lookup","—","—"];
    values.forEach(value=>{const cell=document.createElement("td");cell.textContent=value||"—";row.appendChild(cell);});
    $("registerDetails").replaceChildren(row);
    $("registerNotice").textContent="Polling unit selected. Reference codes are from the geographic lookup dataset.";
  });

  $("refreshCoordinateReviews")?.addEventListener("click", loadCoordinateReviews);
  $("coordinateReviewStatus")?.addEventListener("change", loadCoordinateReviews);
  initializeMap();
  loadCoordinateReviews();
  loadINECStates();
  loadReports();
})();
