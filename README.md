# Prospection stage

Outil pour trouver un stage en France dans la **création graphique**, le **développement web** et le **montage vidéo** :

1. trouver les entreprises actives dont le **nom** contient « développement web », « création graphique », « montage vidéo », etc. La source est l'annuaire officiel, [recherche-entreprises.api.gouv.fr](https://recherche-entreprises.api.gouv.fr) ;
2. noter l'e-mail de contact de chaque entreprise ;
3. leur envoyer une candidature personnalisée avec le CV.

## Deux façons de l'utiliser

### 🌐 Version en ligne (GitHub Pages)

Ouvre la page GitHub Pages du dépôt. Rien à installer.
- Recherche, liste, modèle de mail et aperçu.
- Les données restent dans ton navigateur (localStorage).
- L'envoi se fait en un clic via **« Ouvrir dans Gmail »**, avec le mail déjà rempli. Tu joins ton CV à la main, ou tu mets un lien `{cv_lien}` dans le modèle.

### 💻 Version locale (envoi automatique avec CV joint)

Il faut [Node.js](https://nodejs.org).

```
npm install
npm start
```

Puis ouvre http://localhost:3456. En plus de la version en ligne :
- **✉ Trouver** récupère automatiquement l'e-mail sur le site de l'entreprise ;
- le CV est joint automatiquement ;
- les mails sont envoyés par SMTP (Gmail avec un *mot de passe d'application*), un par un, avec une pause entre chaque et une limite par jour.

Les données locales (liste, CV, mot de passe d'application) sont dans `data/`. Ce dossier est exclu de Git et n'est donc jamais publié.

## Structure

- `docs/index.html` : l'interface, partagée par les deux versions ;
- `docs/core.js` : la logique partagée (recherche, filtres, modèle de mail) ;
- `server.js` : le serveur local (envoi SMTP, recherche d'e-mails, CV).
