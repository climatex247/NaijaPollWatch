(() => {
  'use strict';

  const form = document.getElementById('feedbackForm');
  const submitButton = document.getElementById('feedbackSubmit');
  const notice = document.getElementById('feedbackNotice');
  const historyContainer = document.getElementById('feedbackHistory');

  const statusLabels = {
    pending: 'Pending review',
    reviewing: 'Under review',
    resolved: 'Resolved',
    rejected: 'Closed'
  };

  function showNotice(message, type) {
    notice.textContent = message;
    notice.className = `feedback-notice ${type}`;
  }

  function clearNotice() {
    notice.textContent = '';
    notice.className = 'feedback-notice';
  }

  function formatDate(value) {
    if (!value) return 'Date unavailable';

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Date unavailable';

    return date.toLocaleString();
  }

  function makeElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function renderFeedback(items) {
    historyContainer.replaceChildren();

    if (!Array.isArray(items) || items.length === 0) {
      historyContainer.append(
        makeElement('p', 'muted', 'You have not submitted any feedback yet.')
      );
      return;
    }

    for (const item of items) {
      const card = makeElement('article', 'feedback-item');
      const heading = makeElement('h3', '', item.subject || 'Feedback');
      const meta = makeElement('div', 'feedback-meta');

      const category = makeElement('span', '', item.category || 'Other');
      const date = makeElement('span', '', formatDate(item.created_at));
      const status = makeElement(
        'span',
        'feedback-status',
        statusLabels[item.status] || item.status || 'Pending review'
      );

      meta.append(category, date, status);

      const message = makeElement(
        'p',
        'feedback-message',
        item.message || ''
      );

      card.append(heading, meta, message);

      if (item.admin_response) {
        const response = makeElement('div', 'feedback-response');
        response.append(
          makeElement('strong', '', 'Response from Naija Poll Watch'),
          makeElement('p', 'feedback-message', item.admin_response)
        );
        card.append(response);
      }

      historyContainer.append(card);
    }
  }

  async function loadFeedback() {
    historyContainer.replaceChildren(
      makeElement('p', 'muted', 'Loading your feedback...')
    );

    try {
      const result = await window.NPW_API.get('/api/feedback/mine');
      const items = Array.isArray(result)
        ? result
        : result.feedback || result.items || [];

      renderFeedback(items);
    } catch (error) {
      historyContainer.replaceChildren(
        makeElement('p', 'muted', error.message || 'Could not load feedback history.')
      );
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearNotice();

    const payload = {
      category: document.getElementById('feedbackCategory').value,
      subject: document.getElementById('feedbackSubject').value.trim(),
      message: document.getElementById('feedbackMessage').value.trim()
    };

    if (!payload.category || !payload.subject || !payload.message) {
      showNotice('Please complete all fields before submitting.', 'error');
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = 'Submitting...';

    try {
      await window.NPW_API.post('/api/feedback', payload);

      form.reset();
      showNotice('Your feedback has been submitted successfully.', 'success');
      await loadFeedback();
    } catch (error) {
      showNotice(error.message || 'Your feedback could not be submitted. Please try again.', 'error');
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = 'Submit feedback';
    }
  });

  if (!window.NPW_API) {
    showNotice('The application API client could not be loaded.', 'error');
    historyContainer.textContent = 'Feedback history is unavailable.';
    return;
  }

  loadFeedback();
})();
