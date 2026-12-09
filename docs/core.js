// Logique partagée entre le serveur local (Node) et la version en ligne (GitHub Pages).
(function (root) {
  const API = 'https://recherche-entreprises.api.gouv.fr/search';

  const DEFAULT_TEMPLATE = {
    subject: 'Candidature spontanée – Stage à partir du {date_debut}',
    body: `Bonjour,

Actuellement en {formation}, je recherche un stage de {duree} à partir du {date_debut}, en création graphique, développement web et montage vidéo.

Le travail de {entreprise} à {ville} m'intéresse particulièrement et j'aimerais beaucoup contribuer à vos projets. {note}

Vous trouverez mon CV en pièce jointe, et mon portfolio ici : {portfolio}

Je reste disponible pour un échange à votre convenance.

Bien cordialement,
{prenom} {nom}
{telephone}`,
  };

  const DEFAULT_CONFIG = {
    prenom: '', nom: '', formation: 'BUT MMI', date_debut: '1er février 2027', duree: '10 semaines',
    telephone: '', portfolio: '', cv_lien: '',
    smtpHost: 'smtp.gmail.com', smtpPort: 465, smtpSecure: true, smtpUser: '', smtpPass: '',
    fromName: '', delaySec: 45, dailyMax: 40,
  };

  const norm = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  // Le mot-clé doit apparaître dans le NOM de l'entreprise (mots entiers, pluriel accepté)
  function nameMatches(company, keyword) {
    const tokens = norm([company.nom_complet, company.nom_raison_sociale, company.sigle,
      ...((company.siege && company.siege.liste_enseignes) || []), company.siege && company.siege.nom_commercial].filter(Boolean).join(' ')).split(' ');
    const set = new Set(tokens);
    return norm(keyword).split(' ').every((w) => set.has(w) || set.has(w + 's') || set.has(w + 'x'));
  }

  function titleCase(s) {
    return (s || '').toLowerCase().replace(/(^|[\s\-'’(])([a-zà-ÿ])/g, (m, a, b) => a + b.toUpperCase())
      .replace(/\b(Sas|Sarl|Eurl|Sa|Sasu|Sci|Snc)\b/g, (m) => m.toUpperCase());
  }

  function displayName(c) {
    // "NOM SOCIAL (ENSEIGNE)" -> on préfère l'enseigne si elle existe (et n'est pas un simple sigle)
    const m = /\(([^)]+)\)\s*$/.exec(c.nom_complet || '');
    const base = m && m[1].length > 3 ? m[1] : (c.nom_raison_sociale || c.nom_complet || '');
    return titleCase(base.replace(/\b(SASU|SAS|SARL|EURL|SA)\b/g, '').replace(/\s+/g, ' ').trim());
  }

  const NAF = {
    '62.01Z': 'Programmation informatique', '62.02A': 'Conseil en systèmes informatiques', '62.09Z': 'Autres activités informatiques',
    '63.11Z': 'Traitement de données, hébergement', '63.12Z': 'Portails Internet', '58.29C': 'Édition de logiciels',
    '74.10Z': 'Design (graphique, produit…)', '73.11Z': 'Agence de publicité', '73.12Z': 'Régie publicitaire',
    '70.21Z': 'Relations publiques, communication', '70.22Z': 'Conseil de gestion',
    '59.11A': 'Production de films TV', '59.11B': 'Films institutionnels et publicitaires', '59.11C': 'Production de films cinéma',
    '59.12Z': 'Post-production (montage)', '59.13A': 'Distribution de films', '59.14Z': 'Projection de films',
    '59.20Z': 'Enregistrement sonore', '60.20A': 'Édition de chaînes TV', '74.20Z': 'Photographie', '90.03A': 'Création artistique (arts plastiques)',
    '90.03B': 'Autre création artistique', '90.01Z': 'Arts du spectacle', '18.12Z': 'Imprimerie', '18.13Z': 'Prépresse',
    '58.14Z': 'Édition de revues', '82.30Z': 'Organisation d’événements', '85.59A': 'Formation continue', '47.91B': 'Vente à distance',
  };
  const CREATIVE_NAF = new Set(['62.01Z', '62.02A', '62.09Z', '63.11Z', '63.12Z', '58.29C', '74.10Z', '73.11Z', '73.12Z', '70.21Z',
    '59.11A', '59.11B', '59.11C', '59.12Z', '59.20Z', '60.20A', '74.20Z', '90.03A', '90.03B', '18.13Z']);

  function toCompany(r, keyword) {
    const s = r.siege || {};
    return {
      siren: r.siren, nom: r.nom_complet, nomAffiche: displayName(r),
      ville: titleCase(s.libelle_commune || ''), cp: s.code_postal || '', departement: s.departement || '', adresse: s.adresse || '',
      naf: r.activite_principale || '', activite: NAF[r.activite_principale] || r.activite_principale || '',
      categorie: r.categorie_entreprise || '', effectif: r.tranche_effectif_salarie || '', creation: r.date_creation || '',
      motsCles: [keyword], email: '', site: '', note: '',
      statut: 'a_contacter', envoiDate: null, erreur: null, ajoute: new Date().toISOString(),
    };
  }

  // Parcourt toutes les pages de l'API pour chaque mot-clé. `companies` est un objet indexé par SIREN, modifié sur place.
  async function runSearch(opts, companies, job, onPage) {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    async function apiGet(params, attempt = 0) {
      const res = await fetch(API + '?' + new URLSearchParams(params), { signal: AbortSignal.timeout(20000) });
      if (res.status === 429 && attempt < 5) { await sleep(1500 * (attempt + 1)); return apiGet(params, attempt + 1); }
      if (!res.ok) throw new Error(`API ${res.status}`);
      return res.json();
    }
    Object.assign(job, { running: true, stop: false, found: 0, added: 0, scanned: 0, error: null });
    try {
      for (const keyword of opts.keywords) {
        if (job.stop) break;
        job.keyword = keyword; job.page = 0; job.pages = 0;
        let page = 1, totalPages = 1;
        do {
          const params = { q: keyword, per_page: 25, page, etat_administratif: 'A' };
          if (opts.departement) params.departement = opts.departement;
          const data = await apiGet(params);
          totalPages = Math.min(data.total_pages || 1, 400); // l'API plafonne à 10 000 résultats
          job.page = page; job.pages = totalPages;
          for (const r of data.results || []) {
            job.scanned++;
            if (!nameMatches(r, keyword)) continue;
            if (opts.excludeEI && String(r.nature_juridique || '').startsWith('1')) continue; // entrepreneurs individuels
            if (opts.excludeOpposition && r.opposition_diffusion_commerciale) continue;
            if (opts.onlyCreative && !CREATIVE_NAF.has(r.activite_principale)) continue;
            job.found++;
            const existing = companies[r.siren];
            if (existing) { if (!existing.motsCles.includes(keyword)) existing.motsCles.push(keyword); }
            else { companies[r.siren] = toCompany(r, keyword); job.added++; }
          }
          if (onPage) onPage();
          page++;
          await sleep(180); // l'API autorise 7 requêtes / seconde
        } while (page <= totalPages && !job.stop);
      }
    } catch (e) {
      job.error = e.message;
    } finally {
      job.running = false;
      if (onPage) onPage();
    }
  }

  function fill(tpl, c, cfg) {
    const vars = {
      entreprise: c.nomAffiche, ville: c.ville, activite: c.activite, note: c.note || '',
      prenom: cfg.prenom, nom: cfg.nom, formation: cfg.formation, date_debut: cfg.date_debut, duree: cfg.duree,
      telephone: cfg.telephone, portfolio: cfg.portfolio, cv_lien: cfg.cv_lien || '',
    };
    return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  }

  const EXPORT_COLS = ['siren', 'nomAffiche', 'nom', 'ville', 'cp', 'adresse', 'activite', 'naf', 'email', 'site', 'statut', 'envoiDate', 'note'];
  function toCsv(companies) {
    const cell = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    return '﻿' + [EXPORT_COLS.join(';'), ...companies.map((c) => EXPORT_COLS.map((k) => cell(c[k])).join(';'))].join('\r\n');
  }

  const Core = { API, DEFAULT_TEMPLATE, DEFAULT_CONFIG, NAF, CREATIVE_NAF, norm, nameMatches, titleCase, displayName, toCompany, runSearch, fill, toCsv };
  if (typeof module !== 'undefined' && module.exports) module.exports = Core; else root.Core = Core;
})(typeof window !== 'undefined' ? window : globalThis);
