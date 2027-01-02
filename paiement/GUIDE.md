# Brancher Stripe au pass royal (mode test, sans argent réel)

Ne mettez jamais votre RIB, votre clé Stripe ou la phrase secrète dans ce dépôt ni dans une conversation.
Les noms des menus peuvent varier un peu selon la version de Stripe ou de Cloudflare.

## 1. Stripe : le lien de paiement
1. Créez un compte sur https://dashboard.stripe.com et restez en **mode test** (ou « environnement de test »).
2. Ouvrez **Payment Links**, puis créez un lien.
3. Produit : `Pass royal Mega Fight`, **10,00 EUR**, paiement **unique**, quantité non modifiable.
4. Onglet **Après le paiement** : choisissez la redirection vers votre site et collez exactement :

   ```
   https://jbmaheo-cyber.github.io/mega-fight/?essai=1&paiement={CHECKOUT_SESSION_ID}
   ```
5. Créez le lien et copiez-le. Il commence par `https://buy.stripe.com/test_`.

## 2. Stripe : la clé limitée
1. Ouvrez **Développeurs**, puis **Clés API**, puis **Créer une clé limitée**.
2. Donnez seulement le droit **Lecture** à **Checkout Sessions**. Laissez tout le reste sur « Aucun ».
3. Copiez la clé (`rk_test_...`). Elle ne sert qu'à l'étape 3.

## 2 bis. Stripe : le reçu par e-mail
Dans **Paramètres**, **E-mails aux clients** (« Customer emails »), activez **Paiements réussis** (et **Remboursements**).
Stripe envoie alors un reçu à l'acheteur après chaque paiement réel. Aucun reçu ne part en mode test.

## 3. Cloudflare : le service
1. Créez un compte gratuit sur https://dash.cloudflare.com.
2. Ouvrez **Workers & Pages**, puis **Create application**, puis créez un Worker simple (« Hello World »). Nom conseillé : `mega-fight-pass`. Déployez.
3. Choisissez **Edit code**, effacez tout, collez le contenu de [service.js](service.js), puis **Deploy**.
4. Dans **Settings**, **Variables and Secrets**, ajoutez deux valeurs de type **Secret** :
   - `CLE_STRIPE` : la clé `rk_test_...`
   - `PHRASE` : une longue phrase au hasard, 20 caractères ou plus. Gardez-la en lieu sûr : si elle change, les anciens codes ne marchent plus.
5. Déployez, puis ouvrez l'adresse du service (`https://mega-fight-pass.votre-nom.workers.dev`). Elle doit afficher `{"etat":"ok","mode":"test"}`.

## 4. Relier le jeu
Donnez à Claude seulement ces deux adresses, qui ne sont pas secrètes :
- le lien `https://buy.stripe.com/test_...`
- l'adresse `https://....workers.dev`

## 5. Essayer
1. Ouvrez https://jbmaheo-cyber.github.io/mega-fight/?essai=1 (sauvegarde à part, le vrai jeu n'est pas touché).
2. Pass royal, Débloquer, Payer. Carte de test : `4242 4242 4242 4242`, une date future, trois chiffres au choix.
3. Le jeu revient et ouvre le pass tout seul. Un code de secours reste disponible.

## 6. Plus tard, pour de vrai
Avant : activité déclarée, conditions de vente et de remboursement, hébergement qui autorise la vente.
Ensuite : un lien et une clé en mode réel, avec l'adresse de retour `.../mega-fight/?paiement={CHECKOUT_SESSION_ID}` (sans `essai=1`).
