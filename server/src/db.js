const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');
const { hashPassword } = require('./auth');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_JSON_PATH = path.join(DATA_DIR, 'db.json');

let pool = null;

function usePostgres() {
  return Boolean(process.env.DATABASE_URL);
}

function getLocalStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_JSON_PATH)) {
    fs.writeFileSync(DB_JSON_PATH, JSON.stringify({ users: [], packs: [], licenseKeys: [] }, null, 2));
  }
  const parsed = JSON.parse(fs.readFileSync(DB_JSON_PATH, 'utf8'));
  if (!Array.isArray(parsed.licenseKeys)) parsed.licenseKeys = [];
  return parsed;
}

function saveLocalStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_JSON_PATH, JSON.stringify(store, null, 2));
}

function parsePreviewImages(row) {
  const raw = row.preview_images ?? row.previewImages;
  let arr = [];
  if (Array.isArray(raw)) {
    arr = raw.filter(Boolean);
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed.filter(Boolean);
    } catch {}
  }
  const single = row.preview_image_path || row.previewImagePath;
  if (arr.length === 0 && single) arr = [single];
  return arr;
}

function formatPack(row) {
  const hasMods = Boolean(row.has_mods ?? row.hasMods ?? row.delete_current_mods ?? row.deleteCurrentMods);
  const hasData = Boolean(row.has_data ?? row.hasData ?? row.replace_data ?? row.replaceData);
  const hasReshade = Boolean(row.has_reshade ?? row.hasReshade ?? row.install_reshade ?? row.installReshade);
  const previewImages = parsePreviewImages(row);

  return {
    id: row.id,
    name: row.name,
    version: row.version || 'v1.0',
    category: row.category || 'pack-opti',
    description: row.description || '',
    sizeLabel: row.size_label || row.sizeLabel || '—',
    fileName: row.file_name || row.fileName || null,
    filePath: row.file_path || row.filePath || null,
    fileSize: Number(row.file_size || row.fileSize || 0),
    previewImagePath: previewImages[0] || null,
    previewImages,
    hasPreviewImage: previewImages.length > 0,
    accentColor: row.accent_color || row.accentColor || '#e53935',
    hasMods,
    hasData,
    hasReshade,
    // Compatibility aliases
    deleteCurrentMods: hasMods,
    replaceData: hasData,
    installReshade: hasReshade,
    downloads: Number(row.downloads || 0),
    status: row.status || 'approved',
    authorId: row.author_id || row.authorId || null,
    adminNote: row.admin_note || row.adminNote || '',
    createdBy: row.created_by || row.createdBy || 'Mikaz',
    createdAt: row.created_at || row.createdAt,
  };
}

const STARTER_PACKS = [
  {
    id: 'pack-quantum-pvp',
    name: 'Mikaz Opti v2.4',
    version: 'v2.4',
    category: 'pack-opti',
    description: 'Pack optimisé ultra fluide avec ciel personnalisé, data optimisé et preset .ini lumineux.',
    sizeLabel: '1.24 Go',
    accentColor: '#e53935',
    hasMods: true,
    hasData: true,
    hasReshade: true,
    downloads: 142,
  },
  {
    id: 'pack-nocturne-rp',
    name: 'Mikaz Neige Winter',
    version: 'v1.8',
    category: 'pack-neige',
    description: 'Ambiance neige & fêtes avec shaders doux et preset ReShade .ini sans perte de FPS.',
    sizeLabel: '2.10 Go',
    accentColor: '#c62828',
    hasMods: true,
    hasData: true,
    hasReshade: true,
    downloads: 89,
  },
  {
    id: 'pack-fps-boost',
    name: 'Routes & Ciel Propre',
    version: 'v3.0',
    category: 'mods',
    description: 'Pack de mods propre installé directement dans le dossier FiveM.app\\mods.',
    sizeLabel: '480 Mo',
    accentColor: '#f59e0b',
    hasMods: true,
    hasData: false,
    hasReshade: false,
    downloads: 314,
  },
];

