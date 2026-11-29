// Same-origin when the FastAPI server serves the client (the normal setup);
// falls back to :8000 when the client is opened from a separate static server.
export const API = location.port === '8000' || location.port === '' ? '' : 'http://localhost:8000';

async function json(path, opts) {
  const res = await fetch(API + path, opts);
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).detail; } catch { /* not JSON */ }
    throw new Error(detail || `Server error ${res.status}`);
  }
  return res.json();
}

const body = (method, data) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});

export const api = {
  sessions:  ()            => json('/sessions'),
  status:    id            => json(`/status/${id}`),
  project:   id            => json(`/project/${id}`),
  peaks:     id            => json(`/peaks/${id}`),
  rename:    (id, name)    => json(`/sessions/${id}`, body('PATCH', { display_name: name })),
  remove:    id            => json(`/sessions/${id}`, { method: 'DELETE' }),
  saveState: (id, state)   => json(`/project/${id}/state`, body('PUT', { state })),
  render:    payload       => json('/render', body('POST', payload)),
  aiStatus:  ()            => json('/ai/status'),
  aiFillers: id            => json(`/project/${id}/ai-fillers`, { method: 'POST' }),
  videoUrl:    id => `${API}/video/${id}`,
  thumbsUrl:   id => `${API}/thumbs/${id}`,
  downloadUrl: id => `${API}/download/${id}`,

  /** Upload with real progress. Resolves to { job_id }. */
  upload(file, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API}/upload`);
      xhr.upload.onprogress = e => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data.detail || `Upload failed (${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error('Cannot reach the server. Is it running on port 8000?'));
      const form = new FormData();
      form.append('file', file);
      xhr.send(form);
    });
  },
};
