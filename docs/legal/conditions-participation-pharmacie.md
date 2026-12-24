# Conditions de participation des pharmacies

Version en vigueur : 2026-12-04-v1 · Statut : Active · Contact : info@pharmasoins.ca

Le texte servi par l’API (`/relay/v1/terms`) et son empreinte SHA-256 constituent la version de référence; toute modification du texte change l’empreinte.

## 1. Nature et limites du service

Pharmasoins est un service technique de découverte et de transmission. Il ne fournit pas de soins, ne pose pas de diagnostic et ne remplace ni le jugement d’un pharmacien ni les obligations professionnelles de la pharmacie. Le service est complémentaire et **non urgent**. Il n’offre aucun délai de transmission, de réponse ou de prise en charge garanti, et aucune disponibilité continue n’est promise (aucun SLA).

La pharmacie maintient un processus téléphonique ou un autre moyen indépendant pour les patients qui ne peuvent pas ou ne veulent pas utiliser le service.

Pharmasoins est une plateforme québécoise gratuite, à but non lucratif et à code source ouvert sous licence GNU GPLv3. Le compte pharmacie sert strictement à la sécurité et à la confidentialité des patients : la plateforme ne fait aucune collecte de données à des fins commerciales et ne vend ni ne revend aucune donnée.

## 2. Réception technique et révision clinique

Un accusé technique (HTTP 202, sauvegarde locale, message « envoyé ») ne prouve pas que la pharmacie a reçu la demande ni qu’un membre du personnel l’a lue. La réception par le système de la pharmacie, la lecture par le personnel, l’assignation à un pharmacien et la révision clinique sont des états distincts.

Avant tout transfert, les réponses du patient sont conservées localement dans son navigateur. Une demande non réclamée reste accessible par code QR pendant 48 heures; après ce délai le code QR expire et le patient doit créer une nouvelle demande. Une fois la demande réclamée par une pharmacie, le dossier suit le cycle de conservation de cette pharmacie, sous sa responsabilité, jusqu’à sa fermeture ou son expiration.

Si le lien avec la pharmacie est interrompu, le patient est orienté vers le téléphone de la pharmacie. Aucune file d’attente centrale indéfinie et aucun repli clinique central ne sont promis.

## 3. Chiffrement et confiance

Les enveloppes de demande et de réponse sont chiffrées entre le navigateur et le connecteur de la pharmacie : le texte des enveloppes est chiffré de bout en bout, mais la plateforme ne garantit pas un chiffrement de bout en bout du service complet. La plateforme relaie du texte chiffré et voit des métadonnées d’acheminement. Elle distribue aussi la clé publique et le JavaScript public : un poste central compromis pourrait techniquement substituer une clé ou lire le contenu avant chiffrement. Les clés privées et les dossiers cliniques restent contrôlés par la pharmacie.

Le chiffrement ne protège pas contre un poste de pharmacie compromis, un navigateur compromis ou une erreur de destination.

## 4. Confidentialité et rôles

La pharmacie demeure responsable du traitement des dossiers patients qu’elle contrôle et des décisions cliniques. La plateforme agit comme intermédiaire technique et ne reçoit pas les réponses cliniques, les mots de passe du personnel ni les sessions cliniques.

Une assistance par intelligence artificielle (IA) peut faciliter certaines étapes du parcours : pour le patient, en générant des questions cliniques ciblées pendant la saisie du formulaire (après filtrage local dans le navigateur) ; pour l’équipe de la pharmacie, en aidant à documenter, structurer et traduire les résumés cliniques vers la langue du tableau de bord. Des filtres techniques en deux couches retirent les identifiants directs (nom complet, numéro RAMQ, date de naissance remplacée par une tranche de 5 ans, téléphone, courriel et adresse) avant l’envoi ; toutefois, cette minimisation technique ne constitue pas une anonymisation juridique au sens de la Loi 25 ou de la LRSSS, et le pharmacien demeure tenu de vérifier les champs de texte libre avant toute inférence externe. L’inférence gérée transite par un proxy québécois à Montréal (`ca-montreal-1`, `api.pharmasoins.ca` DNS-Only, zéro journalisation des contenus sur disque) vers **CQL Canada direct (`https://direct.api.cql.ca/v1`, Colombie-Britannique, `Digby-Dart-1` / mode *Approfondi* `DeepSeek-V4.1-Flash-1214`, politique ZDR — zéro rétention, aucun entraînement, aucun outil web externe)** ; ce traitement hors Québec requiert une EFVP documentée (art. 17 Loi 25 / art. 78 LRSSS) et la DPA CQL (`privacy@cql.ca`) à moins d’utiliser un serveur local auto-hébergé ou le mode hors ligne. L’IA ne sert jamais à poser un diagnostic, aucun triage automatisé ni calculateur posologique n’est produit, et le pharmacien conserve l’entière responsabilité clinique. En cas d’urgence : 911 · Info-Santé : 811.

Le coffre-fort de la pharmacie — chiffré, installé sans déploiement lourd et contrôlé par la pharmacie — ne conserve aucune donnée de santé de patient sur les serveurs centraux de la plateforme.

Les renseignements d’inscription et les métadonnées opérationnelles sont traités par la plateforme et ses fournisseurs d’hébergement. Les questions relatives à la vie privée doivent être adressées à info@pharmasoins.ca; il ne faut jamais envoyer de renseignements de santé personnels (PHI) par courriel.

La pharmacie et la plateforme doivent documenter une entente de confidentialité et une évaluation des facteurs relatifs à la vie privée (EFVP), y compris pour tout traitement hors Québec. Une case à cocher ne remplace ni ces documents, ni les décisions cliniques de la pharmacie.

## 5. Responsabilités de la pharmacie

La pharmacie confirme que la personne qui accepte est autorisée à l’engager et que les renseignements fournis sont exacts. Elle maintient ses obligations professionnelles, ses règles de conservation, sa vérification d’identité, ses procédures d’incident et ses moyens de secours.

La pharmacie ne doit pas utiliser le service pour des situations urgentes. Les urgences relèvent du 911; les conseils non urgents peuvent passer par Info-Santé 811 ou la pharmacie.

Le pharmacien conserve son autonomie clinique complète. Il peut refuser une consultation, notamment lorsqu’elle sort de son champ d’exercice, qu’elle soulève un risque clinique ou que les renseignements sont insuffisants. En cas de refus, le patient en est avisé et est invité à consulter une autre pharmacie.

## 6. Droit impératif

Aucune clause de ces conditions ne vise à exclure ou limiter une responsabilité que la loi applicable interdit d’exclure ou de limiter, notamment en cas de préjudice corporel ou moral, de faute intentionnelle ou de faute lourde, ni à priver une personne d’un droit impératif.

Les articles 1437, 1474, 1475 et 1476 du Code civil du Québec, ainsi que toute autre règle impérative applicable, encadrent ces conditions et ne peuvent être écartés.

## 7. Acceptation

L’acceptation doit être un geste explicite, non précoché, lié à la version et à l’empreinte exactes présentées, et horodatée par le serveur. Les acceptations antérieures ne sont ni déduites, ni reconstituées, ni remplacées par une nouvelle version. Une pharmacie existante sans acceptation reste sans acceptation.

La pharmacie peut révoquer son acceptation ou mettre fin au service en tout temps, sans préavis, par les moyens de contact indiqués.
