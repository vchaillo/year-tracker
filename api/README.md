# API Year Tracker pour Raccourcis

Cette API ajoute une occurrence à une activité déjà créée dans Year Tracker. Pour le premier test, crée l’activité « Cigarette » dans le catalogue. Le serveur fixe le compte Firebase et l’activité. Il utilise la date du jour dans le fuseau configuré, par défaut Europe/Paris.

## 1. Configurer Firebase

1. Dans Firebase Authentication, relève ton **UID** dans la liste des utilisateurs.
2. Dans Firestore, ouvre `users/{UID}/settings/calendar`, puis le tableau `activities`. Relève le champ `id` de l’activité « Cigarette ».
3. Dans Google Cloud IAM, crée un compte de service dédié dans le projet Year Tracker et attribue-lui le rôle **Cloud Datastore User** (`roles/datastore.user`). Crée sa clé JSON et transfère-la directement au VPS. Les bibliothèques serveur utilisent IAM pour les accès à Firestore.

## 2. Préparer le VPS

Avec l’utilisateur qui exécutera PM2 et recevra le déploiement SSH, par exemple `github-bot` :

```bash
install -d -m 700 ~/.config/year-tracker-api
chmod 600 ~/.config/year-tracker-api/firebase-service-account.json
openssl rand -hex 32
```

Place la clé Firebase à l’emplacement indiqué par la commande `chmod` avant de lancer celle-ci. Garde le jeton produit par OpenSSL pour l’iPhone. Pour calculer son empreinte sans l’écrire dans l’historique du terminal :

```bash
read -r -s -p 'Jeton Raccourcis : ' tracker_token
printf '\n'
printf '%s' "$tracker_token" | sha256sum
unset tracker_token
```

Crée `~/.config/year-tracker-api/.env` avec des droits `600`. Remplace les valeurs entre chevrons. Utilise un port libre sur le VPS.

```dotenv
FIREBASE_PROJECT_ID=year-tracker-2fd4a
GOOGLE_APPLICATION_CREDENTIALS=/home/github-bot/.config/year-tracker-api/firebase-service-account.json
TRACKER_UID=<uid-firebase>
TRACKER_ACTIVITY_ID=<id-de-cigarette>
TRACKER_TOKEN_SHA256=<première-colonne-de-sha256sum>
TRACKER_TIME_ZONE=Europe/Paris
PORT=5012
```

Vérifie que Node.js 22 ou plus récent, npm, PM2, curl et flock sont disponibles pour cet utilisateur. Si Node ou PM2 est installé via NVM, le shell SSH non interactif peut avoir un PATH différent. Dans ce cas, crée `~/.config/year-tracker-api/deploy-env` pour charger NVM et sélectionner la version utilisée sur ton VPS.

```bash
export NVM_DIR="$HOME/.nvm"
source "$NVM_DIR/nvm.sh"
nvm use 26
```

Si le service de démarrage PM2 existe déjà pour ce compte, le workflow réutilise ce service. Sinon, lance `pm2 startup` sous ce compte, puis exécute la commande sudo affichée par PM2. Chaque déploiement réussi exécute `pm2 save`.

## 3. Activer le déploiement GitHub

Dans **Settings → Secrets and variables → Actions** du dépôt, ajoute les valeurs suivantes.

| Type | Nom | Valeur |
| --- | --- | --- |
| Variable | `YEAR_TRACKER_VPS_HOST` | Nom d’hôte ou IP SSH du VPS |
| Variable | `YEAR_TRACKER_VPS_USER` | Compte SSH qui exécute PM2, par exemple `github-bot` |
| Variable facultative | `YEAR_TRACKER_VPS_PORT` | Port SSH si différent de 22 |
| Secret | `YEAR_TRACKER_VPS_KEY` | Clé privée SSH dédiée au déploiement, sans passphrase pour le workflow |
| Secret | `YEAR_TRACKER_VPS_KNOWN_HOSTS` | Ligne known_hosts du VPS, vérifiée depuis la console Hostinger ou une connexion de confiance |
| Variable | `YEAR_TRACKER_API_ENABLED` | `true` après la configuration |

Installe la clé publique correspondante dans `~/.ssh/authorized_keys` du compte de déploiement. La clé hôte épinglée doit correspondre au nom ou à l’IP utilisé dans le workflow. Avec un port non standard, utilise la forme `[hôte]:port` dans known_hosts.

Lance **Actions → Deploy Year Tracker API → Run workflow** sur `main`. Les changements sous `api/` déclenchent ensuite le déploiement automatiquement. Le workflow prépare une version isolée, relance uniquement `year-tracker-api`, puis vérifie que la version attendue répond à `/health`. En cas d’échec au démarrage, il réactive la version précédente lorsqu’elle existe.

Sur le VPS :

```bash
pm2 status year-tracker-api
curl -fsS http://127.0.0.1:5012/health
```

## 4. Publier l’URL HTTPS

Crée un enregistrement DNS vers le VPS, puis un vhost Nginx. Remplace `tracker-api.example.com` par ton sous-domaine et adapte le port si nécessaire. L’API écoute uniquement sur `127.0.0.1`.

```nginx
server {
    listen 80;
    server_name tracker-api.example.com;
    client_max_body_size 1k;

    location / {
        proxy_pass http://127.0.0.1:5012;
        proxy_set_header Host $host;
        proxy_connect_timeout 3s;
        proxy_read_timeout 20s;
    }
}
```

Vérifie la configuration avec `sudo nginx -t`, recharge Nginx, puis lance `sudo certbot --nginx --redirect -d tracker-api.example.com`. Teste ensuite `https://tracker-api.example.com/health` avant de configurer Raccourcis.

## 5. Créer le raccourci « Ajouter une cigarette »

1. Installe l’app gratuite [Actions de Sindre Sorhus](https://apps.apple.com/fr/app/actions/id1586435171), puis ouvre-la une fois. Dans Raccourcis, ajoute son action **Generate UUID**.
2. Ajoute **Obtenir le contenu de l’URL**, puis choisis **POST** vers `https://tracker-api.example.com/v1/occurrences`.
3. Ajoute les en-têtes **Authorization** avec la valeur `Bearer <ton-jeton>` et **Idempotency-Key** avec la variable issue de **Générer un UUID**. Si Raccourcis demande un corps, choisis **JSON** et laisse les champs vides.
4. Lance le raccourci puis ouvre l’activité « Cigarette » dans Year Tracker pour vérifier que son compteur a augmenté d’une unité. Le JSON renvoyé contient `activityId`, `date`, `count` et `replayed`.

Une nouvelle exécution produit un nouvel UUID et ajoute une occurrence. Si tu ajoutes une relance automatique au même lancement, réutilise le premier UUID. Le serveur répond `201` pour un nouvel ajout et `200` lorsque l’UUID a déjà été enregistré. Le compte est lié au jeton côté serveur. Garde le raccourci contenant ce jeton privé.

Une modification manuelle du compteur dans l’interface peut remplacer sa valeur. Pour le test, attends que l’ajout soit visible avant de modifier ce même compteur. Le compteur, les distances, durées et notes sont stockés dans le document Firestore existant.
