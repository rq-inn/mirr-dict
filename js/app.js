const state = {
  languages: [],
  messages: {},
  currentLanguage: "L2",
  pdfjsLib: null,
  screen: "start",
  statusKey: "status_ready",
  statusDetail: "",
  loadedCsvEntries: [],
  storedEntries: [],
  csvFileName: "",
  leftPdf: null,
  leftPdfDoc: null,
  leftPdfUrl: "",
  rightPdf: null,
  rightPdfDoc: null,
  rightPdfUrl: "",
  leftPage: 1,
  rightPage: 1,
  leftRenderedRange: null,
  rightRenderedRange: null,
  form: {
    english: "",
    japanese: ""
  },
  activeEntryIndex: -1,
  dictionaryModalOpen: false,
  dictionarySearchQuery: "",
  dictionarySelectedKey: "",
  lastFocusedField: "english",
  transporterMode: "unknown",
  pendingTransportRequests: new Map(),
  workspaceCardPosition: { x: 0, y: 0 },
  workspaceCardPositionStored: false,
  selectionTooltip: {
    visible: false,
    text: "",
    loading: false,
    x: 0,
    y: 0,
    sourceText: "",
    stage: "",
    error: "",
    detail: ""
  }
};

const TRANSPORTER_RESPONSE_TIMEOUT = 12000;
const TRANSPORTER_ENABLED = false;
const DEFAULT_TEMPLATE_HEADER = ["English", "japanese"];
const DICTIONARY_STORAGE_KEY = "dictionary-maker:entries";
const WORKSPACE_CARD_POSITION_KEY = "dictionary-maker:workspace-card-position";
const PDF_JS_CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.3.136/pdf.min.mjs";
const PDF_WORKER_CDN = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.3.136/pdf.worker.min.mjs";
const PDF_CMAP_URL = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.3.136/cmaps/";
let elements = {};
let pdfRenderSequence = 0;
const pdfPendingScrollPosition = new Map();
let workspaceCardDragState = null;
let selectionTooltipRequestId = 0;
let selectionTooltipTimer = null;
let lastPointerPosition = { x: 0, y: 0 };

function isLocalHost() {
  return /^(127\.0\.0\.1|localhost)$/i.test(window.location.hostname);
}

document.addEventListener("DOMContentLoaded", async () => {
  try {
    await Promise.all([loadLanguages(), loadMessages(), loadPdfJs()]);
    syncDocumentTitle();
    loadStoredDictionaryEntries();
    loadWorkspaceCardPosition();
    detectInitialLanguage();
    if (TRANSPORTER_ENABLED) {
      bindTransporterResponseBridge();
    } else {
      updateTransporterMode("disabled", { silent: true });
    }
    render();
    bindEvents();
  } catch (error) {
    console.error(error);
    document.getElementById("app").innerHTML = `
      <main class="mobile-blocker">${escapeHtml(t("startup_error", "L1"))}</main>
    `;
  }
});

