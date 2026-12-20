(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  function display(id, value) {
    $(id).textContent = value == null ? '—' : String(value);
  }

  function getCurrentUser() {
    try {
      return JSON.parse(localStorage.getItem('ClimateXCurrentUser') ||
                        localStorage.getItem('NPW_CURRENT_USER') ||
                        localStorage.getItem('NPW_USER') || 'null');
    } catch {
      return null;
    }
  }

  function renderNotifications(items) {
    const container = $('recentNotifications');
    container.replaceChildren();

    if (!Array.isArray(items) || !items.length) {
      const empty = document.createElement('p');
      empty.className = 'dash-muted';
      empty.textContent = 'You have no recent notifications.';
      container.append(empty);
      return;
    }

    for (const item of items.slice(0, 5)) {
      const row = document.createElement('article');
      row.className = 'dash-notification';

      const title = document.createElement('strong');
      title.textContent = item.title || 'Notification';

      const message = document.createElement('p');
      message.textContent = item.message || item.body || '';

      const date = document.createElement('small');
      date.className = 'dash-muted';
      date.textContent = item.created_at
        ? new Date(item.created_at).toLocaleString()
        : '';

      row.append(title, message, date);
      container.append(row);
    }
  }

  async function loadDashboard() {
    const user = getCurrentUser();

    if (user) {
      display(
        'memberName',
        user.full_name || user.name || user.display_name || 'Member'
      );
      display('memberEmail', user.email || 'Your civic participation dashboard');
    }

    const tasks = [
      window.NPW_API.get('/api/member-records/activity')
        .then((result) => {
          const records = Array.isArray(result)
            ? result
            : result.activities || result.activity || result.records || [];
          display('reportCount', records.filter(
            (item) => String(item.activity_type || item.record_type || item.type || '').startsWith('election_report')
          ).length);
        }),

      window.NPW_API.get('/api/referrals/summary')
        .then((result) => {
          const balance = result.wallet?.balance ?? result.balance ?? 0;
          display('walletBalance', Number(balance).toLocaleString());
        }),

      window.NPW_API.get('/api/notifications/unread-count')
        .then((result) => {
          display('unreadCount', result.count ?? result.unread_count ?? 0);
        }),

      window.NPW_API.get('/api/notifications')
        .then((result) => {
          const items = Array.isArray(result)
            ? result
            : result.notifications || result.items || [];
          renderNotifications(items);
        })
    ];

    const results = await Promise.allSettled(tasks);

    if (results.every((result) => result.status === 'rejected')) {
      $('recentNotifications').textContent =
        'Dashboard information is temporarily unavailable.';
    }
  }

  $('refreshDashboard').addEventListener('click', loadDashboard);

  if (!window.NPW_API) {
    $('recentNotifications').textContent =
      'The application API client could not be loaded.';
    return;
  }

  loadDashboard();
})();
