const SLOT_COUNT = 5;
const META_TIMEOUT_MS = 15000;
const ICON_TIMEOUT_MS = 5000;
const VALID_YEARS = new Set(["all", "2025", "2026"]);
const ROLE_ORDER = ["Duelist", "Initiator", "Controller", "Sentinel"];
const OP_THREAT_PCT = 10;
const OP_THREAT_MIN_ROUNDS = 2;

const state = {
  meta: null,
  teamById: new Map(),
  playerById: new Map(),
  playersSortedByRecent: [],
  teamId: "",
  teamRosterIds: new Set(),
  slots: Array(SLOT_COUNT).fill(null),
  year: "all",
  patch: "all",
  agentIcons: {},
  agentRoles: {},
  abortController: null,
  booted: false,
  lastScout: null,
};

const el = {};
const slotControls = [];

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function comparePatchesDesc(a, b) {
  const sa = String(a ?? "");
  const sb = String(b ?? "");
  const pa = sa.split(".").map((n) => Number.parseInt(n, 10));
  const pb = sb.split(".").map((n) => Number.parseInt(n, 10));
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const va = Number.isFinite(pa[i]) ? pa[i] : 0;
    const vb = Number.isFinite(pb[i]) ? pb[i] : 0;
    if (va !== vb) return vb - va;
  }
  return sb.localeCompare(sa);
}

function formatMapLabel(raw) {
  const s = String(raw ?? "");
  if (!s) return "";
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function formatKd(a) {
  if (!a || !a.combat_games || a.kd === null || a.kd === undefined) return "";
  if (a.kd_perfect) return `${a.kills}.0*`;
  return Number(a.kd).toFixed(2);
}

function getKdClass(a) {
  if (!a || a.kd === null || a.kd === undefined) return "";
  if (a.kd_perfect || a.kd >= 1.15) return "kd-high";
  if (a.kd >= 0.9) return "kd-mid";
  return "kd-low";
}

function isOpThreat(a) {
  return Boolean(
    a &&
      a.combat_games > 0 &&
      a.op_rate_pct !== null &&
      a.op_rate_pct !== undefined &&
      a.op_rate_pct >= OP_THREAT_PCT &&
      a.op_rounds >= OP_THREAT_MIN_ROUNDS
  );
}

function showBanner(msg, type = "info") {
  if (!el.statusBanner) return;
  if (!msg) {
    el.statusBanner.hidden = true;
    el.statusBanner.textContent = "";
    return;
  }
  el.statusBanner.className = `status-banner ${type}`;
  el.statusBanner.textContent = msg;
  el.statusBanner.hidden = false;
}

function isSlotOverride(slotIdx) {
  const p = state.slots[slotIdx];
  return Boolean(state.teamId && p && !state.teamRosterIds.has(p.player_id));
}

function updateOverrideBadges() {
  let overrides = 0;
  for (let i = 0; i < SLOT_COUNT; i++) {
    const ctrl = slotControls[i];
    if (!ctrl) continue;
    const p = state.slots[i];
    const over = isSlotOverride(i);
    if (over) overrides += 1;

    ctrl.root.classList.toggle("is-override", over);
    ctrl.overrideTag.hidden = !over;
    ctrl.clearBtn.hidden = !p;
    if (p) {
      const teamLabel = p.latest_team_name || "Free agent / unlisted";
      ctrl.sub.textContent = p.other_names?.length
        ? `${teamLabel} · aka ${p.other_names.join(", ")}`
        : teamLabel;
    } else {
      ctrl.sub.textContent = "Empty slot";
    }
  }

  if (el.overrideSummary) {
    if (overrides > 0) {
      el.overrideSummary.textContent = `${overrides} manual override${overrides > 1 ? "s" : ""}`;
      el.overrideSummary.hidden = false;
    } else {
      el.overrideSummary.hidden = true;
    }
  }
}

/* URL filter sync so any board state is shareable via link */
function buildShareUrl() {
  const params = new URLSearchParams();
  if (state.teamId) params.set("team", state.teamId);
  if (el.mapSelect?.value) params.set("map", el.mapSelect.value);
  if (state.year && state.year !== "all") params.set("year", state.year);
  if (state.patch && state.patch !== "all") params.set("patch", state.patch);

  if (state.slots.some(Boolean)) {
    const encoded = state.slots.map((p) => (p ? p.player_id : ""));
    while (encoded.length && encoded[encoded.length - 1] === "") encoded.pop();
    params.set("p", encoded.join(","));
  }

  const qs = params.toString();
  return `${window.location.origin}${window.location.pathname}${qs ? `?${qs}` : ""}`;
}

function syncUrl() {
  if (!state.booted) return;
  const nextUrl = buildShareUrl();
  const relUrl = nextUrl.slice(window.location.origin.length);
  if (`${window.location.pathname}${window.location.search}` !== relUrl) {
    window.history.replaceState(null, "", relUrl);
  }
}

function restoreFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const teamParam = (params.get("team") || "").trim();
  const mapParam = (params.get("map") || "").trim();
  const yearParam = (params.get("year") || "all").trim();
  const patchParam = (params.get("patch") || "all").trim();
  const playersParam = params.get("p") ?? params.get("players");

  if (VALID_YEARS.has(yearParam)) {
    state.year = yearParam;
    el.yearButtons.forEach((b) => b.classList.toggle("active", b.dataset.year === yearParam));
  }

  if (patchParam && patchParam !== "all") {
    const matchedPatch = (state.meta?.patches || []).find((p) => String(p) === patchParam);
    if (matchedPatch) {
      state.patch = String(matchedPatch);
      el.patchSelect.value = state.patch;
    }
  }

  if (mapParam) {
    const matchedMap = (state.meta?.maps || []).find(
      (m) => String(m).toLowerCase() === mapParam.toLowerCase()
    );
    if (matchedMap) {
      el.mapSelect.value = matchedMap;
    }
  }

  if (teamParam && state.teamById.has(teamParam)) {
    const team = state.teamById.get(teamParam);
    state.teamId = team.team_id;
    state.teamRosterIds = new Set((team.roster || []).map((r) => r.player_id));
    el.teamSearch.value = team.name || team.team_id;
    el.teamClear.hidden = false;

    if (playersParam === null) {
      const roster = team.roster || [];
      for (let i = 0; i < SLOT_COUNT; i++) {
        const entry = roster[i];
        const full = entry ? state.playerById.get(entry.player_id) || entry : null;
        state.slots[i] = full;
        if (slotControls[i]) slotControls[i].input.value = full ? full.name || full.player_id : "";
      }
    }
  }

  if (playersParam !== null && playersParam.trim() !== "") {
    const ids = playersParam.split(",").slice(0, SLOT_COUNT);
    for (let i = 0; i < SLOT_COUNT; i++) {
      const pid = (ids[i] || "").trim();
      const player = pid ? state.playerById.get(pid) || null : null;
      state.slots[i] = player;
      if (slotControls[i]) slotControls[i].input.value = player ? player.name || player.player_id : "";
    }
  }

  updateOverrideBadges();
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.top = "-9999px";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    return document.execCommand("copy");
  } finally {
    ta.remove();
  }
}

