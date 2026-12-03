


(() => {
'use strict';

const $ = id => document.getElementById(id);
let selectedReference = null;

async function token() {
    if (window.NPW_AUTH && typeof window.NPW_AUTH.getJWTToken === 'function') {
        const value = await window.NPW_AUTH.getJWTToken();
        if (value) return value;
    }

    for (const key of ['npw_token','accessToken','authToken','token']) {
        const value = sessionStorage.getItem(key) || localStorage.getItem(key);
        if (value) return value;
    }

    return null;
}

async function api(url, options = {}) {
    const jwt = await token();

    if (!jwt) throw new Error('Administrator sign-in is required.');

    const response = await fetch(url, {
        ...options,
        headers: {
            'Content-Type':'application/json',
            'Authorization':'Bearer ' + jwt,
            ...(options.headers || {})
        }
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok || data.success === false) {
        throw new Error(data.message || 'Request failed.');
    }

    return data;
}

function message(text, type = 'error') {
    $('message').textContent = text;
    $('message').className = type;
}

function escapeText(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&':'&amp;',
        '<':'&lt;',
        '>':'&gt;',
        '"':'&quot;',
        "'":'&#39;'
    })[char]);
}

function dateText(value) {
    if (!value) return 'Not supplied';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Not supplied' : date.toLocaleString();
}


let incidentMap = null;
let incidentMarkerLayer = null;

function initIncidentMap() {
    if (incidentMap) return true;

    if (!window.L) {
        $('mapSummary').textContent = 'Map library unavailable. Check your internet connection.';
        return false;
    }

    incidentMap = L.map('incidentMap').setView([9.08, 8.67], 6);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap contributors',
        maxZoom: 19
    }).addTo(incidentMap);

    incidentMarkerLayer = L.layerGroup().addTo(incidentMap);
    return true;
}

function renderIncidentMap(incidents) {
    if (!initIncidentMap()) return;

    incidentMarkerLayer.clearLayers();

    const located = incidents.filter(item => {
        if (item.latitude === null || item.latitude === undefined ||
            item.longitude === null || item.longitude === undefined ||
            item.latitude === '' || item.longitude === '') return false;

        const lat = Number(item.latitude);
        const lng = Number(item.longitude);

        return Number.isFinite(lat) && Number.isFinite(lng) &&
            lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
    });

    located.forEach(item => {
        const lat = Number(item.latitude);
        const lng = Number(item.longitude);

        const popup = document.createElement('div');
        const heading = document.createElement('strong');
        heading.textContent = item.title || item.reference || 'Incident report';
        popup.appendChild(heading);

        ['type', 'status', 'severity', 'state'].forEach(field => {
            if (item[field]) {
                const line = document.createElement('p');
                line.textContent = field.charAt(0).toUpperCase() +
                    field.slice(1) + ': ' + item[field];
                popup.appendChild(line);
            }
        });

        L.marker([lat, lng]).bindPopup(popup).addTo(incidentMarkerLayer);
    });

    $('mapSummary').textContent =
        located.length + ' incident location(s) plotted; ' +
        (incidents.length - located.length) +
        ' report(s) have no valid GPS coordinates.';

    if (located.length === 1) {
        incidentMap.setView(
            [Number(located[0].latitude), Number(located[0].longitude)], 14
        );
    } else if (located.length > 1) {
        const bounds = L.latLngBounds(
            located.map(item => [
                Number(item.latitude), Number(item.longitude)
            ])
        );
        incidentMap.fitBounds(bounds, { padding: [30, 30] });
    } else {
        incidentMap.setView([9.08, 8.67], 6);
    }

    setTimeout(() => incidentMap.invalidateSize(), 100);
}

async function loadIncidents() {
    const list = $('incidentList');
    list.textContent = 'Loading incident reports...';

    try {
        const params = new URLSearchParams();

        if ($('filterStatus').value) params.set('status', $('filterStatus').value);
        if ($('filterType').value) params.set('type', $('filterType').value);
        if ($('filterState').value.trim()) params.set('stateCode', $('filterState').value.trim());

        params.set('limit', '1000');

        const data = await api('/api/incidents?' + params.toString());
        const incidents = data.incidents || [];
        renderIncidentMap(incidents);

        list.innerHTML = '';
        $('summary').textContent = incidents.length + ' incident report(s) returned.';

        if (!incidents.length) {
            list.textContent = 'No incident reports match these filters.';
            return;
        }

        incidents.forEach(item => {
            const card = document.createElement('div');
            card.className = 'report';

            const title = document.createElement('h3');
            title.textContent = item.title;

            const description = document.createElement('p');
            description.textContent = item.description;

            const metadata = document.createElement('p');
            metadata.innerHTML =
                '<strong>Reference:</strong> ' + escapeText(item.incident_reference) +
                '<br><strong>Type:</strong> ' + escapeText(item.incident_type.replaceAll('_',' ')) +
                '<br><strong>Status:</strong> <span class="badge">' +
                escapeText(item.status.replaceAll('_',' ')) + '</span>' +
                '<br><strong>Severity:</strong> <span class="badge ' +
                escapeText(item.severity) + '">' + escapeText(item.severity) +
                '</span><br><strong>Occurred:</strong> ' +
                escapeText(dateText(item.occurred_at)) +
                '<br><strong>Submitted:</strong> ' +
                escapeText(dateText(item.created_at));

            const button = document.createElement('button');
            button.textContent = 'Investigate Report';
            button.addEventListener('click', () => openIncident(item.incident_reference));

            card.append(title, metadata, description, button);
            list.appendChild(card);
        });

    } catch (error) {
        list.textContent = '';
        message(error.message);
    }
}

