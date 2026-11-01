/* =====================================================================
   CYTOS — an incremental game about running a living cell.
   You are the cell: import nutrients, burn them for ATP, translate
   proteins, relay signals, repair DNA, fight viruses and divide.
   ===================================================================== */
'use strict';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const TAU = Math.PI * 2;
const SAVE_KEY = 'cytos-save-v1';

function fmt(n) {
  if (!isFinite(n)) return '∞';
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return (n / 1e3).toFixed(1) + 'k';
  if (a >= 100) return Math.floor(n).toString();
  if (Number.isInteger(n)) return n.toString();
  if (a >= 10) return n.toFixed(1);
  return n.toFixed(a < 1 && a > 0 ? 2 : 1);
}
function fmtTime(s) {
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0');
}
// deterministic pseudo-random for stable organelle placement
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
function hash(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

/* =====================================================================
   DATA
   ===================================================================== */
const RES = [
  { id: 'glucose', name: 'Glucose', icon: '⬡', color: '#f5d76e', cap: 120,
    tip: 'Imported through GLUT transporters. Split by glycolysis into pyruvate.' },
  { id: 'o2', name: 'Oxygen', icon: '○', color: '#8fd3ff', cap: 80,
    tip: 'Diffuses freely across the membrane. The final electron acceptor of the electron transport chain.' },
  { id: 'pyruvate', name: 'Pyruvate', icon: '◆', color: '#ffa94d', cap: 80,
    tip: 'End product of glycolysis. Burned in mitochondria — or fermented to lactate when O₂ runs short.' },
  { id: 'atp', name: 'ATP', icon: '⚡', color: '#5fe0c4', cap: 500,
    tip: 'The energy currency of the cell. Almost everything costs ATP. If it hits zero for long, the cell dies.' },
  { id: 'aa', name: 'Amino acids', icon: '▲', color: '#c792ea', cap: 120,
    tip: 'Imported by active transport. Ribosomes string them into protein.' },
  { id: 'nuc', name: 'Nucleotides', icon: '≋', color: '#f78fb3', cap: 120,
    tip: 'Made via the pentose phosphate pathway. Needed to replicate DNA and build ribosomes (rRNA).' },
  { id: 'lipid', name: 'Lipids', icon: '◎', color: '#ffe08a', cap: 120,
    tip: 'Fatty acids & phospholipids, built from pyruvate (via acetyl-CoA). Used to repair and grow membranes.' },
  { id: 'protein', name: 'Protein', icon: '✦', color: '#7be07b', cap: 250,
    tip: 'Folded polypeptides. The building material for transporters, enzymes and organelles.' },
];
const RES_BY_ID = Object.fromEntries(RES.map((r) => [r.id, r]));

// Structures: built on the membrane or in the cytoplasm
const STRUCTS = [
  { id: 'glut', name: 'GLUT transporter', cost: { protein: 8, atp: 20 }, g: 1.32,
    eff: '+0.6 glucose/s (scaled by outside glucose)',
    bio: 'Facilitated diffusion: glucose flows down its concentration gradient through GLUT proteins — no ATP needed.' },
  { id: 'aat', name: 'Amino-acid symporter', cost: { protein: 10, atp: 25 }, g: 1.34,
    eff: '+0.5 amino acids/s (costs 0.5 ATP each)',
    bio: 'Secondary active transport: uses the Na⁺ gradient (maintained by the ATP-hungry Na⁺/K⁺ pump) to drag amino acids inward.' },
  { id: 'ribo', name: 'Ribosome', cost: { protein: 6, nuc: 8, atp: 15 }, g: 1.3,
    eff: '+0.25 protein/s (2 ATP per amino acid)',
    bio: 'Ribozymes made of rRNA + protein. They read mRNA codons and link amino acids — fuelled by GTP/ATP.' },
  { id: 'mito', name: 'Mitochondrion', cost: { protein: 25, lipid: 12, atp: 60 }, g: 1.38,
    eff: 'Burns 0.8 pyruvate/s with O₂ → ~14 ATP each. Leaks ROS.',
    bio: 'Former bacteria (endosymbiosis!). Mitochondria multiply by fission. The electron transport chain makes most of your ATP — and leaks reactive oxygen species.' },
  { id: 'receptor', name: 'Surface receptor', cost: { protein: 12, atp: 20 }, g: 1.45,
    eff: '+1 signal slot (bind another ligand at once)',
    bio: 'Transmembrane proteins that bind ligands outside and change shape inside, starting a signalling cascade.' },
  { id: 'lyso', name: 'Lysosome', cost: { protein: 20, lipid: 8, atp: 40 }, g: 1.36,
    eff: 'Degrades entering virions & intracellular viral genomes (xenophagy)',
    bio: 'Acidic (pH ~4.5) bags of hydrolases. They digest worn-out parts and engulfed pathogens.', unlock: (S) => S.flags.seenVirus || S.gen > 0 },
  { id: 'perox', name: 'Peroxisome', cost: { protein: 18, lipid: 6, atp: 35 }, g: 1.36,
    eff: '−15% ROS (multiplicative)',
    bio: 'Packed with catalase, which splits H₂O₂ into water and oxygen before it can oxidise your DNA.', unlock: (S) => S.b.mito >= 2 || S.stats.lesions > 0 },
  { id: 'rer', name: 'Rough ER sheet', cost: { protein: 40, lipid: 20, atp: 80 }, g: 1.45,
    eff: '+25% ribosome output',
    bio: 'Ribosome-studded membranes where secreted and membrane proteins are made and folded.', unlock: (S) => S.b.ribo >= 3 },
  { id: 'ser', name: 'Smooth ER', cost: { protein: 30, lipid: 10, atp: 60 }, g: 1.45,
    eff: '+60% lipid synthesis',
    bio: 'The lipid factory: synthesises phospholipids and steroids, and stores Ca²⁺.', unlock: (S) => S.stats.built >= 4 },
  { id: 'golgi', name: 'Golgi stack', cost: { protein: 50, lipid: 25, atp: 100 }, g: 1.5,
    eff: '+50% membrane repair speed, −8% build cost',
    bio: 'Sorts, tags (glycosylates) and ships proteins & lipids to the membrane in vesicles.', unlock: (S) => S.b.rer >= 1 },
  { id: 'proteasome', name: 'Proteasome', cost: { protein: 30, atp: 50 }, g: 1.4,
    eff: 'Clears misfolded proteins; slows viral assembly 10%',
    bio: 'A barrel-shaped protease that shreds ubiquitin-tagged proteins — including misfolded and viral ones.', unlock: (S) => S.flags.seenHeat || S.flags.seenVirus || S.gen > 0 },
];
const STRUCT_BY_ID = Object.fromEntries(STRUCTS.map((s) => [s.id, s]));

// Enzymes: levelled upgrades
const ENZ = [
  { id: 'hexokinase', name: 'Hexokinase', cat: 'Metabolism', cost: { protein: 15, atp: 40 }, g: 1.6, max: 10,
    eff: '+50% glycolysis capacity / level',
    bio: 'Phosphorylates glucose — trapping it in the cell and committing it to glycolysis.' },
  { id: 'g6pd', name: 'G6PD (pentose phosphate)', cat: 'Metabolism', cost: { protein: 20, atp: 50 }, g: 1.6, max: 10,
    eff: '+0.25 nucleotides/s capacity / level',
    bio: 'Gatekeeper of the pentose phosphate pathway: makes ribose-5-phosphate for nucleotides and NADPH.' },
  { id: 'fas', name: 'Fatty acid synthase', cat: 'Metabolism', cost: { protein: 25, atp: 50 }, g: 1.6, max: 10,
    eff: '+30% lipid synthesis / level',
    bio: 'A huge multi-enzyme that builds palmitate two carbons at a time from acetyl-CoA.' },
  { id: 'sod', name: 'Superoxide dismutase', cat: 'Metabolism', cost: { protein: 25, atp: 60 }, g: 1.7, max: 8,
    eff: '−20% ROS / level (multiplicative)', unlock: (S) => S.stats.lesions > 0,
    bio: 'Converts superoxide radicals (O₂•⁻) into H₂O₂, which catalase then removes.' },
  { id: 'glycogen', name: 'Glycogen synthase', cat: 'Metabolism', cost: { protein: 20, atp: 40 }, g: 1.5, max: 10,
    eff: '+40 glucose storage / level',
    bio: 'Stores glucose as branched glycogen granules — a buffer against famine.' },

  { id: 'ber', name: 'Base excision repair', cat: 'DNA repair', cost: { protein: 20, atp: 50 }, g: 1.7, max: 8,
    eff: 'Auto-repairs oxidised bases (8-oxoG)', unlock: (S) => S.stats.lesions > 0,
    bio: 'DNA glycosylases snip out damaged bases; polymerase β fills the gap.' },
  { id: 'ner', name: 'Nucleotide excision repair', cat: 'DNA repair', cost: { protein: 30, atp: 70 }, g: 1.7, max: 8,
    eff: 'Auto-repairs UV thymine dimers', unlock: (S) => S.flags.seenUV,
    bio: 'XP proteins detect helix distortions, cut out a ~30-nt patch and resynthesise it.' },
  { id: 'mmr', name: 'Mismatch repair', cat: 'DNA repair', cost: { protein: 25, atp: 60 }, g: 1.7, max: 8,
    eff: 'Auto-repairs replication mismatches', unlock: (S) => S.stats.divs > 0 || S.cycle.phase !== 'G1',
    bio: 'MutS/MutL homologues proof-read freshly copied DNA right behind the replication fork.' },
  { id: 'hr', name: 'Homologous recombination', cat: 'DNA repair', cost: { protein: 40, atp: 90 }, g: 1.8, max: 8,
    eff: 'Auto-repairs double-strand breaks', unlock: (S) => S.flags.seenDSB,
    bio: 'BRCA1/2 and RAD51 use the sister chromatid as a template to perfectly mend broken DNA.' },
  { id: 'polymerase', name: 'DNA polymerase δ/ε', cat: 'DNA repair', cost: { protein: 30, atp: 60 }, g: 1.6, max: 10,
    eff: '+50% replication speed, −15% copy errors', unlock: (S) => S.stats.divs > 0 || S.cycle.phase !== 'G1',
    bio: 'High-fidelity replicative polymerases with 3′→5′ proof-reading exonuclease activity.' },

  { id: 'rigi', name: 'RIG-I sensor', cat: 'Immunity', cost: { protein: 30, atp: 60 }, g: 1.7, max: 8,
    eff: 'Detects & destroys viral RNA inside the cell', unlock: (S) => S.flags.seenVirus,
    bio: 'A cytosolic pattern-recognition receptor that recognises 5′-triphosphate viral RNA.' },
  { id: 'ifitm', name: 'IFITM restriction', cat: 'Immunity', cost: { protein: 25, atp: 50 }, g: 1.7, max: 6,
    eff: '−12% chance a bound virion fuses / level', unlock: (S) => S.flags.seenVirus,
    bio: 'Interferon-induced transmembrane proteins stiffen membranes to block viral fusion.' },
  { id: 'ifn', name: 'Interferon secretion', cat: 'Immunity', cost: { protein: 40, atp: 80 }, g: 1.9, max: 5,
    eff: 'Infection triggers paracrine IFN-β: neighbours warn you more often', unlock: (S) => S.b.receptor >= 2 && S.flags.seenVirus,
    bio: 'Infected cells shout "virus!" by secreting interferon; neighbouring cells enter an antiviral state.' },
  { id: 'hsp', name: 'Chaperones (HSP70)', cat: 'Immunity', cost: { protein: 25, atp: 50 }, g: 1.6, max: 8,
    eff: 'Refolds misfolded protein after heat shock', unlock: (S) => S.flags.seenHeat,
    bio: 'Heat-shock proteins grab exposed hydrophobic patches and give proteins another chance to fold.' },

  { id: 'kinase', name: 'Kinase amplification', cat: 'Signalling', cost: { protein: 20, atp: 50 }, g: 1.7, max: 8,
    eff: 'Signal cascades advance automatically (faster per level)', unlock: (S) => S.stats.cascades >= 1,
    bio: 'Each kinase phosphorylates many copies of the next — cascades amplify a few ligands into a flood of response.' },
];
const ENZ_BY_ID = Object.fromEntries(ENZ.map((e) => [e.id, e]));

// Evolution: permanent upgrades bought with Gene Points
const EVO = [
  { id: 'etc', name: 'Efficient electron transport', cost: 2, g: 1.6, max: 10, eff: '+15% ATP per pyruvate' },
  { id: 'endo', name: 'Endosymbiont legacy', cost: 3, g: 2, max: 4, eff: 'Start each lineage with +1 mitochondrion' },
  { id: 'uptake', name: 'Metabolic flexibility', cost: 2, g: 1.6, max: 10, eff: '+20% nutrient import' },
  { id: 'membrane', name: 'Cholesterol-rich membrane', cost: 2, g: 1.6, max: 8, eff: '−12% membrane damage' },
  { id: 'guardian', name: 'Guardian of the genome', cost: 3, g: 1.7, max: 6, eff: '−15% manual repair cost, +1 mutation tolerance' },
  { id: 'innate', name: 'Innate memory', cost: 3, g: 1.7, max: 6, eff: '−10% virion entry, viral genomes replicate 10% slower' },
  { id: 'fastcycle', name: 'Streamlined cell cycle', cost: 2, g: 1.6, max: 10, eff: '+15% cell-cycle speed' },
  { id: 'large', name: 'Larger cell volume', cost: 2, g: 1.6, max: 10, eff: '+25% storage caps' },
  { id: 'ribofast', name: 'Codon optimisation', cost: 2, g: 1.6, max: 10, eff: '+15% translation speed' },
  { id: 'headstart', name: 'Maternal provisioning', cost: 1, g: 1.8, max: 6, eff: 'New lineages start with more resources & structures' },
];
const EVO_BY_ID = Object.fromEntries(EVO.map((e) => [e.id, e]));

const LESION_TYPES = {
  ox:  { name: '8-oxoguanine', color: '#ffb454', repair: 'ber', cost: 8,  fix: 'Base excision repair' },
  uv:  { name: 'Thymine dimer', color: '#c792ea', repair: 'ner', cost: 14, fix: 'Nucleotide excision repair' },
  mm:  { name: 'Mismatch', color: '#8fd3ff', repair: 'mmr', cost: 10, fix: 'Mismatch repair' },
  dsb: { name: 'Double-strand break', color: '#ff5d73', repair: 'hr', cost: 30, fix: 'Homologous recombination' },
};

const SIGNALS = {
  egf: { name: 'EGF (growth factor)', color: '#7be07b',
    steps: ['EGFR dimer', 'Grb2/SOS', 'Ras-GTP', 'Raf', 'MEK', 'ERK → Cyclin D'],
    effect: 'Mitogen received: passes the G1 restriction point.',
    bio: 'The MAPK cascade. Mutations that lock Ras "on" are found in ~30% of human cancers.' },
  insulin: { name: 'Insulin', color: '#f5d76e',
    steps: ['Insulin receptor', 'IRS-1', 'PI3K', 'PIP₃', 'Akt', 'GLUT4 → membrane'],
    effect: 'Glucose import ×2.5 for 45 s.',
    bio: 'Akt signalling sends vesicles of GLUT4 to the membrane, boosting glucose uptake.' },
  adrenaline: { name: 'Adrenaline', color: '#ffa94d',
    steps: ['β₂-adrenergic GPCR', 'Gαs-GTP', 'Adenylyl cyclase', 'cAMP', 'PKA'],
    effect: 'Glycogen breakdown: +glucose now, glycolysis ×1.6 for 30 s.',
    bio: 'A G-protein-coupled receptor cascade. cAMP is a classic "second messenger".' },
  ifn: { name: 'Interferon-β', color: '#ff7aa2',
    steps: ['IFNAR', 'JAK1/TYK2', 'STAT1/2', 'ISGF3', 'ISGs transcribed'],
    effect: 'Antiviral state 60 s: viral replication ×0.35, entry ×0.5.',
    bio: 'Neighbouring cells warn you of infection; hundreds of interferon-stimulated genes switch on.' },
};

const OBJECTIVES = [
  { text: 'Build another GLUT transporter', hint: 'Open the Build tab. More glucose in = more ATP out.',
    done: (S) => S.b.glut >= 3, reward: { atp: 40 } },
  { text: 'Build another ribosome', hint: 'Ribosomes turn amino acids into protein — the material for everything else.',
    done: (S) => S.b.ribo >= 3, reward: { aa: 30 } },
  { text: 'Relay a signal cascade', hint: 'When a ligand binds a receptor, click "Phosphorylate" in the Signal panel before it fades.',
    done: (S) => S.stats.cascades >= 1, reward: { atp: 50 } },
  { text: 'Grow a second mitochondrion', hint: 'Mitochondria burn pyruvate with O₂ for ~7× more ATP than glycolysis alone.',
    done: (S) => S.b.mito >= 2, reward: { lipid: 20 } },
  { text: 'Repair a DNA lesion', hint: 'Click glowing marks on the DNA in the nucleus. Reactive oxygen from mitochondria causes them.',
    done: (S) => S.stats.repairs >= 1, reward: { protein: 25 } },
  { text: 'Pass the G1 restriction point', hint: 'Receive an EGF growth-factor signal and grow enough protein.',
    done: (S) => S.cycle.phase !== 'G1' || S.stats.divs > 0, reward: { nuc: 30 } },
  { text: 'Repel or destroy a virus', hint: 'Click virions outside the membrane, or viral genomes inside the cell.',
    done: (S) => S.stats.virusKills >= 1, reward: { atp: 80 } },
  { text: 'Complete mitosis', hint: 'Replicate your DNA (S), pass the G2 checkpoint, then divide (M).',
    done: (S) => S.stats.divs >= 1, reward: { protein: 50 } },
  { text: 'Spend Gene Points in Evolution', hint: 'Evolution upgrades are permanent — they survive even if this cell dies.',
    done: (S) => Object.values(S.meta.evo).some((v) => v > 0), reward: { atp: 100 } },
  { text: 'Reach generation 5', hint: 'Each generation the world gets harsher. Adapt.',
    done: (S) => S.gen >= 5, reward: { protein: 100 } },
  { text: 'Reach generation 10', hint: 'A thriving lineage. Keep going — how big can your colony get?',
    done: (S) => S.gen >= 10, reward: { protein: 200 } },
];

/* =====================================================================
   STATE
   ===================================================================== */
let S; // game state
const UI = { tab: 'build', paused: false, speed: 1, rates: {}, lastRes: {}, dirtyBuild: true };

function freshMeta() {
  return { gp: 0, evo: Object.fromEntries(EVO.map((e) => [e.id, 0])), lineages: 1, bestGen: 0, totalDivs: 0 };
}

function newRun(meta) {
  const evo = meta.evo;
  const hs = evo.headstart || 0;
  const st = {
    v: 1, meta,
    time: 0, gen: 0, colony: 1,
    res: { glucose: 30 + hs * 15, o2: 40, pyruvate: 10, atp: 120 + hs * 60, aa: 25 + hs * 15, nuc: 20 + hs * 15, lipid: 20 + hs * 15, protein: 20 + hs * 20 },
    b: { glut: 2 + Math.floor(hs / 2), aat: 1, ribo: 2 + Math.floor(hs / 3), mito: 1 + (evo.endo || 0), receptor: 1, lyso: 0, perox: 0, rer: 0, ser: 0, golgi: 0, proteasome: 0 },
    e: Object.fromEntries(ENZ.map((e) => [e.id, 0])),
    tog: { aaImport: true, translation: true, nucSynth: true, lipidSynth: true, respiration: true },
    membrane: 100, lactate: 0, ros: 0, misfolded: 0, mutations: 0,
    atpZeroT: 0,
    lesions: [], virions: [], infections: [], ligands: [], cascades: [],
    buffs: { insulin: 0, adrenaline: 0, antiviral: 0 },
    env: { glucose: 1, o2: 1 },
    events: [], // {id, name, t, dur}
    timers: { ligand: 6, virus: 110, event: 70 },
    cycle: { phase: 'G1', prog: 0, mitogen: false, spent: 0 },
    flags: { seenVirus: false, seenUV: false, seenDSB: false, seenHeat: false },
    stats: { built: 0, lesions: 0, repairs: 0, cascades: 0, virusKills: 0, divs: 0 },
    objective: 0,
    log: [],
    dead: null,
  };
  return st;
}

/* =====================================================================
   MODIFIERS
   ===================================================================== */
function evoLv(id) { return S.meta.evo[id] || 0; }
function mutTolerance() { return 8 + evoLv('guardian'); }

function M() {
  const mutPenalty = Math.max(0.4, 1 - 0.03 * S.mutations);
  const cap = (1 + 0.25 * evoLv('large')) * (1 + 0.05 * S.gen);
  return {
    mut: mutPenalty,
    cap,
    uptake: (1 + 0.2 * evoLv('uptake')) * mutPenalty,
    etc: 14 * (1 + 0.15 * evoLv('etc')),
    ros: Math.pow(0.85, S.b.perox) * Math.pow(0.8, S.e.sod),
    ribo: (1 + 0.25 * S.b.rer) * (1 + 0.15 * evoLv('ribofast')) * mutPenalty / (1 + S.misfolded / 25),
    cycle: (1 + 0.15 * evoLv('fastcycle')),
    membraneDmg: Math.pow(0.88, evoLv('membrane')),
    buildDisc: Math.pow(0.92, S.b.golgi),
  };
}

function capOf(id) {
  const base = RES_BY_ID[id].cap;
  let c = base * M().cap;
  if (id === 'glucose') c += 40 * S.e.glycogen;
  if (id === 'atp') c += 60 * S.b.mito;
  return c;
}
function room(id) { return Math.max(0, capOf(id) - S.res[id]); }
function add(id, n) { S.res[id] = clamp(S.res[id] + n, 0, capOf(id)); }

function structCost(def) {
  const n = S.b[def.id];
  const disc = M().buildDisc;
  const out = {};
  for (const k in def.cost) out[k] = Math.ceil(def.cost[k] * Math.pow(def.g, n) * disc);
  return out;
}
function enzCost(def) {
  const n = S.e[def.id];
  const out = {};
  for (const k in def.cost) out[k] = Math.ceil(def.cost[k] * Math.pow(def.g, n));
  return out;
}
function evoCost(def) { return Math.ceil(def.cost * Math.pow(def.g, S.meta.evo[def.id])); }
function canAfford(c) { for (const k in c) if (S.res[k] < c[k]) return false; return true; }
function pay(c) { for (const k in c) S.res[k] -= c[k]; }
function costHTML(c) {
  return Object.entries(c).map(([k, v]) => {
    const r = RES_BY_ID[k];
    return `<span class="c ${S.res[k] >= v ? 'ok' : 'no'}" style="${S.res[k] >= v ? '' : ''}">${r.icon} ${fmt(v)} ${r.name}</span>`;
  }).join('');
}

/* =====================================================================
   LOG / BANNER
   ===================================================================== */
function log(msg, cls = 'info') {
  S.log.unshift({ t: S.time, msg, cls });
  if (S.log.length > 80) S.log.pop();
  UI.logDirty = true;
}
let bannerTimer = 0;
function banner(msg, good = false, dur = 4) {
  const b = $('#banner');
  b.textContent = msg;
  b.className = good ? 'good' : '';
  bannerTimer = dur;
}

/* =====================================================================
   SIMULATION
   ===================================================================== */
function activeEvent(id) { return S.events.some((e) => e.id === id); }

function step(dt) {
  if (S.dead) return;
  const r = S.res;
  const m = M();
  const F = {};
  S.time += dt;

  // ----- environment
  const envG = S.env.glucose * (activeEvent('famine') ? 0.25 : 1);
  const envO = S.env.o2 * (activeEvent('hypoxia') ? 0.15 : 1);

  // ----- uptake
  const insulin = S.buffs.insulin > 0 ? 2.5 : 1;
  const gUp = Math.min(S.b.glut * 0.6 * envG * m.uptake * insulin * dt, room('glucose'));
  add('glucose', gUp); F.glucoseIn = gUp / dt;

  const o2In = Math.min((2.5 + 2.2 * S.b.mito) * envO * dt, room('o2'));
  add('o2', o2In); F.o2In = o2In / dt;

  if (S.tog.aaImport) {
    const n = Math.max(0, Math.min(S.b.aat * 0.5 * m.uptake * dt, room('aa'), r.atp / 0.5));
    r.aa += n; r.atp -= n * 0.5; F.aaIn = n / dt;
  }

  // ----- glycolysis: glucose -> 2 pyruvate + 2 ATP (net)
  const glyCap = (1 + 0.5 * S.e.hexokinase) * (S.buffs.adrenaline > 0 ? 1.6 : 1) * m.mut;
  let gly = Math.min(r.glucose, glyCap * dt, (capOf('pyruvate') - r.pyruvate) / 2);
  gly = Math.max(0, gly);
  r.glucose -= gly; r.pyruvate += 2 * gly; add('atp', 2 * gly);
  F.glycolysis = gly / dt;

  // ----- respiration: pyruvate + 3 O2 -> ~14 ATP
  let resp = 0;
  if (S.tog.respiration) {
    resp = Math.max(0, Math.min(r.pyruvate, S.b.mito * 0.8 * m.mut * dt, r.o2 / 3));
    r.pyruvate -= resp; r.o2 -= 3 * resp; add('atp', resp * m.etc);
    S.ros += resp * 0.022 * m.ros;
  }
  F.respiration = resp / dt;

  // ----- fermentation: when pyruvate backs up (no O2), dump to lactate so glycolysis keeps running
  const pcap = capOf('pyruvate');
  if (r.pyruvate > pcap * 0.7) {
    const fer = Math.min(r.pyruvate - pcap * 0.7, 3 * dt);
    r.pyruvate -= fer; S.lactate += fer; F.fermentation = fer / dt;
  } else F.fermentation = 0;
  S.lactate = Math.max(0, S.lactate - 0.8 * dt);
  if (S.lactate > 60) damageMembrane(0.6 * dt, false);

  // ----- lipid synthesis: 2 pyruvate + 2 ATP -> 1 lipid
  if (S.tog.lipidSynth) {
    const cap = 0.45 * (1 + 0.6 * S.b.ser) * (1 + 0.3 * S.e.fas) * m.mut;
    const n = Math.max(0, Math.min(cap * dt, r.pyruvate / 2, r.atp / 2, room('lipid')));
    r.pyruvate -= 2 * n; r.atp -= 2 * n; r.lipid += n; F.lipid = n / dt;
  }

  // ----- nucleotide synthesis: 0.5 glucose + 0.5 aa + 3 ATP -> 1 nucleotide
  if (S.tog.nucSynth) {
    const cap = (0.3 + 0.25 * S.e.g6pd) * m.mut;
    const n = Math.max(0, Math.min(cap * dt, r.glucose * 2, r.aa * 2, r.atp / 3, room('nuc')));
    r.glucose -= 0.5 * n; r.aa -= 0.5 * n; r.atp -= 3 * n; r.nuc += n; F.nuc = n / dt;
  }

  // ----- translation: aa + 2 ATP -> protein
  if (S.tog.translation) {
    const cap = S.b.ribo * 0.25 * m.ribo;
    const n = Math.max(0, Math.min(cap * dt, r.aa, r.atp / 2, room('protein')));
    r.aa -= n; r.atp -= 2 * n; r.protein += n; F.translation = n / dt;
  }

  // ----- maintenance: ion pumps etc
  const nStruct = Object.values(S.b).reduce((a, b) => a + b, 0);
  const upkeep = (0.4 + 0.04 * nStruct) * dt;
  r.atp = Math.max(0, r.atp - upkeep); F.upkeep = upkeep / dt;

  // ----- membrane repair (lipids)
  if (S.membrane < 100 && r.lipid > 0) {
    const n = Math.min(100 - S.membrane, 1.2 * (1 + 0.5 * S.b.golgi) * dt, r.lipid / 0.5);
    S.membrane += n; r.lipid -= n * 0.5;
  }

  // ----- misfolded protein (heat shock)
  if (S.misfolded > 0) {
    const refold = Math.min(S.misfolded, 0.8 * S.e.hsp * dt);
    S.misfolded -= refold; add('protein', refold);
    const deg = Math.min(S.misfolded, (0.15 + 0.6 * S.b.proteasome) * dt);
    S.misfolded -= deg; add('aa', deg * 0.8);
    r.atp = Math.max(0, r.atp - 0.3 * deg);
    if (S.misfolded > 40) damageMembrane(0.3 * dt, false);
  }

  // ----- ROS -> DNA lesions
  S.ros += 0.004 * dt; // background
  while (S.ros >= 1) { S.ros -= 1; addLesion('ox'); }

  stepLesions(dt);
  stepSignals(dt);
  stepViruses(dt);
  stepCycle(dt, m);
  stepEvents(dt);

  // buffs
  for (const k in S.buffs) S.buffs[k] = Math.max(0, S.buffs[k] - dt);

  // colony trickle of Gene Points
  S.meta.gp += (S.colony - 1) * 0.0025 * dt;

  // ----- death checks
  if (r.atp <= 0.5) S.atpZeroT += dt; else S.atpZeroT = Math.max(0, S.atpZeroT - dt * 2);
  if (S.atpZeroT > 20) die('Energy crisis', 'ATP stayed depleted. Ion pumps failed, the cell swelled and burst (necrosis).');
  if (S.mutations >= mutTolerance()) die('Apoptosis', 'Too many mutations. p53 detected irreparable genome damage and triggered programmed cell death — protecting the tissue from cancer.');
  if (S.infections.length >= 8) die('Viral lysis', 'Viral genomes overwhelmed the cell. It burst, releasing a cloud of new virions.');
  if (S.membrane <= 0) die('Membrane rupture', 'The plasma membrane lost integrity and the cell lysed.');

  UI.flux = F;
  checkObjective();
}

function damageMembrane(n, scaled = true) {
  S.membrane = Math.max(0, S.membrane - n * (scaled ? M().membraneDmg : 1));
}

/* ---------- DNA lesions ---------- */
function addLesion(type) {
  S.lesions.push({ type, u: rand(0.06, 0.94), age: 0, side: Math.random() < 0.5 ? 0 : 1 });
  S.stats.lesions++;
  if (type === 'dsb' && !S.flags.seenDSB) { S.flags.seenDSB = true; log('A double-strand break! The most dangerous lesion — research Homologous recombination.', 'warn'); UI.dirtyBuild = true; }
  if (S.stats.lesions === 1) { log('ROS from your mitochondria oxidised a guanine. Click the lesion in the nucleus to repair it.', 'warn'); UI.dirtyBuild = true; }
}
function stepLesions(dt) {
  for (const L of S.lesions) {
    L.age += dt;
    const lvl = S.e[LESION_TYPES[L.type].repair];
    if (lvl > 0 && Math.random() < dt * (0.05 + 0.06 * lvl)) { L.fixed = true; S.stats.repairs++; }
  }
  S.lesions = S.lesions.filter((L) => {
    if (L.fixed) return false;
    const limit = L.type === 'dsb' ? 30 : 45;
    if (L.age > limit) {
      // lesion became a permanent mutation
      if (Math.random() < 0.12) {
        S.meta.gp += 1;
        log('A lucky mutation! Natural selection rewards you with +1 GP.', 'good');
      } else {
        S.mutations++;
        log(`Unrepaired ${LESION_TYPES[L.type].name} fixed into a mutation (${S.mutations}/${mutTolerance()}).`, 'bad');
      }
      return false;
    }
    return true;
  });
}
function repairLesion(L) {
  const lt = LESION_TYPES[L.type];
  const c = Math.ceil(lt.cost * Math.pow(0.85, evoLv('guardian')));
  if (S.res.atp < c) { banner(`Need ${c} ATP to repair`); return; }
  S.res.atp -= c;
  L.fixed = true;
  S.lesions = S.lesions.filter((x) => x !== L);
  S.stats.repairs++;
  spawnBurst(L._x, L._y, lt.color, 10);
}

/* ---------- signals ---------- */
function signalSlots() { return S.b.receptor; }
function stepSignals(dt) {
  S.timers.ligand -= dt;
  if (S.timers.ligand <= 0) {
    S.timers.ligand = rand(10, 18);
    const pool = ['egf', 'insulin', 'adrenaline'];
    if (S.cycle.phase === 'G1' && !S.cycle.mitogen) pool.push('egf', 'egf');
    if (S.flags.seenVirus) { pool.push('ifn'); for (let i = 0; i < S.e.ifn; i++) pool.push('ifn'); if (S.infections.length) pool.push('ifn', 'ifn'); }
    spawnLigand(pick(pool));
  }
  for (const lg of S.ligands) {
    lg.t += dt;
    if (lg.state === 'drift') {
      lg.d -= 0.09 * dt;
      // home toward closest free receptor
      if (lg.d <= 1.02) {
        if (S.cascades.length < signalSlots()) {
          bindLigand(lg);
        } else { lg.state = 'leave'; }
      }
    } else if (lg.state === 'leave') {
      lg.d += 0.15 * dt;
      if (lg.d > 1.9) lg.gone = true;
    }
  }
  S.ligands = S.ligands.filter((l) => !l.gone);

  const autoRate = S.e.kinase > 0 ? 1 / Math.max(0.6, 4.5 - 0.5 * S.e.kinase) : 0;
  for (const c of S.cascades) {
    c.t -= dt;
    if (autoRate > 0) {
      c.auto += autoRate * dt;
      while (c.auto >= 1 && !c.done) { c.auto -= 1; advanceCascade(c, true); }
    }
    if (c.t <= 0 && !c.done) { c.failed = true; log(`${SIGNALS[c.type].name} signal decayed before reaching its target.`, 'warn'); }
  }
  const before = S.cascades.length;
  S.cascades = S.cascades.filter((c) => !c.done && !c.failed);
  if (before !== S.cascades.length) UI.cascadeDirty = true;
}
function spawnLigand(type) {
  const a = rand(0, TAU);
  S.ligands.push({ type, a, d: 1.8, t: 0, state: 'drift' });
}
function bindLigand(lg) {
  lg.gone = true;
  S.cascades.push({ id: Math.random(), type: lg.type, idx: 0, t: 22, max: 22, auto: 0, a: lg.a });
  UI.cascadeDirty = true;
}
function advanceCascade(c, auto = false) {
  if (!auto) {
    if (S.res.atp < 2) { banner('Kinases need ATP to phosphorylate'); return; }
    S.res.atp -= 2;
  }
  c.idx++;
  c.t = Math.min(c.max, c.t + 3);
  if (c.idx >= SIGNALS[c.type].steps.length) {
    c.done = true;
    completeSignal(c.type);
  }
  UI.cascadeDirty = true;
}
function completeSignal(type) {
  S.stats.cascades++;
  if (type === 'egf') {
    if (!S.cycle.mitogen) log('EGF → ERK → Cyclin D. Mitogen signal received; the cell may pass the restriction point.', 'good');
    S.cycle.mitogen = true;
    add('aa', 10);
  } else if (type === 'insulin') {
    S.buffs.insulin = 45; log('Insulin signal: GLUT4 vesicles fuse with the membrane. Glucose uptake ×2.5!', 'good');
  } else if (type === 'adrenaline') {
    add('glucose', 30 + 10 * S.e.glycogen); S.buffs.adrenaline = 30;
    log('Adrenaline → cAMP → PKA: glycogen mobilised, glycolysis accelerated.', 'good');
  } else if (type === 'ifn') {
    S.buffs.antiviral = 60; log('Interferon signal: antiviral state engaged. ISGs restrict viral replication.', 'good');
  }
  banner(`${SIGNALS[type].name}: ${SIGNALS[type].effect}`, true, 3);
}

/* ---------- viruses ---------- */
function virusDifficulty() { return 1 + 0.18 * S.gen; }
function stepViruses(dt) {
  S.timers.virus -= dt;
  if (S.timers.virus <= 0) {
    S.timers.virus = rand(30, 50) / virusDifficulty();
    const n = 1 + (Math.random() < 0.15 * S.gen ? 1 : 0) + (S.gen >= 6 && Math.random() < 0.3 ? 1 : 0);
    for (let i = 0; i < n; i++) spawnVirion();
  }
  const innate = evoLv('innate');
  for (const v of S.virions) {
    if (v.state === 'approach') {
      v.d -= v.speed * dt;
      v.a += v.drift * dt;
      if (v.d <= 1.0) { v.d = 1.0; v.state = 'bound'; v.t = 0; }
    } else if (v.state === 'bound') {
      v.t += dt;
      if (v.t > 4) {
        v.gone = true;
        let entry = Math.pow(0.88, S.e.ifitm) * Math.pow(0.9, innate) * (S.buffs.antiviral > 0 ? 0.5 : 1);
        if (Math.random() > entry) { log('IFITM proteins blocked viral fusion at the membrane.', 'good'); S.stats.virusKills++; continue; }
        // endolysosomal destruction
        if (Math.random() < Math.min(0.6, 0.1 * S.b.lyso)) { log('An endocytosed virion was digested by a lysosome.', 'good'); S.stats.virusKills++; continue; }
        infect(v);
      }
    } else if (v.state === 'leave') {
      v.d += 0.25 * dt; if (v.d > 2) v.gone = true;
    }
  }
  S.virions = S.virions.filter((v) => !v.gone);

  const repl = (S.buffs.antiviral > 0 ? 0.35 : 1) * Math.pow(0.9, innate) * Math.pow(0.9, Math.min(5, S.b.proteasome)) * (1 + 0.06 * S.gen);
  for (const inf of S.infections) {
    // viral replication hijacks your resources
    const need = { aa: 0.35 * dt, nuc: 0.25 * dt, atp: 1.0 * dt };
    const r = S.res;
    const ok = r.aa >= need.aa && r.nuc >= need.nuc && r.atp >= need.atp;
    if (ok) { r.aa -= need.aa; r.nuc -= need.nuc; r.atp -= need.atp; inf.prog += dt / 30 * repl; }
    else inf.prog += dt / 60 * repl;
    inf.wob += dt;
    if (inf.prog >= 1) {
      inf.prog = 0;
      // release progeny virions
      const a = Math.atan2(inf.y, inf.x);
      const kids = S.gen === 0 ? 1 : 2;
      for (let i = 0; i < kids; i++) spawnVirion(a + rand(-0.4, 0.4), 1.15);
      damageMembrane(5);
      if (Math.random() < 0.25) S.infections.push(newInfection());
      log('Viral progeny budded from your membrane!', 'bad');
      if (S.e.ifn > 0) S.timers.ligand = Math.min(S.timers.ligand, 2);
    }
    // innate detection
    const kill = 0.008 + 0.02 * S.e.rigi + 0.012 * S.b.lyso;
    if (Math.random() < kill * dt) { inf.dead = true; S.stats.virusKills++; log('Innate sensors detected and degraded a viral genome.', 'good'); }
  }
  S.infections = S.infections.filter((i) => !i.dead);
}
function spawnVirion(a, d) {
  if (!S.flags.seenVirus) {
    S.flags.seenVirus = true;
    log('⚠ A virus is approaching! Click virions to block their fusion (8 ATP). New defences unlocked.', 'bad');
    banner('A virus is approaching! Click it to block entry.');
    UI.dirtyBuild = true;
  }
  S.virions.push({ a: a ?? rand(0, TAU), d: d ?? 1.85, speed: rand(0.035, 0.055) * (1 + 0.04 * S.gen), drift: rand(-0.05, 0.05), state: 'approach', t: 0, rot: rand(0, TAU) });
}
function newInfection() {
  const a = rand(0, TAU), rr = rand(0.42, 0.78);
  return { x: Math.cos(a) * rr, y: Math.sin(a) * rr, prog: 0, wob: rand(0, 10) };
}
function infect(v) {
  S.infections.push(newInfection());
  log('A virion fused and injected its genome! Click the red RNA inside to degrade it (15 ATP).', 'bad');
  damageMembrane(3);
}
function clickVirion(v) {
  const c = 8;
  if (S.res.atp < c) { banner('Need 8 ATP to block fusion'); return; }
  S.res.atp -= c; v.gone = true; S.stats.virusKills++;
  spawnBurst(v._x, v._y, '#ff5d73', 12);
  S.virions = S.virions.filter((x) => x !== v);
}
function clickInfection(inf) {
  const c = 15;
  if (S.res.atp < c) { banner('Need 15 ATP to degrade viral RNA'); return; }
  S.res.atp -= c; inf.dead = true; S.stats.virusKills++;
  spawnBurst(inf._x, inf._y, '#ff5d73', 14);
  S.infections = S.infections.filter((x) => x !== inf);
  log('RNase L shredded a viral genome.', 'good');
}

/* ---------- cell cycle ---------- */
function cycleNeeds() {
  const g = 1 + 0.3 * S.gen;
  return {
    protein: Math.ceil(40 * g),
    nuc: Math.ceil(60 * g),
    lipid: Math.ceil(35 * g),
    atp: Math.ceil(150 * g),
    maxLesions: 1,
  };
}
function stepCycle(dt, m) {
  const C = S.cycle, N = cycleNeeds(), r = S.res;
  C.wait = '';
  if (C.phase === 'G1') {
    if (C.prog < 1) {
      if (r.atp > 20) C.prog = Math.min(1, C.prog + dt / 35 * m.cycle);
      else C.wait = 'Low ATP — growth stalled';
    } else {
      if (!C.mitogen) C.wait = 'Waiting for a growth-factor (EGF) signal';
      else if (r.protein < N.protein) C.wait = 'Cell too small — needs more protein';
      else {
        r.protein -= N.protein;
        C.phase = 'S'; C.prog = 0; C.spent = 0;
        log('Restriction point passed. Entering S phase: DNA replication begins.', 'info');
        UI.dirtyBuild = true;
      }
    }
  } else if (C.phase === 'S') {
    const rate = 2 * (1 + 0.5 * S.e.polymerase) * m.cycle;
    const n = Math.min(rate * dt, r.nuc, N.nuc - C.spent);
    if (n <= 0 && r.nuc <= 0.01) C.wait = 'Out of nucleotides — replication fork stalled';
    r.nuc -= n; C.spent += n; C.prog = C.spent / N.nuc;
    // copy errors
    const errRate = 0.012 * Math.pow(0.85, S.e.polymerase);
    if (Math.random() < n * errRate) addLesion('mm');
    if (n <= 0 && r.nuc <= 0.01 && Math.random() < 0.02 * dt) addLesion('dsb'); // stalled fork collapses
    if (C.spent >= N.nuc - 1e-6) { C.phase = 'G2'; C.prog = 0; log('Genome duplicated. G2: checking DNA integrity before mitosis.', 'info'); }
  } else if (C.phase === 'G2') {
    if (S.lesions.length > N.maxLesions) C.wait = `DNA damage checkpoint: repair lesions (≤ ${N.maxLesions} allowed)`;
    else if (r.atp > 20) C.prog = Math.min(1, C.prog + dt / 15 * m.cycle);
    if (C.prog >= 1) { C.phase = 'M'; C.prog = 0; C.spentL = 0; C.spentA = 0; log('Chromosomes condense. Mitosis begins!', 'info'); }
  } else if (C.phase === 'M') {
    // consume lipid + ATP progressively
    const dur = 12 / m.cycle;
    const wantL = N.lipid / dur * dt, wantA = N.atp / dur * dt;
    if (r.lipid >= wantL && r.atp >= wantA) {
      r.lipid -= wantL; r.atp -= wantA; C.prog = Math.min(1, C.prog + dt / dur);
    } else C.wait = r.lipid < wantL ? 'Need lipids to build daughter membranes' : 'Need ATP to drive the spindle';
    if (C.prog >= 1) divide();
  }
}
function divide() {
  S.gen++; S.colony++; S.stats.divs++; S.meta.totalDivs++;
  S.meta.bestGen = Math.max(S.meta.bestGen, S.gen);
  const gain = 1 + Math.floor(S.gen / 3);
  S.meta.gp += gain;
  for (const k in S.res) S.res[k] *= 0.55;
  S.cycle = { phase: 'G1', prog: 0, mitogen: false, spent: 0 };
  S.membrane = 100;
  S.lesions = [];
  // daughter inherits half of any infection
  S.infections = S.infections.filter(() => Math.random() < 0.5);
  log(`Cytokinesis complete! Generation ${S.gen}. +${gain} GP. Your daughter cell joins the colony.`, 'good');
  banner(`Division! Generation ${S.gen} · +${gain} GP`, true, 4);
  spawnBurst(UI.cx, UI.cy, '#5fe0c4', 40);
  UI.dirtyBuild = true;
  save();
}

/* ---------- random events ---------- */
const EVENTS = {
  uv: { name: 'UV exposure', dur: 6, bad: true, start: () => {
    if (!S.flags.seenUV) { S.flags.seenUV = true; UI.dirtyBuild = true; }
    const n = 2 + Math.floor(S.gen / 3);
    for (let i = 0; i < n; i++) addLesion('uv');
    if (Math.random() < 0.15 + 0.03 * S.gen) addLesion('dsb');
    log(`UV radiation! ${n} thymine dimers formed in your DNA.`, 'bad');
  } },
  hypoxia: { name: 'Hypoxia', dur: 30, bad: true, start: () => log('Hypoxia — oxygen is scarce. Mitochondria stall; glycolysis + fermentation must carry you.', 'bad') },
  famine: { name: 'Famine', dur: 40, bad: true, start: () => log('Famine — extracellular glucose has crashed. Live on your stores.', 'bad') },
  heat: { name: 'Heat shock', dur: 8, bad: true, start: () => {
    if (!S.flags.seenHeat) { S.flags.seenHeat = true; UI.dirtyBuild = true; }
    const n = S.res.protein * 0.25 + 10;
    S.res.protein = Math.max(0, S.res.protein - n * 0.6); S.misfolded += n;
    log('Heat shock! Proteins are unfolding and aggregating. Chaperones & proteasomes help.', 'bad');
  } },
  osmotic: { name: 'Osmotic shock', dur: 5, bad: true, start: () => { damageMembrane(18 + 2 * S.gen); log('Osmotic shock! Water rushed in and stretched the membrane.', 'bad'); } },
  wave: { name: 'Viral wave', dur: 8, bad: true, start: () => { const n = 3 + Math.floor(S.gen / 2); for (let i = 0; i < n; i++) spawnVirion(rand(0, TAU), rand(1.8, 2.3)); log(`A wave of ${n} virions is incoming!`, 'bad'); } },
  bloom: { name: 'Nutrient bloom', dur: 30, bad: false, start: () => { S.env.glucose = 2; log('A nutrient bloom! Outside glucose is doubled.', 'good'); }, end: () => { S.env.glucose = 1; } },
};
function stepEvents(dt) {
  S.timers.event -= dt;
  if (S.timers.event <= 0) {
    S.timers.event = rand(45, 80) / (1 + 0.08 * S.gen);
    const pool = ['uv', 'uv', 'hypoxia', 'famine', 'bloom', 'osmotic'];
    if (S.time > 240 || S.gen > 0) pool.push('heat');
    if (S.flags.seenVirus) pool.push('wave');
    triggerEvent(pick(pool));
  }
  for (const e of S.events) {
    e.t -= dt;
    if (e.t <= 0) { EVENTS[e.id].end?.(); }
  }
  S.events = S.events.filter((e) => e.t > 0);
}
function triggerEvent(id) {
  const def = EVENTS[id];
  if (S.events.some((e) => e.id === id)) return;
  S.events.push({ id, t: def.dur });
  def.start();
  banner(def.name + '!', !def.bad);
}

/* ---------- death ---------- */
function die(cause, text) {
  if (S.dead) return;
  S.dead = { cause, text };
  log(`☠ ${cause}. ${text}`, 'bad');
  // a dying lineage still leaves something behind
  const legacy = Math.floor(S.gen / 2);
  S.meta.gp += legacy;
  S.dead.legacy = legacy;
  save();
  showDeath();
}

/* ---------- objectives ---------- */
function checkObjective() {
  const o = OBJECTIVES[S.objective];
  if (!o) return;
  if (o.done(S)) {
    for (const k in o.reward) add(k, o.reward[k]);
    const rw = Object.entries(o.reward).map(([k, v]) => `+${v} ${RES_BY_ID[k].name}`).join(', ');
    log(`Objective complete: ${o.text} (${rw})`, 'good');
    S.objective++;
    UI.objDirty = true;
  }
}

/* =====================================================================
   ACTIONS
   ===================================================================== */
function buyStruct(id) {
  const def = STRUCT_BY_ID[id];
  const c = structCost(def);
  if (!canAfford(c)) return;
  pay(c); S.b[id]++; S.stats.built++;
  UI.dirtyBuild = true;
  const p = organellePos(id, S.b[id] - 1);
  if (p) spawnBurst(p.x, p.y, '#5fe0c4', 8);
}
function buyEnz(id) {
  const def = ENZ_BY_ID[id];
  if (S.e[id] >= def.max) return;
  const c = enzCost(def);
  if (!canAfford(c)) return;
  pay(c); S.e[id]++;
  UI.dirtyBuild = true;
  log(`${def.name} upgraded to level ${S.e[id]}.`, 'info');
}
function buyEvo(id) {
  const def = EVO_BY_ID[id];
  if (S.meta.evo[id] >= def.max) return;
  const c = evoCost(def);
  if (S.meta.gp < c) return;
  S.meta.gp -= c; S.meta.evo[id]++;
  if (id === 'endo') S.b.mito++;
  UI.dirtyBuild = true;
  log(`Evolved: ${def.name} (level ${S.meta.evo[id]}).`, 'good');
}

/* =====================================================================
   RENDERING
   ===================================================================== */
const cv = $('#cv');
const ctx = cv.getContext('2d');
let W = 0, H = 0, DPR = 1;
const particles = [];
const ambient = Array.from({ length: 60 }, () => ({ x: Math.random(), y: Math.random(), r: rand(0.5, 2), s: rand(0.002, 0.008), p: rand(0, TAU) }));

function resize() {
  const rect = cv.getBoundingClientRect();
  DPR = window.devicePixelRatio || 1;
  W = rect.width; H = rect.height;
  cv.width = Math.round(W * DPR); cv.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
new ResizeObserver(resize).observe(cv);

function geom() {
  const R = Math.min(W, H) * 0.36;
  UI.cx = W / 2; UI.cy = H / 2; UI.R = R;
  return { cx: W / 2, cy: H / 2, R };
}
function membraneR(theta, t) {
  const dmg = 1 - S.membrane / 100;
  return 1 + 0.012 * Math.sin(6 * theta + t * 0.8) + 0.008 * Math.sin(11 * theta - t * 1.3) + dmg * 0.02 * Math.sin(23 * theta + t * 3);
}
function polar(a, d) { return { x: UI.cx + Math.cos(a) * d * UI.R, y: UI.cy + Math.sin(a) * d * UI.R }; }

// stable placement of organelles inside cytoplasm
const posCache = {};
function organellePos(kind, i) {
  const key = kind + i;
  if (!posCache[key]) {
    const seed = kind.split('').reduce((a, c) => a + c.charCodeAt(0), 0) * 13 + i * 7.31;
    const a = hash(seed) * TAU;
    const d = 0.44 + hash(seed + 1.7) * 0.36;
    posCache[key] = { a, d, rot: hash(seed + 3.3) * TAU };
  }
  const p = posCache[key];
  const t = performance.now() / 1000;
  const wob = 0.008 * Math.sin(t * 0.5 + p.rot * 3);
  const q = polar(p.a + wob, p.d + wob);
  q.rot = p.rot + 0.05 * Math.sin(t * 0.3 + p.a);
  return q;
}
function membraneSlots(kind) {
  // angles around the membrane for receptors and transporters
  const n = Math.min(S.b[kind], 40);
  const off = { glut: 0.05, aat: 0.31, receptor: 0.6 }[kind] || 0;
  const out = [];
  for (let i = 0; i < n; i++) out.push(off + i * (TAU / Math.max(n, 6)) + hash(i * 3.1 + off * 10) * 0.2);
  return out;
}

function spawnBurst(x, y, color, n) {
  if (x == null) return;
  for (let i = 0; i < n; i++) {
    const a = rand(0, TAU), s = rand(20, 80);
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: rand(0.5, 1), max: 1, color, r: rand(1.5, 3) });
  }
}
function spawnFlow(F, dt) {
  // cosmetic particles proportional to fluxes
  if (particles.length > 220) return;
  const gl = membraneSlots('glut');
  if (gl.length && Math.random() < (F.glucoseIn || 0) * dt * 0.8) {
    const a = pick(gl), p = polar(a, 1.0), q = polar(a + rand(-0.3, 0.3), rand(0.45, 0.8));
    particles.push({ x: p.x, y: p.y, vx: (q.x - p.x) * 0.5, vy: (q.y - p.y) * 0.5, life: 2, max: 2, color: '#f5d76e', r: 2.5, shape: 'hex' });
  }
  const aa = membraneSlots('aat');
  if (aa.length && Math.random() < (F.aaIn || 0) * dt * 0.8) {
    const a = pick(aa), p = polar(a, 1.0), q = polar(a + rand(-0.3, 0.3), rand(0.45, 0.8));
    particles.push({ x: p.x, y: p.y, vx: (q.x - p.x) * 0.5, vy: (q.y - p.y) * 0.5, life: 2, max: 2, color: '#c792ea', r: 2.2, shape: 'tri' });
  }
  if (S.b.mito && Math.random() < (F.respiration || 0) * dt * 1.5) {
    const p = organellePos('mito', Math.floor(Math.random() * Math.min(S.b.mito, 30)));
    const a = rand(0, TAU);
    particles.push({ x: p.x, y: p.y, vx: Math.cos(a) * 25, vy: Math.sin(a) * 25, life: 1.2, max: 1.2, color: '#5fe0c4', r: 2, shape: 'spark' });
  }
  if (Math.random() < (F.o2In || 0) * dt * 0.25) {
    const a = rand(0, TAU), p = polar(a, 1.25);
    particles.push({ x: p.x, y: p.y, vx: (UI.cx - p.x) * 0.25, vy: (UI.cy - p.y) * 0.25, life: 2.2, max: 2.2, color: '#8fd3ff', r: 1.8 });
  }
}

