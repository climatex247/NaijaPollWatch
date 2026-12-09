(() => {
  'use strict';

  const list = document.getElementById('notificationList');
  const count = document.getElementById('notificationCount');
  const markAllButton = document.getElementById('markAllRead');

  let notifications = [];
  let currentFilter = 'all';

  function makeNode(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function notificationId(item) {
    return item.id || item.notification_id;
  }

  function isRead(item) {
    return Boolean(item.read_at || item.is_read || item.read === true);
  }

  function dateText(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
  }

  function filteredNotifications() {
    if (currentFilter === 'unread') {
      return notifications.filter((item) => !isRead(item));
    }

    if (currentFilter === 'read') {
      return notifications.filter(isRead);
    }

    return notifications;
  }

  function render() {
    list.replaceChildren();

    const unread = notifications.filter((item) => !isRead(item)).length;
    count.textContent = `${notifications.length} notifications · ${unread} unread`;
    markAllButton.disabled = unread === 0;

    const items = filteredNotifications();

    if (!items.length) {
      list.append(
        makeNode('p', 'notify-empty', 'There are no notifications in this section.')
      );
      return;
    }

    for (const item of items) {
      const read = isRead(item);
      const row = makeNode(
        'article',
        `notify-item${read ? '' : ' unread'}`
      );

      const content = makeNode('div', 'notify-content');
      const heading = makeNode('h3', '', item.title || 'Naija Poll Watch update');

      if (!read) {
        heading.prepend(makeNode('span', 'notify-dot'));
      }

      content.append(
        heading,
        makeNode('p', '', item.message || item.body || ''),
        makeNode('span', 'notify-meta', dateText(item.created_at))
      );

      row.append(content);

      if (!read) {
        const button = makeNode('button', '', 'Mark as read');
        button.type = 'button';
        button.addEventListener('click', () => markOneRead(item));
        row.append(button);
      } else {
        row.append(makeNode('span', 'notify-meta', 'Read'));
      }

      list.append(row);
    }
  }

  async function loadNotifications() {
    list.replaceChildren(makeNode('p', 'notify-empty', 'Loading notifications...'));

    try {
      const result = await window.NPW_API.get('/api/notifications');

      notifications = Array.isArray(result)
        ? result
        : result.notifications || result.items || [];

      render();
    } catch (error) {
      list.replaceChildren(
        makeNode('p', 'notify-error', error.message || 'Could not load notifications.')
      );
      count.textContent = 'Notifications unavailable';
    }
  }

  async function markOneRead(item) {
    const id = notificationId(item);
    if (!id) return;

    try {
      await window.NPW_API.patch(
        `/api/notifications/${encodeURIComponent(id)}/read`,
        {}
      );

      item.read = true;
      item.is_read = true;
      render();
    } catch (error) {
      list.prepend(
        makeNode('p', 'notify-error', error.message || 'Could not update notification.')
      );
    }
  }

  async function markAllRead() {
    markAllButton.disabled = true;

    try {
      await window.NPW_API.patch('/api/notifications/read-all', {});
      notifications = notifications.map((item) => ({
        ...item,
        read: true,
        is_read: true
      }));
      render();
    } catch (error) {
      markAllButton.disabled = false;
      list.prepend(
        makeNode('p', 'notify-error', error.message || 'Could not mark notifications as read.')
      );
    }
  }

  document.querySelectorAll('[data-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      currentFilter = button.dataset.filter;

      document.querySelectorAll('[data-filter]').forEach((tab) => {
        tab.classList.toggle('active', tab === button);
      });

      render();
    });
  });

  markAllButton.addEventListener('click', markAllRead);

  if (!window.NPW_API) {
    list.textContent = 'The application API client could not be loaded.';
    return;
  }

  loadNotifications();
})();