function flashButtonCopied(btn, copiedLabel, defaultLabel) {
  if (!btn) return;
  if (btn._copyTimer) clearTimeout(btn._copyTimer);
  btn.textContent = copiedLabel;
  btn.classList.add("is-copied");
  btn._copyTimer = setTimeout(() => {
    btn.textContent = defaultLabel;
    btn.classList.remove("is-copied");
  }, 1900);
}

/* Exact backtracking max-cardinality, max-pick-share non-duplicate comp solver */
function solvePredictedComp(players) {
  const seenPlayerIds = new Set();
  const eligible = [];
  const baseAssignments = players.map((p, i) => {
    const agents = p.agents || [];
    if (seenPlayerIds.has(p.player_id)) {
      return { status: "duplicate", agent: null, rawTop: agents[0] || null, player: p };
    }
    seenPlayerIds.add(p.player_id);

    const maxCandidates = Math.max(8, players.length + 2);
    const pool = agents.slice(0, maxCandidates);
    if (!pool.length) {
      return { status: "no_data", agent: null, rawTop: null, player: p };
    }
    eligible.push({ i, pool });
    return { status: "conflict", agent: null, rawTop: pool[0], player: p };
  });

  const totalEligible = eligible.length;
  let bestCount = -1;
  let bestScore = -1;
  let bestPick = new Array(totalEligible).fill(null);
  const current = new Array(totalEligible).fill(null);
  const used = new Set();

  function backtrack(pos, count, score) {
    if (pos === totalEligible) {
      if (count > bestCount || (count === bestCount && score > bestScore + 1e-9)) {
        bestCount = count;
        bestScore = score;
        bestPick = current.slice();
      }
      return;
    }

    const remaining = totalEligible - pos;
    if (count + remaining < bestCount) return;

    const { pool } = eligible[pos];
    for (let k = 0; k < pool.length; k++) {
      const a = pool[k];
      const key = String(a.agent || "").toLowerCase();
      if (!key || used.has(key)) continue;

      used.add(key);
      current[pos] = a;
      const winScore = a.win_pct !== null && a.win_pct !== undefined ? Number(a.win_pct) : 50;
      const agentScore =
        (Number(a.pick_pct) || 0) +
        winScore * 0.001 +
        Math.min(Number(a.games) || 0, 20) * 0.0001;
      backtrack(pos + 1, count + 1, score + agentScore);
      used.delete(key);
    }

    if (count + remaining - 1 >= bestCount) {
      current[pos] = null;
      backtrack(pos + 1, count, score);
    }
  }

  if (totalEligible > 0) backtrack(0, 0, 0);

  let shiftedCount = 0;
  let unresolvedCount = 0;
  let assignedCount = 0;
  let sumPickPct = 0;

  for (let pos = 0; pos < totalEligible; pos++) {
    const { i } = eligible[pos];
    const picked = bestPick[pos];
    const slot = baseAssignments[i];
    if (picked) {
      const isTop = slot.rawTop && picked.agent.toLowerCase() === slot.rawTop.agent.toLowerCase();
      slot.agent = picked;
      slot.status = isTop ? "top" : "shifted";
      if (!isTop) shiftedCount += 1;
      assignedCount += 1;
      sumPickPct += Number(picked.pick_pct) || 0;
    } else {
      slot.status = "conflict";
      unresolvedCount += 1;
    }
  }

  return {
    assignments: baseAssignments,
    assignedCount,
    totalEligible,
    shiftedCount,
    unresolvedCount,
    avgPickPct: assignedCount ? Math.round((sumPickPct / assignedCount) * 10) / 10 : 0,
  };
}

