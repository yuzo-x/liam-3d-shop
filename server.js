'use strict';
// Liam 3D-Druck Shop – Server (nur Node.js, keine Abhängigkeiten)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
// DATA_DIR: Speicherort für Bestellungen und Fotos (beim Hosting auf einen dauerhaften Datenträger zeigen)
const DATA_ROOT = process.env.DATA_DIR || ROOT;
const UPLOAD_DIR = path.join(DATA_ROOT, 'uploads');
const DATA_FILE = path.join(DATA_ROOT, 'data', 'db.json');
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_JSON_BYTES = 100 * 1024;
const SESSION_MS = 12 * 60 * 60 * 1000;
const STATUSES = ['offen', 'bezahlt', 'abgeholt'];
// Kategorien für den Shop – einfach hier anpassen
const CATEGORIES = ['Fidget', 'Gadgets', 'Tools', 'Deko', 'Sonstiges'];
const IMAGE_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

// ---------- Admin-Passwort ----------
let ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
if (!ADMIN_PASSWORD) {
  ADMIN_PASSWORD = crypto.randomBytes(9).toString('base64url');
  console.warn('\n⚠  Kein ADMIN_PASSWORD gesetzt. Einmaliges Passwort für diesen Start:', ADMIN_PASSWORD);
  console.warn('   Setze ADMIN_PASSWORD als Umgebungsvariable, dann bleibt es gleich.\n');
}

// ---------- Datenspeicher (JSON-Datei) ----------
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
let db = { offers: [], orders: [] };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { /* erster Start */ }
db.offers ||= [];
db.orders ||= [];
db.pushSubs ||= [];

let saveQueue = Promise.resolve();
function save() {
  const snapshot = JSON.stringify(db, null, 2);
  saveQueue = saveQueue.then(() => {
    const tmp = DATA_FILE + '.tmp';
    fs.writeFileSync(tmp, snapshot);
    fs.renameSync(tmp, DATA_FILE);
  }).catch(err => console.error('Speichern fehlgeschlagen:', err));
  return saveQueue;
}

