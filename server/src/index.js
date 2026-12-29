const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const multer = require('multer');

const { verifyPassword, signToken, requireAuth, requireAdmin } = require('./auth');
const db = require('./db');

const PORT = process.env.PORT || 3000;
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'data', 'uploads');
const CLIENT_LATEST_VERSION = process.env.CLIENT_LATEST_VERSION || '4.4.1';
const CLIENT_DOWNLOAD_URL = process.env.CLIENT_DOWNLOAD_URL ||
  'https://github.com/mikazlebg33-commits/fivepack/releases/latest/download/Mikaz.exe';
const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL ||
  'https://discord.com/api/webhooks/1587475568893501542/qVhYxMwM9Ofnl981fBoi8VturVZXpRg9qmC4MSZOM3lfU0oJeGfs2v7JHL434r1WqOlr';

async function sendDiscordWebhook({ title, description, color = 0xe53935, fields = [], url = 'https://mikaz.up.railway.app' }) {
  if (!DISCORD_WEBHOOK_URL) return;
  try {
    await fetch(DISCORD_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Mikaz Packs',
        embeds: [{
          title,
          description,
          url,
          color,
          fields,
          footer: { text: 'Mikaz • mikaz.up.railway.app' },
          timestamp: new Date().toISOString(),
        }],
      }),
    });
  } catch (err) {
    console.error('Discord webhook error:', err.message);
  }
}

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '.zip').slice(0, 12);
    cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 * 1024 },
});

