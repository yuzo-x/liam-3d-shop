'use strict';
// Lokaler Admin für den GitHub-Shop. Läuft nur auf diesem PC (127.0.0.1).
// Ändert docs/offers.json und docs/images/ und veröffentlicht per git push.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PORT = Number(process.env.ADMIN_PORT) || 4000;
const REPO = path.join(__dirname, '..');
const DOCS = path.join(REPO, 'docs');
const OFFERS = path.join(DOCS, 'offers.json');
const IMAGES = path.join(DOCS, 'images');
const MAX_BODY = 10 * 1024 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.webmanifest': 'application/manifest+json; charset=utf-8',
};

fs.mkdirSync(IMAGES, { recursive: true });

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('Datei zu groß')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function git(args) {
  return new Promise(resolve => {
    execFile('git', args, { cwd: REPO, timeout: 120000, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: (stdout + stderr).trim(), code: err ? err.code : 0 });
    });
  });
}
function readOffers() {
  try { return JSON.parse(fs.readFileSync(OFFERS, 'utf8')); }
  catch { return { contact: { whatsapp: '', email: '' }, categories: [], colors: [], offers: [] }; }
}
function cleanOffers(d) {
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  const out = {
    contact: { whatsapp: str(d?.contact?.whatsapp, 30).replace(/\D/g, ''), email: str(d?.contact?.email, 120) },
    categories: [...new Set((d?.categories || []).map(c => str(c, 30)).filter(Boolean))],
    colors: [...new Set((d?.colors || []).map(c => str(c, 30)).filter(Boolean))].slice(0, 20),
    offers: [],
  };
  for (const o of (d?.offers || [])) {
    const price = Math.round(Number(o.price) * 100) / 100;
    if (!str(o.title, 80) || !Number.isFinite(price) || price < 0) throw new Error(`Angebot „${str(o.title, 80) || '?'}“: Titel oder Preis fehlt`);
    const image = o.image ? String(o.image).replace(/[^\w.-]/g, '') : '';
    if (image && !fs.existsSync(path.join(IMAGES, image))) throw new Error(`Bild für „${str(o.title, 80)}“ fehlt`);
    out.offers.push({
      id: str(o.id, 60).replace(/[^\w-]/g, '') || crypto.randomUUID().slice(0, 8),
      title: str(o.title, 80),
      category: str(o.category, 30) || 'Sonstiges',
      desc: str(o.desc, 400),
      price,
      // fehlt das Feld, gelten alle Farben aus der globalen Liste
      colors: Array.isArray(o.colors) ? [...new Set(o.colors.map(c => str(c, 30)).filter(Boolean))].slice(0, 20) : undefined,
      image,
      active: o.active !== false,
    });
  }
  return out;
}

async function publish(message) {
  const steps = [];
  const add = await git(['add', 'docs']); steps.push({ step: 'git add', ...add });
  if (!add.ok) return { ok: false, steps };
  const status = await git(['status', '--porcelain', 'docs']);
  if (!status.out) return { ok: true, changed: false, message: 'Keine Änderungen – nichts zu veröffentlichen.', steps };
  const commit = await git(['commit', '-m', message || 'Angebote aktualisiert']); steps.push({ step: 'git commit', ...commit });
  if (!commit.ok) return { ok: false, steps };
  const push = await git(['push', 'origin', 'main']); steps.push({ step: 'git push', ...push });
  return { ok: push.ok, changed: true, message: push.ok ? 'Veröffentlicht. Die Seite aktualisiert sich in etwa einer Minute.' : 'Push fehlgeschlagen – siehe Details.', steps };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  try {
    if (p === '/api/data' && req.method === 'GET') return send(res, 200, readOffers());

    if (p === '/api/data' && req.method === 'PUT') {
      const body = JSON.parse((await readBody(req, 2 * 1024 * 1024)).toString('utf8') || '{}');
      const clean = cleanOffers(body);
      fs.writeFileSync(OFFERS, JSON.stringify(clean, null, 2) + '\n');
      return send(res, 200, { ok: true, count: clean.offers.length });
    }

    if (p === '/api/upload' && req.method === 'POST') {
      const type = (req.headers['content-type'] || '').split(';')[0].trim();
      const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[type];
      if (!ext) return send(res, 415, { error: 'Nur JPG, PNG, WebP oder GIF' });
      const buf = await readBody(req);
      const base = (url.searchParams.get('name') || 'foto').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'foto';
      const name = `${base}-${Date.now().toString(36)}${ext}`;
      fs.writeFileSync(path.join(IMAGES, name), buf);
      return send(res, 201, { image: name });
    }

    if (p === '/api/publish' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req, 100 * 1024)).toString('utf8') || '{}');
      return send(res, 200, await publish(String(body.message || '').slice(0, 200)));
    }

    if (req.method !== 'GET') return send(res, 405, { error: 'Methode nicht erlaubt' });
    if (p === '/' || p === '/admin') return send(res, 200, fs.readFileSync(path.join(__dirname, 'admin.html')), MIME['.html']);

    // Übrige Dateien aus docs/ (Shop, Bilder, Styles) – nur innerhalb von docs/
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p.slice(1));
    const full = path.normalize(path.join(DOCS, rel));
    if (!full.startsWith(DOCS + path.sep) || !fs.existsSync(full) || !fs.statSync(full).isFile()) return send(res, 404, 'Nicht gefunden', 'text/plain; charset=utf-8');
    return send(res, 200, fs.readFileSync(full), MIME[path.extname(full).toLowerCase()] || 'application/octet-stream');
  } catch (err) {
    return send(res, 400, { error: err.message || String(err) });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Shop-Admin läuft: http://127.0.0.1:${PORT}/admin`);
  console.log('Dieses Fenster offen lassen, solange du arbeitest. Mit Strg+C beenden.');
});
