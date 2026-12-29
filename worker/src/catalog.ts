import { FIRST_SONG_DAY } from "../../src/game/daily";

export interface CatalogEntry {
  id: string;
  artist: string;
  title: string;
}

// Well-known French-language songs spanning several decades, chosen for being
// easy to find on a crowd-sourced lyrics database. LRCLIB has no "popular
// songs" endpoint, so these lists decide the song of each day: one list per
// calendar month (UTC), as many songs as the month has days, the month's day N
// playing its Nth song. A song is played once, ever.
//
// The month after the current one must always be listed in full (pinned in
// tests/unit/worker/catalog.test.ts, which fails from the 1st of a month until
// the next one is written). Run `npm run catalog:check` on a new list: it
// fails on a song under 60 words (SHORT_SONG_WORDS, scripts/lib/catalogAudit.ts).
//
// An id is a slug of the title. Never change or remove one that has been
// played: a round in progress, or an archived one, names its song by id.
// Should `npm run catalog:check` refuse a song before its day, replace it with
// one of SPARES (and take that one out of SPARES).

const OCTOBER_2026: readonly CatalogEntry[] = [
  { id: "la-tribu-de-dana", artist: "Manau", title: "La Tribu de Dana" },
  { id: "elle-a-les-yeux-revolver", artist: "Marc Lavoine", title: "Elle a les yeux revolver" },
  { id: "moi-lolita", artist: "Alizée", title: "Moi... Lolita" },
  { id: "le-sud", artist: "Nino Ferrer", title: "Le Sud" },
  { id: "sauver-lamour", artist: "Daniel Balavoine", title: "Sauver l'amour" },
  { id: "cest-quand-le-bonheur", artist: "Cali", title: "C'est quand le bonheur ?" },
  { id: "il-est-cinq-heures-paris-seveille", artist: "Jacques Dutronc", title: "Il est cinq heures, Paris s'éveille" },
  { id: "le-vent-nous-portera", artist: "Noir Désir", title: "Le vent nous portera" },
  { id: "les-corons", artist: "Pierre Bachelet", title: "Les Corons" },
  { id: "une-belle-histoire", artist: "Michel Fugain", title: "Une belle histoire" },
  { id: "nuit-de-folie", artist: "Début de Soirée", title: "Nuit de folie" },
  { id: "derniere-danse", artist: "Indila", title: "Dernière danse" },
  { id: "les-copains-dabord", artist: "Georges Brassens", title: "Les Copains d'abord" },
  { id: "foule-sentimentale", artist: "Alain Souchon", title: "Foule sentimentale" },
  { id: "femme-liberee", artist: "Cookie Dingler", title: "Femme libérée" },
  { id: "respire", artist: "Mickey 3D", title: "Respire" },
  { id: "lete-indien", artist: "Joe Dassin", title: "L'Été indien" },
  { id: "la-terre-est-ronde", artist: "Orelsan", title: "La Terre est ronde" },
  { id: "les-demons-de-minuit", artist: "Images", title: "Les Démons de minuit" },
  { id: "hier-encore", artist: "Charles Aznavour", title: "Hier encore" },
  { id: "tomber-la-chemise", artist: "Zebda", title: "Tomber la chemise" },
  { id: "ma-philosophie", artist: "Amel Bent", title: "Ma philosophie" },
  { id: "les-mots-bleus", artist: "Christophe", title: "Les Mots bleus" },
  { id: "cendrillon", artist: "Téléphone", title: "Cendrillon" },
  { id: "petit-pays", artist: "Gaël Faye", title: "Petit pays" },
  { id: "pour-que-tu-maimes-encore", artist: "Céline Dion", title: "Pour que tu m'aimes encore" },
  { id: "comme-dhabitude", artist: "Claude François", title: "Comme d'habitude" },
  { id: "tout-le-bonheur-du-monde", artist: "Sinsemilia", title: "Tout le bonheur du monde" },
  { id: "les-lacs-du-connemara", artist: "Michel Sardou", title: "Les Lacs du Connemara" },
  { id: "le-dernier-jour-du-disco", artist: "Juliette Armanet", title: "Le Dernier Jour du disco" },
  { id: "resiste", artist: "France Gall", title: "Résiste" },
];