const app = express();

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '1.2 Mo';
  const units = ['o', 'Ko', 'Mo', 'Go'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(idx >= 2 ? 2 : 0)} ${units[idx]}`;
}

function parseBool(v) {
  return v === true || v === 'true' || v === '1' || v === 'on' || v === 'oui';
}

const VALID_CATEGORIES = new Set([
  'pack-opti',
  'pack-alltime',
  'pack-onetime',
  'pack-neige',
  'pack-gf',
  'pack-realiste',
  'pack-communaute',
  'mods',
]);

function normalizeCategory(cat) {
  const c = String(cat || '').trim().toLowerCase();
  if (VALID_CATEGORIES.has(c)) return c;
  if (c.includes('communaut')) return 'pack-communaute';
  if (c.includes('realiste')) return 'pack-realiste';
  if (c.includes('mod') || c === 'blood-fx' || c === 'hud') return 'mods';
  return 'pack-opti';
}

function isRarFile(filePath, origName = '') {
  if ((origName || '').toLowerCase().endsWith('.rar')) return true;
  if ((filePath || '').toLowerCase().endsWith('.rar')) return true;
  try {
    const fd = fs.openSync(filePath, 'r');
    const hdr = Buffer.alloc(4);
    fs.readSync(fd, hdr, 0, 4, 0);
    fs.closeSync(fd);
    return hdr.toString('ascii') === 'Rar!';
  } catch {
    return false;
  }
}

async function convertRarToZip(rarPath, originalName = 'pack.rar') {
  const { createExtractorFromData } = require('node-unrar-js');
  const JSZip = require('jszip');
  const rarBuf = fs.readFileSync(rarPath);
  const ab = rarBuf.buffer.slice(rarBuf.byteOffset, rarBuf.byteOffset + rarBuf.byteLength);
  const extractor = await createExtractorFromData({ data: ab });
  const extracted = extractor.extract();

  const zip = new JSZip();
  const names = [];
  for (const item of extracted.files) {
    if (!item.fileHeader.flags.directory && item.extraction) {
      const entryName = String(item.fileHeader.name || '').replace(/\\/g, '/');
      if (!entryName) continue;
      zip.file(entryName, Buffer.from(item.extraction));
      names.push(entryName.toLowerCase());
    }
  }
  if (names.length === 0) {
    throw new Error('Archive RAR vide ou illisible.');
  }

  const zipPath = rarPath.replace(/\.rar$/i, '') + '-' + crypto.randomBytes(3).toString('hex') + '.zip';
  const zipBuf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 5 },
  });
  fs.writeFileSync(zipPath, zipBuf);
  try { fs.unlinkSync(rarPath); } catch {}

  const zipName = (originalName || 'pack.rar').replace(/\.rar$/i, '') + '.zip';
  return {
    zipPath,
    zipName,
    zipSize: zipBuf.length,
    detected: {
      hasData: names.some((n) => /(^|\/)data(\/|$)/.test(n)),
      hasMods: names.some((n) => /(^|\/)mods(\/|$)/.test(n) || n.endsWith('.rpf')),
      hasReshade: names.some((n) => n.endsWith('.ini') || n.includes('reshade')),
    },
  };
}

// Inspect tail of uploaded .zip file to auto-detect data/, mods/, and *.ini
function inspectZipCentralDirectory(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const readSize = Math.min(stat.size, 262144);
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(readSize);
    fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
    fs.closeSync(fd);

    const names = [];
    for (let i = 0; i < buf.length - 46; i++) {
      if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x01 && buf[i + 3] === 0x02) {
        const nameLen = buf.readUInt16LE(i + 28);
        const extraLen = buf.readUInt16LE(i + 30);
        const cmtLen = buf.readUInt16LE(i + 32);
        if (i + 46 + nameLen <= buf.length) {
          names.push(buf.subarray(i + 46, i + 46 + nameLen).toString('utf8').toLowerCase());
        }
        i += 45 + nameLen + extraLen + cmtLen;
      }
    }
    if (names.length === 0) return null;
    return {
      hasData: names.some((n) => /(^|\/)data(\/|$)/.test(n)),
      hasMods: names.some((n) => /(^|\/)mods(\/|$)/.test(n) || n.endsWith('.rpf')),
      hasReshade: names.some((n) => n.endsWith('.ini') || n.includes('reshade')),
    };
  } catch {
    return null;
  }
}

function buildZipBuffer(files) {
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[i] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };

  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const dataBuf = Buffer.from(f.content, 'utf8');
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function setSessionCookie(res, token) {
  res.cookie('mikaz_session', token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 1000 * 60 * 60 * 24 * 365, // 1 year
    secure: process.env.NODE_ENV === 'production',
  });
}

function previewUrlsFor(pack) {
  const imgs = Array.isArray(pack.previewImages) ? pack.previewImages : [];
  if (imgs.length > 0) {
    return imgs.map((_, idx) => `/api/packs/${pack.id}/preview/${idx}`);
  }
  return pack.hasPreviewImage ? [`/api/packs/${pack.id}/preview/0`] : ['/assets/mikaz-banner.webp'];
}

function previewUrlFor(pack) {
  return previewUrlsFor(pack)[0];
}

function serializePack(p) {
  const { filePath, previewImagePath, previewImages, ...rest } = p;
  const previewUrls = previewUrlsFor(p);
  return {
    ...rest,
    previewUrl: previewUrls[0],
    previewUrls,
    hasArchive: Boolean(filePath),
  };
}

function collectPreviewFiles(filesObj) {
  const out = [];
  if (filesObj?.previewImages) out.push(...filesObj.previewImages);
  if (filesObj?.previewImage) out.push(...filesObj.previewImage);
  return out.slice(0, 3);
}

function cleanupFiles(files) {
  for (const f of files) {
    if (f && f.path && fs.existsSync(f.path)) {
      try { fs.unlinkSync(f.path); } catch {}
    }
  }
}

function unlinkPaths(paths) {
  for (const p of paths || []) {
    if (p && fs.existsSync(p)) {
      try { fs.unlinkSync(p); } catch {}
    }
  }
}

app.set('trust proxy', 1);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, brand: 'Mikaz', database: db.usePostgres() ? 'postgres' : 'local', version: CLIENT_LATEST_VERSION });
});

app.get('/api/client/version', (_req, res) => {
  res.json({
    version: CLIENT_LATEST_VERSION,
    downloadUrl: '/api/client/download',
    directUrl: CLIENT_DOWNLOAD_URL,
    notes: 'Mise à jour automatique, Pack Réaliste, upload .rpf direct et installation FiveM simplifiée.',
  });
});

app.get('/api/client/download', (_req, res) => {
  res.redirect(302, CLIENT_DOWNLOAD_URL);
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || typeof username !== 'string' || !/^[a-zA-Z0-9_-]{3,24}$/.test(username.trim())) {
      return res.status(400).json({ error: 'Le nom d’utilisateur doit contenir 3 à 24 caractères (lettres, chiffres, _ ou -).' });
    }
    if (!password || typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Le mot de passe doit contenir au moins 6 caractères.' });
    }
    const existing = await db.findUserByUsername(username);
    if (existing) {
      return res.status(409).json({ error: 'Ce nom d’utilisateur est déjà pris.' });
    }
    const user = await db.createUser(username, password);
    const token = signToken({ id: user.id, username: user.username, displayName: user.displayName, role: user.role });
    setSessionCookie(res, token);
    res.status(201).json({ token, user });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Erreur lors de la création du compte.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    if (!username || !password) {
      return res.status(400).json({ error: 'Nom d’utilisateur et mot de passe requis.' });
    }
    const user = await db.findUserByUsername(username);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: 'Identifiants invalides.' });
    }
    const safeUser = {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
    };
    const token = signToken(safeUser);
    setSessionCookie(res, token);
    res.json({ token, user: safeUser });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Erreur lors de la connexion.' });
  }
});

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie('mikaz_session', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const safeUser = {
    id: req.user.id,
    username: req.user.username,
    displayName: req.user.displayName,
    role: req.user.role,
  };
  const refreshedToken = signToken(safeUser);
  setSessionCookie(res, refreshedToken);
  res.json({ user: safeUser, token: refreshedToken });
});

app.get('/api/packs/public', async (_req, res) => {
  try {
    const packs = await db.listPacks();
    res.json({
      packs: packs.map((p) => {
        const previewUrls = previewUrlsFor(p);
        return {
          id: p.id,
          name: p.name,
          version: p.version,
          category: p.category,
          description: p.description,
          sizeLabel: p.sizeLabel,
          accentColor: p.accentColor,
          previewUrl: previewUrls[0],
          previewUrls,
          hasMods: p.hasMods,
          hasData: p.hasData,
          hasReshade: p.hasReshade,
          downloads: p.downloads,
          createdBy: p.createdBy,
        };
      }),
    });
  } catch (err) {
    console.error('Public packs error:', err);
    res.status(500).json({ error: 'Impossible de charger les packs.' });
  }
});

app.get('/api/packs', requireAuth, async (req, res) => {
  try {
    const packs = await db.listPacks({ viewerId: req.user.id });
    res.json({ packs: packs.map(serializePack) });
  } catch (err) {
    console.error('Packs list error:', err);
    res.status(500).json({ error: 'Erreur lors de la récupération des packs.' });
  }
});

app.post('/api/packs/:id/like', requireAuth, async (req, res) => {
  try {
    const pack = await db.getPackById(req.params.id);
    if (!pack) return res.status(404).json({ error: 'Pack introuvable.' });
    const result = await db.togglePackLike(pack.id, req.user.id);
    res.json(result);
  } catch (err) {
    console.error('Toggle like error:', err);
    res.status(500).json({ error: 'Erreur lors du vote.' });
  }
});

app.get('/api/leaderboard', requireAuth, async (req, res) => {
  try {
    const lb = await db.getLeaderboard(req.user.id);
    res.json({
      topPacksByLikes: lb.topPacksByLikes.map(serializePack),
      topPacksByDownloads: lb.topPacksByDownloads.map(serializePack),
      trendingPacks: lb.trendingPacks.map(serializePack),
      topCreators: lb.topCreators,
    });
  } catch (err) {
    console.error('Leaderboard error:', err);
    res.status(500).json({ error: 'Erreur chargement du classement.' });
  }
});

app.get('/api/creators/:username', requireAuth, async (req, res) => {
  try {
    const profile = await db.getCreatorProfile(req.params.username, req.user.id);
    if (!profile) return res.status(404).json({ error: 'Créateur introuvable.' });
    res.json({
      ...profile,
      packs: profile.packs.map(serializePack),
    });
  } catch (err) {
    console.error('Creator profile error:', err);
    res.status(500).json({ error: 'Erreur chargement du profil créateur.' });
  }
});

app.get('/api/packs/:id/preview/:idx?', async (req, res) => {
  try {
    const pack = await db.getPackById(req.params.id);
    const idx = Math.max(0, parseInt(req.params.idx || '0', 10) || 0);
    const imgs = pack?.previewImages || [];
    const target = imgs[idx] || pack?.previewImagePath;
    if (target && fs.existsSync(target)) {
      return res.sendFile(path.resolve(target));
    }
    return res.sendFile(path.join(__dirname, '..', 'public', 'assets', 'mikaz-banner.webp'));
  } catch {
    return res.sendFile(path.join(__dirname, '..', 'public', 'assets', 'mikaz-banner.webp'));
  }
});

app.get('/api/packs/:id/download', requireAuth, async (req, res) => {
  try {
    const pack = await db.getPackById(req.params.id);
    if (!pack) {
      return res.status(404).json({ error: 'Pack introuvable.' });
    }
    if (pack.status !== 'approved' && req.user.role !== 'admin' && pack.authorId !== req.user.id) {
      return res.status(403).json({ error: 'Pack en attente de validation.' });
    }
    if (pack.status === 'approved') {
      await db.incrementPackDownloads(pack.id);
    }

    const safeSlug = pack.name.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.zip';
    if (pack.filePath && fs.existsSync(pack.filePath)) {
      if (isRarFile(pack.filePath, pack.fileName || '')) {
        try {
          const conv = await convertRarToZip(pack.filePath, pack.fileName || safeSlug);
          await db.updatePack(pack.id, {
            fileName: conv.zipName,
            filePath: conv.zipPath,
            fileSize: conv.zipSize,
            sizeLabel: formatBytes(conv.zipSize),
            hasMods: pack.hasMods || conv.detected.hasMods,
            hasData: pack.hasData || conv.detected.hasData,
            hasReshade: pack.hasReshade || conv.detected.hasReshade,
          });
          return res.download(conv.zipPath, conv.zipName);
        } catch (convErr) {
          console.error('On-demand RAR->ZIP convert error:', convErr);
        }
      }
      return res.download(pack.filePath, pack.fileName || safeSlug);
    }

    const zipFiles = [
      {
        name: 'mikaz-manifest.json',
        content: JSON.stringify({
          packId: pack.id,
          name: pack.name,
          version: pack.version,
          category: pack.category,
          isPreviewStub: true,
          contents: {
            hasMods: pack.hasMods,
            hasData: pack.hasData,
            hasReshade: pack.hasReshade,
          },
          extractedBy: 'Mikaz.exe',
        }, null, 2),
      },
      {
        name: 'README.txt',
        content: `Mikaz Pack: ${pack.name} (${pack.version})\nContient Mods: ${pack.hasMods ? 'Oui' : 'Non'}\nContient Data: ${pack.hasData ? 'Oui' : 'Non'}\nContient .ini (ReShade): ${pack.hasReshade ? 'Oui' : 'Non'}\nNote: Aucune archive .zip n'a encore été uploadée par l'admin pour ce pack d'aperçu.\n`,
      },
    ];

    const zipBuf = buildZipBuffer(zipFiles);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${safeSlug}"`);
    res.setHeader('Content-Length', zipBuf.length);
    res.send(zipBuf);
  } catch (err) {
    console.error('Download pack error:', err);
    res.status(500).json({ error: 'Erreur lors du téléchargement du pack.' });
  }
});

