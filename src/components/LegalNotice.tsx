import { useState, type ReactElement } from "react";
import { dayStart } from "../game/daily";
import { CONTACT_EMAIL, HOST, LEGAL_UPDATED } from "../legal";
import { browserRefusesTracking, isStatsOptedOut, setStatsOptedOut } from "../stats";

interface LegalNoticeProps {
  /** Leaves the page for today's song. */
  onClose: () => void;
  /** Where to write, CONTACT_EMAIL unless a test says otherwise; with none, no sentence names one. */
  contact?: string | null;
}

const updatedLabel = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeZone: "UTC" }).format(
  dayStart(LEGAL_UPDATED)
);

function Contact({ email }: { email: string }) {
  return <a href={`mailto:${email}`}>{email}</a>;
}

/** "Ne pas compter mes visites": the player's opposition to the audience measurement (src/stats.ts), on this device. */
function StatsOptOut() {
  const [optedOut, setOptedOut] = useState(isStatsOptedOut);
  const [refusedByBrowser] = useState(() => browserRefusesTracking());
  const toggle = () => {
    setStatsOptedOut(!optedOut);
    setOptedOut(!optedOut);
  };
  return (
    <>
      <label className="lyrix-checkbox">
        <input type="checkbox" checked={optedOut || refusedByBrowser} disabled={refusedByBrowser} onChange={toggle} />
        Ne pas compter mes visites sur cet appareil
      </label>
      {refusedByBrowser ? (
        <p>Ton navigateur demande déjà à ne pas être suivi&nbsp;: tes visites ne sont pas comptées.</p>
      ) : null}
    </>
  );
}

/**
 * The legal notice and the privacy policy, a page of their own
 * (/mentions-legales), linked from every screen's footer. Every word of it
 * must stay true of the code: a change to what the game keeps, sends or
 * loads changes this page in the same commit (src/legal.ts).
 */