function getRoleSummary(assignments) {
  const counts = {};
  for (const entry of assignments) {
    if (!entry.agent) continue;
    const role = state.agentRoles[entry.agent.agent.toLowerCase()];
    if (!role) continue;
    counts[role] = (counts[role] || 0) + 1;
  }
  const keys = Object.keys(counts);
  if (!keys.length) return [];
  keys.sort((a, b) => {
    const ia = ROLE_ORDER.indexOf(a);
    const ib = ROLE_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  return keys.map((role) => ({ role, count: counts[role] }));
}

function buildCombatTextFragment(a) {
  if (!a || !a.combat_games) return "";
  const parts = [];
  const kdStr = formatKd(a);
  if (kdStr) parts.push(`${kdStr} K/D`);
  if (a.op_rate_pct !== null && a.op_rate_pct !== undefined) {
    parts.push(`${a.op_rate_pct}% Op${isOpThreat(a) ? " [OP THREAT]" : ""}`);
  }
  return parts.length ? `, ${parts.join(", ")}` : "";
}

function buildScoutSummaryText(data, selectedEntries, comp) {
  const teamName = state.teamById.get(state.teamId)?.name || "Custom Lineup";
  const overrides = selectedEntries.filter((s) => s.override).length;
  const yearLabel = data.year === "all" ? "All seasons (2025-2026)" : data.year;
  const patchLabel = state.patch === "all" ? "All patches" : `Patch ${state.patch}`;

  const lines = [
    `VAL-SCOUT | ${formatMapLabel(data.map)} | ${yearLabel} | ${patchLabel}`,
    `Opponent: ${teamName}${overrides ? ` (${overrides} manual override${overrides > 1 ? "s" : ""})` : ""}`,
    "",
    `Predicted Non-Duplicate Comp${comp.shiftedCount ? ` (${comp.shiftedCount} overlap${comp.shiftedCount > 1 ? "s" : ""} resolved)` : ""}:`,
  ];

  data.players.forEach((p, idx) => {
    const asgn = comp.assignments[idx];
    const overTag = selectedEntries[idx]?.override ? " [OVERRIDE]" : "";
    if (asgn?.agent) {
      const role = state.agentRoles[asgn.agent.agent.toLowerCase()];
      const roleTag = role ? ` [${role}]` : "";
      const combatTag = buildCombatTextFragment(asgn.agent);
      const shiftNote =
        asgn.status === "shifted" && asgn.rawTop
          ? ` *shifted from ${asgn.rawTop.agent} (${asgn.rawTop.pick_pct}%)`
          : "";
      lines.push(
        `- ${asgn.agent.agent} (${asgn.agent.pick_pct}%, ${asgn.agent.games}g${combatTag}) — ${p.name}${overTag}${roleTag}${shiftNote}`
      );
    } else if (asgn?.status === "conflict") {
      lines.push(`- [Conflict: only ${asgn.rawTop?.agent || "overlapping pick"}] — ${p.name}${overTag}`);
    } else if (asgn?.status === "duplicate") {
      lines.push(`- [Duplicate slot] — ${p.name}${overTag}`);
    } else {
      lines.push(`- [No data] — ${p.name}${overTag}`);
    }
  });

  lines.push("", "Individual Agent Pools:");
  data.players.forEach((p, idx) => {
    const overTag = selectedEntries[idx]?.override ? " [OVERRIDE]" : "";
    const nLabel = p.total_games === 1 ? "n=1 map" : `n=${p.total_games} maps`;
    if (!p.agents?.length) {
      lines.push(`• ${p.name}${overTag} (${nLabel}): No recorded games in filter`);
      return;
    }
    const topAgents = p.agents.slice(0, 3).map((a) => {
      const wr = a.win_pct !== null && a.win_pct !== undefined ? `, ${a.win_pct}% WR` : "";
      const combatTag = buildCombatTextFragment(a);
      const teams = (a.teams || []).map((t) => `${t.name} ${t.year}`).join(", ");
      const teamPart = teams ? ` [${teams}]` : "";
      return `${a.agent} ${a.pick_pct}% (${a.games}g, ${a.wins}W-${a.losses}L${wr}${combatTag})${teamPart}`;
    });
    lines.push(`• ${p.name}${overTag} (${nLabel}): ${topAgents.join(" | ")}`);
  });

  lines.push("", `Board: ${buildShareUrl()}`);
  return lines.join("\n");
}

function renderPredictedComp(data, selectedEntries, comp) {
  if (!el.predictedComp) return;
  const players = data.players || [];
  if (!players.length) {
    el.predictedComp.hidden = true;
    el.predictedComp.innerHTML = "";
    return;
  }

  let badgeClass = "ok";
  let badgeText = "Conflict-free";
  if (comp.unresolvedCount > 0) {
    badgeClass = "warn";
    badgeText = `${comp.unresolvedCount} unresolved conflict${comp.unresolvedCount > 1 ? "s" : ""}`;
  } else if (comp.shiftedCount > 0) {
    badgeClass = "warn";
    badgeText = `${comp.shiftedCount} overlap${comp.shiftedCount > 1 ? "s" : ""} resolved`;
  } else if (comp.assignedCount === 0) {
    badgeClass = "";
    badgeText = "No map data";
  }

  const roleSummary = getRoleSummary(comp.assignments);
  const rolePillsHtml = roleSummary
    .map(
      (r) =>
        `<span class="comp-role-pill">${r.count} ${escapeHtml(r.role)}${r.count > 1 ? "s" : ""}</span>`
    )
    .join("");

  const cardsHtml = players
    .map((p, idx) => {
      const asgn = comp.assignments[idx];
      const slotNum = (selectedEntries[idx]?.idx ?? idx) + 1;

      if (asgn?.agent) {
        const a = asgn.agent;
        const role = state.agentRoles[a.agent.toLowerCase()] || "";
        const isShifted = asgn.status === "shifted";
        const kdStr = formatKd(a);
        const opBit =
          a.combat_games > 0 && a.op_rate_pct !== null && a.op_rate_pct !== undefined
            ? ` · ${a.op_rate_pct}% Op`
            : "";
        const extraLine = kdStr ? `<div class="comp-stat-line">${kdStr} K/D${opBit}</div>` : "";
        const noteHtml =
          isShifted && asgn.rawTop
            ? `<span class="comp-note shifted">from ${escapeHtml(asgn.rawTop.agent)} (${asgn.rawTop.pick_pct}%)</span>`
            : isOpThreat(a)
              ? `<span class="comp-note shifted">OP Threat</span>`
              : "";
        return `
          <div class="comp-card${isShifted ? " is-shifted" : ""}" data-comp-agent="${escapeHtml(a.agent.toLowerCase())}">
            ${renderAvatar(a.agent, "comp-avatar")}
            <div class="comp-body">
              <div class="comp-agent-row">
                <span class="comp-agent-name">${escapeHtml(a.agent)}</span>
                <span class="comp-role" data-role-for="${escapeHtml(a.agent.toLowerCase())}">${escapeHtml(role)}</span>
              </div>
              <div class="comp-player-line">${escapeHtml(p.name)} · #${slotNum}</div>
              <div class="comp-stat-line">${a.pick_pct}% pick · ${a.games}g</div>
              ${extraLine}
              ${noteHtml}
            </div>
          </div>`;
      }

      if (asgn?.status === "conflict") {
        return `
          <div class="comp-card is-conflict">
            <div class="comp-avatar"><span class="agent-monogram">!</span></div>
            <div class="comp-body">
              <div class="comp-agent-row">
                <span class="comp-agent-name">Overlap</span>
              </div>
              <div class="comp-player-line">${escapeHtml(p.name)} · #${slotNum}</div>
              <span class="comp-note conflict">Only ${escapeHtml(asgn.rawTop?.agent || "taken")} played</span>
            </div>
          </div>`;
      }

      if (asgn?.status === "duplicate") {
        return `
          <div class="comp-card is-empty">
            <div class="comp-avatar"><span class="agent-monogram">×2</span></div>
            <div class="comp-body">
              <div class="comp-agent-row">
                <span class="comp-agent-name">Duplicate</span>
              </div>
              <div class="comp-player-line">${escapeHtml(p.name)} · #${slotNum}</div>
              <span class="comp-note muted">Already in lineup</span>
            </div>
          </div>`;
      }

      return `
        <div class="comp-card is-empty">
          <div class="comp-avatar"><span class="agent-monogram">—</span></div>
          <div class="comp-body">
            <div class="comp-agent-row">
              <span class="comp-agent-name">No data</span>
            </div>
            <div class="comp-player-line">${escapeHtml(p.name)} · #${slotNum}</div>
            <span class="comp-note muted">0 maps in filter</span>
          </div>
        </div>`;
    })
    .join("");

  el.predictedComp.innerHTML = `
    <div class="comp-head">
      <div class="comp-title-group">
        <div class="comp-title-row">
          <h2 class="comp-title">Predicted Enemy Comp</h2>
          <span class="comp-badge ${badgeClass}">${escapeHtml(badgeText)}</span>
        </div>
        <div class="comp-sub-row">
          <span>Non-duplicate best fit${comp.assignedCount ? ` · Avg pick ${comp.avgPickPct}%` : ""}</span>
          <span id="comp-roles-wrap" class="comp-sub-row">${rolePillsHtml}</span>
        </div>
      </div>
      <div class="comp-actions">
        <button type="button" id="copy-link-btn" class="btn btn-ghost btn-sm">Copy Link</button>
        <button type="button" id="copy-summary-btn" class="btn btn-accent-outline btn-sm">Copy Scout Summary</button>
      </div>
    </div>
    <div class="comp-grid">${cardsHtml}</div>`;
  el.predictedComp.hidden = false;

  const copyLinkBtn = document.getElementById("copy-link-btn");
  const copySummaryBtn = document.getElementById("copy-summary-btn");

  copyLinkBtn.addEventListener("click", async () => {
    syncUrl();
    const ok = await copyTextToClipboard(buildShareUrl());
    if (ok) {
      flashButtonCopied(copyLinkBtn, "Link Copied!", "Copy Link");
    } else {
      showBanner("Clipboard access blocked — copy the URL from your browser address bar.", "info");
    }
  });

  copySummaryBtn.addEventListener("click", async () => {
    const text = buildScoutSummaryText(data, selectedEntries, comp);
    const ok = await copyTextToClipboard(text);
    if (ok) {
      flashButtonCopied(copySummaryBtn, "Summary Copied!", "Copy Scout Summary");
    } else {
      showBanner("Could not access clipboard to copy the scout summary.", "error");
    }
  });
}

function attachCombobox({ input, list, getItems, getDisplayText, onSelect }) {
  let matches = [];
  let activeIndex = -1;

  function close() {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    activeIndex = -1;
  }

  function render() {
    matches = getItems(input.value.trim().toLowerCase());
    activeIndex = -1;

    if (!matches.length) {
      list.innerHTML = `<li class="combo-empty">No matches found</li>`;
    } else {
      list.innerHTML = matches
        .map(
          (item, idx) => `
          <li class="combo-option" role="option" data-idx="${idx}">
            <span class="combo-option-main">${escapeHtml(item.label)}</span>
            ${item.sub ? `<span class="combo-option-sub">${escapeHtml(item.sub)}</span>` : ""}
          </li>`
        )
        .join("");
    }
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  function pick(idx) {
    const item = matches[idx];
    if (!item) return;
    onSelect(item.raw);
    input.value = item.label;
    close();
  }

  function highlight(nextIdx) {
    const opts = list.querySelectorAll(".combo-option");
    if (!opts.length) return;
    activeIndex = (nextIdx + opts.length) % opts.length;
    opts.forEach((opt, i) => opt.classList.toggle("active", i === activeIndex));
    opts[activeIndex].scrollIntoView({ block: "nearest" });
  }

  input.addEventListener("focus", () => {
    input.select();
    render();
  });

  input.addEventListener("input", render);

  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (list.hidden) render();
      highlight(activeIndex + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (list.hidden) render();
      highlight(activeIndex - 1);
    } else if (e.key === "Enter") {
      if (!list.hidden && matches.length) {
        e.preventDefault();
        pick(activeIndex >= 0 ? activeIndex : 0);
      }
    } else if (e.key === "Escape") {
      input.value = getDisplayText();
      close();
      input.blur();
    }
  });

  list.addEventListener("mousedown", (e) => {
    const opt = e.target.closest(".combo-option");
    if (!opt) return;
    e.preventDefault();
    pick(Number(opt.dataset.idx));
  });

  input.addEventListener("blur", () => {
    close();
    input.value = getDisplayText();
  });
}

function searchTeams(q) {
  const teams = state.meta?.teams || [];
  const scored = [];
  for (const t of teams) {
    const name = String(t.name || "");
    const nameLow = name.toLowerCase();
    const aliases = (t.other_names || []).join(", ");
    const aliasLow = aliases.toLowerCase();
    if (!q) {
      scored.push({ score: 1, raw: t, aliases });
      continue;
    }
    if (nameLow.startsWith(q)) scored.push({ score: 0, raw: t, aliases });
    else if (nameLow.includes(q)) scored.push({ score: 1, raw: t, aliases });
    else if (aliasLow.includes(q)) scored.push({ score: 2, raw: t, aliases });
  }
  scored.sort((a, b) => a.score - b.score || String(a.raw.name || "").localeCompare(String(b.raw.name || "")));
  return scored.slice(0, 14).map(({ raw, aliases }) => {
    const count = raw.roster?.length || 0;
    const subParts = [];
    if (aliases) subParts.push(`aka ${aliases}`);
    if (count) subParts.push(`${count} recent players`);
    return { raw, label: raw.name || raw.team_id, sub: subParts.join(" · ") };
  });
}

function searchPlayers(q) {
  const pool = state.playersSortedByRecent;
  const scored = [];
  for (const p of pool) {
    const name = String(p.name || "");
    const nameLow = name.toLowerCase();
    const aliases = (p.other_names || []).join(", ");
    const aliasLow = aliases.toLowerCase();
    const teamLow = String(p.latest_team_name || "").toLowerCase();

    if (!q) {
      scored.push({ score: 2, raw: p, aliases });
      if (scored.length >= 40) break;
      continue;
    }
    if (nameLow.startsWith(q)) scored.push({ score: 0, raw: p, aliases });
    else if (aliasLow.startsWith(q)) scored.push({ score: 1, raw: p, aliases });
    else if (nameLow.includes(q) || aliasLow.includes(q)) scored.push({ score: 2, raw: p, aliases });
    else if (teamLow.includes(q)) scored.push({ score: 3, raw: p, aliases });
  }
  scored.sort((a, b) => a.score - b.score || String(a.raw.name || "").localeCompare(String(b.raw.name || "")));
  return scored.slice(0, 14).map(({ raw, aliases }) => {
    const parts = [];
    if (raw.latest_team_name) parts.push(raw.latest_team_name);
    if (aliases) parts.push(`aka ${aliases}`);
    return { raw, label: raw.name || raw.player_id, sub: parts.join(" · ") };
  });
}

function buildPlayerSlots() {
  slotControls.length = 0;
  const html = Array.from({ length: SLOT_COUNT }, (_, i) => `
    <div class="slot" data-slot="${i}">
      <div class="slot-top">
        <span class="slot-index">SLOT 0${i + 1}</span>
        <span class="slot-tag" hidden>Override</span>
      </div>
      <div class="combo">
        <input
          type="text"
          id="slot-input-${i}"
          class="combo-input"
          placeholder="Search player or alias…"
          autocomplete="off"
          spellcheck="false"
          aria-label="Enemy player slot ${i + 1}"
          aria-expanded="false"
          aria-controls="slot-list-${i}"
          aria-autocomplete="list"
        />
        <button
          type="button"
          id="slot-clear-${i}"
          class="combo-clear"
          aria-label="Clear slot ${i + 1}"
          hidden
        >&times;</button>
        <ul id="slot-list-${i}" class="combo-list" role="listbox" hidden></ul>
      </div>
      <div class="slot-sub" id="slot-sub-${i}">Empty slot</div>
    </div>
  `).join("");
  el.playerSlots.innerHTML = html;

  for (let i = 0; i < SLOT_COUNT; i++) {
    const root = el.playerSlots.querySelector(`.slot[data-slot="${i}"]`);
    const input = document.getElementById(`slot-input-${i}`);
    const list = document.getElementById(`slot-list-${i}`);
    const clearBtn = document.getElementById(`slot-clear-${i}`);
    const overrideTag = root.querySelector(".slot-tag");
    const sub = document.getElementById(`slot-sub-${i}`);

    slotControls.push({ root, input, list, clearBtn, overrideTag, sub });

    attachCombobox({
      input,
      list,
      getItems: searchPlayers,
      getDisplayText: () => state.slots[i]?.name || "",
      onSelect: (player) => {
        state.slots[i] = player;
        updateOverrideBadges();
        syncUrl();
        maybeAutoScout();
      },
    });

    clearBtn.addEventListener("click", () => {
      state.slots[i] = null;
      input.value = "";
      updateOverrideBadges();
      syncUrl();
      maybeAutoScout();
    });
  }
}

function selectTeam(team) {
  state.teamId = team.team_id;
  el.teamClear.hidden = false;

  const roster = team.roster || [];
  state.teamRosterIds = new Set(roster.map((r) => r.player_id));

  for (let i = 0; i < SLOT_COUNT; i++) {
    const entry = roster[i];
    const full = entry ? state.playerById.get(entry.player_id) || entry : null;
    state.slots[i] = full;
    if (slotControls[i]) {
      slotControls[i].input.value = full ? full.name || full.player_id : "";
    }
  }
  updateOverrideBadges();
  syncUrl();
  maybeAutoScout();
}

function populateControls() {
  const { teams = [], players = [], maps = [], patches = [], has_combat = false } = state.meta || {};

  state.teamById = new Map(teams.map((t) => [t.team_id, t]));
  state.playerById = new Map(players.map((p) => [p.player_id, p]));
  state.playersSortedByRecent = [...players].sort((a, b) =>
    String(b.last_seen || "").localeCompare(String(a.last_seen || ""))
  );

  const mapOpts = maps
    .map((m) => `<option value="${escapeHtml(m)}">${escapeHtml(formatMapLabel(m))}</option>`)
    .join("");
  el.mapSelect.innerHTML = `<option value="">Select map…</option>${mapOpts}`;

  const sortedPatches = [...patches].filter(Boolean).sort(comparePatchesDesc);
  const patchOpts = sortedPatches
    .map((p) => `<option value="${escapeHtml(p)}">Patch ${escapeHtml(p)}</option>`)
    .join("");
  el.patchSelect.innerHTML = `<option value="all">All patches</option>${patchOpts}`;

  attachCombobox({
    input: el.teamSearch,
    list: el.teamList,
    getItems: searchTeams,
    getDisplayText: () => state.teamById.get(state.teamId)?.name || "",
    onSelect: selectTeam,
  });

  el.teamClear.addEventListener("click", () => {
    state.teamId = "";
    state.teamRosterIds = new Set();
    el.teamSearch.value = "";
    el.teamClear.hidden = true;
    updateOverrideBadges();
    syncUrl();
  });

  el.mapSelect.addEventListener("change", () => {
    syncUrl();
    maybeAutoScout();
  });

  el.patchSelect.addEventListener("change", () => {
    state.patch = el.patchSelect.value;
    syncUrl();
    maybeAutoScout();
  });

  el.yearButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.year = btn.dataset.year;
      el.yearButtons.forEach((b) => b.classList.toggle("active", b === btn));
      syncUrl();
      maybeAutoScout();
    });
  });

  el.scoutBtn.addEventListener("click", () => runScout(true));
  el.resetBtn.addEventListener("click", resetAll);

  buildPlayerSlots();
  restoreFromUrl();

  const combatSuffix = has_combat ? " · Combat" : "";
  el.dataStatus.textContent = `${teams.length} teams · ${players.length} players · ${maps.length} maps${combatSuffix}`;
  el.dataStatus.className = "status-pill ready";

  state.booted = true;
  if (el.mapSelect.value && getSelectedSlotEntries().length) {
    runScout(false);
  }
}