// --- USER "MES PACKS" & COMMUNITY SUBMISSION ENDPOINTS ---
app.get('/api/my-packs', requireAuth, async (req, res) => {
  try {
    const packs = await db.listPacks({ includeAll: true, authorId: req.user.id });
    res.json({ packs: packs.map(serializePack) });
  } catch (err) {
    console.error('My packs error:', err);
    res.status(500).json({ error: 'Erreur lors du chargement de tes packs.' });
  }
});

app.post('/api/my-packs', requireAuth, upload.fields([
  { name: 'packFile', maxCount: 1 },
  { name: 'previewImages', maxCount: 3 },
  { name: 'previewImage', maxCount: 1 },
]), async (req, res) => {
  const packFile = req.files?.packFile?.[0] || null;
  const previewFiles = collectPreviewFiles(req.files);
  try {
    const body = req.body || {};
    const name = (body.name || '').trim();
    if (!name) {
      cleanupFiles([packFile, ...previewFiles]);
      return res.status(400).json({ error: 'Le nom du pack est obligatoire.' });
    }
    if (!packFile) {
      cleanupFiles(previewFiles);
      return res.status(400).json({ error: 'Tu dois importer ton archive (.zip ou .rar).' });
    }

    let finalPath = packFile.path;
    let finalName = packFile.originalname;
    let fileSize = packFile.size;
    let hasMods = parseBool(body.hasMods);
    let hasData = parseBool(body.hasData);
    let hasReshade = parseBool(body.hasReshade);

    const lowerOrig = (finalName || '').toLowerCase();
    if (lowerOrig.endsWith('.rpf')) {
      hasMods = true;
    } else if (isRarFile(finalPath, finalName)) {
      const conv = await convertRarToZip(finalPath, finalName);
      finalPath = conv.zipPath;
      finalName = conv.zipName;
      fileSize = conv.zipSize;
      hasMods = hasMods || conv.detected.hasMods;
      hasData = hasData || conv.detected.hasData;
      hasReshade = hasReshade || conv.detected.hasReshade;
    } else if (lowerOrig.endsWith('.zip')) {
      const detected = inspectZipCentralDirectory(finalPath);
      if (detected) {
        hasMods = hasMods || detected.hasMods;
        hasData = hasData || detected.hasData;
        hasReshade = hasReshade || detected.hasReshade;
      }
    }
    const sizeLabel = formatBytes(fileSize);

    const submitNow = parseBool(body.submitNow);
    const pack = await db.createPack({
      name,
      version: (body.version || 'v1.0').trim(),
      category: 'pack-communaute',
      description: (body.description || '').trim(),
      sizeLabel,
      fileName: finalName,
      filePath: finalPath,
      fileSize,
      previewImages: previewFiles.map((f) => f.path),
      accentColor: '#e53935',
      hasMods,
      hasData,
      hasReshade,
      status: submitNow ? 'pending' : 'draft',
      authorId: req.user.id,
      createdBy: req.user.displayName || req.user.username,
    });

    if (submitNow) {
      sendDiscordWebhook({
        title: '📩 Nouvelle demande de pack communauté',
        description: `**${pack.name}** (${pack.version}) soumis par **@${pack.createdBy}** est en attente de validation Admin.`,
        color: 0xf59e0b,
        fields: [
          { name: 'Taille', value: pack.sizeLabel || '—', inline: true },
          { name: 'Contenu', value: [pack.hasMods && 'Mods', pack.hasData && 'Data', pack.hasReshade && '.ini'].filter(Boolean).join(', ') || 'Pack', inline: true },
        ],
      });
    }

    res.status(201).json({ pack: serializePack(pack) });
  } catch (err) {
    cleanupFiles([packFile, ...previewFiles]);
    console.error('My pack upload error:', err);
    res.status(500).json({ error: 'Impossible d’importer ton pack.' });
  }
});

