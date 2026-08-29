'use strict';

/* =========================================================
   STATE & PERSISTENCE
   ========================================================= */
const STORAGE_KEY = 'kartenrunde_groups_v1';

let state = {
  groups: [],
  currentGroupId: null
};

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) state.groups = JSON.parse(raw);
  } catch (e) {
    console.error('Konnte gespeicherte Daten nicht laden:', e);
    state.groups = [];
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.groups));
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function getCurrentGroup() {
  return state.groups.find(g => g.id === state.currentGroupId) || null;
}

/* =========================================================
   SCORING LOGIC — SCHAFKOPF
   (Grundtarif + Schneider/Schwarz-Bonus) × Kontra/Re × Tout
   ========================================================= */
const SCHAFKOPF_GRUNDTARIF = { sauspiel: 2, solo: 3 };
const SOLO_ART_LABEL = { solo: 'Solo', wenz: 'Wenz', geier: 'Geier', farbgeier: 'Farbgeier', bettel: 'Bettel' };
const SIE_WERT = 15; // fester Wert pro Gegenspieler, unverlierbares Solo Tout

// Baut ein Rundenergebnis (deltas je Spielerindex) für Schafkopf
function buildSchafkopfRound(cfg, playerCount) {
  const deltas = new Array(playerCount).fill(0);

  // Ramsch: eigenständig, kein Kontra/Re/Tout, kein Schneider/Schwarz-Bonus.
  // Verlierer = meiste Augen (bei Gleichstand: meiste Stiche), zahlt an die anderen 3.
  if (cfg.spieltyp === 'ramsch') {
    const wert = cfg.ramschWert || 2;
    deltas[cfg.verlierer] -= 3 * wert;
    for (let i = 0; i < playerCount; i++) {
      if (i !== cfg.verlierer) deltas[i] += wert;
    }
    return { deltas, desc: 'Ramsch', detail: `${wert} Punkte/Spieler` };
  }

  const soloTyp = cfg.spieltyp === 'solo';
  const label = soloTyp ? SOLO_ART_LABEL[cfg.soloArt] : 'Sauspiel';

  // Sie: unverlierbares Solo Tout, fester Wert, keine weitere Rechnung
  if (soloTyp && cfg.sie) {
    deltas[cfg.spieler] += 2 * SIE_WERT;
    for (let i = 0; i < playerCount; i++) {
      if (i !== cfg.spieler) deltas[i] -= SIE_WERT;
    }
    return {
      deltas,
      desc: `${label} — Sie`,
      detail: `${SIE_WERT} Punkte/Gegner (fester Wert, unverlierbar)`
    };
  }

  const grundtarif = SCHAFKOPF_GRUNDTARIF[cfg.spieltyp];
  const isBettel = soloTyp && cfg.soloArt === 'bettel';
  const gewonnen = isBettel ? cfg.bettelGewonnen : cfg.augen >= 61;

  // Schneider/Schwarz-Bonus — entfällt bei Tout und beim Bettel (keine Trümpfe/Laufende)
  let bonus = 0;
  let bonusLabel = '';
  if (!cfg.tout && !isBettel) {
    if (cfg.augen >= 91 || cfg.augen <= 30) { bonus += 1; bonusLabel = 'Schneider'; }
    if (cfg.augen === 120 || cfg.augen === 0) { bonus += 1; bonusLabel = 'Schwarz'; }
  }

  let punkte = grundtarif + bonus;

  // Kontra/Re
  let kontraFaktor = 1;
  if (cfg.kontra) kontraFaktor = 2;
  if (cfg.kontra && cfg.re) kontraFaktor = 4;
  punkte *= kontraFaktor;

  // Tout (nicht beim Bettel)
  const toutFaktor = (soloTyp && cfg.tout && !isBettel) ? 2 : 1;
  punkte *= toutFaktor;

  const signed = gewonnen ? punkte : -punkte;

  if (soloTyp) {
    deltas[cfg.spieler] += 2 * signed;
    for (let i = 0; i < playerCount; i++) {
      if (i !== cfg.spieler) deltas[i] -= signed;
    }
  } else {
    cfg.partei.forEach(i => deltas[i] += signed);
    for (let i = 0; i < playerCount; i++) {
      if (!cfg.partei.includes(i)) deltas[i] -= signed;
    }
  }

  const parts = [];
  parts.push(isBettel ? (gewonnen ? '0 Stiche' : 'mind. 1 Stich') : `${cfg.augen} Augen`);
  parts.push(`${punkte} Punkte${soloTyp ? '/Gegner' : ''}`);
  if (bonusLabel) parts.push(bonusLabel);
  if (cfg.kontra) parts.push(cfg.re ? 'Re' : 'Kontra');
  if (soloTyp && cfg.tout && !isBettel) parts.push('Tout');

  return {
    deltas,
    desc: `${label} — ${gewonnen ? 'gewonnen' : 'verloren'}`,
    detail: parts.join(' · ')
  };
}