function drawHex(x, y, r, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) { const a = rot + i * TAU / 6; ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r); }
  ctx.closePath();
}

let lastFrame = performance.now();
function render() {
  const now = performance.now();
  const fdt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const t = now / 1000;
  if (!W) resize();
  const { cx, cy, R } = geom();
  UI.hits = [];

  // ---- background (extracellular fluid)
  const bg = ctx.createRadialGradient(cx, cy, R * 0.5, cx, cy, Math.max(W, H) * 0.8);
  const hyp = activeEvent('hypoxia'), fam = activeEvent('famine');
  bg.addColorStop(0, '#0a2230');
  bg.addColorStop(1, hyp ? '#120c1e' : fam ? '#14130a' : '#040d14');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  for (const p of ambient) {
    p.y -= p.s * fdt * 10; if (p.y < 0) p.y = 1;
    ctx.fillStyle = `rgba(140,200,230,${0.12 + 0.08 * Math.sin(t + p.p)})`;
    ctx.beginPath(); ctx.arc(p.x * W, p.y * H, p.r, 0, TAU); ctx.fill();
  }
  if (activeEvent('uv')) { ctx.fillStyle = `rgba(170,90,255,${0.08 + 0.05 * Math.sin(t * 20)})`; ctx.fillRect(0, 0, W, H); }
  if (activeEvent('heat')) { ctx.fillStyle = `rgba(255,90,40,${0.07 + 0.04 * Math.sin(t * 6)})`; ctx.fillRect(0, 0, W, H); }

  // ---- cytoplasm + membrane
  ctx.beginPath();
  for (let i = 0; i <= 120; i++) {
    const a = i / 120 * TAU, rr = R * membraneR(a, t);
    ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  ctx.closePath();
  const cg = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R);
  cg.addColorStop(0, '#16394a'); cg.addColorStop(1, '#0f2c3b');
  ctx.fillStyle = cg; ctx.fill();
  const mh = S.membrane / 100;
  ctx.lineWidth = 7;
  ctx.strokeStyle = `rgb(${Math.round(255 - 160 * mh)},${Math.round(90 + 130 * mh)},${Math.round(120 + 60 * mh)})`;
  ctx.globalAlpha = 0.35; ctx.stroke(); ctx.globalAlpha = 1;
  ctx.lineWidth = 1.5; ctx.strokeStyle = mh > 0.5 ? '#8ce8d4' : '#ff8fa0'; ctx.stroke();
  // inner leaflet
  ctx.beginPath();
  for (let i = 0; i <= 120; i++) {
    const a = i / 120 * TAU, rr = R * membraneR(a, t) - 5;
    ctx.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  ctx.closePath(); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(140,232,212,.4)'; ctx.stroke();

  // ---- ER around nucleus
  const nR = R * 0.27;
  const nER = S.b.rer + S.b.ser;
  for (let k = 0; k < Math.min(nER, 8); k++) {
    const rough = k < S.b.rer;
    const rr = nR + 10 + k * 7;
    ctx.beginPath();
    const a0 = hash(k * 9.1) * TAU, span = 1.6 + hash(k * 2.3) * 1.6;
    for (let i = 0; i <= 40; i++) {
      const a = a0 + span * i / 40;
      const w = rr + 3 * Math.sin(i * 1.3 + t);
      ctx.lineTo(cx + Math.cos(a) * w, cy + Math.sin(a) * w);
    }
    ctx.strokeStyle = rough ? 'rgba(120,180,255,.55)' : 'rgba(255,224,138,.45)';
    ctx.lineWidth = 3; ctx.stroke();
    if (rough) {
      ctx.fillStyle = '#c7e0ff';
      for (let i = 0; i <= 40; i += 3) {
        const a = a0 + span * i / 40, w = rr + 3 * Math.sin(i * 1.3 + t) + 3;
        ctx.beginPath(); ctx.arc(cx + Math.cos(a) * w, cy + Math.sin(a) * w, 1.1, 0, TAU); ctx.fill();
      }
    }
  }
  if (nER) UI.hits.push({ x: cx + nR + 14, y: cy, r: 12, tip: `<b>Endoplasmic reticulum</b> — ${S.b.rer} rough, ${S.b.ser} smooth sheets.` });

  // ---- nucleus
  ctx.beginPath(); ctx.arc(cx, cy, nR, 0, TAU);
  const ng = ctx.createRadialGradient(cx - nR * 0.3, cy - nR * 0.3, 2, cx, cy, nR);
  ng.addColorStop(0, '#2c4f78'); ng.addColorStop(1, '#1b3253');
  ctx.fillStyle = ng; ctx.fill();
  ctx.lineWidth = 2; ctx.strokeStyle = '#6aa6e8'; ctx.stroke();
  // nuclear pores
  ctx.fillStyle = '#9cc9ff';
  for (let i = 0; i < 16; i++) { const a = i / 16 * TAU; ctx.beginPath(); ctx.arc(cx + Math.cos(a) * nR, cy + Math.sin(a) * nR, 1.5, 0, TAU); ctx.fill(); }
  // nucleolus
  ctx.beginPath(); ctx.arc(cx + nR * 0.35, cy + nR * 0.45, nR * 0.17, 0, TAU); ctx.fillStyle = '#3b5f93'; ctx.fill();
  // DNA helix (two copies after S phase)
  const copies = (S.cycle.phase === 'G2' || S.cycle.phase === 'M') ? 2 : 1;
  const sProg = S.cycle.phase === 'S' ? S.cycle.prog : 0;
  const helix = (yOff, len, alpha) => {
    for (let s = 0; s < 2; s++) {
      ctx.beginPath();
      for (let i = 0; i <= 60 * len; i++) {
        const u = i / 60;
        const x = cx - nR * 0.75 + u * nR * 1.5;
        const y = cy + yOff + Math.sin(u * 14 + t * 1.2 + s * Math.PI) * nR * 0.09;
        ctx.lineTo(x, y);
      }
      ctx.strokeStyle = s ? `rgba(255,143,179,${alpha})` : `rgba(143,211,255,${alpha})`;
      ctx.lineWidth = 2; ctx.stroke();
    }
  };
  const condensed = S.cycle.phase === 'M';
  if (condensed) {
    // X-shaped chromosomes being pulled apart
    const sep = S.cycle.prog * nR * 0.5;
    for (let k = 0; k < 4; k++) {
      const yy = cy - nR * 0.45 + k * nR * 0.3;
      for (const side of [-1, 1]) {
        const xx = cx + side * (6 + sep);
        ctx.strokeStyle = k % 2 ? '#ff8fb3' : '#8fd3ff'; ctx.lineWidth = 3.5; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(xx - 5, yy - 8); ctx.lineTo(xx + 5, yy + 8); ctx.moveTo(xx + 5, yy - 8); ctx.lineTo(xx - 5, yy + 8); ctx.stroke();
      }
    }
    ctx.lineCap = 'butt';
  } else {
    helix(copies === 2 ? -nR * 0.18 : 0, 1, 0.9);
    if (copies === 2) helix(nR * 0.18, 1, 0.9);
    else if (sProg > 0) helix(nR * 0.22, sProg, 0.6);
  }
  UI.hits.push({ x: cx, y: cy, r: nR, tip: `<b>Nucleus</b> — holds your genome. ${S.lesions.length} lesion(s), ${S.mutations} mutation(s).<span class="bio">Click glowing lesions to repair them.</span>`, low: true });

  // lesions
  for (const L of S.lesions) {
    const lt = LESION_TYPES[L.type];
    const x = cx - nR * 0.75 + L.u * nR * 1.5;
    const y = cy + (copies === 2 && !condensed ? -nR * 0.18 : 0) + Math.sin(L.u * 14 + t * 1.2 + L.side * Math.PI) * nR * 0.09;
    L._x = x; L._y = y;
    const urgency = L.age / (L.type === 'dsb' ? 30 : 45);
    const pr = 5 + 2 * Math.sin(t * (4 + urgency * 8));
    ctx.beginPath(); ctx.arc(x, y, pr + 4, 0, TAU);
    ctx.fillStyle = lt.color + '44'; ctx.fill();
    ctx.beginPath(); ctx.arc(x, y, pr, 0, TAU);
    ctx.fillStyle = lt.color; ctx.fill();
    // countdown ring
    ctx.beginPath(); ctx.arc(x, y, pr + 6, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - urgency));
    ctx.strokeStyle = urgency > 0.7 ? '#ff5d73' : '#ffffff99'; ctx.lineWidth = 1.5; ctx.stroke();
    const cost = Math.ceil(lt.cost * Math.pow(0.85, evoLv('guardian')));
    UI.hits.push({ x, y, r: 11, kind: 'lesion', obj: L, tip: `<b>${lt.name}</b> — click to repair (${cost} ATP).<br>Becomes a mutation in ${Math.max(0, Math.ceil((L.type === 'dsb' ? 30 : 45) - L.age))} s.<span class="bio">Fixed automatically by ${lt.fix}.</span>` });
  }

  // ---- organelles
  const drawCount = (k) => Math.min(S.b[k], 30);
  // golgi
  for (let i = 0; i < drawCount('golgi'); i++) {
    const p = organellePos('golgi', i);
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
    for (let j = 0; j < 4; j++) {
      ctx.beginPath(); ctx.ellipse(0, j * 4 - 6, 14 - j * 1.5, 2.2, 0, 0, TAU);
      ctx.fillStyle = 'rgba(255,170,90,.75)'; ctx.fill();
    }
    ctx.restore();
    UI.hits.push({ x: p.x, y: p.y, r: 14, tip: '<b>Golgi apparatus</b> — sorts & ships membrane proteins and lipids.' });
  }
  // mitochondria
  for (let i = 0; i < drawCount('mito'); i++) {
    const p = organellePos('mito', i);
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
    const active = (UI.flux?.respiration || 0) > 0.01;
    ctx.beginPath(); ctx.ellipse(0, 0, 16, 8, 0, 0, TAU);
    ctx.fillStyle = active ? '#d9534f' : '#7b3a3a'; ctx.fill();
    ctx.strokeStyle = '#ffb3a8'; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.beginPath();
    for (let j = -12; j <= 12; j += 4) { ctx.moveTo(j, -6); ctx.quadraticCurveTo(j + 2, 0, j, 6); }
    ctx.strokeStyle = 'rgba(255,220,210,.6)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
    UI.hits.push({ x: p.x, y: p.y, r: 15, tip: `<b>Mitochondrion</b> — oxidative phosphorylation. ${active ? 'Respiring.' : '<span style="color:#ff5d73">Idle (no pyruvate or O₂).</span>'}` });
  }
  // lysosomes
  for (let i = 0; i < drawCount('lyso'); i++) {
    const p = organellePos('lyso', i);
    ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, TAU);
    ctx.fillStyle = '#7d4bb5'; ctx.fill(); ctx.strokeStyle = '#d3b0ff'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#d3b0ff'; ctx.beginPath(); ctx.arc(p.x - 2, p.y - 1, 1.2, 0, TAU); ctx.arc(p.x + 2, p.y + 2, 1.2, 0, TAU); ctx.fill();
    UI.hits.push({ x: p.x, y: p.y, r: 8, tip: '<b>Lysosome</b> — acidic digestive vesicle. Destroys viruses.' });
  }
  // peroxisomes
  for (let i = 0; i < drawCount('perox'); i++) {
    const p = organellePos('perox', i);
    ctx.beginPath(); ctx.arc(p.x, p.y, 6, 0, TAU);
    ctx.fillStyle = '#3f8f5a'; ctx.fill(); ctx.strokeStyle = '#a7f0bf'; ctx.lineWidth = 1; ctx.stroke();
    ctx.fillStyle = '#c9ffd9'; ctx.fillRect(p.x - 2, p.y - 2, 4, 4);
    UI.hits.push({ x: p.x, y: p.y, r: 7, tip: '<b>Peroxisome</b> — catalase neutralises H₂O₂ (ROS).' });
  }
  // proteasomes
  for (let i = 0; i < drawCount('proteasome'); i++) {
    const p = organellePos('proteasome', i);
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.rot);
    ctx.fillStyle = '#9aa7b8';
    for (let j = 0; j < 4; j++) ctx.fillRect(-7 + j * 3.6, -3, 3, 6);
    ctx.restore();
    UI.hits.push({ x: p.x, y: p.y, r: 8, tip: '<b>Proteasome</b> — degrades misfolded and viral proteins.' });
  }
  // ribosomes (free)
  ctx.fillStyle = '#b6d5ff';
  for (let i = 0; i < Math.min(S.b.ribo, 80); i++) {
    const p = organellePos('ribo', i);
    ctx.beginPath(); ctx.arc(p.x, p.y, 3, 0, TAU); ctx.fill();
    ctx.beginPath(); ctx.arc(p.x + 2.8, p.y + 2.2, 2.1, 0, TAU); ctx.fill();
  }
  if (S.b.ribo) { const p = organellePos('ribo', 0); UI.hits.push({ x: p.x, y: p.y, r: 6, tip: `<b>Ribosomes</b> ×${S.b.ribo} — translating mRNA into protein.` }); }

  // ---- membrane proteins
  for (const a of membraneSlots('glut')) {
    const p = polar(a, membraneR(a, t));
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a);
    ctx.fillStyle = '#f5d76e'; ctx.fillRect(-5, -4, 10, 3); ctx.fillRect(-5, 1, 10, 3);
    ctx.restore();
    UI.hits.push({ x: p.x, y: p.y, r: 7, tip: '<b>GLUT transporter</b> — lets glucose in.' });
  }
  for (const a of membraneSlots('aat')) {
    const p = polar(a, membraneR(a, t));
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a);
    ctx.fillStyle = '#c792ea'; ctx.fillRect(-5, -5, 10, 4); ctx.fillRect(-5, 1, 10, 4);
    ctx.restore();
    UI.hits.push({ x: p.x, y: p.y, r: 7, tip: '<b>Amino-acid symporter</b> — Na⁺-coupled import.' });
  }
  const recA = membraneSlots('receptor');
  recA.forEach((a, i) => {
    const busy = i < S.cascades.length;
    const p = polar(a, membraneR(a, t));
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(a + Math.PI / 2);
    ctx.strokeStyle = busy ? '#ffb454' : '#7be07b'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.moveTo(0, 6); ctx.lineTo(0, -5); ctx.moveTo(0, -5); ctx.lineTo(-5, -11); ctx.moveTo(0, -5); ctx.lineTo(5, -11); ctx.stroke();
    if (busy) { const sg = SIGNALS[S.cascades[i].type]; ctx.fillStyle = sg.color; ctx.beginPath(); ctx.arc(0, -12, 3.5, 0, TAU); ctx.fill(); }
    ctx.restore();
    UI.hits.push({ x: p.x, y: p.y, r: 9, tip: `<b>Receptor</b> — ${busy ? 'bound, signalling.' : 'free, waiting for a ligand.'}` });
  });

  // ---- viral genomes inside
  for (const inf of S.infections) {
    const x = cx + inf.x * R, y = cy + inf.y * R;
    inf._x = x; inf._y = y;
    ctx.beginPath();
    for (let i = 0; i <= 20; i++) {
      const u = i / 20;
      ctx.lineTo(x - 12 + u * 24, y + Math.sin(u * 12 + t * 4 + inf.wob) * 4);
    }
    ctx.strokeStyle = '#ff5d73'; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.beginPath(); ctx.arc(x, y, 15, -Math.PI / 2, -Math.PI / 2 + TAU * inf.prog);
    ctx.strokeStyle = 'rgba(255,93,115,.7)'; ctx.lineWidth = 2; ctx.stroke();
    UI.hits.push({ x, y, r: 16, kind: 'infection', obj: inf, tip: `<b>Viral genome</b> — hijacking your ribosomes. Assembly ${Math.round(inf.prog * 100)}%.<br>Click to degrade (15 ATP).` });
  }

  // ---- ligands
  for (const lg of S.ligands) {
    const p = polar(lg.a, lg.d);
    const sg = SIGNALS[lg.type];
    ctx.fillStyle = sg.color;
    ctx.beginPath(); ctx.moveTo(p.x, p.y - 5); ctx.lineTo(p.x + 5, p.y + 4); ctx.lineTo(p.x - 5, p.y + 4); ctx.closePath(); ctx.fill();
    UI.hits.push({ x: p.x, y: p.y, r: 8, tip: `<b>${sg.name}</b> — a signalling ligand. Needs a free receptor.` });
  }

  // ---- virions outside
  for (const v of S.virions) {
    const p = polar(v.a, v.d * (v.state === 'bound' ? membraneR(v.a, t) + 0.05 : 1));
    v._x = p.x; v._y = p.y;
    v.rot += fdt * 0.6;
    const r = 9;
    ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(v.rot);
    ctx.strokeStyle = '#ff9aa9'; ctx.lineWidth = 1.5;
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6; ctx.beginPath(); ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r); ctx.lineTo(Math.cos(a) * (r + 5), Math.sin(a) * (r + 5)); ctx.stroke();
      ctx.beginPath(); ctx.arc(Math.cos(a) * (r + 6), Math.sin(a) * (r + 6), 1.6, 0, TAU); ctx.fillStyle = '#ff9aa9'; ctx.fill();
    }
    drawHex(0, 0, r, 0);
    ctx.fillStyle = v.state === 'bound' ? `rgba(255,60,90,${0.7 + 0.3 * Math.sin(t * 12)})` : '#c2334d'; ctx.fill();
    ctx.strokeStyle = '#ffd0d8'; ctx.lineWidth = 1; ctx.stroke();
    ctx.restore();
    UI.hits.push({ x: p.x, y: p.y, r: 16, kind: 'virion', obj: v, tip: `<b>Virion</b> — ${v.state === 'bound' ? '<span style="color:#ff5d73">bound to your membrane, fusing!</span>' : 'approaching.'}<br>Click to block fusion (8 ATP).` });
  }

  // ---- particles
  spawnFlow(UI.flux || {}, fdt * (UI.paused ? 0 : UI.speed));
  for (const p of particles) {
    p.x += p.vx * fdt; p.y += p.vy * fdt; p.life -= fdt;
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    ctx.fillStyle = p.color;
    if (p.shape === 'hex') { drawHex(p.x, p.y, p.r + 1); ctx.fill(); }
    else if (p.shape === 'tri') { ctx.beginPath(); ctx.moveTo(p.x, p.y - p.r); ctx.lineTo(p.x + p.r, p.y + p.r); ctx.lineTo(p.x - p.r, p.y + p.r); ctx.fill(); }
    else { ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill(); }
  }
  ctx.globalAlpha = 1;
  for (let i = particles.length - 1; i >= 0; i--) if (particles[i].life <= 0) particles.splice(i, 1);

  // ---- hover highlight
  if (UI.hover) {
    ctx.beginPath(); ctx.arc(UI.hover.x, UI.hover.y, UI.hover.r + 2, 0, TAU);
    ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 1; ctx.stroke();
  }
}