async function loadCsv(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load ${url}`);
  }
  return response.text();
}

async function loadPdfJs() {
  try {
    const pdfjsLib = await import(PDF_JS_CDN);
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_CDN;
    state.pdfjsLib = pdfjsLib;
  } catch (error) {
    console.warn("PDF.js could not be loaded. Falling back to the browser PDF viewer.", error);
    state.pdfjsLib = null;
  }
}

function loadStoredDictionaryEntries() {
  try {
    const raw = window.localStorage.getItem(DICTIONARY_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    state.storedEntries = parsed
      .map((entry) => ({
        english: String(entry?.english || "").trim(),
        japanese: String(entry?.japanese || "").trim()
      }))
      .filter((entry) => entry.english || entry.japanese);
  } catch (error) {
    console.warn("Failed to load stored dictionary entries.", error);
  }
}

function persistDictionaryEntries() {
  try {
    window.localStorage.setItem(DICTIONARY_STORAGE_KEY, JSON.stringify(state.storedEntries));
  } catch (error) {
    console.warn("Failed to persist dictionary entries.", error);
  }
}

function loadWorkspaceCardPosition() {
  state.workspaceCardPosition = { x: 0, y: 0 };
  state.workspaceCardPositionStored = false;
}

function persistWorkspaceCardPosition() {
  try {
    window.localStorage.setItem(WORKSPACE_CARD_POSITION_KEY, JSON.stringify(state.workspaceCardPosition));
    state.workspaceCardPositionStored = true;
  } catch (error) {
    console.warn("Failed to persist workspace card position.", error);
  }
}

function parseCsv(text) {
  const normalizedText = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < normalizedText.length; i += 1) {
    const char = normalizedText[i];
    const next = normalizedText[i + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        cell += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      row.push(cell);
      cell = "";
      continue;
    }

    if ((char === "\n" || char === "\r") && !inQuotes) {
      if (char === "\r" && next === "\n") i += 1;
      row.push(cell);
      if (row.length > 1 || row[0]) rows.push(row.map((value) => value.trim()));
      row = [];
      cell = "";
      continue;
    }

    cell += char;
  }

  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row.map((value) => value.trim()));
  }

  return rows;
}

function stringifyCsv(rows) {
  return rows
    .map((row) => row.map((cell) => csvCell(cell)).join(","))
    .join("\r\n");
}

function normalizeHeaderCell(value) {
  return String(value || "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase();
}

function isEnglishHeader(value) {
  return /^(english|l1|en|en_name|name_en|英語)$/.test(value);
}

function isJapaneseHeader(value) {
  return /^(japanese|l2|ja|jp|jp_name|name_ja|name_jp|日本語)$/.test(value);
}

function csvCell(value) {
  const text = String(value ?? "");
  if (!/[",\n\r]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

async function loadLanguages() {
  const [header, ...rows] = parseCsv(await loadCsv("./data/language.csv"));
  const numberIndex = header.indexOf("Number");
  const labelIndex = header.indexOf("language");
  state.languages = rows.map((cols) => ({
    number: cols[numberIndex],
    label: cols[labelIndex]
  }));
}

async function loadMessages() {
  const [header, ...rows] = parseCsv(await loadCsv("./data/message.csv"));
  const keyIndex = header.indexOf("key");
  const l1Index = header.indexOf("name_L1");
  const l2Index = header.indexOf("name_L2");
  const l3Index = header.indexOf("name_L3");

  state.messages = {};
  rows.forEach((cols) => {
    state.messages[cols[keyIndex]] = {
      L1: cols[l1Index] || "",
      L2: cols[l2Index] || "",
      L3: cols[l3Index] || ""
    };
  });
}

function detectInitialLanguage() {
  const lang = (navigator.language || "").toLowerCase();
  if (lang.startsWith("ja")) {
    state.currentLanguage = "L2";
  } else if (lang.startsWith("zh")) {
    state.currentLanguage = "L3";
  } else {
    state.currentLanguage = "L1";
  }
}

function t(key, language = state.currentLanguage) {
  return state.messages[key]?.[language] || state.messages[key]?.L1 || key;
}

function syncDocumentTitle() {
  document.title = t("app_title", "L2") || "Mirr-Dict（ミルディクト）";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function render() {
  const app = document.getElementById("app");
  app.innerHTML = `
    <div class="app-shell">
      ${renderStartScreen()}
      ${renderCreditScreen()}
      ${renderGuidanceScreen()}
      ${renderMainScreen()}
      ${renderDictionaryModal()}
    </div>
  `;
  cacheElements();
  renderPdfPreviews();
  bindPdfScrollers();
}

function renderStartScreen() {
  return `
    <section class="screen center-screen ${state.screen === "start" ? "active" : ""}" data-screen="start">
      <div class="panel start-panel">
        <div class="start-title-row">
          <img class="start-icon" src="./image/icon-192.png" alt="${escapeHtml(t("app_title"))}">
          <h1 class="title">${escapeHtml(t("app_title"))}</h1>
        </div>
        <p class="subtitle">${escapeHtml(t("app_subtitle"))}</p>
        <div class="actions">
          <button class="primary" data-action="go-guidance">${escapeHtml(t("push_start"))}</button>
          <button data-action="go-credit">${escapeHtml(t("credit"))}</button>
        </div>
      </div>
    </section>
  `;
}

function renderCreditScreen() {
  return `
    <section class="screen center-screen ${state.screen === "credit" ? "active" : ""}" data-screen="credit">
      <div class="panel">
        <div class="panel-header">
          <h2>${escapeHtml(t("credit"))}</h2>
        </div>
        <div class="guide-list">
          <div class="guide-block"><p>${escapeHtml(t("credit_line_1"))}</p></div>
          <div class="guide-block"><p>${escapeHtml(t("credit_line_2"))}</p></div>
          <div class="guide-block"><p>${escapeHtml(t("credit_line_3"))}</p></div>
        </div>
        <div class="actions" style="margin-top:18px">
          <button data-action="go-start">${escapeHtml(t("return_top"))}</button>
        </div>
      </div>
    </section>
  `;
}

function renderGuidanceScreen() {
  return `
    <section class="screen center-screen ${state.screen === "guidance" ? "active" : ""}" data-screen="guidance">
      <div class="panel">
        <div class="panel-header">
          <h2>${escapeHtml(t("guidance_title"))}</h2>
          ${renderLanguageControl()}
        </div>
        <p class="subtitle">${escapeHtml(t("guidance_body"))}</p>
        <div class="guide-list">
          <div class="guidance-top-cards">
            <div class="guide-block">
              <p>${escapeHtml(t("dictionary_optional"))}</p>
              <label class="button-like ${state.csvFileName ? "is-loaded" : ""}">
                ${escapeHtml(t("load_dictionary_csv"))}
                <input id="csvInput" type="file" accept=".csv,text/csv" class="hidden">
              </label>
            </div>
            <div class="guide-block">
              <p>${escapeHtml(t("download_dictionary_form"))}</p>
              <button data-action="download-template">${escapeHtml(t("download"))}</button>
            </div>
          </div>
          <div class="guidance-pdf-cards">
            <article class="guide-block pdf-load-card" data-drop-role="left">
              <h3>${escapeHtml(t("pdf_left_load"))}</h3>
              <label class="button-like ${state.leftPdf ? "is-loaded" : ""}">
                ${escapeHtml(t("pdf_left_load"))}
                <input id="leftPdfInput" type="file" accept="application/pdf" class="hidden">
              </label>
              <div class="file-name">${escapeHtml(getLoadedFileName(state.leftPdf))}</div>
            </article>
            <article class="guide-block pdf-load-card" data-drop-role="right">
              <h3>${escapeHtml(t("pdf_right_load"))}</h3>
              <label class="button-like ${state.rightPdf ? "is-loaded" : ""}">
                ${escapeHtml(t("pdf_right_load"))}
                <input id="rightPdfInput" type="file" accept="application/pdf" class="hidden">
              </label>
              <div class="file-name">${escapeHtml(getLoadedFileName(state.rightPdf))}</div>
            </article>
          </div>
        </div>
        <div class="actions" style="margin-top:18px">
          <button data-action="go-start">${escapeHtml(t("back"))}</button>
          <button class="primary" data-action="begin-workspace">${escapeHtml(t("begin"))}</button>
        </div>
      </div>
    </section>
  `;
}

function renderMainScreen() {
  return `
    <section class="screen workspace ${state.screen === "main" ? "active" : ""}" data-screen="main">
      <div class="panel main-panel">
        <div class="workspace-header">
          <div class="workspace-brand-area">
            <div class="workspace-brand">
              <img class="workspace-brand-icon" src="./image/icon-192.png" alt="${escapeHtml(t("app_title"))}">
              <div class="workspace-brand-text">${escapeHtml(t("app_title"))}</div>
            </div>
          </div>
          <div class="workspace-control-area">
            <div class="workspace-topline">
              <div class="workspace-topline-left">
                <div class="workspace-topline-file">
                  <span class="workspace-section-title">${escapeHtml(t("loaded_file"))}</span>
                  <span class="workspace-topline-file-name">${escapeHtml(getDisplayDictionaryLabel())}</span>
                </div>
              </div>
              <div class="workspace-entry-card">
                <div class="dictionary-entry-row">
                  <label class="entry-inline-field">
                    <span class="entry-inline-label">${escapeHtml(t("english_box"))}</span>
                    <input id="englishInput" name="english" type="text" value="${escapeHtml(state.form.english)}">
                  </label>
                  <label class="entry-inline-field">
                    <span class="entry-inline-label">${escapeHtml(t("japanese_box"))}</span>
                    <input id="japaneseInput" name="japanese" type="text" value="${escapeHtml(state.form.japanese)}">
                  </label>
                  <div class="entry-actions">
                    <button type="button" class="primary" data-action="register-entry">${escapeHtml(t("register"))}</button>
                    <button type="button" class="danger" data-action="delete-entry">${escapeHtml(t("delete"))}</button>
                    <button type="button" data-action="open-dictionary">${escapeHtml(t("list"))}</button>
                    <button type="button" data-action="save-csv">${escapeHtml(t("csv_save"))}</button>
                  </div>
                </div>
              </div>
              <div class="workspace-topline-right">
                ${renderLanguageControl()}
                <button data-action="return-guidance">${escapeHtml(t("back"))}</button>
              </div>
            </div>
          </div>
        </div>
        ${renderStatusText()}
        <div class="pdf-grid">
          <article class="pdf-pane">
            <div class="pdf-pane-header">
              <div class="pdf-pane-title-group">
                <h3>${escapeHtml(t("left_pdf"))}</h3>
                <div class="pdf-pane-file">${escapeHtml(getLoadedFileName(state.leftPdf))}</div>
              </div>
              <label class="page-control">
                <span>${escapeHtml(t("page"))}</span>
                <span class="page-spinner">
                  <input id="leftPageInput" type="number" min="1" max="${escapeHtml(String(getPageInputMax("left")))}" value="${escapeHtml(String(state.leftPage))}">
                  <span class="page-spinner-buttons">
                    <button type="button" class="page-step-button is-up" data-action="step-page" data-side="left" data-step="-1" aria-label="Previous page">▲</button>
                    <button type="button" class="page-step-button is-down" data-action="step-page" data-side="left" data-step="1" aria-label="Next page">▼</button>
                  </span>
                </span>
              </label>
            </div>
            <div class="pdf-view" data-side="left">
              ${renderPdfFrame("left")}
            </div>
          </article>
          <article class="pdf-pane">
            <div class="pdf-pane-header">
              <div class="pdf-pane-title-group">
                <h3>${escapeHtml(t("right_pdf"))}</h3>
                <div class="pdf-pane-file">${escapeHtml(getLoadedFileName(state.rightPdf))}</div>
              </div>
              <label class="page-control">
                <span>${escapeHtml(t("page"))}</span>
                <span class="page-spinner">
                  <input id="rightPageInput" type="number" min="1" max="${escapeHtml(String(getPageInputMax("right")))}" value="${escapeHtml(String(state.rightPage))}">
                  <span class="page-spinner-buttons">
                    <button type="button" class="page-step-button is-up" data-action="step-page" data-side="right" data-step="-1" aria-label="Previous page">▲</button>
                    <button type="button" class="page-step-button is-down" data-action="step-page" data-side="right" data-step="1" aria-label="Next page">▼</button>
                  </span>
                </span>
              </label>
            </div>
            <div class="pdf-view" data-side="right">
              ${renderPdfFrame("right")}
            </div>
          </article>
        </div>
        <a class="workspace-logo-link" href="https://rq-inn.com/" target="_blank" rel="noreferrer">
          <img src="./image/rq-inn-logo.png" alt="${escapeHtml(t("homepage_logo_alt"))}">
        </a>
        ${renderSelectionTooltip()}
      </div>
    </section>
  `;
}

function renderSelectionTooltip() {
  if (!state.selectionTooltip.visible) return "";
  const stage = state.selectionTooltip.stage || "";
  const sourceText = state.selectionTooltip.sourceText || "";
  const bodyText = state.selectionTooltip.loading
    ? "Translating..."
    : (state.selectionTooltip.text || state.selectionTooltip.error || "");
  const detailText = state.selectionTooltip.detail || "";
  return `
    <div
      class="translation-popover ${state.selectionTooltip.loading ? "is-loading" : ""}"
      id="selectionTranslationPopover"
      style="left:${escapeHtml(String(state.selectionTooltip.x))}px; top:${escapeHtml(String(state.selectionTooltip.y))}px;"
    >
      <div class="translation-popover-stage">${escapeHtml(stage)}</div>
      <div class="translation-popover-source">${escapeHtml(sourceText)}</div>
      <div class="translation-popover-body">${escapeHtml(bodyText)}</div>
      ${detailText ? `<div class="translation-popover-detail">${escapeHtml(detailText)}</div>` : ""}
    </div>
  `;
}

function renderStatusText() {
  const shouldHide = state.statusKey === "status_ready" && !state.statusDetail;
  if (shouldHide) return "";
  return `
    <div class="status-text ${state.statusKey.startsWith("error_") || state.statusKey === "translation_unavailable" ? "is-error" : ""}">
      ${escapeHtml(t(state.statusKey))}
      ${state.statusDetail ? ` ${escapeHtml(state.statusDetail)}` : ""}
    </div>
  `;
}

function renderPdfFrame(side) {
  const doc = side === "left" ? state.leftPdfDoc : state.rightPdfDoc;

  if (doc) {
    return `<div class="pdf-render-host" data-side="${escapeHtml(side)}"></div>`;
  }

  if (!doc) {
    return `<div class="file-name">${escapeHtml(t("no_file_selected"))}</div>`;
  }
  return "";
}

function renderDictionaryModal() {
  const entries = getFilteredDictionaryEntries();
  const selectedEntry = getEntryByKey(state.dictionarySelectedKey);
  const canDeleteSelected = Boolean(selectedEntry && isStoredDictionaryEntry(selectedEntry));
  return `
    <div class="dictionary-modal-backdrop ${state.dictionaryModalOpen ? "visible" : ""}" id="dictionaryModalBackdrop">
      <div class="dictionary-modal" role="dialog" aria-modal="true">
        <div class="panel-header">
          <h2>${escapeHtml(t("dictionary_list"))}</h2>
          <button data-action="close-dictionary">${escapeHtml(t("close"))}</button>
        </div>
        <div class="dictionary-modal-search">
          <input
            id="dictionarySearchInput"
            type="text"
            placeholder="${escapeHtml(t("dictionary_search_placeholder"))}"
            value="${escapeHtml(state.dictionarySearchQuery)}"
          >
        </div>
        <div class="dictionary-list">
          ${entries.length ? entries.map((entry) => `
            <div class="dictionary-row ${isDictionaryEntrySelected(entry) ? "is-selected" : ""}" data-action="select-dictionary-entry" data-entry-key="${escapeHtml(getDictionaryEntryKey(entry))}">
              <div>${escapeHtml(entry.english || "-")}</div>
              <div>${escapeHtml(entry.japanese || "-")}</div>
              <div class="actions">
                ${isStoredDictionaryEntry(entry)
                  ? `<button class="danger" data-action="delete-list-entry" data-entry-key="${escapeHtml(getDictionaryEntryKey(entry))}">${escapeHtml(t("delete"))}</button>`
                  : ""}
              </div>
            </div>
          `).join("") : `<div class="file-name">${escapeHtml(t("empty_dictionary"))}</div>`}
        </div>
        <div class="actions dictionary-modal-actions">
          <button
            class="danger"
            data-action="delete-list-entry"
            data-entry-key="${escapeHtml(state.dictionarySelectedKey)}"
            ${canDeleteSelected ? "" : "disabled"}
          >${escapeHtml(t("delete"))}</button>
          <button class="primary" data-action="confirm-dictionary" ${state.dictionarySelectedKey ? "" : "disabled"}>${escapeHtml(t("confirm"))}</button>
        </div>
      </div>
    </div>
  `;
}

function renderLanguageControl() {
  return `
    <label class="language-control">
      <span>${escapeHtml(t("language_label"))}</span>
      <select class="language-select" name="language">
        ${state.languages.map((language) => `
          <option value="${escapeHtml(language.number)}" ${language.number === state.currentLanguage ? "selected" : ""}>
            ${escapeHtml(language.label)}
          </option>
        `).join("")}
      </select>
    </label>
  `;
}

function cacheElements() {
  elements.csvInput = document.getElementById("csvInput");
  elements.leftPdfInput = document.getElementById("leftPdfInput");
  elements.rightPdfInput = document.getElementById("rightPdfInput");
  elements.leftPageInput = document.getElementById("leftPageInput");
  elements.rightPageInput = document.getElementById("rightPageInput");
  elements.englishInput = document.getElementById("englishInput");
  elements.japaneseInput = document.getElementById("japaneseInput");
}

function bindEvents() {
  document.addEventListener("click", handleClick);
  document.addEventListener("change", handleChange);
  document.addEventListener("input", handleInput);
  document.addEventListener("focusin", handleFocus, true);
  bindSelectionTooltipEvents();
  bindDropZones();
}

function handleClick(event) {
  const actionEl = event.target.closest("[data-action]");
  if (!actionEl) return;
  event.preventDefault();

  const { action } = actionEl.dataset;

  if (action === "go-guidance") {
    state.screen = "guidance";
    rerender();
    return;
  }

  if (action === "go-credit") {
    state.screen = "credit";
    rerender();
    return;
  }

  if (action === "go-start") {
    state.screen = "start";
    rerender();
    return;
  }

  if (action === "return-guidance") {
    state.screen = "guidance";
    rerender();
    return;
  }

  if (action === "begin-workspace") {
    if (!hasLoadedPdf("left") || !hasLoadedPdf("right")) {
      setStatus("error_no_pdf");
      return;
    }
    state.screen = "main";
    setStatus("status_ready");
    rerender();
    return;
  }

  if (action === "download-template") {
    downloadTemplate();
    return;
  }

  if (action === "step-page") {
    const side = actionEl.dataset.side;
    const step = Number(actionEl.dataset.step) || 0;
    if (side !== "left" && side !== "right") return;
    const pageKey = side === "left" ? "leftPage" : "rightPage";
    const nextPage = Math.min(getPageInputMax(side), Math.max(1, state[pageKey] + step));
    setPdfPage(side, nextPage);
    return;
  }

  if (action === "translate-entry") {
    translateCurrentForm().catch((error) => {
      console.error(error);
      setStatus("translation_unavailable");
    });
    return;
  }

  if (action === "register-entry") {
    registerCurrentEntry();
    return;
  }

  if (action === "delete-entry") {
    deleteCurrentEntry();
    return;
  }

  if (action === "save-csv") {
    saveDictionaryCsv();
    return;
  }

  if (action === "open-dictionary") {
    state.dictionaryModalOpen = true;
    state.dictionarySearchQuery = "";
    syncDictionarySelectionFromForm();
    ensureDictionarySelection();
    rerender();
    return;
  }

  if (action === "close-dictionary") {
    state.dictionaryModalOpen = false;
    rerender();
    return;
  }

  if (action === "select-dictionary-entry") {
    const entry = getEntryByKey(actionEl.dataset.entryKey || "");
    if (!entry) return;
    state.dictionarySelectedKey = getDictionaryEntryKey(entry);
    rerender();
    return;
  }

  if (action === "confirm-dictionary") {
    confirmSelectedDictionaryEntry();
    return;
  }

  if (action === "delete-list-entry") {
    deleteEntryByKey(actionEl.dataset.entryKey || "");
    return;
  }
}

function handleChange(event) {
  const target = event.target;

  if (target.classList?.contains("language-select")) {
    state.currentLanguage = target.value;
    rerender();
    return;
  }

  if (target.id === "csvInput" && target.files?.[0]) {
    importDictionaryCsv(target.files[0]).catch((error) => {
      console.error(error);
      setStatus("error_csv_header");
    });
    target.value = "";
    return;
  }

  if (target.id === "leftPdfInput" && target.files?.[0]) {
    attachPdf("left", target.files[0]);
    target.value = "";
    return;
  }

  if (target.id === "rightPdfInput" && target.files?.[0]) {
    attachPdf("right", target.files[0]);
    target.value = "";
    return;
  }

  if (target.id === "leftPageInput") {
    const page = Math.min(getPageInputMax("left"), Math.max(1, Number(target.value) || 1));
    setPdfPage("left", page);
    return;
  }

  if (target.id === "rightPageInput") {
    const page = Math.min(getPageInputMax("right"), Math.max(1, Number(target.value) || 1));
    setPdfPage("right", page);
    return;
  }

  if (target.id === "dictionarySearchInput") {
    state.dictionarySearchQuery = target.value;
    rerender();
  }
}

function handleInput(event) {
  if (event.target.id === "englishInput") {
    state.form.english = event.target.value;
  }
  if (event.target.id === "japaneseInput") {
    state.form.japanese = event.target.value;
  }
  if (event.target.id === "dictionarySearchInput") {
    const selectionStart = event.target.selectionStart;
    const selectionEnd = event.target.selectionEnd;
    state.dictionarySearchQuery = event.target.value;
    ensureDictionarySelection();
    rerender();
    const searchInput = document.getElementById("dictionarySearchInput");
    if (searchInput) {
      searchInput.focus();
      if (typeof selectionStart === "number" && typeof selectionEnd === "number") {
        searchInput.setSelectionRange(selectionStart, selectionEnd);
      }
    }
  }
}

function handleFocus(event) {
  if (event.target.id === "englishInput") {
    state.lastFocusedField = "english";
  }
  if (event.target.id === "japaneseInput") {
    state.lastFocusedField = "japanese";
  }
}

function bindDropZones() {
  document.querySelectorAll("[data-drop-role]").forEach((zone) => {
    if (zone.dataset.dropReady === "1") return;
    zone.dataset.dropReady = "1";

    zone.addEventListener("dragover", (event) => {
      event.preventDefault();
      zone.classList.add("dragover");
    });

    zone.addEventListener("dragleave", () => {
      zone.classList.remove("dragover");
    });

    zone.addEventListener("drop", (event) => {
      event.preventDefault();
      zone.classList.remove("dragover");
      const file = event.dataTransfer?.files?.[0];
      if (!file || !/pdf$/i.test(file.name)) return;
      attachPdf(zone.dataset.dropRole, file);
    });
  });
}

function bindSelectionTooltipEvents() {
  if (document.body.dataset.selectionTooltipReady === "1") return;
  document.body.dataset.selectionTooltipReady = "1";

  document.addEventListener("selectionchange", handleSelectionChange);
  document.addEventListener("mouseup", handleSelectionPointerFinish, true);
  document.addEventListener("keyup", handleSelectionPointerFinish, true);
  document.addEventListener("mousedown", trackPointerPosition, true);
  document.addEventListener("mousemove", trackPointerPosition, true);
  window.addEventListener("scroll", () => {
    if (state.selectionTooltip.visible) hideSelectionTooltip();
  }, true);
 }

function trackPointerPosition(event) {
  lastPointerPosition = { x: event.clientX, y: event.clientY };
}

function handleSelectionChange() {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || !selection.toString().trim()) {
    hideSelectionTooltip();
  }
}

function handleSelectionPointerFinish() {
  if (selectionTooltipTimer) {
    window.clearTimeout(selectionTooltipTimer);
  }
  selectionTooltipTimer = window.setTimeout(() => {
    showSelectionTooltipForCurrentSelection().catch((error) => {
      console.warn("Selection translation failed:", error);
      if (state.selectionTooltip.loading) {
        hideSelectionTooltip();
      }
    });
  }, 10);
}

async function showSelectionTooltipForCurrentSelection() {
  if (!TRANSPORTER_ENABLED) {
    hideSelectionTooltip();
    return;
  }

  if (state.screen !== "main") {
    hideSelectionTooltip();
    return;
  }

  const selection = document.getSelection();
  if (!selection || selection.rangeCount < 1 || selection.isCollapsed) {
    hideSelectionTooltip();
    return;
  }

  const range = selection.getRangeAt(0);
  const selectedText = normalizeSelectionText(selection.toString());
  if (!selectedText || selectedText.length > 240) {
    hideSelectionTooltip();
    return;
  }

  const leftView = range.commonAncestorContainer?.nodeType === Node.ELEMENT_NODE
    ? range.commonAncestorContainer.closest?.('.pdf-view[data-side="left"]')
    : range.commonAncestorContainer?.parentElement?.closest?.('.pdf-view[data-side="left"]');

  if (!leftView) {
    hideSelectionTooltip();
    return;
  }

  const position = getSelectionTooltipPosition(range, leftView);
  const requestId = ++selectionTooltipRequestId;
  state.selectionTooltip = {
    visible: true,
    text: "",
    loading: true,
    x: position.x,
    y: position.y,
    sourceText: selectedText,
    stage: `Selected ${selectedText.length} chars`,
    error: "",
    detail: ""
  };
  rerenderSelectionTooltip();

  updateSelectionTooltipState({
    stage: `Sending to Transporter (${state.transporterMode})`
  });

  let translatedText = "";
  try {
    translatedText = await translateWithTransporter(selectedText, "en", "ja", { silent: true });
  } catch (error) {
    if (requestId !== selectionTooltipRequestId) return;
    if (!state.selectionTooltip.visible || state.selectionTooltip.sourceText !== selectedText) return;
    updateSelectionTooltipState({
      loading: false,
      text: "",
      stage: "Transporter error",
      error: "Transporter connected error",
      detail: String(error?.message || error || "Translation failed")
    });
    return;
  }

  if (requestId !== selectionTooltipRequestId) return;
  if (!state.selectionTooltip.visible || state.selectionTooltip.sourceText !== selectedText) return;

  if (!translatedText) {
    updateSelectionTooltipState({
      loading: false,
      text: "",
      stage: "Transporter returned empty text",
      error: "(empty response)",
      detail: `mode=${state.transporterMode}`
    });
    return;
  }

  state.selectionTooltip = {
    visible: true,
    text: translatedText,
    loading: false,
    x: position.x,
    y: position.y,
    sourceText: selectedText,
    stage: `Translated via ${state.transporterMode}`,
    error: "",
    detail: ""
  };
  rerenderSelectionTooltip();
}

function normalizeSelectionText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function getSelectionTooltipPosition(range, container) {
  const rect = range.getBoundingClientRect();
  const containerRect = container.getBoundingClientRect();
  const baseX = rect.width ? rect.left + (rect.width / 2) : lastPointerPosition.x;
  const baseY = rect.bottom ? rect.bottom : lastPointerPosition.y;
  const minX = Math.max(8, containerRect.left + 8);
  const maxX = Math.max(minX, Math.min(window.innerWidth - 328, containerRect.right - 328));
  const x = clamp(baseX - 160, minX, maxX);
  const y = clamp(baseY + 14, Math.max(8, containerRect.top + 8), Math.max(8, window.innerHeight - 96));
  return { x, y };
}

function rerenderSelectionTooltip() {
  const current = document.getElementById("selectionTranslationPopover");
  const panel = document.querySelector(".main-panel");
  if (!panel) return;

  if (!state.selectionTooltip.visible) {
    current?.remove();
    return;
  }

  const next = document.createElement("div");
  next.id = "selectionTranslationPopover";
  next.className = `translation-popover${state.selectionTooltip.loading ? " is-loading" : ""}`;
  next.style.left = `${state.selectionTooltip.x}px`;
  next.style.top = `${state.selectionTooltip.y}px`;
  next.innerHTML = `
    <div class="translation-popover-stage">${escapeHtml(state.selectionTooltip.stage || "")}</div>
    <div class="translation-popover-source">${escapeHtml(state.selectionTooltip.sourceText || "")}</div>
    <div class="translation-popover-body">${escapeHtml(
      state.selectionTooltip.loading
        ? "Translating..."
        : (state.selectionTooltip.text || state.selectionTooltip.error || "")
    )}</div>
    ${(state.selectionTooltip.detail || "") ? `<div class="translation-popover-detail">${escapeHtml(state.selectionTooltip.detail || "")}</div>` : ""}
  `;

  if (current) {
    current.replaceWith(next);
  } else {
    panel.appendChild(next);
  }
}

function hideSelectionTooltip() {
  selectionTooltipRequestId += 1;
  state.selectionTooltip.visible = false;
  state.selectionTooltip.loading = false;
  state.selectionTooltip.text = "";
  state.selectionTooltip.sourceText = "";
  state.selectionTooltip.stage = "";
  state.selectionTooltip.error = "";
  state.selectionTooltip.detail = "";
  rerenderSelectionTooltip();
}

function updateSelectionTooltipState(patch) {
  if (!state.selectionTooltip.visible) return;
  state.selectionTooltip = {
    ...state.selectionTooltip,
    ...patch
  };
  rerenderSelectionTooltip();
}

function rerender() {
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  preservePdfViewScrollPositions();
  render();
  bindDropZones();
  window.scrollTo(scrollX, scrollY);
}

function preservePdfViewScrollPositions() {
  ["left", "right"].forEach((side) => {
    if (pdfPendingScrollPosition.has(side)) return;
    const view = document.querySelector(`.pdf-view[data-side="${side}"]`);
    if (!view) return;
    const host = view.querySelector(`.pdf-render-host[data-side="${side}"]`);
    const wraps = host ? [...host.querySelectorAll(".pdf-page-wrap[data-page-number]")] : [];
    const anchorWrap = wraps.find((wrap) => (wrap.offsetTop + wrap.offsetHeight) > view.scrollTop) || wraps[0];
    if (anchorWrap) {
      pdfPendingScrollPosition.set(side, {
        mode: "anchor",
        targetPage: Number(anchorWrap.dataset.pageNumber) || state[getPageKey(side)] || 1,
        offset: view.scrollTop - anchorWrap.offsetTop
      });
      return;
    }
    pdfPendingScrollPosition.set(side, {
      mode: "exact",
      scrollTop: view.scrollTop
    });
  });
}

function setPdfPage(side, page) {
  const pageKey = getPageKey(side);
  const nextPage = Math.min(getPageInputMax(side), Math.max(1, Number(page) || 1));
  const currentPage = state[pageKey];
  if (state[pageKey] === nextPage) {
    const input = document.getElementById(side === "left" ? "leftPageInput" : "rightPageInput");
    if (input) input.value = String(nextPage);
    return;
  }
  pdfPendingScrollPosition.set(side, {
    mode: "boundary",
    direction: nextPage > currentPage ? "forward" : "backward",
    targetPage: nextPage
  });
  state[pageKey] = nextPage;
  const input = document.getElementById(side === "left" ? "leftPageInput" : "rightPageInput");
  if (input) input.value = String(nextPage);
  renderPdfPreviews();
}

function setStatus(key, detail = "") {
  state.statusKey = key;
  state.statusDetail = detail;
  rerender();
}

function getLoadedFileName(file) {
  return file?.name || t("no_file_selected");
}

function getDisplayFileLabel(file) {
  return shortenLabel(getLoadedFileName(file), 10);
}

function getDisplayDictionaryLabel() {
  return shortenLabel(state.csvFileName || t("no_file_selected"), 10);
}

function getPdfUrlKey(side) {
  return side === "left" ? "leftPdfUrl" : "rightPdfUrl";
}

function updatePdfObjectUrl(side, file) {
  const urlKey = getPdfUrlKey(side);
  if (state[urlKey]) {
    URL.revokeObjectURL(state[urlKey]);
    state[urlKey] = "";
  }
  if (file) {
    state[urlKey] = URL.createObjectURL(file);
  }
}

function hasLoadedPdf(side) {
  const doc = side === "left" ? state.leftPdfDoc : state.rightPdfDoc;
  const file = side === "left" ? state.leftPdf : state.rightPdf;
  return Boolean(doc || file);
}

function getPageMax(side) {
  const doc = side === "left" ? state.leftPdfDoc : state.rightPdfDoc;
  return doc?.numPages || 1;
}

function getPageInputMax(side) {
  const doc = side === "left" ? state.leftPdfDoc : state.rightPdfDoc;
  const file = side === "left" ? state.leftPdf : state.rightPdf;
  if (doc?.numPages) return doc.numPages;
  if (file) return 9999;
  return 1;
}

function getPageKey(side) {
  return side === "left" ? "leftPage" : "rightPage";
}

function getRenderedRangeKey(side) {
  return side === "left" ? "leftRenderedRange" : "rightRenderedRange";
}

function getPageWindow(side) {
  const max = getPageMax(side);
  const current = Math.min(max, Math.max(1, Number(state[getPageKey(side)]) || 1));
  return {
    start: Math.max(1, current - 1),
    end: Math.min(max, current + 1)
  };
}

function shortenLabel(value, maxLength) {
  const text = String(value || "");
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}...`;
}

