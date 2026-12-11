const STORAGE_KEY = "animal_translator_adaptation_v1";

const FEEDBACK_DELTAS = {
  observation: {
    delta: 0.05,
    label: "Повторное наблюдение в том же контексте (+5%)"
  },
  ethology_source: {
    delta: 0.07,
    label: "Подтверждено дополнительным научным источником (+7%)"
  },
  context_mismatch: {
    delta: -0.06,
    label: "Контекст не совпал в реальном наблюдении (−6%)"
  },
  alternative_confirmed: {
    delta: -0.08,
    label: "Подтвердилось альтернативное объяснение (−8%)"
  }
};

const state = {
  animals: [],
  rules: [],
  sources: [],
  selectedSpeciesId: "cat",
  lastAnalysis: null,
  adaptation: loadAdaptation()
};

function loadAdaptation() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { weights: {}, history: [] };
    const parsed = JSON.parse(raw);
    return {
      weights: parsed && typeof parsed.weights === "object" && parsed.weights !== null ? parsed.weights : {},
      history: Array.isArray(parsed && parsed.history) ? parsed.history : []
    };
  } catch {
    return { weights: {}, history: [] };
  }
}

function saveAdaptation() {
  renderAdaptationLog();
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state.adaptation));
  } catch (err) {
    console.warn("Не удалось сохранить адаптацию в localStorage:", err);
  }
}

async function init() {
  bindStaticEvents();
  renderAdaptationLog();

  try {
    const [animalsRes, rulesRes, sourcesRes] = await Promise.all([
      fetch("data/animals.json"),
      fetch("data/rules.json"),
      fetch("data/sources.json")
    ]);

    if (!animalsRes.ok || !rulesRes.ok || !sourcesRes.ok) {
      throw new Error(
        "Не удалось загрузить JSON-файлы базы знаний. Запустите проект через локальный HTTP-сервер (например, Live Server или python -m http.server)."
      );
    }

    state.animals = await animalsRes.json();
    state.rules = await rulesRes.json();
    state.sources = await sourcesRes.json();

    if (!Array.isArray(state.animals) || state.animals.length === 0) {
      throw new Error("Файл data/animals.json пуст или имеет некорректный формат.");
    }

    renderSpeciesSelector();
    selectSpecies(state.animals[0].id);
  } catch (err) {
    showState("error");
    document.getElementById("errorMessage").textContent = err.message;
  }
}

function bindStaticEvents() {
  document.getElementById("toggleMethodBtn").addEventListener("click", () => {
    document.getElementById("methodologyPanel").classList.toggle("hidden");
  });

  document.getElementById("closeMethodBtn").addEventListener("click", () => {
    document.getElementById("methodologyPanel").classList.add("hidden");
  });

  document.getElementById("signalForm").addEventListener("submit", (e) => {
    e.preventDefault();
    runTranslation();
  });

  document.getElementById("clearFormBtn").addEventListener("click", () => {
    document.getElementById("signalInput").value = "";
    document.getElementById("contextInput").value = "";
    document.getElementById("modalitySelect").value = "any";
    state.lastAnalysis = null;
    document.getElementById("resultSection").classList.add("hidden");
  });

  document.getElementById("insufficientDemoBtn").addEventListener("click", () => {
    document.getElementById("modalitySelect").value = "any";
    document.getElementById("signalInput").value = "Сидит неподвижно и смотрит в пустой угол стены";
    document.getElementById("contextInput").value = "Без видимых раздражителей";
    runTranslation();
  });

  document.getElementById("applyFeedbackBtn").addEventListener("click", applyFeedback);

  document.getElementById("resetAdaptationBtn").addEventListener("click", () => {
    state.adaptation = { weights: {}, history: [] };
    try {
      window.localStorage.removeItem(STORAGE_KEY);
    } catch (err) {
      console.warn("Не удалось очистить localStorage:", err);
    }
    renderAdaptationLog();
    if (state.lastAnalysis && state.lastAnalysis.matched) {
      recalculateAndRenderLast();
    }
  });
}

function renderSpeciesSelector() {
  const grid = document.getElementById("speciesGrid");
  grid.innerHTML = "";

  state.animals.forEach((animal) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "species-card";
    btn.dataset.id = animal.id;
    btn.innerHTML = `
      <div class="species-card-top">
        <span>${escapeHtml(animal.icon)}</span>
        <span>${escapeHtml(animal.name)}</span>
      </div>
      <span class="species-latin">${escapeHtml(animal.latin)}</span>
    `;
    btn.addEventListener("click", () => selectSpecies(animal.id));
    grid.appendChild(btn);
  });
}

