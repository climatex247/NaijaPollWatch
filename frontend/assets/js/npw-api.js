(function () {
  const API_BASE = window.NPW_API_BASE || '';

  async function request(path, options = {}) {
    const token =
      sessionStorage.getItem('NPW_AUTH_TOKEN') ||
      localStorage.getItem('NPW_AUTH_TOKEN');

    const headers = {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };

    if (token) headers.Authorization = `Bearer ${token}`;

    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers,
      credentials: 'include'
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      throw new Error(data.message || data.error || `Request failed (${response.status})`);
    }

    return data;
  }

  window.NPW_API = {
    get: path => request(path),
    post: (path, body) => request(path, {
      method: 'POST',
      body: JSON.stringify(body)
    }),
    patch: (path, body) => request(path, {
      method: 'PATCH',
      body: JSON.stringify(body || {})
    })
  };
})();