const NOVEMBER_2026: readonly CatalogEntry[] = [
  { id: "non-je-ne-regrette-rien", artist: "Édith Piaf", title: "Non, je ne regrette rien" },
  { id: "la-vie-en-rose", artist: "Édith Piaf", title: "La Vie en rose" },
  { id: "ne-me-quitte-pas", artist: "Jacques Brel", title: "Ne me quitte pas" },
  { id: "la-boheme", artist: "Charles Aznavour", title: "La Bohème" },
  { id: "le-poinconneur-des-lilas", artist: "Serge Gainsbourg", title: "Le Poinçonneur des Lilas" },
  { id: "ella-elle-la", artist: "France Gall", title: "Ella, elle l'a" },
  { id: "un-autre-monde", artist: "Téléphone", title: "Un autre monde" },
  { id: "laventurier", artist: "Indochine", title: "L'Aventurier" },
  { id: "mistral-gagnant", artist: "Renaud", title: "Mistral gagnant" },
  { id: "la-corrida", artist: "Francis Cabrel", title: "La Corrida" },
  { id: "envole-moi", artist: "Jean-Jacques Goldman", title: "Envole-moi" },
  { id: "desenchantee", artist: "Mylène Farmer", title: "Désenchantée" },
  { id: "casser-la-voix", artist: "Patrick Bruel", title: "Casser la voix" },
  { id: "nes-sous-la-meme-etoile", artist: "IAM", title: "Nés sous la même étoile" },
  { id: "caroline", artist: "MC Solaar", title: "Caroline" },
  { id: "en-apesanteur", artist: "Calogero", title: "En apesanteur" },
  { id: "alors-on-danse", artist: "Stromae", title: "Alors on danse" },
  { id: "papaoutai", artist: "Stromae", title: "Papaoutai" },
  { id: "je-veux", artist: "Zaz", title: "Je veux" },
  { id: "on-sattache", artist: "Christophe Maé", title: "On s'attache" },
  { id: "pas-la", artist: "Vianney", title: "Pas là" },
  { id: "balance-ton-quoi", artist: "Angèle", title: "Balance ton quoi" },
  { id: "avenir", artist: "Louane", title: "Avenir" },
  { id: "la-grenade", artist: "Clara Luciani", title: "La Grenade" },
  { id: "paris-seychelles", artist: "Julien Doré", title: "Paris-Seychelles" },
  { id: "romeo-kiffe-juliette", artist: "Grand Corps Malade", title: "Roméo kiffe Juliette" },
  { id: "dommage", artist: "Bigflo & Oli", title: "Dommage" },
  { id: "on-brulera", artist: "Pomme", title: "On brûlera" },
  { id: "mon-amour", artist: "Slimane", title: "Mon amour" },
  { id: "jai-cherche", artist: "Amir", title: "J'ai cherché" },
];

