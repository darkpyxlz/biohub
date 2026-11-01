# Cytos — run a living cell

An incremental / idle biology game. **You are the cell.** Keep the chemistry of life running: import nutrients, make ATP, build proteins, relay signals, guard your genome, fight off viruses, and divide.

**Play:** open `index.html` in a browser. There's no build step and nothing to install. It also works on GitHub Pages.

## Cellular processes

| System | What you do |
|---|---|
| **Respiration** | GLUT transporters import glucose → glycolysis (+2 ATP, pyruvate) → mitochondria burn pyruvate with O₂ (~14 ATP). During hypoxia, pyruvate is fermented to lactate, and too much lactate acidifies the cell. |
| **Biosynthesis** | Ribosomes translate amino acids into protein. The pentose phosphate pathway makes nucleotides, and fatty-acid synthesis turns pyruvate into lipids. You can switch each pathway on or off in the *Processes* tab. |
| **Signalling** | Ligands (EGF, insulin, adrenaline, interferon) bind your receptors. Click *Phosphorylate* to push each signal down its real kinase cascade (e.g. EGFR → Ras → Raf → MEK → ERK) before it decays. |
| **DNA repair** | ROS from mitochondria, UV and replication errors cause lesions. Click them in the nucleus, or research BER / NER / MMR / HR. Lesions left unrepaired become mutations, and too many trigger p53 apoptosis. |
| **Defence** | Click virions to block fusion, and click viral RNA inside the cell to degrade it. Lysosomes, RIG-I, IFITM and interferon defend automatically. |
| **Replication** | Cell cycle G1 (grow + mitogen) → S (copy DNA) → G2 (damage checkpoint) → M (mitosis). Each division grows your colony and earns 🧬 Gene Points. |
| **Evolution** | Gene Points buy permanent upgrades that survive the death of a cell. When a cell dies, a new lineage begins. |

Random events include UV bursts, hypoxia, famine, heat shock (misfolded proteins), osmotic shock, viral waves and nutrient blooms. Hover over anything in the game for biology notes.

Progress auto-saves to `localStorage`. Press Space to pause.

## Files
- `index.html` — layout
- `css/style.css` — styling
- `js/game.js` — simulation, canvas rendering and UI
