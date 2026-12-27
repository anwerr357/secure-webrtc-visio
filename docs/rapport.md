# Secure Visio — visioconférence WebRTC sur réseau local

**Objectif.** Établir un appel audio et vidéo entre navigateurs, contrôler
l'accès à l'appel, observer la qualité de service et réduire le débit vidéo
quand le réseau se dégrade. Le mode LAN est la configuration de référence.
La variante TURN sert à étudier le relais et la congestion séparément.

**État du projet.** Les contrôles de protocole et la logique d'adaptation
sont testés sans ouvrir de port. La [fiche de validation](validation-lan.md)
distingue ces vérifications du test physique encore à réaliser. Les mesures
historiques de la section 5 ne sont pas des mesures du nouveau mode LAN.

## 1. Architecture et flux

```text
                      Serveur Node.js / Express / ws
                    Comptes • JWT • salons • invitations
                        /                          \
         HTTPS + WSS   /                            \   HTTPS + WSS
                      /                              \
              Navigateur A                         Navigateur B
              RTCPeerConnection  <---------------> RTCPeerConnection
                        Audio/vidéo : SRTP et SRTCP
                        Chat : SCTP sur DTLS
                        Chemin choisi par ICE
```

Le serveur fournit l'interface, authentifie les comptes et transmet la
signalisation. Dans le mode LAN, les participants s'échangent directement les
médias et le chat. Il n'y a ni serveur STUN externe ni relais TURN configuré :
`/api/ice` renvoie une liste vide. ICE vérifie tout de même la connectivité entre
les candidats des navigateurs. Un chemin `host` décrit le type du candidat local,
pas une preuve que chaque paquet est resté sur une interface donnée [1, 2].

Dans le mode TURN, le relais transporte les paquets chiffrés quand la liaison
directe est impossible ou lorsqu'on force le relais. Les identifiants TURN
temporaires sont délivrés par le serveur aux comptes authentifiés [3].
Ce mode de développement ne reprend pas le contrôle d'admission du mode LAN.

Une connexion par paire forme un maillage. Pour *n* participants, il y a
*n(n−1)/2* liaisons et chaque navigateur envoie jusqu'à *n−1* copies de ses
médias. La limite de six participants représente quinze liaisons, pas une
garantie de capacité. Un serveur SFU serait une autre architecture pour réduire
le débit montant des clients ; il n'est pas implémenté ici.

## 2. Séquence d'un appel privé

```text
A                             Serveur                          B
| POST /api/login → JWT A        |        JWT B ← POST /api/login |
| auth(JWT A) ──────────────────>|<────────────────── auth(JWT B) |
|<──────────────── welcome       |       welcome ────────────────>|
| create ───────────────────────>|                                |
|<──────── joined(invitation)    |                                |
| ············· code transmis par un canal privé ················>|
|                                |<─────────────────── join(code) |
|<───────────── peer-joined(B)   |    joined(liste des pairs) ───>|
|<────────────────── offer SDP ──|<───────────────────────────────|
| answer SDP ───────────────────>|───────────────────────────────>|
|<──────────── candidats ICE ───>|<────────────── candidats ICE ──>|
|<══════════ DTLS, puis médias chiffrés et DataChannel ══════════>|
|                                |<──────────────────────── leave |
|<──────────────── peer-left(B)  |                                |
| leave ────────────────────────>|   salon vide : code invalidé   |
```

Le navigateur qui rejoint un salon envoie une offre à chaque participant déjà
présent. Cette règle évite que les deux côtés démarrent la même négociation
simultanément. Le SDP décrit notamment les codecs, les paramètres de transport
et l'empreinte du certificat DTLS. Les candidats ICE peuvent être échangés
pendant la négociation. La demande d'accès aux périphériques commence après
`joined` ; un refus d'admission ne doit pas activer la caméra [4].

## 3. Sécurité : ce que le système protège

| Risque | Contrôle | Limite |
|---|---|---|
| Faux serveur | Certificat TLS avec l'IP du serveur, CA dédiée et empreinte vérifiée hors bande | Le navigateur doit faire confiance à la bonne CA ; ne jamais ignorer une alerte. |
| Accès depuis un autre réseau ou site | Écoute sur l'IPv4 choisie, contrôle du sous-réseau et de Host, origine stricte pour WSS | Le filtrage du serveur n'est pas une règle de pare-feu pour le trafic pair à pair. |
| Vol de mot de passe ou de session | Sel par compte, scrypt, JWT avec audience et expiration de deux heures, TLS, limitation des requêtes | Un jeton volé reste utilisable jusqu'à son expiration. La déconnexion locale ne révoque pas le JWT côté serveur. |
| Entrée dans un appel | Compte authentifié et code aléatoire de 128 bits, salon limité à six comptes distincts | Le code est réutilisable jusqu'au départ du dernier participant. Il ne prouve pas l'identité civile. |
| Signalisation indésirable | Vérification du destinataire, des membres du salon, des champs et du type ; taille maximale de 64 Kio | Les contrôles de forme ne constituent pas un parseur SDP ni une protection contre un participant malveillant. |
| Écoute des médias | DTLS pour négocier les clés, SRTP pour les médias, SRTCP pour les rapports, DTLS pour le canal de données [5] | Le serveur de signalisation reste un tiers de confiance. Le projet ne vérifie pas les empreintes des pairs par un second canal. |