/* =====================================================================
   UI (DOM)
   ===================================================================== */
function buildStaticUI() {
  $('#res-list').innerHTML = RES.map((r) => `
    <div class="res" data-tip="${esc(`<b>${r.name}</b><span class='bio'>${r.tip}</span>`)}">
      <div class="res-top"><span class="res-name"><i style="color:${r.color}">${r.icon}</i>${r.name}</span>
      <span><span class="res-val" id="rv-${r.id}">0</span><span class="res-rate" id="rr-${r.id}"></span></span></div>
      <div class="bar"><div id="rb-${r.id}" style="background:${r.color}"></div></div>
    </div>`).join('');
}

function renderBuildTab() {
  const vis = STRUCTS.filter((d) => !d.unlock || d.unlock(S));
  $('#tab-build').innerHTML = vis.map((d) => `
    <button class="card" data-buy="${d.id}" data-tip="${esc(`<b>${d.name}</b><span class='bio'>${d.bio}</span>`)}">
      <div class="card-top"><span class="card-name">${d.name}</span><span class="card-count" id="bc-${d.id}">${S.b[d.id]}</span></div>
      <div class="card-eff">${d.eff}</div>
      <div class="card-cost" id="bk-${d.id}"></div>
    </button>`).join('') + (vis.length < STRUCTS.length ? `<div class="muted">More structures unlock as your cell develops…</div>` : '');

  const enz = ENZ.filter((d) => !d.unlock || d.unlock(S));
  const cats = [...new Set(enz.map((e) => e.cat))];
  $('#tab-enzymes').innerHTML = cats.map((c) => `<div class="section-title">${c}</div>` + enz.filter((e) => e.cat === c).map((d) => `
    <button class="card" data-enz="${d.id}" data-tip="${esc(`<b>${d.name}</b><span class='bio'>${d.bio}</span>`)}">
      <div class="card-top"><span class="card-name">${d.name}</span><span class="card-count" id="ec-${d.id}">Lv ${S.e[d.id]}/${d.max}</span></div>
      <div class="card-eff">${d.eff}</div>
      <div class="card-cost" id="ek-${d.id}"></div>
    </button>`).join('')).join('') + (enz.length < ENZ.length ? `<div class="muted">New enzymes are discovered as your cell meets new challenges…</div>` : '');

  $('#tab-evolve').innerHTML = `
    <div class="muted" style="margin-bottom:8px">Gene Points come from cell divisions, lucky mutations and your growing colony. Evolution upgrades are <b>permanent</b> — they persist when a cell dies and a new lineage begins.</div>
    <div class="muted" style="margin-bottom:8px">Lineages: ${S.meta.lineages} · Best generation: ${S.meta.bestGen} · Total divisions: ${S.meta.totalDivs}</div>` +
    EVO.map((d) => `
    <button class="card" data-evo="${d.id}">
      <div class="card-top"><span class="card-name">${d.name}</span><span class="card-count" id="vc-${d.id}">Lv ${S.meta.evo[d.id]}/${d.max}</span></div>
      <div class="card-eff">${d.eff}</div>
      <div class="card-cost" id="vk-${d.id}"></div>
    </button>`).join('');

  renderProcessTab();
  UI.dirtyBuild = false;
  updateCards();
}

