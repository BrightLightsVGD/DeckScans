/* =====================================================================
   DeckScans — Forge card-script interpreter
   Runs the card scripts from the Forge project (https://github.com/Card-Forge/forge,
   GPL-3.0). Each card's script describes its abilities in a structured way,
   e.g.  "A:SP$ Draw | NumCards$ 2". This file:
     • loads + parses scripts           (Forge.load / Forge.parse)
     • checks what this engine supports (Forge.analyze)
     • runs abilities, triggers, static effects inside play.js (Forge.runtime)
   Works in the browser (window.Forge) and in Node (for testing).
   ===================================================================== */
(function (root){
'use strict';

/* ---------------------------------------------------------------------
   Loading
   --------------------------------------------------------------------- */
const SHARDS = 1024;
function fnv(s){
  let h = 0x811c9dc5;
  const b = typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(s) : Buffer.from(s, 'utf8');
  for (const ch of b){ h ^= ch; h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
const keyOf = name => String(name).split(' // ')[0].trim().toLowerCase();
const shardCache = {}, scriptCache = {};
let TOKENS = null;
async function load(names, base = 'forge/'){
  const need = {};
  for (const n of names){ const k = keyOf(n); if (!(k in scriptCache)) (need[fnv(k) % SHARDS] ||= []).push(k); }
  await Promise.all(Object.keys(need).map(async s => {
    if (!shardCache[s]) shardCache[s] = fetch(`${base}cards/${s}.json`).then(r => r.ok ? r.json() : {}).catch(() => ({}));
    const data = await shardCache[s];
    for (const k of need[s]) scriptCache[k] = data[k] ? parse(data[k]) : null;
  }));
  if (!TOKENS) TOKENS = fetch(`${base}tokens.json`).then(r => r.json()).catch(() => ({}));
  await TOKENS;
}
const get = name => scriptCache[keyOf(name)] || null;
async function token(script){ const t = await TOKENS; return t?.[script] ? parse(t[script]) : null; }
function tokenSync(script){ return TOKENS_SYNC[script] || null; }
const TOKENS_SYNC = {};
async function preloadTokens(){ const t = await TOKENS; for (const k in t) if (!TOKENS_SYNC[k]) TOKENS_SYNC[k] = null; return t; }

/* ---------------------------------------------------------------------
   Parsing
   --------------------------------------------------------------------- */
const CARD_TYPES = ['Artifact','Battle','Creature','Enchantment','Instant','Kindred','Tribal','Land','Planeswalker','Sorcery','Conspiracy','Dungeon','Plane','Phenomenon','Scheme','Vanguard'];
const SUPERTYPES = ['Basic','Legendary','Snow','World','Ongoing'];
function parseParams(str){
  const parts = String(str).split(' | '), p = {};
  let head = null;
  for (let i = 0; i < parts.length; i++){
    const s = parts[i];
    const m = s.match(/^([A-Za-z0-9]+)\$ ?([\s\S]*)$/);
    if (!m) continue;
    if (i === 0 && /^(SP|AB|DB|ST)$/.test(m[1])){ head = { kind: m[1], api: m[2].trim() }; continue; }
    p[m[1]] = m[2].trim();
  }
  return { head, p };
}
function parseSA(str){
  if (!str) return null;
  const { head, p } = parseParams(str);
  if (!head) return null;
  return { kind: head.kind, api: head.api, p, raw: str };
}
function parseFace(lines){
  const C = { name:'', cost:'', types:[], sub:[], sup:[], pt:null, loyalty:null, K:[], A:[], T:[], S:[], R:[], svars:{}, colors:null, text:'' };
  for (const line of lines){
    const i = line.indexOf(':'); if (i < 0) continue;
    const k = line.slice(0, i), v = line.slice(i + 1);
    switch (k){
      case 'Name': C.name = v.trim(); break;
      case 'ManaCost': C.cost = v.trim() === 'no cost' ? '' : v.trim(); break;
      case 'Types': {
        for (const w of v.trim().split(/\s+/)){ if (CARD_TYPES.includes(w)) C.types.push(w); else if (SUPERTYPES.includes(w)) C.sup.push(w); else C.sub.push(w); }
        break;
      }
      case 'PT': { const [a, b] = v.trim().split('/'); C.pt = [a, b]; break; }
      case 'Loyalty': C.loyalty = v.trim(); break;
      case 'Defense': C.defense = v.trim(); break;
      case 'Colors': C.colors = v.trim().split(',').map(x => x.trim().toLowerCase()); break;
      case 'K': C.K.push(v.trim()); break;
      case 'A': { const sa = parseSA(v.trim()); if (sa) C.A.push(sa); break; }
      case 'T': C.T.push(parseParams(v.trim()).p); break;
      case 'S': C.S.push(parseParams(v.trim()).p); break;
      case 'R': C.R.push(parseParams(v.trim()).p); break;
      case 'SVar': { const j = v.indexOf(':'); if (j > 0) C.svars[v.slice(0, j)] = v.slice(j + 1); break; }
      case 'AlternateMode': C.altMode = v.trim(); break;
      case 'Text': C.text = v.trim(); break;
    }
  }
  return C;
}
function parse(text){
  const faces = String(text).split(/\nALTERNATE\n/).map(f => parseFace(f.split('\n')));
  const C = faces[0];
  C.faces = faces;
  return C;
}
const sv = (C, name) => { const s = C.svars[name]; return s ? parseSA(s) : null; };

/* ---------------------------------------------------------------------
   What this engine supports
   --------------------------------------------------------------------- */
const API_OK = new Set(['Draw','Discard','Mill','GainLife','LoseLife','DealDamage','DamageAll','Destroy','DestroyAll','ChangeZone','ChangeZoneAll',
  'Sacrifice','SacrificeAll','Token','CopyPermanent','PutCounter','PutCounterAll','RemoveCounter','Proliferate','Pump','PumpAll','Tap','Untap','TapAll',
  'UntapAll','Mana','Counter','Scry','Surveil','Dig','DigUntil','Fight','Regenerate','Effect','Animate','Attach','GainControl','RepeatEach','DelayedTrigger',
  'ImmediateTrigger','ChooseCard','ChoosePlayer','ChooseColor','ChooseType','ChooseNumber','TargetOnly','Cleanup','Goad','Investigate','Explore',
  'BecomeMonarch','Charm','Debuff','Shuffle','Reveal','PeekAndReveal','StoreSVar','SetLife','Poison','Amass','Connive','RollDice','FlipACoin','LookAt',
  'ExchangeLife','AlterLife','Venture','TakeInitiative','RevealHand','ChangeTargets','Bounce','MustBlock','Endure','Incubate','Discover','Seek','Earthbend',
  'AddPhase','AddTurn','RingTemptsYou','Manifest','ManifestDread','Fog','Phases','CountersPut','MultiplePiles','TwoPiles','Pump','Clash','Planeswalk',
  'Play','FlipCoin','WinsGame','AnimateAll','Clone','MultiplyCounter','MoveCounter','Repeat','GenericChoice','Branch','Bookkeeping','Radiation','LosesGame','SetState']);
const API_NOOPISH = new Set(['Reveal','PeekAndReveal','StoreSVar','LookAt','RevealHand','ChangeTargets','MustBlock','RollDice','FlipACoin','Venture','RingTemptsYou',
  'TakeInitiative','AddPhase','Phases','MultiplePiles','TwoPiles','Clash','Planeswalk','Seek']);
const TRIG_OK = new Set(['ChangesZone','ChangesZoneAll','Phase','Attacks','AttackersDeclared','AttackersDeclaredOneTarget','Blocks','AttackerBlocked','DamageDone',
  'DamageDoneOnce','DamageAll','DamagePreventedOnce','SpellCast','SpellCastOrCopy','SpellAbilityCast','Drawn','LifeGained','LifeLost','LifeLostAll','Sacrificed','TokenCreated',
  'CounterAddedOnce','CounterAdded','Taps','NewMonarch','AttackerUnblocked','AttackerBlockedOnce','BecomesTarget','Explored','Investigated',
  'LandPlayed','Discarded','Cycled','DamageDealtOnce','FlippedCoin','TurnFaceUp','Mutates','BecomeMonstrous']);
const STATIC_OK = new Set(['Continuous','ReduceCost','RaiseCost','CantAttack','CantBlock','CantBlockBy','CantAttackOrBlock','CantBeCast','MustAttack',
  'CantTarget','CantBeActivated','CantGainLife','MinMaxBlocker','CantAttackUnless','IgnoreHexproof','Panharmonicon']);
const STATIC_PARTIAL = new Set(['CantTarget','CantBeActivated','CantGainLife','IgnoreHexproof','Panharmonicon','CantAttackUnless','MinMaxBlocker','CantBeCast']);
const KW_PLAYED = new Set(['Flying','Reach','Trample','Haste','Vigilance','Deathtouch','Lifelink','First Strike','Double Strike','Menace','Defender',
  'Indestructible','Hexproof','Shroud','Flash','Infect','Fear','Intimidate','Shadow','Horsemanship','Prowess','Undying','Persist','Changeling',
  'Unblockable','Wither','Exalted','Annihilator','Toxic','Myriad','Battle cry','Vanishing','Fading','Flanking','Bushido','Afflict','Training','Mentor']);
// keywords that can safely be ignored (they only add options, so leaving them out is still legal play)
const KW_SAFE = new Set(['Equip','Enchant','Kicker','Multikicker','Flashback','Cycling','TypeCycling','Landcycling','Basic landcycling','Partner','Partner with',
  'Choose a Background','Friends forever',"Doctor's companion",'Ward','Protection','Protection from','Convoke','Affinity','Delve','Improvise','Emerge','Evoke',
  'Escape','Unearth','Embalm','Eternalize','Encore','Disturb','Foretell','Madness','Retrace','Jump-start','Buyback','Entwine','Overload','Spectacle','Surge',
  'Dash','Blitz','Ninjutsu','Mutate','Bestow','Prototype','Craft','Plot','Offspring','Gift','Bargain','Casualty','Squad','Backup','Mobilize','Station',
  'etbCounter','ETBReplacement','Crew','Reconfigure','Fortify','Read ahead','Companion','Hidden agenda','Double agenda','Devoid','Sunburst','Modular','Graft',
  'Evolve','Extort','Living weapon','Totem armor','Umbra armor','Living metal','Compleated','Craft with','Saddle','Exhaust','Warp','Harmonize','Sneak',
  'Assist','Split second','Storm','Rebound','Miracle','Suspend','Morph','Megamorph','Disguise','Cascade','Discover','Demonstrate','Decayed','Riot',
  'Amplify','Echo','Cumulative upkeep','Outlast','Adapt','Monstrosity','Renown','Ascend','Mentor','Enlist','Job select','Impending','Spree','Cleave',
  'Chapter','Max speed','Start your engines','Freerunning','Web-slinging','Tiered','Paradigm','More Than Meets the Eye','Afterlife','Haunt','Champion','Soulbond',
  'Provoke','Rampage','Bands with other','Banding','Phasing','Fuse','Aftermath','Awaken','Undaunted','Splice','Replicate','Recover','Transmute','Forecast',
  'Hideaway','Poisonous','Absorb','Bloodthirst','Devour','Dethrone','Melee','Skulk','Landwalk','Islandwalk','Swampwalk','Forestwalk','Mountainwalk','Plainswalk',
  'Nonbasic landwalk','Ravenous','Hexproof:Card','Hexproof from','Protection:Card','For Mirrodin','Specialize','Visit','Prepare','Void','Firebending','Max Speed']);
// cards that we can't run correctly when their key ability isn't handled
const DEF_OK = new Set(['You','Self','Remembered','RememberedLKI','Player','Targeted','Opponent','TriggeredCardLKICopy','TriggeredNewCardLKICopy','TriggeredCard',
  'TriggeredTarget','TriggeredPlayer','ParentTarget','TriggeredCardController','TargetedController','TriggeredAttackerLKICopy','TriggeredAttacker','ChosenCard',
  'ChosenPlayer','Equipped','Enchanted','TriggeredDefendingPlayer','TriggeredDefender','TriggeredAttackingPlayer','TriggeredAttackerController','TargetedAndYou',
  'TopOfLibrary','TargetedOwner','TargetedPlayer','RememberedController','TriggeredCardOwner','TriggeredSourceController','TriggeredSourceLKICopy','TriggeredSource',
  'TriggeredActivator','Imprinted','DelayTriggerRemembered','DelayTriggerRememberedLKI','TriggeredObjectLKICopy','TriggeredAttackers','Parent','ReplacedCard',
  'DefendingPlayer','EnchantedController','EquippedController','TriggeredSpellAbilityTargetingCard','TargetedCard','ThisTargetedCard','Valid','ValidGraveyard',
  'ValidHand','ValidExile','ValidLibrary','Creature','Permanent','You & TriggeredTarget','EffectSource','OriginalHost','ExiledWith','TriggeredSpellAbility','TriggeredSourceSA']);
const COUNT_OK = new Set(['Valid','xPaid','DamageAmount','ValidGraveyard','CardCounters','CardPower','ValidHand','LifeYouGainedThisTurn','YourLifeTotal','ChosenNumber',
  'RememberedNumber','LifeAmount','ValidExile','RememberedSize','CounterNum','Amount','LifeGained','ValidLibrary','ValidBattlefield','YourStartingLife','ValidAll',
  'CardToughness','CardManaCost','InYourHand','CardsInYourHand','OppLifeTotal','Domain','TypeYouCtrl','CardNumColors','TotalCommanderCastFromCommandZone',
  'ThisTurnCast_Card','Compare','AttackersDeclared','YourCountersEnergy','YourCountersExperience','InYourGraveyard','Devotion','DevotionDual','Kicked','TimesKicked',
  'CastTotalManaSpent','Party','TotalDamageThisTurn','YourTurns','CountersOn','NumCounters','SVar']);

function abilityFeatures(C){
  const out = [];   // { kind, name, desc }
  const seen = new Set();
  const walkSA = (sa, desc, depth = 0) => {
    if (!sa || depth > 12) return;
    const key = sa.raw; if (seen.has(key)) return; seen.add(key);
    out.push({ kind:'api', name: sa.api, desc, sa });
    for (const k of ['SubAbility','Execute','RepeatSubAbility','UnlessSwitched','FallbackAbility','AbilityOnBlank']) if (sa.p[k]) walkSA(sv(C, sa.p[k]), desc, depth + 1);
    if (sa.p.Choices) for (const c of sa.p.Choices.split(',')) walkSA(sv(C, c.trim()), desc, depth + 1);
    if (sa.p.Triggers) for (const t of sa.p.Triggers.split(',')){ const tp = C.svars[t.trim()]; if (tp){ const pp = parseParams(tp).p; out.push({ kind:'trig', name: pp.Mode, desc }); walkSA(sv(C, pp.Execute), desc, depth + 1); } }
    if (sa.p.StaticAbilities) for (const t of sa.p.StaticAbilities.split(',')){ const tp = C.svars[t.trim()]; if (tp) out.push({ kind:'static', name: parseParams(tp).p.Mode, desc }); }
    for (const k of ['Defined','Defined2']) if (sa.p[k]) for (const d of sa.p[k].split(' & ')) out.push({ kind:'defined', name: d.split(' ')[0].replace(/\$.*/, ''), desc });
    for (const [k, v] of Object.entries(sa.p)) if (/Count\$(\w+)/.test(v)) out.push({ kind:'count', name: v.match(/Count\$(\w+)/)[1], desc });
  };
  for (const sa of C.A) walkSA(sa, sa.p.SpellDescription || sa.p.PrecostDesc || sa.api);
  for (const t of C.T){ out.push({ kind:'trig', name: t.Mode, desc: t.TriggerDescription || t.Mode }); walkSA(sv(C, t.Execute), t.TriggerDescription || t.Mode); }
  for (const s of C.S) out.push({ kind:'static', name: s.Mode, desc: s.Description || s.Mode });
  for (const r of C.R){
    const w = sv(C, r.ReplaceWith);
    const etb = r.Event === 'Moved' && /Battlefield/.test(r.Destination || '') && /Card\.Self|^Self$/.test(r.ValidCard || '') && w && ['Tap','ChooseColor','ChooseType','PutCounter','ChooseCard','ChoosePlayer','ChooseNumber','Pump'].includes(w.api);
    out.push({ kind:'repl', name: etb ? 'ETB' : r.Event, desc: r.Description || r.Event, ok: etb });
    if (etb) walkSA(w, r.Description || r.Event);
  }
  for (const k of C.K) out.push({ kind:'kw', name: k.split(':')[0].trim(), desc: k.split(':')[0] });
  for (const v of Object.values(C.svars)) if (/Count\$(\w+)/.test(v)) out.push({ kind:'count', name: v.match(/Count\$(\w+)/)[1], desc: '' });
  return out;
}
// Which parts of a card won't run. [] means fully supported.
function analyze(C){
  if (!C) return [{ desc:'No Forge script for this card' }];
  const bad = [];
  for (const f of abilityFeatures(C)){
    let ok = true;
    if (f.kind === 'api') ok = API_OK.has(f.name);
    else if (f.kind === 'trig') ok = TRIG_OK.has(f.name);
    else if (f.kind === 'static') ok = String(f.name).split(',').every(x => STATIC_OK.has(x));
    else if (f.kind === 'repl') ok = !!f.ok;
    else if (f.kind === 'kw') ok = KW_PLAYED.has(f.name) || KW_SAFE.has(f.name) || /^(Protection|Hexproof|Landwalk|Ward|Toxic|Annihilator|Afflict|Bushido|Flanking)/.test(f.name) || /^CARDNAME /.test(f.name) || /^You /.test(f.name);
    else if (f.kind === 'defined') ok = DEF_OK.has(f.name) || /^(Valid|Triggered|Remembered|Targeted|Player\.|Opponent|Creature\.|Permanent\.)/.test(f.name);
    else if (f.kind === 'count') ok = COUNT_OK.has(f.name) || /^(Valid|ThisTurn|Your|Card)/.test(f.name);
    if (!ok) bad.push({ kind: f.kind, name: f.name, desc: clean(f.desc) });
  }
  // one entry per description
  const seen = new Set();
  return bad.filter(b => { const k = b.desc || b.name; if (seen.has(k)) return false; seen.add(k); return true; });
}
const clean = s => String(s || '').replace(/CARDNAME|NICKNAME/g, 'this card').replace(/\{|\}/g, '').trim();

/* ---------------------------------------------------------------------
   Runtime — needs the game engine E from play.js
   --------------------------------------------------------------------- */
function runtime(E){
  const P = i => E.G().players[i];
  const isPlayer = o => o && Array.isArray(o.hand) && Array.isArray(o.bf);
  const isPerm = o => o && o.ctrl != null && !isPlayer(o);
  const ctrlOf = o => isPlayer(o) ? o : isPerm(o) ? P(o.ctrl) : E.ownerOf(o);
  const ownerOf = o => isPerm(o) ? P(o.owner) : E.ownerOf(o);

  /* ---------- "Valid" expressions ---------- */
  function typeOK(tp, o){
    if (isPlayer(o)) return /^(Player|Opponent|You|Any)$/.test(tp || 'Card');
    if (!tp || tp === 'Card' || tp === 'Any') return true;
    const d = E.def(o.name);
    if (tp === 'Permanent') return isPerm(o) || !(d.instant || d.sorcery);
    if (tp === 'Spell') return true;
    if (tp === 'Historic') return d.legendary || d.artifact || (d.sub || []).includes('Saga');
    if (tp === 'Outlaw') return ['Assassin','Mercenary','Pirate','Rogue','Warlock'].some(s => (d.sub || []).includes(s));
    if (tp === 'Party') return ['Cleric','Rogue','Warrior','Wizard'].some(s => (d.sub || []).includes(s));
    if (/^non/.test(tp)) return !typeOK(tp.slice(3), o);
    const t = tp.charAt(0).toUpperCase() + tp.slice(1);
    if (CARD_TYPES.includes(t)) return (d.types || []).includes(t);
    if (SUPERTYPES.includes(t)) return (d.sup || []).includes(t);
    if (t === 'Token') return !!o.token;
    if ((d.sub || []).includes(t)) return true;
    if (d.changeling && (d.types || []).includes('Creature')) return true;
    return false;
  }
  const COL = { White:'W', Blue:'U', Black:'B', Red:'R', Green:'G' };
  function propOK(pr, o, ctx){
    if (!pr) return true;
    if (pr.startsWith('!')) return !propOK(pr.slice(1), o, ctx);
    const src = ctx.srcPerm || ctx.src, me = ctx.p;
    if (isPlayer(o)){
      if (pr === 'Opponent' || pr === 'OppCtrl') return o !== me;
      if (pr === 'You' || pr === 'YouCtrl') return o === me;
      if (pr === 'Other') return o !== me;
      if (pr === 'IsRemembered') return (ctx.remembered || []).includes(o);
      if (pr === 'IsTriggerRemembered') return true;
      if (pr === 'Active' || pr === 'activePlayer') return E.G().active === o.i;
      return false;
    }
    const d = E.def(o.name);
    let m;
    switch (pr){
      case 'Self': return src && o.uid === src.uid;
      case 'Other': case 'StrictlyOther': return !src || o.uid !== src.uid;
      case 'YouCtrl': return ctrlOf(o) === me;
      case 'OppCtrl': case 'YouDontCtrl': return ctrlOf(o) !== me;
      case 'YouOwn': return ownerOf(o) === me;
      case 'OppOwn': return ownerOf(o) !== me;
      case 'token': case 'Token': return !!o.token;
      case 'nonToken': return !o.token;
      case 'tapped': return !!o.tapped;
      case 'untapped': return !o.tapped;
      case 'attacking': return o.attacking != null;
      case 'blocking': return !!o.blocking;
      case 'IsCommander': return !!o.isCmd || (ownerOf(o)?.cmdNames || []).includes(o.name);
      case 'IsRemembered': return (ctx.remembered || []).some(r => r === o || r.uid === o.uid);
      case 'IsImprinted': return (ctx.imprinted || []).some(r => r.uid === o.uid);
      case 'IsTriggerRemembered': return true;
      case 'EquippedBy': case 'EnchantedBy': case 'AttachedBy': return src && E.findPerm(src.uid)?.attachedTo === o.uid;
      case 'equipped': case 'enchanted': return E.allPerms().some(a => a.attachedTo === o.uid);
      case 'inZoneBattlefield': return isPerm(o);
      case 'withFlying': return E.has(o, 'flying');
      case 'withoutFlying': return !E.has(o, 'flying');
      case 'Colorless': return !colorsOf(o).length;
      case 'MultiColor': return colorsOf(o).length > 1;
      case 'ChosenType': return (d.sub || []).includes(ctx.chosen?.type) || (d.changeling && d.creature);
      case 'ChosenCtrl': return ctrlOf(o) === ctx.chosen?.player;
      case 'ChosenCard': case 'Chosen': return (ctx.chosen?.cards || []).some(c => c.uid === o.uid);
      case 'nonChosenCard': return !(ctx.chosen?.cards || []).some(c => c.uid === o.uid);
      case 'HasCounters': return (o.ctr || 0) + (o.minus || 0) + Object.values(o.cn || {}).reduce((a, b) => a + b, 0) > 0;
      case 'modified': return (o.ctr || 0) > 0 || E.allPerms().some(a => a.attachedTo === o.uid);
      case 'TopLibrary': return ownerOf(o)?.lib[0] === o;
      case 'TargetedPlayerCtrl': return (ctx.tgts || []).filter(isPlayer).includes(ctrlOf(o));
      case 'DefenderCtrl': return ctrlOf(o) === ctx.trig?.defender;
      case 'RememberedPlayerCtrl': return (ctx.remembered || []).filter(isPlayer).includes(ctrlOf(o));
      case 'wasCast': case 'wasCastByYou': case 'wasCastFromYourHandByYou': case 'wasCastFromYourHand': return true;
      case 'kicked': return false;
      case 'EffectSource': return src && o.uid === src.uid;
      case 'faceDown': return false;
      case 'ThisTurnEntered': return !!o.enteredThisTurn;
    }
    if (/^non/.test(pr)) return !propOK(pr.slice(3), o, ctx) && !typeOK(pr.slice(3), o) || (!typeOK(pr.slice(3), o) && !['Token'].includes(pr.slice(3)) && !COL[pr.slice(3)]) || (COL[pr.slice(3)] ? !colorsOf(o).includes(COL[pr.slice(3)]) : false);
    if (COL[pr]) return colorsOf(o).includes(COL[pr]);
    if ((m = pr.match(/^(cmc|power|toughness)(LE|GE|EQ|LT|GT|NE)(\w+)$/))){
      const val = m[1] === 'cmc' ? d.mv : m[1] === 'power' ? E.stats(o).p : E.stats(o).t;
      const n = amount(m[3], ctx);
      return cmp(val, m[2], n);
    }
    if ((m = pr.match(/^counters_(GE|LE|EQ|GT|LT)(\d+)_(\w+)$/))) return cmp(counterCount(o, m[3]), m[1], +m[2]);
    if ((m = pr.match(/^ControlledBy (\w+)$/))){ const ps = defined(m[1], ctx).filter(isPlayer); return ps.includes(ctrlOf(o)); }
    if (typeOK(pr, o)) return true;
    if (CARD_TYPES.includes(pr) || SUPERTYPES.includes(pr) || /^[A-Z][a-z]+$/.test(pr)) return false;
    return true;   // unknown property: be permissive
  }
  const cmp = (a, op, b) => op === 'LE' ? a <= b : op === 'GE' ? a >= b : op === 'EQ' ? a === b : op === 'LT' ? a < b : op === 'GT' ? a > b : a !== b;
  function colorsOf(o){ const d = E.def(o.name); if (o.token && d.colors) return d.colors; return d.colors || (d.cost.match(/[WUBRG]/g) || []).filter((c, i, a) => a.indexOf(c) === i); }
  function counterCount(o, type){
    type = String(type).toUpperCase();
    if (type === 'P1P1') return o.ctr || 0;
    if (type === 'M1M1') return o.minus || 0;
    if (type === 'LOYALTY') return o.loyalty || 0;
    return (o.cn || {})[type] || 0;
  }
  function valid(expr, o, ctx){
    if (!expr || !o) return false;
    for (const alt of String(expr).split(',')){
      const a = alt.trim(); if (!a) continue;
      const dot = a.indexOf('.');
      const tp = dot < 0 ? a : a.slice(0, dot), props = dot < 0 ? [] : a.slice(dot + 1).split('+');
      if (tp === 'Any'){ if (!(isPlayer(o) || E.def(o.name).creature || E.def(o.name).pw || E.def(o.name).battle)) continue; }
      else if (!typeOK(tp, o)) continue;
      if (props.every(pr => propOK(pr.trim(), o, ctx))) return true;
    }
    return false;
  }

  /* ---------- numbers ---------- */
  function amount(v, ctx, depth = 0){
    if (v == null || v === '') return 1;
    v = String(v).trim();
    if (/^-?\d+$/.test(v)) return +v;
    if (depth > 6) return 0;
    if (v === 'X' && ctx.x != null && !ctx.C?.svars?.X) return ctx.x;
    const s = ctx.C?.svars?.[v];
    if (s != null) return expr(s, ctx, depth + 1);
    if (/\$/.test(v)) return expr(v, ctx, depth + 1);
    return 1;
  }
  function expr(s, ctx, depth){
    s = String(s).trim();
    // math suffix like "Count$Valid Creature.YouCtrl/Plus.1"
    let math = null;
    const sl = s.lastIndexOf('/');
    if (sl > 0 && /^(Plus|Minus|Times|Twice|HalfUp|HalfDown|Negative|LimitMax|LimitMin|Double|Thrice|DivideEvenlyDown|Mod|Abs|NMinus)/.test(s.slice(sl + 1))){ math = s.slice(sl + 1); s = s.slice(0, sl); }
    let n = base(s, ctx, depth);
    if (math){
      const [op, argS] = math.split('.');
      const arg = argS != null ? amount(argS, ctx, depth + 1) : 0;
      if (op === 'Plus') n += arg; else if (op === 'Minus') n -= arg; else if (op === 'Times') n *= arg; else if (op === 'Twice' || op === 'Double') n *= 2;
      else if (op === 'Thrice') n *= 3; else if (op === 'HalfUp') n = Math.ceil(n / 2); else if (op === 'HalfDown') n = Math.floor(n / 2);
      else if (op === 'Negative') n = -n; else if (op === 'LimitMax') n = Math.min(n, arg); else if (op === 'LimitMin') n = Math.max(n, arg);
      else if (op === 'DivideEvenlyDown') n = Math.floor(n / (arg || 1)); else if (op === 'NMinus') n = arg - n; else if (op === 'Abs') n = Math.abs(n);
    }
    return n;
  }
  function base(s, ctx, depth){
    let m;
    if (/^-?\d+$/.test(s)) return +s;
    if ((m = s.match(/^Number\$(-?\d+)/))) return +m[1];
    if ((m = s.match(/^SVar\$(\w+)/))) return amount(m[1], ctx, depth);
    // "Targeted$CardPower", "TriggeredCard$CardPower", "Remembered$CardManaCost", "Defined$..."
    if ((m = s.match(/^(Targeted|TriggeredCard|TriggeredCardLKICopy|TriggeredAttacker|Remembered|RememberedLKI|ParentTarget|Enchanted|Equipped|Self|TriggeredSource|TriggeredObjectLKICopy|TriggeredNewCardLKICopy|ChosenCard|Imprinted)\$(\w+)/))){
      const list = defined(m[1], ctx);
      if (m[2] === 'Amount') return list.length;
      return list.reduce((a, o) => a + cardNum(o, m[2]), 0);
    }
    if ((m = s.match(/^TriggerCount\$(\w+)/))){ const t = ctx.trig || {}; return t[m[1].charAt(0).toLowerCase() + m[1].slice(1)] ?? t.amount ?? 1; }
    if ((m = s.match(/^Remembered\$Amount/))) return (ctx.remembered || []).length;
    if (!(m = s.match(/^Count\$(\w+)\s*(.*)$/))) return 1;
    const k = m[1], rest = m[2] || '';
    const me = ctx.p, G = E.G();
    switch (k){
      case 'xPaid': return ctx.x ?? 0;
      case 'Valid': case 'ValidBattlefield': return E.allPerms().filter(o => valid(rest, o, ctx)).length;
      case 'ValidGraveyard': return G.players.flatMap(p => p.gy).filter(o => valid(rest, o, ctx)).length;
      case 'ValidHand': return G.players.flatMap(p => p.hand).filter(o => valid(rest, o, ctx)).length;
      case 'ValidExile': return G.players.flatMap(p => p.ex).filter(o => valid(rest, o, ctx)).length;
      case 'ValidLibrary': return G.players.flatMap(p => p.lib).filter(o => valid(rest, o, ctx)).length;
      case 'ValidAll': return E.allPerms().concat(G.players.flatMap(p => [...p.gy, ...p.hand, ...p.ex])).filter(o => valid(rest, o, ctx)).length;
      case 'InYourHand': case 'CardsInYourHand': return me.hand.length;
      case 'InYourGraveyard': return me.gy.length;
      case 'YourLifeTotal': return me.life;
      case 'YourStartingLife': return 40;
      case 'OppLifeTotal': return Math.max(...E.opps(me).map(q => q.life), 0);
      case 'CardPower': return cardNum(ctx.srcPerm || ctx.src, 'CardPower');
      case 'CardToughness': return cardNum(ctx.srcPerm || ctx.src, 'CardToughness');
      case 'CardManaCost': return E.def((ctx.srcPerm || ctx.src).name).mv;
      case 'CardCounters': return counterCount(ctx.srcPerm || {}, rest.replace(/^\./, '') || 'P1P1') || counterCount(ctx.srcPerm || {}, (s.split('.')[1] || 'P1P1'));
      case 'CardNumColors': return colorsOf(ctx.srcPerm || ctx.src).length;
      case 'ChosenNumber': return ctx.chosen?.number ?? 0;
      case 'RememberedNumber': case 'RememberedSize': return (ctx.remembered || []).length;
      case 'DamageAmount': case 'Amount': case 'LifeAmount': case 'LifeGained': case 'CounterNum': return ctx.trig?.amount ?? 1;
      case 'LifeYouGainedThisTurn': return me.lifeGainedTurn || 0;
      case 'Domain': return new Set(me.bf.flatMap(o => (E.def(o.name).sub || []).filter(t => ['Plains','Island','Swamp','Mountain','Forest'].includes(t)))).size;
      case 'TypeYouCtrl': return me.bf.filter(o => typeOK(rest.replace(/^\./, ''), o)).length;
      case 'TotalCommanderCastFromCommandZone': return Object.values(me.casts || {}).reduce((a, b) => a + b, 0);
      case 'Devotion': case 'DevotionDual': { const cols = rest.split(/\s+/).map(w => COL[w] || w).filter(Boolean); return me.bf.reduce((a, o) => a + (E.def(o.name).cost.match(/[WUBRG]/g) || []).filter(c => cols.includes(c)).length, 0); }
      case 'Compare': return 0;
      case 'YourTurns': return Math.ceil(G.turn / G.players.length);
      default: return 1;
    }
  }
  function cardNum(o, what){
    if (!o) return 0;
    const live = isPerm(o) && E.findPerm(o.uid);
    if (what === 'CardPower') return live ? E.stats(live).p : (o.lkiP ?? E.def(o.name).p ?? 0);
    if (what === 'CardToughness') return live ? E.stats(live).t : (o.lkiT ?? E.def(o.name).t ?? 0);
    if (what === 'CardManaCost') return E.def(o.name).mv;
    if (/^CardCounters/.test(what)) return counterCount(o, what.split('.')[1] || 'P1P1');
    return 1;
  }

  /* ---------- "Defined" ---------- */
  function defined(spec, ctx){
    if (!spec) return [];
    const out = [];
    for (const part of String(spec).split(' & ')){
      const s = part.trim(), t = ctx.trig || {};
      const self = ctx.srcPerm ? E.findPerm(ctx.srcPerm.uid) || ctx.srcPerm : ctx.src;
      let m;
      if ((m = s.match(/^Valid(\w*) (.+)$/))){
        const zone = m[1] || 'Battlefield', G = E.G();
        const pool = zone === 'Battlefield' ? E.allPerms() : zone === 'Graveyard' ? G.players.flatMap(p => p.gy) : zone === 'Hand' ? G.players.flatMap(p => p.hand) : zone === 'Exile' ? G.players.flatMap(p => p.ex) : zone === 'Library' ? G.players.flatMap(p => p.lib) : E.allPerms();
        out.push(...pool.filter(o => valid(m[2], o, ctx))); continue;
      }
      if (/^(Creature|Permanent|Player|Opponent)\./.test(s)){ out.push(...[...E.allPerms(), ...E.alive()].filter(o => valid(s, o, ctx))); continue; }
      switch (s){
        case 'You': out.push(ctx.p); break;
        case 'Opponent': out.push(...E.opps(ctx.p)); break;
        case 'Player': out.push(...E.alive()); break;
        case 'Self': case 'EffectSource': case 'OriginalHost': if (self) out.push(self); break;
        case 'Targeted': case 'TargetedCard': case 'ThisTargetedCard': out.push(...(ctx.tgts?.length ? ctx.tgts : ctx.parentTgts || [])); break;
        case 'TargetedPlayer': out.push(...(ctx.tgts?.length ? ctx.tgts : ctx.parentTgts || []).filter(isPlayer)); break;
        case 'ParentTarget': out.push(...(ctx.parentTgts || ctx.tgts || [])); break;
        case 'TargetedController': out.push(...(ctx.tgts?.length ? ctx.tgts : ctx.parentTgts || []).map(o => isPlayer(o) ? o : ctrlOf(o))); break;
        case 'TargetedOwner': out.push(...(ctx.tgts?.length ? ctx.tgts : ctx.parentTgts || []).filter(o => !isPlayer(o)).map(ownerOf)); break;
        case 'TargetedAndYou': out.push(...(ctx.tgts || []), ctx.p); break;
        case 'Remembered': case 'RememberedLKI': case 'DelayTriggerRemembered': case 'DelayTriggerRememberedLKI': out.push(...(ctx.remembered || [])); break;
        case 'RememberedController': out.push(...(ctx.remembered || []).map(o => isPlayer(o) ? o : ctrlOf(o))); break;
        case 'Imprinted': case 'ExiledWith': out.push(...(ctx.imprinted || [])); break;
        case 'ChosenCard': out.push(...(ctx.chosen?.cards || [])); break;
        case 'ChosenPlayer': if (ctx.chosen?.player) out.push(ctx.chosen.player); break;
        case 'Enchanted': case 'Equipped': { const a = self && E.findPerm(self.uid); const tgt = a?.attachedTo && E.findPerm(a.attachedTo); if (tgt) out.push(tgt); break; }
        case 'EnchantedController': case 'EquippedController': { const a = self && E.findPerm(self.uid); const tgt = a?.attachedTo && E.findPerm(a.attachedTo); if (tgt) out.push(ctrlOf(tgt)); break; }
        case 'TriggeredCard': case 'TriggeredCardLKICopy': case 'TriggeredNewCardLKICopy': case 'TriggeredObjectLKICopy': case 'TriggeredSpellAbilityTargetingCard':
          if (t.card) out.push(E.findPerm(t.card.uid) || t.card); break;
        case 'TriggeredCardController': if (t.card) out.push(t.cardCtrl || ctrlOf(t.card)); break;
        case 'TriggeredCardOwner': if (t.card) out.push(ownerOf(t.card) || t.cardCtrl); break;
        case 'TriggeredPlayer': case 'TriggeredActivator': if (t.player) out.push(t.player); break;
        case 'TriggeredTarget': if (t.target) out.push(t.target); break;
        case 'TriggeredAttacker': case 'TriggeredAttackerLKICopy': if (t.attacker) out.push(t.attacker); break;
        case 'TriggeredAttackers': out.push(...(t.attackers || [])); break;
        case 'TriggeredAttackerController': case 'TriggeredAttackingPlayer': if (t.attackingPlayer) out.push(t.attackingPlayer); break;
        case 'TriggeredDefendingPlayer': case 'TriggeredDefender': case 'DefendingPlayer': if (t.defender) out.push(t.defender); break;
        case 'TriggeredSource': case 'TriggeredSourceLKICopy': if (t.source) out.push(t.source); break;
        case 'TriggeredSourceController': if (t.source) out.push(ctrlOf(t.source)); break;
        case 'TriggeredSpellAbility': case 'TriggeredSourceSA': if (t.card) out.push(t.card); break;
        case 'TopOfLibrary': if (ctx.p.lib[0]) out.push(ctx.p.lib[0]); break;
        case 'Parent': if (self) out.push(self); break;
        case 'ReplacedCard': if (self) out.push(self); break;
        default: break;
      }
    }
    return out.filter(Boolean);
  }

  /* ---------- targets ---------- */
  const HARMFUL = new Set(['Destroy','DealDamage','Tap','Sacrifice','Discard','Mill','LoseLife','GainControl','Counter','Debuff','Fight','Goad','Poison','ExchangeLife']);
  function harmful(sa){
    if (sa.p.IsCurse === 'True' || /Curse|Pacify|GainControl|KeepTapped/i.test(sa.p.AILogic || '')) return true;
    if (HARMFUL.has(sa.api)) return true;
    if (sa.api === 'ChangeZone') return /Battlefield/.test(sa.p.Origin || '') && !/Battlefield/.test(sa.p.Destination || '') || /Graveyard/.test(sa.p.Origin || '') && /Exile/.test(sa.p.Destination || '');
    if (sa.api === 'Pump') return /^-/.test(sa.p.NumAtt || '') || /^-/.test(sa.p.NumDef || '');
    if (sa.api === 'PutCounter') return /M1M1/.test(sa.p.CounterType || '');
    return false;
  }
  async function chooseTargets(sa, ctx){
    const p = sa.p;
    if (!p.ValidTgts) return [];
    if (p.TargetType === 'Spell' || /^Spell|^Card$/.test(p.ValidTgts) && sa.api === 'Counter') return ctx.stackSpell ? [ctx.stackSpell] : [];
    const zone = p.TgtZone || 'Battlefield', G = E.G();
    const objs = [];
    const alts = p.ValidTgts.split(',').map(x => x.trim());
    const wantPlayers = alts.some(a => /^(Player|Opponent|Any|You)/.test(a));
    if (wantPlayers) objs.push(...E.alive().filter(q => valid(p.ValidTgts.replace(/\bOpponent\b(?!\.)/g, 'Player.Opponent').replace(/\bYou\b(?!\.)/g, 'Player.You'), q, ctx)));
    const pool = zone === 'Graveyard' ? G.players.flatMap(q => q.gy) : zone === 'Exile' ? G.players.flatMap(q => q.ex) : zone === 'Hand' ? G.players.flatMap(q => q.hand) : E.allPerms();
    for (const o of pool){
      if (!valid(p.ValidTgts, o, ctx)) continue;
      if (zone === 'Battlefield' && ctrlOf(o) !== ctx.p && (E.has(o, 'hexproof') || E.has(o, 'shroud'))) continue;
      if (zone === 'Battlefield' && E.has(o, 'shroud')) continue;
      if (p.TargetUnique && (ctx.parentTgts || []).includes(o)) continue;
      objs.push(o);
    }
    let min = p.TargetMin != null ? amount(p.TargetMin, ctx) : 1, max = p.TargetMax != null ? amount(p.TargetMax, ctx) : 1;
    if (max < min) max = min;
    if (!objs.length) return [];
    const bad = harmful(sa);
    if (E.ai(ctx.p)){
      const score = o => {
        if (isPlayer(o)) return bad ? (o === ctx.p ? -99 : (o === E.archenemy(ctx.p) ? 20 : 10) + (40 - o.life) / 4) : (o === ctx.p ? 20 : -5);
        const mine = ctrlOf(o) === ctx.p, v = E.threat(o);
        if (sa.api === 'DealDamage' && !isPlayer(o)){ const n = amount(p.NumDmg, ctx); const left = E.stats(o).t - (o.dmg || 0); if (left > n && !E.has(o, 'deathtouch')) return mine ? -99 : v - 20; }
        return bad ? (mine ? -50 - v : v + (ctrlOf(o) === E.archenemy(ctx.p) ? 3 : 0)) : (mine ? v + 10 : -50);
      };
      const ranked = objs.map(o => ({ o, s: score(o) })).sort((a, b) => b.s - a.s);
      const out = ranked.filter(r => r.s > 0).slice(0, max).map(r => r.o);
      while (out.length < min && ranked.length > out.length){ const r = ranked.find(x => !out.includes(x.o)); if (!r) break; out.push(r.o); }
      return out;
    }
    const chosen = [];
    for (let i = 0; i < max; i++){
      const left = objs.filter(o => !chosen.includes(o));
      if (!left.length) break;
      const r = await E.askTarget(ctx.p, left.filter(o => !isPlayer(o)), left.filter(isPlayer), `${E.def(ctx.src.name).name}: ${clean(sa.p.TgtPrompt || sa.p.SpellDescription || 'choose a target')}${max > 1 ? ` (${i + 1} of up to ${max})` : ''}`, i >= min);
      if (!r) break;
      chosen.push(r.perm || r.player);
    }
    return chosen;
  }

  /* ---------- conditions ---------- */
  function condOK(p, ctx){
    if (p.ConditionPresent || p.IsPresent){
      const ex = p.ConditionPresent || p.IsPresent;
      const zone = p.ConditionZone || p.PresentZone || 'Battlefield', G = E.G();
      const pool = zone === 'Graveyard' ? G.players.flatMap(q => q.gy) : zone === 'Hand' ? G.players.flatMap(q => q.hand) : E.allPerms();
      const n = pool.filter(o => valid(ex, o, ctx)).length;
      const c = p.ConditionCompare || p.PresentCompare || 'GE1';
      const m = c.match(/^(GE|LE|EQ|GT|LT|NE)(\w+)$/);
      if (m && !cmp(n, m[1], amount(m[2], ctx))) return false;
    }
    if (p.ConditionCheckSVar || p.CheckSVar){
      const n = amount(p.ConditionCheckSVar || p.CheckSVar, ctx);
      const c = p.ConditionSVarCompare || p.SVarCompare || 'GE1';
      const m = c.match(/^(GE|LE|EQ|GT|LT|NE)(\w+)$/);
      if (m && !cmp(n, m[1], amount(m[2], ctx))) return false;
    }
    if (p.ConditionDefined && p.ConditionPresent == null){ /* rare */ }
    if (p.ConditionPlayerTurn === 'True' && E.G().active !== ctx.p.i) return false;
    if (p.ConditionYourTurn === 'True' && E.G().active !== ctx.p.i) return false;
    if (p.Condition === 'Kicked') return false;
    return true;
  }

  /* ---------- running an ability ---------- */
  async function run(sa, ctx, depth = 0){
    if (!sa || depth > 25 || E.G().over) return;
    const p = sa.p;
    ctx.remembered ||= [];
    if (condOK(p, ctx)){
      let go = true;
      if (p.OptionalDecider){ const who = defined(p.OptionalDecider, ctx)[0] || ctx.p; go = E.ai(who) ? true : await E.askYes(who, `${E.def(ctx.src.name).name}: ${clean(p.SpellDescription || p.StackDescription || sa.api)}?`); }
      if (go && p.UnlessCost){
        const payers = defined(p.UnlessPayer || 'TargetedController', ctx).filter(isPlayer);
        for (const q of payers){ if (await E.payUnless(q, p.UnlessCost, ctx)){ go = false; break; } }
      }
      if (go){
        const tg = await chooseTargets(sa, ctx);
        if (p.ValidTgts && !tg.length && (p.TargetMin == null || amount(p.TargetMin, ctx) > 0) && sa.api !== 'Counter') go = false;
        else ctx.tgts = tg;
      }
      if (go){
        const h = API[sa.api];
        if (h) await h(p, ctx, sa);
        else if (!API_NOOPISH.has(sa.api)) E.log(`⚠️ ${E.def(ctx.src.name).name}: “${clean(p.SpellDescription || sa.api)}” isn't automated`, ctx.p.i);
        if (p.RememberObjects) ctx.remembered.push(...defined(p.RememberObjects, ctx));
        E.checkState();
      }
    }
    if (p.SubAbility){
      const sub = sv(ctx.C, p.SubAbility);
      const c2 = Object.assign({}, ctx, { parentTgts: ctx.tgts?.length ? ctx.tgts : ctx.parentTgts, tgts: [] });
      await run(sub, c2, depth + 1);
      ctx.chosen = c2.chosen;
    }
  }

  /* ---------- helpers for moving cards ---------- */
  function zoneList(p, zone){ return zone === 'Graveyard' ? p.gy : zone === 'Hand' ? p.hand : zone === 'Exile' ? p.ex : zone === 'Library' ? p.lib : zone === 'Command' ? p.cz : null; }
  function removeFromZones(card){ for (const q of E.G().players) for (const z of [q.gy, q.hand, q.ex, q.lib, q.cz]){ const i = z.indexOf(card); if (i >= 0){ z.splice(i, 1); return q; } } return null; }
  async function moveTo(o, dest, ctx, p = {}){
    // o: a permanent or a card in some zone
    const toCtrl = p.GainControl === 'True' ? ctx.p : null;
    if (isPerm(o)){
      if (!E.findPerm(o.uid)) return;
      if (dest === 'Battlefield') return;
      if (dest === 'Graveyard') return E.toGrave(o, 'is put into the graveyard', true);
      if (dest === 'Exile'){ E.leave(o, 'ex'); E.log(`${E.def(o.name).name} is exiled`, o.ctrl); E.event('zone', { card:o, from:'Battlefield', to:'Exile', ctrl: P(o.ctrl) }); return; }
      if (dest === 'Hand'){ E.leave(o, 'hand'); E.log(`${E.def(o.name).name} returns to hand`, o.ctrl); E.event('zone', { card:o, from:'Battlefield', to:'Hand', ctrl: P(o.ctrl) }); return; }
      if (dest === 'Library'){ E.leave(o, (p.LibraryPosition === '-1') ? 'libBottom' : 'lib'); return; }
      return;
    }
    const owner = removeFromZones(o) || ctx.p;
    if (dest === 'Battlefield'){ const m = E.enterBattlefield(toCtrl || (p.GainControl ? ctx.p : owner), o, { tapped: p.Tapped === 'True', owner: owner.i }); await E.afterEnter(m); return m; }
    if (dest === 'Hand') owner.hand.push(o);
    else if (dest === 'Graveyard') owner.gy.push(o);
    else if (dest === 'Exile') owner.ex.push(o);
    else if (dest === 'Library'){ if (p.LibraryPosition === '-1') owner.lib.push(o); else owner.lib.unshift(o); }
  }
  async function pickCards(ctx, list, n, title, best = 'high', chooser = ctx.p){
    if (!list.length || n <= 0) return [];
    if (E.ai(chooser)){
      const rank = c => E.def(c.name).mv + (E.def(c.name).creature ? 1 : 0);
      return list.slice().sort((a, b) => best === 'low' ? rank(a) - rank(b) : rank(b) - rank(a)).slice(0, n);
    }
    const out = [];
    for (let i = 0; i < n && out.length < list.length; i++){
      const c = await E.askCard(chooser, list.filter(x => !out.includes(x)), `${title}${n > 1 ? ` (${i + 1}/${n})` : ''}`, true);
      if (!c) break; out.push(c);
    }
    return out;
  }

  /* ---------- tokens ---------- */
  async function makeTokens(scriptName, n, owner, ctx, p = {}){
    const C = await token(scriptName);
    const made = [];
    for (let i = 0; i < n; i++){
      const key = E.tokenFromForge(scriptName, C);
      const m = E.enterBattlefield(owner, { name: key }, { token: true, tapped: p.TokenTapped === 'True' });
      if (p.TokenAttacking === 'True' && E.G().combatNow) m.attacking = E.G().combatNow.defenderOf?.(ctx.srcPerm) ?? null;
      made.push(m);
      await E.afterEnter(m, true);
    }
    if (made.length) E.log(`${owner.name} creates ${n} ${E.def(made[0].name).name}${n > 1 ? 's' : ''}`, owner.i);
    if (p.RememberTokens === 'True') ctx.remembered.push(...made);
    return made;
  }

  /* ---------- the effects ---------- */
  const targetsOr = (p, ctx, dflt) => ctx.tgts?.length ? ctx.tgts : defined(p.Defined || dflt, ctx);
  const API = {
    async Draw(p, ctx){ const who = targetsOr(p, ctx, 'You').filter(isPlayer); const n = amount(p.NumCards ?? 1, ctx); for (const q of who){ E.draw(q, n); E.log(`${q.name} draws ${n}`, q.i); } },
    async Discard(p, ctx){
      const who = targetsOr(p, ctx, 'You').filter(isPlayer), n = p.Mode === 'Hand' ? 99 : amount(p.NumCards ?? 1, ctx);
      for (const q of who){
        let list = q.hand.slice();
        if (p.DiscardValid) list = list.filter(c => valid(p.DiscardValid, c, Object.assign({}, ctx, { p: q })));
        let chosen;
        if (p.Mode === 'Random') chosen = E.shuffle(list.slice()).slice(0, n);
        else if (p.Mode === 'Hand') chosen = list;
        else chosen = E.ai(q) ? list.sort((a, b) => E.discardValue(q, a) - E.discardValue(q, b)).slice(0, n) : await pickCards(Object.assign({}, ctx, { p: q }), list, Math.min(n, list.length), 'Discard', 'high', q);
        for (const c of chosen){ q.hand.splice(q.hand.indexOf(c), 1); q.gy.push(c); E.log(`${q.name} discards ${E.def(c.name).name}`, q.i); }
        if (p.RememberDiscarded === 'True') ctx.remembered.push(...chosen);
      }
    },
    async Mill(p, ctx){ for (const q of targetsOr(p, ctx, 'You').filter(isPlayer)){ const cards = q.lib.splice(0, amount(p.NumCards ?? 1, ctx)); (p.Destination === 'Exile' ? q.ex : q.gy).push(...cards); if (p.RememberMilled === 'True') ctx.remembered.push(...cards); } },
    async GainLife(p, ctx){ const n = amount(p.LifeAmount, ctx); for (const q of targetsOr(p, ctx, 'You').filter(isPlayer)) E.gainLife(q, n); E.log(`${E.def(ctx.src.name).name}: gain ${n} life`, ctx.p.i); },
    async LoseLife(p, ctx){ const n = amount(p.LifeAmount, ctx); for (const q of targetsOr(p, ctx, 'You').filter(isPlayer)) E.loseLife(q, n); E.log(`${E.def(ctx.src.name).name}: lose ${n} life`, ctx.p.i); },
    async SetLife(p, ctx){ for (const q of targetsOr(p, ctx, 'You').filter(isPlayer)) q.life = amount(p.LifeAmount, ctx); },
    async AlterLife(p, ctx){ return API.GainLife(p, ctx); },
    async Poison(p, ctx){ for (const q of targetsOr(p, ctx, 'You').filter(isPlayer)) q.poison += amount(p.Num ?? 1, ctx); },
    async DealDamage(p, ctx){
      const n = amount(p.NumDmg, ctx);
      const src = p.DamageSource ? defined(p.DamageSource, ctx)[0] : (ctx.srcPerm || ctx.src);
      const tg = targetsOr(p, ctx, 'Opponent');
      for (const o of tg){ if (isPlayer(o)) E.damagePlayer(o, n, src); else if (E.findPerm(o.uid)) E.hurt(o, n, src); }
      if (src && isPerm(src) && E.has(src, 'lifelink')) E.gainLife(ctrlOf(src), n * tg.length);
      if (tg.length) E.log(`${E.def(ctx.src.name).name} deals ${n} damage to ${tg.map(o => isPlayer(o) ? o.name : E.def(o.name).name).join(', ')}`, ctx.p.i);
    },
    async DamageAll(p, ctx){
      const n = amount(p.NumDmg, ctx);
      if (p.ValidCards) for (const o of E.allPerms().filter(o => valid(p.ValidCards, o, ctx))) E.hurt(o, n, ctx.srcPerm);
      if (p.ValidPlayers) for (const q of E.alive().filter(q => valid(p.ValidPlayers.replace(/^Opponent$/, 'Player.Opponent').replace(/^You$/, 'Player.You'), q, ctx))) E.damagePlayer(q, n, ctx.srcPerm);
      E.log(`${E.def(ctx.src.name).name} deals ${n} damage to each`, ctx.p.i);
    },
    async Destroy(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) E.toGrave(o, 'is destroyed'); },
    async DestroyAll(p, ctx){ const list = E.allPerms().filter(o => valid(p.ValidCards || 'Card', o, ctx)); for (const o of list) E.toGrave(o, null); E.log(`${E.def(ctx.src.name).name} destroys ${list.length} permanent${list.length === 1 ? '' : 's'}`, ctx.p.i); if (p.RememberDestroyed === 'True') ctx.remembered.push(...list); },
    async Sacrifice(p, ctx){
      if (p.SacValid === 'Self' || p.SacValid === 'Card.Self' || (!p.SacValid && !p.Defined)){ const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s) E.toGrave(s, 'is sacrificed'); return; }
      const who = targetsOr(p, ctx, 'You').filter(isPlayer), n = amount(p.Amount ?? 1, ctx);
      for (const q of who){
        const pool = q.bf.filter(o => valid(p.SacValid || 'Permanent', o, Object.assign({}, ctx, { p: q })));
        const pick = E.ai(q) ? pool.sort((a, b) => E.threat(a) - E.threat(b)).slice(0, n) : await pickCards(Object.assign({}, ctx, { p: q }), pool, Math.min(n, pool.length), 'Sacrifice', 'low', q);
        for (const o of pick) E.toGrave(o, 'is sacrificed');
        if (p.RememberSacrificed === 'True') ctx.remembered.push(...pick);
      }
    },
    async SacrificeAll(p, ctx){ for (const o of E.allPerms().filter(o => valid(p.ValidCards || 'Permanent', o, ctx))) E.toGrave(o, 'is sacrificed'); },
    async Token(p, ctx){
      const n = amount(p.TokenAmount ?? 1, ctx);
      const owners = defined(p.TokenOwner || 'You', ctx).filter(isPlayer);
      for (const script of String(p.TokenScript || '').split(',').map(s => s.trim()).filter(Boolean)) for (const q of owners) await makeTokens(script, n, q, ctx, p);
    },
    async CopyPermanent(p, ctx){
      const list = targetsOr(p, ctx, 'Self').filter(o => !isPlayer(o)), n = amount(p.NumCopies ?? 1, ctx);
      const owner = defined(p.Controller || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      for (const o of list) for (let i = 0; i < n; i++){ const m = E.enterBattlefield(owner, { name: o.name }, { token: true, tapped: p.TokenTapped === 'True' }); if (p.AddTypes || p.SetPower){ (m.eotForever ||= []); } await E.afterEnter(m, true); if (p.RememberTokens === 'True' || p.RememberCopied === 'True') ctx.remembered.push(m); }
      if (list.length) E.log(`${ctx.p.name} copies ${E.def(list[0].name).name}`, ctx.p.i);
    },
    async PutCounter(p, ctx){
      const type = (p.CounterType || 'P1P1').toUpperCase(), n = amount(p.CounterNum ?? 1, ctx);
      for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) E.addCounter(o, type, n);
    },
    async PutCounterAll(p, ctx){ const type = (p.CounterType || 'P1P1').toUpperCase(), n = amount(p.CounterNum ?? 1, ctx); for (const o of E.allPerms().filter(o => valid(p.ValidCards, o, ctx))) E.addCounter(o, type, n); },
    async RemoveCounter(p, ctx){ const type = (p.CounterType || 'P1P1').toUpperCase(), n = p.CounterNum === 'All' ? 99 : amount(p.CounterNum ?? 1, ctx); for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) E.addCounter(o, type, -n); },
    async Proliferate(p, ctx){ for (const o of ctx.p.bf) for (const t of ['P1P1', 'LOYALTY', ...Object.keys(o.cn || {})]) if (counterCount(o, t) > 0) E.addCounter(o, t, 1); for (const q of E.opps(ctx.p)){ if (q.poison) q.poison++; for (const o of q.bf) if (o.minus) o.minus++; } },
    async Pump(p, ctx){
      const list = targetsOr(p, ctx, 'Self').filter(isPerm);
      const a = amount(String(p.NumAtt || '0').replace('+', ''), ctx), d = amount(String(p.NumDef || '0').replace('+', ''), ctx);
      const kw = (p.KW || '').split(' & ').map(k => k.trim().toLowerCase()).filter(Boolean);
      const forever = p.Duration === 'Permanent';
      for (const o of list) (forever ? (o.perm ||= []) : (o.eot ||= [])).push({ p: a, tg: d, kw });
    },
    async PumpAll(p, ctx){
      const a = amount(String(p.NumAtt || '0').replace('+', ''), ctx), d = amount(String(p.NumDef || '0').replace('+', ''), ctx);
      const kw = (p.KW || '').split(' & ').map(k => k.trim().toLowerCase()).filter(Boolean);
      for (const o of E.allPerms().filter(o => valid(p.ValidCards || 'Creature.YouCtrl', o, ctx))) (o.eot ||= []).push({ p: a, tg: d, kw });
    },
    async Debuff(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) (o.eot ||= []).push({ p:0, tg:0, kw:[], lose: (p.Keywords || '').split(' & ').map(k => k.toLowerCase()) }); },
    async Tap(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) o.tapped = true; },
    async Untap(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) o.tapped = false; },
    async TapAll(p, ctx){ for (const o of E.allPerms().filter(o => valid(p.ValidCards, o, ctx))) o.tapped = true; },
    async UntapAll(p, ctx){ for (const o of E.allPerms().filter(o => valid(p.ValidCards, o, ctx))) o.tapped = false; },
    async Mana(p, ctx){ ctx.p.floating = (ctx.p.floating || 0) + amount(p.Amount ?? 1, ctx); },
    async Counter(p, ctx){ ctx.countered = true; },
    async Scry(p, ctx){ /* decks are shuffled; looking at the top changes nothing the bots can use */ },
    async Surveil(p, ctx){ const n = amount(p.Amount ?? 1, ctx); for (let i = 0; i < n && ctx.p.lib.length; i++){ const c = ctx.p.lib[0]; if (E.def(c.name).land && ctx.p.bf.filter(o => E.def(o.name).land).length > 6) ctx.p.gy.push(ctx.p.lib.shift()); } },
    async Dig(p, ctx){
      const owner = defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      const n = amount(p.DigNum ?? 1, ctx), take = p.ChangeNum === 'All' ? 99 : amount(p.ChangeNum ?? 1, ctx);
      const top = owner.lib.slice(0, n);
      let pool = p.ChangeValid ? top.filter(c => valid(p.ChangeValid, c, ctx)) : top;
      const picked = p.ChangeNum === 'All' ? pool : await pickCards(ctx, pool, Math.min(take, pool.length), `${E.def(ctx.src.name).name}: choose`, 'high');
      for (const c of top){ owner.lib.splice(owner.lib.indexOf(c), 1); }
      for (const c of picked){
        const dest = p.DestinationZone || 'Hand';
        if (dest === 'Battlefield'){ const m = E.enterBattlefield(ctx.p, c, { tapped: p.Tapped === 'True' }); await E.afterEnter(m); }
        else (dest === 'Graveyard' ? owner.gy : dest === 'Exile' ? owner.ex : owner.hand).push(c);
        if (p.RememberChanged === 'True') ctx.remembered.push(c);
      }
      const rest = top.filter(c => !picked.includes(c)), d2 = p.DestinationZone2 || 'Library';
      if (d2 === 'Graveyard') owner.gy.push(...rest); else if (d2 === 'Exile') owner.ex.push(...rest); else if (d2 === 'Hand') owner.hand.push(...rest); else owner.lib.push(...rest);
      E.log(`${owner.name} looks at the top ${n} and takes ${picked.length}`, owner.i);
    },
    async DigUntil(p, ctx){
      const owner = defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      const want = amount(p.Amount ?? 1, ctx), found = [], revealed = [];
      while (owner.lib.length && found.length < want){ const c = owner.lib.shift(); if (valid(p.Valid || 'Card', c, ctx)) found.push(c); else revealed.push(c); }
      for (const c of found){ const dest = p.FoundDestination || 'Hand'; if (dest === 'Battlefield'){ const m = E.enterBattlefield(ctx.p, c, {}); await E.afterEnter(m); } else (dest === 'Graveyard' ? owner.gy : dest === 'Exile' ? owner.ex : owner.hand).push(c); if (p.RememberFound === 'True') ctx.remembered.push(c); }
      const rd = p.RevealedDestination || 'Graveyard';
      if (rd === 'Library') owner.lib.push(...E.shuffle(revealed)); else if (rd === 'Exile') owner.ex.push(...revealed); else if (rd === 'Hand') owner.hand.push(...revealed); else owner.gy.push(...revealed);
    },
    async Fight(p, ctx){
      const all = [...defined(p.Defined || '', ctx), ...(ctx.tgts || [])].filter(isPerm);
      let [a, b] = all;
      if (!b && a){ b = a; a = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); }
      if (a && b && E.findPerm(a.uid) && E.findPerm(b.uid)){ E.hurt(b, E.stats(a).p, a); E.hurt(a, E.stats(b).p, b); E.log(`${E.def(a.name).name} fights ${E.def(b.name).name}`, ctx.p.i); }
    },
    async Regenerate(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) o.regen = (o.regen || 0) + 1; },
    async Effect(p, ctx){
      // a temporary effect: statics and/or triggers that last until end of turn (or forever)
      const eff = { uid: 'eff' + Math.random().toString(36).slice(2), srcName: ctx.src?.name, C: ctx.C, ctrl: ctx.p.i, statics: [], triggers: [], until: p.Duration === 'Permanent' ? null : (p.Duration || 'EOT'), remembered: [...(ctx.remembered || []), ...defined(p.RememberObjects || '', ctx)], src: ctx.src, chosen: ctx.chosen };
      for (const s of (p.StaticAbilities || '').split(',').map(x => x.trim()).filter(Boolean)) if (ctx.C.svars[s]) eff.statics.push(parseParams(ctx.C.svars[s]).p);
      for (const t of (p.Triggers || '').split(',').map(x => x.trim()).filter(Boolean)) if (ctx.C.svars[t]) eff.triggers.push(parseParams(ctx.C.svars[t]).p);
      E.G().effects.push(eff);
    },
    async Animate(p, ctx){
      for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){
        const a = { p:0, tg:0, kw: (p.Keywords || '').split(' & ').map(k => k.trim().toLowerCase()).filter(Boolean), setP: p.Power != null ? amount(p.Power, ctx) : null, setT: p.Toughness != null ? amount(p.Toughness, ctx) : null, creature: /Creature/.test(p.Types || '') };
        (p.Duration === 'Permanent' ? (o.perm ||= []) : (o.eot ||= [])).push(a);
      }
    },
    async Attach(p, ctx){
      const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid);
      const tgt = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'Targeted', ctx)).find(isPerm);
      if (s && tgt) s.attachedTo = tgt.uid;
    },
    async GainControl(p, ctx){
      const to = defined(p.NewController || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){
        const from = P(o.ctrl); from.bf = from.bf.filter(x => x !== o); o.ctrl = to.i; to.bf.push(o);
        if (p.Untap === 'True') o.tapped = false;
        if (p.AddKWs) (o.eot ||= []).push({ p:0, tg:0, kw: p.AddKWs.split(' & ').map(k => k.toLowerCase()) });
        if (p.LoseControl) (E.G().giveBack ||= []).push({ uid: o.uid, to: from.i });
        E.log(`${to.name} gains control of ${E.def(o.name).name}`, to.i);
      }
    },
    async RepeatEach(p, ctx){
      const sub = sv(ctx.C, p.RepeatSubAbility); if (!sub) return;
      let list = [];
      if (p.RepeatPlayers) list = defined(p.RepeatPlayers, ctx).filter(isPlayer);
      else if (p.RepeatCards) list = E.allPerms().filter(o => valid(p.RepeatCards, o, ctx));
      else if (p.DefinedCards) list = defined(p.DefinedCards, ctx);
      for (const o of list){ const c2 = Object.assign({}, ctx, { remembered: [o], tgts: [] }); await run(sub, c2); }
    },
    async DelayedTrigger(p, ctx){ E.G().delayed.push({ p, C: ctx.C, ctrl: ctx.p.i, src: ctx.src, srcPerm: ctx.srcPerm, remembered: [...(ctx.remembered || []), ...defined(p.RememberObjects || '', ctx)], turn: E.G().turn }); },
    async ImmediateTrigger(p, ctx){ const sub = sv(ctx.C, p.Execute); if (sub) await run(sub, Object.assign({}, ctx, { remembered: [...ctx.remembered, ...defined(p.RememberObjects || '', ctx)], tgts: [] })); },
    async ChooseCard(p, ctx){
      const G = E.G(), zone = p.ChoiceZone || 'Battlefield';
      const pool = (zone === 'Battlefield' ? E.allPerms() : zone === 'Graveyard' ? G.players.flatMap(q => q.gy) : zone === 'Hand' ? ctx.p.hand : E.allPerms()).filter(o => valid(p.Choices || 'Card', o, ctx));
      const n = amount(p.Amount ?? 1, ctx);
      const chooser = defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      const cards = await pickCards(Object.assign({}, ctx, { p: chooser }), pool, Math.min(n, pool.length), `${E.def(ctx.src.name).name}: choose`, 'high', chooser);
      ctx.chosen = Object.assign({}, ctx.chosen, { cards });
      if (p.RememberChosen === 'True') ctx.remembered.push(...cards);
    },
    async ChoosePlayer(p, ctx){ const pool = defined(p.Choices || 'Player', ctx).filter(isPlayer); const pl = E.ai(ctx.p) ? (pool.find(q => q === E.archenemy(ctx.p)) || pool[0]) : (await E.askTarget(ctx.p, [], pool, `${E.def(ctx.src.name).name}: choose a player`))?.player || pool[0]; ctx.chosen = Object.assign({}, ctx.chosen, { player: pl }); if (p.RememberChosen === 'True' && pl) ctx.remembered.push(pl); },
    async ChooseColor(p, ctx){ const cols = ctx.p.cmdNames.flatMap(n => E.def(n).ci); const c = cols[0] || 'G'; ctx.chosen = Object.assign({}, ctx.chosen, { color: c }); },
    async ChooseType(p, ctx){
      const counts = {}; for (const c of [...ctx.p.bf, ...ctx.p.hand, ...ctx.p.lib]) for (const s of E.def(c.name).sub || []) if (E.def(c.name).creature) counts[s] = (counts[s] || 0) + 1;
      const t = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Human';
      ctx.chosen = Object.assign({}, ctx.chosen, { type: t });
      const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s) s.chosenType = t;
      E.log(`${E.def(ctx.src.name).name}: chose ${t}`, ctx.p.i);
    },
    async ChooseNumber(p, ctx){ const max = amount(p.Max ?? 10, ctx); ctx.chosen = Object.assign({}, ctx.chosen, { number: E.ai(ctx.p) ? max : await E.askNumber('Choose a number', amount(p.Min ?? 0, ctx), max, max) }); },
    async TargetOnly(p, ctx){ },
    async Cleanup(p, ctx){ if (p.ClearRemembered === 'True') ctx.remembered.length = 0; if (p.ClearChosenCard === 'True' && ctx.chosen) ctx.chosen.cards = []; },
    async Goad(p, ctx){ for (const o of targetsOr(p, ctx, 'Targeted').filter(isPerm)){ o.goadedBy = ctx.p.i; o.goadTurn = E.G().turn; } },
    async Investigate(p, ctx){ await makeTokens('c_a_clue_draw', amount(p.Num ?? 1, ctx), ctx.p, ctx); },
    async Incubate(p, ctx){ await makeTokens('c_a_incubator', 1, ctx.p, ctx); },
    async Explore(p, ctx){ const s = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'Self', ctx)).find(isPerm); const top = ctx.p.lib[0]; if (top && E.def(top.name).land){ ctx.p.hand.push(ctx.p.lib.shift()); } else if (s) E.addCounter(s, 'P1P1', 1); },
    async Connive(p, ctx){ E.draw(ctx.p, 1); const c = ctx.p.hand.slice().sort((a, b) => E.discardValue(ctx.p, a) - E.discardValue(ctx.p, b))[0]; if (c){ ctx.p.hand.splice(ctx.p.hand.indexOf(c), 1); ctx.p.gy.push(c); if (!E.def(c.name).land && ctx.srcPerm) E.addCounter(ctx.srcPerm, 'P1P1', 1); } },
    async Amass(p, ctx){ let army = ctx.p.bf.find(o => (E.def(o.name).sub || []).includes('Army')); if (!army) [army] = await makeTokens('b_0_0_army', 1, ctx.p, ctx); if (army) E.addCounter(army, 'P1P1', amount(p.Num ?? 1, ctx)); },
    async BecomeMonarch(p, ctx){ const q = defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p; E.G().monarch = q.i; E.log(`👑 ${q.name} becomes the monarch`, q.i); },
    async Charm(p, ctx){
      const names = (p.Choices || '').split(',').map(s => s.trim());
      const n = amount(p.CharmNum ?? 1, ctx), modes = names.map(nm => ({ nm, sa: sv(ctx.C, nm) })).filter(m => m.sa);
      let pick;
      if (E.ai(ctx.p)){
        const score = sa => { let s = 0, x = sa; for (let i = 0; x && i < 6; i++){ s += ({ Destroy:6, ChangeZone:4, DealDamage:4, Draw:4, Token:4, PutCounter:3, Counter:5, Pump:2, GainLife:1 }[x.api] || 1); x = sv(ctx.C, x.p.SubAbility); } return s + Math.random(); };
        pick = modes.slice().sort((a, b) => score(b.sa) - score(a.sa)).slice(0, n);
      } else pick = await E.chooseModes(ctx.p, E.def(ctx.src.name).name, modes.map(m => clean(m.sa.p.SpellDescription || m.sa.api)), n).then(ix => ix.map(i => modes[i]));
      for (const m of pick) await run(m.sa, Object.assign({}, ctx, { tgts: [] }));
    },
    async Shuffle(p, ctx){ for (const q of defined(p.Defined || 'You', ctx).filter(isPlayer)) E.shuffle(q.lib); },
    async ExchangeLife(p, ctx){ const [a, b] = [ctx.p, ...(ctx.tgts || []).filter(isPlayer)]; if (a && b){ const t = a.life; a.life = b.life; b.life = t; } },
    async Endure(p, ctx){ const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s) E.addCounter(s, 'P1P1', amount(p.Num ?? 1, ctx)); },
    async Discover(p, ctx){ const n = amount(p.Num ?? 3, ctx); return API.DigUntil({ Valid: `Card.nonLand+cmcLE${n}`, FoundDestination: 'Hand', RevealedDestination: 'Library' }, ctx); },
    async Manifest(p, ctx){ const c = ctx.p.lib.shift(); if (c){ const m = E.enterBattlefield(ctx.p, { name: E.tokenFromForge('manifest', null, { p:2, t:2 }) }, { token: true }); } },
    async ManifestDread(p, ctx){ return API.Manifest(p, ctx); },
    async Fog(p, ctx){ E.G().fog = E.G().turn; },
    async Bounce(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) await moveTo(o, 'Hand', ctx); },
    async Earthbend(p, ctx){ const land = (ctx.tgts || []).find(isPerm) || ctx.p.bf.find(o => E.def(o.name).land); if (land){ E.addCounter(land, 'P1P1', amount(p.Num ?? 1, ctx)); (land.perm ||= []).push({ p:0, tg:0, kw:['haste'], setP:0, setT:0, creature:true }); } },
    async AddTurn(p, ctx){ E.G().extraTurns = (E.G().extraTurns || 0) + 0; },
    async CountersPut(p, ctx){ return API.PutCounter(p, ctx); },
    async Play(p, ctx){
      // cast a card without paying: permanents enter, spells resolve right away
      let pool = ctx.tgts?.length ? ctx.tgts : defined(p.Defined || '', ctx);
      if (!pool.length && p.Valid){ const zone = p.ValidZone || 'Hand', G = E.G(); pool = (zone === 'Hand' ? ctx.p.hand : zone === 'Graveyard' ? G.players.flatMap(q => q.gy) : zone === 'Exile' ? G.players.flatMap(q => q.ex) : ctx.p.lib).filter(c => valid(p.Valid, c, ctx)); }
      const n = amount(p.Amount ?? 1, ctx), picks = await pickCards(ctx, pool.filter(c => !isPerm(c)), Math.min(n, pool.length), `${E.def(ctx.src.name).name}: cast which?`, 'high');
      for (const c of picks){ if (p.Optional === 'True' && !E.ai(ctx.p) && !await E.askYes(ctx.p, `Cast ${E.def(c.name).name} for free?`)) continue; removeFromZones(c); await E.castFree(ctx.p, c); }
    },
    async FlipCoin(p, ctx){ const win = Math.random() < .5; E.log(`${ctx.p.name} flips a coin: ${win ? 'win' : 'lose'}`, ctx.p.i); const sub = sv(ctx.C, win ? p.WinSubAbility : p.LoseSubAbility); if (sub) await run(sub, Object.assign({}, ctx, { tgts: [] })); },
    async WinsGame(p, ctx){ for (const q of E.opps(ctx.p)) E.lose(q, `${ctx.p.name} wins with ${E.def(ctx.src.name).name}`); },
    async LosesGame(p, ctx){ for (const q of defined(p.Defined || 'You', ctx).filter(isPlayer)) E.lose(q, E.def(ctx.src.name).name); },
    async AnimateAll(p, ctx){ for (const o of E.allPerms().filter(o => valid(p.ValidCards, o, ctx))) (o.eot ||= []).push({ p:0, tg:0, kw:(p.Keywords || '').split(' & ').map(k => k.trim().toLowerCase()).filter(Boolean), setP: p.Power != null ? amount(p.Power, ctx) : null, setT: p.Toughness != null ? amount(p.Toughness, ctx) : null, creature: /Creature/.test(p.Types || '') }); },
    async Clone(p, ctx){
      const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid);
      const pool = (ctx.tgts?.length ? ctx.tgts : p.Choices ? E.allPerms().filter(o => valid(p.Choices, o, ctx) && o !== s) : defined(p.Defined || '', ctx)).filter(isPerm);
      const pick = E.ai(ctx.p) ? pool.sort((a, b) => E.threat(b) - E.threat(a))[0] : (await E.askTarget(ctx.p, pool, [], `${E.def(ctx.src.name).name}: copy what?`, true))?.perm;
      if (s && pick){ s.cloneOf = s.cloneOf || s.name; s.name = pick.name; E.log(`${E.def(s.cloneOf).name} becomes a copy of ${E.def(pick.name).name}`, ctx.p.i); }
    },
    async MultiplyCounter(p, ctx){ const type = (p.CounterType || 'P1P1').toUpperCase(); for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) E.addCounter(o, type, counterCount(o, type) * (amount(p.Multiplier ?? 2, ctx) - 1)); },
    async MoveCounter(p, ctx){ const type = (p.CounterType || 'P1P1').toUpperCase(), n = amount(p.CounterNum ?? 1, ctx); const [from] = defined(p.Source || 'Self', ctx).filter(isPerm); const [to] = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'Targeted', ctx)).filter(isPerm); if (from && to){ const k = Math.min(n, counterCount(from, type)); E.addCounter(from, type, -k); E.addCounter(to, type, k); } },
    async Repeat(p, ctx){ const sub = sv(ctx.C, p.RepeatSubAbility); const n = amount(p.RepeatCount ?? 1, ctx); for (let i = 0; i < n && sub; i++) await run(sub, Object.assign({}, ctx, { tgts: [] })); },
    async GenericChoice(p, ctx){
      const names = (p.Choices || '').split(',').map(x => x.trim()), modes = names.map(nm => sv(ctx.C, nm)).filter(Boolean);
      const chooser = defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      let i = 0;
      if (!E.ai(chooser)) i = (await E.chooseModes(chooser, E.def(ctx.src.name).name, modes.map(m => clean(m.p.SpellDescription || m.api)), 1))[0] ?? 0;
      else if (/harm|Pay/i.test(p.AILogic || '')) i = modes.length - 1;
      if (modes[i]) await run(modes[i], Object.assign({}, ctx, { p: chooser, tgts: [] }));
    },
    async Branch(p, ctx){
      let ok = true;
      if (p.BranchConditionSVar){ const n = amount(p.BranchConditionSVar, ctx); const m = String(p.BranchConditionSVarCompare || 'GE1').match(/^(GE|LE|EQ|GT|LT|NE)(\w+)$/); ok = m ? cmp(n, m[1], amount(m[2], ctx)) : n > 0; }
      const sub = sv(ctx.C, ok ? p.TrueSubAbility : p.FalseSubAbility); if (sub) await run(sub, Object.assign({}, ctx, { tgts: [] }));
    },
    async Bookkeeping(){}, async Radiation(){}, async SetState(){},
    async ChangeZone(p, ctx){
      const origin = (p.Origin || 'Battlefield').split(',').map(s => s.trim()), dest = p.Destination || 'Battlefield';
      const hidden = p.Hidden === 'True' || origin.some(o => ['Library', 'Hand'].includes(o)) && !p.ValidTgts && !p.Defined;
      if (hidden){
        // search a hidden zone (library/hand) for cards
        const who = defined(p.DefinedPlayer || 'You', ctx).filter(isPlayer)[0] || ctx.p;
        let pool = [];
        for (const z of origin) pool.push(...(zoneList(who, z) || []));
        pool = pool.filter(c => valid(p.ChangeType || 'Card', c, Object.assign({}, ctx, { p: who })));
        const n = p.ChangeNum === 'All' ? pool.length : amount(p.ChangeNum ?? 1, ctx);
        let picked;
        if (/Land\.Basic|Basic/.test(p.ChangeType || '') && E.ai(who)) picked = E.bestBasics(who, pool, n);
        else picked = await pickCards(Object.assign({}, ctx, { p: who }), pool, Math.min(n, pool.length), `${E.def(ctx.src.name).name}: search`, 'high', who);
        for (const c of picked){
          if (dest === 'Library' && origin.includes('Library')){ /* "search and remember" step (Cultivate etc.): leave in place */ }
          else await moveTo(c, dest, ctx, p);
          if (p.RememberChanged === 'True' || p.Imprint === 'True') (p.Imprint === 'True' ? (ctx.imprinted ||= []) : ctx.remembered).push(c);
          if (dest !== 'Library') E.log(`${who.name} ${dest === 'Battlefield' ? 'puts' : 'takes'} ${E.def(c.name).name}${dest === 'Battlefield' ? ' onto the battlefield' : dest === 'Hand' ? ' into hand' : ''}`, who.i);
        }
        if (p.Shuffle !== 'False' && origin.includes('Library')) E.shuffle(who.lib);
        return;
      }
      const list = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'Self', ctx)).filter(o => !isPlayer(o));
      for (const o of list){
        if (dest === 'Battlefield' && !isPerm(o)){ const m = await moveTo(o, dest, ctx, p); if (m && p.RememberChanged === 'True') ctx.remembered.push(m); continue; }
        await moveTo(o, dest, ctx, p);
        if (p.RememberChanged === 'True' || p.Imprint === 'True') (p.Imprint === 'True' ? (ctx.imprinted ||= []) : ctx.remembered).push(o);
      }
    },
    async ChangeZoneAll(p, ctx){
      const origin = (p.Origin || 'Battlefield').split(',').map(s => s.trim()), dest = p.Destination || 'Graveyard';
      const G = E.G(); let pool = [];
      for (const z of origin) pool.push(...(z === 'Battlefield' ? E.allPerms() : G.players.flatMap(q => zoneList(q, z) || [])));
      pool = pool.filter(o => valid(p.ChangeType || 'Card', o, ctx));
      for (const o of pool) await moveTo(o, dest, ctx, p);
      if (p.RememberChanged === 'True') ctx.remembered.push(...pool);
      if (pool.length) E.log(`${E.def(ctx.src.name).name} moves ${pool.length} card${pool.length > 1 ? 's' : ''} to ${dest.toLowerCase()}`, ctx.p.i);
    },
  };

  /* ---------- triggers ---------- */
  // ev: { type, ...data }. Returns [{ perm or effect, T, C }]
  function phaseName(ph){ return ({ upkeep:'Upkeep', draw:'Draw', main1:'Main1', combat:'BeginCombat', main2:'Main2', end:'End of Turn' })[ph]; }
  function trigMatches(T, ev, holder, ctx){
    const zones = T.TriggerZones || 'Battlefield';
    if (holder.zone && !zones.split(',').includes(holder.zone)) return false;
    switch (T.Mode){
      case 'ChangesZone': case 'ChangesZoneAll': {
        if (ev.type !== 'zone') return false;
        if (T.Origin && T.Origin !== 'Any' && !T.Origin.split(',').includes(ev.from)) return false;
        if (T.Destination && T.Destination !== 'Any' && !T.Destination.split(',').includes(ev.to)) return false;
        const vc = T.ValidCard || T.ValidCards;
        if (vc && !valid(vc, ev.card, ctx)) return false;
        return true;
      }
      case 'Phase': {
        if (ev.type !== 'phase') return false;
        if (T.Phase !== phaseName(ev.phase) && !(T.Phase === 'End of Turn' && ev.phase === 'end') && !(T.Phase === 'Upkeep' && ev.phase === 'upkeep')) return false;
        if (T.ValidPlayer && !valid(T.ValidPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), ev.player, ctx)) return false;
        return true;
      }
      case 'Attacks': return ev.type === 'attack' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx)) && (!T.Attacked || T.Attacked !== 'You' || ev.defender === ctx.p);
      case 'AttackersDeclared': case 'AttackersDeclaredOneTarget': return ev.type === 'attackers' && (!T.AttackingPlayer || valid(T.AttackingPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), ev.player, ctx));
      case 'Blocks': return ev.type === 'block' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'AttackerBlocked': case 'AttackerBlockedOnce': return ev.type === 'blocked' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'AttackerUnblocked': return ev.type === 'unblocked' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'DamageDone': case 'DamageDoneOnce': case 'DamageAll': {
        if (ev.type !== 'damage') return false;
        if (T.CombatDamage === 'True' && !ev.combat) return false;
        if (T.ValidSource && !valid(T.ValidSource, ev.source, ctx)) return false;
        if (T.ValidTarget && !valid(T.ValidTarget.replace(/^Player$/, 'Player').replace(/^Opponent$/, 'Player.Opponent').replace(/^You$/, 'Player.You'), ev.target, ctx)) return false;
        return true;
      }
      case 'SpellCast': case 'SpellCastOrCopy': case 'SpellAbilityCast': {
        if (ev.type !== 'cast') return false;
        if (T.ValidCard && !valid(T.ValidCard, ev.card, Object.assign({}, ctx))) return false;
        if (T.ValidActivatingPlayer && !valid(T.ValidActivatingPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), ev.player, ctx)) return false;
        return true;
      }
      case 'Drawn': return ev.type === 'draw' && (!T.ValidCard || valid(T.ValidCard, ev.card, Object.assign({}, ctx, {})));
      case 'LifeGained': return ev.type === 'gain' && (!T.ValidPlayer || valid(T.ValidPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), ev.player, ctx));
      case 'LifeLost': case 'LifeLostAll': return ev.type === 'lose' && (!T.ValidPlayer || valid(T.ValidPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), ev.player, ctx));
      case 'Sacrificed': return ev.type === 'zone' && ev.sacrificed && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'TokenCreated': return ev.type === 'zone' && ev.to === 'Battlefield' && ev.card.token && (!T.ValidToken || valid(T.ValidToken, ev.card, ctx));
      case 'CounterAdded': case 'CounterAddedOnce': return ev.type === 'counter' && (!T.CounterType || T.CounterType.toUpperCase() === ev.ctype) && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Taps': return ev.type === 'tap' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'NewMonarch': return ev.type === 'monarch' && (!T.ValidPlayer || valid(T.ValidPlayer.replace(/^You$/, 'Player.You'), ev.player, ctx));
      case 'LandPlayed': return ev.type === 'zone' && ev.to === 'Battlefield' && ev.played && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Discarded': return ev.type === 'discard' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'DamageDealtOnce': return ev.type === 'damage' && (!T.ValidSource || valid(T.ValidSource, ev.source, ctx));
      case 'BecomesTarget': return false;
      default: return false;
    }
  }
  function trigInfo(ev){
    return { card: ev.card, cardCtrl: ev.ctrl, player: ev.player, target: ev.target, source: ev.source, amount: ev.amount, attacker: ev.type === 'attack' || ev.type === 'blocked' ? ev.card : ev.attacker,
      attackers: ev.attackers, attackingPlayer: ev.attackingPlayer || (ev.type === 'attack' || ev.type === 'attackers' ? ev.player : null), defender: ev.defender };
  }
  // collect matching triggers for an event
  function collect(ev){
    const out = [], G = E.G();
    for (const q of G.players){
      if (q.lost) continue;
      for (const m of q.bf){
        const C = E.def(m.name).forge; if (!C) continue;
        for (const T of C.T){ if (T.Static === 'True') continue; const ctx = { C, src:m, srcPerm:m, p:q, remembered:[], chosen:{ type: m.chosenType } }; if (trigMatches(T, ev, { zone:'Battlefield' }, ctx)) out.push({ T, C, ctx }); }
        // keywords that act like triggers
        if (ev.type === 'attack' && ev.card === m){
          const an = E.kwNum(m, 'Annihilator'); if (an) out.push({ special: 'annihilator', n: an, m, p: q, def: ev.defender });
        }
      }
      // cards that trigger from the graveyard
      for (const c of q.gy){ const C = E.def(c.name).forge; if (!C || !C.T.some(T => /Graveyard/.test(T.TriggerZones || ''))) continue; for (const T of C.T){ if (!/Graveyard/.test(T.TriggerZones || '')) continue; const ctx = { C, src:c, p:q, remembered:[] }; if (trigMatches(T, ev, { zone:'Graveyard' }, ctx)) out.push({ T, C, ctx }); } }
    }
    // the card that just moved can trigger on its own move ("when this dies")
    if (ev.type === 'zone' && ev.from === 'Battlefield' && ev.card){
      const C = E.def(ev.card.name).forge;
      if (C) for (const T of C.T){
        if (!/ChangesZone/.test(T.Mode) || !/Card\.Self|^Self$/.test(T.ValidCard || '')) continue;
        const q = ev.ctrl || ctrlOf(ev.card); if (!q) continue;
        const ctx = { C, src:ev.card, srcPerm:ev.card, p:q, remembered:[] };
        if (trigMatches(T, ev, { zone:null }, ctx)) out.push({ T, C, ctx });
      }
    }
    // temporary effects with triggers
    for (const eff of G.effects || []) for (const T of eff.triggers){ const q = P(eff.ctrl); const ctx = { C: eff.C, src: eff.src, p:q, remembered:[...eff.remembered], chosen: eff.chosen }; if (trigMatches(T, ev, { zone:null }, ctx)) out.push({ T, C: eff.C, ctx, eff }); }
    // delayed triggers
    for (const dl of G.delayed || []){
      if (dl.done) continue;
      const T = dl.p; if (!T.Mode) continue;
      const ctx = { C: dl.C, src: dl.src, srcPerm: dl.srcPerm, p: P(dl.ctrl), remembered: [...dl.remembered] };
      if (T.Mode === 'Phase' && ev.type === 'phase'){ if (dl.turn === G.turn && T.Phase !== 'End of Turn' && !T.ThisTurn) continue; }
      if (trigMatches(T, ev, { zone:null }, ctx)){ out.push({ T, C: dl.C, ctx }); dl.done = true; }
    }
    for (const o of out) if (o.ctx) o.ctx.trig = trigInfo(ev);
    return out;
  }
  async function fire(item){
    if (item.special === 'annihilator'){ const q = item.def; if (!q) return; for (let i = 0; i < item.n; i++){ const pool = q.bf.slice().sort((a, b) => E.threat(a) - E.threat(b)); const o = E.ai(q) ? pool[0] : (await E.askTarget(q, pool, [], `Annihilator: sacrifice a permanent (${i + 1}/${item.n})`))?.perm || pool[0]; if (o) E.toGrave(o, 'is sacrificed'); } return; }
    const { T, C, ctx } = item;
    if (!condOK(T, ctx)) return;
    if (T.OptionalDecider && !E.ai(ctx.p)){ if (!await E.askYes(ctx.p, `${E.def(ctx.src.name).name}: ${clean(T.TriggerDescription || 'use this trigger')}?`)) return; }
    const sa = sv(C, T.Execute);
    if (!sa) return;
    E.log(`⚡ ${E.def(ctx.src.name).name}: ${clean(T.TriggerDescription || '').slice(0, 90)}`, ctx.p.i);
    await run(sa, ctx);
  }

  /* ---------- static abilities ---------- */
  function staticsFor(m){
    // continuous effects from every permanent + active effects that affect m
    const out = [], G = E.G();
    const consider = (S, ctx) => {
      if (S.Mode !== 'Continuous') return;
      if (S.AffectedZone && S.AffectedZone !== 'Battlefield') return;
      if (!condOK(S, ctx)) return;
      if (S.AffectedDefined){ const list = defined(S.AffectedDefined, ctx); if (!list.some(o => o.uid === m.uid)) return; }
      if (S.Affected && !S.AffectedDefined && !valid(S.Affected, m, ctx)) return;
      if (S.Affected && S.AffectedDefined && !valid(S.Affected, m, ctx)) return;
      if (!S.Affected && !S.AffectedDefined) return;
      out.push({ S, ctx });
    };
    for (const q of G.players) for (const src of q.bf){
      const C = E.def(src.name).forge; if (!C || !C.S.length) continue;
      const ctx = { C, src, srcPerm: src, p: q, remembered: [], chosen: { type: src.chosenType } };
      for (const S of C.S) consider(S, ctx);
    }
    for (const eff of G.effects || []){ const ctx = { C: eff.C, src: eff.src, p: P(eff.ctrl), remembered: eff.remembered, chosen: eff.chosen }; for (const S of eff.statics) consider(S, ctx); }
    return out;
  }
  function applyStatics(m, st){
    for (const { S, ctx } of staticsFor(m)){
      if (S.SetPower != null) st.base.p = amount(S.SetPower, Object.assign({}, ctx, { srcPerm: m, src: m }));
      if (S.SetToughness != null) st.base.t = amount(S.SetToughness, Object.assign({}, ctx, { srcPerm: m, src: m }));
      if (S.AddPower) st.p += amount(S.AddPower, ctx);
      if (S.AddToughness) st.t += amount(S.AddToughness, ctx);
      for (const k of (S.AddKeyword || '').split(' & ').map(x => x.trim()).filter(Boolean)) st.kw.add(k.split(':')[0].toLowerCase());
      for (const k of (S.RemoveKeyword || '').split(' & ').map(x => x.trim()).filter(Boolean)) st.kw.delete(k.toLowerCase());
      if (S.RemoveAllAbilities === 'True') st.kw.clear();
      for (const h of (S.AddHiddenKeyword || '').split(' & ')){ if (/can't block/i.test(h)) st.kw.add('cantblock'); if (/can't attack/i.test(h)) st.kw.add('cantattack'); }
      if (S.AddType && /Creature/.test(S.AddType)) st.creature = true;
    }
    // self-referential P/T ("*/*" characteristic-defining)
    const C = E.def(m.name).forge;
    if (C) for (const S of C.S) if (S.Mode === 'Continuous' && S.CharacteristicDefining === 'True'){ const ctx = { C, src:m, srcPerm:m, p: P(m.ctrl), remembered:[] }; if (S.SetPower != null) st.base.p = amount(S.SetPower, ctx); if (S.SetToughness != null) st.base.t = amount(S.SetToughness, ctx); }
    // restrictions
    for (const q of E.G().players) for (const src of q.bf){
      const C2 = E.def(src.name).forge; if (!C2) continue;
      for (const S of C2.S){
        const modes = String(S.Mode).split(',');
        if (!modes.some(x => /^(CantAttack|CantBlock|CantAttackOrBlock|CantBlockBy|MustAttack)$/.test(x))) continue;
        const ctx = { C: C2, src, srcPerm: src, p: q, remembered: [] };
        const who = S.ValidCard || S.ValidAttacker || S.Affected;
        const hit = S.AffectedDefined ? defined(S.AffectedDefined, ctx).some(o => o.uid === m.uid) : who ? valid(who, m, ctx) : false;
        if (!hit) continue;
        if (modes.includes('CantAttack') && !S.Target) st.kw.add('cantattack');
        if (modes.includes('CantBlock')) st.kw.add('cantblock');
        if (S.Mode === 'CantAttackOrBlock'){ st.kw.add('cantattack'); st.kw.add('cantblock'); }
        if (S.Mode === 'MustAttack') st.kw.add('mustattack');
        if (S.Mode === 'CantBlockBy' && S.ValidAttacker && !S.ValidBlocker) st.kw.add('unblockable');
        if (S.Mode === 'CantBlockBy' && S.ValidAttacker && S.ValidBlocker) (st.evade ||= []).push({ blocker: S.ValidBlocker, ctx });
      }
    }
  }
  function costReduction(p, cardObj){
    let n = 0;
    const d = E.def(cardObj.name);
    for (const src of p.bf){
      const C = E.def(src.name).forge; if (!C) continue;
      for (const S of C.S){
        if (S.Mode !== 'ReduceCost' && S.Mode !== 'RaiseCost') continue;
        if (S.Type && !/Spell/.test(S.Type)) continue;
        const ctx = { C, src, srcPerm: src, p, remembered: [], chosen: { type: src.chosenType } };
        if (S.ValidCard && !valid(S.ValidCard, cardObj, ctx)) continue;
        if (S.Activator && S.Activator !== 'You') continue;
        if (!condOK(S, ctx)) continue;
        const a = amount(S.Amount ?? 1, ctx);
        n += S.Mode === 'ReduceCost' ? a : -a;
      }
    }
    return n;
  }
  function blockAllowed(attacker, blocker){
    const st = E.stats(attacker);
    for (const ev of st.evade || []) if (valid(ev.blocker, blocker, ev.ctx)) return false;
    return true;
  }

  return { run, collect, fire, defined, valid, amount, applyStatics, costReduction, blockAllowed, harmful, chooseTargets, API, makeTokens };
}

const Forge = { load, get, parse, parseSA, parseParams, analyze, runtime, token, keyOf, fnv, sv, abilityFeatures, CARD_TYPES, SUPERTYPES };
if (typeof module !== 'undefined' && module.exports) module.exports = Forge; else root.Forge = Forge;
})(typeof window !== 'undefined' ? window : globalThis);
