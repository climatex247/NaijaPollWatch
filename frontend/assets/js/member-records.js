(() => {
  const recordsContainer = document.getElementById("memberRecords");
  const activityContainer = document.getElementById("memberActivity");
  const notice = document.getElementById("recordsNotice");

  function showError(message) {
    notice.innerHTML = "";
    const box = document.createElement("div");
    box.className = "notice error";
    box.textContent = message;
    notice.appendChild(box);
  }

  function safeDate(value) {
    if (!value) return "Date unavailable";
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? "Date unavailable"
      : date.toLocaleString();
  }

  function makeRecord(label, value) {
    const card = document.createElement("article");
    card.className = "record-card";

    const heading = document.createElement("div");
    heading.className = "record-label";
    heading.textContent = label;

    const content = document.createElement("div");
    content.className = "record-value";
    content.textContent =
      value === null || value === undefined || value === ""
        ? "Not available"
        : String(value);

    card.append(heading, content);
    return card;
  }

  function renderRecords(data) {
    recordsContainer.innerHTML = "";

    const user = data.member || data.user || data.profile || data;

    const fields = [
      ["Full Name", user.name || user.full_name],
      ["Email Address", user.email],
      ["Phone Number", user.phone || user.phone_number],
      ["Membership Number", user.membership_id || user.membership_number || user.member_number],
      ["Role", user.role || user.member_role],
      ["State", user.state],
      ["Local Government", user.local_government || user.lga],
      ["Ward", user.ward],
      ["Polling Unit", user.polling_unit],
      ["Membership Status", user.status || user.membership_status],
      ["Date Joined", safeDate(user.created_at || user.joined_at)]
    ];

    let rendered = 0;

    fields.forEach(([label, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        recordsContainer.appendChild(makeRecord(label, value));
        rendered++;
      }
    });

    if (!rendered) {
      recordsContainer.innerHTML =
        '<p class="empty">No membership information is available yet.</p>';
    }

    const savedRecords = Array.isArray(data.records) ? data.records : [];
    if (savedRecords.length) {
      const heading = document.createElement("h3");
      heading.textContent = "Submitted records";
      recordsContainer.appendChild(heading);
      savedRecords.forEach(record => {
      const card = document.createElement("article");
      card.className = "record-card";
      const title = document.createElement("h3");
      title.textContent = record.title || record.record_type || "Member record";

      const type = document.createElement("div");
      type.className = "record-label";
      type.textContent = String(record.record_type || "member_record")
        .replaceAll("_", " ");

      const details = document.createElement("div");
      const value = record.details;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        Object.entries(value).forEach(([key, item]) => {
          if (item === null || item === undefined || item === "") return;
          const line = document.createElement("p");
          const label = document.createElement("strong");
          label.textContent = key.replaceAll("_", " ") + ": ";
          const text = document.createElement("span");
          text.textContent = typeof item === "object" ? JSON.stringify(item) : String(item);
          line.append(label, text);
          details.appendChild(line);
        });
      } else if (value !== null && value !== undefined) {
        details.textContent = String(value);
      }

      const footer = document.createElement("div");
      footer.className = "activity-date";
      footer.textContent = safeDate(record.created_at);
      if (record.reference_id) footer.textContent += " · Reference: " + record.reference_id;

      card.append(title, type, details);
      if (value && typeof value === "object" && value.status) {
        const status = document.createElement("span");
        status.className = "status";
        status.textContent = String(value.status).replaceAll("_", " ");
        card.appendChild(status);
      }
      card.appendChild(footer);
      recordsContainer.appendChild(card);
    });;
  }

  async function loadRecords() {
    try {
      const data = await window.NPW_API.get("/api/member-records");
      renderRecords(data);
    } catch (error) {
      recordsContainer.innerHTML = "";
      showError(error.message || "Unable to load membership records.");
    }
  }

  async function loadActivity() {
    try {
      const data = await window.NPW_API.get("/api/member-records/activity");
      renderActivity(data);
    } catch (error) {
      activityContainer.textContent =
        error.message || "Unable to load activity.";
      activityContainer.className = "empty";
    }
  }

  if (!window.NPW_API) {
    showError("The Naija Poll Watch API client could not be loaded.");
    return;
  }

  loadRecords();
  loadActivity();
})();