const PROCS = [
  { id: 'glycolysis', name: 'Glycolysis', eq: 'glucose → 2 pyruvate + 2 ATP', fixed: true, flux: 'glycolysis', unit: 'glucose/s',
    bio: 'Ten enzymes in the cytosol. Ancient, fast, and works without oxygen.' },
  { id: 'respiration', name: 'Oxidative phosphorylation', eq: 'pyruvate + 3 O₂ → ~14 ATP', flux: 'respiration', unit: 'pyruvate/s',
    bio: 'Krebs cycle + electron transport chain inside mitochondria. Switching it off stops ROS but starves you of ATP.' },
  { id: 'fermentation', name: 'Lactate fermentation', eq: 'pyruvate → lactate (regenerates NAD⁺)', fixed: true, flux: 'fermentation', unit: 'pyruvate/s',
    bio: 'Kicks in automatically when pyruvate piles up. Lactate is exported slowly — too much acidifies the cell.' },
  { id: 'aaImport', name: 'Amino-acid import', eq: 'aa(out) + 0.5 ATP → aa(in)', flux: 'aaIn', unit: 'aa/s',
    bio: 'Driven by the sodium gradient that the Na⁺/K⁺-ATPase maintains.' },
  { id: 'translation', name: 'Translation', eq: 'amino acid + 2 ATP → protein', flux: 'translation', unit: 'protein/s',
    bio: 'Ribosomes read mRNA; each peptide bond costs ~4 high-energy phosphate bonds.' },
  { id: 'nucSynth', name: 'Nucleotide synthesis', eq: '½ glucose + ½ aa + 3 ATP → nucleotide', flux: 'nuc', unit: 'nuc/s',
    bio: 'Pentose phosphate pathway (ribose) + amino acids (glutamine, glycine, aspartate) for the bases.' },
  { id: 'lipidSynth', name: 'Lipid synthesis', eq: '2 pyruvate + 2 ATP → lipid', flux: 'lipid', unit: 'lipid/s',
    bio: 'Pyruvate → acetyl-CoA → malonyl-CoA → fatty acids → phospholipids.' },
  { id: 'upkeep', name: 'Homeostasis (upkeep)', eq: 'ATP → ion gradients, cytoskeleton', fixed: true, flux: 'upkeep', unit: 'ATP/s',
    bio: 'The Na⁺/K⁺ pump alone uses up to a third of a typical cell’s ATP.' },
];
function renderProcessTab() {
  $('#tab-process').innerHTML = `<div class="muted" style="margin-bottom:8px">Toggle pathways to redirect your metabolism. Switch off what you don’t need to save ATP and precursors.</div>` +
    PROCS.map((p) => `
    <div class="proc" data-tip="${esc(`<b>${p.name}</b><span class='bio'>${p.bio}</span>`)}">
      <div class="proc-top"><b>${p.name}</b>
        <button class="switch ${p.fixed ? 'on locked' : (S.tog[p.id] ? 'on' : '')}" ${p.fixed ? '' : `data-tog="${p.id}"`}></button></div>
      <div class="proc-eq">${p.eq}</div>
      <div class="proc-flux" id="pf-${p.id}"></div>
    </div>`).join('');
}

