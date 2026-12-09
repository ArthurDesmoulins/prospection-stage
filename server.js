// Prospection stage — serveur local
// Recherche d'entreprises via l'API publique recherche-entreprises.api.gouv.fr
// puis envoi de candidatures personnalisées par SMTP avec le CV en pièce jointe.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const nodemailer = require('nodemailer');

const PORT = Number(process.env.PORT) || 3456;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PUBLIC_DIR = path.join(__dirname, 'docs');
const Core = require('./docs/core.js');
const { DEFAULT_TEMPLATE, DEFAULT_CONFIG } = Core;

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------------------------------------------------------------- base locale
function loadDb() {
  try {
    const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db.config = { ...DEFAULT_CONFIG, ...(db.config || {}) };
    db.template = db.template || { ...DEFAULT_TEMPLATE };
    db.companies = db.companies || {};
    db.sentLog = db.sentLog || [];
    return db;
  } catch {
    return { companies: {}, config: { ...DEFAULT_CONFIG }, template: { ...DEFAULT_TEMPLATE }, sentLog: [], cv: null };
  }
}
let db = loadDb();
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db, null, 1));
    fs.renameSync(tmp, DB_FILE);
  }, 150);
}

// ---------------------------------------------------------------- utilitaires
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// ---------------------------------------------------------------- recherche
const job = { running: false, stop: false, keyword: '', page: 0, pages: 0, found: 0, added: 0, scanned: 0, error: null };
const runSearch = (opts) => Core.runSearch(opts, db.companies, job, save);


// ---------------------------------------------------------------- recherche d'e-mail sur le site
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const BAD_EMAIL = /\.(png|jpe?g|gif|svg|webp|css|js)$|sentry|wixpress|example\.|domain\.|email\.com|votre|your|@2x|godaddy|cloudflare/i;

async function fetchText(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'Mozilla/5.0 (prospection-stage-local)' } });
    if (!res.ok) return '';
    const txt = await res.text();
    return txt.slice(0, 1_500_000);
  } catch { return ''; }
}