function createPdfDocumentTask(data, useCMap) {
  const options = { data };
  if (useCMap && !isLocalHost()) {
    options.cMapUrl = PDF_CMAP_URL;
    options.cMapPacked = true;
  }
  return state.pdfjsLib.getDocument(options);
}

function isCMapLoadError(error) {
  const message = String(error?.message || error || "");
  return /Unable to load binary CMap|cmap|CORS/i.test(message);
}

async function loadPdfDocument(data) {
  try {
    return await createPdfDocumentTask(data, true).promise;
  } catch (error) {
    if (!isCMapLoadError(error)) {
      throw error;
    }
    console.warn("Retrying PDF load without CMap support.", error);
    return createPdfDocumentTask(data, false).promise;
  }
}

function attachPdf(side, file) {
  const docKey = side === "left" ? "leftPdfDoc" : "rightPdfDoc";
  const fileKey = side === "left" ? "leftPdf" : "rightPdf";
  const pageKey = side === "left" ? "leftPage" : "rightPage";
  const rangeKey = getRenderedRangeKey(side);

  state[fileKey] = file;
  state[docKey] = null;
  state[pageKey] = 1;
  state[rangeKey] = null;
  updatePdfObjectUrl(side, file);
  state.statusKey = "status_loading";
  state.statusDetail = file.name || "";
  rerender();

  if (!state.pdfjsLib) {
    setStatus("status_pdf_loaded");
    return;
  }

  file.arrayBuffer()
    .then((data) => loadPdfDocument(data))
    .then((doc) => {
      state[docKey] = doc;
      state[pageKey] = 1;
      state[rangeKey] = null;
      setStatus("status_pdf_loaded");
    })
    .catch((error) => {
      console.error(error);
      state[docKey] = null;
      setStatus("error_pdf_load");
    });
}

