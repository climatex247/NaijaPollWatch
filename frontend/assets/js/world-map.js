(() => {
  const $ = id => document.getElementById(id);
  const status = message => { $("status").textContent = message; };
  if (!window.L) { status("The map library could not load. Check your internet connection and refresh."); return; }
  const map = L.map("map").setView([20, 0], 2);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution: "&copy; OpenStreetMap contributors"
  }).addTo(map);
  let layer = null;
  $("worldView").addEventListener("click", () => map.setView([20, 0], 2));
  $("nigeriaView").addEventListener("click", () => map.setView([9.082, 8.6753], 6));
  $("clearLayer").addEventListener("click", () => {
    if (layer) map.removeLayer(layer);
    layer = null;
    $("stateSelect").value = "";
    status("Polling-unit markers cleared. Choose a state to load them again.");
  });
  async function loadStates() {
    try {
      const response = await fetch("/api/geo/states", {cache:"no-store"});
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.states)) throw new Error(data.message || "State list unavailable.");
      data.states.forEach(item => {
        const option = document.createElement("option");
        option.value = item.code;
        option.textContent = item.name;
        $("stateSelect").appendChild(option);
      });
      status("State list loaded. Choose a state to display its polling units, or select Nigeria View.");
    } catch (error) { status(error.message || "Could not load the state list."); }
  }
  async function loadUnits() {
    const stateId = $("stateSelect").value;
    if (!stateId) return;
    status("Loading polling units and available coordinates…");
    try {
      const response = await fetch("/api/geo/polling-units-map?stateId=" + encodeURIComponent(stateId), {cache:"no-store"});
      const data = await response.json();
      if (!response.ok || !data.success) throw new Error(data.message || "Unable to load polling units.");
      if (layer) map.removeLayer(layer);
      layer = L.markerClusterGroup ? L.markerClusterGroup({chunkedLoading:true,maxClusterRadius:55}) : L.layerGroup();
      const bounds = [];
      (data.pollingUnits || []).forEach(unit => {
        const lat = Number(unit.latitude), lng = Number(unit.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
        const marker = L.circleMarker([lat,lng], {radius:5,color:"#1d4ed8",fillColor:"#3b82f6",fillOpacity:.85,weight:1});
        const popup = document.createElement("div");
        const name = document.createElement("strong"); name.textContent = unit.name || "Polling Unit";
        const detail = document.createElement("p"); detail.textContent = [data.state,unit.lga,unit.ward,"PU code: "+(unit.code || unit.id)].filter(Boolean).join(" · ");
        popup.append(name,detail); marker.bindPopup(popup); marker.addTo(layer); bounds.push([lat,lng]);
      });
      layer.addTo(map);
      if (bounds.length) map.fitBounds(bounds,{padding:[24,24],maxZoom:13});
      else map.setView([9.082,8.6753],6);
      status(data.state + ": " + Number(data.total || 0).toLocaleString() + " polling units in register; " +
        Number(data.mapped || 0).toLocaleString() + " have coordinates and " +
        Number(data.unmapped || 0).toLocaleString() + " have no published coordinates. Only mapped units appear as markers.");
    } catch (error) { status(error.message || "Unable to load polling units."); }
  }
  $("stateSelect").addEventListener("change",loadUnits);
  loadStates();
})();