async function findEmails(site) {
  let base = site.trim();
  if (!/^https?:\/\//i.test(base)) base = 'https://' + base;
  const u = new URL(base);
  const host = u.hostname.replace(/^www\./, '');
  const paths = ['', '/contact', '/contact/', '/nous-contacter', '/mentions-legales', '/mentions-legales/', '/a-propos'];
  const found = new Map();
  for (const p of paths) {
    const html = await fetchText(u.origin + p);
    if (!html) continue;
    const decoded = html.replace(/&#64;|&#x40;|\[at\]|\(at\)/gi, '@').replace(/%40/g, '@');
    for (const m of decoded.match(EMAIL_RE) || []) {
      const e = m.toLowerCase().replace(/^mailto:/, '');
      if (BAD_EMAIL.test(e)) continue;
      found.set(e, (found.get(e) || 0) + 1);
    }
    if ([...found.keys()].some((e) => e.endsWith('@' + host))) break;
  }
  // tri : même domaine que le site d'abord, puis contact@/hello@…, puis fréquence
  const score = (e) => (e.endsWith('@' + host) ? 100 : 0) + (/^(contact|hello|bonjour|info|studio|agence|rh|jobs|recrutement)@/.test(e) ? 10 : 0) + found.get(e);
  return [...found.keys()].sort((a, b) => score(b) - score(a));
}

// ---------------------------------------------------------------- recherche automatique du site web
// On devine des adresses à partir du nom (nom.fr, nom.com, nom-avec-tirets.fr…), puis on vérifie
// que le site appartient bien à l'entreprise : SIREN présent (mentions légales) ou nom distinctif présent.
const dns = require('node:dns').promises;

const LEGAL = new Set(['sas', 'sasu', 'sarl', 'eurl', 'sa', 'sci', 'snc', 'scop', 'selarl']);
const STOP = new Set(['et', 'de', 'la', 'le', 'les', 'l', 'd', 'du', 'des', 'en', 'a', 'au', 'aux', 'the', 'and']);
// mots trop courants : un nom composé uniquement de ces mots ne suffit pas à prouver que le site est le bon
const GENERIC = new Set(['agence', 'studio', 'studios', 'creation', 'creations', 'graphique', 'graphiques', 'graphisme', 'graphiste', 'design', 'designer',
  'web', 'webdesign', 'video', 'videos', 'production', 'productions', 'prod', 'communication', 'com', 'digital', 'digitale', 'numerique', 'media', 'medias',
  'groupe', 'group', 'conseil', 'conseils', 'developpement', 'dev', 'montage', 'atelier', 'societe', 'soc', 'ste', 'france', 'services', 'service',
  'solutions', 'audiovisuel', 'audiovisuelle', 'motion', 'films', 'film', 'image', 'images', 'visuel', 'visuelle', 'marketing', 'internet', 'site', 'sites',
  'informatique', 'edition', 'editions', 'publicite', 'pub', 'creative', 'creatif', 'concept', 'compagnie', 'cie', 'international', 'applicat', 'application',
  'votre', 'notre', 'vos', 'nos', 'mon', 'ma', 'mes', 'pour', 'tous', 'tout', 'toutes', 'pro', 'plus', 'net', 'online', 'expert', 'experts', 'expansion',
  'corp', 'operator', 'sigle', 'regionale', 'regional', 'formation', 'metiers', 'impression', 'interactive', 'interactivite', 'realisations', 'realisation',
  'agency', 'creations', 'nouvelle', 'nouveau', 'grand', 'sud', 'nord', 'est', 'ouest', 'paris', 'lyon']);
const PARKED = /domaine est (a|à) vendre|domain (is )?for sale|buy this domain|sedo|parkingcrew|this domain (has been|is) (registered|parked)|site en construction|under construction|nom de domaine.{0,40}(disponible|réservé)|hostinger.{0,40}parked/i;

const nameTokens = (s) => Core.norm(s).split(' ').filter((t) => t && !LEGAL.has(t) && !STOP.has(t));
const isDistinct = (x) => !GENERIC.has(x) && x.length >= 4;

// Tous les « noms » possibles d'une entreprise : nom affiché, raison sociale, enseigne, et chaque morceau des noms à rallonge
function companyNames(c) {
  const raw = [c.nomAffiche, (c.nom || '').replace(/\s*\([^)]*\)\s*$/, ''), (/\(([^)]+)\)\s*$/.exec(c.nom || '') || [])[1]].filter(Boolean);
  const out = new Set(raw);
  for (const n of raw) for (const part of n.split(/\s+[-–|\/]\s+|\s*\/\s*|\bsigle\b/i)) if (part.trim().length >= 3) out.add(part.trim());
  return [...out];
}

function siteCandidates(c) {
  const slugs = [];
  for (const n of companyNames(c)) {
    const t = nameTokens(n);
    if (!t.length) continue;
    slugs.push(t.join(''), t.join('-'));
    const distinct = t.filter(isDistinct);
    if (distinct.length && t.length > 1) slugs.push(distinct.join(''), distinct.join('-'));
  }
  const uniq = [...new Set(slugs)].filter((s) => s.length >= 3 && s.length <= 63 && !GENERIC.has(s));
  const hosts = [];
  for (const s of uniq) for (const tld of ['fr', 'com']) hosts.push(s + '.' + tld);
  return [...new Set(hosts)].slice(0, 16);
}

async function fetchPage(url) {
  try {
    const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'Mozilla/5.0 (prospection-stage-local)' } });
    if (!res.ok) return null;
    return { url: res.url, html: (await res.text()).slice(0, 1_500_000) };
  } catch { return null; }
}

