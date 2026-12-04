(() => {
  const $ = id => document.getElementById(id);

  const state = {
    map: null,
    markers: [],
    observerMarkers: [],
    reports: [],
    states: []
  };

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

    const category = document.createElement("p");
    category.textContent = `Category: ${report.category || "Not specified"}`;

    const reportStatus = document.createElement("p");
    reportStatus.textContent = `Status: ${status}`;

    details.append(title, location, category, reportStatus);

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
      cell.colSpan = 7;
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

    const states = [...new Set(
      reports.map(report => report.state).filter(Boolean)
    )].sort();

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

    select.value = states.includes(current) ? current : "";
  }

  function populateLGAs(reports) {
    const select = $("lgaFilter");
    const current = select.value;
    const selectedState = $("stateFilter").value;

    const lgas = [...new Set(
      reports
        .filter(report => !selectedState || report.state === selectedState)
        .map(report => report.local_government || report.lga)
        .filter(Boolean)
    )].sort();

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

      return (!selectedState || report.state === selectedState)
        && (!selectedLGA || lga === selectedLGA)
        && (!selectedCategory || report.category === selectedCategory)
        && (!selectedStatus || report.status === selectedStatus)
        && (!from || (reportDate && reportDate >= from))
        && (!to || (reportDate && reportDate <= to));
    });

    state.markers.forEach(marker => marker.remove());
    state.markers = [];

    filtered.forEach(addMarker);
    renderTable(filtered);

    const uniqueLocations = new Set(
      filtered.map(report => [
        report.state,
        report.local_government || report.lga,
        report.ward
      ].filter(Boolean).join("|")).filter(Boolean)
    );

    number("totalReports", filtered.length);
    number("pendingReports", filtered.filter(r => r.status === "pending").length);
    number("verifiedReports", filtered.filter(r => r.status === "verified").length);
    number("locationsCount", uniqueLocations.size);
  }

  async function loadObserverLocations() {
    state.observerMarkers.forEach(marker => marker.remove());
    state.observerMarkers = [];

    try {
      const data = await window.NPW_API.get("/api/admin/observer-locations");
      const locations = Array.isArray(data.locations) ? data.locations : [];

      locations.forEach(item => {
        const lat = Number(item.latitude);
        const lng = Number(item.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return;

        const marker = L.circleMarker([lat, lng], {
          radius: 9,
          color: "#6d28d9",
          fillColor: "#8b5cf6",
          fillOpacity: 0.9,
          weight: 2
        });

        const details = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = "Observer check-in";
        const assignment = document.createElement("p");
        assignment.textContent = item.assignment_title || item.assignment_reference || "Active assignment";
        const area = document.createElement("p");
        area.textContent = [item.state_code, item.lga_code, item.ward_code, item.polling_unit_code].filter(Boolean).join(" / ");
        const timestamp = document.createElement("p");
        timestamp.textContent = item.received_at
          ? "Last update: " + new Date(item.received_at).toLocaleString()
          : "Last update time unavailable";
        const accuracy = document.createElement("p");
        accuracy.textContent = item.accuracy_meters == null
          ? "GPS accuracy not supplied"
          : "GPS accuracy: " + Math.round(Number(item.accuracy_meters)) + " m";
        details.append(title, assignment, area, timestamp, accuracy);
        marker.bindPopup(details);
        marker.addTo(state.map);
        state.observerMarkers.push(marker);
      });
    } catch (error) {
      console.warn("Observer GPS locations unavailable:", error.message);
    }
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

      await loadObserverLocations();
      notice("Geographic reports and available observer GPS check-ins updated.");
    } catch (error) {
      notice(error.message || "Unable to load geographic report data.", true);
    }
  }

  function initializeMap() {
    if (!window.L) {
      notice("The map service could not be loaded.", true);
      return;
    }

    state.map = L.map("map").setView([9.082, 8.6753], 6);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: "&copy; OpenStreetMap contributors"
    }).addTo(state.map);
  }

  $("applyFilters").addEventListener("click", applyFilters);

  $("clearFilters").addEventListener("click", () => {
    ["stateFilter", "lgaFilter", "categoryFilter", "statusFilter",
      "dateFrom", "dateTo"].forEach(id => {
      $(id).value = "";
    });

    populateLGAs(state.reports);
    applyFilters();
  });

  $("stateFilter").addEventListener("change", () => {
    populateLGAs(state.reports);
  });

  $("refreshMap").addEventListener("click", loadReports);

  if (!window.NPW_API) {
    notice("The Naija Poll Watch API client is unavailable.", true);
    return;
  }

  initializeMap();
  loadReports();
})();
