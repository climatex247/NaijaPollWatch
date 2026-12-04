(() => {
  const $ = id => document.getElementById(id);
  let assignments = [];
  let selectedId = null;
  let watchId = null;
  let sendTimer = null;
  let latestPosition = null;
  let sending = false;

  function notice(message, type) {
    const el = $("gpsNotice");
    el.textContent = message;
    el.className = "notice" + (type ? " " + type : "");
  }

  function stopSharing(message = "GPS sharing stopped.") {
    if (watchId !== null && navigator.geolocation) navigator.geolocation.clearWatch(watchId);
    if (sendTimer !== null) clearInterval(sendTimer);
    watchId = null;
    sendTimer = null;
    latestPosition = null;
    sending = false;
    $("startGps").disabled = !selectedId || !$("gpsConsent").checked;
    $("stopGps").disabled = true;
    $("gpsStatus").textContent = "GPS is off.";
    if (message) notice(message);
  }

  function renderAssignments() {
    const host = $("assignments");
    host.replaceChildren();
    const active = assignments.filter(a => a.status === "in_progress");
    if (!active.length) {
      host.textContent = "You have no active in-progress observer assignments.";
      selectedId = null;
      $("startGps").disabled = true;
      return;
    }
    active.forEach((a, index) => {
      const label = document.createElement("label");
      label.className = "assignment";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "assignment";
      radio.value = String(a.id);
      radio.checked = selectedId ? String(selectedId) === String(a.id) : index === 0;
      const title = document.createElement("strong");
      title.textContent = " " + (a.assignment_title || a.assignment_reference || ("Assignment " + a.id));
      const detail = document.createElement("p");
      detail.textContent = [a.state_code, a.lga_code, a.ward_code, a.polling_unit_code].filter(Boolean).join(" / ");
      label.append(radio, title, detail);
      radio.addEventListener("change", () => {
        if (watchId !== null) stopSharing("Assignment changed. GPS sharing stopped; start again to share the new assignment.");
        selectedId = a.id;
        updateControls();
      });
      host.appendChild(label);
    });
    const chosen = active.find(a => String(a.id) === String(selectedId)) || active[0];
    selectedId = chosen.id;
    updateControls();
  }

  function updateControls() {
    $("startGps").disabled = !selectedId || !$("gpsConsent").checked || watchId !== null;
  }

  async function sendLocation() {
    if (!latestPosition || !selectedId || sending) return;
    sending = true;
    const p = latestPosition;
    try {
      await window.NPW_API.post("/api/observer/assignments/" + encodeURIComponent(selectedId) + "/location", {
        latitude: p.coords.latitude,
        longitude: p.coords.longitude,
        accuracy: p.coords.accuracy,
        capturedAt: new Date(p.timestamp).toISOString(),
        consent: true
      });
      $("gpsStatus").textContent = "Last GPS check-in sent: " + new Date().toLocaleTimeString();
      notice("Your location check-in was shared for the selected assignment.", "success");
    } catch (error) {
      notice(error.message || "Unable to send GPS check-in.", "error");
      if (/active observer assignment/i.test(error.message || "")) stopSharing("Assignment is no longer active. GPS sharing stopped.");
    } finally {
      sending = false;
    }
  }

  function startSharing() {
    if (!$("gpsConsent").checked || !selectedId) return;
    if (!navigator.geolocation) {
      notice("GPS is not available in this browser.", "error");
      return;
    }
    $("startGps").disabled = true;
    $("stopGps").disabled = false;
    $("gpsStatus").textContent = "Waiting for a GPS fix…";
    notice("Requesting your device location. Keep this page open during the assignment.");
    watchId = navigator.geolocation.watchPosition(position => {
      latestPosition = position;
      $("gpsStatus").textContent = "GPS fix received (accuracy approximately " + Math.round(position.coords.accuracy) + " m).";
      sendLocation();
    }, error => {
      const messages = {
        1: "Location permission was denied. Enable location permission to share check-ins.",
        2: "Your device could not determine its location. Try moving to an open area.",
        3: "GPS request timed out. Waiting for another location fix."
      };
      notice(messages[error.code] || "GPS error occurred.", "error");
    }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 });
    sendTimer = setInterval(sendLocation, 30000);
  }

  $("gpsConsent").addEventListener("change", () => {
    if (!$("gpsConsent").checked && watchId !== null) stopSharing("Consent withdrawn. GPS sharing stopped.");
    updateControls();
  });
  $("startGps").addEventListener("click", startSharing);
  $("stopGps").addEventListener("click", () => stopSharing());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && watchId !== null) {
      stopSharing("Page is no longer visible. GPS sharing stopped.");
    }
  });
  window.addEventListener("pagehide", () => stopSharing(null));

  async function load() {
    try {
      const data = await window.NPW_API.get("/api/observer/assignments");
      assignments = Array.isArray(data.assignments) ? data.assignments : [];
      renderAssignments();
      notice("Assignments loaded. GPS is off until you explicitly consent and start sharing.", "success");
    } catch (error) {
      notice(error.message || "Unable to load your observer assignments.", "error");
      $("assignments").textContent = "Sign in to view your assignments.";
    }
  }
  load();
})();