async function initDb() {
  const adminUsername = (process.env.ADMIN_USERNAME || 'Mikaz').trim();
  const adminPassword = process.env.ADMIN_PASSWORD || 'MikazFivePack#2026';

  if (usePostgres()) {
    const dbUrl = process.env.DATABASE_URL;
    const isInternal = dbUrl.includes('.railway.internal');
    pool = new Pool({
      connectionString: dbUrl,
      ssl: isInternal ? false : { rejectUnauthorized: false },
    });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        discord_id TEXT,
        discord_username TEXT,
        discord_avatar TEXT,
        opti_unlocked BOOLEAN NOT NULL DEFAULT FALSE,
        unlocked_via TEXT,
        pc_id TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_id TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_username TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS discord_avatar TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS opti_unlocked BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS unlocked_via TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS pc_id TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT FALSE;

      CREATE TABLE IF NOT EXISTS pack_likes (
        pack_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (pack_id, user_id)
      );

      CREATE TABLE IF NOT EXISTS license_keys (
        key_code TEXT PRIMARY KEY,
        pc_id TEXT,
        note TEXT DEFAULT '',
        used_by TEXT,
        used_at TIMESTAMPTZ,
        created_by TEXT NOT NULL DEFAULT 'Mikaz',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS packs (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version TEXT NOT NULL DEFAULT 'v1.0',
        category TEXT NOT NULL DEFAULT 'PvP',
        description TEXT NOT NULL DEFAULT '',
        size_label TEXT NOT NULL DEFAULT '—',
        file_name TEXT,
        file_path TEXT,
        file_size BIGINT NOT NULL DEFAULT 0,
        accent_color TEXT NOT NULL DEFAULT '#e53935',
        has_mods BOOLEAN NOT NULL DEFAULT FALSE,
        has_data BOOLEAN NOT NULL DEFAULT FALSE,
        has_reshade BOOLEAN NOT NULL DEFAULT FALSE,
        delete_current_mods BOOLEAN NOT NULL DEFAULT FALSE,
        replace_data BOOLEAN NOT NULL DEFAULT FALSE,
        install_reshade BOOLEAN NOT NULL DEFAULT FALSE,
        downloads INTEGER NOT NULL DEFAULT 0,
        created_by TEXT NOT NULL DEFAULT 'Admin',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'pack-opti';
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS preview_image_path TEXT;
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS preview_images TEXT;
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS has_mods BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS has_data BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS has_reshade BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved';
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS author_id TEXT;
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS admin_note TEXT;
    `);

    // Migrate deprecated categories (PvP, Roleplay, FPS, blood-fx, hud, mods-realiste) to the 6 clean categories
    await pool.query(`
      UPDATE packs SET category = 'pack-opti'
      WHERE category IN ('PvP', 'Roleplay', 'FPS', 'Graphique', '');
      UPDATE packs SET category = 'mods'
      WHERE category IN ('mods-realiste', 'blood-fx', 'hud');
    `);

    const existingAdmin = await pool.query(
      'SELECT id FROM users WHERE LOWER(username) = LOWER($1)',
      [adminUsername]
    );
    if (existingAdmin.rows.length === 0) {
      await pool.query(
        'INSERT INTO users (id, username, display_name, password_hash, role) VALUES ($1, $2, $3, $4, $5)',
        [crypto.randomUUID(), adminUsername.toLowerCase(), adminUsername, hashPassword(adminPassword), 'admin']
      );
    }

    const packCount = await pool.query('SELECT COUNT(*)::int AS cnt FROM packs');
    if (packCount.rows[0].cnt === 0) {
      for (const p of STARTER_PACKS) {
        await pool.query(
          `INSERT INTO packs (id, name, version, category, description, size_label, accent_color, has_mods, has_data, has_reshade, delete_current_mods, replace_data, install_reshade, downloads, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$8,$9,$10,$11,$12)`,
          [p.id, p.name, p.version, p.category, p.description, p.sizeLabel, p.accentColor, p.hasMods, p.hasData, p.hasReshade, p.downloads, adminUsername]
        );
      }
    }
  } else {
    const store = getLocalStore();
    if (!store.users.some((u) => u.username.toLowerCase() === adminUsername.toLowerCase())) {
      store.users.push({
        id: crypto.randomUUID(),
        username: adminUsername.toLowerCase(),
        displayName: adminUsername,
        passwordHash: hashPassword(adminPassword),
        role: 'admin',
        createdAt: new Date().toISOString(),
      });
    }
    if (store.packs.length === 0) {
      for (const p of STARTER_PACKS) {
        store.packs.push({
          ...p,
          fileName: null,
          filePath: null,
          fileSize: 0,
          createdBy: adminUsername,
          createdAt: new Date().toISOString(),
        });
      }
    }
    saveLocalStore(store);
  }
}

async function findUserByUsername(username) {
  const normalized = username.trim().toLowerCase();
  if (usePostgres()) {
    const res = await pool.query('SELECT * FROM users WHERE LOWER(username) = $1 LIMIT 1', [normalized]);
    if (!res.rows[0]) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      passwordHash: r.password_hash,
      role: r.role,
      discordId: r.discord_id || null,
      discordUsername: r.discord_username || null,
      discordAvatar: r.discord_avatar || null,
      optiUnlocked: Boolean(r.opti_unlocked) || r.role === 'admin',
      unlockedVia: r.unlocked_via || null,
      pcId: r.pc_id || null,
      createdAt: r.created_at,
    };
  }
  const store = getLocalStore();
  const u = store.users.find((x) => x.username.toLowerCase() === normalized);
  if (!u) return null;
  return { ...u, optiUnlocked: Boolean(u.optiUnlocked) || u.role === 'admin' };
}

async function findUserById(id) {
  if (usePostgres()) {
    const res = await pool.query('SELECT * FROM users WHERE id = $1 LIMIT 1', [id]);
    if (!res.rows[0]) return null;
    const r = res.rows[0];
    return {
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      role: r.role,
      discordId: r.discord_id || null,
      discordUsername: r.discord_username || null,
      discordAvatar: r.discord_avatar || null,
      optiUnlocked: Boolean(r.opti_unlocked) || r.role === 'admin',
      unlockedVia: r.unlocked_via || null,
      pcId: r.pc_id || null,
      createdAt: r.created_at,
    };
  }
  const store = getLocalStore();
  const u = store.users.find((x) => x.id === id);
  if (!u) return null;
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    discordId: u.discordId || null,
    discordUsername: u.discordUsername || null,
    discordAvatar: u.discordAvatar || null,
    optiUnlocked: Boolean(u.optiUnlocked) || u.role === 'admin',
    unlockedVia: u.unlockedVia || null,
    pcId: u.pcId || null,
    createdAt: u.createdAt,
  };
}

async function updateUserDiscord(userId, { discordId, discordUsername, discordAvatar, optiUnlocked, unlockedVia }) {
  if (usePostgres()) {
    await pool.query(
      `UPDATE users SET discord_id = $2, discord_username = $3, discord_avatar = $4,
       opti_unlocked = CASE WHEN $5 THEN TRUE ELSE opti_unlocked END,
       unlocked_via = COALESCE($6, unlocked_via)
       WHERE id = $1`,
      [userId, discordId, discordUsername, discordAvatar, Boolean(optiUnlocked), unlockedVia || null]
    );
    return findUserById(userId);
  }
  const store = getLocalStore();
  const u = store.users.find((x) => x.id === userId);
  if (u) {
    u.discordId = discordId;
    u.discordUsername = discordUsername;
    u.discordAvatar = discordAvatar;
    if (optiUnlocked) {
      u.optiUnlocked = true;
      u.unlockedVia = unlockedVia || 'discord';
    }
    saveLocalStore(store);
  }
  return findUserById(userId);
}

async function setUserOptiUnlocked(userId, unlockedVia, pcId) {
  if (usePostgres()) {
    await pool.query(
      `UPDATE users SET opti_unlocked = TRUE, unlocked_via = $2, pc_id = COALESCE($3, pc_id) WHERE id = $1`,
      [userId, unlockedVia, pcId || null]
    );
    return findUserById(userId);
  }
  const store = getLocalStore();
  const u = store.users.find((x) => x.id === userId);
  if (u) {
    u.optiUnlocked = true;
    u.unlockedVia = unlockedVia;
    if (pcId) u.pcId = pcId;
    saveLocalStore(store);
  }
  return findUserById(userId);
}

async function createLicenseKey({ pcId, note, createdBy }) {
  const seg = () => crypto.randomBytes(2).toString('hex').toUpperCase();
  const keyCode = `MIKAZ-${seg()}-${seg()}-${seg()}-${seg()}`;
  const cleanPc = (pcId || '').trim().toUpperCase() || null;

  if (usePostgres()) {
    const res = await pool.query(
      `INSERT INTO license_keys (key_code, pc_id, note, created_by) VALUES ($1,$2,$3,$4) RETURNING *`,
      [keyCode, cleanPc, note || '', createdBy || 'Mikaz']
    );
    const r = res.rows[0];
    return { keyCode: r.key_code, pcId: r.pc_id, note: r.note, usedBy: r.used_by, usedAt: r.used_at, createdAt: r.created_at };
  }
  const store = getLocalStore();
  const row = { keyCode, pcId: cleanPc, note: note || '', usedBy: null, usedAt: null, createdBy: createdBy || 'Mikaz', createdAt: new Date().toISOString() };
  store.licenseKeys.push(row);
  saveLocalStore(store);
  return row;
}

async function listLicenseKeys() {
  if (usePostgres()) {
    const res = await pool.query('SELECT * FROM license_keys ORDER BY created_at DESC LIMIT 50');
    return res.rows.map((r) => ({
      keyCode: r.key_code,
      pcId: r.pc_id,
      note: r.note,
      usedBy: r.used_by,
      usedAt: r.used_at,
      createdAt: r.created_at,
    }));
  }
  const store = getLocalStore();
  return [...store.licenseKeys].reverse().slice(0, 50);
}

async function redeemLicenseKey(keyCode, userId, username, pcId) {
  const normalizedKey = (keyCode || '').trim().toUpperCase();
  const cleanPc = (pcId || '').trim().toUpperCase();

  if (usePostgres()) {
    const res = await pool.query('SELECT * FROM license_keys WHERE UPPER(key_code) = $1 LIMIT 1', [normalizedKey]);
    const k = res.rows[0];
    if (!k) return { error: 'Clé introuvable ou invalide.' };
    if (k.used_by && k.used_by !== username) return { error: 'Cette clé a déjà été utilisée par un autre compte.' };
    if (k.pc_id && cleanPc && k.pc_id !== cleanPc) return { error: `Clé liée à un autre PC (${k.pc_id}).` };
    await pool.query('UPDATE license_keys SET used_by = $2, used_at = NOW() WHERE key_code = $1', [k.key_code, username]);
    const user = await setUserOptiUnlocked(userId, 'key', cleanPc);
    return { ok: true, user };
  }
  const store = getLocalStore();
  const k = store.licenseKeys.find((x) => x.keyCode.toUpperCase() === normalizedKey);
  if (!k) return { error: 'Clé introuvable ou invalide.' };
  if (k.usedBy && k.usedBy !== username) return { error: 'Cette clé a déjà été utilisée par un autre compte.' };
  if (k.pcId && cleanPc && k.pcId !== cleanPc) return { error: `Clé liée à un autre PC (${k.pcId}).` };
  k.usedBy = username;
  k.usedAt = new Date().toISOString();
  saveLocalStore(store);
  const user = await setUserOptiUnlocked(userId, 'key', cleanPc);
  return { ok: true, user };
}

async function createUser(username, password) {
  const displayName = username.trim();
  const normalized = displayName.toLowerCase();
  const id = crypto.randomUUID();
  const passwordHash = hashPassword(password);
  const role = 'user';

  if (usePostgres()) {
    const res = await pool.query(
      'INSERT INTO users (id, username, display_name, password_hash, role) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [id, normalized, displayName, passwordHash, role]
    );
    const r = res.rows[0];
    return { id: r.id, username: r.username, displayName: r.display_name, role: r.role, createdAt: r.created_at };
  }
  const store = getLocalStore();
  const user = { id, username: normalized, displayName, passwordHash, role, createdAt: new Date().toISOString() };
  store.users.push(user);
  saveLocalStore(store);
  return { id: user.id, username: user.username, displayName: user.displayName, role: user.role, createdAt: user.createdAt };
}

async function listPacks({ includeAll = false, status = null, authorId = null, viewerId = null } = {}) {
  if (usePostgres()) {
    const conds = [];
    const params = [];
    if (!includeAll && !status && !authorId) {
      conds.push(`COALESCE(p.status, 'approved') = 'approved'`);
    }
    if (status) {
      params.push(status);
      conds.push(`COALESCE(p.status, 'approved') = $${params.length}`);
    }
    if (authorId) {
      params.push(authorId);
      conds.push(`p.author_id = $${params.length}`);
    }
    let viewerParam = 'NULL';
    if (viewerId) {
      params.push(viewerId);
      viewerParam = `$${params.length}`;
    }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const res = await pool.query(`
      SELECT p.*,
        COALESCE(u.verified, FALSE) OR LOWER(p.created_by) = 'mikaz' AS author_verified,
        (SELECT COUNT(*)::int FROM pack_likes pl WHERE pl.pack_id = p.id) AS likes_count,
        CASE WHEN ${viewerParam}::text IS NOT NULL
          THEN EXISTS(SELECT 1 FROM pack_likes pl WHERE pl.pack_id = p.id AND pl.user_id = ${viewerParam})
          ELSE FALSE END AS liked_by_me
      FROM packs p
      LEFT JOIN users u ON u.id = p.author_id OR LOWER(u.username) = LOWER(p.created_by)
      ${where}
      ORDER BY p.created_at DESC
    `, params);
    return res.rows.map((r) => ({
      ...formatPack(r),
      likesCount: Number(r.likes_count || 0),
      likedByMe: Boolean(r.liked_by_me),
      authorVerified: Boolean(r.author_verified),
    }));
  }
  const store = getLocalStore();
  const likes = Array.isArray(store.likes) ? store.likes : [];
  return [...store.packs]
    .filter((p) => {
      const st = p.status || 'approved';
      if (!includeAll && !status && !authorId && st !== 'approved') return false;
      if (status && st !== status) return false;
      if (authorId && p.authorId !== authorId) return false;
      return true;
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((p) => {
      const u = store.users.find((x) => x.id === p.authorId || x.username.toLowerCase() === (p.createdBy || '').toLowerCase());
      const pLikes = likes.filter((l) => l.packId === p.id);
      return {
        ...formatPack(p),
        likesCount: pLikes.length,
        likedByMe: viewerId ? pLikes.some((l) => l.userId === viewerId) : false,
        authorVerified: Boolean(u?.verified) || (p.createdBy || '').toLowerCase() === 'mikaz',
      };
    });
}

async function getPackById(id) {
  if (usePostgres()) {
    const res = await pool.query('SELECT * FROM packs WHERE id = $1 LIMIT 1', [id]);
    return res.rows[0] ? formatPack(res.rows[0]) : null;
  }
  const store = getLocalStore();
  const found = store.packs.find((p) => p.id === id);
  return found ? formatPack(found) : null;
}

async function createPack(packInput) {
  const id = 'pack-' + crypto.randomBytes(6).toString('hex');
  const hasMods = Boolean(packInput.hasMods);
  const hasData = Boolean(packInput.hasData);
  const hasReshade = Boolean(packInput.hasReshade);
  const previewImages = Array.isArray(packInput.previewImages)
    ? packInput.previewImages.filter(Boolean)
    : (packInput.previewImagePath ? [packInput.previewImagePath] : []);
  const status = packInput.status || 'approved';

  if (usePostgres()) {
    const res = await pool.query(
      `INSERT INTO packs (id, name, version, category, description, size_label, file_name, file_path, file_size, preview_image_path, preview_images, accent_color, has_mods, has_data, has_reshade, delete_current_mods, replace_data, install_reshade, status, author_id, admin_note, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
      [
        id,
        packInput.name,
        packInput.version || 'v1.0',
        packInput.category || 'pack-opti',
        packInput.description || '',
        packInput.sizeLabel || '—',
        packInput.fileName || null,
        packInput.filePath || null,
        packInput.fileSize || 0,
        previewImages[0] || null,
        JSON.stringify(previewImages),
        packInput.accentColor || '#e53935',
        hasMods,
        hasData,
        hasReshade,
        status,
        packInput.authorId || null,
        packInput.adminNote || '',
        packInput.createdBy || 'Mikaz',
      ]
    );
    return formatPack(res.rows[0]);
  }
  const store = getLocalStore();
  const pack = {
    id,
    name: packInput.name,
    version: packInput.version || 'v1.0',
    category: packInput.category || 'pack-opti',
    description: packInput.description || '',
    sizeLabel: packInput.sizeLabel || '—',
    fileName: packInput.fileName || null,
    filePath: packInput.filePath || null,
    fileSize: packInput.fileSize || 0,
    previewImagePath: previewImages[0] || null,
    previewImages,
    accentColor: packInput.accentColor || '#e53935',
    hasMods,
    hasData,
    hasReshade,
    downloads: 0,
    status,
    authorId: packInput.authorId || null,
    adminNote: packInput.adminNote || '',
    createdBy: packInput.createdBy || 'Mikaz',
    createdAt: new Date().toISOString(),
  };
  store.packs.push(pack);
  saveLocalStore(store);
  return formatPack(pack);
}

async function updatePack(id, updates) {
  if (usePostgres()) {
    const cur = await getPackById(id);
    if (!cur) return null;
    const nextImages = updates.previewImages !== undefined ? updates.previewImages : cur.previewImages;
    const nextMods = updates.hasMods !== undefined ? Boolean(updates.hasMods) : cur.hasMods;
    const nextData = updates.hasData !== undefined ? Boolean(updates.hasData) : cur.hasData;
    const nextReshade = updates.hasReshade !== undefined ? Boolean(updates.hasReshade) : cur.hasReshade;

    const res = await pool.query(
      `UPDATE packs SET
         name = $2,
         version = $3,
         category = $4,
         description = $5,
         size_label = $6,
         file_name = $7,
         file_path = $8,
         file_size = $9,
         preview_image_path = $10,
         preview_images = $11,
         has_mods = $12,
         has_data = $13,
         has_reshade = $14,
         delete_current_mods = $12,
         replace_data = $13,
         install_reshade = $14,
         status = $15,
         admin_note = $16
       WHERE id = $1 RETURNING *`,
      [
        id,
        updates.name !== undefined ? updates.name : cur.name,
        updates.version !== undefined ? updates.version : cur.version,
        updates.category !== undefined ? updates.category : cur.category,
        updates.description !== undefined ? updates.description : cur.description,
        updates.sizeLabel !== undefined ? updates.sizeLabel : cur.sizeLabel,
        updates.fileName !== undefined ? updates.fileName : cur.fileName,
        updates.filePath !== undefined ? updates.filePath : cur.filePath,
        updates.fileSize !== undefined ? updates.fileSize : cur.fileSize,
        nextImages[0] || null,
        JSON.stringify(nextImages),
        nextMods,
        nextData,
        nextReshade,
        updates.status !== undefined ? updates.status : cur.status,
        updates.adminNote !== undefined ? updates.adminNote : cur.adminNote,
      ]
    );
    return res.rows[0] ? formatPack(res.rows[0]) : null;
  }
  const store = getLocalStore();
  const p = store.packs.find((x) => x.id === id);
  if (!p) return null;
  Object.assign(p, updates);
  if (Array.isArray(updates.previewImages)) {
    p.previewImagePath = updates.previewImages[0] || null;
  }
  saveLocalStore(store);
  return formatPack(p);
}

async function incrementPackDownloads(id) {
  if (usePostgres()) {
    await pool.query('UPDATE packs SET downloads = downloads + 1 WHERE id = $1', [id]);
    return;
  }
  const store = getLocalStore();
  const p = store.packs.find((x) => x.id === id);
  if (p) {
    p.downloads = (p.downloads || 0) + 1;
    saveLocalStore(store);
  }
}

async function deletePack(id) {
  if (usePostgres()) {
    const res = await pool.query('DELETE FROM packs WHERE id = $1 RETURNING *', [id]);
    return res.rows[0] ? formatPack(res.rows[0]) : null;
  }
  const store = getLocalStore();
  const idx = store.packs.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  const [removed] = store.packs.splice(idx, 1);
  saveLocalStore(store);
  return formatPack(removed);
}

async function updateUserRole(userId, role) {
  const safeRole = role === 'admin' ? 'admin' : 'user';
  if (usePostgres()) {
    const res = await pool.query(
      'UPDATE users SET role = $2 WHERE id = $1 RETURNING id, username, display_name, role, created_at',
      [userId, safeRole]
    );
    if (!res.rows[0]) return null;
    const u = res.rows[0];
    return { id: u.id, username: u.username, displayName: u.display_name, role: u.role, createdAt: u.created_at };
  }
  const store = getLocalStore();
  const u = store.users.find((x) => x.id === userId);
  if (!u) return null;
  u.role = safeRole;
  saveLocalStore(store);
  return { id: u.id, username: u.username, displayName: u.displayName, role: u.role, createdAt: u.createdAt };
}

async function togglePackLike(packId, userId) {
  if (usePostgres()) {
    const exists = await pool.query('SELECT 1 FROM pack_likes WHERE pack_id = $1 AND user_id = $2', [packId, userId]);
    let liked = false;
    if (exists.rows.length > 0) {
      await pool.query('DELETE FROM pack_likes WHERE pack_id = $1 AND user_id = $2', [packId, userId]);
      liked = false;
    } else {
      await pool.query('INSERT INTO pack_likes (pack_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [packId, userId]);
      liked = true;
    }
    const cnt = await pool.query('SELECT COUNT(*)::int AS c FROM pack_likes WHERE pack_id = $1', [packId]);
    return { liked, likesCount: cnt.rows[0].c };
  }
  const store = getLocalStore();
  if (!Array.isArray(store.likes)) store.likes = [];
  const idx = store.likes.findIndex((l) => l.packId === packId && l.userId === userId);
  let liked = false;
  if (idx >= 0) {
    store.likes.splice(idx, 1);
  } else {
    store.likes.push({ packId, userId, createdAt: new Date().toISOString() });
    liked = true;
  }
  saveLocalStore(store);
  return { liked, likesCount: store.likes.filter((l) => l.packId === packId).length };
}

async function updateUserVerified(userId, verified) {
  const val = Boolean(verified);
  if (usePostgres()) {
    const res = await pool.query(
      'UPDATE users SET verified = $2 WHERE id = $1 RETURNING id, username, display_name, role, verified, created_at',
      [userId, val]
    );
    if (!res.rows[0]) return null;
    const u = res.rows[0];
    return { id: u.id, username: u.username, displayName: u.display_name, role: u.role, verified: Boolean(u.verified), createdAt: u.created_at };
  }
  const store = getLocalStore();
  const u = store.users.find((x) => x.id === userId);
  if (!u) return null;
  u.verified = val;
  saveLocalStore(store);
  return { id: u.id, username: u.username, displayName: u.displayName, role: u.role, verified: Boolean(u.verified), createdAt: u.createdAt };
}

async function getCreatorProfile(username, viewerId = null) {
  const norm = String(username || '').trim().toLowerCase();
  const allPacks = await listPacks({ viewerId });
  const creatorPacks = allPacks.filter((p) => (p.createdBy || '').toLowerCase() === norm);
  const user = await findUserByUsername(norm);
  if (!user && creatorPacks.length === 0) return null;

  let verified = norm === 'mikaz';
  if (usePostgres() && user) {
    const vRes = await pool.query('SELECT verified FROM users WHERE id = $1', [user.id]);
    verified = verified || Boolean(vRes.rows[0]?.verified);
  } else if (user) {
    verified = verified || Boolean(user.verified);
  }

  return {
    username: user ? user.username : norm,
    displayName: user ? user.displayName : (creatorPacks[0]?.createdBy || username),
    role: user ? user.role : 'user',
    verified,
    packCount: creatorPacks.length,
    totalDownloads: creatorPacks.reduce((s, p) => s + (p.downloads || 0), 0),
    totalLikes: creatorPacks.reduce((s, p) => s + (p.likesCount || 0), 0),
    packs: creatorPacks,
  };
}

async function getLeaderboard(viewerId = null) {
  const packs = await listPacks({ viewerId });
  const topPacksByLikes = [...packs]
    .sort((a, b) => (b.likesCount - a.likesCount) || (b.downloads - a.downloads))
    .slice(0, 20);
  const topPacksByDownloads = [...packs]
    .sort((a, b) => (b.downloads - a.downloads) || (b.likesCount - a.likesCount))
    .slice(0, 20);
  const trendingPacks = [...packs]
    .sort((a, b) => ((b.likesCount * 4 + b.downloads) - (a.likesCount * 4 + a.downloads)))
    .slice(0, 20);

  const creatorsMap = new Map();
  for (const p of packs) {
    const key = (p.createdBy || 'Mikaz').toLowerCase();
    if (!creatorsMap.has(key)) {
      creatorsMap.set(key, {
        username: key,
        displayName: p.createdBy || 'Mikaz',
        verified: Boolean(p.authorVerified),
        packCount: 0,
        totalDownloads: 0,
        totalLikes: 0,
        score: 0,
      });
    }
    const c = creatorsMap.get(key);
    c.packCount += 1;
    c.totalDownloads += (p.downloads || 0);
    c.totalLikes += (p.likesCount || 0);
    c.verified = c.verified || Boolean(p.authorVerified);
    c.score = c.totalLikes * 5 + c.totalDownloads + c.packCount * 10;
  }
  const topCreators = [...creatorsMap.values()].sort((a, b) => b.score - a.score).slice(0, 20);
  return { topPacksByLikes, topPacksByDownloads, trendingPacks, topCreators };
}

async function getAdminStats() {
  if (usePostgres()) {
    const [uRes, pRes, pendRes, topRes, listRes] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS count FROM users'),
      pool.query("SELECT COUNT(*)::int AS count, COALESCE(SUM(downloads), 0)::int AS total_downloads FROM packs WHERE COALESCE(status, 'approved') = 'approved'"),
      pool.query("SELECT COUNT(*)::int AS count FROM packs WHERE status = 'pending'"),
      pool.query("SELECT id, name, category, version, downloads FROM packs WHERE COALESCE(status, 'approved') = 'approved' ORDER BY downloads DESC LIMIT 5"),
      pool.query('SELECT id, username, display_name, role, COALESCE(verified, FALSE) AS verified, created_at FROM users ORDER BY created_at DESC LIMIT 100'),
    ]);
    return {
      userCount: uRes.rows[0].count,
      packCount: pRes.rows[0].count,
      pendingCount: pendRes.rows[0].count,
      totalDownloads: pRes.rows[0].total_downloads,
      topPacks: topRes.rows,
      users: listRes.rows.map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        role: u.role,
        verified: Boolean(u.verified) || u.username.toLowerCase() === 'mikaz',
        createdAt: u.created_at,
      })),
    };
  }
  const store = getLocalStore();
  const approved = store.packs.filter((p) => (p.status || 'approved') === 'approved');
  const pendingCount = store.packs.filter((p) => p.status === 'pending').length;
  return {
    userCount: store.users.length,
    packCount: approved.length,
    pendingCount,
    totalDownloads: approved.reduce((sum, p) => sum + (p.downloads || 0), 0),
    topPacks: [...approved].sort((a, b) => (b.downloads || 0) - (a.downloads || 0)).slice(0, 5).map((p) => ({
      id: p.id, name: p.name, category: p.category, version: p.version, downloads: p.downloads || 0,
    })),
    users: store.users.slice(-100).reverse().map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      verified: Boolean(u.verified) || u.username.toLowerCase() === 'mikaz',
      createdAt: u.createdAt,
    })),
  };
}

module.exports = {
  initDb,
  usePostgres,
  findUserByUsername,
  findUserById,
  createUser,
  updateUserRole,
  updateUserVerified,
  updateUserDiscord,
  setUserOptiUnlocked,
  createLicenseKey,
  listLicenseKeys,
  redeemLicenseKey,
  listPacks,
  getPackById,
  createPack,
  updatePack,
  togglePackLike,
  getCreatorProfile,
  getLeaderboard,
  incrementPackDownloads,
  deletePack,
  getAdminStats,
};
