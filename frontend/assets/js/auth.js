(() => {
  let auth = window.NPW_AUTH;

  // Shared by the registration flow in this closure. The member location
  // selector below has its own closure, so its helper is not visible here.
  async function fetchWithRetry(url, options = {}, failureMessage) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await fetch(new URL(url, location.origin), {
          cache: 'no-store',
          credentials: 'same-origin',
          ...options
        });
      } catch (error) {
        if (attempt === 2) {
          throw new Error(failureMessage);
        }
        await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
  }

  function fetchGeo(url, options = {}) {
    return fetchWithRetry(
      url,
      options,
      'The polling-unit directory is temporarily unreachable. Check your connection and try again.'
    );
  }

  function showMessage(element, message, type = 'error') {
    element.textContent = message;
    element.className = `message show ${type}`;
  }

  function friendlyError(error) {
    return error?.message || error?.error?.message ||
      'The request could not be completed. Please try again.';
  }

  async function runForm(form, button, action) {
    const message = document.getElementById('formMessage');

    // The auth bridge loads its SDK asynchronously. Wait for it here so
    // registration/login cannot race the module import and capture undefined.
    if (!auth && window.NPW_AUTH_READY) {
      auth = await window.NPW_AUTH_READY;
    }

    if (!auth) {
      showMessage(message, 'Authentication service is not available. Refresh the page.');
      return;
    }

    button.disabled = true;

    try {
      await action(message);
    } catch (error) {
      showMessage(message, friendlyError(error));
    } finally {
      button.disabled = false;
    }
  }

  const registerForm = document.getElementById('registerForm');

  if (registerForm) {
    const referralFromUrl = new URLSearchParams(location.search).get('ref');
    const invitationCode = (referralFromUrl || '').trim().toUpperCase().slice(0, 32);
    const photoInput = document.getElementById('profilePhoto');
    const preview = document.getElementById('photoPreview');

    photoInput.addEventListener('change', () => {
      const file = photoInput.files?.[0];

      if (!file) {
        preview.style.display = 'none';
        return;
      }

      if (!file.type.startsWith('image/') || file.size > 2 * 1024 * 1024) {
        photoInput.value = '';
        preview.style.display = 'none';
        showMessage(
          document.getElementById('formMessage'),
          'Choose an image smaller than 2 MB.'
        );
        return;
      }

      preview.src = URL.createObjectURL(file);
      preview.style.display = 'block';
    });

    registerForm.addEventListener('submit', event => {
      event.preventDefault();

      const button = registerForm.querySelector('button[type="submit"]');

      runForm(registerForm, button, async message => {
        const data = new FormData(registerForm);
        const email = String(data.get('email')).trim().toLowerCase();
        const password = String(data.get('password'));
        const confirm = String(data.get('confirmPassword'));

        if (password.length < 12) {
          throw new Error('Your password must contain at least 12 characters.');
        }

        if (password !== confirm) {
          throw new Error('Your passwords do not match.');
        }

        if (!data.get('terms') || !data.get('privacy') || !data.get('accuracy')) {
          throw new Error('Please accept all three confirmations.');
        }

        const pendingProfile = {
          fullName: String(data.get('fullName')).trim(),
          phone: String(data.get('phone')).trim(),
          category: String(data.get('category')),
          stateCode: String(data.get('state')),
          lgaCode: String(data.get('lga')),
          wardCode: String(data.get('ward')),
          pollingUnitCode: String(data.get('pollingUnit')),
          referralCode: invitationCode,
          email
        };

        // A blank referral is allowed through this client check only so that
        // server-side verified administrator allowlisting can be evaluated.
        // Ordinary members are still required to provide a valid code by the API.
        if (pendingProfile.referralCode) {
          const referralResponse = await fetchWithRetry(
            '/api/referrals/validate',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ referralCode: pendingProfile.referralCode })
            },
            'The invitation verification service is temporarily unreachable. Check your connection and try again.'
          );

          let referralResult;
          try {
            referralResult = await referralResponse.json();
          } catch {
            throw new Error('The invitation verification service returned an invalid response.');
          }

          if (!referralResponse.ok || !referralResult.valid) {
            throw new Error(referralResult.message || 'Invalid invitation code.');
          }
        }

        // Require every electoral location before creating an Auth account.
        const locationFields = [
          ['State', pendingProfile.stateCode],
          ['Local Government Area', pendingProfile.lgaCode],
          ['Ward', pendingProfile.wardCode],
          ['Polling Unit', pendingProfile.pollingUnitCode]
        ];

        for (const [label, value] of locationFields) {
          if (!value) {
            throw new Error('Please select your ' + label + '.');
          }
        }

        const locationResponse = await fetchGeo('/api/geo/validate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          body: JSON.stringify({
            stateCode: pendingProfile.stateCode,
            lgaCode: pendingProfile.lgaCode,
            wardCode: pendingProfile.wardCode,
            pollingUnitCode: pendingProfile.pollingUnitCode
          })
        });

        let locationResult;
        try {
          locationResult = await locationResponse.json();
        } catch {
          throw new Error('The location verification service returned an invalid response.');
        }

        if (!locationResponse.ok || !locationResult.success) {
          throw new Error(
            locationResult.message || 'Your electoral location could not be verified.'
          );
        }

        const result = await auth.signUp.email({
          name: pendingProfile.fullName,
          email,
          password,
          callbackURL: `${location.origin}/login?verified=1`
        });

        if (result?.error) throw result.error;

        // Keep the invitation attribution with the pending profile while the
        // member verifies their email and returns to sign in.
        localStorage.setItem('NPW_PENDING_PROFILE', JSON.stringify(pendingProfile));

        showMessage(
          message,
          'Your account registration was submitted. Check your email for the verification link before signing in.',
          'success'
        );

        registerForm.reset();
        preview.style.display = 'none';
      });
    });
  }

  const loginForm = document.getElementById('loginForm');

  if (loginForm) {
    const params = new URLSearchParams(location.search);

    if (params.has('verified')) {
      showMessage(
        document.getElementById('formMessage'),
        'Please sign in with your verified email address.',
        'success'
      );
    }

    loginForm.addEventListener('submit', event => {
      event.preventDefault();

      const button = loginForm.querySelector('button[type="submit"]');

      runForm(loginForm, button, async message => {
        const email = loginForm.email.value.trim().toLowerCase();
        const password = loginForm.password.value;

        const result = await auth.signIn.email({ email, password });

        if (result?.error) throw result.error;

        // Retrieve the signed JWT through Neon Auth's adapter helper.
        // The Better Auth session token by itself may be an opaque session ID.
        const token = await window.NPW_GET_JWT();

        if (!token || token.split('.').length !== 3) {
          throw new Error('Login succeeded, but Neon Auth did not return a valid signed JWT. Please try again shortly.');
        }

        // Keep the signed JWT in memory for this login flow only.
        // API requests obtain fresh tokens from the Neon Auth SDK.

        const pending = localStorage.getItem('NPW_PENDING_PROFILE');

        if (pending) {
          const profile = JSON.parse(pending);

          // Never attach one browser's pending referral to a different account.
          if (String(profile.email || '').trim().toLowerCase() !== email) {
            localStorage.removeItem('NPW_PENDING_PROFILE');
          } else {
            const response = await fetch('/api/members/profile', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify(profile)
          });

          const saved = await response.json();

          if (!response.ok || !saved.success) {
            throw new Error(saved.message || 'Unable to save your membership profile.');
          }

          localStorage.removeItem('NPW_PENDING_PROFILE');

            sessionStorage.setItem(
              'NPW_MEMBERSHIP_ID',
              saved.profile.membership_id
            );
          }
        }

        showMessage(message, 'Login successful. Opening the main menu…', 'success');
        window.location.assign('/menu/');
      });
    });
  }

  const forgotForm = document.getElementById('forgotForm');

  if (forgotForm) {
    forgotForm.addEventListener('submit', event => {
      event.preventDefault();

      const button = forgotForm.querySelector('button[type="submit"]');

      runForm(forgotForm, button, async message => {
        const result = await auth.requestPasswordReset({
          email: forgotForm.email.value.trim().toLowerCase(),
          redirectTo: `${location.origin}/reset-password`
        });

        if (result?.error) throw result.error;

        showMessage(
          message,
          'If an account exists for that email, a password-reset link will be sent.',
          'success'
        );
      });
    });
  }

  const resetForm = document.getElementById('resetForm');

  if (resetForm) {
    resetForm.addEventListener('submit', event => {
      event.preventDefault();

      const button = resetForm.querySelector('button[type="submit"]');

      runForm(resetForm, button, async message => {
        const password = resetForm.password.value;
        const confirm = resetForm.confirmPassword.value;
        const token = new URLSearchParams(location.search).get('token');

        if (!token) throw new Error('The reset link is missing its token.');
        if (password.length < 12) throw new Error('Use at least 12 characters.');
        if (password !== confirm) throw new Error('Your passwords do not match.');

        const result = await auth.resetPassword({
          newPassword: password,
          token
        });

        if (result?.error) throw result.error;

        showMessage(
          message,
          'Your password has been reset. You can now sign in.',
          'success'
        );

        resetForm.reset();
      });
    });
  }
})();

