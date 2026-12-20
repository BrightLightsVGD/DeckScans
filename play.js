/* =====================================================================
   DeckScans — Playtest: your Commander deck vs 1–3 bots.
   A simplified rules engine: it plays lands, mana, spells, combat and the
   commander rules, and runs the card text that rules.js understands.
   Anything it can't run is shown to you to resolve by hand.
   ===================================================================== */
(() => {
'use strict';
const DS = window.DS, R = window.Rules;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const shuffle = a => { if (window.RNG) return RNG.shuffle(a); for (let i = a.length - 1; i > 0; i--){ const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
const COLORS = ['W','U','B','R','G'];

/* ---------------------------------------------------------------------
   Card definitions
   A card's rules come from its Forge script when there is one (most cards),
   otherwise from rules.js reading the card text.
   --------------------------------------------------------------------- */
const DEF = {};
const F = window.Forge;
let FR = null;   // Forge runtime, made once the engine exists
const KWMAP = { 'first strike':'first strike', 'double strike':'double strike' };
// show the name printed on your version (e.g. Spock) — the rules still use the real name
const NM = new Map();
function showN(n){ if (!NM.has(n)) NM.set(n, DS.shown?.(n) || n); return NM.get(n); }
function nmText(t){ for (const [a, b] of NM) if (a !== b && t.includes(a)) t = t.split(a).join(b); return t; }
function def(name){
  if (DEF[name]) return DEF[name];
  if (String(name).startsWith('ftok:')) return forgeTokenDef(name);
  if (String(name).includes('§t:') || String(name).includes('§x:')) return textDef(name);
  if (String(name).includes('§d')) return roomDef(name);
  if (String(name).includes('§')) return backFaceDef(name);
  showN(name);
  const c0 = DS.info(name), v = DS.artFor?.(name);
  const c = v ? Object.assign({}, c0, { img: v.img || c0.img, sm: v.sm || c0.sm, art: v.art || c0.art }) : c0;
  const C = F && F.get(name);
  const type = C ? [...C.sup, ...C.types].join(' ') + (C.sub.length ? ' — ' + C.sub.join(' ') : '') : (c.ftype || c.type || '');
  const rules = C ? forgeRules(C, name) : R.compile({ name, type, text: c.ftext ?? c.text ?? '', kw: c.kwl || [] });
  const has = t => C ? C.types.includes(t) : new RegExp('\\b' + t + '\\b').test(type);
  const d = DEF[name] = {
    name, type, cost: c.fcost ?? c.cost ?? (C ? forgeCostToStr(C.cost) : ''), mv: c.cmc ?? 0, ci: c.ci || [], img: c.img, sm: c.sm, art: c.art,
    p: C?.pt ? ptNum(C.pt[0]) : num(c.pw), t: C?.pt ? ptNum(C.pt[1]) : num(c.tg), loy: C?.loyalty ? num(C.loyalty) : num(c.loy), text: c.ftext ?? c.text ?? '',
    land: has('Land'), creature: has('Creature'), artifact: has('Artifact'), enchantment: has('Enchantment'), pw: has('Planeswalker'),
    instant: has('Instant'), sorcery: has('Sorcery'), battle: has('Battle'),
    legendary: C ? C.sup.includes('Legendary') : /\bLegendary\b/.test(type), basic: C ? C.sup.includes('Basic') : /\bBasic\b/.test(type),
    equipment: C ? C.sub.includes('Equipment') : /\bEquipment\b/.test(type), aura: C ? C.sub.includes('Aura') : /\bAura\b/.test(type),
    types: C ? C.types : ['Artifact','Creature','Enchantment','Instant','Land','Planeswalker','Sorcery','Battle'].filter(t => new RegExp('\\b' + t + '\\b').test(type)),
    sub: C ? C.sub : (type.split('—')[1] || '').trim().split(/\s+/).filter(Boolean), sup: C ? C.sup : ['Legendary','Basic','Snow'].filter(t => type.includes(t)),
    forge: C || null, rules
  };
  d.permanent = !d.instant && !d.sorcery;
  d.flash = d.instant || rules.kw.includes('flash') || !!rules.flashCost || !!rules.flashSac;
  d.changeling = rules.kw.includes('changeling');
  d.colors = C?.colors ? C.colors.map(x => ({ white:'W', blue:'U', black:'B', red:'R', green:'G' })[x]).filter(Boolean) : null;
  if (C){ const ch = C.K.map(k => k.match(/^Chapter:(\d+):(.+)$/)).find(Boolean); if (ch) d.saga = ch[2].split(',').map(s => s.trim()); }
  return d;
}
// the other face of a double-faced card, after it transforms
function backFaceDef(key){
  const [base, idx] = key.split('§'), front = def(base), C0 = front.forge;
  const C = C0?.faces?.[+idx];
  if (!C) return (DEF[key] = front);
  C.svars = Object.assign({}, C0.svars, C.svars);
  const d = Object.assign({}, front, {
    name: C.name || front.name, type: [...C.sup, ...C.types].join(' ') + (C.sub.length ? ' — ' + C.sub.join(' ') : ''), cost: C.cost && C.cost !== 'no cost' ? forgeCostToStr(C.cost) : front.cost,
    mv: C.cost && C.cost !== 'no cost' ? (() => { const k = parseCost(forgeCostToStr(C.cost)); return k.g + k.col.length + k.hy.length; })() : front.mv,
    instant: C.types.includes('Instant'), sorcery: C.types.includes('Sorcery'), permanent: !C.types.some(t => t === 'Instant' || t === 'Sorcery'),
    p: C.pt ? ptNum(C.pt[0]) : null, t: C.pt ? ptNum(C.pt[1]) : null, loy: C.loyalty ? num(C.loyalty) : front.loy,
    land: C.types.includes('Land'), creature: C.types.includes('Creature'), artifact: C.types.includes('Artifact'), enchantment: C.types.includes('Enchantment'),
    pw: C.types.includes('Planeswalker'), legendary: C.sup.includes('Legendary'), types: C.types, sub: C.sub, sup: C.sup, forge: C, img: '', sm: '', art: front.art, _sum: null
  });
  d.rules = forgeRules(C, d.name);
  d.colors = C.colors ? C.colors.map(x => ({ white:'W', blue:'U', black:'B', red:'R', green:'G' })[x]).filter(Boolean) : front.colors;
  return (DEF[key] = d);
}
// a Room on the battlefield: only its unlocked doors' abilities count ("Name§d0", "§d1", "§d01")
function roomDef(key){
  const [base, doors] = key.split('§d'), front = def(base), C0 = front.forge;
  if (!C0 || C0.faces.length < 2) return (DEF[key] = front);
  const open = doors.split('').map(Number).filter(i => C0.faces[i]);
  const fs = open.map(i => C0.faces[i]);
  const M = Object.assign({}, C0.faces[0], { name: fs.map(f => f.name).join(' + '), K: fs.flatMap(f => f.K), A: fs.flatMap(f => f.A), T: fs.flatMap(f => f.T), S: fs.flatMap(f => f.S), R: fs.flatMap(f => f.R), svars: Object.assign({}, ...C0.faces.map(f => f.svars)), faces: C0.faces });
  const one = open.length === 1 ? C0.faces[open[0]] : null;
  const oc = one ? parseCost(forgeCostToStr(one.cost)) : null;
  const d = Object.assign({}, front, { name: M.name, forge: M, cost: one ? forgeCostToStr(one.cost) : front.cost, mv: oc ? oc.g + oc.col.length + oc.hy.length : front.mv, _sum: null, img: front.img, permanent: true });
  d.rules = forgeRules(M, d.name);
  return (DEF[key] = d);
}
// the other half of split, adventure, modal double-faced and omen cards
const altKind = name => def(String(name).split('§')[0]).forge?.alt || null;
const HALVES = ['Split', 'Adventure', 'Modal', 'Omen'];
const otherHalf = c => { const k = altKind(c.name); if (!HALVES.includes(k) || isRoom(c.name)) return null; const f = def(c.name.split('§')[0]).forge.faces[1]; return f ? { kind: k, face: f, key: c.name.split('§')[0] + '§1' } : null; };
const isRoom = name => { const d = def(String(name).split('§')[0]); return !!(d.forge && d.forge.faces.length > 1 && (d.forge.faces[0].sub || []).includes('Room')); };
const ptNum = v => /^-?\d+$/.test(String(v)) ? +v : 0;
const num = v => v == null || v === '' ? null : (isNaN(+v) ? 0 : +v);
function forgeCostToStr(s){ return String(s || '').split(/\s+/).filter(Boolean).map(x => `{${x}}`).join(''); }
// Turn a Forge card into the engine's "rules" shape: keywords, mana, abilities, and what isn't supported
function forgeRules(C, name){
  const r = { kw: [], mana: [], triggers: [], spell: [], anthem: [], acts: [], loyalty: null, partial: [], unknown: [], forge: true };
  for (const k of C.K){
    const [kw, a1, a2] = k.split(':');
    const low = kw.trim().toLowerCase();
    if (R.PLAYED_KW.has(low) || ['infect','prowess','undying','persist','changeling','wither','toxic','annihilator','fear','intimidate','unblockable'].includes(low)) r.kw.push(low);
    if (low === 'equip') r.equip = parseInt(a1) || 0;
    if (low === 'enchant') r.enchant = a1;
    if (low === 'etbcounter' && a1) (r.etbCounters ||= []).push({ type: a1.toUpperCase(), n: a2 || '1', cond: k.split(':')[3] });
    if (low === 'toxic') r.toxic = +a1 || 1;
    if (low.startsWith('protection')) r.kw.push(k.includes(':') ? 'protection:' + a1 : low);
    if (low === 'living weapon') r.livingWeapon = true;
    if (low === 'fabricate') r.fabricate = +a1 || 1;
    if (low === 'soulshift') r.soulshift = +a1 || 1;
    if (low === 'level up') r.levelUp = a1 || '1';
    if (low === 'exploit') r.exploit = true;
    if (low === 'mayeffectfromopeninghand') r.leyline = a1;
    if (low === 'class') (r.classLevels ||= []).push({ level: +a1, cost: a2 });
    if (low === 'crew') r.crew = +a1 || 1;
    if (low === 'morph' || low === 'megamorph' || low === 'disguise') r.morph = { cost: a1 || '0', mega: low === 'megamorph', ward: low === 'disguise' };
    if (low === 'mutate') r.mutate = a1 || '0';
    if (low === 'daybound') r.daybound = true;
    if (low === 'nightbound') r.nightbound = true;
    if (low === 'phasing') r.phasing = true;
    if (low === 'specialize') r.specialize = a1 || '0';
    if (low === 'ward') r.ward = k.slice(k.indexOf(':') + 1) || '0';
    if (low === 'kicker') r.kicker = [a1, a2].filter(Boolean);
    if (low === 'multikicker') r.multikicker = a1;
    if (low === 'flashback') r.flashback = k.slice(k.indexOf(':') + 1);
    if (low === 'escape') r.escape = k.slice(k.indexOf(':') + 1);
    if (low === 'jump-start') r.jumpstart = true;
    if (low === 'retrace') r.retrace = true;
    if (low === 'buyback') r.buyback = k.slice(k.indexOf(':') + 1);
    if (low === 'landwalk') r.landwalk = a1;
    if (low === 'convoke') r.convoke = true;
    if (low === 'improvise') r.improvise = true;
    if (low === 'delve') r.delve = true;
    if (low === 'affinity') r.affinity = a1;
    if (low === 'cascade') r.cascade = (r.cascade || 0) + 1;
    if (low === 'storm') r.storm = true;
    if (low === 'exalted') r.exalted = (r.exalted || 0) + 1;
    if (low === 'bushido') r.bushido = +a1 || 1;
    if (low === 'flanking') r.flanking = true;
    if (low === 'banding') r.banding = true;
    if (low === 'foretell') r.foretell = k.slice(k.indexOf(':') + 1) || '';
    if (low === 'transfigure') r.transfigure = k.slice(k.indexOf(':') + 1);
    if (low === 'madness') r.madness = k.slice(k.indexOf(':') + 1);
    if (low === 'offspring') r.offspring = k.slice(k.indexOf(':') + 1);
    if (low === 'spectacle') r.spectacle = k.slice(k.indexOf(':') + 1);
    if (low === 'teamwork') r.teamwork = +a1 || 1;
    if (/^you may choose not to untap/.test(low)) r.mayStayTapped = true;
    if (low === 'all creatures able to block cardname do so.') r.lure = true;
    if (low === 'cardname must be blocked if able.') r.mustBeBlocked = true;
    if (/^cardname can't attack( or block)? alone\.$/.test(low)) r.notAlone = { attack: true, block: /or block/.test(low) };
    if (low === "cardname can't block alone.") r.notAlone = { attack: false, block: true };
    if (low === 'prevent all damage that would be dealt to cardname.') r.preventDamage = 'all';
    if (low === 'prevent all combat damage that would be dealt to cardname.') r.preventDamage = 'combat';
    if (low === "cardname can't attack or block.") r.cantAttackOrBlock = true;
    if (low === 'cardname can only attack alone.') r.onlyAlone = true;
    if (/^cardname can't attack unless/.test(low)) r.attackUnless = low;
    if (/^cardname can't block unless/.test(low)) r.blockUnless = low;
    if (low === 'bands with other') r.bandsWith = a1;
    if (low === 'shadow') r.shadow = true;
    if (low === 'horsemanship') r.horsemanship = true;
    if (low === 'skulk') r.skulk = true;
    if (low === 'cumulative upkeep') r.cumUpkeep = k.slice(k.indexOf(':') + 1);
    if (low === 'echo') r.echo = k.slice(k.indexOf(':') + 1);
    if (low === 'vanishing') r.vanishing = +a1 || 0;
    if (low === 'fading') r.fading = +a1 || 0;
    if (low === 'suspend') r.suspend = { n: +a1 || 1, cost: a2 || '0' };
    if (low === 'rebound') r.rebound = true;
    if (low === 'riot') r.riot = true;
    if (low === 'afterlife') r.afterlife = +a1 || 1;
    if (low === 'evolve') r.evolve = true;
    if (low === 'modular') r.modular = a1 === 'Sunburst' ? 'sunburst' : (+a1 || 1);
    if (low === 'graft') r.graft = +a1 || 1;
    if (low === 'renown') r.renown = +a1 || 1;
    if (low === 'bloodthirst') r.bloodthirst = +a1 || 1;
    if (low === 'devour') r.devour = +a1 || 1;
    if (low === 'sunburst') r.sunburst = true;
    if (low === 'amplify') r.amplify = +a1 || 1;
    if (low === 'undaunted') r.undaunted = true;
    if (low === 'extort') r.extort = (r.extort || 0) + 1;
    if (low === 'partner with') r.partnerWith = a1;
    if (low === 'station') r.station = true;
    if (low === 'start your engines') r.engines = true;
    if (low === 'ascend') r.ascend = true;
    if (low === 'battle cry') r.battleCry = true;
    if (low === 'melee') r.melee = true;
    if (low === 'training') r.training = true;
    if (low === 'mentor') r.mentor = true;
    if (low === 'afflict') r.afflict = +a1 || 1;
    if (low === 'dethrone') r.dethrone = true;
    if (low === 'provoke') r.provoke = true;
    if (low === 'rampage') r.rampage = +a1 || 1;
    if (low === 'myriad') r.myriad = true;
    if (low === 'enlist') r.enlist = true;
    if (low === 'firebending') r.firebending = +a1 || 1;
    if (low === 'mobilize') r.mobilize = +a1 || 1;
    if (low === 'for mirrodin') r.forMirrodin = true;
    if (low === 'job select') r.jobSelect = true;
    if (low === 'umbra armor' || low === 'totem armor') r.umbra = true;
    if (low === 'soulbond') r.soulbond = true;
    if (low === 'backup') r.backup = { n: +a1 || 1, svar: a2 };
    if (low === 'champion') r.champion = a1 || 'Creature';
    if (low === 'haunt') r.haunt = a1;
    if (low === 'hideaway') r.hideaway = +a1 || 4;
    if (low === 'ingest') r.ingest = true;
    if (low === 'increment') r.increment = true;
    if (low === 'ravenous') r.ravenous = true;
    if (low === 'tribute') r.tribute = +a1 || 1;
    if (low === 'reinforce') r.reinforce = { n: +a1 || 1, cost: a2 || '0' };
    if (low === 'outlast') r.outlast = a1 || '0';
    if (low === 'reconfigure') r.reconfigure = a1 || '0';
    if (low === 'unleash') r.unleash = true;
    if (low === 'cipher') r.cipher = true;
    if (low === 'split second') r.splitSecond = true;
    if (low === 'read ahead') r.readAhead = true;
    if (low === 'tiered') r.tiered = true;
    if (low === 'demonstrate') r.demonstrate = true;
    if (low === 'paradigm') r.paradigm = true;
    if (low === 'ripple') r.ripple = +a1 || 4;
    if (low === 'epic') r.epic = true;
    if (low === 'gravestorm') r.gravestorm = true;
    const rest = k.slice(k.indexOf(':') + 1);
    if (low === 'ninjutsu' || low === 'commander ninjutsu') r.ninjutsu = rest;
    if (low === 'sneak') r.sneak = rest;
    if (low === 'beam me up') r.beamMeUp = rest;
    if (low === 'craft') r.craft = rest;
    if (low === 'saddle') r.saddle = +a1 || 1;
    if (low === 'mustbeblockedbyall') r.lure = true;
    if (low === 'decayed') r.decayed = true;
    if (low === 'fortify') r.fortify = rest;
    if (low === 'storied') r.storied = true;
    if (low === 'spree') r.spree = true;
    if (low === 'splice') r.splice = { onto: a1, cost: a2 };
    if (low === 'fuse') r.fuse = true;
    if (low === 'alternateadditionalcost') r.altAdd = [a1, a2].filter(Boolean);
    if (low === 'compleated') r.compleated = true;
    if (low === 'offering') r.offering = a1;
    if (low === 'evoke') r.evoke = rest;
    if (low === 'dash') r.dash = rest;
    if (low === 'blitz') r.blitz = rest;
    if (low === 'warp') r.warp = rest;
    if (low === 'prototype') r.prototype = { cost: a1, p: +a2 || 0, t: +(k.split(':')[3]) || 0 };
    if (low === 'emerge') r.emerge = rest;
    if (low === 'surge') r.surge = rest;
    if (low === 'prowl') r.prowl = rest;
    if (low === 'freerunning') r.freerunning = rest;
    if (low === 'overload') r.overload = rest;
    if (low === 'bestow') r.bestow = rest;
    if (low === 'awaken') r.awaken = { n: +a1 || 1, cost: a2 };
    if (low === 'impending') r.impending = { n: +a1 || 1, cost: a2 };
    if (low === 'entwine') r.entwine = rest;
    if (low === 'escalate') r.escalate = rest;
    if (low === 'squad') r.squad = rest;
    if (low === 'casualty') r.casualty = +a1 || 1;
    if (low === 'bargain') r.bargain = true;
    if (low === 'gift') r.gift = true;
    if (low === 'replicate') r.replicate = rest;
    if (low === 'conspire') r.conspire = true;
    if (low === 'strive') r.strive = rest;
    if (low === 'mayhem') r.mayhem = rest;
    if (low === 'harmonize') r.harmonize = rest;
    if (low === 'disturb') r.disturb = rest;
    if (low === 'more than meets the eye') r.mtmte = rest;
    if (low === 'web-slinging') r.webSling = rest;
    if (low === 'mayflashcost') r.flashCost = rest;
    if (low === 'mayflashsac') r.flashSac = true;
    if (low === 'miracle') r.miracle = rest;
    if (low === 'dredge') r.dredge = +a1 || 1;
    if (low === 'recover') r.recover = rest;
    if (low === 'transmute') r.transmute = rest;
    if (low === 'embalm') r.embalm = rest;
    if (low === 'eternalize') r.eternalize = rest;
    if (low === 'encore') r.encore = rest;
    if (low === 'scavenge') r.scavenge = rest;
    if (low === 'unearth') r.unearth = rest;
    if (low === 'plot') r.plot = rest;
    if (low === 'etbreplacement') (r.etbRepl ||= []).push({ kind: a1, svar: a2, optional: /:Optional/.test(k) });
    if (low === 'cycling') r.cycling = { cost: a1 || '2' };
    if (low === 'typecycling') r.cycling = { cost: a2 || '2', type: a1 };
  }
  for (const sa of C.A){
    if (sa.kind === 'SP'){ r.spellSA = r.spellSA || sa; continue; }
    if (sa.kind !== 'AB') continue;
    const cost = sa.p.Cost || '';
    if (sa.api === 'Mana' && /^T( PayLife<\d+>)?$/.test(cost.trim())){
      const pr = (sa.p.Produced || 'C').trim(), n = parseInt(sa.p.Amount) || 1;
      if (/^Combo ColorIdentity/.test(pr)) r.mana.push({ any:true, cmd:true, n });
      else if (/^(Any|Combo Any|Chosen)$/.test(pr)) r.mana.push({ any:true, n });
      else if (/^Combo /.test(pr)) r.mana.push({ choice: pr.slice(6).split(/\s+/), n:1 });
      else if (/^[WUBRGC]( [WUBRGC])*$/.test(pr)) r.mana.push({ fixed: pr.split(' ').flatMap(c => Array(n).fill(c)), amt: /^\d+$/.test(sa.p.Amount || '1') ? null : sa.p.Amount });
      continue;
    }
    if (sa.api === 'Mana' && /^T Sac<1\/CARDNAME/.test(cost.trim())){ r.sacMana = { any:true, n:1 }; continue; }
    if (sa.api === 'ManaReflected' && /^T$/.test(cost.trim())){ r.mana.push({ any:true, n:1 }); continue; }
    if (sa.api === 'Mana' || sa.api === 'ManaReflected') continue;   // other mana abilities (filters etc.) are left out
    const c = parseForgeCost(cost);
    if (sa.p.Planeswalker === 'True'){ (r.loyalty ||= []).push({ cost: c?.loyalty ?? 0, sa, text: describe(sa), effects: c ? true : null }); continue; }
    r.acts.push({ cost: c, sa, text: describe(sa), forge: true, zone: sa.p.ActivationZone || 'Battlefield' });
  }
  // lands with basic types make mana without a script line
  const basicMana = { Plains:'W', Island:'U', Swamp:'B', Mountain:'R', Forest:'G' };
  if (C.types.includes('Land')) for (const [t, col] of Object.entries(basicMana)) if (C.sub.includes(t) && !r.mana.some(m => m.fixed && m.fixed[0] === col)) r.mana.push({ fixed:[col] });
  // enters tapped (replacement that taps the card as it enters)
  for (const R2 of C.R){ const w = F.sv(C, R2.ReplaceWith); if (R2.Event === 'Moved' && /Battlefield/.test(R2.Destination || '') && w && w.api === 'Tap') r.etbTapped = w.p.UnlessCost ? 'unless' : (R2.IsPresent || R2.CheckSVar || R2.Condition || w.p.ConditionPresent) ? 'cond' : true; }
  if (r.crew) r.acts.push({ cost: { mana: 0, colors: [] }, crew: r.crew, text: `Crew ${r.crew}` });
  if (r.transfigure){ const k = parseForgeCost(r.transfigure + ' Sac<1/CARDNAME>'); if (k) r.acts.push({ cost: k, transfigure: true, text: `Transfigure ${r.transfigure}`, sorcery: true }); }
  if (r.saddle) r.acts.push({ cost: { mana: 0, colors: [] }, saddle: r.saddle, text: `Saddle ${r.saddle}`, sorcery: true });
  if (r.craft){ const k = parseForgeCost(r.craft.replace(/ExileCtrlOrGrave<[^>]*>/, '').replace(/\bXMin\d+\b|\bX\b/g, '').replace(/\s+/g, ' ').trim()); const em = r.craft.match(/ExileCtrlOrGrave<(\d+|X)\/([^/>]+)/); if (k) r.acts.push({ cost: k, craft: em ? { n: +em[1] || 1, valid: em[2].replace(/;/g, ',') } : { n: 1, valid: 'Permanent.Other' }, text: `Craft (${r.craft.replace(/ExileCtrlOrGrave<[^>]*>/, 'exile materials').replace(/\bXMin\d+\b/g, '').replace(/\s+/g, ' ').trim()})`, sorcery: true }); }
  if (r.fortify){ const k = parseForgeCost(r.fortify); if (k) r.acts.push({ cost: k, fortify: true, text: `Fortify ${r.fortify}`, sorcery: true }); }
  if (r.outlast){ const c = parseForgeCost(r.outlast + ' T'); if (c) r.acts.push({ cost: c, outlast: true, text: `Outlast ${r.outlast}`, sorcery: true }); }
  if (r.reconfigure){ const c = parseForgeCost(r.reconfigure); if (c) r.acts.push({ cost: c, reconfigure: true, text: `Reconfigure ${r.reconfigure}`, sorcery: true }); }
  if (r.levelUp) r.acts.push({ cost: parseForgeCost(r.levelUp), levelUp: true, text: `Level up (${r.levelUp})`, sorcery: true });
  for (const cl of r.classLevels || []) r.acts.push({ cost: parseForgeCost(cl.cost), classLevel: cl.level, text: `Class level ${cl.level} (${cl.cost})`, sorcery: true });
  r.unknown = F.analyze(C).map(b => b.desc || b.name);
  r.ok = r.unknown.length === 0;
  return r;
}
const describe = sa => String(sa.p.SpellDescription || sa.p.PrecostDesc || sa.api).replace(/CARDNAME/g, 'this').replace(/[{}]/g, '');
// "2 G T Sac<1/CARDNAME> PayLife<2>" -> cost object
function parseForgeCost(s){
  const c = { mana: 0, colors: [], tap: false, sac: false, sacOther: null, life: 0, discard: 0, loyalty: null, x: false };
  for (const tok of String(s || '').trim().split(/\s+(?![^<]*>)/).filter(Boolean)){
    let m;
    if (/^\d+$/.test(tok)) c.mana += +tok;
    else if (/^[WUBRGC]$/.test(tok)) c.colors.push(tok);
    else if (/^[WUBRG]\/[WUBRGP]$/.test(tok)) c.colors.push(tok[0]);
    else if (tok === 'X') c.x = true;
    else if (tok === 'T') c.tap = true;
    else if (tok === 'Q') c.untap = true;
    else if ((m = tok.match(/^Sac<(\d+)\/(CARDNAME|NICKNAME)/))) c.sac = true;
    else if ((m = tok.match(/^Sac<(\d+)\/([^/>]+)/))) c.sacOther = { n: +m[1], valid: m[2].replace(/;/g, ',') };
    else if ((m = tok.match(/^Sac<X\/([^/>]+)/))) c.sacOther = { n: 'X', valid: m[1].replace(/;/g, ',') };
    else if ((m = tok.match(/^PayLife<(\d+)>/))) c.life += +m[1];
    else if ((m = tok.match(/^Discard<(\d+)\/(Card|Hand)/))) c.discard += m[2] === 'Hand' ? 99 : +m[1];
    else if ((m = tok.match(/^AddCounter<(\d+)\/LOYALTY>/))) c.loyalty = +m[1];
    else if ((m = tok.match(/^SubCounter<(\d+|X)\/LOYALTY>/))) c.loyalty = -(+m[1] || 0);
    else if ((m = tok.match(/^SubCounter<(\d+)\/(\w+)>/))) c.subCounter = { n: +m[1], type: m[2].toUpperCase() };
    else if (tok === 'S') c.mana += 1;                                   // snow mana: paid as generic
    else if (/^[WUBRG]{2}$/.test(tok)) (c.hy ||= []).push([tok[0], tok[1]]);
    else if (/^\d\/[WUBRG]$/.test(tok)) (c.hy ||= []).push([tok[2], 'G2']);
    else if (/^[WUBRG]P$/.test(tok)) (c.phy ||= []).push(tok[0]);      // Phyrexian: the color or 2 life
    else if (tok === 'XMin1'){ c.x = true; c.xMin = 1; }
    else if ((m = tok.match(/^tapXType<(\d+|X)\/([^/>]+)/))) c.tapOther = { n: +m[1] || 1, valid: m[2] };
    else if ((m = tok.match(/^ExileFromGrave<(\d+|X)\/([^/>]+)/))) { if (/^(CARDNAME|NICKNAME)$/.test(m[2])) c.exileSelfGy = true; else c.exileGy = { n: +m[1] || 1, valid: m[2] }; }
    else if ((m = tok.match(/^ExileFromHand<(\d+)\/([^/>]+)/))) { if (/^(CARDNAME|NICKNAME)$/.test(m[2])) c.exileSelfHand = true; else c.exileHand = { n: +m[1], valid: m[2] }; }
    else if ((m = tok.match(/^Exile<(\d+)\/([^/>]+)/))) { if (/^(CARDNAME|NICKNAME)$/.test(m[2])) c.exileSelf = true; else c.exileOther = { n: +m[1], valid: m[2].split(';')[0] }; }
    else if ((m = tok.match(/^Return<(\d+)\/([^/>]+)/))) { if (/^(CARDNAME|NICKNAME)$/.test(m[2])) c.returnSelf = true; else c.returnOther = { n: +m[1], valid: m[2] }; }
    else if ((m = tok.match(/^Reveal<(\d+|X)\/([^/>]+)/))) { if (!/^(CARDNAME|NICKNAME)$/.test(m[2])) c.reveal = { n: +m[1] || 1, valid: m[2] }; }
    else if ((m = tok.match(/^Discard<(\d+)\/([^/>]+)/))) { if (/^(CARDNAME|NICKNAME)$/.test(m[2])) c.discardSelf = true; else if (m[2] === 'Random') c.discardRandom = +m[1]; else c.discardValid = { n: +m[1], valid: m[2] }; }
    else if ((m = tok.match(/^SubCounter<(X|All)\/(\w+)(?:\/(?:CARDNAME|NICKNAME)[^>]*)?>/))) { c.subCounter = { n: m[1] === 'All' ? 'All' : 'X', type: m[2].toUpperCase() }; }
    else if ((m = tok.match(/^SubCounter<(\d+)\/(\w+)\/(CARDNAME|NICKNAME)/))) { c.subCounter = { n: +m[1], type: m[2].toUpperCase() }; }
    else if ((m = tok.match(/^SubCounter<(\d+)\/(\w+)\/([^/>]+)/))) { c.removeAny = { n: +m[1], type: m[2].toUpperCase(), valid: m[3] }; }
    else if ((m = tok.match(/^PayLife<X>/))) c.lifeX = true;
    else if ((m = tok.match(/^Mill<(\d+)>/))) c.mill = +m[1];
    else if ((m = tok.match(/^ExileFromTop<(\d+)\/Card>/))) c.exileTop = +m[1];
    else if ((m = tok.match(/^untapYType<(\d+)\/([^/>]+)/))) c.untapOther = { n: +m[1], valid: m[2] };
    else if ((m = tok.match(/^CollectEvidence<(\d+)>/))) c.evidence = +m[1];
    else if ((m = tok.match(/^(\d)([WUBRG])$/))) (c.hy ||= []).push([m[2], 'G2']);
    else if ((m = tok.match(/^RemoveAnyCounter<(\d+)\/(\w+)\/([^/>]+)/))) c.removeAny = { n: +m[1], type: m[2], valid: m[3] };
    else if ((m = tok.match(/^PayEnergy<(\d+|X)>/))) c.energy = m[1] === 'X' ? 'X' : +m[1];
    else if ((m = tok.match(/^AddCounter<(\d+)\/(\w+)>/))) c.addCounter = { n: +m[1], type: m[2].toUpperCase() };
    else if ((m = tok.match(/^Exert<1\/(CARDNAME|NICKNAME)/))) c.exert = true;
    else if ((m = tok.match(/^Waterbend<(\d+)>/))) c.mana += +m[1];      // waterbend: pay as generic
    else if ((m = tok.match(/^Blight<(\d+)>/))) c.blight = +m[1];
    else if (tok === 'True') {}
    else return null;
  }
  return c;
}
// tokens from Forge token scripts ("ftok:<script>")
const TOKC = {};
function forgeTokenDef(key){
  const script = key.slice(5), C = TOKC[script];
  const d = { name: C?.name?.replace(/ Token$/, '') || script.replace(/_/g, ' '), type: C ? C.types.join(' ') + ' — ' + C.sub.join(' ') : 'Token', cost: '', mv: 0,
    ci: (C?.colors || []).map(x => ({ white:'W', blue:'U', black:'B', red:'R', green:'G' })[x]).filter(Boolean), img:'', sm:'', art:'',
    p: C?.pt ? ptNum(C.pt[0]) : null, t: C?.pt ? ptNum(C.pt[1]) : null, land: !!C?.types.includes('Land'), creature: !!C?.types.includes('Creature'),
    artifact: !!C?.types.includes('Artifact'), enchantment: !!C?.types.includes('Enchantment'), pw:false, instant:false, sorcery:false, battle:false,
    legendary: !!C?.sup.includes('Legendary'), basic:false, equipment: !!C?.sub.includes('Equipment'), aura: !!C?.sub.includes('Aura'),
    types: C?.types || [], sub: C?.sub || [], sup: C?.sup || [], forge: C || null, permanent: true, token: true, text: '' };
  d.rules = C ? forgeRules(C, d.name) : { kw:[], mana:[], triggers:[], spell:[], anthem:[], acts:[], unknown:[], ok:true };
  d.colors = d.ci;
  d.flash = false; d.changeling = d.rules.kw.includes('changeling');
  return (DEF[key] = d);
}
function tokenFromForge(script, C, pt){ if (C) TOKC[script] = C; if (pt && !C) TOKC[script] = F.parse(`Name:${script}\nTypes:Creature\nPT:${pt.p}/${pt.t}`); delete DEF['ftok:' + script]; return 'ftok:' + script; }
// old-style tokens from rules.js effects
function tokenDef(e){
  const name = (e.name || 'Token').replace(/\b\w/g, x => x.toUpperCase());
  const key = `tok:${name}:${e.p}/${e.tg}:${(e.kw || []).join(',')}:${e.kind}`;
  if (DEF[key]) return key;
  const isCre = e.kind === 'creature';
  const rules = { kw: e.kw || [], mana: [], triggers: [], spell: [], anthem: [], acts: [], partial: [], unknown: [], ok: true };
  if (e.kind === 'treasure') rules.sacMana = { any: true, n: 1 };
  if (e.kind === 'clue') rules.acts.push({ cost: { mana: 2, colors: [], sac: true }, effects: [{ t:'draw', n:1 }], text:'{2}, Sacrifice: Draw a card.' });
  if (e.kind === 'food') rules.acts.push({ cost: { mana: 2, colors: [], tap: true, sac: true }, effects: [{ t:'gain', n:3 }], text:'{2}, {T}, Sacrifice: You gain 3 life.' });
  DEF[key] = { name, type: isCre ? `Token Creature — ${name}` : `Token Artifact — ${name}`, cost:'', mv:0, ci: e.colors || [], img:'', sm:'', art:'',
    p: isCre ? (e.p === 'X' ? 1 : e.p) : null, t: isCre ? (e.tg === 'X' ? 1 : e.tg) : null, creature: isCre, artifact: !isCre, permanent: true, rules, token: true, text: '',
    types: isCre ? ['Creature'] : ['Artifact'], sub: [name], sup: [] };
  return key;
}
const nm = name => def(name).name;

/* ---------------------------------------------------------------------
   Game state
   --------------------------------------------------------------------- */
let G = null, UI = { sel: new Set(), mode: null, wait: null };
let uidN = 1; const uid = () => 'u' + (uidN++);
const P = i => G.players[i];
// decisions made by the computer. During a Mindslaver turn the controller decides for the controlled player.
const ai = p => G.autopilot || (G.ctl && G.ctl.victim === p.i ? P(G.ctl.by).bot : p.bot);
// whose side the screen shows: you, or the player whose turn you're controlling
const you = () => G.players[G.viewAs ?? 0];
// show a decision from your own seat while you're playing someone else's turn
async function asSelf(q, f){ if (G.viewAs == null || q.i === G.viewAs) return f(); const v = G.viewAs; G.viewAs = q.i === 0 ? null : q.i; draw_(); try { return await f(); } finally { G.viewAs = v; draw_(); } }
const alive = () => G.players.filter(p => !p.lost);
const opps = p => G.players.filter(q => q !== p && !q.lost);
const permsOf = p => p.bf;
const allPerms = () => G.players.flatMap(p => p.bf);
const findPerm = u => { for (const p of G.players) { const x = p.bf.find(m => m.uid === u); if (x) return x; } return null; };
const ctrlOf = m => G.players[m.ctrl];
const ownerOfCard = c => G.players.find(q => [q.hand, q.gy, q.ex, q.lib, q.cz].some(z => z.includes(c)) || q.bf.includes(c)) || null;
function log(msg, who){
  G.log.push({ t: G.turn, msg, who });
  if (G.log.length > 400) G.log.shift();
  drawLog();
}

function newPlayer(i, name, list, cmds, bot){
  const lib = [];
  for (const [q, n] of list) for (let k = 0; k < q; k++) lib.push({ uid: uid(), name: n });
  return { i, name, bot, life: 40, lib: shuffle(lib), hand: [], bf: [], gy: [], ex: [], cz: cmds.map(n => ({ uid: uid(), name: n })),
    cmdNames: [...cmds], casts: {}, cmdDmg: {}, poison: 0, lost: false, landsPlayed: 0, extraLands: 0, mull: 0 };
}

/* ---------------------------------------------------------------------
   Power, toughness, keywords (with anthems, equipment, counters, pumps)
   --------------------------------------------------------------------- */
let statsDepth = 0;
function stats(m){
  const d = def(m.name), owner = ctrlOf(m);
  const st = { base: { p: m.proto ? m.proto.p : (d.p ?? 0), t: m.proto ? m.proto.t : (d.t ?? 0) }, p: 0, t: 0, kw: new Set(d.rules.kw), creature: d.creature };
  for (const e of [...(m.perm || []), ...(m.eot || [])]){ if (e.setP != null) st.base.p = e.setP; if (e.setT != null) st.base.t = e.setT; if (e.creature) st.creature = true; }
  st.p += (m.ctr || 0) - (m.minus || 0); st.t += (m.ctr || 0) - (m.minus || 0);
  const pe = G?.perp?.[m.uid]; if (pe){ st.p += pe.p; st.t += pe.t; pe.kw.forEach(k => st.kw.add(k)); }
  for (const e of [...(m.perm || []), ...(m.eot || [])]){ st.p += e.p || 0; st.t += e.tg || 0; (e.kw || []).forEach(k => st.kw.add(k)); (e.lose || []).forEach(k => st.kw.delete(k)); }
  // old-style anthems / equipment from rules.js cards
  if (owner) for (const src of owner.bf){
    const sd = def(src.name); if (sd.forge) continue;
    for (const a of sd.rules.anthem || []){
      if (a.other && src === m) continue;
      if (a.sub && !d.type.toLowerCase().includes(a.sub)) continue;
      st.p += a.p; st.t += a.t; a.kw.forEach(k => st.kw.add(k));
    }
  }
  for (const att of allPerms()) if (att.attachedTo === m.uid && !def(att.name).forge){ const a = def(att.name).rules.attach; if (a){ st.p += a.p; st.t += a.t; a.kw.forEach(k => st.kw.add(k)); if (a.pacify) st.kw.add('pacified'); } }
  if (d.rules.unblockable) st.kw.add('unblockable');
  if (d.rules.cantBlock) st.kw.add('cantblock');
  // Forge static abilities (anthems, equipment, auras, "can't block"...)
  if (FR && statsDepth < 3){ statsDepth++; try { FR.applyStatics(m, st); } finally { statsDepth--; } }
  return { p: st.base.p + st.p, t: st.base.t + st.t, kw: st.kw, creature: st.creature, evade: st.evade };
}
const has = (m, k) => stats(m).kw.has(k);
const isCreature = m => !(m.reconfigured && m.attachedTo) && !(m.bestowed && m.attachedTo) && !(m.impending && (m.cn || {}).TIME > 0) && def(m.name).creature || (m.eot || []).some(e => e.creature) || (m.perm || []).some(e => e.creature);

/* ---------------------------------------------------------------------
   Mana
   --------------------------------------------------------------------- */
function parseCost(str){
  const c = { g: 0, col: [], hy: [], x: 0 };
  for (const sym of (String(str).match(/\{([^}]+)\}/g) || []).map(s => s.slice(1, -1).toUpperCase())){
    if (/^\d+$/.test(sym)) c.g += +sym;
    else if (sym === 'X') c.x++;
    else if (COLORS.includes(sym) || sym === 'C') c.col.push(sym);
    else if (/^[WUBRG]\/P$/.test(sym)) (c.phy ||= []).push(sym[0]);
    else if (/^[WUBRG]\/[WUBRG]$/.test(sym)) c.hy.push(sym.split('/'));
    else if (/^2\/[WUBRG]$/.test(sym)) c.hy.push([sym[2], 'G2']);
    else if (sym === 'S') c.g++;
  }
  return c;
}
// Every untapped thing that can make mana right now: [{ m, opts:[colors], n }]
let CAST_FOR = null;   // the spell being paid for (convoke, improvise, delve)
function manaSources(p){
  const out = [], cmdCols = new Set(p.cmdNames.flatMap(n => def(n).ci));
  const cba = FR ? FR.staticsOf('CantBeActivated') : [];
  for (const m of p.bf){
    if (m.tapped) continue;
    const d = def(m.name);
    if (isCreature(m) && m.sick && !has(m, 'haste') && !abilityHaste(m)) continue;
    if (cba.length && activationBlocked(p, m, { mana: true }, cba)) continue;
    let list = d.rules.mana || [];
    if (!list.length && FR){ const g = stats(m).granted || []; const ab = g.find(x => x.sa.api === 'Mana' && /^T$/.test((x.sa.p.Cost || '').trim())); if (ab){ const pr = (ab.sa.p.Produced || 'Any').trim(); list = [/^Any|Combo Any/.test(pr) ? { any:true, n:1 } : /^[WUBRGC]$/.test(pr) ? { fixed:[pr] } : { any:true, n:1 }]; } }
    for (const mn of list){
      let src;
      if (mn.fixed) src = { m, opts: [mn.fixed[0]], n: mn.amt && FR ? Math.max(0, FR.amount(mn.amt, { C: d.forge, src: m, srcPerm: m, p, remembered: [], chosen: {} })) : mn.fixed.length, fixed: mn.fixed };
      if (src && src.n === 0) continue;
      else if (mn.choice) src = { m, opts: mn.choice, n: mn.n || 1 };
      else if (mn.any) src = { m, opts: mn.cmd ? (cmdCols.size ? [...cmdCols] : ['C']) : COLORS, n: mn.n || 1 };
      if (src && FR && G && !G.over){ const b = FR.manaBonus(m, p); src.n = src.n * (b.mult || 1) + (b.extra || 0); }
      if (src) out.push(src);
      break;   // one mana ability per permanent
    }
  }
  for (const m of p.bf) if (!m.tapped && def(m.name).rules.sacMana) out.push({ m, opts: COLORS, n: 1, sac: true });
  const cr = CAST_FOR && CAST_FOR.p === p ? def(CAST_FOR.card.name).rules : null;
  if (cr){
    const used = new Set(out.map(s => s.m));
    if (cr.convoke) for (const m of p.bf) if (!m.tapped && isCreature(m) && !used.has(m)) out.push({ m, opts: (def(m.name).colors || []).length ? [...def(m.name).colors] : [], n: 1, late: true, convoke: true });
    if (cr.improvise) for (const m of p.bf) if (!m.tapped && def(m.name).artifact && !used.has(m) && !(isCreature(m) && cr.convoke)) out.push({ m, opts: [], n: 1, late: true });
    if (cr.delve) for (const c of p.gy) if (c !== CAST_FOR.card) out.push({ gy: c, opts: [], n: 1, delve: true });
  }
  return out;
}
const poolSize = p => manaSources(p).reduce((a, s) => a + s.n, 0);
// Work out which sources to tap for a cost. Returns list or null.
// "spend mana as though it were mana of any color" (Mycosynth Lattice, Chromatic Orrery, Quicksilver Elemental)
function convertSources(p, list){
  if (!FR) return list;
  const st = FR.staticsOf('ManaConvert').filter(([S, c2]) => (!S.ValidPlayer || (S.ValidPlayer === 'You' ? c2.p === p : true))
    && (!S.ValidSA || (/Spell/.test(S.ValidSA) ? !!CAST_FOR : !CAST_FOR))
    && (!S.ValidCard || (CAST_FOR ? FR.valid(S.ValidCard, CAST_FOR.card, c2) : S.ValidCard === 'Card.Self')));
  if (!st.length) return list;
  const anyFrom = new Set(st.map(([S]) => (S.ManaConversion || 'AnyType->AnyColor').split('->')[0]));
  const map = { White:'W', Blue:'U', Black:'B', Red:'R', Green:'G', Colorless:'C' };
  return list.map(src => {
    if (src.delve || !src.opts) return src;
    const ok = anyFrom.has('AnyType') || src.opts.some(c => [...anyFrom].some(t => map[t] === c));
    return ok ? Object.assign({}, src, { opts: [...new Set([...src.opts, 'W', 'U', 'B', 'R', 'G'])] }) : src;
  });
}
// "spend only mana from …" / "you can't spend mana to cast this" on the spell being paid for
function restrictSources(p, list){
  if (!CAST_FOR || !FR || CAST_FOR.p !== p) return list;
  if (CAST_FOR.card.manaOnly && CAST_FOR.card.altCost != null) list = list.filter(src => src.m && FR.valid(CAST_FOR.card.manaOnly, src.m, { p, remembered: [] }));
  const rs = FR.selfStatics(CAST_FOR.card, 'ManaRestriction', p, zoneOf(p, CAST_FOR.card));
  if (!rs.length) return list;
  return list.filter(src => rs.every(([S, ctx]) => {
    if (src.delve || src.late) return true;                     // delve, convoke, improvise aren't mana
    const ok = !!src.m && FR.valid(S.ValidSource, src.m, ctx);
    return S.InvertValidSource === 'True' ? !ok : ok;
  }));
}
function planPayment(p, cost, extra = 0){
  const srcs = convertSources(p, restrictSources(p, manaSources(p))).sort((a, b) => (!!a.late - !!b.late) || (!!b.delve - !!a.delve) || (a.sac - b.sac) || (a.opts.length - b.opts.length) || (b.n - a.n));
  const used = new Set(), plan = [];
  let leftover = 0;   // extra mana from multi-mana sources
  const need = [...cost.col], hy = cost.hy.map(h => h.filter(x => x !== 'G2'));
  for (const col of need){
    let s = srcs.find(s => !used.has(s) && s.opts.includes(col) && (col !== 'C' || s.opts.length === 1));
    if (!s && col === 'C') s = srcs.find(s => !used.has(s) && s.opts.includes('C'));
    if (!s) return null;
    used.add(s); plan.push(s); leftover += s.n - 1;
  }
  for (const h of hy){
    const s = srcs.find(s => !used.has(s) && h.some(c => s.opts.includes(c)));
    if (!s) return null; used.add(s); plan.push(s); leftover += s.n - 1;
  }
  let lifePhy = 0;
  for (const col of cost.phy || []){
    const s = srcs.find(s => !used.has(s) && s.opts.includes(col));
    if (s){ used.add(s); plan.push(s); leftover += s.n - 1; } else lifePhy++;
  }
  if (lifePhy && p.life <= 2 * lifePhy) return null;
  plan.life = 2 * lifePhy;
  let gen = cost.g + extra - leftover;
  for (const s of srcs){ if (gen <= 0) break; if (used.has(s)) continue; used.add(s); plan.push(s); gen -= s.n; }
  if (gen > 0) return null;
  return plan;
}
function pay(p, plan){
  if (plan.life){ loseLife(p, plan.life); p.lastPhyLife = plan.life / 2; log(`${p.name} pays ${plan.life} life (Phyrexian mana)`, p.i); } else p.lastPhyLife = 0;
  p.lastPayColors = new Set(plan.flatMap(s => s.fixed ? [s.fixed[0]] : s.opts.length === 1 ? s.opts : s.opts.length > 1 ? [s.opts[plan.indexOf(s) % s.opts.length]] : []).filter(c => c !== 'C')).size;
  const before = p.spentTurn || 0; p.spentTurn = before + plan.length;
  for (const k of [4, 8]) if (before < k && p.spentTurn >= k) event('expend', { player: p, amount: k });
  const tappedNow = [];
  for (const s of plan){
    if (s.delve){ const i = p.gy.indexOf(s.gy); if (i >= 0){ p.gy.splice(i, 1); p.ex.push(s.gy); } continue; }
    if (s.sac){ toGrave(s.m, 'sacrificed for mana'); }
    else if (!s.m.tapped){ s.m.tapped = true; tappedNow.push(s.m); }
  }
  if (tappedNow.length){ event('tapAll', { cards: tappedNow, player: p }); for (const m of tappedNow) event('tapsForMana', { card: m, player: p }); }
}
function cmdTax(p, name){ return 2 * (p.casts[name] || 0); }
const MANA_TOK = /^(\d+|[WUBRGCSX]|[WUBRG]{2}|[WUBRG]P|\d\/[WUBRG]|[WUBRG]\/[WUBRGP])$/;
const manaPart = s => String(s || '').split(/\s+(?![^<]*>)/).filter(t => MANA_TOK.test(t)).join(' ');
const extraPart = s => String(s || '').split(/\s+(?![^<]*>)/).filter(t => t && !MANA_TOK.test(t)).join(' ');
function minCost(cost, card){
  if (!FR || cost.x) return cost;
  const st = FR.staticsOf('SetCost').filter(([S]) => S.RaiseTo === 'True' && /Spell/.test(S.Type || 'Spell'));
  if (!st.length) return cost;
  const floor = Math.max(...st.filter(([S, c2]) => !S.ValidCard || FR.valid(S.ValidCard, card, c2)).map(([S]) => +S.Amount || 0), 0);
  const tot = cost.g + cost.col.length + cost.hy.length;
  if (tot < floor) cost.g += floor - tot;
  return cost;
}
function castCost(p, card, fromCz){
  const d = def(card.name), c = parseCost(card.altCost != null ? forgeCostToStr(manaPart(card.altCost)) : d.cost);
  if (card.emergeMv) c.g = Math.max(0, c.g - card.emergeMv);
  if (fromCz) c.g += cmdTax(p, card.name);
  if (FR){ const red = FR.costReduction(p, card); c.g = Math.max(0, c.g - red); }
  if (d.rules.undaunted) c.g = Math.max(0, c.g - opps(p).length);
  if (d.rules.affinity && FR){ const n = p.bf.filter(o => FR.valid(d.rules.affinity, o, { p, remembered: [] })).length; c.g = Math.max(0, c.g - n); }
  return minCost(c, card);
}

/* ---------------------------------------------------------------------
   Zones and events
   --------------------------------------------------------------------- */
const forgeQueue = [];   // Forge triggers waiting to resolve
function event(type, data = {}){
  if (type === 'discard' && data.card && data.player && def(data.card.name).rules.madness != null){
    const p = data.player, c = data.card, i = p.gy.indexOf(c);
    if (i >= 0){ p.gy.splice(i, 1); p.ex.push(c); c.madnessPending = true; forgeQueue.push({ kwEtb: 'madness', m: c, p }); }
  } if (!FR || !G || G.over) return; try { forgeQueue.push(...FR.collect(Object.assign({ type }, data))); } catch (e){ console.warn('trigger check failed', e); } }
function enterBattlefield(p, card, opts = {}){
  const d = def(card.name);
  const m = { uid: card.uid || uid(), name: card.name, ctrl: p.i, owner: opts.owner ?? p.i, tapped: !!opts.tapped || d.rules.etbTapped === true || (d.rules.etbTapped === 'maybe' && G.turn > 3 && RNG.float() < .5),
    sick: true, ctr: 0, dmg: 0, eot: [], token: !!opts.token, isCmd: p.cmdNames.includes(card.name) && !opts.token, enteredThisTurn: true };
  if (card.keptCounters){ m.ctr = card.keptCounters.ctr; m.cn = Object.assign({}, card.keptCounters.cn); delete card.keptCounters; }
  if (card.offspring && !opts.token){ delete card.offspring; forgeQueue.push({ kwEtb: 'offspring', m, p }); }
  for (const e of d.rules.etbCounters || []){
    const ctx = { C: d.forge, src: Object.assign({}, card, m, { x: card.x, kicked: card.kicked }), srcPerm: m, p, x: card.x || 0, remembered: [], chosen: {} };
    if (e.cond && e.cond !== 'no Condition' && FR && FR.condOK && !FR.condOK((F.parseParams ? F.parseParams('X | ' + e.cond).p : {}), ctx)) continue;
    const n = /^\d+$/.test(e.n) ? +e.n : (FR ? FR.amount(e.n, ctx) : 0);
    if (n > 0) addCounter(m, e.type, n);
  }
  for (const e of d.rules.spell || []) if (e.t === 'enterCounters') m.ctr += e.n === 'X' ? 1 : e.n;
  if (d.pw) m.loyalty = d.loy || 3;
  if (opts.ctrOverride) m.ctr = opts.ctrOverride;
  p.bf.push(m);
  if (FR && !m.tapped && FR.staticOn('ETBTapped', (S, ctx) => S.ValidCard ? FR.valid(S.ValidCard, m, ctx) : false)) m.tapped = true;
  if (d.rules.classLevels) m.classLevel = 1;
  if (d.land) p.landTurn = true;
  // keywords that do something as it enters
  if (d.rules.livingWeapon) forgeQueue.push({ kwEtb: 'living', m, p });
  if (d.rules.fabricate) forgeQueue.push({ kwEtb: 'fabricate', m, p, n: d.rules.fabricate });
  if (d.rules.exploit) forgeQueue.push({ kwEtb: 'exploit', m, p });
  // "As this enters…" replacements from Forge (enter tapped unless…, choose a type, counters)
  if (d.forge) for (const R2 of d.forge.R){
    const w = F.sv(d.forge, R2.ReplaceWith);
    if (!(R2.Event === 'Moved' && /Battlefield/.test(R2.Destination || '') && /Card\.Self|^Self$/.test(R2.ValidCard || '') && w)) continue;
    if (w.api === 'Tap' && d.rules.etbTapped === 'cond') m.tapped = !etbCondMet(R2, m, p, w);
    else if (w.api === 'Tap' && d.rules.etbTapped === 'unless'){
      const uc = String(w.p.UnlessCost), rv = uc.match(/^Reveal<1\/([^/>]+)/), pl = uc.match(/^PayLife<(\d+)>/);
      if (rv) m.tapped = !p.hand.some(c => c.uid !== m.uid && FR.valid(rv[1].replace(/;/g, ','), c, { p, remembered: [] }));
      else if (pl) forgeQueue.unshift({ kwEtb: 'payOrTap', m, p, n: +pl[1] });
      else m.tapped = true;
    }
    else if (w.api !== 'Tap') forgeQueue.unshift({ etb: w, C: d.forge, m, p });
  }
  if (d.saga){ m.cn = { LORE: 0 }; forgeQueue.push({ saga: true, m, p }); }
  if (card.kicked) m.kicked = card.kicked;
  if (d.rules.compleated && card.phyLife){ m.loyalty = Math.max(0, (m.loyalty || 0) - 2 * card.phyLife); delete card.phyLife; }
  for (const f of ['evoked', 'dash', 'blitz', 'warp', 'proto', 'bargained', 'giftTo', 'surged', 'disturbed']) if (card[f] != null){ m[f] = card[f]; delete card[f]; }
  if (card.sacEnd){ m.sacAtEnd = true; delete card.sacEnd; }
  if (card.squad){ forgeQueue.push({ kwEtb: 'squad', m, p, n: card.squad }); delete card.squad; }
  if (card.impending){ addCounter(m, 'TIME', card.impending); m.impending = true; delete card.impending; }
  if (card.awaken){ delete card.awaken; }
  if (card.bestow){ m.bestowPending = true; delete card.bestow; }
  if (m.dash || m.blitz) m.perm = [...(m.perm || []), { p: 0, tg: 0, kw: ['haste'] }];
  if (m.evoked) forgeQueue.push({ kwEtb: 'evokeSac', m, p });
  delete card.altCost; delete card.altExtra; delete card.emergeMv;
  if (card.hasteOnEnter){ delete card.hasteOnEnter; m.perm = [...(m.perm || []), { p: 0, tg: 0, kw: ['haste'] }]; }
  { const r0 = d.rules;
    if (r0.vanishing) addCounter(m, 'TIME', r0.vanishing);
    if (r0.fading) addCounter(m, 'FADE', r0.fading);
    if (r0.echo) m.echoDue = true;
    if (r0.modular && r0.modular !== 'sunburst') addCounter(m, 'P1P1', r0.modular);
    if (r0.graft) addCounter(m, 'P1P1', r0.graft);
    if (r0.bloodthirst && opps(p).some(q => q.damagedTurn)) addCounter(m, 'P1P1', r0.bloodthirst);
    if (r0.sunburst || r0.modular === 'sunburst'){ const n = Math.min(5, p.lastPayColors || 0); if (n) addCounter(m, d.creature ? 'P1P1' : 'CHARGE', n); }
    if (r0.engines && !p.speed){ p.speed = 1; log(`🏁 ${p.name}'s speed is 1`, p.i); }
    if (r0.riot || r0.devour || r0.amplify || r0.partnerWith || r0.unleash || r0.tribute || r0.readAhead) forgeQueue.unshift({ kwEtb: 'enterChoice', m, p });
    if (r0.ravenous && card.x){ addCounter(m, 'P1P1', card.x); if (card.x >= 5) forgeQueue.push({ kwEtb: 'drawOne', m, p }); }
    if (r0.forMirrodin) forgeQueue.push({ kwEtb: 'equipToken', m, p, script: 'r_2_2_rebel' });
    if (r0.jobSelect) forgeQueue.push({ kwEtb: 'equipToken', m, p, script: 'c_1_1_hero' });
    if (r0.backup) forgeQueue.push({ kwEtb: 'backup', m, p });
    if (r0.champion) forgeQueue.push({ kwEtb: 'champion', m, p });
    if (r0.hideaway) forgeQueue.push({ kwEtb: 'hideaway', m, p });
    if (G.turn && isCreature(m)){ const free = o => o.pairedWith && findPerm(o.pairedWith); const sb = r0.soulbond ? p.bf.find(o => o !== m && isCreature(o) && !free(o)) : null;
      if (sb){ m.pairedWith = sb.uid; sb.pairedWith = m.uid; log(`${nm(m.name)} pairs with ${nm(sb.name)}`, p.i); }
      else { const host = p.bf.find(o => o !== m && def(o.name).rules.soulbond && !free(o)); if (host){ host.pairedWith = m.uid; m.pairedWith = host.uid; log(`${nm(host.name)} pairs with ${nm(m.name)}`, p.i); } } }
    if (G.turn) for (const o of p.bf) if (o !== m && def(o.name).rules.evolve && isCreature(m) && isCreature(o)){ const a = stats(o), b2 = { p: d.p ?? 0, t: d.t ?? 0 }; if (b2.p > a.p || b2.t > a.t){ addCounter(o, 'P1P1', 1); log(`${nm(o.name)} evolves`, p.i); event('evolve', { card: o }); } }
    if (G.turn && isCreature(m)) for (const o of p.bf) if (o !== m && def(o.name).rules.graft && (o.ctr || 0) > 0) forgeQueue.push({ kwEtb: 'graft', m: o, p, target: m });
  }
  for (const e of [...(d.rules.etbRepl || [])].reverse()){ const sa = F.sv(d.forge, e.svar); if (sa) forgeQueue.unshift({ etb: sa, C: d.forge, m, p, optional: e.optional ? (e.kind === 'Copy' ? `Have ${d.name} enter as a copy of a creature?` : `${d.name}: use its "as this enters" option?`) : null }); }
  if (isRoom(m.name)){
    if (!m.name.includes('§d')) m.name = m.name.split('§')[0] + '§d0';
    const idx = +m.name.split('§d')[1][0];
    queueDoorTriggers(m, p, idx);
  }
  if (d.rules.daybound || d.rules.nightbound){ if (!G.daynight) setDayNight('day'); else if (G.daynight === 'night' && !m.name.includes('§')) m.name = m.name + '§1'; }
  event('zone', { card: m, from: opts.from || 'Hand', to: 'Battlefield', ctrl: p, played: !!opts.played });
  return m;
}
function etbCondMet(R2, m, p, w){
  // the land enters untapped if the condition in the script says so
  try {
    const ctx = { C: def(m.name).forge, src: m, srcPerm: m, p, remembered: [] };
    const cond = Object.assign({}, R2, w.p);
    if (cond.IsPresent || cond.ConditionPresent || cond.CheckSVar || cond.ConditionCheckSVar){
      // in Forge the replacement applies (enters tapped) when its condition holds
      const pres = cond.IsPresent || cond.ConditionPresent;
      if (pres){ const n = allPerms().filter(o => o !== m && FR.valid(pres, o, ctx)).length; const c = (cond.PresentCompare || cond.ConditionCompare || 'GE1').match(/^(GE|LE|EQ|GT|LT)(\d+)$/); const ok = c ? ({ GE: n >= +c[2], LE: n <= +c[2], EQ: n === +c[2], GT: n > +c[2], LT: n < +c[2] })[c[1]] : n > 0; return !ok; }
      const n = FR.amount(cond.CheckSVar || cond.ConditionCheckSVar, ctx); const c = (cond.SVarCompare || cond.ConditionSVarCompare || 'GE1').match(/^(GE|LE|EQ|GT|LT)(\d+)$/); const ok = c ? ({ GE: n >= +c[2], LE: n <= +c[2], EQ: n === +c[2], GT: n > +c[2], LT: n < +c[2] })[c[1]] : n > 0; return !ok;
    }
  } catch {}
  return G.turn <= 4;   // e.g. "unless you control two or more other lands": early on it's tapped
}
async function afterEnter(m){ await runTriggers(); }
// a permanent leaves: commanders go back to the command zone
function leave(m, zone, why){
  if (m.unearthed && zone !== 'ex'){ delete m.unearthed; zone = 'ex'; }
  const owner = G.players[m.owner], ctrl = ctrlOf(m);
  try { if (isCreature(m)){ const s = stats(m); m.lkiP = s.p; m.lkiT = s.t; } } catch {}
  ctrl.bf = ctrl.bf.filter(x => x !== m);
  for (const a of allPerms()) if (a.attachedTo === m.uid){ if (a.bestowed){ delete a.attachedTo; delete a.bestowed; log(`${nm(a.name)} becomes a creature again`, a.ctrl); } else if (def(a.name).aura) { toGrave(a, 'falls off'); } else { delete a.attachedTo; a.reconfigured = false; } }
  if (m.championed){ const own = P(m.championed.owner); const i = own.ex.findIndex(c => c.uid === m.championed.uid); if (i >= 0){ const [c] = own.ex.splice(i, 1); enterBattlefield(own, c, { from: 'Exile' }); log(`${nm(c.name)} returns (champion left)`, own.i); } delete m.championed; }
  if (m.pairedWith){ const o = findPerm(m.pairedWith); if (o) delete o.pairedWith; delete m.pairedWith; }
  if (m.token) return;
  if (m.pile && m.pile.length > 1){ const extra = m.pile.filter(c => c.name !== m.name.split('§')[0]); for (const c of extra) (zone === 'gy' ? owner.gy : zone === 'ex' ? owner.ex : zone === 'hand' ? owner.hand : owner.gy).push({ uid: c.uid, name: c.name }); }
  const card = m.hidden ? m.hidden : { uid: m.uid, name: (m.cloneOf || m.name).split('§')[0] };
  if (zone !== 'hand' && zone !== 'lib' && zone !== 'libBottom' && FR && FR.selfStatics(card, 'CountersRemain', ctrl, 'Battlefield').length) card.keptCounters = { ctr: m.ctr || 0, cn: Object.assign({}, m.cn || {}) };
  if (m.isCmd && (zone === 'gy' || zone === 'ex' || zone === 'hand' || zone === 'lib' || zone === 'libBottom')){ owner.cz.push(card); log(`${nm(card.name)} returns to the command zone`, owner.i); return; }
  if (zone === 'gy') owner.gy.push(card); else if (zone === 'ex') owner.ex.push(card); else if (zone === 'hand') owner.hand.push(card); else if (zone === 'lib') owner.lib.unshift(card); else if (zone === 'libBottom') owner.lib.push(card);
}
function toGrave(m, why, forced){
  if (!findPerm(m.uid)) return false;
  // umbra armor: the aura is destroyed instead, and damage is removed
  if (why === 'is destroyed' || why === 'toughness' || why === 'dies'){ const um = allPerms().find(a => a.attachedTo === m.uid && def(a.name).rules.umbra); if (um && isCreature(m)){ m.dmg = 0; m.deathtouched = false; log(`${nm(um.name)} protects ${nm(m.name)} (umbra armor)`, m.ctrl); toGrave(um, 'is destroyed'); return false; } }
  const d = def(m.name), ctrl = ctrlOf(m);
  const sac = /sacrific/.test(why || '');
  if (sac){ const cq = ctrlOf(m); if (cq) cq.sacTurn = (cq.sacTurn || 0) + 1; }
  if (sac && has(m, 'cantsacrifice') && !forced) return false;
  if (!sac && !forced && why !== 'toughness' && why !== 'legend rule' && has(m, 'indestructible')) return false;
  if (!sac && !forced && m.regen > 0 && why !== 'legend rule' && !has(m, 'cantregenerate')){ m.regen--; m.tapped = true; m.dmg = 0; m.deathtouched = false; delete m.attacking; log(`${d.name} regenerates`, ctrl.i); return false; }
  if (why === 'is destroyed' && FR){ const r = FR.replace('Destroy', { card: m }); if (r.cancel){ log(`${d.name} survives`, ctrl.i); return false; } }
  const lki = Object.assign({}, m);
  if (isCreature(m)) G.diedThisTurn = (G.diedThisTurn || 0) + 1;
  ctrl.leftBfTurn = true;
  // "if it would die, exile it instead" and similar
  const rr = FR ? FR.replace('Moved', { card: m, from: 'Battlefield', to: 'Graveyard' }) : {};
  if (rr.redirect && rr.redirect !== 'Graveyard'){
    const z = rr.redirect === 'Exile' ? 'ex' : rr.redirect === 'Hand' ? 'hand' : rr.redirect === 'Library' ? (rr.libPos === '-1' ? 'libBottom' : 'lib') : 'ex';
    leave(m, z, why); log(`${d.name} ${why === 'toughness' ? 'dies' : why || 'leaves'} → ${rr.redirect.toLowerCase()} instead`, ctrl.i);
    event('zone', { card: lki, from: 'Battlefield', to: rr.redirect, ctrl, sacrificed: sac, destroyed: why === 'is destroyed' });
    return true;
  }
  leave(m, 'gy', why);
  if (why) log(`${d.name} ${why === 'toughness' ? 'dies' : why}`, ctrl.i);
  if (isCreature(lki) || d.creature){ queueTriggers(ctrl, m, 'dies'); for (const o of ctrl.bf) if (o !== m) queueTriggers(ctrl, o, 'allyDies'); for (const q of G.players) for (const o of q.bf) queueTriggers(q, o, 'anyDies'); }
  event('zone', { card: lki, from: 'Battlefield', to: 'Graveyard', ctrl, sacrificed: sac, destroyed: why === 'is destroyed' });
  if (d.rules.soulshift){ const own = G.players[lki.owner]; const sp = own.gy.filter(c => c.uid !== lki.uid && (def(c.name).sub || []).includes('Spirit') && def(c.name).mv <= d.rules.soulshift).sort((a, b) => def(b.name).mv - def(a.name).mv)[0]; if (sp){ own.gy.splice(own.gy.indexOf(sp), 1); own.hand.push(sp); log(`Soulshift: ${nm(sp.name)} returns to hand`, own.i); } }
  if (lki.blitz) forgeQueue.push({ kwEtb: 'drawOne', m: lki, p: ctrl });
  if (isCreature(lki) || d.creature){ const own = P(lki.owner ?? ctrl.i); for (const c of own.gy) if (c.uid !== lki.uid && def(c.name).rules.recover) forgeQueue.push({ kwEtb: 'recover', m: lki, p: own, card: c }); }
  if (lki.disturbed){ const own = P(lki.owner ?? ctrl.i); const i = own.gy.findIndex(c => c.uid === lki.uid); if (i >= 0) own.ex.push(own.gy.splice(i, 1)[0]); }
  if (lki.hauntedBy){ const h = lki.hauntedBy; forgeQueue.push({ kwEtb: 'hauntFire', m: lki, p: P(h.ctrl), h }); }
  if (d.rules.haunt && (isCreature(lki) || d.creature)) forgeQueue.push({ kwEtb: 'haunt', m: lki, p: ctrl });
  if (d.rules.afterlife && (isCreature(lki) || d.creature)) forgeQueue.push({ kwEtb: 'afterlife', m: lki, p: ctrl, n: d.rules.afterlife });
  if (d.rules.modular && (lki.ctr || 0) > 0) forgeQueue.push({ kwEtb: 'modular', m: lki, p: ctrl, n: lki.ctr });
  // undying / persist
  const kw = d.rules.kw;
  if (!lki.token && ((kw.includes('undying') && !lki.ctr) || (kw.includes('persist') && !lki.minus))){
    const owner = G.players[lki.owner], i = owner.gy.findIndex(c => c.uid === lki.uid);
    if (i >= 0){ const [c] = owner.gy.splice(i, 1); const nm2 = enterBattlefield(owner, c, { from:'Graveyard' }); if (kw.includes('undying')) nm2.ctr = 1; else nm2.minus = 1; log(`${d.name} returns (${kw.includes('undying') ? 'undying' : 'persist'})`, owner.i); }
  }
  return true;
}
// a card going to a graveyard from anywhere but the battlefield (discard, mill, resolved spell)
function toGy(owner, card){
  card.discardedTurn = G?.turn;
  if (String(card.name).includes('§')) card.name = card.name.split('§')[0];
  const r = FR ? FR.replace('Moved', { card, from: 'Any', to: 'Graveyard' }) : {};
  if (r.redirect === 'Exile') owner.ex.push(card); else if (r.redirect === 'Library') owner.lib.push(card); else if (r.redirect === 'Hand') owner.hand.push(card); else owner.gy.push(card);
}
// draws where a person may replace a draw with dredge (asked on every draw while a dredge card waits in the graveyard)
async function drawAsk(p, n = 1){
  for (let i = 0; i < n; i++){
    if (p.lost || G.over) return;
    const opts = ai(p) ? [] : p.gy.filter(g => def(g.name).rules.dredge && p.lib.length >= def(g.name).rules.dredge);
    if (opts.length && !(FR && FR.staticOn('CantDraw', (S, ctx) => !S.ValidPlayer || FR.valid(S.ValidPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), p, ctx)))){
      const c = await asSelf(p, () => askCard(p, opts, `Dredge instead of drawing${n > 1 ? ` (draw ${i + 1} of ${n})` : ''}? Tap a card, or Skip to draw normally`, true));
      if (c){ const n0 = def(c.name).rules.dredge, milled = p.lib.splice(0, n0); milled.forEach(x => toGy(p, x)); p.gy.splice(p.gy.indexOf(c), 1); p.hand.push(c); p.drawnTurn = (p.drawnTurn || 0) + 1; log(`${p.name} dredge${p.i === 0 ? '' : 's'} ${nm(c.name)} (mills ${n0})`, p.i); event('milled', { player: p, cards: milled }); continue; }
    }
    draw(p, 1);
  }
}
function draw(p, n = 1){
  if (FR && FR.staticOn('CantDraw', (S, ctx) => !S.ValidPlayer || FR.valid(S.ValidPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), p, ctx))) return;
  for (let i = 0; i < n; i++){
    if (FR && FR.replace('Draw', { player: p }).cancel) continue;
    p.drawnTurn = (p.drawnTurn || 0) + 1;
    if (!p.lib.length){ if (!p.lost){ log(`${p.name} can't draw — library is empty`, p.i); lose(p, 'drew from an empty library'); } return; }
    // dredge (bots): mill instead of drawing to get a dredge card back
    if (ai(p)){ const dr = p.gy.find(g => def(g.name).rules.dredge && p.lib.length > def(g.name).rules.dredge + 5 && cardScore(p, g) > 1); if (dr){ const n0 = def(dr.name).rules.dredge, milled = p.lib.splice(0, n0); p.gy.push(...milled); p.gy.splice(p.gy.indexOf(dr), 1); p.hand.push(dr); log(`${p.name} dredges ${nm(dr.name)}`, p.i); event('mill', { player: p, cards: milled }); continue; } }
    const fromBottom = FR && FR.staticOn('DrawFromBottom', (S, c2) => !S.ValidPlayer || FR.valid(String(S.ValidPlayer).replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), p, c2));
    const c = fromBottom ? p.lib.pop() : p.lib.shift(); p.hand.push(c);
    if (p.drawnTurn === 1 && def(c.name).rules.miracle) forgeQueue.push({ kwEtb: 'miracle', m: c, p });
    for (const m of p.bf) queueTriggers(p, m, 'drawCard');
    event('draw', { card: c, player: p });
  }
}
function lose(p, why){
  if (p.lost) return;
  if (FR && !/conceded|empty library forced/.test(why) && (FR.replace('GameLoss', { player: p }).cancel || FR.staticOn('CantLoseGame', (S, ctx) => !S.ValidPlayer || FR.valid(S.ValidPlayer.replace(/^You$/, 'Player.You'), p, ctx)))){ if (!p.cantLoseLogged){ log(`${p.name} can't lose the game right now`, p.i); p.cantLoseLogged = true; } return; }
  event('lost', { player: p });
  p.lost = true; log(`💀 ${p.name} loses (${why})`, p.i);
  for (const m of [...p.bf]) { p.bf = p.bf.filter(x => x !== m); }
  if (G.monarch === p.i) G.monarch = null;
  const left = alive();
  if (left.length === 1 && cantWin(left[0])){ log(`${left[0].name} can't win the game right now`, left[0].i); return; }
  if (left.length <= 1){ G.over = true; G.winner = left[0]?.i ?? null; log(left[0] ? `🏆 ${left[0].name} wins!` : 'Draw.'); }
}
const lifeLocked = p => FR && FR.staticOn('CantChangeLife', (S, ctx) => !S.ValidPlayer || FR.valid(S.ValidPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), p, ctx));
function gainLife(p, n){
  if (n <= 0 || p.lost || lifeLocked(p)) return;
  if (FR){ if (FR.staticOn('CantGainLife', (S, ctx) => !S.ValidPlayer || FR.valid(S.ValidPlayer.replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), p, ctx))) return; const r = FR.replace('GainLife', { player: p, amount: n }); if (r.cancel) return; n = r.amount; }
  p.life += n; p.lifeGainedTurn = (p.lifeGainedTurn || 0) + n; for (const m of p.bf) queueTriggers(p, m, 'gainLife'); event('gain', { player: p, amount: n }); }
function loseLife(p, n){ if (n <= 0 || p.lost || lifeLocked(p)) return; n = lifeLoss(p, n, false); if (n <= 0) return; p.life -= n; p.lifeLostTurn = (p.lifeLostTurn || 0) + n; speedUp(p); event('lose', { player: p, amount: n }); }
// speed: goes up once on each of your turns when an opponent loses life (max 4)
function speedUp(victim){ const a = G && P(G.active); if (!a || a === victim || !a.speed || a.speed >= 4 || a.speedTurn === G.turn) return; a.speed++; a.speedTurn = G.turn; log(`🏁 ${a.name}'s speed is ${a.speed}${a.speed === 4 ? ' (max)' : ''}`, a.i); event('speed', { player: a }); }
function damagePlayer(p, n, src){
  if (n <= 0 || p.lost) return 0;
  if (FR){ const r = FR.replace('DamageDone', { source: src && (findPerm(src.uid) || src), target: p, amount: n, combat: !!src?.combat }); const kept = r.cancel ? 0 : Math.max(0, r.amount); if (kept < n) event('prevented', { target: p, amount: n - kept }); if (kept <= 0) return 0; n = kept; }
  else if (G.fog === G.turn && src?.combat) return 0;
  G.damageTurn = (G.damageTurn || 0) + n; p.damagedTurn = true; G.maxHitTurn = Math.max(G.maxHitTurn || 0, n);
  if (!lifeLocked(p)){ const k = lifeLoss(p, n, true); p.life -= k; p.lifeLostTurn = (p.lifeLostTurn || 0) + k; speedUp(p); }
  if (src && src.isCmd && src.combat){ const k = src.owner + ':' + (src.cloneOf || src.name); p.cmdDmg[k] = (p.cmdDmg[k] || 0) + n; }
  if (src && (src.uid || src.name)){ const s = findPerm(src.uid) || src; if (def(s.name).rules.toxic) p.poison += def(s.name).rules.toxic; event('damage', { source: s, target: p, amount: n, combat: !!src.combat }); }
  event('lose', { player: p, amount: n });
  return n;
}
function addCounter(m, type, n){
  if (!n || !m) return;
  if (n > 0 && FR && !Array.isArray(m.hand)){ let cap = null; FR.staticOn('MaxCounter', (S, c2) => { if ((!S.ValidCard || FR.valid(S.ValidCard, m, c2)) && (!S.CounterType || S.CounterType.toUpperCase() === type)){ cap = +S.MaxNum || 0; return true; } return false; }); if (cap != null){ const have = counterTotal(m, type); n = Math.max(0, Math.min(n, cap - have)); if (!n) return; } }
  if (Array.isArray(m.hand)){   // a player
    if (type === 'POISON'){ m.poison = Math.max(0, (m.poison || 0) + n); }
    else { m.pc ||= {}; m.pc[type] = Math.max(0, (m.pc[type] || 0) + n); }
    if (n > 0) event('counter', { player: m, ctype: type, amount: n });
    checkState(); return;
  }
  if (n > 0 && FR){ if (FR.staticOn('CantPutCounter', (S, ctx) => S.ValidCard ? FR.valid(S.ValidCard, m, ctx) : true)) return; const r = FR.replace('AddCounter', { card: m, type, amount: n }); if (r.cancel) return; n = r.amount; G.countersTurn = (G.countersTurn || 0) + n; }
  if (n < 0) event('counterRemoved', { card: m, ctype: type });
  if (type === 'P1P1'){ m.ctr = Math.max(0, (m.ctr || 0) + n); }
  else if (type === 'M1M1'){ m.minus = Math.max(0, (m.minus || 0) + n); }
  else if (type === 'LOYALTY'){ m.loyalty = (m.loyalty || 0) + n; }
  else { m.cn ||= {}; m.cn[type] = Math.max(0, (m.cn[type] || 0) + n); }
  // +1/+1 and -1/-1 counters cancel out
  if (m.ctr && m.minus){ const k = Math.min(m.ctr, m.minus); m.ctr -= k; m.minus -= k; }
  if (n > 0) event('counter', { card: m, ctype: type, amount: n });
}
function attachIllegal(att, host){
  if (!host) return false;
  for (const [S, ctx] of FR.staticsOf('CantAttach')){
    if (S.ValidCard && !FR.valid(S.ValidCard, att, ctx)) continue;
    if (S.ValidCardToTarget && !FR.valid(S.ValidCardToTarget.replace('.!Attached', ''), att, ctx)) continue;
    if (S.Target && !FR.valid(S.Target, host, ctx)) continue;
    return true;
  }
  return false;
}
function checkState(){
  { const left = alive(); if (!G.over && left.length === 1 && G.players.length > 1 && !cantWin(left[0])){ G.over = true; G.winner = left[0].i; log(`🏆 ${left[0].name} wins!`); } }
  for (const p of G.players){
    if (p.lost) continue;
    if (p.life <= 0) lose(p, 'life reached 0');
    else if (Object.values(p.cmdDmg).some(v => v >= 21)) lose(p, '21 commander damage');
    else if (p.poison >= 10) lose(p, '10 poison counters');
  }
  for (let pass = 0; pass < 3; pass++) for (const p of G.players) for (const m of [...p.bf]){
    if (!findPerm(m.uid)) continue;
    const d = def(m.name);
    if (isCreature(m)){ const s = stats(m); if (s.t <= 0 || (m.dmg >= s.t && s.t > 0) || m.deathtouched){ if (s.t <= 0) toGrave(m, 'toughness', true); else if (!s.kw.has('indestructible')) toGrave(m, 'toughness'); else { m.dmg = 0; m.deathtouched = false; } } }
    if (d.pw && m.loyalty <= 0 && !(FR && FR.staticOn('IgnorePlaneswalkerZeroLoyaltyRule', (S, c2) => !S.ValidCard || FR.valid(S.ValidCard, m, c2)))) toGrave(m, 'is out of loyalty', true);
    if (d.aura && m.attachedTo && !findPerm(m.attachedTo)) toGrave(m, 'falls off', true);
    if (m.attachedTo && FR && attachIllegal(m, findPerm(m.attachedTo))){ if (d.aura) toGrave(m, "can't be attached there", true); else { delete m.attachedTo; log(`${nm(m.name)} becomes unattached`, m.ctrl); } }
    if (d.equipment && m.attachedTo && !findPerm(m.attachedTo)) delete m.attachedTo;
  }
  // legend rule: keep the newest
  for (const p of G.players){
    const seen = {};
    for (const m of [...p.bf].reverse()){ if (!def(m.name).legendary || m.nonLegendary || has(m, 'nolegendrule')) continue; if (seen[m.name]) toGrave(m, 'legend rule', true); else seen[m.name] = 1; }
  }
}

/* ---------------------------------------------------------------------
   Triggers
   --------------------------------------------------------------------- */
const pendingTriggers = [];
function queueTriggers(p, m, ev, info){
  const d = def(m.name);
  if (d.forge) return;   // Forge cards use event()
  for (const tr of d.rules.triggers || []){
    if (!tr.on.includes(ev)) continue;
    if (ev === 'allyEnter' && tr.sub && info && !def(info.name).type.toLowerCase().includes(tr.sub)) continue;
    if (ev === 'castSpell' && tr.sub && tr.sub !== 'any' && info){
      const sd = def(info.name);
      if (tr.sub === 'instant or sorcery' && !(sd.instant || sd.sorcery)) continue;
      if (tr.sub === 'noncreature' && sd.creature) continue;
      if (tr.sub === 'creature' && !sd.creature) continue;
      if (/^(artifact|enchantment|instant|sorcery)$/.test(tr.sub) && !sd[tr.sub]) continue;
    }
    pendingTriggers.push({ p, m, tr, ev });
  }
}
let TRIG_DEPTH = 0;
/* ---- loops ----
   Every resolved trigger is counted by card + trigger. When one repeats LOOP_AT times in a turn:
   - if a step in the chain is optional ("you may", optional costs), the player who controls that
     choice picks how many more times it runs (or ∞: until someone wins or the board stops changing);
   - if every step is forced, it keeps running; if it never ends the game, the game is a draw. */
const LOOP_AT = 40, FORCED_MORE = 400, INF_CAP = 5000;
const trigKey = it => it.T ? `${it.C?.name || ''}|${it.T.Mode}|${it.T.Execute || ''}` : it.kwEtb ? `kw|${it.kwEtb}|${it.m?.name || ''}` : it.etb ? `etb|${it.m?.name || ''}` : null;
function trigOptional(it){
  if (!it.T) return !!it.optional;
  if (it.T.OptionalDecider) return true;
  let sa; try { sa = it.C?.svars && F.sv(it.C, it.T.Execute); } catch { return false; }
  for (let x = sa, k = 0; x && k < 8; x = x.p?.SubAbility && F.sv(it.C, x.p.SubAbility), k++) if (x.p.Optional === 'True' || x.p.UnlessCost || x.p.OptionalDecider) return true;
  return false;
}
const boardSig = () => G.players.map(q => [q.life, q.poison || 0, q.bf.length, q.hand.length, q.lib.length, q.gy.length, q.bf.reduce((a, m) => a + (m.ctr || 0) + (m.dmg || 0), 0)].join('.')).join('/');
async function askLoop(p, names){
  if (ai(p)) return Infinity;
  const i = await askOption(p, `A loop is repeating (${names}). How many more times should it run?`, ['Stop now', '10', '100', '1,000', 'Choose a number…', '∞ — until someone wins or nothing changes']);
  if (i === 4) return await askNumber('How many more times?', 0, 100000, 50);
  return [0, 10, 100, 1000, null, Infinity][i];
}
async function loopCheck(it){
  const key = trigKey(it); if (!key) return true;
  const L = G.loop ||= { counts: {}, recent: [] };
  L.counts[key] = (L.counts[key] || 0) + 1;
  L.recent.push({ key, optional: trigOptional(it), p: it.ctx?.p || it.p, name: it.C?.name || it.m?.name || '' }); if (L.recent.length > 80) L.recent.shift();
  if (!L.mode && L.counts[key] >= LOOP_AT){
    const opt = L.recent.find(r => r.optional && r.p);
    const names = [...new Set(L.recent.map(r => nm(r.name)).filter(Boolean))].slice(0, 3).join(', ');
    L.key = key;
    if (opt){ const n = await askLoop(opt.p, names); L.mode = 'optional'; L.left = n === Infinity ? INF_CAP : n; L.inf = n === Infinity; log(`🔁 ${opt.p.name} lets the loop run ${n === Infinity ? '∞' : n} more time${n === 1 ? '' : 's'}`, opt.p.i); }
    else { L.mode = 'forced'; L.left = FORCED_MORE; log(`🔁 A forced loop is running (${names})`, G.active); }
    L.sig = boardSig(); L.still = 0;
  }
  if (L.mode && key === L.key){
    if (--L.left < 0){
      if (L.mode === 'forced'){ G.over = true; G.winner = null; log('🤝 The forced loop can never end the game — it\'s a draw', G.active); draw_(); return false; }
      log('🔁 The loop stops', G.active); return false;
    }
    if ((L.left % 25) === 0){ const sg = boardSig(); if (sg === L.sig){ if (++L.still >= 2){ if (L.mode === 'forced'){ G.over = true; G.winner = null; log('🤝 The forced loop changes nothing and never ends — it\'s a draw', G.active); draw_(); return false; } log('🔁 The loop stopped changing anything, so it ends', G.active); return false; } } else { L.still = 0; L.sig = sg; } }
  }
  return true;
}
async function runTriggers(){
  if (TRIG_DEPTH > 12) return;             // nested chains: the outermost call keeps working the queue
  TRIG_DEPTH++;
  try {
  if (FR) forgeQueue.push(...FR.alwaysTriggers());
  let n = 0;
  while ((pendingTriggers.length || forgeQueue.length) && !G.over){
    if (++n % 150 === 0) await new Promise(r => setTimeout(r, 0));   // keep the page responsive during long chains
    if (forgeQueue.length){
      const it = forgeQueue.shift();
      if (!(await loopCheck(it))){ forgeQueue.length = 0; pendingTriggers.length = 0; break; }
      try {
        if (it.kwEtb) await keywordEtb(it);
        else if (it.sa){ await FR.run(it.sa, it.ctx); }
        else if (it.etb){ if (it.optional && !ai(it.p) && !(await askYes(it.p, it.optional))) continue; if (it.optional && ai(it.p) && it.etb.api === 'Clone' && !allPerms().some(o => o !== it.m && isCreature(o))) continue; await FR.run(it.etb, { C: it.C, src: it.m, srcPerm: it.m, p: it.p, remembered: [], chosen: {} }); }
        else if (it.saga){ await sagaStep(it.m, it.p); }
        else {
          if (it.ctx?.p?.lost) continue;
          const human = G.players.find(q => !q.bot && !q.lost);
          if (stopMode() === 'all' && human && !G.autopilot && it.C && canRespond(human)){
            const obj = { uid: uid(), name: it.ctx?.src?.name || it.C.name, trigger: true, caster: it.ctx?.p?.i ?? 0 };
            (G.stack ||= []).push(obj); draw_();
            await priorityRound(it.ctx.p, obj, `${nm(obj.name)} triggers`);
            G.stack = G.stack.filter(o => o !== obj);
            if (obj.countered){ log(`${nm(obj.name)}'s trigger is countered`, it.ctx.p.i); continue; }
          }
          await FR.fire(it);
        }
      } catch (e){ console.warn(e); log(`⚠️ ${e.message}`); }
      checkState(); draw_();
      continue;
    }
    const { p, m, tr } = pendingTriggers.shift();
    if (p.lost) continue;
    let effects = tr.effects;
    if (tr.modes) effects = await chooseMode(p, m.name, tr.modes);
    if (!effects) continue;
    log(`⚡ ${nm(m.name)} triggers`, p.i);
    await resolve(p, effects, m, { name: nm(m.name) });
    checkState();
  }
  if (G.over){ pendingTriggers.length = 0; forgeQueue.length = 0; }
  if (TRIG_DEPTH === 1 && !forgeQueue.length && G.loop && !G.loop.mode) G.loop.recent = [];
  } finally { TRIG_DEPTH--; }
}
// keywords that act as the card enters
async function keywordEtb({ kwEtb, m, p, n, h }){
  if (kwEtb === 'offspring'){ const t = enterBattlefield(p, { name: m.name.split('§')[0] }, { token: true }); (t.perm ||= []).push({ p: 0, tg: 0, kw: [], setP: 1, setT: 1 }); log(`${nm(m.name)}: a 1/1 offspring copy`, p.i); await afterEnter(t); return; }
  if (kwEtb === 'madness'){
    if (!m.madnessPending || !p.ex.includes(m)) return; delete m.madnessPending;
    const cost = def(m.name).rules.madness, opt = { label: 'Madness', cost, flags: { madnessCast: true } };
    let cast0 = false;
    if (!castBlocked(p, m, false) && planPayment(p, parseCost(forgeCostToStr(manaPart(cost))) || { g: 0, col: [], hy: [], x: 0 }, -(p.floating || 0))){
      const want = ai(p) ? true : await asSelf(p, () => askYes(p, `Madness! Cast ${nm(m.name)} for ${cost}?`));
      if (want) cast0 = await castWithOption(p, m, opt);
    }
    if (!cast0 && p.ex.includes(m)){ p.ex.splice(p.ex.indexOf(m), 1); p.gy.push(m); }
    return;
  }
  if (kwEtb === 'drawOne'){ await drawAsk(p, 1); return; }
  if (kwEtb === 'miracle'){ if (!p.hand.includes(m)) return; const o = { label: 'miracle', cost: def(m.name).rules.miracle, flags: {} }; if (ai(p) || await askYes(p, `Miracle! Cast ${nm(m.name)} for ${o.cost}?`)) await castWithOption(p, m, o); return; }
  if (kwEtb === 'recover'){ const c = arguments[0].card; if (!p.gy.includes(c)) return; const k = parseForgeCost(def(c.name).rules.recover); const can = k && planPayment(p, { g: k.mana || 0, col: k.colors || [], hy: k.hy || [], x: 0 }, 0); if (can && (ai(p) || await askYes(p, `Recover: pay ${def(c.name).rules.recover} to return ${nm(c.name)} to your hand? (otherwise it's exiled)`))){ await payAbility(p, c, k, 'Graveyard'); p.gy.splice(p.gy.indexOf(c), 1); p.hand.push(c); } else { p.gy.splice(p.gy.indexOf(c), 1); p.ex.push(c); } return; }
  if (kwEtb === 'evokeSac'){ if (findPerm(m.uid)) toGrave(m, 'is sacrificed (evoke)', true); return; }
  if (kwEtb === 'squad'){ for (let i = 0; i < n; i++){ const t = enterBattlefield(p, { name: m.name.split('§')[0] }, { token: true }); await afterEnter(t, true); } log(`Squad: ${n} cop${n > 1 ? 'ies' : 'y'}`, p.i); return; }
  if (kwEtb === 'haunt'){ const pool = allPerms().filter(o => isCreature(o)); if (!pool.length) return; const t = ai(p) ? (pool.filter(o => o.ctrl !== p.i).sort((a, b) => threat(b) - threat(a))[0] || pool[0]) : (await askTarget(p, pool, [], `Haunt: exile ${nm(m.name)} haunting a creature`, true))?.perm; if (!t) return; const own = P(m.owner ?? p.i); const i = own.gy.findIndex(c => c.uid === m.uid); if (i >= 0){ const [c] = own.gy.splice(i, 1); own.ex.push(c); } t.hauntedBy = { name: m.name.split('§')[0], ctrl: p.i }; log(`${nm(m.name)} haunts ${nm(t.name)}`, p.i); return; }
  if (kwEtb === 'hauntFire'){ const d0 = def(h.name), sa = F.sv(d0.forge, d0.rules.haunt); if (sa){ log(`👻 Haunt: ${d0.name}`, p.i); await FR.run(sa, { C: d0.forge, src: { uid: 'haunt' + h.name, name: h.name }, srcPerm: null, p, remembered: [], chosen: {} }); } return; }
  if (kwEtb === 'afterlife'){ await FR.makeTokens('wb_1_1_spirit_flying', n, p, { p, remembered: [] }); log(`👻 Afterlife ${n}`, p.i); return; }
  if (kwEtb === 'modular'){ const pool = p.bf.filter(o => def(o.name).artifact && isCreature(o)); if (!pool.length) return; const t = ai(p) ? pool.sort((a, b) => threat(b) - threat(a))[0] : (await askTarget(p, pool, [], `Modular: move ${n} +1/+1 counters to an artifact creature`, true))?.perm; if (t){ addCounter(t, 'P1P1', n); log(`${nm(t.name)} gets ${n} counters (modular)`, p.i); } return; }
  if (!findPerm(m.uid)) return;
  if (kwEtb === 'equipToken'){ const [t] = await FR.makeTokens(arguments[0].script, 1, p, { p, remembered: [] }); if (t){ m.attachedTo = t.uid; log(`${nm(m.name)} attaches to ${nm(t.name)}`, p.i); } return; }
  if (kwEtb === 'backup'){ const r0 = def(m.name).rules.backup; const pool = p.bf.filter(isCreature); if (!pool.length) return; const t = ai(p) ? (pool.filter(o => o !== m).sort((a, b) => threat(b) - threat(a))[0] || m) : ((await askTarget(p, pool, [], `Backup ${r0.n}: put counters on target creature`, false))?.perm || m); addCounter(t, 'P1P1', r0.n); if (t !== m && r0.svar){ const sa = F.sv(def(m.name).forge, r0.svar); if (sa) await FR.run(sa, { C: def(m.name).forge, src: m, srcPerm: m, p, tgts: [t], remembered: [], chosen: {}, backupTarget: t }); } return; }
  if (kwEtb === 'champion'){ const want = def(m.name).rules.champion; const pool = p.bf.filter(o => o !== m && FR.valid(want.includes('.') ? want : (want === 'Creature' ? 'Creature' : 'Card.' + want + ',' + want), o, { p, remembered: [] })); const t = !pool.length ? null : ai(p) ? pool.sort((a, b) => threat(a) - threat(b))[0] : (await askTarget(p, pool, [], `Champion a ${want} (or sacrifice ${nm(m.name)})`, true))?.perm; if (!t){ toGrave(m, 'is sacrificed (champion)', true); return; } leave(t, 'ex'); m.championed = { uid: t.uid, owner: t.owner }; log(`${nm(m.name)} champions ${nm(t.name)}`, p.i); event('champion', { card: m, player: p }); return; }
  if (kwEtb === 'hideaway'){ const n = def(m.name).rules.hideaway, top = p.lib.splice(0, n); if (!top.length) return; const pick = ai(p) ? top.slice().sort((a, b) => (def(b.name).mv || 0) - (def(a.name).mv || 0))[0] : (await askCard(p, top, `Hideaway: exile one face down`, false)) || top[0]; p.ex.push(pick); m.exiledWith = [pick]; p.lib.push(...RNG.shuffle(top.filter(c => c !== pick))); log(`${p.name} hides a card under ${nm(m.name)}`, p.i); return; }
  if (kwEtb === 'enterChoice'){
    const r0 = def(m.name).rules;
    if (r0.unleash){ if (ai(p) ? true : await askYes(p, `Unleash ${nm(m.name)}? (+1/+1 counter, but it can't block)`)) { addCounter(m, 'P1P1', 1); m.unleashed = true; } }
    if (r0.tribute){ const opp = opps(p).sort((a, b) => b.life - a.life)[0]; const pays = opp ? (ai(opp) ? RNG.coin() : await askYes(opp, `Tribute: put ${r0.tribute} +1/+1 counters on ${nm(m.name)}? (If not, its other effect happens.)`)) : false; if (pays){ addCounter(m, 'P1P1', r0.tribute); log(`${opp.name} pays tribute`, opp.i); } else { m.notTributed = true; const sa = F.sv(def(m.name).forge, 'TrigNotTribute'); if (sa) await FR.run(sa, { C: def(m.name).forge, src: m, srcPerm: m, p, remembered: [], chosen: {} }); } }
    if (r0.readAhead && def(m.name).saga){ const n = def(m.name).saga.length; const k = ai(p) ? 1 : await askNumber(`Read ahead: start ${nm(m.name)} on chapter…`, 1, n, 1); if (k > 1){ m.cn.LORE = k - 1; } }
    if (r0.riot){ const counter = ai(p) ? !p.bf.some(o => o !== m && isCreature(o)) || G.phase !== 'main1' : (await askOption(p, `${nm(m.name)} — riot`, ['+1/+1 counter', 'Haste'])) === 0; if (counter) addCounter(m, 'P1P1', 1); else m.perm = [...(m.perm || []), { p: 0, tg: 0, kw: ['haste'] }]; }
    if (r0.devour){ const pool = p.bf.filter(o => o !== m && isCreature(o)); const eat = []; if (ai(p)) eat.push(...pool.filter(o => def(o.name).token || stats(o).p <= 1)); else for (;;){ const r = await askTarget(p, pool.filter(o => !eat.includes(o)), [], `Devour ${r0.devour}: sacrifice creatures (tap Done when finished)`, true); if (!r?.perm) break; eat.push(r.perm); } for (const o of eat) toGrave(o, 'is devoured', true); if (eat.length){ addCounter(m, 'P1P1', eat.length * r0.devour); event('devour', { card: m }); } m.devoured = eat.length; }
    if (r0.amplify){ const types = def(m.name).sub || []; const pool = p.hand.filter(c => (def(c.name).sub || []).some(t => types.includes(t))); if (pool.length){ const show = ai(p) ? pool : (await askPile(p, pool, `Amplify ${r0.amplify}: reveal cards that share a creature type`)); if (show.length){ addCounter(m, 'P1P1', show.length * r0.amplify); log(`${p.name} reveals ${show.length} for amplify`, p.i); } } }
    if (r0.partnerWith){ const want = r0.partnerWith; const i = p.lib.findIndex(c => def(c.name).name === want || c.name === want); if (i >= 0 && (ai(p) || await askYes(p, `Search your library for ${want}?`))){ p.hand.push(p.lib.splice(i, 1)[0]); shuffle(p.lib); log(`${p.name} finds ${want}`, p.i); } }
    return;
  }
  if (kwEtb === 'graft'){ const t = arguments[0].target; if (!findPerm(t.uid) || !(m.ctr > 0)) return; if (ai(p) ? stats(t).p >= stats(m).p - 1 : await askYes(p, `Graft: move a +1/+1 counter from ${nm(m.name)} to ${nm(t.name)}?`)){ addCounter(m, 'P1P1', -1); addCounter(t, 'P1P1', 1); } return; }
  if (kwEtb === 'payOrTap'){
    const want = ai(p) ? p.life > 20 && p.hand.some(c => !def(c.name).land && canCast(p, c, false, -1) === false && canCast(p, c, false)) || p.life > 30 : await askYes(p, `${nm(m.name)}: pay ${n} life so it enters untapped?`);
    if (want && p.life > n){ loseLife(p, n); log(`${p.name} pays ${n} life`, p.i); } else m.tapped = true;
    return;
  }
  if (kwEtb === 'living'){ const [germ] = await FR.makeTokens('b_0_0_phyrexian_germ', 1, p, { p, remembered: [] }); if (germ) m.attachedTo = germ.uid; }
  else if (kwEtb === 'fabricate'){
    const counters = ai(p) ? p.bf.filter(isCreature).length >= 3 : await askYes(p, `Fabricate ${n}: put ${n} +1/+1 counters on ${nm(m.name)}? (No = make ${n} 1/1 Servos)`);
    if (counters) addCounter(m, 'P1P1', n); else await FR.makeTokens('c_1_1_a_servo', n, p, { p, remembered: [] });
  }
  else if (kwEtb === 'exploit'){
    const pool = p.bf.filter(o => isCreature(o) && o !== m).sort((a, b) => threat(a) - threat(b));
    const victim = ai(p) ? (pool[0] && threat(pool[0]) < 4 ? pool[0] : null) : (await askTarget(p, p.bf.filter(isCreature), [], `Exploit: sacrifice a creature? (${nm(m.name)})`, true))?.perm;
    if (victim){ toGrave(victim, 'is sacrificed'); event('exploit', { source: m, card: victim }); }
  }
}
// Sagas: add a lore counter and run that chapter; sacrifice after the last one
async function sagaStep(m, p){
  if (!findPerm(m.uid)) return;
  const d = def(m.name);
  addCounter(m, 'LORE', 1);
  const n = m.cn.LORE, sa = F.sv(d.forge, d.saga[n - 1]);
  if (sa){ log(`📜 ${d.name}: chapter ${n}`, p.i); await FR.run(sa, { C: d.forge, src: m, srcPerm: m, p, remembered: [], chosen: {} }); }
  if (n >= d.saga.length && findPerm(m.uid)) toGrave(m, 'is sacrificed (last chapter)', true);
}

/* ---------------------------------------------------------------------
   Targets
   --------------------------------------------------------------------- */
function matches(m, f, p){
  if (!f) return true;
  const d = def(m.name);
  if (f.ctrl === 'opp' && m.ctrl === p.i) return false;
  if (f.ctrl === 'you' && m.ctrl !== p.i) return false;
  if (f.nonland && d.land) return false;
  if (f.types && f.types.length && !f.types.some(t => d[t === 'planeswalker' ? 'pw' : t])) return false;
  for (const n of f.not || []) if ((n === 'creature' && d.creature) || (n === 'artifact' && d.artifact) || ({ white:'W', blue:'U', black:'B', red:'R', green:'G' }[n] && d.ci.includes({ white:'W', blue:'U', black:'B', red:'R', green:'G' }[n]))) return false;
  if (f.mvMax != null && d.mv > f.mvMax) return false;
  if (f.mvMin != null && d.mv < f.mvMin) return false;
  if (f.powMin != null && stats(m).p < f.powMin) return false;
  if (f.powMax != null && stats(m).p > f.powMax) return false;
  if (f.tapped && !m.tapped) return false;
  if (f.nontoken && m.token) return false;
  if (f.legendary && !d.legendary) return false;
  if (f.target && m.ctrl !== p.i && (has(m, 'hexproof') || has(m, 'shroud'))) return false;
  if (f.target && m.ctrl === p.i && has(m, 'shroud')) return false;
  return true;
}
// how much a bot cares about a permanent
function threat(m){
  const d = def(m.name);
  let v = d.mv;
  if (d.creature){ const s = stats(m); v += s.p * 1.5 + s.t * .5 + s.kw.size; }
  if (m.isCmd) v += 8;
  if (d.pw) v += 4;
  if (d.land) v -= 5;
  if (m.token && !d.creature) v -= 4;
  return v;
}
// bot: which opponent to pick on
function archenemy(p){
  const os = opps(p);
  return os.sort((a, b) => (boardPower(b) - b.life / 4) - (boardPower(a) - a.life / 4))[0];
}
const boardPower = p => p.bf.filter(isCreature).reduce((a, m) => a + Math.max(0, stats(m).p), 0);

async function pickPermTarget(p, f, why, prefer = 'enemy'){
  const legal = allPerms().filter(m => matches(m, f, p));
  if (!legal.length) return null;
  if (ai(p)){
    const mine = legal.filter(m => m.ctrl === p.i), theirs = legal.filter(m => m.ctrl !== p.i);
    if (prefer === 'friend') return (mine.sort((a, b) => threat(b) - threat(a))[0]) || null;
    const ae = archenemy(p);
    const best = theirs.sort((a, b) => (threat(b) + (b.ctrl === ae?.i ? 2 : 0)) - (threat(a) + (a.ctrl === ae?.i ? 2 : 0)))[0];
    return best || null;
  }
  return (await askTarget(p, legal, [], why))?.perm || null;
}
async function pickAnyTarget(p, f, why, dmg){
  // creature/planeswalker or player
  const legal = allPerms().filter(m => (def(m.name).creature || def(m.name).pw) && matches(m, Object.assign({}, f || {}, { types: [] , target:true }), p) && (def(m.name).creature || def(m.name).pw));
  const players = opps(p).concat(ai(p) ? [] : [p]);
  if (ai(p)){
    const ae = archenemy(p);
    const killable = legal.filter(m => m.ctrl !== p.i && def(m.name).creature && stats(m).t - m.dmg <= dmg).sort((a, b) => threat(b) - threat(a));
    if (killable[0] && threat(killable[0]) >= 4) return { perm: killable[0] };
    if (ae && ae.life <= dmg) return { player: ae };
    if (killable[0]) return { perm: killable[0] };
    return { player: ae };
  }
  return await askTarget(p, legal, players, why);
}
async function pickOpp(p, why){
  if (ai(p)) return archenemy(p);
  const r = await askTarget(p, [], opps(p), why);
  return r?.player || opps(p)[0];
}

/* ---------------------------------------------------------------------
   Resolving effects
   --------------------------------------------------------------------- */
async function resolve(p, effects, srcPerm, ctx = {}){
  for (const e of effects){
    if (G.over || p.lost) return;
    const n = e.n === 'X' ? (ctx.x ?? 1) : e.n === 'POW' ? (srcPerm ? stats(srcPerm).p : 1) : e.n;
    switch (e.t){
      case 'noop': case 'scry': case 'pay': break;
      case 'draw':
        if (e.who === 'each') for (const q of alive()) await drawAsk(q, n); else await drawAsk(p, n);
        log(`${p.name} draws ${n}`, p.i); break;
      case 'gain': gainLife(p, n); log(`${p.name} gains ${n} life`, p.i); break;
      case 'lose':
        if (e.who === 'you') { p.life -= n; }
        else if (e.who === 'each') alive().forEach(q => q.life -= n);
        else if (e.who === 'each_opp') opps(p).forEach(q => q.life -= n);
        else { const q = await pickOpp(p, `Who loses ${n} life?`); if (q) q.life -= n; }
        log(`${ctx.name || 'Effect'}: life loss ${n}`, p.i); break;
      case 'dmg': {
        const to = e.to;
        if (to === 'each_opp' || to === 'each_opp_all'){ for (const q of opps(p)) { damagePlayer(q, n); if (to === 'each_opp_all') q.bf.filter(isCreature).forEach(m => m.dmg += n); } }
        else if (to === 'each_creature' || to === 'each_creature_player'){ allPerms().filter(isCreature).forEach(m => m.dmg += n); if (to === 'each_creature_player') alive().forEach(q => damagePlayer(q, n)); }
        else if (to === 'each_opp_creature'){ opps(p).forEach(q => q.bf.filter(isCreature).forEach(m => m.dmg += n)); }
        else if (to === 'each_other_creature'){ allPerms().filter(m => isCreature(m) && m !== srcPerm).forEach(m => m.dmg += n); }
        else if (to === 'each_player'){ alive().forEach(q => damagePlayer(q, n)); }
        else if (to === 'you'){ damagePlayer(p, n); }
        else if (to === 'opp'){ const q = await pickOpp(p, `${ctx.name}: deal ${n} damage to who?`); if (q) damagePlayer(q, n); }
        else if (to === 'creature'){ const m = await pickPermTarget(p, { types:['creature','planeswalker'], ctrl:'any', not:[], target:true }, `${ctx.name}: ${n} damage to which creature?`); if (m) hurt(m, n, srcPerm); }
        else { const r = await pickAnyTarget(p, null, `${ctx.name}: ${n} damage to?`, n); if (r?.perm) hurt(r.perm, n, srcPerm); else if (r?.player) damagePlayer(r.player, n); }
        if (srcPerm && has(srcPerm, 'lifelink')) gainLife(p, n);
        log(`${ctx.name || 'Effect'} deals ${n} damage`, p.i); break;
      }
      case 'destroy': case 'exile': case 'bounce': {
        const zone = e.t === 'destroy' ? 'gy' : e.t === 'exile' ? 'ex' : 'hand';
        let list;
        if (e.all) list = allPerms().filter(m => matches(m, e.f, p));
        else { const m = await pickPermTarget(p, e.f, `${ctx.name}: ${e.t} which?`, 'enemy'); list = m ? [m] : []; }
        for (const m of list){
          if (zone === 'gy') toGrave(m, 'is destroyed');
          else { leave(m, zone); log(`${m.name} is ${zone === 'ex' ? 'exiled' : 'returned to hand'}`, m.ctrl); }
        }
        break;
      }
      case 'tap': { if (e.all){ allPerms().filter(m => matches(m, e.f, p)).forEach(m => m.tapped = true); } else { const m = await pickPermTarget(p, e.f, `${ctx.name}: tap which?`); if (m) m.tapped = true; } break; }
      case 'untap': { if (e.all) p.bf.filter(m => matches(m, e.f, p)).forEach(m => m.tapped = false); else { const m = await pickPermTarget(p, Object.assign({}, e.f, { target:true }), `${ctx.name}: untap which?`, 'friend'); if (m) m.tapped = false; } break; }
      case 'untapSelf': if (srcPerm) srcPerm.tapped = false; break;
      case 'token': {
        const key = tokenDef(e), cnt = n === 'X' ? 1 : n;
        for (let i = 0; i < cnt; i++){ const m = enterBattlefield(p, { name: key }, { token: true, tapped: e.tapped }); for (const o of p.bf) if (o !== m) queueTriggers(p, o, 'allyEnter', m); }
        log(`${p.name} creates ${cnt} ${def(key).name}${cnt > 1 ? 's' : ''}`, p.i); break;
      }
      case 'copytoken': {
        const pool = p.bf.filter(m => (e.mine ? m.token : true) && isCreature(m));
        const m = pool.sort((a, b) => threat(b) - threat(a))[0];
        if (m) { enterBattlefield(p, { name: m.name }, { token: true }); log(`${p.name} copies ${def(m.name).name}`, p.i); }
        break;
      }
      case 'counters': {
        let list = [];
        if (e.on === 'self' && srcPerm) list = [srcPerm];
        else if (e.on === 'each_mine') list = p.bf.filter(isCreature);
        else if (e.on === 'each_other') list = p.bf.filter(m => isCreature(m) && m !== srcPerm);
        else { const m = await pickPermTarget(p, { types:['creature'], ctrl:'any', not:[], target:true }, `${ctx.name}: +1/+1 counters on?`, 'friend'); if (m) list = [m]; }
        list.forEach(m => m.ctr = (m.ctr || 0) + n); break;
      }
      case 'enterCounters': break;
      case 'shrink': { const m = await pickPermTarget(p, { types:['creature'], ctrl:'any', not:[], target:true }, `${ctx.name}: -1/-1 counters on?`); if (m) m.minus = (m.minus || 0) + n; break; }
      case 'pump': {
        let list = [];
        if (e.on === 'self' && srcPerm) list = [srcPerm];
        else if (e.on === 'mine') list = p.bf.filter(isCreature);
        else if (e.on === 'others') list = p.bf.filter(m => isCreature(m) && m !== srcPerm);
        else { const m = await pickPermTarget(p, { types:['creature'], ctrl: e.p < 0 || e.tg < 0 ? 'any' : 'any', not:[], target:true }, `${ctx.name}: which creature?`, e.p < 0 || e.tg < 0 ? 'enemy' : 'friend'); if (m) list = [m]; }
        list.forEach(m => (m.eot ||= []).push({ p: e.p, tg: e.tg, kw: e.kw || [] })); break;
      }
      case 'ramp': {
        for (let i = 0; i < (e.n || 0) + (e.hand || 0); i++){
          const idx = bestBasic(p);
          if (idx < 0) break;
          const [card] = p.lib.splice(idx, 1);
          if (i < (e.n || 0)) enterBattlefield(p, card, { tapped: e.tapped }); else p.hand.push(card);
          log(`${p.name} fetches ${card.name}`, p.i);
        }
        shuffle(p.lib); break;
      }
      case 'tutor': {
        const pool = p.lib.map((c, i) => ({ c, i })).filter(x => !e.f.types.length || e.f.types.some(t => def(x.c.name)[t === 'planeswalker' ? 'pw' : t]));
        if (!pool.length) break;
        let pick;
        if (ai(p)) pick = pool.sort((a, b) => def(b.c.name).mv - def(a.c.name).mv)[0];
        else pick = await askCard(p, pool.map(x => x.c), `${ctx.name}: search your library`).then(c => pool.find(x => x.c === c));
        if (!pick) break;
        p.lib.splice(p.lib.indexOf(pick.c), 1);
        if (e.to === 'battlefield' && def(pick.c.name).permanent) enterBattlefield(p, pick.c); else p.hand.push(pick.c);
        shuffle(p.lib); log(`${p.name} searches for a card`, p.i); break;
      }
      case 'dig': {
        const top = p.lib.slice(0, n), land = top.find(c => !def(c.name).land) || top[0];
        if (land){ p.lib.splice(p.lib.indexOf(land), 1); p.hand.push(land); }
        log(`${p.name} looks at the top ${n} and takes one`, p.i); break;
      }
      case 'edict': {
        const victims = e.who === 'each' ? alive() : e.who === 'you' ? [p] : e.who === 'each_opp' ? opps(p) : [await pickOpp(p, `${ctx.name}: which player sacrifices?`)];
        for (const q of victims){
          if (!q) continue;
          for (let k = 0; k < n; k++){
            const pool = q.bf.filter(m => matches(m, Object.assign({}, e.f, { ctrl:'any' }), q));
            if (!pool.length) break;
            let m;
            if (ai(q)) m = pool.sort((a, b) => threat(a) - threat(b))[0];
            else m = (await askTarget(q, pool, [], `Sacrifice which? (${ctx.name})`))?.perm || pool[0];
            toGrave(m, 'is sacrificed');
          }
        }
        break;
      }
      case 'discard': {
        const victims = e.who === 'you' ? [p] : e.who === 'each' ? alive() : e.who === 'each_opp' ? opps(p) : [await pickOpp(p, `${ctx.name}: who discards?`)];
        for (const q of victims) for (let k = 0; k < n && q && q.hand.length; k++){
          let c;
          if (ai(q)) c = q.hand.slice().sort((a, b) => discardValue(q, a) - discardValue(q, b))[0];
          else c = await askCard(q, q.hand, `Discard a card (${ctx.name})`);
          if (!c) c = q.hand[0];
          q.hand.splice(q.hand.indexOf(c), 1); q.gy.push(c); log(`${q.name} discards ${c.name}`, q.i);
        }
        break;
      }
      case 'wheel': { for (const q of e.all ? alive() : [p]){ const k = q.hand.length; q.gy.push(...q.hand); q.hand = []; await drawAsk(q, e.all ? 7 : k); } break; }
      case 'mill': { for (const q of e.who === 'each_opp' ? opps(p) : e.who === 'each' ? alive() : [p]) q.gy.push(...q.lib.splice(0, n)); break; }
      case 'regrow': {
        const pool = (e.any ? G.players.flatMap(q => q.gy) : p.gy).filter(c => !e.f.types.length || e.f.types.some(t => def(c.name)[t === 'planeswalker' ? 'pw' : t]));
        if (!pool.length) break;
        const c = ai(p) ? pool.sort((a, b) => def(b.name).mv - def(a.name).mv)[0] : await askCard(p, pool, `${ctx.name}: choose a card`);
        if (!c) break;
        for (const q of G.players){ const i = q.gy.indexOf(c); if (i >= 0) q.gy.splice(i, 1); }
        if (e.to === 'hand') p.hand.push(c); else enterBattlefield(p, c, { owner: G.players.findIndex(q => q.lib.includes(c)) >= 0 ? undefined : p.i });
        log(`${p.name} returns ${c.name} from a graveyard`, p.i); break;
      }
      case 'counter': break;   // handled when the spell is cast
      case 'mana': { /* rituals: add to a floating pool for this turn */ p.floating = (p.floating || 0) + (e.mana.fixed ? e.mana.fixed.length : (e.mana.n || 1)); break; }
      case 'monarch': G.monarch = p.i; log(`👑 ${p.name} becomes the monarch`, p.i); break;
      case 'extraLand': p.extraLands++; break;
      case 'bounceSelf': if (srcPerm && findPerm(srcPerm.uid)) leave(srcPerm, 'hand'); break;
      case 'sacSelf': if (srcPerm && findPerm(srcPerm.uid)) toGrave(srcPerm, 'is sacrificed'); break;
      case 'fight': {
        const a = p.bf.filter(isCreature).sort((x, y) => stats(y).p - stats(x).p)[0];
        const b = await pickPermTarget(p, { types:['creature'], ctrl:'opp', not:[], target:true }, `${ctx.name}: fight which creature?`);
        if (a && b){ hurt(b, stats(a).p, a); hurt(a, stats(b).p, b); log(`${a.name} fights ${b.name}`, p.i); }
        break;
      }
      case 'proliferate': { for (const m of p.bf) if (m.ctr) m.ctr++; for (const q of opps(p)) if (q.poison) q.poison++; break; }
      case 'extraCombat': G.extraCombat = true; break;
      default: log(`(${e.t} not handled)`, p.i);
    }
  }
  checkState();
}
function hurt(m, n, src){
  if (n <= 0 || !findPerm(m.uid)) return 0;
  const combat = !!(src && (src.combat || src.attacking != null || src.blocking));
  { const pd = def(m.name).rules.preventDamage; if (pd === 'all' || (pd === 'combat' && combat)){ event('prevented', { target: m, amount: n }); return 0; } }
  const live = src && src.uid && findPerm(src.uid);
  if (FR){ const r = FR.replace('DamageDone', { source: live || src, target: m, amount: n, combat }); if (r.cancel || r.amount <= 0) return 0; n = r.amount; }
  else if (combat && G.fog === G.turn) return 0;
  { const left = stats(m).t - (m.dmg || 0); if (isCreature(m) && n > left && left >= 0) event('excess', { card: m, amount: n - left, source: live || src }); }
  if (live && FR && (FR.staticOn('InfectDamage', (S, c2) => FR.valid(S.ValidSource || S.ValidCard || 'Card', live, c2)) || FR.staticOn('WitherDamage', (S, c2) => FR.valid(S.ValidSource || S.ValidCard || 'Card', live, c2)))){ addCounter(m, 'M1M1', n); return n; }
  G.damageTurn = (G.damageTurn || 0) + n;
  if (def(m.name).pw){ m.loyalty -= n; event('damage', { source: live || src, target: m, amount: n, combat }); return n; }
  if (live && (has(live, 'wither') || has(live, 'infect'))) m.minus = (m.minus || 0) + n; else m.dmg += n;
  if (live && has(live, 'deathtouch')) m.deathtouched = true;
  event('damage', { source: live || src, target: m, amount: n, combat });
  return n;
}
function bestBasic(p){
  const cols = new Set(p.cmdNames.flatMap(n => def(n).ci));
  const want = { W:'Plains', U:'Island', B:'Swamp', R:'Mountain', G:'Forest' };
  const have = c => p.bf.filter(m => (def(m.name).rules.mana || []).some(x => (x.fixed || x.choice || []).includes(c))).length;
  const order = [...cols].sort((a, b) => have(a) - have(b)).map(c => want[c]);
  for (const name of order){ const i = p.lib.findIndex(c => def(c.name).basic && def(c.name).type.includes(name)); if (i >= 0) return i; }
  return p.lib.findIndex(c => def(c.name).basic);
}
function discardValue(p, c){
  const d = def(c.name), lands = p.bf.filter(m => def(m.name).land).length + p.hand.filter(x => def(x.name).land).length;
  if (d.land) return lands > 6 ? 0 : 50;
  return 20 + (d.mv > lands + 2 ? -10 : d.mv);
}

/* ---------------------------------------------------------------------
   Casting
   --------------------------------------------------------------------- */
const myTurnMain = p => G.active === p.i && (G.phase === 'main1' || G.phase === 'main2') && !(G.stack || []).length;
function canCast(p, card, fromCz, extra = 0){
  const d = def(card.name);
  if (d.land) return false;
  if ((p.epic || []).length) return false;
  if (castBlocked(p, card, fromCz)) return false;
  const cost = castCost(p, card, fromCz);
  CAST_FOR = { p, card }; try { return !!planPayment(p, cost, extra - (p.floating || 0)); } finally { CAST_FOR = null; }
}
// what a Forge spell does, in the shape the bots' scoring understands
function forgeSummary(d){
  if (d._sum) return d._sum;
  const out = [], C = d.forge;
  const walk = (sa, depth = 0) => {
    if (!sa || depth > 8) return;
    const p = sa.p;
    const valid = p.ValidTgts || p.ValidCards || p.ChangeType || '';
    const f = { types: ['Creature','Artifact','Enchantment','Planeswalker','Land'].filter(t => new RegExp(t, 'i').test(valid)).map(t => t.toLowerCase()), ctrl: 'any', not: [], nonland: /nonLand|Permanent/.test(valid), forgeValid: valid };
    switch (sa.api){
      case 'Destroy': out.push({ t:'destroy', f }); break;
      case 'DestroyAll': out.push({ t:'destroy', all:true, f }); break;
      case 'ChangeZone': if (/Battlefield/.test(p.Origin || '') && /Exile|Hand|Library|Graveyard/.test(p.Destination || '') && p.ValidTgts) out.push({ t:'exile', f });
        else if (/Library/.test(p.Origin || '') && /Land/.test(p.ChangeType || '')) out.push({ t:'ramp' });
        else if (/Library/.test(p.Origin || '')) out.push({ t:'tutor' });
        else if (/Graveyard/.test(p.Origin || '')) out.push({ t:'regrow' }); break;
      case 'ChangeZoneAll': if (/Battlefield/.test(p.Origin || '') && /Creature|Permanent/.test(p.ChangeType || '')) out.push({ t:'exile', all:true, f:{ types:['creature'], ctrl:'any', not:[] } }); break;
      case 'DealDamage': out.push({ t:'dmg', to: /Player|Opponent|Any/.test(p.ValidTgts || '') ? 'any' : 'creature' }); break;
      case 'DamageAll': out.push({ t:'dmg', to:'each_creature' }); break;
      case 'Draw': out.push({ t:'draw' }); break;
      case 'Counter': out.push({ t:'counter', kind: /nonCreature/i.test(p.ValidTgts || '') ? 'noncreature' : /Creature/.test(p.ValidTgts || '') ? 'creature' : 'any' }); break;
      case 'Pump': case 'PumpAll': out.push({ t:'pump' }); break;
      case 'Token': out.push({ t:'token' }); break;
      case 'Mana': out.push({ t:'ritual' }); break;
    }
    if (p.SubAbility) walk(F.sv(C, p.SubAbility), depth + 1);
    if (p.Choices) for (const c of p.Choices.split(',')) walk(F.sv(C, c.trim()), depth + 1);
  };
  if (d.rules.spellSA) walk(d.rules.spellSA);
  const etb = [];
  for (const T of C.T) if (/ChangesZone/.test(T.Mode) && /Battlefield/.test(T.Destination || '') && /Card\.Self/.test(T.ValidCard || '')){ const before = out.length; walk(F.sv(C, T.Execute)); etb.push(...out.splice(before)); }
  return (d._sum = { spell: out, etb });
}
const spellEffects = d => d.forge ? forgeSummary(d).spell : (d.rules.spell || []);
async function cast(p, card, fromCz, free = false){
  const d = def(card.name);
  { const why = castBlocked(p, card, fromCz); if (why){ if (!ai(p)) DS.toast(why); log(`🚫 ${p.name} can't cast ${d.name}`, p.i); return false; } }
  p.acted = (p.acted || 0) + 1;
  card.castFrom = fromCz ? 'Command' : zoneOf(p, card);
  if (card.altCost == null) card.altPaid = false;
  const cost = castCost(p, card, fromCz);
  let x = 0;
  CAST_FOR = { p, card };
  try {
  if (!free){
    // kicker / multikicker / buyback: optional extra costs
    const add = (a, b) => ({ g: a.g + b.g, col: [...a.col, ...b.col], hy: [...a.hy, ...b.hy], x: a.x });
    card.kicked = 0;
    for (const kc of d.rules.kicker || []){
      const k = parseCost(forgeCostToStr(kc)); if (!k || k.x) continue;
      const tot = add(cost, k); if (!planPayment(p, tot, (cost.x ? 0 : 0) - (p.floating || 0))) continue;
      if (ai(p) || await askYes(p, `Kick ${d.name} for ${kc}?`)){ Object.assign(cost, tot); card.kicked++; }
    }
    if (d.rules.multikicker){
      const k = parseCost(forgeCostToStr(d.rules.multikicker)); let n = 0, t = cost;
      while (k && n < 10 && planPayment(p, add(t, k), -(p.floating || 0))){ t = add(t, k); n++; }
      const pick = n ? (ai(p) ? n : await askNumber(`${d.name}: multikicker ${d.rules.multikicker} — how many times?`, 0, n, n)) : 0;
      for (let i = 0; i < pick; i++) Object.assign(cost, add(cost, k)); card.kicked += pick;
    }
    if (d.rules.offspring){ card.offspring = false; const k = parseCost(forgeCostToStr(d.rules.offspring)); if (k && planPayment(p, add(cost, k), -(p.floating || 0)) && (ai(p) || await askYes(p, `Offspring: pay ${d.rules.offspring} more for a 1/1 copy?`))){ Object.assign(cost, add(cost, k)); card.offspring = true; } }
    if (d.rules.teamwork){ card.teamwork = false; const pool = p.bf.filter(o => isCreature(o) && !o.tapped); const tot = pool.reduce((a, o) => a + Math.max(0, stats(o).p), 0);
      if (tot >= d.rules.teamwork && (ai(p) ? true : await askYes(p, `Teamwork: tap creatures with total power ${d.rules.teamwork}+?`))){ let sum = 0; for (const o of pool.sort((x, y) => stats(x).p - stats(y).p)){ if (sum >= d.rules.teamwork) break; o.tapped = true; sum += stats(o).p; } card.teamwork = true; log(`${p.name} uses teamwork`, p.i); } }
    // optional additional costs from statics (collect evidence, Defiler "pay 2 life")
    card.optPaid = false;
    for (const [S] of costStatics(p, card, 'OptionalCost')){
      const oc = String(S.Cost || ''); if (!oc || !extraOK(p, card, oc)) continue;
      const k = parseForgeCost(oc); if (!k) continue;
      const want = ai(p) ? (k.life ? p.life > 12 : true) : await askYes(p, `${d.name}: ${(S.Description || '').replace(/\(.*?\)/g, '').slice(0, 140)} Pay it?`);
      if (!want) continue;
      const paid = await payAbility(p, card, Object.assign({}, k, { mana: 0, colors: [] }), zoneOf(p, card)); if (!paid) continue;
      card.optPaid = true;
      if (S.ReduceColor){ const i = cost.col.indexOf(S.ReduceColor); if (i >= 0) cost.col.splice(i, 1); }
      log(`${p.name} pays the optional cost for ${d.name}`, p.i);
    }
    if (d.rules.buyback && !card.after){
      const k = parseCost(forgeCostToStr(d.rules.buyback));
      if (k && planPayment(p, add(cost, k), -(p.floating || 0)) && (ai(p) ? poolSize(p) >= 6 : await askYes(p, `Pay buyback ${d.rules.buyback} to return ${d.name} to your hand?`))){ Object.assign(cost, add(cost, k)); card.after = 'hand'; }
    }
    if (card.kicked) log(`${p.name} kicks ${d.name}${card.kicked > 1 ? ' ×' + card.kicked : ''}`, p.i);
    // more optional extras: entwine, escalate, squad, replicate, strive
    const optMana = async (str, q) => { const k = parseCost(forgeCostToStr(str)); if (!k) return false; const tot = add(cost, k); if (!planPayment(p, tot, -(p.floating || 0))) return false; if (!(ai(p) ? poolSize(p) >= tot.g + tot.col.length + 2 : await askYes(p, q))) return false; Object.assign(cost, tot); return true; };
    if (d.rules.entwine && await optMana(d.rules.entwine, `Entwine ${d.name} for ${d.rules.entwine}? (choose all modes)`)) card.entwined = true;
    if (d.rules.escalate){ card.escalated = 0; while (card.escalated < 3 && await optMana(d.rules.escalate, `Escalate: pay ${d.rules.escalate} for another mode?`)) card.escalated++; }
    if (d.rules.squad){ card.squad = 0; while (card.squad < 5 && await optMana(d.rules.squad, `Squad: pay ${d.rules.squad} for a token copy?`)) card.squad++; }
    if (d.rules.replicate){ card.replicated = 0; while (card.replicated < 5 && await optMana(d.rules.replicate, `Replicate: pay ${d.rules.replicate} for a copy?`)) card.replicated++; }
    if (d.rules.strive){ card.striveMax = 1; while (card.striveMax < 5 && await optMana(d.rules.strive, `Strive: pay ${d.rules.strive} for another target?`)) card.striveMax++; }
    if (d.rules.flashSac && !myTurnMain(p)) card.sacEnd = true;
    if (d.rules.altAdd){ const ok = d.rules.altAdd.map(x => ({ x, k: parseForgeCost(/^\d+$|^[WUBRG ]+$/.test(x) ? x : x) })).filter(o => o.k && (o.k.mana || o.k.colors.length ? planPayment(p, add(cost, parseCost(forgeCostToStr(manaPart(o.x)))), -(p.floating || 0)) : true) && (!o.k.blight || p.bf.some(isCreature)) && (!o.k.sacOther || p.bf.some(q => FR.valid(o.k.sacOther.valid, q, { p, remembered: [] }))) && (!o.k.discardValid || p.hand.length > 1));
      if (!ok.length) return false;
      const pick = ok.length === 1 || ai(p) ? ok[ok.length - 1] : ok[await askOption(p, `${d.name}: choose an additional cost`, ok.map(o => o.x))];
      const mp = manaPart(pick.x); if (mp) Object.assign(cost, add(cost, parseCost(forgeCostToStr(mp)))); else card.altExtra = [card.altExtra, pick.x].filter(Boolean).join(' '); }
    if ((d.sub || []).includes('Arcane')) for (const sc of p.hand.filter(h => h !== card && def(h.name).rules.splice)){ const sp = def(sc.name).rules.splice; const k = parseCost(forgeCostToStr(sp.cost)); if (k && planPayment(p, add(cost, k), -(p.floating || 0)) && (ai(p) || await askYes(p, `Splice ${nm(sc.name)} onto ${d.name} for ${sp.cost}?`))){ Object.assign(cost, add(cost, k)); (card.spliced ||= []).push(sc.name); log(`${p.name} splices ${nm(sc.name)}`, p.i); } }
    if (d.rules.flashCost && !(myTurnMain(p)) && !card.altCost){ const k = parseCost(forgeCostToStr(d.rules.flashCost)); if (k) Object.assign(cost, add(cost, k)); }
    if (cost.x){
      const base = planPayment(p, cost, 0); if (!base) return false;
      const spare = poolSize(p) - (base.reduce((a, s) => a + s.n, 0));
      x = ai(p) ? spare : await askNumber(`${d.name}: choose X`, 0, spare, spare);
    }
    const plan = planPayment(p, cost, x * cost.x - (p.floating || 0));
    if (!plan) return false;
    pay(p, plan); p.floating = 0; card.phyLife = p.lastPhyLife || 0;
    if (card.altExtra){ const k = parseForgeCost(card.altExtra); if (k){ k.mana = 0; k.colors = []; await payAbility(p, card, k, 'Hand'); } }
  }
  } finally { CAST_FOR = null; }
  if (card.emergeSac){ if (findPerm(card.emergeSac.uid)) toGrave(card.emergeSac, 'is sacrificed (emerge)', true); delete card.emergeSac; }
  // casualty, bargain, conspire: optional extra costs paid with permanents; gift: promise a gift
  if (!free && d.rules.casualty){ const pool = p.bf.filter(o => isCreature(o) && stats(o).p >= d.rules.casualty); const t = pool.length ? (ai(p) ? pool.filter(o => def(o.name).token).sort((a, b) => threat(a) - threat(b))[0] : (await askTarget(p, pool, [], `Casualty ${d.rules.casualty}: sacrifice a creature to copy ${d.name}?`, true))?.perm) : null; if (t){ toGrave(t, 'is sacrificed (casualty)', true); card.casualty = true; } }
  if (!free && d.rules.bargain){ const pool = p.bf.filter(o => def(o.name).artifact || def(o.name).enchantment || def(o.name).token); const t = pool.length ? (ai(p) ? pool.filter(o => def(o.name).token).sort((a, b) => threat(a) - threat(b))[0] : (await askTarget(p, pool, [], `Bargain: sacrifice an artifact, enchantment or token?`, true))?.perm) : null; if (t){ toGrave(t, 'is sacrificed (bargain)', true); card.bargained = true; } }
  if (!free && d.rules.conspire){ const pool = p.bf.filter(o => isCreature(o) && !o.tapped && (def(o.name).colors || []).some(x => (d.colors || []).includes(x))); if (pool.length >= 2 && (ai(p) || await askYes(p, `Conspire: tap two creatures sharing a color to copy ${d.name}?`))){ pool.slice(0, 2).forEach(o => o.tapped = true); card.conspired = true; } }
  if (d.rules.gift && !card.copy){ const foes = opps(p); const give = ai(p) ? RNG.coin() : await askYes(p, `Promise a gift to an opponent for ${d.name}'s bonus?`); if (give && foes.length){ const q = ai(p) ? foes.sort((a, b) => a.bf.length - b.bf.length)[0] : ((await askTarget(p, [], foes, 'Promise the gift to', false))?.player || foes[0]); card.giftTo = q.i; log(`${p.name} promises a gift to ${q.name}`, p.i); event('gift', { player: p, to: q }); } }
  if (fromCz){ p.cz = p.cz.filter(c => c !== card); p.casts[card.name] = (p.casts[card.name] || 0) + 1; }
  card.fromHand = p.hand.includes(card) && !free;
  if (fromCz){} else { const i = p.hand.indexOf(card); if (i >= 0) p.hand.splice(i, 1); else { const j = p.ex.indexOf(card); if (j >= 0){ p.ex.splice(j, 1); delete card.onAdventure; } else { const g = p.gy.indexOf(card); if (g >= 0) p.gy.splice(g, 1); } } }
  log(`${p.name} casts ${d.name}${fromCz ? ' from the command zone' : typeof free === 'string' ? ` (${free})` : free ? ' for free' : ''}`, p.i);
  if (ai(p) && !G.fast) await spotlight(p, card.name, fromCz ? 'casts from the command zone' : 'casts');
  await uiTick();
  for (const m of p.bf) queueTriggers(p, m, 'castSpell', card);
  for (const q of opps(p)) for (const m of q.bf) queueTriggers(q, m, 'oppCast', card);
  G.castThisTurn = (G.castThisTurn || 0) + 1; if (p.i === G.active) G.activeCasts = (G.activeCasts || 0) + 1;
  card.x = x; card.caster = p.i;
  (G.stack ||= []).push(card);
  event('cast', { card, player: p });
  // increment: a creature gets a counter if you spent more mana than its power or toughness
  for (const o of p.bf) if (def(o.name).rules.increment){ const s0 = stats(o), spent = d.mv || 0; if (spent > s0.p || spent > s0.t) addCounter(o, 'P1P1', 1); }
  if (d.rules.gravestorm){ const n = G.diedThisTurn || 0; for (let i = 0; i < n; i++) await E.copySpell(p, card); }
  if (d.rules.demonstrate && (ai(p) || await askYes(p, `Demonstrate ${d.name}? (You copy it, and an opponent copies it too.)`))){ await E.copySpell(p, card); const o = opps(p).sort((a, b) => a.bf.length - b.bf.length)[0]; if (o) await E.copySpell(o, card); }
  if (d.rules.ripple){ const top = p.lib.splice(0, d.rules.ripple); const same = top.filter(c => def(c.name).name === d.name); for (const c of same) await cast(p, c, false, 'ripple'); p.lib.push(...top.filter(c => !same.includes(c))); }
  if (d.rules.epic){ p.epic = (p.epic || []).concat([card.name.split('§')[0]]); log(`${p.name} can't cast spells for the rest of the game (epic)`, p.i); }
  // extort: each permanent with extort lets you pay {W/B}: drain 1
  for (const o of p.bf.slice()){ const n = def(o.name).rules.extort || 0; for (let i = 0; i < n; i++){ const plan = planPayment(p, { g: 0, col: [], hy: [['W', 'B']], x: 0 }, 0); if (!plan) break; if (ai(p) ? poolSize(p) >= 3 : await askYes(p, `Extort (${nm(o.name)}): pay {W/B} to drain each opponent for 1?`)){ pay(p, plan); let t = 0; for (const q of opps(p)){ loseLife(q, 1); t++; } gainLife(p, t); log(`${p.name} extorts for ${t}`, p.i); } else break; } }
  p.castTurn = (p.castTurn || 0) + 1;
  for (let i = 0; i < (card.replicated || 0); i++) await E.copySpell(p, card);
  if (card.casualty) await E.copySpell(p, card);
  if (card.conspired) await E.copySpell(p, card);
  if (card.giftTo != null){ const gsa = F.sv(d.forge, 'GiftAbility'); if (gsa) await FR.run(gsa, { C: d.forge, src: card, srcPerm: null, p, remembered: [], chosen: {} }); }
  // storm: a copy for each spell cast before it this turn
  if (d.rules.storm){ const n = Math.max(0, (G.castThisTurn || 1) - 1); if (n) log(`⛈️ Storm ×${n}`, p.i); for (let i = 0; i < n; i++) await E.copySpell(p, card); }
  // cascade: exile until a cheaper nonland card, cast it free
  for (let k = 0; k < (d.rules.cascade || 0); k++){
    const exiled = []; let hit = null;
    while (p.lib.length){ const c = p.lib.shift(); const cd = def(c.name); if (!cd.land && (cd.mv || 0) < (d.mv || 0)){ hit = c; break; } exiled.push(c); }
    log(`🌊 ${p.name} cascades${hit ? ` into ${nm(hit.name)}` : ' (nothing found)'}`, p.i);
    if (hit){ p.ex.push(hit); if (ai(p) || await askYes(p, `Cascade: cast ${nm(hit.name)} for free?`)) await cast(p, hit, false, 'cascade'); else exiled.push(p.ex.splice(p.ex.indexOf(hit), 1)[0]); }
    p.lib.push(...RNG.shuffle(exiled));
  }
  if (!d.creature) for (const m of p.bf) if (has(m, 'prowess')) m.eot.push({ p: 1, tg: 1, kw: [] });
  // "whenever you cast…" triggers resolve before the spell does
  await runTriggers();
  const gone = () => G.players.some(q => [q.hand, q.gy, q.ex, q.lib, q.cz].some(z => z.includes(card)));
  if (gone()){ G.stack = G.stack.filter(c => c !== card); log(`${d.name} left the stack`, p.i); return true; }
  // others may counter it
  // targets are chosen now, as it goes on the stack
  card.spell = true; card.targets = []; delete card.countered;
  const sctx = { C: d.forge, src: card, p, x, remembered: [], chosen: {} };
  if (!d.permanent && d.forge && d.rules.spellSA && FR){
    const ok = await FR.pretarget(d.rules.spellSA, sctx);
    if (!ok) card.countered = true;
    card.targets = sctx.pre ? [...sctx.pre.values()].flat() : [];
    if (card.targets.length) draw_();
  }
  if (!card.countered && !d.rules.splitSecond) await priorityRound(p, card, `${p.name === 'You' ? 'You cast' : p.name + ' casts'} ${d.name}`);
  const wasCountered = !!card.countered;
  if (!wasCountered && gone()){ G.stack = G.stack.filter(c => c !== card); log(`${d.name} left the stack`, p.i); return true; }
  if (wasCountered){ delete card.countered; G.stack = G.stack.filter(c => c !== card); if (fromCz) p.cz.push(card); else if (card.after === 'exile'){ delete card.after; p.ex.push(card); } else if (!d.token){ delete card.after; toGy(p, card); } await runTriggers(); return true; }
  G.stack = G.stack.filter(c => c !== card);
  if (!d.forge && (!d.permanent || d.rules.unknown.some(l => /^(when(ever)? ~ enters|as ~ enters|~ enters|when you cast)/i.test(l)))) await askUnknown(p, d, 'cast');
  if (d.forge && !d.permanent && d.rules.unknown.length) await askUnknown(p, d, 'cast');
  if (d.permanent){
    const m = enterBattlefield(p, card, { from: fromCz ? 'Command' : 'Hand' });
    if (m.bestowPending){ delete m.bestowPending; const pool = allPerms().filter(o => o !== m && isCreature(o)); const t = pool.length ? (ai(p) ? pool.filter(o => o.ctrl === p.i).sort((a, b) => threat(b) - threat(a))[0] || pool[0] : (await askTarget(p, pool, [], `Bestow ${d.name} on which creature?`, false))?.perm || pool[0]) : null; if (t){ m.bestowed = true; m.attachedTo = t.uid; log(`${d.name} is bestowed on ${nm(t.name)}`, p.i); } }
    if (d.forge){
      let att = d.rules.spellSA && d.rules.spellSA.api === 'Attach' ? d.rules.spellSA : null;
      const ench = (d.forge.K.find(k => k.startsWith('Enchant:')) || '').split(':')[1];
      if (!att && d.aura && ench && !/Player|Opponent/.test(ench)) att = { kind:'SP', api:'Attach', p: { ValidTgts: ench, AILogic: d.forge.svars.AttachAILogic || 'Pump' }, raw:'aura' };
      if (att){
        await FR.run(att, { C: d.forge, src: m, srcPerm: m, p, x, remembered: [], chosen: {} });
        if (d.aura && findPerm(m.uid) && !findPerm(m.uid).attachedTo) toGrave(m, 'has nothing to enchant', true);
      }
    } else {
      if (d.aura){ const t = await pickPermTarget(p, { types:['creature'], ctrl: d.rules.attach?.pacify ? 'opp' : 'any', not:[], target:true }, `${d.name}: enchant which creature?`, d.rules.attach?.pacify ? 'enemy' : 'friend'); if (t) m.attachedTo = t.uid; else toGrave(m, 'has nothing to enchant'); }
      queueTriggers(p, m, 'etb');
      for (const o of p.bf) if (o !== m) queueTriggers(p, o, 'allyEnter', m);
      if (d.land) for (const o of p.bf) queueTriggers(p, o, 'landfall');
    }
  } else if (d.forge){
    if (d.rules.spellSA){ if (FR.fizzles(sctx)) log(`${d.name} does nothing — its targets are gone`, p.i); else await FR.run(d.rules.spellSA, sctx); }
    if (card.fused){ const base = def(card.name.split('§')[0]).forge; const other = card.name.includes('§1') ? base.faces[0] : base.faces[1]; const sa = other && (other.A || []).find(x => x && x.kind === 'SP'); if (sa){ log(`${p.name} resolves the other half (fuse)`, p.i); await FR.run(sa, { C: Object.assign({}, other, { svars: Object.assign({}, base.svars, other.svars) }), src: card, p, x, remembered: [], chosen: {} }); } delete card.fused; }
    for (const sn of card.spliced || []){ const sd = def(sn); if (sd.rules.spellSA) await FR.run(sd.rules.spellSA, { C: sd.forge, src: card, p, x, remembered: [], chosen: {} }); }
    delete card.spliced;
    if (card.awaken){ const pool = p.bf.filter(o => def(o.name).land); const t = pool.length ? (ai(p) ? pool[pool.length - 1] : ((await askTarget(p, pool, [], `Awaken ${card.awaken}: choose a land you control`, false))?.perm || pool[0])) : null; if (t){ t.perm = [...(t.perm || []), { creature: true, setP: 0, setT: 0, p: 0, tg: 0, kw: ['haste'] }]; addCounter(t, 'P1P1', card.awaken); log(`${nm(t.name)} awakens`, p.i); } delete card.awaken; }
    if (!G.players.some(q => [q.hand, q.ex, q.lib, q.gy].some(z => z.includes(card)))){
      const kind = card.name.includes('§1') ? altKind(card.name) : null;
      if (d.rules.cipher && !card.copy){ const pool = p.bf.filter(isCreature); const t = pool.length ? (ai(p) ? pool.sort((a, b) => threat(b) - threat(a))[0] : (await askTarget(p, pool, [], `Cipher: encode ${d.name} on a creature?`, true))?.perm) : null; if (t){ card.name = card.name.split('§')[0]; p.ex.push(card); (t.ciphered ||= []).push(card.name); log(`${d.name} is encoded on ${nm(t.name)}`, p.i); } else toGy(p, card); }
      else if (d.rules.paradigm && !card.copy){ card.name = card.name.split('§')[0]; p.ex.push(card); (p.paradigms ||= []).push(card.name); log(`${d.name} becomes a paradigm`, p.i); }
      else if (d.rules.rebound && card.fromHand && !card.after){ card.name = card.name.split('§')[0]; card.rebound = true; p.ex.push(card); log(`${nm(card.name)} is exiled (rebound)`, p.i); }
      else if (card.after === 'exile'){ delete card.after; card.name = card.name.split('§')[0]; p.ex.push(card); }
      else if (card.after === 'hand'){ delete card.after; card.name = card.name.split('§')[0]; p.hand.push(card); log(`${nm(card.name)} returns to ${p.name}'s hand (buyback)`, p.i); }
      else if (kind === 'Adventure'){ card.name = card.name.split('§')[0]; card.onAdventure = true; p.ex.push(card); log(`${nm(card.name)} goes on an adventure`, p.i); }
      else if (kind === 'Omen'){ card.name = card.name.split('§')[0]; p.lib.push(card); shuffle(p.lib); log(`${nm(card.name)} is shuffled into ${p.name}'s library`, p.i); }
      else toGy(p, card);
    }
  } else {
    let effects = d.rules.spell;
    if (d.rules.modes) effects = await chooseMode(p, d.name, d.rules.modes) || [];
    await resolve(p, effects.filter(e => e.t !== 'counter'), null, { name: d.name, x });
    p.gy.push(card);
  }
  await runTriggers();
  checkState();
  return true;
}
const castFree = (p, card) => cast(p, card, false, true);
// is this card a counterspell that can hit that spell?
function counterFor(c, spell, q){
  const cd = def(c.name);
  if (cd.forge){
    const sa = cd.rules.spellSA; if (!sa || sa.api !== 'Counter') return false;
    return FR.valid(sa.p.ValidTgts || 'Card', spell, { C: cd.forge, src: c, p: q, remembered: [] });
  }
  const e = (cd.rules.spell || []).find(e => e.t === 'counter'); if (!e) return false;
  const d = def(spell.name), k = e.kind;
  return k === 'any' || k === '' || (k.includes('noncreature') ? !d.creature : k.includes('creature') ? d.creature : true);
}
// Counterspells: bots counter big threats or things aimed at them; you get asked if you hold one
async function offerCounter(caster, card){
  const d = def(card.name);
  if (d.rules.splitSecond) return false;
  // "this spell can't be countered" (on the card itself or from another permanent)
  if (d.forge && d.forge.R.some(R => R.Event === 'Counter' && /Card\.Self|^Self$/.test(R.ValidCard || '') && R.Layer === 'CantHappen')) return false;
  if (FR && FR.replace('Counter', { card }).cancel) return false;
  const sum = spellEffects(d);
  const order = []; for (let k = 1; k <= G.players.length; k++){ const q = G.players[(caster.i + k) % G.players.length]; if (q !== caster && !q.lost) order.push(q); }
  for (const q of order){
    if (card.countered || G.over) return !!card.countered;
    // you: a real chance to respond with any instant, flash spell or ability
    if (!ai(q) && !G.autopilot){
      if (!canRespond(q)) continue;
      UI.prompt = `${caster.name} is casting ${d.name} — respond with an instant or ability, or Pass.`;
      UI.respondTo = card;
      await asSelf(q, () => waitFor('instant'));
      UI.respondTo = null;
      if (card.countered) return true;
      continue;
    }
    // bots: counter big threats, or answer with instant-speed plays
    await botRespond(q, caster, card);
    if (card.countered) return true;
    const counters = q.hand.filter(c => counterFor(c, card, q) && canCast(q, c, false));
    if (!counters.length) continue;
    let use = null;
    if (ai(q)){
      const scary = d.mv >= 5 || caster.cmdNames.includes(card.name) || sum.some(e => (e.t === 'destroy' || e.t === 'exile') && e.all) || sum.some(e => e.t === 'tutor');
      if (scary && (caster === archenemy(q) || d.mv >= 6)) use = counters[0];
    } else {
      use = await askYesCard(q, counters, `${caster.name} is casting ${d.name}. Counter it?`, card);
    }
    if (use){
      const cost = castCost(q, use, false); pay(q, planPayment(q, cost, 0)); q.hand.splice(q.hand.indexOf(use), 1); q.gy.push(use);
      log(`🛑 ${q.name} counters ${d.name} with ${nm(use.name)}`, q.i);
      event('countered', { card, player: caster });
      const ud = def(use.name);
      if (ud.forge && ud.rules.spellSA?.p.SubAbility) await FR.run(F.sv(ud.forge, ud.rules.spellSA.p.SubAbility), { C: ud.forge, src: use, p: q, remembered: [], chosen: {}, parentTgts: [card], tgts: [] });
      return true;
    }
  }
  return false;
}
// Cycling: pay, discard this card, draw a card (type-cycling searches instead)
async function cycleCard(p, card){
  const d = def(card.name), cy = d.rules.cycling; if (!cy) return false;
  const c = parseForgeCost(cy.cost); if (!c) return false;
  const plan = planPayment(p, { g: c.mana, col: c.colors, hy: [], x: 0 }, 0); if (!plan) return false;
  if (c.life && p.life <= c.life) return false;
  if (c.life && FR && FR.staticOn('CantPayLife', (S, c2) => (!S.ValidPlayer || S.ValidPlayer === 'Player' || (S.ValidPlayer === 'You' ? c2.p === p : c2.p !== p)))) return false;
  pay(p, plan); if (c.life) p.life -= c.life;
  p.hand.splice(p.hand.indexOf(card), 1); toGy(p, card);
  log(`${p.name} cycles ${d.name}`, p.i);
  if (cy.type){ const want = cy.type === 'Basic' ? 'Land.Basic' : cy.type; const pool = p.lib.filter(x => FR.valid(want, x, { p, remembered: [] })); const pick = ai(p) ? pool[0] : await askCard(p, pool, `Search for a ${cy.type}`, true); if (pick){ p.lib.splice(p.lib.indexOf(pick), 1); p.hand.push(pick); } shuffle(p.lib); }
  else await drawAsk(p, 1);
  event('cycled', { card, player: p });
  await runTriggers();
  return true;
}
async function playLand(p, card){
  p.hand.splice(p.hand.indexOf(card), 1);
  const m = enterBattlefield(p, card, { from: 'Hand', played: true });
  p.landsPlayed++;
  log(`${p.name} plays ${nm(card.name)}`, p.i);
  queueTriggers(p, m, 'etb');
  for (const o of p.bf) queueTriggers(p, o, 'landfall');
  if (!def(card.name).forge && def(card.name).rules.unknown.some(l => /^(when(ever)? ~ enters|as ~ enters|~ enters)/i.test(l))) await askUnknown(p, def(card.name), 'land');
  await runTriggers();
}
const landsAllowed = p => (FR && FR.staticOn('CantPlayLand', (S, ctx) => !S.Player && !S.ValidPlayer || FR.valid(String(S.Player || S.ValidPlayer).replace(/^You$/, 'Player.You').replace(/^Opponent$/, 'Player.Opponent'), p, ctx))) ? 0 : 1 + p.extraLands + p.bf.filter(m => def(m.name).rules.extraLand).length;

/* ---------------------------------------------------------------------
   Combat
   --------------------------------------------------------------------- */

/* ---- combat statics ---- */
// can attack / tap as though it had haste
const attackHaste = m => !!FR && FR.staticsOf('CanAttackIfHaste').some(([S, ctx]) => (!S.ValidCard || FR.valid(S.ValidCard, m, ctx)) && (!S.ValidTarget || m.ctrl === ctx.p.i));
const abilityHaste = m => FR && FR.staticsOf('ActivateAbilityAsIfHaste').some(([S, ctx]) => !S.ValidCard || FR.valid(S.ValidCard, m, ctx));
const notSick = (m, forAbility) => !isCreature(m) || !m.sick || has(m, 'haste') || (forAbility ? abilityHaste(m) : attackHaste(m));
// crew/saddle power (Cloudspire Captain: "as though its power were 2 greater")
function tapPower(o, kind){
  let pw = stats(o).p;
  if (FR) for (const [S, ctx] of FR.staticsOf('TapPowerValue')) if ((!S.ValidCard || FR.valid(S.ValidCard, o, ctx)) && (!S.ValidSA || new RegExp(kind, 'i').test(S.ValidSA))) pw += +S.Value || 0;
  return pw;
}
// pay a mana tax, or don't: returns true if paid
async function payTax(p, n, why){
  if (n <= 0) return true;
  const plan = planPayment(p, { g: n, col: [], hy: [], x: 0 }, -(p.floating || 0));
  if (!plan) return false;
  if (!ai(p) && !(await asSelf(p, () => askYes(p, `${why} — pay {${n}}?`)))) return false;
  pay(p, plan); return true;
}
function attackTax(m, defender){
  let n = 0;
  if (!FR) return 0;
  for (const [S, ctx] of FR.staticsOf('CantAttackUnless')){
    if (S.ValidCard && !FR.valid(S.ValidCard, m, ctx)) continue;
    if (S.Target){ const ok = S.Target.split(',').some(t => t === 'You' ? defender === ctx.p : /^Player/.test(t) ? true : false); if (!ok) continue; }
    n += FR.amount(S.Cost || '0', Object.assign({}, ctx, { trig: { attacker: m } }));
  }
  return n;
}
function blockTax(b, a){
  let n = 0;
  if (!FR) return 0;
  for (const [S, ctx] of FR.staticsOf('CantBlockUnless')){
    if (S.ValidCard && !FR.valid(S.ValidCard, b, ctx)) continue;
    if (S.Attacker && !FR.valid(S.Attacker, a, ctx)) continue;
    n += FR.amount(S.Cost || '0', ctx);
  }
  return n;
}
function maxCount(mode, key, defender){
  let n = Infinity;
  if (FR) for (const [S, ctx] of FR.staticsOf(mode)){ if (S.ValidDefender === 'You' && defender && defender !== ctx.p) continue; n = Math.min(n, +S[key] || Infinity); }
  return n;
}
function blockerLimits(a){
  let min = 0, max = Infinity;
  if (FR) for (const [S, ctx] of FR.staticsOf('MinMaxBlocker')) if (!S.ValidCard || FR.valid(S.ValidCard, a, ctx)){ if (S.Min) min = Math.max(min, +S.Min); if (S.Max) max = Math.min(max, +S.Max); }
  return { min, max };
}
const asUnblocked = a => FR && FR.staticsOf('AssignCombatDamageAsUnblocked').some(([S, ctx]) => !S.ValidCard || FR.valid(S.ValidCard, a, ctx));
function canAttack(m){
  const s = stats(m);
  if (def(m.name).rules.cantAttackOrBlock) return false;
  return isCreature(m) && !m.tapped && (!m.sick || s.kw.has('haste') || attackHaste(m)) && (!s.kw.has('defender') || s.kw.has('canattackdefender')) && !s.kw.has('pacified') && !s.kw.has('cantattack') && (s.p > 0 || s.kw.has('dmgbytoughness'));
}
function canBlock(b, a){
  const sb = stats(b), sa = stats(a);
  if ((b.tapped && !(FR && FR.staticOn('BlockTapped', (S, c2) => FR.valid(S.ValidCard || 'Creature', b, c2)))) || !isCreature(b) || sb.kw.has('pacified') || sb.kw.has('cantblock')) return false;
  if (b.unleashed && (b.ctr || 0) > 0) return false;
  if (def(b.name).rules.cantAttackOrBlock) return false;
  if (def(b.name).rules.decayed) return false;
  if (sa.kw.has('unblockable')) return false;
  if (isBearer(a) && (ctrlOf(a).ring.level >= 1) && sb.p > sa.p) return false;   // the Ring: can't be blocked by greater power
  const ra = def(a.name).rules, rb = def(b.name).rules;
  const canIf = mode => FR && FR.staticsOf(mode).some(([S, ctx]) => (!S.ValidBlocker || FR.valid(S.ValidBlocker, b, ctx)) && (!S.ValidAttacker || FR.valid(S.ValidAttacker, a, ctx)));
  if (ra.shadow && !rb.shadow && !canIf('CanBlockIfShadow')) return false;
  if (rb.shadow && !ra.shadow) return false;
  if (ra.horsemanship && !rb.horsemanship) return false;
  if (ra.skulk && sb.p > sa.p) return false;
  if (ra.landwalk && !(FR && FR.staticsOf('IgnoreLandWalk').some(([S, ctx]) => (!S.ValidKeyword || S.ValidKeyword === 'Landwalk:' + ra.landwalk || S.ValidKeyword === ra.landwalk + 'walk') && (!S.ValidBlocker || FR.valid(S.ValidBlocker, b, ctx)))) && ra.landwalk){ const lw = ra.landwalk, basics = ['Plains','Island','Swamp','Mountain','Forest','Desert']; if (ctrlOf(b).bf.some(l => def(l.name).land && (basics.includes(lw) ? (def(l.name).sub || []).includes(lw) : FR.valid(lw.includes('.') ? lw : 'Land.' + lw, l, { p: ctrlOf(b), remembered: [] })))) return false; }
  if (a.mustBeBlockedBy && a.mustBeBlockedBy.turn === G.turn) {}
  if (sa.kw.has('flying') && !sb.kw.has('flying') && !sb.kw.has('reach') && !canIf('CanBlockIfReach')) return false;
  if ((sa.kw.has('fear') || sa.kw.has('intimidate')) && !def(b.name).artifact && !def(b.name).ci.includes('B') && !(sa.kw.has('intimidate') && def(b.name).ci.some(c => def(a.name).ci.includes(c)))) return false;
  if (FR && !FR.blockAllowed(a, b)) return false;
  if (FR && FR.protectedFrom(a, b)) return false;
  return true;
}
// one combat: attackers = [{ m, to: playerIndex }]

/* ---- banding (702.22) ----
   Attacking: creatures with banding plus up to one without can attack as a band. If any of them is
   blocked, the whole band is blocked by those creatures, and the ATTACKING player divides the
   blockers' damage among the band as they like.
   Blocking: if a creature with banding blocks an attacker, the DEFENDING player divides that
   attacker's damage among its blockers as they like (with trample, lethal to each blocker first). */
const hasBanding = m => has(m, 'banding') || !!def(m.name).rules.banding;
const bandsWithType = m => def(m.name).rules.bandsWith || null;
const isType = (m, t) => new RegExp('\\b' + t.replace(/s$/, '') + 's?\\b', 'i').test(def(m.name).type || '');
async function formBands(p, attackers){
  const bands = [];
  const byTo = {}; attackers.forEach(a => (byTo[a.to] ||= []).push(a));
  for (const [to, list] of Object.entries(byTo)){
    const full = list.filter(a => hasBanding(a.m));
    let band = [];
    if (full.length){
      const rest = list.filter(a => !full.includes(a));
      if (full.length + rest.length < 2) continue;
      let extra = null;
      if (rest.length){
        if (ai(p)) extra = rest.slice().sort((x, y) => threat(y.m) - threat(x.m))[0];
        else { const c = await askCard(p, rest.map(a => a.m), `Banding: add one creature without banding to the band attacking ${P(+to).name}?`, true); extra = c ? rest.find(a => a.m === c) : null; }
      }
      band = extra ? [...full, extra] : full;
      if (band.length < 2) continue;
      if (!ai(p) && !(await askYes(p, `Attack as a band: ${band.map(a => nm(a.m.name)).join(', ')}? (If one is blocked they're all blocked, and you split the blockers' damage.)`))) continue;
    } else {
      // "bands with other <type>": those creatures band with others of that type
      const bw = list.filter(a => bandsWithType(a.m));
      if (!bw.length) continue;
      const t = bandsWithType(bw[0].m);
      band = list.filter(a => bandsWithType(a.m) === t || isType(a.m, t));
      if (band.length < 2) continue;
      if (!ai(p) && !(await askYes(p, `Attack as a band: ${band.map(a => nm(a.m.name)).join(', ')}?`))) continue;
    }
    const id = 'band' + uid();
    for (const a of band){ a.band = id; a.m.band = id; }
    bands.push(band);
    log(`🤝 ${band.map(a => nm(a.m.name)).join(' + ')} attack as a band`, p.i);
  }
  return bands;
}
// the blockers decide damage assignment when one of them has banding
function bandBlocked(bl){
  if (bl.some(hasBanding)) return true;
  const bw = bl.find(b => bandsWithType(b)); return !!bw && bl.some(o => o !== bw && isType(o, bandsWithType(bw)));
}
// chooser splits `dmg` among `targets` (their own creatures); returns [[creature, amount], ...] and the rest for the player
async function splitDamage(chooser, dmg, targets, srcName, opts = {}){
  const live = targets.filter(t => findPerm(t.uid));
  if (!live.length || dmg <= 0) return { plan: [], rest: dmg };
  const rem = t => opts.deathtouch ? 1 : Math.max(0, stats(t).t - t.dmg);
  let pool = dmg; const plan = new Map();
  if (opts.lethalFirst){ for (const t of live){ const k = Math.min(pool, rem(t)); if (k > 0){ plan.set(t, k); pool -= k; } } if (pool > 0) return { plan: [...plan], rest: pool }; }
  if (live.length === 1){ plan.set(live[0], (plan.get(live[0]) || 0) + pool); return { plan: [...plan], rest: 0 }; }
  if (opts.lethalFirst && pool === 0) return { plan: [...plan], rest: 0 };
  if (ai(chooser)){
    const tough = t => has(t, 'indestructible') ? Infinity : rem(t) - (plan.get(t) || 0);
    const safe = live.filter(t => tough(t) > pool).sort((a, b) => tough(b) - tough(a))[0];
    if (safe && !opts.deathtouch) plan.set(safe, (plan.get(safe) || 0) + pool);
    else if (!opts.deathtouch && live.reduce((a, t) => a + Math.max(0, tough(t) - 1), 0) >= pool){
      for (const t of live.slice().sort((a, b) => tough(b) - tough(a))){ const k = Math.min(pool, Math.max(0, tough(t) - 1)); if (k){ plan.set(t, (plan.get(t) || 0) + k); pool -= k; } }
    } else { const cheap = live.slice().sort((a, b) => (has(a, 'indestructible') ? -99 : threat(a)) - (has(b, 'indestructible') ? -99 : threat(b)))[0]; plan.set(cheap, (plan.get(cheap) || 0) + pool); }
    return { plan: [...plan], rest: 0 };
  }
  const labels = [...live.map(t => `All ${pool} to ${nm(t.name)} (${stats(t).p}/${stats(t).t}${t.dmg ? `, ${t.dmg} damage` : ''})`), 'Split it'];
  const i = await askOption(chooser, `Banding: you assign ${srcName}'s ${pool} damage`, labels);
  if (i < live.length){ plan.set(live[i], (plan.get(live[i]) || 0) + pool); return { plan: [...plan], rest: 0 }; }
  for (let k = 0; k < live.length && pool > 0; k++){
    const t = live[k], n = k === live.length - 1 ? pool : await askNumber(`${nm(t.name)} takes how much? (${pool} left)`, 0, pool, Math.min(pool, rem(t)));
    if (n > 0){ plan.set(t, (plan.get(t) || 0) + n); pool -= n; }
  }
  return { plan: [...plan], rest: 0 };
}
async function combat(p, attackers){
  if (!attackers.length) return;
  if (attackers.length === 1 && def(attackers[0].m.name).rules.notAlone?.attack){ log(`${nm(attackers[0].m.name)} can't attack alone`, p.i); return; }
  if (attackers.length > 1) for (const a of attackers.slice()) if (def(a.m.name).rules.onlyAlone){ attackers.splice(attackers.indexOf(a), 1); log(`${nm(a.m.name)} can only attack alone`, p.i); }
  for (const a of attackers.slice()){
    const u = def(a.m.name).rules.attackUnless; if (!u) continue;
    const others = attackers.filter(x => x !== a).map(x => x.m);
    const ok = /two other creatures/.test(u) ? others.length >= 2 : /greater power/.test(u) ? others.some(o => stats(o).p > stats(a.m).p) : /black or green/.test(u) ? others.some(o => (def(o.name).colors || def(o.name).ci).some(c => c === 'B' || c === 'G')) : true;
    if (!ok){ attackers.splice(attackers.indexOf(a), 1); log(`${nm(a.m.name)} can't attack without the right company`, p.i); }
  }
  if (!attackers.length) return;
  // "if one attacks, all of them attack if able" (Magnetic Web)
  if (FR) for (const [S, ctx] of FR.staticsOf('AttackRequirement')){
    if (!attackers.some(a => FR.valid(S.ValidAttacker || S.ValidCard, a.m, ctx))) continue;
    for (const o of p.bf) if (canAttack(o) && FR.valid(S.ValidCard, o, ctx) && !attackers.some(a => a.m === o)) attackers.push({ m: o, to: attackers[0].to });
  }
  // attack limits (Silent Arbiter, Crawlspace, Caverns of Despair)
  { const cap = maxCount('AttackRestrict', 'MaxAttackers', null);
    if (attackers.length > cap){ attackers.sort((x, y) => threat(y.m) - threat(x.m)).splice(cap); log(`Only ${cap} creature${cap === 1 ? '' : 's'} can attack`, p.i); }
    for (const to of [...new Set(attackers.map(a => a.to))]){ const c2 = maxCount('AttackRestrict', 'MaxAttackers', P(to)); const list = attackers.filter(a => a.to === to); if (list.length > c2) for (const a of list.sort((x, y) => threat(x.m) - threat(y.m)).slice(0, list.length - c2)) attackers.splice(attackers.indexOf(a), 1); } }
  // attack taxes (Ghostly Prison, Propaganda, Archangel of Tithes…)
  { const taxed = attackers.map(a => ({ a, n: attackTax(a.m, P(a.to)) })).filter(t => t.n > 0);
    if (taxed.length){
      const total = taxed.reduce((x, t) => x + t.n, 0);
      if (!ai(p) && planPayment(p, { g: total, col: [], hy: [], x: 0 }, -(p.floating || 0)) && await askYes(p, `Attack taxes: pay {${total}} for ${taxed.length} attacker${taxed.length > 1 ? 's' : ''}?`)) pay(p, planPayment(p, { g: total, col: [], hy: [], x: 0 }, -(p.floating || 0)));
      else for (const t of taxed.sort((x, y) => threat(y.a.m) - threat(x.a.m))){
        if (ai(p) ? !(await payTax(p, t.n, '')) : !(await payTax(p, t.n, `Attack tax for ${nm(t.a.m.name)}`))){ attackers.splice(attackers.indexOf(t.a), 1); log(`${nm(t.a.m.name)} doesn't attack (tax unpaid)`, p.i); }
      }
      if (!attackers.length) return;
    } }
  // optional costs as it attacks: exert (Glorybringer, Ahn-Crop Crasher…)
  for (const a of attackers){
    const C = def(a.m.name).forge; if (!C || !FR) continue;
    for (const S of C.S){
      if (S.Mode !== 'OptionalAttackCost' || !/Exert/.test(S.Cost || '')) continue;
      const ctx = { C, src: a.m, srcPerm: a.m, p, remembered: [], chosen: {} };
      if (!FR.condOK(S, ctx) || a.m.exerted === G.turn) continue;
      const payoff = !!S.Trigger || p.bf.some(o => (def(o.name).forge?.T || []).some(t => t.Mode === 'Exerted'));
      const yes = ai(p) ? payoff : await askYes(p, `${(S.Description || 'Exert it?').replace(/\(.*?\)/g, '').replace(/CARDNAME|NICKNAME/g, nm(a.m.name)).slice(0, 160)} Exert?`);
      if (!yes) continue;
      a.m.exerted = G.turn; a.m.exertSkip = true; log(`${nm(a.m.name)} is exerted`, p.i); event('exert', { card: a.m, player: p });
      if (S.Trigger){ const sa = F.sv(C, S.Trigger); if (sa) await FR.run(sa, ctx); }
    }
  }
  const bands = await formBands(p, attackers);
  { const tapped0 = [];
    for (const a of attackers) a.m.attackedTurn = G.turn;
    for (const a of attackers){ if (!has(a.m, 'vigilance') && !(FR && FR.staticOn('AttackVigilance', (S, c2) => FR.valid(S.ValidCard || 'Creature', a.m, c2)))){ if (!a.m.tapped) tapped0.push(a.m); a.m.tapped = true; } a.m.attacking = a.to; }
    if (tapped0.length) event('tapAll', { cards: tapped0, player: p }); }
  UI.atk = attackers.map(a => ({ u: a.m.uid, to: a.to })); UI.blk = [];
  if (ai(p) && !G.fast){ draw_(); await sleep(Math.max(500, (G.speed || 450) * 1.6)); }
  p.attackedTurn = true; G.attackersTurn = (G.attackersTurn || 0) + attackers.length;
  const byDef = {};
  attackers.forEach(a => (byDef[a.to] ||= []).push(a.m));
  log(`⚔️ ${p.name} attacks: ` + Object.entries(byDef).map(([to, ms]) => `${ms.map(m => def(m.name).name).join(', ')} → ${P(+to).name}`).join('; '), p.i);
  for (const a of attackers){ queueTriggers(p, a.m, 'attack'); event('attack', { card: a.m, player: p, defender: P(a.to) }); }
  // myriad and mobilize: tokens join the attack
  for (const a of attackers.slice()){
    const ra = def(a.m.name).rules;
    if (ra.myriad) for (const q of opps(p)) if (q.i !== a.to){ const t = enterBattlefield(p, { name: a.m.name }, { token: true, tapped: true }); t.attacking = q.i; t.exileAfterCombat = true; attackers.push({ m: t, to: q.i }); log(`${nm(a.m.name)} (myriad) attacks ${q.name}`, p.i); }
    if (ra.mobilize){ const ts = await FR.makeTokens('r_1_1_warrior', ra.mobilize, p, { p, remembered: [] }); for (const t of ts){ t.tapped = true; t.attacking = a.to; t.sacAtEnd = true; attackers.push({ m: t, to: a.to }); } }
    if (ra.firebending){ p.floating = (p.floating || 0) + ra.firebending; log(`🔥 Firebending: +${ra.firebending} mana this combat`, p.i); }
  }
  for (const a of attackers){
    const ra = def(a.m.name).rules, others = attackers.filter(x => x !== a);
    if (ra.battleCry) for (const o of others) o.m.eot.push({ p: 1, tg: 0, kw: [] });
    if (ra.melee){ const n = new Set(attackers.map(x => x.to)).size; a.m.eot.push({ p: n, tg: n, kw: [] }); }
    if (ra.training && others.some(o => stats(o.m).p > stats(a.m).p)){ addCounter(a.m, 'P1P1', 1); event('train', { card: a.m }); }
    if (ra.mentor){ const t = others.filter(o => stats(o.m).p < stats(a.m).p).sort((x, y) => threat(y.m) - threat(x.m))[0]; if (t){ addCounter(t.m, 'P1P1', 1); event('mentored', { card: t.m }); } }
    if (ra.dethrone){ const top = Math.max(...alive().map(q => q.life)); if (P(a.to).life >= top) addCounter(a.m, 'P1P1', 1); }
    if (ra.provoke){ const pool = P(a.to).bf.filter(o => isCreature(o)); const t = pool.sort((x, y) => threat(x) - threat(y))[0]; if (t){ t.tapped = false; t.mustBlock = { turn: G.turn, attacker: a.m.uid }; log(`${nm(a.m.name)} provokes ${nm(t.name)}`, p.i); } }
    if (ra.enlist){ const pool = p.bf.filter(o => isCreature(o) && !o.tapped && !o.sick && !attackers.some(x => x.m === o) && stats(o).p > 0); const t = pool.sort((x, y) => stats(y).p - stats(x).p)[0]; if (t && (ai(p) ? true : await askYes(p, `Enlist ${nm(t.name)} to add its power to ${nm(a.m.name)}?`))){ t.tapped = true; a.m.eot.push({ p: stats(t).p, tg: 0, kw: [] }); log(`${nm(a.m.name)} enlists ${nm(t.name)}`, p.i); event('enlist', { card: a.m, player: p }); } }
  }
  // exalted: a creature attacking alone gets +1/+1 for each exalted instance
  if (attackers.length === 1){ const n = p.bf.reduce((s, o) => s + (def(o.name).rules.exalted || 0), 0); if (n){ attackers[0].m.eot.push({ p: n, tg: n, kw: [] }); log(`Exalted +${n}/+${n}`, p.i); } }
  for (const a of attackers) if (isBearer(a.m) && p.ring.level >= 2){ await drawAsk(p, 1); const c = ai(p) ? p.hand.slice().sort((x, y) => discardValue(p, x) - discardValue(p, y))[0] : await askCard(p, p.hand, 'The Ring: discard a card', false); if (c){ p.hand.splice(p.hand.indexOf(c), 1); toGy(p, c); event('discard', { card: c, player: p }); } }
  event('attackers', { player: p, attackers: attackers.map(a => a.m), defender: P(attackers[0].to) });
  for (const m of p.bf) queueTriggers(p, m, 'teamAttack');
  await runTriggers();
  await uiTick(400);
  // blocks
  const blocks = new Map();   // attacker uid -> [blockers]
  for (const [to, ms] of Object.entries(byDef)){
    const q = P(+to); if (q.lost) continue;
    const live = ms.filter(m => findPerm(m.uid));
    const res = ai(q) ? botBlocks(q, live) : await askBlocks(q, live);
    // lure: all creatures able to block this one do so
    for (const a of live.filter(x => def(x.name).rules.lure)) for (const b of q.bf.filter(o => isCreature(o) && !o.tapped && canBlock(o, a))){ if ([...res.values()].some(l => l.includes(b))) continue; res.set(a.uid, [...(res.get(a.uid) || []), b]); }
    // creatures that must block do so if able
    for (const b of q.bf.filter(o => o.mustBlock && o.mustBlock.turn === G.turn && isCreature(o) && !o.tapped)){
      if ([...res.values()].some(l => l.includes(b))) continue;
      const want = live.filter(a => (!b.mustBlock.attacker || a.uid === b.mustBlock.attacker) && canBlock(b, a));
      if (want.length){ const a = want[0]; res.set(a.uid, [...(res.get(a.uid) || []), b]); }
    }
    for (const [au, bl] of res) blocks.set(au, bl);
  }
  // "must be blocked if able"
  for (const a of attackers){ const r0 = def(a.m.name).rules; if (!r0.mustBeBlocked || (blocks.get(a.m.uid) || []).length) continue; const q = P(a.to); const used = new Set([...blocks.values()].flat()); const b = q.bf.find(o => isCreature(o) && !o.tapped && !used.has(o) && canBlock(o, a.m)); if (b) blocks.set(a.m.uid, [b]); }
  // "can't block alone" / "can't block unless …"
  { const all = [...blocks.values()].flat(); if (all.length === 1 && def(all[0].name).rules.notAlone?.block) for (const bl of blocks.values()) bl.length = 0; }
  { const all = [...blocks.values()].flat();
    for (const b of all){ const u = def(b.name).rules.blockUnless; if (!u) continue; const others = all.filter(o => o !== b);
      const ok = /two other creatures/.test(u) ? others.length >= 2 : /greater power/.test(u) ? others.some(o => stats(o).p > stats(b).p) : true;
      if (!ok) for (const bl of blocks.values()){ const i = bl.indexOf(b); if (i >= 0) bl.splice(i, 1); } } }
  // block counts: "can't be blocked except by N or more", "by more than one", total block limits, block taxes
  for (const [au, bl] of blocks){
    const a = findPerm(au); if (!a || !bl.length) continue;
    const { min, max } = blockerLimits(a);
    if (bl.length > max) bl.splice(max);
    if (bl.length && bl.length < min){ log(`${nm(a.name)} can't be blocked by fewer than ${min}`, p.i); bl.length = 0; }
  }
  { const cap = maxCount('BlockRestrict', 'MaxBlockers', null); let n = 0;
    for (const [au, bl] of blocks) for (let i = 0; i < bl.length; i++){ if (++n > cap){ bl.splice(i); break; } } }
  for (const [au, bl] of blocks){
    const a = findPerm(au); if (!a) continue;
    for (const b of bl.slice()){ const n = blockTax(b, a); if (n > 0 && !(await payTax(ctrlOf(b), n, `Block tax for ${nm(b.name)}`))) bl.splice(bl.indexOf(b), 1); }
  }
  for (const band of bands){
    const all = [...new Set(band.flatMap(a => blocks.get(a.m.uid) || []))];
    if (!all.length) continue;
    for (const a of band) blocks.set(a.m.uid, all.slice());
    log(`🤝 The whole band is blocked`, p.i);
  }
  UI.blk = [...blocks].flatMap(([au, bl]) => bl.map(b => ({ b: b.uid, a: au })));
  if (UI.blk.length && !G.fast){ draw_(); await sleep(Math.max(450, (G.speed || 450) * 1.4)); }
  // everyone gets priority after blockers: pump spells, removal, tricks
  if (UI.blk.length){ await priorityRound(p, null, 'Blockers are declared'); for (const [au, bl] of blocks){ for (let i = bl.length - 1; i >= 0; i--) if (!findPerm(bl[i].uid)) bl.splice(i, 1); } }
  for (const [au, bl] of blocks) if (bl.length) log(`🛡️ ${bl.map(b => def(b.name).name).join(' + ')} block${bl.length === 1 ? 's' : ''} ${def(findPerm(au)?.name || '').name}`, bl[0].ctrl);
  for (const [au, bl] of blocks) for (const b of bl){ queueTriggers(ctrlOf(b), b, 'block'); b.blocking = au; event('block', { card: b }); }
  event('blockersDeclared', { player: p });
  // ninjutsu: return an unblocked attacker to hand, put the ninja in attacking
  for (const c of p.hand.slice()){
    const nj = def(c.name).forge?.K?.find(k => /^Ninjutsu:|^Commander ninjutsu:/.test(k)); if (!nj) continue;
    const costS = nj.split(':')[1], k = parseForgeCost(costS); if (!k) continue;
    const unb = attackers.filter(a => findPerm(a.m.uid) && !(blocks.get(a.m.uid) || []).length);
    if (!unb.length || !planPayment(p, { g: k.mana || 0, col: k.colors || [], hy: k.hy || [], x: 0 }, 0)) continue;
    const pickA = ai(p) ? unb.sort((x, y) => threat(x.m) - threat(y.m))[0] : await (async () => { if (!(await askYes(p, `Ninjutsu ${nm(c.name)} (${costS})?`))) return null; const r = await askTarget(p, unb.map(u => u.m), [], 'Return which unblocked attacker?', true); return r?.perm ? unb.find(u => u.m === r.perm) : null; })();
    if (!pickA || (ai(p) && (def(c.name).mv || 0) < (def(pickA.m.name).mv || 0))) continue;
    const paid = await payAbility(p, c, k, 'Hand'); if (!paid) continue;
    leave(pickA.m, 'hand'); p.hand.splice(p.hand.indexOf(c), 1);
    const nm2 = enterBattlefield(p, c, { tapped: true, from: 'Hand' }); nm2.attacking = pickA.to; pickA.m = nm2;
    log(`🥷 ${p.name} ninjutsus ${nm(c.name)} in`, p.i);
    await runTriggers();
  }
  // sneak: cast for the sneak cost by returning an unblocked attacker; creatures enter tapped and attacking
  for (const c of p.hand.slice()){
    const sk = def(c.name).rules.sneak; if (!sk) continue;
    const unb = attackers.filter(a => findPerm(a.m.uid) && !(blocks.get(a.m.uid) || []).length);
    const k = parseCost(forgeCostToStr(manaPart(sk))); if (!unb.length || !k || !planPayment(p, k, 0)) continue;
    const pickA = ai(p) ? (cardScore(p, c) > 4 ? unb.sort((x, y) => threat(x.m) - threat(y.m))[0] : null) : await (async () => { if (!(await askYes(p, `Sneak ${nm(c.name)} (${sk})?`))) return null; const r = await askTarget(p, unb.map(u => u.m), [], 'Return which unblocked attacker?', true); return r?.perm ? unb.find(u => u.m === r.perm) : null; })();
    if (!pickA) continue;
    const to = pickA.to; leave(pickA.m, 'hand');
    c.altCost = sk; c.altExtra = extraPart(sk);
    const isCre = def(c.name).creature;
    const ok = await cast(p, c, false);
    if (ok && isCre){ const nm2 = findPerm(c.uid); if (nm2){ nm2.tapped = true; nm2.attacking = to; pickA.m = nm2; } }
    else attackers.splice(attackers.indexOf(pickA), 1);
    log(`🥷 ${p.name} sneaks ${nm(c.name)}`, p.i);
  }
  // flanking, bushido, afflict, rampage
  for (const [au, bl] of blocks){ const a = findPerm(au); if (!a || !bl.length) continue; const ra = def(a.name).rules;
    if (ra.afflict){ const dq = ctrlOf(bl[0]); loseLife(dq, ra.afflict); log(`${nm(a.name)}: afflict ${ra.afflict}`, p.i); }
    if (ra.rampage && bl.length > 1){ const k = ra.rampage * (bl.length - 1); a.eot.push({ p: k, tg: k, kw: [] }); }
    if (ra.flanking) for (const b of bl) if (!def(b.name).rules.flanking){ b.eot.push({ p: -1, tg: -1, kw: [] }); }
    if (ra.bushido) a.eot.push({ p: ra.bushido, tg: ra.bushido, kw: [] });
    for (const b of bl){ const rb = def(b.name).rules; if (rb.bushido) b.eot.push({ p: rb.bushido, tg: rb.bushido, kw: [] }); } }
  checkState();
  for (const a of attackers){ const bl = blocks.get(a.m.uid) || []; if (bl.length) a.m.wasBlocked = true; event(bl.length ? 'blocked' : 'unblocked', { card: a.m, player: p }); for (const b of bl) event('blockedBy', { card: a.m, blocker: b, player: p }); }
  await runTriggers();
  if (G.endCombat){ for (const a of attackers) delete a.m.attacking; for (const bl of blocks.values()) for (const b of bl) delete b.blocking; G.endCombat = false; return; }
  // damage: first strike step then regular
  const anyFirst = attackers.some(a => has(a.m, 'first strike') || has(a.m, 'double strike')) || [...blocks.values()].flat().some(b => has(b, 'first strike') || has(b, 'double strike'));
  const hitPlayers = new Set();
  for (const step of anyFirst ? ['first', 'normal'] : ['normal']){
    const strikes = m => { const k = stats(m).kw; return step === 'first' ? (k.has('first strike') || k.has('double strike')) : (!k.has('first strike') || k.has('double strike')); };
    for (const a of attackers){
      const m = a.m; if (!findPerm(m.uid) || m.removedFromCombat) continue;
      if (m.redirectTo != null){ a.to = m.redirectTo; delete m.redirectTo; }
      const bl = (blocks.get(m.uid) || []).filter(b => findPerm(b.uid) && !b.removedFromCombat);
      const s = stats(m);
      const power = x => { const st = stats(x); return st.kw.has('nocombatdamage') ? 0 : st.kw.has('dmgbytoughness') ? st.t : st.p < 0 && FR && FR.staticsOf('CombatDamageNegatePower').some(([S, c2]) => !S.ValidCard || FR.valid(S.ValidCard, x, c2)) ? -st.p : st.p; };
      if (strikes(m)){
        let dmg = power(m), dealt = 0;
        const src = Object.assign({}, m, { combat: true });
        if (bl.length && asUnblocked(m) && (ai(p) ? true : await askYes(p, `${nm(m.name)}: assign its combat damage as though it weren't blocked?`))){
          dealt += damagePlayer(P(a.to), dmg, src); hitPlayers.add(a.to); queueTriggers(p, m, 'hitPlayer');
        } else if (bl.length && bandBlocked(bl)){
          const tr = s.kw.has('trample');
          const { plan, rest } = await splitDamage(ctrlOf(bl[0]), dmg, bl, nm(m.name), { deathtouch: s.kw.has('deathtouch'), lethalFirst: tr });
          for (const [b, d] of plan) dealt += hurt(b, d, src);
          if (tr && rest > 0){ dealt += damagePlayer(P(a.to), rest, src); hitPlayers.add(a.to); queueTriggers(p, m, 'hitPlayer'); }
        } else if (bl.length){
          for (const b of bl){ if (dmg <= 0) break; const need = s.kw.has('deathtouch') ? 1 : Math.max(0, stats(b).t - b.dmg); const d = s.kw.has('trample') ? Math.min(dmg, need) : dmg; dealt += hurt(b, d, src); dmg -= d; if (!s.kw.has('trample')) dmg = 0; }
          if (s.kw.has('trample') && dmg > 0){ dealt += damagePlayer(P(a.to), dmg, src); hitPlayers.add(a.to); queueTriggers(p, m, 'hitPlayer'); }
        } else if (!m.wasBlocked){
          if (s.kw.has('infect')){ P(a.to).poison += dmg; dealt += dmg; event('poison', { player: P(a.to) }); } else dealt += damagePlayer(P(a.to), dmg, src);
          hitPlayers.add(a.to); queueTriggers(p, m, 'hitPlayer'); p.combatHitTurn = true;
          if (G.monarch === a.to && dealt > 0 && !(FR && FR.staticOn('CantBecomeMonarch', (S, c2) => !S.ValidPlayer || FR.valid(S.ValidPlayer.replace(/^You$/, 'Player.You'), p, c2)))) { G.monarch = p.i; log(`👑 ${p.name} steals the monarchy`, p.i); event('monarch', { player: p }); }
          if (G.initiative === a.to && dealt > 0) await takeInitiative(p);
          if (dealt > 0 && def(m.name).rules.ingest){ const vq = P(a.to); if (vq.lib.length){ vq.ex.push(vq.lib.shift()); log(`${vq.name} exiles the top card (ingest)`, p.i); } }
          if (dealt > 0 && m.ciphered) for (const cname of m.ciphered){ const copy = { uid: uid(), name: cname }; log(`📜 Cipher: ${nm(cname)} copy`, p.i); await E.copySpell(p, copy); }
          if (dealt > 0 && def(m.name).rules.renown && !m.renowned){ m.renowned = true; addCounter(m, 'P1P1', def(m.name).rules.renown); log(`${nm(m.name)} becomes renowned`, p.i); event('renown', { card: m }); }
          if (dealt > 0 && isBearer(m) && p.ring.level >= 4) for (const q of opps(p)) loseLife(q, 3);
        }
        if (s.kw.has('lifelink') && dealt > 0) gainLife(p, dealt);
      }
      if (!a.band) for (const b of bl){ if (strikes(b) && findPerm(b.uid)){ const sb = stats(b); const got = hurt(m, power(b), Object.assign({}, b, { combat: true, blocking: m.uid })); if (sb.kw.has('lifelink') && got > 0) gainLife(ctrlOf(b), got); } }
    }
    for (const band of bands){
      const members = band.map(a => a.m).filter(m => findPerm(m.uid) && !m.removedFromCombat);
      const bl = (blocks.get(band[0].m.uid) || []).filter(b => findPerm(b.uid) && !b.removedFromCombat);
      for (const b of bl){
        if (!strikes(b)) continue;
        const sb = stats(b), pw = sb.kw.has('nocombatdamage') ? 0 : sb.kw.has('dmgbytoughness') ? sb.t : sb.p; if (pw <= 0) continue;
        const { plan } = await splitDamage(p, pw, members, nm(b.name), { deathtouch: sb.kw.has('deathtouch') });
        let got = 0; for (const [m, d] of plan) got += hurt(m, d, Object.assign({}, b, { combat: true, blocking: m.uid }));
        if (sb.kw.has('lifelink') && got > 0) gainLife(ctrlOf(b), got);
      }
    }
    checkState();
  }
  if (hitPlayers.size) for (const m of p.bf) queueTriggers(p, m, 'teamHit');
  // the Ring (level 3): blockers of the Ring-bearer are sacrificed at end of combat
  for (const a of attackers) if (isBearer(a.m) && p.ring.level >= 3) for (const b of (blocks.get(a.m.uid) || [])) if (findPerm(b.uid)) toGrave(b, 'is sacrificed (the Ring)', true);
  for (const a of attackers){ delete a.m.attacking; delete a.m.band; }
  UI.atk = []; UI.blk = [];
  for (const a of attackers) if (a.m.exileAfterCombat && findPerm(a.m.uid)) leave(a.m, 'ex');
  for (const a of attackers) if (def(a.m.name).rules.decayed && findPerm(a.m.uid)) toGrave(a.m, 'is sacrificed (decayed)', true);
  G.endCombat = false;
  for (const bl of blocks.values()) for (const b of bl) delete b.blocking;
  await runTriggers();
  checkState();
}

/* ---------------------------------------------------------------------
   Bot brain
   --------------------------------------------------------------------- */
function cardScore(p, card, fromCz){
  const d = def(card.name), r = d.rules, turn = G.turn;
  let s = d.mv * 2;
  const eff = spellEffects(d), trig = d.forge ? forgeSummary(d).etb : (r.triggers || []).flatMap(t => t.effects);
  const all = eff.concat(trig);
  if (all.some(e => e.t === 'ramp') || (r.mana || []).length && d.artifact) s += turn < 6 ? 14 : 2;
  if (fromCz) s += 6;
  if (d.creature) s += 4;
  if (all.some(e => e.t === 'draw')) s += 3;
  // removal: only if there's something worth hitting
  const hostile = eff.filter(e => ['destroy', 'exile', 'bounce'].includes(e.t) && !e.all);
  if (hostile.length){ const f = hostile[0].f, ok = m => f.forgeValid ? FR.valid(f.forgeValid, m, { C: d.forge, src: card, p, remembered: [] }) : matches(m, f, p); const best = allPerms().filter(m => m.ctrl !== p.i && ok(m)).sort((a, b) => threat(b) - threat(a))[0]; s += best && threat(best) >= 5 ? 12 : -100; }
  if (eff.some(e => e.t === 'dmg' && e.to !== 'each_creature')) s += 4;
  if (eff.some(e => e.t === 'token')) s += 4;
  const wrath = eff.find(e => (e.t === 'destroy' || e.t === 'exile') && e.all && (e.f.types.includes('creature') || e.f.nonland));
  if (wrath){ const mine = p.bf.filter(isCreature).reduce((a, m) => a + threat(m), 0), theirs = opps(p).flatMap(q => q.bf).filter(isCreature).reduce((a, m) => a + threat(m), 0); s += theirs - mine * 1.5 > 15 ? 20 : -100; }
  if (eff.some(e => e.t === 'counter')) s -= 100;   // hold counterspells
  if (d.instant && !hostile.length && !all.some(e => e.t === 'draw')) s -= 30;
  if (eff.some(e => e.t === 'pump') && !d.permanent) s -= 40;
  if (d.equipment && !p.bf.some(isCreature)) s -= 10;
  const curse = d.forge && d.rules.spellSA && FR.harmful(d.rules.spellSA);
  if (d.aura && !curse && !p.bf.some(isCreature) && !d.rules.attach?.pacify) s -= 50;
  if (d.aura && curse && !opps(p).some(q => q.bf.some(isCreature))) s -= 50;
  return s;
}

/* ---- text-changing effects (Sleight of Mind, Magical Hack, Mind Bend, Exchange of Words…) ----
   The card copy gets a new key: "<card>§t:<from>><to>;…" rewrites words in its script, or
   "<card>§x:<other card>" gives it the other card's text box. Name, type line and colors stay. */
const COLOR_WORDS = ['White', 'Blue', 'Black', 'Red', 'Green'];
const LAND_WORDS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
const COMMON_CREATURE_TYPES = 'Angel Beast Bird Cat Cleric Construct Demon Devil Dinosaur Dog Dragon Drake Dwarf Elemental Elf Faerie Fish Fox Fungus Giant Gnome Goblin God Golem Horror Human Hydra Illusion Insect Kithkin Knight Kor Merfolk Minotaur Monk Ninja Ogre Ooze Orc Peasant Pirate Plant Rat Rogue Saproling Satyr Scout Serpent Shaman Skeleton Sliver Soldier Spider Spirit Squirrel Thopter Treefolk Troll Vampire Wall Warrior Wizard Wolf Wurm Zombie'.split(' ');
const skipLine = l => /^(Name|Types|Colors|ManaCost|PT|Loyalty|Defense|AlternateMode|ALTERNATE):/.test(l);
function wordRe(w){ const pl = w === 'Plains' ? '' : 's?'; return new RegExp(`(?<![A-Za-z])(${w}|${w.toLowerCase()})(?=${pl}(?![A-Za-z])|walk)`, 'g'); }
function swapWords(text, pairs){
  return text.split('\n').map(l => skipLine(l) ? l : pairs.reduce((t, [a, b]) => t.replace(wordRe(a), m => m[0] === m[0].toLowerCase() ? b.toLowerCase() : b), l)).join('\n');
}
function textDef(key){
  const ex = key.includes('§x:');
  const [base, rest] = key.split(ex ? '§x:' : '§t:');
  const front = def(base), C0 = front.forge;
  let C, text;
  if (ex){ const o = def(rest); if (!o.forge?.raw) return (DEF[key] = front); const raw = o.forge.raw.split('\n').filter(l => !skipLine(l)).concat(C0?.raw ? C0.raw.split('\n').filter(skipLine) : []).join('\n'); C = Object.assign(F.parse(raw), { raw }); text = o.text; }
  else {
    if (!C0?.raw) return (DEF[key] = front);
    const pairs = rest.split(';').map(x => x.split('>')).filter(x => x.length === 2);
    const raw = swapWords(C0.raw, pairs); C = Object.assign(F.parse(raw), { raw }); text = pairs.reduce((t, [a, b]) => t.replace(wordRe(a), m => m[0] === m[0].toLowerCase() ? b.toLowerCase() : b), front.text || '');
  }
  const d = DEF[key] = Object.assign({}, front, { forge: C, text, _sum: null });
  d.rules = forgeRules(C, key);
  d.flash = d.instant || d.rules.kw.includes('flash') || !!d.rules.flashCost || !!d.rules.flashSac;
  return d;
}
const baseKey = n => String(n).split(/§[tx]:/)[0];
function textWords(m, kind){
  const raw = (def(m.name).forge?.raw || def(m.name).text || '').split('\n').filter(l => !skipLine(l)).join('\n');
  let pool = kind === 'color' ? COLOR_WORDS : kind === 'land' ? LAND_WORDS : [...new Set([...COMMON_CREATURE_TYPES, ...allPerms().flatMap(o => def(o.name).creature ? def(o.name).sub : [])])];
  return pool.filter(w => wordRe(w).test(raw));
}
function textChoices(kind, forbidden = []){
  if (kind === 'color') return COLOR_WORDS;
  if (kind === 'land') return LAND_WORDS;
  return [...new Set([...COMMON_CREATURE_TYPES, ...allPerms().flatMap(o => def(o.name).creature ? def(o.name).sub : [])])].filter(w => !forbidden.includes(w)).sort();
}
// how much of a word the board has (land types by lands, colors by permanents, creature types by creatures)
function wordCount(players, kind, w){ return players.flatMap(q => q.bf).filter(o => kind === 'color' ? (def(o.name).colors || []).includes(({ White:'W', Blue:'U', Black:'B', Red:'R', Green:'G' })[w]) : kind === 'land' ? def(o.name).sub.includes(w) : def(o.name).creature && def(o.name).sub.includes(w)).length; }
function askTextChange(p, m, from, to){
  return new Promise(res => {
    const cur = def(m.name), preview = (a, b) => (cur.text || '').replace(wordRe(a), x => x[0] === x[0].toLowerCase() ? b.toLowerCase() : b);
    const opt = (list, sel) => list.map(w => `<option ${w === sel ? 'selected' : ''}>${esc(w)}</option>`).join('');
    DS.lockSheet(`<h2>Change the text of ${esc(cur.name)}</h2>
      <div class="row" style="gap:8px;align-items:center;margin:8px 0">${from.length > 1 ? `<select id="tcFrom" class="grow">${opt(from)}</select>` : `<b>${esc(from[0])}</b>`}<span>→</span><select id="tcTo" class="grow"></select></div>
      <p class="small dim" style="margin:6px 0 2px">New text</p><div class="oracle" id="tcPrev"></div>
      <button class="pri" id="tcGo" style="width:100%;margin-top:10px">Change it</button>`);
    const fromV = () => $('tcFrom') ? $('tcFrom').value : from[0];
    const fill = () => { const f = fromV(), cur2 = $('tcTo').value; const list = to.filter(w => w !== f); $('tcTo').innerHTML = opt(list, list.includes(cur2) ? cur2 : list[0]); upd(); };
    const upd = () => { $('tcPrev').textContent = preview(fromV(), $('tcTo').value); };
    if ($('tcFrom')) $('tcFrom').onchange = fill; $('tcTo').onchange = upd; fill();
    $('tcGo').onclick = () => { const r = [fromV(), $('tcTo').value]; DS.closeSheet(); res(r); };
  });
}
async function changeText(p, m, spec){
  if (!m || !def(m.name).forge) return;
  const from = textWords(m, spec.kind);
  if (!from.length){ log(`${nm(m.name)} has no ${spec.kind === 'color' ? 'color' : spec.kind === 'land' ? 'land type' : 'creature type'} words to change`, p.i); return; }
  const to = spec.fixedTo ? [spec.fixedTo] : textChoices(spec.kind, spec.forbidden);
  let pair;
  if (ai(p)){
    const mine = (m.ctrl ?? p.i) === p.i, them = opps(p);
    const a = from[0], options = to.filter(w => w !== a);
    const score = w => mine ? wordCount(them, spec.kind, w) : -wordCount([p, ...them], spec.kind, w);
    pair = [a, options.sort((x, y) => score(y) - score(x))[0]];
  } else pair = await asSelf(p, () => askTextChange(p, m, from, to.length ? to : from));
  if (!pair || !pair[1] || pair[0] === pair[1]) return;
  const old = m.name, cur = String(m.name).includes('§t:') ? m.name + ';' : baseKey(m.name) + '§t:';
  m.name = cur + pair.join('>');
  if (!spec.permanent) (G.textEOT ||= []).push({ uid: m.uid, name: old });
  log(`✏️ ${nm(m.name)}: "${pair[0]}" becomes "${pair[1]}"`, p.i); draw_();
}
function exchangeText(a, b, p){
  const ka = baseKey(a.name), kb = baseKey(b.name);
  a.name = ka + '§x:' + kb; b.name = kb + '§x:' + ka;
  log(`✏️ ${nm(a.name)} and ${nm(b.name)} exchange text boxes`, p.i); draw_();
}
// Companion: once, any time you could cast a sorcery, pay {3} to put it into your hand
const canFetchCompanion = p => p.companion && !p.companionUsed && G.active === p.i && (G.phase === 'main1' || G.phase === 'main2') && !(G.stack || []).length;
async function fetchCompanion(p){
  if (!canFetchCompanion(p)) return false;
  const c = p.companion, k = parseForgeCost('3');
  if (!planPayment(p, { g: 3, col: [], hy: [], x: 0 }, 0)){ if (!ai(p)) DS.toast('You need 3 mana'); return false; }
  const paid = await payAbility(p, c, k, 'Command'); if (!paid) return false;
  p.companionUsed = true; p.companion = null; p.hand.push(c);
  log(`🐾 ${p.name} puts their companion ${nm(c.name)} into their hand`, p.i); draw_();
  return true;
}
async function botMain(p){
  if (p.slavedTurn === G.turn) return;      // a bot controlling someone's turn has them pass (it won't help them)
  if (p.companion && poolSize(p) >= 3 + (def(p.companion.name).mv || 0)) await fetchCompanion(p);
  if (G.phase === 'main2'){ const f = p.hand.find(c => def(c.name).rules.foretell != null && !canCast(p, c, false)); if (f && poolSize(p) >= 2) await foretellCard(p, f); }
  // land
  if (p.landsPlayed < landsAllowed(p)){
    let lands = p.hand.filter(c => def(c.name).land);
    if (!lands.length){ const mdfc = p.hand.find(c => { const h = otherHalf(c); return h && h.kind === 'Modal' && def(h.key).land; }); if (mdfc){ mdfc.name = otherHalf(mdfc).key; lands = [mdfc]; } }
    if (lands.length){
      const need = new Set(p.hand.filter(c => !def(c.name).land).flatMap(c => parseCost(def(c.name).cost).col));
      lands.sort((a, b) => landScore(b, need) - landScore(a, need));
      await playLand(p, lands[0]); await uiTick();
    }
  }
  // spells
  for (let guard = 0; guard < 15 && !G.over; guard++){
    for (const c of p.hand.slice()){ const h = otherHalf(c); if (h && h.kind === 'Adventure' && !c.name.includes('§')){ const base = c.name; c.name = h.key; const ok = canCast(p, c, false) && cardScore(p, c) > 2 && !def(c.name).instant; if (ok){ await cast(p, c, false); await uiTick(); } else c.name = base; } }
    const opts = [...p.hand.map(c => ({ c, cz: false })), ...p.cz.map(c => ({ c, cz: true })), ...p.ex.filter(c => c.onAdventure).map(c => ({ c, cz: false }))]
      .filter(o => !def(o.c.name).land && (!def(o.c.name).instant || cardScore(p, o.c, o.cz) > 0) && canCast(p, o.c, o.cz))
      .map(o => ({ ...o, s: cardScore(p, o.c, o.cz) })).filter(o => o.s > 0).sort((a, b) => b.s - a.s);
    if (!opts.length) break;
    await cast(p, opts[0].c, opts[0].cz);
    await uiTick();
  }
  await botAbilities(p);
  for (const m of p.bf.slice()) for (const i of lockedDoors(m)){ const c = parseForgeCost(def(m.name.split('§')[0]).forge.faces[i].cost); if (c && planPayment(p, { g: c.mana || 0, col: c.colors || [], hy: c.hy || [], x: 0 }, 0)) await unlockDoor(p, m, i); }
  if (G.phase === 'main2') for (const m of p.bf.slice()) if (def(m.name).rules.specialize && !m.name.includes('§')) await specialize(p, m);
  for (const m of p.bf.slice()) if (m.hidden && faceUpCost(m) != null){ const c = parseForgeCost(faceUpCost(m)); if (c && planPayment(p, { g: c.mana || 0, col: c.colors || [], hy: c.hy || [], x: 0 }, 0)) await turnFaceUp(p, m); }
  for (const c of p.hand.slice()){ const d = def(c.name); if (d.rules.morph && !canCast(p, c, false) && poolSize(p) >= 3) castFaceDown(p, c); }
  for (const c of p.hand.slice()){ const d = def(c.name); if (d.rules.suspend && !canCast(p, c, false)) suspendCard(p, c); }
  for (const c of p.hand.slice()){ if (!p.hand.includes(c) || canCast(p, c, false)) continue; for (const o of castOptions(p, c)){ if (o.flags.overloaded || o.label === 'Cast converted') continue; if (await castWithOption(p, c, o)) break; } }
  for (const c of p.hand.slice()){ const d = def(c.name); if (d.rules.plot && !canCast(p, c, false)) await plotCard(p, c); }
  for (const c of p.ex.slice()) if (c.plotted != null && c.plotted < G.turn){ delete c.plotted; await cast(p, c, false, 'plot'); }
  for (const c of p.ex.slice()) if (c.foretold != null && c.foretold < G.turn && cardScore(p, c) > 0) await castForetold(p, c);
  if (G.phase === 'main2') for (const m of p.bf.slice()) if (def(m.name).rules.station) await stationUp(p, m);
  // cycle away cards it can't use well (extra lands late, or anything when mana is spare at end of turn)
  if (G.phase === 'main2') for (const c of p.hand.slice()){
    const d = def(c.name); if (!d.rules.cycling) continue;
    const landsOut = p.bf.filter(m => def(m.name).land).length;
    if ((d.land && landsOut >= 6) || (!d.land && d.mv > landsOut + 3)) await cycleCard(p, c);
  }
  // equipment / planeswalkers
  for (const m of p.bf.slice()){
    if (!findPerm(m.uid)) continue;
    const d = def(m.name);
    if (d.equipment && d.rules.equip != null && !findPerm(m.attachedTo || '')){
      const t = p.bf.filter(isCreature).sort((a, b) => threat(b) - threat(a))[0];
      const plan = t && planPayment(p, { g: d.rules.equip, col: [], hy: [], x: 0 });
      if (plan){ pay(p, plan); m.attachedTo = t.uid; log(`${p.name} equips ${d.name} to ${def(t.name).name}`, p.i); event('attach', { source: m, card: t }); await runTriggers(); }
    }
    if (d.pw && !m.usedLoyalty && d.rules.loyalty?.length){
      const usable = d.rules.loyalty.filter(a => a.effects && (a.cost >= 0 || m.loyalty + a.cost >= 1));
      // big minus if it leaves the walker alive and it's worth it, otherwise the best plus
      const minus = usable.filter(a => a.cost < 0 && m.loyalty + a.cost >= 1).sort((a, b) => a.cost - b.cost)[0];
      const plus = usable.filter(a => a.cost >= 0).sort((a, b) => b.cost - a.cost)[0];
      const ab = (minus && (m.loyalty + minus.cost >= 2 || !plus)) ? minus : plus || minus;
      if (ab) await useLoyalty(p, m, ab);
    }
  }
}
async function useLoyalty(p, m, ab){
  { const why = activationBlocked(p, m, { loyalty: true }); if (why){ if (!ai(p)) DS.toast(why); return false; } }
  const d = def(m.name);
  m.loyalty += ab.cost; m.loyaltyUses = (m.loyaltyUses || 0) + 1;
  m.usedLoyalty = !(FR && FR.staticsOf('NumLoyaltyAct').some(([S, c2]) => S.Twice === 'True' && FR.valid(S.ValidCard || 'Planeswalker.YouCtrl', m, c2)) && m.loyaltyUses < 2);
  log(`${p.name} uses ${d.name} (${ab.cost >= 0 ? '+' : ''}${ab.cost})`, p.i);
  p.acted = (p.acted || 0) + 1;
  if (ab.sa) await stackAbility(p, m, ab.sa, { C: d.forge, src: m, srcPerm: m, p, remembered: [], chosen: {} }, `${p.name} uses ${nm(m.name)} (${ab.cost >= 0 ? '+' : ''}${ab.cost})`);
  else if (Array.isArray(ab.effects)) await resolve(p, ab.effects, m, { name: d.name });
  await runTriggers(); checkState();
}
// what kind of thing an activated ability does (for the bots)
function actKinds(d, a){
  if (a.levelUp || a.classLevel) return ['grow'];
  if (a.crew) return ['crew'];
  if (!a.forge) return (a.effects || []).map(e => e.t === 'dmg' && (e.to === 'each_opp' || e.to === 'opp') ? 'ping' : e.t);
  const out = []; let sa = a.sa;
  for (let i = 0; sa && i < 6; i++){
    if (sa.api === 'ChangeZone' && /Library/.test(sa.p.Origin || '') && /Land/.test(sa.p.ChangeType || '')) out.push('ramp');
    else if (sa.api === 'Draw') out.push('draw'); else if (sa.api === 'Token') out.push('token');
    else if (sa.api === 'DealDamage' && /Player|Opponent|Any/.test(sa.p.ValidTgts || sa.p.Defined || '')) out.push('ping');
    else if (sa.api === 'PutCounter' && !/M1M1/.test(sa.p.CounterType || '')) out.push('grow');
    else out.push(sa.api);
    sa = F.sv(d.forge, sa.p.SubAbility);
  }
  return out;
}
// pay an ability's cost; returns false if it can't be paid
// pays an activated ability's cost; returns { x } on success, false if it can't be paid
async function payAbility(p, m, c, zone = 'Battlefield'){
  const d = def(m.name);
  if (!c) return false;
  const ctx0 = { C: d.forge, src: m, srcPerm: zone === 'Battlefield' ? m : null, p, remembered: [] };
  const fits = (valid, o) => FR.valid(valid, o, ctx0);
  const others = p.bf.filter(o => o !== m);
  if (c.tapOther && others.filter(o => !o.tapped && fits(c.tapOther.valid, o) && !(isCreature(o) && o.sick && false)).length < c.tapOther.n) return false;
  if (c.exileGy && p.gy.filter(o => o !== m && fits(c.exileGy.valid, o)).length < c.exileGy.n) return false;
  if (c.exileHand && p.hand.filter(o => o !== m && fits(c.exileHand.valid, o)).length < c.exileHand.n) return false;
  if (c.exileOther && others.filter(o => fits(c.exileOther.valid, o)).length < c.exileOther.n) return false;
  if (c.returnOther && p.bf.filter(o => fits(c.returnOther.valid, o)).length < c.returnOther.n) return false;
  if (c.reveal && p.hand.filter(o => o !== m && fits(c.reveal.valid, o)).length < c.reveal.n) return false;
  if (c.discardValid && p.hand.filter(o => o !== m && fits(c.discardValid.valid, o)).length < c.discardValid.n) return false;
  if (c.discardRandom && p.hand.filter(o => o !== m).length < c.discardRandom) return false;
  if (c.energy && c.energy !== 'X' && ((p.pc || {}).ENERGY || 0) < c.energy) return false;
  if (c.removeAny && !p.bf.some(o => fits(c.removeAny.valid === 'CARDNAME' ? 'Card.Self' : c.removeAny.valid, o) && counterTotal(o, c.removeAny.type) >= c.removeAny.n)) return false;
  if (c.blight && !p.bf.some(isCreature)) return false;
  if (c.exert && (m.tapped || !notSick(m, true))) return false;
  if (c.phy) for (const col of c.phy) if (!manaSources(p).some(s => s.opts.includes(col)) && p.life <= 2) return false;
  if (c.tap && (m.tapped || !notSick(m, true))) return false;
  if (c.untap && !m.tapped) return false;
  if (c.life && p.life <= c.life) return false;
  if (c.life && FR && FR.staticOn('CantPayLife', (S, c2) => (!S.ValidPlayer || S.ValidPlayer === 'Player' || (S.ValidPlayer === 'You' ? c2.p === p : c2.p !== p)))) return false;
  if (c.discard && !p.hand.length) return false;
  if (c.subCounter && ((m.cn || {})[c.subCounter.type] || (c.subCounter.type === 'P1P1' ? m.ctr : 0) || 0) < c.subCounter.n) return false;
  let sacPicks = [];
  if (c.sacOther){
    const pool = p.bf.filter(o => o !== m && FR.valid(c.sacOther.valid, o, { C: d.forge, src: m, srcPerm: m, p, remembered: [] }));
    const need = c.sacOther.n === 'X' ? (ai(p) ? Math.min(pool.length, 1) : await askNumber('Sacrifice how many?', 0, pool.length, Math.min(1, pool.length))) : c.sacOther.n;
    if (pool.length < need) return false;
    if (ai(p)) sacPicks = pool.sort((a, b) => threat(a) - threat(b)).slice(0, need);
    else for (let i = 0; i < need; i++){ const r = await askTarget(p, pool.filter(o => !sacPicks.includes(o)), [], `Sacrifice for the cost${need > 1 ? ` (${i + 1}/${need})` : ''}`); if (!r?.perm) return false; sacPicks.push(r.perm); }
    if (c.sacOther.n === 'X') c = Object.assign({}, c, { sacX: sacPicks.length });
  }
  if (c.mill && p.lib.length < c.mill) return false;
  if (c.exileTop && p.lib.length < c.exileTop) return false;
  if (c.evidence && p.gy.reduce((a, o) => a + (def(o.name).mv || 0), 0) < c.evidence) return false;
  // X: the most it can afford (bots) or a number you pick
  let x = 0;
  const phyCols = (c.phy || []).filter(col => manaSources(p).some(s => s.opts.includes(col)));
  const fixed = { g: c.mana || 0, col: [...(c.colors || []), ...phyCols], hy: c.hy || [], x: 0 };
  if (c.subCounter?.n === 'All') x = counterTotal(m, c.subCounter.type);
  if (c.x || c.subCounter?.n === 'X' || c.energy === 'X' || c.lifeX){
    let max = c.subCounter?.n === 'X' ? counterTotal(m, c.subCounter.type) : c.energy === 'X' ? ((p.pc || {}).ENERGY || 0) : c.lifeX ? p.life - 1 : 0;
    if (c.x){ const base = planPayment(p, fixed, 0); if (!base) return false; max = Math.max(0, poolSize(p) - base.reduce((a, s) => a + s.n, 0) - (c.tap && manaSources(p).some(s => s.m === m) ? 1 : 0)); }
    const min = c.xMin || 0; if (max < min) return false;
    x = ai(p) ? max : await askNumber(`${d.name}: choose X`, min, max, max);
  }
  const plan = planPayment(p, Object.assign({}, fixed, { g: fixed.g + (c.x ? x : 0) }), 0);
  if (!plan || (c.tap && plan.some(s => s.m === m))) return false;
  pay(p, plan);
  for (const col of c.phy || []) if (!phyCols.includes(col)) loseLife(p, 2);
  if (c.life) event('payLife', { player: p, amount: c.life });
  const pick = async (pool, n, title, low = true) => {
    const out = [];
    for (let i = 0; i < n; i++){
      const left = pool.filter(o => !out.includes(o)); if (!left.length) break;
      const o = ai(p) ? left.sort((a, b) => low ? (costVal(a) - costVal(b)) : (costVal(b) - costVal(a)))[0] : (await askCard(p, left, `${title}${n > 1 ? ` (${i + 1}/${n})` : ''}`, false)) || left[0];
      out.push(o);
    }
    return out;
  };
  if (c.tapOther){ const pool = others.filter(o => !o.tapped && fits(c.tapOther.valid, o)); if (ai(p)) pool.sort((a, b) => stats(a).p - stats(b).p); const chosen = ai(p) ? pool.slice(0, c.tapOther.n) : []; if (!ai(p)) for (let i = 0; i < c.tapOther.n; i++){ const r = await askTarget(p, pool.filter(o => !chosen.includes(o)), [], `Tap ${c.tapOther.n > 1 ? `${i + 1} of ${c.tapOther.n}` : 'one'} for the cost`, false); chosen.push(r?.perm || pool.find(o => !chosen.includes(o))); } chosen.forEach(o => { if (o) o.tapped = true; }); }
  if (c.exileGy) for (const o of await pick(p.gy.filter(o => o !== m && fits(c.exileGy.valid, o)), c.exileGy.n, 'Exile from your graveyard')){ p.gy.splice(p.gy.indexOf(o), 1); p.ex.push(o); }
  if (c.exileHand) for (const o of await pick(p.hand.filter(o => o !== m && fits(c.exileHand.valid, o)), c.exileHand.n, 'Exile from your hand')){ p.hand.splice(p.hand.indexOf(o), 1); p.ex.push(o); }
  if (c.exileOther) for (const o of await pick(others.filter(o => fits(c.exileOther.valid, o)), c.exileOther.n, 'Exile for the cost')) leave(o, 'ex');
  if (c.returnOther) for (const o of await pick(p.bf.filter(o => fits(c.returnOther.valid, o)), c.returnOther.n, 'Return to your hand')) leave(o, 'hand');
  if (c.reveal){ const shown = await pick(p.hand.filter(o => o !== m && fits(c.reveal.valid, o)), c.reveal.n, 'Reveal a card', false); log(`${p.name} reveals ${shown.map(o => nm(o.name)).join(', ')}`, p.i); }
  if (c.discardValid) for (const o of await pick(p.hand.filter(o => o !== m && fits(c.discardValid.valid, o)), c.discardValid.n, 'Discard for the cost')){ p.hand.splice(p.hand.indexOf(o), 1); toGy(p, o); event('discard', { card: o, player: p }); }
  if (c.discardRandom) for (let i = 0; i < c.discardRandom; i++){ const pool = p.hand.filter(o => o !== m); if (!pool.length) break; const o = RNG.pick(pool); p.hand.splice(p.hand.indexOf(o), 1); toGy(p, o); event('discard', { card: o, player: p }); }
  if (c.energy){ const n = c.energy === 'X' ? x : c.energy; p.pc.ENERGY -= n; }
  if (c.removeAny){ const pool = p.bf.filter(o => fits(c.removeAny.valid === 'CARDNAME' ? 'Card.Self' : c.removeAny.valid, o) && counterTotal(o, c.removeAny.type) >= c.removeAny.n); const o = ai(p) || pool.length === 1 ? pool[0] : ((await askTarget(p, pool, [], 'Remove counters from', false))?.perm || pool[0]); let left = c.removeAny.n; for (const t of counterTypesOn(o)){ if (c.removeAny.type !== 'Any' && t !== c.removeAny.type.toUpperCase()) continue; const k = Math.min(left, counterTotal(o, t)); addCounter(o, t, -k); left -= k; if (!left) break; } }
  if (c.addCounter) addCounter(m, c.addCounter.type, c.addCounter.n);
  if (c.blight){ const pool = p.bf.filter(isCreature); const o = ai(p) ? pool.sort((a, b) => costVal(a) - costVal(b))[0] : ((await askTarget(p, pool, [], `Blight ${c.blight}: put -1/-1 counters on a creature you control`, false))?.perm || pool[0]); addCounter(o, 'M1M1', c.blight); }
  if (c.exert){ m.tapped = true; m.exerted = G.turn; m.exertSkip = true; event('exert', { card: m, player: p }); }
  if (c.discardSelf){ const i = p.hand.indexOf(m); if (i >= 0){ p.hand.splice(i, 1); toGy(p, m); event('discard', { card: m, player: p }); } }
  if (c.exileSelfGy){ const i = p.gy.indexOf(m); if (i >= 0){ p.gy.splice(i, 1); p.ex.push(m); } }
  if (c.exileSelfHand){ const i = p.hand.indexOf(m); if (i >= 0){ p.hand.splice(i, 1); p.ex.push(m); } }
  if (c.tap) m.tapped = true;
  if (c.untap) m.tapped = false;
  if (c.life) p.life -= c.life;
  if (c.subCounter) addCounter(m, c.subCounter.type, -(typeof c.subCounter.n === 'number' ? c.subCounter.n : x));
  if (c.exileSelf && findPerm(m.uid)) leave(m, 'ex');
  if (c.returnSelf && findPerm(m.uid)) leave(m, 'hand');
  if (c.discard){ for (let i = 0; i < Math.min(c.discard, p.hand.length); i++){ const card = ai(p) ? p.hand.slice().sort((a, b) => discardValue(p, a) - discardValue(p, b))[0] : await askCard(p, p.hand, 'Discard for the cost') || p.hand[0]; p.hand.splice(p.hand.indexOf(card), 1); p.gy.push(card); } }
  for (const o of sacPicks) toGrave(o, 'is sacrificed');
  if (c.mill){ const milled = p.lib.splice(0, c.mill); p.gy.push(...milled); event('mill', { player: p, cards: milled }); }
  if (c.exileTop) p.ex.push(...p.lib.splice(0, c.exileTop));
  if (c.untapOther){ const pool = p.bf.filter(o => o !== m && o.tapped && FR.valid(c.untapOther.valid, o, ctx0)); pool.slice(0, c.untapOther.n).forEach(o => o.tapped = false); }
  if (c.evidence){ let left = c.evidence; const pool = p.gy.slice().sort((a, b) => (def(b.name).mv || 0) - (def(a.name).mv || 0)); m.collected = []; for (const o of pool){ if (left <= 0) break; p.gy.splice(p.gy.indexOf(o), 1); p.ex.push(o); m.collected.push(o); left -= def(o.name).mv || 0; } event('evidence', { player: p }); }
  if (c.lifeX){ loseLife(p, x); }
  if (c.sac) toGrave(m, 'is sacrificed');
  return { x };
}
const costVal = o => (def(o.name).mv || 0) + (def(o.name).land ? -1 : 0) + (findPerm(o.uid) && isCreature(o) ? stats(o).p : 0);
const counterTotal = (o, t) => !o ? 0 : t === 'Any' ? counterTypesOn(o).reduce((a, k) => a + counterTotal(o, k), 0) : t === 'P1P1' ? (o.ctr || 0) : t === 'M1M1' ? (o.minus || 0) : t === 'LOYALTY' ? (o.loyalty || 0) : ((o.cn || {})[t] || 0);
const counterTypesOn = o => [...(o.ctr ? ['P1P1'] : []), ...(o.minus ? ['M1M1'] : []), ...Object.keys(o.cn || {}).filter(k => o.cn[k] > 0)];
/* ---- upkeep keywords ---- */
async function payOrSac(p, m, costStr, why){
  const c = parseForgeCost(costStr); if (!c) { toGrave(m, `is sacrificed (${why})`, true); return; }
  const affordable = planPayment(p, { g: c.mana || 0, col: c.colors || [], hy: c.hy || [], x: 0 }, 0) && (!c.life || p.life > c.life);
  const want = affordable && (ai(p) ? (threat(m) > 2 || poolSize(p) - (c.mana || 0) - (c.colors || []).length >= 2) : await askYes(p, `${nm(m.name)} — ${why}: pay ${costStr}? (otherwise sacrifice it)`));
  if (want && await payAbility(p, m, c)){ log(`${p.name} pays ${why} for ${nm(m.name)}`, p.i); if (why === 'cumulative upkeep') event('cumPaid', { card: m, player: p }); if (why === 'echo') event('echoPaid', { card: m, player: p }); }
  else toGrave(m, `is sacrificed (${why})`, true);
}
const scaleCost = (s, k) => String(s).split(/\s+/).flatMap(t => /^\d+$/.test(t) ? [String(+t * k)] : /^PayLife<(\d+)>$/.test(t) ? [`PayLife<${+t.match(/\d+/)[0] * k}>`] : Array(k).fill(t)).join(' ');
async function upkeepKeywords(p){
  for (const m of p.bf.slice()){
    if (!findPerm(m.uid)) continue;
    const r = def(m.name).rules;
    if (r.cumUpkeep){ addCounter(m, 'AGE', 1); await payOrSac(p, m, scaleCost(r.cumUpkeep, counterTotal(m, 'AGE')), 'cumulative upkeep'); }
    if (m.echoDue && findPerm(m.uid)){ m.echoDue = false; await payOrSac(p, m, r.echo, 'echo'); }
    if (r.vanishing && findPerm(m.uid)){ addCounter(m, 'TIME', -1); if (counterTotal(m, 'TIME') <= 0) toGrave(m, 'is sacrificed (vanishing)', true); }
    if (r.fading && findPerm(m.uid)){ if (counterTotal(m, 'FADE') > 0) addCounter(m, 'FADE', -1); else toGrave(m, 'is sacrificed (fading)', true); }
  }
  for (const c of p.ex.slice()){
    if (c.suspend > 0){ c.suspend--; log(`⏳ ${nm(c.name)}: ${c.suspend} time counter${c.suspend === 1 ? '' : 's'} left`, p.i);
      if (c.suspend === 0){ delete c.suspend; if (def(c.name).creature) c.hasteOnEnter = true; await cast(p, c, false, 'suspend'); } }
    else if (c.rebound){ delete c.rebound; if (ai(p) || await askYes(p, `Rebound: cast ${nm(c.name)} for free?`)) await cast(p, c, false, 'rebound'); else { p.ex.splice(p.ex.indexOf(c), 1); toGy(p, c); } }
  }
  await runTriggers();
}
function suspendCard(p, c){
  const s0 = def(c.name).rules.suspend; if (!s0) return false;
  const k = parseForgeCost(s0.cost); if (!k) return false;
  const plan = planPayment(p, { g: k.mana || 0, col: k.colors || [], hy: k.hy || [], x: 0 }, 0); if (!plan) return false;
  pay(p, plan); p.hand.splice(p.hand.indexOf(c), 1); c.suspend = s0.n; p.ex.push(c);
  log(`${p.name} suspends ${nm(c.name)} (${s0.n} time counters)`, p.i);
  return true;
}
/* ---- station: tap another creature, add charge counters equal to its power ---- */
async function stationUp(p, m){
  const pool = p.bf.filter(o => o !== m && isCreature(o) && !o.tapped && stats(o).p > 0); if (!pool.length) return false;
  const o = ai(p) ? pool.sort((a, b) => stats(b).p - stats(a).p)[0] : (await askTarget(p, pool, [], `Station ${nm(m.name)}: tap a creature`, true))?.perm;
  if (!o) return false;
  o.tapped = true; addCounter(m, 'CHARGE', stats(o).p);
  log(`${p.name} stations ${nm(m.name)} with ${nm(o.name)} (${counterTotal(m, 'CHARGE')} charge)`, p.i); event('station', { card: m, player: p });
  await runTriggers(); return true;
}
/* ---- Rooms ---- */
function queueDoorTriggers(m, p, idx){
  const base = m.name.split('§')[0], C0 = def(base).forge, face = C0?.faces?.[idx]; if (!face) return;
  for (const t of face.T || []) if (t.Mode === 'UnlockDoor' && t.ThisDoor === 'True'){ const sa = F.sv(Object.assign({}, face, { svars: Object.assign({}, ...C0.faces.map(f => f.svars)) }), t.Execute); if (sa) forgeQueue.push({ etb: sa, C: def(m.name).forge, m, p }); }
  event('unlock', { card: m, player: p, door: idx });
  if (m.name.endsWith('§d01')) event('fullyUnlock', { card: m, player: p });
}
const lockedDoors = m => { if (!isRoom(m.name) || !m.name.includes('§d')) return []; const open = m.name.split('§d')[1]; return [0, 1].filter(i => !open.includes(String(i))); };
async function unlockDoor(p, m, idx){
  const base = m.name.split('§')[0], face = def(base).forge.faces[idx];
  const c = parseForgeCost(face.cost); if (!c) return false;
  const paid = await payAbility(p, m, c); if (!paid) return false;
  m.name = base + '§d01';
  log(`${p.name} unlocks ${face.name}`, p.i);
  queueDoorTriggers(m, p, idx);
  await runTriggers();
  return true;
}
/* ---- specialize (Alchemy) ---- */
const SPEC = { W: 'WHITE', U: 'BLUE', B: 'BLACK', R: 'RED', G: 'GREEN' }, BASIC_COL = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
const cardColors = c => { const d = def(c.name); return d.land ? (d.sub || []).filter(t => BASIC_COL[t]).map(t => BASIC_COL[t]) : (d.colors || []); };
async function specialize(p, m){
  const d = def(m.name), C0 = d.forge; if (!d.rules.specialize || m.name.includes('§')) return false;
  const pool = p.hand.filter(c => cardColors(c).length); if (!pool.length) return false;
  const c = parseForgeCost(d.rules.specialize); if (!c) return false;
  if (!planPayment(p, { g: c.mana || 0, col: c.colors || [], hy: c.hy || [], x: 0 }, 0)) return false;
  const pick = ai(p) ? pool.slice().sort((a, b) => discardValue(p, a) - discardValue(p, b))[0] : await askCard(p, pool, 'Specialize: discard a card (its color picks the version)', true);
  if (!pick) return false;
  const paid = await payAbility(p, m, c); if (!paid) return false;
  const cols = cardColors(pick); const col = cols.length > 1 && !ai(p) ? cols[await askOption(p, 'Which color?', cols.map(x => SPEC[x].toLowerCase()))] : cols[0];
  p.hand.splice(p.hand.indexOf(pick), 1); toGy(p, pick); event('discard', { card: pick, player: p });
  const idx = C0.faces.findIndex(f => f.spec === SPEC[col]); if (idx < 0) return false;
  m.name = m.name + '§' + idx;
  log(`${p.name} specializes into ${nm(m.name)}`, p.i);
  event('specialize', { card: m, player: p });
  await runTriggers();
  return true;
}
/* ---- face-down permanents (morph, disguise, manifest, cloak) ---- */
function faceDownKey(ward){
  const key = ward ? 'facedown_ward' : 'manifest';
  if (!TOKC[key]) tokenFromForge(key, F.parse(`Name:Face-down creature\nTypes:Creature\nPT:2/2${ward ? '\nK:Ward:2' : ''}`));
  return 'ftok:' + key;
}
function castFaceDown(p, card){
  const d = def(card.name), mo = d.rules.morph; if (!mo) return false;
  const plan = planPayment(p, { g: 3, col: [], hy: [], x: 0 }, 0); if (!plan) return false;
  pay(p, plan);
  const i = p.hand.indexOf(card); if (i >= 0) p.hand.splice(i, 1);
  const m = enterBattlefield(p, { uid: card.uid, name: faceDownKey(mo.ward) }, {});
  m.hidden = card; m.token = false; m.morph = { cost: mo.cost, mega: mo.mega };
  log(`${p.name} casts a face-down creature`, p.i);
  G.castThisTurn = (G.castThisTurn || 0) + 1; if (p.i === G.active) G.activeCasts = (G.activeCasts || 0) + 1;
  event('cast', { card: m, player: p });
  return true;
}
function faceUpCost(m){
  if (!m.hidden) return null;
  if (m.morph) return m.morph.cost;
  const d = def(m.hidden.name); if (!d.creature) return null;   // manifested non-creatures can't be turned up
  return (d.cost || '').replace(/[{}]/g, ' ').replace(/\s+/g, ' ').trim() || '0';
}
async function turnFaceUp(p, m, free){
  const costStr = faceUpCost(m); if (costStr == null) return false;
  if (!free){
    const c = parseForgeCost(costStr.replace(/\b([WUBRG])\/([WUBRG])\b/g, '$1$2'));
    if (!c) return false;
    const paid = await payAbility(p, m, c); if (!paid) return false;
  }
  const real = m.hidden, mega = m.morph?.mega;
  m.name = real.name; delete m.hidden; delete m.morph; delete DEF[m.name + '#fd'];
  if (mega) addCounter(m, 'P1P1', 1);
  log(`${p.name} turns ${nm(m.name)} face up`, p.i);
  event('faceup', { card: m, player: p });
  await runTriggers();
  return true;
}
/* ---- phasing ---- */
function phaseOut(m){
  const q = ctrlOf(m); if (!q || !q.bf.includes(m)) return;
  const group = [m, ...allPerms().filter(a => a.attachedTo === m.uid)];
  for (const o of group){ const c = ctrlOf(o); c.bf = c.bf.filter(x => x !== o); (q.phased ||= []).push(o); }
  log(`${nm(m.name)} phases out`, q.i);
  event('phaseout', { card: m });
}
function phaseIn(q){
  if (FR && (q.phased || []).length && FR.staticOn('CantPhaseIn', () => true)) return;
  const back = q.phased || []; q.phased = [];
  for (const o of back){ (P(o.ctrl) || q).bf.push(o); }
  if (back.length){ log(`${back.map(o => nm(o.name)).join(', ')} phase${back.length > 1 ? '' : 's'} in`, q.i); for (const o of back) event('phasein', { card: o }); }
}
/* ---- day and night ---- */
function setDayNight(v){
  const was = G.daynight; G.daynight = v === 'Switch' ? (G.daynight === 'day' ? 'night' : 'day') : v.toLowerCase();
  if (was === G.daynight) return;
  for (const o of allPerms()){
    const base = o.name.split('§')[0], d0 = def(base);
    if (!d0.rules.daybound) continue;
    if (FR && FR.staticOn('CantTransform', (S, c2) => !S.ValidCard || FR.valid(S.ValidCard, o, c2))) continue;
    o.name = G.daynight === 'night' ? base + '§1' : base;
  }
  log(G.daynight === 'night' ? '🌙 It becomes night' : '☀️ It becomes day', G.active);
  event('daynight', { value: G.daynight });
}
/* ---- dungeons and the initiative ---- */
const DUNGEONS = ['lost_mine_of_phandelver', 'dungeon_of_the_mad_mage', 'tomb_of_annihilation'];
async function venture(p, undercity){
  if (FR && FR.staticOn('CantVenture', (S, c2) => !S.ValidPlayer || FR.valid(String(S.ValidPlayer).replace(/^You$/, 'Player.You'), p, c2))) return;
  if (!p.dungeon || (undercity && p.dungeon.script !== 'undercity' && p.dungeon.done)) p.dungeon = null;
  let C, room;
  if (!p.dungeon){
    let script = 'undercity';
    if (!undercity){
      const Cs = await Promise.all(DUNGEONS.map(s => F.token(s)));
      const idx = ai(p) ? 0 : await askOption(p, 'Venture into the dungeon: choose a dungeon', Cs.map((c, i) => `${c?.name || DUNGEONS[i]} — ${(c?.K?.[0] || '').split(':')[1]?.split(',').length || '?'} rooms`));
      script = DUNGEONS[idx] || DUNGEONS[0];
    }
    C = await F.token(script); if (!C) return;
    tokenFromForge(script, C);
    room = (C.K.find(k => k.startsWith('Dungeon:')) || '').slice(8).split(',')[0];
    p.dungeon = { script, room };
  } else {
    C = await F.token(p.dungeon.script); tokenFromForge(p.dungeon.script, C);
    const cur = F.sv(C, p.dungeon.room);
    const next = String(cur?.p?.NextRoom || '').split(',').map(x => x.trim()).filter(Boolean);
    if (!next.length){ p.dungeon = null; return venture(p, undercity); }
    const opts = next.map(n => F.sv(C, n));
    const score = sa => ({ Draw: 5, Token: 4, ChangeZone: 5, DealDamage: 4, LoseLife: 3, PutCounter: 3, Scry: 1 })[sa?.api] || 2;
    const k = next.length === 1 ? 0 : ai(p) ? opts.map((o, i) => [score(o), i]).sort((a, b) => b[0] - a[0])[0][1] : await askOption(p, `${C.name}: choose the next room`, opts.map((o, i) => `${o?.p?.RoomName || next[i]} — ${o?.p?.SpellDescription || ''}`));
    room = next[k]; p.dungeon.room = room;
  }
  const sa = F.sv(C, room);
  log(`🏰 ${p.name} enters ${sa?.p?.RoomName || room} (${C.name})`, p.i);
  event('room', { player: p, room: sa?.p?.RoomName });
  if (sa) await FR.run(sa, { C, src: { uid: 'dg' + p.i, name: 'ftok:' + p.dungeon.script }, srcPerm: null, p, remembered: [], chosen: {} });
  if (p.dungeon && !String(sa?.p?.NextRoom || '').trim()){
    p.dungeonsDone = (p.dungeonsDone || 0) + 1; log(`🏆 ${p.name} completes ${C.name}`, p.i);
    event('dungeonDone', { player: p, dungeon: C.name }); p.dungeon = null;
  }
  await runTriggers();
}
async function takeInitiative(p){
  if (G.initiative === p.i) return;
  G.initiative = p.i; log(`🗝️ ${p.name} takes the initiative`, p.i);
  event('initiative', { player: p });
  await venture(p, true);
}
/* ---- the Ring tempts you ---- */
async function ringTempts(p){
  p.ring = p.ring || { level: 0, bearer: null };
  p.ring.level = Math.min(4, p.ring.level + 1);
  const pool = p.bf.filter(isCreature);
  if (pool.length){
    const pick = ai(p) ? pool.sort((a, b) => threat(b) - threat(a))[0] : ((await askTarget(p, pool, [], `The Ring tempts you (level ${p.ring.level}): choose your Ring-bearer`, false))?.perm || pool[0]);
    p.ring.bearer = pick.uid;
    log(`💍 The Ring tempts ${p.name} — ${nm(pick.name)} is the Ring-bearer (level ${p.ring.level})`, p.i);
  } else log(`💍 The Ring tempts ${p.name} (level ${p.ring.level})`, p.i);
  event('ring', { player: p });
  await runTriggers();
}
const isBearer = m => { const q = m && ctrlOf(m); return !!(q?.ring?.bearer && q.ring.bearer === m.uid); };
/* ---- mutate ---- */
async function castMutate(p, card, target, over){
  const d = def(card.name), c = parseForgeCost(d.rules.mutate); if (!c) return false;
  const paid = await payAbility(p, card, c, 'Hand'); if (!paid) return false;
  const i = p.hand.indexOf(card); if (i >= 0) p.hand.splice(i, 1);
  log(`${p.name} casts ${d.name} with mutate onto ${nm(target.name)}`, p.i);
  G.castThisTurn = (G.castThisTurn || 0) + 1; if (p.i === G.active) G.activeCasts = (G.activeCasts || 0) + 1;
  event('cast', { card, player: p });
  if (!findPerm(target.uid)){ enterBattlefield(p, card, {}); await afterEnter(findPerm(card.uid)); return true; }   // target gone: it just enters
  target.pile = target.pile || [{ uid: target.uid + 'b', name: target.name.split('§')[0] }];
  if (over){ target.pile.push({ uid: card.uid, name: card.name }); target.name = card.name; }
  else target.pile.unshift({ uid: card.uid, name: card.name });
  log(`${nm(target.name)} mutates (${target.pile.length} cards)`, p.i);
  event('mutate', { card: target, player: p });
  for (const pc of target.pile){                                    // every card's "whenever this creature mutates"
    const C = def(pc.name).forge; if (!C) continue;
    for (const t of C.T || []) if (t.Mode === 'Mutates' && pc.name !== target.name){ const sa = F.sv(C, t.Execute); if (sa) await FR.run(sa, { C, src: target, srcPerm: target, p, remembered: [], chosen: {} }); }
  }
  await runTriggers();
  return true;
}
// alternative ways to cast a card from your hand



/* ---- replacement effects the engine applies itself ---- */
async function skipStep(p, phase){
  if (!FR) return false;
  for (const { R, C, ctx } of FR.replList('BeginPhase')){
    if ((R.Phase || '').toLowerCase() !== phase) continue;
    if (R.ValidPlayer && !FR.vmatch(R.ValidPlayer, p, ctx)) continue;
    if (R.Hellbent === 'True' && p.hand.length) continue;
    if (R.Optional === 'True' && (ai(p) || !(await askYes(p, `${nm(ctx.src.name)}: ${(R.Description || 'skip this step?').slice(0, 140)}`)))) continue;
    if (R.ReplaceWith){ const sa = F.sv(C, R.ReplaceWith); if (sa) await FR.run(sa, Object.assign({}, ctx, { chosen: {} })); }
    log(`${p.name} skips their ${phase} step (${nm(ctx.src.name)})`, p.i);
    return true;
  }
  return false;
}
// extra turns that get skipped (Stranglehold, Gerrard's Hourglass Pendant)
function extraTurnSkipped(p){
  if (!FR) return false;
  return FR.replList('BeginTurn').some(({ R, ctx }) => R.ExtraTurn === 'True' && (!R.ValidPlayer || FR.vmatch(R.ValidPlayer, p, ctx)));
}
// "can't win the game" (Platinum Angel, Abyssal Persecutor)
function cantWin(p){
  return !!FR && FR.replList('GameWin').some(({ R, ctx }) => !R.ValidPlayer || FR.vmatch(R.ValidPlayer, p, ctx));
}
// life floors and life-loss changes (Worship, Elderscale Wurm, Archon of Coronation, Bloodletter)
function lifeLoss(p, n, isDamage){
  if (!FR || n <= 0) return n;
  for (const { R, ctx } of FR.replList('LifeReduced')){
    if (R.ValidPlayer){ const mm = R.ValidPlayer.match(/^(You|Opponent|Player)(?:\.life(GE|LE|GT|LT|EQ)(\d+))?$/);
      if (mm){ if (mm[1] === 'You' && ctx.p !== p) continue; if (mm[1] === 'Opponent' && ctx.p === p) continue; if (mm[2]){ const v = +mm[3], L = p.life; if (!({ GE: L >= v, LE: L <= v, GT: L > v, LT: L < v, EQ: L === v })[mm[2]]) continue; } }
      else if (!FR.vmatch(R.ValidPlayer, p, ctx)) continue; }
    if (R.IsDamage === 'True' && !isDamage) continue;
    if (R.Monarch === 'True' && G.monarch !== p.i) continue;
    if (R.PlayerTurn === 'True' && G.active !== ctx.p.i) continue;
    if (R.Layer === 'CantHappen'){ log(`${nm(ctx.src.name)}: no life is lost`, p.i); return 0; }
    const m = (R.Result || '').match(/^LT(\d+)$/);
    if (m && p.life - n < +m[1]){ const k = Math.max(0, p.life - +m[1]); log(`${nm(ctx.src.name)}: ${p.name} stays at ${m[1]} life`, p.i); n = k; continue; }
    if (/Twice|Double/.test(R.ReplaceWith || '')) n *= 2;
  }
  return n;
}
/* ---- "can't cast" / "can't activate" statics ---- */
function casterMatches(spec, ctx, p){
  if (!spec) return true;
  if (spec === 'You') return ctx.p === p;
  if (spec === 'Opponent' || spec === 'Player.Opponent') return ctx.p !== p;
  if (spec === 'Player.Active') return G.active === p.i;
  if (spec === 'Player.!Active' || spec === 'Player.NonActive') return G.active !== p.i;
  if (spec === 'You.!Active') return ctx.p === p && G.active !== p.i;
  if (spec === 'Opponent.withMoreArtifactsThanYou') return ctx.p !== p && p.bf.filter(o => def(o.name).artifact).length > ctx.p.bf.filter(o => def(o.name).artifact).length;
  if (spec === 'Player.EnchantedBy') return ctx.src && (ctx.src.attachedTo === 'P' + p.i || ctx.src.attachedPlayer === p.i);
  return FR.valid(spec, p, ctx);
}
function castBlocked(p, card, fromCz){
  if (!FR) return null;
  const zone = fromCz ? 'Command' : zoneOf(p, card);
  const probe = Object.assign(Object.create(Object.getPrototypeOf(card)), card, { castFrom: zone });
  const list = [...FR.staticsOf('CantBeCast'), ...FR.selfStatics(card, 'CantBeCast', p, zone).filter(([S]) => S.ValidCard === 'Card.Self')];
  for (const [S, ctx] of list){
    if (S.ValidCard === 'Card.Self' && ctx.src !== card) continue;
    if (!casterMatches(S.Caster, ctx, p)) continue;
    if (S.Origin && !S.Origin.split(',').includes(zone)) continue;
    if (S.ValidCard && S.ValidCard !== 'Card.Self' && !FR.valid(S.ValidCard, probe, ctx)) continue;
    if (S.NumLimitEachTurn != null && (p.castTurn || 0) < +S.NumLimitEachTurn) continue;
    if (S.OnlySorcerySpeed === 'True' && G.active === p.i && (G.phase === 'main1' || G.phase === 'main2') && !(G.stack || []).length) continue;
    return S.Description || `${nm(ctx.src?.name || '')} stops that spell`;
  }
  return null;
}
function activationBlocked(p, m, kind = {}, list = null){
  if (!FR) return null;
  for (const [S, ctx] of list || FR.staticsOf('CantBeActivated')){
    if (S.ValidCard && !FR.valid(S.ValidCard, m, ctx)) continue;
    if (S.ValidSA){ const v = S.ValidSA; if (kind.mana && /!ManaAbility/.test(v)) continue; if (kind.loyalty && /!Loyalty/.test(v)) continue; }
    if (!casterMatches(S.Activator, ctx, p)) continue;
    if ((S.AffectedZone || 'Battlefield') !== 'Battlefield' && !kind.zone) continue;
    return S.Description || `${nm(ctx.src?.name || '')} stops that ability`;
  }
  return null;
}
/* ---- alternative / optional costs and flash permissions from static abilities ---- */
const zoneOf = (p, c) => p.hand.includes(c) ? 'Hand' : p.gy.includes(c) ? 'Graveyard' : p.ex.includes(c) ? 'Exile' : p.lib.includes(c) ? 'Library' : p.cz.includes(c) ? 'Command' : 'Hand';
const isSelfSA = S => /Self/.test(S.ValidSA || '') || S.ValidCard === 'Card.Self';
function appliesTo(S, ctx, p, c, who = 'ValidPlayer'){
  const pl = S[who] || S.Activator || S.Caster;
  if (pl === 'Opponent' ? ctx.p === p : ctx.p !== p) return false;
  if (S.ValidSA && !/^Spell/.test(S.ValidSA)) return false;
  return !S.ValidCard || FR.valid(S.ValidCard, c, Object.assign({}, ctx, { p: ctx.p }));
}
function costStatics(p, c, mode){
  if (!FR) return [];
  const zone = zoneOf(p, c);
  const own = FR.selfStatics(c, mode, p, zone).filter(([S]) => isSelfSA(S));
  const others = FR.staticsOf(mode).filter(([S, ctx]) => !isSelfSA(S) && appliesTo(S, ctx, p, c));
  return [...own, ...others];
}
// can the non-mana part of a cost be paid right now?
function extraOK(p, card, costStr){
  const k = parseForgeCost(extraPart(costStr) || ''); if (!k) return true;
  const ctx = { C: def(card.name).forge, src: card, p, remembered: [] }, fits = (v, o) => FR.valid(v, o, ctx);
  if (k.sacOther && k.sacOther.n !== 'X' && p.bf.filter(o => fits(k.sacOther.valid, o)).length < k.sacOther.n) return false;
  if (k.exileHand && p.hand.filter(o => o !== card && fits(k.exileHand.valid, o)).length < k.exileHand.n) return false;
  if (k.reveal && p.hand.filter(o => o !== card && fits(k.reveal.valid, o)).length < k.reveal.n) return false;
  if (k.discardValid && p.hand.filter(o => o !== card && fits(k.discardValid.valid, o)).length < k.discardValid.n) return false;
  if (k.tapOther && p.bf.filter(o => !o.tapped && fits(k.tapOther.valid, o)).length < k.tapOther.n) return false;
  if (k.returnOther && p.bf.filter(o => fits(k.returnOther.valid, o)).length < k.returnOther.n) return false;
  if (k.exileGy && p.gy.filter(o => fits(k.exileGy.valid, o)).length < (k.exileGy.n || 1)) return false;
  if (k.life && p.life < k.life) return false;
  if (k.evidence && p.gy.reduce((a, o) => a + (def(o.name).mv || 0), 0) < k.evidence) return false;
  if (k.discard && p.hand.filter(o => o !== card).length < Math.min(k.discard, 1)) return false;
  return true;
}
function flashOK(p, c){
  const d = def(c.name); if (d.flash) return true; if (!FR || d.land) return false;
  return costStatics(p, c, 'CastWithFlash').some(([S, ctx]) => {
    if (S.ValidSA && /IsTargeting/.test(S.ValidSA)) return true;   // checked loosely: the spell must target as described
    if (S.CheckSVar && /^X$/.test(S.CheckSVar) && /first creature/i.test(S.Description || '')) return (p.castTurnCreatures || 0) === 0;
    return true;
  });
}
function castOptions(p, c){
  const d = def(c.name), r = d.rules, out = [];
  if (r.spectacle && opps(p).some(q => (q.lifeLostTurn || 0) > 0)) out.push({ label: 'Spectacle', cost: r.spectacle, flags: { spectacle: true } });
  for (const [S] of costStatics(p, c, 'AlternativeCost')){
    const cost = String(S.Cost || '0');
    if (!S.Announce && !extraOK(p, c, cost)) continue;
    const short = (S.Description || '').replace(/\(.*?\)/g, '').replace(/rather than pay(ing)? (this spell's|the) mana cost( for [^.]+)?/i, 'instead').replace(/\.$/, '').slice(0, 90);
    out.push({ label: short || 'Alternative cost', cost, flags: { altPaid: true, altAnnounce: S.Announce || null, manaOnly: S.ManaRestriction || null } });
  }
  if (r.evoke) out.push({ label: 'Evoke', cost: r.evoke, flags: { evoked: true } });
  if (r.dash) out.push({ label: 'Dash', cost: r.dash, flags: { dash: true } });
  if (r.blitz) out.push({ label: 'Blitz', cost: r.blitz, flags: { blitz: true } });
  if (r.warp) out.push({ label: 'Warp', cost: r.warp, flags: { warp: true } });
  if (r.prototype) out.push({ label: `Prototype ${r.prototype.p}/${r.prototype.t}`, cost: r.prototype.cost, flags: { proto: { p: r.prototype.p, t: r.prototype.t } } });
  if (r.overload) out.push({ label: 'Overload', cost: r.overload, flags: { overloaded: true } });
  if (r.bestow && p.bf.some(isCreature)) out.push({ label: 'Bestow', cost: r.bestow, flags: { bestow: true } });
  if (r.awaken && p.bf.some(o => def(o.name).land)) out.push({ label: `Awaken ${r.awaken.n}`, cost: r.awaken.cost, flags: { awaken: r.awaken.n } });
  if (r.impending) out.push({ label: `Impending ${r.impending.n}`, cost: r.impending.cost, flags: { impending: r.impending.n } });
  if (r.surge && (p.castTurn || 0) > 0) out.push({ label: 'Surge', cost: r.surge, flags: { surged: true } });
  if ((r.prowl || r.freerunning) && p.combatHitTurn) out.push({ label: r.prowl ? 'Prowl' : 'Freerunning', cost: r.prowl || r.freerunning, flags: {} });
  if (r.emerge && p.bf.some(isCreature)) out.push({ label: 'Emerge', cost: r.emerge, flags: { emerge: true } });
  if (r.mtmte) out.push({ label: 'Cast converted', cost: r.mtmte, flags: { converted: true } });
  if (r.fuse && c.name.indexOf('§') < 0){ const f = d.forge?.faces || []; if (f[1]) out.push({ label: 'Fuse (both halves)', cost: `${f[0].cost} ${f[1].cost}`.replace(/no cost/g, '').trim(), flags: { fused: true } }); }
  if (r.offering && !myTurnMain(p)){ const want = r.offering; if (p.bf.some(o => FR.valid(want.includes('.') ? want : 'Card.' + want + ',' + want, o, { p, remembered: [] }))) out.push({ label: `Offering (sacrifice a ${want})`, cost: d.forge?.cost || '0', flags: { offering: want } }); }
  if (r.webSling && p.bf.some(o => isCreature(o) && o.tapped)) out.push({ label: 'Web-slinging', cost: r.webSling + ' Return<1/Creature.tapped>', flags: {} });
  return out;
}
async function castWithOption(p, c, opt){
  const d = def(c.name);
  if (opt.flags.offering){ const want = opt.flags.offering; const pool = p.bf.filter(o => FR.valid(want.includes('.') ? want : 'Card.' + want + ',' + want, o, { p, remembered: [] })); const t = ai(p) ? pool.sort((a, b) => (def(b.name).mv || 0) - (def(a.name).mv || 0))[0] : (await askTarget(p, pool, [], `Offering: sacrifice a ${want}`, true))?.perm; if (!t) return false; c.emergeMv = def(t.name).mv || 0; c.emergeSac = t; }
  if (opt.flags.emerge){ const pool = p.bf.filter(isCreature); const t = ai(p) ? pool.sort((a, b) => (def(b.name).mv || 0) - (def(a.name).mv || 0))[0] : (await askTarget(p, pool, [], 'Emerge: sacrifice a creature', true))?.perm; if (!t) return false; c.emergeMv = def(t.name).mv || 0; c.emergeSac = t; }
  if (opt.flags.converted){ c.name = c.name.split('§')[0] + '§1'; }
  if (opt.flags.altAnnounce === 'X' && /cmcEQX/.test(opt.cost)){
    const base = opt.cost.replace(/\+?cmcEQX/, ''), k0 = parseForgeCost(extraPart(base)), v = k0?.exileHand?.valid || 'Card';
    const pool = p.hand.filter(o => o !== c && FR.valid(v, o, { C: def(c.name).forge, src: c, p, remembered: [] }));
    if (!pool.length) return false;
    const mvs = [...new Set(pool.map(o => def(o.name).mv || 0))].sort((a, b) => b - a);
    const X = ai(p) ? mvs[0] : await askNumber('Choose X (the mana value of the card you exile)', Math.min(...mvs), mvs[0], mvs[0]);
    opt = Object.assign({}, opt, { cost: opt.cost.replace(/cmcEQX/, 'cmcEQ' + X) }); c.x = X; c.announcedX = X;
    if (!extraOK(p, c, opt.cost)) return false;
  }
  delete opt.flags.altAnnounce;
  c.altCost = opt.cost; c.altExtra = extraPart(opt.cost); Object.assign(c, opt.flags);
  if (!canCast(p, c, false)){ delete c.altCost; delete c.altExtra; delete c.emergeMv; for (const k in opt.flags) delete c[k]; if (opt.flags.converted) c.name = c.name.split('§')[0]; return false; }
  const ok = await cast(p, c, false);
  return ok;
}
// Foretell: on your turn pay {2} and exile it face down; cast it on a later turn for its foretell cost
const canForetell = p => G.active === p.i || (FR && FR.staticsOf('ForetellAnyTurn').some(([S, c2]) => c2.p === p));
async function foretellCard(p, c){
  if (!canForetell(p) || !p.hand.includes(c)) return false;
  const plan = planPayment(p, { g: 2, col: [], hy: [], x: 0 }, -(p.floating || 0)); if (!plan) return false;
  pay(p, plan); p.hand.splice(p.hand.indexOf(c), 1); c.foretold = G.turn; p.ex.push(c);
  log(`🔮 ${p.name} foretells a card`, p.i); event('foretell', { card: c, player: p }); return true;
}
async function castForetold(p, c){
  if (c.foretold == null || c.foretold >= G.turn) return false;
  const cost = def(c.name).rules.foretell;
  c.altCost = cost || def(c.name).cost.replace(/[{}]/g, ' ').trim(); c.altExtra = extraPart(c.altCost);
  if (!canCast(p, c, false)){ delete c.altCost; delete c.altExtra; return false; }
  delete c.foretold; c.wasForetold = true;
  return cast(p, c, false);
}
async function plotCard(p, c){
  const k = parseForgeCost(def(c.name).rules.plot); if (!k) return false;
  const plan = planPayment(p, { g: k.mana || 0, col: k.colors || [], hy: k.hy || [], x: 0 }, 0); if (!plan) return false;
  pay(p, plan); p.hand.splice(p.hand.indexOf(c), 1); c.plotted = G.turn; p.ex.push(c); log(`${p.name} plots ${nm(c.name)}`, p.i); event('plot', { card: c, player: p }); return true;
}
async function transmute(p, c){
  const k = parseForgeCost(def(c.name).rules.transmute); if (!k) return false;
  const mv = def(c.name).mv || 0, pool = p.lib.filter(x => (def(x.name).mv || 0) === mv);
  const paid = await payAbility(p, c, Object.assign({}, k, { discardSelf: true }), 'Hand'); if (!paid) return false;
  const pick = pool.length ? (ai(p) ? pool.sort((a, b) => cardScore(p, b) - cardScore(p, a))[0] : await askCard(p, pool, `Transmute: find a card with mana value ${mv}`, true)) : null;
  if (pick){ p.lib.splice(p.lib.indexOf(pick), 1); p.hand.push(pick); } shuffle(p.lib); log(`${p.name} transmutes ${nm(c.name)}`, p.i); return true;
}
// casting from the graveyard: flashback, escape, jump-start, retrace
function gyCasts(c){
  const d = def(c.name), r = d.rules, out = [], mana = (d.forge?.cost || '').replace(/no cost/, '').trim();
  if (r.flashback) out.push({ label: 'flashback', cost: r.flashback, after: 'exile' });
  if (r.escape) out.push({ label: 'escape', cost: r.escape, after: d.permanent ? null : 'exile' });
  if (r.jumpstart) out.push({ label: 'jump-start', cost: (mana + ' Discard<1/Card>').trim(), after: 'exile' });
  if (r.retrace) out.push({ label: 'retrace', cost: (mana + ' Discard<1/Land>').trim(), after: null });
  if (r.harmonize) out.push({ label: 'harmonize', cost: r.harmonize, after: 'exile' });
  if (r.beamMeUp) out.push({ label: 'beam me up', cost: r.beamMeUp + ' Return<1/Creature>', after: 'exile' });
  if (r.mayhem && c.discardedTurn === G.turn) out.push({ label: 'mayhem', cost: r.mayhem, after: null });
  if (r.disturb) out.push({ label: 'disturb', cost: r.disturb, after: 'exile', back: true });
  return out;
}
function gyActions(c){
  const r = def(c.name).rules, out = [];
  if (r.unearth) out.push({ label: 'Unearth', cost: r.unearth, kind: 'unearth' });
  if (r.embalm) out.push({ label: 'Embalm', cost: r.embalm, kind: 'embalm' });
  if (r.eternalize) out.push({ label: 'Eternalize', cost: r.eternalize, kind: 'eternalize' });
  if (r.encore) out.push({ label: 'Encore', cost: r.encore, kind: 'encore' });
  if (r.scavenge) out.push({ label: 'Scavenge', cost: r.scavenge, kind: 'scavenge' });
  return out;
}
async function useGyAction(p, c, act){
  const k = parseForgeCost(act.cost); if (!k || !p.gy.includes(c)) return false;
  const paid = await payAbility(p, c, k, 'Graveyard'); if (!paid) return false;
  p.gy.splice(p.gy.indexOf(c), 1);
  const d = def(c.name);
  if (act.kind === 'unearth'){ const m = enterBattlefield(p, c, { from: 'Graveyard' }); m.unearthed = true; m.perm = [...(m.perm || []), { p: 0, tg: 0, kw: ['haste'] }]; await afterEnter(m); log(`${p.name} unearths ${d.name}`, p.i); }
  else { p.ex.push(c);
    if (act.kind === 'embalm' || act.kind === 'eternalize'){ const t = enterBattlefield(p, { name: c.name }, { token: true }); if (act.kind === 'eternalize') t.perm = [{ setP: 4, setT: 4, p: 0, tg: 0, kw: [] }]; await afterEnter(t, true); log(`${p.name} ${act.kind}s ${d.name}`, p.i); }
    if (act.kind === 'encore'){ for (const q of opps(p)){ const t = enterBattlefield(p, { name: c.name }, { token: true }); t.perm = [{ p: 0, tg: 0, kw: ['haste'] }]; t.sacAtEnd = true; t.mustAttack = q.i; await afterEnter(t, true); } log(`${p.name} encores ${d.name}`, p.i); }
    if (act.kind === 'scavenge'){ const pool = p.bf.filter(isCreature); const t = pool.length ? (ai(p) ? pool.sort((a, b) => threat(b) - threat(a))[0] : ((await askTarget(p, pool, [], `Scavenge: put ${d.p || 0} +1/+1 counters on`, false))?.perm || pool[0])) : null; if (t) addCounter(t, 'P1P1', d.p || 0); }
  }
  await runTriggers();
  return true;
}
async function castFromGy(p, c, alt){
  const cost = parseForgeCost(alt.cost); if (!cost) return false;
  if (!p.gy.includes(c)) return false;
  const paid = await payAbility(p, c, cost, 'Graveyard'); if (!paid) return false;
  if (alt.after) c.after = alt.after;
  if (alt.back){ c.name = c.name.split('§')[0] + '§1'; c.disturbed = true; }
  return cast(p, c, false, alt.label);
}
const canGyCast = (p, c, alt) => { const k = parseForgeCost(alt.cost); if (!k) return false; if (k.discardValid && !p.hand.some(o => FR.valid(k.discardValid.valid, o, { p, remembered: [] }))) return false; if (k.exileGy && p.gy.filter(o => o !== c && FR.valid(k.exileGy.valid, o, { p, remembered: [] })).length < k.exileGy.n) return false; return !!planPayment(p, { g: k.mana || 0, col: k.colors || [], hy: k.hy || [], x: 0 }, -(p.floating || 0)); };
// abilities used from your hand or graveyard (channel, scavenge, and so on)
async function useZoneAbility(p, card, a){
  const d = def(card.name);
  const paid = await payAbility(p, card, a.cost, a.zone);
  if (!paid) return false;
  log(`${p.name} uses ${d.name} from their ${a.zone === 'Hand' ? 'hand' : 'graveyard'}`, p.i);
  event('ability', { card, player: p });
  await FR.run(a.sa, { C: d.forge, src: card, srcPerm: null, p, remembered: [], chosen: {}, x: paid.x });
  await runTriggers(); checkState();
  return true;
}
const zoneActs = (c, zone) => (def(c.name).rules.acts || []).filter(a => a.forge && a.zone === zone && a.cost);
// Crew N: tap other untapped creatures with total power N; the vehicle becomes a creature this turn
async function crewVehicle(p, m, n){
  const noCrew = FR ? FR.staticsOf('CantCrew') : [];
  const pool = p.bf.filter(o => o !== m && isCreature(o) && !o.tapped && !noCrew.some(([S, c2]) => !S.ValidCard || FR.valid(S.ValidCard, o, c2)));
  let chosen = [];
  if (ai(p)){ let sum = 0; for (const o of pool.sort((a, b) => tapPower(a, 'Crew') - tapPower(b, 'Crew'))){ if (sum >= n) break; chosen.push(o); sum += tapPower(o, 'Crew'); } if (sum < n) return false; }
  else {
    let sum = 0;
    while (sum < n){ const r = await askTarget(p, pool.filter(o => !chosen.includes(o)), [], `Crew ${n}: tap creatures (power so far ${sum})`, true); if (!r?.perm) return false; chosen.push(r.perm); sum += tapPower(r.perm, 'Crew'); }
  }
  chosen.forEach(o => o.tapped = true);
  (m.eot ||= []).push({ p:0, tg:0, kw:[], creature:true });
  log(`${p.name} crews ${nm(m.name)}`, p.i);
  event('crew', { card: m, player: p });
  await runTriggers();
  return true;
}
/* ---- activation restrictions on Forge abilities (sorcery speed, once each turn, boast, exhaust…) ---- */
const actKey = a => a.text || a.sa?.api || 'ab';
function actLimitBonus(p, m, kind){
  let n = 0;
  if (FR) for (const [S, c2] of FR.staticsOf('Activations')){ if (!new RegExp(kind).test(S.ValidSA || '')) continue; if (S.ValidCard && !FR.valid(S.ValidCard, m, c2)) continue; if (S.ValidPlayer === 'You' && c2.p !== p) continue; const k = +S.MinLimit; n = k < 0 ? Infinity : Math.max(n, k - 1); }
  return n;
}
function actRestricted(p, m, a){
  const sp = a.sa?.p; if (!sp) return null;
  const mainNow = G.active === p.i && (G.phase === 'main1' || G.phase === 'main2') && !(G.stack || []).length;
  if (sp.SorcerySpeed === 'True' && !mainNow) return 'Only any time you could cast a sorcery';
  if (sp.PlayerTurn === 'True' && G.active !== p.i) return 'Only during your turn';
  if (sp.OpponentTurn === 'True' && G.active === p.i) return "Only during an opponent's turn";
  if (sp.ActivationPhases && FR && !FR.phaseIs(sp.ActivationPhases.replace(/BeginCombat|EndCombat|Declare\w+|CombatDamage/g, 'Combat'))) return 'Not during this step';
  const k = actKey(a), uses = (m.actTurn || {})[k];
  const usedNow = uses && uses.turn === G.turn ? uses.n : 0;
  if (sp.ActivationLimit && usedNow >= +sp.ActivationLimit) return 'Already used this turn';
  if (sp.Boast === 'True'){ if (m.attackedTurn !== G.turn) return 'Boast: only if it attacked this turn'; if (usedNow >= 1 + actLimitBonus(p, m, 'Boast')) return 'Already boasted this turn'; }
  if (sp.Exhaust === 'True' && ((m.actGame || {})[k] || 0) >= 1 + actLimitBonus(p, m, 'Exhaust')) return 'Exhaust abilities work only once';
  if (sp.GameActivationLimit && ((m.actGame || {})[k] || 0) >= +sp.GameActivationLimit) return 'No uses left';
  if (FR && (sp.IsPresent || sp.CheckSVar || sp.Condition) && !FR.condOK(sp, { C: def(m.name).forge, src: m, srcPerm: m, p, remembered: [] })) return "Its condition isn't met";
  return null;
}
function noteActivation(m, a){
  const k = actKey(a);
  const cur = (m.actTurn ||= {})[k];
  m.actTurn[k] = cur && cur.turn === G.turn ? { turn: G.turn, n: cur.n + 1 } : { turn: G.turn, n: 1 };
  (m.actGame ||= {})[k] = (m.actGame[k] || 0) + 1;
}
async function useAbility(p, m, a){
  const d = def(m.name);
  { const why = activationBlocked(p, m); if (why){ if (!ai(p)) DS.toast(why); return false; } }
  if (a.crew) return crewVehicle(p, m, a.crew);
  if (a.reconfigure){
    if (m.attachedTo && findPerm(m.attachedTo)){ const paid0 = await payAbility(p, m, a.cost); if (!paid0) return false; delete m.attachedTo; m.reconfigured = false; log(`${p.name} unattaches ${nm(m.name)}`, p.i); return true; }
    const pool = p.bf.filter(o => o !== m && isCreature(o)); if (!pool.length) return false;
    const t = ai(p) ? pool.sort((x, y) => threat(y) - threat(x))[0] : (await askTarget(p, pool, [], `Reconfigure: attach ${nm(m.name)} to`, true))?.perm; if (!t) return false;
    const paid0 = await payAbility(p, m, a.cost); if (!paid0) return false;
    m.attachedTo = t.uid; m.reconfigured = true; log(`${p.name} attaches ${nm(m.name)} to ${nm(t.name)}`, p.i); return true;
  }
  if (a.saddle){
    const pool = p.bf.filter(o => o !== m && isCreature(o) && !o.tapped); let chosen = [], sum = 0;
    if (ai(p)){ for (const o of pool.sort((x, y) => tapPower(x, 'Saddle') - tapPower(y, 'Saddle'))){ if (sum >= a.saddle) break; chosen.push(o); sum += tapPower(o, 'Saddle'); } if (sum < a.saddle) return false; }
    else while (sum < a.saddle){ const r0 = await askTarget(p, pool.filter(o => !chosen.includes(o)), [], `Saddle ${a.saddle}: tap creatures (power so far ${sum})`, true); if (!r0?.perm) return false; chosen.push(r0.perm); sum += stats(r0.perm).p; }
    chosen.forEach(o => o.tapped = true); m.saddledTurn = G.turn; log(`${p.name} saddles ${nm(m.name)}`, p.i); event('saddle', { card: m, player: p }); await runTriggers(); return true;
  }
  if (a.craft){
    const ctx0 = { p, src: m, srcPerm: m, remembered: [] }, pool = [...p.bf.filter(o => o !== m), ...p.gy].filter(o => FR.valid(a.craft.valid, o, ctx0));
    if (pool.length < a.craft.n) return false;
    const paid0 = await payAbility(p, m, a.cost); if (!paid0) return false;
    const mats = [];
    for (let i = 0; i < a.craft.n; i++){ const left = pool.filter(o => !mats.includes(o)); const o = ai(p) ? left.sort((x, y) => (def(x.name).mv || 0) - (def(y.name).mv || 0))[0] : (await askCard(p, left, `Craft: exile material ${i + 1}/${a.craft.n}`, false)) || left[0]; mats.push(o); }
    for (const o of mats){ if (findPerm(o.uid)) leave(o, 'ex'); else { p.gy.splice(p.gy.indexOf(o), 1); p.ex.push(o); } }
    const base = m.name.split('§')[0]; leave(m, 'ex'); const i = p.ex.findIndex(c => c.uid === m.uid); const c = i >= 0 ? p.ex.splice(i, 1)[0] : { uid: m.uid, name: base };
    const nm2 = enterBattlefield(p, { uid: c.uid, name: base + '§1' }, {}); nm2.exiledWith = mats.map(o => ({ uid: o.uid, name: o.name.split('§')[0] })); nm2.craftedPower = mats.reduce((t, o) => t + (def(o.name).p || 0), 0);
    log(`🔨 ${p.name} crafts ${nm(nm2.name)}`, p.i); await afterEnter(nm2); return true;
  }
  if (a.fortify){ const pool = p.bf.filter(o => def(o.name).land); const t = ai(p) ? pool[0] : (await askTarget(p, pool, [], `Fortify: attach ${nm(m.name)} to a land`, true))?.perm; if (!t) return false; const paid0 = await payAbility(p, m, a.cost); if (!paid0) return false; m.attachedTo = t.uid; log(`${nm(m.name)} fortifies ${nm(t.name)}`, p.i); return true; }
  if (a.transfigure){
    if (!(G.active === p.i && (G.phase === 'main1' || G.phase === 'main2'))) return false;
    const mv = d.mv || 0, paid0 = await payAbility(p, m, a.cost); if (!paid0) return false;
    const pool = p.lib.filter(c => def(c.name).creature && (def(c.name).mv || 0) === mv);
    const pick = !pool.length ? null : ai(p) ? pool.sort((x, y) => cardScore(p, y) - cardScore(p, x))[0] : await askCard(p, pool, `Transfigure: a creature with mana value ${mv}`, true);
    if (pick){ p.lib.splice(p.lib.indexOf(pick), 1); const nm2 = enterBattlefield(p, pick, { from: 'Library' }); log(`${p.name} transfigures into ${nm(pick.name)}`, p.i); await afterEnter(nm2); }
    shuffle(p.lib); await runTriggers(); return true;
  }
  if (a.outlast){ const paid0 = await payAbility(p, m, a.cost); if (!paid0) return false; addCounter(m, 'P1P1', 1); log(`${nm(m.name)} outlasts`, p.i); await runTriggers(); return true; }
  if (a.zone && a.zone !== 'Battlefield') return false;
  { const why = actRestricted(p, m, a); if (why){ if (!ai(p)) DS.toast(why); return false; } }
  const paid = await payAbility(p, m, a.cost);
  if (!paid) return false;
  noteActivation(m, a);
  if (ai(p) && !G.fast) await spotlight(p, m.name, 'activates');
  log(`${p.name} uses ${d.name}`, p.i);
  m.activations = (m.activations || 0) + 1;
  event('ability', { card: m, player: p });
  if (a.levelUp){ addCounter(m, 'LEVEL', 1); log(`${d.name} levels up (${(m.cn || {}).LEVEL})`, p.i); await runTriggers(); return true; }
  if (a.classLevel){ if (a.classLevel !== (m.classLevel || 1) + 1){ log(`${d.name}: level up one step at a time`, p.i); return false; } m.classLevel = a.classLevel; log(`${d.name} reaches level ${a.classLevel}`, p.i); await runTriggers(); return true; }
  p.acted = (p.acted || 0) + 1;
  if (a.forge) await stackAbility(p, m, a.sa, { C: a.C || d.forge, src: m, srcPerm: m, p, remembered: [], chosen: {}, x: paid.x }, `${p.name === 'You' ? 'You activate' : p.name + ' activates'} ${nm(m.name)}`);
  else await resolve(p, a.effects, m, { name: d.name });
  await runTriggers(); checkState();
  return true;
}
// bots use activated abilities that are clearly good: fetch lands, card draw, tokens, pings
async function botAbilities(p){
  for (const m of p.bf.slice()){
    if (!findPerm(m.uid)) continue;
    const d = def(m.name);
    for (const a of d.rules.acts || []){
      if (!a.cost || (a.zone && a.zone !== 'Battlefield')) continue;
      if (a.classLevel && a.classLevel !== (m.classLevel || 1) + 1) continue;
      const kinds = actKinds(d, a);
      const good = kinds.includes('ramp') || (G.phase === 'main2' && ['draw', 'token', 'ping', 'grow'].some(k => kinds.includes(k)));
      if (!good) continue;
      if (a.cost.life && p.life <= a.cost.life + 10) continue;
      if (a.cost.sac && isCreature(m) && !kinds.includes('ramp')) continue;
      if (a.cost.sacOther || a.cost.discard) continue;
      if (await useAbility(p, m, a)) break;
    }
  }
  if (G.phase === 'main2') for (const c of p.gy.slice()) for (const act of gyActions(c)){ const k = parseForgeCost(act.cost); if (k && planPayment(p, { g: k.mana || 0, col: k.colors || [], hy: k.hy || [], x: 0 }, 0)){ await useGyAction(p, c, act); break; } }
  // flashback / escape / jump-start / retrace
  for (const c of p.gy.slice()) for (const alt of gyCasts(c)){ const d0 = def(c.name); if (d0.instant && !d0.flash) {} if (cardScore(p, c) > 2 && canGyCast(p, c, alt)){ await castFromGy(p, c, alt); break; } }
  // graveyard abilities (scavenge, unearth-style) in the second main phase
  if (G.phase === 'main2') for (const c of p.gy.slice()) for (const a of zoneActs(c, 'Graveyard')){
    const kinds = actKinds(def(c.name), a);
    if (kinds.some(k => ['token', 'draw', 'grow', 'ramp', 'ping', 'reanimate'].includes(k)) || /ChangeZone/.test(a.sa.api)){ if (await useZoneAbility(p, c, a)) break; }
  }
}
function landScore(c, need){
  const d = def(c.name), r = d.rules;
  let s = 0;
  for (const mn of r.mana || []){ const cols = mn.fixed || mn.choice || (mn.any ? COLORS : []); s += cols.filter(x => need.has(x)).length * 3 + cols.length; }
  if (r.etbTapped === true) s -= 2;
  return s;
}
function botAttacks(p){
  const out = [];
  const os = opps(p); if (!os.length) return out;
  const ready = p.bf.filter(canAttack);
  if (!ready.length) return out;
  const pw = m => stats(m).p;
  // who to hit: whoever we can hurt most, leaning on the weakest / the biggest threat
  const score = q => {
    const blockers = q.bf.filter(m => isCreature(m) && !m.tapped && !has(m, 'pacified'));
    const through = ready.reduce((a, m) => a + (blockers.some(b => canBlock(b, m)) ? pw(m) / 3 : pw(m)), 0);
    return through * 2 + (40 - q.life) / 3 + (q === archenemy(p) ? 4 : 0) - blockers.length;
  };
  const target = os.slice().sort((a, b) => score(b) - score(a))[0];
  const blockers = target.bf.filter(m => isCreature(m) && !m.tapped && !has(m, 'pacified') && !has(m, 'cantblock'));
  // keep blockers home only against the single scariest opponent (they attack one at a time)
  const worst = Math.max(0, ...os.map(q => q.bf.filter(isCreature).reduce((x, m) => x + Math.max(0, pw(m)), 0)));
  const keepBack = worst >= p.life ? 2 : worst >= p.life * .6 ? 1 : 0;
  const defenders = p.bf.filter(m => isCreature(m) && !has(m, 'vigilance') && canAttack(m)).sort((a, b) => stats(b).t - stats(a).t);
  const held = new Set(defenders.slice(0, keepBack));
  const pool = ready.filter(m => !held.has(m) || has(m, 'vigilance')).sort((a, b) => pw(b) - pw(a));
  // alpha strike: if everything together is lethal even after their best blocks, send it all
  const absorbed = blockers.map(b => 0).length;
  const total = pool.reduce((a, m) => a + pw(m), 0);
  const biggestBlocked = pool.slice(0, blockers.length).reduce((a, m) => a + pw(m), 0);
  if (total - biggestBlocked >= target.life) return pool.map(m => ({ m, to: target.i }));
  const late = G.round >= 7;   // games drag on: get pushier as they go
  let spareBodies = pool.length - blockers.length;
  for (const m of pool){
    const s = stats(m);
    const can = blockers.filter(b => canBlock(b, m));
    if (s.p <= 0 && !def(m.name).rules.mustAttack && !(def(m.name).rules.triggers || []).some(t => /attack/.test(t.on || ''))) continue;   // 0 power: nothing to gain
    const fs = x => stats(x).kw.has('first strike') || stats(x).kw.has('double strike');
    // a blocker only "kills" this attacker if it survives a first-strike hit and deals enough damage
    const killers = can.filter(b => (stats(b).p >= s.t - m.dmg || has(b, 'deathtouch')) && !s.kw.has('indestructible') && !(fs(m) && !fs(b) && (s.p >= stats(b).t - (b.dmg || 0) || s.kw.has('deathtouch'))));
    const trades = killers.every(b => s.p >= stats(b).t || s.kw.has('deathtouch'));
    const ok = !can.length || !killers.length || s.kw.has('indestructible') || def(m.name).rules.mustAttack
      || (trades && (late || threat(m) <= 7)) || (late && spareBodies-- > 0) || (s.kw.has('trample') && s.p >= 5);
    if (ok) out.push({ m, to: target.i });
  }
  return out;
}
function botBlocks(q, attackers){
  const res = new Map();
  const free = q.bf.filter(m => isCreature(m) && !m.tapped && !has(m, 'cantblock') && !has(m, 'pacified'));
  let incoming = attackers.reduce((a, m) => a + stats(m).p * (stats(m).kw.has('double strike') ? 2 : 1), 0);
  // what the table could hit me with next turn (everyone else's creatures), to see danger coming
  const nextSwing = G.players.filter(o => o !== q && !o.lost).reduce((t, o) => t + o.bf.filter(isCreature).reduce((x, m) => x + Math.max(0, stats(m).p), 0), 0);
  const danger = () => incoming >= q.life || q.life - incoming <= Math.max(6, Math.ceil(nextSwing * .6));
  const cmdLethal = a => a.isCmd && (q.cmdDmg[a.owner + ':' + a.name] || 0) + stats(a).p >= 21;
  // fight one attacker vs one blocker: who dies? (first strike, double strike, deathtouch, indestructible)
  const fight = (a, b) => {
    const sa = stats(a), sb = stats(b), aFS = sa.kw.has('first strike') || sa.kw.has('double strike'), bFS = sb.kw.has('first strike') || sb.kw.has('double strike');
    const aKills = sa.p > 0 && (sa.kw.has('deathtouch') || sa.p >= sb.t - (b.dmg || 0)) && !sb.kw.has('indestructible');
    const bKills = sb.p > 0 && (sb.kw.has('deathtouch') || sb.p >= sa.t - (a.dmg || 0)) && !sa.kw.has('indestructible');
    if (aFS && !bFS && aKills) return { aDies: false, bDies: true };
    if (bFS && !aFS && bKills) return { aDies: true, bDies: false };
    return { aDies: bKills, bDies: aKills };
  };
  const val = m => threat(m) + (def(m.name).token ? -3 : 0) + (m.isCmd ? 6 : 0);
  const sorted = attackers.slice().sort((a, b) => val(b) - val(a) || stats(b).p - stats(a).p);
  const take = (a, list) => { list.forEach(b => free.splice(free.indexOf(b), 1)); res.set(a.uid, list); const sa = stats(a);
    if (!sa.kw.has('trample')) incoming -= sa.p * (sa.kw.has('double strike') ? 2 : 1); else incoming -= Math.min(sa.p, list.reduce((t, b) => t + stats(b).t, 0)); };
  for (const a of sorted){
    const sa = stats(a);
    const can = free.filter(b => canBlock(b, a));
    if (!can.length) continue;
    const need = sa.kw.has('menace') ? 2 : 1;
    if (can.length < need) continue;
    if (need === 1){
      const opts = can.map(b => ({ b, f: fight(a, b) }));
      // 1) free kill: my blocker lives, theirs dies
      let pick = opts.filter(o => o.f.aDies && !o.f.bDies).sort((x, y) => val(x.b) - val(y.b))[0]?.b;
      // 2) safe wall: nobody dies but the damage is stopped
      if (!pick) pick = opts.filter(o => !o.f.bDies && !sa.kw.has('trample')).sort((x, y) => val(x.b) - val(y.b))[0]?.b;
      // 3) good trade: both die and theirs is worth more (or I'm in danger)
      if (!pick) pick = opts.filter(o => o.f.aDies && o.f.bDies && (val(o.b) <= val(a) || danger())).sort((x, y) => val(x.b) - val(y.b))[0]?.b;
      if (pick){ take(a, [pick]); continue; }
      // 4) two blockers kill it and at most one of mine dies
      if (can.length >= 2 && sa.p > 0){
        const two = can.slice().sort((x, y) => stats(y).p - stats(x).p).slice(0, 2);
        const tot = two.reduce((t, b) => t + stats(b).p, 0), deadly = two.some(b => stats(b).kw.has('deathtouch'));
        if ((tot >= sa.t - (a.dmg || 0) || deadly) && !sa.kw.has('indestructible') && val(a) >= Math.min(...two.map(val))){ take(a, two); continue; }
      }
      // 5) chump with the least valuable creature when the hit is too dangerous to take
      if (danger() || cmdLethal(a)){ const ch = can.slice().sort((x, y) => val(x) - val(y))[0]; if (val(ch) < val(a) + 4 || incoming >= q.life || cmdLethal(a)) take(a, [ch]); }
    } else {
      // menace: need two — do it when that kills it cheaply or when I'm in danger
      const two = can.slice().sort((x, y) => stats(y).p - stats(x).p).slice(0, 2), tot = two.reduce((t, b) => t + stats(b).p, 0);
      if (tot >= sa.t - (a.dmg || 0) || danger() || cmdLethal(a)) take(a, two);
    }
  }
  return res;
}
function botMulligan(p){
  const lands = p.hand.filter(c => def(c.name).land).length;
  return (lands < 2 || lands > 5) && p.mull < 2;
}
function botDiscard(p){
  while (p.hand.length > 7){ const c = p.hand.slice().sort((a, b) => discardValue(p, a) - discardValue(p, b))[0]; p.hand.splice(p.hand.indexOf(c), 1); p.gy.push(c); event('discard', { card: c, player: p }); log(`${p.name} discards ${c.name}`, p.i); }
}
// bots cast instant removal on your turn's end step
async function botInstants(p){
  for (const c of p.hand.slice()){
    const d = def(c.name);
    if (!flashOK(p, c) || d.rules.spell?.some(e => e.t === 'counter')) continue;
    if (cardScore(p, c, false) > 15 && canCast(p, c, false)) await cast(p, c, false);
  }
}

/* ---------------------------------------------------------------------
   Turn loop
   --------------------------------------------------------------------- */
async function setupFormats(){
  let ex = null; try { ex = await (await fetch('forge/extras.json')).json(); } catch {}
  if (!ex) return;
  await setupUnfinity(ex);
  if (G.planechase){
    const deck = RNG.shuffle([...ex.planes]).slice(0, 18).concat(RNG.shuffle([...ex.phenomena]).slice(0, 2));
    RNG.shuffle(deck);
    try { await DS.ensureCards(deck); await F.load(deck); } catch {}
    G.planarDeck = deck;
    while (G.planarDeck.length && (def(G.planarDeck[0]).forge?.types || []).includes('Phenomenon')) G.planarDeck.push(G.planarDeck.shift());
    const first = G.planarDeck.shift();
    G.plane = { uid: 'plane' + uid(), name: first, remembered: [], chosen: {} };
    log(`🌐 Planechase: the game starts on ${nm(first)}`, 0);
    event('planeswalkTo', { card: G.plane });
  }
  if (G.archenemy != null){
    const a = P(G.archenemy); const deck = RNG.shuffle([...ex.schemes]).slice(0, 20);
    try { await DS.ensureCards(deck); await F.load(deck); } catch {}
    a.schemeDeck = deck; G.schemes = [];
    log(`😈 ${a.name} is the Archenemy`, a.i);
  }
  await runTriggers();
}
/* ---- Unfinity: Attractions, stickers, tickets ---- */
const UN_RX = /OpenAttraction|VisitAttraction|PutSticker|StickerSheet|TICKET|RolledToVisitAttractions/;
async function setupUnfinity(ex){
  for (const p of G.players){
    const uses = [...p.lib, ...p.hand, ...p.cz].some(c => { const f = def(c.name).forge; return f && UN_RX.test(JSON.stringify([f.A, f.T, f.K, f.svars])); });
    if (!uses) continue;
    const at = RNG.shuffle([...ex.attractions]).slice(0, 10);
    p.attractionDeck = at.map(a => ({ name: a.n, lights: RNG.pick(a.l) }));
    const sheets = RNG.shuffle([...ex.stickers]).slice(0, 3);
    try { await DS.ensureCards([...at.map(a => a.n), ...sheets]); await F.load([...at.map(a => a.n), ...sheets]); } catch {}
    p.stickers = [];
    for (const sn of sheets){ const C = def(sn).forge; if (!C) continue; const k = (C.K.find(x => x.startsWith('StickerSheet:')) || '').slice(13).split(','); for (const v of k){ const raw = C.svars[v]; if (!raw) continue; const pp = F.parseParams('X | ' + raw).p; p.stickers.push({ sheet: sn, id: v, kind: pp.Kind, word: pp.Word, tickets: +pp.Tickets || 0, power: pp.Power, toughness: pp.Toughness, text: pp.Text || '', ability: pp.Ability, triggers: pp.Triggers, C }); } }
    log(`🎪 ${p.name} brings an Attraction deck and 3 sticker sheets`, p.i);
  }
}
async function openAttraction(p){
  if (!p.attractionDeck?.length){ log(`${p.name} has no Attraction deck`, p.i); return; }
  const a = p.attractionDeck.shift();
  const m = enterBattlefield(p, { name: a.name }, {}); m.lights = a.lights;
  log(`🎡 ${p.name} opens ${nm(a.name)} (lights ${a.lights.join(', ')})`, p.i);
  await runTriggers();
}
async function rollToVisit(p){
  const ats = p.bf.filter(m => (def(m.name).sub || []).includes('Attraction') || (def(m.name).forge?.types || []).includes('Attraction'));
  if (!ats.length) return;
  const [r] = await rollDice(p, 6, 1, 'Roll to visit your Attractions', ats.map(m => ({ lo: 0, hi: -1, text: `${nm(m.name)}: lit ${(m.lights || [6]).join(', ')}` })));
  log(`🎲 ${p.name} rolls ${r} to visit Attractions`, p.i);
  event('rolldie', { player: p, amount: r, visit: true });
  for (const m of ats) if ((m.lights || [6]).includes(r)){
    const C = def(m.name).forge, vk = (C?.K || []).find(k => k.startsWith('Visit:'));
    const sa = vk && F.sv(C, vk.slice(6));
    log(`🎡 Visit: ${nm(m.name)}`, p.i);
    event('visit', { card: m, player: p });
    if (sa) await FR.run(sa, { C, src: m, srcPerm: m, p, remembered: [], chosen: {} });
  }
  await runTriggers();
}
async function putSticker(p, o, kind){
  if (!p.stickers?.length) return false;
  const tix = (p.pc || {}).TICKET || 0;
  const pool = p.stickers.filter(st => (!kind || st.kind === kind) && st.tickets <= tix);
  if (!pool.length) return false;
  const label = st => st.kind === 'Name' ? `Name: “${st.word}”` : st.kind === 'Art' ? 'Art sticker' : st.kind === 'PT' ? `${st.power}/${st.toughness} (${st.tickets} tickets)` : `Ability: ${st.text} (${st.tickets} tickets)`;
  const pick = ai(p) ? pool.slice().sort((a, b) => b.tickets - a.tickets)[0] : pool[await askOption(p, `Put a sticker on ${nm(o.name)}`, pool.map(label))];
  if (!pick) return false;
  if (pick.tickets){ p.pc.TICKET -= pick.tickets; }
  p.stickers.splice(p.stickers.indexOf(pick), 1);
  (o.stickers ||= []).push({ kind: pick.kind, word: pick.word, text: pick.text });
  if (findPerm(o.uid)){
    if (pick.kind === 'PT') o.perm = [...(o.perm || []), { setP: +pick.power || 0, setT: +pick.toughness || 0, p: 0, tg: 0, kw: [] }];
    if (pick.kind === 'Ability'){
      if (pick.ability){ const sa = F.sv(pick.C, pick.ability); if (sa){ const c = parseForgeCost(sa.p.Cost || '0'); (o.extraActs ||= []).push({ cost: c, sa, text: pick.text, forge: true, C: pick.C }); } }
      if (pick.triggers) for (const tn of String(pick.triggers).split(',')){ const raw = pick.C.svars[tn.trim()]; if (raw){ const T = F.parseParams('X | ' + raw).p; (o.extraTrigs ||= []).push({ T, C: pick.C }); } }
    }
  }
  log(`🏷️ ${p.name} puts a ${pick.kind === 'PT' ? 'power/toughness' : pick.kind.toLowerCase()} sticker on ${nm(o.name)}`, p.i);
  event('sticker', { player: p, card: o });
  return true;
}
async function planeswalk(p){
  if (!G.plane) return;
  const old = G.plane; event('planeswalkFrom', { card: old });
  G.planarDeck.push(old.name);
  const next = G.planarDeck.shift();
  G.plane = { uid: 'plane' + uid(), name: next, remembered: [], chosen: {} };
  log(`🌐 ${p.name} planeswalks to ${nm(next)}`, p.i);
  event('planeswalkTo', { card: G.plane });
  await runTriggers();
}
async function planarRoll(p, free){
  if (!G.plane) return false;
  const cost = free ? 0 : (p.planarRolls || 0);
  if (cost){ const plan = planPayment(p, { g: cost, col: [], hy: [], x: 0 }, 0); if (!plan) return false; pay(p, plan); }
  if (!free) p.planarRolls = (p.planarRolls || 0) + 1;
  const [r] = await rollDice(p, 6, 1, 'Roll the planar die', [{ lo: 1, hi: 1, text: 'Chaos — the plane\'s chaos ability happens' }, { lo: 2, hi: 5, text: 'Blank' }, { lo: 6, hi: 6, text: 'Planeswalk to the next plane' }]);
  const result = r === 1 ? 'Chaos' : r === 6 ? 'Planeswalk' : 'Blank';
  log(`🎲 ${p.name} rolls the planar die: ${result.toLowerCase()}`, p.i);
  event('planarDie', { player: p, result });
  if (result === 'Chaos') event('chaos', { player: p });
  await runTriggers();
  if (result === 'Planeswalk') await planeswalk(p);
  return true;
}
async function setInMotion(p){
  if (!p.schemeDeck?.length) return;
  const name = p.schemeDeck.shift(), obj = { uid: 'scheme' + uid(), name, ctrl: p.i, remembered: [], chosen: {} };
  const f0 = def(name).forge, ongoing = [...(f0?.sup || []), ...(f0?.types || [])].includes('Ongoing') || /Ongoing/.test(def(name).type || '');
  G.schemes.push(obj);
  log(`😈 ${p.name} sets ${nm(name)} in motion`, p.i);
  event('setInMotion', { card: obj, player: p });
  await runTriggers();
  if (!ongoing){ G.schemes = G.schemes.filter(x => x !== obj); p.schemeDeck.push(name); }
}
async function abandon(obj){
  if (!obj || !G.schemes) return;
  G.schemes = G.schemes.filter(x => x !== obj && x.uid !== obj.uid);
  const a = P(obj.ctrl); if (a?.schemeDeck) a.schemeDeck.push(obj.name);
  log(`${nm(obj.name)} is abandoned`, obj.ctrl);
  event('abandoned', { card: obj });
}
async function runGame(){
  await setupFormats();
  // mulligans
  for (const p of G.players){
    draw(p, 7);
    while (true){
      let again;
      if (p.bot || G.autopilot) again = botMulligan(p);
      else again = await askMulligan(p);
      if (!again) break;
      p.mull++; p.lib.push(...p.hand); p.hand = []; shuffle(p.lib); draw(p, 7);
      log(`${p.name} mulligans`, p.i);
    }
    // put back cards for each mulligan after the first (Commander: first is free)
    for (let k = 1; k < p.mull; k++){
      let c = p.hand.slice().sort((a, b) => discardValue(p, a) - discardValue(p, b))[0];
      if (!p.bot && !G.autopilot) c = await askCard(p, p.hand, `Mulligan: choose a card to put on the bottom (${k} of ${p.mull - 1})`) || c;
      p.hand.splice(p.hand.indexOf(c), 1); p.lib.push(c);
    }
  }
  // "If this is in your opening hand, you may begin the game with it on the battlefield"
  for (const p of G.players) for (const c of p.hand.slice()){
    const d = def(c.name); if (!d.rules.leyline) continue;
    if (ai(p) || await askYes(p, `Begin the game with ${d.name} on the battlefield?`)){ p.hand.splice(p.hand.indexOf(c), 1); enterBattlefield(p, c, { from: 'Hand' }); log(`${p.name} begins with ${d.name} on the battlefield`, p.i); }
  }
  forgeQueue.length = 0;
  G.active = 0; G.turn = 1;
  save();
  const game = G;
  while (G === game && !G.over){
    await new Promise(r => setTimeout(r, 0));   // never let a game lock up the page
    if (G.turn > 300){ G.over = true; log('Game called a draw after 300 turns', 0); draw_(); break; }
    if (P(G.active).skipTurns > 0){ P(G.active).skipTurns--; log(`${P(G.active).name} skips their turn`, G.active); }
    else { try { await takeTurn(P(G.active)); } finally { G.ctl = null; G.viewAs = null; } }
    if (G.over) break;
    // extra turns first, then the next living player
    const extra = (G.extraTurns || []).filter(i => !P(i).lost);
    while (extra.length && extraTurnSkipped(P(extra[0]))){ log(`${P(extra[0]).name} skips an extra turn`, extra[0]); extra.shift(); G.extraTurns = extra.slice(); }
    if (extra.length && (G.extraRun || 0) < 5){ G.extraRun = (G.extraRun || 0) + 1; G.extraTurns = extra.slice(1); G.active = extra[0]; log(`⏩ ${P(G.active).name} takes an extra turn`, G.active); }
    else { G.extraRun = 0; G.extraTurns = []; { let n0 = 0; do { G.active = (G.active + 1) % G.players.length; } while (P(G.active).lost && ++n0 <= G.players.length); if (n0 > G.players.length){ G.over = true; log('🤝 Everyone has lost — the game is a draw', 0); } } }
    if (G.active === 0) G.round++;
    G.turn++;
    save();
    if (G.turn > 400){ log('Game stopped after 400 turns.'); G.over = true; }
  }
  save(); draw_();
  onGameOver();
}
async function takeTurn(p){
  G.phase = 'untap'; draw_();
  // day / night: check what the previous turn's active player cast
  if (G.daynight && G.turn > 1){ if (G.daynight === 'day' && (G.lastActiveCasts || 0) === 0) setDayNight('night'); else if (G.daynight === 'night' && (G.lastActiveCasts || 0) >= 2) setDayNight('day'); }
  G.activeCasts = 0;
  for (const q of G.players) if (!q.blessing && q.bf.length >= 10 && q.bf.some(o => def(o.name).rules.ascend)){ q.blessing = true; log(`🏙️ ${q.name} gets the city's blessing`, q.i); }
  // phasing: phased-out permanents return, permanents with phasing leave
  phaseIn(p);
  for (const m of p.bf.slice()) if (def(m.name).rules.phasing) phaseOut(m);
  const slaved = G.mindslaved?.[p.i];
  if (slaved != null && !P(slaved).lost){
    delete G.mindslaved[p.i]; G.ctl = { victim: p.i, by: slaved };
    if (!P(slaved).bot && !G.autopilot){ G.viewAs = p.i; log(`🧠 You control ${p.name}'s turn — you make every choice for them`, slaved); UI.prompt = `You're playing ${p.name}'s turn. Their hand and permanents are at the bottom.`; }
    else { p.slavedTurn = G.turn; log(`🧠 ${P(slaved).name} controls ${p.name}'s turn`, slaved); }
  }
  const skip = (G.skips || []).filter(k => k.i === p.i);
  const skipped = ph => { const k = skip.find(k => k.phase === ph); if (k){ G.skips.splice(G.skips.indexOf(k), 1); log(`${p.name} skips their ${ph} step`, p.i); return true; } return false; };
  const skipUntap = skipped('untap') || await skipStep(p, 'untap');
  for (const m of skipUntap ? [] : p.bf){
    if (m.exertSkip){ m.exertSkip = false; m.sick = false; continue; }
    m.sick = false; m.usedLoyalty = false; m.loyaltyUses = 0; m.wasBlocked = false; m.removedFromCombat = false;
    if (m.tapped && def(m.name).rules.mayStayTapped && (ai(p) || await askYes(p, `Leave ${nm(m.name)} tapped?`))) continue;
    if (m.tapped){ if (FR && FR.replace('Untap', { card: m }).cancel) continue; m.tapped = false; event('untap', { card: m }); }
  }
  if (FR && !skipUntap){ const st = FR.staticsOf('UntapOtherPlayer'); if (st.length) for (const q of G.players) if (q !== p && !q.lost) for (const m of q.bf) if (m.tapped && st.some(([S, c2]) => c2.p === q && (!S.ValidCard || FR.valid(S.ValidCard, m, c2)))){ m.tapped = false; event('untap', { card: m }); } }
  G.maxHitTurn = 0;
  for (const q of G.players){ q.sacTurn = 0; q.spentTurn = 0; q.damagedTurn = false; q.castTurn = 0; q.combatHitTurn = false; q.lifeGainedTurn = 0; q.drawnTurn = 0; q.lifeLostTurn = 0; q.attackedTurn = false; q.leftBfTurn = false; q.landTurn = false; for (const m of q.bf) m.enteredThisTurn = false; }
  G.loop = null; G.attackersTurn = 0; G.diedThisTurn = 0; G.castThisTurn = 0; G.countersTurn = 0; G.leftGyTurn = 0; G.damageTurn = 0; G.stack = [];
  G.effects = (G.effects || []).filter(e => e.until !== 'NextTurn:' + p.i);
  if (p.protTurn != null && p.protTurn < G.turn) { p.prot = []; }
  event('phase', { phase: 'untap', player: p });
  p.landsPlayed = 0;
  if ((p.floating || 0) > 0 && FR && FR.staticOn('ManaBurn', () => true) && !(FR.staticsOf('UnspentMana').length)){ loseLife(p, p.floating); log(`🔥 ${p.name} takes ${p.floating} mana burn`, p.i); }
  if (!(FR && (FR.staticsOf('UnspentMana').some(([S, c2]) => !S.ValidPlayer || (S.ValidPlayer === 'You' ? c2.p === p : true)) || FR.replList('LoseMana').some(({ R, ctx }) => !R.ValidPlayer || FR.vmatch(R.ValidPlayer, p, ctx))))) p.floating = 0;
  log(`— Turn ${G.turn}: ${p.name} —`, p.i);
  if (skipUntap) for (const m of p.bf) m.sick = false;
  G.phase = 'upkeep';
  const skipUpkeep = await skipStep(p, 'upkeep');
  if (!skipUpkeep) event('phase', { phase: 'upkeep', player: p });
  if (G.initiative === p.i){ log(`🗝️ ${p.name} ventures into the Undercity (initiative)`, p.i); await venture(p, true); }
  G.skipDraw = skipped('draw'); G.skipCombat = skipped('combat');
  if (!skipUpkeep){
  await upkeepKeywords(p);
  for (const nm0 of p.epic || []){ await E.copySpell(p, { uid: uid(), name: nm0 }); }
  for (const m of p.bf) queueTriggers(p, m, 'upkeep');
  for (const q of alive()) for (const m of q.bf) queueTriggers(q, m, 'eachUpkeep');
  }
  await runTriggers();
  if (G.over) return;
  G.phase = 'draw';
  if (!(G.turn === 1) && !G.skipDraw && !(await skipStep(p, 'draw'))) await drawAsk(p, 1);
  G.skipDraw = false;
  event('phase', { phase: 'draw', player: p });
  for (const m of p.bf) queueTriggers(p, m, 'drawstep');
  await runTriggers();
  G.phase = 'main1'; draw_();
  if (p.rad > 0){
    const milled = p.lib.splice(0, p.rad); p.gy.push(...milled);
    const nonland = milled.filter(c => !def(c.name).land).length;
    if (nonland){ if (FR && FR.staticsOf('GainLifeRadiation').some(([S, c2]) => !S.ValidPlayer || c2.p === p)) gainLife(p, nonland); else loseLife(p, nonland); p.rad = Math.max(0, p.rad - nonland); }
    log(`☢️ ${p.name} mills ${milled.length} from radiation${nonland ? `, loses ${nonland} life` : ''}`, p.i);
    if (milled.length) event('mill', { player: p, cards: milled });
  }
  if (G.archenemy === p.i) await setInMotion(p);
  p.planarRolls = 0;
  for (const nm0 of p.paradigms || []) if (ai(p) || await askYes(p, `Paradigm: cast a copy of ${nm(nm0)}?`)) await E.copySpell(p, { uid: uid(), name: nm0 });
  for (const m of p.bf) queueTriggers(p, m, 'main');
  event('phase', { phase: 'main1', player: p });
  for (const m of p.bf) if (def(m.name).saga && m.cn) forgeQueue.push({ saga: true, m, p });
  await runTriggers();
  await rollToVisit(p);
  if (G.plane && ai(p)) await planarRoll(p);
  if (ai(p)) await botMain(p); else await humanPhase(p, 'main1');
  if (G.over || p.lost) return;
  let combats = 1;
  if (G.skipCombat){ combats = 0; G.skipCombat = false; }
  for (let c = 0; c < combats && c < 3 && !G.endTurnNow; c++){
    G.phase = 'combat'; draw_();
    for (const m of p.bf) queueTriggers(p, m, 'combat');
    event('phase', { phase: 'combat', player: p });
    await runTriggers();
    if (ai(p)) for (const v of p.bf.slice()){
      const vd = def(v.name); if (!vd.rules.crew || isCreature(v) || v.tapped) continue;
      const small = p.bf.filter(o => o !== v && isCreature(o) && !o.tapped && !canAttack(o)).reduce((a, o) => a + stats(o).p, 0);
      const weak = p.bf.filter(o => o !== v && isCreature(o) && !o.tapped).sort((a, b) => stats(a).p - stats(b).p);
      let sum = 0, cost = 0; for (const o of weak){ if (sum >= vd.rules.crew) break; sum += stats(o).p; cost += stats(o).p; }
      if (sum >= vd.rules.crew && (vd.p || 0) > cost) await crewVehicle(p, v, vd.rules.crew);
    }
    const atk = p.slavedTurn === G.turn ? [] : ai(p) ? botAttacks(p) : await askAttacks(p);
    if (!atk.length && FR && p.slavedTurn !== G.turn){
      const req = FR.staticsOf('PlayerMustAttack').find(([S, ctx]) => ctx.p !== p && !ctx.p.lost);
      const able = p.bf.filter(canAttack).sort((x, y) => threat(x) - threat(y));
      if (req && able.length){ atk.push({ m: able[0], to: req[1].p.i }); log(`${nm(able[0].name)} must attack ${req[1].p.name}`, p.i); }
    }
    await combat(p, atk);
    if (G.extraCombat){ G.extraCombat = false; combats++; for (const m of p.bf) if (isCreature(m)) m.tapped = false; }
    if (G.over || p.lost) return;
  }
  if (!G.endTurnNow){
  G.phase = 'main2'; draw_();
  if (ai(p)) await botMain(p); else await humanPhase(p, 'main2');
  if (G.over || p.lost) return;
  }
  if (!G.endTurnNow){
  G.phase = 'end'; draw_();
  for (const m of p.bf) queueTriggers(p, m, 'endstep');
  for (const q of alive()) for (const m of q.bf) queueTriggers(q, m, 'eachEnd');
  event('phase', { phase: 'end', player: p });
  await runTriggers();
  if (G.monarch != null && !P(G.monarch).lost && G.monarch === p.i){ await drawAsk(p, 1); log(`👑 ${p.name} draws for being the monarch`, p.i); }
  // others get a window for instants
  for (const q of opps(p)){ if (ai(q)) await botInstants(q); else await asSelf(q, () => humanInstantWindow(q, p)); }
  }
  if (G.endTurnNow){ G.stack = []; log('⏹ The turn ends', p.i); G.endTurnNow = false; }
  G.lastActiveCasts = G.activeCasts || 0;
  await endTurnKeywords(p);
  // cleanup
  if (ai(p)) botDiscard(p); else while (p.hand.length > 7){ const c = await askCard(p, p.hand, `Discard down to 7 (${p.hand.length - 7} more)`) || p.hand[0]; p.hand.splice(p.hand.indexOf(c), 1); p.gy.push(c); event('discard', { card: c, player: p }); }
  if (forgeQueue.length) await runTriggers();
  for (const q of G.players) for (const m of q.bf){ if (!(FR && FR.staticOn('NoCleanupDamage', (S, c2) => !S.ValidCard || FR.valid(S.ValidCard, m, c2)))) m.dmg = 0; m.eot = []; m.deathtouched = false; m.regen = 0; }
  // "until end of turn" effects end; borrowed creatures go home
  G.effects = (G.effects || []).filter(e => !e.until || e.until === 'Permanent' || (e.until !== 'EOT' && e.until !== 'UntilEndOfTurn' && e.until !== 'EndOfTurn'));
  G.delayed = (G.delayed || []).filter(dl => !dl.done && G.turn - dl.turn < 6);
  for (const g of G.giveBack || []){ const m = findPerm(g.uid); if (m && m.ctrl !== g.to){ const from = P(m.ctrl); from.bf = from.bf.filter(x => x !== m); m.ctrl = g.to; if (!P(g.to).lost) P(g.to).bf.push(m); } }
  G.giveBack = [];
  for (const t of G.textEOT || []){ const m = findPerm(t.uid); if (m) m.name = t.name; }
  G.textEOT = [];
  checkState();
}
async function endTurnKeywords(p){
  for (const q of G.players) for (const m of q.bf.slice()) if (m.sacAtEnd) toGrave(m, 'is sacrificed', true);
  for (const m of p.bf.slice()){
    if (m.unearthed){ delete m.unearthed; leave(m, 'ex'); log(`${nm(m.name)} is exiled (unearth)`, p.i); continue; }
    if (m.dash){ delete m.dash; leave(m, 'hand'); log(`${nm(m.name)} returns to hand (dash)`, p.i); }
    else if (m.blitz){ toGrave(m, 'is sacrificed (blitz)', true); }
    else if (m.warp){ delete m.warp; const c0 = { uid: m.uid, name: m.name.split('§')[0] }; leave(m, 'ex'); const e = p.ex.find(c => c.uid === c0.uid); if (e) e.warped = true; log(`${nm(m.name)} is exiled (warp)`, p.i); }
    if (m.impending && (m.cn || {}).TIME > 0){ addCounter(m, 'TIME', -1); }
  }
}

/* ---------------------------------------------------------------------
   Unknown card text: ask the player to resolve it by hand
   --------------------------------------------------------------------- */
async function askUnknown(p, d, when){
  const r = d.rules;
  if (!r.unknown.length) return;
  const mode = G.askMode;   // 'all' | 'mine' | 'never'
  if (G.autopilot || mode === 'never' || (mode === 'mine' && ai(p))){ log(`⚠️ ${d.name}: part of its text isn't automated (skipped)`, p.i); return; }
  await askManual(p, d, r.unknown);
}

/* ---------------------------------------------------------------------
   The engine as seen by the Forge interpreter
   --------------------------------------------------------------------- */
const E = {
  showTargets: async (ctx, list) => { if (!G || G.fast || !ctx?.p || !ai(ctx.p) || !ctx.src) return; await spotlight(ctx.p, ctx.src.name, 'targets with', list.map(o => o.uid ? o.uid : 'P' + o.i)); },
  G: () => G, findPerm, allPerms, alive, opps, def, stats, has, threat, archenemy, ai, log, checkState, draw, drawAsk, changeText, exchangeText, gainLife, loseLife, damagePlayer, hurt,
  toGrave, leave, enterBattlefield, afterEnter, event, addCounter, tokenFromForge, shuffle, discardValue, lose, castFree,
  ownerOf: c => ownerOfCard(c),
  toGy,
  queueSA: (sa, ctx) => forgeQueue.push({ sa, ctx }),
  copySpell: async (p, card) => {
    const d = def(card.name);
    if (FR && FR.selfStatics(card, 'CantBeCopied', p, 'Stack').length){ log(`${d.name} can't be copied`, p.i); return null; }
    if (FR && !card.extraCopy && FR.replList('CopySpell').some(({ R, ctx }) => !R.ValidPlayer || FR.vmatch(R.ValidPlayer, p, ctx))){ log(`One more copy (${d.name})`, p.i); await E.copySpell(p, Object.assign({}, card, { uid: uid(), extraCopy: true })); }
    log(`📄 ${p.name} copies ${d.name}`, p.i);
    event('copy', { card, player: p });
    if (d.permanent){ const m = enterBattlefield(p, { name: card.name }, { token: true }); await runTriggers(); return m; }
    const copy = { uid: uid(), name: card.name, x: card.x || 0, copy: true, caster: p.i };
    if (d.forge && d.rules.spellSA) await FR.run(d.rules.spellSA, { C: d.forge, src: copy, p, x: card.x || 0, remembered: [], chosen: {} });
    else if (!d.forge) await resolve(p, (d.rules.spell || []).filter(e => e.t !== 'counter'), null, { name: d.name, x: card.x || 0 });
  },
  kwNum: (m, k) => { const C = def(m.name).forge; const line = C && C.K.find(x => x.startsWith(k + ':')); return line ? +line.split(':')[1] || 1 : 0; },
  bestBasics: (who, pool, n) => { const out = []; const rest = pool.slice(); for (let i = 0; i < n && rest.length; i++){ const lib = who.lib; const idx = bestBasic(Object.assign({}, who, { lib: rest })); const pick = rest[idx >= 0 ? idx : 0]; out.push(pick); rest.splice(rest.indexOf(pick), 1); } return out; },
  askTarget: (p, perms, players, why, optional) => askTarget(p, perms, players, why, optional),
  askCard: (p, cards, title, optional) => askCard(p, cards, title, optional),
  askYes: (p, q) => askYes(p, q),
  rollDice, flipCoin, askOption, askText, askPile, askOrder, sortTop,
  openAttraction, putSticker,
  commandObjects: () => G ? [...(G.plane ? [Object.assign(G.plane, { ctrl: G.active })] : []), ...(G.schemes || [])] : [],
  planeswalk, planarRoll, setInMotion, abandon,
  ensureCard: async n => { try { await DS.ensureCards([n]); await F.load([n]); } catch {} },
  venture, takeInitiative, ringTempts, isBearer, phaseOut, setDayNight, turnFaceUp, faceDownKey,
  askNumber: (t, a, b, v) => askNumber(t, a, b, v),
  chooseModes: (p, name, labels, n) => chooseModes(p, name, labels, n),
  canPayMana: (q, str) => { const k = parseForgeCost(str); return !!(k && planPayment(q, { g: k.mana || 0, col: k.colors || [], hy: k.hy || [], x: 0 }, 0)); },
  payMana: async (q, str) => { const k = parseForgeCost(str); if (!k) return false; const plan = planPayment(q, { g: k.mana || 0, col: k.colors || [], hy: k.hy || [], x: 0 }, 0); if (!plan) return false; pay(q, plan); return true; },
  giveControl: (o, to) => { const from = ctrlOf(o), dest = P(to); if (!from || !dest || from === dest) return; if (FR && FR.staticOn('CantGainControl', (S, c2) => !S.ValidCard || FR.valid(S.ValidCard, o, c2))) return; from.bf = from.bf.filter(x => x !== o); o.ctrl = to; dest.bf.push(o); event('control', { card: o, player: dest }); },
  restartGame: async (p0, prm, src) => {
    const kept = c => !!(src && c.exiledBy === src.uid);
    log('🔄 The game restarts', p0.i);
    for (const q of G.players){
      const all = [...q.bf.map(m => ({ uid: m.uid, name: m.name.split('§')[0], token: m.token })).filter(c => !c.token), ...q.hand, ...q.gy, ...q.lib, ...q.ex.filter(c => !kept(c))];
      q.bf = []; q.hand = []; q.gy = []; q.ex = q.ex.filter(kept); q.lib = []; q.cz = [];
      for (const c of all){ if (q.cmdNames.includes(c.name)) q.cz.push({ uid: c.uid, name: c.name }); else q.lib.push({ uid: c.uid, name: c.name }); }
      shuffle(q.lib); q.life = q.startLife || 40; q.poison = 0; q.cmdDmg = {}; q.casts = {}; draw(q, 7);
    }
    G.active = p0.i;   // the cards Karn exiled come back through its own next step
  },
  payWard: async (q, w, o) => {
    const c = parseForgeCost(/^\d+$/.test(String(w)) ? String(w) : String(w)); if (!c) return false;
    const can = (!c.life || q.life > c.life) && planPayment(q, { g: c.mana || 0, col: c.colors || [], hy: c.hy || [], x: 0 }, 0) && (!c.discard || q.hand.length);
    if (!can) return false;
    const yes = ai(q) ? true : await askYes(q, `${nm(o.name)} has ward (${w}). Pay it? (If not, your spell or ability is countered.)`);
    if (!yes) return false;
    return !!(await payAbility(q, o, c));
  },
  payUnless: async (q, cost, ctx) => {
    const n = parseInt(cost) || 0, plan = planPayment(q, { g: n, col: [], hy: [], x: 0 }, 0);
    if (!plan) return false;
    const yes = ai(q) ? poolSize(q) - n >= 3 : await askYes(q, `${nm(ctx.src.name)}: pay {${n}}? (otherwise ${ctx.p.name} gets the effect)`);
    if (yes){ pay(q, plan); log(`${q.name} pays {${n}}`, q.i); }
    return yes;
  },
};
FR = F ? F.runtime(E) : null;

/* ---------------------------------------------------------------------
   Save / load
   --------------------------------------------------------------------- */
function save(){ try { localStorage.setItem('ds_game', JSON.stringify({ G, uidN })); } catch {} }
function load(){ try { const j = JSON.parse(localStorage.getItem('ds_game') || 'null'); return j; } catch { return null; } }

/* =====================================================================
   SCREEN
   ===================================================================== */
const css = `
#v-play .pl-top{display:flex;gap:6px;overflow-x:auto;padding-bottom:6px}
.opp{flex:1 0 108px;background:var(--panel);border:2px solid var(--line);border-radius:14px;padding:6px;text-align:left;min-height:0;display:flex;gap:6px;align-items:center}
.opp.act{border-color:var(--accent)} .opp.dead{opacity:.35} .opp.sel{border-color:var(--good);box-shadow:0 0 0 2px var(--good)}
.opp img{width:34px;height:34px;border-radius:8px;object-fit:cover;flex:none;background:var(--panel2)}
.opp b{display:block;font-size:13px;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.opp .lf{font:700 20px Cinzel,serif;color:var(--ink)}
.opp small{display:block;font-size:11px;color:var(--dim)}
.phase{display:flex;align-items:center;gap:8px;margin:6px 0;font-size:13px;color:var(--dim)}
.phase b{color:var(--accent)}
.logline{font-size:13px;background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:6px 10px;margin-bottom:8px;min-height:34px;cursor:pointer}
.zone{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:8px;margin-bottom:8px}
.zone h4{margin:0 0 6px;font:600 12px Inter;color:var(--dim)}
.cards{display:flex;flex-wrap:wrap;gap:6px}
.pc{position:relative;width:66px;border:0;padding:0;background:none;border-radius:8px;min-height:0}
.pc img,.pc .nm{width:66px;aspect-ratio:63/88;border-radius:6px;object-fit:cover;display:block;background:var(--panel2)}
.pc .nm{display:flex;align-items:center;justify-content:center;text-align:center;font-size:10px;padding:3px;color:var(--ink);border:1px solid var(--line);overflow:hidden}
.pc.tap img,.pc.tap .nm{transform:rotate(14deg) scale(.9);filter:brightness(.55)}
.pc .pt{position:absolute;right:-2px;bottom:-2px;background:#000c;color:#fff;font:700 11px Inter;padding:1px 5px;border-radius:6px}
.pc .pt.hurt{color:#ff9aa5}
.pc .badge{position:absolute;left:-2px;top:-2px;background:var(--accent);color:#1a1406;font:700 10px Inter;padding:1px 4px;border-radius:6px}
.pc.sick::after{content:'💤';position:absolute;right:2px;top:2px;font-size:11px}
.pc.on{outline:3px solid var(--accent);border-radius:8px}
.pc.blk{outline:3px solid var(--good)}
.pc.atk{outline:3px solid var(--bad)}
.pc.cast img{box-shadow:0 0 0 2px var(--good)}
.hand{display:flex;gap:6px;overflow-x:auto;padding:2px 2px 6px}
.hand .pc{flex:none;width:84px}.hand .pc img,.hand .pc .nm{width:84px}
.lands{display:flex;flex-wrap:wrap;gap:6px}
.land{font-size:12px;padding:4px 8px;border-radius:8px;background:var(--panel2);border:1px solid var(--line);min-height:30px}
.land.t{opacity:.45}
.actbar{position:sticky;bottom:calc(var(--safe-b) + 66px);z-index:12;display:flex;gap:6px;background:var(--bg);padding:8px 0}
.actbar .pri{flex:1}
.lifebar{display:flex;align-items:center;gap:10px}
.lifebar .lf{font:700 26px Cinzel,serif}
.setup .deckpick{display:flex;flex-direction:column;gap:6px}
.unk{font-size:13px;margin:4px 0 0;padding-left:16px;color:var(--dim)}
.unk li{margin:2px 0}
.cov{display:flex;align-items:center;gap:8px;font-size:13px}
.cov .bar{flex:1;height:6px}
.manual{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.dieRow{display:flex;gap:12px;justify-content:center;flex-wrap:wrap;margin:14px 0}
.die{width:84px;height:84px;border-radius:18px;background:var(--card,#1d2230);border:2px solid var(--line);display:flex;align-items:center;justify-content:center;font:800 34px Inter,system-ui;color:var(--ink,#fff)}
.die.kept{border-color:var(--acc,#6aa7ff)} .die.drop{opacity:.35}
.die.tumble{animation:tumble .12s linear infinite}
@keyframes tumble{0%{transform:rotate(0) scale(1)}50%{transform:rotate(14deg) scale(.92)}100%{transform:rotate(-10deg) scale(1)}}
.coin{width:110px;height:110px;border-radius:50%;margin:14px auto;display:flex;align-items:center;justify-content:center;font:800 18px Inter,system-ui;background:radial-gradient(circle at 35% 30%,#ffe28a,#c99a1e);color:#3a2a00;border:3px solid #a57c12}
.coin.spin{animation:spin .5s linear infinite}
@keyframes spin{0%{transform:rotateY(0)}100%{transform:rotateY(360deg)}}
.outc{padding:6px 10px;border-radius:10px;border:1px solid var(--line);margin:4px 0;font-size:14px}
.outc.hit{border-color:var(--acc,#6aa7ff);background:rgba(106,167,255,.15);font-weight:600}
.pickGrid{display:grid;gap:8px}

/* ---- full-table view (landscape) ---- */
body.rotPlay{position:fixed;top:0;left:100vw;width:100vh;height:100vw;width:100dvh;height:100dvw;left:100dvw;transform:rotate(90deg);transform-origin:top left;overflow:hidden}
body.rotPlay #sheet{max-height:92%}
body.tableOn nav.tabs{display:none}
.tbl{position:fixed;inset:0;z-index:15;background:var(--bg);display:grid;grid-template-rows:minmax(0,1fr) auto minmax(0,1.1fr) auto;gap:3px;padding:max(4px,env(safe-area-inset-top)) max(6px,env(safe-area-inset-right)) max(4px,env(safe-area-inset-bottom)) max(6px,env(safe-area-inset-left))}
body.rotPlay .tbl{padding:4px 8px}
.tb-opps{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:4px;min-height:0}
.seat{border:1px solid var(--line);border-radius:10px;background:var(--panel);display:flex;flex-direction:column;min-height:0;overflow:hidden;text-align:left;padding:0}
.seat.act{border-color:var(--accent)} .seat.dead{opacity:.35} .seat.sel{box-shadow:0 0 0 2px var(--good)} .seat.tgt,.mebox.tgt{box-shadow:0 0 0 3px #ff5d5d}
.seat .sh{display:flex;gap:6px;align-items:center;padding:2px 6px;font-size:11px;color:var(--dim);border-bottom:1px solid var(--line)}
.seat .sh b{color:var(--ink);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:40%}
.seat .sh .lf{font:700 15px Cinzel,serif;color:var(--ink)}
.seat .sb,.tb-board{flex:1;overflow:auto;padding:3px 4px;display:flex;flex-wrap:wrap;gap:3px;align-content:flex-start;min-height:0}
.tbl .pc{width:40px}.tbl .pc img,.tbl .pc .nm{width:40px;font-size:7px;padding:1px}
.tbl .pc .pt{font-size:9px;padding:0 3px} .tbl .pc .badge{font-size:8px;padding:0 3px}
.tbl .pc.tap img,.tbl .pc.tap .nm{transform:rotate(90deg) scale(.72);filter:brightness(.6)}
.tbl .grp{position:absolute;left:1px;bottom:1px;background:#000c;color:#fff;font:700 9px Inter;padding:0 3px;border-radius:5px}
.tbl .sep{width:100%;height:0}
.tb-mid{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dim);min-height:24px}
.tb-mid b{color:var(--accent)} .tb-mid .logline{flex:1;margin:0;padding:3px 8px;min-height:0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tb-mid button{min-height:26px;padding:2px 8px;font-size:12px}
.tb-me{display:grid;grid-template-columns:minmax(0,1fr) 136px;gap:4px;min-height:0}
.tb-board{border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.tb-side{display:flex;flex-direction:column;gap:4px;min-height:0;overflow:auto}
.mebox{border:1px solid var(--line);border-radius:10px;background:var(--panel);padding:4px 6px;font-size:11px;color:var(--dim)}
.mebox.act{border-color:var(--accent)} .mebox .lf{font:700 22px Cinzel,serif;color:var(--ink);margin-right:4px}
.tb-side .actbar{position:static;flex-direction:column;padding:0;background:none;gap:4px}
.opp.sel::after,.seat.sel::after{content:"⚔";position:absolute;top:2px;right:4px;font-size:18px;color:var(--bad,#f55);text-shadow:0 0 6px #000}
.opp,.seat{position:relative}
.pc.canAtk,.perm.canAtk{outline:2px dashed var(--accent);outline-offset:1px;animation:atkPulse 1.2s ease-in-out infinite}
@keyframes atkPulse{50%{outline-color:transparent}}
.pc.dragging{position:fixed;z-index:99;pointer-events:none;transform:scale(1.15) rotate(-3deg);box-shadow:0 10px 30px rgba(0,0,0,.6);transition:none}
#dropHint{position:fixed;left:0;right:0;top:0;height:55%;z-index:98;display:flex;align-items:center;justify-content:center;border:3px dashed var(--accent);background:rgba(90,255,120,.06);font:700 18px inherit;color:var(--accent);pointer-events:none;border-radius:14px}
#dropHint.hot{background:rgba(90,255,120,.18)}
.tb-side .actbar button{min-height:32px;padding:4px 6px;font-size:13px}
.tb-hand{display:flex;gap:4px;overflow-x:auto;padding:2px}
.tb-hand .pc{flex:none;width:52px}.tb-hand .pc img,.tb-hand .pc .nm{width:52px}
.tbl .zone{margin:0;padding:4px 6px}
/* ---- what the bots are doing ---- */
.spot{position:fixed;left:50%;top:42%;transform:translate(-50%,-50%);z-index:26;background:#0b0a12ee;border:2px solid var(--accent);border-radius:14px;padding:8px 10px;display:flex;gap:10px;align-items:center;pointer-events:none;max-width:86%;animation:spotIn .18s ease-out}
.spot img,.spot .nm{width:96px;border-radius:7px;display:block}
.spot .nm{aspect-ratio:63/88;background:var(--panel2);display:flex;align-items:center;justify-content:center;text-align:center;font-size:11px;padding:4px}
.spot p{margin:0;font-size:14px;line-height:1.3;color:var(--ink)} .spot small{color:var(--dim)}
@keyframes spotIn{from{opacity:0;transform:translate(-50%,-50%) scale(.9)}to{opacity:1;transform:translate(-50%,-50%)}}
.pc.tgt{outline:3px solid #ff5d5d;border-radius:8px}
svg.arrows{position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:27;overflow:visible}
.tbStack{display:flex;gap:2px}.tbStack .pc,.tbStack .pc img,.tbStack .pc .nm{width:22px}
.rotHint{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.rotHint p{margin:0;flex:1 1 100%;font-size:13px}
`;
const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

// add the Play tab
const nav = document.querySelector('nav.tabs');
nav.style.gridTemplateColumns = 'repeat(4,1fr)';
nav.insertAdjacentHTML('beforeend', `<button data-v="play"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 17.5 3 6V3h3l11.5 11.5M13 19l6-6M16 16l4 4M19 21l2-2"/></svg>Play</button>`);
document.querySelector('#app').insertAdjacentHTML('beforeend', `<section class="view" id="v-play"><div id="playRoot"></div></section>`);
nav.lastElementChild.onclick = () => { DS.go('play'); drawPlay(); };
DS.onView = v => { if (v === 'play') drawPlay(); };

let PRECONS = null;
async function precons(){
  if (PRECONS) return PRECONS;
  const r = await fetch('precons.json'); PRECONS = await r.json(); return PRECONS;
}
const setup = { mine: null, bots: [{ kind:'precon', idx:null }], askMode:'all', planechase: false, archenemy: 'none' };

function drawPlay(){
  const root = $('playRoot');
  if (G && G.live){ drawGame(); return; }
  document.body.classList.remove('rotPlay', 'tableOn');   // setup screen: always upright, tabs visible
  const saved = load();
  const S = DS.S();
  root.innerHTML = `<div class="setup">
    <div class="card"><div class="row" style="align-items:center"><div class="grow"><h2 style="margin:0">Table tool</h2><p class="small dim" style="margin:2px 0 0">For real games: life, commander damage, poison, dice</p></div><button class="pri" id="pTable">Open</button></div></div>
    ${saved?.G && !saved.G.over ? `<div class="card"><h2>Game in progress</h2><p class="small dim">Turn ${saved.G.turn} · ${saved.G.players.map(p => esc(p.name)).join(' vs ')}</p><div class="row"><button class="pri grow" id="pResume">Resume</button><button class="ghost" id="pDrop">Abandon</button></div></div>` : ''}
    <div class="card"><h2>Playtest</h2>
      <p class="small dim" style="margin-top:0">Play your deck against 1–3 bots. The bots play lands, cast spells, attack and block using the parts of each card's text the app understands.</p>
      <label class="small dim" for="pMine">Your deck</label>
      <select id="pMine" style="margin:4px 0 12px">${S.decks.length ? S.decks.map(d => `<option value="${esc(d.id)}">${esc(d.name)} (${d.cmd.length + Object.values(d.cards).reduce((a, b) => a + b, 0)})</option>`).join('') : '<option value="">— make a deck first —</option>'}<option value="precon">A precon (pick below)</option></select>
      <div id="pMinePre" class="hide" style="margin:-6px 0 12px"></div>
      <label class="small dim">Opponents</label>
      <div class="seg" id="pN" style="margin:4px 0 8px">${[1, 2, 3].map(n => `<button class="chip ${setup.bots.length === n ? 'on' : ''}" data-n="${n}">${n} bot${n > 1 ? 's' : ''}</button>`).join('')}</div>
      <div id="pBots" class="deckpick"></div>
      <label class="small dim" style="display:block;margin-top:12px">Extra formats</label>
      <div class="seg" id="pPlane" style="margin-top:4px"><button class="chip ${setup.planechase ? 'on' : ''}" data-v="1">🌐 Planechase</button></div>
      <div class="seg" id="pArch" style="margin-top:6px">${[['none', 'No Archenemy'], ['me', '😈 I\'m the Archenemy'], ['bot', '😈 A bot is']].map(([k, l]) => `<button class="chip ${setup.archenemy === k ? 'on' : ''}" data-k="${k}">${l}</button>`).join('')}</div>
      <label class="small dim" style="display:block;margin-top:12px">Card text the app can't run</label>
      <div class="seg" id="pAsk" style="margin-top:4px">${[['all', 'Ask me for every card'], ['mine', 'Ask me for my cards only'], ['never', 'Skip it']].map(([k, l]) => `<button class="chip ${setup.askMode === k ? 'on' : ''}" data-k="${k}">${l}</button>`).join('')}</div>
      <button class="pri" id="pCheck" style="width:100%;margin-top:14px">Check decks</button>
      <p class="small dim" style="margin:10px 0 0">Card rules: <a href="https://github.com/Card-Forge/forge" target="_blank" rel="noopener" style="color:var(--accent)">Forge</a> card scripts (GPL-3.0). Decklists: MTGJSON.</p>
    </div>
    <div id="pReport"></div>
  </div>`;
  if ($('pResume')) $('pResume').onclick = async () => {
    const s = load(); $('pResume').disabled = true; $('pResume').textContent = 'Loading…';
    const names = [...new Set(s.G.players.flatMap(p => [...p.lib, ...p.hand, ...p.gy, ...p.ex, ...p.cz, ...p.bf].map(c => c.cloneOf || c.name)).filter(n => !/^f?tok:/.test(n)))];
    await DS.ensureCards(names); try { await F.load(names); } catch {}
    for (const p of s.G.players) for (const m of [...p.bf, ...(p.phased || [])]) if (m.name.startsWith('ftok:')){ const k = m.name.slice(5); if (k === 'manifest' || k === 'facedown_ward'){ faceDownKey(k === 'facedown_ward'); continue; } const C = await F.token(k); tokenFromForge(k, C); }
    G = s.G; uidN = s.uidN; G.live = true; G.autopilot = false; G.effects ||= []; G.delayed ||= []; G.giveBack ||= [];
    for (const e of G.effects) e.C = def(e.srcName || '')?.forge || e.C;
    rebuildTokens(); drawGame(); runFromSave();
  };
  if ($('pDrop')) $('pDrop').onclick = () => { localStorage.removeItem('ds_game'); drawPlay(); };
  if (setup.mine) $('pMine').value = setup.mine;
  $('pMine').onchange = e => { setup.mine = e.target.value; drawMinePre(); };
  setup.mine = $('pMine').value;
  drawMinePre();
  $('pN').onclick = e => { const b = e.target.closest('button'); if (!b) return; const n = +b.dataset.n; while (setup.bots.length < n) setup.bots.push({ kind:'precon', idx:null }); setup.bots.length = n; drawPlay(); };
  $('pTable').onclick = () => tableTool();
  $('pPlane').onclick = () => { setup.planechase = !setup.planechase; $('pPlane').querySelector('button').classList.toggle('on', setup.planechase); };
  $('pArch').onclick = e => { const b = e.target.closest('button'); if (!b) return; setup.archenemy = b.dataset.k; $('pArch').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
  $('pAsk').onclick = e => { const b = e.target.closest('button'); if (!b) return; setup.askMode = b.dataset.k; $('pAsk').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); };
  drawBots();
  $('pCheck').onclick = checkDecks;
}
function preconSelect(id, val){
  return `<input type="search" id="${id}F" placeholder="Search 206 precons…" style="margin-bottom:6px"><select id="${id}" size="1" style="width:100%"></select>`;
}
async function fillPrecon(id, current, onPick){
  const list = await precons();
  const sel = $(id), f = $(id + 'F');
  if (!sel || !f) return;   // the screen changed while the list loaded
  const draw = () => {
    const q = (f.value || '').toLowerCase();
    const rows = list.map((d, i) => ({ d, i })).filter(x => !q || `${x.d.n} ${x.d.c.join(' ')} ${x.d.s} ${x.d.d}`.toLowerCase().includes(q));
    sel.innerHTML = `<option value="">Random precon</option>` + rows.slice(0, 250).map(x => `<option value="${x.i}">${esc(x.d.n)} — ${esc(x.d.c.join(' & '))} (${x.d.d.slice(0, 4)})</option>`).join('');
    if (current != null) sel.value = current;
  };
  f.oninput = draw; draw();
  sel.onchange = () => onPick(sel.value === '' ? null : +sel.value);
}
function drawMinePre(){
  const box = $('pMinePre');
  box.classList.toggle('hide', setup.mine !== 'precon');
  if (setup.mine !== 'precon') return;
  box.innerHTML = preconSelect('pMineSel');
  fillPrecon('pMineSel', setup.minePre, v => setup.minePre = v);
}
function drawBots(){
  $('pBots').innerHTML = setup.bots.map((b, i) => `<div class="zone"><div class="row"><b class="grow">Bot ${i + 1}</b>
      <div class="seg" style="margin:0" data-i="${i}">${[['precon', 'Precon'], ['paste', 'Paste a list'], ['mine', 'One of my decks']].map(([k, l]) => `<button class="chip ${b.kind === k ? 'on' : ''}" data-k="${k}">${l}</button>`).join('')}</div></div>
      <div style="margin-top:6px" id="pb${i}"></div></div>`).join('');
  $('pBots').querySelectorAll('.seg').forEach(seg => seg.onclick = e => { const x = e.target.closest('button'); if (!x) return; setup.bots[+seg.dataset.i].kind = x.dataset.k; drawBots(); });
  setup.bots.forEach((b, i) => {
    const box = $('pb' + i);
    if (b.kind === 'precon'){ box.innerHTML = preconSelect('pbs' + i); fillPrecon('pbs' + i, b.idx, v => b.idx = v); }
    else if (b.kind === 'paste'){ box.innerHTML = `<textarea id="pbt${i}" style="min-height:120px" placeholder="Paste a decklist from Moxfield, Archidekt, EDHREC…&#10;Commander&#10;1 Atraxa, Praetors' Voice&#10;&#10;Deck&#10;1 Sol Ring">${esc(b.text || '')}</textarea>`; $('pbt' + i).oninput = e => b.text = e.target.value; }
    else { const S = DS.S(); box.innerHTML = `<select id="pbm${i}">${S.decks.map(d => `<option value="${esc(d.id)}">${esc(d.name)}</option>`).join('')}</select>`; b.deck ||= S.decks[0]?.id; $('pbm' + i).value = b.deck || ''; $('pbm' + i).onchange = e => b.deck = e.target.value; }
  });
}
// turn a setup choice into { name, cmds, list:[[q,name]] }
async function deckFor(choice, label){
  const S = DS.S();
  if (choice.kind === 'mine'){ const d = S.decks.find(x => x.id === choice.deck); if (!d) throw new Error(`${label}: pick a deck`); return { name: d.name, cmds: d.cmd, companion: d.companion || null, list: Object.entries(d.cards).map(([n, q]) => [q, n]) }; }
  if (choice.kind === 'paste'){
    const p = DS.parseList(choice.text || '');
    const list = Object.entries(p.cards).map(([n, q]) => [q, n]);
    if (!list.length) throw new Error(`${label}: paste a decklist`);
    let cmds = p.cmd;
    if (!cmds.length){ const leg = list.find(([q, n]) => DS.info(n).canCmd); if (leg){ cmds = [leg[1]]; list.splice(list.indexOf(leg), 1); } }
    return { name: cmds[0] ? cmds[0].split(',')[0] : 'Pasted deck', cmds, list };
  }
  const all = await precons();
  const idx = choice.idx ?? RNG.int(all.length);
  choice.idx = idx;
  const d = all[idx];
  return { name: d.n, cmds: d.c, list: d.m.map(x => [x[0], x[1]]) };
}
async function checkDecks(){
  const rep = $('pReport');
  rep.innerHTML = `<div class="card"><p class="dim">Loading card data from Scryfall…</p><div class="bar"><i style="width:30%"></i></div></div>`;
  let decks;
  try {
    const S = DS.S();
    let mine;
    if (setup.mine === 'precon') mine = await deckFor({ kind:'precon', idx: setup.minePre }, 'Your deck');
    else { const d = S.decks.find(x => x.id === setup.mine); if (!d) throw new Error('Make a deck first, or pick a precon for yourself'); mine = { name: d.name, cmds: d.cmd, companion: d.companion || null, list: Object.entries(d.cards).map(([n, q]) => [q, n]) }; }
    if (!mine.cmds.length) throw new Error('Your deck needs a commander');
    decks = [mine];
    for (let i = 0; i < setup.bots.length; i++) decks.push(await deckFor(setup.bots[i], `Bot ${i + 1}`));
  } catch (e){ rep.innerHTML = `<div class="card"><p style="color:var(--bad)">${esc(e.message)}</p></div>`; return; }
  const names = [...new Set(decks.flatMap(d => [...d.cmds, ...(d.companion ? [d.companion] : []), ...d.list.map(x => x[1])]))];
  await DS.ensureCards(names);
  rep.querySelector('p').textContent = 'Loading card scripts…';
  try { await F.load(names); } catch (e){ console.warn('forge load failed', e); }
  for (const k of Object.keys(DEF)) if (!k.startsWith('tok:') && !k.startsWith('ftok:')) delete DEF[k];
  NM.clear();
  const missing = names.filter(n => !DS.CARDS()[n]);
  // cards that aren't legal in Commander can't be used: they're taken out of the deck for the game
  const blocked = [];
  for (const d of decks){
    const ill = n => DS.isIllegal(DS.CARDS()[n]);
    const out = [...d.cmds.filter(ill), ...d.list.filter(([q, n]) => ill(n)).map(([q, n]) => n)];
    if (out.length){ blocked.push({ deck: d.name, cards: [...new Set(out)] }); d.cmds = d.cmds.filter(n => !ill(n)); d.list = d.list.filter(([q, n]) => !ill(n)); }
  }
  // a companion only comes along if its deckbuilding condition holds
  for (const d of decks) if (d.companion){
    const iss = DS.companionIssues({ cmd: d.cmds, companion: d.companion, cards: Object.fromEntries(d.list.map(([q, n]) => [n, q])) });
    if (iss.length){ blocked.push({ deck: d.name, cards: [`${d.companion} (companion: ${iss[0][1].replace(/^Companion [^:]+: /, '')})`] }); d.companion = null; }
  }
  const noCmd = decks.find(d => !d.cmds.length);
  if (noCmd){ rep.innerHTML = `<div class="card"><p style="color:var(--bad)">${esc(noCmd.name)}'s commander isn't legal in Commander, so this deck can't be used.</p></div>`; return; }
  const report = decks.map((d, i) => {
    const cards = [...d.cmds.map(n => [1, n]), ...d.list];
    let total = 0, ok = 0; const bad = [];
    for (const [q, n] of cards){ total += q; const df = def(n); if (df.rules.ok) ok += q; else bad.push({ n, q, lines: df.rules.unknown }); }
    return { d, i, total, ok, bad };
  });
  rep.innerHTML = `${blocked.length ? `<div class="card" style="border:1px solid #ff4d4d"><h2 style="color:#ff8a8a">Not Commander-legal — left out</h2>${blocked.map(b => `<p class="small" style="margin:4px 0"><b>${esc(b.deck)}:</b> ${esc(b.cards.join(', '))}</p>`).join('')}<p class="small dim" style="margin:6px 0 0">Banned, Arena-only and silver-bordered cards can't be used. Your deck plays without them.</p></div>` : ''}<div class="card"><h2>What the app understands</h2>
    <p class="small dim" style="margin-top:0">Card rules come from the Forge project's card scripts. Every card still plays: lands make mana, creatures fight with their stats and keywords. The cards listed below have a part the app can't run yet${setup.askMode === 'never' ? ' — that part is skipped' : ' — you can fix it with Tools when it matters'}.</p>
    ${missing.length ? `<p class="small" style="color:var(--warn)">Couldn't load ${missing.length} card${missing.length > 1 ? 's' : ''} from Scryfall: ${esc(missing.slice(0, 5).join(', '))}${missing.length > 5 ? '…' : ''}. They'll play as blank cards.</p>` : ''}
    ${report.map(r => `<details style="margin-top:10px"><summary><span class="cov"><b style="min-width:0;flex:1">${esc(r.i ? 'Bot ' + r.i + ': ' : 'You: ')}${esc(r.d.name)}</b><span>${Math.round(r.ok / r.total * 100)}%</span></span>
      <div class="bar" style="width:100%;margin:6px 0"><i style="width:${r.ok / r.total * 100}%"></i></div></summary>
      <ul class="unk">${r.bad.map(b => `<li><b style="color:var(--ink)">${esc(b.n)}</b> — ${esc(b.lines.join(' / ').slice(0, 160))}</li>`).join('') || '<li>Everything automated ✓</li>'}</ul></details>`).join('')}
    <label class="toggle" style="margin-top:10px"><input type="checkbox" id="pAuto"> Watch only (a bot plays your deck too)</label>
    <label class="small dim" style="display:block;margin-top:8px">Stop to let me respond</label>
    <select id="pStop" style="margin-top:4px"><option value="smart">When an opponent does something and I can answer</option><option value="all">Everything (my own spells and every trigger too)</option><option value="never">Never — just play</option></select>
    <button class="pri" id="pStart" style="width:100%;margin-top:6px">Start game</button></div>`;
  $('pStop').value = DS.S().stopMode || 'smart';
  $('pStop').onchange = e => { DS.S().stopMode = e.target.value; DS.save?.(); };
  $('pStart').onclick = async () => {
    $('pStart').disabled = true; $('pStart').textContent = 'Loading your card versions…';
    // version pictures come from set + number already (DS.info), no preloading needed
    for (const k of Object.keys(DEF)) delete DEF[k];
    startGame(decks, $('pAuto').checked);
  };
  rep.scrollIntoView({ behavior:'smooth', block:'start' });
}
const shortName = d => (d.cmds[0] || d.name).split(/,| \/\/ /)[0].trim();
function startGame(decks, autopilot){
  uidN = 1;
  pendingTriggers.length = 0;
  G = { players: decks.map((d, i) => Object.assign(newPlayer(i, i ? shortName(d) : 'You', d.list, d.cmds, i > 0), d.companion ? { companion: { uid: uid(), name: d.companion } } : {})), turn: 1, round: 1, active: 0, phase: 'setup', log: [], over: false, monarch: null, askMode: setup.askMode, autopilot, live: true, deckNames: decks.map(d => d.name), effects: [], delayed: [], giveBack: [] };
  if (autopilot) G.players[0].name = 'You (bot)';
  G.planechase = !!setup.planechase;
  G.archenemy = setup.archenemy === 'me' ? 0 : setup.archenemy === 'bot' ? 1 + RNG.int(G.players.length - 1) : null;
  G.speed = DS.S().playSpeed || 450;
  drawGame();
  runGame().catch(e => { if (!G || G.ended) return; console.error(e); log('⚠️ The engine hit an error: ' + e.message); G.over = true; draw_(); });
}
function rebuildTokens(){
  // token defs are rebuilt from their names when a saved game loads
  for (const p of G.players) for (const m of p.bf) if (m.name.startsWith('tok:') && !DEF[m.name]){
    const [, nm, pt, kw, kind] = m.name.split(':'); const [pp, tt] = pt.split('/');
    tokenDef({ name: nm, p: pp === 'undefined' ? undefined : +pp, tg: tt === 'undefined' ? undefined : +tt, kw: kw ? kw.split(',') : [], kind });
  }
}
async function runFromSave(){
  // resume at the start of the saved player's turn
  try {
    const game = G;
    while (G === game && !G.over){
      try { await takeTurn(P(G.active)); } finally { G.ctl = null; G.viewAs = null; }
      if (G.over) break;
      { let n0 = 0; do { G.active = (G.active + 1) % G.players.length; } while (P(G.active).lost && ++n0 <= G.players.length); if (n0 > G.players.length){ G.over = true; log('🤝 Everyone has lost — the game is a draw', 0); } }
      G.turn++; save();
    }
    save(); draw_(); onGameOver();
  } catch (e){ console.error(e); log('⚠️ The engine hit an error: ' + e.message); }
}
function onGameOver(){
  if (!G) return;
  draw_();
}

/* ---------- drawing the table ---------- */
let drawQueued = false;
function draw_(){ if (drawQueued) return; drawQueued = true; requestAnimationFrame(() => { drawQueued = false; if (G && DS.view() === 'play') drawGame(); }); }
const uiTick = (ms) => { draw_(); return G.autopilot && G.fast ? Promise.resolve() : sleep(ms ?? G.speed ?? 450); };
function cardImg(name, cls = '', extra = ''){
  const d = def(name);
  return d.sm ? `<img src="${esc(d.sm)}" alt="${esc(d.name)}" loading="lazy">` : `<div class="nm">${esc(showN(d.name))}</div>`;
}
function permHtml(m, extraCls = ''){
  const d = def(m.name), s = d.creature ? stats(m) : null;
  const cls = [m.tapped ? 'tap' : '', d.creature && m.sick && !s.kw.has('haste') ? 'sick' : '', UI.sel.has(m.uid) ? 'on' : '', extraCls].join(' ');
  return `<button class="pc ${cls}" data-u="${esc(m.uid)}">${cardImg(m.name)}${d.rules.unknown.length ? '<span class="badge" style="left:auto;right:-2px;top:-2px;background:var(--warn)" title="Some text not automated">!</span>' : ''}${s ? `<span class="pt ${m.dmg ? 'hurt' : ''}">${s.p}/${s.t - m.dmg}</span>` : ''}${m.ctr ? `<span class="badge">+${m.ctr}</span>` : d.pw ? `<span class="badge">${m.loyalty}</span>` : ''}</button>`;
}
function drawGame(){
  const root = $('playRoot'); if (!root || !G) return;
  updateRot();
  if (tableOn()) return drawTable();
  const me = you(), act = P(G.active);
  const others = G.players.filter(q => q !== me);
  const lands = me.bf.filter(m => def(m.name).land);
  const landGroups = {};
  for (const m of lands){ const k = m.name; (landGroups[k] ||= { t:0, n:0, list:[] }); landGroups[k].n++; if (m.tapped) landGroups[k].t++; landGroups[k].list.push(m); }
  const nonLand = me.bf.filter(m => !def(m.name).land);
  const cre = nonLand.filter(isCreature), other = nonLand.filter(m => !isCreature(m));
  const atkSet = UI.mode?.type === 'attack' ? UI.mode.chosen : null;
  const blkMode = UI.mode?.type === 'block' ? UI.mode : null;
  root.innerHTML = `
    <div class="pl-top">${others.map(p => { const c = p.cmdNames[0]; const cd = c ? def(c) : null; const cmdDmgOnMe = Object.entries(me.cmdDmg).filter(([k]) => k.startsWith(p.i + ':')).reduce((a, [, v]) => a + v, 0);
      return `<button class="opp ${p.i === G.active ? 'act' : ''} ${p.lost ? 'dead' : ''} ${atkSet && UI.mode.to === p.i ? 'sel' : ''}" data-p="${p.i}">${cd?.art ? `<img src="${esc(cd.art)}" alt="">` : '<img alt="">'}
        <span style="min-width:0"><b>${esc(p.name)}</b><span class="lf">${p.lost ? '💀' : p.life}</span><small>✋${p.hand.length} · 🃏${p.bf.filter(isCreature).length}${p.poison ? ' · ☠' + p.poison : ''}${G.monarch === p.i ? ' 👑' : ''}${cmdDmgOnMe ? ' · ⚔' + cmdDmgOnMe : ''}</small></span></button>`; }).join('')}</div>
    <div class="phase">Turn ${G.turn} · <b>${esc(act.name)}</b> · ${({ untap:'Untap', upkeep:'Upkeep', draw:'Draw', main1:'Main phase', combat:'Combat', main2:'Second main', end:'End step', setup:'Setting up' })[G.phase] || ''}${G.over ? ' · <b>Game over</b>' : ''}</div>
    <div class="logline" id="plLog">${esc(nmText(G.log.slice(-1)[0]?.msg || ''))}</div>
    ${DS.S().tableView !== false && DS.S().tableRotate == null ? `<div class="zone rotHint"><p>👀 Turn your phone sideways to see the whole table — everyone's cards at once.</p><button class="pri grow" id="rhRot">Rotate it for me</button><button class="ghost grow" id="rhKeep">Keep this view</button></div>` : `<div style="text-align:right;margin:-4px 0 6px"><button class="ghost" id="rhTable" style="min-height:28px;padding:2px 10px;font-size:12px">🗺 Full table</button></div>`}
    ${UI.prompt ? `<div class="zone" style="border-color:var(--accent)"><b>${esc(UI.prompt)}</b></div>` : ''}
    ${(G.stack || []).length ? `<div class="zone"><h4>On the stack (top resolves first)</h4><div class="cards">${G.stack.slice().reverse().map(c => `<span class="pc" title="${esc(P(c.caster ?? 0).name)}">${cardImg(c.name)}<span class="badge">${esc(P(c.caster ?? 0).name.slice(0, 6))}${c.ability ? ' · ability' : c.trigger ? ' · trigger' : ''}</span></span>${(c.targets || []).length ? `<span class="small" style="align-self:center">→ ${esc((c.targets || []).map(t => t.uid ? (findPerm(t.uid) ? `${findPerm(t.uid).ctrl === you().i ? 'your ' : ''}${nm(findPerm(t.uid).name)}` : nm(t.name || '')) : t.i != null ? (t === you() ? 'you' : t.name) : '').filter(Boolean).join(', '))}</span>` : ''}`).join('')}</div></div>` : ''}
    ${blkMode ? `<div class="zone" style="border-color:var(--bad)"><h4>Attacking you — tap an attacker, then tap your blocker</h4><div class="cards">${blkMode.attackers.map(a => permHtml(a, (blkMode.pick === a.uid ? 'on ' : '') + 'atk')).join('')}</div></div>` : ''}
    <div class="zone" data-p="${me.i}"><div class="lifebar"><span class="lf">${me.life}</span><span class="grow small dim">${esc(G.viewAs != null ? `${me.name} — you're playing their turn` : G.autopilot ? 'You (bot)' : 'You')} · library ${me.lib.length} · graveyard ${me.gy.length}${me.poison ? ' · ☠ ' + me.poison : ''}${G.monarch === 0 ? ' · 👑' : ''}${Object.entries(me.cmdDmg).map(([k, v]) => ` · ⚔${v} from ${esc(G.players[k.split(':')[0]].name)}`).join('')}</span>${me.ex.some(c => c.onAdventure || c.plotted != null || c.warped || c.foretold != null) ? `<button class="sm ghost" id="plAdv">From exile (${me.ex.filter(c => c.onAdventure || c.plotted != null || c.warped || c.foretold != null).length})</button>` : ''}${G.plane ? `<button class="sm ghost" id="plPlane">🌐 ${esc(nm(G.plane.name))}</button>` : ''}${(G.schemes || []).length || G.archenemy != null ? `<button class="sm ghost" id="plSch">😈 ${(G.schemes || []).length}</button>` : ''}<button class="sm ghost" id="plGy">Graveyard</button><button class="sm" id="plTools">Tools</button></div></div>
    ${me.companion ? `<div class="zone"><h4>Companion</h4><div class="row" style="align-items:center;gap:10px"><span class="pc" data-compview="1">${cardImg(me.companion.name)}</span><button class="pri grow" id="plComp" ${myMain() && canFetchCompanion(me) ? '' : 'disabled'}>Pay {3}: put ${esc(nm(me.companion.name))} into your hand</button></div></div>` : ''}
    ${me.cz.length ? `<div class="zone"><h4>Command zone</h4><div class="cards">${me.cz.map(c => `<button class="pc ${canCast(me, c, true) && myMain() ? 'cast' : ''}" data-cz="${esc(c.uid)}">${cardImg(c.name)}<span class="badge">+${cmdTax(me, c.name)}</span></button>`).join('')}</div></div>` : ''}
    <div class="zone"><h4>Creatures</h4><div class="cards" id="plCre">${cre.map(m => permHtml(m, atkSet?.has(m.uid) ? 'atk' : atkSet && canAttack(m) ? 'canAtk' : blkMode && [...blkMode.blocks.values()].some(l => l.includes(m.uid)) ? 'blk' : '')).join('') || '<span class="small dim">None</span>'}</div></div>
    ${other.length ? `<div class="zone"><h4>Other permanents</h4><div class="cards">${other.map(m => permHtml(m)).join('')}</div></div>` : ''}
    <div class="zone"><h4>Lands · ${lands.filter(m => !m.tapped).length} untapped of ${lands.length} · mana available ${poolSize(me)}</h4><div class="lands">${Object.entries(landGroups).map(([n, g]) => `<button class="land ${g.t === g.n ? 't' : ''}" data-land="${esc(n)}">${esc(def(n).name)} ${g.n - g.t}/${g.n}</button>`).join('') || '<span class="small dim">None</span>'}</div></div>
    <div class="zone"><h4>Your hand (${me.hand.length})</h4><div class="hand" id="plHand">${me.hand.map(c => `<button class="pc ${myMain() && (def(c.name).land ? me.landsPlayed < landsAllowed(me) : canCast(me, c, false)) ? 'cast' : ''}" data-h="${esc(c.uid)}">${cardImg(c.name)}</button>`).join('')}</div></div>
    <div class="actbar" id="plAct"></div>`;
  drawActions();
  root.querySelector('.pl-top').onclick = e => { const b = e.target.closest('.opp'); if (!b) return; const i = +b.dataset.p; if (UI.mode?.type === 'attack') attackPlayer(i); else if (UI.mode?.type === 'target'){ UI.mode.done({ player: P(i) }); } else oppSheet(P(i)); };
  $('plLog').onclick = logSheet;
  $('plTools').onclick = () => toolsSheet();
  if ($('rhRot')) $('rhRot').onclick = () => { const S = DS.S(); S.tableRotate = true; S.tableView = true; DS.save?.(); drawGame(); };
  if ($('rhKeep')) $('rhKeep').onclick = () => { const S = DS.S(); S.tableRotate = false; DS.save?.(); drawGame(); };
  if ($('rhTable')) $('rhTable').onclick = () => { const S = DS.S(); S.tableView = true; S.tableRotate = true; DS.save?.(); drawGame(); };
  if (UI.spot) root.insertAdjacentHTML('beforeend', spotHtml());
  requestAnimationFrame(drawArrows);
  if ($('plGy')) $('plGy').onclick = () => gySheet();
  if ($('plPlane')) $('plPlane').onclick = () => { const d0 = def(G.plane.name); DS.sheet(`${d0.img ? `<img class="bigCard" src="${esc(d0.img)}" alt="">` : ''}<h2>${esc(showN(d0.name))}</h2>${d0.text ? `<div class="oracle">${esc(d0.text)}</div>` : ''}<button class="pri" id="ppRoll" style="width:100%;margin-top:12px" ${myMain() ? '' : 'disabled'}>🎲 Roll the planar die${you().planarRolls ? ` (costs ${you().planarRolls})` : ' (free)'}</button>`); $('ppRoll').onclick = async () => { DS.closeSheet(); if (!(await planarRoll(you()))) DS.toast('Not enough mana'); draw_(); }; };
  if ($('plSch')) $('plSch').onclick = () => { const list = G.schemes || []; DS.sheet(`<h2>Ongoing schemes</h2><div class="cards">${list.map(o => `<span class="pc">${cardImg(o.name)}</span>`).join('') || '<span class="small dim">None right now</span>'}</div>${G.archenemy != null ? `<p class="small dim">${esc(P(G.archenemy).name)} is the Archenemy · ${P(G.archenemy).schemeDeck?.length || 0} schemes left</p>` : ''}`); };
  if ($('plAdv')) $('plAdv').onclick = () => { const list = me.ex.filter(c => c.onAdventure || c.plotted != null || c.warped || c.foretold != null); DS.sheet(`<h2>On an adventure</h2><div class="cards">${list.map((c, i) => `<button class="pc" data-i="${i}">${cardImg(c.name)}</button>`).join('')}</div><p class="small dim">Tap a card to cast it from exile.</p>`); $('sheetBody').onclick = async e => { const b = e.target.closest('[data-i]'); if (!b) return; const c = list[+b.dataset.i]; if (c.plotted != null){ if (!myMain() || c.plotted >= G.turn) return DS.toast('Plotted cards are cast free on a later turn, in your main phase'); DS.closeSheet(); delete c.plotted; await cast(me, c, false, 'plot'); return draw_(); }
      if (c.foretold != null){ if (c.foretold >= G.turn) return DS.toast('Foretold cards can be cast on a later turn'); if (!(myMain() || (UI.wait?.type === 'instant' && flashOK(me, c)))) return DS.toast('Not right now'); DS.closeSheet(); if (!(await castForetold(me, c))) DS.toast('Not enough mana'); return draw_(); } if (!myMain() || !canCast(me, c, false)) return DS.toast(myMain() ? 'Not enough mana' : 'Cast it on your turn'); DS.closeSheet(); delete c.warped; await cast(me, c, false); draw_(); }; };
  root.querySelectorAll('[data-u]').forEach(b => b.onclick = () => onPerm(findPerm(b.dataset.u)));
  root.querySelectorAll('[data-h]').forEach(b => { b.onclick = () => { if (b._dragged){ b._dragged = false; return; } onHand(me.hand.find(c => c.uid === b.dataset.h)); }; dragToPlay(b, me); });
  root.querySelectorAll('[data-cz]').forEach(b => b.onclick = () => onCz(me.cz.find(c => c.uid === b.dataset.cz)));
  if ($('plComp')) $('plComp').onclick = () => fetchCompanion(me);
  root.querySelectorAll('[data-land]').forEach(b => b.onclick = () => landSheet(b.dataset.land));
}

/* =====================================================================
   FULL TABLE (landscape) + seeing what the bots do
   ===================================================================== */
const landscape = () => innerWidth > innerHeight;
function tableOn(){ const S = DS.S(); return S.tableView !== false && (landscape() || S.tableRotate === true); }
function updateRot(){
  const inPlay = DS.view() === 'play' && !!G;
  document.body.classList.toggle('tableOn', inPlay && tableOn());
  document.body.classList.toggle('rotPlay', inPlay && tableOn() && !landscape());
}
addEventListener('resize', () => { if (G && DS.view() === 'play'){ updateRot(); draw_(); } });
document.querySelector('nav.tabs').addEventListener('click', () => setTimeout(updateRot, 0));
const SPEEDS = [['Slow', 950], ['Normal', 450], ['Fast', 140]];
function speedName(){ const v = G?.speed ?? 450; return (SPEEDS.find(([, ms]) => ms === v) || SPEEDS[1])[0]; }
function cycleSpeed(){ const i = SPEEDS.findIndex(([n]) => n === speedName()); const [, ms] = SPEEDS[(i + 1) % SPEEDS.length]; G.speed = ms; const S = DS.S(); S.playSpeed = ms; DS.save?.(); draw_(); }
// a bot's card pops up in the middle; targets get highlighted with arrows
async function spotlight(p, name, verb, targets = []){
  if (!G || G.fast || !ai(p) || !name) return;
  UI.spot = { p: p.i, name, verb, targets }; draw_();
  await sleep(Math.max(500, (G.speed || 450) * 2.2));
  if (UI.spot && UI.spot.name === name && UI.spot.verb === verb){ UI.spot = null; draw_(); }
}
function targetLabel(t){ if (String(t).startsWith('P')){ const q = P(+String(t).slice(1)); return q === you() ? 'you' : q.name; } const m = findPerm(t); return m ? `${m.ctrl === you().i ? 'your ' : ''}${nm(m.name)}` : ''; }
function spotHtml(){
  const sp = UI.spot; if (!sp) return '';
  const d = def(sp.name), who = P(sp.p);
  const tl = (sp.targets || []).map(targetLabel).filter(Boolean);
  return `<div class="spot" id="spotCard">${d.img || d.sm ? `<img src="${esc(d.img || d.sm)}" alt="">` : `<div class="nm">${esc(showN(d.name))}</div>`}<p><small>${esc(who.name)} ${esc(sp.verb)}</small><br><b>${esc(d.name)}</b>${tl.length ? `<br>→ ${esc(tl.join(', '))}` : ''}</p></div>`;
}
// arrows from attackers to players, blockers to attackers, and the spotlight card to its targets
function drawArrows(){
  document.querySelectorAll('svg.arrows').forEach(x => x.remove());
  if (!G || DS.view() !== 'play') return;
  const rot = document.body.classList.contains('rotPlay');
  const loc = r => { const x = r.left + r.width / 2, y = r.top + r.height / 2; return rot ? [y, innerWidth - x] : [x, y]; };
  const elFor = t => String(t).startsWith('P') ? document.querySelector(`[data-p="${String(t).slice(1)}"]`) : document.querySelector(`[data-u="${t}"]`);
  const lines = [];
  for (const a of UI.atk || []) lines.push([elFor(a.u), elFor('P' + a.to), '#ff5d5d']);
  for (const b of UI.blk || []) lines.push([elFor(b.b), elFor(b.a), '#5ddc8c']);
  if (UI.spot) for (const t of UI.spot.targets || []) lines.push([document.getElementById('spotCard'), elFor(t), '#ffcf5a']);
  const ok = lines.filter(([a, b]) => a && b);
  if (!ok.length) return;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'arrows');
  svg.innerHTML = `<defs>${['ff5d5d', '5ddc8c', 'ffcf5a'].map(c => `<marker id="ah${c}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#${c}"/></marker>`).join('')}</defs>` +
    ok.map(([a, b, col]) => { const [x1, y1] = loc(a.getBoundingClientRect()), [x2, y2] = loc(b.getBoundingClientRect()); return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="3" stroke-linecap="round" opacity=".9" marker-end="url(#ah${col.slice(1)})"/>`; }).join('');
  document.body.appendChild(svg);
}
const isTgt = uid => !!UI.spot?.targets?.includes(uid);
function miniPerms(list, mine){
  // creatures, then other permanents, then lands grouped by name
  const nonLand = list.filter(m => !def(m.name).land), lands = list.filter(m => def(m.name).land);
  const cre = nonLand.filter(isCreature), oth = nonLand.filter(m => !isCreature(m));
  const atkU = new Set((UI.atk || []).map(a => a.u)), blkU = new Set((UI.blk || []).map(b => b.b));
  const cls = m => [atkU.has(m.uid) ? 'atk' : '', blkU.has(m.uid) ? 'blk' : '', isTgt(m.uid) ? 'tgt' : ''].join(' ');
  const groups = {}; for (const m of lands){ (groups[m.name] ||= []).push(m); }
  const landHtml = Object.values(groups).map(g => { const un = g.filter(m => !m.tapped), lead = un[0] || g[0];
    return mine ? `<button class="pc ${un.length ? '' : 'tap'} ${g.some(m => isTgt(m.uid)) ? 'tgt' : ''}" data-land="${esc(lead.name)}" data-u2="${esc(lead.uid)}">${cardImg(lead.name)}${g.length > 1 ? `<span class="grp">${un.length}/${g.length}</span>` : ''}</button>`
      : permHtml(lead, (un.length ? '' : 'tap ') + (g.some(m => isTgt(m.uid)) ? 'tgt' : '')).replace('</button>', `${g.length > 1 ? `<span class="grp">${un.length}/${g.length}</span>` : ''}</button>`); }).join('');
  return `${cre.map(m => permHtml(m, cls(m))).join('')}${oth.length ? '<span class="sep"></span>' + oth.map(m => permHtml(m, cls(m))).join('') : ''}${lands.length ? '<span class="sep"></span>' + landHtml : ''}`;
}
function drawTable(){
  const root = $('playRoot'), me = you(), act = P(G.active);
  const others = G.players.filter(q => q !== me);
  const atkSet = UI.mode?.type === 'attack' ? UI.mode.chosen : null;
  const blkMode = UI.mode?.type === 'block' ? UI.mode : null;
  const phaseName = ({ untap:'Untap', upkeep:'Upkeep', draw:'Draw', main1:'Main', combat:'Combat', main2:'Main 2', end:'End', setup:'Setup' })[G.phase] || '';
  const myBoard = (() => {
    const nonLand = me.bf.filter(m => !def(m.name).land);
    const cre = nonLand.filter(isCreature), oth = nonLand.filter(m => !isCreature(m)), lands = me.bf.filter(m => def(m.name).land);
    const groups = {}; for (const m of lands) (groups[m.name] ||= []).push(m);
    const c = m => atkSet?.has(m.uid) ? 'atk' : atkSet && m.ctrl === me.i && canAttack(m) ? 'canAtk' : blkMode && [...blkMode.blocks.values()].some(l => l.includes(m.uid)) ? 'blk' : (UI.blk || []).some(b => b.b === m.uid) ? 'blk' : isTgt(m.uid) ? 'tgt' : '';
    return `${me.cz.map(cz => `<button class="pc ${canCast(me, cz, true) && myMain() ? 'cast' : ''}" data-cz="${esc(cz.uid)}">${cardImg(cz.name)}<span class="badge">+${cmdTax(me, cz.name)}</span></button>`).join('')}
      ${cre.map(m => permHtml(m, c(m))).join('')}${oth.length ? '<span class="sep"></span>' + oth.map(m => permHtml(m, c(m))).join('') : ''}
      ${lands.length ? '<span class="sep"></span>' + Object.entries(groups).map(([n, g]) => { const un = g.filter(m => !m.tapped).length; return `<button class="pc ${un ? '' : 'tap'} ${g.some(m => isTgt(m.uid)) ? 'tgt' : ''}" data-land="${esc(n)}">${cardImg(n)}<span class="grp">${un}/${g.length}</span></button>`; }).join('') : ''}`;
  })();
  const cmdOn = q => Object.entries(me.cmdDmg).filter(([k]) => k.startsWith(q.i + ':')).reduce((a, [, v]) => a + v, 0);
  root.innerHTML = `<div class="tbl">
    <div class="tb-opps">${others.map(q => `<div class="seat ${q.i === G.active ? 'act' : ''} ${q.lost ? 'dead' : ''} ${atkSet && UI.mode.to === q.i ? 'sel' : ''} ${isTgt('P' + q.i) ? 'tgt' : ''}" data-p="${q.i}">
        <div class="sh"><b>${esc(q.name)}</b><span class="lf">${q.lost ? '💀' : q.life}</span><span>✋${q.hand.length} · 📚${q.lib.length} · 🪦${q.gy.length}${q.poison ? ' · ☠' + q.poison : ''}${cmdOn(q) ? ' · ⚔' + cmdOn(q) : ''}${G.monarch === q.i ? ' · 👑' : ''}</span></div>
        <div class="sb">${miniPerms(q.bf, false)}${q.cz.length ? `<span class="sep"></span>${q.cz.map(c => `<span class="pc" title="In command zone">${cardImg(c.name)}<span class="badge">CZ</span></span>`).join('')}` : ''}</div></div>`).join('')}</div>
    <div class="tb-mid"><span>T${G.turn} · <b>${esc(act.name)}</b> · ${phaseName}${G.over ? ' · <b>Game over</b>' : ''}</span>${(G.stack || []).length ? `<span class="tbStack">${G.stack.slice().reverse().map(c => `<span class="pc" title="${esc(P(c.caster ?? 0).name)}">${cardImg(c.name)}</span>`).join('')}</span>` : ''}<div class="logline" id="plLog" ${UI.prompt ? 'style="border-color:var(--accent);color:var(--ink)"' : ''}>${esc(UI.prompt || G.log.slice(-1)[0]?.msg || '')}</div><button id="tbSpeed">${speedName()}</button><button id="plTools">🎲</button><button id="tbPhone">📱</button></div>
    <div class="tb-me"><div class="tb-board" id="plCre">${blkMode ? `<span class="small" style="width:100%;color:var(--bad)">Blocking: tap an attacker, then your blocker</span>${blkMode.attackers.map(a => permHtml(a, (blkMode.pick === a.uid ? 'on ' : '') + 'atk')).join('')}<span class="sep"></span>` : ''}${myBoard || '<span class="small dim">Nothing on the battlefield yet</span>'}</div>
      <div class="tb-side"><div class="mebox ${G.active === me.i ? 'act' : ''} ${isTgt('P' + me.i) ? 'tgt' : ''}" data-p="${me.i}"><span class="lf">${me.life}</span>${esc(G.viewAs != null ? me.name : 'You')}<br>📚${me.lib.length} · <button class="ghost" id="plGy" style="min-height:0;padding:0 4px;font-size:11px">🪦${me.gy.length}</button>${me.poison ? ' · ☠' + me.poison : ''} · mana ${poolSize(me)}</div>
        ${me.companion ? `<button id="plComp" ${myMain() && canFetchCompanion(me) ? '' : 'disabled'} style="font-size:11px">Companion {3}</button>` : ''}
        <div class="actbar" id="plAct"></div></div></div>
    <div class="tb-hand" id="plHand">${me.hand.map(c => `<button class="pc ${myMain() && (def(c.name).land ? me.landsPlayed < landsAllowed(me) : canCast(me, c, false)) ? 'cast' : ''}" data-h="${esc(c.uid)}">${cardImg(c.name)}</button>`).join('') || '<span class="small dim">No cards in hand</span>'}</div>
  </div>${spotHtml()}`;
  drawActions();
  root.querySelectorAll('.seat').forEach(b => b.onclick = e => { if (e.target.closest('[data-u]')) return; const i = +b.dataset.p; if (UI.mode?.type === 'attack') attackPlayer(i); else if (UI.mode?.type === 'target'){ UI.mode.done({ player: P(i) }); } else oppSheet?.(P(i)); });
  const mb = root.querySelector('.mebox'); if (mb) mb.onclick = e => { if (e.target.closest('#plGy')) return; if (UI.mode?.type === 'target') UI.mode.done({ player: me }); };
  $('plLog').onclick = logSheet; $('plTools').onclick = () => toolsSheet();
  $('tbSpeed').onclick = cycleSpeed;
  $('tbPhone').onclick = () => { const S = DS.S(); if (landscape()) S.tableView = false; else S.tableRotate = false; DS.save?.(); updateRot(); drawGame(); };
  if ($('plGy')) $('plGy').onclick = () => gySheet();
  if ($('plComp')) $('plComp').onclick = () => fetchCompanion(me);
  root.querySelectorAll('[data-u]').forEach(b => b.onclick = () => onPerm(findPerm(b.dataset.u)));
  root.querySelectorAll('[data-h]').forEach(b => { b.onclick = () => { if (b._dragged){ b._dragged = false; return; } onHand(me.hand.find(c => c.uid === b.dataset.h)); }; dragToPlay(b, me); });
  root.querySelectorAll('[data-cz]').forEach(b => b.onclick = () => onCz(me.cz.find(c => c.uid === b.dataset.cz)));
  root.querySelectorAll('[data-land]').forEach(b => b.onclick = () => landSheet(b.dataset.land));
  requestAnimationFrame(drawArrows);
}
// tap an opponent's seat outside of targeting: show their graveyard and command zone
function oppSheet(q){
  DS.sheet(`<h2>${esc(q.name)} · ${q.life} life</h2><p class="small dim">Hand ${q.hand.length} · Library ${q.lib.length} · Graveyard ${q.gy.length}${q.poison ? ` · Poison ${q.poison}` : ''}</p>
    ${q.cz.length ? `<h4>Command zone</h4><div class="cards">${q.cz.map(c => `<span class="pc">${cardImg(c.name)}</span>`).join('')}</div>` : ''}
    <h4>Graveyard</h4><div class="cards">${q.gy.slice().reverse().map(c => `<span class="pc">${cardImg(c.name)}</span>`).join('') || '<span class="small dim">Empty</span>'}</div>
    ${q.ex.length ? `<h4>Exile</h4><div class="cards">${q.ex.filter(c => !c.faceDown).map(c => `<span class="pc">${cardImg(c.name)}</span>`).join('')}</div>` : ''}`);
}
const myMain = () => G && !G.over && G.active === you().i && !G.autopilot && (G.phase === 'main1' || G.phase === 'main2') && UI.wait?.type === 'main';
// stop the game right away (asks first)
function endGameNow(){
  DS.sheet(`<h2>End this game now?</h2><p class="small dim">The game stops and you go back to the setup screen. Nothing is saved from it.</p><div class="row"><button class="ghost grow" id="egNo">Keep playing</button><button class="danger grow" id="egYes">End game</button></div>`);
  $('egNo').onclick = () => DS.closeSheet();
  $('egYes').onclick = () => {
    DS.closeSheet();
    const g = G; if (!g) return;
    g.over = true; g.ended = true; g.fast = true;
    const w = UI.wait; UI.wait = null; UI.mode = null; UI.prompt = null; UI.spot = null; UI.atk = []; UI.blk = [];
    try { w?.done?.(); } catch {}
    G = null; localStorage.removeItem('ds_game');
    document.body.classList.remove('rotPlay', 'tableOn'); document.querySelectorAll('svg.arrows,#bigCard').forEach(x => x.remove());
    drawPlay(); DS.toast('Game ended');
  };
}
// clear a finished/abandoned game and put the normal screen (tabs, upright view) back
function leaveGame(){
  G = null; localStorage.removeItem('ds_game');
  UI.wait = null; UI.mode = null; UI.prompt = null; UI.spot = null; UI.atk = []; UI.blk = [];
  document.body.classList.remove('rotPlay', 'tableOn'); document.querySelectorAll('svg.arrows,#bigCard,#dropHint,.pc.dragging').forEach(x => x.remove());
}
function drawActions(){
  const bar = $('plAct'); if (!bar) return;
  if (G.over){ bar.innerHTML = `<button class="pri" id="plNew">${G.winner === 0 ? '🏆 You win! ' : ''}New game</button><button id="plLogB">Log</button><button id="plLeave">Leave</button>`; $('plNew').onclick = () => { leaveGame(); drawPlay(); }; $('plLeave').onclick = () => { leaveGame(); DS.go('coll'); }; $('plLogB').onclick = logSheet; return; }
  const w = UI.wait;
  if (!w){ bar.innerHTML = `<button class="pri" disabled>${G.autopilot ? 'Watching…' : 'Bots are playing…'}</button><button id="plSpeed">Speed: ${speedName()}</button><button class="ghost" id="plEnd">⏹ End</button>`; $('plSpeed').onclick = cycleSpeed; $('plEnd').onclick = endGameNow; return; }
  if (w.type === 'main') bar.innerHTML = `<button class="pri" id="plNext">${G.phase === 'main1' ? 'Go to combat' : 'End turn'}</button>`;
  else if (w.type === 'attack') bar.innerHTML = `<button class="pri" id="plNext">${UI.mode.chosen.size ? `Attack ${esc(P(UI.mode.to).name)} with ${UI.mode.chosen.size}` : 'No attack'}</button><button id="plAll">All</button>`;
  else if (w.type === 'block') bar.innerHTML = `<button class="pri" id="plNext">${[...UI.mode.blocks.values()].some(l => l.length) ? 'Done blocking' : 'No blocks'}</button>`;
  else if (w.type === 'instant') bar.innerHTML = `<button class="pri" id="plNext">Pass</button>`;
  else bar.innerHTML = `<button class="pri" disabled>…</button>`;
  bar.insertAdjacentHTML('beforeend', `<button class="ghost" id="plEnd" title="End game">⏹ End</button>`);
  $('plEnd').onclick = endGameNow;
  const nx = $('plNext'); if (nx) nx.onclick = () => { const f = UI.wait?.done; if (f) f(); };
  const all = $('plAll'); if (all) all.onclick = () => { you().bf.filter(canAttack).forEach(m => UI.mode.chosen.add(m.uid)); drawGame(); };
}

/* ---------- your decisions ---------- */
function waitFor(type, setupFn){
  return new Promise(res => {
    UI.wait = { type, done: (v) => { UI.wait = null; UI.mode = null; UI.prompt = null; draw_(); res(v); } };
    if (setupFn) setupFn();
    draw_();
  });
}
async function humanPhase(p, phase){
  await waitFor('main');
}

/* =====================================================================
   PRIORITY & THE STACK
   Whenever a spell or ability goes on the stack, players get priority in turn order, starting with the
   player who put it there. Anyone may respond (instants, flash, abilities); a response goes on top and
   gets its own round, so the newest thing always resolves first. Something resolves only after
   everyone passes in a row. Targets are chosen as it goes on the stack and checked again on resolution.
   ===================================================================== */
const stopMode = () => DS.S().stopMode || 'smart';      // smart: when an opponent does something and you can answer · all: everything · never
async function priorityRound(owner, obj, what){
  const order = [];
  for (let i = 0; i < G.players.length; i++){ const q = G.players[(owner.i + i) % G.players.length]; if (!q.lost) order.push(q); }
  let passes = 0, k = 0;
  while (passes < order.length && k < 60){
    if (G.over || (obj && (obj.countered || !(G.stack || []).includes(obj)))) return;
    const q = order[k % order.length]; k++;
    const before = q.acted || 0;
    await givePriority(q, owner, obj, what);
    if ((q.acted || 0) > before) passes = 0; else passes++;
  }
}
async function givePriority(q, owner, obj, what){
  if (q.lost) return;
  if (!ai(q) && !G.autopilot){
    const mode = stopMode();
    if (mode === 'never') return;
    if (mode === 'smart' && (q === owner || obj?.trigger)) return;
    if (!canRespond(q)) return;
    const tl = (obj?.targets || []).map(t => t.uid ? targetLabel(findPerm(t.uid) ? t.uid : '') || nm(t.name || '') : t.i != null ? (t === q ? 'you' : t.name) : '').filter(Boolean);
    UI.prompt = `${what}${tl.length ? ' → ' + tl.join(', ') : ''} — respond, or Pass.`;
    UI.respondTo = obj;
    await asSelf(q, () => waitFor('instant'));
    UI.respondTo = null;
    return;
  }
  await botPriority(q, owner, obj);
}
// the bots' side: counter, protect, kill in response, combat tricks
async function botPriority(q, owner, obj){
  if (q === owner && obj) return;               // bots don't respond to their own things
  if (!obj){ await botCombatTricks(q); return; }
  if (obj.spell){
    const card = obj, d = def(card.name);
    if (await botCounter(q, owner, card)) return;
    const tg = card.targets || [];
    const hitsMine = tg.filter(t => t.uid && findPerm(t.uid) && findPerm(t.uid).ctrl === q.i);
    const sum = spellEffects(d);
    const harmful = sum.some(e => ['destroy', 'exile', 'bounce', 'dmg', 'damage'].includes(e.t)) || (FR && d.rules.spellSA && FR.harmful(d.rules.spellSA));
    // save a creature that's being targeted
    if (harmful && hitsMine.length){
      const m = findPerm(hitsMine[0].uid);
      if (threat(m) > 6){ for (const c of q.hand.slice()){ const cd = def(c.name); if (!flashOK(q, c) || cd.land || !canCast(q, c, false)) continue;
        if (/hexproof|indestructible|protection from|phase out|return target creature you control/i.test(cd.text || '')){ G.aiHint = m.uid; try { await cast(q, c, false); } finally { G.aiHint = null; } return; } } }
    }
    // an opponent is boosting or enchanting their creature: kill it in response
    const helpsThem = !harmful && tg.some(t => t.uid && findPerm(t.uid) && findPerm(t.uid).ctrl === owner.i) && (d.aura || sum.some(e => e.t === 'pump'));
    if (helpsThem && owner !== q){ const m = findPerm(tg.find(t => t.uid && findPerm(t.uid)).uid);
      for (const c of q.hand.slice()){ const cd = def(c.name), eff = spellEffects(cd); if (!flashOK(q, c) || cd.land || !canCast(q, c, false)) continue;
        if (eff.some(e => e.t === 'destroy' || e.t === 'exile') && threat(m) > 4){ G.aiHint = m.uid; try { await cast(q, c, false); } finally { G.aiHint = null; } return; } } }
  }
}
// a bot's counterspell against something scary
async function botCounter(q, caster, card){
  const d = def(card.name);
  if (d.rules.splitSecond || q === caster) return false;
  if (d.forge && d.forge.R.some(R => R.Event === 'Counter' && /Card\.Self|^Self$/.test(R.ValidCard || '') && R.Layer === 'CantHappen')) return false;
  if (FR && FR.replace('Counter', { card }).cancel) return false;
  const counters = q.hand.filter(c => counterFor(c, card, q) && canCast(q, c, false));
  if (!counters.length) return false;
  const sum = spellEffects(d);
  const hitsMe = (card.targets || []).some(t => t === q || (t.uid && findPerm(t.uid)?.ctrl === q.i && threat(findPerm(t.uid)) > 8));
  const scary = d.mv >= 5 || caster.cmdNames.includes(card.name) || sum.some(e => (e.t === 'destroy' || e.t === 'exile') && e.all) || sum.some(e => e.t === 'tutor') || hitsMe;
  if (!(scary && (caster === archenemy(q) || d.mv >= 6 || hitsMe))) return false;
  await cast(q, counters[0], false);
  if (!card.countered){
    // a counter without a Forge script: counter it directly
    const use = counters[0]; if (q.gy.includes(use) || !q.hand.includes(use)){ card.countered = true; log(`🛑 ${q.name} counters ${d.name} with ${nm(use.name)}`, q.i); event('countered', { card, player: caster }); }
  }
  return true;
}
// after blockers: pump a creature so it wins (or survives) its fight
async function botCombatTricks(q){
  const fights = [];
  for (const m of q.bf){ if (!isCreature(m)) continue;
    if (m.attacking != null || (UI.blk || []).some(b => b.b === m.uid)){
      const foes = m.attacking != null ? (UI.blk || []).filter(b => b.a === m.uid).map(b => findPerm(b.b)).filter(Boolean) : (UI.blk || []).filter(b => b.b === m.uid).map(b => findPerm(b.a)).filter(Boolean);
      if (!foes.length) continue;
      const incoming = foes.reduce((a, f) => a + Math.max(0, stats(f).p), 0), st = stats(m);
      fights.push({ m, dies: incoming >= st.t - (m.dmg || 0), kills: foes.some(f => st.p >= stats(f).t - (f.dmg || 0)) });
    } }
  const want = fights.filter(f => f.dies || !f.kills).sort((a, b) => threat(b.m) - threat(a.m))[0];
  if (!want) return;
  for (const c of q.hand.slice()){
    const cd = def(c.name), eff = spellEffects(cd); if (!flashOK(q, c) || cd.land || !canCast(q, c, false)) continue;
    if (eff.some(e => e.t === 'pump') || /gets \+\d+\/\+\d+|indestructible/i.test(cd.text || '')){ G.aiHint = want.m.uid; try { await cast(q, c, false); } finally { G.aiHint = null; } return; }
  }
}
// put an ability on the stack, let everyone respond, then resolve it
async function stackAbility(p, m, sa, ctx, what){
  const obj = { uid: uid(), name: m.name, ability: true, caster: p.i };
  if (FR && !(await FR.pretarget(sa, ctx))){ log(`${nm(m.name)}'s ability is countered (ward)`, p.i); return; }
  obj.targets = ctx.pre ? [...ctx.pre.values()].flat() : [];
  (G.stack ||= []).push(obj); draw_();
  await priorityRound(p, obj, what);
  G.stack = (G.stack || []).filter(o => o !== obj);
  if (obj.countered){ log(`${nm(m.name)}'s ability is countered`, p.i); return; }
  if (FR && FR.fizzles(ctx)){ log(`${nm(m.name)}'s ability does nothing (its targets are gone)`, p.i); return; }
  await FR.run(sa, ctx);
}
// can this player do anything at instant speed right now?
function canRespond(q){
  if (q.hand.some(c => !def(c.name).land && flashOK(q, c) && (canCast(q, c, false) || castOptions(q, c).length))) return true;
  for (const m of q.bf){ const d = def(m.name); if (d.land) continue; for (const a of d.rules.acts || []){ if (a.sorcery || a.sa?.p?.SorcerySpeed === 'True' || a.loyalty) continue; if (a.cost?.tap && (m.tapped || !notSick(m, true))) continue; if (actRestricted(q, m, a)) continue; const g = (a.cost?.mana || 0) + (a.cost?.colors?.length || 0); if (g <= poolSize(q)) return true; } }
  return false;
}
// a bot answering a spell: protect its creatures from removal, or punish a big threat with its own instants
async function botRespond(q, caster, card){
  const d = def(card.name), sum = spellEffects(d);
  const hostile = sum.some(e => ['destroy', 'exile', 'bounce', 'damage', 'dmg'].includes(e.t)) && caster !== q;
  if (!hostile) return;
  for (const c of q.hand.slice()){
    const cd = def(c.name); if (!flashOK(q, c) || cd.land || !canCast(q, c, false)) continue;
    const eff = spellEffects(cd);
    // protection tricks (hexproof / indestructible / blink) when a sweeper or removal comes at it
    const protects = eff.some(e => e.t === 'grant' && /hexproof|indestructible|protection/.test(String(e.kw || e.what || ''))) || /hexproof|indestructible|protection from/i.test(cd.text || '');
    if (protects && q.bf.some(m => isCreature(m) && threat(m) > 8)){ await cast(q, c, false); return; }
  }
}
async function humanInstantWindow(q, active){
  const has = q.hand.some(c => flashOK(q, c) && !def(c.name).land && (canCast(q, c, false) || castOptions(q, c).length));
  if (!has) return;
  UI.prompt = `End of ${active.name}'s turn — cast instants or use abilities, then Pass.`;
  await waitFor('instant');
}
// tapping a player while attacking: pick them, and if creatures are chosen, attack them now
function attackPlayer(i){
  const m = UI.mode; if (!m || m.type !== 'attack' || P(i).lost || i === you().i) return;
  const same = m.to === i; m.to = i;
  if (!m.chosen.size){ drawGame(); DS.toast(`Now tap your glowing creatures, then tap ${P(i).name} to attack`); return; }
  if (same || opps(you()).filter(q => !q.lost).length === 1) UI.wait?.done?.(); else { drawGame(); DS.toast(`Tap ${P(i).name} again to attack`); }
}
async function askAttacks(p){
  if (!p.bf.some(canAttack)) return [];
  const first = archenemy(p);
  const mode = { type:'attack', chosen: new Set(), to: (first || opps(p)[0]).i };
  UI.mode = mode;
  UI.prompt = 'Tap your glowing creatures, then tap the player you want to attack (⚔).';
  await waitFor('attack');
  return [...mode.chosen].map(u => ({ m: findPerm(u), to: mode.to })).filter(a => a.m && !P(mode.to).lost);
}
async function askBlocks(q, attackers){
  if (G.autopilot) return botBlocks(q, attackers);
  if (G.viewAs != null && q.i !== G.viewAs) return asSelf(q, () => askBlocks(q, attackers));
  const mode = { type:'block', attackers, blocks: new Map(), pick: attackers[0]?.uid };
  UI.mode = mode;
  UI.prompt = `${attackers[0] ? P(attackers[0].ctrl).name : 'Someone'} attacks you with ${attackers.length}. Tap an attacker, then tap your creature to block it.`;
  await waitFor('block');
  const res = new Map();
  for (const [au, list] of mode.blocks) res.set(au, list.map(findPerm).filter(Boolean));
  return res;
}
async function askMulligan(p){
  return new Promise(res => {
    DS.lockSheet(`<h2>Your opening hand</h2><div class="cards">${p.hand.map(c => `<span class="pc">${cardImg(c.name)}</span>`).join('')}</div>
      <p class="small dim">${p.hand.filter(c => def(c.name).land).length} lands. ${!p.mull ? 'Your first mulligan is free in Commander.' : p.mull === 1 ? 'This hand came from your free mulligan — keep it and nothing goes to the bottom. Mulligan again and you\'ll put 1 on the bottom.' : `Keep this and you'll choose ${p.mull - 1} card${p.mull > 2 ? 's' : ''} to put on the bottom.`}</p>
      <div class="row"><button class="ghost grow" id="mMul">Mulligan</button><button class="pri grow" id="mKeep">Keep</button></div>`);
    $('mKeep').onclick = () => { DS.closeSheet(); res(false); };
    $('mMul').onclick = () => { DS.closeSheet(); res(true); };
  });
}
function askCard(p, cards, title, optional){
  if (ai(p)) return Promise.resolve(cards[0]);
  return new Promise(res => {
    DS.lockSheet(`<h2>${esc(title)}</h2><div class="cards">${cards.slice(0, 150).map((c, i) => `<button class="pc" data-i="${i}">${cardImg(c.name)}</button>`).join('')}</div>${optional ? '<button class="ghost" id="acNone" style="width:100%;margin-top:12px">Done / none</button>' : ''}`);
    $('sheetBody').querySelector('.cards').onclick = e => { const b = e.target.closest('[data-i]'); if (b){ DS.closeSheet(); res(cards[+b.dataset.i]); } };
    if ($('acNone')) $('acNone').onclick = () => { DS.closeSheet(); res(null); };
  });
}
function askYes(p, q){
  if (G.autopilot || ai(p)) return Promise.resolve(true);
  return new Promise(res => {
    DS.lockSheet(`<h2>${esc(q)}</h2><div class="row"><button class="ghost grow" id="ynNo">No</button><button class="pri grow" id="ynYes">Yes</button></div>`);
    $('ynYes').onclick = () => { DS.closeSheet(); res(true); };
    $('ynNo').onclick = () => { DS.closeSheet(); res(false); };
  });
}
// ---- dice and coins: you tap to roll / flip; bots roll instantly. RNG = crypto, unbiased ----
function diceTotal(rolls, ignoreLower, diff){
  let kept = rolls.slice(); if (ignoreLower) kept = kept.slice().sort((a, b) => b - a).slice(0, rolls.length - ignoreLower);
  return diff && kept.length > 1 ? Math.abs(kept[0] - kept[1]) : kept.reduce((a, b) => a + b, 0);
}
function rollDice(p, sides, n, title, outcomes = [], ignoreLower = 0, diff = false){
  if (FR && !rollDice.inner){ const adv = FR.replList('RollDice').filter(({ R, ctx }) => /PlusRoll/.test(R.ReplaceWith || '') && (!R.ValidPlayer || FR.vmatch(R.ValidPlayer, p, ctx)) && (!R.ValidSides || +R.ValidSides === sides)).length;
    if (adv){ rollDice.inner = true; return rollDice(p, sides, n + adv, title + ` (+${adv} die, lowest ignored)`, outcomes, ignoreLower, diff).then(r => { rollDice.inner = false; return r.slice().sort((a, b) => b - a).slice(0, n); }, e => { rollDice.inner = false; throw e; }); } }
  const roll = () => Array.from({ length: n }, () => RNG.die(sides));
  if (G.autopilot || ai(p) || G.fast) return Promise.resolve(roll());
  return new Promise(res => {
    DS.lockSheet(`<h2>${esc(title)}</h2>
      <div class="dieRow" id="dRow">${Array.from({ length: n }, () => `<div class="die">?</div>`).join('')}</div>
      <p id="dRes" style="text-align:center;font:700 18px Inter;margin:4px 0;min-height:24px"></p>
      ${outcomes.length ? `<div id="dOut">${outcomes.map((o, i) => `<div class="outc" data-o="${i}"><b>${o.lo}${o.hi !== o.lo ? '–' + o.hi : ''}</b> · ${esc(o.text)}</div>`).join('')}</div>` : ''}
      <button class="pri" id="dGo" style="width:100%;margin-top:12px;font-size:18px;padding:16px">🎲 Tap to roll</button>`);
    $('dGo').onclick = () => {
      const b = $('dGo'); b.disabled = true; b.textContent = 'Rolling…';
      const dice = [...$('dRow').children]; dice.forEach(x => x.classList.add('tumble'));
      const final = roll();   // decided the moment you tap
      let t = 0; const iv = setInterval(() => { dice.forEach(x => x.textContent = RNG.die(sides)); if (++t >= 9){ clearInterval(iv);
        dice.forEach((x, i) => { x.classList.remove('tumble'); x.textContent = final[i]; });
        if (ignoreLower){ const lowIdx = final.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]).slice(0, ignoreLower).map(e => e[1]); dice.forEach((x, i) => x.classList.add(lowIdx.includes(i) ? 'drop' : 'kept')); }
        const tot = diceTotal(final, ignoreLower, diff);
        $('dRes').textContent = n > 1 || ignoreLower || diff ? `Result: ${tot}` : `You rolled ${tot}`;
        outcomes.forEach((o, i) => { if (tot >= o.lo && tot <= o.hi) $('sheetBody').querySelector(`[data-o="${i}"]`)?.classList.add('hit'); });
        b.disabled = false; b.textContent = 'Continue'; b.onclick = () => { DS.closeSheet(); res(final); };
      } }, 70);
    };
  });
}
function flipCoin(p, title, winText = '', loseText = ''){
  const first = (p.flipTurn || -1) !== G.turn; p.flipTurn = G.turn;
  if (first && FR && FR.staticsOf('FlipCoinMod').some(([S, c2]) => !S.ValidPlayer || c2.p === p)){ log(`🪙 ${p.name}'s coin comes up heads`, p.i); return Promise.resolve(true); }
  const thumbs = FR && FR.staticOn('FlipCoinDoubler', (S, c2) => !S.ValidPlayer || FR.valid(String(S.ValidPlayer).replace(/^You$/, 'Player.You'), p, c2));
  if (G.autopilot || ai(p) || G.fast) return Promise.resolve(thumbs ? (RNG.coin() || RNG.coin()) : RNG.coin());
  return new Promise(res => {
    DS.lockSheet(`<h2>${esc(title)}</h2>
      ${winText ? `<div class="outc"><b>Win</b> · ${esc(winText)}</div>` : ''}${loseText ? `<div class="outc"><b>Lose</b> · ${esc(loseText)}</div>` : ''}
      <div class="coin" id="cCoin">?</div>
      <p id="cRes" style="text-align:center;font:700 18px Inter;min-height:24px;margin:4px 0">Call it, then the coin flips</p>
      <div class="row" id="cCall"><button class="pri grow" data-c="H" style="padding:16px;font-size:17px">Heads</button><button class="pri grow" data-c="T" style="padding:16px;font-size:17px">Tails</button></div>`);
    $('cCall').onclick = e => {
      const b = e.target.closest('[data-c]'); if (!b) return;
      const call = b.dataset.c; $('cCall').innerHTML = '';
      const coin = $('cCoin'); coin.classList.add('spin'); coin.textContent = '';
      const side = RNG.coin() ? 'H' : 'T', win = side === call;
      setTimeout(() => {
        coin.classList.remove('spin'); coin.textContent = side === 'H' ? 'HEADS' : 'TAILS';
        $('cRes').textContent = win ? 'You win the flip' : 'You lose the flip';
        $('cCall').innerHTML = '<button class="pri grow" id="cOk" style="padding:14px">Continue</button>';
        $('cOk').onclick = () => { DS.closeSheet(); res(win); };
      }, 900);
    };
  });
}
// ---- choices: tappable options ----
function askOption(p, title, labels, cards = null, piles = null){
  if (G.autopilot || ai(p)) return Promise.resolve(0);
  return new Promise(res => {
    DS.lockSheet(`<h2>${esc(title)}</h2>
      ${cards ? `<div class="cards">${cards.map(c => `<span class="pc">${cardImg(c.name)}</span>`).join('')}</div>` : ''}
      <div class="pickGrid">${labels.map((l, i) => `<div><button data-i="${i}" style="width:100%;text-align:left;padding:14px">${esc(l)}</button>${piles?.[i] ? `<div class="cards">${piles[i].map(c => `<span class="pc">${cardImg(c.name)}</span>`).join('') || '<span class="small dim">(empty)</span>'}</div>` : ''}</div>`).join('')}</div>`);
    $('sheetBody').onclick = e => { const b = e.target.closest('[data-i]'); if (b){ DS.closeSheet(); res(+b.dataset.i); } };
  });
}
function askText(p, title, suggestions = [], anyCard = false){
  if (G.autopilot || ai(p)) return Promise.resolve(suggestions[0] || '');
  return new Promise(res => {
    const draw = (q = '') => {
      const pool = q && anyCard && window.DS?.suggest ? DS.suggest(q, 12) : suggestions.filter(x => !q || x.toLowerCase().includes(q.toLowerCase())).slice(0, 24);
      $('atList').innerHTML = pool.map(x => `<button data-v="${esc(x)}" style="text-align:left">${esc(x)}</button>`).join('') || '<span class="small dim">No matches</span>';
    };
    DS.lockSheet(`<h2>${esc(title)}</h2><input id="atQ" placeholder="Type to search" autocomplete="off" style="width:100%;margin-bottom:8px"><div class="pickGrid" id="atList"></div>
      <button class="ghost" id="atUse" style="width:100%;margin-top:10px">Use what I typed</button>`);
    draw(); $('atQ').oninput = () => draw($('atQ').value.trim());
    $('atList').onclick = e => { const b = e.target.closest('[data-v]'); if (b){ DS.closeSheet(); res(b.dataset.v); } };
    $('atUse').onclick = () => { const v = $('atQ').value.trim(); if (v){ DS.closeSheet(); res(v); } };
  });
}
function askPile(p, cards, title){
  if (G.autopilot || ai(p)) return Promise.resolve(cards.slice(0, Math.ceil(cards.length / 2)));
  return new Promise(res => {
    const on = new Set();
    const draw = () => {
      DS.lockSheet(`<h2>${esc(title)}</h2><p class="small dim">Pile 1: ${on.size} · Pile 2: ${cards.length - on.size}</p>
        <div class="cards">${cards.map((c, i) => `<button class="pc" data-i="${i}" style="${on.has(i) ? 'outline:3px solid var(--acc,#6aa7ff);border-radius:8px' : 'opacity:.75'}">${cardImg(c.name)}</button>`).join('')}</div>
        <button class="pri" id="apDone" style="width:100%;margin-top:12px">Done</button>`);
      $('sheetBody').querySelector('.cards').onclick = e => { const b = e.target.closest('[data-i]'); if (!b) return; const i = +b.dataset.i; on.has(i) ? on.delete(i) : on.add(i); draw(); };
      $('apDone').onclick = () => { DS.closeSheet(); res(cards.filter((c, i) => on.has(i))); };
    };
    draw();
  });
}
function askOrder(p, cards, title){
  if (G.autopilot || ai(p) || cards.length < 2) return Promise.resolve(cards.slice());
  return new Promise(res => {
    const order = [];
    const draw = () => {
      const left = cards.filter(c => !order.includes(c));
      if (!left.length){ DS.closeSheet(); return res(order); }
      if (left.length === 1){ order.push(left[0]); DS.closeSheet(); return res(order); }
      DS.lockSheet(`<h2>${esc(title)}</h2><p class="small dim">Tap the card that goes ${order.length ? 'next' : 'on top'}</p><div class="cards">${left.map((c, i) => `<button class="pc" data-i="${i}">${cardImg(c.name)}</button>`).join('')}</div>`);
      $('sheetBody').querySelector('.cards').onclick = e => { const b = e.target.closest('[data-i]'); if (b){ order.push(left[+b.dataset.i]); draw(); } };
    };
    draw();
  });
}
// scry / surveil: each card goes on top or away; the ones kept get ordered
async function sortTop(p, cards, title, awayLabel){
  if (G.autopilot || ai(p)){
    const lands = p.bf.filter(m => def(m.name).land).length;
    const away = cards.filter(c => { const d = def(c.name); return d.land ? lands >= 6 : d.mv > lands + 3; });
    return { keep: cards.filter(c => !away.includes(c)), away };
  }
  const away = [];
  for (const c of cards){ const i = await askOption(p, `${title}: ${def(c.name).name}`, ['Keep on top', awayLabel], [c]); if (i === 1) away.push(c); }
  const kept = cards.filter(c => !away.includes(c));
  return { keep: await askOrder(p, kept, `${title}: order the cards you keep`), away };
}
function chooseModes(p, name, labels, n){
  if (G.autopilot || ai(p)) return Promise.resolve([0]);
  return new Promise(res => {
    const pick = [];
    const draw = () => {
      DS.lockSheet(`<h2>${esc(def(name)?.name || name)}: choose ${n > 1 ? n : 'one'}</h2><div style="display:grid;gap:8px">${labels.map((l, i) => `<button data-i="${i}" style="text-align:left" class="${pick.includes(i) ? 'pri' : ''}">${esc(l)}</button>`).join('')}</div>`);
      $('sheetBody').onclick = e => { const b = e.target.closest('[data-i]'); if (!b) return; pick.push(+b.dataset.i); if (pick.length >= n){ DS.closeSheet(); res(pick); } else draw(); };
    };
    draw();
  });
}
function askYesCard(p, cards, title, about){
  if (G.autopilot) return Promise.resolve(null);
  return new Promise(res => {
    DS.lockSheet(`<h2>${esc(title)}</h2>${def(about.name).img ? `<img class="bigCard" src="${esc(def(about.name).img)}" alt="" style="width:160px">` : ''}<div class="cards">${cards.map((c, i) => `<button class="pc" data-i="${i}">${cardImg(c.name)}</button>`).join('')}</div>
      <p class="small dim">Tap a counterspell to use it.</p><button id="aNo" style="width:100%">Let it resolve</button>`);
    $('sheetBody').querySelector('.cards').onclick = e => { const b = e.target.closest('[data-i]'); if (b){ DS.closeSheet(); res(cards[+b.dataset.i]); } };
    $('aNo').onclick = () => { DS.closeSheet(); res(null); };
  });
}
function askNumber(title, min, max, val){
  if (G.autopilot) return Promise.resolve(val);
  return new Promise(res => {
    DS.lockSheet(`<h2>${esc(title)}</h2><input type="range" id="nR" min="${min}" max="${max}" value="${val}" style="width:100%"><p style="text-align:center;font-size:28px" id="nV">${val}</p><button class="pri" id="nOk" style="width:100%">OK</button>`);
    $('nR').oninput = e => $('nV').textContent = e.target.value;
    $('nOk').onclick = () => { DS.closeSheet(); res(+$('nR').value); };
  });
}
function askTarget(p, perms, players, why, optional = true){
  if (ai(p)){ const t = perms.filter(m => m.ctrl !== p.i).sort((a, b) => threat(b) - threat(a))[0]; return Promise.resolve(t ? { perm: t } : players[0] ? { player: players[0] } : null); }
  return new Promise(res => {
    DS.lockSheet(`<h2>${esc(why)}</h2>
      ${players.length ? `<div class="seg">${players.map(q => `<button class="chip" data-p="${q.i}">${esc(q.name)} (${q.life})</button>`).join('')}</div>` : ''}
      ${G.players.map(q => { const ms = perms.filter(m => m.ctrl === q.i); return ms.length ? `<h4 style="font:600 12px Inter;color:var(--dim);margin:10px 0 4px">${esc(q.name)}</h4><div class="cards">${ms.map(m => permHtml(m)).join('')}</div>` : ''; }).join('')}
      ${optional ? '<button class="ghost" id="tNone" style="width:100%;margin-top:12px">No target / done</button>' : ''}`);
    const body = $('sheetBody');
    body.onclick = e => {
      const pb = e.target.closest('[data-p]'), mb = e.target.closest('[data-u]');
      if (pb){ DS.closeSheet(); res({ player: P(+pb.dataset.p) }); }
      else if (mb){ DS.closeSheet(); res({ perm: findPerm(mb.dataset.u) }); }
    };
    if ($('tNone')) $('tNone').onclick = () => { DS.closeSheet(); res(null); };
  });
}
async function chooseMode(p, name, modes){
  const ok = modes.map((m, i) => ({ m, i })).filter(x => x.m);
  if (!ok.length) return null;
  if (ai(p)){
    const score = m => m.reduce((a, e) => a + ({ draw: 3, destroy: 5, exile: 5, dmg: 3, token: 3, counters: 2, gain: 1, ramp: 4 }[e.t] || 1), 0);
    return ok.sort((a, b) => score(b.m) - score(a.m))[0].m;
  }
  return new Promise(res => {
    const txt = def(name).text.split('\n').filter(l => /^[•●]/.test(l));
    DS.lockSheet(`<h2>${esc(def(name).name)}: choose one</h2><div style="display:grid;gap:8px">${modes.map((m, i) => `<button ${m ? '' : 'disabled'} data-i="${i}" style="text-align:left">${esc((txt[i] || 'Mode ' + (i + 1)).replace(/^[•●]\s*/, ''))}${m ? '' : ' (not automated)'}</button>`).join('')}</div>`);
    $('sheetBody').onclick = e => { const b = e.target.closest('[data-i]'); if (b){ DS.closeSheet(); res(modes[+b.dataset.i]); } };
  });
}
// resolve-by-hand: show the text and give tools; continue when you tap Done
function askManual(p, d, lines){
  return new Promise(res => {
    toolsSheet({ title: `${d.name} (${p.name})`, card: d, lines, onDone: res });
  });
}

/* ---------- tapping things on the table ---------- */
function onPerm(m){
  if (!m) return;
  const mode = UI.mode;
  if (mode?.type === 'attack' && m.ctrl === you().i){ if (!canAttack(m)) return DS.toast("That creature can't attack"); mode.chosen.has(m.uid) ? mode.chosen.delete(m.uid) : mode.chosen.add(m.uid); drawGame(); return; }
  if (mode?.type === 'block'){
    if (m.ctrl !== you().i){ mode.pick = m.uid; drawGame(); return; }
    const a = findPerm(mode.pick); if (!a) return;
    for (const l of mode.blocks.values()){ const i = l.indexOf(m.uid); if (i >= 0) l.splice(i, 1); }
    if (!canBlock(m, a)) { DS.toast(`${def(m.name).name} can't block that`); drawGame(); return; }
    const l = mode.blocks.get(a.uid) || []; l.push(m.uid); mode.blocks.set(a.uid, l); drawGame(); return;
  }
  permSheet(m);
}
// drag a card from your hand up onto the table and let go to play it
function dragToPlay(b, me){
  let st = null;
  // the sideways table view turns the whole page 90°: convert finger positions into the turned page's directions
  const L = t => document.body.classList.contains('rotPlay') ? { x: t.clientY, y: innerWidth - t.clientX } : { x: t.clientX, y: t.clientY };
  const pageH = () => document.body.classList.contains('rotPlay') ? innerWidth : innerHeight;
  b.addEventListener('touchstart', e => { const t = L(e.touches[0]); st = { x:t.x, y:t.y, on:false }; }, { passive:true });
  b.addEventListener('touchmove', e => {
    if (!st) return; const t = L(e.touches[0]), dx = t.x - st.x, dy = t.y - st.y;
    if (!st.on){ if (dy < -18 && Math.abs(dy) > Math.abs(dx)){ st.on = true; b._dragged = true; st.ox = b.offsetWidth / 2; st.oy = b.offsetHeight / 2;
        st.ghost = b.cloneNode(true); st.ghost.classList.add('dragging'); st.ghost.style.width = b.offsetWidth + 'px'; document.body.appendChild(st.ghost);
        st.hint = document.createElement('div'); st.hint.id = 'dropHint'; st.hint.textContent = 'Drop here to play'; document.body.appendChild(st.hint); } else return; }
    e.preventDefault();
    st.ghost.style.left = (t.x - st.ox) + 'px'; st.ghost.style.top = (t.y - st.oy) + 'px';
    st.hot = t.y < pageH() * .55; st.hint.classList.toggle('hot', st.hot);
  }, { passive:false });
  const end = async () => {
    if (!st) return; const s0 = st; st = null; if (!s0.on) return;
    s0.ghost.remove(); s0.hint.remove(); setTimeout(() => { b._dragged = false; }, 350);
    if (!s0.hot) return;
    const c = me.hand.find(x => x.uid === b.dataset.h); if (!c) return;
    await onHand(c);
    const go = $('hPlay') || $('hCast');
    if (go && !go.disabled && !$('hHalf') && !$('sheetBody').querySelector('[data-co],[data-door]')) go.click();   // simple card: play it straight away
    else if (go?.disabled){ DS.closeSheet(); DS.toast("You can't play that right now"); }
    // cards with choices (split, rooms, alternate costs) stay open so you can pick
  };
  b.addEventListener('touchend', end); b.addEventListener('touchcancel', () => { if (st?.on){ st.ghost.remove(); st.hint.remove(); } st = null; });
}
async function onHand(c){
  if (!c) return;
  const me = you(), d = def(c.name);
  const instantOk = UI.wait?.type === 'instant' && flashOK(me, c);
  DS.sheet(`${d.img ? `<img class="bigCard" src="${esc(d.img)}" alt="">` : ''}<h2>${esc(showN(d.name))}</h2><p class="small dim">${esc(d.cost.replace(/[{}]/g, ''))} · ${esc(d.type)}</p>${d.text ? `<div class="oracle">${esc(d.text)}</div>` : ''}
    ${d.rules.unknown.length ? `<p class="small" style="color:var(--warn)">Not automated: ${esc(d.rules.unknown.join(' / '))}</p>` : ''}
    <div class="row">${d.land ? `<button class="pri grow" id="hPlay" ${myMain() && me.landsPlayed < landsAllowed(me) ? '' : 'disabled'}>Play land</button>` : `<button class="pri grow" id="hCast" ${(myMain() || instantOk) && canCast(me, c, false) ? '' : 'disabled'}>Cast</button>`}
    <button class="ghost" id="hDisc">Discard</button></div>
    ${(h => h ? `<button id="hHalf" style="width:100%;margin-top:8px" ${(h.face.types.includes('Land') ? myMain() && me.landsPlayed < landsAllowed(me) : (myMain() || (UI.wait?.type === 'instant' && h.face.types.includes('Instant')))) ? '' : 'disabled'}>${h.face.types.includes('Land') ? 'Play' : 'Cast'} ${esc(h.face.name)}${h.face.cost && h.face.cost !== 'no cost' ? ` (${esc(h.face.cost)})` : ''}${h.kind === 'Adventure' ? ' — adventure' : h.kind === 'Omen' ? ' — omen' : ''}</button>` : '')(otherHalf(c))}
    ${isRoom(c.name) ? `<div class="row" style="margin-top:8px">${def(c.name).forge.faces.slice(0, 2).map((f, i) => `<button class="grow" data-door="${i}" ${myMain() ? '' : 'disabled'}>Cast ${esc(f.name)} (${esc(f.cost)})</button>`).join('')}</div>` : ''}
 ${castOptions(me, c).map((o, i) => `<button data-co="${i}" style="width:100%;margin-top:8px" ${myMain() || (UI.wait?.type === 'instant' && flashOK(me, c)) ? '' : 'disabled'}>${esc(o.label)} (${esc(o.cost)})</button>`).join('')}
 ${d.rules.foretell != null ? `<button id="hFore" style="width:100%;margin-top:8px" ${canForetell(me) ? '' : 'disabled'}>Foretell — pay {2}, exile it face down (cast later for ${esc(d.rules.foretell || 'its foretell cost')})</button>` : ''}
 ${d.rules.plot ? `<button id="hPlot" style="width:100%;margin-top:8px" ${myMain() ? '' : 'disabled'}>Plot (${esc(d.rules.plot)})</button>` : ''}
 ${d.rules.transmute ? `<button id="hTrans" style="width:100%;margin-top:8px" ${myMain() ? '' : 'disabled'}>Transmute (${esc(d.rules.transmute)})</button>` : ''}
 ${d.rules.reinforce ? `<button id="hReinf" style="width:100%;margin-top:8px">Reinforce ${d.rules.reinforce.n} — ${esc(d.rules.reinforce.cost)}</button>` : ''}
 ${d.rules.suspend ? `<button id="hSusp" style="width:100%;margin-top:8px" ${myMain() ? '' : 'disabled'}>Suspend ${d.rules.suspend.n} — ${esc(d.rules.suspend.cost)}</button>` : ''}
 ${d.rules.morph ? `<button id="hFace" style="width:100%;margin-top:8px" ${myMain() && poolSize(me) >= 3 ? '' : 'disabled'}>Cast face down (3) — ${d.rules.morph.ward ? 'disguise' : 'morph'} ${esc(d.rules.morph.cost)}</button>` : ''}
    ${d.rules.mutate ? `<button id="hMut" style="width:100%;margin-top:8px" ${myMain() && me.bf.some(m => isCreature(m) && !(def(m.name).sub || []).includes('Human')) ? '' : 'disabled'}>Mutate (${esc(d.rules.mutate)})</button>` : ''}
 ${zoneActs(c, 'Hand').map((a, i) => `<button data-za="${i}" style="width:100%;margin-top:8px;text-align:left">Use from hand: ${esc(a.text.slice(0, 90))}</button>`).join('')}
    ${d.rules.cycling ? `<button id="hCycle" style="width:100%;margin-top:8px" ${(myMain() || UI.wait?.type === 'instant') ? '' : 'disabled'}>Cycle (${esc(d.rules.cycling.cost)})</button>` : ''}`);
  { const r = ($('hPlay') || $('hCast'))?.closest('.row'); if (r) $('sheetBody').prepend(r); }   // play buttons at the top, no scrolling
  if ($('hHalf')) $('hHalf').onclick = async () => { DS.closeSheet(); const h = otherHalf(c), base = c.name; c.name = h.key; if (def(c.name).land){ await playLand(me, c); } else if (!canCast(me, c, false)){ c.name = base; DS.toast('Not enough mana'); } else { await cast(me, c, false); if (me.hand.includes(c)) c.name = base; } draw_(); };
  $('sheetBody').querySelectorAll('[data-door]').forEach(b => b.onclick = async () => { DS.closeSheet(); const base = c.name.split('§')[0]; c.name = base + '§d' + b.dataset.door; if (!canCast(me, c, false)){ c.name = base; DS.toast('Not enough mana'); return draw_(); } await cast(me, c, false); if (me.hand.includes(c)) c.name = base; draw_(); });
  $('sheetBody').querySelectorAll('[data-co]').forEach(b => b.onclick = async () => { DS.closeSheet(); if (!(await castWithOption(me, c, castOptions(me, c)[+b.dataset.co]))) DS.toast("Can't pay that cost right now"); draw_(); });
  if ($('hFore')) $('hFore').onclick = async () => { DS.closeSheet(); if (!(await foretellCard(me, c))) DS.toast('You need {2}, on your turn'); draw_(); };
  if ($('hPlot')) $('hPlot').onclick = async () => { DS.closeSheet(); if (!(await plotCard(me, c))) DS.toast('Not enough mana'); draw_(); };
  if ($('hTrans')) $('hTrans').onclick = async () => { DS.closeSheet(); if (!(await transmute(me, c))) DS.toast("Can't pay"); draw_(); };
  if ($('hReinf')) $('hReinf').onclick = async () => { DS.closeSheet(); const r0 = d.rules.reinforce, k = parseForgeCost(r0.cost); const pool = me.bf.filter(isCreature); if (!k || !pool.length) return DS.toast('No creature to reinforce'); const t = (await askTarget(me, pool, [], `Reinforce: put ${r0.n} +1/+1 counters on`, true))?.perm; if (!t) return; if (!(await payAbility(me, c, Object.assign({}, k, { discardSelf: true }), 'Hand'))) return DS.toast("Can't pay"); addCounter(t, 'P1P1', r0.n); draw_(); };
  if ($('hSusp')) $('hSusp').onclick = () => { DS.closeSheet(); if (!suspendCard(me, c)) DS.toast('Not enough mana'); draw_(); };
  if ($('hFace')) $('hFace').onclick = () => { DS.closeSheet(); if (!castFaceDown(me, c)) DS.toast('Not enough mana'); draw_(); };
  if ($('hMut')) $('hMut').onclick = async () => {
    DS.closeSheet();
    const pool = me.bf.filter(m => isCreature(m) && !(def(m.name).sub || []).includes('Human'));
    const t = (await askTarget(me, pool, [], `Mutate ${d.name} onto which creature?`, true))?.perm; if (!t) return;
    const over = (await askOption(me, `Put ${d.name} on top or underneath?`, [`On top (it becomes ${d.name})`, `Underneath (it stays ${nm(t.name)})`])) === 0;
    if (!(await castMutate(me, c, t, over))) DS.toast("Can't pay the mutate cost"); draw_();
  };
  $('sheetBody').querySelectorAll('[data-za]').forEach(b => b.onclick = async () => { DS.closeSheet(); if (!(await useZoneAbility(me, c, zoneActs(c, 'Hand')[+b.dataset.za]))) DS.toast("Can't pay that cost right now"); draw_(); });
  if ($('hCycle')) $('hCycle').onclick = async () => { DS.closeSheet(); if (!(await cycleCard(me, c))) DS.toast("Can't pay the cycling cost"); draw_(); };
  const hp = $('hPlay'); if (hp) hp.onclick = async () => { DS.closeSheet(); await playLand(me, c); draw_(); };
  const hc = $('hCast'); if (hc) hc.onclick = async () => { DS.closeSheet(); await cast(me, c, false); draw_(); };
  $('hDisc').onclick = () => { me.hand.splice(me.hand.indexOf(c), 1); me.gy.push(c); log(`You discard ${d.name}`, 0); DS.closeSheet(); draw_(); };
}
async function onCz(c){
  const me = you(), d = def(c.name);
  DS.sheet(`${d.img ? `<img class="bigCard" src="${esc(d.img)}" alt="">` : ''}<h2>${esc(showN(d.name))}</h2><p class="small dim">Commander tax: +${cmdTax(me, c.name)}</p>
    <button class="pri" id="cCast" style="width:100%" ${myMain() && canCast(me, c, true) ? '' : 'disabled'}>Cast from command zone</button>`);
  $('cCast').onclick = async () => { DS.closeSheet(); await cast(me, c, true); draw_(); };
}
function permSheet(m){
  const d = def(m.name), mine = m.ctrl === you().i, s = isCreature(m) ? stats(m) : null;
  const acts = [...(d.rules.acts || []).filter(a => !a.zone || a.zone === 'Battlefield'), ...(m.extraActs || [])];
  const canAct = mine && !G.over && (myMain() || UI.wait?.type === 'instant');
  DS.sheet(`${d.img ? `<img class="bigCard" src="${esc(d.img)}" alt="">` : ''}<h2>${esc(showN(d.name))}</h2>
    <p class="small dim">${esc(P(m.ctrl).name)} · ${esc(d.type)}${s ? ` · ${s.p}/${s.t}${m.dmg ? ` (${m.dmg} damage)` : ''}${s.kw.size ? ' · ' + [...s.kw].join(', ') : ''}` : ''}${m.tapped ? ' · tapped' : ''}</p>
    ${d.text ? `<div class="oracle">${esc(d.text)}</div>` : ''}
    ${d.rules.unknown.length ? `<p class="small" style="color:var(--warn)">Not automated: ${esc(d.rules.unknown.join(' / '))}</p>` : ''}
    ${mine ? `<div style="display:grid;gap:6px">
      ${acts.map((a, i) => `<button data-a="${i}" ${canAct && a.cost ? '' : 'disabled'}>Use: ${esc(a.text.slice(0, 90))}${a.cost ? '' : ' (cost not automated — do it by hand)'}</button>`).join('')}
      ${d.rules.loyalty ? d.rules.loyalty.map((a, i) => `<button data-l="${i}" ${canAct && !m.usedLoyalty && a.effects && myMain() && m.loyalty + a.cost >= 0 ? '' : 'disabled'}>${a.cost >= 0 ? '+' : ''}${a.cost}: ${esc(a.text.slice(0, 80))}${a.effects ? '' : ' (do it by hand)'}</button>`).join('') : ''}
      ${d.equipment && d.rules.equip != null ? `<button id="pEquip" ${myMain() ? '' : 'disabled'}>Equip (${d.rules.equip})</button>` : ''}
    </div>` : ''}
    <h4 style="font:600 12px Inter;color:var(--dim);margin:14px 0 6px">Fix by hand</h4>
    <div class="manual">
      <button data-f="tap">${m.tapped ? 'Untap' : 'Tap'}</button><button data-f="ctr+">+1/+1 counter</button>
      <button data-f="ctr-">Remove counter</button><button data-f="dmg">Deal 1 damage</button>
      <button data-f="gy">To graveyard</button><button data-f="ex">Exile</button>
      ${m.ctrl === you().i ? lockedDoors(m).map(i => { const f = def(m.name.split('§')[0]).forge.faces[i]; return `<button data-f="door${i}" class="pri" ${myMain() ? '' : 'disabled'}>Unlock ${esc(f.name)} (${esc(f.cost)})</button>`; }).join('') : ''}
      ${m.ctrl === you().i && d.rules.station ? `<button data-f="station" ${myMain() ? '' : 'disabled'}>Station (tap a creature) — ${counterTotal(m, 'CHARGE')} charge</button>` : ''}
      ${m.ctrl === you().i && d.rules.specialize && !m.name.includes('§') ? `<button data-f="spec" class="pri" ${myMain() ? '' : 'disabled'}>Specialize (${esc(d.rules.specialize)})</button>` : ''}
      ${m.hidden && m.ctrl === you().i && faceUpCost(m) != null ? `<button data-f="faceup" class="pri">Turn face up (${esc(faceUpCost(m))}) — ${esc(nm(m.hidden.name))}</button>` : ''}
      <button data-f="hand">To owner's hand</button><button data-f="ctrs">Counters…</button>${d.pw ? `<button data-f="loy+">Loyalty +1</button><button data-f="loy-">Loyalty −1</button>` : ''}
    </div>`);
  const body = $('sheetBody');
  body.onclick = async e => {
    const b = e.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.a != null){
      const a = acts[+b.dataset.a], me = you();
      if (a.cost.tap && (m.tapped || !notSick(m, true))) return DS.toast('It needs to untap first');
      DS.closeSheet();
      if (!(await useAbility(me, m, a))) DS.toast("Can't pay that cost right now");
      draw_(); return;
    }
    if (b.dataset.l != null){ DS.closeSheet(); await useLoyalty(you(), m, d.rules.loyalty[+b.dataset.l]); draw_(); return; }
    if (b.id === 'pEquip'){ const plan = planPayment(you(), { g: d.rules.equip, col: [], hy: [], x: 0 }, 0); if (!plan) return DS.toast('Not enough mana'); const t = await askTarget(you(), you().bf.filter(isCreature), [], `Equip ${d.name} to?`); if (t?.perm){ pay(you(), plan); m.attachedTo = t.perm.uid; log(`You equip ${d.name}`, 0); event('attach', { source: m, card: t.perm }); await runTriggers(); } draw_(); return; }
    const f = b.dataset.f; if (!f) return;
    if (f === 'ctrs') return counterSheet(m);
    if (f.startsWith('door')){ DS.closeSheet(); if (!(await unlockDoor(you(), m, +f.slice(4)))) DS.toast("Can't pay that cost right now"); draw_(); return; }
    if (f === 'station'){ DS.closeSheet(); if (!(await stationUp(you(), m))) DS.toast('No creature to tap'); draw_(); return; }
    if (f === 'spec'){ DS.closeSheet(); if (!(await specialize(you(), m))) DS.toast("Can't specialize right now"); draw_(); return; }
    if (f === 'faceup'){ DS.closeSheet(); if (!(await turnFaceUp(you(), m))) DS.toast("Can't pay that cost right now"); draw_(); return; }
    if (f === 'tap') m.tapped = !m.tapped;
    if (f === 'ctr+') m.ctr = (m.ctr || 0) + 1;
    if (f === 'ctr-') m.ctr = Math.max(0, (m.ctr || 0) - 1);
    if (f === 'dmg') hurt(m, 1);
    if (f === 'loy+') m.loyalty++;
    if (f === 'loy-') m.loyalty--;
    if (f === 'gy') toGrave(m, 'is put in the graveyard');
    if (f === 'ex' || f === 'hand'){ leave(m, f); log(`${d.name} → ${f === 'ex' ? 'exile' : 'hand'}`, m.ctrl); }
    checkState(); DS.closeSheet(); draw_();
  };
}
// any counter type, + / −, on a permanent or a player
const CARD_COUNTERS = ['P1P1','M1M1','LOYALTY','SHIELD','STUN','CHARGE','OIL','LORE','TIME','FADE','AGE','LEVEL','DIVINITY','KI','QUEST','ICE','STORAGE','FLOOD','FINALITY','FLYING','DEATHTOUCH','LIFELINK','TRAMPLE','INDESTRUCTIBLE','MENACE','REACH','VIGILANCE','HEXPROOF','BOUNTY','CORPSE','DOOM','EGG','FATE','FUNGUS','GROWTH','HATCHLING','INCARNATION','INFECTION','LANDMARK','MINING','MUSTER','PAGE','PLAGUE','SLIME','SPORE','TOWER','VERSE','VOID','WISH'];
const PLAYER_COUNTERS = ['POISON','ENERGY','EXPERIENCE','RAD','TICKET'];
const CTR_NAME = t => ({ P1P1:'+1/+1', M1M1:'−1/−1' })[t] || t.charAt(0) + t.slice(1).toLowerCase();
function counterSheet(o){
  const isP = Array.isArray(o.hand);
  const cnt = t => isP ? (t === 'POISON' ? (o.poison || 0) : t === 'RAD' ? (o.rad || 0) : ((o.pc || {})[t] || 0)) : counterTotal(o, t);
  const list = isP ? PLAYER_COUNTERS : [...new Set([...counterTypesOn(o), ...CARD_COUNTERS])];
  const draw = () => {
    DS.sheet(`<h2>Counters: ${esc(isP ? o.name : nm(o.name))}</h2>
      <div class="pickGrid">${list.map(t => `<div class="row" style="align-items:center"><span class="grow">${esc(CTR_NAME(t))}</span><button class="sm" data-c="${t}" data-d="-1">−</button><b style="min-width:30px;text-align:center">${cnt(t)}</b><button class="sm" data-c="${t}" data-d="1">+</button></div>`).join('')}</div>
      <button class="pri" id="csDone" style="width:100%;margin-top:12px">Done</button>`);
    $('sheetBody').onclick = e => {
      const b = e.target.closest('[data-c]'); if (b){ const t = b.dataset.c, d = +b.dataset.d;
        if (isP && t === 'RAD') o.rad = Math.max(0, (o.rad || 0) + d); else if (d < 0 && cnt(t) <= 0) {} else addCounter(o, t, d);
        log(`🔧 ${CTR_NAME(t)} counter ${d > 0 ? '+1' : '−1'} (${isP ? o.name : nm(o.name)})`, isP ? o.i : o.ctrl); checkState(); draw(); draw_(); }
      if (e.target.id === 'csDone'){ DS.closeSheet(); draw_(); }
    };
  };
  draw();
}
function landSheet(name){
  const ms = you().bf.filter(m => m.name === name);
  permSheet(ms.find(m => !m.tapped) || ms[0]);
}
function oppSheet(p){
  const cre = p.bf.filter(isCreature), oth = p.bf.filter(m => !isCreature(m) && !def(m.name).land), lands = p.bf.filter(m => def(m.name).land);
  DS.sheet(`<h2>${esc(p.name)}</h2><p class="small dim" style="margin:0">${esc(G.deckNames?.[p.i] || '')}</p><p class="small dim">Life ${p.life} · hand ${p.hand.length} · library ${p.lib.length} · graveyard ${p.gy.length}${p.cz.length ? ' · commander in command zone (tax +' + cmdTax(p, p.cz[0].name) + ')' : ''}</p>
    <h4 style="font:600 12px Inter;color:var(--dim)">Creatures</h4><div class="cards">${cre.map(m => permHtml(m)).join('') || '<span class="small dim">None</span>'}</div>
    ${oth.length ? `<h4 style="font:600 12px Inter;color:var(--dim)">Other</h4><div class="cards">${oth.map(m => permHtml(m)).join('')}</div>` : ''}
    <h4 style="font:600 12px Inter;color:var(--dim)">Lands (${lands.length}, ${lands.filter(m => !m.tapped).length} untapped)</h4><div class="lands">${[...new Set(lands.map(m => m.name))].map(n => `<span class="land">${esc(def(n).name)} ×${lands.filter(m => m.name === n).length}</span>`).join('')}</div>
    ${p.gy.length ? `<details style="margin-top:10px"><summary class="small">Graveyard</summary><div class="cards">${p.gy.map(c => `<span class="pc">${cardImg(c.name)}</span>`).join('')}</div></details>` : ''}`);
  $('sheetBody').onclick = e => { const b = e.target.closest('[data-u]'); if (b) permSheet(findPerm(b.dataset.u)); };
}
function gySheet(){
  const me = you();
  const rows = me.gy.map((c, i) => ({ c, i, acts: zoneActs(c, 'Graveyard') }));
  DS.sheet(`<h2>Your graveyard (${me.gy.length})</h2>
    ${me.gy.map((c, i) => gyActions(c).map((g, k) => `<button data-ga="${i}" data-k="${k}" style="width:100%;text-align:left;margin-bottom:6px">${esc(g.label)} ${esc(def(c.name).name)} (${esc(g.cost)})</button>`).join('')).join('')}
    ${me.gy.map((c, i) => gyCasts(c).map((g, k) => `<button data-gc="${i}" data-k="${k}" style="width:100%;text-align:left;margin-bottom:6px">Cast ${esc(def(c.name).name)} — ${esc(g.label)} (${esc(g.cost)})</button>`).join('')).join('')}
    ${rows.filter(r => r.acts.length).map(r => r.acts.map((a, k) => `<button data-g="${r.i}" data-k="${k}" style="width:100%;text-align:left;margin-bottom:6px">${esc(def(r.c.name).name)}: ${esc(a.text.slice(0, 80))}</button>`).join('')).join('')}
    <div class="cards">${me.gy.map(c => `<span class="pc">${cardImg(c.name)}</span>`).join('') || '<span class="small dim">Empty</span>'}</div>`);
  $('sheetBody').onclick = async e => {
    const ga = e.target.closest('[data-ga]');
    if (ga){ const c = me.gy[+ga.dataset.ga], act = gyActions(c)[+ga.dataset.k]; if (!myMain()) return DS.toast('Use it on your turn'); DS.closeSheet(); if (!(await useGyAction(me, c, act))) DS.toast("Can't pay that cost right now"); draw_(); return; }
    const gc = e.target.closest('[data-gc]');
    if (gc){ const c = me.gy[+gc.dataset.gc], alt = gyCasts(c)[+gc.dataset.k]; const d0 = def(c.name); if (!(myMain() || (UI.wait?.type === 'instant' && d0.flash))) return DS.toast('Not right now'); DS.closeSheet(); if (!(await castFromGy(me, c, alt))) DS.toast("Can't pay that cost right now"); draw_(); return; }
    const b = e.target.closest('[data-g]'); if (!b) return;
    const c = me.gy[+b.dataset.g], a = zoneActs(c, 'Graveyard')[+b.dataset.k];
    if (!myMain() && !(UI.wait?.type === 'instant')) return DS.toast('Use it on your turn');
    DS.closeSheet(); if (!(await useZoneAbility(me, c, a))) DS.toast("Can't pay that cost right now"); draw_();
  };
}
function logSheet(){
  DS.sheet(`<h2>Game log</h2><div style="font-size:13px;line-height:1.5">${G.log.slice().reverse().map(l => `<div style="padding:3px 0;border-top:1px solid var(--line)">${esc(nmText(l.msg))}</div>`).join('')}</div>`);
}
function drawLog(){ const el = $('plLog'); if (el && G) el.textContent = nmText(G.log.slice(-1)[0]?.msg || ''); }
// manual tools: life, draw, tokens, untap — and "resolve by hand" for unknown text
function toolsSheet(opt = {}){
  const me = you();
  DS.sheet(`<h2>${esc(opt.title || 'Tools')}</h2>
    ${opt.card ? `${opt.card.img ? `<img class="bigCard" src="${esc(opt.card.img)}" alt="" style="width:180px">` : ''}<p class="small" style="color:var(--warn);margin:0 0 4px">The app can't run this part — do it with the buttons below, then tap Done:</p><div class="oracle">${esc(opt.lines.join('\n'))}</div>` : ''}
    <label class="small dim">Player</label>
    <select id="tP" style="margin:4px 0 8px">${G.players.map(p => `<option value="${p.i}">${esc(p.name)} (${p.life})</option>`).join('')}</select>
    <div class="manual">
      <button data-t="life-1">Life −1</button><button data-t="life+1">Life +1</button>
      <button data-t="life-5">Life −5</button><button data-t="life+5">Life +5</button>
      <button data-t="draw">Draw a card</button><button data-t="mill">Mill a card</button>
      <button data-t="discard">Discard (random)</button><button data-t="token">Create a 1/1 token</button>
      <button data-t="treasure">Create a Treasure</button><button data-t="untap">Untap all their stuff</button>
      <button data-t="poison">Poison +1</button><button data-t="ramp">Fetch a basic land</button>
      <button data-t="regrow">Graveyard → hand</button><button data-t="tutor">Search library → hand</button>
      <button data-t="pctr">Player counters…</button><button data-t="dice">🎲 Roll dice / flip a coin</button>
    </div>
    <p class="small dim" style="margin:10px 0 0">To move, tap, or add counters to a specific card, close this and tap the card.</p>
    <button class="pri" id="tDone" style="width:100%;margin-top:12px">${opt.onDone ? 'Done — continue' : 'Close'}</button>`);
  const sel = $('tP');
  $('sheetBody').onclick = async e => {
    const b = e.target.closest('[data-t]'); if (!b) return;
    const q = P(+sel.value), t = b.dataset.t;
    if (t === 'pctr') return counterSheet(q);
    if (t === 'dice') return diceTool(() => toolsSheet(opt));
    if (t.startsWith('life')) q.life += +t.slice(4);
    if (t === 'draw') draw(q, 1);
    if (t === 'mill' && q.lib.length) q.gy.push(q.lib.shift());
    if (t === 'discard' && q.hand.length){ const c = q.hand.splice(RNG.int(q.hand.length), 1)[0]; q.gy.push(c); }
    if (t === 'token') enterBattlefield(q, { name: tokenDef({ name:'Token', p:1, tg:1, kind:'creature', kw:[] }) }, { token: true });
    if (t === 'treasure') enterBattlefield(q, { name: tokenDef({ name:'Treasure', kind:'treasure' }) }, { token: true });
    if (t === 'untap') q.bf.forEach(m => m.tapped = false);
    if (t === 'poison') q.poison++;
    if (t === 'ramp'){ const i = bestBasic(q); if (i >= 0) enterBattlefield(q, q.lib.splice(i, 1)[0], { tapped: true }); }
    if (t === 'regrow' && q.gy.length){ const c = await askCard(you(), q.gy, 'Which card?'); if (c){ q.gy.splice(q.gy.indexOf(c), 1); q.hand.push(c); } toolsSheet(opt); }
    if (t === 'tutor' && q.lib.length){ const c = await askCard(you(), q.lib, 'Which card?'); if (c){ q.lib.splice(q.lib.indexOf(c), 1); q.hand.push(c); shuffle(q.lib); } toolsSheet(opt); }
    log(`🔧 ${b.textContent} (${q.name})`, q.i);
    checkState(); draw_();
    const keep = sel.value; if ($('tP')) $('tP').value = keep;
    DS.toast(`${b.textContent} → ${q.name}`);
  };
  $('tDone').onclick = () => { DS.closeSheet(); opt.onDone?.(); };
}

/* ---------------------------------------------------------------------
   Table tool: a life counter for real games at the table (saved in the browser)
   --------------------------------------------------------------------- */
const TT_KEY = 'ds_table';
function ttLoad(){ try { return JSON.parse(localStorage.getItem(TT_KEY)); } catch { return null; } }
function ttSave(t){ try { localStorage.setItem(TT_KEY, JSON.stringify(t)); } catch {} }
function ttNew(n, life){ return { n, life, players: Array.from({ length: n }, (_, i) => ({ name: `Player ${i + 1}`, life, poison: 0, cmd: {} })) }; }
const TT_COLORS = ['#3b2f5c', '#1f4a3a', '#5a2a2a', '#22405e'];
function tableTool(){
  let t = ttLoad() || ttNew(4, 40);
  let el = document.getElementById('tableTool');
  if (!el){ el = document.createElement('div'); el.id = 'tableTool'; document.body.appendChild(el); }
  el.style.cssText = 'position:fixed;inset:0;z-index:60;background:#0e1016;color:#fff;display:flex;flex-direction:column;touch-action:manipulation;user-select:none;font-family:Inter,system-ui,sans-serif';
  let detail = null;   // player index whose commander damage / poison panel is open
  const draw = () => {
    const n = t.players.length;
    const rot = i => (n === 2 ? i === 0 : i < Math.ceil(n / 2) && n > 2 && i < 2) ? 'transform:rotate(180deg)' : '';
    el.innerHTML = `
      <div style="display:grid;flex:1;gap:4px;padding:4px;grid-template-columns:${n === 2 ? '1fr' : '1fr 1fr'};grid-template-rows:${n <= 2 ? '1fr 1fr' : '1fr 1fr'}">
        ${t.players.map((p, i) => { const cmdTotal = Object.values(p.cmd).reduce((a, b) => a + b, 0); const dead = p.life <= 0 || p.poison >= 10 || Object.values(p.cmd).some(v => v >= 21);
          return `<div style="position:relative;border-radius:16px;background:${TT_COLORS[i % 4]};display:flex;flex-direction:column;align-items:center;justify-content:center;${n === 3 && i === 2 ? 'grid-column:1 / span 2;' : ''}${rot(i)};${dead ? 'opacity:.45' : ''}">
            <button data-name="${i}" style="position:absolute;top:8px;left:10px;background:none;border:0;color:#fff;font:600 14px Inter,system-ui;opacity:.85">${esc(p.name)} ✎</button>
            <button data-more="${i}" style="position:absolute;top:6px;right:8px;background:rgba(255,255,255,.12);border:0;color:#fff;border-radius:10px;padding:6px 10px;font-size:13px">☠ ${p.poison} · ⚔ ${cmdTotal}</button>
            <div style="display:flex;align-items:center;gap:6px;width:100%;justify-content:space-between">
              <div style="display:flex;flex-direction:column;gap:6px;padding-left:8px"><button data-d="${i}:-1" class="ttb">−1</button><button data-d="${i}:-5" class="ttb">−5</button></div>
              <div style="font:800 ${n <= 2 ? 96 : 64}px Inter,system-ui;line-height:1">${p.life}</div>
              <div style="display:flex;flex-direction:column;gap:6px;padding-right:8px"><button data-d="${i}:1" class="ttb">+1</button><button data-d="${i}:5" class="ttb">+5</button></div>
            </div>
            ${dead ? '<div style="font-size:13px;margin-top:6px">💀 out</div>' : ''}
          </div>`; }).join('')}
      </div>
      <div style="display:flex;gap:6px;padding:6px 8px calc(6px + env(safe-area-inset-bottom))">
        <button id="ttDice" class="pri" style="flex:1;padding:12px">🎲 Dice / coin</button>
        <button id="ttReset" class="ghost" style="flex:1;padding:12px;color:#fff">New game</button>
        <button id="ttClose" class="ghost" style="padding:12px 16px;color:#fff">Close</button>
      </div>
      <style>#tableTool .ttb{width:54px;height:48px;border-radius:14px;border:0;background:rgba(255,255,255,.14);color:#fff;font:700 18px Inter,system-ui}#tableTool .ttb:active{background:rgba(255,255,255,.3)}</style>
      ${detail != null ? ttDetail(t, detail) : ''}`;
    el.onclick = e => {
      const b = e.target.closest('button'); if (!b) { if (e.target.id === 'ttShade'){ detail = null; draw(); } return; }
      if (b.dataset.d){ const [i, d] = b.dataset.d.split(':').map(Number); t.players[i].life += d; ttSave(t); draw(); return; }
      if (b.dataset.name){ const i = +b.dataset.name, v = prompt('Name', t.players[i].name); if (v){ t.players[i].name = v.slice(0, 20); ttSave(t); draw(); } return; }
      if (b.dataset.more){ detail = +b.dataset.more; draw(); return; }
      if (b.dataset.poison){ const [i, d] = b.dataset.poison.split(':').map(Number); t.players[i].poison = Math.max(0, t.players[i].poison + d); ttSave(t); draw(); return; }
      if (b.dataset.cmd){ const [i, j, d] = b.dataset.cmd.split(':').map(Number); const p = t.players[i]; p.cmd[j] = Math.max(0, (p.cmd[j] || 0) + d); p.life -= d; ttSave(t); draw(); return; }
      if (b.id === 'ttDone'){ detail = null; draw(); return; }
      if (b.id === 'ttDice'){ const box = document.createElement('div'); box.id = 'ttDiceBox'; box.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:61;background:#171a22;border-radius:18px 18px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));max-height:80vh;overflow:auto'; el.appendChild(box); const inner = document.createElement('div'); box.appendChild(inner); diceTool(() => box.remove(), inner); return; }
      if (b.id === 'ttReset'){ ttSetup(t, nt => { t = nt; ttSave(t); draw(); }); return; }
      if (b.id === 'ttClose'){ el.remove(); return; }
    };
  };
  draw();
}
function ttDetail(t, i){
  const p = t.players[i];
  return `<div id="ttShade" style="position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:61"></div>
    <div style="position:fixed;left:0;right:0;bottom:0;z-index:62;background:#171a22;border-radius:18px 18px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom))">
      <h2 style="margin:0 0 10px">${esc(p.name)}</h2>
      <div class="row" style="align-items:center;margin-bottom:10px"><span class="grow">☠ Poison${p.poison >= 10 ? ' — out!' : ''}</span><button class="sm" data-poison="${i}:-1">−</button><b style="min-width:34px;text-align:center">${p.poison}</b><button class="sm" data-poison="${i}:1">+</button></div>
      <p class="small dim" style="margin:0 0 6px">Commander damage taken (also lowers life)</p>
      ${t.players.map((q, j) => j === i ? '' : `<div class="row" style="align-items:center;margin-bottom:6px"><span class="grow">⚔ from ${esc(q.name)}${(p.cmd[j] || 0) >= 21 ? ' — out!' : ''}</span><button class="sm" data-cmd="${i}:${j}:-1">−</button><b style="min-width:34px;text-align:center">${p.cmd[j] || 0}</b><button class="sm" data-cmd="${i}:${j}:1">+</button></div>`).join('')}
      <button class="pri" id="ttDone" style="width:100%;margin-top:10px">Done</button>
    </div>`;
}
function ttSetup(t, done){
  const host = document.getElementById('tableTool');
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;inset:0;z-index:63;background:rgba(0,0,0,.6);display:flex;align-items:flex-end';
  let n = t.players.length, life = t.life || 40;
  const paint = () => { box.innerHTML = `<div style="width:100%;background:#171a22;border-radius:18px 18px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));color:#fff">
      <h2 style="margin:0 0 10px">New game</h2>
      <p class="small dim" style="margin:0 0 6px">Players</p><div class="row" style="gap:6px;margin-bottom:12px">${[2, 3, 4].map(k => `<button class="${n === k ? 'pri' : 'ghost'} grow" data-n="${k}" style="color:#fff">${k}</button>`).join('')}</div>
      <p class="small dim" style="margin:0 0 6px">Starting life</p><div class="row" style="gap:6px;margin-bottom:14px">${[20, 30, 40].map(k => `<button class="${life === k ? 'pri' : 'ghost'} grow" data-l="${k}" style="color:#fff">${k}</button>`).join('')}</div>
      <button class="pri" id="tsGo" style="width:100%">Start (keeps names)</button><button class="ghost" id="tsX" style="width:100%;margin-top:8px;color:#fff">Cancel</button></div>`; };
  paint(); host.appendChild(box);
  box.onclick = e => { const b = e.target.closest('button'); if (!b) return; e.stopPropagation();
    if (b.dataset.n){ n = +b.dataset.n; paint(); }
    if (b.dataset.l){ life = +b.dataset.l; paint(); }
    if (b.id === 'tsX') box.remove();
    if (b.id === 'tsGo'){ const nt = ttNew(n, life); nt.players.forEach((p, i) => { if (t.players[i]) p.name = t.players[i].name; }); box.remove(); done(nt); } };
}
// free dice roller: any die, any count, coin flip — tap to roll, crypto RNG
function diceTool(back, embed){
  const st = diceTool.st ||= { sides: 20, n: 1 };
  const host = embed || null;
  const html = `<h2>Dice</h2>
    <div class="row" style="flex-wrap:wrap;gap:6px">${[4, 6, 8, 10, 12, 20, 100].map(k => `<button class="${st.sides === k ? 'pri' : 'ghost'} sm" data-s="${k}">d${k}</button>`).join('')}<button class="ghost sm" data-s="custom">dN…</button></div>
    <div class="row" style="align-items:center;margin-top:10px"><span class="grow">How many</span><button class="sm" data-n="-1">−</button><b style="min-width:30px;text-align:center">${st.n}</b><button class="sm" data-n="1">+</button></div>
    <div class="dieRow" id="dtRow">${Array.from({ length: st.n }, () => '<div class="die">?</div>').join('')}</div>
    <p id="dtRes" style="text-align:center;font:700 18px Inter;min-height:24px;margin:4px 0"></p>
    <button class="pri" id="dtRoll" style="width:100%;padding:16px;font-size:18px">🎲 Tap to roll ${st.n}d${st.sides}</button>
    <button class="ghost" id="dtCoin" style="width:100%;margin-top:8px;padding:14px">🪙 Flip a coin</button>
    <div class="coin" id="dtC" style="display:none"></div>
    ${back ? '<button class="ghost" id="dtBack" style="width:100%;margin-top:8px">Back</button>' : ''}`;
  if (host) host.innerHTML = html; else DS.sheet(html);
  const root = host || $('sheetBody');
  const redraw = () => diceTool(back, embed);
  root.onclick = async e => {
    const s2 = e.target.closest('[data-s]'), n2 = e.target.closest('[data-n]');
    if (s2){ if (s2.dataset.s === 'custom'){ const v = parseInt(prompt('Number of sides?', String(st.sides))); if (v > 1 && v <= 1000) st.sides = v; } else st.sides = +s2.dataset.s; return redraw(); }
    if (n2){ st.n = Math.max(1, Math.min(10, st.n + +n2.dataset.n)); return redraw(); }
    if (e.target.id === 'dtBack') return back();
    if (e.target.id === 'dtRoll'){
      const b = e.target; b.disabled = true; const dice = [...root.querySelector('#dtRow').children]; dice.forEach(x => x.classList.add('tumble'));
      const final = Array.from({ length: st.n }, () => RNG.die(st.sides));
      let t = 0; const iv = setInterval(() => { dice.forEach(x => x.textContent = RNG.die(st.sides)); if (++t >= 9){ clearInterval(iv); dice.forEach((x, i) => { x.classList.remove('tumble'); x.textContent = final[i]; }); root.querySelector('#dtRes').textContent = st.n > 1 ? `Total ${final.reduce((a, c) => a + c, 0)}` : ''; b.disabled = false; if (window.G && G?.log && !embed) log(`🎲 Rolled ${st.n}d${st.sides}: ${final.join(', ')}`, 0); } }, 70);
    }
    if (e.target.id === 'dtCoin'){
      const c = root.querySelector('#dtC'); c.style.display = 'flex'; c.classList.add('spin'); c.textContent = '';
      const side = RNG.coin(); setTimeout(() => { c.classList.remove('spin'); c.textContent = side ? 'HEADS' : 'TAILS'; }, 900);
    }
  };
}

// public for testing
window.Play = { get G(){ return G; }, _: { Q: () => forgeQueue, foretellCard, checkState, canCast, castOptions, castWithOption, flashOK, fetchCompanion, drawAsk, changeText, UI: () => UI, ai, you, loseLife, useLoyalty, setupUnfinity, openAttraction, rollToVisit, putSticker, unlockDoor, specialize, castFaceDown, turnFaceUp, castMutate, venture, takeInitiative, ringTempts, phaseOut, phaseIn, setDayNight, takeTurn, enterBattlefield, P: i => G.players[i], cast, stats, def, runTriggers, draw, manaSources, planPayment, castCost, toGrave, combat, botBlocks, useAbility, useZoneAbility, zoneActs, gyCasts, castFromGy, castOptions, castWithOption, gyActions, useGyAction, endTurnKeywords, upkeepKeywords, suspendCard, stationUp, rollDice, flipCoin, askOption, sortTop, diceTool, counterSheet, playLand, poolSize, cycle: cycleCard, FR: () => FR }, setG: g => { G = g; }, startGame, deckFor, checkDecks, setup, def, stats, botAttacks, botBlocks, planPayment, parseCost, manaSources, precons };
})();