/* =========================================================
   SCORING LOGIC — SKAT
   ========================================================= */
const SKAT_GRUNDWERTE = { karo: 9, herz: 10, pik: 11, kreuz: 12, grand: 24 };
const SKAT_NULLWERTE = { null: 23, nullhand: 35, nullouvert: 46, nullouverthand: 59 };
const SKAT_LABELS = {
  karo: 'Schellen (Karo)', herz: 'Herz', pik: 'Laub (Pik)', kreuz: 'Eichel (Kreuz)', grand: 'Grand',
  null: 'Null', nullhand: 'Null Hand', nullouvert: 'Null Ouvert', nullouverthand: 'Null Ouvert Hand'
};

function buildSkatRound(cfg, playerCount) {
  const deltas = new Array(playerCount).fill(0);
  let value, spielwert, gewonnen, detail;

  if (SKAT_NULLWERTE[cfg.farbe] !== undefined) {
    spielwert = SKAT_NULLWERTE[cfg.farbe];
    gewonnen = cfg.nullGewonnen;
    value = gewonnen ? spielwert : -(spielwert * 2);
    detail = `${spielwert} Punkte (fest) — ${gewonnen ? 'kein Stich gemacht' : 'Stich kassiert'}`;
  } else {
    const grundwert = SKAT_GRUNDWERTE[cfg.farbe];
    let mult = cfg.spitzen + 1; // "Spiel" zählt immer
    if (cfg.hand) mult += 1;
    if (cfg.augen >= 91 || cfg.augen <= 30) mult += 1; // Schneider
    if (cfg.schneiderAngesagt) mult += 1;
    if (cfg.augen === 120 || cfg.augen === 0) mult += 1; // Schwarz
    if (cfg.schwarzAngesagt) mult += 1;
    if (cfg.ouvert) mult += 1;
    spielwert = grundwert * mult;
    gewonnen = cfg.augen >= 61;
    value = gewonnen ? spielwert : -(spielwert * 2);
    detail = `${cfg.augen} Augen · Stufe ${mult} · ${spielwert} Punkte${gewonnen ? '' : ' (verloren = ×2)'}`;
  }

  deltas[cfg.alleinspieler] = value;
  const desc = `${SKAT_LABELS[cfg.farbe]} — ${gewonnen ? 'gewonnen' : 'verloren'}`;
  return { deltas, desc, detail };
}

/* =========================================================
   NAVIGATION
   ========================================================= */
function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById('view-' + name).classList.add('active');
}

document.querySelectorAll('[data-nav]').forEach(btn => {
  btn.addEventListener('click', () => {
    showView(btn.dataset.nav);
    if (btn.dataset.nav === 'groups') renderGroupsList();
  });
});

/* =========================================================
   VIEW: GRUPPENÜBERSICHT
   ========================================================= */