// NAIJA POLL WATCH: LINKED INEC LOCATION SELECTORS
(() => {
  const stateSelect = document.getElementById('state');
  const lgaSelect = document.getElementById('lga');
  const wardSelect = document.getElementById('ward');
  const pollingSelect = document.getElementById('pollingUnit');

  if (!stateSelect || !lgaSelect || !wardSelect || !pollingSelect) return;

  async function fetchGeo(url, options = {}) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await fetch(new URL(url, location.origin), {
          cache: 'no-store',
          credentials: 'same-origin',
          ...options
        });
      } catch (error) {
        if (attempt === 2) {
          throw new Error('The polling-unit directory is temporarily unreachable. Check your connection and try again.');
        }
        await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
  }

  const locationLoadVersions = new WeakMap();

  function invalidateLocationLoad(select) {
    locationLoadVersions.set(select, (locationLoadVersions.get(select) || 0) + 1);
  }

  async function loadOptions(url, select, key, placeholder) {
    invalidateLocationLoad(select);
    const version = locationLoadVersions.get(select);
    select.disabled = true;
    select.innerHTML = `<option value="">Loading...</option>`;

    try {
      const response = await fetchGeo(url);
      const data = await response.json();
      if (locationLoadVersions.get(select) !== version) return;

      if (!response.ok || !data.success) {
        throw new Error(data.message || 'Unable to load locations.');
      }

      select.innerHTML = `<option value="">${placeholder}</option>`;
      (data[key] || []).forEach(item => {
        const option = document.createElement('option');
        option.value = item.code;
        option.textContent = item.name;
        select.appendChild(option);
      });
      select.disabled = !(data[key] || []).length;
    } catch (error) {
      if (locationLoadVersions.get(select) !== version) return;
      select.innerHTML = '<option value="">Unable to load — retry</option>';
      select.disabled = true;
      console.error('INEC location error:', error);
    }
  }

  stateSelect.addEventListener('change', async () => {
    invalidateLocationLoad(lgaSelect);
    invalidateLocationLoad(wardSelect);
    invalidateLocationLoad(pollingSelect);
    lgaSelect.innerHTML = '<option value="">Select state first</option>';
    invalidateLocationLoad(wardSelect);
    invalidateLocationLoad(pollingSelect);
    wardSelect.innerHTML = '<option value="">Select LGA first</option>';
    invalidateLocationLoad(pollingSelect);
    pollingSelect.innerHTML = '<option value="">Select ward first</option>';

    lgaSelect.disabled = true;
    wardSelect.disabled = true;
    pollingSelect.disabled = true;

    if (!stateSelect.value) return;

    await loadOptions(
      `/api/geo/lgas?stateCode=${encodeURIComponent(stateSelect.value)}`,
      lgaSelect, 'lgas', 'Select LGA'
    );
  });

  lgaSelect.addEventListener('change', async () => {
    wardSelect.innerHTML = '<option value="">Select LGA first</option>';
    pollingSelect.innerHTML = '<option value="">Select ward first</option>';

    wardSelect.disabled = true;
    pollingSelect.disabled = true;

    if (!lgaSelect.value) return;

    await loadOptions(
      `/api/geo/wards?stateCode=${encodeURIComponent(stateSelect.value)}&lgaCode=${encodeURIComponent(lgaSelect.value)}`,
      wardSelect, 'wards', 'Select Ward'
    );
  });

  wardSelect.addEventListener('change', async () => {
    pollingSelect.innerHTML = '<option value="">Select ward first</option>';
    pollingSelect.disabled = true;

    if (!wardSelect.value) return;

    await loadOptions(
      `/api/geo/polling-units?stateCode=${encodeURIComponent(stateSelect.value)}&lgaCode=${encodeURIComponent(lgaSelect.value)}&wardCode=${encodeURIComponent(wardSelect.value)}`,
      pollingSelect, 'pollingUnits', 'Select Polling Unit'
    );
  });

  loadOptions('/api/geo/states', stateSelect, 'states', 'Select State / FCT');
})();
