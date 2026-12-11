(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const notice = $("adminNotice");

  const state = {
    attendanceOffset: 0,
    incidentOffset: 0,
    observationOffset: 0,
    reportOffset: 0,
    pageSize: 1000
  };

  const API = {
    dashboard: "/api/admin/dashboard",
    reports: "/api/admin/election-reports",
    feedback: "/api/admin/feedback",
    deployment: "/api/admin/observer-assignments/deployment-summary",
    assignments: "/api/admin/observer-assignments",
    members: "/api/admin/members",
    attendance: "/api/admin/observer-assignments/attendance",
    incidents: "/api/incidents",
    observations: "/api/observations",
    trends: "/api/admin/election-situation/trends"
  };

  function message(text, error = false) {
    notice.replaceChildren();
    const box = document.createElement("div");
    box.className = "command-message" + (error ? " command-error" : "");
    box.textContent = text;
    notice.appendChild(box);
  }

  function number(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n.toLocaleString() : "0";
  }

  function setStat(id, value) {
    const node = $(id);
    if (node) node.textContent = number(value);
  }

  function make(tag, text, className) {
    const node = document.createElement(tag);
    node.textContent = text == null || text === "" ? "—" : String(text);
    if (className) node.className = className;
    return node;
  }

  function extractRows(data, keys) {
    if (Array.isArray(data)) return data;
    for (const key of keys) {
      if (Array.isArray(data?.[key])) return data[key];
    }
    return [];
  }

  async function get(path) {
    if (!window.NPW_API || typeof window.NPW_API.get !== "function") {
      throw new Error("Naija Poll Watch API client is unavailable.");
    }
    return window.NPW_API.get(path);
  }

  async function patch(path, body) {
    if (!window.NPW_API || typeof window.NPW_API.patch !== "function") {
      throw new Error("Naija Poll Watch API client is unavailable.");
    }
    return window.NPW_API.patch(path, body);
  }

  function table(containerId, columns, rows, emptyText, actionBuilder) {
    const container = $(containerId);
    container.replaceChildren();

    if (!rows.length) {
      container.appendChild(make("p", emptyText, "command-muted"));
      return;
    }

    const tableNode = document.createElement("table");
    tableNode.className = "command-table";

    const thead = document.createElement("thead");
    const header = document.createElement("tr");

    columns.forEach(column => header.appendChild(make("th", column.label)));
    if (actionBuilder) header.appendChild(make("th", "Actions"));

    thead.appendChild(header);
    tableNode.appendChild(thead);

    const tbody = document.createElement("tbody");

    rows.forEach(item => {
      const row = document.createElement("tr");

      columns.forEach(column => {
        let value;
        try { value = column.value(item); } catch (_) { value = "—"; }

        const cell = document.createElement("td");
        if (value instanceof Node) cell.appendChild(value);
        else cell.textContent = value == null || value === "" ? "—" : String(value);
        row.appendChild(cell);
      });

      if (actionBuilder) {
        const cell = document.createElement("td");
        const actions = document.createElement("div");
        actions.className = "command-actions";
        actionBuilder(item, actions);
        cell.appendChild(actions);
        row.appendChild(cell);
      }

      tbody.appendChild(row);
    });

    tableNode.appendChild(tbody);
    container.appendChild(tableNode);
  }

  function date(value) {
    if (!value) return "—";
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? "—" : parsed.toLocaleString();
  }

  function pagination(containerId, offset, limit, count, callback, total = null) {
    const container = $(containerId);
    container.replaceChildren();

    const wrapper = document.createElement("div");
    wrapper.className = "command-filters";

    const hasTotal = Number.isFinite(Number(total)) && total !== null;
    const totalRecords = hasTotal ? Number(total) : null;

    const previous = make("button", "Previous", "command-button secondary");
    previous.type = "button";
    previous.disabled = offset <= 0;
    previous.addEventListener("click", () =>
      callback(Math.max(0, offset - limit))
    );

    const next = make("button", "Next", "command-button");
    next.type = "button";
    next.disabled = hasTotal
      ? offset + count >= totalRecords
      : count < limit;
    next.addEventListener("click", () => callback(offset + limit));

    wrapper.append(previous, next);

    const first = count ? offset + 1 : 0;
    const last = offset + count;
    const totalLabel = hasTotal
      ? ` of ${number(totalRecords)} total records`
      : "";

    wrapper.appendChild(make(
      "span",
      `Showing ${number(first)}–${number(last)}${totalLabel} (page size ${number(limit)})`,
      "command-muted"
    ));

    container.appendChild(wrapper);
  }

  async function loadCommandCentre() {
    const messageBox = $("commandCentreMessage");
    messageBox.textContent = "Loading national monitoring figures…";
    try {
      const data = await get("/api/admin/observer-verification/national-command-summary");
      const a = data.applications || {};
      const d = data.deployments || {};
      const att = data.attendance || {};
      const reports = data.reports || {};
      const cards = [
        ["Observer applications", a.total_applications],
        ["Approved observers", a.approved],
        ["States with deployments", d.states_covered],
        ["LGAs with deployments", d.lgas_covered],
        ["Observer assignments", d.total_assignments],
        ["Active field work", d.in_progress],
        ["Completed assignments", d.completed],
        ["Attendance records", att.attendance_records],
        ["Reports received", reports.total_reports],
        ["Reports awaiting review", reports.pending_reports]
      ];
      const grid = $("commandCentreCards");
      grid.replaceChildren();
      cards.forEach(([label,value]) => {
        const card = document.createElement("article");
        card.className = "command-card";
        card.append(make("span",label),make("strong",number(value)));
        grid.appendChild(card);
      });
      table("commandCentreApplications", [
        {label:"Total",value:()=>number(a.total_applications)},
        {label:"Pending",value:()=>number(a.pending)},
        {label:"Under review",value:()=>number(a.under_review)},
        {label:"Needs information",value:()=>number(a.needs_information)},
        {label:"Approved",value:()=>number(a.approved)},
        {label:"Rejected",value:()=>number(a.rejected)},
        {label:"Suspended",value:()=>number(a.suspended)}
      ], [{}], "No application summary available.");
      table("commandCentreCoverage", [
        {label:"States covered",value:()=>number(d.states_covered)},
        {label:"LGAs covered",value:()=>number(d.lgas_covered)},
        {label:"Assigned",value:()=>number(d.assigned)},
        {label:"Accepted",value:()=>number(d.accepted)},
        {label:"In progress",value:()=>number(d.in_progress)},
        {label:"Completed",value:()=>number(d.completed)},
        {label:"Cancelled",value:()=>number(d.cancelled)}
      ], [{}], "No deployment summary available.");
      table("commandCentreReports", [
        {label:"Total reports",value:()=>number(reports.total_reports)},
        {label:"Awaiting review",value:()=>number(reports.pending_reports)}
      ], [{}], "No report summary available.");
      $("commandCentreUpdated").textContent = "Updated: " + date(data.generatedAt);
      messageBox.textContent = "National monitoring summary loaded.";
    } catch (error) {
      messageBox.textContent = error.message || "Could not load national command centre.";
    }
  }

  async function loadSituationRoom() {
    const messageBox = $("situationRoomMessage");
    messageBox.textContent = "Loading national situation data…";
    try {
      const [summary, critical, states, gps, geography, escalationData] = await Promise.all([
        get("/api/admin/election-situation/summary"),
        get("/api/admin/election-situation/critical?limit=100"),
        get("/api/admin/election-situation/states"),
        get("/api/admin/election-situation/map-points?limit=500"),
        get("/api/geo/states"),
        get("/api/admin/election-situation/escalations?limit=50")
      ]);
      const i = summary.incidents || {};
      const o = summary.observations || {};
      const activityByCode = new Map((states.states || []).map(row => [String(row.state_code).toUpperCase(), row]));
      const allStates = (geography.states || []).map(state => {
        const activity = activityByCode.get(String(state.code).toUpperCase()) || {};
        return {
          state: state.name || state.code,
          code: state.code,
          reports: Number(activity.total_reports || 0),
          incidents: Number(activity.incidents || 0),
          observations: Number(activity.observations || 0),
          serious: Number(activity.serious_reports || 0),
          awaiting: Number(activity.awaiting_review || 0),
          verified: Number(activity.verified || 0)
        };
      }).sort((a,b) => a.state.localeCompare(b.state));
      const cards = [
        ["Incident reports", i.total],
        ["Polling-unit observations", o.total],
        ["Awaiting review", Number(i.submitted || 0) + Number(i.under_review || 0) + Number(o.submitted || 0) + Number(o.under_review || 0)],
        ["Verified incident reports", i.verified],
        ["Critical incidents", i.critical],
        ["High-priority incidents", i.high],
        ["GPS records", gps.count],
        ["States & FCT covered", allStates.length],
        ["States with reports", (states.states || []).length]
      ];
      const grid = $("situationRoomCards");
      grid.replaceChildren();
      cards.forEach(([label,value]) => {
        const card = document.createElement("article");
        card.className = "command-card";
        card.append(make("span",label),make("strong",number(value)));
        grid.appendChild(card);
      });
      const alertRows = (critical.incidents || []).map(row => ({
        reference: row.incident_reference,
        priority: row.severity,
        title: row.title,
        location: [row.state_code,row.lga_code,row.ward_code,row.polling_unit_code].filter(Boolean).join(" / "),
        status: row.status,
        created: date(row.created_at)
      }));
      table("situationRoomAlerts", [
        {label:"Reference",value:x=>x.reference},
        {label:"Priority",value:x=>String(x.priority || "").toUpperCase()},
        {label:"Incident",value:x=>x.title},
        {label:"State / LGA / Ward / PU",value:x=>x.location},
        {label:"Status",value:x=>x.status},
        {label:"Received",value:x=>x.created}
      ], alertRows, "No active high-priority or critical incident alerts.", (alert, actions) => {
        const escalate = make("button", "Escalate", "command-button");
        escalate.type = "button";
        escalate.addEventListener("click", async () => {
          const reason = window.prompt("Why does this incident need escalation? Include the action required:");
          if (reason === null) return;
          if (!reason.trim()) return message("An escalation reason is required.", true);
          escalate.disabled = true;
          try {
            await post("/api/admin/election-situation/incidents/" + encodeURIComponent(alert.reference) + "/escalate", { reason: reason.trim() });
            message("Incident escalation recorded in the audit register.");
            await loadSituationRoom();
          } catch (error) {
            message(error.message || "Could not escalate incident.", true);
            escalate.disabled = false;
          }
        });
        actions.appendChild(escalate);
      });
      const escalationRows = (escalationData.escalations || []).map(row => ({
        date: date(row.created_at),
        incident: row.details?.incidentReference || row.target_id,
        severity: row.details?.severity,
        location: [row.details?.stateCode,row.details?.lgaCode,row.details?.wardCode,row.details?.pollingUnitCode].filter(Boolean).join(" / "),
        reason: row.details?.reason,
        administrator: row.admin_id
      }));
      table("situationRoomEscalations", [
        {label:"Date",value:x=>x.date},
        {label:"Incident",value:x=>x.incident},
        {label:"Priority",value:x=>String(x.severity || "").toUpperCase()},
        {label:"Location",value:x=>x.location},
        {label:"Escalation reason",value:x=>x.reason},
        {label:"Administrator",value:x=>x.administrator}
      ], escalationRows, "No incident escalations have been recorded.");
      const stateRows = allStates;
      table("situationRoomStates", [
        {label:"State / FCT",value:x=>x.state},
        {label:"Total reports",value:x=>number(x.reports)},
        {label:"Incidents",value:x=>number(x.incidents)},
        {label:"Observations",value:x=>number(x.observations)},
        {label:"High / critical",value:x=>number(x.serious)},
        {label:"Awaiting review",value:x=>number(x.awaiting)},
        {label:"Verified",value:x=>number(x.verified)}
      ], stateRows, "No state-coded incident or observation records have been received yet. States with zero reports remain listed.");
      const gpsRows = (gps.points || []).slice(0,100).map(row => ({
        reference: row.reference,
        type: row.record_type,
        location: [row.state_code,row.lga_code,row.ward_code,row.polling_unit_code].filter(Boolean).join(" / "),
        coordinates: Number(row.latitude).toFixed(5) + ", " + Number(row.longitude).toFixed(5),
        status: row.status,
        severity: row.severity
      }));
      table("situationRoomGps", [
        {label:"Reference",value:x=>x.reference},
        {label:"Record type",value:x=>x.type},
        {label:"State / LGA / Ward / PU",value:x=>x.location},
        {label:"Submitted GPS",value:x=>x.coordinates},
        {label:"Status",value:x=>x.status},
        {label:"Severity",value:x=>x.severity}
      ], gpsRows, "No incident or observation records with valid GPS coordinates are available yet.");
      $("situationRoomUpdated").textContent = "Updated: " + date(summary.generatedAt || new Date().toISOString());
      messageBox.textContent = "Situation Room refreshed from the database. Submitted and verified records remain separately labelled.";
    } catch (error) {
      messageBox.textContent = error.message || "Could not load national Situation Room.";
    }
  }

  async function downloadSituationReport() {
    const button = $("downloadSituationReport");
    const days = Math.min(365, Math.max(1, Number($("situationReportDays").value) || 30));
    button.disabled = true;
    button.textContent = "Preparing report…";
    try {
      const query = new URLSearchParams({ days: String(days), limit: "1000" });
      const [summary, states, critical, incidents, observations, gps] = await Promise.all([
        get("/api/admin/election-situation/summary"),
        get("/api/admin/election-situation/states"),
        get("/api/admin/election-situation/critical?limit=1000"),
        get(`${API.incidents}?${query}`),
        get(`${API.observations}?${query}`),
        get("/api/admin/election-situation/map-points?limit=2000")
      ]);
      const report = [];
      const add = (section, fields) => report.push([section, ...fields]);
      add("REPORT", ["Naija Poll Watch National Situation Report", "Period days", days, "Generated UTC", new Date().toISOString()]);
      add("SUMMARY", ["Metric","Count"]);
      const i=summary.incidents||{}, o=summary.observations||{};
      [
        ["Total incidents",i.total],["Total observations",o.total],
        ["Incidents submitted",i.submitted],["Incidents under review",i.under_review],
        ["Incidents verified",i.verified],["Incidents critical",i.critical],
        ["Incidents high severity",i.high],["Observations submitted",o.submitted],
        ["Observations under review",o.under_review],["Observations verified",o.verified],
        ["Combined reports",summary.combinedTotal],["GPS-backed records",gps.count]
      ].forEach(([name,value])=>add("SUMMARY",[name,value??0]));
      add("STATE_COVERAGE",["State code","Total reports","Incidents","Observations","Serious","Awaiting review","Verified"]);
      (states.states||[]).forEach(x=>add("STATE_COVERAGE",[x.state_code,x.total_reports,x.incidents,x.observations,x.serious_reports,x.awaiting_review,x.verified]));
      add("HIGH_PRIORITY_ALERTS",["Reference","Severity","Title","State","LGA","Ward","Polling unit","Status","Created"]);
      (critical.incidents||[]).forEach(x=>add("HIGH_PRIORITY_ALERTS",[x.incident_reference,x.severity,x.title,x.state_code,x.lga_code,x.ward_code,x.polling_unit_code,x.status,x.created_at]));
      add("INCIDENT_REGISTER",["Reference","Type","Title","State","LGA","Ward","Polling unit","Severity","Status","Created"]);
      (incidents.incidents||[]).forEach(x=>add("INCIDENT_REGISTER",[x.incident_reference,x.incident_type,x.title,x.state_code,x.lga_code,x.ward_code,x.polling_unit_code,x.severity,x.status,x.created_at]));
      add("OBSERVATION_REGISTER",["Reference","Type","Title","State","LGA","Ward","Polling unit","Severity","Status","Observed"]);
      (observations.observations||[]).forEach(x=>add("OBSERVATION_REGISTER",[x.observation_reference,x.observation_type,x.title,x.state_code,x.lga_code,x.ward_code,x.polling_unit_code,x.severity,x.status,x.observed_at]));
      add("GPS_RECORDS",["Reference","Record type","State","LGA","Ward","Polling unit","Latitude","Longitude","Severity","Status","Recorded"]);
      (gps.points||[]).forEach(x=>add("GPS_RECORDS",[x.reference,x.record_type,x.state_code,x.lga_code,x.ward_code,x.polling_unit_code,x.latitude,x.longitude,x.severity,x.status,x.recorded_at]));
      const csv = "\uFEFF" + report.map(row => row.map(value => {
        const safe = value == null ? "" : String(value);
        return '"' + safe.replace(/"/g,'""') + '"';
      }).join(",")).join("\r\n");
      const blob = new Blob([csv],{type:"text/csv;charset=utf-8;"});
      const url=URL.createObjectURL(blob);
      const link=document.createElement("a");
      link.href=url;
      link.download="Naija-Poll-Watch-National-Situation-Report-"+days+"-days-"+new Date().toISOString().slice(0,10)+".csv";
      document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
      message("National situation report CSV generated. It includes separate incident, observation, state coverage, alert and GPS sections.");
    } catch(error) {
      message(error.message||"Could not generate the national situation report.",true);
    } finally {
      button.disabled=false;
      button.textContent="Download National Report CSV";
    }
  }

  async function loadMembers(page = 1) {
    state.memberPage = Math.max(1, Number(page) || 1);
    const messageBox = $("memberDirectoryMessage");
    messageBox.textContent = "Loading registered member records…";
    const query = new URLSearchParams({
      page: String(state.memberPage),
      limit: "25"
    });
    const search = $("memberSearch").value.trim();
    const category = $("memberCategory").value;
    const memberState = $("memberState").value.trim();
    if (search) query.set("search", search);
    if (category) query.set("category", category);
    if (memberState) query.set("state", memberState);
    try {
      const [directory, statsData] = await Promise.all([
        get(`${API.members}?${query}`),
        get("/api/admin/members/stats")
      ]);
      const rows = directory.members || [];
      const paginationData = directory.pagination || {};
      if (rows.length) {
        const photoData = await post('/api/members/profile/photos', { userIds: rows.map(member => member.user_id) });
        rows.forEach(member => { member.profile_photo_url = photoData.photos?.[String(member.user_id)] || null; });
      }
      const stats = statsData.stats || {};
      const statsBox = $("memberDirectoryStats");
      statsBox.replaceChildren();
      [["Total members",stats.total],["Email verified",stats.active],["Awaiting email verification",stats.pending],["Suspended accounts",stats.suspended]].forEach(([label,value]) => {
        const card = document.createElement("article");
        card.className = "command-card";
        card.append(make("span",label),make("strong",number(value)));
        statsBox.appendChild(card);
      });
      table("memberDirectoryContent",[
        {label:"Photo",value:x=>{const img=document.createElement("img");img.alt="Member profile photo";img.width=44;img.height=44;img.style.cssText="width:44px;height:44px;border-radius:50%;object-fit:cover;background:#e2e8f0";img.src=x.profile_photo_url||"data:image/svg+xml;charset=utf-8,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44"><circle cx="22" cy="22" r="22" fill="#cbd5e1"/><circle cx="22" cy="16" r="8" fill="#64748b"/><path d="M5 43c1-10 7-15 17-15s16 5 17 15" fill="#64748b"/></svg>');return img;}},
        {label:"Membership ID",value:x=>x.membership_id},
        {label:"Full name",value:x=>x.full_name},
        {label:"Email",value:x=>x.email},
        {label:"Phone",value:x=>x.phone},
        {label:"Category",value:x=>x.membership_category},
        {label:"State / LGA / Ward",value:x=>[x.state,x.lga,x.ward].filter(Boolean).join(" / ")},
        {label:"Polling unit",value:x=>x.polling_unit},
        {label:"Email verification",value:x=>x.email_verified ? "Verified" : "Pending"},
        {label:"Account status",value:x=>x.account_status === "suspended" ? "SUSPENDED" : "Active"},
        {label:"Possible duplicate",value:x=>[Number(x.matching_email_accounts)>1 ? "Email match" : "",Number(x.matching_phone_accounts)>1 ? "Phone match" : ""].filter(Boolean).join(" · ") || "No match"},
        {label:"Registered",value:x=>date(x.registered_at)}
      ],rows,"No registered members match these filters.",(member,actions)=>{
        const suspended=member.account_status === "suspended";
        const button=make("button",suspended ? "Reactivate" : "Suspend","command-button "+(suspended ? "secondary" : ""));
        button.type="button";
        button.addEventListener("click",async()=>{
          let reason="";
          if(!suspended){
            reason=window.prompt("Enter the reason for suspending this member (at least 5 characters):","");
            if(reason===null)return;
            if(reason.trim().length<5){window.alert("A clear reason of at least five characters is required.");return;}
            if(!window.confirm("Suspend this member account? They will lose access to protected Naija Poll Watch services."))return;
          }else if(!window.confirm("Reactivate this member account?"))return;
          button.disabled=true;
          try{
            const result=await window.NPW_API.patch("/api/admin/members/"+encodeURIComponent(member.user_id)+"/status",{status:suspended?"active":"suspended",reason});
            messageBox.textContent=result.message||"Account status updated.";
            await loadMembers(state.memberPage||1);
          }catch(error){window.alert(error.message||"Could not update member account.");button.disabled=false;}
        });
        actions.appendChild(button);
      });
      const totalPages = Number(paginationData.pages || 0);
      $("membersPageLabel").textContent = `Page ${state.memberPage} of ${Math.max(1,totalPages)} · ${number(paginationData.total)} members`;
      $("membersPrevious").disabled = state.memberPage <= 1;
      $("membersNext").disabled = !totalPages || state.memberPage >= totalPages;
      messageBox.textContent = "Registered member records loaded.";
    } catch (error) {
      messageBox.textContent = error.message || "Could not load member records.";
      messageBox.classList.add("command-error");
    }
  }

  async function loadDashboard() {
    const data = await get(API.dashboard);
    const stats = data.dashboard || data.stats || data;

    setStat("totalMembers", stats.totalMembers ?? stats.total_members ?? stats.members);
    setStat("totalReports", stats.totalReports ?? stats.total_reports ?? stats.reports);
    setStat("pendingReports",
      stats.pendingReports ?? stats.pending_reports ??
      ((Number(stats.reportsSubmitted) || 0) + (Number(stats.reportsUnderReview) || 0))
    );
    setStat("totalFeedback", stats.totalFeedback ?? stats.total_feedback ?? stats.feedback);
  }

  async function post(path, body) {
    if (!window.NPW_API || typeof window.NPW_API.post !== "function") throw new Error("Naija Poll Watch API client is unavailable.");
    return window.NPW_API.post(path, body);
  }

  async function loadAssignmentFormOptions() {
    const memberSelect = $("assignmentObserver");
    const stateSelect = $("assignmentState");
    try {
      const results = await Promise.all([
        get("/api/admin/observer-verification/approved-members"),
        get("/api/geo/states")
      ]);
      const observers = results[0].observers || [];
      memberSelect.replaceChildren(new Option("Select founder-approved observer", ""));
      observers.forEach(observer => {
        const location = [observer.state, observer.lga, observer.ward, observer.polling_unit].filter(Boolean).join(" / ");
        const label = [
          observer.full_name,
          observer.membership_id,
          observer.observer_id,
          location
        ].filter(Boolean).join(" — ");
        const option = new Option(label, observer.user_id);
        option.dataset.stateCode = observer.state_code || "";
        option.dataset.lgaCode = observer.lga_code || "";
        option.dataset.wardCode = observer.ward_code || "";
        option.dataset.pollingUnitCode = observer.polling_unit_code || "";
        memberSelect.appendChild(option);
      });
      if (!observers.length) {
        memberSelect.replaceChildren(new Option("No approved observers available", ""));
      }
      stateSelect.replaceChildren(new Option("Select state", ""));
      (results[1].states || []).forEach(state => stateSelect.appendChild(new Option(state.name, state.code)));
    } catch (error) {
      memberSelect.replaceChildren(new Option("Could not load approved observers — check founder access", ""));
      $("assignmentMessage").textContent = error.message || "Could not load assignment options.";
    }
  }

  async function loadAssignmentLgas() {
    const stateCode = $("assignmentState").value;
    const select = $("assignmentLga");
    select.replaceChildren(new Option("Select LGA", ""));
    select.disabled = true;
    if (!stateCode) return;
    const data = await get("/api/geo/lgas?stateCode=" + encodeURIComponent(stateCode));
    (data.lgas || []).forEach(lga => select.appendChild(new Option(lga.name, lga.code)));
    select.disabled = false;
    $("assignmentWard").replaceChildren(new Option("Select ward", ""));
    $("assignmentWard").disabled = true;
    $("assignmentPollingUnit").replaceChildren(new Option("Select polling unit", ""));
    $("assignmentPollingUnit").disabled = true;
  }

  async function loadAssignmentWards() {
    const stateCode = $("assignmentState").value;
    const lgaCode = $("assignmentLga").value;
    const select = $("assignmentWard");
    select.replaceChildren(new Option("Select ward", ""));
    select.disabled = true;
    $("assignmentPollingUnit").replaceChildren(new Option("Select polling unit", ""));
    $("assignmentPollingUnit").disabled = true;
    if (!stateCode || !lgaCode) return;
    const data = await get("/api/geo/wards?stateCode=" + encodeURIComponent(stateCode) + "&lgaCode=" + encodeURIComponent(lgaCode));
    (data.wards || []).forEach(ward => select.appendChild(new Option(ward.name, ward.code)));
    select.disabled = false;
  }

  async function loadAssignmentPollingUnits() {
    const stateCode = $("assignmentState").value;
    const lgaCode = $("assignmentLga").value;
    const wardCode = $("assignmentWard").value;
    const select = $("assignmentPollingUnit");
    select.replaceChildren(new Option("Select polling unit", ""));
    select.disabled = true;
    if (!stateCode || !lgaCode || !wardCode) return;
    const data = await get("/api/geo/polling-units?stateCode=" + encodeURIComponent(stateCode) + "&lgaCode=" + encodeURIComponent(lgaCode) + "&wardCode=" + encodeURIComponent(wardCode));
    (data.pollingUnits || []).forEach(unit => select.appendChild(new Option(unit.name + (unit.code ? " (" + unit.code + ")" : ""), unit.code)));
    select.disabled = false;
  }

  async function loadObserverAssignments() {
    const data = await get(API.assignments + "?limit=100");
    const rows = extractRows(data, ["assignments"]);
    table("observerAssignmentsContent", [
      {label:"Reference", value:x=>x.assignment_reference},
      {label:"Observer User ID", value:x=>x.observer_user_id},
      {label:"Assignment", value:x=>x.assignment_title},
      {label:"State", value:x=>x.state_code},
      {label:"LGA", value:x=>x.lga_code},
      {label:"Election", value:x=>x.election_name},
      {label:"Status", value:x=>x.status},
      {label:"Scheduled Start", value:x=>date(x.scheduled_start)}
    ], rows, "No observer assignments have been created yet.", (assignment, actions) => {
      const update = make("button", "Update Status", "command-button secondary");
      update.type = "button";
      update.addEventListener("click", async () => {
        const allowed = ["assigned","accepted","declined","in_progress","completed","cancelled"];
        const next = prompt("Enter status: " + allowed.join(", "), assignment.status || "assigned");
        if (next === null) return;
        if (!allowed.includes(next.trim())) return message("Invalid observer assignment status.", true);
        try {
          await patch(API.assignments + "/" + encodeURIComponent(assignment.id), {status:next.trim()});
          message("Observer assignment status updated.");
          await loadObserverAssignments();
          await loadDeployment();
        } catch (error) { message(error.message, true); }
      });
      actions.appendChild(update);
    });
  }

  function initializeObserverManagement() {
    $("assignmentState")?.addEventListener("change", () => loadAssignmentLgas().catch(error => $("assignmentMessage").textContent = error.message));
    $("assignmentLga")?.addEventListener("change", () => loadAssignmentWards().catch(error => $("assignmentMessage").textContent = error.message));
    $("assignmentWard")?.addEventListener("change", () => loadAssignmentPollingUnits().catch(error => $("assignmentMessage").textContent = error.message));
    $("assignmentObserver")?.addEventListener("change", async () => {
      const option = $("assignmentObserver").selectedOptions[0];
      if (!option?.dataset.stateCode) return;
      $("assignmentState").value = option.dataset.stateCode;
      await loadAssignmentLgas();
      $("assignmentLga").value = option.dataset.lgaCode;
      await loadAssignmentWards();
      $("assignmentWard").value = option.dataset.wardCode;
      await loadAssignmentPollingUnits();
      $("assignmentPollingUnit").value = option.dataset.pollingUnitCode;
    });
    $("observerAssignmentForm")?.addEventListener("submit", async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const start = $("assignmentStart").value;
      const end = $("assignmentEnd").value;
      if (start && end && new Date(end) <= new Date(start)) { $("assignmentMessage").textContent = "Scheduled end must be later than scheduled start."; return; }
      const payload = {
        observerUserId: $("assignmentObserver").value,
        assignmentTitle: $("assignmentTitle").value.trim(),
        stateCode: $("assignmentState").value,
        lgaCode: $("assignmentLga").value,
        wardCode: $("assignmentWard").value,
        pollingUnitCode: $("assignmentPollingUnit").value,
        electionName: $("assignmentElection").value.trim() || null,
        scheduledStart: start ? new Date(start).toISOString() : null,
        scheduledEnd: end ? new Date(end).toISOString() : null,
        instructions: $("assignmentInstructions").value.trim() || null
      };
      try {
        $("assignmentMessage").textContent = "Creating assignment…";
        await post(API.assignments, payload);
        $("assignmentMessage").textContent = "Observer assignment created successfully.";
        form.reset();
        $("assignmentLga").replaceChildren(new Option("Select LGA", ""));
        $("assignmentLga").disabled = true;
        $("assignmentWard").replaceChildren(new Option("Select ward", ""));
        $("assignmentWard").disabled = true;
        $("assignmentPollingUnit").replaceChildren(new Option("Select polling unit", ""));
        $("assignmentPollingUnit").disabled = true;
        await Promise.all([loadObserverAssignments(), loadDeployment()]);
      } catch (error) { $("assignmentMessage").textContent = error.message || "Could not create assignment."; }
    });
    loadAssignmentFormOptions();
    loadObserverAssignments().catch(error => { $("observerAssignmentsContent").textContent = error.message; });
  }
  async function checkFounderAccess() {
    const status = $("founderAccessStatus");
    if (!status) return false;
    status.textContent = "Checking signed-in account permissions…";
    try {
      const result = await get("/api/observer/founder-access");
      if (result.founderAccess === true && result.role === "super_admin") {
        status.textContent = "Founder access confirmed for this signed-in account.";
        return true;
      }
      status.textContent = "Founder access is not assigned to this account. Observer approvals and member records remain restricted.";
      return false;
    } catch (error) {
      status.textContent = error.message || "Could not verify founder access.";
      return false;
    }
  }

  async function loadObserverReviews() {
    const box = $("observerReviewsContent");
    if (!(await checkFounderAccess())) { box.textContent = "Founder permission is required to view observer applications."; return; }
    const filter = $("observerReviewFilter").value;
    box.textContent = "Loading observer applications…";
    try {
      const query = filter ? "?status=" + encodeURIComponent(filter) : "";
      const data = await get("/api/admin/observer-verification/applications" + query);
      const rows = data.applications || [];
      if (!rows.length) { box.textContent = "No observer applications match this filter."; return; }

      const wrap = document.createElement("div");
      wrap.className = "command-table-wrap";
      const t = document.createElement("table");
      t.className = "command-table";
      const thead = document.createElement("thead");
      const trh = document.createElement("tr");
      ["Applicant","Membership No.","Email","Phone","State / LGA","Ward / Polling Unit","Email verified","Application","Observer ID","Founder decision"].forEach(label => trh.appendChild(make("th", label)));
      thead.appendChild(trh); t.appendChild(thead);
      const tbody = document.createElement("tbody");

      rows.forEach(row => {
        const tr = document.createElement("tr");
        [
          row.full_name, row.membership_id, row.email, row.phone,
          [row.state,row.lga].filter(Boolean).join(" / "),
          [row.ward,row.polling_unit].filter(Boolean).join(" / "),
          row.email_verified ? "Verified" : "Not verified",
          row.status, row.observer_id || "Not issued"
        ].forEach(value => tr.appendChild(make("td", value)));

        const actionCell = document.createElement("td");
        const decision = document.createElement("select");
        [
          ["under_review","Mark under review"],
          ["needs_information","Request information"],
          ["approved","Approve observer"],
          ["rejected","Reject application"],
          ["suspended","Suspend approval"]
        ].forEach(([value,label]) => decision.appendChild(new Option(label,value)));
        decision.value = row.status === "approved" ? "suspended" : (row.status === "rejected" ? "rejected" : row.status === "needs_information" ? "needs_information" : "under_review");

        const note = document.createElement("textarea");
        note.maxLength = 2000;
        note.placeholder = "Reason or instructions for applicant";
        note.value = row.review_note || "";
        note.setAttribute("aria-label","Founder review note");

        const save = make("button","Save decision","command-button");
        save.type = "button";
        save.addEventListener("click", async () => {
          if (decision.value === "approved" && !row.email_verified) {
            $("observerReviewMessage").textContent = "Cannot approve: the member email is not verified.";
            return;
          }
          if (decision.value === "rejected" && !note.value.trim()) {
            $("observerReviewMessage").textContent = "Enter a reason before rejecting an application.";
            return;
          }
          try {
            save.disabled = true;
            await patch("/api/admin/observer-verification/applications/" + encodeURIComponent(row.id), {
              status: decision.value,
              reviewNote: note.value.trim()
            });
            $("observerReviewMessage").textContent = decision.value === "approved"
              ? "Observer approved. A unique Naija Poll Watch observer ID has been issued."
              : "Founder review decision saved.";
            await loadObserverReviews();
          } catch (error) {
            $("observerReviewMessage").textContent = error.message || "Could not save decision.";
            save.disabled = false;
          }
        });
        if (row.document_uploaded) {
          const documentButton = make("button","Review identity document","command-button secondary");
          documentButton.type = "button";
          documentButton.addEventListener("click", async () => {
            documentButton.disabled = true;
            try {
              const result = await get("/api/admin/observer-verification/applications/" + encodeURIComponent(row.id) + "/document");
              if (!result.document || !result.document.url) throw new Error("Document link was not returned.");
              const link = document.createElement("a");
              link.href = result.document.url;
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              link.textContent = "Open private identity document";
              link.className = "command-button secondary";
              const oldLink = actionCell.querySelector("[data-identity-document-link]");
              if (oldLink) oldLink.remove();
              link.dataset.identityDocumentLink = "true";
              actionCell.appendChild(link);
              $( "observerReviewMessage" ).textContent = "A short-lived private document link has been created.";
            } catch (error) {
              $("observerReviewMessage").textContent = error.message || "Could not open identity document.";
            } finally {
              documentButton.disabled = false;
            }
          });
          actionCell.appendChild(documentButton);
        }
        const historyButton = make("button","View audit history","command-button secondary");
        historyButton.type = "button";
        const historyBox = document.createElement("div");
        historyBox.className = "command-message";
        historyBox.hidden = true;
        historyButton.addEventListener("click", async () => {
          historyBox.hidden = false;
          historyBox.textContent = "Loading application history…";
          try {
            const history = await get("/api/admin/observer-verification/applications/" + encodeURIComponent(row.id) + "/history");
            const events = history.events || [];
            if (!events.length) { historyBox.textContent = "No audit events recorded for this application."; return; }
            const list = document.createElement("ul");
            events.forEach(event => {
              const item = document.createElement("li");
              const when = event.created_at ? new Date(event.created_at).toLocaleString() : "Time unavailable";
              const transition = [event.previous_status || "new", event.new_status || "unknown"].join(" → ");
              item.textContent = when + " · " + event.action + " · " + transition +
                (event.note ? " · " + event.note : "");
              list.appendChild(item);
            });
            historyBox.replaceChildren(list);
          } catch (error) {
            historyBox.textContent = error.message || "Could not load audit history.";
          }
        });
        actionCell.append(decision,note,save,historyButton,historyBox);
        tr.appendChild(actionCell);
        tbody.appendChild(tr);
      });
      t.appendChild(tbody); wrap.appendChild(t); box.replaceChildren(wrap);
    } catch (error) {
      box.textContent = error.message || "Could not load observer applications.";
    }
  }
  async function loadDeployment() {
    const data = await get(API.deployment);
    let intelligence = null;
    try {
      intelligence = await get("/api/observers/admin/deployment-intelligence");
    } catch (error) {
      const target = $("deploymentRecommendationsContent");
      if (target) target.textContent = error.message || "Deployment recommendations are unavailable.";
    }
    const rows = extractRows(data, ["locations", "deployments", "summary"]);

    const totals = rows.reduce((sum, row) => {
      sum.assignments += Number(row.total_assignments || 0);
      sum.assigned += Number(row.assigned || 0);
      sum.accepted += Number(row.accepted || 0);
      sum.active += Number(row.in_progress || 0);
      sum.completed += Number(row.completed || 0);
      return sum;
    }, { assignments: 0, assigned: 0, accepted: 0, active: 0, completed: 0 });

    setStat("totalAssignments", totals.assignments);
    setStat("activeDeployments", totals.active);
    setStat("completedDeployments", totals.completed);

    table("deploymentContent", [
      { label: "State", value: x => x.state_code },
      { label: "LGA", value: x => x.lga_code },
      { label: "Assignments", value: x => number(x.total_assignments) },
      { label: "Assigned", value: x => number(x.assigned) },
      { label: "Accepted", value: x => number(x.accepted) },
      { label: "In Progress", value: x => number(x.in_progress) },
      { label: "Completed", value: x => number(x.completed) },
      { label: "Cancelled", value: x => number(x.cancelled) }
    ], rows, "No observer deployment records found.");

    if (intelligence) {
      const recommendations = Array.isArray(intelligence.deploymentRecommendations)
        ? intelligence.deploymentRecommendations : [];
      table("deploymentRecommendationsContent", [
        {label:"State",value:x=>x.state_code},
        {label:"LGA",value:x=>x.lga_code},
        {label:"Ward",value:x=>x.ward_code},
        {label:"Polling Unit",value:x=>x.polling_unit_code},
        {label:"Reports",value:x=>number(x.observation_count)},
        {label:"Highest severity",value:x=>String(x.highest_reported_severity || "").toUpperCase()},
        {label:"Recommendation",value:x=>x.recommendation}
      ], recommendations, "No reported polling-unit locations currently need deployment prioritisation.");
    }

    const overview = $("overviewDeployment");
    overview.replaceChildren();
    const summary = document.createElement("div");
    summary.className = "command-grid";
    [
      ["Assignments", totals.assignments],
      ["Assigned", totals.assigned],
      ["Accepted", totals.accepted],
      ["In Progress", totals.active],
      ["Completed", totals.completed]
    ].forEach(([label, value]) => {
      const card = document.createElement("article");
      card.className = "command-card";
      card.append(make("span", label), make("strong", number(value)));
      summary.appendChild(card);
    });
    overview.appendChild(summary);
  }

  async function loadAttendance(offset = state.attendanceOffset) {
    state.attendanceOffset = offset;
    const query = new URLSearchParams({
      limit: "1000",
      offset: String(offset)
    });

    if ($("attendanceStatus").value) query.set("status", $("attendanceStatus").value);
    if ($("attendanceState").value.trim()) query.set("stateCode", $("attendanceState").value.trim());
    if ($("attendanceLga").value.trim()) query.set("lgaCode", $("attendanceLga").value.trim());

    const data = await get(`${API.attendance}?${query}`);
    const rows = extractRows(data, ["attendance", "records"]);
    setStat("totalAttendance", data.total ?? data.count ?? rows.length);

    table("attendanceContent", [
      { label: "Observer", value: x => x.observer_user_id },
      { label: "Assignment", value: x => x.assignment_reference },
      { label: "State", value: x => x.state_code },
      { label: "LGA", value: x => x.lga_code },
      { label: "Polling Unit", value: x => x.polling_unit_code },
      { label: "Status", value: x => x.attendance_status },
      { label: "Check In", value: x => date(x.check_in_at) },
      { label: "Check Out", value: x => date(x.check_out_at) }
    ], rows, "No observer attendance records found.");

    pagination("attendancePagination", offset, 1000, rows.length, loadAttendance);
  }

  async function loadIncidents(offset = state.incidentOffset) {
    state.incidentOffset = offset;
    const query = new URLSearchParams({ limit: "1000", offset: String(offset) });
    const incidentFilters = {
      status: "incidentStatus",
      severity: "incidentSeverity",
      stateCode: "incidentState",
      lgaCode: "incidentLga",
      wardCode: "incidentWard",
      pollingUnitCode: "incidentPollingUnit"
    };

    Object.entries(incidentFilters).forEach(([parameter, elementId]) => {
      const element = $(elementId);
      const value = element?.value?.trim();
      if (value) query.set(parameter, value);
    });

    const data = await get(`${API.incidents}?${query}`);
    const rows = extractRows(data, ["incidents", "reports", "data"]);
    setStat("totalIncidents", data.total ?? data.count ?? rows.length);

    table("incidentsContent", [
      { label: "Reference", value: x => x.incident_reference || x.reference || x.id },
      { label: "Type", value: x => x.incident_type || x.category || x.type },
      { label: "Title", value: x => x.title },
      { label: "State", value: x => x.state_code || x.state },
      { label: "LGA", value: x => x.lga_code || x.lga },
      { label: "Severity", value: x => x.severity },
      { label: "Status", value: x => x.status },
      { label: "Submitted", value: x => date(x.created_at) }
    ], rows, "No incident reports found.", (incident, actions) => {
      const reference = incident.incident_reference || incident.reference;

      const detailButton = make("button", "View Details", "command-button");
      detailButton.type = "button";

      detailButton.addEventListener("click", async () => {
        if (!reference) {
          message("This incident has no reference number.", true);
          return;
        }

        try {
          const result = await get(
            `${API.incidents}/${encodeURIComponent(reference)}`
          );

          const incidentDetails =
            result.incident || result.data || result;

          const fields = [
            ["Reference", incidentDetails.incident_reference],
            ["Reporter", incidentDetails.reporter_user_id],
            ["Type", incidentDetails.incident_type],
            ["Title", incidentDetails.title],
            ["Description", incidentDetails.description],
            ["State", incidentDetails.state_code],
            ["LGA", incidentDetails.lga_code],
            ["Ward", incidentDetails.ward_code],
            ["Polling Unit", incidentDetails.polling_unit_code],
            ["Latitude", incidentDetails.latitude],
            ["Longitude", incidentDetails.longitude],
            ["Occurred At", incidentDetails.occurred_at],
            ["Severity", incidentDetails.severity],
            ["Status", incidentDetails.status],
            ["Assigned Officer", incidentDetails.assigned_officer],
            ["Verified By", incidentDetails.verified_by],
            ["Resolution Notes", incidentDetails.resolution_notes]
          ];

          const dialog = document.createElement("dialog");
          dialog.className = "command-panel";
          dialog.style.maxWidth = "750px";
          dialog.style.width = "90%";
          dialog.style.maxHeight = "85vh";
          dialog.style.overflowY = "auto";

          dialog.appendChild(make("h2", "Incident Details"));

          fields.forEach(([label, value]) => {
            const paragraph = document.createElement("p");
            paragraph.appendChild(make("strong", label + ": "));
            paragraph.appendChild(make("span", value));
            dialog.appendChild(paragraph);
          });

          dialog.appendChild(make("h3", "Evidence"));

          const evidence = Array.isArray(incidentDetails.evidence) ? incidentDetails.evidence : [];
          if (!evidence.length) {
            dialog.appendChild(make("p", "No evidence items were attached to this incident."));
          } else {
            const evidenceList = document.createElement("ul");
            evidence.forEach((entry, index) => {
              const item = entry && typeof entry === "object" ? entry : { url: String(entry || "") };
              const li = document.createElement("li");
              const heading = document.createElement("strong");
              heading.textContent = item.filename || ("Evidence item " + (index + 1));
              li.appendChild(heading);
              if (item.mimeType) li.appendChild(document.createTextNode(" · " + item.mimeType));
              if (item.description) {
                const description = document.createElement("p");
                description.textContent = item.description;
                li.appendChild(description);
              }
              if (typeof item.url === "string" && /^https:\/\//i.test(item.url)) {
                try {
                  const safeUrl = new URL(item.url);
                  if (safeUrl.protocol === "https:") {
                    const link = document.createElement("a");
                    link.href = safeUrl.href;
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    link.textContent = "Open submitted evidence";
                    li.appendChild(link);
                  }
                } catch (_) { /* Invalid evidence URLs remain unlinked. */ }
              }
              evidenceList.appendChild(li);
            });
            dialog.appendChild(evidenceList);
          }

          dialog.appendChild(make("h3", "Update History"));

          const history = extractRows(
            incidentDetails,
            ["updates", "history", "incident_updates"]
          );

          if (history.length) {
            const historyList = document.createElement("div");

            history.forEach(update => {
              const item = document.createElement("p");
              item.textContent =
                `${update.created_at || ""} — ` +
                `${update.updated_by || "Administrator"}: ` +
                `${update.update_message || ""}`;
              historyList.appendChild(item);
            });

            dialog.appendChild(historyList);
          } else {
            dialog.appendChild(make("p", "No update history available."));
          }

          const closeButton = make("button", "Close", "command-button");
          closeButton.type = "button";
          closeButton.addEventListener("click", () => dialog.close());
          dialog.appendChild(closeButton);

          document.body.appendChild(dialog);
          dialog.addEventListener("close", () => dialog.remove(), { once: true });

          if (typeof dialog.showModal === "function") {
            dialog.showModal();
          } else {
            alert(fields.map(([label, value]) =>
              `${label}: ${value ?? "—"}`
            ).join("\n"));
            dialog.remove();
          }
        } catch (error) {
          message(error.message || "Unable to load incident details.", true);
        }
      });

      actions.appendChild(detailButton);

      const assignButton = make("button", "Assign Officer", "command-button");
      assignButton.type = "button";
      assignButton.addEventListener("click", async () => {
        if (!reference) {
          message("This incident has no reference number.", true);
          return;
        }

        const currentOfficer = incident.assigned_officer || "";
        const officerId = window.prompt(
          "Enter the officer's user ID. Leave blank to remove the assignment:",
          currentOfficer
        );

        if (officerId === null) return;

        try {
          await patch(
            `${API.incidents}/${encodeURIComponent(reference)}/assignment`,
            { assignedOfficer: officerId.trim() || null }
          );

          message("Incident officer assignment updated.");
          await loadIncidents(state.incidentOffset);
          await loadIncidentWorkload();
        } catch (error) {
          message(error.message || "Unable to assign officer.", true);
        }
      });
      actions.appendChild(assignButton);

      const statusButton = make("button", "Update Status", "command-button");
      statusButton.type = "button";
      statusButton.addEventListener("click", async () => {
        if (!reference) {
          message("This incident has no reference number.", true);
          return;
        }

        const allowedStatuses = [
          "submitted",
          "under_review",
          "verified",
          "rejected",
          "resolved"
        ];

        const currentStatus = incident.status || "submitted";
        const newStatus = window.prompt(
          "Enter new status:\n" + allowedStatuses.join(", "),
          currentStatus
        );

        if (newStatus === null) return;

        const selectedStatus = newStatus.trim().toLowerCase();

        if (!allowedStatuses.includes(selectedStatus)) {
          message("Invalid status. Use: " + allowedStatuses.join(", "), true);
          return;
        }

        const updateMessage = window.prompt(
          "Enter an explanation for this status update:",
          ""
        );

        if (updateMessage === null) return;

        try {
          await patch(
            `${API.incidents}/${encodeURIComponent(reference)}/status`,
            {
              status: selectedStatus,
              message: updateMessage.trim()
            }
          );

          message("Incident status updated successfully.");
          await loadIncidents(state.incidentOffset);
          await loadIncidentWorkload();
        } catch (error) {
          message(error.message || "Unable to update incident status.", true);
        }
      });
      actions.appendChild(statusButton);
    });

    pagination(
      "incidentPagination",
      offset,
      1000,
      rows.length,
      loadIncidents,
      data.pagination?.total ?? data.total
    );
  }

  async function loadIncidentWorkload() {
    const data = await get("/api/incidents/admin/workload");
    const summary = data.summary || data.stats || data;
    const officers = extractRows(data, ["officers", "workload", "assignments"]);

    const summaryBox = $("incidentWorkloadSummary");
    summaryBox.replaceChildren();

    const metrics = [
      ["Total incidents", summary.total_incidents],
      ["Assigned", summary.assigned_incidents],
      ["Unassigned", summary.unassigned_incidents],
      ["High severity", summary.high_severity],
      ["Critical severity", summary.critical_severity],
      ["Submitted", summary.submitted],
      ["Under review", summary.under_review],
      ["Verified", summary.verified],
      ["Rejected", summary.rejected],
      ["Resolved", summary.resolved]
    ];

    metrics.forEach(([label, value]) => {
      const item = document.createElement("div");
      item.className = "command-muted";
      item.appendChild(make("strong", label + ": "));
      item.appendChild(make("span", number(value)));
      summaryBox.appendChild(item);
    });

    table("incidentWorkloadContent", [
      { label: "Officer ID", value: x => x.officer_id || x.assigned_officer },
      { label: "Total Assigned", value: x => number(x.total_assigned) },
      { label: "Submitted", value: x => number(x.submitted) },
      { label: "Under Review", value: x => number(x.under_review) },
      { label: "Verified", value: x => number(x.verified) },
      { label: "Rejected", value: x => number(x.rejected) },
      { label: "Resolved", value: x => number(x.resolved) },
      { label: "Urgent", value: x => number(x.urgent) }
    ], officers, "No officer assignments found.");
  }

  async function loadObservations(offset = state.observationOffset) {
    state.observationOffset = offset;
    const query = new URLSearchParams({ limit: "1000", offset: String(offset) });
    const data = await get(`${API.observations}?${query}`);
    const rows = extractRows(data, ["observations", "reports", "data"]);
    setStat("totalObservations", data.total ?? data.count ?? rows.length);

    table("observationsContent", [
      { label: "Reference", value: x => x.observation_reference || x.reference || x.id },
      { label: "Observer", value: x => x.observer_user_id },
      { label: "Type", value: x => x.observation_type },
      { label: "Title", value: x => x.title },
      { label: "State", value: x => x.state_code },
      { label: "LGA", value: x => x.lga_code },
      { label: "Polling Unit", value: x => x.polling_unit_code },
      { label: "Severity", value: x => x.severity },
      { label: "Status", value: x => x.status },
      { label: "Observed", value: x => date(x.observed_at) }
    ], rows, "No polling-unit observations found.", (observation, actions) => {
      const reference = observation.observation_reference || observation.reference;
      const detailButton = make("button", "Review Details & Evidence", "command-button");
      detailButton.type = "button";
      detailButton.addEventListener("click", async () => {
        if (!reference) {
          message("This observation has no reference number.", true);
          return;
        }
        try {
          const detail = await get(`${API.observations}/${encodeURIComponent(reference)}`);
          const item = detail.observation || detail.data || detail;
          const dialog = document.createElement("dialog");
          dialog.className = "command-panel";
          dialog.style.maxWidth = "760px";
          dialog.style.width = "92%";
          dialog.style.maxHeight = "85vh";
          dialog.style.overflowY = "auto";
          dialog.appendChild(make("h2", "Polling-Unit Observation Review"));
          [
            ["Reference", item.observation_reference],
            ["Observer ID", item.observer_user_id],
            ["Category", item.observation_type],
            ["Title", item.title],
            ["Description", item.description],
            ["State", item.state_code],
            ["LGA", item.lga_code],
            ["Ward", item.ward_code],
            ["Polling Unit", item.polling_unit_code],
            ["Observed At", date(item.observed_at)],
            ["GPS Latitude", item.latitude],
            ["GPS Longitude", item.longitude],
            ["Voter Count", item.voter_count],
            ["Accredited Voters", item.accredited_voter_count],
            ["Severity", item.severity],
            ["Current Status", item.status],
            ["Review Notes", item.review_notes]
          ].forEach(([label,value]) => {
            const line = document.createElement("p");
            line.append(make("strong", label + ": "), document.createTextNode(value == null ? "—" : String(value)));
            dialog.appendChild(line);
          });
          dialog.appendChild(make("h3", "Submitted Evidence"));
          const evidence = Array.isArray(item.evidence) ? item.evidence : [];
          if (!evidence.length) {
            dialog.appendChild(make("p", "No evidence attached to this observation."));
          } else {
            const list = document.createElement("ul");
            evidence.forEach(entry => {
              const li = document.createElement("li");
              const rawUrl = typeof entry === "string" ? entry : entry && (entry.url || entry.path);
              const label = typeof entry === "object" && entry ? (entry.name || entry.filename || rawUrl || "Evidence item") : (rawUrl || "Evidence item");
              if (typeof rawUrl === "string" && /^https:\/\//i.test(rawUrl)) {
                try {
                  const url = new URL(rawUrl);
                  if (url.protocol === "https:") {
                    const link = document.createElement("a");
                    link.href = url.href;
                    link.target = "_blank";
                    link.rel = "noopener noreferrer";
                    link.textContent = String(label);
                    li.appendChild(link);
                  } else {
                    li.textContent = String(label);
                  }
                } catch (_) {
                  li.textContent = String(label);
                }
              } else {
                li.textContent = String(label);
              }
              list.appendChild(li);
            });
            dialog.appendChild(list);
          }
          const close = make("button", "Close", "command-button");
          close.type = "button";
          close.addEventListener("click", () => dialog.close());
          dialog.appendChild(close);
          document.body.appendChild(dialog);
          dialog.addEventListener("close", () => dialog.remove(), { once: true });
          if (typeof dialog.showModal === "function") dialog.showModal();
          else { alert(item.description || "Observation details loaded."); dialog.remove(); }
        } catch (error) {
          message(error.message || "Unable to load observation evidence.", true);
        }
      });
      actions.appendChild(detailButton);

      const reviewButton = make("button", "Update Review", "command-button");
      reviewButton.type = "button";
      reviewButton.addEventListener("click", async () => {
        if (!reference) return message("This observation has no reference number.", true);
        const statuses = ["submitted", "under_review", "verified", "rejected"];
        const next = window.prompt("Choose status: " + statuses.join(", "), observation.status || "submitted");
        if (next === null) return;
        const status = next.trim().toLowerCase();
        if (!statuses.includes(status)) return message("Invalid observation status.", true);
        const notes = window.prompt("Enter review notes (required for rejection):", "");
        if (notes === null) return;
        if (status === "rejected" && !notes.trim()) return message("Add a reason before rejecting this observation.", true);
        try {
          await patch(`${API.observations}/${encodeURIComponent(reference)}/status`, { status, message: notes.trim() });
          message("Observation review saved.");
          await loadObservations(state.observationOffset);
        } catch (error) {
          message(error.message || "Could not update observation review.", true);
        }
      });
      actions.appendChild(reviewButton);
    });

    pagination("observationPagination", offset, 1000, rows.length, loadObservations, data.pagination?.total ?? data.total);
  }

  async function loadTrends() {
    const days = Number($("trendDays").value || 30);
    const data = await get(`${API.trends}?days=${days}`);
    const rows = extractRows(data, ["trends"]);

    const totalIncidents = rows.reduce((n, x) => n + Number(x.incidents || 0), 0);
    const totalObservations = rows.reduce((n, x) => n + Number(x.observations || 0), 0);

    $("trendSummary").textContent =
      `${number(totalIncidents)} incidents and ${number(totalObservations)} observations in the selected period.`;

    const container = $("trendsContent");
    container.replaceChildren();

    if (!rows.length) {
      container.appendChild(make("p", "No reporting activity found for this period."));
      return;
    }

    const chart = document.createElement("div");
    chart.className = "command-trend";

    const max = Math.max(1, ...rows.map(x => Number(x.total || 0)));

    rows.forEach(item => {
      const entry = document.createElement("div");
      entry.className = "command-trend-item";

      const total = Number(item.total || 0);
      entry.appendChild(make("strong", number(total)));

      const bar = document.createElement("div");
      bar.className = "command-trend-bar";
      bar.style.height = `${Math.max(3, (total / max) * 125)}px`;
      bar.title = `${item.incidents} incidents; ${item.observations} observations`;
      entry.appendChild(bar);

      entry.appendChild(make("span", String(item.report_date).slice(0, 10)));
      chart.appendChild(entry);
    });

    container.appendChild(chart);
  }

  async function loadReports(offset = state.reportOffset) {
    state.reportOffset = offset;
    const limit = Math.min(1000, Math.max(1, Number($("reportLimit").value || 1000)));
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset) });

    const data = await get(`${API.reports}?${query}`);
    const rows = extractRows(data, ["reports", "data"]);

    table("reportsContent", [
      { label: "Reference", value: x => x.reference || x.report_reference || x.id },
      { label: "Category", value: x => x.category },
      { label: "Location", value: x => x.location || x.state || x.state_code },
      { label: "Description", value: x => x.description },
      { label: "Status", value: x => x.status },
      { label: "Submitted", value: x => date(x.created_at) }
    ], rows, "There are no election reports to display.", (item, actions) => {
      ["under_review", "verified", "rejected"].forEach(status => {
        const button = make("button", status, "command-button");
        button.type = "button";
        button.addEventListener("click", () => updateReportStatus(item.id, status));
        actions.appendChild(button);
      });
    });

    pagination("reportPagination", offset, limit, rows.length, loadReports);
  }

  async function loadFeedback() {
    const data = await get(API.feedback);
    const rows = extractRows(data, ["feedback", "items"]);

    table("feedbackContent", [
      { label: "Member", value: x => x.member_name || x.user_id },
      { label: "Subject", value: x => x.subject },
      { label: "Message", value: x => x.message || x.description },
      { label: "Status", value: x => x.status },
      { label: "Submitted", value: x => date(x.created_at) }
    ], rows, "There is no feedback to display.", (item, actions) => {
      ["reviewing", "responded", "closed"].forEach(status => {
        const button = make("button", status, "command-button");
        button.type = "button";
        button.addEventListener("click", () => updateFeedbackStatus(item.id, status));
        actions.appendChild(button);
      });
    });
  }

  async function updateReportStatus(id, status) {
    if (!id) return;
    try {
      await patch(`${API.reports}/${encodeURIComponent(id)}/status`, { status });
      message("Election report status updated.");
      await Promise.all([loadReports(), loadDashboard()]);
    } catch (error) {
      message(error.message || "Unable to update report status.", true);
    }
  }

  async function updateFeedbackStatus(id, status) {
    if (!id) return;
    try {
      await patch(`/api/admin/feedback/${encodeURIComponent(id)}`, { status });
      message("Feedback status updated.");
      await loadFeedback();
    } catch (error) {
      message(error.message || "Unable to update feedback status.", true);
    }
  }

  async function safeLoad(label, fn) {
    try {
      await fn();
      return true;
    } catch (error) {
      console.error(`${label}:`, error);
      message(`${label}: ${error.message || "Unable to load data."}`, true);
      return false;
    }
  }

  async function refresh() {
    const button = $("refreshAdmin");
    button.disabled = true;
    message("Refreshing national command centre...");

    const jobs = [
      ["National dashboard", loadDashboard],
      ["National command centre", loadCommandCentre],
      ["Live Situation Room", loadSituationRoom],
      ["Observer deployment", loadDeployment],
      ["Observer attendance", () => loadAttendance(0)],
      ["Incident reports", () => loadIncidents(0)],
      ["Incident officer workload", loadIncidentWorkload],
      ["Polling-unit observations", () => loadObservations(0)],
      ["Reporting trends", loadTrends],
      ["Election reports", () => loadReports(0)],
      ["Member feedback", loadFeedback]
    ];

    const results = await Promise.allSettled(
      jobs.map(async ([label, fn]) => {
        try {
          await fn();
          return label;
        } catch (error) {
          console.error(`${label}:`, error);
          return { label, error };
        }
      })
    );

    const failures = results
      .filter(result => result.status === "rejected" ||
        (result.status === "fulfilled" && typeof result.value === "object"))
      .map(result => result.status === "rejected"
        ? String(result.reason?.message || "Unknown error")
        : `${result.value.label}: ${result.value.error.message || "Unavailable"}`);

    if (failures.length) {
      message(`Dashboard loaded with ${failures.length} module error(s): ${failures.join(" | ")}`, true);
    } else {
      message("National command centre refreshed successfully.");
    }

    button.disabled = false;
  }


  // Export the currently displayed table as a spreadsheet-compatible CSV.
  function exportVisibleTable(containerId, filename) {
    const container = $(containerId);
    const tableNode = container.querySelector("table");

    if (!tableNode) {
      message("There is no displayed table to export.", true);
      return;
    }

    const rows = Array.from(tableNode.querySelectorAll("tr")).map(row =>
      Array.from(row.querySelectorAll("th,td"))
        .map(cell => {
          let value = cell.innerText.replace(/\s+/g, " ").trim();
          return '"' + value.replace(/"/g, '""') + '"';
        })
    );

    const csv = "\uFEFF" + rows.map(row => row.join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = filename + "-" +
      new Date().toISOString().slice(0, 10) + ".csv";

    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);

    message("CSV export prepared: " + filename);
  }

  function installExportButtons() {
    const sections = [
      ["deploymentContent", "deployment-export", "Deployment"],
      ["attendanceContent", "attendance-export", "Attendance"],
      ["incidentsContent", "incidents-export", "Incidents"],
      ["observationsContent", "observations-export", "Observations"],
      ["reportsContent", "reports-export", "Election-Reports"],
      ["feedbackContent", "feedback-export", "Member-Feedback"],
      ["situationRoomAlerts", "situation-alerts-export", "Situation-Room-Alerts"],
      ["situationRoomStates", "situation-states-export", "State-Reporting-Coverage"],
      ["situationRoomGps", "situation-gps-export", "GPS-Field-Records"]
    ];

    sections.forEach(([containerId, buttonId, filename]) => {
      const container = $(containerId);
      if (!container) return;

      const button = make("button", "Export CSV", "command-button secondary");
      button.id = buttonId;
      button.type = "button";
      button.addEventListener("click", () =>
        exportVisibleTable(containerId, filename)
      );

      const parent = container.parentElement;
      if (parent && !$(buttonId)) {
        parent.insertBefore(button, container);
      }
    });
  }


  const evidenceState = { offset: 0, limit: 50 };
  async function loadEvidenceQueue() {
    const box = $("evidenceQueueContent");
    const messageBox = $("evidenceQueueMessage");
    if (!box || !messageBox) return;
    messageBox.textContent = "Loading evidence reports…";
    box.replaceChildren();
    const params = new URLSearchParams({
      source: $("evidenceSource").value,
      status: $("evidenceStatus").value,
      stateCode: $("evidenceStateCode").value.trim(),
      limit: String(evidenceState.limit),
      offset: String(evidenceState.offset)
    });
    try {
      const data = await get("/api/admin/evidence-verification/queue?" + params.toString());
      const rows = data.reports || [];
      if (!rows.length) {
        box.appendChild(make("p", "No reports match these filters.", "command-muted"));
      } else {
        const tableNode = document.createElement("table");
        tableNode.className = "command-table";
        const head = document.createElement("thead");
        const headRow = document.createElement("tr");
        ["Type","Reference","Submitted by","Category / title","Location","Reported time","GPS","Evidence","Duplicate signal","Status","Review"].forEach(label => headRow.appendChild(make("th", label)));
        head.appendChild(headRow); tableNode.appendChild(head);
        const body = document.createElement("tbody");
        rows.forEach(row => {
          const tr = document.createElement("tr");
          const location = [row.state_code,row.lga_code,row.ward_code,row.polling_unit_code].filter(Boolean).join(" / ");
          const values = [
            row.source_type, row.report_reference, row.reporter_user_id,
            (row.report_type || "") + " — " + (row.title || ""),
            location || "Not provided", date(row.report_time),
            row.gps_missing ? "Missing" : Number(row.latitude).toFixed(5) + ", " + Number(row.longitude).toFixed(5),
            number(row.evidence_count), number(row.duplicate_count), row.status
          ];
          values.forEach((value,index) => {
            const cell = document.createElement("td");
            if (index === 6 && !row.gps_missing) {
              const link = document.createElement("a");
              link.href = "https://www.openstreetmap.org/?mlat=" + encodeURIComponent(row.latitude) + "&mlon=" + encodeURIComponent(row.longitude) + "#map=18/" + encodeURIComponent(row.latitude) + "/" + encodeURIComponent(row.longitude);
              link.target = "_blank";
              link.rel = "noopener noreferrer";
              link.textContent = value;
              cell.appendChild(link);
            } else if (index === 7) {
              const items = Array.isArray(row.evidence) ? row.evidence : [];
              if (!items.length) cell.textContent = "No attachments";
              items.forEach(item => {
                const url = typeof item.url === "string" ? item.url.trim() : "";
                if (/^https:\/\//i.test(url)) {
                  const link = document.createElement("a");
                  link.href = url;
                  link.target = "_blank";
                  link.rel = "noopener noreferrer";
                  link.textContent = item.filename || item.description || "Open evidence";
                  cell.appendChild(link);
                  cell.appendChild(document.createElement("br"));
                } else {
                  const line = document.createElement("div");
                  line.textContent = item.filename || item.description || "Evidence item without a public URL";
                  cell.appendChild(line);
                }
              });
            } else if (index === 8 && Number(row.duplicate_count) > 0) {
              cell.appendChild(make("strong", value + " similar report(s)"));
              cell.appendChild(make("div", "Check manually; this is not proof of duplication.", "command-muted"));
            } else {
              cell.textContent = value;
            }
            tr.appendChild(cell);
          });
          const actionCell = document.createElement("td");
          const note = document.createElement("textarea");
          note.maxLength = 2000;
          note.placeholder = "Review note / reason";
          note.setAttribute("aria-label", "Review note for " + row.report_reference);
          const decision = document.createElement("select");
          const allowed = row.source_type === "incident"
            ? [["under_review","Under review"],["verified","Verified"],["rejected","Rejected"],["resolved","Resolved"]]
            : [["under_review","Under review"],["verified","Verified"],["rejected","Rejected"]];
          allowed.forEach(([value,label]) => decision.appendChild(new Option(label,value)));
          decision.value = row.status === "submitted" ? "under_review" : (allowed.some(x=>x[0]===row.status) ? row.status : "under_review");
          const save = make("button","Save review","command-button");
          save.type = "button";
          save.addEventListener("click", async () => {
            if (decision.value === "rejected" && !note.value.trim()) {
              messageBox.textContent = "Enter a reason before rejecting a report.";
              return;
            }
            save.disabled = true;
            try {
              await patch("/api/admin/evidence-verification/" + encodeURIComponent(row.source_type) + "/" + encodeURIComponent(row.report_reference) + "/review", {status:decision.value,reviewNote:note.value.trim()});
              messageBox.textContent = "Review saved for " + row.report_reference + ".";
              await loadEvidenceQueue();
            } catch(error) {
              messageBox.textContent = error.message || "Could not save review.";
              save.disabled = false;
            }
          });
          const history = make("button","View history","command-button secondary");
          history.type = "button";
          history.addEventListener("click", async () => {
            try {
              const result = await get("/api/admin/evidence-verification/" + encodeURIComponent(row.source_type) + "/" + encodeURIComponent(row.report_reference) + "/history");
              const historyText = (result.history || []).map(item => date(item.created_at) + " — " + item.previous_status + " → " + item.new_status + " — " + (item.review_note || "No note") + " (reviewer " + item.reviewer_user_id + ")").join("\n");
              messageBox.textContent = historyText || "No review history recorded.";
            } catch(error) { messageBox.textContent = error.message || "Could not load review history."; }
          });
          actionCell.append(note,decision,save,history);
          tr.appendChild(actionCell);
          body.appendChild(tr);
        });
        tableNode.appendChild(body); box.appendChild(tableNode);
      }
      $("evidencePageLabel").textContent = "Page " + (Math.floor(evidenceState.offset / evidenceState.limit) + 1);
      $("evidencePrevious").disabled = evidenceState.offset <= 0;
      $("evidenceNext").disabled = rows.length < evidenceState.limit;
      messageBox.textContent = "Loaded " + rows.length + " reports. Duplicate and GPS flags are review aids, not proof of misconduct or authenticity.";
    } catch(error) {
      messageBox.textContent = error.message || "Unable to load evidence verification queue.";
    }
  }

  function selectTab(selected) {
    document.querySelectorAll("[data-tab]").forEach(button => {
      button.setAttribute("aria-selected", String(button.dataset.tab === selected));
    });

    [
      "overview", "commandCentre", "situationRoom", "map", "members", "deployment", "observerReviews", "evidenceVerification", "attendance", "incidents",
      "observations", "trends", "reports", "feedback", "rewards"
    ].forEach(name => {
      $(`${name}Panel`).classList.toggle("command-hidden", name !== selected);
    });
    if (selected === "map") {
      const frame = $("adminMapFrame");
      if (frame) {
        frame.contentWindow?.postMessage({ type: "npw-map-resize" }, window.location.origin);
        window.setTimeout(() => frame.contentWindow?.postMessage({ type: "npw-map-resize" }, window.location.origin), 150);
        window.setTimeout(() => frame.contentWindow?.postMessage({ type: "npw-map-resize" }, window.location.origin), 500);
      }
    }
  }

  document.querySelectorAll("[data-tab]").forEach(button => {
    button.addEventListener("click", () => { selectTab(button.dataset.tab); if (button.dataset.tab === "members") loadMembers(1); if (button.dataset.tab === "observerReviews") loadObserverReviews(); if (button.dataset.tab === "evidenceVerification") loadEvidenceQueue(); if (button.dataset.tab === "commandCentre") loadCommandCentre(); if (button.dataset.tab === "situationRoom") loadSituationRoom(); });
  });

  $("refreshAdmin").addEventListener("click", refresh);
  $("refreshMembers")?.addEventListener("click", () => loadMembers(state.memberPage || 1));
  $("searchMembers")?.addEventListener("click", () => loadMembers(1));
  $("membersPrevious")?.addEventListener("click", () => loadMembers((state.memberPage || 1) - 1));
  $("membersNext")?.addEventListener("click", () => loadMembers((state.memberPage || 1) + 1));
  $("memberSearch")?.addEventListener("keydown", event => { if (event.key === "Enter") loadMembers(1); });
  $("memberCategory")?.addEventListener("change", () => loadMembers(1));

  $("refreshEvidenceQueue")?.addEventListener("click", () => { evidenceState.offset = 0; loadEvidenceQueue(); });
  $("evidenceSource")?.addEventListener("change", () => { evidenceState.offset = 0; loadEvidenceQueue(); });
  $("evidenceStatus")?.addEventListener("change", () => { evidenceState.offset = 0; loadEvidenceQueue(); });
  $("evidenceStateCode")?.addEventListener("keydown", event => { if(event.key === "Enter"){ evidenceState.offset = 0; loadEvidenceQueue(); } });
  $("evidencePrevious")?.addEventListener("click", () => { evidenceState.offset = Math.max(0,evidenceState.offset-evidenceState.limit); loadEvidenceQueue(); });
  $("evidenceNext")?.addEventListener("click", () => { evidenceState.offset += evidenceState.limit; loadEvidenceQueue(); });
  $("refreshObserverReviews")?.addEventListener("click", loadObserverReviews);
  $("refreshCommandCentre")?.addEventListener("click", loadCommandCentre);
  $("refreshSituationRoom")?.addEventListener("click", loadSituationRoom);
  $("downloadSituationReport")?.addEventListener("click", downloadSituationReport);
  $("observerReviewFilter")?.addEventListener("change", loadObserverReviews);
  $("filterAttendance").addEventListener("click", () => safeLoad("Attendance", () => loadAttendance(0)));
  $("filterIncidents").addEventListener("click", () => safeLoad("Incidents", () => loadIncidents(0)));
  $("loadTrends").addEventListener("click", () => safeLoad("Reporting trends", loadTrends));
  $("loadReports").addEventListener("click", () => safeLoad("Election reports", () => loadReports(0)));
  $("reportLimit").addEventListener("change", () => safeLoad("Election reports", () => loadReports(0)));

  if (!window.NPW_API) {
    message("The Naija Poll Watch API client is unavailable.", true);
    return;
  }

  installExportButtons();
  initializeObserverManagement();
  refresh();

  // NPW_AUTO_REFRESH_INTERVAL: refresh visible command centre every 60 seconds.
  window.setInterval(() => {
    if (!document.hidden) {
      refresh();
    }
  }, 60000);

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refresh();
    }
  });

  async function loadAdminReferrals() {
    const data = await get('/api/admin/referrals');
    const rows = Array.isArray(data.referrals) ? data.referrals : [];
    table('adminReferralRecords', [
      { label: 'Referrer ID', value: x => x.referrer_id },
      { label: 'New Member ID', value: x => x.referred_user_id },
      { label: 'Referral Code', value: x => x.referral_code },
      { label: 'Status', value: x => x.status },
      { label: 'Date', value: x => date(x.created_at) }
    ], rows, 'No referral registrations found.');
  }

  async function createFounderInvitation() {
    const button = $('createFounderReferral');
    button.disabled = true;
    try {
      const response = await fetch('/api/admin/referral-link', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Could not create invitation link.');
      }
      $('founderReferralCode').value = data.referral_code;
      $('founderReferralLink').value = data.referral_link;
      $('founderReferralMessage').textContent = 'Invitation link created. Share it with the first members.';
      message('Founder invitation link created.');
    } catch (error) {
      $('founderReferralMessage').textContent = error.message;
      message(error.message, true);
    } finally {
      button.disabled = false;
    }
  }

  function initializeReferralControls() {
    $('createFounderReferral')?.addEventListener('click', createFounderInvitation);
    $('refreshReferralRecords')?.addEventListener('click', () =>
      loadAdminReferrals().catch(error => message(error.message, true))
    );
    $('copyFounderReferral')?.addEventListener('click', async () => {
      const link = $('founderReferralLink').value;
      if (!link) return message('Create the invitation link first.', true);
      try {
        await navigator.clipboard.writeText(link);
        message('Invitation link copied.');
      } catch (_) {
        $('founderReferralLink').focus();
        $('founderReferralLink').select();
        message('Select and copy the invitation link.');
      }
    });
    loadAdminReferrals().catch(error => {
      $('adminReferralRecords').textContent = error.message;
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializeReferralControls, { once: true });
  } else {
    initializeReferralControls();
  }

})();