function updateCards() {
  for (const d of STRUCTS) {
    const el = $(`[data-buy="${d.id}"]`); if (!el) continue;
    const c = structCost(d);
    el.classList.toggle('cant', !canAfford(c));
    $(`#bc-${d.id}`).textContent = S.b[d.id];
    $(`#bk-${d.id}`).innerHTML = costHTML(c);
  }
  for (const d of ENZ) {
    const el = $(`[data-enz="${d.id}"]`); if (!el) continue;
    const maxed = S.e[d.id] >= d.max;
    const c = enzCost(d);
    el.classList.toggle('maxed', maxed);
    el.classList.toggle('cant', !maxed && !canAfford(c));
    $(`#ec-${d.id}`).textContent = `Lv ${S.e[d.id]}/${d.max}`;
    $(`#ek-${d.id}`).innerHTML = maxed ? '<span class="c ok">Max level</span>' : costHTML(c);
  }
  for (const d of EVO) {
    const el = $(`[data-evo="${d.id}"]`); if (!el) continue;
    const maxed = S.meta.evo[d.id] >= d.max;
    const c = evoCost(d);
    el.classList.toggle('maxed', maxed);
    el.classList.toggle('cant', !maxed && S.meta.gp < c);
    $(`#vc-${d.id}`).textContent = `Lv ${S.meta.evo[d.id]}/${d.max}`;
    $(`#vk-${d.id}`).innerHTML = maxed ? '<span class="c ok">Max level</span>' : `<span class="c ${S.meta.gp >= c ? 'ok' : 'no'}">🧬 ${c} GP</span>`;
  }
  const F = UI.flux || {};
  for (const p of PROCS) {
    const el = $(`#pf-${p.id}`); if (!el) continue;
    const v = F[p.flux] || 0;
    const off = !p.fixed && !S.tog[p.id];
    el.textContent = off ? 'Switched off' : `Flux: ${v.toFixed(2)} ${p.unit}`;
  }
}