function renderPdfPreviews() {
  if (state.screen !== "main") return;
  const sequence = ++pdfRenderSequence;
  renderPdfPreviewForSide("left", sequence);
  renderPdfPreviewForSide("right", sequence);
}

async function renderPdfPreviewForSide(side, sequence) {
  const host = document.querySelector(`.pdf-render-host[data-side="${side}"]`);
  const view = document.querySelector(`.pdf-view[data-side="${side}"]`);
  const doc = side === "left" ? state.leftPdfDoc : state.rightPdfDoc;
  if (!host || !view || !doc) return;

  const windowRange = getPageWindow(side);
  state[getRenderedRangeKey(side)] = windowRange;
  const stack = document.createElement("div");
  stack.className = "pdf-page-stack";
  stack.classList.add("preparing");

  try {
    view.dataset.rendering = "1";

    const pages = [];
    for (let pageNumber = windowRange.start; pageNumber <= windowRange.end; pageNumber += 1) {
      const pageWrap = document.createElement("div");
      pageWrap.className = "pdf-page-wrap";
      pageWrap.dataset.pageNumber = String(pageNumber);
      pageWrap.innerHTML = `<div class="file-name">${escapeHtml(`${t("page")} ${pageNumber}`)}</div>`;
      stack.appendChild(pageWrap);
      pages.push(renderSinglePdfPage(side, doc, pageNumber, pageWrap, host.clientWidth, sequence));
    }

    host.appendChild(stack);
    await Promise.allSettled(pages);
    if (sequence !== pdfRenderSequence) return;
    stack.classList.remove("preparing");
    host.replaceChildren(stack);
    applyPendingPdfScrollPosition(side, view);
  } catch (error) {
    console.error(error);
    host.innerHTML = `<div class="file-name">${escapeHtml(t("error_pdf_load"))}</div>`;
  } finally {
    if (stack.parentNode === host && stack.classList.contains("preparing")) {
      stack.remove();
    }
    delete view.dataset.rendering;
  }
}