async function openIncident(reference) {
    selectedReference = reference;
    $('detailPanel').classList.remove('hidden');
    $('incidentDetail').textContent = 'Loading incident details...';
    $('history').innerHTML = '';

    try {
        const data = await api('/api/incidents/' + encodeURIComponent(reference));
        const item = data.incident;

        $('incidentDetail').innerHTML = `
            <div class="detail-grid">
                <div class="detail"><small>Reference number</small><strong>${escapeText(item.incident_reference)}</strong></div>
                <div class="detail"><small>Current status</small><strong>${escapeText(item.status)}</strong></div>
                <div class="detail"><small>Incident type</small><strong>${escapeText(item.incident_type)}</strong></div>
                <div class="detail"><small>Severity</small><strong>${escapeText(item.severity)}</strong></div>
                <div class="detail"><small>State</small><strong>${escapeText(item.state_code || 'Not supplied')}</strong></div>
                <div class="detail"><small>LGA</small><strong>${escapeText(item.lga_code || 'Not supplied')}</strong></div>
                <div class="detail"><small>Ward</small><strong>${escapeText(item.ward_code || 'Not supplied')}</strong></div>
                <div class="detail"><small>Polling Unit</small><strong>${escapeText(item.polling_unit_code || 'Not supplied')}</strong></div>
                <div class="detail"><small>GPS latitude</small><strong>${escapeText(item.latitude ?? 'Not supplied')}</strong></div>
                <div class="detail"><small>GPS longitude</small><strong>${escapeText(item.longitude ?? 'Not supplied')}</strong></div>
            </div>
            <h3 style="margin-top:20px">${escapeText(item.title)}</h3>
            <p>${escapeText(item.description)}</p>
            <p class="muted">Incident date: ${escapeText(dateText(item.occurred_at))}</p>
            <p class="muted">Reporter account: ${escapeText(item.reporter_user_id)}</p>
            <p class="muted">Submitted: ${escapeText(dateText(item.created_at))}</p>
        `;

        $('newStatus').value = item.status === 'submitted' ? 'under_review' : item.status;

        if (Array.isArray(data.updates) && data.updates.length) {
            $('history').innerHTML = '<h3>Status History</h3>' +
                data.updates.map(update => `
                    <div class="history-item">
                        <strong>${escapeText(update.previous_status || 'Initial')} → ${escapeText(update.new_status)}</strong>
                        <p>${escapeText(update.update_message || 'No notes supplied.')}</p>
                        <small>${escapeText(dateText(update.created_at))}</small>
                    </div>
                `).join('');
        } else {
            $('history').innerHTML = '<p class="muted">No investigation updates recorded yet.</p>';
        }

        $('detailPanel').scrollIntoView({behavior:'smooth'});

    } catch (error) {
        $('incidentDetail').textContent = error.message;
    }
}

$('saveStatus').addEventListener('click', async () => {
    if (!selectedReference) return;

    const button = $('saveStatus');
    button.disabled = true;
    button.textContent = 'Saving...';

    try {
        const result = await api(
            '/api/incidents/' + encodeURIComponent(selectedReference) + '/status',
            {
                method:'PATCH',
                body:JSON.stringify({
                    status:$('newStatus').value,
                    message:$('investigationMessage').value.trim()
                })
            }
        );

        message(result.message, 'success');
        $('investigationMessage').value = '';

        await openIncident(selectedReference);
        await loadIncidents();

    } catch (error) {
        message(error.message);
    } finally {
        button.disabled = false;
        button.textContent = 'Save Status Update';
    }
});

$('loadButton').addEventListener('click', loadIncidents);
$('refreshButton').addEventListener('click', loadIncidents);

$('closeDetail').addEventListener('click', () => {
    $('detailPanel').classList.add('hidden');
    selectedReference = null;
});

})();