function updateUI() {
  const r = S.res;
  // rates (smoothed, per real second of sim)
  for (const res of RES) {
    $(`#rv-${res.id}`).textContent = `${fmt(r[res.id])} / ${fmt(capOf(res.id))}`;
    $(`#rb-${res.id}`).style.width = (100 * r[res.id] / capOf(res.id)) + '%';
    const rate = UI.rates[res.id] || 0;
    const el = $(`#rr-${res.id}`);
    el.textContent = Math.abs(rate) < 0.05 ? '' : (rate > 0 ? '+' : '') + rate.toFixed(1) + '/s';
    el.className = 'res-rate ' + (rate > 0.05 ? 'pos' : rate < -0.05 ? 'neg' : '');
  }

  const tol = mutTolerance();
  const vit = [
    ['Membrane integrity', Math.round(S.membrane) + '%', S.membrane < 30 ? 'danger' : S.membrane < 60 ? 'warn' : '', 'Damaged by viruses, osmotic shock and lactic acidosis. Repaired automatically using lipids.'],
    ['DNA lesions', S.lesions.length, S.lesions.length > 3 ? 'danger' : S.lesions.length ? 'warn' : '', 'Unrepaired lesions turn into mutations. Click them in the nucleus or research repair enzymes.'],
    ['Mutations', `${S.mutations} / ${tol}`, S.mutations >= tol - 2 ? 'danger' : S.mutations ? 'warn' : '', `Each mutation −3% efficiency. At ${tol}, p53 triggers apoptosis.`],
    ['Viral genomes', `${S.infections.length} / 8`, S.infections.length >= 4 ? 'danger' : S.infections.length ? 'warn' : '', 'Viruses steal amino acids, nucleotides and ATP. At 8 the cell lyses.'],
    ['Lactate', fmt(S.lactate), S.lactate > 60 ? 'danger' : S.lactate > 35 ? 'warn' : '', 'Produced by fermentation when O₂ is short. Above 60 it acidifies the cell and damages the membrane.'],
    ['ROS pressure', (S.ros * 100).toFixed(0) + '%', '', 'Reactive oxygen species leaking from mitochondria. At 100% an oxidative DNA lesion forms. Peroxisomes and SOD reduce it.'],
  ];
  if (S.misfolded > 0.5) vit.push(['Misfolded protein', fmt(S.misfolded), S.misfolded > 40 ? 'danger' : 'warn', 'Aggregates from heat shock. Proteasomes degrade them; chaperones refold them.']);
  if (S.atpZeroT > 0.5) vit.push(['ENERGY CRISIS', `${Math.ceil(20 - S.atpZeroT)} s`, 'danger', 'ATP is exhausted! Restore production or the cell dies.']);
  $('#vitals').innerHTML = vit.map(([n, v, c, tip]) => `<div class="vital ${c}" data-tip="${esc(`<b>${n}</b><span class='bio'>${tip}</span>`)}"><span>${n}</span><b>${v}</b></div>`).join('');

  const envG = S.env.glucose * (activeEvent('famine') ? 0.25 : 1);
  const envO = S.env.o2 * (activeEvent('hypoxia') ? 0.15 : 1);
  let env = `<div class="vital"><span>Outside glucose</span><b>${Math.round(envG * 100)}%</b></div><div class="vital"><span>Outside O₂</span><b>${Math.round(envO * 100)}%</b></div>`;
  const tags = [];
  for (const e of S.events) tags.push(`<span class="env-tag ${EVENTS[e.id].bad ? 'bad' : 'good'}">${EVENTS[e.id].name} ${Math.ceil(e.t)}s</span>`);
  if (S.buffs.insulin > 0) tags.push(`<span class="env-tag good">Insulin ${Math.ceil(S.buffs.insulin)}s</span>`);
  if (S.buffs.adrenaline > 0) tags.push(`<span class="env-tag good">cAMP/PKA ${Math.ceil(S.buffs.adrenaline)}s</span>`);
  if (S.buffs.antiviral > 0) tags.push(`<span class="env-tag good">Antiviral state ${Math.ceil(S.buffs.antiviral)}s</span>`);
  if (S.virions.length) tags.push(`<span class="env-tag bad">${S.virions.length} virion${S.virions.length > 1 ? 's' : ''} nearby</span>`);
  env += tags.join('');
  $('#envbox').innerHTML = env;

  // top
  $('#ts-gen').textContent = S.gen;
  $('#ts-colony').textContent = S.colony;
  $('#ts-gp').textContent = fmt(S.meta.gp);
  $('#ts-time').textContent = fmtTime(S.time);

  // cell cycle
  const C = S.cycle, N = cycleNeeds();
  const phases = ['G1', 'S', 'G2', 'M'];
  const ci = phases.indexOf(C.phase);
  $('#cycle-phases').innerHTML = phases.map((p, i) => `<div class="ph ${i === ci ? 'cur' : i < ci ? 'done' : ''}">${p}</div>`).join('');
  $('#cycle-bar').style.width = (C.prog * 100) + '%';
  $('#cycle-bar').style.background = C.wait ? '#ffb454' : '#5fe0c4';
  $('#cycle-status').textContent = C.wait || { G1: 'Growing', S: 'Replicating DNA', G2: 'Preparing for mitosis', M: 'Dividing' }[C.phase];
  let req = '';
  const R = (ok, txt) => `<span class="req ${ok ? 'ok' : 'no'}">${txt}</span>`;
  if (C.phase === 'G1') req = R(C.prog >= 1, `Grow (${Math.round(C.prog * 100)}%)`) + R(C.mitogen, 'Mitogen signal (relay an EGF cascade)') + R(S.res.protein >= N.protein, `Protein ≥ ${N.protein}`);
  else if (C.phase === 'S') req = R(true, `Copying genome: ${fmt(C.spent)} / ${N.nuc} nucleotides`) + R(S.res.nuc > 0.5, 'Nucleotide supply');
  else if (C.phase === 'G2') req = R(S.lesions.length <= N.maxLesions, `DNA damage checkpoint: ≤ ${N.maxLesions} lesions (now ${S.lesions.length})`);
  else req = R(S.res.lipid > 1, `Lipids for membranes (${N.lipid} total)`) + R(S.res.atp > 10, `ATP for the spindle (${N.atp} total)`);
  $('#cycle-req').innerHTML = req;

  // signal slots
  $('#sig-slots').textContent = `${S.cascades.length}/${signalSlots()} receptors busy`;
  if (UI.cascadeDirty) renderCascades();
  else updateCascadeTimers();

  if (UI.objDirty) renderObjective();
  if (UI.dirtyBuild) renderBuildTab(); else updateCards();
  if (UI.logDirty) renderLog();

  $('#paused-overlay').classList.toggle('hidden', !UI.paused || !!S.dead);
}

