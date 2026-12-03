(() => {
  'use strict';

  const historyBox = document.getElementById('aiHistory');
  const messagesBox = document.getElementById('aiMessages');
  const form = document.getElementById('aiForm');
  const input = document.getElementById('aiInput');
  const sendButton = document.getElementById('aiSend');
  const newButton = document.getElementById('newAiConversation');
  const suggestions = document.getElementById('aiSuggestions');

  let activeConversationId = null;
  let sending = false;

  function makeNode(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function scrollMessages() {
    messagesBox.scrollTop = messagesBox.scrollHeight;
  }

  function appendMessage(role, content) {
    const message = makeNode('div', `ai-message ${role}`, content);
    messagesBox.append(message);
    scrollMessages();
    return message;
  }

  function clearMessages() {
    messagesBox.replaceChildren();
  }

  function conversationId(item) {
    return item.id || item.conversation_id;
  }

  function renderHistory(conversations) {
    historyBox.replaceChildren();

    if (!conversations.length) {
      historyBox.append(makeNode('p', 'ai-muted', 'No conversations yet.'));
      return;
    }

    for (const conversation of conversations) {
      const id = conversationId(conversation);
      const button = makeNode(
        'button',
        activeConversationId === id ? 'active' : '',
        conversation.title || conversation.last_message || 'New conversation'
      );

      button.type = 'button';
      button.addEventListener('click', () => openConversation(id));
      historyBox.append(button);
    }
  }

  async function loadHistory() {
    const result = await window.NPW_API.get('/api/ai-assistant/conversations');
    const conversations = Array.isArray(result)
      ? result
      : result.conversations || result.items || [];

    renderHistory(conversations);
  }

  async function openConversation(id) {
    activeConversationId = id;
    clearMessages();
    messagesBox.append(makeNode('p', 'ai-muted', 'Loading conversation...'));

    try {
      const result = await window.NPW_API.get(
        `/api/ai-assistant/conversations/${encodeURIComponent(id)}/messages`
      );

      const messages = Array.isArray(result)
        ? result
        : result.messages || result.items || [];

      clearMessages();

      if (!messages.length) {
        messagesBox.append(
          makeNode('div', 'ai-empty', 'Send a message to continue this conversation.')
        );
      } else {
        for (const message of messages) {
          const role = message.role === 'user' ? 'user' : 'assistant';
          appendMessage(role, message.content || message.message || '');
        }
      }

      await loadHistory();
    } catch (error) {
      clearMessages();
      appendMessage('system', error.message || 'Could not open this conversation.');
    }
  }

  function startNewConversation() {
    activeConversationId = null;
    clearMessages();
    messagesBox.append(
      makeNode('div', 'ai-empty', 'Ask your first question to start a new conversation.')
    );
    input.focus();
    loadHistory().catch(() => {});
  }

  async function sendMessage(message) {
    if (sending || !message.trim()) return;

    sending = true;
    sendButton.disabled = true;
    sendButton.textContent = 'Thinking...';
    suggestions.hidden = true;

    appendMessage('user', message);
    const waiting = appendMessage('assistant', 'Preparing a response...');

    try {
      const payload = { message };

      if (activeConversationId) {
        payload.conversation_id = activeConversationId;
      }

      const result = await window.NPW_API.post(
        '/api/ai-assistant/chat',
        payload
      );

      waiting.remove();

      const answer =
        result.reply ||
        result.response ||
        result.message ||
        result.answer ||
        'The assistant returned an empty response.';

      if (result.conversation_id || result.conversation?.id) {
        activeConversationId = result.conversation_id || result.conversation.id;
      }

      appendMessage('assistant', answer);
      await loadHistory();
    } catch (error) {
      waiting.remove();
      appendMessage(
        'system',
        error.message || 'The AI assistant could not respond. Please try again.'
      );
    } finally {
      sending = false;
      sendButton.disabled = false;
      sendButton.textContent = 'Send';
      input.focus();
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();

    const message = input.value.trim();
    if (!message) return;

    input.value = '';
    await sendMessage(message);
  });

  newButton.addEventListener('click', startNewConversation);

  suggestions.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-prompt]');
    if (!button) return;

    input.value = button.dataset.prompt;
    input.focus();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  if (!window.NPW_API) {
    clearMessages();
    appendMessage('system', 'The application API client could not be loaded.');
    return;
  }

  loadHistory().catch((error) => {
    historyBox.replaceChildren(
      makeNode('p', 'ai-muted', error.message || 'Conversation history is unavailable.')
    );
  });
})();