function applyPendingPdfScrollPosition(side, view) {
  const pending = pdfPendingScrollPosition.get(side);
  if (!pending || !view) return;
  const host = view.querySelector(`.pdf-render-host[data-side="${side}"]`);
  const wraps = host ? [...host.querySelectorAll(".pdf-page-wrap[data-page-number]")] : [];
  view.dataset.restoringScroll = "1";

  if (pending.mode === "anchor") {
    const targetWrap = wraps.find((wrap) => Number(wrap.dataset.pageNumber) === pending.targetPage);
    if (targetWrap) {
      const nextScrollTop = targetWrap.offsetTop + (Number(pending.offset) || 0);
      view.scrollTop = Math.max(0, Math.min(nextScrollTop, view.scrollHeight - view.clientHeight));
      pdfPendingScrollPosition.delete(side);
      window.requestAnimationFrame(() => {
        delete view.dataset.restoringScroll;
      });
      return;
    }
  }

  if (pending.mode === "exact") {
    view.scrollTop = Math.max(0, Math.min(Number(pending.scrollTop) || 0, view.scrollHeight - view.clientHeight));
    pdfPendingScrollPosition.delete(side);
    window.requestAnimationFrame(() => {
      delete view.dataset.restoringScroll;
    });
    return;
  }

  if (pending.mode === "boundary" && wraps.length > 1) {
    const targetWrap = wraps.find((wrap) => Number(wrap.dataset.pageNumber) === pending.targetPage);
    if (targetWrap) {
      const gap = wraps.length > 1
        ? Math.max(0, wraps[1].offsetTop - (wraps[0].offsetTop + wraps[0].offsetHeight))
        : 0;
      const boundaryTop = pending.direction === "forward"
        ? targetWrap.offsetTop - Math.round(gap / 2)
        : targetWrap.offsetTop + targetWrap.offsetHeight + Math.round(gap / 2);
      const nextScrollTop = boundaryTop - Math.round(view.clientHeight / 2);
      view.scrollTop = Math.max(0, Math.min(nextScrollTop, view.scrollHeight - view.clientHeight));
      pdfPendingScrollPosition.delete(side);
      window.requestAnimationFrame(() => {
        delete view.dataset.restoringScroll;
      });
      return;
    }
  }

  view.scrollTop = pending.mode === "bottom"
    ? Math.max(0, view.scrollHeight - view.clientHeight)
    : 0;
  pdfPendingScrollPosition.delete(side);
  window.requestAnimationFrame(() => {
    delete view.dataset.restoringScroll;
  });
}

async function renderSinglePdfPage(side, doc, pageNumber, pageWrap, hostWidth, sequence) {
  try {
    const page = await doc.getPage(pageNumber);
    if (sequence !== pdfRenderSequence) return;

    const baseViewport = page.getViewport({ scale: 1 });
    const containerWidth = Math.max(hostWidth - 8, 320);
    const fitScale = containerWidth / baseViewport.width;
    const scale = Math.min(3.6, Math.max(1.15, fitScale));
    const viewport = page.getViewport({ scale });
    let textContent = null;
    try {
      textContent = await page.getTextContent();
    } catch (error) {
      console.warn(`Text extraction failed for PDF page ${pageNumber}.`, error);
    }
    if (sequence !== pdfRenderSequence) return;
    const pixelRatio = Math.max(window.devicePixelRatio || 1, 1.5);

    pageWrap.innerHTML = "";

    const wrap = document.createElement("div");
    wrap.className = "pdf-canvas-wrap";
    wrap.style.width = `${viewport.width}px`;
    wrap.style.height = `${viewport.height}px`;

    const canvas = document.createElement("canvas");
    canvas.className = "pdf-page-canvas";
    canvas.width = Math.floor(viewport.width * pixelRatio);
    canvas.height = Math.floor(viewport.height * pixelRatio);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;
    wrap.appendChild(canvas);

    const textLayer = document.createElement("div");
    textLayer.className = "pdf-text-layer";
    wrap.appendChild(textLayer);

    pageWrap.appendChild(wrap);

    const canvasContext = canvas.getContext("2d");
    await page.render({
      canvasContext,
      viewport,
      transform: pixelRatio === 1 ? null : [pixelRatio, 0, 0, pixelRatio, 0, 0]
    }).promise;
    if (sequence !== pdfRenderSequence) return;

    if (looksLikeBlankPdfPage(canvas, textContent)) {
      pageWrap.innerHTML = `<div class="pdf-page-note">${escapeHtml(`${t("page")} ${pageNumber} is blank.`)}</div>`;
      return;
    }

    if (!textContent?.items?.length) return;

    const textStyles = textContent.styles || {};
    const targets = getHighlightTargets(side);
    const positionedItems = textContent.items.map((item) => {
      const style = textStyles[item.fontName] || {};
      const transform = state.pdfjsLib.Util.transform(viewport.transform, item.transform);
      const x = transform[4];
      const y = transform[5];
      const height = Math.max(Math.hypot(transform[2], transform[3]), 8);
      const width = Math.max(Math.abs(item.width) * viewport.scale, Math.abs(transform[0]), 2);
      const fontFamily = style.fontFamily || "sans-serif";
      const ascent = Number.isFinite(style.ascent)
        ? style.ascent
        : (Number.isFinite(style.descent) ? 1 + style.descent : 0.8);
      return {
        item,
        normalized: normalizePdfText(item.str, side),
        x,
        y,
        top: y - (height * ascent),
        height,
        width,
        scaleX: 1,
        fontFamily
      };
    });
    const highlightMap = getHighlightedItemIndexes(positionedItems, targets, side);

    positionedItems.forEach((entry, index) => {
      const { item, x, top, height, width, scaleX, fontFamily } = entry;
      let appliedScaleX = scaleX;

      const textEl = document.createElement("span");
      textEl.className = "pdf-text-item";
      textEl.textContent = item.str;
      textEl.style.left = `${x}px`;
      textEl.style.top = `${top}px`;
      textEl.style.width = `${width}px`;
      textEl.style.height = `${height}px`;
      textEl.style.fontSize = `${height}px`;
      textEl.style.fontFamily = fontFamily;
      textEl.style.transform = `scaleX(${scaleX})`;
      textLayer.appendChild(textEl);

      if (item.str?.trim()) {
        const range = document.createRange();
        range.selectNodeContents(textEl);
        const measuredWidth = range.getBoundingClientRect().width;
        range.detach?.();
        if (measuredWidth > 0) {
          appliedScaleX = width / measuredWidth;
          textEl.style.transform = `scaleX(${appliedScaleX})`;
        }
      }

      const highlightEntry = highlightMap.get(index);
      if (!highlightEntry) return;
      decorateTextItemHighlights(textEl, item.str || "", entry.normalized, side, highlightEntry.segments);
    });

  } catch (error) {
    console.error(`Failed to render PDF page ${pageNumber}.`, error);
    pageWrap.innerHTML = `<div class="pdf-page-note is-error">${escapeHtml(`${t("page")} ${pageNumber} could not be rendered.`)}</div>`;
  }
}

function looksLikeBlankPdfPage(canvas, textContent) {
  if (textContent?.items?.length) return false;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return false;

  const sampleWidth = Math.max(1, Math.min(48, canvas.width));
  const sampleHeight = Math.max(1, Math.min(48, canvas.height));
  const offsetX = Math.max(0, Math.floor((canvas.width - sampleWidth) / 2));
  const offsetY = Math.max(0, Math.floor((canvas.height - sampleHeight) / 2));
  const { data } = context.getImageData(offsetX, offsetY, sampleWidth, sampleHeight);

  let nonWhitePixels = 0;
  for (let index = 0; index < data.length; index += 4) {
    const red = data[index];
    const green = data[index + 1];
    const blue = data[index + 2];
    const alpha = data[index + 3];
    if (alpha > 8 && (red < 248 || green < 248 || blue < 248)) {
      nonWhitePixels += 1;
    }
  }

  return nonWhitePixels < Math.max(8, (sampleWidth * sampleHeight) * 0.003);
}

function bindPdfScrollers() {
  document.querySelectorAll(".pdf-view[data-side]").forEach((view) => {
    if (view.dataset.boundScroll === "1") return;
    view.dataset.boundScroll = "1";
    view.addEventListener("scroll", () => handlePdfScroll(view.dataset.side));
    view.addEventListener("wheel", (event) => handlePdfWheel(event, view.dataset.side), { passive: false });
  });
}

