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
/* ---------------------------------------------------------------------
   Randomness: the browser's cryptographic generator, unbiased
   (rejection sampling, so every die face is exactly equally likely)
   --------------------------------------------------------------------- */
const cryptoObj = (typeof globalThis !== 'undefined' && globalThis.crypto) || (typeof require === 'function' ? require('crypto').webcrypto : null);
const RNG = {
  int(n){
    n = Math.floor(n); if (!(n > 1)) return 0;
    const lim = Math.floor(0x100000000 / n) * n, b = new Uint32Array(1);
    let x; do { cryptoObj.getRandomValues(b); x = b[0]; } while (x >= lim);
    return x % n;
  },
  float(){ const b = new Uint32Array(2); cryptoObj.getRandomValues(b); return (b[0] * 2 ** 21 + (b[1] >>> 11)) / 2 ** 53; },
  die(sides){ return 1 + RNG.int(sides); },
  coin(){ return RNG.int(2) === 1; },
  pick(a){ return a[RNG.int(a.length)]; },
  shuffle(a){ for (let i = a.length - 1; i > 0; i--){ const j = RNG.int(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; },
  id(){ return RNG.int(2 ** 32).toString(36) + RNG.int(2 ** 32).toString(36); }
};
root.RNG = RNG;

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
    for (const k of need[s]) scriptCache[k] = data[k] ? Object.assign(parse(data[k]), { raw: data[k] }) : null;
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
  const parts = String(text).split(/\n(ALTERNATE|SPECIALIZE:[A-Z]+)\n/);
  const faces = [parseFace(parts[0].split('\n'))];
  for (let i = 1; i < parts.length; i += 2){ const f = parseFace(parts[i + 1].split('\n')); if (parts[i].startsWith('SPECIALIZE:')) f.spec = parts[i].slice(11); faces.push(f); }
  const C = faces[0];
  C.faces = faces;
  C.alt = (String(text).match(/^AlternateMode:(\w+)/m) || [])[1] || null;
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
  'Play','FlipCoin','WinsGame','AnimateAll','Clone','MultiplyCounter','MoveCounter','Repeat','GenericChoice','Branch','Bookkeeping','Radiation','LosesGame','SetState',
  'CopySpellAbility','PreventDamage','ChooseSource','AlterAttribute','DamageResolve','Protection','ProtectionAll','TapOrUntap','NameCard','PermanentCreature','Vote',
  'ExchangeControl','EachDamage','RemoveFromCombat','RearrangeTopOfLibrary','ManaReflected','Nothing','RemoveCounterAll','SkipPhase','Learn','ReplaceEffect',
  'ReplaceCounter','ReplaceToken','ReplaceDamage','ReplaceMana','Regeneration','PutCounterAll','AddOrRemoveCounter','DayTime','HealDamage','ChooseDirection',
  'ControlSpell','BlankLine','Fog','TimeTravel','Assimilate','Cloak','Connive','Empower','PermanentNoncreature','ChooseEvenOdd','ExchangeZone','Destroy',
  'PutSticker','OpenAttraction','ChangeText','DigMultiple','SkipTurn','EndOfTurn','EndTurn','Recruit','GainControlVariant','Meld','ControlPlayer','ChangeCombatants',
  'Unattach','Blight','BecomesBlocked','AssignGroup','ChaosEnsues','UnlockDoor','BidLife','Balance','DrainMana','ExchangeLifeVariant','Detain','VillainousChoice',
  'Airbend','Waterbend','Firebend','Abandon','SetInMotion','Perpetual','Seek','Spellbook','Conjure','Intensify','Heist','Draft','MakeCard','RunChaos','Camouflage',
  'ExchangePower','SwitchPT','ClassLevelUp','Crew','Saddle','Suspect','Collect','Forage','Offspring','Harness','PlayLandVariant','Exert','Trigger','Subgame','Planeswalk','Ante',
  'ActivateAbility','EndCombatPhase','ReorderZone','GameDrawn','ChangeX','SwitchBlock','Block','ChangeSpeed','ChooseSector','ExchangeControlVariant','ExchangeTextBox','RestartGame','ReverseTurnOrder','RollPlanarDice','TapOrUntapAll','TaporUntapAll','BidLife','Subgame','Assimilate','ChangeText','ControlPlayer']);
const API_NOOPISH = new Set(['FlipACoin','Planeswalk']);
const TRIG_OK = new Set(['ChangesZone','ChangesZoneAll','Phase','Attacks','AttackersDeclared','AttackersDeclaredOneTarget','Blocks','AttackerBlocked','DamageDone',
  'DamageDoneOnce','DamageAll','DamagePreventedOnce','SpellCast','SpellCastOrCopy','SpellAbilityCast','Drawn','LifeGained','LifeLost','LifeLostAll','Sacrificed','TokenCreated',
  'CounterAddedOnce','CounterAdded','Taps','NewMonarch','AttackerUnblocked','AttackerBlockedOnce','BecomesTarget','Explored','Investigated',
  'LandPlayed','Discarded','Cycled','DamageDealtOnce','FlippedCoin','TurnFaceUp','Mutates','BecomeMonstrous',
  'AttackerBlockedByCreature','TapsForMana','Always','AbilityCast','Untaps','Scry','CommitCrime','DiscardedAll','Exploited','Destroyed','TurnBegin',
  'SpellCopy','BecomeMonarch','LosesGame','MilledAll','TokenCreatedOnce','CounterRemoved','CounterPlayerAddedAll','Surveil','Connives','Explores','SearchedLibrary','Shuffled',
  'Countered','Attached','Unattached','Exiled','ChangesController','Proliferate','CounterAddedAll','Vote','Crewed','BecomesCrewed','ExcessDamage','Exerted',
  'UnlockDoor','FullyUnlock','ManaExpend','Transformed','RolledDie','RolledDieOnce','DayTimeChanges','RingTemptsYou','FacesDilemma','StickerPlaced','BecomesTargetOnce',
  'DungeonCompleted','PayCumulativeUpkeep','Clashed','AbilityTriggered','PhaseIn','PhaseOut','Abandoned','SetInMotion','PlanarDice','ChaosEnsues','Championed','Evolved',
  'Devoured','Adapt','Foretell','BecomeRenowned','Specializes','Trains','Enlisted','ClassLevelGained','CaseSolved','CollectEvidence','Forage','Saddled','Stationed',
  'MilledOnce','Milled','AbilityResolves','CounterRemovedOnce','TapAll','VisitAttraction','BecomesPlotted','ElementalBend','AttackerUnblockedOnce','BlockersDeclared','Fight','FightOnce','FlippedCoinOnce','GiveGift','ManaAdded','ManifestDread','Mentored','PayEcho','PayLife','PhaseOutAll','SacrificedOnce','SpellAbilityCopy','UntapAll','CounterTypeAddedAll','ExcessDamageAll','Discover','ClaimPrize','BecomesSaddled','TapAll','AbilityTriggered','CaseSolved','Foretell','Investigated','Devoured','Stationed']);
const STATIC_OK = new Set(['Continuous','ReduceCost','RaiseCost','CantAttack','CantBlock','CantBlockBy','CantAttackOrBlock','CantBeCast','MustAttack',
  'CantTarget','CantBeActivated','CantGainLife','MinMaxBlocker','CantAttackUnless','IgnoreHexproof','Panharmonicon',
  'AlternativeCost','CastWithFlash','OptionalCost','OptionalAttackCost','CanAttackDefender','AssignNoCombatDamage','CombatDamageToughness','AssignCombatDamageAsUnblocked',
  'CantPreventDamage','CantRegenerate','CantPlayLand','IgnoreLegendRule','CantSacrifice','MustBlock','CantChangeLife','CantBlockUnless','CantDraw','CantLoseGame',
  'CantWinGame','CantBeSacrificed','CantPutCounter','CantTransform','ETBTapped','CantBeDestroyed','CantDiscard','CantSearchLibrary','UntapOtherPlayer',
  'ManaConvert','IgnoreLandWalk','DisableTriggers','TapPowerValue','AttackRestrict','CantAttach','UnspentMana','BlockRestrict','AttackRequirement','ActivateAbilityAsIfHaste',
  'CanBlockIfShadow','NumLoyaltyAct','ManaRestriction','CanAttackIfHaste','CantBeCopied','Activations','CantPhaseIn','MustTarget','CantPayLife','CantBeEnchanted',
  'CantBeEquipped','CantExile','PlayerMustAttack','CantTargetPlayer','MayPlay','MayLookAt','Goad','Devotion','CanBlockAny','CanBlockAmount','CantAttackAlone','CantBlockAlone',
  'CantBeBeamedUp','CantLoseLife','CantPhaseOut','CountersRemain','CantCrew','SurveilNum','SetCost','CombatDamageNegatePower','CanBlockIfReach','GainLifeRadiation','CantBeSuspected','AttackVigilance','BlockTapped','CanAdapt','CantBecomeMonarch','CantGainControl','CantVenture','ColorlessDamageSource','DrawFromBottom','FlipCoinDoubler','FlipCoinMod','ForetellAnyTurn','IgnorePlaneswalkerZeroLoyaltyRule','IgnoreShroud','InfectDamage','ManaBurn','MaxCounter','NoCleanupDamage','PlotZone','WitherDamage']);
const STATIC_PARTIAL = new Set(['CantTarget','CantBeActivated','CantGainLife','IgnoreHexproof','Panharmonicon','CantAttackUnless','MinMaxBlocker','CantBeCast']);
const REPL_OK = new Set(['DamageDone','Untap','Moved','Counter','AddCounter','CreateToken','GainLife','GameLoss','Draw','ProduceMana','Destroy','LoseLife','DealtDamage',
  'BeginPhase','TurnFaceUp','LifeReduced','LoseMana','RollDice','BeginTurn','GameWin','PayLife','Tap','Transform','Scry','Mill','Explore','Proliferate','DrawCards','Discard','RemoveCounter','Attached','Cascade','Connive','CopySpell','Learn','Planeswalk','RollPlanarDice']);
const KW_PLAYED = new Set(['Flying','Reach','Trample','Haste','Vigilance','Deathtouch','Lifelink','First Strike','Double Strike','Menace','Defender',
  'Indestructible','Hexproof','Shroud','Flash','Infect','Fear','Intimidate','Shadow','Horsemanship','Prowess','Undying','Persist','Changeling',
  'Unblockable','Wither','Exalted','Annihilator','Toxic','Myriad','Battle cry','Vanishing','Fading','Flanking','Bushido','Afflict','Training','Mentor',
  'Living Weapon','Fabricate','Soulshift','Level up','MayEffectFromOpeningHand','Protection','Ward','Dredge','Scavenge','Cipher','Mayhem','Strive','Exploit',
  'AlternateAdditionalCost','Class','Daybound','Nightbound','Teamwork','Offering','Escalate','Gravestorm','Prowl','StickerSheet',
  'Unleash','Conspire','Reinforce','Tribute','MayFlashCost','MayFlashSac','Beam me up','Ingest','Storied','Increment','Epic','Ripple','Crew','Hideaway','Bloodrush',
  'Transfigure','Transmute','Forecast','Ninjutsu','Commander ninjutsu','Splice','Entwine','Retrace','Jump-start','Aftermath','Fuse','Awaken','Surge','Undaunted','Emerge','Spectacle','Blitz',
  'MayEffectFromOpeningDeck','DeckLimit','MustBeBlockedByAll']);
const KW_TEXT_OK = /^(A deck can have any number|All creatures able to block|Prevent all (combat )?damage that would be dealt (to|by) CARDNAME|CARDNAME can block|CARDNAME can't|CARDNAME attacks|CARDNAME enters|You may|Each|Creatures|Spells|If |This |CARDNAME's|At the beginning|Remove CARDNAME|Play with|Starting|Your|Damage|As long)/;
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
  'ValidHand','ValidExile','ValidLibrary','Creature','Permanent','You & TriggeredTarget','EffectSource','OriginalHost','ExiledWith','TriggeredSpellAbility','TriggeredSourceSA','AttackingPlayer','BottomOfLibrary','DiscardedCards','FlippedTails','NonRememberedController','NonTriggeredCardController','NonTriggeredCardOwner','Revealed','SourceFirstSpell','Tapped']);
const COUNT_EXTRA = ['Void','Adamant','wasCastFromGraveyard','Teamwork','wasCastFromYourHandByYou','OptionalGenericCostPaid','Blessing','OppGreatestLifeTotal',
  'LastStateBattlefieldWithFallback','MostProminentCreatureType','CreaturesAttackedThisTurn','TopOfLibraryCMC','IfCastInOwnMainPhase','AltCost','Result','Bargained','ManaPool',
  'ScryNum','YouSurveilThisTurn','Devoured','Chroma','DraftNotesHighest','NumDamageThisTurn','LeftBattlefieldThisTurn','CommanderCastFromCommandZone','Num',
  'TotalDamageReceivedThisTurn','YouScryThisTurn','ChosenSize','Presence_','LastStateGraveyardWithFallback','EachSpentToCast','TotalManaSpent','Morbid','ResolvedThisTurn','Converge','YouDrewThisTurn','LifeOppsLostThisTurn','TriggerRememberAmount','Monarch','LifeYouLostThisTurn',
  'UniqueManaColorsProduced','CountersAddedThisTurn','TotalOppPoisonCounters','MostCardName','LeftGraveyardThisTurn','PromisedGift','Number','Ignore','UrzaLands','Madness',
  'TotalDamageDoneByThisTurn','DifferentCounterKinds_Card','TimesMutated','wasCastFromExile','Threshold','Delirium','Metalcraft','Hellbent','Ferocious','Raid','Revolt','Spectacle',
  'YourCountersPoison','OppCountersPoison','Party','DifferentCardNames_','ColorsCtrl','DifferentPower_','CardNumTypes','Landfall','GraveyardSize','CardsInGraveyard','AbilityYouCtrl','ActivatedThisGame','Adamant_7','AllFourBend','Bargain','ColorsColorIdentity','DamageThisTurn','DraftNotesCount','Emerged','ExactManaCostGraveyard','FatefulHour','Freerunning','ImprintedSize','IsPrime','LifeYourTeamGainedThisTurn','ManaColorsPaid','RegeneratedThisTurn','SacrificedThisTurn','ScryBottom','SearchedLibrary','SecondMostProminentColor','SingleMaxDamageThisTurn','TriggeredManaCostGeneric','TriggeredPayingMana','TypesSharedWith','xColorPaid'];