function resetAll() {
  state.teamId = "";
  state.teamRosterIds = new Set();
  state.slots = Array(SLOT_COUNT).fill(null);
  state.year = "all";
  state.patch = "all";
  state.lastScout = null;

  el.teamSearch.value = "";
  el.teamClear.hidden = true;
  el.mapSelect.value = "";
  el.patchSelect.value = "all";
  el.yearButtons.forEach((b) => b.classList.toggle("active", b.dataset.year === "all"));
  slotControls.forEach((c) => {
    c.input.value = "";
  });

  updateOverrideBadges();
  syncUrl();
  showBanner("");
  el.predictedComp.hidden = true;
  el.predictedComp.innerHTML = "";
  el.cardsMeta.hidden = true;
  el.cardsGrid.innerHTML = `
    <div class="placeholder-card">
      <h3>Ready to scout</h3>
      <p>
        Select an <strong>Opponent Team</strong> (or fill any of the 5 player slots manually) and pick a <strong>Map</strong> to pull career agent pick rates, win rates, and team history.
      </p>
    </div>`;
}

function getSelectedSlotEntries() {
  return state.slots
    .map((p, idx) => (p ? { player: p, idx, override: isSlotOverride(idx) } : null))
    .filter(Boolean);
}

function maybeAutoScout() {
  const mapName = el.mapSelect.value;
  const selected = getSelectedSlotEntries();
  if (mapName && selected.length) {
    runScout(false);
  } else if (!selected.length || !mapName) {
    el.predictedComp.hidden = true;
    el.predictedComp.innerHTML = "";
    el.cardsMeta.hidden = true;
    state.lastScout = null;
  }
}

