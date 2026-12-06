(() => {
  'use strict';

  const historyBox = document.getElementById('aiHistory');
  const messagesBox = document.getElementById('aiMessages');
  const form = document.getElementById('aiForm');
  const input = document.getElementById('aiInput');
  const sendButton = document.getElementById('aiSend');
  const newButton = document.getElementById('newAiConversation');
  const suggestions = document.getElementById('aiSuggestions');
  const languageSelect = document.getElementById('aiLanguage');
  const micButton = document.getElementById('aiMic');
  const stopVoiceButton = document.getElementById('aiStopVoice');

  const speechLocales = {
    en: 'en-NG', pcm: 'en-NG', ha: 'ha-NG', yo: 'yo-NG', ig: 'ig-NG',
    ff: 'ff-NG', kr: 'kr-NG', tiv: 'tiv-NG', nu: 'nup-NG', bin: 'bin-NG',
    ib: 'ibb-NG', efi: 'efi-NG', ij: 'ij-NG', ur: 'ur-NG', it: 'it-NG',
    id: 'id-NG', igl: 'igl-NG', gbr: 'gbr-NG', ber: 'ber-NG', juk: 'juk-NG'
  };

  let activeConversationId = null;
  let sending = false;
  let recognition = null;

  function makeNode(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function scrollMessages() { messagesBox.scrollTop = messagesBox.scrollHeight; }

  function speak(text) {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = speechLocales[languageSelect.value] || 'en-NG';
    const voices = window.speechSynthesis.getVoices();
    const prefix = utterance.lang.split('-')[0].toLowerCase();
    const voice = voices.find(item => item.lang.toLowerCase().startsWith(prefix));
    if (voice) utterance.voice = voice;
    window.speechSynthesis.speak(utterance);
  }

  function appendMessage(role, content, allowSpeech = false) {
    const message = makeNode('div', `ai-message ${role}`, content);
    messagesBox.append(message);
    if (role === 'assistant' && allowSpeech) {
      const speakButton = makeNode('button', 'ai-action', '🔊 Speak answer');
      speakButton.type = 'button';
      speakButton.addEventListener('click', () => speak(content));
      message.append(document.createTextNode(' '), speakButton);
    }
    scrollMessages();
    return message;
  }

  function clearMessages() { messagesBox.replaceChildren(); }

  function renderHistory(conversations) {
    historyBox.replaceChildren();
    if (!conversations.length) {
      historyBox.append(makeNode('p', 'ai-muted', 'No conversations yet.'));
      return;
    }
    for (const conversation of conversations) {
      const button = makeNode('button',
        activeConversationId === conversation.id ? 'active' : '',
        conversation.title || 'New conversation');
      button.type = 'button';
      button.addEventListener('click', () => openConversation(conversation.id));
      historyBox.append(button);
    }
  }

  async function loadHistory() {
    const result = await window.NPW_API.get('/api/ai-assistant/conversations');
    renderHistory(result.conversations || []);
  }

  async function openConversation(id) {
    activeConversationId = id;
    clearMessages();
    messagesBox.append(makeNode('p', 'ai-muted', 'Loading conversation...'));
    try {
      const result = await window.NPW_API.get(
        `/api/ai-assistant/conversations/${encodeURIComponent(id)}/messages`);
      clearMessages();
      const messages = result.messages || [];
      if (!messages.length) {
        messagesBox.append(makeNode('div', 'ai-empty', 'Send a message to continue.'));
      } else {
        for (const message of messages) appendMessage(message.role, message.content || '');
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
    messagesBox.append(makeNode('div', 'ai-empty',
      'Ask your first question. I can guide you through Naija Poll Watch step by step.'));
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
      const result = await window.NPW_API.post('/api/ai-assistant/chat', {
        message,
        language: languageSelect.value,
        ...(activeConversationId ? { conversation_id: activeConversationId } : {})
      });
      waiting.remove();
      const answer = result.answer || result.reply || 'The assistant returned an empty response.';
      if (result.conversation_id) activeConversationId = result.conversation_id;
      appendMessage('assistant', answer, true);
      await loadHistory();
    } catch (error) {
      waiting.remove();
      appendMessage('system', error.message || 'The AI assistant could not respond. Please try again.');
    } finally {
      sending = false;
      sendButton.disabled = false;
      sendButton.textContent = 'Send';
      input.focus();
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message) return;
    input.value = '';
    await sendMessage(message);
  });

  newButton.addEventListener('click', startNewConversation);
  suggestions.addEventListener('click', event => {
    const button = event.target.closest('button[data-prompt]');
    if (!button) return;
    input.value = button.dataset.prompt;
    input.focus();
  });

  micButton.addEventListener('click', () => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      appendMessage('system', 'Voice input is not supported in this browser. Please type your question.');
      return;
    }
    if (recognition) {
      recognition.stop();
      recognition = null;
      micButton.textContent = '🎙 Speak';
      return;
    }
    recognition = new SpeechRecognition();
    recognition.lang = speechLocales[languageSelect.value] || 'en-NG';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    recognition.onstart = () => { micButton.textContent = 'Listening… tap to stop'; };
    recognition.onresult = event => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      input.value = [input.value.trim(), transcript].filter(Boolean).join(' ');
      input.focus();
    };
    recognition.onerror = () => appendMessage('system',
      'Voice recognition was unavailable. Check microphone permission or type your question.');
    recognition.onend = () => {
      recognition = null;
      micButton.textContent = '🎙 Speak';
    };
    try { recognition.start(); }
    catch (_) { appendMessage('system', 'Could not start the microphone. Please try again.'); }
  });

  stopVoiceButton.addEventListener('click', () => {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  });

  input.addEventListener('keydown', event => {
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

  loadHistory().catch(error => {
    historyBox.replaceChildren(makeNode('p', 'ai-muted',
      error.message || 'Conversation history is unavailable.'));
  });
})();