app.post('/api/my-packs/:id/submit', requireAuth, async (req, res) => {
  try {
    const pack = await db.getPackById(req.params.id);
    if (!pack || pack.authorId !== req.user.id) {
      return res.status(404).json({ error: 'Pack introuvable.' });
    }
    const updated = await db.updatePack(pack.id, { status: 'pending', adminNote: '' });
    sendDiscordWebhook({
      title: '📩 Nouvelle demande de pack communauté',
      description: `**${updated.name}** (${updated.version}) soumis par **@${updated.createdBy}** est en attente de validation Admin.`,
      color: 0xf59e0b,
      fields: [
        { name: 'Taille', value: updated.sizeLabel || '—', inline: true },
        { name: 'Contenu', value: [updated.hasMods && 'Mods', updated.hasData && 'Data', updated.hasReshade && '.ini'].filter(Boolean).join(', ') || 'Pack', inline: true },
      ],
    });
    res.json({ pack: serializePack(updated) });
  } catch (err) {
    console.error('Submit pack error:', err);
    res.status(500).json({ error: 'Erreur lors de la demande de publication.' });
  }
});

app.delete('/api/my-packs/:id', requireAuth, async (req, res) => {
  try {
    const pack = await db.getPackById(req.params.id);
    if (!pack || (pack.authorId !== req.user.id && req.user.role !== 'admin')) {
      return res.status(404).json({ error: 'Pack introuvable.' });
    }
    const removed = await db.deletePack(pack.id);
    if (removed) {
      unlinkPaths([removed.filePath, ...(removed.previewImages || [])]);
    }
    res.json({ ok: true, id: pack.id });
  } catch (err) {
    console.error('Delete my pack error:', err);
    res.status(500).json({ error: 'Erreur lors de la suppression.' });
  }
});