const DECEMBER_2026: readonly CatalogEntry[] = [
  { id: "quand-la-musique-est-bonne", artist: "Jean-Jacques Goldman", title: "Quand la musique est bonne" },
  { id: "djadja", artist: "Aya Nakamura", title: "Djadja" },
  { id: "la-javanaise", artist: "Serge Gainsbourg", title: "La Javanaise" },
  { id: "lhymne-de-nos-campagnes", artist: "Tryo", title: "L'Hymne de nos campagnes" },
  { id: "week-end-a-rome", artist: "Étienne Daho", title: "Week-end à Rome" },
  { id: "laigle-noir", artist: "Barbara", title: "L'Aigle noir" },
  { id: "toi-plus-moi", artist: "Grégoire", title: "Toi + Moi" },
  { id: "le-chanteur", artist: "Daniel Balavoine", title: "Le Chanteur" },
  { id: "santiano", artist: "Hugues Aufray", title: "Santiano" },
  { id: "bella", artist: "Maître Gims", title: "Bella" },
  { id: "jai-encore-reve-delle", artist: "Il était une fois", title: "J'ai encore rêvé d'elle" },
  { id: "amsterdam", artist: "Jacques Brel", title: "Amsterdam" },
  { id: "jai-demande-a-la-lune", artist: "Indochine", title: "J'ai demandé à la lune" },
  { id: "mademoiselle-chante-le-blues", artist: "Patricia Kaas", title: "Mademoiselle chante le blues" },
  { id: "andalouse", artist: "Kendji Girac", title: "Andalouse" },
  { id: "les-feuilles-mortes", artist: "Yves Montand", title: "Les Feuilles mortes" },
  { id: "la-groupie-du-pianiste", artist: "Michel Berger", title: "La Groupie du pianiste" },
  { id: "la-boulette", artist: "Diam's", title: "La Boulette" },
  { id: "pour-un-flirt", artist: "Michel Delpech", title: "Pour un flirt" },
  { id: "joe-le-taxi", artist: "Vanessa Paradis", title: "Joe le taxi" },
  { id: "la-montagne", artist: "Jean Ferrat", title: "La Montagne" },
  { id: "sous-le-vent", artist: "Garou & Céline Dion", title: "Sous le vent" },
  { id: "le-bal-masque", artist: "La Compagnie Créole", title: "Le Bal masqué" },
  { id: "emmenez-moi", artist: "Charles Aznavour", title: "Emmenez-moi" },
  { id: "petit-papa-noel", artist: "Tino Rossi", title: "Petit Papa Noël" },
  { id: "christine", artist: "Christine and the Queens", title: "Christine" },
  { id: "les-champs-elysees", artist: "Joe Dassin", title: "Les Champs-Élysées" },
  { id: "il-est-libre-max", artist: "Hervé Cristiani", title: "Il est libre Max" },
  { id: "lettre-a-france", artist: "Michel Polnareff", title: "Lettre à France" },
  { id: "fais-moi-une-place", artist: "Julien Clerc", title: "Fais-moi une place" },
  { id: "allumer-le-feu", artist: "Johnny Hallyday", title: "Allumer le feu" },
];