function renderCascades() {
  UI.cascadeDirty = false;
  const box = $('#cascades');
  if (!S.cascades.length) { box.innerHTML = '<div class="muted">No ligands bound. Receptors on the membrane catch passing signals (▲).</div>'; return; }
  box.innerHTML = S.cascades.map((c) => {
    const sg = SIGNALS[c.type];
    const steps = sg.steps.map((s, i) => `<span class="st ${i < c.idx ? 'done' : i === c.idx ? 'next' : ''}">${s}</span>`).join('<span class="arr">→</span>');
    return `<div class="cascade" data-tip="${esc(`<b>${sg.name}</b><br>${sg.effect}<span class='bio'>${sg.bio}</span>`)}">
      <div class="cascade-top"><span class="cascade-name" style="color:${sg.color}">${sg.name}</span>
      <button class="btn primary" data-casc="${c.id}">Phosphorylate (2 ATP)</button></div>
      <div class="cascade-steps">${steps}</div>
      <div class="timer"><div data-ct="${c.id}" style="width:${100 * c.t / c.max}%"></div></div></div>`;
  }).join('');
}
function updateCascadeTimers() {
  for (const c of S.cascades) { const el = document.querySelector(`[data-ct="${c.id}"]`); if (el) el.style.width = (100 * c.t / c.max) + '%'; }
}
function renderObjective() {
  UI.objDirty = false;
  const o = OBJECTIVES[S.objective];
  $('#objective').innerHTML = o
    ? `<div class="ob-title">Objective ${S.objective + 1}/${OBJECTIVES.length}</div><div class="ob-text">${o.text}</div><div class="ob-hint">${o.hint}</div>`
    : `<div class="ob-title">Free play</div><div class="ob-text">All objectives complete. Grow the biggest colony you can!</div>`;
}
function renderLog() {
  UI.logDirty = false;
  $('#log').innerHTML = S.log.map((e) => `<div class="entry ${e.cls}"><span class="t">${fmtTime(e.t)}</span>${e.msg}</div>`).join('');
}