// --- ADMIN PACKS, SUBMISSIONS & USERS ---
app.post('/api/admin/packs', requireAuth, requireAdmin, upload.fields([
  { name: 'packFile', maxCount: 1 },
  { name: 'previewImages', maxCount: 3 },
  { name: 'previewImage', maxCount: 1 },
]), async (req, res) => {
  const packFile = req.files?.packFile?.[0] || null;
  const previewFiles = collectPreviewFiles(req.files);
  try {
    const body = req.body || {};
    const name = (body.name || '').trim();
    if (!name) {
      cleanupFiles([packFile, ...previewFiles]);
      return res.status(400).json({ error: 'Le nom du pack est obligatoire.' });
    }

    let finalPath = packFile ? packFile.path : null;
    let finalName = packFile ? packFile.originalname : null;
    let fileSize = packFile ? packFile.size : 0;
    const category = normalizeCategory(body.category);

    let hasMods = parseBool(body.hasMods ?? body.deleteCurrentMods);
    let hasData = parseBool(body.hasData ?? body.replaceData);
    let hasReshade = parseBool(body.hasReshade ?? body.installReshade);

    if (packFile) {
      const lowerOrig = (finalName || '').toLowerCase();
      if (lowerOrig.endsWith('.rpf')) {
        hasMods = true;
      } else if (isRarFile(finalPath, finalName)) {
        const conv = await convertRarToZip(finalPath, finalName);
        finalPath = conv.zipPath;
        finalName = conv.zipName;
        fileSize = conv.zipSize;
        hasMods = hasMods || conv.detected.hasMods;
        hasData = hasData || conv.detected.hasData;
        hasReshade = hasReshade || conv.detected.hasReshade;
      } else {
        const detected = inspectZipCentralDirectory(finalPath);
        if (detected) {
          hasMods = hasMods || detected.hasMods;
          hasData = hasData || detected.hasData;
          hasReshade = hasReshade || detected.hasReshade;
        }
      }
    }
    const sizeLabel = (body.sizeLabel || '').trim() || (packFile ? formatBytes(fileSize) : 'Aperçu');
    if (category === 'mods') {
      hasMods = true;
    }

    const pack = await db.createPack({
      name,
      version: (body.version || 'v1.0').trim(),
      category,
      description: (body.description || '').trim(),
      sizeLabel,
      fileName: finalName,
      filePath: finalPath,
      fileSize,
      previewImages: previewFiles.map((f) => f.path),
      accentColor: (body.accentColor || '#e53935').trim(),
      hasMods,
      hasData,
      hasReshade,
      status: 'approved',
      authorId: req.user.id,
      createdBy: req.user.displayName || req.user.username,
    });

    sendDiscordWebhook({
      title: '🔥 Nouveau pack officiel publié !',
      description: `**${pack.name}** (${pack.version}) vient d'être ajouté dans **${pack.category}** par **@${pack.createdBy}**.`,
      color: 0xe53935,
      fields: [
        { name: 'Taille', value: pack.sizeLabel || '—', inline: true },
        { name: 'Contenu', value: [pack.hasMods && 'Mods', pack.hasData && 'Data', pack.hasReshade && '.ini'].filter(Boolean).join(', ') || 'Pack', inline: true },
      ],
    });

    res.status(201).json({ pack: serializePack(pack) });
  } catch (err) {
    cleanupFiles([packFile, ...previewFiles]);
    console.error('Admin upload error:', err);
    res.status(500).json({ error: 'Impossible d’uploader le pack.' });
  }
});