async function runScout(explicitClick) {
  const mapName = el.mapSelect.value;
  const selected = getSelectedSlotEntries();

  if (!selected.length) {
    if (explicitClick) showBanner("Select an Opponent Team or at least one enemy player first.", "info");
    return;
  }
  if (!mapName) {
    if (explicitClick) showBanner("Pick a Map to fetch agent histories.", "info");
    return;
  }
  showBanner("");
  syncUrl();

  if (state.abortController) state.abortController.abort();
  state.abortController = new AbortController();

  el.cardsGrid.innerHTML = `<div class="loading-state">Loading scouting profiles…</div>`;

  const params = new URLSearchParams({
    map: mapName,
    year: state.year,
    patch: state.patch,
    players: selected.map((s) => s.player.player_id).join(","),
  });

  try {
    const res = await fetch(`/api/scout?${params}`, { signal: state.abortController.signal });
    if (!res.ok) throw new Error(`Server returned HTTP ${res.status}`);
    const data = await res.json();
    const comp = solvePredictedComp(data.players || []);
    state.lastScout = { data, selectedEntries: selected, comp };
    renderPredictedComp(data, selected, comp);
    renderCards(data, selected, comp);
  } catch (err) {
    if (err.name === "AbortError") return;
    showBanner(`Could not load scouting data: ${err.message}`, "error");
    el.predictedComp.hidden = true;
    el.cardsGrid.innerHTML = "";
  }
}