/* ---------- events / input ---------- */
document.addEventListener('click', (ev) => {
  const t = ev.target.closest('[data-buy],[data-enz],[data-evo],[data-tog],[data-casc],[data-tab]');
  if (!t || !S) return;
  if (t.dataset.buy) buyStruct(t.dataset.buy);
  else if (t.dataset.enz) buyEnz(t.dataset.enz);
  else if (t.dataset.evo) buyEvo(t.dataset.evo);
  else if (t.dataset.tog) { S.tog[t.dataset.tog] = !S.tog[t.dataset.tog]; t.classList.toggle('on', S.tog[t.dataset.tog]); }
  else if (t.dataset.casc) { const c = S.cascades.find((x) => String(x.id) === t.dataset.casc); if (c && !S.dead) advanceCascade(c); }
  else if (t.dataset.tab) {
    UI.tab = t.dataset.tab;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b === t));
    document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.id === 'tab-' + UI.tab));
  }
  updateCards();
});

function canvasHit(ev) {
  const rect = cv.getBoundingClientRect();
  const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
  let best = null, bd = Infinity, lowBest = null;
  for (const h of UI.hits || []) {
    const d = Math.hypot(h.x - x, h.y - y);
    if (d <= h.r) {
      if (h.low) { lowBest = h; continue; }
      const score = d - (h.kind ? 100 : 0); // clickable things win
      if (score < bd) { bd = score; best = h; }
    }
  }
  return best || lowBest;
}
cv.addEventListener('click', (ev) => {
  if (S.dead || UI.paused) return;
  const h = canvasHit(ev);
  if (!h || !h.kind) return;
  if (h.kind === 'virion') clickVirion(h.obj);
  else if (h.kind === 'infection') clickInfection(h.obj);
  else if (h.kind === 'lesion') repairLesion(h.obj);
});
cv.addEventListener('mousemove', (ev) => {
  const h = canvasHit(ev);
  UI.hover = h && !h.low ? h : null;
  cv.style.cursor = h && h.kind ? 'pointer' : 'crosshair';
  if (h) showTip(h.tip, ev.clientX, ev.clientY); else hideTip();
});
cv.addEventListener('mouseleave', () => { UI.hover = null; hideTip(); });

const tipEl = $('#tooltip');
function showTip(html, x, y) {
  tipEl.innerHTML = html; tipEl.classList.remove('hidden');
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  let tx = x + 14, ty = y + 14;
  if (tx + w > window.innerWidth - 8) tx = x - w - 14;
  if (ty + h > window.innerHeight - 8) ty = y - h - 14;
  tipEl.style.left = Math.max(4, tx) + 'px'; tipEl.style.top = Math.max(4, ty) + 'px';
}
function hideTip() { tipEl.classList.add('hidden'); }
document.addEventListener('mousemove', (ev) => {
  if (ev.target === cv) return;
  const t = ev.target.closest('[data-tip]');
  if (t) showTip(t.dataset.tip, ev.clientX, ev.clientY); else hideTip();
});

$('#btn-pause').onclick = togglePause;
function togglePause() { UI.paused = !UI.paused; $('#btn-pause').textContent = UI.paused ? '▶' : '⏸'; }
$('#btn-speed').onclick = () => { UI.speed = UI.speed === 1 ? 2 : UI.speed === 2 ? 4 : 1; $('#btn-speed').textContent = UI.speed + '×'; };
$('#btn-save').onclick = () => { save(); banner('Game saved', true, 1.5); };
$('#btn-help').onclick = showHelp;
$('#btn-reset').onclick = () => {
  showModal(`<h2>Wipe all progress?</h2><p>This deletes your cell, your Gene Points and all evolution upgrades.</p>
    <div class="actions"><button class="btn" id="m-cancel">Cancel</button><button class="btn danger" id="m-wipe">Wipe everything</button></div>`);
  $('#m-cancel').onclick = closeModal;
  $('#m-wipe').onclick = () => { localStorage.removeItem(SAVE_KEY); S = newRun(freshMeta()); afterLoad(); closeModal(); intro(); };
};
document.addEventListener('keydown', (ev) => {
  if (ev.code === 'Space' && ev.target === document.body) { ev.preventDefault(); togglePause(); }
});

/* ---------- modal ---------- */
function showModal(html) { $('#modal-card').innerHTML = html; $('#modal').classList.remove('hidden'); UI.modal = true; }
function closeModal() { $('#modal').classList.add('hidden'); UI.modal = false; }

function showHelp() {
  showModal(`<h2>How to be a cell</h2>
  <ul>
    <li><b>Energy:</b> GLUT transporters import glucose. Glycolysis splits it into pyruvate (+2 ATP); mitochondria burn pyruvate with O₂ for ~14 ATP more. No O₂? Pyruvate ferments to lactate.</li>
    <li><b>Building:</b> Ribosomes turn amino acids into protein — the material for every structure. Lipids (from pyruvate) build membranes; nucleotides make ribosomes and DNA.</li>
    <li><b>Signalling:</b> Ligands (▲) drift in and bind receptors. Click <i>Phosphorylate</i> to push the signal down the kinase cascade before it decays. EGF lets you divide; insulin, adrenaline and interferon give buffs.</li>
    <li><b>DNA repair:</b> ROS from mitochondria, UV and replication errors damage DNA. Click lesions in the nucleus or research repair enzymes. Unrepaired lesions become mutations; too many and p53 triggers apoptosis.</li>
    <li><b>Defence:</b> Click virions to block fusion; click viral RNA inside to degrade it. Lysosomes, RIG-I, IFITM and interferon defend automatically.</li>
    <li><b>Replication:</b> G1 (grow + mitogen) → S (copy DNA with nucleotides) → G2 (damage checkpoint) → M (lipids + ATP). Each division earns 🧬 Gene Points and grows your colony.</li>
    <li><b>Evolution:</b> GP buys permanent upgrades. When a cell dies, a new lineage starts — keeping your evolution.</li>
  </ul>
  <p class="muted">Hover over anything for biology notes. Space pauses. Progress auto-saves.</p>
  <div class="actions"><button class="btn primary" id="m-ok">Got it</button></div>`);
  $('#m-ok').onclick = closeModal;
}
function intro() {
  showModal(`<h2>You are a cell.</h2>
  <p>Floating in extracellular fluid, you must keep the chemistry of life running: import nutrients, make ATP, build proteins, read signals from your neighbours, guard your genome, fight off viruses — and, when the time is right, divide.</p>
  <p class="muted">Tip: follow the objective in the top-right corner. Hover over anything to learn the biology behind it.</p>
  <div class="actions"><button class="btn" id="m-help">How to play</button><button class="btn primary" id="m-go">Begin life</button></div>`);
  $('#m-go').onclick = closeModal;
  $('#m-help').onclick = showHelp;
}
function showDeath() {
  const d = S.dead;
  showModal(`<h2 class="dead">☠ ${d.cause}</h2>
  <p>${d.text}</p>
  <ul>
    <li>Survived ${fmtTime(S.time)} and reached generation <b>${S.gen}</b></li>
    <li>Colony size: ${S.colony} cells</li>
    <li>Legacy Gene Points: +${d.legacy}</li>
    <li>Total Gene Points available: <b>${fmt(S.meta.gp)}</b></li>
  </ul>
  <p class="muted">A sibling cell carries your evolved genome forward. Spend Gene Points in the Evolution tab to adapt.</p>
  <div class="actions"><button class="btn primary" id="m-new">Begin a new lineage</button></div>`);
  $('#m-new').onclick = () => {
    const meta = S.meta; meta.lineages++;
    const keepObj = S.objective;
    S = newRun(meta); S.objective = keepObj;
    afterLoad(); closeModal();
    log('A new lineage begins, carrying the evolved genome of its ancestors.', 'good');
    UI.tab = 'evolve';
    document.querySelector('[data-tab="evolve"]').click();
  };
}

/* ---------- save / load ---------- */
function save() {
  try {
    const copy = JSON.parse(JSON.stringify(S, (k, v) => (k.startsWith('_') ? undefined : v)));
    localStorage.setItem(SAVE_KEY, JSON.stringify(copy));
  } catch (e) { /* storage unavailable */ }
}
function load() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    // merge with a fresh state so new fields get defaults
    const base = newRun(Object.assign(freshMeta(), data.meta, { evo: Object.assign(freshMeta().evo, data.meta?.evo) }));
    for (const k of Object.keys(base)) {
      if (k === 'meta') continue;
      if (data[k] === undefined) continue;
      if (base[k] && typeof base[k] === 'object' && !Array.isArray(base[k])) base[k] = Object.assign(base[k], data[k]);
      else base[k] = data[k];
    }
    return base;
  } catch (e) { return null; }
}
function afterLoad() {
  UI.dirtyBuild = true; UI.cascadeDirty = true; UI.objDirty = true; UI.logDirty = true;
  for (const r of RES) UI.lastRes[r.id] = S.res[r.id];
  UI.rates = {};
}

/* =====================================================================
   MAIN LOOP
   ===================================================================== */
const TICK = 0.1;
let acc = 0, uiAcc = 0, rateAcc = 0, saveAcc = 0, lastT = performance.now();
function frame(now) {
  let dt = Math.min(0.25, (now - lastT) / 1000);
  lastT = now;
  const running = !UI.paused && !UI.modal && !S.dead;
  if (running) {
    acc += dt * UI.speed;
    while (acc >= TICK) { step(TICK); acc -= TICK; }
    rateAcc += dt;
    if (rateAcc >= 1) {
      for (const r of RES) {
        const d = (S.res[r.id] - UI.lastRes[r.id]) / (rateAcc * UI.speed);
        UI.rates[r.id] = UI.rates[r.id] == null ? d : UI.rates[r.id] * 0.5 + d * 0.5;
        UI.lastRes[r.id] = S.res[r.id];
      }
      rateAcc = 0;
    }
    saveAcc += dt;
    if (saveAcc > 15) { save(); saveAcc = 0; }
  }
  if (bannerTimer > 0) { bannerTimer -= dt; $('#banner').classList.toggle('hidden', bannerTimer <= 0); }
  uiAcc += dt;
  if (uiAcc > 0.2) { updateUI(); uiAcc = 0; }
  render();
  requestAnimationFrame(frame);
}

// boot
buildStaticUI();
S = load();
const isNew = !S;
if (!S) {
  S = newRun(freshMeta());
  log('Life begins. Your membrane is intact, your genome pristine.', 'good');
}
afterLoad();
if (S.dead) showDeath();
else if (isNew) intro();
window.addEventListener('beforeunload', save);
requestAnimationFrame(frame);

// expose for debugging
window.CYTOS = { get S() { return S; }, step, triggerEvent, advanceCascade, repairLesion, clickVirion, clickInfection, buyStruct, buyEnz, buyEvo, structCost, enzCost, canAfford };
