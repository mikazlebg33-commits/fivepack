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
const CLIENT_LATEST_VERSION = process.env.CLIENT_LATEST_VERSION || '4.0.0';
const CLIENT_DOWNLOAD_URL = process.env.CLIENT_DOWNLOAD_URL ||
  'https://github.com/mikazlebg33-commits/fivepack/releases/latest/download/Mikaz.exe';
const DISCORD_CLIENT_ID = process.env.DISCORD_CLIENT_ID || '';
const DISCORD_CLIENT_SECRET = process.env.DISCORD_CLIENT_SECRET || '';
const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN || '';
const DISCORD_GUILD_ID = process.env.DISCORD_GUILD_ID || '';
const DISCORD_INVITE_ROLE_ID = process.env.DISCORD_INVITE_ROLE_ID || '';
const DISCORD_INVITE_URL = process.env.DISCORD_INVITE_URL || 'https://discord.gg/mikaz';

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
  'mods',
]);

function normalizeCategory(cat) {
  const c = String(cat || '').trim().toLowerCase();
  if (VALID_CATEGORIES.has(c)) return c;
  if (c.includes('realiste')) return 'pack-realiste';
  if (c.includes('mod') || c === 'blood-fx' || c === 'hud') return 'mods';
  return 'pack-opti';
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

function previewUrlFor(pack) {
  return pack.hasPreviewImage ? `/api/packs/${pack.id}/preview` : '/assets/mikaz-banner.webp';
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
    notes: 'Auto-update, Pack Réaliste, upload .rpf direct, suite Optimisation PC & déblocage Discord/Clé.',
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
      discordId: user.discordId || null,
      discordUsername: user.discordUsername || null,
      discordAvatar: user.discordAvatar || null,
      optiUnlocked: Boolean(user.optiUnlocked) || user.role === 'admin',
      unlockedVia: user.unlockedVia || null,
    };
    const token = signToken({ id: safeUser.id, username: safeUser.username, displayName: safeUser.displayName, role: safeUser.role });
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

app.get('/api/auth/me', requireAuth, async (req, res) => {
  try {
    const dbUser = await db.findUserById(req.user.id);
    const safeUser = dbUser ? {
      id: dbUser.id,
      username: dbUser.username,
      displayName: dbUser.displayName,
      role: dbUser.role,
      discordId: dbUser.discordId || null,
      discordUsername: dbUser.discordUsername || null,
      discordAvatar: dbUser.discordAvatar || null,
      optiUnlocked: Boolean(dbUser.optiUnlocked) || dbUser.role === 'admin',
      unlockedVia: dbUser.unlockedVia || null,
    } : {
      id: req.user.id,
      username: req.user.username,
      displayName: req.user.displayName,
      role: req.user.role,
      optiUnlocked: req.user.role === 'admin',
    };
    const refreshedToken = signToken({ id: safeUser.id, username: safeUser.username, displayName: safeUser.displayName, role: safeUser.role });
    setSessionCookie(res, refreshedToken);
    res.json({ user: safeUser, token: refreshedToken });
  } catch {
    res.status(500).json({ error: 'Erreur session.' });
  }
});

async function checkDiscordGuildMember(discordId) {
  if (!DISCORD_BOT_TOKEN || !DISCORD_GUILD_ID || !discordId) {
    return { configured: false, inGuild: false, hasRole: false };
  }
  try {
    const r = await fetch(`https://discord.com/api/v10/guilds/${DISCORD_GUILD_ID}/members/${discordId}`, {
      headers: { Authorization: `Bot ${DISCORD_BOT_TOKEN}` },
    });
    if (!r.ok) return { configured: true, inGuild: false, hasRole: false };
    const member = await r.json();
    const roles = Array.isArray(member.roles) ? member.roles : [];
    const hasRole = DISCORD_INVITE_ROLE_ID ? roles.includes(DISCORD_INVITE_ROLE_ID) : true;
    return { configured: true, inGuild: true, hasRole };
  } catch {
    return { configured: true, inGuild: false, hasRole: false };
  }
}

app.get('/api/discord/status', requireAuth, async (req, res) => {
  const user = await db.findUserById(req.user.id);
  const oauthConfigured = Boolean(DISCORD_CLIENT_ID && DISCORD_CLIENT_SECRET);
  const botConfigured = Boolean(DISCORD_BOT_TOKEN && DISCORD_GUILD_ID);
  let guildCheck = { configured: botConfigured, inGuild: false, hasRole: false };
  if (user && user.discordId && botConfigured) {
    guildCheck = await checkDiscordGuildMember(user.discordId);
    if (guildCheck.inGuild && guildCheck.hasRole && !user.optiUnlocked) {
      await db.setUserOptiUnlocked(user.id, 'discord', null);
    }
  }
  res.json({
    oauthConfigured,
    botConfigured,
    inviteUrl: DISCORD_INVITE_URL,
    discordLinked: Boolean(user?.discordId),
    discordUsername: user?.discordUsername || null,
    discordAvatar: user?.discordAvatar || null,
    inGuild: guildCheck.inGuild,
    hasInviteRole: guildCheck.hasRole,
    optiUnlocked: Boolean(user?.optiUnlocked) || req.user.role === 'admin' || (guildCheck.inGuild && guildCheck.hasRole),
  });
});

app.get('/api/discord/login', requireAuth, (req, res) => {
  if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
    return res.status(200).send(`
      <html><body style="font-family:sans-serif;background:#0d090a;color:#fff;display:grid;place-items:center;height:100vh;text-align:center;">
        <div style="max-width:460px;padding:28px;background:#161012;border:1px solid #332225;border-radius:16px;">
          <h2>Discord OAuth non configuré</h2>
          <p style="color:#b8aeb2;font-size:14px;margin:12px 0;">L'administrateur doit ajouter <code>DISCORD_CLIENT_ID</code> et <code>DISCORD_CLIENT_SECRET</code> dans les variables Railway pour activer la connexion Discord.</p>
          <p style="color:#8f8589;font-size:12px;">Tu peux en attendant utiliser une clé d'activation dans Mikaz.exe !</p>
        </div>
      </body></html>
    `);
  }
  const host = req.get('host');
  const proto = req.protocol === 'https' || host.includes('railway.app') ? 'https' : req.protocol;
  const redirectUri = `${proto}://${host}/api/discord/callback`;
  const stateToken = signToken({ uid: req.user.id, purpose: 'discord_oauth' });
  const url = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(DISCORD_CLIENT_ID)}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=identify&state=${encodeURIComponent(stateToken)}`;
  res.redirect(url);
});

app.get('/api/discord/callback', async (req, res) => {
  const { code, state: stateToken } = req.query || {};
  const { verifyToken } = require('./auth');
  const decoded = verifyToken(stateToken);
  if (!code || !decoded || decoded.purpose !== 'discord_oauth') {
    return res.status(400).send('Session Discord OAuth invalide ou expirée.');
  }
  try {
    const host = req.get('host');
    const proto = req.protocol === 'https' || host.includes('railway.app') ? 'https' : req.protocol;
    const redirectUri = `${proto}://${host}/api/discord/callback`;

    const tokRes = await fetch('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code: String(code),
        redirect_uri: redirectUri,
      }),
    });
    const tokJson = await tokRes.json();
    if (!tokJson.access_token) {
      return res.status(400).send('Impossible de récupérer le token Discord.');
    }

    const meRes = await fetch('https://discord.com/api/v10/users/@me', {
      headers: { Authorization: `Bearer ${tokJson.access_token}` },
    });
    const dUser = await meRes.json();
    const avatarUrl = dUser.avatar
      ? `https://cdn.discordapp.com/avatars/${dUser.id}/${dUser.avatar}.png`
      : null;

    const guildCheck = await checkDiscordGuildMember(dUser.id);
    const shouldUnlock = guildCheck.inGuild && guildCheck.hasRole;

    await db.updateUserDiscord(decoded.uid, {
      discordId: dUser.id,
      discordUsername: dUser.username,
      discordAvatar: avatarUrl,
      optiUnlocked: shouldUnlock,
      unlockedVia: shouldUnlock ? 'discord' : null,
    });

    res.send(`
      <html><body style="font-family:sans-serif;background:#0d090a;color:#fff;display:grid;place-items:center;height:100vh;text-align:center;">
        <div style="max-width:440px;padding:30px;background:#161012;border:1px solid #2d3e2e;border-radius:18px;">
          <h2 style="color:#4ade80;">✓ Discord lié : @${dUser.username}</h2>
          <p style="color:#c4bac0;font-size:14px;margin:12px 0;">
            ${shouldUnlock ? 'Rôle « 1 invite » validé ! L’optimisation Mikaz est maintenant débloquée.' : 'Ton compte Discord est lié. Rejoins le serveur et obtiens le rôle 1 invite puis clique sur Actualiser dans Mikaz.exe.'}
          </p>
          <p style="font-size:12px;color:#8a8084;">Tu peux fermer cet onglet et retourner sur Mikaz.exe.</p>
        </div>
      </body></html>
    `);
  } catch (err) {
    console.error('Discord callback error:', err);
    res.status(500).send('Erreur lors de la liaison Discord.');
  }
});