const JANUARY_2027: readonly CatalogEntry[] = [
  { id: "ville-de-lumiere", artist: "Gold", title: "Ville de lumière" },
  { id: "quelquun-ma-dit", artist: "Carla Bruni", title: "Quelqu'un m'a dit" },
  { id: "laisse-beton", artist: "Renaud", title: "Laisse béton" },
  { id: "formidable", artist: "Stromae", title: "Formidable" },
  { id: "la-maladie-damour", artist: "Michel Sardou", title: "La Maladie d'amour" },
  { id: "marcia-baila", artist: "Les Rita Mitsouko", title: "Marcia Baila" },
  { id: "le-lundi-au-soleil", artist: "Claude François", title: "Le Lundi au soleil" },
  { id: "la-foule", artist: "Édith Piaf", title: "La Foule" },
  { id: "desole", artist: "Sexion d'Assaut", title: "Désolé" },
  { id: "il-jouait-du-piano-debout", artist: "France Gall", title: "Il jouait du piano debout" },
  { id: "ca-plane-pour-moi", artist: "Plastic Bertrand", title: "Ça plane pour moi" },
  { id: "je-laime-a-mourir", artist: "Francis Cabrel", title: "Je l'aime à mourir" },
  { id: "tu-moublieras", artist: "Larusso", title: "Tu m'oublieras" },
  { id: "les-sunlights-des-tropiques", artist: "Gilbert Montagné", title: "Les Sunlights des tropiques" },
  { id: "vertige-de-lamour", artist: "Alain Bashung", title: "Vertige de l'amour" },
  { id: "tous-les-garcons-et-les-filles", artist: "Françoise Hardy", title: "Tous les garçons et les filles" },
  { id: "laisse-pas-trainer-ton-fils", artist: "Suprême NTM", title: "Laisse pas traîner ton fils" },
  { id: "mon-mec-a-moi", artist: "Patricia Kaas", title: "Mon mec à moi" },
  { id: "allo-maman-bobo", artist: "Alain Souchon", title: "Allô maman bobo" },
  { id: "seul", artist: "Garou", title: "Seul" },
  { id: "antisocial", artist: "Trust", title: "Antisocial" },
  { id: "la-ballade-des-gens-heureux", artist: "Gérard Lenorman", title: "La Ballade des gens heureux" },
  { id: "sapes-comme-jamais", artist: "Maître Gims", title: "Sapés comme jamais" },
  { id: "quand-on-na-que-lamour", artist: "Jacques Brel", title: "Quand on n'a que l'amour" },
  { id: "le-paradis-blanc", artist: "Michel Berger", title: "Le Paradis blanc" },
  { id: "jeune-et-con", artist: "Saez", title: "Jeune et con" },
  { id: "les-betises", artist: "Sabine Paturel", title: "Les Bêtises" },
  { id: "ma-liberte-de-penser", artist: "Florent Pagny", title: "Ma liberté de penser" },
  { id: "belle-ile-en-mer-marie-galante", artist: "Laurent Voulzy", title: "Belle-Île-en-Mer, Marie-Galante" },
  { id: "mon-vieux", artist: "Daniel Guichard", title: "Mon vieux" },
  { id: "je-te-promets", artist: "Johnny Hallyday", title: "Je te promets" },
];

const FEBRUARY_2027: readonly CatalogEntry[] = [
  { id: "tombe-la-neige", artist: "Salvatore Adamo", title: "Tombe la neige" },
  { id: "la-symphonie-des-eclairs", artist: "Zaho de Sagazan", title: "La Symphonie des éclairs" },
  { id: "couleur-menthe-a-leau", artist: "Eddy Mitchell", title: "Couleur menthe à l'eau" },
  { id: "jtemmene-au-vent", artist: "Louise Attaque", title: "J't'emmène au vent" },
  { id: "chanson-sur-ma-drole-de-vie", artist: "Véronique Sanson", title: "Chanson sur ma drôle de vie" },
  { id: "sur-ma-route", artist: "Black M", title: "Sur ma route" },
  { id: "les-amoureux-des-bancs-publics", artist: "Georges Brassens", title: "Les Amoureux des bancs publics" },
  { id: "ten-va-pas", artist: "Elsa", title: "T'en va pas" },
  { id: "tata-yoyo", artist: "Annie Cordy", title: "Tata Yoyo" },
  { id: "caravane", artist: "Raphaël", title: "Caravane" },
  { id: "il-venait-davoir-18-ans", artist: "Dalida", title: "Il venait d'avoir 18 ans" },
  { id: "petit-frere", artist: "IAM", title: "Petit frère" },
  { id: "bruxelles-je-taime", artist: "Angèle", title: "Bruxelles je t'aime" },
  { id: "besoin-de-rien-envie-de-toi", artist: "Peter & Sloane", title: "Besoin de rien, envie de toi" },
  { id: "le-deserteur", artist: "Boris Vian", title: "Le Déserteur" },
  { id: "le-chemin", artist: "Kyo", title: "Le Chemin" },
  { id: "la-boite-de-jazz", artist: "Michel Jonasz", title: "La Boîte de jazz" },
  { id: "comme-des-enfants", artist: "Cœur de pirate", title: "Comme des enfants" },
  { id: "prendre-un-enfant", artist: "Yves Duteil", title: "Prendre un enfant" },
  { id: "en-rouge-et-noir", artist: "Jeanne Mas", title: "En rouge et noir" },
  { id: "san-francisco", artist: "Maxime Le Forestier", title: "San Francisco" },
  { id: "sensualite", artist: "Axelle Red", title: "Sensualité" },
  { id: "basique", artist: "Orelsan", title: "Basique" },
  { id: "la-mer", artist: "Charles Trenet", title: "La Mer" },
  { id: "voyage-voyage", artist: "Desireless", title: "Voyage voyage" },
  { id: "le-diner", artist: "Bénabar", title: "Le Dîner" },
  { id: "je-suis-malade", artist: "Serge Lama", title: "Je suis malade" },
  { id: "pendant-que-les-champs-brulent", artist: "Niagara", title: "Pendant que les champs brûlent" },
];

