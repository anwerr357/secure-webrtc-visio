# Fiche de validation — Secure Visio sur deux appareils

**État initial : à exécuter.** Utiliser deux appareils distincts A et B sur le
même réseau privé. A héberge le serveur et ouvre aussi le navigateur. Ne pas
confondre cette vérification avec trois sessions Chrome sur une seule machine.

| À renseigner | Valeur |
|---|---|
| Date, version du dépôt, version Node.js | — |
| Appareil A : système, navigateur, connexion | — |
| Appareil B : système, navigateur, connexion | — |
| Adresse IPv4 et port du serveur, type de réseau | — |

## 1. Préparation sur A

```bash
npm ci
npm run test:lan
ip -4 -br addr
export LAN_IP=192.168.1.10    # remplacer par l'IPv4 de A
npm run certs -- --lan       # seulement à la première installation, au changement d'IP ou au renouvellement
npm run lan
```

Utiliser l'adresse HTTPS affichée, **pas** localhost sur B. Transmettre
uniquement `certs/lan/ca.pem`. Comparer l'empreinte SHA-256 sur les deux
appareils, en personne, avant d'approuver l'autorité dans les navigateurs.
En cas de divergence ou d'alerte de certificat, arrêter le test. Voir
[les consignes de confiance](../README.md#on-a-lan-two-machines).
Ne jamais transmettre de clé privée, de JWT, de mot de passe ou de code
d'invitation dans le compte rendu. Utiliser des comptes de test distincts.

Après création des comptes, arrêter le serveur avec Ctrl+C puis relancer
`ALLOW_REGISTRATION=0 npm run lan` dans le même terminal. Les utilisateurs
doivent se reconnecter. Ce réglage ne modifie ni les comptes ni les certificats.

## 2. Scénarios manuels

Inscrire **OK**, **Échec** ou **Non testé** et une observation par ligne.
Tester un mauvais code avant le premier accès à la caméra sur B. Utiliser un
casque pour repérer plus facilement l'écho.

| Étape | Manipulation et résultat attendu | Observation |
|---|---|---|
| Accès | A et B ouvrent la même URL HTTPS sans alerte ; le navigateur affiche une connexion sécurisée. | — |
| Inscription | Après fermeture des inscriptions, le bouton de création disparaît et les deux comptes existants peuvent se connecter. | — |
| Création | A sélectionne **Create private call**. A obtient un code privé ; aucune option TURN n'est affichée. | — |
| Refus | B saisit un code erroné. B reste dans le salon d'attente, sans demande de caméra ni de micro ; A ne voit pas de nouveau pair. | — |
| Admission | B saisit le bon code. Les deux noms apparaissent une seule fois. Chaque navigateur affiche l'image de l'autre après autorisation. | — |
| Son | A et B parlent chacun à leur tour ; chacun entend l'autre. Tester **Mute mic** puis réactiver. | — |
| Vidéo | Couper et réactiver la caméra de B. L'audio reste actif. Tester le partage d'écran puis le retour à la caméra. | — |
| Chat | Envoyer un texte différent depuis chaque appareil. Le destinataire voit le bon nom et le texte exact. | — |
| QoS | Après 15 secondes, relever les valeurs ci-dessous. Le chemin attendu est `host` ; le débit vidéo doit être non nul si la caméra est active. | — |
| Départ | B raccroche. Sa tuile disparaît chez A et ses périphériques se libèrent. B peut revenir tant que A est présent. | — |
| Fin | A et B raccrochent. Réutiliser l'ancien code : refus sans activation des périphériques. | — |
| Déconnexion | Cliquer sur **Sign out**. Le navigateur revient à la connexion et ne conserve ni le code ni le chat à l'écran. | — |

## 3. Relevé QoS

Les chiffres sont à relever sur la tuile **distante** après stabilisation.
Noter « indisponible » plutôt que 0 pour un indicateur absent.

| Sens | Chemin ICE | RTT (ms) | Perte (%) | Gigue (ms) | Débit envoyé (kbit/s) | Résolution et i/s | Niveau |
|---|---|---:|---:|---:|---:|---|---|
| A → B, affichage chez A | — | — | — | — | — | — | — |
| B → A, affichage chez B | — | — | — | — | — | — | — |

## 4. Vérification de la signalisation et des médias

- Dans les outils de développement, vérifier que la connexion `/ws` utilise
  WSS. Ne pas exporter les messages d'authentification, les codes ou le SDP brut.
- Dans Chrome, ouvrir `chrome://webrtc-internals` avant le test. Sur la connexion
  active, observer la paire ICE sélectionnée, l'état DTLS et les compteurs audio
  et vidéo en réception. Consigner uniquement les valeurs utiles, sans exporter
  de trace complète. Une empreinte SDP seule ne prouve pas qu'un flux a circulé.
- Si la page est accessible mais la vidéo ne passe pas, vérifier l'isolation
  des clients Wi-Fi et les règles de pare-feu entre A et B. Conserver les
  protections actives ; ne pas exposer le serveur à Internet.
- Si une alerte TLS apparaît, vérifier l'IP, la date, la CA et l'empreinte.
  Ne pas contourner l'alerte.

## 5. Compléments automatisés

```bash
npm test                         # inclut les tests sur la boucle locale
LAN=1 npm run e2e                # Chrome, LAN_IP exportée, certutil sous Linux
npm run congestion               # variante TURN isolée dans Docker, pas le mode LAN
```

Sous Ubuntu, installer `libnss3-tools` et vérifier l’empreinte de la CA avant
le test. Chrome utilise une base de certificats temporaire, sans modifier le
profil habituel. Lancer le test sans sudo.

Le test Chrome utilise trois contextes et des médias simulés sur **une seule
machine**. Il ne remplace pas les étapes 1 à 4. Pour le test de congestion,
noter séparément les valeurs avant, pendant et après la perturbation.

**Conclusion à remplir :** validation LAN réussie / partielle / non réalisée.
Préciser les échecs et les étapes non exécutées. Après la démonstration,
arrêter le serveur et retirer la confiance accordée à la CA de test.
