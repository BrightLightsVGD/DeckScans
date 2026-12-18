/* =====================================================================
   DeckScans rules reader
   Turns a card's rules text into simple "effects" the game engine can run.
   Anything it can't turn into an effect is reported, so the player can
   resolve it by hand.
   Works in the browser (window.Rules) and in Node (for testing).
   ===================================================================== */
(function (root){
'use strict';

const NUM = { a:1, an:1, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, x:'X', that:1, another:1 };
const num = s => { s = String(s || '').toLowerCase(); return NUM[s] ?? (isNaN(+s) ? 1 : +s); };
const NUMRE = '(a|an|one|two|three|four|five|six|seven|eight|nine|ten|x|\\d+)';

const KEYWORDS = ['flying','reach','trample','haste','vigilance','deathtouch','lifelink','first strike','double strike','menace',
  'defender','indestructible','hexproof','shroud','flash','fear','intimidate','shadow','prowess','convoke','partner','changeling',
  'devoid','skulk','horsemanship','infect','wither','undying','persist','exalted','ward','cascade','storm','affinity','delve',
  'improvise','evolve','extort','mentor','riot','afflict','annihilator','battle cry','bushido','dethrone','flanking','frenzy',
  'myriad','melee','training','backup','toxic','for mirrodin','living weapon','unleash','dash','haunt','split second','rebound',
  'buyback','kicker','multikicker','flashback','retrace','madness','cycling','landcycling','evoke','emerge','escape','foretell',
  'disturb','encore','blitz','casualty','connive','embalm','eternalize','unearth','scavenge','ninjutsu','miracle','overload',
  'suspend','bestow','crew','equip','fortify','reconfigure','modular','graft','sunburst','amplify','fading','vanishing',
  'echo','cumulative upkeep','morph','megamorph','disguise','manifest','outlast','support','adapt','monstrosity','renown',
  'ascend','companion','enlist','read ahead','squad','offspring','gift','impending','plot','saddle','spree','station','job select',
  'umbra armor','totem armor','protection','landwalk','islandwalk','swampwalk','forestwalk','mountainwalk','plainswalk',
  'choose a background','friends forever',"doctor's companion",'more than meets the eye','prototype','craft','discover',
  'bargain','celebration','mobilize','harmonize','firebending','waterbending','earthbending','airbending','warp','sneak','max speed','start your engines',
  'exhaust','affinity for artifacts','double team','solved','hidden agenda','living metal','compleated','demonstrate','decayed',
  'cleave','daybound','nightbound','boast','mutate','companion','partner with','assist','jump-start','spectacle','surveil','addendum',
  'afterlife','amass','proliferate','explore','fight','goad','investigate','scry','mill','populate','venture into the dungeon',
  'the ring tempts you','incubate','time travel','collect evidence','suspect','forage','manifest dread','endure','harness','tiered','increment','freerunning','web-slinging','paradigm','sneak','flurry','renew','void','exert'];
// Keywords the combat engine actually plays
const PLAYED_KW = new Set(['flying','reach','trample','haste','vigilance','deathtouch','lifelink','first strike','double strike','menace','defender','indestructible','hexproof','shroud','flash']);

/* ---------- helpers ---------- */
function prep(text, name){
  let t = String(text || '');
  t = t.replace(/\([^()]*\)/g, '');                           // reminder text
  const names = [name, ...(String(name).split(' // '))].filter(Boolean);
  for (const n of names){
    t = t.split(n).join('~');
    const short = n.split(',')[0]; if (short.length > 3 && short !== n) t = t.split(short).join('~');
  }
  t = t.replace(/\bthis (creature|artifact|enchantment|land|permanent|card|spell|equipment|aura|vehicle|planeswalker)\b/gi, '~');
  return t;
}
const clean = s => s.replace(/[ \t]+/g, ' ').trim();
function sentences(line){
  // split on ". " but keep quoted abilities together
  const out = []; let cur = '', q = 0;
  for (let i = 0; i < line.length; i++){
    const ch = line[i]; cur += ch;
    if (ch === '"' || ch === '“' || ch === '”') q ^= 1;
    if (ch === '.' && !q && (i === line.length - 1 || line[i + 1] === ' ')){ out.push(clean(cur)); cur = ''; }
  }
  if (clean(cur)) out.push(clean(cur));
  return out.filter(Boolean);
}
// "target creature an opponent controls with mana value 3 or less" -> filter object
function parseFilter(s){
  s = s.toLowerCase();
  const f = { types:[], ctrl:'any', not:[] };
  for (const ty of ['creature','artifact','enchantment','planeswalker','land','battle']) if (new RegExp('\\b' + ty + 's?\\b').test(s)) f.types.push(ty);
  if (/nonland permanent/.test(s)){ f.types = []; f.nonland = true; }
  else if (/\bpermanent/.test(s) && !f.types.length) f.types = [];
  if (/noncreature/.test(s)) { f.types = f.types.filter(t => t !== 'creature'); f.not.push('creature'); }
  if (/nonartifact/.test(s)) f.not.push('artifact');
  if (/an opponent controls|you don't control|your opponents control|opponent controls/.test(s)) f.ctrl = 'opp';
  else if (/you control/.test(s)) f.ctrl = 'you';
  let m;
  if ((m = s.match(/mana value (\d+) or less/))) f.mvMax = +m[1];
  if ((m = s.match(/mana value (\d+) or greater/))) f.mvMin = +m[1];
  if ((m = s.match(/power (\d+) or greater/))) f.powMin = +m[1];
  if ((m = s.match(/power (\d+) or less/))) f.powMax = +m[1];
  if (/tapped creature/.test(s)) f.tapped = true;
  if (/attacking/.test(s)) f.attacking = true;
  if (/nontoken/.test(s)) f.nontoken = true;
  for (const c of ['white','blue','black','red','green']) if (new RegExp('non' + c).test(s)) f.not.push(c);
  if (/legendary/.test(s) && !/nonlegendary/.test(s)) f.legendary = true;
  return f;
}
const COLOR = { white:'W', blue:'U', black:'B', red:'R', green:'G', colorless:'C' };

/* ---------- one sentence -> effects (or null if not understood) ---------- */
function effect(s0){
  let s = s0.replace(/^(then|also),? /i, '').replace(/\.$/, '').trim();
  const L = s.toLowerCase();
  let m;
  const E = [];
  // harmless / flavour-ish sentences we can safely skip
  if (/^(activate only as a sorcery|activate only once each turn|activate only during your turn|this spell can't be countered|~ can't be countered|spend this mana only|you may cast ~ from|it's still a land|this ability triggers only once each turn|you may choose new targets|it can't be regenerated|they can't be regenerated|this effect doesn't remove)/i.test(L)) return [{ t:'noop' }];
  if (/^shuffle( your library)?$|^then shuffle$|^shuffle your library$/.test(L)) return [{ t:'noop' }];
  if (/^(scry|surveil) (\d+|x)$/.test(L)) return [{ t:'scry', n:num(L.split(' ')[1]) }];
  if (/^~? ?(fights|fight) /.test(L) || /^target creature you control fights target creature/.test(L)) return [{ t:'fight' }];
  if (/^proliferate$/.test(L)) return [{ t:'proliferate' }];
  if (/^investigate$/.test(L)) return [{ t:'token', n:1, kind:'clue', name:'Clue' }];
  if (/^goad /.test(L)) return [{ t:'noop' }];
  if (/^explore$|^~ explores$/.test(L)) return [{ t:'counters', n:1, on:'self' }];

  if (/^you may /.test(L)) return effect(s.replace(/^you may /i, ''));
  if (/^you become the monarch$/.test(L)) return [{ t:'monarch' }];
  if (/^(it|they|~|that creature|those creatures) gains? haste( until end of turn)?$/.test(L)) return [{ t:'pump', p:0, tg:0, kw:['haste'], on:'self', eot:true }];
  if (/^put the rest (on the bottom of your library|into your graveyard)( in (a random|any) order)?$|^shuffle the rest into your library$|^then shuffle$|^if you search your library this way, shuffle$|^do this only once each turn$|^you may choose the same mode more than once$/.test(L)) return [{ t:'noop' }];
  if ((m = L.match(/^(look at|reveal) the top (\w+) cards? of your library$/))) return [{ t:'dig', n:num(m[2]) }];
  if (/^(?:you may )?(?:reveal|put) (?:a|an|one|up to one|up to two|two) ?(?:[a-z ]*?)cards? from among (?:them|those cards) (?:and put (?:it|them) )?into your hand$/.test(L) || /^put (one|two|one of them|up to one of them) into your hand$/.test(L)) return [{ t:'noop' }];
  if (/^(exile|sacrifice) (it|that creature|that token|the token|those tokens)( at the beginning of the next end step)?$/.test(L)) return [{ t:'noop' }];
  if (/^regenerate (~|target creature)$/.test(L)) return [{ t:'pump', p:0, tg:0, kw:['indestructible'], on: /~/.test(L) ? 'self' : 'target', eot:true }];
  if (/^(target creature|~|target creature you control) can't be blocked this turn$/.test(L)) return [{ t:'pump', p:0, tg:0, kw:['unblockable'], on: /~/.test(L) ? 'self' : 'target', eot:true }];
  if ((m = L.match(/^that player loses (\d+) life$/))) return [{ t:'lose', n:+m[1], who:'target_opp' }];
  if ((m = L.match(/^(?:you )?gain (\d+) life and draw (a|two) cards?$/))) return [{ t:'gain', n:+m[1] }, { t:'draw', n:num(m[2]) }];
  if (/^sacrifice (a|another) creature$/.test(L)) return [{ t:'edict', n:1, f:{ types:['creature'], ctrl:'you', not:[] }, who:'you' }];
  if (/^after this (main )?phase, there is an additional combat phase( followed by an additional main phase)?$/.test(L)) return [{ t:'extraCombat' }];
  if ((m = L.match(/^target creature gets ([+-]\d+)\/([+-]\d+) until end of turn$/))) return [{ t:'pump', p:+m[1], tg:+m[2], on:'target', eot:true }];
  if (/^untap (it|that creature|those creatures|target creature)$/.test(L)) return [{ t:'noop' }];
  if (/^return ~ from your graveyard to (your hand|the battlefield)( tapped)?$/.test(L)) return [{ t:'noop' }];
  if (/^(flip a coin|roll a d\d+|choose an opponent|choose a color|choose a creature type)$/.test(L)) return [{ t:'noop' }];
  if (/^(you )?(get|gets) (\{e\})+ ?$|^you get an? (experience|poison) counter$|^you get \{e\}/.test(L)) return [{ t:'noop' }];
  if (/^~ becomes prepared$|^time travel$|^venture into the dungeon$|^the ring tempts you$|^connive$|^~ connives$|^incubate \d+$/.test(L)) return [{ t:'noop' }];
  if (/^untap ~$/.test(L)) return [{ t:'untapSelf' }];
  if (/^tap ~$/.test(L)) return [{ t:'noop' }];
  if ((m = L.match(new RegExp('^put ' + NUMRE + ' \\+1\\/\\+1 counters? on (it|that creature|~)$')))) return [{ t:'counters', n:num(m[1]), on:'self' }];
  if ((m = L.match(/^(it|that creature) gets ([+-]\d+)\/([+-]\d+) until end of turn$/))) return [{ t:'pump', p:+m[2], tg:+m[3], on:'self', eot:true }];
  if ((m = L.match(/^(?:~|it) deals (\d+|x) damage to (that player|target opponent|that creature|each opponent|any target|target creature)$/))) return [{ t:'dmg', n:num(m[1]), to: /that player|opponent/.test(m[2]) ? (/each/.test(m[2]) ? 'each_opp' : 'opp') : /any/.test(m[2]) ? 'any' : 'creature' }];
  if (/^return (it|~) to its owner's hand$/.test(L)) return [{ t:'bounceSelf' }];
  if (/^return a land you control to its owner's hand$/.test(L)) return [{ t:'noop' }];
  if (/^put a (charge|storage|loyalty|quest|time|lore|oil|age|fade|verse|ki) counter on ~$/.test(L)) return [{ t:'noop' }];
  if (/^(that player|each player|target player) draws an additional card$/.test(L)) return [{ t:'draw', n:1, who:'each' }];
  if (/^draw that many cards$/.test(L)) return [{ t:'draw', n:1 }];
  if (/^you gain that much life$/.test(L)) return [{ t:'gain', n:2 }];
  if ((m = L.match(/^each opponent loses (\d+) life and you gain (\d+) life$/))) return [{ t:'lose', n:+m[1], who:'each_opp' }, { t:'gain', n:+m[2] }];
  if ((m = L.match(/^pay \{(\d+)\}$/))) return [{ t:'pay', n:+m[1] }];
  if (/^~ deals (\d+) damage to each opponent$/.test(L)) return [{ t:'dmg', n:+L.match(/\d+/)[0], to:'each_opp' }];
  if ((m = L.match(/^look at the top (\w+) cards of your library\. (?:you may )?(?:reveal|put) (?:a|an|one|up to one) ?([a-z ]*?)card(?:s)? (?:from among them )?(?:and put it )?into your hand/))) return [{ t:'dig', n:num(m[1]) }];
  // draw
  if ((m = L.match(new RegExp('^(?:you )?draw ' + NUMRE + ' cards?(?:,? then discard ' + NUMRE + ' cards?)?$')))){
    E.push({ t:'draw', n:num(m[1]) }); if (m[2]) E.push({ t:'discard', n:num(m[2]), who:'you' }); return E;
  }
  if ((m = L.match(new RegExp('^each player draws ' + NUMRE + ' cards?$')))) return [{ t:'draw', n:num(m[1]), who:'each' }];
  if ((m = L.match(new RegExp('^target (?:player|opponent) draws ' + NUMRE + ' cards?$')))) return [{ t:'draw', n:num(m[1]) }];
  if ((m = L.match(new RegExp('^(?:you )?draw ' + NUMRE + ' cards? and (?:you )?lose ' + NUMRE + ' life$')))) return [{ t:'draw', n:num(m[1]) }, { t:'lose', n:num(m[2]), who:'you' }];
  if ((m = L.match(new RegExp('^draw ' + NUMRE + ' cards?\\. you lose ' + NUMRE + ' life$')))) return [{ t:'draw', n:num(m[1]) }, { t:'lose', n:num(m[2]), who:'you' }];
  // life
  if ((m = L.match(/^(?:you )?gain (\d+|x) life$/))) return [{ t:'gain', n:num(m[1]) }];
  if ((m = L.match(/^each opponent loses (\d+|x) life(?: and you gain (\d+|x) life| and you gain life equal to the life lost this way)?$/))){ E.push({ t:'lose', n:num(m[1]), who:'each_opp' }); if (m[2] || /life lost/.test(L)) E.push({ t:'gain', n:num(m[2] || m[1]) }); return E; }
  if ((m = L.match(/^target (?:player|opponent) loses (\d+|x) life(?: and you gain (\d+|x) life)?$/))){ E.push({ t:'lose', n:num(m[1]), who:'target_opp' }); if (m[2]) E.push({ t:'gain', n:num(m[2]) }); return E; }
  if ((m = L.match(/^(?:you )?lose (\d+|x) life$/))) return [{ t:'lose', n:num(m[1]), who:'you' }];
  if ((m = L.match(/^each player loses (\d+|x) life$/))) return [{ t:'lose', n:num(m[1]), who:'each' }];
  // damage
  if ((m = L.match(/^~ deals (\d+|x) damage to (.+?)(?:\. you gain (\d+) life)?$/)) || (m = L.match(/^deal (\d+|x) damage to (.+)$/))){
    const n = num(m[1]), to = m[2];
    let tgt = null;
    if (/^any target$|^target creature or player$|^any one target$/.test(to)) tgt = 'any';
    else if (/^target creature or planeswalker( an opponent controls)?$|^target creature( an opponent controls| you don't control)?$/.test(to)) tgt = 'creature';
    else if (/^target (player|opponent)( or planeswalker)?$/.test(to)) tgt = 'opp';
    else if (/^each opponent( and each creature and planeswalker they control)?$/.test(to)) tgt = /creature/.test(to) ? 'each_opp_all' : 'each_opp';
    else if (/^each creature( and each player| and planeswalker)?$/.test(to)) tgt = /player/.test(to) ? 'each_creature_player' : 'each_creature';
    else if (/^each creature (your opponents control|you don't control)$|^each creature and planeswalker your opponents control$/.test(to)) tgt = 'each_opp_creature';
    else if (/^each other creature$/.test(to)) tgt = 'each_other_creature';
    else if (/^each player$/.test(to)) tgt = 'each_player';
    else if (/^target attacking or blocking creature$|^target attacking creature$|^target flying creature$|^target tapped creature$/.test(to)) tgt = 'creature';
    else if (/^each of up to (two|three) targets$|^any target and \d+ damage to any other target$/.test(to)) tgt = 'any';
    else if (/^you$/.test(to)) tgt = 'you';
    if (tgt){ E.push({ t:'dmg', n, to:tgt }); if (m[3]) E.push({ t:'gain', n:+m[3] }); return E; }
  }
  // destroy / exile / bounce
  if ((m = L.match(/^(destroy|exile) (all|each) (.+?)$/))){
    if (/with mana value|with power|that|of the|from|graveyard|cards/.test(m[3]) && !/(creatures|permanents|artifacts|enchantments)( with)/.test(m[3])) return null;
    return [{ t: m[1] === 'destroy' ? 'destroy' : 'exile', all:true, f:parseFilter(m[3]) }];
  }
  if ((m = L.match(/^(destroy|exile) (up to (?:one|two|three) )?(?:other )?target (.+?)(\. its controller (?:gains|creates|draws|may search).+)?$/))){
    if (/card|graveyard|spell/.test(m[3])) { if (!/^(exile) target card from a graveyard$|^exile target player's graveyard$/.test(L)) return null; return [{ t:'noop' }]; }
    const f = parseFilter(m[3]); f.target = true;
    if (/ and /.test(m[3]) && !/ and\/or /.test(m[3]) && /target/.test(m[3])) return null;
    return [{ t: m[1] === 'destroy' ? 'destroy' : 'exile', f }];
  }
  if ((m = L.match(/^return (up to (?:one|two) )?(?:other )?target (.+?) to (?:its|their) owner(?:'s|s') hands?$/))){
    if (/card|graveyard/.test(m[2])) return null;
    const f = parseFilter(m[2]); f.target = true; return [{ t:'bounce', f }];
  }
  if ((m = L.match(/^return (all|each) (.+?) to (?:its|their) owner(?:'s|s') hands?$/))) return [{ t:'bounce', all:true, f:parseFilter(m[2]) }];
  if ((m = L.match(/^return (target|up to one target|a) (.+?) card from your graveyard to (your hand|the battlefield)( tapped)?$/))){
    const f = parseFilter(m[2]); return [{ t:'regrow', f, to: /hand/.test(m[3]) ? 'hand' : 'battlefield' }];
  }
  if ((m = L.match(/^put target (.+?) card from (?:a|your) graveyard onto the battlefield under your control$/))) return [{ t:'regrow', f:parseFilter(m[1]), to:'battlefield', any:true }];
  // tap / untap
  if ((m = L.match(/^tap (up to (?:one|two) )?target (.+?)$/)) && !/card/.test(m[2])) return [{ t:'tap', f:Object.assign(parseFilter(m[2]), { target:true }) }];
  if ((m = L.match(/^untap (target|all|up to one target|each) (.+?)$/))) return [{ t:'untap', f:parseFilter(m[2]), all:/all|each/.test(m[1]) }];
  if ((m = L.match(/^tap all creatures (your opponents control|you don't control)$/))) return [{ t:'tap', all:true, f:{ types:['creature'], ctrl:'opp', not:[] } }];
  // counter a spell
  if ((m = L.match(/^counter target (.*?)spell(?: (?:with mana value \d+ or less|that targets .+|unless its controller pays .+))?$/))) return [{ t:'counter', kind: m[1].trim() || 'any', soft: /unless/.test(L) }];
  if (/^counter target (activated|triggered) ability/.test(L)) return [{ t:'noop' }];
  // tokens
  if ((m = L.match(new RegExp('^(?:you )?create ' + NUMRE + ' (tapped )?(?:and attacking )?(\\d+|x)\\/(\\d+|x) ((?:[a-z]+ )*?)(?:artifact )?(?:enchantment )?creature tokens?(?: named ([a-z\' ,-]+?))?(?: with (.+?))?(?: that\'s attacking| that are tapped and attacking)?$')))){
    const words = m[5].trim().split(' ').filter(Boolean), colors = words.filter(w => COLOR[w]).map(w => COLOR[w]), types = words.filter(w => !COLOR[w] && w !== 'and' && w !== 'colorless');
    const kws = (m[7] || '').split(/,| and /).map(x => x.trim()).filter(x => PLAYED_KW.has(x));
    if (m[7] && kws.length === 0 && !/^"/.test(m[7])) { /* has an ability we don't know; still make the body */ }
    return [{ t:'token', n:num(m[1]), p:num(m[3]), tg:num(m[4]), colors, name: (m[6] || types.map(x => x[0].toUpperCase() + x.slice(1)).join(' ') || 'Token').trim(), kw:kws, tapped:!!m[2], kind:'creature' }];
  }
  if ((m = L.match(new RegExp('^(?:you )?create ' + NUMRE + ' (tapped )?(treasure|food|clue|blood|map|gold|powerstone|junk|lander|shard|incubator) tokens?$')))) return [{ t:'token', n:num(m[1]), kind:m[3], name:m[3][0].toUpperCase() + m[3].slice(1), tapped:!!m[2] }];
  if ((m = L.match(new RegExp('^create ' + NUMRE + ' tokens? that(?:\'s| are) a copy of (.+)$')))) return [{ t:'copytoken', n:num(m[1]) }];
  if (/^populate$/.test(L)) return [{ t:'copytoken', n:1, mine:true }];
  // counters
  if ((m = L.match(new RegExp('^put ' + NUMRE + ' \\+1\\/\\+1 counters? on (target creature(?: you control)?|~|each creature you control|each other creature you control|up to one target creature|each of up to (?:two|three) target creatures|target creature or vehicle)$')))){
    const on = /each/.test(m[2]) && !/target/.test(m[2]) ? (/other/.test(m[2]) ? 'each_other' : 'each_mine') : m[2] === '~' ? 'self' : 'target';
    return [{ t:'counters', n:num(m[1]), on }];
  }
  if ((m = L.match(new RegExp('^~ enters (?:the battlefield )?with ' + NUMRE + ' \\+1\\/\\+1 counters? on it$')))) return [{ t:'enterCounters', n:num(m[1]) }];
  if (/^~ enters (the battlefield )?with (a|one|two|three|\d+) [a-z]+ counters? on it$/.test(L)) return [{ t:'noop' }];
  if ((m = L.match(new RegExp('^put ' + NUMRE + ' -1\\/-1 counters? on target creature$')))) return [{ t:'shrink', n:num(m[1]) }];
  // pump
  if ((m = L.match(/^(target creature|~|up to one target creature|target creature you control|each creature you control|creatures you control|other creatures you control|target attacking creature|equipped creature|enchanted creature) gets? ([+-]\d+|[+-]x)\/([+-]\d+|[+-]x)(?: and gains? ([a-z ,]+?))? until end of turn$/))){
    const kw = (m[4] || '').split(/,| and /).map(x => x.trim()).filter(Boolean);
    const on = /each|creatures you control/.test(m[1]) ? (/other/.test(m[1]) ? 'others' : 'mine') : m[1] === '~' ? 'self' : 'target';
    return [{ t:'pump', p:parseInt(m[2]) || 0, tg:parseInt(m[3]) || 0, kw, on, eot:true }];
  }
  if ((m = L.match(/^(target creature|~|creatures you control|target creature you control|up to one target creature|each creature you control) gains? ([a-z ,]+?) until end of turn$/))){
    const kw = m[2].split(/,| and /).map(x => x.trim()).filter(Boolean);
    if (!kw.every(k => KEYWORDS.includes(k) || /^protection from/.test(k))) return null;
    return [{ t:'pump', p:0, tg:0, kw, on: /you control/.test(m[1]) && !/target/.test(m[1]) ? 'mine' : m[1] === '~' ? 'self' : 'target', eot:true }];
  }
  if ((m = L.match(/^target creature gets ([+-]\d+)\/([+-]\d+) until end of turn$/))) return [{ t:'pump', p:+m[1], tg:+m[2], on:'target', eot:true }];
  // ramp / tutor
  if ((m = L.match(/^search your library for (a|up to one|up to two|two|up to three) basic lands? cards?(?: and\/or [a-z]+ cards?)?(?:,| and) (?:reveal (?:it|them|those cards),? )?(?:put (?:it|them|that card|those cards) onto the battlefield( tapped)?|put (?:them|it) into your hand)(?:,? then shuffle)?$/)) ||
      (m = L.match(/^search your library for (a|up to one|up to two|two) (?:basic )?(?:forest|plains|island|swamp|mountain|land)(?: or [a-z]+)?(?: card| cards)?(?: with a basic land type)?(?:,| and) (?:reveal it,? )?put (?:it|them) onto the battlefield( tapped)?(?:,? then shuffle)?$/))){
    const n = /two/.test(m[1]) ? 2 : /three/.test(m[1]) ? 3 : 1;
    if (/into your hand/.test(L)) return [{ t:'ramp', n:0, hand:n }];
    return [{ t:'ramp', n, tapped:!!m[2] }];
  }
  if (/^search your library for up to two basic land cards, reveal those cards, put one onto the battlefield tapped and the other into your hand/.test(L) ||
      /^search your library for up to two basic land cards, reveal those cards, and put one onto the battlefield tapped and the other into your hand/.test(L)) return [{ t:'ramp', n:1, tapped:true, hand:1 }];
  if ((m = L.match(/^search your library for an? ([a-z ]*?)card(?: with [a-z ]+)?(?:,| and) (?:reveal it,? )?(?:and )?put (?:it|that card) (into your hand|onto the battlefield)(?:,? then shuffle)?$/))){
    return [{ t:'tutor', f:parseFilter(m[1] || 'card'), to: /hand/.test(m[2]) ? 'hand' : 'battlefield' }];
  }
  if (/^search your library for an? .*card, put (it|that card) into your hand, then shuffle$/.test(L) || /^search your library for a card, then shuffle and put that card on top$/.test(L)) return [{ t:'tutor', f:parseFilter('card'), to:'hand' }];
  // sacrifice / discard / mill
  if ((m = L.match(new RegExp('^each (?:opponent|player) sacrifices ' + NUMRE + ' (creatures?|nonland permanents?|artifacts?|enchantments?|creatures? or planeswalkers?|permanents?)(?: of their choice)?$')))) return [{ t:'edict', n:num(m[1]), f:parseFilter(m[2]), who: /player/.test(L) ? 'each' : 'each_opp' }];
  if ((m = L.match(new RegExp('^target (?:player|opponent) sacrifices ' + NUMRE + ' (creatures?|permanents?)(?: of their choice)?$')))) return [{ t:'edict', n:num(m[1]), f:parseFilter(m[2]), who:'target_opp' }];
  if ((m = L.match(new RegExp('^(?:target (?:player|opponent)|each opponent|each player) discards ' + NUMRE + ' cards?(?: at random)?$')))) return [{ t:'discard', n:num(m[1]), who: /each player/.test(L) ? 'each' : /each/.test(L) ? 'each_opp' : 'target_opp' }];
  if ((m = L.match(new RegExp('^(?:you )?discard ' + NUMRE + ' cards?$')))) return [{ t:'discard', n:num(m[1]), who:'you' }];
  if (/^discard your hand(, then draw (that many cards|\w+ cards))?$/.test(L)) return [{ t:'wheel' }];
  if ((m = L.match(new RegExp('^(?:target player |each player |each opponent )?mills? ' + NUMRE + ' cards?$')))) return [{ t:'mill', n:num(m[1]), who: /each opponent/.test(L) ? 'each_opp' : /target|each player/.test(L) ? 'each' : 'you' }];
  if ((m = L.match(/^(?:you )?add (.+)$/))) { const mana = parseAdd(m[1]); if (mana) return [{ t:'mana', mana }]; }
  if (/^you may play an additional land on each of your turns$/.test(L)) return [{ t:'extraLand' }];
  if (/^return ~ to its owner's hand$/.test(L)) return [{ t:'bounceSelf' }];
  if (/^sacrifice ~$/.test(L)) return [{ t:'sacSelf' }];
  if (/^exile ~$/.test(L)) return [{ t:'sacSelf' }];
  if (/^~ deals damage equal to its power to (any target|target creature)/.test(L)) return [{ t:'dmg', n:'POW', to:/any/.test(L) ? 'any' : 'creature' }];
  if (/^each player shuffles their hand and graveyard into their library, then draws seven cards$/.test(L)) return [{ t:'wheel', all:true }];
  return null;
}
// "{G}{G}" / "one mana of any color" / "{W} or {U}" -> mana object
function parseAdd(s){
  s = s.replace(/\.$/, '').trim();
  let m;
  if (/^one mana of any color in your commander's color identity$/.test(s)) return { any:true, cmd:true, n:1 };
  if ((m = s.match(/^(one|two|three|x) mana of any (?:one )?color$/))) return { any:true, n:num(m[1]) };
  if (/^one mana of any type that a land (you control|an opponent controls) could produce$/.test(s)) return { any:true, n:1 };
  if ((m = s.match(/^((?:\{[wubrgc]\})+)$/))) { const c = m[1].match(/[wubrgc]/g).map(x => x.toUpperCase()); return { fixed:c }; }
  if ((m = s.match(/^\{([wubrgc])\}(?:,)? or \{([wubrgc])\}$/))) return { choice:[m[1].toUpperCase(), m[2].toUpperCase()], n:1 };
  if ((m = s.match(/^\{([wubrgc])\}, \{([wubrgc])\}, or \{([wubrgc])\}$/))) return { choice:[m[1], m[2], m[3]].map(x => x.toUpperCase()), n:1 };
  if ((m = s.match(/^\{c\} for each/))) return null;
  return null;
}

/* ---------- a whole line of rules text ---------- */
function parseLine(line, card, out){
  const L = line.toLowerCase().replace(/[“”]/g, '"');
  let m;
  // keyword lines: "Flying, vigilance", "Ward {2}", "Equip {3}", "Protection from black"
  const parts = L.split(/,\s*|;\s*/).map(x => x.trim()).filter(Boolean);
  const isKw = p => KEYWORDS.some(k => p === k || p.startsWith(k + ' ') || p.startsWith(k + '—') || p.startsWith(k + ' {')) || /^protection from/.test(p) || /^(\w+)walk$/.test(p) || /^hexproof from/.test(p);
  if (parts.length && parts.every(isKw)){
    for (const p of parts){
      const k = KEYWORDS.filter(k => p === k || p.startsWith(k)).sort((a, b) => b.length - a.length)[0] || p;
      if (PLAYED_KW.has(k)) out.kw.add(k);
      if ((m = p.match(/^equip(?: [a-z ]+)? \{(\d+)\}/))) out.equip = +m[1];
      else if (/^equip/.test(p)) out.equip = 2;
      if (/^partner|choose a background|friends forever/.test(p)) out.partner = true;
      if (/^crew (\d+)/.test(p)) out.crew = +p.match(/^crew (\d+)/)[1];
      if (/^(ward|protection|landwalk|\w+walk|hexproof from|prowess|cycling|kicker|flashback|cascade|convoke|delve|affinity|improvise|partner|companion|devoid|changeling|crew|equip)/.test(p) || PLAYED_KW.has(k)) continue;
      out.partial.add('keyword: ' + p.split(/[ —{]/)[0]);
    }
    return true;
  }
  // mana abilities: "{T}: Add {G}." / "{T}, Pay 1 life: Add ..."
  if ((m = L.match(/^\{t\}(?:, pay \d+ life)?: add (.+?)\.?$/))){
    const mana = parseAdd(m[1]); if (mana){ out.mana.push(mana); return true; }
  }
  if ((m = L.match(/^\{t\}, sacrifice ~: add (.+?)\.?$/)) || (m = L.match(/^sacrifice ~: add (.+?)\.?$/))){ const mana = parseAdd(m[1]); if (mana){ out.sacMana = mana; return true; } }
  if (/^\{\d\}, \{t\}: add/.test(L) || /^\{t\}: add \{c\}\. ?\{\d\}, \{t\}: add/.test(L)) { out.mana.push({ fixed:['C'] }); out.partial.add('filter mana'); return true; }
  // land specifics
  if (/^~ enters (the battlefield )?tapped\.?$/.test(L)) { out.etbTapped = true; return true; }
  if (/^~ enters (the battlefield )?tapped unless/.test(L) || /^as ~ enters, you may (pay|reveal)/.test(L) || /^if you control two or more other lands, ~ enters tapped/.test(L)) { out.etbTapped = 'maybe'; return true; }
  if (/^as ~ enters, choose a color\.?$/.test(L)) return true;
  // static stuff
  if ((m = L.match(/^(other )?(creatures|[a-z]+ creatures|[a-z]+s) you control get ([+-]\d+)\/([+-]\d+)(?: and have ([a-z ,]+?))?\.?$/))){
    const kw = (m[5] || '').split(/,| and /).map(x => x.trim()).filter(x => PLAYED_KW.has(x));
    const sub = m[2] === 'creatures' ? null : m[2].replace(/ creatures$|s$/, '');
    out.anthem.push({ p:+m[3], t:+m[4], other:!!m[1], sub, kw }); return true;
  }
  if ((m = L.match(/^(other )?(creatures|[a-z]+ creatures|[a-z]+s) you control have ([a-z ,]+?)\.?$/))){
    const kw = m[3].split(/,| and /).map(x => x.trim());
    if (kw.every(k => PLAYED_KW.has(k))){ out.anthem.push({ p:0, t:0, other:!!m[1], sub: m[2] === 'creatures' ? null : m[2].replace(/ creatures$|s$/, ''), kw }); return true; }
  }
  if ((m = L.match(/^(equipped|enchanted) creature gets ([+-]\d+)\/([+-]\d+)(?: and has ([a-z ,]+?))?\.?$/))){
    const kw = (m[4] || '').split(/,| and /).map(x => x.trim()).filter(x => PLAYED_KW.has(x));
    out.attach = { p:+m[2], t:+m[3], kw }; return true;
  }
  if ((m = L.match(/^(equipped|enchanted) creature has ([a-z ,]+?)\.?$/))){
    const kw = m[2].split(/,| and /).map(x => x.trim());
    if (kw.every(k => PLAYED_KW.has(k))){ out.attach = { p:0, t:0, kw }; return true; }
  }
  if (/^enchanted creature can't attack or block(, and its activated abilities can't be activated)?\.?$/.test(L)) { out.attach = { p:0, t:0, kw:[], pacify:true }; return true; }
  if (/^enchant (creature|creature you control|creature an opponent controls|permanent|land|artifact)\.?$/.test(L)) { out.enchant = L.match(/^enchant (.+?)\.?$/)[1]; return true; }
  if (/^~ can't block\.?$/.test(L)) { out.cantBlock = true; return true; }
  if (/^~ attacks each combat if able\.?$/.test(L)) { out.mustAttack = true; return true; }
  if (/^~ can't be blocked\.?$/.test(L)) { out.unblockable = true; return true; }
  if (/^you have no maximum hand size\.?$/.test(L)) return true;
  if ((m = L.match(/^~ enters (?:the battlefield )?with (a|one|two|three|four|five|x|\d+) \+1\/\+1 counters? on it\.?$/))) { out.enterCounters = num(m[1]); return true; }
  if (/^~ can be your commander\.?$/.test(L)) return true;
  if (/^you may play an additional land on each of your turns\.?$/.test(L)) { out.extraLand = true; return true; }
  if (/^(as an additional cost to cast this spell|this spell costs \{\d\} less to cast)/.test(L)) { out.partial.add('cost change'); return true; }

  // triggered abilities: "When/Whenever/At ..., <effects>"
  const tm = line.match(/^(?:[A-Z][a-z' ]+ — )?((?:when|whenever|at)\b[^,]*?(?:,[^,]*? (?:or|and) [^,]*?)?), (?:if [^,]+, )?(.+)$/i);
  if (tm){
    const cond = tm[1].toLowerCase(), ev = triggerEvent(cond);
    const hasIf = /, if [^,]+, /i.test(line);
    let rest = tm[2];
    const optional = /^you may /i.test(rest);
    rest = rest.replace(/^you may /i, '');
    const effs = sentencesToEffects(rest, out);
    if (!effs || !ev) return false;
    if (hasIf) out.partial.add('trigger condition ignored');
    out.triggers.push({ on:ev.on, sub:ev.sub, effects:effs, optional });
    return true;
  }
  if ((m = line.match(/^sacrifice ~: (.+)$/i))){ const effs = sentencesToEffects(m[1], out); if (effs){ out.acts.push({ cost:{ mana:0, colors:[], sac:true }, effects:effs, text:line }); return true; } return false; }
  // activated abilities with simple costs: "{2}, {T}: Draw a card." "{1}{G}: ~ gets +2/+2 until end of turn."
  if ((m = line.match(/^((?:\{[^}]+\})+|\{[^}]+\}(?:, [^:]+)?)(?:, sacrifice ~)?: (.+)$/i))){
    const cost = m[1];
    if (/^\{t\}: add|add \{/.test(L)) return false;
    const effs = sentencesToEffects(m[2], out);
    if (!effs) return false;
    const c = parseCost(cost.toLowerCase());
    if (!c) return false;
    c.sac = /sacrifice ~/i.test(line.split(':')[0]);
    out.acts.push({ cost:c, effects:effs, text:line });
    return true;
  }
  // a plain spell line
  const effs = sentencesToEffects(line, out);
  if (effs){ out.spell.push(...effs); return true; }
  return false;
}
// "whenever ~ attacks" -> { on:[...] }
function triggerEvent(c){
  const T = (on, sub) => ({ on: Array.isArray(on) ? on : [on], sub });
  c = c.replace(/^(when|whenever|at) /, '');
  if (/^~ enters(?: the battlefield)?$/.test(c)) return T('etb');
  if (/^~ enters(?: the battlefield)? or attacks$/.test(c)) return T(['etb', 'attack']);
  if (/^~ enters(?: the battlefield)? or dies$/.test(c)) return T(['etb', 'dies']);
  if (/^~ dies$|^~ is put into a graveyard from the battlefield$/.test(c)) return T('dies');
  if (/^~ attacks$/.test(c)) return T('attack');
  if (/^~ attacks or blocks$/.test(c)) return T(['attack', 'block']);
  if (/^~ blocks$|^~ becomes blocked$/.test(c)) return T('block');
  if (/^~ deals combat damage to a player$|^~ deals combat damage to an opponent$|^~ deals damage to an opponent$|^~ deals damage to a player$/.test(c)) return T('hitPlayer');
  if (/^one or more creatures you control deal combat damage to a player$|^a creature you control deals combat damage to a player$/.test(c)) return T('teamHit');
  if (/^you attack$|^one or more creatures you control attack$|^a creature you control attacks$/.test(c)) return T('teamAttack');
  if (/^the beginning of your upkeep$/.test(c)) return T('upkeep');
  if (/^the beginning of each upkeep$|^the beginning of each player's upkeep$/.test(c)) return T('eachUpkeep');
  if (/^the beginning of your end step$/.test(c)) return T('endstep');
  if (/^the beginning of each end step$/.test(c)) return T('eachEnd');
  if (/^the beginning of combat on your turn$/.test(c)) return T('combat');
  if (/^the beginning of your precombat main phase$|^the beginning of your first main phase$/.test(c)) return T('main');
  if (/^the beginning of your draw step$/.test(c)) return T('drawstep');
  if (/^a land (?:you control )?enters(?: the battlefield)?(?: under your control)?$|^a land you control enters$/.test(c)) return T('landfall');
  if (/^you cast this spell$/.test(c)) return T('cast');
  if (/^(?:another )?(?:nontoken )?creature you control dies$|^one or more other creatures you control die$/.test(c)) return T('allyDies');
  if (/^(?:another )?creature dies$|^a creature dies$|^one or more creatures die$/.test(c)) return T('anyDies');
  if (/^(?:~ or )?another (?:nontoken )?creature (?:you control )?enters(?: the battlefield)?(?: under your control)?$|^a(?:nother)? (?:nontoken )?creature you control enters$|^one or more (?:other )?creatures you control enter$|^a creature enters(?: the battlefield)? under your control$/.test(c)) return T('allyEnter');
  if (/^(?:~ or )?another (\w+) (?:you control )?enters(?: the battlefield)?(?: under your control)?$|^an? (\w+) you control enters$/.test(c)){ const m = c.match(/(?:another|an?) (\w+)/); return T('allyEnter', m[1]); }
  if (/^you cast (?:a|an|your first) ([a-z ]+?) spell(?: each turn)?$/.test(c)) return T('castSpell', c.match(/cast (?:a|an|your first) ([a-z ]+?) spell/)[1]);
  if (/^you cast a spell$/.test(c)) return T('castSpell', 'any');
  if (/^you gain life$/.test(c)) return T('gainLife');
  if (/^you draw a card$|^you draw your second card each turn$/.test(c)) return T('drawCard');
  if (/^an opponent casts a spell$/.test(c)) return T('oppCast');
  if (/^a creature an opponent controls dies$|^a creature you don't control dies$/.test(c)) return T('oppDies');
  if (/^you sacrifice a (?:creature|permanent|artifact)$/.test(c)) return T('youSac');
  if (/^a token you control enters$|^one or more tokens you control enter$/.test(c)) return T('allyEnter', 'token');
  if (/^~ becomes the target of a spell or ability an opponent controls$/.test(c)) return null;
  return null;
}
function parseCost(c){
  const r = { mana:0, colors:[], tap:false };
  for (const part of c.split(/,\s*/)){
    if (/^(\{[^}]+\})+$/.test(part)){
      for (const sym of part.match(/\{([^}]+)\}/g).map(x => x.slice(1, -1))){
        if (sym === 't') r.tap = true;
        else if (/^\d+$/.test(sym)) r.mana += +sym;
        else if (/^[wubrgc]$/.test(sym)) r.colors.push(sym.toUpperCase());
        else if (sym === 'x') r.x = true;
        else return null;
      }
    } else if (/^sacrifice ~$/.test(part)) r.sac = true;
    else if (/^pay \d+ life$/.test(part)) r.life = +part.match(/\d+/)[0];
    else return null;
  }
  return r;
}
function sentencesToEffects(text, out){
  const all = [];
  for (const s of sentences(text)){
    // "If you do, ..." / "Otherwise ..." — keep it simple: run it
    const s2 = s.replace(/^if you do, /i, '').replace(/^when you do, /i, '');
    // "Choose one —" modes can't be understood in a line
    const e = effect(s2.replace(/^~ /i, (x) => x));
    if (!e) return null;
    all.push(...e);
  }
  return all;
}

/* ---------- whole card ---------- */
// card: { name, type, text, cost, mv, p, t, kw (array of names) }
function compile(card){
  const out = { kw:new Set(), mana:[], triggers:[], spell:[], anthem:[], acts:[], partial:new Set(), unknown:[], modal:false };
  const text = prep(card.text || '', card.name);
  (card.kw || []).forEach(k => { const kk = String(k).toLowerCase(); if (PLAYED_KW.has(kk)) out.kw.add(kk); });
  const lines = text.split('\n').map(clean).filter(Boolean);
  for (let i = 0; i < lines.length; i++){
    let line = lines[i];
    // modal spells: "Choose one —" followed by "• ..." lines
    if (/^choose (one|two|one or both|one or more|up to one|any number)\b.*—$/i.test(line) || /^choose (one|two|one or more) —/i.test(line)){
      const modes = [];
      while (lines[i + 1] && /^[•●]/.test(lines[i + 1])){ i++; const e = sentencesToEffects(lines[i].replace(/^[•●]\s*/, ''), out); modes.push(e); }
      if (modes.length && modes.some(Boolean)){ out.modes = modes; if (modes.some(x => !x)) out.partial.add('some modes'); }
      else out.unknown.push(line);
      continue;
    }
    if (/(?:^|, )choose (one|two|one or both|one or more) —$/i.test(line) && lines[i + 1] && /^[•●]/.test(lines[i + 1])){
      const head = line.replace(/,?\s*choose (one|two|one or both|one or more) —$/i, '');
      const modes = [];
      while (lines[i + 1] && /^[•●]/.test(lines[i + 1])){ i++; modes.push(sentencesToEffects(lines[i].replace(/^[•●]\s*/, ''), out)); }
      const ev = /^(?:[A-Z][a-z' ]+ — )?(when|whenever|at)\b/i.test(head) ? triggerEvent(head.replace(/^(?:[A-Z][a-z' ]+ — )?/, '').toLowerCase()) : null;
      if (ev && modes.some(Boolean)){ out.triggers.push({ on:ev.on, sub:ev.sub, modes, effects:[] }); if (modes.some(x => !x)) out.partial.add('some modes'); }
      else out.unknown.push(line);
      continue;
    }
    if (/^[•●]/.test(line)) { out.unknown.push(line); continue; }
    // saga / class / level lines
    if (/^(i|ii|iii|iv|v)(, (i|ii|iii|iv))* —/i.test(line) || /^level \d/i.test(line) || /^\{[^}]+\}: level up/i.test(line)) { out.unknown.push(line); continue; }
    // planeswalker loyalty: "+1: ...", "−3: ..."
    if (/^[+−-]?\d+: /.test(line) || /^[+−-]x: /i.test(line)){
      const mm = line.match(/^([+−-]?)(\d+|x): (.+)$/i);
      const effs = sentencesToEffects(mm[3], out);
      (out.loyalty ||= []).push({ cost: (mm[1] === '+' ? 1 : mm[1] ? -1 : 0) * (mm[2].toLowerCase() === 'x' ? 0 : +mm[2]), effects:effs, text:line });
      if (!effs) out.unknown.push(line);
      continue;
    }
    if (!parseLine(line, card, out)) out.unknown.push(line);
  }
  // basic land types give mana even with no text
  const type = String(card.type || '');
  const basic = { Plains:'W', Island:'U', Swamp:'B', Mountain:'R', Forest:'G' };
  if (/Land/.test(type)) for (const [k, c] of Object.entries(basic)) if (new RegExp('\\b' + k + '\\b').test(type) && !out.mana.some(m => m.fixed?.[0] === c && m.fixed.length === 1)) out.mana.push({ fixed:[c] });
  if (card.name === 'Wastes') out.mana.push({ fixed:['C'] });
  out.kw = [...out.kw];
  out.partial = [...out.partial];
  out.ok = out.unknown.length === 0;
  return out;
}

const Rules = { compile, parseFilter, PLAYED_KW, _effect: effect, _sentences: sentences };
if (typeof module !== 'undefined' && module.exports) module.exports = Rules; else root.Rules = Rules;
})(typeof window !== 'undefined' ? window : globalThis);