function getWinClass(winPct) {
  if (winPct === null || winPct === undefined) return "win-na";
  if (winPct >= 55) return "win-high";
  if (winPct >= 45) return "win-mid";
  return "win-low";
}

function attachImgFallback(img, mono) {
  img.addEventListener(
    "error",
    () => {
      const span = document.createElement("span");
      span.className = "agent-monogram";
      span.textContent = mono || "AG";
      img.replaceWith(span);
    },
    { once: true }
  );
}

function renderAvatar(agentName, cls = "agent-avatar") {
  const safeName = String(agentName || "");
  const key = safeName.toLowerCase();
  const icon = state.agentIcons[key];
  const mono = escapeHtml(safeName.slice(0, 2).toUpperCase());
  const attrKey = escapeHtml(key);

  if (!icon) {
    return `<div class="${cls}" data-agent="${attrKey}" data-mono="${mono}"><span class="agent-monogram">${mono}</span></div>`;
  }
  return `
    <div class="${cls}" data-agent="${attrKey}" data-mono="${mono}">
      <img class="agent-icon" src="${escapeHtml(icon)}" alt="${escapeHtml(safeName)}" loading="lazy" data-mono="${mono}" />
    </div>`;
}

function refreshRenderedAgentMetadata() {
  document.querySelectorAll("[data-agent][data-mono]").forEach((box) => {
    if (box.querySelector("img.agent-icon")) return;
    const key = box.dataset.agent;
    const icon = state.agentIcons[key];
    if (!icon) return;
    const mono = box.dataset.mono || "AG";
    const img = document.createElement("img");
    img.className = "agent-icon";
    img.src = icon;
    img.alt = key.charAt(0).toUpperCase() + key.slice(1);
    img.loading = "lazy";
    img.dataset.mono = mono;
    attachImgFallback(img, mono);
    box.replaceChildren(img);
  });

  if (state.lastScout) {
    document.querySelectorAll("[data-role-for]").forEach((node) => {
      const role = state.agentRoles[node.dataset.roleFor] || "";
      if (role) node.textContent = role;
    });
    const wrap = document.getElementById("comp-roles-wrap");
    if (wrap) {
      const roleSummary = getRoleSummary(state.lastScout.comp.assignments);
      wrap.innerHTML = roleSummary
        .map(
          (r) =>
            `<span class="comp-role-pill">${r.count} ${escapeHtml(r.role)}${r.count > 1 ? "s" : ""}</span>`
        )
        .join("");
    }
  }
}