function handlePdfWheel(event, side) {
  const view = event.currentTarget;
  const maxPage = getPageInputMax(side);
  const pageKey = getPageKey(side);
  const isNearTop = view.scrollTop <= 4;
  const isNearBottom = view.scrollTop + view.clientHeight >= view.scrollHeight - 4;

  if (view.dataset.rendering === "1") {
    if ((event.deltaY < 0 && isNearTop) || (event.deltaY > 0 && isNearBottom)) {
      event.preventDefault();
    }
    return;
  }

  if (event.deltaY < 0 && isNearTop && state[pageKey] > 1) {
    event.preventDefault();
    setPdfPage(side, state[pageKey] - 1);
    return;
  }

  if (event.deltaY > 0 && isNearBottom && state[pageKey] < maxPage) {
    event.preventDefault();
    setPdfPage(side, state[pageKey] + 1);
  }
}

function handlePdfScroll(side) {
  const view = document.querySelector(`.pdf-view[data-side="${side}"]`);
  const host = document.querySelector(`.pdf-render-host[data-side="${side}"]`);
  if (!view || !host) return;
  if (view.dataset.restoringScroll === "1") return;
  const pageKey = getPageKey(side);

  const wraps = [...host.querySelectorAll(".pdf-page-wrap[data-page-number]")];
  if (wraps.length <= 1) return;

  const viewRect = view.getBoundingClientRect();
  const probeY = viewRect.top + Math.min(view.clientHeight * 0.35, 180);
  let bestPage = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  wraps.forEach((wrap) => {
    const rect = wrap.getBoundingClientRect();
    const distance = Math.abs(rect.top - probeY);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestPage = Number(wrap.dataset.pageNumber);
    }
  });

  if (!bestPage) return;
  const currentPage = state[pageKey];
  state[pageKey] = bestPage;

  const input = document.getElementById(side === "left" ? "leftPageInput" : "rightPageInput");
  if (input && input.value !== String(bestPage)) input.value = String(bestPage);
  if (currentPage !== bestPage) {
    state.statusDetail = "";
  }
}

function refreshPdfHighlights() {
  if (state.screen !== "main") return;
  if (!state.leftPdfDoc && !state.rightPdfDoc) return;
  renderPdfPreviews();
}

function getHighlightTargets(side) {
  const key = side === "left" ? "english" : "japanese";
  const targets = [];

  state.loadedCsvEntries.forEach((entry) => {
    const value = normalizePdfText(entry[key] || "", side);
    if (!value) return;
    targets.push({
      value,
      highlightClass: entry.english && entry.japanese ? "csv-hit" : "incomplete-hit",
      priority: entry.english && entry.japanese ? 3 : 2
    });
  });

  state.storedEntries.forEach((entry) => {
    const value = normalizePdfText(entry[key] || "", side);
    if (!value) return;
    targets.push({
      value,
      highlightClass: "browser-hit",
      priority: 1
    });
  });

  const merged = new Map();
  targets
    .sort((a, b) => (b.value.length - a.value.length) || (b.priority - a.priority))
    .forEach((target) => {
      const existing = merged.get(target.value);
      if (!existing || target.priority > existing.priority) {
        merged.set(target.value, target);
      }
    });

  return [...merged.values()].sort((a, b) => (b.value.length - a.value.length) || (b.priority - a.priority));
}

function normalizePdfText(value, side = "") {
  const normalized = String(value || "")
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .toLowerCase();

  return normalized;
}

function getHighlightedItemIndexes(items, targets, side = "") {
  const highlighted = new Map();
  if (!items.length || !targets.length) return highlighted;
  const indexedItems = items.map((item, index) => ({ ...item, index }));
  const lines = buildPdfLines(indexedItems);

  targets.forEach((target) => {
    if (!target?.value) return;
    const directMatches = getDirectItemMatches(indexedItems, target.value);
    const lineMatches = getLineMatchRanges(lines, target.value);
    applyHighlightMatches(highlighted, directMatches, target);
    applyHighlightMatches(highlighted, lineMatches, target);
  });

  return highlighted;
}

function getDirectItemMatches(items, target) {
  const matched = new Map();

  items.forEach((item) => {
    const text = String(item?.normalized || "");
    if (!text || !Number.isFinite(item?.index)) return;

    let matchStart = text.indexOf(target);
    while (matchStart >= 0) {
      const ranges = matched.get(item.index) || [];
      const matchEnd = matchStart + target.length;
      ranges.push({
        startOffset: matchStart,
        endOffset: matchEnd,
        startRatio: matchStart / text.length,
        endRatio: matchEnd / text.length,
        textLength: text.length
      });
      matched.set(item.index, ranges);
      matchStart = text.indexOf(target, matchStart + 1);
    }
  });

  matched.forEach((ranges, index) => {
    matched.set(index, mergeHighlightRanges(ranges));
  });

  return matched;
}


function applyHighlightMatches(highlighted, matches, target) {
  matches.forEach((ranges, index) => {
    const existing = highlighted.get(index) || { segments: [] };
    const nextSegments = ranges.map((range) => ({
      ...range,
      highlightClass: target.highlightClass,
      priority: target.priority,
      matchLength: target.value.length
    }));
    existing.segments.push(...nextSegments);
    existing.segments = resolveHighlightSegments(existing.segments);
    highlighted.set(index, existing);
  });
}

function mergeHighlightRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => getRangeStart(a) - getRangeStart(b));
  const merged = [];
  sorted.forEach((range) => {
    const last = merged[merged.length - 1];
    if (!last || getRangeStart(range) > getRangeEnd(last)) {
      merged.push({ ...range });
      return;
    }
    last.endOffset = Math.max(getRangeEnd(last), getRangeEnd(range));
    last.startOffset = Math.min(getRangeStart(last), getRangeStart(range));
    last.startRatio = getRangeStart(last) / Math.max(last.textLength || range.textLength || 1, 1);
    last.endRatio = getRangeEnd(last) / Math.max(last.textLength || range.textLength || 1, 1);
    last.textLength = Math.max(last.textLength || 0, range.textLength || 0);
  });
  return merged;
}

function resolveHighlightSegments(segments) {
  if (!segments.length) return [];

  const boundaries = [...new Set(segments.flatMap((segment) => [getRangeStart(segment), getRangeEnd(segment)]))]
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);

  const resolved = [];
  for (let index = 0; index < boundaries.length - 1; index += 1) {
    const startOffset = boundaries[index];
    const endOffset = boundaries[index + 1];
    if (endOffset <= startOffset) continue;

    const covering = segments.filter((segment) => (
      getRangeStart(segment) < endOffset && getRangeEnd(segment) > startOffset
    ));
    if (!covering.length) continue;

    const winner = [...covering].sort(compareHighlightSegments)[0];
    const last = resolved[resolved.length - 1];
    if (
      last &&
      last.endOffset === startOffset &&
      last.highlightClass === winner.highlightClass &&
      last.priority === winner.priority &&
      last.matchLength === winner.matchLength
    ) {
      last.endOffset = endOffset;
      last.endRatio = endOffset / Math.max(last.textLength || 1, 1);
      continue;
    }

    resolved.push({
      startOffset,
      endOffset,
      startRatio: startOffset / Math.max(winner.textLength || 1, 1),
      endRatio: endOffset / Math.max(winner.textLength || 1, 1),
      textLength: winner.textLength,
      highlightClass: winner.highlightClass,
      priority: winner.priority,
      matchLength: winner.matchLength
    });
  }

  return resolved;
}

function compareHighlightSegments(a, b) {
  return (
    (b.priority - a.priority) ||
    (b.matchLength - a.matchLength) ||
    (getRangeStart(a) - getRangeStart(b)) ||
    (getRangeEnd(b) - getRangeEnd(a))
  );
}

function buildPdfLines(items) {
  const lines = [];

  items.forEach((item, fallbackIndex) => {
    if (!item.normalized) return;
    const line = findOrCreatePdfLine(lines, item);
    line.items.push({ ...item, index: Number.isFinite(item.index) ? item.index : fallbackIndex });
  });

  return lines
    .sort((a, b) => a.top - b.top)
    .map((line) => ({
      items: [...line.items].sort(comparePdfItemsForReadingOrder)
    }));
}

function findOrCreatePdfLine(lines, item) {
  const tolerance = Math.max(Math.min(item.height * 0.35, 6), 2);
  const existing = lines
    .filter((line) => Math.abs(line.top - item.top) <= tolerance)
    .sort((a, b) => Math.abs(a.top - item.top) - Math.abs(b.top - item.top))[0];
  if (existing) {
    existing.top = (existing.top + item.top) / 2;
    return existing;
  }
  const line = { top: item.top, items: [] };
  lines.push(line);
  return line;
}

function comparePdfItemsForReadingOrder(a, b) {
  const sameRowTolerance = Math.max(Math.min(Math.min(a.height || 0, b.height || 0) * 0.2, 3), 1.5);
  if (Math.abs(a.top - b.top) > sameRowTolerance) {
    return a.top - b.top;
  }
  return a.x - b.x;
}

function comparePdfItemsForVerticalReadingOrder(a, b) {
  const sameColumnTolerance = Math.max(Math.min(Math.min(a.width || 0, b.width || 0) * 0.5, 10), 3);
  if (Math.abs(a.x - b.x) > sameColumnTolerance) {
    return b.x - a.x;
  }
  return a.top - b.top;
}

function comparePdfItemsForRightToLeftReadingOrder(a, b) {
  const sameRowTolerance = Math.max(Math.min(Math.min(a.height || 0, b.height || 0) * 0.2, 3), 1.5);
  if (Math.abs(a.top - b.top) > sameRowTolerance) {
    return a.top - b.top;
  }
  return b.x - a.x;
}

