(() => {
  "use strict";

  const $ = id => document.getElementById(id);

  const ratesBox = $("rewardRatesContent");
  const redemptionBox = $("redemptionsContent");
  const ratesMessage = $("rewardRatesMessage");
  const redemptionMessage = $("redemptionsMessage");

  if (!window.NPW_API) {
    ratesMessage.textContent = "API client unavailable.";
    return;
  }

  const api = window.NPW_API;

  function notify(node, text, error = false) {
    node.textContent = text;
    node.classList.toggle("command-error", error);
  }

  function element(tag, value, className) {
    const node = document.createElement(tag);
    node.textContent = value == null || value === "" ? "—" : String(value);
    if (className) node.className = className;
    return node;
  }

  function button(label, callback, secondary = false) {
    const node = element(
      "button",
      label,
      "command-button" + (secondary ? " secondary" : "")
    );

    node.type = "button";
    node.addEventListener("click", callback);
    return node;
  }

  function formatDate(value) {
    if (!value) return "—";
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString();
  }

  function formatMoney(value) {
    const n = Number(value);
    return Number.isFinite(n)
      ? "₦" + n.toLocaleString("en-NG", { maximumFractionDigits: 2 })
      : "—";
  }

  function makeTable(container, columns, rows, emptyMessage, actions) {
    container.replaceChildren();

    if (!rows.length) {
      container.appendChild(element("p", emptyMessage, "command-muted"));
      return;
    }

    const table = document.createElement("table");
    table.className = "command-table";

    const head = document.createElement("thead");
    const header = document.createElement("tr");

    columns.forEach(column => {
      header.appendChild(element("th", column.label));
    });

    if (actions) header.appendChild(element("th", "Actions"));

    head.appendChild(header);
    table.appendChild(head);

    const body = document.createElement("tbody");

    rows.forEach(item => {
      const row = document.createElement("tr");

      columns.forEach(column => {
        let value;

        try {
          value = column.value(item);
        } catch (_) {
          value = "—";
        }

        row.appendChild(element("td", value));
      });

      if (actions) {
        const cell = document.createElement("td");
        const wrapper = document.createElement("div");
        wrapper.className = "command-actions";

        actions(item, wrapper);

        cell.appendChild(wrapper);
        row.appendChild(cell);
      }

      body.appendChild(row);
    });

    table.appendChild(body);
    container.appendChild(table);
  }

  async function loadRates() {
    notify(ratesMessage, "Loading reward rates...");

    const result = await api.get("/api/admin/reward-rates");
    const rows = Array.isArray(result.rates) ? result.rates : [];

    makeTable(
      ratesBox,
      [
        { label: "Reward Type", value: x => x.reward_type },
        { label: "Points Required", value: x => Number(x.points_required).toLocaleString() },
        { label: "Reward Value", value: x => formatMoney(x.reward_value) },
        { label: "Status", value: x => x.active ? "Active" : "Inactive" },
        { label: "Last Updated", value: x => formatDate(x.updated_at) }
      ],
      rows,
      "No reward rates configured. Create a rate when the conversion has been approved.",
      (item, wrapper) => {
        wrapper.appendChild(button("Edit", () => editRate(item), true));

        wrapper.appendChild(
          button(item.active ? "Deactivate" : "Activate", () =>
            toggleRate(item), item.active)
        );
      }
    );

    notify(ratesMessage, `${rows.length} reward rate(s) loaded.`);
  }

  async function createRate(event) {
    event.preventDefault();

    const reward_type = $("rewardType").value;
    const points_required = Number($("rewardPoints").value);
    const reward_value = Number($("rewardValue").value);

    if (!Number.isSafeInteger(points_required) || points_required <= 0 ||
        !Number.isFinite(reward_value) || reward_value <= 0) {
      notify(ratesMessage, "Enter positive points and a valid reward value.", true);
      return;
    }

    try {
      const submit = event.submitter;
      if (submit) submit.disabled = true;

      await api.post("/api/admin/reward-rates", {
        reward_type,
        points_required,
        reward_value
      });

      $("rewardRateForm").reset();
      notify(ratesMessage, "Reward rate created.");
      await loadRates();
    } catch (error) {
      notify(ratesMessage, error.message, true);
    } finally {
      const submit = $("rewardRateForm").querySelector('[type="submit"]');
      if (submit) submit.disabled = false;
    }
  }

  async function editRate(item) {
    const points = window.prompt(
      "Enter the new points required:",
      String(item.points_required)
    );

    if (points === null) return;

    const value = window.prompt(
      "Enter the new reward value in NGN:",
      String(item.reward_value)
    );

    if (value === null) return;

    const points_required = Number(points);
    const reward_value = Number(value);

    if (!Number.isSafeInteger(points_required) || points_required <= 0 ||
        !Number.isFinite(reward_value) || reward_value <= 0) {
      notify(ratesMessage, "Invalid points or reward value.", true);
      return;
    }

    try {
      await api.patch(
        `/api/admin/reward-rates/${encodeURIComponent(item.id)}`,
        { points_required, reward_value }
      );

      notify(ratesMessage, "Reward rate updated.");
      await loadRates();
    } catch (error) {
      notify(ratesMessage, error.message, true);
    }
  }

  async function toggleRate(item) {
    const action = item.active ? "deactivate" : "activate";

    if (!window.confirm(`Are you sure you want to ${action} this reward rate?`)) {
      return;
    }

    try {
      await api.patch(
        `/api/admin/reward-rates/${encodeURIComponent(item.id)}`,
        { active: !item.active }
      );

      notify(ratesMessage, `Reward rate ${action}d.`);
      await loadRates();
    } catch (error) {
      notify(ratesMessage, error.message, true);
    }
  }

  function recipientDetails(value) {
    if (!value) return "—";

    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch (_) {
        return value;
      }
    }

    if (typeof value === "object") {
      return Object.entries(value)
        .map(([key, val]) => `${key}: ${String(val)}`)
        .join(" | ");
    }

    return String(value);
  }

  async function loadRedemptions() {
    notify(redemptionMessage, "Loading redemption requests...");

    const status = $("redemptionStatusFilter").value;
    const query = status ? `?status=${encodeURIComponent(status)}` : "";

    const result = await api.get("/api/admin/redemptions" + query);
    const rows = Array.isArray(result.redemptions)
      ? result.redemptions
      : [];

    makeTable(
      redemptionBox,
      [
        { label: "Member", value: x => x.member_name },
        { label: "Reward", value: x => x.reward_type },
        { label: "Points Spent", value: x => Number(x.points_spent).toLocaleString() },
        { label: "Reward Value", value: x => formatMoney(x.reward_value) },
        { label: "Recipient Details", value: x => recipientDetails(x.recipient_details) },
        { label: "Status", value: x => x.status },
        { label: "Provider Reference", value: x => x.provider_reference },
        { label: "Requested", value: x => formatDate(x.created_at) }
      ],
      rows,
      "No redemption requests found.",
      (item, wrapper) => {
        if (item.status === "pending") {
          wrapper.appendChild(
            button("Start Processing", () => updateStatus(item, "processing"))
          );

          wrapper.appendChild(
            button("Fail Request", () => updateStatus(item, "failed"), true)
          );
        }

        if (item.status === "processing") {
          wrapper.appendChild(
            button("Complete Payout", () => updateStatus(item, "completed"))
          );

          wrapper.appendChild(
            button("Fail & Refund", () => updateStatus(item, "failed"), true)
          );
        }
      }
    );

    notify(redemptionMessage, `${rows.length} redemption request(s) loaded.`);
  }

  async function updateStatus(item, status) {
    let provider_reference = "";
    let notes = "";

    if (status === "completed") {
      provider_reference = window.prompt(
        "Enter the external payment provider's payout reference:"
      );

      if (provider_reference === null) return;

      provider_reference = provider_reference.trim();

      if (!provider_reference) {
        notify(redemptionMessage, "A payout reference is required.", true);
        return;
      }

      if (!window.confirm(
        "Confirm that the external payout has actually succeeded?"
      )) return;
    }

    if (status === "failed") {
      if (!window.confirm(
        "Mark this redemption as failed? The backend will issue a wallet reversal."
      )) return;

      notes = window.prompt("Optional administrative note:", "") || "";
    }

    try {
      const payload = { status, notes };

      if (provider_reference) {
        payload.provider_reference = provider_reference;
      }

      await api.patch(
        `/api/admin/redemptions/${encodeURIComponent(item.id)}/status`,
        payload
      );

      notify(
        redemptionMessage,
        status === "failed"
          ? "Request marked failed. Wallet reversal processed by backend."
          : status === "completed"
            ? "Payout completion recorded."
            : "Redemption moved to processing."
      );

      await loadRedemptions();
    } catch (error) {
      notify(redemptionMessage, error.message, true);
    }
  }

  $("rewardRateForm").addEventListener("submit", createRate);
  $("loadRedemptions").addEventListener("click", () => {
    loadRedemptions().catch(error =>
      notify(redemptionMessage, error.message, true)
    );
  });

  $("redemptionStatusFilter").addEventListener("change", () => {
    loadRedemptions().catch(error =>
      notify(redemptionMessage, error.message, true)
    );
  });

  document.querySelector('[data-tab="rewards"]')
    .addEventListener("click", () => {
      loadRates().catch(error =>
        notify(ratesMessage, error.message, true)
      );

      loadRedemptions().catch(error =>
        notify(redemptionMessage, error.message, true)
      );
    });

  $("refreshAdmin").addEventListener("click", () => {
    loadRates().catch(error => notify(ratesMessage, error.message, true));
    loadRedemptions().catch(error =>
      notify(redemptionMessage, error.message, true)
    );
  });
})();