app.patch('/api/admin/packs/:id', requireAuth, requireAdmin, upload.fields([
  { name: 'packFile', maxCount: 1 },
  { name: 'previewImages', maxCount: 3 },
  { name: 'previewImage', maxCount: 1 },
]), async (req, res) => {
  const packFile = req.files?.packFile?.[0] || null;
  const previewFiles = collectPreviewFiles(req.files);
  try {
    const existing = await db.getPackById(req.params.id);
    if (!existing) {
      cleanupFiles([packFile, ...previewFiles]);
      return res.status(404).json({ error: 'Pack introuvable.' });
    }
    const body = req.body || {};
    const updates = {};

    if (body.name !== undefined && body.name.trim()) updates.name = body.name.trim();
    if (body.version !== undefined && body.version.trim()) updates.version = body.version.trim();
    if (body.category !== undefined) updates.category = normalizeCategory(body.category);
    if (body.description !== undefined) updates.description = body.description.trim();

    if (body.hasMods !== undefined) updates.hasMods = parseBool(body.hasMods);
    if (body.hasData !== undefined) updates.hasData = parseBool(body.hasData);
    if (body.hasReshade !== undefined) updates.hasReshade = parseBool(body.hasReshade);

    if (packFile) {
      let finalPath = packFile.path;
      let finalName = packFile.originalname;
      let fileSize = packFile.size;
      const lowerOrig = (finalName || '').toLowerCase();
      if (lowerOrig.endsWith('.rpf')) {
        updates.hasMods = true;
      } else if (isRarFile(finalPath, finalName)) {
        const conv = await convertRarToZip(finalPath, finalName);
        finalPath = conv.zipPath;
        finalName = conv.zipName;
        fileSize = conv.zipSize;
        updates.hasMods = Boolean(updates.hasMods ?? existing.hasMods) || conv.detected.hasMods;
        updates.hasData = Boolean(updates.hasData ?? existing.hasData) || conv.detected.hasData;
        updates.hasReshade = Boolean(updates.hasReshade ?? existing.hasReshade) || conv.detected.hasReshade;
      } else {
        const detected = inspectZipCentralDirectory(finalPath);
        if (detected) {
          updates.hasMods = Boolean(updates.hasMods ?? existing.hasMods) || detected.hasMods;
          updates.hasData = Boolean(updates.hasData ?? existing.hasData) || detected.hasData;
          updates.hasReshade = Boolean(updates.hasReshade ?? existing.hasReshade) || detected.hasReshade;
        }
      }
      updates.fileName = finalName;
      updates.filePath = finalPath;
      updates.fileSize = fileSize;
      updates.sizeLabel = formatBytes(fileSize);
      if (existing.filePath && existing.filePath !== finalPath) {
        unlinkPaths([existing.filePath]);
      }
    }

    if (previewFiles.length > 0) {
      updates.previewImages = previewFiles.map((f) => f.path);
      unlinkPaths(existing.previewImages || []);
    }

    const updated = await db.updatePack(existing.id, updates);
    res.json({ pack: serializePack(updated) });
  } catch (err) {
    cleanupFiles([packFile, ...previewFiles]);
    console.error('Admin edit pack error:', err);
    res.status(500).json({ error: 'Erreur lors de la modification du pack.' });
  }
});