function renderGroupsList() {
  const list = document.getElementById('groups-list');
  const empty = document.getElementById('groups-empty');
  list.innerHTML = '';

  if (state.groups.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  state.groups.slice().reverse().forEach(g => {
    const card = document.createElement('div');
    card.className = 'group-card';
    const suit = g.game === 'schafkopf' ? '♣' : '♦';
    const totals = computeTotals(g);
    const leaderIdx = totals.indexOf(Math.max(...totals));
    card.innerHTML = `
      <div class="group-card-left">
        <span class="group-card-suit">${suit}</span>
        <div>
          <div class="group-card-name">${escapeHtml(g.name)}</div>
          <div class="group-card-meta">${g.game === 'schafkopf' ? 'Schafkopf' : 'Skat'} · ${g.players.length} Spieler · ${g.rounds.length} Runden</div>
        </div>
      </div>
      <div class="group-card-meta">${g.rounds.length ? '👑 ' + escapeHtml(g.players[leaderIdx]) : ''}</div>
    `;
    card.addEventListener('click', () => openGroup(g.id));
    list.appendChild(card);
  });
}

document.getElementById('btn-new-group').addEventListener('click', () => {
  resetNewGroupForm();
  showView('newgroup');
});

/* =========================================================
   VIEW: NEUE GRUPPE
   ========================================================= */
let newGroupGame = null;

function resetNewGroupForm() {
  newGroupGame = null;
  document.getElementById('input-group-name').value = '';
  document.querySelectorAll('.game-choice').forEach(b => b.classList.remove('selected'));
  document.getElementById('player-name-fields').classList.add('hidden');
  document.getElementById('player-name-fields').innerHTML = '';
  document.getElementById('btn-create-group').disabled = true;
}

document.querySelectorAll('.game-choice').forEach(btn => {
  btn.addEventListener('click', () => {
    newGroupGame = btn.dataset.game;
    document.querySelectorAll('.game-choice').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    renderPlayerNameFields();
    validateNewGroupForm();
  });
});

function renderPlayerNameFields() {
  const wrap = document.getElementById('player-name-fields');
  const count = newGroupGame === 'schafkopf' ? 4 : 3;
  wrap.classList.remove('hidden');
  wrap.innerHTML = '<p class="field-label">Spielernamen</p>' +
    Array.from({ length: count }, (_, i) => `
      <input type="text" class="text-input player-name-input" data-idx="${i}"
        placeholder="Spieler ${i + 1}" maxlength="20">
    `).join('');
  wrap.querySelectorAll('.player-name-input').forEach(inp => {
    inp.addEventListener('input', validateNewGroupForm);
  });
}

document.getElementById('input-group-name').addEventListener('input', validateNewGroupForm);

function validateNewGroupForm() {
  const name = document.getElementById('input-group-name').value.trim();
  const inputs = Array.from(document.querySelectorAll('.player-name-input'));
  const allFilled = newGroupGame && inputs.length > 0 && inputs.every(i => i.value.trim().length > 0);
  document.getElementById('btn-create-group').disabled = !(name.length > 0 && allFilled);
}

document.getElementById('btn-create-group').addEventListener('click', () => {
  const name = document.getElementById('input-group-name').value.trim();
  const players = Array.from(document.querySelectorAll('.player-name-input')).map(i => i.value.trim());
  const group = {
    id: uid(),
    name,
    game: newGroupGame,
    players,
    rounds: [],
    createdAt: Date.now()
  };
  state.groups.push(group);
  saveState();
  openGroup(group.id);
});

/* =========================================================
   VIEW: GRUPPE / SCOREBOARD
   ========================================================= */
function openGroup(id) {
  state.currentGroupId = id;
  showView('group');
  renderGroupView();
}

function computeTotals(group) {
  const totals = new Array(group.players.length).fill(0);
  group.rounds.forEach(r => r.deltas.forEach((d, i) => totals[i] += d));
  return totals;
}

function renderGroupView() {
  const g = getCurrentGroup();
  if (!g) return;
  document.getElementById('group-title').textContent = g.name;
  document.getElementById('group-subtitle').textContent =
    (g.game === 'schafkopf' ? 'Schafkopf' : 'Skat') + ' · ' + g.rounds.length + ' Runden';

  renderScoreTable(g);
  renderRoundHistory(g);

  document.getElementById('btn-undo-round').disabled = g.rounds.length === 0;
}

function renderScoreTable(g) {
  const table = document.getElementById('score-table');
  const totals = computeTotals(g);

  let head = '<thead><tr><th></th>' + g.players.map(p => `<th>${escapeHtml(p)}</th>`).join('') + '</tr></thead>';

  let body = '<tbody>';
  if (g.rounds.length === 0) {
    body += `<tr><td class="rnum" colspan="${g.players.length + 1}" style="padding:18px 0;">Noch keine Runde gespielt</td></tr>`;
  } else {
    g.rounds.forEach((r, idx) => {
      body += `<tr><td class="rnum">${idx + 1}</td>` +
        r.deltas.map(d => `<td class="${d > 0 ? 'pos' : d < 0 ? 'neg' : ''}">${d > 0 ? '+' : ''}${d}</td>`).join('') +
        '</tr>';
    });
  }
  body += '</tbody>';

  let foot = '<tfoot><tr><td class="label">Gesamt</td>' +
    totals.map(t => `<td class="${t > 0 ? 'pos' : t < 0 ? 'neg' : ''}">${t > 0 ? '+' : ''}${t}</td>`).join('') +
    '</tr></tfoot>';

  table.innerHTML = head + body + foot;
}

function renderRoundHistory(g) {
  const wrap = document.getElementById('round-history');
  if (g.rounds.length === 0) {
    wrap.innerHTML = '<p class="no-rounds">Hier erscheint der Verlauf, sobald ihr die erste Runde eintragt.</p>';
    return;
  }
  wrap.innerHTML = g.rounds.slice().reverse().map((r, revIdx) => {
    const idx = g.rounds.length - revIdx;
    return `
      <div class="round-entry">
        <div>
          <div class="re-desc">#${idx} — ${escapeHtml(r.desc)}</div>
          <div class="re-detail">${escapeHtml(r.detail)}</div>
        </div>
      </div>`;
  }).join('');
}

document.getElementById('btn-delete-group').addEventListener('click', () => {
  const g = getCurrentGroup();
  if (!g) return;
  if (!confirm(`Gruppe "${g.name}" wirklich löschen? Das kann nicht rückgängig gemacht werden.`)) return;
  state.groups = state.groups.filter(x => x.id !== g.id);
  saveState();
  showView('groups');
  renderGroupsList();
});

document.getElementById('btn-undo-round').addEventListener('click', () => {
  const g = getCurrentGroup();
  if (!g || g.rounds.length === 0) return;
  g.rounds.pop();
  saveState();
  renderGroupView();
});

/* =========================================================
   MODAL: NEUE RUNDE
   ========================================================= */
const modalOverlay = document.getElementById('modal-overlay');
const modalContent = document.getElementById('modal-content');

function openModal() { modalOverlay.classList.remove('hidden'); }
function closeModal() { modalOverlay.classList.add('hidden'); modalContent.innerHTML = ''; }

document.getElementById('modal-close').addEventListener('click', closeModal);
modalOverlay.addEventListener('click', e => { if (e.target === modalOverlay) closeModal(); });

document.getElementById('btn-new-round').addEventListener('click', () => {
  const g = getCurrentGroup();
  if (!g) return;
  if (g.game === 'schafkopf') openSchafkopfModal(g);
  else openSkatModal(g);
});

/* ---------- Schafkopf Rundenformular ---------- */
function openSchafkopfModal(g) {
  const cfg = {
    spieltyp: null, soloArt: null, partei: [], spieler: null, verlierer: null,
    augen: 61, kontra: false, re: false, tout: false, sie: false, bettelGewonnen: true, ramschWert: 2
  };

  modalContent.innerHTML = `
    <h3>Neue Runde — Schafkopf</h3>

    <div class="form-row">
      <p class="field-label">Spieltyp</p>
      <div class="pill-group" id="sk-spieltyp">
        <button type="button" class="pill" data-v="sauspiel">Sauspiel</button>
        <button type="button" class="pill" data-v="solo">Solo</button>
        <button type="button" class="pill" data-v="ramsch">Ramsch</button>
      </div>
    </div>

    <div class="form-row hidden" id="sk-soloart-row">
      <p class="field-label">Art</p>
      <div class="pill-group" id="sk-soloart">
        <button type="button" class="pill" data-v="solo">Solo</button>
        <button type="button" class="pill" data-v="wenz">Wenz</button>
        <button type="button" class="pill" data-v="geier">Geier</button>
        <button type="button" class="pill" data-v="farbgeier">Farbgeier</button>
        <button type="button" class="pill" data-v="bettel">Bettel</button>
      </div>
    </div>

    <div class="form-row hidden" id="sk-players-row">
      <p class="field-label" id="sk-players-label">Spieler</p>
      <div class="pill-group" id="sk-players"></div>
      <p class="form-hint" id="sk-ramsch-hint">Bei Gleichstand der Augen verliert, wer die meisten Stiche gemacht hat.</p>
    </div>

    <div class="form-row hidden" id="sk-ramschwert-row">
      <p class="field-label">Grundwert</p>
      <div class="pill-group" id="sk-ramschwert">
        <button type="button" class="pill" data-v="2">2 Punkte</button>
        <button type="button" class="pill" data-v="5">5 Punkte</button>
      </div>
    </div>

    <div class="form-row hidden" id="sk-sie-row">
      <div class="checkbox-row"><input type="checkbox" id="sk-sie"><label for="sk-sie">Sie (8 höchste Trümpfe — unverlierbar, fester Wert)</label></div>
    </div>

    <div class="form-row hidden" id="sk-bettel-row">
      <div class="checkbox-row"><input type="checkbox" id="sk-bettel-gewonnen" checked><label for="sk-bettel-gewonnen">Solist hat 0 Stiche gemacht (gewonnen)</label></div>
    </div>

    <div class="form-row hidden" id="sk-augen-row">
      <label class="field-label" for="sk-augen">Augen der Spieler-Partei (0–120)</label>
      <input type="number" id="sk-augen" class="text-input augen-input" min="0" max="120" value="61">
    </div>

    <div class="form-row hidden" id="sk-tout-row">
      <div class="checkbox-row"><input type="checkbox" id="sk-tout"><label for="sk-tout">Tout angesagt (alle Stiche) — Schneider/Schwarz-Bonus entfällt</label></div>
    </div>

    <div class="form-row hidden" id="sk-kontra-row">
      <p class="field-label">Kontra / Re</p>
      <div class="checkbox-row"><input type="checkbox" id="sk-kontra"><label for="sk-kontra">Kontra (Gegenpartei verdoppelt)</label></div>
      <div class="checkbox-row"><input type="checkbox" id="sk-re" disabled><label for="sk-re">Re (Spielerpartei verdoppelt erneut)</label></div>
    </div>

    <div class="result-preview" id="sk-preview"></div>
    <p class="form-error" id="sk-error"></p>
    <button class="chip-btn gold" id="sk-submit" disabled>Runde speichern</button>
  `;
  openModal();

  const soloArtRow = document.getElementById('sk-soloart-row');
  const playersRow = document.getElementById('sk-players-row');
  const playersLabel = document.getElementById('sk-players-label');
  const playersWrap = document.getElementById('sk-players');
  const sieRow = document.getElementById('sk-sie-row');
  const bettelRow = document.getElementById('sk-bettel-row');
  const ramschWertRow = document.getElementById('sk-ramschwert-row');
  const ramschHint = document.getElementById('sk-ramsch-hint');
  const augenRow = document.getElementById('sk-augen-row');
  const augenInput = document.getElementById('sk-augen');
  const toutRow = document.getElementById('sk-tout-row');
  const kontraRow = document.getElementById('sk-kontra-row');
  const sieBox = document.getElementById('sk-sie');
  const bettelBox = document.getElementById('sk-bettel-gewonnen');
  const toutBox = document.getElementById('sk-tout');
  const kontraBox = document.getElementById('sk-kontra');
  const reBox = document.getElementById('sk-re');

  function refreshVisibility() {
    const isSolo = cfg.spieltyp === 'solo';
    const isRamsch = cfg.spieltyp === 'ramsch';
    const isBettel = isSolo && cfg.soloArt === 'bettel';
    soloArtRow.classList.toggle('hidden', !isSolo);
    sieRow.classList.toggle('hidden', !isSolo || isBettel);
    bettelRow.classList.toggle('hidden', !isBettel);
    ramschWertRow.classList.toggle('hidden', !isRamsch);
    ramschHint.classList.toggle('hidden', !isRamsch);
    toutRow.classList.toggle('hidden', !isSolo || cfg.sie || isBettel);
    kontraRow.classList.toggle('hidden', isRamsch || cfg.sie);
    augenRow.classList.toggle('hidden', isRamsch || cfg.sie || isBettel);
  }

  document.querySelectorAll('#sk-spieltyp .pill').forEach(btn => {
    btn.addEventListener('click', () => {
      cfg.spieltyp = btn.dataset.v;
      cfg.soloArt = cfg.spieltyp === 'solo' ? 'solo' : null;
      cfg.partei = []; cfg.spieler = null; cfg.verlierer = null;
      cfg.kontra = false; cfg.re = false; cfg.tout = false; cfg.sie = false; cfg.bettelGewonnen = true;
      cfg.ramschWert = 2;
      kontraBox.checked = false; reBox.checked = false; reBox.disabled = true;
      toutBox.checked = false; sieBox.checked = false; bettelBox.checked = true;
      document.querySelectorAll('#sk-ramschwert .pill').forEach(b => b.classList.remove('selected'));
      document.querySelector('#sk-ramschwert .pill[data-v="2"]').classList.add('selected');

      document.querySelectorAll('#sk-spieltyp .pill').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      document.querySelectorAll('#sk-soloart .pill').forEach(b => b.classList.remove('selected'));
      document.querySelector('#sk-soloart .pill[data-v="solo"]').classList.add('selected');

      playersRow.classList.remove('hidden');
      if (cfg.spieltyp === 'sauspiel') {
        playersLabel.textContent = 'Spieler-Partei (genau 2 auswählen)';
      } else if (cfg.spieltyp === 'solo') {
        playersLabel.textContent = 'Alleinspieler';
      } else {
        playersLabel.textContent = 'Verlierer (die meisten Augen)';
      }

      playersWrap.innerHTML = g.players.map((p, i) => `<button type="button" class="pill" data-i="${i}">${escapeHtml(p)}</button>`).join('');
      playersWrap.querySelectorAll('.pill').forEach(pb => {
        pb.addEventListener('click', () => {
          const i = Number(pb.dataset.i);
          if (cfg.spieltyp === 'sauspiel') {
            if (cfg.partei.includes(i)) {
              cfg.partei = cfg.partei.filter(x => x !== i);
              pb.classList.remove('selected');
            } else if (cfg.partei.length < 2) {
              cfg.partei.push(i);
              pb.classList.add('selected');
            }
          } else if (cfg.spieltyp === 'solo') {
            cfg.spieler = i;
            playersWrap.querySelectorAll('.pill').forEach(b => b.classList.remove('selected'));
            pb.classList.add('selected');
          } else {
            cfg.verlierer = i;
            playersWrap.querySelectorAll('.pill').forEach(b => b.classList.remove('selected'));
            pb.classList.add('selected');
          }
          updateSchafkopfPreview();
        });
      });

      refreshVisibility();
      updateSchafkopfPreview();
    });
  });

  document.querySelectorAll('#sk-soloart .pill').forEach(btn => {
    btn.addEventListener('click', () => {
      cfg.soloArt = btn.dataset.v;
      document.querySelectorAll('#sk-soloart .pill').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      // Bei Wechsel Sie/Tout zurücksetzen, falls Bettel gewählt wird (nicht kombinierbar)
      if (cfg.soloArt === 'bettel') {
        cfg.sie = false; sieBox.checked = false;
        cfg.tout = false; toutBox.checked = false;
      }
      refreshVisibility();
      updateSchafkopfPreview();
    });
  });

  bettelBox.addEventListener('change', () => {
    cfg.bettelGewonnen = bettelBox.checked;
    updateSchafkopfPreview();
  });

  document.querySelectorAll('#sk-ramschwert .pill').forEach(btn => {
    btn.addEventListener('click', () => {
      cfg.ramschWert = Number(btn.dataset.v);
      document.querySelectorAll('#sk-ramschwert .pill').forEach(b => b.classList.remove('selected'));
      btn.classList.add('selected');
      updateSchafkopfPreview();
    });
  });

  sieBox.addEventListener('change', () => {
    cfg.sie = sieBox.checked;
    refreshVisibility();
    updateSchafkopfPreview();
  });

  toutBox.addEventListener('change', () => {
    cfg.tout = toutBox.checked;
    updateSchafkopfPreview();
  });

  kontraBox.addEventListener('change', () => {
    cfg.kontra = kontraBox.checked;
    reBox.disabled = !cfg.kontra;
    if (!cfg.kontra) { reBox.checked = false; cfg.re = false; }
    updateSchafkopfPreview();
  });
  reBox.addEventListener('change', () => {
    cfg.re = reBox.checked;
    updateSchafkopfPreview();
  });

  augenInput.addEventListener('input', updateSchafkopfPreview);

  function currentCfgValid() {
    if (!cfg.spieltyp) return false;
    cfg.augen = Math.max(0, Math.min(120, Number(augenInput.value) || 0));
    if (cfg.spieltyp === 'sauspiel') return cfg.partei.length === 2;
    if (cfg.spieltyp === 'solo') return cfg.spieler !== null && !!cfg.soloArt;
    if (cfg.spieltyp === 'ramsch') return cfg.verlierer !== null;
    return false;
  }

  function updateSchafkopfPreview() {
    const preview = document.getElementById('sk-preview');
    const submitBtn = document.getElementById('sk-submit');
    const errorEl = document.getElementById('sk-error');
    errorEl.textContent = '';

    if (!currentCfgValid()) {
      preview.innerHTML = '';
      submitBtn.disabled = true;
      return;
    }
    const result = buildSchafkopfRound(cfg, g.players.length);
    preview.innerHTML = `<div class="rp-row"><strong>${escapeHtml(result.desc)}</strong></div>` +
      g.players.map((p, i) => `<div class="rp-row"><span>${escapeHtml(p)}</span><span class="${result.deltas[i] > 0 ? 'pos' : result.deltas[i] < 0 ? 'neg' : ''}">${result.deltas[i] > 0 ? '+' : ''}${result.deltas[i]}</span></div>`).join('') +
      `<div class="form-hint">${escapeHtml(result.detail)}</div>`;
    submitBtn.disabled = false;
  }

  document.getElementById('sk-submit').addEventListener('click', () => {
    if (!currentCfgValid()) return;
    const result = buildSchafkopfRound(cfg, g.players.length);
    g.rounds.push({ id: uid(), deltas: result.deltas, desc: result.desc, detail: result.detail, ts: Date.now() });
    saveState();
    closeModal();
    renderGroupView();
  });
}

/* ---------- Skat Rundenformular ---------- */
function openSkatModal(g) {
  const cfg = {
    alleinspieler: null, farbe: null, spitzen: 0, hand: false,
    schneiderAngesagt: false, schwarzAngesagt: false, ouvert: false,
    augen: 61, nullGewonnen: true
  };

  modalContent.innerHTML = `
    <h3>Neue Runde — Skat</h3>

    <div class="form-row">
      <p class="field-label">Alleinspieler</p>
      <div class="pill-group" id="sq-alleinspieler">
        ${g.players.map((p, i) => `<button type="button" class="pill" data-i="${i}">${escapeHtml(p)}</button>`).join('')}
      </div>
    </div>

    <div class="form-row">
      <p class="field-label">Spielart</p>
      <div class="pill-group" id="sq-farbe">
        <button type="button" class="pill" data-v="karo">Schellen</button>
        <button type="button" class="pill" data-v="herz">Herz</button>
        <button type="button" class="pill" data-v="pik">Laub</button>
        <button type="button" class="pill" data-v="kreuz">Eichel</button>
        <button type="button" class="pill" data-v="grand">Grand</button>
        <button type="button" class="pill" data-v="null">Null</button>
        <button type="button" class="pill" data-v="nullhand">Null Hand</button>
        <button type="button" class="pill" data-v="nullouvert">Null Ouvert</button>
        <button type="button" class="pill" data-v="nullouverthand">Null Ouvert Hand</button>
      </div>
    </div>

    <div id="sq-normal-fields" class="hidden">
      <div class="form-row">
        <p class="field-label">Spitzen (Mit/Ohne)</p>
        <div class="stepper">
          <button type="button" id="sq-spitzen-minus">−</button>
          <span id="sq-spitzen-val">0</span>
          <button type="button" id="sq-spitzen-plus">+</button>
        </div>
      </div>
      <div class="checkbox-row"><input type="checkbox" id="sq-hand"><label for="sq-hand">Hand (ohne Skat aufzunehmen)</label></div>
      <div class="checkbox-row"><input type="checkbox" id="sq-schneider-ang" disabled><label for="sq-schneider-ang">Schneider angesagt</label></div>
      <div class="checkbox-row"><input type="checkbox" id="sq-schwarz-ang" disabled><label for="sq-schwarz-ang">Schwarz angesagt</label></div>
      <div class="checkbox-row"><input type="checkbox" id="sq-ouvert"><label for="sq-ouvert">Ouvert (offen gespielt)</label></div>
      <div class="form-row">
        <label class="field-label" for="sq-augen">Augen des Alleinspielers (0–120)</label>
        <input type="number" id="sq-augen" class="text-input augen-input" min="0" max="120" value="61">
      </div>
    </div>

    <div id="sq-null-fields" class="hidden">
      <div class="checkbox-row"><input type="checkbox" id="sq-null-gewonnen" checked><label for="sq-null-gewonnen">Alleinspieler hat keinen Stich gemacht (gewonnen)</label></div>
    </div>

    <div class="result-preview" id="sq-preview"></div>
    <p class="form-error" id="sq-error"></p>
    <button class="chip-btn gold" id="sq-submit" disabled>Runde speichern</button>
  `;
  openModal();

  document.querySelectorAll('#sq-alleinspieler .pill').forEach(pb => {
    pb.addEventListener('click', () => {
      cfg.alleinspieler = Number(pb.dataset.i);
      document.querySelectorAll('#sq-alleinspieler .pill').forEach(b => b.classList.remove('selected'));
      pb.classList.add('selected');
      updateSkatPreview();
    });
  });

  const normalFields = document.getElementById('sq-normal-fields');
  const nullFields = document.getElementById('sq-null-fields');

  document.querySelectorAll('#sq-farbe .pill').forEach(pb => {
    pb.addEventListener('click', () => {
      cfg.farbe = pb.dataset.v;
      document.querySelectorAll('#sq-farbe .pill').forEach(b => b.classList.remove('selected'));
      pb.classList.add('selected');
      const isNull = SKAT_NULLWERTE[cfg.farbe] !== undefined;
      normalFields.classList.toggle('hidden', isNull);
      nullFields.classList.toggle('hidden', !isNull);
      updateSkatPreview();
    });
  });

  document.getElementById('sq-spitzen-minus').addEventListener('click', () => {
    cfg.spitzen = Math.max(0, cfg.spitzen - 1);
    document.getElementById('sq-spitzen-val').textContent = cfg.spitzen;
    updateSkatPreview();
  });
  document.getElementById('sq-spitzen-plus').addEventListener('click', () => {
    cfg.spitzen = cfg.spitzen + 1;
    document.getElementById('sq-spitzen-val').textContent = cfg.spitzen;
    updateSkatPreview();
  });

  const handBox = document.getElementById('sq-hand');
  const schneiderAngBox = document.getElementById('sq-schneider-ang');
  const schwarzAngBox = document.getElementById('sq-schwarz-ang');
  const ouvertBox = document.getElementById('sq-ouvert');
  const augenInput = document.getElementById('sq-augen');
  const nullGewonnenBox = document.getElementById('sq-null-gewonnen');

  handBox.addEventListener('change', () => {
    cfg.hand = handBox.checked;
    schneiderAngBox.disabled = !cfg.hand;
    schwarzAngBox.disabled = !cfg.hand;
    if (!cfg.hand) { schneiderAngBox.checked = false; schwarzAngBox.checked = false; cfg.schneiderAngesagt = false; cfg.schwarzAngesagt = false; }
    updateSkatPreview();
  });
  schneiderAngBox.addEventListener('change', () => { cfg.schneiderAngesagt = schneiderAngBox.checked; updateSkatPreview(); });
  schwarzAngBox.addEventListener('change', () => { cfg.schwarzAngesagt = schwarzAngBox.checked; updateSkatPreview(); });
  ouvertBox.addEventListener('change', () => { cfg.ouvert = ouvertBox.checked; updateSkatPreview(); });
  augenInput.addEventListener('input', updateSkatPreview);
  nullGewonnenBox.addEventListener('change', () => { cfg.nullGewonnen = nullGewonnenBox.checked; updateSkatPreview(); });

  function currentCfgValid() {
    if (cfg.alleinspieler === null || !cfg.farbe) return false;
    if (SKAT_NULLWERTE[cfg.farbe] === undefined) {
      cfg.augen = Math.max(0, Math.min(120, Number(augenInput.value) || 0));
    }
    return true;
  }

  function updateSkatPreview() {
    const preview = document.getElementById('sq-preview');
    const submitBtn = document.getElementById('sq-submit');
    if (!currentCfgValid()) {
      preview.innerHTML = '';
      submitBtn.disabled = true;
      return;
    }
    const result = buildSkatRound(cfg, g.players.length);
    preview.innerHTML = `<div class="rp-row"><strong>${escapeHtml(result.desc)}</strong></div>` +
      g.players.map((p, i) => `<div class="rp-row"><span>${escapeHtml(p)}</span><span class="${result.deltas[i] > 0 ? 'pos' : result.deltas[i] < 0 ? 'neg' : ''}">${result.deltas[i] > 0 ? '+' : ''}${result.deltas[i]}</span></div>`).join('') +
      `<div class="form-hint">${escapeHtml(result.detail)}</div>`;
    submitBtn.disabled = false;
  }

  document.getElementById('sq-submit').addEventListener('click', () => {
    if (!currentCfgValid()) return;
    const result = buildSkatRound(cfg, g.players.length);
    g.rounds.push({ id: uid(), deltas: result.deltas, desc: result.desc, detail: result.detail, ts: Date.now() });
    saveState();
    closeModal();
    renderGroupView();
  });
}

/* =========================================================
   HELPERS
   ========================================================= */
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/* =========================================================
   INIT
   ========================================================= */
loadState();
showView('groups');
renderGroupsList();
