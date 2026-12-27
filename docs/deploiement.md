# Secure Visio — déploiement de démonstration

L’interface est statique. L'API et le WebSocket nécessitent un seul processus Node
avec un disque persistant. Un redémarrage coupe les appels en cours. Ne pas lancer
plusieurs répliques. Ce mode n'utilise ni l'autorité locale ni les comptes LAN.

## Démo temporaire sans hébergeur ni Vercel

Sur Ubuntu x86-64, à la racine du projet, avec les dépendances Node installées :

```bash
npm run demo:install   # une fois, téléchargement et contrôle SHA-256 de cloudflared
npm run demo           # ouvre un lien HTTPS public temporaire, Ctrl+C pour arrêter
```

Le binaire est installé dans `.demo-tools/` (ignoré par Git) sans sudo.
Le script lance une instance sur un port libre de 127.0.0.1 et refuse les requêtes
tant que l'origine HTTPS exacte n'est pas connue. Un nouveau lien et deux comptes
en mémoire sont générés à chaque démarrage. Le lien permet d'afficher la page de
connexion ; il ne permet pas à lui seul de rejoindre une salle. Ne pas montrer
les mots de passe ou les codes d'invitation dans une capture ou une présentation.
Le terminal affiche aussi deux codes d'inscription à usage unique. L'invité
peut créer son compte avec **Create account**, un nom de 3 à 20 caractères,
un mot de passe de test de 8 caractères minimum et un code **Registration code**.
Ne pas lui envoyer le mot de passe d'un autre compte. Après utilisation des deux
codes, le bouton disparaît au prochain chargement. La démo ne conserve aucun
compte après Ctrl+C. Utiliser le même lien sur les deux appareils. Créer la salle
avec **Create private call** et partager le code d'appel séparément.
Garder le PC éveillé, le terminal ouvert et arrêter avec Ctrl+C à la fin.

Le tunnel Cloudflare sert l'interface, l'API et la signalisation WebSocket.
Il termine HTTPS : ne pas utiliser de vrais mots de passe. Les médias et le chat
WebRTC ne transitent pas par ce tunnel. La démo utilise STUN, pas de relais TURN.
Certains réseaux peuvent donc bloquer la connexion entre les pairs. Essayer le
Wi-Fi et un second réseau pour vérifier les appels. Ce mode n'est pas une
publication permanente. La procédure suivante est une alternative indépendante.

## 1. Serveur Node

Utiliser un hôte Linux avec Node 24 et un reverse proxy HTTPS sur la même machine.
Copier uniquement `package.json`, `package-lock.json`, `server.js`, `src/`,
`public/` et `scripts/online-account.mjs`. Ne pas transférer `data/`, `certs/`,
`.env`, les fichiers de configuration locaux ni les captures. Installer avec
`npm ci --omit=dev` et exécuter le processus avec un utilisateur non privilégié.

Configurer les variables du service côté serveur, pas sur Vercel :

- `BACKEND_ORIGIN` : origine HTTPS du serveur, sans chemin ni barre finale.
- `FRONTEND_ORIGIN` : origine exacte de l'interface Vercel, sans joker. Si omise,
  le serveur accepte son propre site. Mettre à jour après attribution de l'URL
  Vercel et redémarrer le service. Une URL de prévisualisation est une origine
  différente de celle de production.
- `JWT_SECRET` : secret dédié, généré avec `openssl rand -hex 32`, à stocker
  dans les secrets du service. Ne pas réutiliser un secret du LAN.
- `USERS_FILE` : chemin absolu sur le disque persistant, hors du répertoire public.
  Par défaut `data/online-users.json`. Garder ce fichier privé.
- `ALLOW_REGISTRATION=0`, `PORT=3000`. Le mode en ligne refuse les inscriptions ouvertes.
- Facultatif : `REGISTRATION_CODES` contient des codes aléatoires à usage unique,
  séparés par des virgules sans espace. Générer chaque code avec
  `openssl rand -hex 16`. Conserver cette variable dans les secrets du serveur,
  jamais dans le client. Seule l'empreinte du code consommé est enregistrée
  avec le compte. En l'absence de codes, seuls les comptes existants peuvent
  se connecter. Le bouton **Create account** est visible tant qu'un code reste.
- Facultatif : `TURN_URLS` et `TURN_SECRET` pour un relais TURN distinct avec
  identifiants temporaires compatibles coturn. Sans TURN certaines connexions
  entre réseaux différents échoueront. Ne jamais envoyer le secret au navigateur.

Sous Bash, avec les mêmes variables que le service, ajouter deux comptes **avant**
de démarrer Node. Utiliser un mot de passe distinct pour chaque compte :

```bash
read -rs -p 'Mot de passe du compte : ' pw; echo
printf '%s' "$pw" | npm run online:account -- alice
unset pw
```

Recommencer pour bob. Arrêter le service avant toute modification des comptes.
Démarrer via `npm run online` sous un superviseur de processus. Node écoute
sur 127.0.0.1 uniquement. Le proxy doit conserver le Host public et l'Origin
du navigateur, remplacer X-Forwarded-Proto par https et X-Forwarded-For par
l'adresse du client, et gérer la montée en WebSocket pour /ws. Configurer un
certificat TLS public. Ne pas ouvrir le port Node au réseau. Exemple Caddy
à adapter (remplacer le nom par le vrai domaine du serveur) :

```caddyfile
api.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

Vérifier `https://<domaine>/api/config` : réponse attendue sans code disponible
`{"allowRegistration":false}`. Avec un code disponible :
`{"allowRegistration":true,"registrationCodeRequired":true}`. Ne pas désactiver la validation TLS.

## 2. Interface Vercel

Dans le dépôt local, définir `BACKEND_ORIGIN` avec l'URL HTTPS publique, jamais
une adresse LAN. Générer le dossier d'envoi isolé :

```bash
npm run prepare:vercel
```

Entrer dans le dossier `dist-vercel-…` affiché par la commande. Il doit contenir
uniquement `public/` et `vercel.json`. Vérifier le compte avec
`npx vercel@latest whoami`. Utiliser uniquement l’équipe personnelle.
Dans ce dossier, lancer `npx vercel@latest --scope anwerr357s-projects` pour une
prévisualisation, créer un projet distinct, sans importer le dépôt. Ne pas
publier depuis la racine. Configurer `FRONTEND_ORIGIN` côté serveur avec l'URL de
prévisualisation et relancer le service. Une fois le test terminé, publier depuis
le même dossier lié avec `npx vercel@latest --prod --scope anwerr357s-projects`
et remplacer `FRONTEND_ORIGIN` par l'URL stable. Pour un changement de backend,
reconstruire le dossier et lier explicitement le même projet personnel.

## 3. Vérification

Utiliser deux comptes sur deux réseaux différents (Wi-Fi et partage mobile).
Vérifier HTTPS, connexion, refus d'un code invalide, audio, vidéo, chat, départ,
expiration du code et indicateur de transport. Ne pas publier de code en cours
de validité, de mot de passe, de JWT ou de capture contenant des données privées.
Vérifier la persistance des comptes après redémarrage. Ce test ne remplace pas
un audit de sécurité ou une validation de charge.
