const state = {
  token: localStorage.getItem('fivepack_token') || null,
  user: null,
  authTab: 'login',
  selectedFile: null,
};

const el = (id) => document.getElementById(id);

// Subtle snow / star particles matching Screenshot 1
function initParticles() {
  const canvas = el('particleCanvas');
  const ctx = canvas.getContext('2d');
  let particles = [];

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  for (let i = 0; i < 65; i++) {
    particles.push({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      r: Math.random() * 1.8 + 0.5,
      vy: Math.random() * 0.45 + 0.15,
      vx: (Math.random() - 0.5) * 0.25,
      a: Math.random() * 0.5 + 0.15,
    });
  }

  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of particles) {
      p.y += p.vy;
      p.x += p.vx;
      if (p.y > canvas.height) {
        p.y = -4;
        p.x = Math.random() * canvas.width;
      }
      if (p.x < 0) p.x = canvas.width;
      if (p.x > canvas.width) p.x = 0;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 255, 255, ${p.a})`;
      ctx.fill();
    }
    requestAnimationFrame(tick);
  }
  tick();
}

async function apiFetch(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) {
    headers.Authorization = `Bearer ${state.token}`;
  }
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || 'Une erreur est survenue.');
  }
  return data;
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function loadPublicPacks() {
  try {
    const { packs } = await apiFetch('/api/packs/public');
    el('previewPackCount').textContent = `${packs.length} pack${packs.length > 1 ? 's' : ''} disponible${packs.length > 1 ? 's' : ''}`;
    const list = el('publicPacksList');
    if (packs.length === 0) {
      list.innerHTML = '<div class="preview-pack-row"><div>Aucun pack publié pour le moment.</div></div>';
      return;
    }
    list.innerHTML = packs.slice(0, 3).map((p) => `
      <div class="preview-pack-row">
        <div>
          <div class="preview-pack-name">${escapeHtml(p.name)} <span style="opacity:0.55;font-size:12px;">${escapeHtml(p.version)}</span></div>
          <div class="preview-pack-opts">Mods: ${p.deleteCurrentMods ? 'Oui' : 'Non'} • Data: ${p.replaceData ? 'Oui' : 'Non'} • ReShade: ${p.installReshade ? 'Oui' : 'Non'}</div>
        </div>
        <span class="preview-install-tag">${escapeHtml(p.sizeLabel)}</span>
      </div>
    `).join('');
  } catch (err) {
    console.error(err);
  }
}

function syncAuthUI() {
  const isLoggedIn = Boolean(state.user);
  const isAdmin = state.user?.role === 'admin';

  el('navAuthBtn').classList.toggle('hidden', isLoggedIn);
  el('navUserPill').classList.toggle('hidden', !isLoggedIn);
  el('navAdminBtn').classList.toggle('hidden', !isAdmin);

  if (isLoggedIn) {
    const name = state.user.displayName || state.user.username;
    el('navUsername').textContent = name;
    el('navUserAvatar').textContent = name.charAt(0).toUpperCase();
    el('navAdminTag').classList.toggle('hidden', !isAdmin);
  } else {
    showLandingView();
  }
}

function showLandingView() {
  el('landingView').classList.remove('hidden');
  el('adminView').classList.add('hidden');
}

async function showAdminView() {
  if (state.user?.role !== 'admin') return;
  el('landingView').classList.add('hidden');
  el('adminView').classList.remove('hidden');
  await loadAdminData();
}

async function loadAdminData() {
  try {
    const [stats, packsRes] = await Promise.all([
      apiFetch('/api/admin/stats'),
      apiFetch('/api/packs'),
    ]);

    el('statUsers').textContent = stats.userCount;
    el('statPacks').textContent = stats.packCount;
    el('statDownloads').textContent = stats.totalDownloads;

    const container = el('adminPacksList');
    if (packsRes.packs.length === 0) {
      container.innerHTML = '<div class="admin-pack-item">Aucun pack publié.</div>';
      return;
    }

    container.innerHTML = packsRes.packs.map((p) => `
      <div class="admin-pack-item">
        <div>
          <div class="admin-pack-title">${escapeHtml(p.name)} <span style="opacity:0.55;font-size:12px;">${escapeHtml(p.version)}</span></div>
          <div class="admin-pack-meta">${escapeHtml(p.sizeLabel)} • ${p.downloads} téléchargements ${p.hasArchive ? '• Archive .zip liée' : '• Mode aperçu'}</div>
          <div class="admin-pack-opts">
            Supprimer mods: ${p.deleteCurrentMods ? 'Oui' : 'Non'} |
            Remplacer data: ${p.replaceData ? 'Oui' : 'Non'} |
            ReShade: ${p.installReshade ? 'Oui' : 'Non'}
          </div>
        </div>
        <button type="button" class="btn-danger-soft" data-delete-id="${escapeHtml(p.id)}">Supprimer</button>
      </div>
    `).join('');

    container.querySelectorAll('[data-delete-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-delete-id');
        btn.disabled = true;
        btn.textContent = '...';
        try {
          await apiFetch(`/api/admin/packs/${encodeURIComponent(id)}`, { method: 'DELETE' });
          await Promise.all([loadAdminData(), loadPublicPacks()]);
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
          btn.textContent = 'Supprimer';
        }
      });
    });
  } catch (err) {
    console.error(err);
  }
}

function openAuthModal(tab = 'login') {
  state.authTab = tab;
  el('authModal').classList.remove('hidden');
  el('authFeedback').classList.add('hidden');
  document.querySelectorAll('.modal-tab').forEach((t) => {
    t.classList.toggle('active', t.getAttribute('data-tab') === tab);
  });
  if (tab === 'register') {
    el('authTitle').textContent = 'Créer un compte FivePack';
    el('authSubtitle').textContent = 'Ce compte te permettra de te connecter dans l’application FivePack.exe.';
    el('authSubmitBtn').textContent = 'Créer mon compte';
  } else {
    el('authTitle').textContent = 'Connexion à FivePack';
    el('authSubtitle').textContent = 'Connecte-toi avec ton nom d’utilisateur et ton mot de passe.';
    el('authSubmitBtn').textContent = 'Se connecter';
  }
}

function closeAuthModal() {
  el('authModal').classList.add('hidden');
}

function setFeedback(element, message, type) {
  element.textContent = message;
  element.className = `form-feedback ${type}`;
  element.classList.remove('hidden');
}

async function restoreSession() {
  if (!state.token) {
    syncAuthUI();
    return;
  }
  try {
    const { user } = await apiFetch('/api/auth/me');
    state.user = user;
  } catch {
    state.token = null;
    localStorage.removeItem('fivepack_token');
    state.user = null;
  }
  syncAuthUI();
}

function setupEventListeners() {
  el('navAuthBtn').addEventListener('click', () => openAuthModal('login'));
  el('heroRegisterBtn').addEventListener('click', () => openAuthModal('register'));
  el('closeAuthModal').addEventListener('click', closeAuthModal);
  el('authModal').addEventListener('click', (e) => {
    if (e.target === el('authModal')) closeAuthModal();
  });

  document.querySelectorAll('.modal-tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => openAuthModal(tabBtn.getAttribute('data-tab')));
  });

  el('navLogoutBtn').addEventListener('click', () => {
    state.token = null;
    state.user = null;
    localStorage.removeItem('fivepack_token');
    syncAuthUI();
  });

  el('navAdminBtn').addEventListener('click', showAdminView);
  el('backToSiteBtn').addEventListener('click', showLandingView);
  el('navHome').addEventListener('click', showLandingView);
  el('refreshAdminBtn').addEventListener('click', loadAdminData);

  el('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = el('authUsername').value.trim();
    const password = el('authPassword').value;
    const endpoint = state.authTab === 'register' ? '/api/auth/register' : '/api/auth/login';
    const fb = el('authFeedback');
    fb.classList.add('hidden');
    el('authSubmitBtn').disabled = true;

    try {
      const data = await apiFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      state.token = data.token;
      state.user = data.user;
      localStorage.setItem('fivepack_token', data.token);
      syncAuthUI();

      if (state.authTab === 'register') {
        setFeedback(fb, `Compte "${data.user.displayName}" créé ! Tu peux maintenant te connecter dans FivePack.exe.`, 'success');
        setTimeout(() => closeAuthModal(), 1300);
      } else {
        closeAuthModal();
        if (data.user.role === 'admin') {
          await showAdminView();
        }
      }
    } catch (err) {
      setFeedback(fb, err.message, 'error');
    } finally {
      el('authSubmitBtn').disabled = false;
    }
  });

  // Dropzone
  const dz = el('packDropzone');
  const fileInput = el('packFile');
  dz.addEventListener('click', () => fileInput.click());
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    if (e.dataTransfer.files[0]) {
      state.selectedFile = e.dataTransfer.files[0];
      el('dropzoneLabel').textContent = `Fichier prêt : ${state.selectedFile.name}`;
    }
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) {
      state.selectedFile = fileInput.files[0];
      el('dropzoneLabel').textContent = `Fichier prêt : ${state.selectedFile.name}`;
    }
  });

  // Upload pack form with XHR progress
  el('uploadPackForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fb = el('uploadFeedback');
    fb.classList.add('hidden');

    const fd = new FormData();
    fd.append('name', el('packName').value.trim());
    fd.append('version', el('packVersion').value.trim() || 'v1.0');
    fd.append('description', el('packDesc').value.trim());
    fd.append('deleteCurrentMods', el('optDeleteMods').checked ? 'true' : 'false');
    fd.append('replaceData', el('optReplaceData').checked ? 'true' : 'false');
    fd.append('installReshade', el('optInstallReshade').checked ? 'true' : 'false');
    if (state.selectedFile) {
      fd.append('packFile', state.selectedFile);
    }

    const progWrap = el('uploadProgressWrap');
    const progBar = el('uploadProgressBar');
    progWrap.classList.remove('hidden');
    progBar.style.width = '0%';
    el('uploadSubmitBtn').disabled = true;

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/packs');
    xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        progBar.style.width = `${Math.round((ev.loaded / ev.total) * 100)}%`;
      }
    };

    xhr.onload = async () => {
      el('uploadSubmitBtn').disabled = false;
      try {
        const res = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          progBar.style.width = '100%';
          setFeedback(fb, `Pack "${res.pack.name}" uploadé et publié dans FivePack.exe !`, 'success');
          el('uploadPackForm').reset();
          el('packVersion').value = 'v1.0';
          el('optDeleteMods').checked = true;
          el('optReplaceData').checked = true;
          state.selectedFile = null;
          el('dropzoneLabel').textContent = 'Glisser-déposer le fichier .zip du pack ici';
          await Promise.all([loadAdminData(), loadPublicPacks()]);
        } else {
          setFeedback(fb, res.error || 'Erreur lors de l’upload.', 'error');
        }
      } catch {
        setFeedback(fb, 'Réponse serveur invalide.', 'error');
      }
    };

    xhr.onerror = () => {
      el('uploadSubmitBtn').disabled = false;
      setFeedback(fb, 'Erreur réseau pendant l’upload.', 'error');
    };

    xhr.send(fd);
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  initParticles();
  setupEventListeners();
  await Promise.all([restoreSession(), loadPublicPacks()]);
});
