/**
 * Words the game knows that no test song holds, the dev stand-in song
 * included: a guess that is no word at all is refused rather than counted
 * (worker/src/lexicon.ts), so a test or an e2e spec that needs many misses
 * takes them from here. 521 of them, enough to reach the extract hint's
 * AUDIO_HINT_THRESHOLD: the lexicon's words starting "zo", then "zi", written
 * out since Playwright can't import the lexicon, a text file
 * (tests/unit/worker/lexicon.test.ts checks it holds them all).
 */
const WORDS = `
zoanthropie zoanthropies zodiacal zodiacale zodiacales zodiacaux zodiaque zodiaques zoe zoile zoiles zombi zombie
zombies zombis zona zonage zonages zonai zonaient zonais zonait zonal zonale zonales zonames zonant zonard zonarde
zonardes zonards zonas zonasse zonassent zonasses zonassiez zonassions zonat zonates zonaux zone zonee zonees zonent
zoner zonera zonerai zoneraient zonerais zonerait zoneras zonerent zonerez zoneriez zonerions zonerons zoneront
zones zonez zonier zoniers zoniez zonions zonons zonure zonures zonzon zoo zoogamete zoogametes zoogeographie
zoogeographies zooglee zooglees zooide zooides zoolatre zoolatres zoolatrie zoolatries zoolite zoolites zoolithe
zoolithes zoologie zoologies zoologique zoologiquement zoologiques zoologiste zoologistes zoom zoomorphe zoomorphes
zoomorphisme zoomorphismes zooms zoonose zoonoses zoophile zoophiles zoophilie zoophilies zoophobie zoophobies
zoophore zoophores zoophyte zoophytes zoopsie zoopsies zoos zoosemiotique zoosemiotiques zoosporange zoosporanges
zoospore zoospores zootaxie zootaxies zootechnicien zootechnicienne zootechniciennes zootechniciens zootechnie
zootechnies zootechnique zootechniques zorille zorilles zoroastrien zoroastrienne zoroastriennes zoroastriens
zoroastrisme zoroastrismes zostere zosteres zosterien zosterienne zosteriennes zosteriens zou zouave zouaves zozo
zozos zozota zozotai zozotaient zozotais zozotait zozotames zozotant zozotas zozotasse zozotassent zozotasses
zozotassiez zozotassions zozotat zozotates zozote zozotement zozotements zozotent zozoter zozotera zozoterai
zozoteraient zozoterais zozoterait zozoteras zozoterent zozoterez zozoteriez zozoterions zozoterons zozoteront
zozotes zozotez zozotiez zozotions zozotons ziba zibai zibaient zibais zibait zibames zibant zibas zibasse zibassent
zibasses zibassiez zibassions zibat zibates zibe zibee zibees zibeline zibelines zibent ziber zibera ziberai
ziberaient ziberais ziberait ziberas ziberent ziberez ziberiez ziberions ziberons ziberont zibes zibez zibiez
zibions zibons zieuta zieutai zieutaient zieutais zieutait zieutames zieutant zieutas zieutasse zieutassent
zieutasses zieutassiez zieutassions zieutat zieutates zieute zieutee zieutees zieutent zieuter zieutera zieuterai
zieuteraient zieuterais zieuterait zieuteras zieuterent zieuterez zieuteriez zieuterions zieuterons zieuteront
zieutes zieutez zieutiez zieutions zieutons zig ziggourat ziggourats zigoteau zigoteaux zigoto zigotos zigouilla
zigouillai zigouillaient zigouillais zigouillait zigouillames zigouillant zigouillas zigouillasse zigouillassent
zigouillasses zigouillassiez zigouillassions zigouillat zigouillates zigouille zigouillee zigouillees zigouillent
zigouiller zigouillera zigouillerai zigouilleraient zigouillerais zigouillerait zigouilleras zigouillerent
zigouillerez zigouilleriez zigouillerions zigouillerons zigouilleront zigouilles zigouillez zigouilliez zigouillions
zigouillons zigs zigua ziguai ziguaient ziguais ziguait ziguames ziguant ziguas ziguasse ziguassent ziguasses
ziguassiez ziguassions ziguat ziguates zigue ziguee ziguees ziguent ziguer ziguera ziguerai zigueraient ziguerais
ziguerait zigueras ziguerent ziguerez zigueriez ziguerions ziguerons zigueront zigues ziguez ziguiez ziguions
ziguons zigzag zigzags zigzagua zigzaguai zigzaguaient zigzaguais zigzaguait zigzaguames zigzaguant zigzaguas
zigzaguasse zigzaguassent zigzaguasses zigzaguassiez zigzaguassions zigzaguat zigzaguates zigzague zigzaguent
zigzaguer zigzaguera zigzaguerai zigzagueraient zigzaguerais zigzaguerait zigzagueras zigzaguerent zigzaguerez
zigzagueriez zigzaguerions zigzaguerons zigzagueront zigzagues zigzaguez zigzaguiez zigzaguions zigzaguons zinc
zincage zincages zincifere zinciferes zincographie zincographies zincs zingage zingages zingari zingaro zingua
zinguai zinguaient zinguais zinguait zinguames zinguant zinguas zinguasse zinguassent zinguasses zinguassiez
zinguassions zinguat zinguates zingue zinguee zinguees zinguent zinguer zinguera zinguerai zingueraient zinguerais
zinguerait zingueras zinguerent zinguerez zingueriez zinguerions zinguerons zingueront zingues zingueur zingueurs
zinguez zinguiez zinguions zinguons zinjanthrope zinjanthropes zinnia zinnias zinzin zinzins zinzinula zinzinulai
zinzinulaient zinzinulais zinzinulait zinzinulames zinzinulant zinzinulas zinzinulasse zinzinulassent zinzinulasses
zinzinulassiez zinzinulassions zinzinulat zinzinulates zinzinule zinzinulent zinzinuler zinzinulera zinzinulerai
zinzinuleraient zinzinulerais zinzinulerait zinzinuleras zinzinulerent zinzinulerez zinzinuleriez zinzinulerions
zinzinulerons zinzinuleront zinzinules zinzinulez zinzinuliez zinzinulions zinzinulons zinzolin zippa zippai
zippaient zippais zippait zippames zippant zippas zippasse zippassent zippasses zippassiez zippassions zippat
zippates zippe zippee zippees zippent zipper zippera zipperai zipperaient zipperais zipperait zipperas zipperent
zipperez zipperiez zipperions zipperons zipperont zippes zippez zippiez zippions zippons zircon zircone zircones
zirconite zirconites zirconium zirconiums zircons zizanie zizanies zizi zizis
`;

export const KNOWN_MISSES: readonly string[] = WORDS.trim().split(/\s+/);
