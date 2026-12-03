(() => {
  'use strict';

  const form = document.getElementById('electionReportForm');
  const submitButton = document.getElementById('submitReport');
  const gpsButton = document.getElementById('captureGps');
  const notice = document.getElementById('reportNotice');
  const history = document.getElementById('reportHistory');
  const gpsStatus = document.getElementById('gpsStatus');

  const statusNames = {
    pending: 'Pending review',
    reviewing: 'Under review',
    verified: 'Verified',
    resolved: 'Resolved',
    rejected: 'Rejected'
  };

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
        report.reference || report.report_reference || 'Election report'
      );

      const meta = node('div', 'report-meta');
      meta.append(
        node('span', '', report.category || 'Incident'),
        node('span', '', dateText(report.created_at)),
        node(
          'span',
          'report-status',
          statusNames[report.status] || report.status || 'Pending review'
        )
      );

      const location = [
        report.polling_unit,
        report.ward,
        report.lga,
        report.state
      ].filter(Boolean).join(', ');

      card.append(
        title,
        meta,
        node('p', 'report-description', report.description || '')
      );

      if (location) {
        card.append(node('p', 'report-muted', `Location: ${location}`));
      }

      if (report.admin_response) {
        card.append(
          node('p', 'report-muted', `Official response: ${report.admin_response}`)
        );
      }

      history.append(card);
    }
  }

  async function loadReports() {
    history.replaceChildren(node('p', 'report-muted', 'Loading your reports...'));

    try {
      const result = await window.NPW_API.get('/api/election-reports/mine');
      const reports = Array.isArray(result)
        ? result
        : result.reports || result.items || [];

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
      election_type: document.getElementById('electionType').value,
      election_date: document.getElementById('electionDate').value,
      category: document.getElementById('reportCategory').value,
      state: document.getElementById('reportState').value.trim(),
      lga: document.getElementById('reportLga').value.trim(),
      ward: document.getElementById('reportWard').value.trim(),
      polling_unit: document.getElementById('pollingUnit').value.trim(),
      description: document.getElementById('reportDescription').value.trim(),
      evidence_url: document.getElementById('evidenceUrl').value.trim() || null,
      latitude: document.getElementById('reportLatitude').value || null,
      longitude: document.getElementById('reportLongitude').value || null
    };

    if (!payload.description || !payload.state || !payload.category) {
      notify('Complete the required report fields.', 'error');
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = 'Submitting...';

    try {
      const result = await window.NPW_API.post('/api/election-reports', payload);
      const reference = result.reference || result.report?.reference;

      form.reset();
      gpsStatus.textContent = 'GPS location has not been captured. You can still submit a report without GPS.';

      notify(
        reference
          ? `Your report was submitted. Reference: ${reference}`
          : 'Your report was submitted successfully.'
      );

      await loadReports();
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

  loadReports();
})();
