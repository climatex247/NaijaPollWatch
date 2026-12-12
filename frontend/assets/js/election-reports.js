(() => {
  'use strict';

  const form = document.getElementById('electionReportForm');
  const submitButton = document.getElementById('submitReport');
  const gpsButton = document.getElementById('captureGps');
  const notice = document.getElementById('reportNotice');
  const history = document.getElementById('reportHistory');
  const gpsStatus = document.getElementById('gpsStatus');

  const statusNames = {
    submitted: 'Submitted',
    under_review: 'Under review',
    verified: 'Verified',
    resolved: 'Resolved',
    rejected: 'Rejected'
  };

  const incidentTypes = {
    'Vote buying': 'vote_buying',
    'Intimidation': 'voter_intimidation',
    'Violence': 'violence',
    'Ballot irregularity': 'electoral_malpractice',
    'Accreditation issue': 'electoral_malpractice',
    'Polling delay': 'polling_unit_disruption',
    'Result irregularity': 'result_manipulation',
    'Disinformation': 'other',
    'Other': 'other'
  };


  const locationVersions = new WeakMap();

  function invalidateLocationLoad(select) {
    locationVersions.set(select, (locationVersions.get(select) || 0) + 1);
  }

  async function loadOptions(url, select, label, key) {
    invalidateLocationLoad(select);
    const version = locationVersions.get(select);
    select.disabled = true;
    select.replaceChildren(new Option('Loading…', ''));
    try {
      const data = await window.NPW_API.get(url);
      if (locationVersions.get(select) !== version) return;
      const items = data[key] || [];
      select.replaceChildren(new Option(label, ''));
      for (const item of items) select.add(new Option(item.name, item.code));
      select.disabled = items.length === 0;
      if (!items.length) select.replaceChildren(new Option('No options available', ''));
    } catch (error) {
      if (locationVersions.get(select) !== version) return;
      select.replaceChildren(new Option('Unable to load — refresh and retry', ''));
      select.disabled = true;
      throw error;
    }
  }

  async function loadStates() {
    try {
      await loadOptions('/api/geo/states', document.getElementById('reportState'), 'Select state', 'states');
    } catch (error) {
      document.getElementById('reportState').replaceChildren(new Option('Could not load states — refresh page', ''));
      notify(error.message || 'Could not load INEC states.', 'error');
    }
  }

  const stateSelect = document.getElementById('reportState');
  const lgaSelect = document.getElementById('reportLga');
  const wardSelect = document.getElementById('reportWard');
  const pollingSelect = document.getElementById('pollingUnit');

  stateSelect.addEventListener('change', async () => {
    invalidateLocationLoad(lgaSelect);
    invalidateLocationLoad(wardSelect);
    invalidateLocationLoad(pollingSelect);
    lgaSelect.replaceChildren(new Option('Select LGA', ''));
    wardSelect.replaceChildren(new Option('Select LGA first', ''));
    pollingSelect.replaceChildren(new Option('Select ward first', ''));
    lgaSelect.disabled = wardSelect.disabled = pollingSelect.disabled = true;
    if (!stateSelect.value) return;
    try {
      await loadOptions('/api/geo/lgas?stateCode=' + encodeURIComponent(stateSelect.value), lgaSelect, 'Select LGA', 'lgas');
    } catch (error) { notify(error.message || 'Could not load LGAs.', 'error'); }
  });

  lgaSelect.addEventListener('change', async () => {
    invalidateLocationLoad(wardSelect);
    invalidateLocationLoad(pollingSelect);
    wardSelect.replaceChildren(new Option('Select ward', ''));
    pollingSelect.replaceChildren(new Option('Select ward first', ''));
    wardSelect.disabled = pollingSelect.disabled = true;
    if (!stateSelect.value || !lgaSelect.value) return;
    try {
      const query = '?stateCode=' + encodeURIComponent(stateSelect.value) + '&lgaCode=' + encodeURIComponent(lgaSelect.value);
      await loadOptions('/api/geo/wards' + query, wardSelect, 'Select ward', 'wards');
    } catch (error) { notify(error.message || 'Could not load wards.', 'error'); }
  });

  wardSelect.addEventListener('change', async () => {
    invalidateLocationLoad(pollingSelect);
    pollingSelect.replaceChildren(new Option('Select polling unit', ''));
    pollingSelect.disabled = true;
    if (!stateSelect.value || !lgaSelect.value || !wardSelect.value) return;
    try {
      const query = '?stateCode=' + encodeURIComponent(stateSelect.value) + '&lgaCode=' + encodeURIComponent(lgaSelect.value) + '&wardCode=' + encodeURIComponent(wardSelect.value);
      await loadOptions('/api/geo/polling-units' + query, pollingSelect, 'Select polling unit', 'pollingUnits');
    } catch (error) { notify(error.message || 'Could not load polling units.', 'error'); }
  });

  function node(tag, className, text) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (text !== undefined) item.textContent = text;
    return item;
  }

  function notify(message, type = 'success') {
    notice.textContent = message;
    notice.className = `report-notice ${type}`;
  }

  function dateText(value) {
    if (!value) return 'Date unavailable';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Date unavailable' : date.toLocaleString();
  }

  function captureGps() {
    gpsButton.disabled = true;
    gpsStatus.textContent = 'Requesting your device location...';

    const gps = window.NPW_GPS;

    if (!gps || typeof gps.getCurrentPosition !== 'function') {
      gpsStatus.textContent = 'GPS service is unavailable. You can enter the report without GPS.';
      gpsButton.disabled = false;
      return;
    }

    gps.getCurrentPosition()
      .then((position) => {
        const latitude = position.latitude;
        const longitude = position.longitude;

        document.getElementById('reportLatitude').value = latitude;
        document.getElementById('reportLongitude').value = longitude;

        gpsStatus.textContent =
          `Location captured: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
      })
      .catch((error) => {
        gpsStatus.textContent =
          error.message || 'Location could not be captured. You can continue without GPS.';
      })
      .finally(() => {
        gpsButton.disabled = false;
      });
  }

  function renderReports(reports) {
    history.replaceChildren();

    if (!Array.isArray(reports) || reports.length === 0) {
      history.append(node('p', 'report-muted', 'You have not submitted any election reports yet.'));
      return;
    }

    for (const report of reports) {
      const card = node('article', 'report-item');
      const title = node(
        'h3',
        '',
        report.title || report.incident_reference || 'Election report'
      );

      const meta = node('div', 'report-meta');
      meta.append(
        node('span', '', String(report.incident_type || 'Incident').replaceAll('_', ' ')),
        node('span', '', dateText(report.created_at)),
        node(
          'span',
          'report-status',
          statusNames[report.status] || report.status || 'Pending review'
        )
      );

      const location = [
        report.polling_unit_code,
        report.ward_code,
        report.lga_code,
        report.state_code
      ].filter(Boolean).join(', ');

      card.append(
        title,
        meta,
        node('p', 'report-description', report.description || '')
      );

      if (location) {
        card.append(node('p', 'report-muted', `Location: ${location}`));
      }

      const officialResponse = report.resolution_notes || report.admin_response;
      if (officialResponse) {
        card.append(
          node('p', 'report-muted', `Official update: ${officialResponse}`)
        );
      }
      if (report.latitude != null && report.longitude != null) {
        const gps = node(
          'p',
          'report-muted',
          `GPS: ${Number(report.latitude).toFixed(6)}, ${Number(report.longitude).toFixed(6)}`
        );
        card.append(gps);
      }

      history.append(card);
    }
  }

  async function loadReports() {
    history.replaceChildren(node('p', 'report-muted', 'Loading your reports...'));

    try {
      const result = await window.NPW_API.get('/api/incidents/my-reports');
      const reports = result.incidents || [];

      renderReports(reports);
    } catch (error) {
      history.replaceChildren(
        node('p', 'report-muted', error.message || 'Could not load your reports.')
      );
    }
  }

  gpsButton.addEventListener('click', captureGps);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    notice.className = 'report-notice';

    const payload = {
      incidentType: incidentTypes[document.getElementById('reportCategory').value] || 'other',
      title: document.getElementById('electionType').value + ' - ' + document.getElementById('reportCategory').value,
      occurredAt: document.getElementById('electionDate').value
        ? new Date(document.getElementById('electionDate').value + 'T12:00:00').toISOString()
        : '',
      stateCode: stateSelect.value,
      lgaCode: lgaSelect.value,
      wardCode: wardSelect.value,
      pollingUnitCode: pollingSelect.value,
      description: document.getElementById('reportDescription').value.trim(),
      evidence: document.getElementById('evidenceUrl').value.trim()
        ? [{ filename: 'Evidence link', mimeType: 'text/uri-list', url: document.getElementById('evidenceUrl').value.trim(), description: 'Submitted evidence link' }]
        : [],
      latitude: document.getElementById('reportLatitude').value || null,
      longitude: document.getElementById('reportLongitude').value || null,
      severity: 'medium'
    };

    if (!payload.description || !payload.stateCode || !payload.lgaCode || !payload.wardCode || !payload.pollingUnitCode || !payload.incidentType || !payload.occurredAt) {
      notify('Complete the required report fields.', 'error');
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = 'Submitting...';

    try {
      await window.NPW_API.post('/api/geo/validate', {
        stateCode: payload.stateCode, lgaCode: payload.lgaCode,
        wardCode: payload.wardCode, pollingUnitCode: payload.pollingUnitCode
      });
      const result = await window.NPW_API.post('/api/incidents', payload);
      const reference = result.incident?.incident_reference;

      form.reset();
      gpsStatus.textContent = 'GPS location has not been captured. You can still submit a report without GPS.';

      notify(
        reference
          ? `Your report was submitted. Reference: ${reference}`
          : 'Your report was submitted successfully.'
      );

      await loadReports();
      await loadStates();
      lgaSelect.disabled = wardSelect.disabled = pollingSelect.disabled = true;
    } catch (error) {
      notify(error.message || 'Your report could not be submitted.', 'error');
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = 'Submit report';
    }
  });

  if (!window.NPW_API) {
    history.textContent = 'The application API client could not be loaded.';
    return;
  }

  loadStates();
  loadReports();
})();