function selectSpecies(speciesId) {
  state.selectedSpeciesId = speciesId;
  const animal = state.animals.find((a) => a.id === speciesId);
  if (!animal) return;

  document.querySelectorAll(".species-card").forEach((card) => {
    card.classList.toggle("active", card.dataset.id === speciesId);
  });

  document.getElementById("speciesSummary").textContent = animal.description;

  const presetsContainer = document.getElementById("presetsContainer");
  presetsContainer.innerHTML = "";
  (animal.sampleSignals || []).forEach((sample) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "preset-chip";
    chip.textContent = sample.label;
    chip.addEventListener("click", () => {
      document.getElementById("modalitySelect").value = sample.modality;
      document.getElementById("signalInput").value = sample.signal;
      document.getElementById("contextInput").value = sample.context;
      runTranslation();
    });
    presetsContainer.appendChild(chip);
  });

  if (document.getElementById("signalInput").value.trim()) {
    runTranslation(true);
  }
}

function showState(mode) {
  const section = document.getElementById("resultSection");
  section.classList.remove("hidden");

  ["loadingState", "errorState", "insufficientState", "successState"].forEach((id) => {
    document.getElementById(id).classList.add("hidden");
  });

  if (mode === "loading") document.getElementById("loadingState").classList.remove("hidden");
  if (mode === "error") document.getElementById("errorState").classList.remove("hidden");
  if (mode === "insufficient") document.getElementById("insufficientState").classList.remove("hidden");
  if (mode === "success") document.getElementById("successState").classList.remove("hidden");
}

function runTranslation(instant = false) {
  const signalText = document.getElementById("signalInput").value.trim();
  const contextText = document.getElementById("contextInput").value.trim();
  const modality = document.getElementById("modalitySelect").value;

  if (!signalText) {
    showState("error");
    document.getElementById("errorMessage").textContent = "Введите описание сигнала животного для анализа.";
    return;
  }

  if (!instant) {
    showState("loading");
  }

  setTimeout(() => {
    const result = evaluateSignal({
      speciesId: state.selectedSpeciesId,
      signalText,
      contextText,
      modality
    });

    state.lastAnalysis = result;

    if (!result.matched) {
      renderInsufficientData(result);
    } else {
      renderSuccessResult(result);
    }
  }, instant ? 0 : 200);
}

function recalculateAndRenderLast() {
  if (!state.lastAnalysis) return;
  const updated = evaluateSignal({
    speciesId: state.lastAnalysis.animal.id,
    signalText: state.lastAnalysis.signalText,
    contextText: state.lastAnalysis.contextText,
    modality: state.lastAnalysis.modality
  });
  state.lastAnalysis = updated;

  if (!updated.matched) {
    renderInsufficientData(updated);
  } else {
    renderSuccessResult(updated);
  }
}