app.get('/api/admin/submissions', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const pending = await db.listPacks({ includeAll: true, status: 'pending' });
    res.json({ submissions: pending.map(serializePack) });
  } catch (err) {
    console.error('Admin submissions error:', err);
    res.status(500).json({ error: 'Erreur chargement des demandes.' });
  }
});

app.post('/api/admin/submissions/:id/approve', requireAuth, requireAdmin, async (req, res) => {
  try {
    const updated = await db.updatePack(req.params.id, {
      status: 'approved',
      category: 'pack-communaute',
      adminNote: '',
    });
    if (!updated) return res.status(404).json({ error: 'Demande introuvable.' });
    sendDiscordWebhook({
      title: '✅ Pack communauté accepté !',
      description: `**${updated.name}** (${updated.version}) créé par **@${updated.createdBy}** est maintenant disponible dans **Packs communauté** sur Mikaz.exe !`,
      color: 0x22c55e,
      fields: [
        { name: 'Taille', value: updated.sizeLabel || '—', inline: true },
        { name: 'Contenu', value: [updated.hasMods && 'Mods', updated.hasData && 'Data', updated.hasReshade && '.ini'].filter(Boolean).join(', ') || 'Pack', inline: true },
      ],
    });
    res.json({ pack: serializePack(updated) });
  } catch (err) {
    console.error('Approve submission error:', err);
    res.status(500).json({ error: 'Erreur lors de la validation.' });
  }
});

