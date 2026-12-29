const CATEGORY_LABELS = {
  'pack-opti': 'Pack Opti',
  'pack-alltime': 'Pack Alltime',
  'pack-onetime': 'Pack Onetime',
  'pack-neige': 'Pack Neige',
  'pack-gf': 'Pack GF',
  'pack-realiste': 'Pack Réaliste',
  'mods': 'Mods',
};

const PACK_CATEGORIES = ['pack-opti', 'pack-alltime', 'pack-onetime', 'pack-neige', 'pack-gf', 'pack-realiste', 'mods'];

function categoryLabel(cat) {
  return CATEGORY_LABELS[cat] || 'Pack Opti';
}

const state = {
  token: localStorage.getItem('mikaz_token') || null,
  user: null,
  authTab: 'login',
  selectedFile: null,
  selectedPreviewImage: null,
  publicPacks: [],
  activeCategory: 'pack-opti',
};

const el = (id) => document.getElementById(id);

function initGarland() {
  const strip = el('garlandStrip');
  const colors = ['#ef4444', '#f59e0b', '#22c55e', '#3b82f6', '#ec4899'];
  const count = Math.max(24, Math.floor(window.innerWidth / 46));
  strip.innerHTML = Array.from({ length: count }, (_, i) => {
    const col = colors[i % colors.length];
    const delay = (i * 0.17).toFixed(2);
    return `<span class="garland-bulb" style="background:${col};box-shadow:0 0 8px ${col};animation-delay:${delay}s"></span>`;
  }).join('');
}

function initParticles() {
  const canvas = el('particleCanvas');
  const ctx = canvas.getContext('2d');
  const particles = [];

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
      vx: (Math.random() - 0.5) * 0.22,
      a: Math.random() * 0.5 + 0.12,
    });
  }

  function tick() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const p of particles) {
      p.y += p.vy;
      p.x += p.vx;
      if (p.y > canvas.height) { p.y = -4; p.x = Math.random() * canvas.width; }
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
  const res = await fetch(url, { ...options, headers, credentials: 'include' });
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

function contentSummary(p) {
  const items = [];
  if (p.hasMods) items.push('Mods');
  if (p.hasData) items.push('Data');
  if (p.hasReshade) items.push('ReShade');
  return items.length ? `Contient : ${items.join(' • ')}` : 'Pack standard';
}

function scrollToTopDownload() {
  window.scrollTo({ top: 0, behavior: 'smooth' });
  const actions = el('heroActions');
  if (actions) {
    actions.classList.remove('hero-highlight');
    void actions.offsetWidth;
    actions.classList.add('hero-highlight');
  }
}

function openPackPreview(pack) {
  el('packPreviewImg').src = pack.previewUrl || '/assets/mikaz-banner.webp';
  el('packPreviewCat').textContent = `${categoryLabel(pack.category)} • ${pack.version || 'v1.0'}`;
  el('packPreviewSize').textContent = pack.sizeLabel || 'Pack';
  el('packPreviewTitle').textContent = pack.name;
  el('packPreviewDesc').textContent = pack.description || 'Pack FiveM prêt à dézipper automatiquement dans Mikaz.exe.';
  el('packPreviewContents').innerHTML = `
    <span class="content-chip ${pack.hasMods ? 'present' : ''}">${pack.hasMods ? '✓ Mods inclus' : 'Sans Mods'}</span>
    <span class="content-chip ${pack.hasData ? 'present' : ''}">${pack.hasData ? '✓ Data inclus' : 'Sans Data'}</span>
    <span class="content-chip ${pack.hasReshade ? 'present' : ''}">${pack.hasReshade ? '✓ ReShade inclus' : 'Sans ReShade'}</span>
  `;
  el('packPreviewModal').classList.remove('hidden');
}

function updateCategoryCounts() {
  document.querySelectorAll('#categoryFilters .filter-pill').forEach((pill) => {
    const cat = pill.getAttribute('data-cat');
    const count = state.publicPacks.filter((p) => (p.category || 'pack-opti') === cat).length;
    pill.textContent = count > 0 ? `${categoryLabel(cat)} (${count})` : categoryLabel(cat);
    pill.classList.toggle('active', cat === state.activeCategory);
  });
}

function renderCatalogue() {
  updateCategoryCounts();
  const grid = el('catalogueGrid');
  const filtered = state.publicPacks.filter(
    (p) => (p.category || 'pack-opti').toLowerCase() === state.activeCategory.toLowerCase()
  );

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="cat-card" style="grid-column:1/-1;text-align:center;padding:34px;color:var(--muted);">Aucun contenu publié dans <strong>${escapeHtml(categoryLabel(state.activeCategory))}</strong> pour le moment.</div>`;
    return;
  }

  grid.innerHTML = filtered.map((p) => {
    const bgUrl = escapeHtml(p.previewUrl || '/assets/mikaz-banner.webp');
    return `
      <article class="cat-card">
        <div class="cat-cover" data-view-id="${escapeHtml(p.id)}" style="background-image:url('${bgUrl}')">
          <span class="cat-pill">${escapeHtml(categoryLabel(p.category))} • ${escapeHtml(p.version)}</span>
          <span class="cat-pill">${escapeHtml(p.sizeLabel)}</span>
        </div>
        <h3>${escapeHtml(p.name)}</h3>
        <p class="cat-desc">${escapeHtml(p.description || 'Pack FiveM prêt à dézipper automatiquement dans Mikaz.exe.')}</p>
        <div class="cat-contents">
          <span class="content-chip ${p.hasMods ? 'present' : ''}">${p.hasMods ? '✓ Mods' : 'Sans Mods'}</span>
          <span class="content-chip ${p.hasData ? 'present' : ''}">${p.hasData ? '✓ Data' : 'Sans Data'}</span>
          <span class="content-chip ${p.hasReshade ? 'present' : ''}">${p.hasReshade ? '✓ .ini ReShade' : 'Sans .ini'}</span>
        </div>
        <div class="cat-actions-row">
          <button type="button" class="btn btn-ghost btn-sm" data-view-id="${escapeHtml(p.id)}">Voir le pack</button>
          <button type="button" class="btn btn-primary btn-sm" data-install-scroll="1">Installer avec Mikaz.exe</button>
        </div>
      </article>
    `;
  }).join('');

  grid.querySelectorAll('[data-view-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pack = state.publicPacks.find((x) => x.id === btn.getAttribute('data-view-id'));
      if (pack) openPackPreview(pack);
    });
  });

  grid.querySelectorAll('[data-install-scroll]').forEach((btn) => {
    btn.addEventListener('click', scrollToTopDownload);
  });
}

async function loadPublicPacks() {
  try {
    const { packs } = await apiFetch('/api/packs/public');
    state.publicPacks = packs;
    const onlyPacks = packs.filter((p) => p.category !== 'mods');
    el('previewPackCount').textContent = `${packs.length} élément${packs.length > 1 ? 's' : ''}`;
    const list = el('publicPacksList');
    if (onlyPacks.length === 0) {
      list.innerHTML = '<div class="preview-pack-row"><div>Aucun pack publié.</div></div>';
    } else {
      list.innerHTML = onlyPacks.slice(0, 3).map((p) => `
        <div class="preview-pack-row">
          <div>
            <div class="preview-pack-name">${escapeHtml(p.name)} <span style="opacity:0.55;font-size:11px;">${escapeHtml(p.version)}</span></div>
            <div class="preview-pack-opts">${escapeHtml(contentSummary(p))}</div>
          </div>
          <span class="preview-install-tag">Dézipper &amp; Appliquer</span>
        </div>
      `).join('');
    }
    // If active category has 0 items, auto-select first non-empty category
    if (!packs.some((p) => p.category === state.activeCategory)) {
      const firstPopulated = PACK_CATEGORIES.find((c) => packs.some((p) => p.category === c));
      if (firstPopulated) state.activeCategory = firstPopulated;
    }
    renderCatalogue();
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
    const [stats, packsRes, keysRes] = await Promise.all([
      apiFetch('/api/admin/stats'),
      apiFetch('/api/packs'),
      apiFetch('/api/admin/keys'),
    ]);

    el('statUsers').textContent = stats.userCount;
    el('statPacks').textContent = stats.packCount;
    el('statDownloads').textContent = stats.totalDownloads;

    const container = el('adminPacksList');
    if (packsRes.packs.length === 0) {
      container.innerHTML = '<div class="admin-pack-item">Aucun pack publié.</div>';
    } else {
      container.innerHTML = packsRes.packs.map((p) => `
        <div class="admin-pack-item">
          <div>
            <div class="admin-pack-title">${escapeHtml(p.name)} <span style="opacity:0.55;font-size:12px;">${escapeHtml(p.version)} • ${escapeHtml(categoryLabel(p.category))}</span></div>
            <div class="admin-pack-meta">${escapeHtml(p.sizeLabel)} • ${p.downloads} téléchargements ${p.hasArchive ? '• Archive .zip réelle' : '• Pack aperçu'}</div>
            <div class="admin-pack-opts">${escapeHtml(contentSummary(p))}</div>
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
    }

    const usersBox = el('adminUsersList');
    usersBox.innerHTML = (stats.users || []).map((u) => `
      <div class="user-row">
        <div><strong>${escapeHtml(u.displayName || u.username)}</strong> <span style="opacity:0.55">@${escapeHtml(u.username)}</span></div>
        <span class="role-tag">${u.role === 'admin' ? 'ADMIN' : 'MEMBRE'}</span>
      </div>
    `).join('');

    const keysBox = el('adminKeysList');
    const keys = keysRes?.keys || [];
    keysBox.innerHTML = keys.length === 0
      ? '<div class="user-row">Aucune clé générée pour le moment.</div>'
      : keys.map((k) => `
        <div class="user-row">
          <div>
            <code>${escapeHtml(k.keyCode)}</code>
            <span style="opacity:0.65;font-size:12px;margin-left:8px;">
              ${k.pcId ? `PC: ${escapeHtml(k.pcId)}` : 'Tout PC'} ${k.note ? `• ${escapeHtml(k.note)}` : ''}
            </span>
          </div>
          <span class="role-tag">${k.usedBy ? `UTILISÉE (${escapeHtml(k.usedBy)})` : 'DISPONIBLE'}</span>
        </div>
      `).join('');
  } catch (err) {
    console.error(err);
  }
}

// Inspect ZIP Central Directory in-browser to auto-detect Mods / Data / ReShade!
async function inspectZipFile(file) {
  if (!file || !file.name.toLowerCase().endsWith('.zip')) return;
  try {
    const sliceStart = Math.max(0, file.size - 524288);
    const buf = await file.slice(sliceStart, file.size).arrayBuffer();
    const bytes = new Uint8Array(buf);
    const decoder = new TextDecoder('utf-8', { fatal: false });
    const names = [];
    for (let i = 0; i < bytes.length - 46; i++) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x01 && bytes[i + 3] === 0x02) {
        const nameLen = bytes[i + 28] | (bytes[i + 29] << 8);
        const extraLen = bytes[i + 30] | (bytes[i + 31] << 8);
        const cmtLen = bytes[i + 32] | (bytes[i + 33] << 8);
        if (i + 46 + nameLen <= bytes.length) {
          names.push(decoder.decode(bytes.subarray(i + 46, i + 46 + nameLen)).toLowerCase());
        }
        i += 45 + nameLen + extraLen + cmtLen;
      }
    }
    if (names.length > 0) {
      const hasMods = names.some((n) => n.includes('mods') || n.endsWith('.rpf'));
      const hasData = names.some((n) => n.includes('data/') || n.includes('citizen/common') || n.endsWith('.meta') || n.endsWith('.dat'));
      const hasReshade = names.some((n) => n.includes('reshade') || n.endsWith('.ini') || n.endsWith('.fx'));
      el('optHasMods').checked = hasMods || (!hasData && !hasReshade);
      el('optHasData').checked = hasData;
      el('optHasReshade').checked = hasReshade;
      el('dropzoneSub').textContent = `${names.length} entrées détectées dans l'archive • Dézippage auto activé`;
    }
  } catch {
    // Non-fatal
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
    el('authTitle').textContent = 'Créer un compte Mikaz';
    el('authSubtitle').textContent = 'Ce compte te permet de te connecter dans Mikaz.exe.';
    el('authSubmitBtn').textContent = 'Créer mon compte';
  } else {
    el('authTitle').textContent = 'Connexion à Mikaz';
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
  try {
    const data = await apiFetch('/api/auth/me');
    state.user = data.user;
    if (data.token) {
      state.token = data.token;
      localStorage.setItem('mikaz_token', data.token);
    }
  } catch {
    state.token = null;
    localStorage.removeItem('mikaz_token');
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

  document.querySelectorAll('#categoryFilters .filter-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('#categoryFilters .filter-pill').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.activeCategory = pill.getAttribute('data-cat');
      renderCatalogue();
    });
  });

  document.querySelectorAll('.admin-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.admin-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.getAttribute('data-admin-tab');
      el('adminTabUpload').classList.toggle('hidden', target !== 'upload');
      el('adminTabKeys').classList.toggle('hidden', target !== 'keys');
      el('adminTabUsers').classList.toggle('hidden', target !== 'users');
    });
  });

  el('createKeyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const { key } = await apiFetch('/api/admin/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pcId: el('keyPcId').value.trim(),
          note: el('keyNote').value.trim(),
        }),
      });
      el('createKeyForm').reset();
      await loadAdminData();
      if (navigator.clipboard && key?.keyCode) {
        navigator.clipboard.writeText(key.keyCode).catch(() => {});
      }
    } catch (err) {
      alert(err.message);
    }
  });

  el('closePackPreviewModal').addEventListener('click', () => el('packPreviewModal').classList.add('hidden'));
  el('packPreviewModal').addEventListener('click', (e) => {
    if (e.target === el('packPreviewModal')) el('packPreviewModal').classList.add('hidden');
  });
  el('packPreviewInstallBtn').addEventListener('click', () => {
    el('packPreviewModal').classList.add('hidden');
    scrollToTopDownload();
  });

  el('navLogoutBtn').addEventListener('click', async () => {
    try { await apiFetch('/api/auth/logout', { method: 'POST' }); } catch (_) {}
    state.token = null;
    state.user = null;
    localStorage.removeItem('mikaz_token');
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
      localStorage.setItem('mikaz_token', data.token);
      syncAuthUI();

      if (state.authTab === 'register') {
        setFeedback(fb, `Compte "${data.user.displayName}" créé ! Connecte-toi maintenant dans Mikaz.exe.`, 'success');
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

  const dz = el('packDropzone');
  const fileInput = el('packFile');
  const handleChosenFile = (file) => {
    if (!file) return;
    state.selectedFile = file;
    el('dropzoneLabel').textContent = `Fichier : ${file.name}`;
    if (file.name.toLowerCase().endsWith('.rpf')) {
      el('packCategory').value = 'mods';
      el('optHasMods').checked = true;
      el('optHasData').checked = false;
      el('optHasReshade').checked = false;
      el('dropzoneSub').textContent = 'Fichier .rpf détecté → sera installé directement dans FiveM.app\\mods';
    } else {
      inspectZipFile(file);
    }
  };

  dz.addEventListener('click', () => fileInput.click());
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    handleChosenFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', () => handleChosenFile(fileInput.files[0]));

  el('packCategory').addEventListener('change', () => {
    if (el('packCategory').value === 'mods') {
      el('optHasMods').checked = true;
    }
  });

  const pdz = el('previewDropzone');
  const previewInput = el('previewImageFile');
  const handlePreviewFile = (file) => {
    if (!file) return;
    state.selectedPreviewImage = file;
    el('previewDropLabel').textContent = `Image : ${file.name}`;
    const reader = new FileReader();
    reader.onload = () => {
      el('previewThumbImg').src = reader.result;
      el('previewThumbImg').classList.remove('hidden');
      el('previewDropIcon').classList.add('hidden');
    };
    reader.readAsDataURL(file);
  };
  pdz.addEventListener('click', () => previewInput.click());
  pdz.addEventListener('dragover', (e) => { e.preventDefault(); pdz.classList.add('dragover'); });
  pdz.addEventListener('dragleave', () => pdz.classList.remove('dragover'));
  pdz.addEventListener('drop', (e) => {
    e.preventDefault();
    pdz.classList.remove('dragover');
    handlePreviewFile(e.dataTransfer.files[0]);
  });
  previewInput.addEventListener('change', () => handlePreviewFile(previewInput.files[0]));

  el('uploadPackForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fb = el('uploadFeedback');
    fb.classList.add('hidden');

    const fd = new FormData();
    fd.append('name', el('packName').value.trim());
    fd.append('version', el('packVersion').value.trim() || 'v1.0');
    fd.append('category', el('packCategory').value || 'pack-opti');
    fd.append('description', el('packDesc').value.trim());
    fd.append('hasMods', el('optHasMods').checked ? 'true' : 'false');
    fd.append('hasData', el('optHasData').checked ? 'true' : 'false');
    fd.append('hasReshade', el('optHasReshade').checked ? 'true' : 'false');
    if (state.selectedFile) {
      fd.append('packFile', state.selectedFile);
    }
    if (state.selectedPreviewImage) {
      fd.append('previewImage', state.selectedPreviewImage);
    }

    const progWrap = el('uploadProgressWrap');
    const progBar = el('uploadProgressBar');
    progWrap.classList.remove('hidden');
    progBar.style.width = '0%';
    el('uploadSubmitBtn').disabled = true;

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/admin/packs');
    xhr.withCredentials = true;
    if (state.token) xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);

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
          setFeedback(fb, `Pack "${res.pack.name}" publié dans Mikaz.exe !`, 'success');
          el('uploadPackForm').reset();
          el('packVersion').value = 'v1.0';
          el('optHasMods').checked = true;
          state.selectedFile = null;
          state.selectedPreviewImage = null;
          el('dropzoneLabel').textContent = 'Archive .zip du pack';
          el('dropzoneSub').textContent = 'Dézippée auto dans Mikaz.exe';
          el('previewDropLabel').textContent = 'Photo d\'aperçu (optionnel)';
          el('previewThumbImg').classList.add('hidden');
          el('previewDropIcon').classList.remove('hidden');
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
  initGarland();
  initParticles();
  setupEventListeners();
  await Promise.all([restoreSession(), loadPublicPacks()]);
});