function evaluateSignal({ speciesId, signalText, contextText, modality }) {
  const animal = state.animals.find((a) => a.id === speciesId);
  const speciesRules = state.rules.filter((r) => r.speciesId === speciesId);

  const normSignal = signalText.toLowerCase();
  const normContext = contextText.toLowerCase();

  let bestCandidate = null;

  for (const rule of speciesRules) {
    const matchedKeywords = (rule.keywords || []).filter((kw) => normSignal.includes(kw.toLowerCase()));
    const matchedContext = (rule.contextKeywords || []).filter((kw) => normContext.includes(kw.toLowerCase()));
    const modalityMatch = modality === "any" || modality === rule.modality;

    const keywordRatio = matchedKeywords.length / Math.max((rule.keywords || []).length, 1);
    let relevanceScore = matchedKeywords.length * 0.22 + keywordRatio * 0.25;
    if (matchedContext.length > 0) relevanceScore += 0.12;
    if (modality !== "any" && modalityMatch) relevanceScore += 0.08;
    if (modality !== "any" && !modalityMatch) relevanceScore -= 0.15;

    if (!bestCandidate || relevanceScore > bestCandidate.relevanceScore) {
      bestCandidate = {
        rule,
        matchedKeywords,
        matchedContext,
        modalityMatch,
        relevanceScore
      };
    }
  }

  if (!bestCandidate || bestCandidate.matchedKeywords.length === 0 || bestCandidate.relevanceScore < 0.35) {
    return {
      matched: false,
      animal,
      signalText,
      contextText,
      modality,
      speciesRulesCount: speciesRules.length,
      bestCandidate
    };
  }

  const { rule, matchedKeywords, matchedContext, modalityMatch } = bestCandidate;
  const rawDelta = Number(state.adaptation.weights[rule.id] || 0);
  const adaptationDelta = Math.max(-0.15, Math.min(0.15, Number(rawDelta.toFixed(2))));

  const keywordBonus = Math.min(matchedKeywords.length * 0.03, 0.10);
  const contextBonus = Math.min(matchedContext.length * 0.03, 0.06);
  const modalityAdjust = modality === "any" ? 0 : (modalityMatch ? 0.02 : -0.08);

  const rawConfidence = Number(rule.baseConfidence) + keywordBonus + contextBonus + modalityAdjust + adaptationDelta;
  const finalConfidence = Math.max(0.20, Math.min(0.92, Number(rawConfidence.toFixed(2))));

  const linkedSources = (rule.sourceIds || [])
    .map((id) => state.sources.find((s) => s.id === id))
    .filter(Boolean);

  return {
    matched: true,
    animal,
    signalText,
    contextText,
    modality,
    rule,
    matchedKeywords,
    matchedContext,
    modalityMatch,
    adaptationDelta,
    keywordBonus,
    contextBonus,
    modalityAdjust,
    finalConfidence,
    linkedSources
  };
}

function renderInsufficientData(result) {
  showState("insufficient");
  const { animal, signalText, contextText, speciesRulesCount } = result;

  document.getElementById("insufficientTitle").textContent =
    `Недостаточно проверяемых данных для вида «${animal.name}»`;

  document.getElementById("insufficientReason").textContent =
    `В базе знаний для вида ${animal.name} (${animal.latin}) проверено правил: ${speciesRulesCount}. ` +
    `Введённое описание не содержит устойчивых поведенческих или акустических маркеров, подтверждённых источниками. ` +
    `Чтобы не выдавать домыслы за научный факт, трактовка не сформирована.`;

  document.getElementById("insufficientBreakdown").innerHTML = `
    <strong>Зафиксированные входные данные:</strong><br/>
    • <strong>Вид:</strong> ${escapeHtml(animal.name)} (${escapeHtml(animal.latin)})<br/>
    • <strong>Сигнал:</strong> «${escapeHtml(signalText)}»<br/>
    • <strong>Контекст:</strong> ${contextText ? escapeHtml(contextText) : "не указан"}<br/>
    • <strong>Рекомендация:</strong> уточните положение ушей, хвоста, тип звука или обстановку вокруг животного.
  `;
}