function renderCombatStrip(a) {
  if (!a || !a.combat_games) return "";

  const kdStr = formatKd(a);
  const kdClass = getKdClass(a);
  const kdaTitle = `${a.kills}/${a.deaths}/${a.assists} across ${a.rounds} rounds (${a.combat_games}/${a.games} games with telemetry)`;
  const opThreat = isOpThreat(a);
  const opTitle = `${a.op_rounds}/${a.rounds} rounds with Operator${
    a.sniper_rate_pct !== null && a.sniper_rate_pct !== undefined
      ? ` · All snipers (Op/Outlaw/Marshal): ${a.sniper_rate_pct}% (${a.sniper_rounds}r)`
      : ""
  }`;
  const partialHtml =
    a.combat_games < a.games
      ? `<span class="partial-tag" title="Combat stats available for ${a.combat_games} of ${a.games} games">${a.combat_games}/${a.games} logs</span>`
      : "";

  return `
    <div class="combat-strip">
      <div class="combat-metrics">
        ${kdStr ? `<span class="kd-chip ${kdClass}" title="${escapeHtml(kdaTitle)}">${kdStr} K/D</span>` : ""}
        ${
          a.op_rate_pct !== null && a.op_rate_pct !== undefined
            ? `<span class="op-chip${opThreat ? " is-op-threat" : ""}" title="${escapeHtml(opTitle)}">${a.op_rate_pct}% Op</span>`
            : ""
        }
      </div>
      ${opThreat ? `<span class="op-threat-tag">OP Threat</span>` : partialHtml}
    </div>`;
}

function renderCards(data, selectedEntries, comp) {
  const players = data.players || [];
  const activeTeamName = state.teamById.get(state.teamId)?.name || "";
  const yearLabel = data.year === "all" ? "All seasons (2025–2026)" : `${data.year}`;
  const patchLabel = state.patch === "all" ? "All patches" : `Patch ${state.patch}`;

  el.cardsMeta.innerHTML = `
    <div>
      <strong>${escapeHtml(formatMapLabel(data.map))}</strong>
      · ${escapeHtml(yearLabel)}
      · ${escapeHtml(patchLabel)}
      · ${players.length} player${players.length !== 1 ? "s" : ""}
    </div>
    <div class="cards-meta-legend">
      <span><i class="legend-dot pred"></i>Predicted slot</span>
      <span><i class="legend-dot primary"></i>Top pick</span>
      <span><i class="legend-dot secondary"></i>Alternate pick</span>
    </div>`;
  el.cardsMeta.hidden = false;

  const overrideByIdx = selectedEntries.map((s) => s.override);

  el.cardsGrid.innerHTML = players
    .map((p, i) => {
      const agents = p.agents || [];
      const isOverride = Boolean(overrideByIdx[i]);
      const predictedAgentName = comp?.assignments?.[i]?.agent?.agent?.toLowerCase() || "";
      const sampleClass =
        p.total_games === 0 ? "empty" : p.total_games <= 2 ? "low" : "";
      const sampleText =
        p.total_games === 1 ? "n=1 map" : `n=${p.total_games} maps`;

      const aliasesHtml = p.other_names?.length
        ? `<div class="player-aliases">aka ${escapeHtml(p.other_names.join(", "))}</div>`
        : "";

      const summaryHtml = agents.length
        ? `
          <div class="card-stats-strip">
            <span><strong>${agents.length}</strong> agent${agents.length !== 1 ? "s" : ""}</span>
            <span>Top: <strong>${escapeHtml(agents[0].agent)}</strong> (${agents[0].pick_pct}%)</span>
          </div>`
        : "";

      const bodyHtml = agents.length
        ? `<div class="agents-list">${agents
            .map((a, idx) => {
              const isTop = idx === 0;
              const isPredicted =
                Boolean(predictedAgentName) &&
                String(a.agent || "").toLowerCase() === predictedAgentName;
              const winClass = getWinClass(a.win_pct);
              const wrText =
                a.win_pct !== null && a.win_pct !== undefined ? ` · ${a.win_pct}% WR` : "";
              const pillsHtml = (a.teams || [])
                .map((t) => {
                  const tName = String(t.name || "");
                  const isCurrent =
                    (activeTeamName && tName.toLowerCase() === activeTeamName.toLowerCase()) ||
                    (p.latest_team_name && tName.toLowerCase() === p.latest_team_name.toLowerCase());
                  return `<span class="pill${isCurrent ? " current" : ""}" title="${escapeHtml(tName)} (${escapeHtml(t.year)})">${escapeHtml(tName)} <span class="pill-year">${escapeHtml(t.year)}</span></span>`;
                })
                .join("");

              return `
                <article class="agent-row${isTop ? " is-top" : ""}${isPredicted ? " is-predicted" : ""}">
                  ${renderAvatar(a.agent)}
                  <div class="agent-body">
                    <div class="agent-top">
                      <div class="agent-name-wrap">
                        <span class="agent-name">${escapeHtml(a.agent)}</span>
                        ${isPredicted ? `<span class="pred-tag">PRED</span>` : ""}
                      </div>
                      <span class="agent-pick">${a.pick_pct}% <span>(${a.games}g)</span></span>
                    </div>
                    <div class="bar">
                      <div class="fill${isTop ? "" : " secondary"}" style="width:${Math.min(100, a.pick_pct)}%"></div>
                    </div>
                    <div class="agent-bottom">
                      <span class="record ${winClass}">${a.wins}W–${a.losses}L${wrText}</span>
                      <span class="last-played">${a.last_played ? `Last ${escapeHtml(a.last_played)}` : "Date N/A"}</span>
                    </div>
                    ${renderCombatStrip(a)}
                    ${pillsHtml ? `<div class="pills">${pillsHtml}</div>` : ""}
                  </div>
                </article>`;
            })
            .join("")}</div>`
        : `<div class="empty-state">No recorded games on ${escapeHtml(formatMapLabel(data.map))} in the selected filter.</div>`;

      return `
        <section class="player-card${isOverride ? " is-override" : ""}">
          <header class="player-card-head">
            <div class="player-identity">
              <div class="player-name-row">
                <h3 class="player-name">${escapeHtml(p.name)}</h3>
                ${isOverride ? `<span class="slot-tag">Override</span>` : ""}
              </div>
              <div class="player-team-line">${escapeHtml(p.latest_team_name || "No latest team listed")}</div>
              ${aliasesHtml}
            </div>
            <span class="sample-badge ${sampleClass}">${sampleText}</span>
          </header>
          ${summaryHtml}
          ${bodyHtml}
        </section>`;
    })
    .join("");

  el.cardsGrid.querySelectorAll("img.agent-icon").forEach((img) => {
    attachImgFallback(img, img.dataset.mono);
  });
  el.predictedComp.querySelectorAll("img.agent-icon").forEach((img) => {
    attachImgFallback(img, img.dataset.mono);
  });
}

