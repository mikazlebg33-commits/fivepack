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
    fs.writeFileSync(DB_JSON_PATH, JSON.stringify({ users: [], packs: [] }, null, 2));
  }
  return JSON.parse(fs.readFileSync(DB_JSON_PATH, 'utf8'));
}

function saveLocalStore(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_JSON_PATH, JSON.stringify(store, null, 2));
}

function formatPack(row) {
  const hasMods = Boolean(row.has_mods ?? row.hasMods ?? row.delete_current_mods ?? row.deleteCurrentMods);
  const hasData = Boolean(row.has_data ?? row.hasData ?? row.replace_data ?? row.replaceData);
  const hasReshade = Boolean(row.has_reshade ?? row.hasReshade ?? row.install_reshade ?? row.installReshade);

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
    previewImagePath: row.preview_image_path || row.previewImagePath || null,
    hasPreviewImage: Boolean(row.preview_image_path || row.previewImagePath),
    accentColor: row.accent_color || row.accentColor || '#e53935',
    hasMods,
    hasData,
    hasReshade,
    // Compatibility aliases
    deleteCurrentMods: hasMods,
    replaceData: hasData,
    installReshade: hasReshade,
    downloads: Number(row.downloads || 0),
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
    description: 'Pack optimisé ultra fluide avec ciel personnalisé, routes propres et preset ReShade lumineux.',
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
    description: 'Ambiance neige & fêtes avec shaders doux sans perte de FPS.',
    sizeLabel: '2.10 Go',
    accentColor: '#c62828',
    hasMods: true,
    hasData: false,
    hasReshade: true,
    downloads: 89,
  },
  {
    id: 'pack-fps-boost',
    name: 'Blood FX Crimson',
    version: 'v3.0',
    category: 'blood-fx',
    description: 'Effets Blood FX nets et légers installés directement dans le dossier mods/effects.',
    sizeLabel: '48 Mo',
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
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS has_mods BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS has_data BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE packs ADD COLUMN IF NOT EXISTS has_reshade BOOLEAN NOT NULL DEFAULT FALSE;
    `);

    // Backfill new content columns from legacy flags if needed
    await pool.query(`
      UPDATE packs
      SET has_mods = COALESCE(has_mods, delete_current_mods),
          has_data = COALESCE(has_data, replace_data),
          has_reshade = COALESCE(has_reshade, install_reshade)
      WHERE has_mods = FALSE AND has_data = FALSE AND has_reshade = FALSE
        AND (delete_current_mods = TRUE OR replace_data = TRUE OR install_reshade = TRUE);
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
      createdAt: r.created_at,
    };
  }
  const store = getLocalStore();
  return store.users.find((u) => u.username.toLowerCase() === normalized) || null;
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

async function listPacks() {
  if (usePostgres()) {
    const res = await pool.query('SELECT * FROM packs ORDER BY created_at DESC');
    return res.rows.map(formatPack);
  }
  const store = getLocalStore();
  return [...store.packs].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).map(formatPack);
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

  if (usePostgres()) {
    const res = await pool.query(
      `INSERT INTO packs (id, name, version, category, description, size_label, file_name, file_path, file_size, preview_image_path, accent_color, has_mods, has_data, has_reshade, delete_current_mods, replace_data, install_reshade, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$12,$13,$14,$15) RETURNING *`,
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
        packInput.previewImagePath || null,
        packInput.accentColor || '#e53935',
        hasMods,
        hasData,
        hasReshade,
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
    previewImagePath: packInput.previewImagePath || null,
    accentColor: packInput.accentColor || '#e53935',
    hasMods,
    hasData,
    hasReshade,
    downloads: 0,
    createdBy: packInput.createdBy || 'Mikaz',
    createdAt: new Date().toISOString(),
  };
  store.packs.push(pack);
  saveLocalStore(store);
  return formatPack(pack);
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

async function getAdminStats() {
  if (usePostgres()) {
    const [uRes, pRes, listRes] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS count FROM users'),
      pool.query('SELECT COUNT(*)::int AS count, COALESCE(SUM(downloads), 0)::int AS total_downloads FROM packs'),
      pool.query('SELECT id, username, display_name, role, created_at FROM users ORDER BY created_at DESC LIMIT 30'),
    ]);
    return {
      userCount: uRes.rows[0].count,
      packCount: pRes.rows[0].count,
      totalDownloads: pRes.rows[0].total_downloads,
      users: listRes.rows.map((u) => ({
        id: u.id,
        username: u.username,
        displayName: u.display_name,
        role: u.role,
        createdAt: u.created_at,
      })),
    };
  }
  const store = getLocalStore();
  return {
    userCount: store.users.length,
    packCount: store.packs.length,
    totalDownloads: store.packs.reduce((sum, p) => sum + (p.downloads || 0), 0),
    users: store.users.slice(-30).reverse().map((u) => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      role: u.role,
      createdAt: u.createdAt,
    })),
  };
}

module.exports = {
  initDb,
  usePostgres,
  findUserByUsername,
  createUser,
  listPacks,
  getPackById,
  createPack,
  incrementPackDownloads,
  deletePack,
  getAdminStats,
};