function getLineMatchRanges(lines, target) {
  const matched = new Map();

  lines.forEach((line, index) => {
    applyLineTextMatches(matched, buildLineParts(line.items), target);

    const nextLine = lines[index + 1];
    if (!nextLine) return;
    applyLineTextMatches(matched, [
      ...buildLineParts(line.items, 0),
      ...buildLineParts(nextLine.items, getLineTextLength(line.items))
    ], target);
  });

  matched.forEach((ranges, index) => {
    matched.set(index, mergeHighlightRanges(ranges));
  });
  return matched;
}

function buildLineParts(items, offset = 0) {
  const parts = [];
  let cursor = offset;
  items.forEach((item) => {
    const text = item.normalized || "";
    if (!text) return;
    const start = cursor;
    cursor += text.length;
    parts.push({ index: item.index, text, start, end: cursor });
  });
  return parts;
}

function getLineTextLength(items) {
  return items.reduce((total, item) => total + (item.normalized || "").length, 0);
}

function applyLineTextMatches(matched, parts, target) {
  const lineText = parts.map((part) => part.text).join("");
  if (!lineText) return;

  let matchStart = lineText.indexOf(target);
  while (matchStart >= 0) {
    const matchEnd = matchStart + target.length;
    parts.forEach((part) => {
      const overlapStart = Math.max(matchStart, part.start);
      const overlapEnd = Math.min(matchEnd, part.end);
      if (overlapStart >= overlapEnd) return;
      const ranges = matched.get(part.index) || [];
      const startOffset = overlapStart - part.start;
      const endOffset = overlapEnd - part.start;
      ranges.push({
        startOffset,
        endOffset,
        startRatio: startOffset / part.text.length,
        endRatio: endOffset / part.text.length,
        textLength: part.text.length
      });
      matched.set(part.index, ranges);
    });
    matchStart = lineText.indexOf(target, matchStart + 1);
  }
}

function getRangeStart(range) {
  if (Number.isFinite(range?.startOffset)) return range.startOffset;
  return range?.startRatio ?? 0;
}

function getRangeEnd(range) {
  if (Number.isFinite(range?.endOffset)) return range.endOffset;
  return range?.endRatio ?? 0;
}

function mapNormalizedOffsetsToSourceText(sourceText, normalizedText, side, startIndex, endIndex) {
  const boundaryMap = [0];
  let sourceOffset = 0;
  let normalizedOffset = 0;

  for (const char of sourceText) {
    sourceOffset += char.length;
    const normalizedChar = normalizePdfText(char, side);
    normalizedOffset += normalizedChar.length;
    while (boundaryMap.length <= normalizedOffset) {
      boundaryMap.push(sourceOffset);
    }
  }

  while (boundaryMap.length <= normalizedText.length) {
    boundaryMap.push(sourceText.length);
  }

  if (boundaryMap.length !== normalizedText.length + 1) {
    return null;
  }

  return {
    start: boundaryMap[startIndex] ?? 0,
    end: boundaryMap[endIndex] ?? sourceText.length
  };
}