export function LegalNotice({ onClose, contact = CONTACT_EMAIL }: LegalNoticeProps): ReactElement {
  return (
    <main className="lyrix-legal-page">
      <article className="lyrix-card lyrix-legal">
        <h1 className="lyrix-help-title">Mentions légales et confidentialité</h1>
        <p className="lyrix-help-lead">
          Lyrix est un jeu gratuit, sans compte, sans publicité et sans cookie.
        </p>

        <section aria-labelledby="lyrix-legal-publisher">
          <h2 id="lyrix-legal-publisher">Éditeur</h2>
          <p>
            Lyrix est édité à titre non professionnel par un particulier, qui a communiqué son identité à l'hébergeur
            ci-dessous (article 6 de la loi pour la confiance dans l'économie numérique).
            {contact ? (
              <>
                {" "}
                Pour le joindre&nbsp;: <Contact email={contact} />.
              </>
            ) : null}
          </p>
        </section>

        <section aria-labelledby="lyrix-legal-host">
          <h2 id="lyrix-legal-host">Hébergement</h2>
          <p>
            Le site et le serveur du jeu sont hébergés par {HOST.name}, {HOST.address}, {HOST.phone},{" "}
            <a href={HOST.url}>{HOST.url.replace(/^https:\/\/(www\.)?/, "")}</a>.
          </p>
        </section>

        <section aria-labelledby="lyrix-legal-rights">
          <h2 id="lyrix-legal-rights">Paroles et droits d'auteur</h2>
          <p>
            Les paroles appartiennent à leurs auteurs, compositeurs et éditeurs. Elles proviennent de{" "}
            <a href="https://lrclib.net">LRCLIB</a>, une base de paroles collaborative, et ne servent qu'au jeu.
            {contact ? (
              <>
                {" "}
                Un ayant droit qui souhaite le retrait d'une chanson peut écrire à <Contact email={contact} />
                &nbsp;: elle sera retirée sans délai.
              </>
            ) : null}
          </p>
          <p>
            Les pochettes d'album et les extraits de 30&nbsp;secondes, proposés une fois la chanson trouvée, appartiennent
            à leurs ayants droit, comme les 5&nbsp;premières secondes de ces extraits, proposées en indice après
            250&nbsp;essais. Le serveur du jeu les obtient de <a href="https://www.deezer.com">Deezer</a> (les
            pochettes, de l'éditeur pour les rares chansons que Deezer n'a pas) et te les envoie lui-même&nbsp;: ton
            navigateur ne contacte jamais Deezer. Un extrait ne se lance que si tu appuies dessus.
            L'appli Android n'affiche ni ces pochettes, ni ces extraits, ni les paroles complètes.
          </p>
          <p>Les polices Bricolage Grotesque et Figtree sont diffusées sous licence SIL Open Font License&nbsp;1.1.</p>
          {/* CC BY 3.0 (4.b) lets the credit sit wherever is reasonable: here, with the site's other credits. */}
          <p>
            Les scores de proximité des mots sont calculés avec le modèle{" "}
            <a href="https://fauconnier.github.io/#data">frWac2Vec</a> de Jean-Philippe Fauconnier, diffusé sous licence{" "}
            <a href="https://creativecommons.org/licenses/by/3.0/deed.fr">Creative Commons Attribution 3.0</a>.
          </p>
          <p>
            Les mots que le jeu connaît viennent de la liste{" "}
            <a href="https://github.com/words/an-array-of-french-words">an-array-of-french-words</a> de Zeke Sikelianos et
            Titus Wormer, diffusée sous licence MIT.
          </p>
        </section>

        <section aria-labelledby="lyrix-legal-privacy">
          <h2 id="lyrix-legal-privacy">Tes données</h2>
          <p>Lyrix ne te demande rien sur toi. Voici tout ce que le jeu traite, et pourquoi.</p>
          <dl className="lyrix-legal-list">
            <dt>Ta partie, sur ton appareil</dt>
            <dd>
              Ta progression, tes archives, ton thème, le salon où tu joues, le fait que la visite guidée t'a déjà été montrée, ta réponse à la proposition d'installer Lyrix et, si tu l'as fait, ton refus d'être
              compté sont enregistrés dans le stockage local de ton navigateur, pour que tu retrouves ta partie. Ce stockage est indispensable au jeu que tu demandes, il
              ne sert à rien d'autre et ne demande donc pas de consentement. Tu l'effaces en effaçant les données du site
              dans ton navigateur. Dans l'appli Android, le jeu retient aussi, le temps que l'appli reste ouverte, qu'il
              s'y trouve, pour ne pas y afficher ce que seul le site montre.
            </dd>
            <dt>Les mots que tu proposes</dt>
            <dd>
              En solo, ils sont envoyés au serveur du jeu, qui les vérifie sans les garder&nbsp;: ta progression te
              revient chiffrée, et c'est ton navigateur qui la conserve.
            </dd>
            <dt>Les salons</dt>
            <dd>
              Pour jouer à plusieurs, tu choisis un pseudo. Seuls les membres du salon le voient. Il est conservé, avec
              les mots proposés, dans le salon lui-même, jusqu'à ce que tout le monde en parte ou qu'il expire avec la
              chanson du jour, à minuit UTC. Il n'est jamais inscrit dans les journaux du serveur. Rien ne t'oblige à
              choisir un pseudo qui permette de t'identifier.
            </dd>
            <dt>Ton adresse IP</dt>
            <dd>
              Comme tout site, Lyrix la reçoit à chaque requête. Elle sert à t'envoyer les pages, à protéger le site des
              abus et à limiter le nombre de salons créés ou rejoints par minute&nbsp;; Lyrix ne la conserve pas, pas même
              pour la mesure d'audience (Umami s'en sert sans la garder, voir plus bas). Les
              journaux techniques du serveur, qui servent à diagnostiquer une panne, sont effacés au bout de quelques
              jours.
            </dd>
            <dt>Les erreurs du jeu</dt>
            <dd>
              Si le jeu rencontre une erreur dans ton navigateur, il envoie au serveur le message d'erreur, l'endroit du
              code concerné et l'écran où elle s'est produite, pour qu'elle soit corrigée. Rien qui te concerne&nbsp;: ni
              identifiant, ni ce que tu as tapé, ni le code d'un salon. Ces rapports sont effacés des journaux du serveur
              au bout de quelques jours et comptés anonymement avec les statistiques ci-dessous.
            </dd>
            <dt>Un seul autre service</dt>
            <dd>
              En dehors de la mesure d'audience Umami décrite plus bas, le site ne charge rien depuis un autre
              service&nbsp;: ni police, ni traceur publicitaire. Aucune donnée n'est vendue, partagée à des fins
              publicitaires ni utilisée pour te profiler.
            </dd>
          </dl>
          <p>
            Le responsable de ces traitements est l'éditeur. Ils reposent sur son intérêt légitime à faire fonctionner
            le jeu que tu utilises et à le protéger des abus (article 6.1.f du RGPD). Ses sous-traitants, {HOST.name}{" "}
            et Vercel, Inc. (qui héberge la mesure d'audience Umami), sont établis aux États-Unis et adhèrent au Data
            Privacy Framework UE–États-Unis, qui encadre ce transfert.
          </p>
        </section>

        <section aria-labelledby="lyrix-legal-audience">
          <h2 id="lyrix-legal-audience">Mesure d'audience</h2>
          <p>
            Pour savoir combien de personnes jouent et d'où elles viennent, ton navigateur envoie au serveur du jeu, quand
            tu quittes la page, un relevé de ta visite&nbsp;: les écrans vus, le nom du site qui t'a amené ici, la
            campagne du lien suivi (ses paramètres utm), et si Lyrix est ouvert en application. Le serveur y ajoute ton
            pays et ton type d'appareil (mobile, tablette ou ordinateur), déduits de la requête. Les parties sont
            comptées aussi&nbsp;: leur début, leur fin, le nombre d'essais et d'indices, les salons créés et rejoints.
          </p>
          <p>
            Aucun identifiant n'est créé ni lu&nbsp;: une visite ne peut être reliée à aucune autre, ni à toi, ni suivie
            d'un site à l'autre. Ces statistiques anonymes ne servent qu'à l'éditeur, sont conservées par{" "}
            {HOST.name} et effacées au bout de quelques mois. Ainsi limitée, cette mesure est dispensée de consentement
            (article 82 de la loi Informatique et Libertés, lignes directrices de la CNIL), mais tu peux t'y opposer.
            Rien n'est envoyé si ton navigateur demande à ne pas être suivi (Do Not Track, Global Privacy Control), ni
            si tu coches cette case&nbsp;:
          </p>
          <StatsOptOut />
          <p>
            Le site charge aussi Umami, un outil libre de mesure d'audience sans cookie, installé par l'éditeur sur son
            propre serveur chez Vercel. À chaque page vue, ton navigateur lui envoie l'adresse de la page, le site qui
            t'a amené ici, la langue et la taille de ton écran, ainsi que le nom de quelques boutons quand tu les utilises (créer un salon, révéler un indice, ouvrir les archives…) et, si Lyrix te propose de l'installer, ta réponse, jamais ce que tu tapes. Umami en déduit ton pays, ton navigateur et ton type
            d'appareil, et distingue les visiteurs par une empreinte anonymisée de ton adresse IP et de ton navigateur,
            renouvelée chaque mois&nbsp;: ton adresse IP n'est pas conservée, et aucun cookie ni identifiant n'est
            déposé sur ton appareil. Umami ne sert qu'à l'éditeur, n'envoie rien si ton navigateur demande à ne pas être suivi (Do
            Not Track), et s'arrête aussi quand tu coches la case ci-dessus.
          </p>
        </section>

        <section aria-labelledby="lyrix-legal-requests">
          <h2 id="lyrix-legal-requests">Tes droits</h2>
          <p>
            Tu peux demander l'accès à tes données, leur rectification ou leur effacement, en limiter le traitement ou
            t'y opposer
            {contact ? (
              <>
                , en écrivant à <Contact email={contact} />
              </>
            ) : null}
            . Sans compte, Lyrix ne sait pas relier une donnée à toi&nbsp;: il te
            sera peut-être demandé de quoi la retrouver, comme le code d'un salon. Tu peux aussi adresser une
            réclamation à la <a href="https://www.cnil.fr">CNIL</a>.
          </p>
        </section>

        <p className="lyrix-legal-updated">Dernière mise à jour&nbsp;: {updatedLabel}.</p>
        <button type="button" className="lyrix-button" onClick={onClose}>
          Retour au jeu
        </button>
      </article>
    </main>
  );
}
