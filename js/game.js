/* Cytos — core game: state, simulation, automation, replication (prestige), alleles, rendering and UI. */
'use strict';
(function () {
  const CY = window.CY;
  const $ = (s) => document.querySelector(s);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  const TAU = Math.PI * 2;
  const SAVE_KEY = 'cytos-save-v2';
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  function fmt(n) {
    if (!isFinite(n)) return '∞';
    const a = Math.abs(n);
    if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return (n / 1e3).toFixed(1) + 'k';
    if (a >= 100) return Math.floor(n).toString();
    if (Number.isInteger(n)) return String(n);
    return n.toFixed(1);
  }
  function fmtTime(s) {
    s = Math.floor(s);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
  }
  function hash(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }
  CY.fmt = fmt;

  /* =====================================================================
     STATE
     ===================================================================== */
  let S;
  CY.state = () => S;
  const UI = { tab: 'cell', rates: {}, last: {}, dirty: true, pointerDown: false, round: null, learnFilter: 'all' };

  function newMeta() {
    return {
      insight: 0, mutagen: 0, reps: 0, rolls: 0, objective: 0,
      genes: Object.fromEntries(CY.GENES.map((g) => [g.id, 0])),
      alleles: [null, null, null], pending: null,
      quiz: { items: {}, stats: { rounds: 0, answered: 0, correct: 0, bestStreak: 0, perfect: 0 } },
      totals: { time: 0, atp: 0, protein: 0, puzzles: 0, perfect: 0, mutagen: 0, insight: 0 },
      opts: { news: true }, savedAt: Date.now(),
    };
  }
  function newRun(meta) {
    return {
      v: 2, meta,
      time: 0,
      res: { atp: 25 + 20 * Math.min(meta.reps, 10), aa: 15, nuc: 15, mrna: Math.min(meta.reps, 3), protein: 6 * Math.min(meta.reps, 10) },
      b: { glut: 1, aat: 1, ent: 1, ribo: 1, mito: 0, receptor: 1, rer: 0, golgi: 0, perox: 0, lyso: 0 },
      resp: 0, lesions: [], virions: [], infections: [], signals: [],
      buffs: { insulin: 0, egf: 0, ifn: 0, famine: 0, hypoxia: 0, bloom: 0 },
      auto: Object.fromEntries(Object.keys(CY.AUTO_TEXT).map((k) => [k, 0])),
      timers: { signal: 35, virus: meta.reps > 0 ? 200 : 330, event: 240 },
      flags: { translated: false, seenVirus: false },
      stats: { transcribed: 0, translated: 0, respired: 0, built: 0, signals: 0, repairs: 0, lesions: 0, viruses: 0, puzzles: 0, perfect: 0, atp: 0 },
    };
  }

  /* =====================================================================
     MODIFIERS
     ===================================================================== */
  const geneLv = (id) => S.meta.genes[id] || 0;
  function lociUnlocked() { return CY.LOCI.filter((l) => S.meta.reps >= l.unlock).length; }
  function allele(trait) {
    let s = 0;
    S.meta.alleles.forEach((a, i) => { if (a && i < lociUnlocked()) for (const t of a.traits) if (t.id === trait) s += t.v; });
    return s;
  }
  const am = (trait) => Math.max(0.1, 1 + allele(trait) / 100);
  const lineage = () => 1 + 0.12 * S.meta.reps;
  const lesionPenalty = () => Math.max(0.5, 1 - 0.05 * S.lesions.length) * Math.max(0.6, 1 - 0.08 * S.infections.length);
  function atpMult() { return lineage() * lesionPenalty() * am('atp') * (1 + 0.15 * geneLv('hexokinase')); }
  function proteinMult() { return am('protein') * (1 + 0.15 * geneLv('codon')) * (S.buffs.egf > 0 ? 1.5 : 1) * lesionPenalty() * lineage(); }
  function capOf(id) {
    let c = CY.RES_BY_ID[id].cap;
    if (id === 'atp') c += 60 * S.b.mito;
    if (id === 'nuc') c += 10;
    return c * am('cap') * (1 + 0.25 * S.meta.reps);
  }
  const room = (id) => Math.max(0, capOf(id) - S.res[id]);
  function add(id, n) {
    S.res[id] = clamp(S.res[id] + n, 0, capOf(id));
    if (id === 'atp' && n > 0) { S.stats.atp += n; S.meta.totals.atp += n; }
    if (id === 'protein' && n > 0) S.meta.totals.protein += n;
  }
  function rates() {
    const glyco = (0.25 + 0.35 * S.b.glut) * (S.buffs.insulin > 0 ? 2 : 1) * (S.buffs.famine > 0 ? 0.4 : 1);
    const resp = S.resp > 0 && S.buffs.hypoxia <= 0 ? 2 * S.b.mito : 0;
    const bloom = S.buffs.bloom > 0 ? 2 : 1;
    const drain = S.infections.length;
    return {
      atp: (glyco + resp) * atpMult(),
      aa: (0.1 + 0.2 * S.b.aat) * am('aa') * bloom * lineage(),
      nuc: (0.08 + 0.15 * S.b.ent) * am('nuc') * bloom * lineage(),
      protein: -0.05 * drain,
      glyco: glyco * atpMult(), resp: resp * atpMult(),
    };
  }
  CY.insightMult = () => (S ? am('insight') : 1);
  CY.addInsight = (n) => { S.meta.insight += n; S.meta.totals.insight += n; UI.dirty = true; };

  /* ---------- costs ---------- */
  function structCost(def) {
    const base = { glut: 1, aat: 1, ent: 1, ribo: 1, receptor: 1 }[def.id] || 0;
    const n = Math.max(0, S.b[def.id] - base);
    const disc = Math.pow(0.92, S.b.golgi) * Math.max(0.3, 1 - allele('build') / 100) * Math.pow(0.95, Math.max(0, geneLv('srp') - 1));
    const out = {};
    for (const k in def.cost) out[k] = Math.ceil(def.cost[k] * Math.pow(def.g, n) * disc);
    return out;
  }
  const geneCost = (g) => Math.ceil(g.cost * Math.pow(g.g, S.meta.genes[g.id]));
  const canAfford = (c) => Object.keys(c).every((k) => S.res[k] >= c[k] - 1e-9);
  const pay = (c) => { for (const k in c) S.res[k] = Math.max(0, S.res[k] - c[k]); };
  const refund = (c) => { for (const k in c) S.res[k] = Math.min(capOf(k), S.res[k] + c[k]); };
  const costHTML = (c) => Object.entries(c).map(([k, v]) => `<span class="cost ${S.res[k] >= v - 1e-9 ? '' : 'no'}">${CY.RES_BY_ID[k].icon} ${fmt(v)}</span>`).join(' ');

  const PROC = {
    transcribe: { cost: () => ({ atp: 4, nuc: 5 }) },
    translate: { cost: () => ({ mrna: 1, aa: 6, atp: 6 }) },
  };
  const mrnaYield = () => 2 * (1 + 0.2 * geneLv('chromatin')) * am('mrna');
  const proteinYield = () => 5 * (1 + 0.5 * (S.b.ribo - 1)) * (1 + 0.3 * S.b.rer) * proteinMult();
  const respDur = () => 60 * am('resp');
  const accuracy = (r) => (r.perfect ? 1.5 : Math.max(0.5, 1 - 0.1 * r.mistakes - 0.1 * r.hints));

  function repReq() {
    const r = S.meta.reps;
    return {
      mito: 2 + Math.floor(r / 2), ribo: 3 + Math.floor(r / 3),
      cost: { protein: Math.round(30 * Math.pow(1.14, r)), nuc: Math.round(25 * Math.pow(1.12, r)), atp: Math.round(120 * Math.pow(1.15, r)) },
    };
  }
  function repReady() { const q = repReq(); return S.b.mito >= q.mito && S.b.ribo >= q.ribo && canAfford(q.cost); }
  function mutagenGain() {
    const base = 3 + Math.floor(S.stats.built / 4) + Math.floor(S.stats.perfect / 3) + Math.floor(S.meta.reps / 2);
    return Math.max(1, Math.round(base * am('mutagen')));
  }

  /* =====================================================================
     SIMULATION
     ===================================================================== */
  function step(dt, offline = false) {
    const r = rates();
    S.time += dt; S.meta.totals.time += dt;
    add('atp', r.atp * dt);
    add('aa', r.aa * dt);
    add('nuc', r.nuc * dt);
    if (r.protein) S.res.protein = Math.max(0, S.res.protein + r.protein * dt);
    if (S.resp > 0) S.resp = Math.max(0, S.resp - dt);
    for (const k in S.buffs) S.buffs[k] = Math.max(0, S.buffs[k] - dt);

    stepAuto(dt);
    if (offline) return;
    stepLesions(dt);
    stepSignals(dt);
    stepViruses(dt);
    stepEvents(dt);
    checkObjective();
  }

  /* ---------- automation (genes) ---------- */
  function stepAuto(dt) {
    const speed = am('auto');
    for (const g of CY.GENES) {
      if (!g.auto) continue;
      const lv = geneLv(g.id);
      if (!lv) continue;
      const iv = CY.autoInterval(lv, speed);
      S.auto[g.auto] += dt;
      if (S.auto[g.auto] >= iv) {
        if (autoRun(g.auto)) S.auto[g.auto] = 0;
        else S.auto[g.auto] = iv; // wait until it can run
      }
    }
  }
  function autoRun(kind) {
    if (kind === 'transcribe') { const c = PROC.transcribe.cost(); if (!canAfford(c) || room('mrna') < 0.5) return false; pay(c); add('mrna', mrnaYield()); S.stats.transcribed++; return true; }
    if (kind === 'translate') { const c = PROC.translate.cost(); if (!canAfford(c) || room('protein') < 1) return false; pay(c); add('protein', proteinYield() * 0.75); S.stats.translated++; S.flags.translated = true; return true; }
    if (kind === 'respire') { if (!S.b.mito) return false; S.resp = Math.min(300, S.resp + 30 * am('resp')); return true; }
    if (kind === 'repair') { if (!S.lesions.length) return false; S.lesions.shift(); S.stats.repairs++; return true; }
    if (kind === 'virus') { if (S.infections.length) { S.infections.shift(); S.stats.viruses++; return true; } if (S.virions.length) { S.virions.shift(); S.stats.viruses++; return true; } return false; }
    if (kind === 'signal') { if (!S.signals.length) return false; completeSignal(S.signals.shift().type, 0.75); return true; }
    if (kind === 'build') {
      const opts = ['glut', 'aat', 'ent'].map((id) => CY.STRUCT_BY_ID[id]).sort((a, b) => structCost(a).protein - structCost(b).protein);
      const d = opts.find((x) => canAfford(structCost(x)));
      if (!d) return false;
      pay(structCost(d)); S.b[d.id]++; S.stats.built++; UI.dirty = true; return true;
    }
    return false;
  }

  /* ---------- DNA damage ---------- */
  function addLesion(type) {
    if (S.lesions.length >= 10) return;
    S.lesions.push({ type, u: rand(0.08, 0.92), side: Math.random() < 0.5 ? 0 : 1 });
    S.stats.lesions++;
    if (S.stats.lesions === 1) toast('🧨 Your DNA is damaged! Click the glowing lesion in the nucleus to repair it.', 'bad');
    UI.dirty = true;
  }
  function stepLesions(dt) {
    const respiring = S.resp > 0 && S.buffs.hypoxia <= 0;
    const rate = (0.0015 + (respiring ? 0.0035 * S.b.mito : 0)) * Math.pow(0.8, S.b.perox) * Math.max(0.1, 1 - allele('damage') / 100);
    if (Math.random() < rate * dt) addLesion(Math.random() < 0.06 ? pick(['dsb', 'dsb1']) : 'ox');
  }

  /* ---------- signals ---------- */
  function stepSignals(dt) {
    for (const s of S.signals) s.t -= dt;
    const n0 = S.signals.length;
    S.signals = S.signals.filter((s) => s.t > 0);
    if (S.signals.length !== n0) UI.dirty = true;
    S.timers.signal -= dt;
    if (S.timers.signal <= 0) {
      S.timers.signal = rand(70, 110) / (1 + 0.2 * (S.b.receptor - 1));
      if (S.signals.length < S.b.receptor) {
        const pool = ['insulin', 'insulin', 'egf', 'adrenaline'];
        if (S.flags.seenVirus) pool.push('ifn', S.infections.length ? 'ifn' : 'egf');
        const type = pick(pool);
        S.signals.push({ type, t: 50 });
        toast(`📡 ${CY.CASCADES[type].name} has bound a receptor — relay the signal!`);
        UI.dirty = true;
      }
    }
  }
  function completeSignal(type, mult = 1) {
    S.stats.signals++;
    const d = 90 * mult;
    if (type === 'insulin') S.buffs.insulin = Math.max(S.buffs.insulin, d);
    else if (type === 'egf') S.buffs.egf = Math.max(S.buffs.egf, d);
    else if (type === 'adrenaline') { add('atp', 40 * mult * lineage()); if (S.b.mito) S.resp = Math.min(300, S.resp + 30 * mult); }
    else if (type === 'ifn') { S.buffs.ifn = Math.max(S.buffs.ifn, d); S.virions = []; }
    UI.dirty = true;
  }

  /* ---------- viruses ---------- */
  const MAX_INF = 6;
  function stepViruses(dt) {
    S.timers.virus -= dt;
    if (S.timers.virus <= 0) {
      S.timers.virus = rand(70, 110) / (1 + 0.1 * S.meta.reps);
      spawnVirion();
      if (S.meta.reps >= 3 && Math.random() < 0.3) spawnVirion();
    }
    for (const v of S.virions) {
      v.d -= v.speed * dt; v.a += v.drift * dt; v.rot += dt;
      if (v.d <= 1.02) {
        v.gone = true;
        if (S.buffs.ifn > 0) continue;
        if (Math.random() < Math.min(0.75, 0.15 * S.b.lyso)) { S.stats.viruses++; toast('🟤 A lysosome digested an incoming virus.', 'good'); continue; }
        if (Math.random() < allele('virus') / 100) { S.stats.viruses++; continue; }
        if (S.infections.length >= MAX_INF) continue;
        S.infections.push(newInfection());
        toast('🦠 A virus got in! It is hijacking your ribosomes. Click it inside the cell to destroy it.', 'bad');
        UI.dirty = true;
      }
    }
    S.virions = S.virions.filter((v) => !v.gone);
    // innate immunity slowly clears infections on its own
    S.infections = S.infections.filter(() => Math.random() > 0.01 * dt);
    for (const inf of S.infections) {
      inf.t += dt; inf.wob += dt;
      if (inf.t >= 60) {
        inf.t = 0;
        spawnVirion(Math.atan2(inf.y, inf.x), 1.3);
        if (Math.random() < 0.2 && S.infections.length < MAX_INF) S.infections.push(newInfection());
      }
    }
  }
  function spawnVirion(a, d) {
    if (S.virions.length >= 12) return;
    if (!S.flags.seenVirus) { S.flags.seenVirus = true; toast('🦠 A virus is approaching! Click it before it reaches your membrane.', 'bad'); UI.dirty = true; }
    S.virions.push({ a: a ?? rand(0, TAU), d: d ?? 1.9, speed: rand(0.04, 0.06), drift: rand(-0.04, 0.04), rot: 0 });
  }
  function newInfection() { const a = rand(0, TAU), r = rand(0.45, 0.78); return { x: Math.cos(a) * r, y: Math.sin(a) * r, t: 0, wob: rand(0, 9) }; }

  /* ---------- events ---------- */
  const EVENTS = {
    uv: () => { addLesion('uv'); addLesion('uv'); toast('☀️ UV burst! Thymine dimers formed in your DNA.', 'bad'); },
    famine: () => { S.buffs.famine = 45; toast('🍂 Famine: glucose is scarce, glycolysis slows for 45 s.', 'bad'); },
    hypoxia: () => { S.buffs.hypoxia = 30; toast('🫧 Hypoxia: no oxygen — the ETC stalls for 30 s.', 'bad'); },
    bloom: () => { S.buffs.bloom = 40; toast('🌸 Nutrient bloom: amino-acid & nucleotide import ×2 for 40 s.', 'good'); },
  };
  function stepEvents(dt) {
    S.timers.event -= dt;
    if (S.timers.event <= 0) {
      S.timers.event = rand(120, 200);
      const pool = ['uv', 'bloom', 'famine'];
      if (S.b.mito) pool.push('hypoxia', 'uv');
      EVENTS[pick(pool)]();
      UI.dirty = true;
    }
  }

  /* ---------- objectives ---------- */
  function checkObjective() {
    const o = CY.OBJECTIVES[S.meta.objective];
    if (o && o.done(S)) { S.meta.objective++; toast(`🎯 Objective complete: ${o.text}`, 'good'); UI.dirty = true; }
  }

  /* =====================================================================
     ACTIONS (open puzzles)
     ===================================================================== */
  function puzzleDone(r) {
    S.stats.puzzles++; S.meta.totals.puzzles++;
    if (r.perfect) { S.stats.perfect++; S.meta.totals.perfect++; }
    UI.dirty = true;
  }
  function runTranscribe() {
    const c = PROC.transcribe.cost();
    if (!canAfford(c)) return toast('Not enough resources to transcribe.', 'bad');
    pay(c);
    CY.openPuzzle(CY.PUZZLES.transcribe(), (r) => {
      puzzleDone(r); const y = mrnaYield() * (r.perfect ? 2 : 1);
      add('mrna', y); S.stats.transcribed++; toast(`📜 +${fmt(y)} mRNA${r.perfect ? ' (perfect: double!)' : ''}`, 'good');
    }, () => refund(c));
  }
  function runTranslate() {
    const c = PROC.translate.cost();
    if (!canAfford(c)) return toast('You need 1 mRNA, 6 amino acids and 6 ATP.', 'bad');
    pay(c);
    CY.openPuzzle(CY.PUZZLES.translate(), (r) => {
      puzzleDone(r); const y = proteinYield() * accuracy(r);
      add('protein', y); S.stats.translated++; S.flags.translated = true; toast(`🧶 +${fmt(y)} protein`, 'good');
    }, () => refund(c));
  }
  function runRespire() {
    if (!S.b.mito) return toast('Build a mitochondrion first.', 'bad');
    CY.openPuzzle(CY.PUZZLES.respire(), (r) => {
      puzzleDone(r); const d = respDur() * accuracy(r);
      S.resp = Math.min(300, S.resp + d); S.stats.respired++; toast(`🔋 Respiration running for ${Math.round(S.resp)} s`, 'good');
    });
  }
  function runBuild(id, quick) {
    const d = CY.STRUCT_BY_ID[id], c = structCost(d);
    if (!canAfford(c)) return toast('Not enough resources.', 'bad');
    pay(c);
    const finish = (r) => {
      S.b[id]++; S.stats.built++;
      if (r && r.perfect) { const back = { protein: Math.floor(c.protein * 0.25) }; refund(back); toast(`🏗 ${d.name} built! Perfect targeting refunded ${back.protein} protein.`, 'good'); }
      else toast(`🏗 ${d.name} built!`, 'good');
      if (W) { const p = organellePos(id, S.b[id] - 1); spawnBurst(p.x, p.y, '#2f8f83', 12); }
      UI.dirty = true;
    };
    if (quick) finish(null);
    else CY.openPuzzle(CY.PUZZLES.target(id), (r) => { puzzleDone(r); finish(r); }, () => refund(c));
  }
  function runSignal(i) {
    const s = S.signals[i]; if (!s) return;
    CY.openPuzzle(CY.PUZZLES.signal(s.type), (r) => {
      puzzleDone(r);
      const idx = S.signals.indexOf(s); if (idx >= 0) S.signals.splice(idx, 1);
      completeSignal(s.type, r.perfect ? 1.3 : 1);
      toast(`📡 ${CY.CASCADES[s.type].name}: ${CY.CASCADES[s.type].effect}`, 'good');
    });
  }
  function runRepair() {
    if (!S.lesions.length) return;
    const ls = S.lesions.slice(0, 3);
    CY.openPuzzle(CY.PUZZLES.repair(ls.map((l) => l.type)), (r) => {
      puzzleDone(r);
      S.lesions = S.lesions.filter((l) => !ls.includes(l));
      S.stats.repairs += ls.length; toast(`🛠 Repaired ${ls.length} lesion${ls.length > 1 ? 's' : ''}.`, 'good');
    });
  }
  function runReplicate() {
    if (!repReady()) return toast('Meet the requirements first.', 'bad');
    CY.openPuzzle(CY.PUZZLES.replicate(), (r1) => {
      puzzleDone(r1);
      CY.openPuzzle(CY.PUZZLES.mitosis(), (r2) => { puzzleDone(r2); replicate(r1.perfect && r2.perfect); });
    });
  }
  function replicate(perfect) {
    const q = repReq();
    if (!canAfford(q.cost)) return toast('You no longer have enough resources to divide.', 'bad');
    pay(q.cost);
    let gain = mutagenGain();
    if (perfect) gain += 1;
    const meta = S.meta;
    meta.reps++; meta.mutagen += gain; meta.totals.mutagen += gain;
    S = newRun(meta);
    UI.dirty = true;
    save();
    const newLocus = CY.LOCI.find((l) => l.unlock === meta.reps);
    showModal(`<h2>🧬 Division complete!</h2>
      <p>Your genome was copied and the cell split in two. A daughter cell carries on with everything you have evolved.</p>
      <ul><li>Replications: <b>${meta.reps}</b> · lineage bonus now <b>×${lineage().toFixed(2)}</b> to all production</li>
      <li>Mutagen earned: <b class="c-mut">+${gain} ☢</b>${perfect ? ' (includes +1 for a flawless division)' : ''}</li>
      ${newLocus ? `<li>New gene locus unlocked: <b>${newLocus.name}</b></li>` : ''}</ul>
      <p class="muted">Spend Mutagen in 🎲 Alleles to roll random gene variants. Good ones give big boosts; bad ones can hurt — you choose whether to keep them.</p>
      <div class="row center-row"><button class="btn primary" data-act="gotoAlleles">🎲 Roll alleles</button><button class="btn" data-act="closeModal">Continue</button></div>`);
  }

  /* ---------- alleles ---------- */
  const rollCost = () => 3;
  function makeAllele() {
    const tot = CY.RARITY.reduce((a, r) => a + r.w, 0);
    let x = Math.random() * tot, ri = 0;
    for (; ri < CY.RARITY.length - 1; ri++) { x -= CY.RARITY[ri].w; if (x <= 0) break; }
    const R = CY.RARITY[ri];
    const pool = CY.TRAITS.slice().sort(() => Math.random() - 0.5);
    const traits = pool.slice(0, R.traits).map((t, i) => {
      const neg = i > 0 && Math.random() < R.neg;
      const v = neg ? -Math.round(t.base * rand(0.5, 1.3)) : Math.round(t.base * R.mult * rand(0.6, 1.4));
      return { id: t.id, v };
    });
    const name = `${pick(CY.GENE_FAMILIES)}${1 + Math.floor(Math.random() * 9)}-${pick(CY.GREEK)}`;
    return { name, r: ri, traits };
  }
  function rollLocus(i) {
    if (i >= lociUnlocked()) return;
    if (S.meta.mutagen < rollCost()) return toast('Not enough Mutagen.', 'bad');
    S.meta.mutagen -= rollCost(); S.meta.rolls++;
    S.meta.pending = { locus: i, allele: makeAllele() };
    save();
    showRollModal();
  }
  function alleleCard(a, title) {
    if (!a) return `<div class="allele empty"><div class="al-title">${title}</div><div class="muted">— empty —</div></div>`;
    const R = CY.RARITY[a.r];
    return `<div class="allele" style="--rc:${R.c}"><div class="al-title">${title}</div><div class="al-name">${esc(a.name)}</div><div class="al-rar">${R.n}</div>
      <ul class="traits">${a.traits.map((t) => `<li class="${t.v >= 0 ? 'c-good' : 'c-bad'}">${t.v >= 0 ? '+' : '−'}${Math.abs(t.v)}% ${esc(CY.TRAIT_BY_ID[t.id].name)}</li>`).join('')}</ul></div>`;
  }
  function showRollModal() {
    const p = S.meta.pending; if (!p) return;
    const old = S.meta.alleles[p.locus];
    const R = CY.RARITY[p.allele.r];
    showModal(`<h2>🎲 ${CY.LOCI[p.locus].name}: a new allele!</h2>
      <div class="rarity-flash" style="--rc:${R.c}">${R.n}</div>
      <div class="compare">${alleleCard(old, 'Current')}<div class="vs">vs</div>${alleleCard(p.allele, 'New')}</div>
      <p class="muted center">Keep the gene you have, or replace it with the new variant? The one you do not choose is lost.</p>
      <div class="row center-row"><button class="btn" data-act="keepOld">Keep current</button><button class="btn primary" data-act="useNew">Equip new</button></div>`, true);
  }

  /* =====================================================================
     RENDERING (canvas)
     ===================================================================== */
  let cv, ctx, W = 0, H = 0;
  const particles = [];
  function setupCanvas() {
    cv = $('#cv'); ctx = cv.getContext('2d');
    new ResizeObserver(resize).observe(cv);
    cv.addEventListener('click', onCanvasClick);
    cv.addEventListener('mousemove', onCanvasMove);
    cv.addEventListener('mouseleave', () => { UI.hover = null; hideTip(); });
  }
  function resize() {
    const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    W = r.width; H = r.height; cv.width = Math.round(W * d); cv.height = Math.round(H * d); ctx.setTransform(d, 0, 0, d, 0, 0);
  }
  const G = { cx: 0, cy: 0, R: 0 };
  const polar = (a, d) => ({ x: G.cx + Math.cos(a) * d * G.R, y: G.cy + Math.sin(a) * d * G.R });
  const memR = (a, t) => 1 + 0.012 * Math.sin(6 * a + t * 0.8) + 0.008 * Math.sin(11 * a - t * 1.3);
  const posCache = {};
  function organellePos(kind, i) {
    const key = kind + i;
    if (!posCache[key]) {
      const seed = kind.split('').reduce((a, c) => a + c.charCodeAt(0), 0) * 13 + i * 7.31;
      posCache[key] = { a: hash(seed) * TAU, d: 0.46 + hash(seed + 1.7) * 0.36, rot: hash(seed + 3.3) * TAU };
    }
    const p = posCache[key], t = performance.now() / 1000, w = 0.008 * Math.sin(t * 0.5 + p.rot * 3);
    const q = polar(p.a + w, p.d + w); q.rot = p.rot + 0.05 * Math.sin(t * 0.3 + p.a); return q;
  }
  function membraneSlots(kind) {
    const n = Math.min(S.b[kind], 40), off = { glut: 0.05, aat: 0.31, ent: 0.45, receptor: 0.75 }[kind] || 0;
    return Array.from({ length: n }, (_, i) => off + i * (TAU / Math.max(n, 6)) + hash(i * 3.1 + off * 10) * 0.2);
  }
  function spawnBurst(x, y, color, n) {
    for (let i = 0; i < n; i++) { const a = rand(0, TAU), s = rand(20, 70); particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: rand(0.5, 1), max: 1, color, r: rand(1.5, 3) }); }
  }
  function hexPath(x, y, r) { ctx.beginPath(); for (let i = 0; i < 6; i++) { const a = i * TAU / 6; ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); } ctx.closePath(); }

  let lastFrame = performance.now();
  function render() {
    const now = performance.now(), fdt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
    const t = now / 1000;
    if (UI.tab !== 'cell') return;
    if (!W) resize();
    if (!W) return;
    G.cx = W / 2; G.cy = H / 2; G.R = Math.min(W, H) * 0.4;
    const { cx, cy, R } = G;
    UI.hits = [];
    // background
    const bg = ctx.createRadialGradient(cx, cy, R * 0.6, cx, cy, Math.max(W, H) * 0.75);
    bg.addColorStop(0, '#f4f8ff'); bg.addColorStop(1, S.buffs.famine > 0 ? '#f6efe2' : S.buffs.hypoxia > 0 ? '#ece9f6' : '#e4ecf8');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 40; i++) {
      const x = (hash(i) * W + t * 4 * (0.5 + hash(i + 9))) % W, y = (hash(i + 3) * H + Math.sin(t * 0.3 + i) * 8);
      ctx.fillStyle = 'rgba(59,95,184,0.08)'; ctx.beginPath(); ctx.arc(x, y, 1 + hash(i + 5) * 2, 0, TAU); ctx.fill();
    }
    // cell body
    ctx.beginPath();
    for (let i = 0; i <= 120; i++) { const a = i / 120 * TAU, rr = R * memR(a, t); ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr); }
    ctx.closePath();
    const cg = ctx.createRadialGradient(cx - R * 0.2, cy - R * 0.2, R * 0.1, cx, cy, R);
    cg.addColorStop(0, '#fbfffe'); cg.addColorStop(1, '#e2f4ef');
    ctx.fillStyle = cg; ctx.shadowColor = 'rgba(30,60,110,.15)'; ctx.shadowBlur = 24; ctx.fill(); ctx.shadowBlur = 0;
    ctx.lineWidth = 6; ctx.strokeStyle = 'rgba(47,143,131,.25)'; ctx.stroke();
    ctx.lineWidth = 1.6; ctx.strokeStyle = '#2f8f83'; ctx.stroke();
    // ER / Golgi membranes around the nucleus
    const nR = R * 0.27;
    for (let k = 0; k < Math.min(S.b.rer, 6); k++) {
      const rr = nR + 12 + k * 8, a0 = hash(k * 9.1) * TAU, span = 1.5 + hash(k * 2.3) * 1.5;
      ctx.beginPath();
      for (let i = 0; i <= 40; i++) { const a = a0 + span * i / 40, w = rr + 3 * Math.sin(i * 1.3 + t); ctx.lineTo(cx + Math.cos(a) * w, cy + Math.sin(a) * w); }
      ctx.strokeStyle = 'rgba(59,95,184,.45)'; ctx.lineWidth = 3.5; ctx.stroke();
      ctx.fillStyle = '#3b5fb8';
      for (let i = 0; i <= 40; i += 4) { const a = a0 + span * i / 40, w = rr + 3 * Math.sin(i * 1.3 + t) + 3; ctx.beginPath(); ctx.arc(cx + Math.cos(a) * w, cy + Math.sin(a) * w, 1.2, 0, TAU); ctx.fill(); }
    }
    if (S.b.rer) UI.hits.push({ x: cx + nR + 16, y: cy, r: 12, tip: `<b>Rough ER ×${S.b.rer}</b> — ribosome-studded membranes.` });
    // nucleus
    ctx.beginPath(); ctx.arc(cx, cy, nR, 0, TAU);
    const ng = ctx.createRadialGradient(cx - nR * 0.3, cy - nR * 0.3, 2, cx, cy, nR);
    ng.addColorStop(0, '#f3efff'); ng.addColorStop(1, '#ddd3fb');
    ctx.fillStyle = ng; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#8a7fd0'; ctx.stroke();
    ctx.fillStyle = '#8a7fd0';
    for (let i = 0; i < 16; i++) { const a = i / 16 * TAU; ctx.beginPath(); ctx.arc(cx + Math.cos(a) * nR, cy + Math.sin(a) * nR, 1.6, 0, TAU); ctx.fill(); }
    ctx.beginPath(); ctx.arc(cx + nR * 0.38, cy + nR * 0.45, nR * 0.16, 0, TAU); ctx.fillStyle = '#c6b8f2'; ctx.fill();
    for (let s = 0; s < 2; s++) {
      ctx.beginPath();
      for (let i = 0; i <= 60; i++) { const u = i / 60; ctx.lineTo(cx - nR * 0.75 + u * nR * 1.5, cy + Math.sin(u * 14 + t * 1.2 + s * Math.PI) * nR * 0.1); }
      ctx.strokeStyle = s ? '#d0467a' : '#3b5fb8'; ctx.lineWidth = 2.2; ctx.stroke();
    }
    UI.hits.push({ x: cx, y: cy, r: nR, low: true, tip: `<b>Nucleus</b> — your genome. ${S.lesions.length} lesion(s).` });
    for (const L of S.lesions) {
      const x = cx - nR * 0.75 + L.u * nR * 1.5, y = cy + Math.sin(L.u * 14 + t * 1.2 + L.side * Math.PI) * nR * 0.1;
      const col = CY.LESIONS[L.type].color, pr = 5 + 1.5 * Math.sin(t * 5);
      ctx.beginPath(); ctx.arc(x, y, pr + 5, 0, TAU); ctx.fillStyle = col + '33'; ctx.fill();
      ctx.beginPath(); ctx.arc(x, y, pr, 0, TAU); ctx.fillStyle = col; ctx.fill();
      UI.hits.push({ x, y, r: 12, act: 'repair', tip: `<b>${CY.LESIONS[L.type].name}</b> — click to repair.` });
    }
    // organelles
    const respiring = S.resp > 0 && S.buffs.hypoxia <= 0;
    for (let i = 0; i < Math.min(S.b.golgi, 12); i++) {
      const p = organellePos('golgi', i); ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      for (let j = 0; j < 4; j++) { ctx.beginPath(); ctx.ellipse(0, j * 4 - 6, 14 - j * 1.5, 2.2, 0, 0, TAU); ctx.fillStyle = '#e8b45c'; ctx.fill(); }
      ctx.restore(); UI.hits.push({ x: p.x, y: p.y, r: 14, tip: '<b>Golgi apparatus</b> — sorts and ships proteins.' });
    }
    for (let i = 0; i < Math.min(S.b.mito, 30); i++) {
      const p = organellePos('mito', i); ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
      ctx.beginPath(); ctx.ellipse(0, 0, 16, 8, 0, 0, TAU);
      ctx.fillStyle = respiring ? '#f08a7a' : '#f3c8c0'; if (respiring) { ctx.shadowColor = '#f08a7a'; ctx.shadowBlur = 10 + 4 * Math.sin(t * 4 + i); }
      ctx.fill(); ctx.shadowBlur = 0; ctx.strokeStyle = '#c2413b'; ctx.lineWidth = 1.2; ctx.stroke();
      ctx.beginPath(); for (let j = -12; j <= 12; j += 4) { ctx.moveTo(j, -6); ctx.quadraticCurveTo(j + 2, 0, j, 6); } ctx.strokeStyle = 'rgba(194,65,59,.5)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.restore();
      UI.hits.push({ x: p.x, y: p.y, r: 15, act: respiring ? null : 'respire', tip: `<b>Mitochondrion</b> — ${respiring ? 'respiring.' : 'idle. Click to run the ETC.'}` });
    }
    const blob = (kind, fill, stroke, r, name) => {
      for (let i = 0; i < Math.min(S.b[kind], 20); i++) {
        const p = organellePos(kind, i); ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, TAU); ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle = stroke; ctx.lineWidth = 1.2; ctx.stroke();
        UI.hits.push({ x: p.x, y: p.y, r: r + 2, tip: name });
      }
    };
    blob('lyso', '#e7d6c4', '#8b5a2b', 7, '<b>Lysosome</b> — digests viruses.');
    blob('perox', '#cdeed7', '#1f8a5b', 6, '<b>Peroxisome</b> — catalase removes H₂O₂.');
    ctx.fillStyle = '#3b5fb8';
    for (let i = 0; i < Math.min(S.b.ribo, 60); i++) { const p = organellePos('ribo', i); ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, TAU); ctx.fill(); ctx.beginPath(); ctx.arc(p.x + 2.8, p.y + 2.2, 2, 0, TAU); ctx.fill(); }
    { const p = organellePos('ribo', 0); UI.hits.push({ x: p.x, y: p.y, r: 7, tip: `<b>Ribosomes ×${S.b.ribo}</b> — translate mRNA.` }); }
    // membrane proteins
    const mp = (kind, color, tip) => {
      for (const a of membraneSlots(kind)) {
        const p = polar(a, memR(a, t)); ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a);
        ctx.fillStyle = color; ctx.fillRect(-5, -4, 10, 3); ctx.fillRect(-5, 1, 10, 3); ctx.restore();
        UI.hits.push({ x: p.x, y: p.y, r: 7, tip });
      }
    };
    mp('glut', '#c98a10', '<b>GLUT transporter</b> — lets glucose in.');
    mp('aat', '#8a45c2', '<b>Amino-acid transporter</b>');
    mp('ent', '#d0467a', '<b>Nucleoside transporter</b>');
    membraneSlots('receptor').forEach((a, i) => {
      const sig = S.signals[i], p = polar(a, memR(a, t));
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a + Math.PI / 2);
      ctx.strokeStyle = sig ? CY.CASCADES[sig.type].color : '#2f8f5b'; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.moveTo(0, 6); ctx.lineTo(0, -5); ctx.lineTo(-5, -11); ctx.moveTo(0, -5); ctx.lineTo(5, -11); ctx.stroke();
      if (sig) { ctx.fillStyle = CY.CASCADES[sig.type].color; ctx.beginPath(); ctx.arc(0, -14, 4 + Math.sin(t * 6), 0, TAU); ctx.fill(); ctx.beginPath(); ctx.arc(0, -14, 10 + 3 * Math.sin(t * 6), 0, TAU); ctx.strokeStyle = CY.CASCADES[sig.type].color + '66'; ctx.stroke(); }
      ctx.restore();
      UI.hits.push({ x: p.x, y: p.y, r: 14, act: sig ? 'signal:' + i : null, tip: sig ? `<b>${CY.CASCADES[sig.type].name} bound!</b> Click to relay the signal.` : '<b>Receptor</b> — waiting for a ligand.' });
    });
    // infections
    for (const inf of S.infections) {
      const x = cx + inf.x * R, y = cy + inf.y * R;
      ctx.beginPath(); for (let i = 0; i <= 20; i++) { const u = i / 20; ctx.lineTo(x - 12 + u * 24, y + Math.sin(u * 12 + t * 4 + inf.wob) * 4); }
      ctx.strokeStyle = '#c2413b'; ctx.lineWidth = 2.6; ctx.stroke();
      ctx.beginPath(); ctx.arc(x, y, 15, -Math.PI / 2, -Math.PI / 2 + TAU * inf.t / 60); ctx.strokeStyle = 'rgba(194,65,59,.5)'; ctx.lineWidth = 2; ctx.stroke();
      UI.hits.push({ x, y, r: 16, act: 'infection', obj: inf, tip: '<b>Viral genome</b> — click to destroy (4 ATP).' });
    }
    // virions
    for (const v of S.virions) {
      const p = polar(v.a, v.d), r = 9;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(v.rot * 0.6);
      ctx.strokeStyle = '#c2413b'; ctx.lineWidth = 1.5;
      for (let i = 0; i < 6; i++) { const a = i * TAU / 6; ctx.beginPath(); ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r); ctx.lineTo(Math.cos(a) * (r + 5), Math.sin(a) * (r + 5)); ctx.stroke(); }
      hexPath(0, 0, r); ctx.fillStyle = '#f2a7a2'; ctx.fill(); ctx.stroke(); ctx.restore();
      UI.hits.push({ x: p.x, y: p.y, r: 17, act: 'virion', obj: v, tip: '<b>Virus</b> — click to destroy it before it enters (1 ATP).' });
    }
    // particles
    const rr = rates();
    if (particles.length < 160) {
      const gl = membraneSlots('glut');
      if (gl.length && Math.random() < rr.glyco * fdt * 0.7) {
        const a = pick(gl), p = polar(a, 1), q = polar(a + rand(-0.3, 0.3), rand(0.45, 0.8));
        particles.push({ x: p.x, y: p.y, vx: (q.x - p.x) * 0.5, vy: (q.y - p.y) * 0.5, life: 2, max: 2, color: '#c98a10', r: 2.5, hex: true });
      }
      if (respiring && Math.random() < rr.resp * fdt * 0.6) {
        const p = organellePos('mito', Math.floor(Math.random() * Math.min(S.b.mito, 30))), a = rand(0, TAU);
        particles.push({ x: p.x, y: p.y, vx: Math.cos(a) * 25, vy: Math.sin(a) * 25, life: 1.2, max: 1.2, color: '#1f9d8a', r: 2.2 });
      }
    }
    for (const p of particles) {
      p.x += p.vx * fdt; p.y += p.vy * fdt; p.life -= fdt;
      ctx.globalAlpha = clamp(p.life / p.max, 0, 1); ctx.fillStyle = p.color;
      if (p.hex) { hexPath(p.x, p.y, p.r + 1); ctx.fill(); } else { ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill(); }
    }
    ctx.globalAlpha = 1;
    for (let i = particles.length - 1; i >= 0; i--) if (particles[i].life <= 0) particles.splice(i, 1);
    if (UI.hover) { ctx.beginPath(); ctx.arc(UI.hover.x, UI.hover.y, UI.hover.r + 2, 0, TAU); ctx.strokeStyle = 'rgba(27,35,53,.35)'; ctx.lineWidth = 1; ctx.stroke(); }
  }
  function hitAt(ev) {
    const r = cv.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = Infinity, low = null;
    for (const h of UI.hits || []) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d > h.r) continue;
      if (h.low) { low = h; continue; }
      const sc = d - (h.act ? 100 : 0);
      if (sc < bd) { bd = sc; best = h; }
    }
    return best || low;
  }
  function onCanvasClick(ev) {
    if (CY.puzzleOpen()) return;
    const h = hitAt(ev); if (!h || !h.act) return;
    if (h.act === 'virion') {
      if (S.res.atp < 1) return toast('Need 1 ATP.', 'bad');
      S.res.atp -= 1; S.virions = S.virions.filter((v) => v !== h.obj); S.stats.viruses++; spawnBurst(h.x, h.y, '#c2413b', 12);
    } else if (h.act === 'infection') {
      if (S.res.atp < 4) return toast('Need 4 ATP.', 'bad');
      S.res.atp -= 4; S.infections = S.infections.filter((v) => v !== h.obj); S.stats.viruses++; spawnBurst(h.x, h.y, '#c2413b', 14); UI.dirty = true;
    } else if (h.act === 'repair') runRepair();
    else if (h.act === 'respire') runRespire();
    else if (h.act.startsWith('signal:')) runSignal(+h.act.split(':')[1]);
  }
  function onCanvasMove(ev) {
    const h = hitAt(ev);
    UI.hover = h && !h.low ? h : null;
    cv.style.cursor = h && h.act ? 'pointer' : 'default';
    if (h) showTip(h.tip, ev.clientX, ev.clientY); else hideTip();
  }

  /* =====================================================================
     UI
     ===================================================================== */
  const TABS = [['cell', '🧫 Cell'], ['genes', '🧬 Genes'], ['alleles', '🎲 Alleles'], ['school', '🧠 Cell School'], ['learning', '📈 Learning'], ['stats', '📊 Stats'], ['options', '⚙️ Options']];
  function renderTabs() {
    const due = CY.School.dueCount();
    $('#tabs').innerHTML = TABS.map(([id, l]) => {
      let badge = '';
      if (id === 'learning' && due) badge = `<span class="badge">${due}</span>`;
      if (id === 'alleles' && S.meta.mutagen >= rollCost() && lociUnlocked()) badge = '<span class="badge">!</span>';
      if (id === 'genes' && CY.GENES.some((g) => S.meta.genes[g.id] < g.max && S.meta.insight >= geneCost(g))) badge = '<span class="badge">!</span>';
      return `<button class="tab ${UI.tab === id ? 'on' : ''}" data-act="tab" data-t="${id}">${l}${badge}</button>`;
    }).join('');
  }
  function renderObjective() {
    const o = CY.OBJECTIVES[S.meta.objective];
    $('#goal').innerHTML = o ? `🎯 <b>Objective:</b> ${esc(o.text)} <span class="muted">— ${esc(o.hint)}</span>` : '🎯 <b>All objectives done!</b> Keep evolving your lineage.';
  }
  function renderHeader() {
    const r = rates().atp;
    $('#h-atp').textContent = fmt(S.res.atp) + ' ATP';
    $('#h-rate').textContent = `${r >= 0 ? '+' : ''}${r.toFixed(2)} ATP/s${S.resp > 0 ? ` · respiring ${Math.ceil(S.resp)} s` : ''}`;
    $('#h-insight').textContent = fmt(S.meta.insight);
    $('#h-mut').innerHTML = S.meta.reps > 0 || S.meta.mutagen > 0 ? ` · <b class="c-mut">${fmt(S.meta.mutagen)}</b> ☢ Mutagen · lineage ×${lineage().toFixed(2)}` : '';
  }

  function renderCellSide() {
    $('#res-chips').innerHTML = CY.RES.map((r) => {
      const v = S.res[r.id], c = capOf(r.id), rt = UI.rates[r.id] || 0;
      return `<div class="chip" data-tip="${esc(`<b>${r.name}</b><br>${r.tip}`)}"><span class="ci" style="color:${r.color}">${r.icon}</span><span class="cn">${r.name}</span>
        <span class="cv mono">${fmt(v)}<small>/${fmt(c)}</small></span>${Math.abs(rt) > 0.01 ? `<span class="cr mono ${rt > 0 ? 'c-good' : 'c-bad'}">${rt > 0 ? '+' : ''}${rt.toFixed(2)}/s</span>` : ''}
        <div class="cbar"><div style="width:${100 * v / c}%;background:${r.color}"></div></div></div>`;
    }).join('');
    const st = [];
    if (S.resp > 0) st.push(`<span class="tag good">🔋 Respiring ${Math.ceil(S.resp)} s</span>`);
    if (S.buffs.insulin > 0) st.push(`<span class="tag good">Insulin ${Math.ceil(S.buffs.insulin)} s</span>`);
    if (S.buffs.egf > 0) st.push(`<span class="tag good">EGF ${Math.ceil(S.buffs.egf)} s</span>`);
    if (S.buffs.ifn > 0) st.push(`<span class="tag good">Antiviral ${Math.ceil(S.buffs.ifn)} s</span>`);
    if (S.buffs.bloom > 0) st.push(`<span class="tag good">Bloom ${Math.ceil(S.buffs.bloom)} s</span>`);
    if (S.buffs.famine > 0) st.push(`<span class="tag bad">Famine ${Math.ceil(S.buffs.famine)} s</span>`);
    if (S.buffs.hypoxia > 0) st.push(`<span class="tag bad">Hypoxia ${Math.ceil(S.buffs.hypoxia)} s</span>`);
    if (S.lesions.length) st.push(`<span class="tag bad">${S.lesions.length} DNA lesion${S.lesions.length > 1 ? 's' : ''}</span>`);
    if (S.infections.length) st.push(`<span class="tag bad">${S.infections.length} infection${S.infections.length > 1 ? 's' : ''}</span>`);
    if (S.virions.length) st.push(`<span class="tag warn">${S.virions.length} virus${S.virions.length > 1 ? 'es' : ''} nearby</span>`);
    $('#status-tags').innerHTML = st.join('') || '<span class="muted">All quiet. Hover over anything in the cell to learn what it is.</span>';
  }

  function autoBar(kind) {
    const g = CY.GENES.find((x) => x.auto === kind), lv = geneLv(g.id);
    if (!lv) return `<div class="auto off">🔒 Automate with <b>${g.name}</b> (🧬 Genes)</div>`;
    const iv = CY.autoInterval(lv, am('auto'));
    return `<div class="auto"><span>⚙️ ${g.name} Lv ${lv} · every ${Math.round(iv)} s</span><div class="minibar"><div style="width:${100 * clamp(S.auto[kind] / iv, 0, 1)}%"></div></div></div>`;
  }
  function procCard(o) {
    return `<div class="proc ${o.cls || ''}"><div class="row between"><b>${o.icon} ${o.name}</b>${o.btn || ''}</div>
      <div class="note">${o.desc}</div>${o.io ? `<div class="io">${o.io}</div>` : ''}${o.extra || ''}${o.auto ? autoBar(o.auto) : ''}</div>`;
  }
  function renderProcesses() {
    const tc = PROC.transcribe.cost(), lc = PROC.translate.cost();
    const out = [];
    out.push(procCard({ icon: '📜', name: 'Transcription', desc: 'Express a gene: RNA polymerase copies DNA into mRNA in the nucleus.',
      io: `${costHTML(tc)} → <b>${fmt(mrnaYield())} 〰 mRNA</b> <small>(×2 if perfect)</small>`, auto: 'transcribe',
      btn: `<button class="btn primary" data-act="transcribe" ${canAfford(tc) ? '' : 'disabled'}>Transcribe</button>` }));
    out.push(procCard({ icon: '🧶', name: 'Translation', desc: 'Ribosomes read mRNA codons and link amino acids into protein.',
      io: `${costHTML(lc)} → <b>~${fmt(proteinYield())} ✦ protein</b> <small>(×1.5 if perfect)</small>`, auto: 'translate',
      btn: `<button class="btn primary" data-act="translate" ${canAfford(lc) ? '' : 'disabled'}>Translate</button>` }));
    if (S.b.mito || S.flags.translated) out.push(procCard({ icon: '🔋', name: 'Respiration (ETC)', desc: S.b.mito ? `Assemble the electron transport chain. While respiring, each mitochondrion makes +${fmt(2 * atpMult())} ATP/s.` : 'Build a mitochondrion first.',
      io: S.b.mito ? `→ <b>${Math.round(respDur())} s of respiration</b> <small>(×1.5 if perfect)</small>${S.resp > 0 ? ` · <span class="c-good">${Math.ceil(S.resp)} s left</span>` : ''}` : '', auto: 'respire',
      btn: `<button class="btn primary" data-act="respire" ${S.b.mito ? '' : 'disabled'}>Respire</button>` }));
    if (S.stats.signals || S.signals.length || S.time > 30) {
      const sigs = S.signals.map((s, i) => `<div class="row between sigrow"><span><b style="color:${CY.CASCADES[s.type].color}">${CY.CASCADES[s.type].name}</b> <small class="muted">${CY.CASCADES[s.type].effect} · fades in ${Math.ceil(s.t)} s</small></span><button class="btn sm primary" data-act="signal" data-i="${i}">Relay</button></div>`).join('');
      out.push(procCard({ icon: '📡', name: 'Signal transduction', desc: `Ligands bind your ${S.b.receptor} receptor${S.b.receptor > 1 ? 's' : ''}. Put each cascade in order to trigger its effect.`, extra: sigs || '<div class="muted small">Receptors are quiet…</div>', auto: 'signal' }));
    }
    if (S.stats.lesions || S.lesions.length) out.push(procCard({ icon: '🛠', name: 'DNA repair', cls: S.lesions.length ? 'warn' : '', desc: S.lesions.length ? `${S.lesions.length} lesion${S.lesions.length > 1 ? 's' : ''}: production −${Math.round(100 * (1 - Math.max(0.5, 1 - 0.05 * S.lesions.length)))}%. ROS from respiration and UV damage your DNA.` : 'Your genome is intact.',
      btn: `<button class="btn primary" data-act="repair" ${S.lesions.length ? '' : 'disabled'}>Repair</button>`, auto: 'repair' }));
    if (S.flags.seenVirus) out.push(procCard({ icon: '🦠', name: 'Antiviral defence', cls: S.infections.length ? 'warn' : '', desc: 'Click viruses outside the cell (1 ATP) or viral genomes inside (4 ATP). Lysosomes and interferon help.',
      extra: `<div class="small">${S.virions.length} approaching · ${S.infections.length} inside${S.infections.length ? ` (−${S.infections.length * 8}% production, stealing protein)` : ''}</div>`, auto: 'virus' }));
    const q = repReq();
    const req = [[S.b.mito >= q.mito, `${S.b.mito}/${q.mito} mitochondria`], [S.b.ribo >= q.ribo, `${S.b.ribo}/${q.ribo} ribosomes`],
      ...Object.entries(q.cost).map(([k, v]) => [S.res[k] >= v, `${fmt(S.res[k])}/${v} ${CY.RES_BY_ID[k].name}`])];
    out.push(procCard({ icon: '🧬', name: 'Replication & division', cls: 'rep ' + (repReady() ? 'ready' : ''), desc: `Copy your genome and divide. Resets this cell but earns <b class="c-mut">~${mutagenGain()} ☢ Mutagen</b> and a permanent lineage bonus.`,
      extra: `<ul class="reqs">${req.map(([ok, t]) => `<li class="${ok ? 'ok' : 'no'}">${t}</li>`).join('')}</ul>`,
      btn: `<button class="btn ${repReady() ? 'primary glow' : ''}" data-act="replicate" ${repReady() ? '' : 'disabled'}>Replicate</button>` }));
    $('#p-proc').innerHTML = `<h3>⚗️ Processes</h3>` + out.join('');
  }
  function renderBuild() {
    const quick = geneLv('srp') > 0;
    const vis = CY.STRUCTS.filter((d) => !d.unlock || d.unlock(S) || S.b[d.id] > 0);
    const list = vis.map((d) => {
      const c = structCost(d), ok = canAfford(c);
      return `<div class="bcard ${ok ? '' : 'cant'}" data-tip="${esc(`<b>${d.name}</b><br>${d.bio}`)}"><div class="row between"><b>${d.icon} ${d.name}</b><span class="tag">${S.b[d.id]}</span></div>
        <div class="note">${d.eff}</div><div class="row between"><span>${costHTML(c)}</span><span class="row">${quick ? `<button class="btn sm" data-act="quick" data-id="${d.id}" ${ok ? '' : 'disabled'}>⚡ Quick</button>` : ''}<button class="btn sm primary" data-act="build" data-id="${d.id}" ${ok ? '' : 'disabled'}>Build</button></span></div></div>`;
    }).join('');
    const hidden = CY.STRUCTS.length - vis.length;
    $('#p-build').innerHTML = `<h3>🏗 Build</h3><p class="note">Every new structure's protein must be sent to the right compartment.</p>${list}${hidden ? `<div class="muted small center">${hidden} more structure${hidden > 1 ? 's' : ''} unlock as your cell develops…</div>` : ''}${quick ? autoBar('build') : ''}`;
  }

  function renderGenes() {
    const cards = CY.GENES.map((g) => {
      const lv = S.meta.genes[g.id], max = lv >= g.max, c = geneCost(g), ok = S.meta.insight >= c;
      let eff;
      if (g.auto) eff = `${CY.AUTO_TEXT[g.auto]}${lv ? ` every <b>${Math.round(CY.autoInterval(lv, am('auto')))} s</b>` : ''}${!max ? ` → next level: every ${Math.round(CY.autoInterval(lv + 1, am('auto')))} s` : ''}`;
      else eff = `+${g.per}% ${{ atp: 'ATP production', protein: 'protein yield', mrna: 'mRNA yield' }[g.boost]} per level · now <b>+${g.per * lv}%</b>`;
      return `<div class="gcard ${max ? 'max' : ok ? '' : 'cant'}"><div class="row between"><b>${g.icon} ${g.name}</b><span class="tag">Lv ${lv}/${g.max}</span></div>
        <div class="note">${eff}</div><div class="note muted">${g.bio}</div>
        <button class="btn ${ok && !max ? 'primary' : ''}" data-act="gene" data-id="${g.id}" ${ok && !max ? '' : 'disabled'}>${max ? 'Maxed' : `Buy · ${c} 🧠`}</button></div>`;
    }).join('');
    return `<section class="panel"><h3>🧬 Genes <span class="spacer"></span><small>You have <b class="c-insight">${fmt(S.meta.insight)} 🧠 Insight</b></small></h3>
      <p class="note">Genes are permanent and survive replication. Regulatory genes <b>automate</b> processes — slowly at first, faster with every level. Insight comes only from 🧠 Cell School.</p>
      <div class="upggrid">${cards}</div></section>`;
  }

  function renderAlleles() {
    const nl = lociUnlocked();
    if (!nl) return `<section class="panel"><h3>🎲 Alleles</h3><p class="note">Locked. <b>Replicate</b> your cell once to earn Mutagen ☢ and unlock your first gene locus.</p>
      <p class="note">Each roll gives a random allele, from <b style="color:${CY.RARITY[0].c}">Common</b> to <b style="color:${CY.RARITY[4].c}">Legendary</b>. Alleles carry strong boosts — and sometimes harmful side-effects. You can always keep your old one.</p></section>`;
    const loci = CY.LOCI.map((L, i) => {
      if (i >= nl) return `<div class="locus locked"><h4>${L.name}</h4><p class="muted">Unlocks at ${L.unlock} replications</p></div>`;
      return `<div class="locus"><h4>${L.name}</h4>${alleleCard(S.meta.alleles[i], 'Equipped')}
        <button class="btn primary" data-act="roll" data-i="${i}" ${S.meta.mutagen >= rollCost() ? '' : 'disabled'}>🎲 Roll · ${rollCost()} ☢</button></div>`;
    }).join('');
    const tot = {};
    S.meta.alleles.forEach((a, i) => { if (a && i < nl) a.traits.forEach((t) => { tot[t.id] = (tot[t.id] || 0) + t.v; }); });
    const sum = Object.entries(tot).map(([k, v]) => `<span class="tag ${v >= 0 ? 'good' : 'bad'}">${v >= 0 ? '+' : '−'}${Math.abs(v)}% ${CY.TRAIT_BY_ID[k].name}</span>`).join(' ') || '<span class="muted">No alleles equipped yet.</span>';
    const odds = CY.RARITY.map((r) => `<span class="tag" style="color:${r.c};border-color:${r.c}">${r.n} ${r.w}% · ${r.traits} traits</span>`).join(' ');
    return `<section class="panel"><h3>🎲 Alleles <span class="spacer"></span><small>You have <b class="c-mut">${fmt(S.meta.mutagen)} ☢ Mutagen</b></small></h3>
      <p class="note">Each roll mutates a locus into a new random allele. Compare it with your current one, then keep the old or equip the new.</p>
      <div class="loci">${loci}</div><h4 style="margin-top:14px">Total allele effects</h4><div class="row wrap">${sum}</div>
      <h4 style="margin-top:14px">Rarity odds</h4><div class="row wrap">${odds}</div></section>`;
  }

  function renderStats() {
    const T = S.meta.totals, q = S.meta.quiz.stats;
    const row = (a, b) => `<tr><td>${a}</td><td class="mono">${b}</td></tr>`;
    return `<section class="panel"><h3>📊 Statistics</h3><table class="stats">
      ${row('This cell alive', fmtTime(S.time))}${row('Total play time', fmtTime(T.time))}${row('Replications', S.meta.reps)}${row('Lineage bonus', '×' + lineage().toFixed(2))}
      ${row('ATP made (this cell / all time)', fmt(S.stats.atp) + ' / ' + fmt(T.atp))}${row('Protein made (all time)', fmt(T.protein))}
      ${row('Structures built (this cell)', S.stats.built)}${row('Puzzles solved / perfect (all time)', T.puzzles + ' / ' + T.perfect)}
      ${row('Signals relayed / lesions repaired / viruses destroyed', `${S.stats.signals} / ${S.stats.repairs} / ${S.stats.viruses}`)}
      ${row('Cell School answers', `${q.correct}/${q.answered} correct · ${q.rounds} rounds · ${q.perfect} perfect`)}${row('Insight earned (all time)', fmt(T.insight))}
      ${row('Mutagen earned / alleles rolled', fmt(T.mutagen) + ' / ' + S.meta.rolls)}</table></section>`;
  }
  function renderOptions() {
    return `<section class="panel"><h3>⚙️ Options</h3><div class="row wrap">
      <button class="btn" data-act="save">💾 Save now</button><button class="btn" data-act="export">📤 Export save</button><button class="btn" data-act="import">📥 Import save</button>
      <button class="btn" data-act="toggleNews">${S.meta.opts.news ? '🗞 Hide' : '🗞 Show'} news ticker</button><button class="btn" data-act="help">❓ How to play</button>
      <button class="btn danger" data-act="wipe">🗑 Hard reset</button></div>
      <textarea id="savebox" class="savebox" placeholder="Exported save appears here — paste a save here and press Import."></textarea>
      <p class="note">The game auto-saves every 15 s. While you are away, your automation genes keep working for up to 8 hours.</p></section>`;
  }

  function renderView() {
    UI.dirty = false;
    renderTabs(); renderObjective();
    $('#view-cell').hidden = UI.tab !== 'cell';
    $('#view-other').hidden = UI.tab === 'cell';
    if (UI.tab === 'cell') { renderProcesses(); renderBuild(); renderCellSide(); return; }
    let html = '';
    if (UI.tab === 'genes') html = renderGenes();
    else if (UI.tab === 'alleles') html = renderAlleles();
    else if (UI.tab === 'school') html = UI.round ? CY.School.renderRound(UI.round) : CY.School.renderHome();
    else if (UI.tab === 'learning') html = CY.School.renderLearning(UI.learnFilter);
    else if (UI.tab === 'stats') html = renderStats();
    else if (UI.tab === 'options') html = renderOptions();
    const keep = UI.tab === 'options' ? $('#savebox')?.value : null;
    $('#view-other').innerHTML = html;
    if (keep) $('#savebox').value = keep;
  }

  /* ---------- toasts, tooltips, modal ---------- */
  function toast(msg, cls = '') {
    const box = $('#toasts'); if (!box) return;
    const el = document.createElement('div');
    el.className = 'toast ' + cls; el.innerHTML = msg;
    box.appendChild(el);
    setTimeout(() => el.classList.add('out'), 4200);
    setTimeout(() => el.remove(), 4700);
    while (box.children.length > 5) box.firstChild.remove();
  }
  CY.toast = toast;
  function showTip(html, x, y) {
    const t = $('#tooltip'); t.innerHTML = html; t.hidden = false;
    let tx = x + 14, ty = y + 14;
    if (tx + t.offsetWidth > innerWidth - 8) tx = x - t.offsetWidth - 14;
    if (ty + t.offsetHeight > innerHeight - 8) ty = y - t.offsetHeight - 14;
    t.style.left = Math.max(4, tx) + 'px'; t.style.top = Math.max(4, ty) + 'px';
  }
  function hideTip() { $('#tooltip').hidden = true; }
  function showModal(html, sticky) { $('#modal').innerHTML = `<div class="modal-card">${html}</div>`; $('#modal').hidden = false; UI.modalSticky = !!sticky; }
  function closeModal() { $('#modal').hidden = true; $('#modal').innerHTML = ''; }
  function showHelp() {
    showModal(`<h2>🧫 How to be a cell</h2><ul class="help">
      <li><b>Express your DNA.</b> <i>Transcribe</i> a gene into mRNA, then <i>translate</i> it into protein. Each one is a puzzle: drag the right molecules into place. Perfect answers give bonus yield.</li>
      <li><b>Build organelles.</b> Each new protein must be sent to the right compartment by its signal sequence. Transporters bring in nutrients, ribosomes make more protein, and mitochondria make ATP.</li>
      <li><b>Respire.</b> Assemble the electron transport chain to run your mitochondria for a while.</li>
      <li><b>Survive.</b> Relay signals from receptors, repair DNA lesions, and destroy viruses (click them in the cell).</li>
      <li><b>Learn.</b> 🧠 Cell School pays <b>Insight</b>, the only currency for 🧬 Genes. Genes automate processes, slowly at first.</li>
      <li><b>Replicate.</b> Copy your DNA and divide (~20 min the first time). You earn ☢ Mutagen to roll 🎲 Alleles: random gene variants with big boosts — and sometimes drawbacks. Keep the old one or equip the new.</li></ul>
      <p class="muted">Hover over anything for biology notes. Drag pieces with the mouse or a finger — or tap a piece, then tap a spot.</p>
      <div class="row center-row"><button class="btn primary" data-act="closeModal">Let’s go</button></div>`);
  }

  /* ---------- input ---------- */
  document.addEventListener('pointerdown', () => { UI.pointerDown = true; }, true);
  document.addEventListener('pointerup', () => { UI.pointerDown = false; }, true);
  document.addEventListener('mousemove', (ev) => {
    if (ev.target === cv) return;
    const t = ev.target.closest && ev.target.closest('[data-tip]');
    if (t) showTip(t.dataset.tip, ev.clientX, ev.clientY); else hideTip();
  });
  document.addEventListener('click', (ev) => {
    if (CY.puzzleOpen()) return;
    const b = ev.target.closest('[data-act]'); if (!b || b.disabled) return;
    const a = b.dataset.act, d = b.dataset;
    const A = {
      tab: () => { UI.tab = d.t; },
      transcribe: runTranscribe, translate: runTranslate, respire: runRespire, repair: runRepair, replicate: runReplicate,
      signal: () => runSignal(+d.i),
      build: () => runBuild(d.id, false), quick: () => runBuild(d.id, true),
      gene: () => { const g = CY.GENE_BY_ID[d.id], c = geneCost(g); if (S.meta.insight >= c && S.meta.genes[g.id] < g.max) { S.meta.insight -= c; S.meta.genes[g.id]++; toast(`🧬 ${g.name} → Lv ${S.meta.genes[g.id]}`, 'good'); } },
      roll: () => rollLocus(+d.i),
      keepOld: () => { S.meta.pending = null; closeModal(); toast('Kept your current allele.'); save(); },
      useNew: () => { const p = S.meta.pending; S.meta.alleles[p.locus] = p.allele; S.meta.pending = null; closeModal(); toast(`🧬 Equipped ${esc(p.allele.name)}!`, 'good'); save(); },
      gotoAlleles: () => { closeModal(); UI.tab = 'alleles'; },
      closeModal,
      school: () => { UI.round = CY.School.start(d.cat, d.due === '1'); if (!UI.round) toast('Nothing to review right now.', 'bad'); },
      schoolAns: () => { if (UI.round && !UI.round.last) CY.School.answer(UI.round, +d.o); },
      schoolNext: () => { CY.School.next(UI.round); },
      schoolQuit: () => { UI.round = null; },
      learnFilter: () => { UI.learnFilter = d.f; },
      save: () => { save(); toast('💾 Saved.', 'good'); },
      export: () => { save(); const s = btoa(unescape(encodeURIComponent(localStorage.getItem(SAVE_KEY)))); $('#savebox').value = s; navigator.clipboard?.writeText(s).then(() => toast('📋 Save copied to clipboard.', 'good')).catch(() => {}); },
      import: () => { try { const raw = decodeURIComponent(escape(atob($('#savebox').value.trim()))); JSON.parse(raw); localStorage.setItem(SAVE_KEY, raw); S = load(); toast('📥 Save imported.', 'good'); } catch (e) { toast('That does not look like a valid save.', 'bad'); } },
      toggleNews: () => { S.meta.opts.news = !S.meta.opts.news; $('#news').hidden = !S.meta.opts.news; },
      help: showHelp,
      wipe: () => showModal(`<h2>Hard reset?</h2><p>This deletes everything: your cell, genes, alleles and Cell School progress.</p><div class="row center-row"><button class="btn" data-act="closeModal">Cancel</button><button class="btn danger" data-act="wipeYes">Delete everything</button></div>`),
      wipeYes: () => { localStorage.removeItem(SAVE_KEY); S = newRun(newMeta()); closeModal(); UI.tab = 'cell'; UI.round = null; showHelp(); },
    };
    if (A[a]) { A[a](); UI.dirty = true; renderView(); renderHeader(); }
  });
  $('#modal').addEventListener('click', (ev) => { if (ev.target.id === 'modal' && !UI.modalSticky) closeModal(); });

  /* ---------- news ticker ---------- */
  function nextNews() {
    const el = $('#news-text'); if (!el) return;
    el.style.animation = 'none'; el.textContent = pick(CY.NEWS);
    void el.offsetWidth;
    el.style.animation = `ticker ${Math.max(18, el.textContent.length * 0.22)}s linear 1`;
  }

  /* ---------- save / load ---------- */
  function save() {
    try { S.meta.savedAt = Date.now(); localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) { /* storage unavailable */ }
  }
  function load() {
    try {
      const raw = localStorage.getItem(SAVE_KEY); if (!raw) return null;
      const d = JSON.parse(raw);
      const fresh = newMeta();
      const m = Object.assign(fresh, d.meta);
      m.genes = Object.assign(newMeta().genes, d.meta.genes);
      m.totals = Object.assign(newMeta().totals, d.meta.totals);
      m.quiz = Object.assign(newMeta().quiz, d.meta.quiz);
      m.opts = Object.assign(newMeta().opts, d.meta.opts);
      const base = newRun(m);
      for (const k of Object.keys(base)) {
        if (k === 'meta' || d[k] === undefined) continue;
        if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) Object.assign(base[k], d[k]); else base[k] = d[k];
      }
      return base;
    } catch (e) { return null; }
  }
  function offline() {
    const away = Math.min(8 * 3600, (Date.now() - (S.meta.savedAt || Date.now())) / 1000);
    if (away < 60) return;
    const before = { ...S.res };
    for (let t = 0; t < away; t += 1) step(1, true);
    const gained = CY.RES.map((r) => [r, S.res[r.id] - before[r.id]]).filter(([, v]) => v > 0.5);
    toast(`⏰ Welcome back! You were away ${fmtTime(away)}.${gained.length ? ' ' + gained.map(([r, v]) => `+${fmt(v)} ${r.name}`).join(', ') : ''}`, 'good');
  }

  /* =====================================================================
     MAIN LOOP
     ===================================================================== */
  const TICK = 0.1;
  let acc = 0, uiAcc = 0, rateAcc = 0, saveAcc = 0, lastT = performance.now();
  function frame(now) {
    const dt = Math.min(0.5, (now - lastT) / 1000); lastT = now;
    acc += dt;
    while (acc >= TICK) { step(TICK); acc -= TICK; }
    rateAcc += dt;
    if (rateAcc >= 1) {
      for (const r of CY.RES) { const d = (S.res[r.id] - (UI.last[r.id] ?? S.res[r.id])) / rateAcc; UI.rates[r.id] = UI.rates[r.id] == null ? d : UI.rates[r.id] * 0.6 + d * 0.4; UI.last[r.id] = S.res[r.id]; }
      rateAcc = 0;
    }
    saveAcc += dt; if (saveAcc > 15) { save(); saveAcc = 0; }
    uiAcc += dt;
    if (uiAcc > 0.5 && !UI.pointerDown) {
      uiAcc = 0; renderHeader();
      if (UI.tab === 'cell' || UI.dirty) renderView();
    }
    render();
    requestAnimationFrame(frame);
  }

  function boot() {
    setupCanvas();
    S = load();
    const fresh = !S;
    if (fresh) S = newRun(newMeta()); else offline();
    $('#news').hidden = !S.meta.opts.news;
    $('#news-text').addEventListener('animationend', nextNews);
    nextNews();
    renderView(); renderHeader();
    if (fresh) showHelp();
    if (S.meta.pending) showRollModal();
    window.addEventListener('beforeunload', save);
    requestAnimationFrame(frame);
  }
  // debug/test hooks
  CY.debug = { get S() { return S; }, step, rates, repReq, repReady, structCost, makeAllele, replicate, runTranscribe, runTranslate, runRespire, runBuild, runReplicate, runRepair, runSignal, rollLocus, mutagenGain, UI };
  boot();
})();