function decorateTextItemHighlights(textEl, sourceText, normalizedText, side, segments) {
  if (!segments?.length || !sourceText || !normalizedText) {
    textEl.textContent = sourceText;
    return;
  }

  const sourceSegments = segments
    .map((segment) => {
      const startIndex = clamp(
        Number.isFinite(segment.startOffset) ? segment.startOffset : Math.floor((segment.startRatio ?? 0) * normalizedText.length),
        0,
        normalizedText.length
      );
      const endIndex = clamp(
        Number.isFinite(segment.endOffset) ? segment.endOffset : Math.ceil((segment.endRatio ?? 0) * normalizedText.length),
        startIndex,
        normalizedText.length
      );
      const offsets = mapNormalizedOffsetsToSourceText(sourceText, normalizedText, side, startIndex, endIndex);
      if (!offsets || offsets.end <= offsets.start) return null;
      return {
        start: offsets.start,
        end: offsets.end,
        highlightClass: segment.highlightClass
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);

  if (!sourceSegments.length) {
    textEl.textContent = sourceText;
    return;
  }

  textEl.replaceChildren();
  let cursor = 0;
  sourceSegments.forEach((segment) => {
    if (segment.start > cursor) {
      textEl.append(document.createTextNode(sourceText.slice(cursor, segment.start)));
    }
    const highlightSpan = document.createElement("span");
    highlightSpan.className = `pdf-inline-highlight ${segment.highlightClass}`;
    highlightSpan.textContent = sourceText.slice(segment.start, segment.end);
    textEl.append(highlightSpan);
    cursor = segment.end;
  });
  if (cursor < sourceText.length) {
    textEl.append(document.createTextNode(sourceText.slice(cursor)));
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

async function importDictionaryCsv(file) {
  state.csvFileName = file.name || "";
  rerender();

  const text = await file.text();
  const rows = parseCsv(text);
  const entries = mapDictionaryEntriesFromRows(rows);
  if (!entries) {
    setStatus("error_csv_header", file.name || "");
    return;
  }

  state.loadedCsvEntries = entries;
  state.activeEntryIndex = -1;
  setStatus("status_csv_loaded", `${file.name || ""} (${entries.length})`);
}

function mapDictionaryEntriesFromRows(rows) {
  if (!rows.length) return [];

  const header = (rows[0] || []).map(normalizeHeaderCell);
  let englishIndex = header.findIndex((value) => isEnglishHeader(value));
  let japaneseIndex = header.findIndex((value) => isJapaneseHeader(value));
  let bodyRows = rows.slice(1);

  if (englishIndex < 0 || japaneseIndex < 0) {
    const hasTwoColumns = rows.some((cols) => cols.length >= 2);
    if (!hasTwoColumns) return null;
    englishIndex = 0;
    japaneseIndex = 1;
    bodyRows = rows;
  }

  return bodyRows
    .map((cols) => ({
      english: String(cols[englishIndex] || "").trim(),
      japanese: String(cols[japaneseIndex] || "").trim()
    }))
    .filter((entry) => entry.english || entry.japanese);
}

function downloadTemplate() {
  const csv = stringifyCsv([DEFAULT_TEMPLATE_HEADER]);
  downloadBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), t("template_file_name"));
}

function saveDictionaryCsv() {
  const rows = [DEFAULT_TEMPLATE_HEADER];
  getAllDictionaryEntries().forEach((entry) => {
    rows.push([entry.english, entry.japanese]);
  });

  const stamp = formatDateStamp(new Date());
  const fileName = `${stamp}${t("save_file_suffix")}`;
  state.csvFileName = fileName;
  downloadBlob(new Blob([stringifyCsv(rows)], { type: "text/csv;charset=utf-8" }), fileName);
  setStatus("status_csv_saved");
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}

function formatDateStamp(date) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yyyy}${mm}${dd}`;
}

function getAllDictionaryEntries() {
  const merged = new Map();
  [...state.loadedCsvEntries, ...state.storedEntries].forEach((entry) => {
    const key = `${entry.english}\u0000${entry.japanese}`;
    if (!merged.has(key)) merged.set(key, entry);
  });
  return [...merged.values()];
}

function getDictionaryEntryKey(entry) {
  return `${String(entry?.english || "")}\u0000${String(entry?.japanese || "")}`;
}

function getEntryByKey(key) {
  return getAllDictionaryEntries().find((entry) => getDictionaryEntryKey(entry) === key) || null;
}

function isStoredDictionaryEntry(entry) {
  return state.storedEntries.some((row) => row.english === entry.english && row.japanese === entry.japanese);
}

function getFilteredDictionaryEntries() {
  const query = normalizeDictionarySearch(state.dictionarySearchQuery);
  const entries = getAllDictionaryEntries();
  if (!query) return entries;

  return entries.filter((entry) => {
    const english = normalizeDictionarySearch(entry.english);
    const japanese = normalizeDictionarySearch(entry.japanese);
    return english.includes(query) || japanese.includes(query);
  });
}

function normalizeDictionarySearch(value) {
  return String(value || "").normalize("NFKC").trim().toLowerCase();
}

function isDictionaryEntrySelected(entry) {
  return getDictionaryEntryKey(entry) === state.dictionarySelectedKey;
}

function syncDictionarySelectionFromForm() {
  const formKey = getDictionaryEntryKey(state.form);
  const matched = getEntryByKey(formKey);
  state.dictionarySelectedKey = matched ? formKey : "";
}

function ensureDictionarySelection() {
  const filteredEntries = getFilteredDictionaryEntries();
  if (!filteredEntries.length) {
    state.dictionarySelectedKey = "";
    return;
  }

  const stillVisible = filteredEntries.some((entry) => getDictionaryEntryKey(entry) === state.dictionarySelectedKey);
  if (!stillVisible) {
    state.dictionarySelectedKey = getDictionaryEntryKey(filteredEntries[0]);
  }
}

function findPartialEntryMatchIndex(english, japanese) {
  if (!english || !japanese) return -1;

  return state.storedEntries.findIndex((entry, index) => {
    if (index === state.activeEntryIndex) return false;

    const entryEnglish = String(entry?.english || "").trim();
    const entryJapanese = String(entry?.japanese || "").trim();
    const englishMatches = !!entryEnglish && entryEnglish.toLowerCase() === english.toLowerCase();
    const japaneseMatches = !!entryJapanese && entryJapanese === japanese;

    if (!entryEnglish && japaneseMatches) return true;
    if (!entryJapanese && englishMatches) return true;
    return false;
  });
}

function findDictionaryTranslation(text, sourceLanguage, targetLanguage) {
  const source = String(text || "").trim();
  if (!source) return "";

  const entries = [...state.storedEntries].reverse().concat(state.loadedCsvEntries);
  const normalizedSource = normalizeDictionarySearch(source);

  for (const entry of entries) {
    const english = String(entry?.english || "").trim();
    const japanese = String(entry?.japanese || "").trim();

    if (sourceLanguage === "en" && targetLanguage === "ja") {
      if (english && normalizeDictionarySearch(english) === normalizedSource && japanese) {
        return japanese;
      }
      continue;
    }

    if (sourceLanguage === "ja" && targetLanguage === "en") {
      if (japanese && normalizeDictionarySearch(japanese) === normalizedSource && english) {
        return english;
      }
    }
  }

  return "";
}

function registerCurrentEntry() {
  const english = state.form.english.trim();
  const japanese = state.form.japanese.trim();

  if (!english && !japanese) {
    setStatus("error_register_empty");
    return;
  }

  const partialMatchIndex = findPartialEntryMatchIndex(english, japanese);
  const duplicateIndex = partialMatchIndex >= 0
    ? -1
    : state.storedEntries.findIndex((entry, index) => (
    index !== state.activeEntryIndex &&
    english &&
    entry.english.toLowerCase() === english.toLowerCase()
  ));

  if (duplicateIndex >= 0 && !window.confirm(t("duplicate_l1_confirm"))) {
    return;
  }

  const entry = { english, japanese };
  if (state.activeEntryIndex >= 0) {
    state.storedEntries[state.activeEntryIndex] = entry;
  } else if (partialMatchIndex >= 0) {
    state.storedEntries[partialMatchIndex] = {
      english: english || state.storedEntries[partialMatchIndex].english,
      japanese: japanese || state.storedEntries[partialMatchIndex].japanese
    };
    state.activeEntryIndex = partialMatchIndex;
  } else if (duplicateIndex >= 0) {
    state.storedEntries[duplicateIndex] = entry;
    state.activeEntryIndex = duplicateIndex;
  } else {
    state.storedEntries.push(entry);
    state.activeEntryIndex = state.storedEntries.length - 1;
  }

  persistDictionaryEntries();
  state.activeEntryIndex = -1;
  state.form = { english: "", japanese: "" };
  setStatus("status_entry_added");
}

function deleteCurrentEntry() {
  if (state.activeEntryIndex < 0) {
    state.form = { english: "", japanese: "" };
    rerender();
    return;
  }

  state.storedEntries.splice(state.activeEntryIndex, 1);
  state.activeEntryIndex = -1;
  state.form = { english: "", japanese: "" };
  persistDictionaryEntries();
  setStatus("status_entry_deleted");
}

function deleteEntryByKey(entryKey) {
  const entry = getEntryByKey(entryKey);
  if (!entry) return;

  const storedIndex = state.storedEntries.findIndex((row) => row.english === entry.english && row.japanese === entry.japanese);
  if (storedIndex >= 0) {
    state.storedEntries.splice(storedIndex, 1);
    if (state.activeEntryIndex === storedIndex) {
      state.activeEntryIndex = -1;
      state.form = { english: "", japanese: "" };
    }
    persistDictionaryEntries();
    if (state.dictionarySelectedKey === entryKey) {
      state.dictionarySelectedKey = "";
    }
    setStatus("status_entry_deleted");
    return;
  }

  state.form = { english: entry.english, japanese: entry.japanese };
  state.activeEntryIndex = -1;
  state.dictionaryModalOpen = false;
  rerender();
}

function confirmSelectedDictionaryEntry() {
  const entry = getEntryByKey(state.dictionarySelectedKey);
  if (!entry) return;

  state.form = { english: entry.english, japanese: entry.japanese };
  state.activeEntryIndex = state.storedEntries.findIndex((row) => row.english === entry.english && row.japanese === entry.japanese);
  state.dictionaryModalOpen = false;
  rerender();
}

async function translateCurrentForm() {
  const english = state.form.english.trim();
  const japanese = state.form.japanese.trim();

  if (!english && !japanese) {
    setStatus("error_register_empty");
    return;
  }

  const translateFromEnglish = (!!english && (!japanese || state.lastFocusedField === "english"));
  const sourceText = translateFromEnglish ? english : japanese;
  const sourceLanguage = translateFromEnglish ? "en" : "ja";
  const targetLanguage = translateFromEnglish ? "ja" : "en";
  const dictionaryTranslated = findDictionaryTranslation(sourceText, sourceLanguage, targetLanguage);

  if (dictionaryTranslated) {
    if (translateFromEnglish) {
      state.form.japanese = dictionaryTranslated;
    } else {
      state.form.english = dictionaryTranslated;
    }
    setStatus("translation_done");
    rerender();
    return;
  }

  setStatus("translation_loading");
  const translated = await translateWithTransporter(sourceText, sourceLanguage, targetLanguage);

  if (!translated) {
    setStatus("translation_empty");
    return;
  }

  if (translateFromEnglish) {
    state.form.japanese = translated;
  } else {
    state.form.english = translated;
  }

  setStatus("translation_done");
}

async function translateWithTransporter(text, sourceLanguage, targetLanguage, options = {}) {
  const silent = Boolean(options?.silent);
  if (!TRANSPORTER_ENABLED) {
    updateTransporterMode("disabled", { silent });
    throw new Error("Transporter is disabled in this build.");
  }

  const directResult = await tryDirectTransporterApi(text, sourceLanguage, targetLanguage);
  if (directResult) {
    updateTransporterMode("direct", { silent });
    return directResult;
  }

  const bridgedResult = await tryBridgeTransporterApi(text, sourceLanguage, targetLanguage);
  if (bridgedResult) {
    updateTransporterMode("bridge", { silent });
    return bridgedResult;
  }

  updateTransporterMode("missing", { silent });
  throw new Error(`Transporter not connected: ${describeTransporterAvailability()}`);
}

function updateTransporterMode(mode, options = {}) {
  const silent = Boolean(options?.silent);
  if (state.transporterMode === mode) return;
  state.transporterMode = mode;
  if (!silent) {
    rerender();
  }
}

async function tryDirectTransporterApi(text, sourceLanguage, targetLanguage) {
  const candidates = [
    window.Transporter,
    window.transporter,
    window.__TRANSPORTER__,
    window.RQTransporter
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (typeof candidate.translate === "function") {
        const result = await candidate.translate(text, { sourceLanguage, targetLanguage });
        const normalized = normalizeTransporterResult(result);
        if (normalized) return normalized;
      }

      if (typeof candidate.requestTranslation === "function") {
        const result = await candidate.requestTranslation({ text, sourceLanguage, targetLanguage });
        const normalized = normalizeTransporterResult(result);
        if (normalized) return normalized;
      }
    } catch (error) {
      console.warn("Direct transporter candidate failed:", error);
    }
  }

  return "";
}

function describeTransporterAvailability() {
  const directFlags = [
    ["window.Transporter", typeof window.Transporter],
    ["window.transporter", typeof window.transporter],
    ["window.__TRANSPORTER__", typeof window.__TRANSPORTER__],
    ["window.RQTransporter", typeof window.RQTransporter]
  ];
  const bridgeFlags = [
    ["webkit.transporter", typeof window.webkit?.messageHandlers?.transporter?.postMessage],
    ["webkit.Transporter", typeof window.webkit?.messageHandlers?.Transporter?.postMessage],
    ["window.parent", window.parent && window.parent !== window ? "available" : "same-window"]
  ];
  return [...directFlags, ...bridgeFlags]
    .map(([label, value]) => `${label}=${value}`)
    .join(", ");
}

async function tryBridgeTransporterApi(text, sourceLanguage, targetLanguage) {
  const payload = {
    type: "dictionary-maker:translate",
    text,
    sourceLanguage,
    targetLanguage
  };

  if (window.webkit?.messageHandlers?.transporter?.postMessage) {
    return waitTransporterResponse(payload, (request) => {
      window.webkit.messageHandlers.transporter.postMessage(request);
    });
  }

  if (window.webkit?.messageHandlers?.Transporter?.postMessage) {
    return waitTransporterResponse(payload, (request) => {
      window.webkit.messageHandlers.Transporter.postMessage(request);
    });
  }

  if (window.parent && window.parent !== window) {
    return waitTransporterResponse(payload, (request) => {
      window.parent.postMessage(request, "*");
    });
  }

  return waitTransporterResponse(payload, (request) => {
    document.dispatchEvent(new CustomEvent("dictionary-maker:translate", {
      detail: {
        ...request,
        reply: (value) => {
          if (typeof value === "string") {
            window.__dictionaryMakerReceiveTransporterResponse(request.requestId, { translatedText: value });
            return;
          }
          window.__dictionaryMakerReceiveTransporterResponse(request.requestId, value);
        }
      }
    }));
  });
}

function waitTransporterResponse(payload, send) {
  const requestId = `transport-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const request = { ...payload, requestId };

  return new Promise((resolve) => {
    const timeoutId = window.setTimeout(() => {
      state.pendingTransportRequests.delete(requestId);
      resolve("");
    }, TRANSPORTER_RESPONSE_TIMEOUT);

    state.pendingTransportRequests.set(requestId, {
      resolve: (value) => {
        clearTimeout(timeoutId);
        resolve(normalizeTransporterResult(value));
      }
    });

    try {
      send(request);
    } catch (error) {
      clearTimeout(timeoutId);
      state.pendingTransportRequests.delete(requestId);
      console.warn("Transporter bridge send failed:", error);
      resolve("");
    }
  });
}

function bindTransporterResponseBridge() {
  window.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || data.type !== "dictionary-maker:translate-result" || !data.requestId) return;
    resolveTransportRequest(data.requestId, data);
  });

  window.__dictionaryMakerReceiveTransporterResponse = (requestId, payload) => {
    resolveTransportRequest(requestId, payload);
  };
}

function resolveTransportRequest(requestId, payload) {
  const pending = state.pendingTransportRequests.get(requestId);
  if (!pending) return;
  state.pendingTransportRequests.delete(requestId);
  pending.resolve(payload);
}

function normalizeTransporterResult(result) {
  if (!result) return "";
  if (typeof result === "string") return result.trim();
  if (typeof result.translatedText === "string") return result.translatedText.trim();
  if (typeof result.text === "string") return result.text.trim();
  if (typeof result.translation === "string") return result.translation.trim();
  if (result.data) return normalizeTransporterResult(result.data);
  return "";
}