app.post('/api/unlock/key', requireAuth, async (req, res) => {
  try {
    const { key, pcId } = req.body || {};
    if (!key) return res.status(400).json({ error: 'Clé requise.' });
    const result = await db.redeemLicenseKey(key, req.user.id, req.user.username, pcId);
    if (result.error) return res.status(400).json({ error: result.error });
    res.json({ ok: true, optiUnlocked: true, user: result.user });
  } catch (err) {
    console.error('Key redeem error:', err);
    res.status(500).json({ error: 'Erreur lors de l’activation.' });
  }
});

app.get('/api/admin/keys', requireAuth, requireAdmin, async (_req, res) => {
  try {
    const keys = await db.listLicenseKeys();
    res.json({ keys });
  } catch {
    res.status(500).json({ error: 'Impossible de charger les clés.' });
  }
});

app.post('/api/admin/keys', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { pcId, note } = req.body || {};
    const key = await db.createLicenseKey({ pcId, note, createdBy: req.user.displayName || req.user.username });
    res.status(201).json({ key });
  } catch {
    res.status(500).json({ error: 'Impossible de créer la clé.' });
  }
});

app.get('/api/packs/public', async (_req, res) => {
  try {
    const packs = await db.listPacks();
    res.json({
      packs: packs.map((p) => ({
        id: p.id,
        name: p.name,
        version: p.version,
        category: p.category,
        description: p.description,
        sizeLabel: p.sizeLabel,
        accentColor: p.accentColor,
        previewUrl: previewUrlFor(p),
        hasMods: p.hasMods,
        hasData: p.hasData,
        hasReshade: p.hasReshade,
        downloads: p.downloads,
      })),
    });
  } catch (err) {
    console.error('Public packs error:', err);
    res.status(500).json({ error: 'Impossible de charger les packs.' });
  }
});