const COUNT_OK = new Set([...COUNT_EXTRA,'Valid','xPaid','DamageAmount','ValidGraveyard','CardCounters','CardPower','ValidHand','LifeYouGainedThisTurn','YourLifeTotal','ChosenNumber',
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
    else if (f.kind === 'repl') ok = !!f.ok || REPL_OK.has(f.name);
    else if (f.kind === 'kw') ok = KW_PLAYED.has(f.name) || KW_SAFE.has(f.name) || KW_TEXT_OK.test(f.name) || /^(Protection|Hexproof|Landwalk|Ward|Toxic|Annihilator|Afflict|Bushido|Flanking)/.test(f.name) || /^CARDNAME /.test(f.name) || /^You /.test(f.name);
    else if (f.kind === 'defined') ok = DEF_OK.has(f.name) || /^(Valid|Triggered|Remembered|Targeted|Player\.|Opponent|Creature\.|Permanent\.|Imprinted|Exiled|AttachedBy|ParentTargeted|Convoked|OppNon|CardOwner|Chosen|Delayed|Replaced|Enchanted|Equipped|Self|You|Top|Parent|Spell|Card|SourceController|Sacrificed|ThisTargeted|ActivePlayer|AttachedTo|ChoosingPlayer|DirectRemembered|Spawner|CorrectedSelf|\.Chosen)/.test(f.name);
    else if (f.kind === 'count') ok = COUNT_OK.has(f.name) || /^(Valid|ThisTurn|Your|Card|Presence_|Last|Opp|Total|Num|Count|Different|Highest|Lowest|Greatest|Most|You|Max|Foretold|Enchanted|Has|Bloodthirst|Committed|Unlocked|Chroma|In|Escaped|Finished|Crew|Night|Day|wasCast)/.test(f.name);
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
  const ctrlOf = o => isPlayer(o) ? o : isPerm(o) ? P(o.ctrl) : o && o.caster != null ? P(o.caster) : E.ownerOf(o);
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
      case 'IsMonstrous': return !!o.monstrous;
      case 'IsSaddled': return o.saddledTurn === E.G().turn;
      case 'ExiledWithSource': return !!(ctx.src && o.exiledBy === ctx.src.uid);
      case 'cmcChosenEvenOdd': case 'cmcEvenOddChosen': { const v = E.def(o.name).mv || 0; return ctx.chosen?.parity === 'Even' ? v % 2 === 0 : v % 2 === 1; }
      case 'kicked': case 'Kicked': return (o.kicked || 0) > 0;
      case 'bargained': return !!o.bargained;
      case 'PromisedGift': return o.giftTo != null;
      case 'surged': return !!o.surged;
      case 'evoked': return !!o.evoked;
      case 'renowned': return !!o.renowned;
      case 'Paired': return !!(o.pairedWith && E.findPerm(o.pairedWith));
      case 'PairedWith': return !!(ctx.srcPerm && o.uid === (E.findPerm(ctx.srcPerm.uid) || {}).pairedWith);
      case 'tributed': return !o.notTributed;
      case 'nottributed': case 'notTributed': return !!o.notTributed;
      case 'notrenowned': case 'notRenowned': return !o.renowned;
      case 'notkicked': case 'notKicked': case 'NotKicked': return !(o.kicked > 0);
      case 'kicked1': return (o.kicked || 0) >= 1;
      case 'kicked2': return (o.kicked || 0) >= 2;
      case 'IsRingbearer': return E.isBearer(o);
      case 'Room': return (E.def(o.name).sub || []).includes('Room');
      case 'IsUnlocked': return !!o.doors;
      case 'faceDown': case 'FaceDown': return !!o.hidden;
      case 'faceUp': case 'FaceUp': return !o.hidden;
      case 'IsNotMonstrous': return !o.monstrous;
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
      case 'wasCast': case 'wasCastByYou': return true;
      case 'wasCastFromYourHandByYou': case 'wasCastFromYourHand': case 'wasCastFromTheirHand': case 'wasCastFromHand': return (o.castFrom || 'Hand') === 'Hand';
      case 'wasCastFromGraveyard': case 'wasCastFromYourGraveyard': return o.castFrom === 'Graveyard';
      case 'wasCastFromExile': return o.castFrom === 'Exile';
      case 'Teamwork': return !!o.teamwork;
      case 'Offspring': return !!o.offspring;
      case 'Spectacle': return !!o.spectacle;
      case 'Madness': return !!o.madnessCast;
      case 'wasCastFromLibrary': return o.castFrom === 'Library';
      case 'wasCastFromCommand': return o.castFrom === 'Command';
      case 'kicked': return false;
      case 'EffectSource': return src && o.uid === src.uid;
      case 'faceDown': return false;
      case 'ThisTurnEntered': return !!o.enteredThisTurn;
    }
    if (/Source$/.test(pr) && COL[pr.replace(/Source$/, '')]) return colorsOf(o).includes(COL[pr.replace(/Source$/, '')]);
    if (pr === 'ChosenCardStrict') return (ctx.chosen?.cards || []).some(c => c.uid === o.uid);
    if (pr === 'NamedCard' || pr === 'namedChosen') return ctx.chosen?.name && E.def(o.name).name === ctx.chosen.name;
    if (pr === 'ChosenColor') return colorsOf(o).includes(ctx.chosen?.color);
    if (pr === 'attackingYou') return o.attacking === ctx.p.i;
    if (pr === 'blockedThisTurn' || pr === 'blocked') return !!o.wasBlocked;
    if (pr === 'unblocked') return o.attacking != null && !o.wasBlocked;
    if (pr === 'suspected') return !!o.suspected;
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
  // "protection from red", "protection from everything", "protection from creatures"…
  function protections(o){
    if (!o || isPlayer(o)) return o?.prot || [];
    const out = [];
    for (const k of E.stats(o).kw) if (/^protection/.test(k)) out.push(k.replace(/^protection( from)?:?\s*/, ''));
    return out;
  }
  function protectedFrom(o, src){
    if (!src) return false;
    const pr = protections(o); if (!pr.length) return false;
    const sc = colorsOf(src).map(c => ({ W:'white', U:'blue', B:'black', R:'red', G:'green' })[c]);
    const d = E.def(src.name);
    return pr.some(x => x === 'everything' || sc.includes(x) || (x === 'creatures' && d.creature) || (x === 'artifacts' && d.artifact) || (x === 'multicolored' && sc.length > 1) || (x === 'monocolored' && sc.length === 1)
      || (x.includes('.') || /^[A-Z]/.test(x) ? valid(x.split(':')[0], src, { p: null, remembered: [] }) : false) || ((d.sub || []).map(t => t.toLowerCase()).includes(x)));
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
    if (ctx.result != null && v === (ctx.resultName || 'Result')) return ctx.result;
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
    if ((m = s.match(/^(Collected|Targeted|TriggeredCard|TriggeredCardLKICopy|TriggeredAttacker|Remembered|RememberedLKI|ParentTarget|Enchanted|Equipped|Self|TriggeredSource|TriggeredObjectLKICopy|TriggeredNewCardLKICopy|ChosenCard|ExiledWith|Imprinted|Imprinted)\$(\w+)/))){
      const list = defined(m[1], ctx);
      if (m[2] === 'Amount') return list.length;
      return list.reduce((a, o) => a + cardNum(o, m[2]), 0);
    }
    if ((m = s.match(/^ReplaceCount\$(\w+)/))) return ctx.repl?.amount ?? 1;
    if ((m = s.match(/^TriggerCount\$(\w+)/))){ const t = ctx.trig || {}; return t[m[1].charAt(0).toLowerCase() + m[1].slice(1)] ?? t.amount ?? 1; }
    if ((m = s.match(/^Remembered\$Amount/))) return (ctx.remembered || []).length;
    if (/^DungeonsCompleted\$Amount/.test(s)) return ctx.p?.dungeonsDone || 0;
    if ((m = s.match(/^Count\$(PromisedGift|Bargained|Kicked|Surged|Evoked)\.(\d+)\.(\d+)/))){ const k = m[1], src = ctx.src || {}; const on = k === 'PromisedGift' ? src.giftTo != null : k === 'Bargained' ? !!src.bargained : k === 'Kicked' ? src.kicked > 0 : k === 'Surged' ? !!src.surged : !!src.evoked; return +(on ? m[2] : m[3]); }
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
      case 'Morbid': case 'Threshold': case 'Delirium': case 'Metalcraft': case 'Hellbent': case 'Ferocious': case 'Raid': case 'Revolt': case 'Monarch': case 'Landfall': {
        const [, a, b] = (rest || '').split('.'); const yes = condCount(k, ctx);
        return yes ? (a != null ? +a : 1) : (b != null ? +b : 0);
      }
      case 'Converge': case 'UniqueManaColorsProduced': return Math.min(5, new Set(me.cmdNames.flatMap(n => E.def(n).ci)).size || 1);
      case 'YouDrewThisTurn': return me.drawnTurn || 0;
      case 'LifeOppsLostThisTurn': return E.opps(me).reduce((a, q) => a + (q.lifeLostTurn || 0), 0);
      case 'LifeYouLostThisTurn': return me.lifeLostTurn || 0;
      case 'ResolvedThisTurn': return G.castThisTurn || 0;
      case 'TriggerRememberAmount': return ctx.trig?.amount ?? (ctx.remembered || []).length;
      case 'CountersAddedThisTurn': return G.countersTurn || 0;
      case 'TotalOppPoisonCounters': case 'OppCountersPoison': return E.opps(me).reduce((a, q) => a + (q.poison || 0), 0);
      case 'YourCountersPoison': return me.poison || 0;
      case 'YourCountersEnergy': return (me.pc || {}).ENERGY || 0;
      case 'DungeonsCompleted': case 'YouCompletedDungeons': return me.dungeonsDone || 0;
      case 'Initiative': return E.G().initiative === me.i ? 1 : 0;
      case 'TimesKicked': case 'Kicked': return ctx.src?.kicked || 0;
      case 'Bargained': return ctx.src?.bargained ? 1 : 0;
      case 'PromisedGift': return ctx.src?.giftTo != null ? 1 : 0;
      case 'YourSpeed': case 'Speed': return me.speed || 0;
      case 'FatefulHour': return me.life <= 5 ? 1 : 0;
      case 'LifeYourTeamGainedThisTurn': return me.lifeGainedTurn || 0;
      case 'DamageThisTurn': return E.G().damageTurn || 0;
      case 'SacrificedThisTurn': return me.sacTurn || 0;
      case 'RegeneratedThisTurn': return E.G().regenTurn || 0;
      case 'SearchedLibrary': return me.searchedTurn || 0;
      case 'ScryBottom': return me.scryBottom || 0;
      case 'ActivatedThisGame': return (ctx.srcPerm && (E.findPerm(ctx.srcPerm.uid) || ctx.srcPerm).activations) || 0;
      case 'AbilityYouCtrl': return 0;
      case 'ImprintedSize': return (ctx.imprinted || []).length;
      case 'ColorsColorIdentity': return new Set(me.cmdNames.flatMap(n => E.def(n).ci || [])).size;
      case 'ManaColorsPaid': case 'xColorPaid': case 'Adamant_7': return me.lastPayColors || 0;
      case 'Emerged': return ctx.src?.emergeMv != null ? 1 : 0;
      case 'Bargain': return ctx.src?.bargained ? 1 : 0;
      case 'Freerunning': return 0;
      case 'DraftNotesCount': return 0;
      case 'IsPrime': { const v = E.def(ctx.src?.name || '').mv || 0; if (v < 2) return 0; for (let k = 2; k * k <= v; k++) if (v % k === 0) return 0; return 1; }
      case 'SingleMaxDamageThisTurn': return E.G().maxHitTurn || 0;
      case 'ExactManaCostGraveyard': return new Set(me.gy.map(c => E.def(c.name).cost)).size;
      case 'SecondMostProminentColor': return 0;
      case 'TypesSharedWith': return 0;
      case 'TriggeredManaCostGeneric': case 'TriggeredPayingMana': return ctx.trig?.amount || 0;
      case 'AllFourBend': return 0;
      case 'Devoured': return ctx.src?.devoured || 0;
      case 'CardStickers': return (ctx.src?.stickers || []).length;
      case 'CardIntensity': return (E.G().intensity || {})[ctx.src?.uid] || 0;
      case 'YourCountersExperience': return (me.pc || {}).EXPERIENCE || 0;
      case 'YourCountersRad': return me.rad || 0;
      case 'LeftGraveyardThisTurn': return G.leftGyTurn || 0;
      case 'TotalDamageDoneByThisTurn': return G.damageTurn || 0;
      case 'MostCardName': { const c = {}; for (const o of me.bf) c[o.name] = (c[o.name] || 0) + 1; return Math.max(0, ...Object.values(c)); }
      case 'GraveyardSize': case 'CardsInGraveyard': return me.gy.length;
      case 'ColorsCtrl': return new Set(me.bf.flatMap(o => colorsOf(o))).size;
      case 'CardNumTypes': return (E.def((ctx.srcPerm || ctx.src).name).types || []).length;
      case 'UrzaLands': return me.bf.filter(o => (E.def(o.name).sub || []).some(t => /^Urza/.test(t))).length;
      case 'Presence_Dragon': return me.bf.some(o => (E.def(o.name).sub || []).includes('Dragon')) ? 1 : 0;
      case 'Teamwork': return ctx.src && ctx.src.teamwork ? 1 : 0;
      case 'Madness': return ctx.src && ctx.src.madnessCast ? 1 : 0;
      case 'wasCastFromExile': return ctx.src && ctx.src.castFrom === 'Exile' ? 1 : 0;
      case 'wasCastFromGraveyard': return ctx.src && ctx.src.castFrom === 'Graveyard' ? 1 : 0;
      case 'PromisedGift': case 'TimesMutated': case 'Ignore': case 'Void': case 'Adamant':
      case 'OptionalGenericCostPaid': { const k = rest.split('.'); const paid = !!(ctx.src && ctx.src.optPaid); return k.length >= 3 ? +(paid ? k[1] : k[2]) : paid ? 1 : 0; }
      case 'AltCost': { const k = rest.split('.'); const paid = !!(ctx.src && ctx.src.altPaid); return k.length >= 3 ? +(paid ? k[1] : k[2]) : paid ? 1 : 0; }
      case 'Bargained': { const k = rest.split('.'); const paid = !!(ctx.src && ctx.src.bargained); return k.length >= 3 ? +(paid ? k[1] : k[2]) : paid ? 1 : 0; }
      case 'DraftNotesHighest': case 'ManaPool': return 0;
      case 'wasCastFromYourHandByYou': case 'IfCastInOwnMainPhase': case 'Blessing': return /\.(\d+)\.(\d+)/.test(rest) ? +rest.split('.')[1] : 1;
      case 'OppGreatestLifeTotal': return Math.max(0, ...E.opps(me).map(q => q.life));
      case 'LastStateBattlefieldWithFallback': case 'LastStateBattlefield': return E.allPerms().filter(o => valid(rest.trim(), o, ctx)).length;
      case 'LastStateGraveyardWithFallback': return G.players.flatMap(p => p.gy).filter(o => valid(rest.trim(), o, ctx)).length;
      case 'MostProminentCreatureType': { const c = {}; for (const o of me.bf) for (const t of E.def(o.name).sub || []) c[t] = (c[t] || 0) + 1; return Math.max(0, ...Object.values(c)); }
      case 'CreaturesAttackedThisTurn': return G.attackersTurn || 0;
      case 'TopOfLibraryCMC': return me.lib[0] ? E.def(me.lib[0].name).mv : 0;
      case 'Result': return ctx.result ?? 1;
      case 'ScryNum': return 1;
      case 'YouSurveilThisTurn': case 'YouScryThisTurn': return me.scryTurn || 0;
      case 'Devoured': return 0;
      case 'Chroma': { const col = (rest.match(/[WUBRG]/) || ['R'])[0]; return me.bf.reduce((a, o) => a + (E.def(o.name).cost.match(new RegExp(col, 'g')) || []).length, 0); }
      case 'NumDamageThisTurn': case 'TotalDamageReceivedThisTurn': return G.damageTurn || 0;
      case 'LeftBattlefieldThisTurn': return G.diedThisTurn || 0;
      case 'CommanderCastFromCommandZone': return Object.values(me.casts || {}).reduce((a, b) => a + b, 0);
      case 'Num': return parseInt((rest || '').replace(/\D+/, '')) || 0;
      case 'ChosenSize': return (ctx.chosen?.cards || []).length;
      case 'EachSpentToCast': case 'TotalManaSpent': return E.def((ctx.src || {}).name || '')?.mv || 0;
      case 'Number': return parseInt((rest || '').replace(/^\./, '')) || 0;
      case 'DifferentCounterKinds_Card': { const o = ctx.srcPerm || {}; return (o.ctr ? 1 : 0) + (o.minus ? 1 : 0) + Object.values(o.cn || {}).filter(Boolean).length; }
      case 'YourTurns': return Math.ceil(G.turn / G.players.length);
      default: return 1;
    }
  }
  function condCount(k, ctx){
    const me = ctx.p, G = E.G();
    switch (k){
      case 'Morbid': return (G.diedThisTurn || 0) > 0;
      case 'Threshold': return me.gy.length >= 7;
      case 'Delirium': return new Set(me.gy.flatMap(c => E.def(c.name).types || [])).size >= 4;
      case 'Metalcraft': return me.bf.filter(o => E.def(o.name).artifact).length >= 3;
      case 'Hellbent': return me.hand.length === 0;
      case 'Ferocious': return me.bf.some(o => E.def(o.name).creature && E.stats(o).p >= 4);
      case 'Raid': return !!me.attackedTurn;
      case 'Revolt': return !!me.leftBfTurn;
      case 'Monarch': return G.monarch === me.i;
      case 'Landfall': return !!me.landTurn;
    }
    return false;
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
        case 'Collected': out.push(...((ctx.src && ctx.src.collected) || [])); break;
        case 'Targeted': case 'TargetedCard': case 'ThisTargetedCard': out.push(...(ctx.tgts?.length ? ctx.tgts : ctx.parentTgts || [])); break;
        case 'TargetedPlayer': out.push(...(ctx.tgts?.length ? ctx.tgts : ctx.parentTgts || []).filter(isPlayer)); break;
        case 'ParentTarget': out.push(...(ctx.parentTgts || ctx.tgts || [])); break;
        case 'TargetedController': out.push(...(ctx.tgts?.length ? ctx.tgts : ctx.parentTgts || []).map(o => isPlayer(o) ? o : ctrlOf(o))); break;
        case 'TargetedOwner': out.push(...(ctx.tgts?.length ? ctx.tgts : ctx.parentTgts || []).filter(o => !isPlayer(o)).map(ownerOf)); break;
        case 'TargetedAndYou': out.push(...(ctx.tgts || []), ctx.p); break;
        case 'Remembered': case 'RememberedLKI': case 'DelayTriggerRemembered': case 'DelayTriggerRememberedLKI': out.push(...(ctx.remembered || [])); break;
        case 'RememberedController': out.push(...(ctx.remembered || []).map(o => isPlayer(o) ? o : ctrlOf(o))); break;
        case 'Imprinted': case 'ExiledWith': { const sp = ctx.srcPerm && (E.findPerm(ctx.srcPerm.uid) || ctx.srcPerm); out.push(...(ctx.imprinted || []), ...((sp && sp.exiledWith) || []).filter(c => !(ctx.imprinted || []).includes(c))); break; }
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
        case 'ImprintedController': case 'Exiled': out.push(...(ctx.imprinted || [])); break;
        case 'ExiledWithSource': { const sp = ctx.srcPerm && (E.findPerm(ctx.srcPerm.uid) || ctx.srcPerm); out.push(...(ctx.imprinted || []), ...((sp && sp.exiledWith) || [])); break; }
        case 'AttachedBy': { const ms = E.allPerms().filter(a => a.attachedTo === (ctx.srcPerm || ctx.src)?.uid); out.push(...ms); break; }
        case 'ParentTargetedController': out.push(...(ctx.parentTgts || []).map(o => isPlayer(o) ? o : ctrlOf(o))); break;
        case 'CardOwner': if (self) out.push(ownerOf(self)); break;
        case 'OppNonRememberedController': out.push(...E.opps(ctx.p).filter(q => !(ctx.remembered || []).includes(q))); break;
        case 'Convoked': break;
        case 'SourceController': if (self) out.push(ctrlOf(self)); break;
        case 'AttackingPlayer': { const a = E.G().players[E.G().active]; if (a) out.push(a); break; }
        case 'BottomOfLibrary': { const l = ctx.p.lib; if (l.length) out.push(l[l.length - 1]); break; }
        case 'DiscardedCards': case 'Revealed': out.push(...(ctx.remembered || [])); break;
        case 'FlippedTails': break;
        case 'NonRememberedController': out.push(...E.G().players.filter(q => !q.lost && !(ctx.remembered || []).includes(q))); break;
        case 'NonTriggeredCardController': case 'NonTriggeredCardOwner': { const tc = ctx.trig?.card; out.push(...E.G().players.filter(q => !q.lost && (!tc || q !== ctrlOf(tc)))); break; }
        case 'SourceFirstSpell': if (self) out.push(self); break;
        case 'Tapped': out.push(...E.allPerms().filter(o => o.tapped)); break;
        case 'Promised': { const g = ctx.src?.giftTo ?? (self && self.giftTo); if (g != null) out.push(E.G().players[g]); break; }
        case 'ActivePlayer': out.push(P(E.G().active)); break;
        case 'ThisTargetedPlayer': out.push(...(ctx.tgts || []).filter(isPlayer)); break;
        case 'AttachedTo': { const a = self && E.findPerm(self.uid); const t2 = a?.attachedTo && E.findPerm(a.attachedTo); if (t2) out.push(t2); break; }
        case 'ChoosingPlayer': out.push(ctx.p); break;
        case 'DirectRemembered': out.push(...(ctx.remembered || [])); break;
        case 'Sacrificed': out.push(...(ctx.remembered || [])); break;
        case 'CorrectedSelf': if (self) out.push(self); break;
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
  // "can't be the target of …" statics
  function cantTarget(o, sa, ctx, zone){
    const src = ctx.srcPerm || ctx.src, isSpell = !!src && !E.findPerm(src.uid);
    const list = staticsOf('CantTarget');
    if (ctx.src) for (const pr of selfStatics(ctx.src, 'CantTarget', ctx.p, 'Stack')) list.push(pr);
    for (const [S, c2] of list){
      const zones = (S.AffectedZone || 'Battlefield').split(',');
      if (!zones.includes(zone === 'Battlefield' || !zone ? 'Battlefield' : zone)) continue;
      if (S.ValidTarget && !valid(S.ValidTarget, o, c2)) continue;
      if (S.ValidSource && !(src && valid(S.ValidSource, src, c2))) continue;
      if (S.ValidSA){ const kinds = S.ValidSA.split(','); const ok = kinds.some(k => k === 'Spell' ? isSpell : k === 'Activated' ? !isSpell && !ctx.trig : k === 'Triggered' ? !!ctx.trig : true); if (!ok) continue; }
      if (S.Activator){ const a = S.Activator; if (/Opponent/.test(a) ? ctx.p === c2.p : /^You/.test(a) ? ctx.p !== c2.p : false) continue; }
      if (S.SourceCanOnlyTarget && !(new RegExp('^(' + S.SourceCanOnlyTarget + ')').test(sa.p.ValidTgts || ''))) continue;
      return true;
    }
    return false;
  }
  function shieldedFrom(q, ctx){
    return staticOn('CantDiscard', (S, c2) => (S.ValidPlayer === 'You' ? c2.p === q : true) && (!/OppCtrl/.test(S.ValidCause || '') || ctx.p !== c2.p) && ctx.p !== q);
  }
  async function chooseTargets(sa, ctx){
    const p = sa.p;
    if (!p.ValidTgts) return [];
    if (p.TargetType === 'Spell' || /^Spell|^Card$/.test(p.ValidTgts) && sa.api === 'Counter'){
      if (ctx.stackSpell) return [ctx.stackSpell];
      const pool = (E.G().stack || []).filter(c => c !== ctx.src && valid(p.ValidTgts || 'Card', c, ctx));
      if (!pool.length) return [];
      if (E.ai(ctx.p) || pool.length === 1) return [pool[pool.length - 1]];
      const c = await E.askCard(ctx.p, pool, `${E.def(ctx.src.name).name}: choose a spell`, true);
      return c ? [c] : [];
    }
    const zone = p.TgtZone || 'Battlefield', G = E.G();
    const objs = [];
    const alts = p.ValidTgts.split(',').map(x => x.trim());
    const wantPlayers = alts.some(a => /^(Player|Opponent|Any|You)/.test(a));
    if (wantPlayers) objs.push(...E.alive().filter(q => valid(p.ValidTgts.replace(/\bOpponent\b(?!\.)/g, 'Player.Opponent').replace(/\bYou\b(?!\.)/g, 'Player.You'), q, ctx)));
    const pool = zone === 'Graveyard' ? G.players.flatMap(q => q.gy) : zone === 'Exile' ? G.players.flatMap(q => q.ex) : zone === 'Hand' ? G.players.flatMap(q => q.hand) : E.allPerms();
    for (const o of pool){
      if (!valid(p.ValidTgts, o, ctx)) continue;
      const ignShroud = staticOn('IgnoreShroud', (S, c2) => !S.ValidCard || valid(S.ValidCard, o, c2));
      const ignHex = staticOn('IgnoreHexproof', (S, c2) => (S.Activator !== 'You' || c2.p === ctx.p) && (!(S.ValidEntity || S.ValidCard) || valid(S.ValidEntity || S.ValidCard, o, c2)));
      if (zone === 'Battlefield' && ctrlOf(o) !== ctx.p && ((E.has(o, 'hexproof') && !ignHex) || (E.has(o, 'shroud') && !ignShroud))) continue;
      if (cantTarget(o, sa, ctx, zone)) continue;
      if (zone === 'Battlefield' && E.has(o, 'shroud') && !ignShroud) continue;
      if (zone === 'Battlefield' && protectedFrom(o, ctx.srcPerm || ctx.src)) continue;
      if (p.TargetUnique && (ctx.parentTgts || []).includes(o)) continue;
      objs.push(o);
    }
    let min = p.TargetMin != null ? amount(p.TargetMin, ctx) : 1, max = p.TargetMax != null ? amount(p.TargetMax, ctx) : 1;
    if (max < min) max = min;
    if (!objs.length) return [];
    for (const [S, c2] of staticsOf('MustTarget')){
      if (/OppCtrl/.test(S.ValidSA || '') && c2.p === ctx.p) continue;
      const must = objs.filter(o => !isPlayer(o) && valid(S.ValidTarget, o, c2));
      if (must.length){ objs.length = 0; objs.push(...must); break; }
    }
    const bad = harmful(sa);
    if (ctx.src?.overloaded){ const all = objs.filter(o => !isPlayer(o) && (bad ? ctrlOf(o) !== ctx.p : ctrlOf(o) === ctx.p)); return wardCheck(all.length ? all : objs.filter(o => !isPlayer(o)), ctx); }
    if (ctx.src?.striveMax != null) max = Math.min(max, ctx.src.striveMax);
    if (E.ai(ctx.p)){
      const score = o => {
        if (isPlayer(o)){
          if (bad && o !== ctx.p && sa.api === 'DealDamage' && amount(p.NumDmg, ctx) >= o.life) return 9000;   // burn that finishes a player goes face
          return bad ? (o === ctx.p ? -99 : (o === E.archenemy(ctx.p) ? 20 : 10) + (40 - o.life) / 4) : (o === ctx.p ? 20 : -5);
        }
        const mine = ctrlOf(o) === ctx.p, v = E.threat(o);
        if (bad && !mine && sa.api === 'Destroy' && E.has(o, 'indestructible')) return -99;   // won't die: don't waste it
        if (bad && !mine && sa.api === 'ChangeZone' && /Hand|Library/.test(p.Destination || '') && E.def(o.name).token) return v + 15;   // bounced tokens are gone for good
        if (E.G().aiHint && o.uid === E.G().aiHint) return 5000;   // the bot is aiming this at a particular creature
        if (sa.api === 'DealDamage' && !isPlayer(o)){ const n = amount(p.NumDmg, ctx); const left = E.stats(o).t - (o.dmg || 0); if (left > n && !E.has(o, 'deathtouch')) return mine ? -99 : v - 20; }
        return bad ? (mine ? -50 - v : v + (ctrlOf(o) === E.archenemy(ctx.p) ? 3 : 0)) : (mine ? v + 10 : -50);
      };
      const ranked = objs.map(o => ({ o, s: score(o) })).sort((a, b) => b.s - a.s);
      const out = ranked.filter(r => r.s > 0).slice(0, max).map(r => r.o);
      while (out.length < min && ranked.length > out.length){ const r = ranked.find(x => !out.includes(x.o)); if (!r) break; out.push(r.o); }
      if (out.some(o => (isPlayer(o) ? o : ctrlOf(o)) !== ctx.p)) E.event('crime', { player: ctx.p });
      for (const o of out) if (isPerm(o)) E.event('targeted', { card: o, source: ctx.src, player: ctx.p, spell: !isPerm(ctx.src) });
      if (E.showTargets && out.length) await E.showTargets(ctx, out);
      return wardCheck(out, ctx);
    }
    const chosen = [];
    const done = list => { if (list.some(o => (isPlayer(o) ? o : ctrlOf(o)) !== ctx.p)) E.event('crime', { player: ctx.p }); for (const o of list) if (isPerm(o)) E.event('targeted', { card: o, source: ctx.src, player: ctx.p, spell: !isPerm(ctx.src) }); return wardCheck(list, ctx); };
    for (let i = 0; i < max; i++){
      const left = objs.filter(o => !chosen.includes(o));
      if (!left.length) break;
      const r = await E.askTarget(ctx.p, left.filter(o => !isPlayer(o)), left.filter(isPlayer), `${E.def(ctx.src.name).name}: ${clean(sa.p.TgtPrompt || sa.p.SpellDescription || 'choose a target')}${max > 1 ? ` (${i + 1} of up to ${max})` : ''}`, i >= min);
      if (!r) break;
      chosen.push(r.perm || r.player);
    }
    return done(chosen);
  }

  async function wardCheck(list, ctx){
    for (const o of list){
      if (!isPerm(o) || ctrlOf(o) === ctx.p) continue;
      const w = E.def(o.name).rules?.ward ?? (E.stats(o).granted || []).map(g => g.kw).find(k => /^Ward:/.test(k || ''))?.slice(5);
      if (w == null) continue;
      if (staticsOf('DisableTriggers').some(([S, c2]) => /Ward/.test(S.ValidTrigger || '') && (!S.ValidCard || valid(S.ValidCard.replace('+inZoneBattlefield', ''), o, c2)))) continue;
      if (!(await E.payWard(ctx.p, w, o))){ E.log(`🛡️ ${E.def(o.name).name}'s ward counters ${E.def(ctx.src.name).name}`, ctrlOf(o).i); return null; }
    }
    return list;
  }
  /* ---------- conditions ---------- */
  // Forge phase names → the engine's phases
  function phaseIs(list){
    const ph = E.G().phase, map = { untap:'Untap', upkeep:'Upkeep', draw:'Draw', main1:'Main1', combat:'Combat', main2:'Main2', end:'End of Turn' };
    const now = map[ph] || ph;
    return String(list).split(',').some(x => { x = x.trim(); if (x.includes('->')){ const order = ['Untap','Upkeep','Draw','Main1','Combat','Main2','End of Turn','Cleanup']; const [a, b] = x.split('->').map(y => /Combat|Attack|Block|Damage/.test(y) ? 'Combat' : y.trim()); const i = order.indexOf(now); return i >= order.indexOf(a) && i <= order.indexOf(b || 'Cleanup'); } if (/Combat|Attack|Block|Damage/.test(x)) return now === 'Combat'; return x === now || (x === 'End' && now === 'End of Turn'); });
  }
  // every static of a mode in play: [S, ctx] pairs (battlefield, effects, command zone)
  function staticsOf(mode){
    const out = [];
    for (const q of E.G().players) for (const m of q.bf){ const C = E.def(m.name).forge; if (!C) continue; for (const S of C.S){ if (!String(S.Mode).split(',').includes(mode)) continue; const ctx = { C, src: m, srcPerm: m, p: q, remembered: [], chosen: { type: m.chosenType, name: m.namedCard, color: m.chosenColor } }; if (condOK(S, ctx)) out.push([S, ctx]); } }
    for (const eff of E.G().effects || []) for (const S of eff.statics || []){ if (!String(S.Mode).split(',').includes(mode)) continue; out.push([S, { C: eff.C, src: eff.src, p: P(eff.ctrl), remembered: eff.remembered || [] }]); }
    for (const co of E.commandObjects ? E.commandObjects() : []){ const C = E.def(co.name).forge; if (!C) continue; for (const S of C.S){ if (!String(S.Mode).split(',').includes(mode)) continue; const ctx = { C, src: co, srcPerm: null, p: P(co.ctrl), remembered: co.remembered || [] }; if (condOK(S, ctx)) out.push([S, ctx]); } }
    return out;
  }
  // a card's own statics that work from where it is (EffectZone$ All / Hand / Graveyard…)
  function selfStatics(card, mode, p, zone){
    const C = E.def(card.name).forge; if (!C) return [];
    return C.S.filter(S => String(S.Mode).split(',').includes(mode) && (S.EffectZone === 'All' || (S.EffectZone || 'Battlefield').split(',').includes(zone))).map(S => [S, { C, src: card, p, remembered: [] }]).filter(([S, ctx]) => condOK(S, ctx));
  }
  function condOK(p, ctx){
    if (p.ConditionPresent || p.IsPresent){
      const ex = p.ConditionPresent || p.IsPresent;
      const zone = p.ConditionZone || p.PresentZone || 'Battlefield', G = E.G();
      const pool = p.ConditionDefined ? defined(p.ConditionDefined, ctx) : zone === 'Graveyard' ? G.players.flatMap(q => q.gy) : zone === 'Hand' ? G.players.flatMap(q => q.hand) : zone === 'Exile' ? G.players.flatMap(q => q.ex) : E.allPerms();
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
    if ((p.Condition === 'PlayerTurn' || p.PlayerTurn === 'True' || p.PlayerTurn === 'You') && E.G().active !== ctx.p?.i) return false;
    if ((p.Condition === 'NotPlayerTurn' || p.PlayerTurn === 'Opponent' || p.OpponentTurn === 'True') && E.G().active === ctx.p?.i) return false;
    if (p.Phases && !phaseIs(p.Phases)) return false;
    if (p.ConditionYourTurn === 'True' && E.G().active !== ctx.p.i) return false;
    if (p.Condition === 'Kicked') return (ctx.src?.kicked || 0) > 0;
    if (p.Condition === 'Blessing' || p.ConditionBlessing === 'True'){ const me = ctx.p; if (!(me.blessing || me.bf.length >= 10)) return false; me.blessing = true; }
    if (p.Condition === 'MaxSpeed' && (ctx.p.speed || 0) < 4) return false;
    if (p.Condition === 'EnduringStory' || p.EnduringStory != null){ const me = ctx.p; if (!me.enduring && me.bf.filter(o => { const d = E.def(o.name); return d.artifact || d.legendary || d.saga; }).length >= 3 && me.bf.some(o => (E.def(o.name).rules?.kw || []).includes('storied') || E.def(o.name).rules?.storied)) me.enduring = true; const want = p.EnduringStory != null ? p.EnduringStory === 'True' : true; if (!!me.enduring !== want) return false; }
    if (/^Kicked (\d)$/.test(p.Condition || '')) return (ctx.src?.kicked || 0) >= +p.Condition.slice(-1);
    if (p.Condition === 'NotKicked') return !(ctx.src?.kicked);
    return true;
  }

  /* ---------- running an ability ---------- */
  // is a target chosen earlier still legal now?
  function stillLegal(o, sa, ctx){
    if (isPlayer(o)) return !o.lost;
    const G = E.G();
    if ((G.stack || []).includes(o)) return !o.countered;
    if (isPerm(o)){ const m = E.findPerm(o.uid); if (!m) return false; if (sa.p.ValidTgts && !valid(sa.p.ValidTgts, m, ctx)) return false; if (ctrlOf(m) !== ctx.p && (E.has(m, 'hexproof') || E.has(m, 'shroud'))) return false; if (protectedFrom && ctx.src && protectedFrom(m, ctx.src)) return false; return true; }
    return G.players.some(q => [q.gy, q.ex, q.hand, q.lib].some(z => z.includes(o)));
  }
  // choose every target of a spell or ability now, as it goes on the stack (they're checked again when it resolves)
  async function pretarget(sa, ctx){
    ctx.pre ||= new Map();
    let x = sa, k = 0;
    while (x && k++ < 12){
      if (x.p.ValidTgts && x.api !== 'Charm'){
        const tg = await chooseTargets(x, ctx);
        if (tg === null){ ctx.wardCountered = true; return false; }
        ctx.pre.set(x, tg);
      }
      if (x.api === 'Charm') break;          // modes (and their targets) are chosen as it resolves
      x = x.p.SubAbility && sv(ctx.C, x.p.SubAbility);
    }
    return true;
  }
  // a spell whose targets are all gone doesn't resolve
  function fizzles(ctx){
    if (!ctx.pre || !ctx.pre.size) return false;
    let any = false;
    for (const [sa, list] of ctx.pre){ if (!list.length) continue; any = true; if (list.some(o => stillLegal(o, sa, ctx))) return false; }
    return any;
  }
  async function run(sa, ctx, depth = 0){
    if (!sa || depth > 25 || E.G().over) return;
    const p = sa.p;
    ctx.remembered ||= [];
    if (condOK(p, ctx)){
      let go = true;
      if (p.Optional === 'True' && !p.OptionalDecider && !E.ai(ctx.p) && !/^(Play|ChangeZone|Dig|DigUntil)$/.test(sa.api)){ go = await E.askYes(ctx.p, `${E.def(ctx.src.name).name}: ${clean(p.SpellDescription || p.StackDescription || sa.api)}?`); }
      if (p.OptionalDecider){ const who = defined(p.OptionalDecider, ctx)[0] || ctx.p; go = E.ai(who) ? true : await E.askYes(who, `${E.def(ctx.src.name).name}: ${clean(p.SpellDescription || p.StackDescription || sa.api)}?`); }
      if (go && p.UnlessCost){
        const payers = defined(p.UnlessPayer || 'TargetedController', ctx).filter(isPlayer);
        for (const q of payers){ if (await E.payUnless(q, p.UnlessCost, ctx)){ go = false; break; } }
      }
      if (go){
        const redir = ctx.src && ctx.src.redirectBy != null && E.G().players[ctx.src.redirectBy];
        const pre = !redir && ctx.pre && ctx.pre.has(sa) ? ctx.pre.get(sa).filter(o => stillLegal(o, sa, ctx)) : null;
        const tg = pre ? pre : await chooseTargets(sa, redir && redir !== ctx.p ? Object.assign({}, ctx, { p: redir }) : ctx);
        if (tg === null){ go = false; ctx.wardCountered = true; }
        else if (p.ValidTgts && !tg.length && (p.TargetMin == null || amount(p.TargetMin, ctx) > 0) && sa.api !== 'Counter') go = false;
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
      if (dest === 'Exile'){ const own0 = E.G().players[o.owner ?? o.ctrl]; E.leave(o, 'ex'); const ex0 = own0 && own0.ex.find(c => c.uid === o.uid); if (ex0 && ctx.src) ex0.exiledBy = ctx.src.uid; E.log(`${E.def(o.name).name} is exiled`, o.ctrl); E.event('zone', { card:o, from:'Battlefield', to:'Exile', ctrl: P(o.ctrl) }); return; }
      if (dest === 'Hand'){ E.leave(o, 'hand'); E.log(`${E.def(o.name).name} returns to hand`, o.ctrl); E.event('zone', { card:o, from:'Battlefield', to:'Hand', ctrl: P(o.ctrl) }); return; }
      if (dest === 'Library'){ E.leave(o, (p.LibraryPosition === '-1') ? 'libBottom' : 'lib'); return; }
      return;
    }
    const owner = removeFromZones(o) || ctx.p;
    if (dest === 'Battlefield'){ const m = E.enterBattlefield(toCtrl || (p.GainControl ? ctx.p : owner), o, { tapped: p.Tapped === 'True', owner: owner.i }); await E.afterEnter(m); return m; }
    if (dest === 'Hand') owner.hand.push(o);
    else if (dest === 'Graveyard') owner.gy.push(o);
    else if (dest === 'Exile'){ if (ctx.src) o.exiledBy = ctx.src.uid; owner.ex.push(o); }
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
    const C0 = await token(scriptName);
    E.tokenFromForge(scriptName, C0);
    const r = replace('CreateToken', { owner, script: scriptName, n });
    if (r.cancel) return [];
    if (r.scripts && r.scripts.join() !== scriptName){ const all = []; for (const sc of r.scripts) all.push(...await makeTokensRaw(sc, r.n, owner, ctx, p)); return all; }
    return makeTokensRaw(scriptName, r.n, owner, ctx, p);
  }
  async function makeTokensRaw(scriptName, n, owner, ctx, p = {}){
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
    async Draw(p, ctx){ const who = targetsOr(p, ctx, 'You').filter(isPlayer); const n = amount(p.NumCards ?? 1, ctx); for (const q of who){
        let k = n, also = null;
        for (const h of replList('DrawCards')){
          if (h.R.ValidPlayer && !vmatch(h.R.ValidPlayer, q, h.ctx)) continue;
          const m = (h.R.Number || '').match(/^GE(\d+)$/); if (m && k < +m[1]) continue;
          if (/Each/.test(h.R.ReplaceWith || '')){ k = 1; also = h.ctx.p; E.log(`${E.def(h.ctx.src.name).name}: instead each draws one`, h.ctx.p.i); }
          else if (/PlusOne|Plus/.test(h.R.ReplaceWith || '')) k += 1;
        }
        await (E.drawAsk || E.draw)(q, k); E.log(`${q.name} draws ${k}`, q.i);
        if (also && also !== q) await (E.drawAsk || E.draw)(also, 1);
      } },
    async Discard(p, ctx){
      const who = targetsOr(p, ctx, 'You').filter(isPlayer).filter(q => !shieldedFrom(q, ctx)), n = p.Mode === 'Hand' ? 99 : amount(p.NumCards ?? 1, ctx);
      for (const q of who){
        let list = q.hand.slice();
        if (p.DiscardValid) list = list.filter(c => valid(p.DiscardValid, c, Object.assign({}, ctx, { p: q })));
        let chosen;
        if (p.Mode === 'Random') chosen = E.shuffle(list.slice()).slice(0, n);
        else if (p.Mode === 'Hand') chosen = list;
        else chosen = E.ai(q) ? list.sort((a, b) => E.discardValue(q, a) - E.discardValue(q, b)).slice(0, n) : await pickCards(Object.assign({}, ctx, { p: q }), list, Math.min(n, list.length), 'Discard', 'high', q);
        for (const c of chosen){ q.hand.splice(q.hand.indexOf(c), 1); E.toGy(q, c); E.log(`${q.name} discards ${E.def(c.name).name}`, q.i); E.event('discard', { player: q, card: c }); }
        if (p.RememberDiscarded === 'True') ctx.remembered.push(...chosen);
      }
    },
    async Mill(p, ctx){ for (const q of targetsOr(p, ctx, 'You').filter(isPlayer)){ const cards = q.lib.splice(0, amount(p.NumCards ?? 1, ctx)); for (const c of cards){ if (p.Destination === 'Exile') q.ex.push(c); else E.toGy(q, c); } if (p.RememberMilled === 'True') ctx.remembered.push(...cards); E.event('mill', { player: q, cards }); } },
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
      const who = targetsOr(p, ctx, 'You').filter(isPlayer).filter(q => !shieldedFrom(q, ctx)), n = amount(p.Amount ?? 1, ctx);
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
      if (p.Monstrosity){
        const self = E.findPerm(ctx.src?.uid); if (!self || self.monstrous) return;
        const n = amount(p.Monstrosity, ctx); self.monstrous = true; E.addCounter(self, 'P1P1', n);
        E.log(`${E.def(self.name).name} becomes monstrous`, ctx.p.i); E.event('monstrous', { card: self, amount: n }); return;
      }
      const type = (p.CounterType || 'P1P1').toUpperCase(), n = amount(p.CounterNum ?? 1, ctx);
      for (const o of targetsOr(p, ctx, 'Self').filter(o => isPerm(o) || isPlayer(o))) E.addCounter(o, type, n);
    },
    async PutCounterAll(p, ctx){ const type = (p.CounterType || 'P1P1').toUpperCase(), n = amount(p.CounterNum ?? 1, ctx); for (const o of E.allPerms().filter(o => valid(p.ValidCards, o, ctx))) E.addCounter(o, type, n); },
    async RemoveCounter(p, ctx){ const type = (p.CounterType || 'P1P1').toUpperCase(), n = p.CounterNum === 'All' ? 99 : amount(p.CounterNum ?? 1, ctx); for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) E.addCounter(o, type, -n); },
    async Proliferate(p, ctx){ E.event('proliferate', { player: ctx.p }); for (const o of ctx.p.bf) for (const t of ['P1P1', 'LOYALTY', ...Object.keys(o.cn || {})]) if (counterCount(o, t) > 0) E.addCounter(o, t, 1); for (const q of E.opps(ctx.p)){ if (q.poison) q.poison++; for (const o of q.bf) if (o.minus) o.minus++; } },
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
    async Counter(p, ctx){
      ctx.countered = true;
      // countering a spell on the stack: it's removed when its own resolution checks
      for (const t of ctx.tgts || []) if (!isPlayer(t) && !isPerm(t) && (E.G().stack || []).includes(t)){ t.countered = true; E.log(`🛑 ${E.def(t.name).name} is countered`, ctx.p.i); E.event('countered', { card: t, player: E.G().players[t.caster ?? 0] }); }
    },
    async Scry(p, ctx){
      const q = ctx.p, n = Math.min(amount(p.ScryNum ?? p.Amount ?? 1, ctx), q.lib.length); if (!n) return;
      const top = q.lib.splice(0, n);
      const { keep, away } = await E.sortTop(q, top, `Scry ${n}`, 'Bottom');
      q.lib.unshift(...keep); q.lib.push(...away);
      q.scryTurn = (q.scryTurn || 0) + 1;
      E.log(`${q.name} scries ${n}${away.length ? ` (${away.length} to the bottom)` : ''}`, q.i);
      E.event('scry', { player: q });
    },
    async Surveil(p, ctx){
      const q = ctx.p; let n0 = amount(p.Amount ?? 1, ctx);
      for (const [S, c2] of staticsOf('SurveilNum')) if (!S.ValidPlayer || (S.ValidPlayer === 'You' ? c2.p === q : true)) n0 += +S.Num || 0;
      const n = Math.min(n0, q.lib.length); if (!n) return;
      const top = q.lib.splice(0, n);
      const { keep, away } = await E.sortTop(q, top, `Surveil ${n}`, 'Graveyard');
      q.lib.unshift(...keep); q.gy.push(...away);
      E.log(`${q.name} surveils ${n}${away.length ? ` (${away.length} to the graveyard)` : ''}`, q.i);
      E.event('surveil', { player: q });
      if (away.length) E.event('mill', { player: q, cards: away });
    },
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
      for (const o of (ctx.tgts || []).filter(isPerm)) E.event('fight', { card: o });
      const all = [...defined(p.Defined || '', ctx), ...(ctx.tgts || [])].filter(isPerm);
      let [a, b] = all;
      if (!b && a){ b = a; a = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); }
      if (a && b && E.findPerm(a.uid) && E.findPerm(b.uid)){ E.hurt(b, E.stats(a).p, a); E.hurt(a, E.stats(b).p, b); E.log(`${E.def(a.name).name} fights ${E.def(b.name).name}`, ctx.p.i); }
    },
    async Regenerate(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) o.regen = (o.regen || 0) + 1; },
    async Effect(p, ctx){
      // a temporary effect: statics and/or triggers that last until end of turn (or forever)
      const eff = { uid: 'eff' + RNG.id(), srcName: ctx.src?.name, C: ctx.C, ctrl: ctx.p.i, statics: [], triggers: [], until: p.Duration === 'Permanent' ? null : (p.Duration || 'EOT'), remembered: [...(ctx.remembered || []), ...defined(p.RememberObjects || '', ctx)], src: ctx.src, chosen: ctx.chosen };
      for (const s of (p.StaticAbilities || '').split(',').map(x => x.trim()).filter(Boolean)) if (ctx.C.svars[s]) eff.statics.push(parseParams(ctx.C.svars[s]).p);
      for (const t of (p.Triggers || '').split(',').map(x => x.trim()).filter(Boolean)) if (ctx.C.svars[t]) eff.triggers.push(parseParams(ctx.C.svars[t]).p);
      eff.repls = [];
      for (const r of (p.ReplacementEffects || '').split(',').map(x => x.trim()).filter(Boolean)) if (ctx.C.svars[r]) eff.repls.push(parseParams(ctx.C.svars[r]).p);
      if (p.Duration === 'UntilYourNextTurn') eff.until = 'NextTurn:' + ctx.p.i;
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
      if (s && tgt){ s.attachedTo = tgt.uid; E.event('attach', { source: s, card: tgt }); }
    },
    async GainControl(p, ctx){
      const to = defined(p.NewController || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){
        const from = P(o.ctrl); from.bf = from.bf.filter(x => x !== o); o.ctrl = to.i; to.bf.push(o);
        if (p.Untap === 'True') o.tapped = false;
        if (p.AddKWs) (o.eot ||= []).push({ p:0, tg:0, kw: p.AddKWs.split(' & ').map(k => k.toLowerCase()) });
        if (p.LoseControl) (E.G().giveBack ||= []).push({ uid: o.uid, to: from.i });
        E.log(`${to.name} gains control of ${E.def(o.name).name}`, to.i); E.event('control', { card: o });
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
    async ChooseColor(p, ctx){
      const all = ['W','U','B','R','G'], words = { W:'White', U:'Blue', B:'Black', R:'Red', G:'Green' };
      const opts = p.Choices ? String(p.Choices).split(',').map(x => ({ white:'W', blue:'U', black:'B', red:'R', green:'G' })[x.trim().toLowerCase()]).filter(Boolean) : all;
      const chooser = defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      let c;
      if (E.ai(chooser)){ const cnt = {}; for (const o of [...chooser.bf, ...chooser.hand]) for (const x of E.def(o.name).colors || []) cnt[x] = (cnt[x] || 0) + 1; c = opts.slice().sort((a, b) => (cnt[b] || 0) - (cnt[a] || 0))[0] || 'G'; }
      else c = opts[await E.askOption(chooser, `${E.def(ctx.src.name).name}: choose a color`, opts.map(x => words[x]))] || opts[0];
      ctx.chosen = Object.assign({}, ctx.chosen, { color: c });
      const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s) s.chosenColor = c;
      E.log(`${E.def(ctx.src.name).name}: chose ${words[c]}`, ctx.p.i);
    },
    async ChooseType(p, ctx){
      const kind = String(p.Type || 'Creature');
      const BASIC = ['Plains','Island','Swamp','Mountain','Forest'], CARD = ['Artifact','Creature','Enchantment','Instant','Land','Planeswalker','Sorcery','Battle'];
      const counts = {};
      if (/Basic Land/.test(kind)) BASIC.forEach(b => counts[b] = 0);
      else if (/^Card/.test(kind)) CARD.forEach(b => counts[b] = 0);
      for (const q of E.G().players) for (const c of [...q.bf, ...q.hand, ...q.lib, ...q.gy]){
        const d = E.def(c.name);
        if (/Basic Land/.test(kind)) { for (const b of BASIC) if ((d.sub || []).includes(b)) counts[b] += q === ctx.p ? 2 : 1; }
        else if (/^Card/.test(kind)) { for (const t of d.types || []) if (t in counts) counts[t] += q === ctx.p ? 2 : 1; }
        else if (d.creature || (d.sub || []).length) for (const s of d.sub || []) if (d.creature || /Land|Artifact|Enchantment/.test(kind)) counts[s] = (counts[s] || 0) + (q === ctx.p ? 2 : 1);
      }
      const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]).map(e => e[0]);
      const t = E.ai(ctx.p) ? (ranked[0] || 'Human') : (await E.askText(ctx.p, `${E.def(ctx.src.name).name}: choose a ${kind.replace(/^Card$/, 'card type').toLowerCase()} type`, ranked.slice(0, 30)) || ranked[0] || 'Human');
      ctx.chosen = Object.assign({}, ctx.chosen, { type: t });
      const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s) s.chosenType = t;
      E.log(`${E.def(ctx.src.name).name}: chose ${t}`, ctx.p.i);
    },
    async ChooseNumber(p, ctx){ const max = amount(p.Max ?? 10, ctx); ctx.chosen = Object.assign({}, ctx.chosen, { number: E.ai(ctx.p) ? max : await E.askNumber('Choose a number', amount(p.Min ?? 0, ctx), max, max) }); },
    async TargetOnly(p, ctx){ },
    async PeekAndReveal(p, ctx){
      const who = (ctx.tgts?.filter(isPlayer).length ? ctx.tgts.filter(isPlayer) : defined(p.Defined || 'You', ctx)).filter(isPlayer);
      for (const q of who){
        const top = q.lib.slice(0, amount(p.PeekAmount ?? 1, ctx));
        if (p.RememberRevealed === 'True' || p.RememberPeeked === 'True') ctx.remembered.push(...top);
        if (top.length && p.NoReveal !== 'True') E.log(`${q.name} reveals ${top.map(c => E.def(c.name).name).join(', ')}`, q.i);
      }
    },
    async Cleanup(p, ctx){ if (p.ClearRemembered === 'True') ctx.remembered.length = 0; if (p.ClearChosenCard === 'True' && ctx.chosen) ctx.chosen.cards = []; },
    async Goad(p, ctx){ for (const o of targetsOr(p, ctx, 'Targeted').filter(isPerm)){ o.goadedBy = ctx.p.i; o.goadTurn = E.G().turn; } },
    async Investigate(p, ctx){ await makeTokens('c_a_clue_draw', amount(p.Num ?? 1, ctx), ctx.p, ctx); E.event('investigate', { player: ctx.p }); },
    async Incubate(p, ctx){ await makeTokens('c_a_incubator', 1, ctx.p, ctx); },
    async Explore(p, ctx){
      const times = amount(p.Num ?? 1, ctx);
      for (let i = 0; i < times; i++) await API.ExploreOnce(p, ctx);
    },
    async ExploreOnce(p, ctx){
      const s = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'Self', ctx)).find(isPerm); const q = ctx.p, top = q.lib[0]; if (!top) return;
      E.log(`${q.name} explores and reveals ${E.def(top.name).name}`, q.i);
      if (E.def(top.name).land){ q.hand.push(q.lib.shift()); }
      else {
        if (s) E.addCounter(s, 'P1P1', 1);
        const toGy = E.ai(q) ? (E.def(top.name).mv > q.bf.filter(o => E.def(o.name).land).length + 2) : (await E.askOption(q, `Explore: ${E.def(top.name).name} — keep it on top or put it in your graveyard?`, ['Keep on top', 'Graveyard'], [top])) === 1;
        if (toGy) q.gy.push(q.lib.shift());
      }
      E.event('explore', { card: s, player: q });
    },
    async Connive(p, ctx){ await (E.drawAsk || E.draw)(ctx.p, 1); const c = E.ai(ctx.p) ? ctx.p.hand.slice().sort((a, b) => E.discardValue(ctx.p, a) - E.discardValue(ctx.p, b))[0] : await E.askCard(ctx.p, ctx.p.hand, 'Connive: discard a card', false); if (c){ ctx.p.hand.splice(ctx.p.hand.indexOf(c), 1); ctx.p.gy.push(c); if (!E.def(c.name).land && ctx.srcPerm) E.addCounter(ctx.srcPerm, 'P1P1', 1); } },
    async Amass(p, ctx){ let army = ctx.p.bf.find(o => (E.def(o.name).sub || []).includes('Army')); if (!army) [army] = await makeTokens('b_0_0_army', 1, ctx.p, ctx); if (army) E.addCounter(army, 'P1P1', amount(p.Num ?? 1, ctx)); },
    async BecomeMonarch(p, ctx){ const q = defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p; E.G().monarch = q.i; E.log(`👑 ${q.name} becomes the monarch`, q.i); },
    async Charm(p, ctx){
      E.event('dilemma', { player: ctx.p });
      const names = (p.Choices || '').split(',').map(s => s.trim());
      const n = amount(p.CharmNum ?? 1, ctx), modes = names.map(nm => ({ nm, sa: sv(ctx.C, nm) })).filter(m => m.sa);
      let pick;
      if (ctx.src?.entwined){ pick = modes; }
      else if (ctx.src?.escalated){ pick = E.ai(ctx.p) ? modes.slice(0, 1 + ctx.src.escalated) : await E.chooseModes(ctx.p, E.def(ctx.src.name).name, modes.map(m => clean(m.sa.p.SpellDescription || m.sa.api)), Math.min(modes.length, 1 + ctx.src.escalated)).then(ix => ix.map(i => modes[i])); }
      else if (E.def(ctx.src.name.split('§')[0]).rules?.spree){
        pick = [];
        const costOf = m => String(m.sa.p.ModeCost || '0');
        for (;;){
          const ok = modes.filter(m => !pick.includes(m) && E.canPayMana(ctx.p, costOf(m))); if (!ok.length) break;
          let m0;
          if (E.ai(ctx.p)) m0 = pick.length && ok.length ? ok[0] : ok[0];
          else { const i = await E.askOption(ctx.p, `${E.def(ctx.src.name).name}: add a mode${pick.length ? ' (or Done)' : ''}`, [...ok.map(m => `+${costOf(m)} — ${clean(m.sa.p.SpellDescription || '')}`), ...(pick.length ? ['Done'] : [])]); m0 = ok[i]; }
          if (!m0) break;
          await E.payMana(ctx.p, costOf(m0)); pick.push(m0);
          if (E.ai(ctx.p) && pick.length >= 2) break;
        }
        if (!pick.length) pick = [modes[0]];
      }
      else if (modes.some(m => m.sa.p.ModeCost != null)){
        const costOf = m => String(m.sa.p.ModeCost || '0');
        const ok = modes.filter(m => E.canPayMana(ctx.p, costOf(m)));
        const m0 = !ok.length ? modes[0] : E.ai(ctx.p) ? ok[ok.length - 1] : ok[await E.askOption(ctx.p, `${E.def(ctx.src.name).name}: choose a tier`, ok.map(m => `${m.sa.p.PrecostDesc || m.nm} (+${costOf(m)}) — ${clean(m.sa.p.SpellDescription || '')}`))];
        if (m0 && costOf(m0) !== '0') await E.payMana(ctx.p, costOf(m0));
        pick = [m0];
      }
      else if (E.ai(ctx.p)){
        const score = sa => { let s = 0, x = sa; for (let i = 0; x && i < 6; i++){ s += ({ Destroy:6, ChangeZone:4, DealDamage:4, Draw:4, Token:4, PutCounter:3, Counter:5, Pump:2, GainLife:1 }[x.api] || 1); x = sv(ctx.C, x.p.SubAbility); } return s + RNG.float(); };
        pick = modes.slice().sort((a, b) => score(b.sa) - score(a.sa)).slice(0, n);
      } else if (!pick) pick = await E.chooseModes(ctx.p, E.def(ctx.src.name).name, modes.map(m => clean(m.sa.p.SpellDescription || m.sa.api)), n).then(ix => ix.map(i => modes[i]));
      for (const m of pick) await run(m.sa, Object.assign({}, ctx, { tgts: [] }));
    },
    async Shuffle(p, ctx){ for (const q of defined(p.Defined || 'You', ctx).filter(isPlayer)) E.shuffle(q.lib); },
    async ExchangeLife(p, ctx){ const [a, b] = [ctx.p, ...(ctx.tgts || []).filter(isPlayer)]; if (a && b){ const t = a.life; a.life = b.life; b.life = t; } },
    async Endure(p, ctx){ const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s) E.addCounter(s, 'P1P1', amount(p.Num ?? 1, ctx)); },
    async Discover(p, ctx){ E.event('discover', { player: ctx.p }); const n = amount(p.Num ?? 3, ctx); return API.DigUntil({ Valid: `Card.nonLand+cmcLE${n}`, FoundDestination: 'Hand', RevealedDestination: 'Library' }, ctx); },
    // face-down 2/2; the real card is kept and goes to its zone when the permanent leaves
    async Manifest(p, ctx){
      const from = p.Defined ? defined(p.Defined, ctx).filter(o => !isPlayer(o) && !isPerm(o)) : null;
      const list = from?.length ? from : ctx.p.lib.splice(0, amount(p.Amount ?? 1, ctx));
      for (const c of list){
        for (const q of E.G().players) for (const z of ['lib','hand','gy','ex']){ const i = q[z].indexOf(c); if (i >= 0) q[z].splice(i, 1); }
        const m = E.enterBattlefield(ctx.p, { uid: c.uid, name: E.faceDownKey(!!p._ward) }, {});
        m.hidden = c; m.token = false;
        if (p.RememberManifested === 'True') ctx.remembered.push(m);
        E.log(`${ctx.p.name} manifests a card face down`, ctx.p.i);
      }
    },
    async ManifestDread(p, ctx){
      const two = ctx.p.lib.splice(0, 2); if (!two.length) return;
      const score = c => { const d = E.def(c.name); return d.creature ? 10 + (d.p || 0) : d.land ? 0 : 3; };
      const keep = E.ai(ctx.p) ? two.slice().sort((x, y) => score(y) - score(x))[0] : (await E.askCard(ctx.p, two, 'Manifest dread: put one face down', false)) || two[0];
      for (const c of two) if (c !== keep) ctx.p.gy.push(c);
      ctx.p.lib.unshift(keep);
      await API.Manifest({ RememberManifested: p.RememberManifested }, ctx);
      E.event('manifestDread', { player: ctx.p });
    },
    async Seek(p, ctx){
      const n = amount(p.Num ?? 1, ctx), want = p.Type || 'Card';
      for (let i = 0; i < n; i++){
        const pool = ctx.p.lib.filter(c => valid(want, c, ctx)); if (!pool.length) break;
        const c = RNG.pick(pool);
        ctx.p.lib.splice(ctx.p.lib.indexOf(c), 1);
        const dest = p.DestinationZone || 'Hand';
        if (dest === 'Battlefield'){ const m = E.enterBattlefield(ctx.p, c, {}); await E.afterEnter(m); } else ctx.p.hand.push(c);
        if (p.RememberFound === 'True') ctx.remembered.push(c);
        E.log(`${ctx.p.name} seeks ${E.def(c.name).name}`, ctx.p.i);
      }
    },
    async Clash(p, ctx){
      const G = E.G(), opp = G.players.filter(q => q !== ctx.p && !q.lost).sort((a, b) => b.life - a.life)[0];
      const mv = q => { const c = q?.lib[0]; return c ? (E.def(c.name).mv || 0) : -1; };
      const mine = mv(ctx.p), theirs = mv(opp);
      const win = mine > theirs;
      E.log(`${ctx.p.name} clashes with ${opp?.name}: ${mine} vs ${theirs} — ${win ? 'wins' : 'no win'}`, ctx.p.i);
      for (const q of [ctx.p, opp]) if (q?.lib.length){ const c = q.lib[0], d = E.def(c.name); if (d.land || (d.mv || 0) >= 5) q.lib.push(q.lib.shift()); }
      E.event('clash', { player: ctx.p, won: win });
      const sub = win ? p.WinSubAbility : p.OtherwiseSubAbility;
      if (sub){ const sa = sv(ctx.C, sub); if (sa) await run(sa, ctx); }
    },
    async Bookkeeping(p, ctx){
      if (p.RememberObjects) ctx.remembered.push(...defined(p.RememberObjects, ctx));
      if (p.ForgetObjects){ const f = defined(p.ForgetObjects, ctx); ctx.remembered = (ctx.remembered || []).filter(o => !f.includes(o)); }
    },
    async StoreSVar(p, ctx){
      if (!p.SVar || !ctx.C) return;
      const v = p.Type === 'Number' ? Number(p.Expression) || 0 : amount(p.Expression, ctx);
      (ctx.C.svars ||= {})[p.SVar] = 'Number$' + v;
    },
    async MakeCard(p, ctx){
      let names = [];
      if (p.Name && p.Name !== 'ChosenName') names = [p.Name];
      else if (p.Name === 'ChosenName' && ctx.chosen?.name) names = [ctx.chosen.name];
      else if (p.DefinedName) names = (ctx.tgts?.length ? ctx.tgts : defined(p.DefinedName, ctx)).map(o => E.def(o.name).name);
      else if (p.Names) names = [RNG.pick(String(p.Names).split(',')).trim()];
      const n = amount(p.Amount ?? 1, ctx);
      for (const name of names) for (let i = 0; i < n; i++){
        await E.ensureCard?.(name);
        const c = { uid: 'mk' + RNG.id(), name };
        const z = p.Zone || 'Hand';
        if (z === 'Battlefield'){ const m = E.enterBattlefield(ctx.p, c, {}); await E.afterEnter(m); if (p.RememberMade === 'True') ctx.remembered.push(m); continue; }
        if (z === 'Library') ctx.p.lib.splice(RNG.int(ctx.p.lib.length + 1), 0, c);
        else if (z === 'Graveyard') ctx.p.gy.push(c);
        else if (z === 'Exile') ctx.p.ex.push(c);
        else if (z !== 'None') ctx.p.hand.push(c);
        if (p.RememberMade === 'True') ctx.remembered.push(c);
        E.log(`${ctx.p.name} conjures ${name}`, ctx.p.i);
      }
    },
    async Fog(p, ctx){ E.G().fog = E.G().turn; },
    async Bounce(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) await moveTo(o, 'Hand', ctx); },
    async Earthbend(p, ctx){ E.event('elementalBend', { player: ctx.p }); const land = (ctx.tgts || []).find(isPerm) || ctx.p.bf.find(o => E.def(o.name).land); if (land){ E.addCounter(land, 'P1P1', amount(p.Num ?? 1, ctx)); (land.perm ||= []).push({ p:0, tg:0, kw:['haste'], setP:0, setT:0, creature:true }); } },

    async CountersPut(p, ctx){ return API.PutCounter(p, ctx); },
    async Play(p, ctx){
      // cast a card without paying: permanents enter, spells resolve right away
      let pool = ctx.tgts?.length ? ctx.tgts : defined(p.Defined || '', ctx);
      if (!pool.length && p.Valid){ const zone = p.ValidZone || 'Hand', G = E.G(); pool = (zone === 'Hand' ? ctx.p.hand : zone === 'Graveyard' ? G.players.flatMap(q => q.gy) : zone === 'Exile' ? G.players.flatMap(q => q.ex) : ctx.p.lib).filter(c => valid(p.Valid, c, ctx)); }
      const n = amount(p.Amount ?? 1, ctx), picks = await pickCards(ctx, pool.filter(c => !isPerm(c)), Math.min(n, pool.length), `${E.def(ctx.src.name).name}: cast which?`, 'high');
      for (const c of picks){ if (p.Optional === 'True' && !E.ai(ctx.p) && !await E.askYes(ctx.p, `Cast ${E.def(c.name).name} for free?`)) continue; removeFromZones(c); await E.castFree(ctx.p, c); }
    },
    async FlipCoin(p, ctx){ const win = await E.flipCoin(ctx.p, `${E.def(ctx.src.name).name}: flip a coin`, clean(sv(ctx.C, p.WinSubAbility)?.p?.SpellDescription || ''), clean(sv(ctx.C, p.LoseSubAbility)?.p?.SpellDescription || '')); E.log(`${ctx.p.name} flips a coin: ${win ? 'win' : 'lose'}`, ctx.p.i); E.event('flipcoin', { player: ctx.p, won: win }); const sub = sv(ctx.C, win ? p.WinSubAbility : p.LoseSubAbility); if (sub) await run(sub, Object.assign({}, ctx, { tgts: [] })); },
    async WinsGame(p, ctx){ for (const q of E.opps(ctx.p)) E.lose(q, `${ctx.p.name} wins with ${E.def(ctx.src.name).name}`); },
    async LosesGame(p, ctx){ for (const q of defined(p.Defined || 'You', ctx).filter(isPlayer)) E.lose(q, E.def(ctx.src.name).name); },
    async AnimateAll(p, ctx){ for (const o of E.allPerms().filter(o => valid(p.ValidCards, o, ctx))) (o.eot ||= []).push({ p:0, tg:0, kw:(p.Keywords || '').split(' & ').map(k => k.trim().toLowerCase()).filter(Boolean), setP: p.Power != null ? amount(p.Power, ctx) : null, setT: p.Toughness != null ? amount(p.Toughness, ctx) : null, creature: /Creature/.test(p.Types || '') }); },
    async Clone(p, ctx){
      const s = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid);
      const pool = (ctx.tgts?.length ? ctx.tgts : p.Choices ? E.allPerms().filter(o => valid(p.Choices, o, ctx) && o !== s) : defined(p.Defined || '', ctx)).filter(isPerm);
      const pick = E.ai(ctx.p) ? pool.sort((a, b) => E.threat(b) - E.threat(a))[0] : (await E.askTarget(ctx.p, pool, [], `${E.def(ctx.src.name).name}: copy what?`, true))?.perm;
      if (s && pick){ s.cloneOf = s.cloneOf || s.name; s.name = pick.name; if (p.NonLegendary === 'True') s.nonLegendary = true; if (p.RememberCloneOrigin === 'True') ctx.remembered.push(pick); E.log(`${E.def(s.cloneOf).name} becomes a copy of ${E.def(pick.name).name}${s.nonLegendary ? ' (not legendary)' : ''}`, ctx.p.i); }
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
    async TwoPiles(p, ctx){
      const G = E.G();
      const owner = (ctx.tgts?.filter(isPlayer)[0]) || defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      const zone = p.Zone || 'Battlefield';
      let cards = zone === 'Battlefield' ? owner.bf.filter(o => valid(p.ValidCards || 'Card', o, ctx)) : zone === 'Hand' ? owner.hand.slice() : zone === 'Graveyard' ? owner.gy.slice() : owner.lib.slice(0, amount(p.DigNum ?? 5, ctx));
      if (p.DefinedCards) cards = defined(p.DefinedCards, ctx);
      if (!cards.length) return;
      const sep = defined(p.Separator || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      const chooser = p.Chooser ? (defined(p.Chooser, ctx).filter(isPlayer)[0] || E.opps(sep)[0]) : (sep === ctx.p ? (E.archenemy(ctx.p) || E.opps(ctx.p)[0]) : ctx.p);
      const val = c => (E.def(c.name).mv || 0) + (E.def(c.name).creature ? 2 : 0);
      let pile1;
      if (E.ai(sep)){ const sorted = cards.slice().sort((a, b) => val(b) - val(a)); pile1 = []; let a = 0, b = 0; for (const c of sorted){ if (a <= b){ pile1.push(c); a += val(c); } else b += val(c); } }
      else pile1 = await E.askPile(sep, cards, `${E.def(ctx.src.name).name}: tap cards for pile 1 (the rest is pile 2)`);
      const pile2 = cards.filter(c => !pile1.includes(c));
      const sum = a => a.reduce((x, c) => x + val(c), 0);
      const chosenIdx = E.ai(chooser) ? (sum(pile1) >= sum(pile2) ? 0 : 1) : await E.askOption(chooser, `${E.def(ctx.src.name).name}: choose a pile`, [`Pile 1 (${pile1.length})`, `Pile 2 (${pile2.length})`], null, [pile1, pile2]);
      const chosen = chosenIdx === 0 ? pile1 : pile2, other = chosenIdx === 0 ? pile2 : pile1;
      E.log(`${chooser.name} chooses a pile of ${chosen.length}`, chooser.i);
      const runPile = async (name, list) => { const sa = name && sv(ctx.C, name); if (sa){ const r0 = ctx.remembered.slice(); ctx.remembered.length = 0; ctx.remembered.push(...list); await run(sa, Object.assign({}, ctx, { tgts: [] })); ctx.remembered.length = 0; ctx.remembered.push(...r0); } };
      await runPile(p.ChosenPile, chosen); await runPile(p.UnchosenPile, other);
    },
    async MultiplePiles(p, ctx){ return API.TwoPiles(p, ctx); },
    async RearrangeTopOfLibrary(p, ctx){
      const q = (ctx.tgts?.filter(isPlayer)[0]) || defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      const n = Math.min(amount(p.NumCards ?? 3, ctx), q.lib.length); if (!n) return;
      const top = q.lib.splice(0, n);
      const ordered = E.ai(ctx.p) ? top : await E.askOrder(ctx.p, top, `Put these back in any order (first tapped = top)`);
      q.lib.unshift(...ordered);
      if (p.MayShuffle === 'True' && !E.ai(ctx.p) && await E.askYes(ctx.p, 'Shuffle the library instead?')) E.shuffle(q.lib);
    },
    async Venture(p, ctx){ for (const q of (ctx.tgts?.filter(isPlayer).length ? ctx.tgts.filter(isPlayer) : defined(p.Defined || 'You', ctx)).filter(isPlayer)) await E.venture(q, false); },
    async TakeInitiative(p, ctx){ for (const q of defined(p.Defined || 'You', ctx).filter(isPlayer)) await E.takeInitiative(q); },
    async RingTemptsYou(p, ctx){ await E.ringTempts(ctx.p); },
    async Phases(p, ctx){
      for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) E.phaseOut(o);
    },
    async DayTime(p, ctx){ E.setDayNight(p.Value || 'Day'); },
    async SkipPhase(p, ctx){
      const who = (ctx.tgts?.filter(isPlayer).length ? ctx.tgts.filter(isPlayer) : defined(p.Defined || 'You', ctx)).filter(isPlayer);
      const ph = /Untap/i.test(p.Step || p.Phase || '') ? 'untap' : /Draw/i.test(p.Step || p.Phase || '') ? 'draw' : /Combat/i.test(p.Phase || p.Step || '') ? 'combat' : null;
      if (!ph) return;
      for (const q of who){ (E.G().skips ||= []).push({ i: q.i, phase: ph }); E.log(`${q.name} will skip their next ${ph} step`, q.i); }
    },
    async MustBlock(p, ctx){
      const self = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid);
      let blockers = p.ValidCreature ? E.allPerms().filter(o => valid(p.ValidCreature, o, ctx)) : (ctx.tgts || []).filter(isPerm);
      if (!blockers.length && p.Defined) blockers = defined(p.Defined, ctx).filter(isPerm);
      const attacker = p.DefinedAttacker ? defined(p.DefinedAttacker, ctx).find(isPerm) : (p.ValidCreature ? null : self);
      for (const b of blockers){ b.mustBlock = { turn: E.G().turn, attacker: attacker?.uid || null }; }
    },
    async ChangeTargets(p, ctx){
      // a spell on the stack that targets you or your things is redirected to another legal target
      // targets are picked as a spell resolves here, so the redirecting player picks them for it
      const G = E.G(), sp = (G.stack || []).slice().reverse().find(c => c !== ctx.src);
      if (!sp) return;
      sp.redirectBy = ctx.p.i;
      E.log(`${E.def(ctx.src.name).name}: ${ctx.p.name} will choose the new target${/s$/.test(E.def(sp.name).name) ? '' : 's'} for ${E.def(sp.name).name}`, ctx.p.i);
    },
    async RevealHand(p, ctx){
      for (const q of (ctx.tgts?.filter(isPlayer).length ? ctx.tgts.filter(isPlayer) : defined(p.Defined || 'You', ctx)).filter(isPlayer)){
        E.log(`${q.name} reveals their hand (${q.hand.length})`, q.i);
        if (!E.ai(ctx.p) && q !== ctx.p && q.hand.length) await E.askOption(ctx.p, `${q.name}'s hand`, ['OK'], q.hand.slice());
        if (p.RememberRevealed === 'True') ctx.remembered.push(...q.hand);
      }
    },
    async Reveal(p, ctx){
      const q = defined(p.Defined || 'You', ctx).filter(isPlayer)[0] || ctx.p;
      let cards = p.RevealDefined ? defined(p.RevealDefined, ctx).filter(o => !isPlayer(o)) : p.Random === 'True' ? [RNG.pick(q.hand)].filter(Boolean) : p.AnyNumber ? q.hand.slice() : q.hand.slice(0, amount(p.NumCards ?? 1, ctx));
      if (!p.RevealDefined && !p.Random && !E.ai(q) && q.hand.length && !p.AnyNumber){ const c = await E.askCard(q, q.hand, `${E.def(ctx.src.name).name}: reveal a card`, false); cards = c ? [c] : []; }
      if (cards.length) E.log(`${q.name} reveals ${cards.map(c => E.def(c.name).name).join(', ')}`, q.i);
      if (cards.length && !E.ai(ctx.p) && q !== ctx.p) await E.askOption(ctx.p, `${q.name} reveals`, ['OK'], cards);
      if (p.RememberRevealed === 'True') ctx.remembered.push(...cards);
    },
    async LookAt(p, ctx){
      const cards = defined(p.Defined || 'Remembered', ctx).filter(o => !isPlayer(o));
      if (cards.length && !E.ai(ctx.p)) await E.askOption(ctx.p, `${E.def(ctx.src.name).name}: you look at`, ['OK'], cards);
    },
    async Perpetual(p, ctx){
      const list = p.ValidCards ? [...ctx.p.hand, ...ctx.p.lib, ...ctx.p.gy, ...ctx.p.bf].filter(o => valid(p.ValidCards, o, ctx)) : targetsOr(p, ctx, 'Self');
      const a = amount(String(p.NumAtt || '0').replace('+', ''), ctx), d = amount(String(p.NumDef || '0').replace('+', ''), ctx);
      const kw = (p.KW || '').split(' & ').map(k => k.trim().toLowerCase()).filter(Boolean);
      const G = E.G(); G.perp ||= {};
      for (const o of list.filter(o => !isPlayer(o))){ const e = G.perp[o.uid] ||= { p: 0, t: 0, kw: [] }; e.p += a; e.t += d; e.kw.push(...kw); }
      if (list.length) E.log(`${E.def(ctx.src.name).name}: ${list.length} card${list.length > 1 ? 's' : ''} perpetually change`, ctx.p.i);
    },
    async Intensify(p, ctx){
      const list = p.AllDefined ? [...ctx.p.hand, ...ctx.p.lib, ...ctx.p.gy, ...ctx.p.bf].filter(o => valid(p.AllDefined, o, ctx)) : targetsOr(p, ctx, 'Self');
      const G = E.G(); G.intensity ||= {};
      for (const o of list) G.intensity[o.uid] = (G.intensity[o.uid] || 0) + amount(p.Amount ?? 1, ctx);
    },
    async Draft(p, ctx){
      const book = String(p.Spellbook || '').split(',').map(x => x.trim()).filter(Boolean); if (!book.length) return;
      const three = RNG.shuffle(book.slice()).slice(0, 3);
      for (const n of three) await E.ensureCard?.(n);
      const pick = E.ai(ctx.p) ? three.slice().sort((x, y) => (E.def(y).mv || 0) - (E.def(x).mv || 0))[0] : three[await E.askOption(ctx.p, `${E.def(ctx.src.name).name}: draft a card`, three.map(n => E.def(n).name || n), three.map(n => ({ name: n })))] || three[0];
      ctx.p.hand.push({ uid: 'dr' + RNG.id(), name: pick });
      E.log(`${ctx.p.name} drafts ${E.def(pick).name || pick}`, ctx.p.i);
    },
    async Heist(p, ctx){
      const q = (ctx.tgts || []).find(isPlayer) || E.opps(ctx.p)[0]; if (!q) return;
      const pool = RNG.shuffle(q.lib.filter(c => !E.def(c.name).land)).slice(0, 3); if (!pool.length) return;
      const c = E.ai(ctx.p) ? pool.slice().sort((x, y) => (E.def(y.name).mv || 0) - (E.def(x.name).mv || 0))[0] : (await E.askCard(ctx.p, pool, `Heist from ${q.name}: choose a card`, false)) || pool[0];
      q.lib.splice(q.lib.indexOf(c), 1); c.heistBy = ctx.p.i; ctx.p.hand.push(c);
      E.log(`${ctx.p.name} heists a card from ${q.name}`, ctx.p.i);
    },
    async DrainMana(p, ctx){ for (const q of (ctx.tgts?.filter(isPlayer).length ? ctx.tgts.filter(isPlayer) : defined(p.Defined || 'You', ctx).map(o => isPlayer(o) ? o : ctrlOf(o))).filter(isPlayer)) q.floating = 0; },
    async ControlSpell(p, ctx){ const G = E.G(), sp = (G.stack || []).slice().reverse().find(c => c !== ctx.src); if (sp){ sp.caster = ctx.p.i; sp.redirectBy = ctx.p.i; E.log(`${ctx.p.name} gains control of ${E.def(sp.name).name}`, ctx.p.i); } },
    async Blight(p, ctx){ const pool = ctx.p.bf.filter(o => E.def(o.name).creature); if (!pool.length) return; const o = E.ai(ctx.p) ? pool.sort((a, b) => E.threat(a) - E.threat(b))[0] : ((await E.askTarget(ctx.p, pool, [], `Blight ${amount(p.Num ?? 1, ctx)}: put -1/-1 counters on a creature you control`, false))?.perm || pool[0]); E.addCounter(o, 'M1M1', amount(p.Num ?? 1, ctx)); },
    async ChooseDirection(p, ctx){ const d = E.ai(ctx.p) ? 'Left' : (['Left', 'Right'][await E.askOption(ctx.p, 'Choose a direction', ['Left', 'Right'])]); ctx.chosen = Object.assign({}, ctx.chosen, { direction: d }); E.log(`${ctx.p.name} chooses ${d}`, ctx.p.i); },
    async TimeTravel(p, ctx){
      for (let k = 0; k < amount(p.Amount ?? 1, ctx); k++) for (const o of ctx.p.bf.filter(o => (o.cn || {}).TIME > 0).concat(ctx.p.ex.filter(c => c.suspend > 0))){
        const add = E.ai(ctx.p) ? false : (await E.askOption(ctx.p, `Time travel: ${E.def(o.name).name}`, ['Remove a time counter', 'Add a time counter'], [o])) === 1;
        if (isPerm(o)) E.addCounter(o, 'TIME', add ? 1 : -1); else o.suspend += add ? 1 : -1;
      }
    },
    async AssignGroup(p, ctx){
      const names = String(p.Choices || '').split(',').map(x => x.trim()); const who = defined(p.Defined || 'Player', ctx).filter(isPlayer);
      for (const q of who){ const i = q === ctx.p || (E.ai(ctx.p) ? !E.opps(ctx.p).includes(q) : (await E.askOption(ctx.p, `${q.name}: friend or foe?`, ['Friend', 'Foe'])) === 0) ? 0 : 1; const sa = sv(ctx.C, names[i]); if (sa) await run(sa, Object.assign({}, ctx, { tgts: [q], p: ctx.p })); }
    },
    async Empower(p, ctx){
      let j = ctx.p.bf.find(o => (E.def(o.name).sub || []).includes(p.Type || 'Jace') && E.def(o.name).pw);
      if (!j){ const [t] = await makeTokens('u_empower_jace', 1, ctx.p, ctx); j = t; }
      if (j) E.addCounter(j, 'LOYALTY', amount(p.Num ?? 1, ctx));
    },
    async ExchangeLifeVariant(p, ctx){ const q = (ctx.tgts || []).find(isPlayer); const s2 = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (!q || !s2) return; const t = E.stats(s2).t, life = q.life; q.life = t; (s2.perm ||= []).push({ setT: life, setP: null, p: 0, tg: 0, kw: [] }); E.log(`${q.name}'s life becomes ${t}`, ctx.p.i); },
    async ChooseEvenOdd(p, ctx){ const v = E.ai(ctx.p) ? 'Odd' : ['Odd', 'Even'][await E.askOption(ctx.p, 'Choose odd or even', ['Odd', 'Even'])]; ctx.chosen = Object.assign({}, ctx.chosen, { parity: v }); E.log(`${ctx.p.name} chooses ${v.toLowerCase()}`, ctx.p.i); },
    async Planeswalk(p, ctx){ await E.planeswalk?.(ctx.p); },
    async ChaosEnsues(p, ctx){ E.event('chaos', { player: ctx.p }); },
    async RollPlanarDice(p, ctx){ await E.planarRoll?.(ctx.p, true); },
    async SetInMotion(p, ctx){ await E.setInMotion?.(ctx.p); },
    async Abandon(p, ctx){ await E.abandon?.(ctx.src); },
    async OpenAttraction(p, ctx){ await E.openAttraction?.(ctx.p); },
    async PutSticker(p, ctx){
      let targets = p.Defined ? defined(p.Defined, ctx) : [];
      if (!targets.length && p.Choices){
        const zone = p.ChoiceZone || 'Battlefield';
        const pool = (zone === 'Graveyard' ? ctx.p.gy : E.allPerms()).filter(o => valid(p.Choices, o, ctx));
        if (!pool.length) return;
        const t = E.ai(ctx.p) ? pool.sort((a, b) => E.threat(b) - E.threat(a))[0] : (zone === 'Graveyard' ? await E.askCard(ctx.p, pool, p.ChoiceTitle || 'Put a sticker on', p.Optional === 'True') : (await E.askTarget(ctx.p, pool, [], p.ChoiceTitle || 'Put a sticker on', p.Optional === 'True'))?.perm);
        if (t) targets = [t];
      }
      for (const o of targets.filter(o => !isPlayer(o))) await E.putSticker?.(ctx.p, o, p.Kind || null);
    },
    async Meld(p, ctx){
      const q = ctx.p, a = q.bf.find(o => E.def(o.name).name === p.Primary || o.name.split('§')[0] === p.Primary), b = q.bf.find(o => E.def(o.name).name === p.Secondary || o.name.split('§')[0] === p.Secondary);
      if (!a || !b || a.owner !== q.i || b.owner !== q.i) return;
      const ca = { uid: a.uid, name: a.name.split('§')[0] }, cb = { uid: b.uid, name: b.name.split('§')[0] };
      E.leave(a, 'ex'); E.leave(b, 'ex');
      for (const c of [ca, cb]){ const i = q.ex.findIndex(x => x.uid === c.uid); if (i >= 0) q.ex.splice(i, 1); }
      const m = E.enterBattlefield(q, { uid: ca.uid, name: ca.name + '§1' }, {}); m.pile = [cb, ca];
      E.log(`✨ ${E.def(ca.name).name} and ${E.def(cb.name).name} meld into ${p.Name || E.def(m.name).name}`, q.i);
      await E.afterEnter(m);
    },
    async ChangeCombatants(p, ctx){
      const list = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'Targeted', ctx)).filter(o => isPerm(o) && o.attacking != null);
      for (const o of list){ const foes = E.G().players.filter(q => !q.lost && q !== ctrlOf(o) && q.i !== o.attacking); if (!foes.length) continue; const q = E.ai(ctx.p) ? foes.sort((a, b) => a.life - b.life)[0] : ((await E.askTarget(ctx.p, [], foes, `${E.def(o.name).name} attacks which player instead?`, true))?.player); if (q){ o.attacking = q.i; o.redirectTo = q.i; E.log(`${E.def(o.name).name} now attacks ${q.name}`, ctx.p.i); } }
    },
    async EndCombatPhase(p, ctx){ E.G().endCombat = true; E.G().stack = []; E.log('Combat ends', ctx.p.i); },
    async GameDrawn(p, ctx){ const G = E.G(); G.over = true; G.winner = null; E.log('🤝 The game is a draw', ctx.p.i); },
    async ChangeSpeed(p, ctx){ const q = ctx.p; q.speed = Math.min(4, Math.max(1, (q.speed || 1) + amount(p.Num ?? 1, ctx))); E.log(`🏁 ${q.name}'s speed is ${q.speed}`, q.i); },
    async ReverseTurnOrder(p, ctx){ E.G().reversed = !E.G().reversed; E.log('🔁 Turn order reverses', ctx.p.i); },
    async TapOrUntapAll(p, ctx){ const list = E.allPerms().filter(o => valid(p.ValidCards || 'Permanent', o, ctx)); const tap = E.ai(ctx.p) ? true : (await E.askOption(ctx.p, 'Tap or untap them all?', ['Tap', 'Untap'])) === 0; for (const o of list) o.tapped = tap; },
    async TaporUntapAll(p, ctx){ return API.TapOrUntapAll(p, ctx); },
    async ExchangeControlVariant(p, ctx){ const t = (ctx.tgts || []).filter(isPerm); if (t.length < 2) return; const [a, b] = t, ca = a.ctrl; E.giveControl?.(a, b.ctrl); E.giveControl?.(b, ca); },
    async RestartGame(p, ctx){ await E.restartGame?.(ctx.p, p, ctx.src); },
    async ChooseSector(p, ctx){ const v = E.ai(ctx.p) ? 'Alpha' : ['Alpha', 'Beta', 'Gamma'][await E.askOption(ctx.p, 'Choose a sector', ['Alpha', 'Beta', 'Gamma'])]; ctx.chosen = Object.assign({}, ctx.chosen, { sector: v }); },
    async ExchangeTextBox(p, ctx){ const list = targetsOr(p, ctx, 'Self').filter(o => !isPlayer(o)); if (list.length >= 2 && E.exchangeText) E.exchangeText(list[0], list[1], ctx.p); },
    async ChangeText(p, ctx){
      const list = targetsOr(p, ctx, 'Self').filter(o => !isPlayer(o)); if (!E.changeText) return;
      const kind = p.ChangeColorWord ? 'color' : /BasicLandType/.test(p.ChangeTypeWord || '') ? 'land' : 'creature';
      const to = (p.ChangeColorWord || p.ChangeTypeWord || '').split(' ')[1];
      for (const o of list) await E.changeText(ctx.p, o, { kind, fixedTo: to && !/^Choose/.test(to) ? to : null, forbidden: (p.ForbiddenNewTypes || '').split(',').filter(Boolean), permanent: /Permanent|AsLongAsInPlay/.test(p.Duration || '') });
    },
    async BidLife(p, ctx){
      const G = E.G(), t = (ctx.tgts || [])[0];
      let bidders = G.players.filter(q => !q.lost);
      if (p.OtherBidder === 'TargetedController' && t){ const tc = isPerm(t) ? ctrlOf(t) : E.G().players.find(q => (E.G().stack || []).includes(t) && q.i === (t.ctrl ?? t.owner)) || P(t.owner ?? 0); bidders = [ctx.p, tc].filter((q, i, a) => q && a.indexOf(q) === i); }
      const order = [...bidders.slice(bidders.indexOf(ctx.p)), ...bidders.slice(0, bidders.indexOf(ctx.p))];
      const maxAI = +(p.AIBidMax || 8);
      let high = p.StartBidding === 'Any' ? (E.ai(ctx.p) ? 1 : await E.askNumber('Your opening bid (life)', 0, ctx.p.life, 1)) : +(p.StartBidding || 0), top = ctx.p;
      E.log(`${ctx.p.name} opens the bidding at ${high}`, ctx.p.i);
      let passes = 0, k = 1;
      while (passes < order.length - 1 && k < 400){
        const q = order[k % order.length]; k++;
        if (q === top){ continue; }
        let raise = null;
        if (E.ai(q)) raise = high + 1 <= maxAI && q.life - (high + 1) > 10 ? high + 1 : null;
        else { const n = await E.askNumber(`High bid is ${high} life (${top.name}). Bid more, or 0 to pass`, 0, q.life, 0); raise = n > high ? n : null; }
        if (raise == null){ passes++; continue; }
        high = raise; top = q; passes = 0; E.log(`${q.name} bids ${high} life`, q.i);
      }
      E.log(`${top.name} wins the bidding at ${high} life`, top.i);
      const sub = p.BidSubAbility && sv(ctx.C, p.BidSubAbility);
      if (sub) await run(sub, Object.assign({}, ctx, { C: Object.assign({}, ctx.C, { svars: Object.assign({}, ctx.C.svars, { X: 'Number$' + high }) }), remembered: [top] }));
      else { loseLife(top, high); if (t && isPerm(t)) E.giveControl?.(t, top.i); }
    },
    async Subgame(p, ctx){ E.log('Subgame (Shahrazad) is played out as a coin flip here', ctx.p.i); for (const q of E.G().players.filter(x => !x.lost)) if (!(await E.flipCoin(q, 'Shahrazad subgame: flip to win the subgame'))) loseLife(q, Math.ceil(q.life / 2)); },
    async Assimilate(p, ctx){
      const list = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'ChosenCard', ctx)).filter(o => !isPlayer(o));
      for (const c of list){
        const m = isPerm(c) ? (E.giveControl?.(c, ctx.p.i), c) : await moveTo(c, 'Battlefield', ctx, { GainControl: 'True' });
        if (!m) continue;
        E.addCounter(m, 'P1P1', 1); (m.perm ||= []).push({ p: 0, tg: 0, kw: [], creature: true, artifact: true, setSub: ['Borg'] });
        E.log(`${ctx.p.name} assimilates ${E.def(m.name).name}`, ctx.p.i);
      }
    },
    async ControlPlayer(p, ctx){ const q = (ctx.tgts || []).find(isPlayer); if (q){ (E.G().mindslaved ||= {})[q.i] = ctx.p.i; E.log(`${ctx.p.name} will control ${q.name}'s next turn`, ctx.p.i); } },
    async Radiation(p, ctx){
      const who = (ctx.tgts?.filter(isPlayer).length ? ctx.tgts.filter(isPlayer) : defined(p.Defined || 'You', ctx)).filter(isPlayer);
      for (const q of who){ q.rad = (q.rad || 0) + amount(p.Num ?? 1, ctx); E.log(`☢️ ${q.name} gets ${amount(p.Num ?? 1, ctx)} rad counters`, q.i); }
    },
    async Balance(p, ctx){
      const G = E.G(), ps = G.players.filter(q => !q.lost);
      if (p.Zone === 'Hand'){
        const low = Math.min(...ps.map(q => q.hand.length));
        for (const q of ps) while (q.hand.length > low){ const c = E.ai(q) ? q.hand.slice().sort((a, b) => E.discardValue(q, a) - E.discardValue(q, b))[0] : (await E.askCard(q, q.hand, `Balance: discard down to ${low}`, false)) || q.hand[0]; q.hand.splice(q.hand.indexOf(c), 1); q.gy.push(c); }
      } else {
        const want = p.Valid || 'Land';
        const low = Math.min(...ps.map(q => q.bf.filter(o => valid(want, o, ctx)).length));
        for (const q of ps){ const mine = q.bf.filter(o => valid(want, o, ctx)); const extra = mine.length - low; if (extra <= 0) continue;
          const order = mine.slice().sort((a, b) => (E.def(a.name).mv || 0) - (E.def(b.name).mv || 0)).slice(0, extra);
          for (const o of order) E.toGrave(o, 'is sacrificed', true); }
      }
      E.log('⚖️ Balance', ctx.p.i);
    },
    async Nothing(){}, async BlankLine(){},
    async PermanentCreature(){}, async PermanentNoncreature(){}, async ExchangeZone(){},
    async DamageResolve(){}, async ManaReflected(p, ctx){ ctx.p.floating = (ctx.p.floating || 0) + 1; },
    async ReplaceEffect(){}, async ReplaceCounter(){}, async ReplaceToken(){}, async ReplaceDamage(){}, async ReplaceMana(){},
    async Regeneration(p, ctx){ return API.Regenerate(p, ctx); },
    async Cloak(p, ctx){ return API.Manifest(Object.assign({}, p, { _ward: true }), ctx); },
    async HealDamage(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) o.dmg = 0; },
    async CopySpellAbility(p, ctx){
      let spells = ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'TriggeredSpellAbility', ctx);
      spells = spells.filter(c => c && !isPlayer(c) && c.name);
      const n = amount(p.Amount ?? 1, ctx);
      for (const sp of spells) for (let i = 0; i < n; i++) await E.copySpell(ctx.p, sp);
    },
    async PreventDamage(p, ctx){
      const n = /^All$/i.test(p.Amount || '') ? Infinity : amount(p.Amount ?? 1, ctx);
      const who = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'You', ctx));
      for (const o of who) (o.shields ||= []).push({ n, combatOnly: p.CombatDamage === 'True', turn: E.G().turn, source: ctx.chosen?.cards?.[0]?.uid });
      if (who.length) E.log(`${E.def(ctx.src.name).name}: damage prevention`, ctx.p.i);
    },
    async ChooseSource(p, ctx){
      const pool = [...E.allPerms(), ...(E.G().stack || [])].filter(o => valid(p.Choices || 'Card', o, ctx));
      const pick = E.ai(ctx.p) ? pool.filter(o => ctrlOf(o) !== ctx.p).sort((a, b) => E.threat(b) - E.threat(a))[0] : (await E.askTarget(ctx.p, pool.filter(isPerm), [], `${E.def(ctx.src.name).name}: choose a source`, true))?.perm;
      ctx.chosen = Object.assign({}, ctx.chosen, { cards: pick ? [pick] : [] });
    },
    async AlterAttribute(p, ctx){
      const at = String(p.Attributes || '').toLowerCase();
      for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){ if (/suspect/.test(at)){ o.suspected = p.Activate !== 'False'; (o.perm ||= []).push({ p:0, tg:0, kw: o.suspected ? ['menace', 'cantblock'] : [] }); } else if (/saddle/.test(at)) o.saddled = true; }
    },
    async Protection(p, ctx){
      let gains = String(p.Gains || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
      if (gains.includes('choice')){
        const choices = String(p.Choices || 'AnyColor').split(',').map(x => x.trim());
        const counts = {}; for (const q of E.opps(ctx.p)) for (const o of q.bf) for (const c of colorsOf(o)) counts[c] = (counts[c] || 0) + 1;
        const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'B';
        gains = [choices.includes('AnyColor') ? ({ W:'white', U:'blue', B:'black', R:'red', G:'green' })[best] : (choices[0] || 'red').toLowerCase()];
      }
      for (const o of targetsOr(p, ctx, 'Self')){
        if (isPlayer(o)){ (o.prot ||= []).push(...gains); o.protTurn = E.G().turn; continue; }
        (p.Duration === 'Permanent' ? (o.perm ||= []) : (o.eot ||= [])).push({ p:0, tg:0, kw: gains.map(g => 'protection from ' + g) });
      }
    },
    async ProtectionAll(p, ctx){ const list = E.allPerms().filter(o => valid(p.ValidCards || 'Creature.YouCtrl', o, ctx)); return API.Protection(p, Object.assign({}, ctx, { tgts: list })); },
    async TapOrUntap(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) o.tapped = ctrlOf(o) !== ctx.p; },
    async NameCard(p, ctx){
      const pool = {}; const ae = E.archenemy(ctx.p) || ctx.p;
      for (const c of [...ae.lib, ...ae.hand]) if (!E.def(c.name).land) pool[E.def(c.name).name] = (pool[E.def(c.name).name] || 0) + 1;
      const seen = [...new Set(E.G().players.filter(q => q !== ctx.p).flatMap(q => [...q.bf, ...q.gy, ...q.ex]).map(o => E.def(o.name).name))];
      const name = E.ai(ctx.p) ? (Object.entries(pool).sort((a, b) => b[1] - a[1])[0]?.[0] || '') : (await E.askText(ctx.p, `${E.def(ctx.src.name).name}: name a card`, seen.slice(0, 30), true) || '');
      ctx.chosen = Object.assign({}, ctx.chosen, { name });
      if (name) E.log(`${ctx.p.name} names ${name}`, ctx.p.i);
    },
    async Vote(p, ctx){
      const names = String(p.Choices || '').split(',').map(x => x.trim()).filter(Boolean), modes = names.map(n => sv(ctx.C, n)).filter(Boolean);
      if (!modes.length) return;
      const tally = new Array(modes.length).fill(0);
      for (const q of E.alive()){
        let v;
        if (q === ctx.p || !E.ai(q)) v = E.ai(q) ? 0 : (await E.chooseModes(q, E.def(ctx.src.name).name, modes.map(m => clean(m.p.SpellDescription || m.api)), 1))[0] ?? 0;
        else v = modes.length - 1;
        tally[v]++;
      }
      const max = Math.max(...tally), win = tally.indexOf(max);
      E.log(`🗳️ Vote: ${tally.join(' – ')}`, ctx.p.i); E.event('vote', {});
      await run(modes[win], Object.assign({}, ctx, { tgts: [] }));
    },
    async ExchangeControl(p, ctx){
      const list = [...(ctx.tgts || []), ...defined(p.Defined || '', ctx)].filter(isPerm).slice(0, 2);
      if (list.length < 2) return;
      const [a, b] = list, pa = P(a.ctrl), pb = P(b.ctrl);
      pa.bf = pa.bf.filter(x => x !== a); pb.bf = pb.bf.filter(x => x !== b);
      a.ctrl = pb.i; b.ctrl = pa.i; pb.bf.push(a); pa.bf.push(b);
      E.log(`${E.def(a.name).name} and ${E.def(b.name).name} swap controllers`, ctx.p.i);
    },
    async EachDamage(p, ctx){
      const damagers = defined(p.DefinedDamagers || 'Self', ctx).filter(isPerm);
      const victims = ctx.tgts?.length ? ctx.tgts : defined(p.DefinedCards || p.Defined || 'Targeted', ctx);
      for (const d of damagers){ const n = p.NumDmg ? amount(p.NumDmg, Object.assign({}, ctx, { srcPerm: d, src: d })) : E.stats(d).p; for (const v of victims){ if (isPlayer(v)) E.damagePlayer(v, n, d); else if (E.findPerm(v.uid)) E.hurt(v, n, d); } }
    },
    async RemoveFromCombat(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){ delete o.attacking; delete o.blocking; o.removedFromCombat = true; } },
    async RemoveCounterAll(p, ctx){ const type = (p.CounterType || 'P1P1').toUpperCase(); for (const o of E.allPerms().filter(o => valid(p.ValidCards || 'Card', o, ctx))) E.addCounter(o, type, -999); },
    async AddOrRemoveCounter(p, ctx){ const type = (p.CounterType || 'P1P1').toUpperCase(); for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) E.addCounter(o, type, ctrlOf(o) === ctx.p ? 1 : -1); },
    
    async UnlockDoor(){}, 
    async Spellbook(){},  async RunChaos(){}, 
    async Ante(){}, async Trigger(){}, async Exert(p, ctx){ const s2 = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s2){ s2.exerted = E.G().turn; } },
    async Conjure(p, ctx){ const n = String(p.Cards || '').split(',')[0]?.trim(); if (n) ctx.p.hand.push({ uid: 'cj' + RNG.id(), name: n }); },
    async Camouflage(){}, async Collect(){}, async Forage(p, ctx){ const q = ctx.p; E.event("forage", { player: q }); if (q.gy.length >= 3) q.ex.push(...q.gy.splice(0, 3)); },
    async Harness(){}, async Offspring(){}, async PlayLandVariant(){}, async ClassLevelUp(p, ctx){ const s2 = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s2) s2.classLevel = (s2.classLevel || 1) + 1; },
    async Suspect(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){ if (staticOn('CantBeSuspected', (S, c2) => !S.ValidCard || valid(S.ValidCard, o, c2))) continue; o.suspected = true; (o.perm ||= []).push({ p:0, tg:0, kw:['menace', 'cantblock'] }); } },
    async Saddle(){}, async Crew(){}, async ActivateAbility(){}, async ReorderZone(){}, async ChangeX(){}, async SwitchBlock(){}, async Block(){},
    async SkipTurn(p, ctx){ for (const q of defined(p.Defined || 'You', ctx).filter(isPlayer)) q.skipTurns = (q.skipTurns || 0) + amount(p.NumTurns ?? 1, ctx); },
    async EndOfTurn(){ E.G().endTurnNow = true; }, async EndTurn(){ E.G().endTurnNow = true; },
    async DigMultiple(p, ctx){ return API.Dig(Object.assign({}, p, { ChangeNum: p.ChangeNum || 'All', DestinationZone: p.DestinationZone || 'Hand' }), ctx); },
    async Recruit(p, ctx){ return API.Dig(Object.assign({}, p, { ChangeValid: p.ChangeValid || 'Creature', ChangeNum: '1' }), ctx); },
    async GainControlVariant(p, ctx){ return API.GainControl(p, ctx); },
    async Unattach(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){ if (o.attachedTo){ delete o.attachedTo; E.event('unattach', { card: o }); } } },
    async BecomesBlocked(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)) o.wasBlocked = true; },
    async Detain(p, ctx){ for (const o of targetsOr(p, ctx, 'Targeted').filter(isPerm)) (o.eot ||= []).push({ p:0, tg:0, kw:['cantattack', 'cantblock'], untilTurnOf: ctx.p.i }); },
    async VillainousChoice(p, ctx){ const names = String(p.Choices || '').split(',').map(x => x.trim()); const sa = sv(ctx.C, names[names.length - 1]) || sv(ctx.C, names[0]); for (const q of defined(p.Defined || 'Opponent', ctx).filter(isPlayer)) if (sa) await run(sa, Object.assign({}, ctx, { tgts: [], trig: Object.assign({}, ctx.trig, { player: q }) })); },
    async Airbend(p, ctx){ E.event('elementalBend', { player: ctx.p }); for (const o of targetsOr(p, ctx, 'Targeted').filter(isPerm)) await moveTo(o, 'Hand', ctx); },
    async Waterbend(p, ctx){ E.event('elementalBend', { player: ctx.p }); for (const o of targetsOr(p, ctx, 'Targeted').filter(isPerm)) o.tapped = true; },
    async Firebend(p, ctx){ E.event('elementalBend', { player: ctx.p }); const s2 = ctx.srcPerm && E.findPerm(ctx.srcPerm.uid); if (s2) (s2.eot ||= []).push({ p: amount(p.Num ?? 1, ctx), tg: 0, kw: [] }); },
    async ExchangePower(p, ctx){ const [a, b] = (ctx.tgts || []).filter(isPerm); if (a && b){ const pa = E.stats(a).p, pb = E.stats(b).p; (a.eot ||= []).push({ p: pb - pa, tg: 0, kw: [] }); (b.eot ||= []).push({ p: pa - pb, tg: 0, kw: [] }); } },
    async SwitchPT(p, ctx){ for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){ const st = E.stats(o); (o.eot ||= []).push({ p: st.t - st.p, tg: st.p - st.t, kw: [] }); } },
    async RollDice(p, ctx){
      const sides = amount(p.Sides ?? 6, ctx), n = amount(p.Amount ?? 1, ctx);
      const outcomes = String(p.ResultSubAbilities || '').split(',').filter(Boolean).map(part => {
        const [range, name] = part.split(':').map(x => x.trim()); const [lo, hi] = range.includes('-') ? range.split('-').map(Number) : [Number(range), Number(range)];
        return { lo, hi: isNaN(hi) ? lo : hi, text: clean(sv(ctx.C, name)?.p?.SpellDescription || name) };
      });
      let rolls = await E.rollDice(ctx.p, sides, n, `${E.def(ctx.src.name).name}: roll ${n > 1 ? n + ' ' : 'a '}d${sides}`, outcomes, p.IgnoreLower ? amount(p.IgnoreLower, ctx) : 0, p.UseDifferenceBetweenRolls === 'True');
      if (p.IgnoreLower) rolls = rolls.sort((a, b) => b - a).slice(0, n - amount(p.IgnoreLower, ctx));
      const result = p.UseDifferenceBetweenRolls === 'True' && rolls.length > 1 ? Math.abs(rolls[0] - rolls[1]) : rolls.reduce((a, b) => a + b, 0);
      ctx.result = result; ctx.resultName = p.ResultSVar || 'Result';
      E.log(`🎲 ${ctx.p.name} rolls ${rolls.join(' + ')}${rolls.length > 1 ? ' = ' + result : ''} (d${sides})`, ctx.p.i);
      E.event('rolldie', { player: ctx.p, amount: result });
      if (p.ResultSubAbilities){
        for (const part of p.ResultSubAbilities.split(',')){
          const [range, name] = part.split(':').map(x => x.trim());
          const [lo, hi] = range.includes('-') ? range.split('-').map(Number) : [Number(range), Number(range)];
          if (result >= lo && result <= (isNaN(hi) ? lo : hi)){ const sub = sv(ctx.C, name); if (sub) await run(sub, Object.assign({}, ctx, { tgts: [] })); }
        }
      }
    },
    async AddTurn(p, ctx){ const who = (ctx.tgts?.length ? ctx.tgts : defined(p.Defined || 'You', ctx)).filter(isPlayer); for (const q of who) for (let i = 0; i < amount(p.NumTurns ?? 1, ctx); i++){ (E.G().extraTurns ||= []).push(q.i); E.log(`${q.name} will take an extra turn`, q.i); } },
    async AddPhase(p, ctx){ if (/Combat/.test(p.ExtraPhase || '')) E.G().extraCombat = true; },
    async SetState(p, ctx){
      for (const o of targetsOr(p, ctx, 'Self').filter(isPerm)){
        const base = o.name.split('§')[0], C = E.def(base).forge;
        if (!C || C.faces.length < 2 || /Unspecialize|Specialize/.test(p.Mode || '')) continue;
        if (staticOn('CantTransform', (S, c2) => !S.ValidCard || valid(S.ValidCard, o, c2))){ E.log(`${E.def(o.name).name} can't transform`, ctx.p.i); continue; }
        if (o.name.includes('§')) o.name = base; else o.name = base + '§1';
        E.log(`${(C.faces[0]?.name || E.def(base).name)} transforms into ${E.def(o.name).name}`, ctx.p.i);
        E.event('transformed', { card: o });
      }
    },
    async Learn(p, ctx){
      const q = ctx.p; if (!q.hand.length) return;
      const worst = q.hand.slice().sort((a, b) => E.discardValue(q, a) - E.discardValue(q, b))[0];
      if (E.ai(q) ? E.discardValue(q, worst) < 15 : await E.askYes(q, 'Learn: discard a card to draw a card?')){
        const c = E.ai(q) ? worst : await E.askCard(q, q.hand, 'Discard which card?') || worst;
        q.hand.splice(q.hand.indexOf(c), 1); q.gy.push(c); E.draw(q, 1);
      }
    },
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
        if (p.Shuffle !== 'False' && origin.includes('Library')){ E.shuffle(who.lib); E.event('searchedlibrary', { player: who }); }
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

  /* ---------- replacement effects ---------- */
  function replHolders(){
    const out = [], G = E.G();
    for (const q of G.players){ if (q.lost) continue; for (const m of q.bf){ const C = E.def(m.name).forge; if (!C || !C.R.length) continue; for (const R of C.R) out.push({ R, C, ctx: { C, src: m, srcPerm: m, p: q, remembered: [], chosen: { type: m.chosenType } } }); } }
    for (const eff of G.effects || []) for (const R of eff.repls || []) out.push({ R, C: eff.C, eff, ctx: { C: eff.C, src: eff.src, p: P(eff.ctrl), remembered: eff.remembered || [], chosen: eff.chosen || {} } });
    return out;
  }
  // active replacement effects of one event, for the engine to apply itself
  function replList(ev){ return replHolders().filter(h => h.R.Event === ev && (!h.R.ActiveZones || /Battlefield|Command/.test(h.R.ActiveZones) || h.eff) && condOK(h.R, h.ctx)); }
  const asPlayerExpr = v => String(v).replace(/^You$/, 'Player.You').replace(/^You\./, 'Player.You+').replace(/^Opponent$/, 'Player.Opponent').replace(/^Opponent\./, 'Player.Opponent+').replace(/^Player$/, 'Player');
  function vmatch(expr, o, ctx){ if (!expr) return true; if (isPlayer(o)) return valid(asPlayerExpr(expr).split(',').map(x => /^(You|Opponent)$/.test(x) ? asPlayerExpr(x) : x).join(','), o, ctx); return valid(expr, o, ctx); }
  function staticOn(mode, test){
    for (const q of E.G().players) for (const m of q.bf){ const C = E.def(m.name).forge; if (!C) continue; for (const S of C.S){ if (!String(S.Mode).split(',').includes(mode)) continue; const ctx = { C, src: m, srcPerm: m, p: q, remembered: [] }; if (!condOK(S, ctx)) continue; if (test(S, ctx)) return true; } }
    for (const eff of E.G().effects || []) for (const S of eff.statics || []){ if (!String(S.Mode).split(',').includes(mode)) continue; const ctx = { C: eff.C, src: eff.src, p: P(eff.ctrl), remembered: eff.remembered || [] }; if (test(S, ctx)) return true; }
    for (const co of E.commandObjects ? E.commandObjects() : []){ const C = E.def(co.name).forge; if (!C) continue; for (const S of C.S){ if (!String(S.Mode).split(',').includes(mode)) continue; const ctx = { C, src: co, srcPerm: null, p: P(co.ctrl), remembered: co.remembered || [] }; if (!condOK(S, ctx)) continue; if (test(S, ctx)) return true; } }
    return false;
  }
  // Apply replacement effects to an event. data is changed in place; returns data.
  // data.cancel = the event doesn't happen; data.amount / data.n / data.redirect may change.
  function replace(ev, data){
    if (!E.G() || E.G().over) return data;
    const noPrevent = ev === 'DamageDone' && staticOn('CantPreventDamage', () => true);
    // damage shields and fogs first
    if (ev === 'DamageDone' && !noPrevent){
      if (data.combat && E.G().fog === E.G().turn){ data.amount = 0; data.cancel = true; return data; }
      const t = data.target;
      if (t && t.shields) for (const sh of t.shields){
        if (sh.turn !== E.G().turn || sh.n <= 0 || (sh.combatOnly && !data.combat) || (sh.source && data.source?.uid !== sh.source)) continue;
        const k = Math.min(sh.n, data.amount); sh.n -= k; data.amount -= k;
        if (data.amount <= 0){ data.cancel = true; return data; }
      }
      if (t && data.source && protectedFrom(t, data.source)){ data.amount = 0; data.cancel = true; return data; }
      if (isPlayer(t) && t.prot?.length && t.protTurn >= E.G().turn - E.G().players.length && data.source && t.prot.some(x => x === 'everything' || colorsOf(data.source).map(c => ({ W:'white', U:'blue', B:'black', R:'red', G:'green' })[c]).includes(x))){ data.cancel = true; data.amount = 0; return data; }
    }
    for (const h of replHolders()){
      const { R, C, ctx } = h;
      if (R.Event !== ev) continue;
      if (R.ActiveZones && !/Battlefield|Command/.test(R.ActiveZones) && !h.eff) continue;
      if (ev === 'Moved' && /Battlefield/.test(R.Destination || '') && /Card\.Self|^Self$/.test(R.ValidCard || '')) continue;   // "as this enters" handled on entry
      if (!condOK(R, ctx)) continue;
      let ok = true;
      switch (ev){
        case 'DamageDone': ok = (!R.ValidSource || (data.source && vmatch(R.ValidSource, data.source, ctx))) && (!R.ValidTarget || vmatch(R.ValidTarget, data.target, ctx)) && (R.IsCombat == null || (R.IsCombat === 'True') === !!data.combat); break;
        case 'Untap': ok = vmatch(R.ValidCard || 'Card.Self', data.card, ctx); break;
        case 'Moved': ok = (!R.ValidCard || vmatch(R.ValidCard, data.card, ctx)) && (!R.ValidLKI || vmatch(R.ValidLKI, data.card, ctx)) && (!R.Destination || R.Destination.split(',').includes(data.to)) && (!R.Origin || R.Origin.split(',').includes(data.from)); break;
        case 'Counter': ok = (!R.ValidCard || vmatch(R.ValidCard, data.card, ctx)) && (!R.ValidSA || vmatch(String(R.ValidSA).replace(/^Spell\.?/, 'Card.').replace(/^Card\.$/, 'Card'), data.card, ctx)); break;
        case 'AddCounter': ok = (!R.ValidCard || vmatch(R.ValidCard, data.card, ctx)) && (!R.ValidCounterType || R.ValidCounterType.toUpperCase() === data.type); break;
        case 'CreateToken': ok = (!R.ValidPlayer || vmatch(R.ValidPlayer, data.owner, ctx)) && (!R.ValidToken || vmatch(R.ValidToken, { name: 'ftok:' + data.script, ctrl: data.owner.i, owner: data.owner.i, token: true, uid: 'tmp' }, ctx)); break;
        case 'GainLife': case 'LoseLife': case 'Draw': case 'GameLoss': ok = !R.ValidPlayer || vmatch(R.ValidPlayer, data.player, ctx); break;
        case 'ProduceMana': ok = (!R.ValidCard || vmatch(R.ValidCard, data.card, ctx)) && (!R.ValidActivator || vmatch(R.ValidActivator, data.player, ctx)); break;
        case 'Destroy': ok = !R.ValidCard || vmatch(R.ValidCard, data.card, ctx); break;
        default: ok = false;
      }
      if (!ok) continue;
      if ((R.PreventionEffect === 'True' || R.Prevent === 'True') && noPrevent) continue;
      const c2 = Object.assign({}, ctx, { repl: data, trig: { amount: data.amount, card: data.card || data.target, source: data.source, player: data.player } });
      if (R.Layer === 'CantHappen' || (R.Prevent === 'True' && !R.ReplaceWith)){ data.cancel = true; if (ev === 'DamageDone') data.amount = 0; continue; }
      const w = sv(C, R.ReplaceWith);
      if (!w){ if (R.PreventionEffect === 'True'){ data.cancel = true; data.amount = 0; } continue; }
      switch (w.api){
        case 'ReplaceEffect': { const v = amount(w.p.VarValue, c2); if (/Damage|Life|Amount|Num/.test(w.p.VarName || '')) data.amount = v; break; }
        case 'ReplaceCounter': data.amount = amount(w.p.Amount ?? 'X', c2); break;
        case 'ReplaceToken': if ((w.p.Type || 'Amount') === 'Amount') data.n = w.p.Amount ? amount(w.p.Amount, Object.assign(c2, { repl: { amount: data.n } })) : data.n * 2; else if (w.p.TokenScript) data.scripts = w.p.TokenScript.split(',').map(x => x.trim()); break;
        case 'ReplaceDamage': data.amount = Math.max(0, data.amount - amount(w.p.Amount ?? 'All', c2)); if (/^All$/.test(w.p.Amount || '')) data.amount = 0; if (data.amount <= 0) data.cancel = true; break;
        case 'ReplaceMana': data.mult = (data.mult || 1) * (parseInt(w.p.ReplaceAmount) || 2); break;
        case 'ReplaceSplitDamage': {   // en-Kor, Carom: the next 1 damage is dealt to another creature instead
          const to = defined(w.p.DamageTarget || R.DamageTarget || 'Remembered', c2).find(o => isPerm(o) || isPlayer(o));
          const k = Math.min(data.amount, amount(w.p.VarName ? w.p.VarValue : (w.p.Amount ?? 1), c2) || 1);
          data.amount -= k; if (data.amount <= 0){ data.amount = 0; data.cancel = true; }
          if (h.eff) h.eff.repls = h.eff.repls.filter(x => x !== R);
          if (to && to !== data.target){ const src = data.source; Promise.resolve().then(() => { if (isPlayer(to)) E.damagePlayer(to, k, src || {}); else if (E.findPerm(to.uid)) E.hurt(to, k, src || {}); E.checkState(); }); E.log(`${k} damage is redirected to ${isPlayer(to) ? to.name : E.def(to.name).name}`, ctx.p.i); }
          break;
        }
        case 'Regeneration': case 'Regenerate': data.cancel = true; if (data.card) data.card.tapped = true; break;
        case 'ChangeZone': if (ev === 'Moved' || ev === 'Destroy'){ data.redirect = w.p.Destination; if (/Library/.test(w.p.Destination || '')) data.libPos = w.p.LibraryPosition; } else { data.cancel = true; E.queueSA(w, c2); } break;
        default:
          if (ev === 'DamageDone' || ev === 'Draw' || ev === 'GainLife' || ev === 'Destroy' || ev === 'GameLoss') { data.cancel = true; if (ev === 'DamageDone' && R.PreventionEffect !== 'True' && !/RemoveCounter|PutCounter/.test(w.api)) data.cancel = true; }
          if (ev === 'DamageDone') data.amount = 0;
          E.queueSA(w, c2);
      }
      if (h.eff && /Exile|Once|Next/.test(R.Description || '') && R.PreventionEffect === 'True') h.eff.repls = h.eff.repls.filter(x => x !== R);
    }
    return data;
  }
  // extra mana when a source is tapped (Mana Reflection, Wild Growth…)
  function manaBonus(m, p){
    let extra = 0, mult = 1;
    for (const q of E.G().players) for (const o of q.bf){
      const C = E.def(o.name).forge; if (!C) continue;
      for (const T of C.T){
        if (T.Mode !== 'TapsForMana') continue;
        const ctx = { C, src: o, srcPerm: o, p: q, remembered: [] };
        if (T.ValidCard && !valid(T.ValidCard, m, ctx)) continue;
        if (T.Activator && !vmatch(T.Activator, p, ctx)) continue;
        const w = sv(C, T.Execute); if (w && /Mana/.test(w.api)) extra += parseInt(w.p.Amount) || 1;
      }
    }
    const d = replace('ProduceMana', { card: m, player: p, mult: 1 });
    mult = d.mult || 1;
    return { extra, mult };
  }
  // "state" triggers: "When you control no Islands, sacrifice this"
  function alwaysTriggers(){
    const out = [];
    for (const q of E.G().players){ if (q.lost) continue; for (const m of q.bf){ const C = E.def(m.name).forge; if (!C) continue; for (const T of C.T){ if (T.Mode !== 'Always') continue; const ctx = { C, src: m, srcPerm: m, p: q, remembered: [] }; if ((T.IsPresent || T.CheckSVar) && condOK(T, ctx) && m.alwaysTurn !== E.G().turn + ':' + (T.Execute || '')){ m.alwaysTurn = E.G().turn + ':' + (T.Execute || ''); out.push({ T, C, ctx }); } } } }
    return out;
  }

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
      case 'AttackerBlockedByCreature': return ev.type === 'blockedBy' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx)) && (!T.ValidBlocker || valid(T.ValidBlocker, ev.blocker, ctx));
      case 'AbilityCast': return ev.type === 'ability' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx)) && (!T.ValidActivatingPlayer || vmatch(T.ValidActivatingPlayer, ev.player, ctx));
      case 'Untaps': return ev.type === 'untap' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Scry': case 'Surveil': return ev.type === T.Mode.toLowerCase() && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'CommitCrime': return ev.type === 'crime' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'DiscardedAll': return ev.type === 'discard' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx)) && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Exploited': return ev.type === 'exploit' && (!T.ValidSource || valid(T.ValidSource, ev.source, ctx)) && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Destroyed': return ev.type === 'zone' && ev.destroyed && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'TurnBegin': return ev.type === 'phase' && ev.phase === 'untap' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'SpellCopy': return ev.type === 'copy' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'BecomeMonarch': return ev.type === 'monarch' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'LosesGame': return ev.type === 'lost' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'MilledAll': return ev.type === 'mill' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'TokenCreatedOnce': return ev.type === 'zone' && ev.to === 'Battlefield' && ev.card.token && (!T.ValidToken || valid(T.ValidToken, ev.card, ctx));
      case 'CounterRemoved': return ev.type === 'counterRemoved' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'CounterPlayerAddedAll': return ev.type === 'poison' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'Connives': case 'Explores': case 'SearchedLibrary': case 'Shuffled': return ev.type === T.Mode.toLowerCase() && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx)) && (!T.ValidCard || (ev.card && valid(T.ValidCard, ev.card, ctx)));
      case 'Countered': return ev.type === 'countered' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Attached': return ev.type === 'attach' && (!T.ValidSource || valid(T.ValidSource, ev.source, ctx)) && (!T.ValidTarget || valid(T.ValidTarget, ev.card, ctx));
      case 'Unattached': return ev.type === 'unattach' && (!T.ValidAttachment || valid(T.ValidAttachment, ev.card, ctx));
      case 'Exiled': return ev.type === 'zone' && ev.to === 'Exile' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'ChangesController': return ev.type === 'control' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Proliferate': return ev.type === 'proliferate' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'CounterAddedAll': return ev.type === 'counter' && (!T.ValidObject || valid(T.ValidObject, ev.card, ctx));
      case 'Vote': return ev.type === 'vote';
      case 'Crewed': case 'BecomesCrewed': return ev.type === 'crew' && (!T.ValidVehicle || valid(T.ValidVehicle, ev.card, ctx)) && (!T.ValidCrew || true);
      case 'Exerted': return ev.type === 'exert' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'TurnFaceUp': return ev.type === 'faceup' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Mutates': return ev.type === 'mutate' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'DayTimeChanges': return ev.type === 'daynight';
      case 'PayCumulativeUpkeep': return ev.type === 'cumPaid' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'ExcessDamage': return ev.type === 'excess' && (!T.ValidTarget || valid(T.ValidTarget, ev.card, ctx));
      case 'ChaosEnsues': return ev.type === 'chaos';
      case 'PlaneswalkedTo': return ev.type === 'planeswalkTo' && (!T.ValidCard || ev.card === ctx.src || valid(T.ValidCard, ev.card, ctx));
      case 'PlaneswalkedFrom': return ev.type === 'planeswalkFrom' && (!T.ValidCard || ev.card === ctx.src || valid(T.ValidCard, ev.card, ctx));
      case 'PlanarDice': return ev.type === 'planarDie' && (!T.Result || T.Result === ev.result);
      case 'SetInMotion': return ev.type === 'setInMotion' && (!T.ValidCard || ev.card === ctx.src || valid(T.ValidCard, ev.card, ctx));
      case 'Abandoned': return ev.type === 'abandoned' && (!T.ValidCard || ev.card === ctx.src || valid(T.ValidCard, ev.card, ctx));
      case 'AttackerUnblockedOnce': return ev.type === 'unblocked' && (!T.ValidAttackingPlayer || vmatch(T.ValidAttackingPlayer, ev.player, ctx));
      case 'BlockersDeclared': return ev.type === 'blockersDeclared';
      case 'Fight': case 'FightOnce': return ev.type === 'fight' && (!T.ValidFighter || valid(T.ValidFighter, ev.card, ctx));
      case 'FlippedCoinOnce': return ev.type === 'flipcoin' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'GiveGift': return ev.type === 'gift' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'ManaAdded': return false;
      case 'ManifestDread': return ev.type === 'manifestDread' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'Mentored': return ev.type === 'mentored' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'PayEcho': return ev.type === 'echoPaid' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'PayLife': return ev.type === 'payLife' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'PhaseOutAll': return ev.type === 'phaseout';
      case 'SacrificedOnce': return ev.type === 'zone' && ev.sacrificed && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'SpellAbilityCopy': return ev.type === 'copy' && (!T.ValidActivatingPlayer || vmatch(T.ValidActivatingPlayer, ev.player, ctx));
      case 'UntapAll': return ev.type === 'untap' && (!T.ValidCards || valid(T.ValidCards, ev.card, ctx));
      case 'CounterTypeAddedAll': return ev.type === 'counter' && (!T.CounterType || T.CounterType.toUpperCase() === ev.ctype);
      case 'ExcessDamageAll': return ev.type === 'excess';
      case 'Discover': return ev.type === 'discover' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'ClaimPrize': return ev.type === 'prize';
      case 'Investigated': return ev.type === 'investigate' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'Foretell': return ev.type === 'foretell' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'Devoured': return ev.type === 'devour';
      case 'Stationed': return ev.type === 'station' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'CaseSolved': return ev.type === 'caseSolved';
      case 'AbilityTriggered': return ev.type === 'abilityTriggered' && (!T.ValidMode || T.ValidMode.split(',').includes(ev.mode)) && (!T.ValidSource || (ev.host && valid(T.ValidSource, ev.host, ctx)));
      case 'FacesDilemma': return ev.type === 'dilemma' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'DamagePreventedOnce': case 'DamagePrevented': return ev.type === 'prevented' && (!T.ValidTarget || vmatch(T.ValidTarget, ev.target, ctx));
      case 'Adapt': return ev.type === 'adapt' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Evolved': return ev.type === 'evolve' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'BecomeRenowned': return ev.type === 'renown' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'CollectEvidence': return ev.type === 'evidence' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'BecomesPlotted': return ev.type === 'plot' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Championed': return ev.type === 'champion' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Enlisted': return ev.type === 'enlist' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Saddled': case 'BecomesSaddled': return ev.type === 'saddle' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Trains': return ev.type === 'train' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Forage': return ev.type === 'forage' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'Clashed': return ev.type === 'clash' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx)) && (T.Won == null || String(ev.won) === String(T.Won).toLowerCase());
      case 'FlippedCoin': return ev.type === 'flipcoin' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx)) && (T.ValidResult == null || (T.ValidResult === 'Win') === !!ev.won);
      case 'ManaExpend': return ev.type === 'expend' && ev.amount === +T.Amount && (!T.Player || vmatch(T.Player, ev.player, ctx));
      case 'UnlockDoor': return ev.type === 'unlock' && !T.ThisDoor && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx)) && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'FullyUnlock': return ev.type === 'fullyUnlock' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx)) && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Specializes': return ev.type === 'specialize' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'DungeonCompleted': return ev.type === 'dungeonDone' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'RoomEntered': return ev.type === 'room' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'RingTemptsYou': return ev.type === 'ring' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'PhaseOut': return ev.type === 'phaseout' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'PhaseIn': return ev.type === 'phasein' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'BecomeMonstrous': return ev.type === 'monstrous' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'MilledOnce': case 'Milled': return ev.type === 'mill' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'AbilityResolves': return ev.type === 'ability' && (!T.ValidSource || valid(T.ValidSource, ev.card, ctx));
      case 'CounterRemovedOnce': return ev.type === 'counterRemoved' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'TapAll': return ev.type === 'tapAll' && (ev.cards || []).some(o => !T.ValidCards || valid(T.ValidCards, o, ctx));
      case 'ElementalBend': return ev.type === 'elementalBend' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'Always': return false;
      case 'TapsForMana': return ev.type === 'tapsForMana' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx)) && (!T.Activator || vmatch(T.Activator, ev.player, ctx));
      case 'LandPlayed': return ev.type === 'zone' && ev.to === 'Battlefield' && ev.played && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'Discarded': return ev.type === 'discard' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'DamageDealtOnce': return ev.type === 'damage' && (!T.ValidSource || valid(T.ValidSource, ev.source, ctx));
      case 'BecomesTarget': case 'BecomesTargetOnce': {
        if (ev.type !== 'targeted') return false;
        if (T.ValidTarget && !vmatch(T.ValidTarget, ev.card, ctx)) return false;
        if (T.ValidSource){ const vs = String(T.ValidSource); if (/YouCtrl/.test(vs) && ev.player !== ctx.p) return false; if (/OppCtrl/.test(vs) && ev.player === ctx.p) return false; if (/^Spell/.test(vs) && !ev.spell) return false; }
        return true;
      }
      case 'Cycled': return ev.type === 'cycled' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'RolledDie': case 'RolledDieOnce': {
        if (ev.type !== 'rolldie' || (T.ValidPlayer && !vmatch(T.ValidPlayer, ev.player, ctx))) return false;
        if (T.RolledToVisitAttractions === 'True' && !ev.visit) return false;
        if (T.ValidResult){ const mm = String(T.ValidResult).match(/^(LE|GE|EQ|LT|GT)?(\d+)$/); if (mm && !cmp(ev.amount, mm[1] || 'EQ', +mm[2])) return false; }
        return true;
      }
      case 'VisitAttraction': return ev.type === 'visit' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx)) && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
      case 'StickerPlaced': return ev.type === 'sticker' && (!T.ValidPlayer || vmatch(T.ValidPlayer, ev.player, ctx));
      case 'Transformed': return ev.type === 'transformed' && (!T.ValidCard || valid(T.ValidCard, ev.card, ctx));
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
        const Ts = C.T.slice();
        if (m.classLevel > 1) for (const k of C.K){ const mm = k.match(/^Class:(\d+):[^:]*:(.*)$/); if (!mm || +mm[1] > m.classLevel) continue; const at = mm[2].match(/AddTrigger\$ ?(.+)/); if (at) for (const nmT of at[1].split('&').map(x => x.trim())) if (C.svars[nmT]) Ts.push(parseParams(C.svars[nmT]).p); }
        for (const x of m.extraTrigs || []){ const ctx2 = { C: x.C, src: m, srcPerm: m, p: q, remembered: [], chosen: {} }; if (trigMatches(x.T, ev, { zone: 'Battlefield' }, ctx2)) out.push({ T: x.T, C: x.C, ctx: ctx2 }); }
        for (const T of Ts){ if (T.Static === 'True' || (T.ClassLevel && +T.ClassLevel > (m.classLevel || 1))) continue; const ctx = { C, src:m, srcPerm:m, p:q, remembered:[], chosen:{ type: m.chosenType, name: m.namedCard } }; if (trigMatches(T, ev, { zone:'Battlefield' }, ctx)) out.push({ T, C, ctx }); }
        // keywords that act like triggers
        if (ev.type === 'attack' && ev.card === m){
          const an = E.kwNum(m, 'Annihilator'); if (an) out.push({ special: 'annihilator', n: an, m, p: q, def: ev.defender });
        }
      }
      // cards that trigger from the graveyard
      for (const c of q.gy){ const C = E.def(c.name).forge; if (!C || !C.T.some(T => /Graveyard/.test(T.TriggerZones || ''))) continue; for (const T of C.T){ if (!/Graveyard/.test(T.TriggerZones || '')) continue; const ctx = { C, src:c, p:q, remembered:[] }; if (trigMatches(T, ev, { zone:'Graveyard' }, ctx)) out.push({ T, C, ctx }); } }
    }
    // command-zone objects: the current plane, ongoing schemes
    for (const co of E.commandObjects ? E.commandObjects() : []){
      const C = E.def(co.name).forge; if (!C) continue; const q = P(co.ctrl); if (!q) continue;
      for (const T of C.T){ if (T.Static === 'True') continue; const ctx = { C, src: co, srcPerm: null, p: q, remembered: co.remembered || [], chosen: co.chosen || {} }; if (trigMatches(T, ev, { zone: 'Command' }, ctx)) out.push({ T, C, ctx }); }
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
    const res = triggerMods(out, ev);
    if (ev.type !== 'abilityTriggered' && res.some(o => o.T && o.T.Mode !== 'AbilityTriggered')){
      const watch = E.G().players.some(q => q.bf.some(m => (E.def(m.name).forge?.T || []).some(T => T.Mode === 'AbilityTriggered')));
      if (watch) for (const o of res.slice()) if (o.T && o.T.Mode !== 'AbilityTriggered') res.push(...collect({ type: 'abilityTriggered', mode: o.T.Mode, host: o.ctx?.srcPerm || o.ctx?.src, player: o.ctx?.p }));
    }
    return res;
  }
  // Torpor Orb-style "doesn't cause abilities to trigger" and Panharmonicon-style "triggers an additional time"
  function triggerMods(out, ev){
    const dis = staticsOf('DisableTriggers').filter(([S]) => !S.ValidTrigger), ph = staticsOf('Panharmonicon');
    if (!dis.length && !ph.length) return out;
    const res = [], cause = ev.card || ev.source || null, target = ev.target || ev.victim || ev.to_card || null;
    const zoneOK = S => (!S.Destination || (ev.to && S.Destination.split(',').includes(ev.to))) && (!S.Origin || (ev.from && S.Origin.split(',').includes(ev.from)));
    for (const o of out){
      if (!o.T || !o.ctx){ res.push(o); continue; }
      const host = o.ctx.srcPerm || o.ctx.src;
      const hits = (S, c2) => (!S.ValidMode || S.ValidMode.split(',').includes(o.T.Mode))
        && (!S.ValidCause || (cause && !isPlayer(cause) && valid(S.ValidCause, cause, c2)) || (ev.attackers || []).some(a => valid(S.ValidCause, a, c2)))
        && zoneOK(S)
        && (!S.ValidCard || (!!host && valid(S.ValidCard.replace('+inZoneBattlefield', ''), host, c2)))
        && (!S.ValidTarget || (!!target && !isPlayer(target) && valid(S.ValidTarget, target, c2)));
      if (dis.some(([S, c2]) => hits(S, c2))) continue;
      const n = 1 + ph.filter(([S, c2]) => hits(S, c2)).length;
      res.push(o);
      for (let i = 1; i < n; i++) res.push(Object.assign({}, o, { ctx: Object.assign({}, o.ctx, { remembered: [...(o.ctx.remembered || [])], chosen: Object.assign({}, o.ctx.chosen || {}) }) }));
    }
    return res;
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
    for (const co of E.commandObjects ? E.commandObjects() : []){ const C = E.def(co.name).forge; if (!C) continue; const ctx = { C, src: co, srcPerm: null, p: P(co.ctrl), remembered: co.remembered || [], chosen: co.chosen || {} }; for (const S of C.S) consider(S, ctx); }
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
      for (const ab of (S.AddAbility || '').split(' & ').map(x => x.trim()).filter(Boolean)){ const a = parseSA(ctx.C.svars[ab] || ''); if (a) (st.granted ||= []).push({ sa: a, C: ctx.C }); }
    }
    // restriction / permission statics that name this permanent
    const flag = (mode, kw) => { if (staticOn(mode, (S, ctx) => S.Affected ? valid(S.Affected, m, ctx) : S.ValidCard ? valid(S.ValidCard, m, ctx) : false)) st.kw.add(kw); };
    flag('CanAttackDefender', 'canattackdefender'); flag('AssignNoCombatDamage', 'nocombatdamage'); flag('CombatDamageToughness', 'dmgbytoughness');
    flag('CantRegenerate', 'cantregenerate'); flag('IgnoreLegendRule', 'nolegendrule'); flag('CantBeSacrificed', 'cantsacrifice'); flag('CantSacrifice', 'cantsacrifice'); flag('CantBeDestroyed', 'indestructible'); flag('MustBlock', 'mustblock');
    // Class levels add statics
    const Cc = E.def(m.name).forge;
    if (Cc && m.classLevel > 1) for (const k of Cc.K){ const mm = k.match(/^Class:(\d+):[^:]*:(.*)$/); if (!mm || +mm[1] > m.classLevel) continue; for (const part of mm[2].split(' & ')){ const am = part.match(/AddStaticAbility\$ ?(.+)/); if (am) for (const nmS of am[1].split('&').map(x => x.trim())){ const S = Cc.svars[nmS] && parseParams(Cc.svars[nmS]).p; if (S && S.Mode === 'Continuous' && (!S.Affected || valid(S.Affected, m, { C: Cc, src: m, srcPerm: m, p: P(m.ctrl), remembered: [] }))){ if (S.AddPower) st.p += amount(S.AddPower, { C: Cc, src: m, srcPerm: m, p: P(m.ctrl) }); if (S.AddToughness) st.t += amount(S.AddToughness, { C: Cc, src: m, srcPerm: m, p: P(m.ctrl) }); } } } }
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

  return { run, collect, fire, defined, valid, amount, applyStatics, costReduction, blockAllowed, harmful, chooseTargets, API, makeTokens, replace, manaBonus, alwaysTriggers, staticOn, staticsOf, selfStatics, phaseIs, cantTarget, replList, vmatch, pretarget, fizzles, protectedFrom, protections, condOK };
}

const Forge = { load, get, parse, parseSA, parseParams, analyze, runtime, token, keyOf, fnv, sv, abilityFeatures, CARD_TYPES, SUPERTYPES };
if (typeof module !== 'undefined' && module.exports) module.exports = Forge; else root.Forge = Forge;
})(typeof window !== 'undefined' ? window : globalThis);
