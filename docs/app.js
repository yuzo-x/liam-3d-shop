// Statischer Shop: Angebote aus offers.json, Bestellung wird als Nachricht an Liam vorbereitet.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const eur = n => Number(n || 0).toLocaleString('de-DE', {style:'currency', currency:'EUR'});

// Farbnamen → Anzeige-Farbe (unbekannte Namen bekommen Grau)
const SWATCHES = {
  'schwarz':'#0a0a0a','weiß':'#f2f2f2','weiss':'#f2f2f2','grau':'#8a8a92','silber':'#c9c9cf',
  'rot':'#e5484d','orange':'#ff7a1a','gelb':'#f5c542','grün':'#30a46c','gruen':'#30a46c','neon grün':'#7CFF6B',
  'blau':'#3b82f6','hellblau':'#7dd3fc','lila':'#8b5cf6','pink':'#ec4899','braun':'#8b5a2b',
  'beige':'#d8c3a5','transparent':'linear-gradient(135deg,#2a2a2e 0 45%,#9a9aa3 45% 55%,#2a2a2e 55%)'
};
const swatch = name => SWATCHES[String(name).trim().toLowerCase()] || '#6e6e78';

let data = { contact: {}, categories: [], offers: [] };
let offers = [], activeCat = 'Alle', current = null, pickedColor = '', lastText = '';

function toast(msg){
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3500);
}

function renderCats(){
  const used = new Set(offers.map(o => o.category));
  const list = ['Alle', ...data.categories.filter(c => used.has(c) || c === activeCat)];
  $('#cats').innerHTML = list.map(c =>
    `<button class="chip ${c === activeCat ? 'on' : ''}" data-cat="${esc(c)}">${esc(c)}</button>`).join('');
}
$('#cats').onclick = e => {
  const b = e.target.closest('[data-cat]'); if (!b) return;
  activeCat = b.dataset.cat; renderCats(); renderGrid();
};

function renderGrid(){
  const vis = offers.filter(o => activeCat === 'Alle' || o.category === activeCat);
  $('#status').hidden = vis.length > 0;
  $('#status').textContent = offers.length ? 'In dieser Kategorie gibt es gerade nichts.' : 'Noch keine Angebote – schau bald wieder vorbei.';
  $('#grid').innerHTML = vis.map(o => `
    <article class="card item">
      <div class="pic">
        ${o.image ? `<img src="images/${esc(o.image)}" alt="${esc(o.title)}" loading="lazy">` : 'kein Bild'}
        <span class="tag">${esc(o.category)}</span>
      </div>
      <div class="body">
        <h3>${esc(o.title)}</h3>
        <p class="muted">${esc(o.desc || '')}</p>
        ${(o.colors || []).length ? `<div class="dots">${o.colors.map(c => `<i title="${esc(c)}" style="background:${swatch(c)}"></i>`).join('')}</div>` : ''}
        <div class="foot"><strong>${eur(o.price)}</strong><button class="btn sm" data-order="${esc(o.id)}">Bestellen</button></div>
      </div>
    </article>`).join('');
}
$('#grid').onclick = e => {
  const b = e.target.closest('[data-order]'); if (b) openOrder(b.dataset.order);
};

function openOrder(id){
  current = offers.find(o => o.id === id); if (!current) return;
  $('#mTitle').textContent = current.title;
  $('#mPrice').textContent = eur(current.price) + ' · bar bei Liam bezahlen';
  $('#orderForm').reset(); $('#oMsg').textContent = '';
  pickedColor = '';
  const colors = current.colors || [];
  $('#colorBox').hidden = !colors.length;
  $('#colorOpts').innerHTML = colors.map(c =>
    `<button type="button" class="swatch" data-color="${esc(c)}" title="${esc(c)}" aria-label="${esc(c)}" style="background:${swatch(c)}"></button>`).join('');
  $('#colorName').textContent = '';
  $('#modal').hidden = false;
}
$('#colorOpts').onclick = e => {
  const b = e.target.closest('[data-color]'); if (!b) return;
  pickedColor = b.dataset.color;
  document.querySelectorAll('#colorOpts .swatch').forEach(s => s.classList.toggle('on', s === b));
  $('#colorName').textContent = '· ' + pickedColor;
  $('#oMsg').textContent = '';
};
$('#mClose').onclick = () => $('#modal').hidden = true;
$('#modal').onclick = e => { if (e.target.id === 'modal') $('#modal').hidden = true; };
$('#sClose').onclick = () => $('#sendModal').hidden = true;
$('#sendModal').onclick = e => { if (e.target.id === 'sendModal') $('#sendModal').hidden = true; };

$('#orderForm').onsubmit = e => {
  e.preventDefault();
  const d = Object.fromEntries(new FormData(e.target));
  if ((current.colors || []).length && !pickedColor){
    $('#oMsg').textContent = 'Bitte eine Farbe auswählen.';
    return;
  }
  const qty = Math.max(1, Math.min(20, parseInt(d.qty) || 1));
  const total = (Number(current.price) || 0) * qty;
  const lines = [
    `Bestellung: ${current.title}`,
    pickedColor ? `Farbe: ${pickedColor}` : null,
    `Anzahl: ${qty}`,
    `Gesamt: ${eur(total)} (bar bei Übergabe)`,
    `Name: ${String(d.name).trim()}`,
    `Klasse: ${String(d.klasse).trim()}`,
    d.note ? `Notiz: ${String(d.note).trim()}` : null,
  ].filter(Boolean);
  lastText = lines.join('\n');
  showSend();
  $('#modal').hidden = true;
};

function showSend(){
  $('#sendText').textContent = lastText;
  const c = data.contact || {};
  const wa = String(c.whatsapp || '').replace(/\D/g, '');
  $('#waBtn').hidden = !wa;
  if (wa) $('#waBtn').href = 'https://wa.me/' + wa + '?text=' + encodeURIComponent(lastText);
  $('#mailBtn').hidden = !c.email;
  if (c.email) $('#mailBtn').href = 'mailto:' + c.email + '?subject=' + encodeURIComponent('Bestellung Schul-Shop') + '&body=' + encodeURIComponent(lastText);
  $('#sMsg').textContent = !wa && !c.email ? 'Kontakt ist noch nicht eingetragen. Kopiere den Text und schick ihn Liam direkt.' : '';
  $('#sendModal').hidden = false;
}
$('#copyBtn').onclick = async () => {
  try {
    await navigator.clipboard.writeText(lastText);
    $('#sMsg').textContent = 'Kopiert.';
  } catch {
    $('#sMsg').textContent = 'Kopieren nicht möglich – bitte den Text markieren und kopieren.';
  }
};

async function load(){
  try {
    const r = await fetch('offers.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error();
    data = await r.json();
    // Angebote ohne eigene Farbauswahl bekommen die globale Farbliste
    offers = (data.offers || []).filter(o => o.active !== false)
      .map(o => ({ ...o, colors: Array.isArray(o.colors) ? o.colors : (data.colors || []) }));
    renderCats(); renderGrid();
  } catch {
    $('#status').textContent = 'Die Angebote konnten nicht geladen werden.';
  }
}
load();
