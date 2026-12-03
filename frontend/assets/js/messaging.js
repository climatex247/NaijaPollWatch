(() => {
  const $ = id => document.getElementById(id);

  let activeConversation = null;
  let conversations = [];

  function element(tag, text, className) {
    const node = document.createElement(tag);
    node.textContent = text || '';
    if (className) node.className = className;
    return node;
  }

  async function loadConversations() {
    try {
      const data = await NPW_API.get('/api/messages/conversations');
      conversations = data.conversations || [];

      const list = $('conversationList');
      list.replaceChildren();

      if (!conversations.length) {
        list.textContent = 'No conversations yet.';
        return;
      }

      conversations.forEach(conversation => {
        const item = element(
          'div',
          conversation.last_message || 'Conversation started',
          'conversation'
        );

        if (conversation.id === activeConversation) {
          item.classList.add('active');
        }

        item.addEventListener('click', () => {
          openConversation(conversation.id);
        });

        list.appendChild(item);
      });
    } catch (error) {
      $('conversationList').textContent = error.message;
    }
  }

  async function openConversation(id) {
    activeConversation = id;
    $('chatTitle').textContent = 'Conversation';
    $('chatMessages').replaceChildren();

    await loadConversations();

    try {
      const data = await NPW_API.get(
        `/api/messages/conversations/${encodeURIComponent(id)}/messages`
      );

      const box = $('chatMessages');
      box.replaceChildren();

      (data.messages || []).forEach(message => {
        const mine = message.sender_id === window.NPW_CURRENT_USER_ID;
        const bubble = element(
          'div',
          message.body,
          mine ? 'bubble mine' : 'bubble'
        );
        box.appendChild(bubble);
      });

      box.scrollTop = box.scrollHeight;
    } catch (error) {
      $('messageStatus').textContent = error.message;
    }
  }

  $('newConversation').addEventListener('submit', async event => {
    event.preventDefault();

    const participantId = $('participantId').value.trim();
    if (!participantId) return;

    try {
      const data = await NPW_API.post(
        '/api/messages/conversations',
        { participantId }
      );

      $('participantId').value = '';
      await loadConversations();
      await openConversation(data.conversationId);
    } catch (error) {
      $('messageStatus').textContent = error.message;
    }
  });

  $('messageForm').addEventListener('submit', async event => {
    event.preventDefault();

    if (!activeConversation) {
      $('messageStatus').textContent = 'Select a conversation first.';
      return;
    }

    const input = $('messageInput');
    const body = input.value.trim();
    if (!body) return;

    try {
      await NPW_API.post(
        `/api/messages/conversations/${encodeURIComponent(activeConversation)}/messages`,
        { body }
      );

      input.value = '';
      $('messageStatus').textContent = '';
      await openConversation(activeConversation);
    } catch (error) {
      $('messageStatus').textContent = error.message;
    }
  });

  loadConversations();
})();