app.post('/api/admin/submissions/:id/reject', requireAuth, requireAdmin, async (req, res) => {
  try {
    const note = (req.body?.adminNote || 'Refusé par un administrateur.').trim();
    const updated = await db.updatePack(req.params.id, {
      status: 'rejected',
      adminNote: note,
    });
    if (!updated) return res.status(404).json({ error: 'Demande introuvable.' });
    sendDiscordWebhook({
      title: '✅ Pack communauté accepté !',
      description: `**${updated.name}** (${updated.version}) créé par **@${updated.createdBy}** est maintenant disponible dans **Packs communauté** sur Mikaz.exe !`,
      color: 0x22c55e,
      fields: [
        { name: 'Taille', value: updated.sizeLabel || '—', inline: true },
        { name: 'Contenu', value: [updated.hasMods && 'Mods', updated.hasData && 'Data', updated.hasReshade && '.ini'].filter(Boolean).join(', ') || 'Pack', inline: true },
      ],
    });
    res.json({ pack: serializePack(updated) });
  } catch (err) {
    console.error('Reject submission error:', err);
    res.status(500).json({ error: 'Erreur lors du refus.' });
  }
});

app.delete('/api/admin/packs/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const removed = await db.deletePack(req.params.id);
    if (!removed) {
      return res.status(404).json({ error: 'Pack introuvable.' });
    }
    unlinkPaths([removed.filePath, ...(removed.previewImages || [])]);
    res.json({ ok: true, id: removed.id });
  } catch (err) {
    console.error('Admin delete pack error:', err);
    res.status(500).json({ error: 'Erreur lors de la suppression du pack.' });
  }
});

app.patch('/api/admin/users/:id/role', requireAuth, requireAdmin, async (req, res) => {
  try {
    const targetId = req.params.id;
    const role = req.body?.role === 'admin' ? 'admin' : 'user';
    if (targetId === req.user.id && role !== 'admin') {
      return res.status(400).json({ error: 'Tu ne peux pas te retirer ton propre rôle admin.' });
    }
    const target = await db.findUserById(targetId);
    if (!target) {
      return res.status(404).json({ error: 'Utilisateur introuvable.' });
    }
    if (target.username.toLowerCase() === 'mikaz' && role !== 'admin') {
      return res.status(400).json({ error: 'Le compte principal Mikaz doit rester administrateur.' });
    }
    const updated = await db.updateUserRole(targetId, role);
    res.json({ user: updated });
  } catch (err) {
    console.error('Admin role update error:', err);
    res.status(500).json({ error: 'Erreur lors de la mise à jour du rôle.' });
  }
});

app.patch('/api/admin/users/:id/verify', requireAuth, requireAdmin, async (req, res) => {
  try {
    const targetId = req.params.id;
    const verified = Boolean(req.body?.verified);
    const updated = await db.updateUserVerified(targetId, verified);
    if (!updated) return res.status(404).json({ error: 'Utilisateur introuvable.' });
    res.json({ user: updated });
  } catch (err) {
    console.error('Admin verify update error:', err);
    res.status(500).json({ error: 'Erreur lors de la mise à jour du badge vérifié.' });
  }
});

app.get('/api/admin/stats', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const stats = await db.getAdminStats();
    res.json(stats);
  } catch (err) {
    console.error('Admin stats error:', err);
    res.status(500).json({ error: 'Erreur lors du chargement des statistiques.' });
  }
});

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

db.initDb()
  .then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Mikaz server running on http://0.0.0.0:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });
