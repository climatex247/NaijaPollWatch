(() => {
  const $ = id => document.getElementById(id);

  const roles = {
    super_admin: "Super Administrator",
    election_admin: "Election Administrator",
    member_admin: "Member Administrator",
    community_moderator: "Community Moderator",
    finance_admin: "Finance Administrator",
    support_admin: "Support Administrator",
    technical_admin: "Technical Administrator",
    regional_admin: "Regional Administrator"
  };

  const nigeriaStates = [
    "Abia","Adamawa","Akwa Ibom","Anambra","Bauchi","Bayelsa",
    "Benue","Borno","Cross River","Delta","Ebonyi","Edo","Ekiti",
    "Enugu","FCT","Gombe","Imo","Jigawa","Kaduna","Kano",
    "Katsina","Kebbi","Kogi","Kwara","Lagos","Nasarawa","Niger",
    "Ogun","Ondo","Osun","Oyo","Plateau","Rivers","Sokoto",
    "Taraba","Yobe","Zamfara"
  ];

  function notify(message, error = false) {
    const box = $("roleNotice");
    box.replaceChildren();

    const item = document.createElement("div");
    item.className = error ? "notice error" : "notice";
    item.textContent = message;
    box.appendChild(item);
  }

  function addCell(row, value) {
    const cell = document.createElement("td");
    cell.textContent = value == null ? "—" : String(value);
    row.appendChild(cell);
  }

  function renderAdmins(admins) {
    const body = $("adminTable");
    body.replaceChildren();

    if (!admins.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 5;
      cell.textContent = "No administrative accounts found.";
      row.appendChild(cell);
      body.appendChild(row);
      return;
    }

    admins.forEach(admin => {
      const row = document.createElement("tr");

      addCell(row, admin.name || admin.full_name || admin.user_id);
      addCell(row, admin.email);

      const role = admin.role || admin.role_name;
      addCell(row, roles[role] || role);

      const status = document.createElement("span");
      status.className = "badge";
      status.textContent = admin.status || "active";
      const statusCell = document.createElement("td");
      statusCell.appendChild(status);
      row.appendChild(statusCell);

      const actions = document.createElement("td");

      const remove = document.createElement("button");
      remove.className = "danger";
      remove.textContent = "Remove Role";
      remove.addEventListener("click", () => removeRole(admin));

      actions.appendChild(remove);
      row.appendChild(actions);
      body.appendChild(row);
    });
  }

  async function loadAdmins() {
    const data = await window.NPW_API.get("/api/admin/roles");
    const admins = Array.isArray(data)
      ? data
      : data.administrators || data.admins || [];

    renderAdmins(admins);
  }

  async function assignRole(event) {
    event.preventDefault();

    const memberId = $("memberId").value.trim();
    const role = $("adminRole").value;
    const state = $("adminState").value;

    if (!memberId || !role) {
      notify("Member ID and administrative role are required.", true);
      return;
    }

    if (role === "regional_admin" && !state) {
      notify("Select a state for the regional administrator.", true);
      return;
    }

    if (!confirm(`Assign ${roles[role]} to this member?`)) return;

    try {
      await window.NPW_API.post("/api/admin/roles", {
        user_id: memberId,
        role,
        assigned_state: role === "regional_admin" ? state : null
      });

      notify("Administrative role assigned.");
      $("assignRoleForm").reset();
      await loadAdmins();
    } catch (error) {
      notify(error.message || "Unable to assign administrative role.", true);
    }
  }

  async function removeRole(admin) {
    const id = admin.user_id || admin.id;
    if (!id) {
      notify("Administrator record has no usable ID.", true);
      return;
    }

    if (!confirm("Remove administrative access from this account?")) return;

    try {
      await window.NPW_API.delete(
        `/api/admin/roles/${encodeURIComponent(id)}`
      );

      notify("Administrative role removed.");
      await loadAdmins();
    } catch (error) {
      notify(error.message || "Unable to remove administrative role.", true);
    }
  }

  function populateStates() {
    const select = $("adminState");

    nigeriaStates.forEach(name => {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    });
  }

  $("assignRoleForm").addEventListener("submit", assignRole);

  $("refreshRoles").addEventListener("click", async () => {
    try {
      await loadAdmins();
      notify("Administrative accounts refreshed.");
    } catch (error) {
      notify(error.message || "Unable to load administrative accounts.", true);
    }
  });

  $("adminRole").addEventListener("change", () => {
    $("adminState").disabled = $("adminRole").value !== "regional_admin";
  });

  if (!window.NPW_API) {
    notify("Naija Poll Watch API client is unavailable.", true);
    return;
  }

  populateStates();
  $("adminState").disabled = true;

  loadAdmins().catch(error => {
    notify(error.message || "Unable to load administrative accounts.", true);
  });
})();