function renderSuccessResult(res) {
  showState("success");

  document.getElementById("traceSpecies").textContent = `${res.animal.icon} ${res.animal.name} (${res.animal.latin})`;
  document.getElementById("traceSignal").textContent = res.signalText;
  document.getElementById("traceContext").textContent = res.contextText || "Не указан (оценка только по сигналу)";

  const traceRules = document.getElementById("traceRules");
  traceRules.innerHTML = "";
  const items = [
    `Правило: ${res.rule.id}`,
    `Совпавшие маркеры: ${res.matchedKeywords.join(", ")}`,
    res.matchedContext.length
      ? `Контекстные маркеры: ${res.matchedContext.join(", ")}`
      : "Контекстные совпадения: 0",
    ...(res.rule.appliedFeatures || [])
  ];
  items.forEach((text) => {
    const li = document.createElement("li");
    li.textContent = text;
    traceRules.appendChild(li);
  });

  const pct = Math.round(res.finalConfidence * 100);
  document.getElementById("confidenceBadge").textContent = `Уверенность: ${pct}%`;
  document.getElementById("mainInterpretation").textContent = res.rule.interpretation;
  document.getElementById("mainExplanation").textContent = res.rule.explanation;
  document.getElementById("confidencePercentText").textContent = `${pct}% (макс. порог 92%)`;
  document.getElementById("confidenceFill").style.width = `${pct}%`;

  const basePct = Math.round(res.rule.baseConfidence * 100);
  const kwPct = Math.round(res.keywordBonus * 100);
  const ctxPct = Math.round(res.contextBonus * 100);
  const modPct = Math.round(res.modalityAdjust * 100);
  const adaptPct = Math.round(res.adaptationDelta * 100);

  document.getElementById("confidenceFormulaText").textContent =
    `Расчёт: база ${basePct}% + маркеры ${kwPct >= 0 ? "+" : ""}${kwPct}% + контекст +${ctxPct}% ` +
    `+ канал ${modPct >= 0 ? "+" : ""}${modPct}% + адаптация ${adaptPct >= 0 ? "+" : ""}${adaptPct}% = ${pct}%`;

  const statusNote = document.getElementById("adaptationStatusNote");
  if (adaptPct !== 0) {
    statusNote.textContent = `Активна пользовательская поправка веса: ${adaptPct > 0 ? "+" : ""}${adaptPct}% (ограничение ±15%).`;
  } else {
    statusNote.textContent = "Используется исходный научный вес правила (поправок нет).";
  }

  const altList = document.getElementById("alternativesList");
  altList.innerHTML = "";
  (res.rule.alternatives || []).forEach((alt) => {
    const li = document.createElement("li");
    li.className = "alt-item";
    li.innerHTML = `
      <div class="alt-header">
        <span>${escapeHtml(alt.text)}</span>
        <span>~${Math.round(alt.probability * 100)}%</span>
      </div>
      <div class="muted">${escapeHtml(alt.condition)}</div>
    `;
    altList.appendChild(li);
  });

  const srcList = document.getElementById("sourcesList");
  srcList.innerHTML = "";
  (res.linkedSources || []).forEach((src) => {
    const li = document.createElement("li");
    li.className = "source-item";
    li.innerHTML = `
      <div><strong>${escapeHtml(src.authors)} (${escapeHtml(String(src.year))})</strong></div>
      <div><a href="${escapeHtml(src.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(src.title)} ↗</a></div>
      <div class="muted">${escapeHtml(src.journal)}</div>
      <p style="margin:6px 0 0;">${escapeHtml(src.summary)}</p>
    `;
    srcList.appendChild(li);
  });
}

function applyFeedback() {
  if (!state.lastAnalysis || !state.lastAnalysis.matched) return;

  const reasonKey = document.getElementById("feedbackReasonSelect").value;
  const feedbackInfo = FEEDBACK_DELTAS[reasonKey];
  if (!feedbackInfo) return;

  const rule = state.lastAnalysis.rule;
  const prevDelta = Number(state.adaptation.weights[rule.id] || 0);
  const nextDelta = Math.max(
    -0.15,
    Math.min(0.15, Number((prevDelta + feedbackInfo.delta).toFixed(2)))
  );

  state.adaptation.weights[rule.id] = nextDelta;

  state.adaptation.history.unshift({
    timestamp: new Date().toLocaleTimeString("ru-RU", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit"
    }),
    species: state.lastAnalysis.animal.name,
    ruleId: rule.id,
    interpretation: rule.interpretation,
    reason: feedbackInfo.label,
    prevWeight: Math.round((rule.baseConfidence + prevDelta) * 100),
    newWeight: Math.round((rule.baseConfidence + nextDelta) * 100),
    capped: Math.abs(nextDelta) === 0.15
  });

  saveAdaptation();
  recalculateAndRenderLast();
}

function renderAdaptationLog() {
  const container = document.getElementById("adaptationLogContainer");
  const countEl = document.getElementById("adaptationCount");
  if (!container || !countEl) return;

  countEl.textContent = state.adaptation.history.length;

  if (state.adaptation.history.length === 0) {
    container.innerHTML = `<p class="muted">Изменений весов пока нет. Используются исходные значения из <code>data/rules.json</code>.</p>`;
    return;
  }

  const rows = state.adaptation.history
    .map(
      (item) => `
    <tr>
      <td>${escapeHtml(item.timestamp)}</td>
      <td>${escapeHtml(item.species)}</td>
      <td><code>${escapeHtml(item.ruleId)}</code></td>
      <td>${escapeHtml(item.reason)}</td>
      <td>${item.prevWeight}% → <strong>${item.newWeight}%</strong> ${item.capped ? "(достигнут лимит ±15%)" : ""}</td>
    </tr>
  `
    )
    .join("");

  container.innerHTML = `
    <table class="log-table">
      <thead>
        <tr>
          <th>Время</th>
          <th>Вид</th>
          <th>Правило</th>
          <th>Обоснование</th>
          <th>Вес правила</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

init();