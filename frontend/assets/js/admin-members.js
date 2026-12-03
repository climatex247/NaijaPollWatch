(() => {
  const $ = id => document.getElementById(id);

  const state = {
    page: 1,
    limit: 20,
    members: [],
    totalPages: 1,
    busy: false
  };

  function notify(message, error = false) {
    const box = $("memberNotice");
    box.replaceChildren();

    if (!message) return;

    const item = document.createElement("div");
    item.className = error ? "notice error" : "notice";
    item.textContent = message;
    box.appendChild(item);
  }

  function value(item, ...keys) {
    for (const key of keys) {
      if (item[key] !== undefined && item[key] !== null && item[key] !== "") {
        return item[key];
      }
    }
    return "—";
  }

  function statusBadge(status) {
    const badge = document.createElement("span");
    const normalized = String(status || "unknown").toLowerCase();
    badge.className = `badge ${normalized}`;
    badge.textContent = normalized;
    return badge;
  }

  function addCell(row, content) {
    const cell = document.createElement("td");

    if (content instanceof Node) {
      cell.appendChild(content);
    } else {
      cell.textContent = content == null ? "—" : String(content);
    }

    row.appendChild(cell);
  }

  function renderMembers(members) {
    const body = $("membersTable");
    body.replaceChildren();

    if (!members.length) {
      const row = document.createElement("tr");
      const cell = document.createElement("td");
      cell.colSpan = 7;
      cell.className = "empty";
      cell.textContent = "No members found.";
      row.appendChild(cell);
      body.appendChild(row);
      return;
    }

    members.forEach(member => {
      const row = document.createElement("tr");

      const name = value(member, "name", "full_name");
      const email = value(member, "email");

      addCell(row, `${name}\n${email}`);
      addCell(row, value(member, "membership_number", "member_number"));
      addCell(row, value(member, "phone", "phone_number"));

      const location = [
        member.state,
        member.local_government || member.lga,
        member.ward
      ].filter(Boolean).join(", ");

      addCell(row, location || "—");
      addCell(row, value(member, "role", "member_role"));
      addCell(row, statusBadge(member.status));

      const actions = document.createElement("div");

      const view = document.createElement("button");
      view.className = "small-button";
      view.textContent = "View";
      view.addEventListener("click", () => showDetails(member));

      const change = document.createElement("button");
      change.className = "small-button secondary";
      change.textContent = "Change Status";
      change.addEventListener("click", () => changeStatus(member));

      actions.append(view, change);
      addCell(row, actions);

      body.appendChild(row);
    });
  }

  function showDetails(member) {
    const container = $("memberDetails");
    container.replaceChildren();

    const fields = [
      ["Full Name", value(member, "name", "full_name")],
      ["Email", value(member, "email")],
      ["Phone", value(member, "phone", "phone_number")],
      ["Membership Number", value(member, "membership_number", "member_number")],
      ["Role", value(member, "role", "member_role")],
      ["State", value(member, "state")],
      ["Local Government", value(member, "local_government", "lga")],
      ["Ward", value(member, "ward")],
      ["Polling Unit", value(member, "polling_unit")],
      ["Email Verified", member.email_verified ? "Yes" : "No"],
      ["Account Status", value(member, "status")],
      ["Registered", member.created_at
        ? new Date(member.created_at).toLocaleString()
        : "—"]
    ];

    fields.forEach(([label, content]) => {
      const item = document.createElement("div");
      item.className = "detail-item";

      const title = document.createElement("small");
      title.textContent = label;

      const text = document.createElement("strong");
      text.textContent = String(content);

      item.append(title, text);
      container.appendChild(item);
    });

    $("memberModal").classList.add("open");
  }

  async function changeStatus(member) {
    const id = member.id;
    if (!id) {
      notify("This member record has no usable ID.", true);
      return;
    }

    const current = String(member.status || "").toLowerCase();
    const options = ["active", "suspended", "blocked"];
    const next = prompt(
      `Current status: ${current}\nEnter the new status: active, suspended or blocked`
    );

    if (!next) return;

    const status = next.trim().toLowerCase();

    if (!options.includes(status)) {
      notify("Choose active, suspended or blocked.", true);
      return;
    }

    const reason = prompt("Enter the reason for this status change:");
    if (!reason || !reason.trim()) {
      notify("A reason is required for an account status change.", true);
      return;
    }

    if (!confirm(`Change this member's status to ${status}?`)) return;

    try {
      await window.NPW_API.patch(
        `/api/admin/members/${encodeURIComponent(id)}/status`,
        { status, reason: reason.trim() }
      );

      notify("Member status updated.");
      await loadMembers();
    } catch (error) {
      notify(error.message || "Unable to update member status.", true);
    }
  }

  async function loadStats() {
    const data = await window.NPW_API.get("/api/admin/members/stats");
    const stats = data.stats || data;

    $("statTotal").textContent = stats.total ?? stats.total_members ?? 0;
    $("statActive").textContent = stats.active ?? stats.active_members ?? 0;
    $("statPending").textContent = stats.pending ?? stats.pending_members ?? 0;
    $("statSuspended").textContent =
      stats.suspended ?? stats.suspended_members ?? 0;
  }

  async function loadMembers() {
    if (state.busy) return;
    state.busy = true;

    $("membersTable").innerHTML =
      '<tr><td colspan="7" class="empty">Loading members...</td></tr>';

    const params = new URLSearchParams({
      page: String(state.page),
      limit: String(state.limit)
    });

    const search = $("memberSearch").value.trim();
    const status = $("statusFilter").value;
    const role = $("roleFilter").value;

    if (search) params.set("search", search);
    if (status) params.set("status", status);
    if (role) params.set("role", role);

    try {
      const data = await window.NPW_API.get(
        `/api/admin/members?${params.toString()}`
      );

      const members = Array.isArray(data)
        ? data
        : data.members || data.items || [];

      state.members = members;
      state.totalPages = Number(data.pagination?.totalPages || data.totalPages || 1);

      renderMembers(members);

      $("pageInfo").textContent =
        `Page ${state.page} of ${state.totalPages}`;

      $("previousPage").disabled = state.page <= 1;
      $("nextPage").disabled = state.page >= state.totalPages;
    } catch (error) {
      $("membersTable").innerHTML =
        '<tr><td colspan="7" class="empty">Unable to load members.</td></tr>';
      notify(error.message || "Member list could not be loaded.", true);
    } finally {
      state.busy = false;
    }
  }

  async function refresh() {
    try {
      await Promise.all([loadStats(), loadMembers()]);
    } catch (error) {
      notify(error.message || "Unable to load member statistics.", true);
    }
  }

  $("searchMembers").addEventListener("click", () => {
    state.page = 1;
    loadMembers();
  });

  $("memberSearch").addEventListener("keydown", event => {
    if (event.key === "Enter") {
      state.page = 1;
      loadMembers();
    }
  });

  $("statusFilter").addEventListener("change", () => {
    state.page = 1;
    loadMembers();
  });

  $("roleFilter").addEventListener("change", () => {
    state.page = 1;
    loadMembers();
  });

  $("previousPage").addEventListener("click", () => {
    if (state.page > 1) {
      state.page--;
      loadMembers();
    }
  });

  $("nextPage").addEventListener("click", () => {
    if (state.page < state.totalPages) {
      state.page++;
      loadMembers();
    }
  });

  $("refreshMembers").addEventListener("click", refresh);
  $("closeModal").addEventListener("click", () => {
    $("memberModal").classList.remove("open");
  });

  $("memberModal").addEventListener("click", event => {
    if (event.target === $("memberModal")) {
      $("memberModal").classList.remove("open");
    }
  });

  if (!window.NPW_API) {
    notify("The Naija Poll Watch API client is unavailable.", true);
    return;
  }

  refresh();
})();