// ---------- Web Push (VAPID, RFC 8291 / 8292) ----------
const VAPID_FILE = path.join(DATA_ROOT, 'data', 'vapid.json');
const b64u = buf => Buffer.from(buf).toString('base64url');
function loadVapid() {
  if (process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE) {
    return { publicKey: process.env.VAPID_PUBLIC, privateKey: process.env.VAPID_PRIVATE };
  }
  try { return JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8')); } catch { /* erster Start */ }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pub = publicKey.export({ format: 'jwk' });
  const priv = privateKey.export({ format: 'jwk' });
  const keys = {
    publicKey: b64u(Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')])),
    privateKey: priv.d,
  };
  fs.mkdirSync(path.dirname(VAPID_FILE), { recursive: true });
  fs.writeFileSync(VAPID_FILE, JSON.stringify(keys));
  return keys;
}
const vapid = loadVapid();
let vapidKeyObject = null;
function vapidPrivate() {
  if (!vapidKeyObject) {
    const pub = Buffer.from(vapid.publicKey, 'base64url');
    vapidKeyObject = crypto.createPrivateKey({
      key: { kty: 'EC', crv: 'P-256', x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)), d: vapid.privateKey },
      format: 'jwk',
    });
  }
  return vapidKeyObject;
}
function vapidAuth(endpoint) {
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64u(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: 'https://github.com/yuzo-x/liam-3d-shop',
  }));
  const data = header + '.' + payload;
  const sig = crypto.sign('sha256', Buffer.from(data), { key: vapidPrivate(), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${data}.${b64u(sig)}, k=${vapid.publicKey}`;
}
function encryptPush(sub, text) {
  const uaPublic = Buffer.from(sub.keys.p256dh, 'base64url');
  const authSecret = Buffer.from(sub.keys.auth, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const hkdf = (salt, ikm, info, len) => Buffer.from(crypto.hkdfSync('sha256', ikm, salt, info, len));
  const prk = hkdf(authSecret, shared, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32);
  const salt = crypto.randomBytes(16);
  const cek = hkdf(salt, prk, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, prk, Buffer.from('Content-Encoding: nonce\0'), 12);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const padded = Buffer.concat([Buffer.from(text, 'utf8'), Buffer.from([2])]);
  const enc = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, enc]);
}
async function sendPush(sub, data) {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      TTL: '86400',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      Authorization: vapidAuth(sub.endpoint),
    },
    body: encryptPush(sub, JSON.stringify(data)),
  });
  if (res.status === 404 || res.status === 410) {
    db.pushSubs = db.pushSubs.filter(s => s.endpoint !== sub.endpoint);
    save();
  }
  return res.status;
}
function notifyAdmins(data) {
  return Promise.allSettled(db.pushSubs.map(sub => sendPush(sub, data)));
}
function notifyNewOrder(order) {
  const price = order.total.toFixed(2).replace('.', ',') + ' €';
  notifyAdmins({
    title: 'Neue Bestellung',
    body: `${order.qty}× ${order.offerTitle}${order.color ? ' (' + order.color + ')' : ''} · ${order.name} · ${order.klasse} · ${price}`,
    url: '/admin',
  });
}

// ---------- Hilfsfunktionen ----------
const sessions = new Map(); // token -> Ablaufzeit
const loginAttempts = new Map(); // ip -> { count, reset }
const orderAttempts = new Map();

function rateOk(map, ip, max, windowMs) {
  const now = Date.now();
  const e = map.get(ip);
  if (!e || e.reset < now) { map.set(ip, { count: 1, reset: now + windowMs }); return true; }
  e.count++;
  return e.count <= max;
}
function clientIp(req) { return req.socket.remoteAddress || 'unbekannt'; }

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}
function json(res, status, data) {
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' });
}
function readBody(req, limit, raw = false) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('Zu groß'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const buf = Buffer.concat(chunks);
      if (raw) return resolve(buf);
      try { resolve(buf.length ? JSON.parse(buf.toString('utf8')) : {}); }
      catch { reject(Object.assign(new Error('Ungültige Daten'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}
function cookieOf(req, name) {
  const m = (req.headers.cookie || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return m ? decodeURIComponent(m[1]) : null;
}
function isAdmin(req) {
  const t = cookieOf(req, 'adm');
  if (!t || !sessions.has(t)) return false;
  if (sessions.get(t) < Date.now()) { sessions.delete(t); return false; }
  return true;
}
const cleanText = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max);
const publicOffer = o => ({ id: o.id, title: o.title, desc: o.desc, price: o.price, imageId: o.imageId, category: o.category || 'Sonstiges', colors: o.colors || [] });
function unlinkImage(imageId) {
  if (!imageId || !/^[\w-]+\.(jpg|png|webp|gif)$/.test(imageId)) return;
  fs.unlink(path.join(UPLOAD_DIR, imageId), () => {});
}

// ---------- Routen ----------
async function api(req, res, url) {
  const p = url.pathname, m = req.method;

  if (m === 'GET' && p === '/api/categories') return json(res, 200, CATEGORIES);
  if (m === 'GET' && p === '/api/push/key') return json(res, 200, { publicKey: vapid.publicKey });
  if (m === 'GET' && p === '/api/offers') {
    return json(res, 200, db.offers.filter(o => o.active !== false).map(publicOffer));
  }
  if (m === 'POST' && p === '/api/orders') return createOrder(req, res);

  if (m === 'POST' && p === '/api/admin/login') {
    if (!rateOk(loginAttempts, clientIp(req), 10, 15 * 60 * 1000)) return json(res, 429, { error: 'Zu viele Versuche. Später nochmal.' });
    const body = await readBody(req, MAX_JSON_BYTES);
    const a = Buffer.from(String(body.password ?? ''));
    const b = Buffer.from(ADMIN_PASSWORD);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return json(res, 401, { error: 'Falsches Passwort' });
    const token = crypto.randomBytes(32).toString('base64url');
    sessions.set(token, Date.now() + SESSION_MS);
    return send(res, 200, JSON.stringify({ ok: true }), {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': `adm=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}`,
    });
  }
  if (m === 'POST' && p === '/api/admin/logout') {
    const t = cookieOf(req, 'adm'); if (t) sessions.delete(t);
    return send(res, 200, JSON.stringify({ ok: true }), {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'adm=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0',
    });
  }

  if (!p.startsWith('/api/admin/')) return json(res, 404, { error: 'Nicht gefunden' });
  if (!isAdmin(req)) return json(res, 401, { error: 'Nicht angemeldet' });

  if (m === 'GET' && p === '/api/admin/me') return json(res, 200, { ok: true });
  if (m === 'POST' && p === '/api/admin/push/subscribe') {
    const b = await readBody(req, MAX_JSON_BYTES);
    if (typeof b.endpoint !== 'string' || !b.endpoint.startsWith('https://') || typeof b.keys?.p256dh !== 'string' || typeof b.keys?.auth !== 'string') {
      return json(res, 400, { error: 'Ungültige Benachrichtigungs-Anmeldung' });
    }
    db.pushSubs = db.pushSubs.filter(s => s.endpoint !== b.endpoint);
    db.pushSubs.push({ endpoint: b.endpoint, keys: { p256dh: b.keys.p256dh, auth: b.keys.auth } });
    save();
    return json(res, 201, { ok: true, devices: db.pushSubs.length });
  }
  if (m === 'POST' && p === '/api/admin/push/test') {
    await notifyAdmins({ title: 'Shop', body: 'Benachrichtigungen funktionieren.', url: '/admin' });
    return json(res, 200, { ok: true, devices: db.pushSubs.length });
  }
  if (m === 'GET' && p === '/api/admin/offers') return json(res, 200, db.offers);
  if (m === 'POST' && p === '/api/admin/offers') return saveOffer(req, res, null);
  if (m === 'POST' && p === '/api/admin/upload') return uploadImage(req, res);
  if (m === 'GET' && p === '/api/admin/orders') return json(res, 200, db.orders);

  let mm = p.match(/^\/api\/admin\/offers\/([\w-]+)$/);
  if (mm && m === 'PUT') return saveOffer(req, res, mm[1]);
  if (mm && m === 'DELETE') {
    const o = db.offers.find(x => x.id === mm[1]);
    if (o) { unlinkImage(o.imageId); db.offers = db.offers.filter(x => x !== o); save(); }
    return json(res, 200, { ok: true });
  }

  mm = p.match(/^\/api\/admin\/orders\/([\w-]+)$/);
  if (mm && m === 'PATCH') {
    const body = await readBody(req, MAX_JSON_BYTES);
    const o = db.orders.find(x => x.id === mm[1]);
    if (!o) return json(res, 404, { error: 'Bestellung nicht gefunden' });
    if (!STATUSES.includes(body.status)) return json(res, 400, { error: 'Ungültiger Status' });
    o.status = body.status;
    save();
    return json(res, 200, o);
  }
  if (mm && m === 'DELETE') {
    db.orders = db.orders.filter(x => x.id !== mm[1]);
    save();
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: 'Nicht gefunden' });
}

async function createOrder(req, res) {
  if (!rateOk(orderAttempts, clientIp(req), 30, 60 * 60 * 1000)) return json(res, 429, { error: 'Zu viele Bestellungen. Bitte später nochmal.' });
  const b = await readBody(req, MAX_JSON_BYTES);
  const name = cleanText(b.name, 60);
  const klasse = cleanText(b.klasse, 20);
  const note = cleanText(b.note, 200);
  const qty = Math.trunc(Number(b.qty));
  if (!name) return json(res, 400, { error: 'Bitte Namen eingeben.' });
  if (!klasse) return json(res, 400, { error: 'Bitte Klasse eingeben.' });
  if (!Number.isInteger(qty) || qty < 1 || qty > 20) return json(res, 400, { error: 'Anzahl muss zwischen 1 und 20 liegen.' });
  if (b.ok !== true) return json(res, 400, { error: 'Bitte den Hinweis zur Barzahlung bestätigen.' });
  const offer = db.offers.find(o => o.id === b.offerId && o.active !== false);
  if (!offer) return json(res, 400, { error: 'Dieses Angebot gibt es nicht mehr.' });
  const offerColors = offer.colors || [];
  let color = '';
  if (offerColors.length) {
    color = cleanText(b.color, 30);
    if (!offerColors.includes(color)) return json(res, 400, { error: 'Bitte eine Farbe auswählen.' });
  }

  const order = {
    color,
    id: crypto.randomUUID(),
    offerId: offer.id,
    offerTitle: offer.title,
    price: offer.price,
    qty,
    total: Math.round(offer.price * qty * 100) / 100,
    name, klasse, note,
    status: 'offen',
    createdAt: Date.now(),
  };
  db.orders.push(order);
  save();
  notifyNewOrder(order);
  json(res, 201, { ok: true, total: order.total });
}

async function saveOffer(req, res, id) {
  const b = await readBody(req, MAX_JSON_BYTES);
  const title = cleanText(b.title, 80);
  const desc = cleanText(b.desc, 400);
  const price = Math.round(Number(b.price) * 100) / 100;
  if (!title) return json(res, 400, { error: 'Titel fehlt.' });
  if (!Number.isFinite(price) || price < 0 || price > 10000) return json(res, 400, { error: 'Preis ungültig.' });
  const imageId = b.imageId || null;
  if (imageId && (!/^[\w-]+\.(jpg|png|webp|gif)$/.test(imageId) || !fs.existsSync(path.join(UPLOAD_DIR, imageId)))) {
    return json(res, 400, { error: 'Bild nicht gefunden.' });
  }
  const existing = id ? db.offers.find(o => o.id === id) : null;
  if (id && !existing) return json(res, 404, { error: 'Angebot nicht gefunden.' });
  if (existing && existing.imageId && existing.imageId !== imageId) unlinkImage(existing.imageId);

  const category = CATEGORIES.includes(b.category) ? b.category : 'Sonstiges';
  const colors = Array.isArray(b.colors)
    ? [...new Set(b.colors.map(c => cleanText(c, 30)).filter(Boolean))].slice(0, 12)
    : [];
  const data = { title, desc, price, category, colors, active: b.active !== false, imageId };
  if (existing) {
    Object.assign(existing, data);
    save();
    return json(res, 200, existing);
  }
  const offer = { id: crypto.randomUUID(), ...data, createdAt: Date.now() };
  db.offers.push(offer);
  save();
  json(res, 201, offer);
}

async function uploadImage(req, res) {
  const ext = IMAGE_TYPES[(req.headers['content-type'] || '').split(';')[0].trim()];
  if (!ext) return json(res, 415, { error: 'Nur JPG, PNG, WebP oder GIF.' });
  const buf = await readBody(req, MAX_IMAGE_BYTES, true);
  if (!buf.length) return json(res, 400, { error: 'Leere Datei.' });
  const name = crypto.randomUUID() + ext;
  await fs.promises.writeFile(path.join(UPLOAD_DIR, name), buf);
  json(res, 201, { imageId: name });
}

function serveFile(res, baseDir, rel, method) {
  const full = path.normalize(path.join(baseDir, rel));
  if (!full.startsWith(baseDir + path.sep)) return send(res, 403, 'Verboten');
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'Nicht gefunden', { 'Content-Type': 'text/plain; charset=utf-8' });
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': baseDir === UPLOAD_DIR ? 'public, max-age=86400' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (method === 'HEAD') return res.end();
    fs.createReadStream(full).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Methode nicht erlaubt');
    if (url.pathname.startsWith('/uploads/')) return serveFile(res, UPLOAD_DIR, url.pathname.slice(9), req.method);
    const page = url.pathname === '/' ? 'index.html' : url.pathname === '/admin' ? 'admin.html' : url.pathname.slice(1);
    return serveFile(res, PUBLIC_DIR, page, req.method);
  } catch (err) {
    if (err.status) return json(res, err.status, { error: err.message });
    console.error(err);
    if (!res.headersSent) json(res, 500, { error: 'Serverfehler' });
  }
});

server.listen(PORT, () => {
  console.log(`Shop läuft auf http://localhost:${PORT}`);
  console.log(`Admin-Bereich: http://localhost:${PORT}/admin`);
});
