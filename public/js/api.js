async function apiFetch(url, options = {}) {
  const token = sessionStorage.getItem('adminToken');
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  if (options.body && typeof options.body !== 'string') {
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  return res.json();
}

// Persistent banners stay until the person closes them (used for upload failures)
function showBanner(container, message, type = 'error', { persistent = false } = {}) {
  const div = document.createElement('div');
  div.className = `alert alert-${type}`;
  div.textContent = message;
  if (persistent) {
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Dismiss');
    close.style.cssText = 'float:right;border:0;background:none;font-size:18px;line-height:1;cursor:pointer;color:inherit;margin-left:12px';
    close.addEventListener('click', () => div.remove());
    div.prepend(close);
  } else {
    setTimeout(() => div.remove(), 8000);
  }
  container.prepend(div);
}
