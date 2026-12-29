(function () {
  const API_BASE = window.NPW_API_BASE || '';

  async function getToken(forceRefresh = false) {
    let token = forceRefresh ? '' :
      (sessionStorage.getItem('NPW_AUTH_TOKEN') ||
       localStorage.getItem('NPW_AUTH_TOKEN'));

    // Ask Neon Auth for its current token on each request. Cached JWTs can expire
    // while a member keeps the dashboard open for a long field shift.
    if (typeof window.NPW_GET_JWT === 'function') {
      try {
        const fresh = await window.NPW_GET_JWT();
        if (fresh && fresh.split('.').length === 3) {
          token = fresh;
          sessionStorage.setItem('NPW_AUTH_TOKEN', fresh);
          localStorage.setItem('NPW_AUTH_TOKEN', fresh);
        }
      } catch (error) {
        console.warn('Could not refresh Naija Poll Watch session token:', error?.message || error);
      }
    }
    return token;
  }

  async function fetchWithRetry(url, options) {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await fetch(url, options);
      } catch (error) {
        lastError = error;
        if (attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 500 * (attempt + 1)));
        }
      }
    }
    throw new Error('Cannot reach the Naija Poll Watch server. Check your connection and try again.');
  }

  async function request(path, options = {}) {
    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    const headers = {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      ...(options.headers || {})
    };

    let token = await getToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    const send = () => fetchWithRetry(`${API_BASE}${path}`, {
      ...options,
      headers: { ...headers },
      credentials: 'include',
      cache: 'no-store'
    });

    let response = await send();

    // Neon Auth may rotate its signed JWT while a page remains open.
    // Refresh once on 401, then retry the original request exactly once.
    if (response.status === 401 && typeof window.NPW_GET_JWT === 'function') {
      token = await getToken(true);
      if (token) {
        headers.Authorization = `Bearer ${token}`;
        response = await send();
      }
    }

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.message || data.error ||
        (response.status === 401
          ? 'Your sign-in session has expired. Please sign in again.'
          : `Request failed (${response.status})`));
    }
    return data;
  }

  window.NPW_API = {
    get: path => request(path),
    post: (path, body) => request(path, {
      method: 'POST',
      body: (typeof FormData !== 'undefined' && body instanceof FormData) ? body : JSON.stringify(body)
    }),
    patch: (path, body) => request(path, {
      method: 'PATCH',
      body: JSON.stringify(body || {})
    }),
    delete: path => request(path, { method: 'DELETE' })
  };
})();