// 'siren' = le numéro SIREN apparaît (preuve forte) ; 'nom' = le nom complet, avec un mot distinctif, apparaît dans le texte
function verifyText(html, c, host) {
  const flat = html.replace(/&nbsp;|&#160;/g, '').replace(/[\s.  -]/g, '');
  if (c.siren && flat.includes(c.siren)) return 'siren';
  if (PARKED.test(html)) return null;
  const text = ' ' + Core.norm(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')) + ' ';
  for (const n of companyNames(c)) {
    const t = nameTokens(n);
    if (!(t.some(isDistinct) && t.join('').length >= 5 && text.includes(' ' + t.join(' ') + ' '))) continue;
    // nom d'un seul mot : trop risqué, sauf si l'adresse du site est exactement ce mot (keopz.fr pour « Keopz »)
    if (t.length === 1 && (host || '').replace(/^www./, '').split('.')[0] !== t[0]) continue;
    return 'nom';
  }
  return null;
}

// liens vers les mentions légales / CGU trouvés sur la page d'accueil, + chemins habituels
function legalLinks(html, origin) {
  const links = new Set();
  for (const m of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    if (!/mention|l[ée]gal|cgu|cgv|conditions|imprint/i.test(m[1] + ' ' + m[2])) continue;
    try { const u = new URL(m[1], origin); if (u.origin === origin) links.add(u.href); } catch {}
  }
  for (const p of ['/mentions-legales', '/mentions-legales/', '/mentions']) links.add(origin + p);
  return [...links].slice(0, 5);
}

async function findSite(c) {
  for (const host of siteCandidates(c)) {
    let ok = false;
    try { await dns.lookup(host); ok = true; } catch { try { await dns.lookup('www.' + host); ok = true; } catch {} }
    if (!ok) continue;
    const home = (await fetchPage('https://' + host)) || (await fetchPage('https://www.' + host)) || (await fetchPage('http://' + host));
    if (!home) continue;
    const origin = new URL(home.url).origin;
    const finalHost = new URL(home.url).hostname;
    let proof = verifyText(home.html, c, finalHost);
    if (proof !== 'siren') {
      for (const url of legalLinks(home.html, origin)) {
        const page = await fetchPage(url);
        if (!page) continue;
        const v = verifyText(page.html, c, finalHost);
        if (v === 'siren') { proof = 'siren'; break; }
        proof = proof || v;
      }
    }
    if (proof) return { site: origin.replace(/^https?:\/\//, '').replace(/^www\./, ''), proof };
  }
  return null;
}

const siteJob = { running: false, stop: false, total: 0, done: 0, sites: 0, siren: 0, emails: 0, current: '' };

async function runFindSites(sirens) {
  Object.assign(siteJob, { running: true, stop: false, total: sirens.length, done: 0, sites: 0, siren: 0, emails: 0, current: '' });
  const queue = [...sirens];
  async function worker() {
    while (queue.length && !siteJob.stop) {
      const c = db.companies[queue.shift()];
      if (!c) { siteJob.done++; continue; }
      siteJob.current = c.nomAffiche;
      try {
        const r = await findSite(c);
        c.siteCherche = true;
        if (r) {
          c.site = r.site; c.siteVerif = r.proof; siteJob.sites++;
          if (r.proof === 'siren') siteJob.siren++;
          if (!c.email) {
            const emails = await findEmails(c.site);
            if (emails.length) { c.email = emails[0]; siteJob.emails++; }
          }
        }
      } catch {}
      siteJob.done++;
      save();
    }
  }
  try { await Promise.all([worker(), worker(), worker(), worker()]); }
  finally { siteJob.running = false; siteJob.current = ''; save(); }
}

// ---------------------------------------------------------------- envoi
const fill = (tpl, c) => Core.fill(tpl, c, db.config);

function transporter() {
  const c = db.config;
  return nodemailer.createTransport({
    host: c.smtpHost, port: Number(c.smtpPort), secure: !!c.smtpSecure,
    auth: { user: c.smtpUser, pass: c.smtpPass },
  });
}

function buildMail(c, to) {
  const cfg = db.config;
  const mail = {
    from: cfg.fromName ? `"${cfg.fromName}" <${cfg.smtpUser}>` : cfg.smtpUser,
    to,
    subject: fill(db.template.subject, c),
    text: fill(db.template.body, c),
  };
  if (db.cv && fs.existsSync(path.join(DATA_DIR, db.cv.file))) {
    mail.attachments = [{ filename: db.cv.name, path: path.join(DATA_DIR, db.cv.file) }];
  }
  return mail;
}

const sentToday = () => {
  const d = new Date().toISOString().slice(0, 10);
  return db.sentLog.filter((l) => l.ok && !l.test && l.date.startsWith(d)).length;
};

const sender = { running: false, stop: false, total: 0, done: 0, current: '', nextAt: null, error: null };

function checkReady() {
  const c = db.config;
  if (!c.smtpUser || !c.smtpPass) return 'Configure ton adresse et ton mot de passe d’application SMTP (onglet Mail & CV).';
  if (!db.cv) return 'Ajoute ton CV (onglet Mail & CV).';
  return null;
}

async function runSend(sirens) {
  Object.assign(sender, { running: true, stop: false, total: sirens.length, done: 0, error: null });
  const t = transporter();
  try {
    for (const siren of sirens) {
      if (sender.stop) break;
      if (sentToday() >= db.config.dailyMax) { sender.error = `Limite quotidienne atteinte (${db.config.dailyMax}). Reprends demain.`; break; }
      const c = db.companies[siren];
      if (!c || !c.email || c.statut === 'envoye') { sender.done++; continue; }
      sender.current = c.nomAffiche;
      try {
        await t.sendMail(buildMail(c, c.email));
        c.statut = 'envoye'; c.envoiDate = new Date().toISOString(); c.erreur = null;
        db.sentLog.push({ date: c.envoiDate, siren, to: c.email, ok: true });
      } catch (e) {
        c.statut = 'erreur'; c.erreur = e.message;
        db.sentLog.push({ date: new Date().toISOString(), siren, to: c.email, ok: false, error: e.message });
        if (/auth|535|534|login/i.test(e.message)) { sender.error = 'Connexion SMTP refusée : ' + e.message; save(); break; }
      }
      sender.done++;
      save();
      if (sender.done < sender.total && !sender.stop) {
        const wait = Number(db.config.delaySec) * 1000 * (0.8 + Math.random() * 0.4);
        sender.nextAt = Date.now() + wait;
        const end = Date.now() + wait;
        while (Date.now() < end && !sender.stop) await sleep(300);
        sender.nextAt = null;
      }
    }
  } finally {
    sender.running = false; sender.current = ''; save();
  }
}

// ---------------------------------------------------------------- HTTP
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const ch of req) { size += ch.length; if (size > 15e6) throw new Error('Requête trop grosse'); chunks.push(ch); }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}
const publicConfig = () => { const { smtpPass, ...rest } = db.config; return { ...rest, hasPass: !!smtpPass }; };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, 'index.html')), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && p === '/core.js') {
      return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, 'core.js')), 'text/javascript; charset=utf-8');
    }
    if (p === '/api/state' && req.method === 'GET') {
      return send(res, 200, {
        companies: Object.values(db.companies), config: publicConfig(), template: db.template,
        cv: db.cv ? { name: db.cv.name, size: db.cv.size } : null, job, sender: { ...sender }, siteJob, sentToday: sentToday(),
      });
    }
    if (p === '/api/status' && req.method === 'GET') return send(res, 200, { job, sender, siteJob, sentToday: sentToday() });

    if (req.method !== 'POST') return send(res, 404, { error: 'Introuvable' });
    const body = await readJson(req);

    if (p === '/api/search') {
      if (job.running) return send(res, 409, { error: 'Une recherche est déjà en cours.' });
      const keywords = [...new Set((body.keywords || []).map((k) => k.trim()).filter(Boolean))];
      if (!keywords.length) return send(res, 400, { error: 'Choisis au moins un mot-clé.' });
      runSearch({ keywords, departement: (body.departement || '').trim(), excludeEI: !!body.excludeEI,
        excludeOpposition: body.excludeOpposition !== false, onlyCreative: !!body.onlyCreative });
      return send(res, 200, { ok: true });
    }
    if (p === '/api/search/stop') { job.stop = true; return send(res, 200, { ok: true }); }

    if (p === '/api/company') {
      const c = db.companies[body.siren];
      if (!c) return send(res, 404, { error: 'Entreprise inconnue' });
      for (const k of ['email', 'site', 'note', 'nomAffiche', 'statut']) if (k in body) c[k] = String(body[k]).trim();
      save();
      return send(res, 200, c);
    }
    if (p === '/api/companies/delete') {
      for (const s of body.sirens || []) delete db.companies[s];
      save();
      return send(res, 200, { ok: true });
    }
    if (p === '/api/find-email') {
      const c = db.companies[body.siren];
      if (!c) return send(res, 404, { error: 'Entreprise inconnue' });
      if (body.site) c.site = body.site.trim();
      if (!c.site) return send(res, 400, { error: 'Renseigne d’abord le site web.' });
      const emails = await findEmails(c.site);
      if (emails.length && !c.email) c.email = emails[0];
      save();
      return send(res, 200, { emails, company: c });
    }
    if (p === '/api/find-sites') {
      if (siteJob.running) return send(res, 409, { error: 'Une recherche de sites est déjà en cours.' });
      const pool = (body.sirens && body.sirens.length ? body.sirens : Object.keys(db.companies))
        .filter((s) => db.companies[s] && !db.companies[s].site && (body.retry || !db.companies[s].siteCherche));
      if (!pool.length) return send(res, 400, { error: 'Aucune entreprise sans site à traiter (déjà toutes essayées).' });
      runFindSites(pool);
      return send(res, 200, { ok: true, count: pool.length });
    }
    if (p === '/api/find-sites/stop') { siteJob.stop = true; return send(res, 200, { ok: true }); }
    if (p === '/api/config') {
      for (const k of Object.keys(DEFAULT_CONFIG)) {
        if (!(k in body)) continue;
        if (k === 'smtpPass' && !body[k]) continue; // champ vide = on garde l'ancien
        db.config[k] = typeof DEFAULT_CONFIG[k] === 'number' ? Number(body[k]) : typeof DEFAULT_CONFIG[k] === 'boolean' ? !!body[k] : String(body[k]).trim();
        // Google affiche le mot de passe d'application en 4 blocs séparés par des espaces : on les retire
        if (k === 'smtpPass' || k === 'smtpUser') db.config[k] = db.config[k].replace(/\s+/g, '');
      }
      save();
      return send(res, 200, publicConfig());
    }
    if (p === '/api/template') {
      db.template = { subject: String(body.subject || ''), body: String(body.body || '') };
      save();
      return send(res, 200, db.template);
    }
    if (p === '/api/cv') {
      const buf = Buffer.from(body.data || '', 'base64');
      if (!buf.length) return send(res, 400, { error: 'Fichier vide' });
      const ext = path.extname(body.name || '.pdf').toLowerCase() || '.pdf';
      const file = 'cv' + ext;
      fs.writeFileSync(path.join(DATA_DIR, file), buf);
      db.cv = { name: path.basename(body.name || 'CV.pdf'), file, size: buf.length };
      save();
      return send(res, 200, db.cv);
    }
    if (p === '/api/preview') {
      const c = db.companies[body.siren] || { nomAffiche: 'Studio Exemple', ville: 'Lyon', activite: 'Design', note: '' };
      return send(res, 200, { subject: fill(db.template.subject, c), body: fill(db.template.body, c) });
    }
    if (p === '/api/test-smtp') {
      const err = checkReady(); if (err) return send(res, 400, { error: err });
      const c = db.companies[body.siren] || { nomAffiche: 'Studio Exemple', ville: 'Lyon', activite: 'Design', note: '' };
      const mail = buildMail(c, db.config.smtpUser);
      mail.subject = '[TEST] ' + mail.subject;
      try {
        await transporter().sendMail(mail);
      } catch (e) {
        if (/535|BadCredentials|Invalid login/i.test(e.message)) {
          return send(res, 400, { error: 'Gmail refuse la connexion : utilise un mot de passe d’application (16 lettres, créé sur myaccount.google.com/apppasswords), pas ton mot de passe Gmail habituel. La validation en deux étapes doit être activée.' });
        }
        throw e;
      }
      db.sentLog.push({ date: new Date().toISOString(), to: db.config.smtpUser, ok: true, test: true });
      save();
      return send(res, 200, { ok: true, to: db.config.smtpUser });
    }
    if (p === '/api/send') {
      if (sender.running) return send(res, 409, { error: 'Un envoi est déjà en cours.' });
      const err = checkReady(); if (err) return send(res, 400, { error: err });
      const sirens = (body.sirens || []).filter((s) => db.companies[s]?.email && db.companies[s].statut !== 'envoye');
      if (!sirens.length) return send(res, 400, { error: 'Aucune entreprise sélectionnée avec un e-mail et pas encore contactée.' });
      runSend(sirens);
      return send(res, 200, { ok: true, count: sirens.length });
    }
    if (p === '/api/send/stop') { sender.stop = true; return send(res, 200, { ok: true }); }

    if (p === '/api/export') {
      const csv = Core.toCsv(Object.values(db.companies));
      return send(res, 200, csv, 'text/csv; charset=utf-8');
    }
    return send(res, 404, { error: 'Introuvable' });
  } catch (e) {
    return send(res, 500, { error: e.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Prospection stage : http://localhost:${PORT}`);
});