app.get('/api/packs', requireAuth, async (_req, res) => {
  try {
    const packs = await db.listPacks();
    res.json({
      packs: packs.map(({ filePath, previewImagePath, ...rest }) => ({
        ...rest,
        previewUrl: previewUrlFor(rest),
        hasArchive: Boolean(filePath),
      })),
    });
  } catch (err) {
    console.error('Packs list error:', err);
    res.status(500).json({ error: 'Erreur lors de la récupération des packs.' });
  }
});

app.get('/api/packs/:id/preview', async (req, res) => {
  try {
    const pack = await db.getPackById(req.params.id);
    if (pack && pack.previewImagePath && fs.existsSync(pack.previewImagePath)) {
      return res.sendFile(path.resolve(pack.previewImagePath));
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
    await db.incrementPackDownloads(pack.id);

    const safeSlug = pack.name.replace(/[^a-zA-Z0-9._-]+/g, '_') + '.zip';
    if (pack.filePath && fs.existsSync(pack.filePath)) {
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

app.post('/api/admin/packs', requireAuth, requireAdmin, upload.fields([
  { name: 'packFile', maxCount: 1 },
  { name: 'previewImage', maxCount: 1 },
]), async (req, res) => {
  try {
    const body = req.body || {};
    const packFile = req.files?.packFile?.[0] || null;
    const previewFile = req.files?.previewImage?.[0] || null;

    const name = (body.name || '').trim();
    if (!name) {
      if (packFile && fs.existsSync(packFile.path)) fs.unlinkSync(packFile.path);
      if (previewFile && fs.existsSync(previewFile.path)) fs.unlinkSync(previewFile.path);
      return res.status(400).json({ error: 'Le nom du pack est obligatoire.' });
    }

    const fileSize = packFile ? packFile.size : 0;
    const sizeLabel = (body.sizeLabel || '').trim() || (packFile ? formatBytes(fileSize) : 'Aperçu');
    const category = normalizeCategory(body.category);

    let hasMods = parseBool(body.hasMods ?? body.deleteCurrentMods);
    let hasData = parseBool(body.hasData ?? body.replaceData);
    let hasReshade = parseBool(body.hasReshade ?? body.installReshade);

    if (packFile) {
      const lowerOrig = (packFile.originalname || '').toLowerCase();
      if (lowerOrig.endsWith('.rpf')) {
        hasMods = true;
      } else {
        const detected = inspectZipCentralDirectory(packFile.path);
        if (detected) {
          hasMods = hasMods || detected.hasMods;
          hasData = hasData || detected.hasData;
          hasReshade = hasReshade || detected.hasReshade;
        }
      }
    }
    if (category === 'mods') {
      hasMods = true;
    }

    const pack = await db.createPack({
      name,
      version: (body.version || 'v1.0').trim(),
      category,
      description: (body.description || '').trim(),
      sizeLabel,
      fileName: packFile ? packFile.originalname : null,
      filePath: packFile ? packFile.path : null,
      fileSize,
      previewImagePath: previewFile ? previewFile.path : null,
      accentColor: (body.accentColor || '#e53935').trim(),
      hasMods,
      hasData,
      hasReshade,
      createdBy: req.user.displayName || req.user.username,
    });

    res.status(201).json({
      pack: {
        ...pack,
        previewUrl: previewUrlFor(pack),
      },
    });
  } catch (err) {
    console.error('Admin upload error:', err);
    res.status(500).json({ error: 'Impossible d’uploader le pack.' });
  }
});

app.delete('/api/admin/packs/:id', requireAuth, requireAdmin, async (req, res) => {
  try {
    const removed = await db.deletePack(req.params.id);
    if (!removed) {
      return res.status(404).json({ error: 'Pack introuvable.' });
    }
    if (removed.filePath && fs.existsSync(removed.filePath)) {
      fs.unlinkSync(removed.filePath);
    }
    if (removed.previewImagePath && fs.existsSync(removed.previewImagePath)) {
      fs.unlinkSync(removed.previewImagePath);
    }
    res.json({ ok: true, id: removed.id });
  } catch (err) {
    console.error('Admin delete pack error:', err);
    res.status(500).json({ error: 'Erreur lors de la suppression du pack.' });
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
