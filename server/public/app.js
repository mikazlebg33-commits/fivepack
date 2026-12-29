const CATEGORY_LABELS = {
  'pack-opti': 'Pack Opti',
  'pack-alltime': 'Pack Alltime',
  'pack-onetime': 'Pack Onetime',
  'pack-neige': 'Pack Neige',
  'pack-gf': 'Pack GF',
  'pack-realiste': 'Pack Réaliste',
  'pack-communaute': 'Packs communauté',
  'mods': 'Mods',
};

const PACK_CATEGORIES = ['pack-opti', 'pack-alltime', 'pack-onetime', 'pack-neige', 'pack-gf', 'pack-realiste', 'pack-communaute', 'mods'];

function categoryLabel(cat) {
  return CATEGORY_LABELS[cat] || 'Pack Opti';
}

const state = {
  token: localStorage.getItem('mikaz_token') || null,
  user: null,
  authTab: 'login',
  selectedFile: null,
  selectedPreviewImages: [],
  mySelectedFile: null,
  mySelectedPreviewImages: [],
  publicPacks: [],
  adminPacks: [],
  adminUsers: [],
  activeCategory: 'pack-opti',
  galleryImages: [],
  galleryIndex: 0,
  previewPack: null,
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

function showToast(msg, withDownloadBtn = false) {
  document.querySelectorAll('.mikaz-toast').forEach((t) => t.remove());
  const toast = document.createElement('div');
  toast.className = 'mikaz-toast';
  toast.innerHTML = `<span>${escapeHtml(msg)}</span>${withDownloadBtn ? '<button type="button" class="btn btn-primary btn-sm">Télécharger Mikaz.exe</button>' : ''}`;
  if (withDownloadBtn) {
    toast.querySelector('button').addEventListener('click', () => {
      toast.remove();
      scrollToTopDownload();
    });
  }
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5500);
}

function launchMikazDeepLink(packId) {
  if (packId) {
    window.location.href = `mikaz://pack/${encodeURIComponent(packId)}`;
    showToast('Ouverture de Mikaz.exe sur ce pack...', true);
  } else {
    scrollToTopDownload();
  }
}

function setGallerySlide(idx) {
  const imgs = state.galleryImages.length ? state.galleryImages : ['/assets/mikaz-banner.webp'];
  state.galleryIndex = ((idx % imgs.length) + imgs.length) % imgs.length;
  el('packPreviewImg').src = imgs[state.galleryIndex];
  el('galleryCounter').textContent = `${state.galleryIndex + 1} / ${imgs.length}`;
  el('galleryPrevBtn').classList.toggle('hidden', imgs.length <= 1);
  el('galleryNextBtn').classList.toggle('hidden', imgs.length <= 1);
  el('galleryCounter').classList.toggle('hidden', imgs.length <= 1);
  const thumbs = el('galleryThumbs');
  thumbs.classList.toggle('hidden', imgs.length <= 1);
  if (imgs.length > 1) {
    thumbs.innerHTML = imgs.map((url, i) => `
      <img src="${escapeHtml(url)}" class="gallery-thumb ${i === state.galleryIndex ? 'active' : ''}" data-slide="${i}" alt="Aperçu ${i + 1}" />
    `).join('');
    thumbs.querySelectorAll('[data-slide]').forEach((img) => {
      img.addEventListener('click', () => setGallerySlide(Number(img.getAttribute('data-slide'))));
    });
  }
}

function openPackPreview(pack) {
  state.previewPack = pack;
  state.galleryImages = (Array.isArray(pack.previewUrls) && pack.previewUrls.length)
    ? pack.previewUrls
    : [pack.previewUrl || '/assets/mikaz-banner.webp'];
  setGallerySlide(0);
  el('packPreviewCat').textContent = `${categoryLabel(pack.category)} • ${pack.version || 'v1.0'}`;
  el('packPreviewSize').textContent = pack.sizeLabel || 'Pack';
  el('packPreviewDownloads').textContent = `↓ ${Number(pack.downloads || 0)}`;
  el('packPreviewTitle').textContent = pack.name;
  el('packPreviewDesc').textContent = pack.description || 'Pack FiveM prêt à dézipper automatiquement dans Mikaz.exe.';
  el('packPreviewContents').innerHTML = `
    <span class="content-chip ${pack.hasMods ? 'present' : ''}">${pack.hasMods ? '✓ Mods inclus' : 'Sans Mods'}</span>
    <span class="content-chip ${pack.hasData ? 'present' : ''}">${pack.hasData ? '✓ Data inclus' : 'Sans Data'}</span>
    <span class="content-chip ${pack.hasReshade ? 'present' : ''}">${pack.hasReshade ? '✓ ReShade inclus' : 'Sans ReShade'}</span>
  `;
  el('packPreviewInstallBtn').classList.toggle('hidden', pack.status && pack.status !== 'approved');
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
    const dlCount = Number(p.downloads || 0);
    return `
      <article class="cat-card">
        <div class="cat-cover" data-view-id="${escapeHtml(p.id)}" style="background-image:url('${bgUrl}')">
          <span class="cat-pill">${escapeHtml(categoryLabel(p.category))} • ${escapeHtml(p.version)}</span>
          <span class="cat-pill">${escapeHtml(p.sizeLabel)} • ↓ ${dlCount}</span>
        </div>
        <h3>${escapeHtml(p.name)}</h3>
        ${p.category === 'pack-communaute' && p.createdBy ? `<div style="font-size:12px;color:var(--red);font-weight:700;margin-top:-6px;margin-bottom:4px;">par @${escapeHtml(p.createdBy)}</div>` : ''}
        <p class="cat-desc">${escapeHtml(p.description || 'Pack FiveM prêt à dézipper automatiquement dans Mikaz.exe.')}</p>
        <div class="cat-contents">
          <span class="content-chip ${p.hasMods ? 'present' : ''}">${p.hasMods ? '✓ Mods' : 'Sans Mods'}</span>
          <span class="content-chip ${p.hasData ? 'present' : ''}">${p.hasData ? '✓ Data' : 'Sans Data'}</span>
          <span class="content-chip ${p.hasReshade ? 'present' : ''}">${p.hasReshade ? '✓ .ini ReShade' : 'Sans .ini'}</span>
        </div>
        <div class="cat-actions-row">
          <button type="button" class="btn btn-ghost btn-sm" data-view-id="${escapeHtml(p.id)}">Voir le pack</button>
          <button type="button" class="btn btn-primary btn-sm" data-install-id="${escapeHtml(p.id)}">Installer avec Mikaz.exe</button>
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

  grid.querySelectorAll('[data-install-id]').forEach((btn) => {
    btn.addEventListener('click', () => launchMikazDeepLink(btn.getAttribute('data-install-id')));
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
  el('navMyPacksBtn').classList.toggle('hidden', !isLoggedIn);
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
  el('myPacksView').classList.add('hidden');
}

async function showMyPacksView() {
  if (!state.user) return openAuthModal('login');
  el('landingView').classList.add('hidden');
  el('adminView').classList.add('hidden');
  el('myPacksView').classList.remove('hidden');
  await loadMyPacks();
}

async function showAdminView() {
  if (state.user?.role !== 'admin') return;
  el('landingView').classList.add('hidden');
  el('myPacksView').classList.add('hidden');
  el('adminView').classList.remove('hidden');
  await loadAdminData();
}

function openEditPackModal(pack) {
  el('editPackId').value = pack.id;
  el('editPackName').value = pack.name || '';
  el('editPackVersion').value = pack.version || 'v1.0';
  el('editPackCategory').value = pack.category || 'pack-opti';
  el('editPackDesc').value = pack.description || '';
  el('editOptMods').checked = Boolean(pack.hasMods);
  el('editOptData').checked = Boolean(pack.hasData);
  el('editOptReshade').checked = Boolean(pack.hasReshade);
  el('editPackFile').value = '';
  el('editPackImages').value = '';
  el('editPackFeedback').classList.add('hidden');
  el('editPackModal').classList.remove('hidden');
}

function renderAdminUsers(filter = '') {
  const q = filter.trim().toLowerCase();
  const usersBox = el('adminUsersList');
  const list = state.adminUsers.filter((u) =>
    !q || u.username.toLowerCase().includes(q) || (u.displayName || '').toLowerCase().includes(q)
  );
  if (list.length === 0) {
    usersBox.innerHTML = '<div class="user-row">Aucun utilisateur trouvé.</div>';
    return;
  }
  usersBox.innerHTML = list.map((u) => {
    const isAdmin = u.role === 'admin';
    const isVerified = Boolean(u.verified);
    const isSelfOrRoot = u.id === state.user?.id || u.username.toLowerCase() === 'mikaz';
    return `
      <div class="user-row">
        <div>
          <strong>${escapeHtml(u.displayName || u.username)}</strong>
          <span style="opacity:0.55">@${escapeHtml(u.username)}</span>
          <span class="role-tag" style="margin-left:8px">${isAdmin ? 'ADMIN' : 'MEMBRE'}</span>
          ${isVerified ? '<span class="status-badge approved" style="margin-left:6px">✓ Vérifié</span>' : ''}
        </div>
        <div class="admin-actions-row">
          <button type="button" class="${isVerified ? 'btn-danger-soft' : 'btn-edit-soft'}" data-verify-id="${escapeHtml(u.id)}" data-next-verify="${isVerified ? '0' : '1'}">${isVerified ? 'Retirer Vérifié' : '✓ Vérifier'}</button>
          ${isSelfOrRoot
            ? '<span style="font-size:11.5px;color:var(--muted);padding:6px 4px">Protégé</span>'
            : `<button type="button" class="${isAdmin ? 'btn-danger-soft' : 'btn-success-soft'}" data-role-id="${escapeHtml(u.id)}" data-next-role="${isAdmin ? 'user' : 'admin'}">${isAdmin ? 'Retirer Admin' : 'Mettre Admin'}</button>`
          }
        </div>
      </div>
    `;
  }).join('');

  usersBox.querySelectorAll('[data-verify-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.getAttribute('data-verify-id');
      const verified = btn.getAttribute('data-next-verify') === '1';
      btn.disabled = true;
      try {
        await apiFetch(`/api/admin/users/${encodeURIComponent(uid)}/verify`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ verified }),
        });
        await loadAdminData();
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
      }
    });
  });

  usersBox.querySelectorAll('[data-role-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const uid = btn.getAttribute('data-role-id');
      const role = btn.getAttribute('data-next-role');
      btn.disabled = true;
      try {
        await apiFetch(`/api/admin/users/${encodeURIComponent(uid)}/role`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ role }),
        });
        await loadAdminData();
      } catch (err) {
        alert(err.message);
        btn.disabled = false;
      }
    });
  });
}

async function loadAdminData() {
  try {
    const [stats, packsRes, subsRes] = await Promise.all([
      apiFetch('/api/admin/stats'),
      apiFetch('/api/packs'),
      apiFetch('/api/admin/submissions'),
    ]);

    state.adminPacks = packsRes.packs || [];
    state.adminUsers = stats.users || [];

    el('statUsers').textContent = stats.userCount;
    el('statPacks').textContent = stats.packCount;
    el('statDownloads').textContent = stats.totalDownloads;
    el('statPending').textContent = stats.pendingCount || 0;

    const badge = el('pendingBadge');
    badge.textContent = stats.pendingCount || 0;
    badge.classList.toggle('hidden', !stats.pendingCount);

    const topBox = el('adminTopPacksBox');
    const topList = el('adminTopPacksList');
    if (Array.isArray(stats.topPacks) && stats.topPacks.length > 0) {
      topBox.classList.remove('hidden');
      topList.innerHTML = stats.topPacks.map((tp, i) => `
        <div class="top-pack-chip">
          <span>#${i + 1} <strong>${escapeHtml(tp.name)}</strong> (${escapeHtml(tp.version || 'v1.0')})</span>
          <span class="top-pack-dl">↓ ${tp.downloads}</span>
        </div>
      `).join('');
    } else {
      topBox.classList.add('hidden');
    }

    const container = el('adminPacksList');
    if (state.adminPacks.length === 0) {
      container.innerHTML = '<div class="admin-pack-item">Aucun pack publié.</div>';
    } else {
      container.innerHTML = state.adminPacks.map((p) => `
        <div class="admin-pack-item">
          <div>
            <div class="admin-pack-title">${escapeHtml(p.name)} <span style="opacity:0.55;font-size:12px;">${escapeHtml(p.version)} • ${escapeHtml(categoryLabel(p.category))}</span></div>
            <div class="admin-pack-meta">${escapeHtml(p.sizeLabel)} • ↓ ${p.downloads} téléchargements ${p.hasArchive ? '• Archive réelle' : '• Pack aperçu'} • ${escapeHtml((p.previewUrls || []).length)} photo(s)</div>
            <div class="admin-pack-opts">${escapeHtml(contentSummary(p))}</div>
          </div>
          <div class="admin-actions-row">
            <button type="button" class="btn-edit-soft" data-edit-id="${escapeHtml(p.id)}">Modifier</button>
            <button type="button" class="btn-danger-soft" data-delete-id="${escapeHtml(p.id)}">Supprimer</button>
          </div>
        </div>
      `).join('');

      container.querySelectorAll('[data-edit-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const pack = state.adminPacks.find((x) => x.id === btn.getAttribute('data-edit-id'));
          if (pack) openEditPackModal(pack);
        });
      });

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

    // Submissions queue
    const subs = subsRes.submissions || [];
    const subsBox = el('adminSubmissionsList');
    if (subs.length === 0) {
      subsBox.innerHTML = '<div class="admin-pack-item">Aucune demande en attente.</div>';
    } else {
      subsBox.innerHTML = subs.map((s) => `
        <div class="admin-pack-item">
          <div>
            <div class="admin-pack-title">${escapeHtml(s.name)} <span style="opacity:0.55;font-size:12px;">${escapeHtml(s.version)}</span> <span class="status-badge pending">Demandé par @${escapeHtml(s.createdBy || 'Joueur')}</span></div>
            <div class="admin-pack-meta">${escapeHtml(s.sizeLabel)} • ${escapeHtml((s.previewUrls || []).length)} photo(s) • ${escapeHtml(s.fileName || 'Archive')}</div>
            <div class="admin-pack-opts">${escapeHtml(contentSummary(s))}</div>
          </div>
          <div class="admin-actions-row">
            <button type="button" class="btn-edit-soft" data-sub-preview="${escapeHtml(s.id)}">Voir images</button>
            <a class="btn-edit-soft" style="text-decoration:none" href="/api/packs/${encodeURIComponent(s.id)}/download" target="_blank">Tester</a>
            <button type="button" class="btn-success-soft" data-sub-approve="${escapeHtml(s.id)}">Admettre</button>
            <button type="button" class="btn-danger-soft" data-sub-reject="${escapeHtml(s.id)}">Refuser</button>
          </div>
        </div>
      `).join('');

      subsBox.querySelectorAll('[data-sub-preview]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const sub = subs.find((x) => x.id === btn.getAttribute('data-sub-preview'));
          if (sub) openPackPreview(sub);
        });
      });
      subsBox.querySelectorAll('[data-sub-approve]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-sub-approve');
          btn.disabled = true;
          try {
            await apiFetch(`/api/admin/submissions/${encodeURIComponent(id)}/approve`, { method: 'POST' });
            await Promise.all([loadAdminData(), loadPublicPacks()]);
          } catch (err) {
            alert(err.message);
            btn.disabled = false;
          }
        });
      });
      subsBox.querySelectorAll('[data-sub-reject]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-sub-reject');
          btn.disabled = true;
          try {
            await apiFetch(`/api/admin/submissions/${encodeURIComponent(id)}/reject`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ adminNote: 'Ne respecte pas les critères communauté.' }),
            });
            await loadAdminData();
          } catch (err) {
            alert(err.message);
            btn.disabled = false;
          }
        });
      });
    }

    renderAdminUsers(el('adminUsersSearch')?.value || '');
  } catch (err) {
    console.error(err);
  }
}

async function loadMyPacks() {
  try {
    const { packs } = await apiFetch('/api/my-packs');
    const list = el('myPacksList');
    if (!packs || packs.length === 0) {
      list.innerHTML = '<div class="admin-pack-item">Tu n’as encore importé aucun pack.</div>';
      return;
    }
    const statusMap = {
      draft: ['Brouillon privé', 'draft'],
      pending: ['En attente admin', 'pending'],
      approved: ['Publié (Packs communauté)', 'approved'],
      rejected: ['Refusé', 'rejected'],
    };
    list.innerHTML = packs.map((p) => {
      const [label, cls] = statusMap[p.status] || statusMap.draft;
      return `
        <div class="admin-pack-item">
          <div>
            <div class="admin-pack-title">${escapeHtml(p.name)} <span style="opacity:0.55;font-size:12px;">${escapeHtml(p.version)}</span> <span class="status-badge ${cls}">${label}</span></div>
            <div class="admin-pack-meta">${escapeHtml(p.sizeLabel)} • ${escapeHtml((p.previewUrls || []).length)} screenshot(s)</div>
            <div class="admin-pack-opts">${escapeHtml(contentSummary(p))}</div>
          </div>
          <div class="admin-actions-row">
            ${(p.status === 'draft' || p.status === 'rejected') ? `<button type="button" class="btn-success-soft" data-my-submit="${escapeHtml(p.id)}">Publier</button>` : ''}
            <button type="button" class="btn-edit-soft" data-my-view="${escapeHtml(p.id)}">Aperçu</button>
            <button type="button" class="btn-danger-soft" data-my-del="${escapeHtml(p.id)}">Supprimer</button>
          </div>
        </div>
      `;
    }).join('');

    list.querySelectorAll('[data-my-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const p = packs.find((x) => x.id === btn.getAttribute('data-my-view'));
        if (p) openPackPreview(p);
      });
    });
    list.querySelectorAll('[data-my-submit]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-my-submit');
        btn.disabled = true;
        try {
          await apiFetch(`/api/my-packs/${encodeURIComponent(id)}/submit`, { method: 'POST' });
          await loadMyPacks();
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });
    list.querySelectorAll('[data-my-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-my-del');
        btn.disabled = true;
        try {
          await apiFetch(`/api/my-packs/${encodeURIComponent(id)}`, { method: 'DELETE' });
          await Promise.all([loadMyPacks(), loadPublicPacks()]);
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
        }
      });
    });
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
      el('adminTabSubmissions').classList.toggle('hidden', target !== 'submissions');
      el('adminTabUsers').classList.toggle('hidden', target !== 'users');
    });
  });

  el('adminUsersSearch').addEventListener('input', (e) => renderAdminUsers(e.target.value));
  el('refreshSubmissionsBtn').addEventListener('click', loadAdminData);

  el('closePackPreviewModal').addEventListener('click', () => el('packPreviewModal').classList.add('hidden'));
  el('packPreviewModal').addEventListener('click', (e) => {
    if (e.target === el('packPreviewModal')) el('packPreviewModal').classList.add('hidden');
  });
  el('galleryPrevBtn').addEventListener('click', () => setGallerySlide(state.galleryIndex - 1));
  el('galleryNextBtn').addEventListener('click', () => setGallerySlide(state.galleryIndex + 1));
  el('packPreviewInstallBtn').addEventListener('click', () => {
    const id = state.previewPack?.id;
    el('packPreviewModal').classList.add('hidden');
    launchMikazDeepLink(id);
  });

  el('closeEditPackModal').addEventListener('click', () => el('editPackModal').classList.add('hidden'));
  el('editPackModal').addEventListener('click', (e) => {
    if (e.target === el('editPackModal')) el('editPackModal').classList.add('hidden');
  });
  el('editPackForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = el('editPackId').value;
    const fb = el('editPackFeedback');
    fb.classList.add('hidden');
    el('editPackSubmitBtn').disabled = true;
    try {
      const fd = new FormData();
      fd.append('name', el('editPackName').value.trim());
      fd.append('version', el('editPackVersion').value.trim() || 'v1.0');
      fd.append('category', el('editPackCategory').value);
      fd.append('description', el('editPackDesc').value.trim());
      fd.append('hasMods', el('editOptMods').checked ? 'true' : 'false');
      fd.append('hasData', el('editOptData').checked ? 'true' : 'false');
      fd.append('hasReshade', el('editOptReshade').checked ? 'true' : 'false');
      const f = el('editPackFile').files[0];
      if (f) fd.append('packFile', f);
      Array.from(el('editPackImages').files || []).slice(0, 3).forEach((img) => fd.append('previewImages', img));

      const res = await fetch(`/api/admin/packs/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: state.token ? { Authorization: `Bearer ${state.token}` } : {},
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erreur modification');
      el('editPackModal').classList.add('hidden');
      await Promise.all([loadAdminData(), loadPublicPacks()]);
    } catch (err) {
      setFeedback(fb, err.message, 'error');
    } finally {
      el('editPackSubmitBtn').disabled = false;
    }
  });

  el('navLogoutBtn').addEventListener('click', async () => {
    try { await apiFetch('/api/auth/logout', { method: 'POST' }); } catch (_) {}
    state.token = null;
    state.user = null;
    localStorage.removeItem('mikaz_token');
    syncAuthUI();
  });

  el('navMyPacksBtn').addEventListener('click', showMyPacksView);
  el('backFromMyPacksBtn').addEventListener('click', showLandingView);
  el('refreshMyPacksBtn').addEventListener('click', loadMyPacks);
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
  const renderThumbStrip = (files, stripEl, iconEl, labelEl) => {
    const list = Array.from(files || []).slice(0, 3);
    if (list.length === 0) return [];
    labelEl.textContent = `${list.length} photo(s) sélectionnée(s)`;
    stripEl.innerHTML = '';
    stripEl.classList.remove('hidden');
    iconEl.classList.add('hidden');
    list.forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = document.createElement('img');
        img.src = reader.result;
        stripEl.appendChild(img);
      };
      reader.readAsDataURL(file);
    });
    return list;
  };
  const handlePreviewFiles = (files) => {
    state.selectedPreviewImages = renderThumbStrip(files, el('previewThumbsStrip'), el('previewDropIcon'), el('previewDropLabel'));
  };
  pdz.addEventListener('click', () => previewInput.click());
  pdz.addEventListener('dragover', (e) => { e.preventDefault(); pdz.classList.add('dragover'); });
  pdz.addEventListener('dragleave', () => pdz.classList.remove('dragover'));
  pdz.addEventListener('drop', (e) => {
    e.preventDefault();
    pdz.classList.remove('dragover');
    handlePreviewFiles(e.dataTransfer.files);
  });
  previewInput.addEventListener('change', () => handlePreviewFiles(previewInput.files));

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
    state.selectedPreviewImages.forEach((img) => fd.append('previewImages', img));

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
          state.selectedPreviewImages = [];
          el('dropzoneLabel').textContent = 'Archive .zip ou fichier .rpf';
          el('dropzoneSub').textContent = 'Dézippé auto (ou .rpf direct dans Mods)';
          el('previewDropLabel').textContent = 'Photos d\'aperçu (max 3)';
          el('previewThumbsStrip').classList.add('hidden');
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

  // --- USER "MES PACKS" HANDLERS ---
  const myDz = el('myPackDropzone');
  const myFileIn = el('myPackFile');
  const handleMyFile = (file) => {
    if (!file) return;
    state.mySelectedFile = file;
    el('myDropzoneLabel').textContent = `Fichier : ${file.name}`;
    el('myDropzoneSub').textContent = `${(file.size / 1048576).toFixed(2)} Mo`;
  };
  myDz.addEventListener('click', () => myFileIn.click());
  myDz.addEventListener('dragover', (e) => { e.preventDefault(); myDz.classList.add('dragover'); });
  myDz.addEventListener('dragleave', () => myDz.classList.remove('dragover'));
  myDz.addEventListener('drop', (e) => { e.preventDefault(); myDz.classList.remove('dragover'); handleMyFile(e.dataTransfer.files[0]); });
  myFileIn.addEventListener('change', () => handleMyFile(myFileIn.files[0]));

  const myPdz = el('myPreviewDropzone');
  const myPrevIn = el('myPreviewImages');
  const handleMyPreviews = (files) => {
    state.mySelectedPreviewImages = renderThumbStrip(files, el('myPreviewThumbsStrip'), el('myPreviewDropIcon'), el('myPreviewDropLabel'));
  };
  myPdz.addEventListener('click', () => myPrevIn.click());
  myPdz.addEventListener('dragover', (e) => { e.preventDefault(); myPdz.classList.add('dragover'); });
  myPdz.addEventListener('dragleave', () => myPdz.classList.remove('dragover'));
  myPdz.addEventListener('drop', (e) => { e.preventDefault(); myPdz.classList.remove('dragover'); handleMyPreviews(e.dataTransfer.files); });
  myPrevIn.addEventListener('change', () => handleMyPreviews(myPrevIn.files));

  el('myPackUploadForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const submitMode = e.submitter?.getAttribute('data-submit-mode') || 'pending';
    const fb = el('myUploadFeedback');
    fb.classList.add('hidden');
    if (!state.mySelectedFile) {
      return setFeedback(fb, 'Importe d’abord ton archive (.rar / .zip / .rpf).', 'error');
    }

    const fd = new FormData();
    fd.append('name', el('myPackName').value.trim());
    fd.append('version', el('myPackVersion').value.trim() || 'v1.0');
    fd.append('description', el('myPackDesc').value.trim());
    fd.append('hasMods', el('myOptHasMods').checked ? 'true' : 'false');
    fd.append('hasData', el('myOptHasData').checked ? 'true' : 'false');
    fd.append('hasReshade', el('myOptHasReshade').checked ? 'true' : 'false');
    fd.append('submitNow', submitMode === 'pending' ? 'true' : 'false');
    fd.append('packFile', state.mySelectedFile);
    state.mySelectedPreviewImages.forEach((img) => fd.append('previewImages', img));

    const progWrap = el('myUploadProgressWrap');
    const progBar = el('myUploadProgressBar');
    progWrap.classList.remove('hidden');
    progBar.style.width = '0%';

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/my-packs');
    xhr.withCredentials = true;
    if (state.token) xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) progBar.style.width = `${Math.round((ev.loaded / ev.total) * 100)}%`;
    };
    xhr.onload = async () => {
      try {
        const res = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          setFeedback(fb, submitMode === 'pending'
            ? `Demande envoyée aux admins pour "${res.pack.name}" !`
            : `Pack "${res.pack.name}" enregistré dans Mes Packs.`, 'success');
          el('myPackUploadForm').reset();
          el('myPackVersion').value = 'v1.0';
          el('myOptHasMods').checked = true;
          state.mySelectedFile = null;
          state.mySelectedPreviewImages = [];
          el('myDropzoneLabel').textContent = 'Archive .rar / .zip ou .rpf';
          el('myDropzoneSub').textContent = 'Clique ou glisse ton pack ici';
          el('myPreviewDropLabel').textContent = 'Screenshots en jeu (max 3)';
          el('myPreviewThumbsStrip').classList.add('hidden');
          el('myPreviewDropIcon').classList.remove('hidden');
          await loadMyPacks();
        } else {
          setFeedback(fb, res.error || 'Erreur lors de l’import.', 'error');
        }
      } catch {
        setFeedback(fb, 'Réponse serveur invalide.', 'error');
      }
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
