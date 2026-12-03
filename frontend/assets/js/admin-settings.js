(() => {
  const $ = id => document.getElementById(id);
  const form = $('settingsForm');
  const saveButton = $('saveSettings');

  async function request(path, options = {}) {
    if (!window.NPW_API?.request) {
      throw new Error('The Naija Poll Watch API client is unavailable.');
    }
    return window.NPW_API.request(path, options);
  }

  function showMessage(message, isError = false) {
    $('message').textContent = message;
    $('message').style.color = isError ? '#b42318' : '#14733c';
  }

  function applySettings(settings = {}) {
    $('platformName').value = settings.platformName ?? 'Naija Poll Watch';
    $('announcement').value = settings.announcement ?? '';
    $('maintenanceMode').checked = settings.maintenanceMode === true;
    $('registrationEnabled').checked =
      settings.registrationEnabled !== false;
    $('aiEnabled').checked = settings.aiEnabled !== false;
    $('communityEnabled').checked =
      settings.communityEnabled !== false;
  }

  async function loadSettings() {
    saveButton.disabled = true;
    showMessage('Loading platform settings…');

    try {
      const result = await request('/api/admin/settings');
      applySettings(result.settings || result);
      showMessage('Settings loaded.');
    } catch (error) {
      showMessage(error.message || 'Unable to load settings.', true);
    } finally {
      saveButton.disabled = false;
    }
  }

  function collectSettings() {
    return {
      platformName: $('platformName').value.trim(),
      announcement: $('announcement').value.trim(),
      maintenanceMode: $('maintenanceMode').checked,
      registrationEnabled: $('registrationEnabled').checked,
      aiEnabled: $('aiEnabled').checked,
      communityEnabled: $('communityEnabled').checked
    };
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();

    const settings = collectSettings();

    if (!settings.platformName) {
      showMessage('Platform name is required.', true);
      return;
    }

    if (!confirm('Save these platform-wide settings?')) return;

    saveButton.disabled = true;
    showMessage('Saving settings…');

    try {
      await request('/api/admin/settings', {
        method: 'PUT',
        body: settings
      });

      showMessage('Platform settings saved successfully.');
    } catch (error) {
      showMessage(error.message || 'Could not save settings.', true);
    } finally {
      saveButton.disabled = false;
    }
  });

  loadSettings();
})();