Le serveur signe les JWT avec une clé aléatoire au démarrage si `JWT_SECRET`
est absent. Dans ce cas, le redémarrage impose une nouvelle connexion.
Le fichier des comptes est local et prévu pour **un seul processus**. Les
inscriptions peuvent être fermées avec `ALLOW_REGISTRATION=0` une fois les
comptes créés. Les fichiers privés et la base de comptes ne doivent pas être
inclus dans une remise du projet.

## 4. Mesure et adaptation de la qualité

Le navigateur interroge `getStats()` une fois par seconde et par pair [6].
Le tableau distingue la vidéo envoyée, la vidéo reçue et la qualité du
trajet montant vue par le destinataire.

| Indicateur | Calcul ou source |
|---|---|
| Débit vidéo en kbit/s | 8 × variation des octets / variation du temps en millisecondes. Le premier relevé sert de référence. |
| Perte vidéo reçue | Variation des paquets perdus / variation des paquets attendus, en %. |
| Perte et gigue en émission | Rapports `remote-inbound-rtp` du pair distant. La gigue est convertie de secondes en millisecondes. |
| RTT | Temps aller-retour des rapports distants ; mesure de la paire ICE en attendant le premier rapport. |
| Chemin | Type du candidat local de la paire sélectionnée. |

L'application déclenche un changement si **un seul** seuil est dépassé.
Les seuils ci-dessous sont des choix de conception, pas des garanties de QoS.

| Niveau | Perte | RTT | Gigue | Plafond vidéo | Réduction de résolution | Images/s max. |
|---|---:|---:|---:|---:|---:|---:|
| Bon | Sous les seuils | Sous les seuils | Sous les seuils | 1 500 kbit/s | ×1 | 30 |
| Dégradé | > 2 % | > 250 ms | > 30 ms | 500 kbit/s | ÷2 | 24 |
| Congestionné | > 8 % | > 500 ms | > 60 ms | 150 kbit/s | ÷4 | 15 |

Deux relevés consécutifs plus mauvais suffisent pour descendre. Il faut cinq
relevés meilleurs pour remonter d'un niveau. Un retour de « congestionné »
à « bon » prend donc au moins dix relevés favorables. Le navigateur conserve
son propre contrôle de congestion : `setParameters()` fixe des plafonds, pas
un débit constant. L'adaptation vise la vidéo et ne modifie pas les paramètres
du microphone.

## 5. Résultats et limites de l'expérience

**Historique du dépôt.** Le README rapporte une expérience avec deux
navigateurs, coturn et 15 % de pertes injectées sur le relais. Elle n'a pas
été reproduite lors de la finalisation du mode LAN.

| Phase | Résolution / cadence | Débit vidéo envoyé |
|---|---|---:|
| Avant la perturbation | 640 × 360, 20 i/s | 313 kbit/s |
| Pendant les pertes | 240 × 135, 15 i/s | 89 kbit/s |
| Après retrait | 640 × 360, 20 i/s | 322 kbit/s |

Le débit observé pendant la perturbation est inférieur d'environ 72 % à la
valeur initiale. Le retour à 322 kbit/s est compatible avec une récupération,
mais une seule séquence ne suffit pas pour attribuer cette évolution à la
seule politique applicative. Le navigateur adapte lui aussi son débit. Pour
comparer les approches, il faudrait répéter la séquence avec et sans plafonds
applicatifs, à conditions identiques.

[Capture historique de l'appel](screenshot-call.png) ·
[Capture historique en congestion](screenshot-congested.png).

**Vérifications de cette version.** Les 18 tests sans port réseau couvrent les
échanges HTTPS/WSS en mémoire, les contrôles d'admission, la persistance des
comptes, la validation des messages, la libération des pistes et la logique
QoS. Ils ne démontrent ni la réception des médias entre deux machines, ni
l'absence d'alerte de certificat dans un navigateur. Ces points restent à
renseigner dans la fiche de validation.

## 6. Pourquoi une signalisation personnalisée plutôt que SIP ?

| | WebSocket JSON de Secure Visio | SIP sur WebSocket |
|---|---|---|
| Gestion d'appel | Événements de salon et échange direct des descriptions entre pairs | Transactions et dialogues SIP, notamment INVITE, ACK et BYE [7, 8] |
| Intégration | Client et serveur contrôlés par le projet | Adapté à une infrastructure SIP et à des services de téléphonie existants |
| Compromis | Protocole simple à inspecter, mais propre à cette application | Plus d'interopérabilité potentielle, au prix d'une pile et d'une configuration supplémentaires |

Le choix porte sur la signalisation, pas sur le chiffrement du média. Le
projet utilise WebRTC et son API de signalisation personnalisée ; il ne
déploie ni serveur SIP ni passerelle téléphonique.

## Références

1. [RFC 8825 — Vue d'ensemble de WebRTC](https://www.rfc-editor.org/rfc/rfc8825.html)
2. [RFC 8445 — ICE](https://www.rfc-editor.org/rfc/rfc8445.html)
3. [RFC 8656 — TURN](https://www.rfc-editor.org/rfc/rfc8656.html)
4. [W3C — WebRTC, descriptions de session et candidats ICE](https://www.w3.org/TR/webrtc/)
5. [RFC 8827 — Architecture de sécurité WebRTC](https://www.rfc-editor.org/rfc/rfc8827.html)
6. [W3C — Statistiques WebRTC](https://www.w3.org/TR/webrtc-stats/)
7. [RFC 3261 — SIP](https://www.rfc-editor.org/rfc/rfc3261.html)
8. [RFC 7118 — SIP sur WebSocket](https://www.rfc-editor.org/rfc/rfc7118.html)