/**
 * Which list plays when, keyed by UTC month (YYYY-MM), in order and with no
 * month missing from the first one on. The archives replay any of the last 30
 * days, so a month already played is never edited.
 */
export const months: Readonly<Record<string, readonly CatalogEntry[]>> = {
  "2026-10": OCTOBER_2026,
  "2026-11": NOVEMBER_2026,
  "2026-12": DECEMBER_2026,
  "2027-01": JANUARY_2027,
  "2027-02": FEBRUARY_2027,
};

/**
 * What a day plays when LRCLIB has no usable lyrics for its own song: never
 * a song of the month's other days, which would then be played twice, the
 * next day's above all (it used to be the first fallback). Songs not
 * scheduled anywhere, each with its facts (songFacts.ts) like any catalog
 * song. Starting at a different one each day, so two days that both need one
 * are unlikely to get the same.
 */
export const SPARES: readonly CatalogEntry[] = [
  { id: "tous-les-cris-les-sos", artist: "Daniel Balavoine", title: "Tous les cris les SOS" },
  { id: "le-temps-de-lamour", artist: "Françoise Hardy", title: "Le Temps de l'amour" },
  { id: "la-seine", artist: "Vanessa Paradis", title: "La Seine" },
];

/** Every song the Worker may serve, whatever the day: a round names its song by one of these ids. */
export const catalog: CatalogEntry[] = [...Object.values(months).flat(), ...SPARES];

/**
 * The made-up song dev and e2e play when LRCLIB can't be reached (its lyrics
 * live in songs.ts, see SongsEnv.DEV_STANDIN_SONG); never served in
 * production. Named here so anything that has to cover every song a dev
 * Worker can serve - the local KV loader, for one - can do so without
 * importing songs.ts, which only runs inside a Worker.
 */
export const DEV_STANDIN_SONG_ID = "le-refuge-de-novembre";

export { FIRST_SONG_DAY };

/** The UTC month (YYYY-MM) `date` falls in. */
export function monthKey(date: Date): string {
  return date.toISOString().slice(0, 7);
}

/** Whether the game had a song on the UTC day `date` falls on. */
export function hasScheduledSong(date: Date): boolean {
  return date.toISOString().slice(0, 10) >= FIRST_SONG_DAY;
}

/**
 * The list playing in a month: its own, or — should a month have gone
 * unlisted despite the test — the last one listed before it, replayed rather
 * than serving nothing. Months before the first one, which no player ever saw,
 * get the first list.
 */
function listOf(month: string): readonly CatalogEntry[] {
  const keys = Object.keys(months).sort();
  let current = keys[0];
  for (const key of keys) {
    if (key <= month) current = key;
  }
  return months[current];
}

/** The day's song first, then the fallback order if it can't be resolved: SPARES, from a different one each day. */
export function catalogRotation(date: Date = new Date()): CatalogEntry[] {
  const entries = listOf(monthKey(date));
  const day = date.getUTCDate() - 1;
  const pick = entries[day % entries.length];
  const spares = SPARES.map((_, index) => SPARES[(day + index) % SPARES.length]);
  return [pick, ...spares];
}

/** Deterministic pick for a given date (UTC day boundary), no stored state needed. */
export function pickDailyEntry(date: Date = new Date()): CatalogEntry {
  return catalogRotation(date)[0];
}