async function fetchWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function loadAgentIcons() {
  try {
    const iconRes = await fetchWithTimeout(
      "https://valorant-api.com/v1/agents?isPlayableCharacter=true",
      ICON_TIMEOUT_MS
    );
    if (!iconRes.ok) return;
    const iconJson = await iconRes.json().catch(() => null);
    for (const ag of iconJson?.data || []) {
      if (!ag.displayName) continue;
      const key = ag.displayName.toLowerCase();
      if (ag.displayIcon) state.agentIcons[key] = ag.displayIcon;
      if (ag.role?.displayName) state.agentRoles[key] = ag.role.displayName;
    }
    refreshRenderedAgentMetadata();
  } catch {
    // Non-fatal: monogram badges remain visible and role pills stay hidden
  }
}

async function init() {
  el.dataStatus = document.getElementById("data-status");
  el.teamSearch = document.getElementById("team-search");
  el.teamClear = document.getElementById("team-clear");
  el.teamList = document.getElementById("team-listbox");
  el.mapSelect = document.getElementById("map-select");
  el.patchSelect = document.getElementById("patch-select");
  el.yearButtons = [...document.querySelectorAll(".seg-btn")];
  el.scoutBtn = document.getElementById("scout-btn");
  el.resetBtn = document.getElementById("reset-btn");
  el.playerSlots = document.getElementById("player-slots");
  el.overrideSummary = document.getElementById("override-summary");
  el.statusBanner = document.getElementById("status-banner");
  el.predictedComp = document.getElementById("predicted-comp");
  el.cardsMeta = document.getElementById("cards-meta");
  el.cardsGrid = document.getElementById("cards-grid");

  const requiredIds = [
    ["dataStatus", "data-status"],
    ["teamSearch", "team-search"],
    ["teamClear", "team-clear"],
    ["teamList", "team-listbox"],
    ["mapSelect", "map-select"],
    ["patchSelect", "patch-select"],
    ["scoutBtn", "scout-btn"],
    ["resetBtn", "reset-btn"],
    ["playerSlots", "player-slots"],
    ["overrideSummary", "override-summary"],
    ["statusBanner", "status-banner"],
    ["predictedComp", "predicted-comp"],
    ["cardsMeta", "cards-meta"],
    ["cardsGrid", "cards-grid"],
  ];
  const missing = requiredIds.filter(([key]) => !el[key]).map(([, id]) => `#${id}`);
  if (missing.length) {
    console.error("Missing required HTML elements:", missing);
    if (el.dataStatus) {
      el.dataStatus.textContent = "HTML mismatch";
      el.dataStatus.className = "status-pill error";
    }
    showBanner(`Missing elements in index.html: ${missing.join(", ")}`, "error");
    return;
  }

  try {
    const metaRes = await fetchWithTimeout("/api/meta", META_TIMEOUT_MS);
    if (!metaRes.ok) throw new Error(`/api/meta returned HTTP ${metaRes.status}`);
    state.meta = await metaRes.json();
    populateControls();
    loadAgentIcons();
  } catch (err) {
    el.dataStatus.textContent = "Failed to load";
    el.dataStatus.className = "status-pill error";
    const reason =
      err.name === "AbortError"
        ? `Timed out after ${META_TIMEOUT_MS / 1000}s waiting for /api/meta`
        : err.message;
    showBanner(`Could not initialize app from /api/meta: ${reason}`, "error");
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
