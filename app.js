"use strict";

const DAYS_SHORT = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const DAYS_FULL = ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"];
const MONTHS_GEN = ["января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря"];
let SCREENS = ["today", "week", "calls", "more"];
const THEMES = ["paper", "violet", "night", "sunset", "polar"];
const THEME_LABEL = {
  paper: "Бумага",
  violet: "Фиолет",
  night: "Ночь",
  sunset: "Закат",
  polar: "Полярное",
};
const THEME_BG = {
  paper: "#f6f2e9",
  violet: "#12051f",
  night: "#0b1018",
  sunset: "#fdf0e8",
  polar: "#06161a",
};
const SETTINGS_KEY = "chkt.settings.v1";
const CACHE_KEY = "chkt.cache.v1";

const state = {
  data: null,
  group: null,
  chosenGroup: null,
  screen: "today",
  weekDate: null,
  offline: false,
};

const defaults = {
  theme: "auto",
  glass: "matte",
  motion: "full",
  haptics: true,
  size: "normal",
  compact: false,
  teacher: true,
  snow: "auto",
  bg: {
    mode: "theme",
    c1: "#7c3aed",
    c2: "#4f46e5",
    dim: 42,
    blur: true,
    image: "",
  },
  firstRun: true,
};

let settings = loadSettings();

const $ = (id) => document.getElementById(id);

/* ---------- телеграм ---------- */

function getTg() {
  return window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
}

const VISIT_URL = "https://chkt-bot.clownhaise.workers.dev/visit";
const FEEDBACK_URL = "https://chkt-bot.clownhaise.workers.dev/feedback";
const SUPPORT_URL = "https://t.tb.ru/pm_short/88vom2l1UZH";
const DEVICE_KEY = "chkt.uid.v1";

/* Ссылка на поддержку: внутри мини-аппа открываем внешним браузером,
   банк не грузится во встроенном окне Телеграма. */
function openSupport() {
  const tg = getTg();
  if (tg && typeof tg.openLink === "function") {
    tg.openLink(SUPPORT_URL);
    return;
  }
  window.open(SUPPORT_URL, "_blank", "noopener");
}

function deviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = window.crypto && crypto.randomUUID
        ? crypto.randomUUID()
        : String(Date.now()) + Math.random().toString(16).slice(2);
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch (e) {
    return "";
  }
}

function sendVisit() {
  const t = getTg();
  const body = new URLSearchParams();
  if (t && t.initData) body.set("initData", t.initData);
  else {
    const id = deviceId();
    if (!id) return;
    body.set("device", id);
  }
  if (state.chosenGroup) {
    body.set("group", state.chosenGroup);
    body.set("chosen", "1");
  }
  fetch(VISIT_URL, { method: "POST", body, keepalive: true }).catch(() => {});
}

function sendFeedback() {
  const box = $("fbText");
  const stateEl = $("fbState");
  const btn = $("fbSend");
  const text = (box.value || "").trim();
  if (text.length < 3) {
    stateEl.textContent = "Напиши хотя бы пару слов.";
    box.focus();
    return;
  }

  const t = getTg();
  const body = new URLSearchParams();
  if (t && t.initData) body.set("initData", t.initData);
  else {
    const id = deviceId();
    if (!id) {
      stateEl.textContent = "Браузер не дал сохранить id. Открой через Телеграм.";
      return;
    }
    body.set("device", id);
  }
  if (state.chosenGroup) {
    body.set("group", state.chosenGroup);
    body.set("chosen", "1");
  }
  body.set("text", text);

  btn.disabled = true;
  stateEl.textContent = "Отправляю…";
  fetch(FEEDBACK_URL, { method: "POST", body })
    .then((r) => r.text())
    .then((code) => {
      if (code === "ok") {
        box.value = "";
        stateEl.textContent = "Спасибо, дошло. Читаю сам.";
        haptic("success");
      } else if (code === "limit") {
        stateEl.textContent = "Ты уже писал сегодня несколько раз. Попробуй завтра.";
        haptic("error");
      } else if (code === "short") {
        stateEl.textContent = "Слишком коротко, напиши чуть подробнее.";
        haptic("error");
      } else {
        stateEl.textContent = "Не получилось отправить. Попробуй ещё раз.";
        haptic("error");
      }
    })
    .catch(() => {
      stateEl.textContent = "Сеть подвела. Попробуй ещё раз.";
      haptic("error");
    })
    .finally(() => {
      btn.disabled = false;
    });
}

function haptic(kind) {
  if (settings.haptics === false) return;
  const t = getTg();
  try {
    if (t && t.HapticFeedback) {
      if (kind === "select") t.HapticFeedback.selectionChanged();
      else if (kind === "soft") t.HapticFeedback.impactOccurred("light");
      else if (kind === "success" || kind === "warning" || kind === "error") {
        t.HapticFeedback.notificationOccurred(kind);
      } else t.HapticFeedback.impactOccurred("medium");
      return;
    }
    // Вне Телеграма остаётся системная вибрация. iOS её не умеет, там тихо.
    if (navigator.vibrate) {
      const pattern = kind === "success" ? [10, 40, 10]
        : kind === "error" ? [24, 50, 24]
          : kind === "medium" ? 14
            : kind === "select" ? 6 : 10;
      navigator.vibrate(pattern);
    }
  } catch (e) {}
}

window.__onTgScript = function () {
  const t = getTg();
  if (!t) return;
  try {
    t.ready();
    t.expand();
    t.onEvent("themeChanged", applyTheme);
    if (t.setHeaderColor) t.setHeaderColor(THEME_BG[resolvedTheme()] || "#f7f6f3");
    if (t.setBackgroundColor) t.setBackgroundColor(THEME_BG[resolvedTheme()] || "#f7f6f3");
  } catch (e) {}
  bindHome();
  applyTheme();
};

/* ---------- иконка на рабочем столе ---------- */

const home = { status: null, checked: false, help: false, attempted: false, events: false };

function isStandalone() {
  return (window.matchMedia && matchMedia("(display-mode: standalone)").matches) ||
    window.navigator.standalone === true;
}

// Ссылка без ?t= и ?g=, чтобы иконка открывала чистый адрес.
function appLink() {
  const u = new URL(location.href);
  u.search = "";
  u.hash = "";
  return u.origin + u.pathname;
}

// tg — метод есть, browser — обычный браузер, old — старый клиент Телеграма.
function homeSupport() {
  const t = getTg();
  // библиотека Телеграма грузится и в браузере, поэтому смотрим на платформу
  if (!t || !t.platform || t.platform === "unknown") return "browser";
  if (typeof t.addToHomeScreen !== "function") return "old";
  if (typeof t.isVersionAtLeast === "function" && !t.isVersionAtLeast("8.0")) return "old";
  return "tg";
}

function isIos() {
  const t = getTg();
  return /iphone|ipad|ipod/i.test(navigator.userAgent) || (!!t && t.platform === "ios");
}

function bindHome() {
  const t = getTg();
  if (t && !home.events) {
    home.events = true;
    try {
      t.onEvent("homeScreenAdded", () => {
        home.status = "added";
        haptic("success");
        paintHome();
      });
      t.onEvent("homeScreenChecked", (e) => {
        if (e && e.status) home.status = e.status;
        paintHome();
      });
    } catch (e) {}
  }
  checkHome();
}

function checkHome(force) {
  if (home.checked && !force) return;
  const t = getTg();
  if (!t || typeof t.checkHomeScreenStatus !== "function" || homeSupport() !== "tg") {
    home.checked = true;
    paintHome();
    return;
  }
  let done = false;
  const got = (s) => {
    if (done) return;
    done = true;
    home.checked = true;
    home.status = s || "unknown";
    paintHome();
  };
  try {
    t.checkHomeScreenStatus(got);
  } catch (e) {
    got("unsupported");
  }
  // клиент может промолчать: через полторы секунды считаем, что не знаем
  setTimeout(() => got("unknown"), 1500);
}

function paintHome() {
  const card = $("homeCard");
  if (!card) return;
  if (isStandalone()) {
    card.hidden = true;
    return;
  }
  card.hidden = false;

  const support = homeSupport();
  const added = home.status === "added";
  const btn = $("addHome");
  const act = $("addHomeAct");
  const copy = $("copyLink");

  btn.disabled = added;
  act.textContent = added ? "готово" : support === "tg" ? "добавить" : "как";

  // метод есть, но диалог не появился: показываем ручной путь и ссылку
  const tgBroken = support === "tg" && home.attempted && !added;
  copy.hidden = added || (support === "tg" && !tgBroken);

  let text;
  if (added) {
    text = "Иконка уже на рабочем столе. Открывается сразу с расписанием, без чатов.";
  } else if (tgBroken) {
    text = "Диалог не появился. Открой " + appLink() + " в браузере и добавь иконку оттуда.";
  } else if (support === "tg") {
    text = "Откроется диалог Телеграма. Иконка будет открывать расписание как приложение.";
  } else if (isIos()) {
    text = "На iPhone: открой " + appLink() + " в Safari, нажми «Поделиться» и выбери «На экран Домой».";
  } else if (support === "old") {
    text = home.help
      ? "Обнови Телеграм до свежей версии. Если не выходит, открой " + appLink() + " в браузере и добавь оттуда."
      : "Телеграм на этом телефоне иконки не добавляет. Покажу, как добавить вручную.";
  } else if (home.help) {
    text = "В меню браузера выбери «Установить приложение» или «Добавить на главный экран».";
  } else {
    text = "Добавь иконку на рабочий стол, чтобы открывать расписание в один тап.";
  }
  $("homeHint").textContent = text;
}

function addHomeClick() {
  if (home.status === "added") return;
  haptic("soft");
  if (homeSupport() === "tg") {
    const t = getTg();
    try {
      t.addToHomeScreen();
    } catch (e) {
      home.help = true;
      paintHome();
      return;
    }
    // событие приходит не везде, поэтому перепроверяем статус сами
    setTimeout(() => {
      home.attempted = true;
      checkHome(true);
    }, 2500);
    return;
  }
  home.help = true;
  paintHome();
}

function legacyCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-1000px";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch (e) {
    return false;
  }
}

function copyAppLink() {
  const link = appLink();
  const act = $("copyLinkAct");
  let settled = false;
  const done = () => {
    if (settled) return;
    settled = true;
    haptic("success");
    act.textContent = "скопировано";
    setTimeout(() => { act.textContent = "копировать"; }, 2000);
  };
  const fail = () => {
    if (settled) return;
    settled = true;
    haptic("warning");
    $("homeHint").textContent = link;
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(link).then(done, () => (legacyCopy(link) ? done() : fail()));
    // в вебвью буфер иногда молчит: не ждём вечно
    setTimeout(() => {
      if (!settled) (legacyCopy(link) ? done() : fail());
    }, 1200);
    return;
  }
  legacyCopy(link) ? done() : fail();
}

/* ---------- настройки ---------- */

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const s = Object.assign({}, defaults, JSON.parse(raw), { firstRun: false });
      s.bg = Object.assign({}, defaults.bg, s.bg || {});
      return s;
    }
  } catch (e) {}
  const s = Object.assign({}, defaults);
  s.bg = Object.assign({}, defaults.bg);
  if (lowEnd()) s.glass = "off";
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) s.motion = "reduced";
  return s;
}

function saveSettings() {
  const { firstRun, ...rest } = settings;
  rest.bg = rest.bg || {};
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(rest));
  } catch (e) {
    if (rest.bg && rest.bg.image) {
      rest.bg = Object.assign({}, rest.bg, { image: "" });
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(rest)); } catch (e2) {}
      const hint = $("bgHint");
      if (hint) hint.textContent = "Фото не влезло в память телефона. Попробуй картинку поменьше.";
    }
  }
}

function lowEnd() {
  const cores = navigator.hardwareConcurrency || 8;
  const mem = navigator.deviceMemory || 8;
  return cores <= 4 || mem <= 2;
}

function isDarkSystem() {
  const t = getTg();
  if (t && t.colorScheme) return t.colorScheme === "dark";
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function isWeakDevice() {
  if (settings.motion === "reduced") return true;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return true;
  if (navigator.connection && navigator.connection.saveData) return true;
  const cores = navigator.hardwareConcurrency || 8;
  const mem = navigator.deviceMemory || 8;
  return cores <= 4 || mem <= 3;
}

function resolvedTheme() {
  if (settings.theme !== "auto") return settings.theme;
  return isDarkSystem() ? "violet" : "paper";
}

function applyTheme() {
  const root = document.documentElement;
  const th = resolvedTheme();
  root.dataset.theme = th;
  root.dataset.glass = settings.glass;
  root.dataset.motion = settings.motion;
  root.dataset.size = settings.size;
  root.dataset.perf = isWeakDevice() ? "low" : "high";
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", THEME_BG[th] || "#f6f3ee");
  const t = getTg();
  if (t && t.setHeaderColor) {
    try { t.setHeaderColor(THEME_BG[th]); } catch (e) {}
  }
  applyBg();
}

function applyBg() {
  const root = document.documentElement;
  const bg = settings.bg || {};
  const mode = bg.mode || "theme";
  root.dataset.bg = mode;

  if (mode === "custom") {
    root.style.setProperty("--glow-a", bg.c1 || "#7c3aed");
    root.style.setProperty("--glow-b", bg.c2 || "#4f46e5");
    root.style.setProperty("--glow-c", bg.c1 || "#7c3aed");
  } else {
    root.style.removeProperty("--glow-a");
    root.style.removeProperty("--glow-b");
    root.style.removeProperty("--glow-c");
  }

  if (mode === "image" && bg.image) {
    root.style.setProperty("--photo", 'url("' + bg.image + '")');
  } else {
    root.style.removeProperty("--photo");
  }

  root.style.setProperty("--photo-dim", String((Number(bg.dim) || 0) / 100));
  root.style.setProperty("--photo-blur", (bg.blur ? 10 : 0) + "px");
}

function setBg(patch) {
  if (patch.mode && patch.mode !== "theme" &&
    (settings.theme === "paper" || settings.theme === "sunset" ||
      (settings.theme === "auto" && !isDarkSystem()))) {
    settings.theme = "violet";
  }
  settings.bg = Object.assign({}, settings.bg, patch);
  settings.firstRun = false;
  saveSettings();
  applyBg();
}

function compressImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const max = 1400;
      const scale = Math.min(1, max / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      try {
        resolve(c.toDataURL("image/jpeg", 0.82));
      } catch (e) {
        reject(e);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("bad image"));
    };
    img.src = url;
  });
}

function brightnessOf(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = 24;
      c.height = 24;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, 24, 24);
      let sum = 0;
      try {
        const px = ctx.getImageData(0, 0, 24, 24).data;
        for (let i = 0; i < px.length; i += 4) {
          sum += 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        }
        resolve(sum / (px.length / 4));
      } catch (e) {
        resolve(120);
      }
    };
    img.onerror = () => resolve(120);
    img.src = dataUrl;
  });
}

function setSetting(key, value) {
  settings[key] = value;
  settings.firstRun = false;
  saveSettings();
  applyTheme();
  renderSnow();
  haptic("soft");
  renderToday(false);
  renderWeek(false);
  renderMore();
}

/* ---------- данные ---------- */

async function load() {
  try {
    const r = await fetch("schedule.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) throw new Error("schedule.json: " + r.status);
    const text = await r.text();
    try { localStorage.setItem(CACHE_KEY, text); } catch (e) {}
    state.offline = false;
    return JSON.parse(text);
  } catch (e) {
    const cached = localStorage.getItem(CACHE_KEY);
    if (cached) {
      state.offline = true;
      return JSON.parse(cached);
    }
    throw e;
  }
}

function isoToday() {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" +
    String(d.getDate()).padStart(2, "0");
}

function isoOf(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" +
    String(d.getDate()).padStart(2, "0");
}

function dayByDate(date) {
  if (!state.data) return null;
  return state.data.days.find((d) => d.date === date) || null;
}

function allGroups() {
  if (!state.data) return [];
  const set = new Set();
  for (const d of state.data.days) for (const g of Object.keys(d.groups)) set.add(g);
  return [...set].sort((a, b) => {
    const ma = a.match(/^(.*?)(\d+)$/), mb = b.match(/^(.*?)(\d+)$/);
    if (!ma || !mb) return a.localeCompare(b, "ru");
    const c = ma[1].localeCompare(mb[1], "ru");
    return c !== 0 ? c : Number(ma[2]) - Number(mb[2]);
  });
}

function groupLessons(day, group) {
  if (!day) return [];
  return (day.groups[group] || []).slice().sort((a, b) => a.n - b.n);
}

function parseRange(time) {
  if (!time) return null;
  const m = time.match(/(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return { start: +m[1] * 60 + +m[2], end: +m[3] * 60 + +m[4] };
}

function nowSec() {
  if (typeof window.__nowMin === "number") return window.__nowMin * 60;
  const d = new Date();
  return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
}

function nowMin() {
  return Math.floor(nowSec() / 60);
}

function mmss(sec) {
  const s = Math.max(0, Math.ceil(sec));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

function fmtDate(date) {
  const d = new Date(date + "T12:00:00");
  return d.getDate() + " " + MONTHS_GEN[d.getMonth()];
}

function longDate(date) {
  const d = new Date(date + "T12:00:00");
  return DAYS_FULL[d.getDay()] + ", " + d.getDate() + " " + MONTHS_GEN[d.getMonth()];
}

function shortDate(date) {
  const d = new Date(date + "T12:00:00");
  const diff = Math.round((d - new Date(isoToday() + "T12:00:00")) / 86400000);
  if (diff === 0) return "сегодня";
  if (diff === 1) return "завтра";
  if (diff === -1) return "вчера";
  return DAYS_FULL[d.getDay()];
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

// Названия предметов в PDF пляшут: «Физ.культура» и «Физ. культура» — один
// предмет, «География Сам.раб.» — та же география. Для счётчика пар
// сравниваем по упрощённому ключу.
function subjectKey(s) {
  return String(s || "").toLowerCase().replace(/ё/g, "е")
    .replace(/сам\.?\s*раб\.?/g, "")
    .replace(/[^a-zа-я0-9]/g, "");
}

// Сколько учебных недель прошло с 1 сентября. В январе-августе считаем
// от сентября прошлого года, чтобы летом счётчик не скакал.
function weeksThisSemester() {
  const now = new Date();
  const year = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  const start = new Date(year, 8, 1);
  const days = Math.floor((now - start) / 86400000);
  return Math.max(0, Math.floor(days / 7));
}

// Примерная оценка «сколько пар уже было»: сколько раз предмет стоит в
// недельной сетке, столько примерно пар и прошло. Точной истории нет,
// в расписании лежит только текущая неделя, поэтому и подпись «примерно».
function subjectEstimate(subject, group) {
  const key = subjectKey(subject);
  if (!key) return null;
  let perWeek = 0;
  for (const d of (state.data && state.data.days) || []) {
    for (const l of groupLessons(d, group)) {
      if (l.n > 0 && subjectKey(l.subject) === key) perWeek++;
    }
  }
  if (!perWeek) return null;
  const weeks = weeksThisSemester();
  if (weeks < 1) return null;
  return perWeek * weeks;
}

/* ---------- поделиться и календарь ---------- */

const APP_LINK = "https://mensori-dev.github.io/chkt/";

function isoPlus(n) {
  const d = new Date(isoToday() + "T12:00:00");
  d.setDate(d.getDate() + n);
  return isoOf(d);
}

function dayLessons(date) {
  const day = dayByDate(date);
  return day ? groupLessons(day, state.group).filter((l) => l.n > 0) : [];
}

function shareTextFor(date) {
  const day = dayByDate(date);
  const lessons = day ? groupLessons(day, state.group).filter((l) => l.n > 0) : [];
  const lines = !day
    ? ["расписания пока нет"]
    : lessons.length
      ? lessons.map((l) => l.n + ". " + l.time + " " + l.subject +
          (roomOf(l) ? ", каб. " + roomOf(l) : ""))
      : ["пар нет"];
  return "Расписание ЧКТ · " + state.group + " · " + longDate(date) + "\n" + lines.join("\n");
}

function shareSchedule(date) {
  const text = shareTextFor(date);
  const url = APP_LINK + "?g=" + encodeURIComponent(state.group);
  const t = getTg();
  haptic("soft");
  if (t && t.shareURL) {
    try { t.shareURL(url, text); return; } catch (e) {}
  }
  if (navigator.share) {
    navigator.share({ title: "Расписание ЧКТ", text, url }).catch(() => {});
    return;
  }
  if (navigator.clipboard) navigator.clipboard.writeText(text + "\n" + url).catch(() => {});
}

function icsEscape(s) {
  return String(s == null ? "" : s).replace(/[\\;,]/g, (m) => "\\" + m).replace(/\n/g, "\\n");
}

function icsTime(date, minutes) {
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return date.replace(/-/g, "") + "T" + hh + mm + "00";
}

function buildIcs(date) {
  const lessons = dayLessons(date).filter((l) => parseRange(l.time));
  if (!lessons.length) return "";
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const out = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CHKT//Raspisanie//RU", "CALSCALE:GREGORIAN"];
  for (const l of lessons) {
    const r = parseRange(l.time);
    out.push("BEGIN:VEVENT");
    out.push("UID:chkt-" + date + "-" + l.n + "@chkt");
    out.push("DTSTAMP:" + stamp);
    out.push("DTSTART:" + icsTime(date, r.start));
    out.push("DTEND:" + icsTime(date, r.end));
    out.push("SUMMARY:" + icsEscape(l.n + " пара · " + l.subject));
    const room = roomOf(l);
    if (room) out.push("LOCATION:" + icsEscape("каб. " + room));
    if (l.teacher) out.push("DESCRIPTION:" + icsEscape(l.teacher + " · " + state.group));
    out.push("BEGIN:VALARM", "TRIGGER:-PT10M", "ACTION:DISPLAY", "DESCRIPTION:ЧКТ", "END:VALARM");
    out.push("END:VEVENT");
  }
  out.push("END:VCALENDAR");
  return out.join("\r\n") + "\r\n";
}

function addToCalendar() {
  const today = isoToday();
  let date = today;
  if (!dayLessons(today).length && state.data) {
    const next = state.data.days.map((d) => d.date)
      .filter((x) => x >= today && dayLessons(x).length).sort()[0];
    if (next) date = next;
  }
  const ics = buildIcs(date);
  if (!ics) return;
  haptic("soft");
  const name = "chkt-" + date + ".ics";
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const file = new File([blob], name, { type: "text/calendar" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: "Расписание ЧКТ" }).catch(() => {});
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------- снег ---------- */

function snowSeason() {
  const d = new Date();
  return (d.getMonth() === 11 && d.getDate() >= 20) || (d.getMonth() === 0 && d.getDate() <= 10);
}

function snowWinter() {
  const m = new Date().getMonth();
  return m === 11 || m === 0;
}

function snowOn() {
  if (settings.motion === "reduced") return false;
  if (settings.snow === "on") return true;
  if (settings.snow === "off") return false;
  return snowSeason();
}

function renderSnow() {
  const box = $("snow");
  if (!box) return;
  const on = snowOn();
  box.hidden = !on;
  if (!on || box.children.length) return;
  let html = "";
  for (let i = 0; i < 18; i++) {
    const left = Math.round(Math.random() * 98);
    const dur = (8 + Math.random() * 8).toFixed(1);
    const delay = (-Math.random() * 14).toFixed(1);
    const size = (2 + Math.random() * 3).toFixed(1);
    const drift = Math.round(Math.random() * 60 - 30);
    html += '<span style="left:' + left + "%;--d:" + dur + "s;--dl:" + delay +
      "s;--s:" + size + "px;--x:" + drift + 'px"></span>';
  }
  box.innerHTML = html;
}

/* ---------- что нового ---------- */

let changelog = null;
let exams = null;

async function loadChangelog() {
  try {
    const r = await fetch("changelog.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  }
}

async function loadExams() {
  try {
    const r = await fetch("exams.json?t=" + Date.now(), { cache: "no-store" });
    if (!r.ok) return null;
    const j = await r.json();
    return j && Array.isArray(j.entries) ? j : null;
  } catch (e) {
    return null;
  }
}

function fmtDayMonth(iso) {
  if (!iso) return "";
  const d = new Date(iso + "T12:00:00");
  if (isNaN(d.getTime())) return iso;
  return d.getDate() + " " + MONTHS_GEN[d.getMonth()];
}

function newsHtml(entries, limit) {
  return (entries || []).slice(0, limit).map((e) =>
    '<div class="news__v">' + esc(e.v) + (e.date ? " · " + esc(fmtDayMonth(e.date)) : "") + "</div>" +
    "<ul>" + (e.items || []).map((i) => "<li>" + esc(i) + "</li>").join("") + "</ul>"
  ).join("");
}

function renderNews() {
  const box = $("newsBox");
  if (!box) return;
  if (!changelog || !Array.isArray(changelog.entries) || !changelog.entries.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $("newsList").innerHTML = newsHtml(changelog.entries, 2);
  if (changelog.current) $("appVer").textContent = "версия " + changelog.current;
}

function markNewsSeen() {
  if (!changelog || !changelog.current) return;
  try { localStorage.setItem("chkt.seen.v", changelog.current); } catch (e) {}
}

function openNewsSheet() {
  if (!changelog || !changelog.entries || !changelog.entries.length) return;
  const entry = changelog.entries.find((e) => e.v === changelog.current) || changelog.entries[0];
  $("newsBody").innerHTML = newsHtml([entry], 1);
  showSheetSoft($("newsSheet"));
}

function maybeShowNews() {
  if (!changelog || !changelog.current) return;
  let seen = null;
  try { seen = localStorage.getItem("chkt.seen.v"); } catch (e) {}
  if (!seen) { markNewsSeen(); return; }
  if (seen === changelog.current) return;
  setTimeout(openNewsSheet, 900);
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function roomOf(l) {
  const r = (l.room || "").trim();
  return r && r !== "-" && r !== "—" ? r : "";
}

function metaOf(l) {
  const parts = [];
  if (settings.teacher && l.teacher) parts.push(l.teacher);
  const room = roomOf(l);
  if (room) parts.push("каб. " + room);
  if (!parts.length) return l.flags && l.flags.includes("self") ? "самостоятельная работа" : "";
  return parts.join(" · ");
}

/* ---------- отрисовка ---------- */

function lessonRow(l, status, index) {
  const cls = ["pair"];
  if (status === "now") cls.push("pair--now");
  if (status === "past") cls.push("pair--past");
  const tag = l.flags && l.flags.includes("remote") ? '<span class="pair__tag">дист.</span>'
    : l.flags && l.flags.includes("self") && !/сам\.?\s*раб/i.test(l.subject)
      ? '<span class="pair__tag">сам.</span>' : "";
  const meta = metaOf(l);
  const at = l.time ? esc(l.time.split(/[-–]/)[0]) : "";
  return '<li class="' + cls.join(" ") + '" style="--i:' + (index || 0) + '" data-n="' + l.n + '" role="button" tabindex="0">' +
    '<div class="pair__time"><span class="pair__n">' + l.n + '<span> п.</span></span>' +
    '<span class="pair__at">' + at + "</span></div>" +
    '<div class="pair__body"><div class="pair__subj">' + esc(l.subject) + tag + "</div>" +
    (meta ? '<div class="pair__meta">' + esc(meta) + "</div>" : "") + "</div>" +
    '<svg class="pair__chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></li>';
}

function notesBlock(lessons) {
  const notes = lessons.filter((l) => l.n === 0);
  if (!notes.length) return "";
  return notes.map((l) =>
    '<div class="alert"><b>Особый режим.</b><div>' + esc(l.subject) +
    (l.teacher ? " · " + esc(l.teacher) : "") +
    (l.room ? " · каб. " + esc(l.room) : "") + "</div></div>"
  ).join("");
}

function heroFor(day, group) {
  if (!day) {
    return '<div class="hero hero--empty"><div class="hero__label hero__label--quiet">нет данных</div>' +
      '<p class="hero__empty">На этот день расписание ещё не выложили. Как только появится на сайте, оно будет здесь.</p></div>';
  }
  const all = groupLessons(day, group);
  const lessons = all.filter((l) => l.n > 0);
  if (!lessons.length) {
    const note = all.find((l) => l.n === 0);
    if (note) {
      return '<div class="hero hero--empty"><div class="hero__label hero__label--quiet">особый режим</div>' +
        '<p class="hero__subj">' + esc(note.subject) + "</p>" +
        (note.teacher ? '<div class="hero__meta">' + esc(note.teacher) + "</div>" : "") + "</div>";
    }
    return '<div class="hero hero--empty"><div class="hero__label hero__label--quiet">свободно</div>' +
      '<p class="hero__empty">У твоей группы на этот день пар нет.</p></div>';
  }
  const isToday = day.date === isoToday();
  const now = nowMin();

  let cur = null, next = null;
  for (const l of lessons) {
    const r = parseRange(l.time);
    if (!r) continue;
    if (isToday && now >= r.start && now < r.end) cur = { l, r };
    if (r.start > now && !next) next = { l, r };
  }

  if (cur) {
    const startS = cur.r.start * 60;
    const endS = cur.r.end * 60;
    const totalS = endS - startS;
    const pct = Math.max(0.015, Math.min(1, (nowSec() - startS) / totalS)).toFixed(4);
    return '<div class="hero hero--live" id="heroLive" data-start-s="' + startS + '" data-end-s="' + endS + '">' +
      '<div class="hero__label"><i></i>сейчас идёт</div>' +
      '<div class="hero__n">' + cur.l.n + " пара · " + esc(cur.l.time) + "</div>" +
      '<p class="hero__subj">' + esc(cur.l.subject) + "</p>" +
      '<div class="hero__meta">' + esc(metaOf(cur.l)) + "</div>" +
      '<div class="hero__time"><span>' + esc(cur.l.time) + "</span>" +
      '<span class="hero__left">осталось ' + mmss(endS - nowSec()) + "</span></div>" +
      '<div class="hero__bar"><i style="transform:scaleX(' + pct + ')"></i></div></div>';
  }

  if (isToday && next) {
    return '<div class="hero" id="heroNext" data-start-s="' + (next.r.start * 60) + '">' +
      '<div class="hero__label hero__label--quiet">дальше</div>' +
      '<div class="hero__n">' + next.l.n + " пара · " + esc(next.l.time) + "</div>" +
      '<p class="hero__subj">' + esc(next.l.subject) + "</p>" +
      '<div class="hero__meta">' + esc(metaOf(next.l)) + "</div>" +
      '<div class="hero__time"><span class="hero__count">через ' + mmss(next.r.start * 60 - nowSec()) + "</span>" +
      '<span class="hero__left">' + esc(next.l.time) + "</span></div></div>";
  }

  if (isToday) {
    return '<div class="hero hero--empty"><div class="hero__label hero__label--quiet">свободно</div>' +
      '<p class="hero__empty">На сегодня всё. Пар больше нет.</p></div>';
  }

  const first = lessons[0];
  return '<div class="hero hero--empty"><div class="hero__label hero__label--quiet">' +
    esc(DAYS_FULL[new Date(day.date + "T12:00:00").getDay()]) + "</div>" +
    '<div class="hero__n">' + first.n + " пара · " + esc(first.time) + "</div>" +
    '<p class="hero__subj">' + esc(first.subject) + "</p>" +
    '<div class="hero__meta">' + esc(metaOf(first)) + "</div></div>";
}

/* ---------- живой отсчёт ---------- */

let heroTickMin = null;
let heroExpired = false;

function tickHero() {
  if (document.hidden) return;
  const live = $("heroLive");
  const next = $("heroNext");
  const sec = nowSec();

  if (live) {
    const endS = Number(live.dataset.endS);
    const startS = Number(live.dataset.startS);
    const leftS = endS - sec;
    if (leftS <= 0) {
      if (!heroExpired) {
        heroExpired = true;
        renderToday(false);
      }
      return;
    }
    const totalS = endS - startS;
    const pct = Math.max(0.015, Math.min(1, (sec - startS) / totalS)).toFixed(4);
    const left = live.querySelector(".hero__left");
    if (left) left.textContent = "осталось " + mmss(leftS);
    const bar = live.querySelector(".hero__bar i");
    if (bar) bar.style.transform = "scaleX(" + pct + ")";
  }

  if (next) {
    const leftS = Number(next.dataset.startS) - sec;
    const cnt = next.querySelector(".hero__count");
    if (cnt) cnt.textContent = "через " + mmss(leftS);
    if (leftS <= 0 && !heroExpired) {
      heroExpired = true;
      renderToday(false);
    }
  }

  const min = Math.floor(sec / 60);
  if (heroTickMin === null) { heroTickMin = min; return; }
  if (min !== heroTickMin) {
    heroTickMin = min;
    if (live && settings.motion === "full" && state.screen === "today") haptic("soft");
  }
}

function stamp(day) {
  if (!day || !state.data.generatedAt) return "";
  const gen = new Date(state.data.generatedAt);
  const s = "данные на " + String(gen.getHours()).padStart(2, "0") + ":" +
    String(gen.getMinutes()).padStart(2, "0") + " · ";
  return '<span>' + esc(s) + '</span><a href="https://21chkt.ru/raspisanie" target="_blank" rel="noopener">официальное расписание</a>';
}

function animateList(el) {
  el.classList.add("is-anim");
  clearTimeout(el.__animTimer);
  el.__animTimer = setTimeout(() => el.classList.remove("is-anim"), 1200);
}

function put(id, html) {
  const el = $(id);
  if (el && el.innerHTML !== html) el.innerHTML = html;
}

function renderToday(animate) {
  if (!state.data) return;
  const today = isoToday();
  const day = dayByDate(today);

  put("barDate", '<span class="bar__rel">' + esc(shortDate(today)) + '</span>' +
    '<span class="bar__big">' + esc(fmtDate(today)) + "</span>");
  heroTickMin = null;

  const alerts = [];
  if (!day) {
    if ([0, 6].includes(new Date().getDay())) {
      alerts.push('<div class="alert"><div>Сегодня выходной. Расписание на будни появится в «Неделе».</div></div>');
    } else {
      alerts.push('<div class="alert"><div><b>На сегодня расписания ещё нет.</b> ' +
        'Файл на сайте техникума не обновили. <a href="https://21chkt.ru/raspisanie" target="_blank" rel="noopener">Открыть сайт</a></div></div>');
    }
  }
  put("alertSlot", alerts.join(""));

  const lessons = groupLessons(day, state.group);
  put("heroSlot", day ? heroFor(day, state.group) : "");
  if ($("heroLive")) heroExpired = false;
  put("todayNotes", day ? notesBlock(lessons) : "");

  const visible = lessons.filter((l) => l.n > 0).filter((l) => {
    if (!day || !settings.compact || day.date !== today) return true;
    const r = parseRange(l.time);
    return !r || nowMin() < r.end;
  });

  const listHtml = visible.map((l, i) => {
    const r = parseRange(l.time);
    let status = "future";
    if (day.date === today && r) {
      const n = nowMin();
      if (n >= r.end) status = "past";
      else if (n >= r.start) status = "now";
    }
    return lessonRow(l, status, i);
  }).join("");

  put("todayList", listHtml);
  $("todayList").hidden = !listHtml.trim();
  if (animate && listHtml.trim()) animateList($("todayList"));
  put("todayStamp", day ? stamp(day) : "");
  renderExamNote();
  renderOffline();
}

function weekStart(dateStr) {
  const d = new Date(dateStr + "T12:00:00");
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

function renderWeek(animate) {
  if (!state.data) return;
  const days = state.data.days;
  if (!days.length) return;
  const today = isoToday();
  if (!state.weekDate || !days.some((d) => d.date === state.weekDate)) {
    const next = days.find((d) => d.date >= today);
    state.weekDate = (next || days[days.length - 1]).date;
  }

  const monday = weekStart(state.weekDate);
  const chips = [];
  for (let i = 0; i < 5; i++) {
    const dt = new Date(monday);
    dt.setDate(monday.getDate() + i);
    const date = isoOf(dt);
    const day = dayByDate(date);
    const groupDay = day ? (day.groups[state.group] || []) : [];
    const pairs = groupDay.filter((l) => l.n > 0).length;
    const notes = groupDay.length - pairs;
    const exam = groupDay.some((l) => l.n === 0 && (l.flags || []).includes("exam"));
    const label = pairs ? pairs + " п." : exam ? "экз." : notes ? "практ." : "—";
    const cls = ["day"];
    if (date === state.weekDate) cls.push("is-on");
    if (date === isoToday()) cls.push("is-today");
    if (!day) cls.push("is-empty");
    chips.push('<button type="button" class="' + cls.join(" ") + '" data-date="' + date + '"' +
      (day ? "" : " disabled") + ">" +
      '<span class="day__wd">' + ["пн", "вт", "ср", "чт", "пт"][i] + "</span>" +
      '<span class="day__num">' + dt.getDate() + "</span>" +
      '<span class="day__count">' + (day ? label : "—") + "</span></button>");
  }
  put("dayChips", chips.join(""));

  const day = dayByDate(state.weekDate);
  const lessons = groupLessons(day, state.group);
  const pairs = lessons.filter((l) => l.n > 0).length;

  const head = $("weekHead");
  const headHtml = day
    ? '<span class="week-head__date">' + esc(longDate(day.date)) + "</span>" +
      '<span class="week-head__count">' + (pairs ? pairs + " " + plural(pairs, "пара", "пары", "пар") : "пар нет") + "</span>"
    : '<span class="week-head__date">нет данных</span><span class="week-head__count"></span>';
  if (head.innerHTML !== headHtml) head.innerHTML = headHtml;
  if (animate) {
    head.classList.remove("flip");
    void head.offsetWidth;
    head.classList.add("flip");
  }

  put("weekNotes", day ? notesBlock(lessons) : "");
  put("weekList", lessons.filter((l) => l.n > 0).map((l, i) => {
    let status = "future";
    const r = parseRange(l.time);
    if (day.date === isoToday() && r) {
      const n = nowMin();
      if (n >= r.end) status = "past";
      else if (n >= r.start) status = "now";
    }
    return lessonRow(l, status, i);
  }).join(""));
  $("weekList").hidden = !$("weekList").innerHTML.trim();
  if (animate && !$("weekList").hidden) animateList($("weekList"));
  put("weekStamp", day ? stamp(day) : "");
}

function renderCalls() {
  if (!state.data) return;
  const calls = state.data.calls || {};
  const col = (key, title) => {
    const list = calls[key] || [];
    const rows = [];
    for (let i = 0; i < list.length; i++) {
      const r = parseRange(list[i]);
      if (!r) continue;
      const prev = i > 0 ? parseRange(list[i - 1]) : null;
      if (prev) {
        const gap = r.start - prev.end;
        rows.push('<div class="call call--break">перерыв ' + gap + " мин" + (gap >= 50 ? " · кл. час" : "") + "</div>");
      }
      rows.push('<div class="call"><b>' + (i + 1) + "</b><span>" + esc(list[i]).replace("-", " – ") + "</span></div>");
    }
    return '<div class="calls__col"><div class="calls__head">' + title + "</div>" + rows.join("") + "</div>";
  };
  $("callsBox").innerHTML = col("A", "пн · вт · пт") + col("B", "ср · чт");
}

function renderOffline() {
  $("offline").hidden = !state.offline;
}

/* ---------- экзамены ---------- */

function upcomingExams() {
  const g = state.chosenGroup;
  if (!exams || !g) return [];
  const today = isoToday();
  return exams.entries
    .filter((e) => e.group === g && e.date >= today)
    .sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
}

function daysUntil(iso) {
  const a = new Date(iso + "T12:00:00");
  const b = new Date(isoToday() + "T12:00:00");
  return Math.round((a - b) / 86400000);
}

function examWhen(e) {
  const d = new Date(e.date + "T12:00:00");
  return DAYS_FULL[d.getDay()] + ", " + d.getDate() + " " + MONTHS_GEN[d.getMonth()];
}

function examMeta(e) {
  return [e.time || "", e.room ? "каб. " + e.room : ""].filter(Boolean).join(" · ");
}

function renderExams() {
  const hero = $("examHero");
  const feed = $("examFeed");
  const actions = $("examActions");
  if (!hero || !feed) return;

  const list = upcomingExams();
  if (!list.length) {
    hero.innerHTML = "";
    feed.innerHTML = "";
    if (actions) actions.hidden = true;
    $("examsPeriod").textContent = "";
    return;
  }

  const first = list[0];
  const left = daysUntil(first.date);
  const rel = left <= 0 ? "сегодня" : left === 1 ? "завтра" :
    "через " + left + " " + plural(left, "день", "дня", "дней");

  hero.innerHTML =
    '<div class="exam-hero__rel">' + esc(rel) + "</div>" +
    '<div class="exam-hero__when">' + esc(examWhen(first)) + "</div>" +
    '<div class="exam-hero__subject">' + esc(first.subject) + "</div>" +
    '<div class="exam-hero__meta">' + esc(examMeta(first)) +
    (first.teacher ? " · " + esc(first.teacher) : "") + "</div>";

  const rest = list.slice(1);
  feed.innerHTML = rest.length
    ? '<div class="exam-feed__head">Дальше</div>' + rest.map((e) => {
      const d = new Date(e.date + "T12:00:00");
      return '<div class="exam-row">' +
        '<div class="exam-row__date"><b>' + d.getDate() + "</b><span>" +
        esc(MONTHS_GEN[d.getMonth()]) + "</span></div>" +
        '<div class="exam-row__body">' +
        '<div class="exam-row__subject">' + esc(e.subject) + "</div>" +
        '<div class="exam-row__meta">' + esc(examWhen(e)) + " · " + esc(examMeta(e)) +
        (e.teacher ? " · " + esc(e.teacher) : "") + "</div>" +
        "</div></div>";
    }).join("")
    : "";

  if (actions) actions.hidden = false;
  $("examsPeriod").textContent = [
    exams.period || "",
    list.length + " " + plural(list.length, "экзамен", "экзамена", "экзаменов"),
  ].filter(Boolean).join(" · ");
}

function renderExamNote() {
  const box = $("examNote");
  if (!box) return;
  const g = state.chosenGroup;
  if (!exams || !g) {
    box.innerHTML = "";
    return;
  }
  const today = isoToday();
  const tomorrow = isoPlus(1);
  const e = (exams.entries || []).find((x) =>
    x.group === g && (x.date === today || x.date === tomorrow));
  if (!e) {
    box.innerHTML = "";
    return;
  }

  const label = e.date === today ? "Сегодня экзамен" : "Завтра экзамен";
  box.innerHTML = '<button type="button" class="exam-note' +
    (e.date === today ? " exam-note--now" : "") + '">' +
    '<span class="exam-note__label">' + label + "</span>" +
    '<span class="exam-note__title">' + esc(e.subject) + "</span>" +
    '<span class="exam-note__meta">' + esc(examMeta(e)) +
    (e.teacher ? " · " + esc(e.teacher) : "") + "</span></button>";
  const btn = box.querySelector("button");
  if (btn) btn.addEventListener("click", () => goTo("exams"));
}

// Экзамены появляются в нижнем меню только когда они есть у выбранной группы.
// Так в обычные недели лишняя вкладка не мешает.
function syncExamsTab() {
  const has = upcomingExams().length > 0;
  const page = $("screen-exams");
  const tab = document.querySelector('.tab[data-screen="exams"]');
  const wanted = has
    ? ["today", "week", "exams", "calls", "more"]
    : ["today", "week", "calls", "more"];

  const changed = SCREENS.length !== wanted.length;
  SCREENS = wanted;
  if (page) page.hidden = !has;
  if (tab) tab.hidden = !has;
  const tabs = $("tabs");
  if (tabs) tabs.style.setProperty("--tabs", String(SCREENS.length));

  if (!has && state.screen === "exams") {
    goTo("today");
  } else if (changed) {
    const idx = SCREENS.indexOf(state.screen);
    const at = idx >= 0 ? idx : 0;
    setActive(at);
    const main = $("main");
    if (main) main.scrollTo({ left: at * main.clientWidth, behavior: "auto" });
  }
}

function buildExamsIcs(list) {
  if (!list || !list.length) return "";
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const out = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CHKT//Exams//RU", "CALSCALE:GREGORIAN"];
  for (const e of list) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(e.time || "") || [0, "8", "00"];
    const start = +m[1] * 60 + +m[2];
    out.push("BEGIN:VEVENT");
    out.push("UID:chkt-exam-" + e.date + "-" + e.group.replace(/[^A-Za-zА-Яа-я0-9-]/g, "") + "@chkt");
    out.push("DTSTAMP:" + stamp);
    out.push("DTSTART:" + icsTime(e.date, start));
    out.push("DTEND:" + icsTime(e.date, start + 90));
    out.push("SUMMARY:" + icsEscape("Экзамен · " + e.subject));
    if (e.room) out.push("LOCATION:" + icsEscape("каб. " + e.room));
    out.push("DESCRIPTION:" + icsEscape([e.teacher, e.group].filter(Boolean).join(" · ")));
    out.push("BEGIN:VALARM", "TRIGGER:-P1D", "ACTION:DISPLAY", "DESCRIPTION:Экзамен завтра", "END:VALARM");
    out.push("BEGIN:VALARM", "TRIGGER:-PT1H", "ACTION:DISPLAY", "DESCRIPTION:Экзамен через час", "END:VALARM");
    out.push("END:VEVENT");
  }
  out.push("END:VCALENDAR");
  return out.join("\r\n") + "\r\n";
}

function examToCalendar() {
  const list = upcomingExams();
  const ics = buildExamsIcs(list);
  if (!ics) return;
  haptic("soft");
  const name = "chkt-exams-" + (state.group || "group") + ".ics";
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const file = new File([blob], name, { type: "text/calendar" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    navigator.share({ files: [file], title: "Экзамены ЧКТ" }).catch(() => {});
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function shareExams() {
  const list = upcomingExams();
  if (!list.length) return;
  const lines = list.map((e) => examWhen(e) + ", " + examMeta(e) + " · " + e.subject);
  const text = "Экзамены ЧКТ · " + (state.group || "") + "\n" + lines.join("\n");
  const url = APP_LINK + "?g=" + encodeURIComponent(state.group || "");
  const t = getTg();
  haptic("soft");
  if (t && t.shareURL) {
    try { t.shareURL(url, text); return; } catch (e) {}
  }
  if (navigator.share) {
    navigator.share({ title: "Экзамены ЧКТ", text, url }).catch(() => {});
    return;
  }
  if (navigator.clipboard) navigator.clipboard.writeText(text + "\n" + url).catch(() => {});
}

function renderMore() {
  const pick = (id, attr, value) => {
    const box = $(id);
    if (!box) return;
    box.querySelectorAll("button").forEach((b) => {
      b.classList.toggle("is-on", b.dataset[attr] === value);
    });
  };

  const themeBox = $("themePicker");
  if (!themeBox.children.length) {
    themeBox.innerHTML =
      '<button type="button" class="theme" data-theme-swatch="auto" data-theme-pick="auto" title="Как в системе" aria-label="Как в системе">' +
      '<span class="theme__sw"></span><span class="theme__name">Система</span></button>' +
      THEMES.map((t) =>
        '<button type="button" class="theme" data-theme-swatch="' + t + '" data-theme-pick="' + t + '">' +
        '<span class="theme__sw"></span><span class="theme__name">' + THEME_LABEL[t] + "</span></button>").join("");
  }
  themeBox.querySelectorAll(".theme").forEach((b) => {
    b.classList.toggle("is-on", b.dataset.themePick === settings.theme);
  });

  const bg = settings.bg;
  pick("bgModePicker", "bgmode", bg.mode);
  $("bgCustom").hidden = bg.mode !== "custom";
  $("bgImage").hidden = bg.mode !== "image";
  const photo = bg.mode === "image";
  $("bgDimRow").hidden = !photo;
  $("bgDim").hidden = !photo;
  $("bgBlurRow").hidden = !photo;
  $("bgC1").value = bg.c1;
  $("bgC2").value = bg.c2;
  $("bgDim").value = bg.dim;
  $("bgDimVal").textContent = bg.dim + "%";
  $("bgBlur").checked = !!bg.blur;
  $("bgHint").textContent =
    bg.mode === "custom" ? "Два цвета смешиваются в мягкие пятна. Выбирай спокойные, чтобы текст читался."
    : bg.mode === "image"
      ? (bg.image
        ? "Фото хранится только на этом устройстве. Затемнение можно поправить."
        : "Выбери фото. Оно сожмётся и останется на этом устройстве.")
      : "Фон меняется вместе с темой. Можно смешать свои цвета или поставить фото.";

  pick("glassPicker", "glass", settings.glass);
  pick("motionPicker", "motion", settings.motion);
  pick("sizePicker", "size", settings.size);

  $("optCompact").checked = !!settings.compact;
  $("optTeacher").checked = !!settings.teacher;
  $("optHaptics").checked = settings.haptics !== false;
  $("snowRow").hidden = !(snowWinter() || settings.snow === "on");
  $("optSnow").checked = snowOn();
  $("groupCurrent").textContent = state.group || "—";
  paintHome();

  $("glassHint").textContent = isWeakDevice()
    ? "На этом телефоне размытие выключено ради плавности. Фон и стеклянные панели остаются."
    : "Шапка и меню размываются, карточки и список остаются чёткими.";

  if (state.data && state.data.generatedAt) {
    const g = new Date(state.data.generatedAt);
    $("dataStamp").textContent = "данные обновлены " + g.getDate() + " " +
      MONTHS_GEN[g.getMonth()] + ", " + String(g.getHours()).padStart(2, "0") + ":" +
      String(g.getMinutes()).padStart(2, "0");
  }
}

/* ---------- группа ---------- */

function openGroups() {
  if (!state.data) return;
  $("groupSearch").value = "";
  paintGroups("");
  showSheetSoft($("groupSheet"));
}

function paintGroups(q) {
  const key = q.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const all = allGroups();
  const list = all.filter((g) => (g.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).includes(key));
  $("sheetHint").textContent = key
    ? (list.length ? "нашлось " + list.length : "ничего не нашлось")
    : "всего " + all.length + " " + plural(all.length, "группа", "группы", "групп");
  if (!list.length) {
    $("groupList").innerHTML = '<div class="empty-groups">Попробуй «ю 11» или «пкд».</div>';
    return;
  }
  $("groupList").innerHTML = list.map((g) =>
    '<button type="button" class="grp' + (g === state.group ? " is-on" : "") + '" data-group="' + esc(g) + '">' + esc(g) + "</button>"
  ).join("");
}

function pickGroup(g) {
  state.group = g;
  state.chosenGroup = g;
  localStorage.setItem("chkt.group", g);
  $("groupValue").textContent = g;
  $("groupSheet").close();
  haptic("soft");
  renderToday(false);
  renderWeek(false);
  renderMore();
  syncExamsTab();
  renderExams();
  sendVisit();
}

/* ---------- карточка пары ---------- */

function openLesson(dayDate, n, sourceRow) {
  const day = dayByDate(dayDate);
  if (!day) return;
  const lesson = groupLessons(day, state.group).find((l) => l.n === n);
  if (!lesson) return;

  $("lessonN").textContent = dayDate === isoToday() ? "сегодня · " + n + " пара" : longDate(dayDate) + " · " + n + " пара";
  const rows = [];
  rows.push('<p class="lesson__subj">' + esc(lesson.subject) + "</p>");
  rows.push('<div class="lesson__row"><span>время</span><span>' + esc(lesson.time) + "</span></div>");
  if (lesson.teacher) {
    rows.push('<button type="button" class="lesson__row lesson__row--btn" id="lessonTeacher">' +
      "<span>преподаватель</span><span>" + esc(lesson.teacher) + " ›</span></button>");
  }
  const room = roomOf(lesson);
  if (room) rows.push('<div class="lesson__row"><span>кабинет</span><span>' + esc(room) + "</span></div>");
  if (lesson.flags && lesson.flags.length) {
    const names = { self: "самостоятельная работа", exam: "зачёт", remote: "дистанционно" };
    rows.push('<div class="lesson__row"><span>формат</span><span>' +
      esc(lesson.flags.map((f) => names[f] || f).join(", ")) + "</span></div>");
  }

  const est = subjectEstimate(lesson.subject, state.group);
  if (est) {
    rows.push('<div class="lesson__row"><span>за семестр</span><span>примерно ' +
      est + " " + plural(est, "пара", "пары", "пар") + "</span></div>");
  }

  if (lesson.teacher && settings.teacher) {
    const list = [];
    for (const d of state.data.days) {
      for (const g of Object.keys(d.groups)) {
        for (const l of d.groups[g]) {
          if (l.n > 0 && l.teacher === lesson.teacher && !(d.date === dayDate && g === state.group && l.n === n)) {
            list.push({ date: d.date, n: l.n, time: l.time, group: g });
          }
        }
      }
    }
    if (list.length) {
      rows.push('<p class="lesson__more">ещё ' + list.length + " с этим преподавателем на неделе</p>");
      rows.push('<ul class="lesson__teacher">' + list.slice(0, 6).map((x) =>
        "<li><span>" + esc(DAYS_SHORT[new Date(x.date + "T12:00:00").getDay()]) + ", " +
        esc(x.group) + ", " + x.n + " п.</span><span>" + esc(x.time) + "</span></li>").join("") + "</ul>");
    }
  }

  rows.push('<button type="button" class="lesson__share" id="lessonShare">скинуть другу</button>');
  $("lessonBody").innerHTML = rows.join("");

  const tBtn = $("lessonTeacher");
  if (tBtn) {
    tBtn.addEventListener("click", () => {
      haptic("soft");
      // Если шторка ещё въезжает, отменяем показ, чтобы она не открылась
      // поверх «Справки».
      lessonAbort = true;
      $("lessonSheet").close();
      goTo("calls");
      setRefTab("teachers", lesson.teacher);
    });
  }

  $("lessonShare").addEventListener("click", () => {
    const u = new URL(location.href);
    u.search = "?g=" + encodeURIComponent(state.group);
    u.hash = "";
    const url = u.toString();
    const text = lesson.subject + " · " + lesson.n + " пара · " + lesson.time +
      (room ? " · каб. " + room : "") + " · ЧКТ " + state.group;
    const t = getTg();
    if (t && t.shareURL) {
      t.shareURL(url, text);
    } else if (navigator.share) {
      navigator.share({ title: "Расписание ЧКТ", text, url }).catch(() => {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(text + "\n" + url).catch(() => {});
    }
  });

  openLessonSheet(sourceRow);
}

/* ---------- преподаватели ---------- */

let teacherIndex = null;
let teacherOpen = null;

// Собираем всех преподавателей из расписания. Кэш живёт по отпечатку данных:
// после обновления расписания список пересобирается сам.
function buildTeachers() {
  const stamp = state.data && state.data.generatedAt;
  if (teacherIndex && teacherIndex.stamp === stamp) return teacherIndex;

  const map = new Map();
  for (const d of (state.data && state.data.days) || []) {
    for (const g of Object.keys(d.groups || {})) {
      for (const l of d.groups[g]) {
        if (!l.teacher || l.n <= 0) continue;
        const name = String(l.teacher).trim();
        if (!map.has(name)) map.set(name, []);
        map.get(name).push({
          date: d.date, n: l.n, time: l.time, subject: l.subject,
          group: g, room: roomOf(l),
        });
      }
    }
  }

  const list = [...map.entries()]
    .map(([name, lessons]) => ({ name, lessons }))
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));
  teacherIndex = { stamp, list };
  return teacherIndex;
}

function teacherLessonsHTML(t) {
  const byDate = new Map();
  for (const l of t.lessons) {
    if (!byDate.has(l.date)) byDate.set(l.date, []);
    byDate.get(l.date).push(l);
  }

  const out = ['<button type="button" class="teach teach--back" data-teach-back="1">← все преподаватели</button>'];
  out.push('<div class="teach__head"><b>' + esc(t.name) + "</b><span>" +
    t.lessons.length + " " + plural(t.lessons.length, "пара", "пары", "пар") + " на неделе</span></div>");

  for (const date of [...byDate.keys()].sort()) {
    const items = byDate.get(date).sort((a, b) => {
      const ra = parseRange(a.time), rb = parseRange(b.time);
      return (ra ? ra.start : 0) - (rb ? rb.start : 0);
    });
    out.push('<div class="teach__day">' + esc(longDate(date)) + "</div>");
    for (const l of items) {
      const at = String(l.time || "").split(/[-–]/)[0].trim();
      out.push('<div class="teach__item"><b>' + esc(at) + " " + esc(l.subject) + "</b><span>" +
        esc(l.group) + (l.room ? " · каб. " + esc(l.room) : "") + "</span></div>");
    }
  }
  return out.join("");
}

let teachSwapTimer = 0;
let teachListScroll = 0;

function noMotion() {
  return settings.motion === "reduced" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Прокрутка внутри «Справки». Без аргумента — к началу списка преподавателей.
// Длинные расстояния проходим сразу: плавный скролл на тысячу пикселей
// выглядит как зависание, а кроссфейд и так скрывает подмену.
function scrollTeach(top, smooth) {
  const page = $("screen-calls");
  if (!page) return;
  let y = top;
  if (typeof y !== "number") {
    const box = $("teachList");
    y = page.scrollTop + box.getBoundingClientRect().top - page.getBoundingClientRect().top - 10;
  }
  const target = Math.max(0, y);
  const far = Math.abs(target - page.scrollTop) > 320;
  page.scrollTo({
    top: target,
    behavior: smooth && !far && !noMotion() ? "smooth" : "auto",
  });
}

// Смена содержимого списка: короткий уход, подмена, мягкий вход.
// Анимируются только opacity и transform, высота меняется сразу.
function paintTeachers(html, hintText, after) {
  const box = $("teachList");
  const hint = $("teachHint");
  if (!box || !hint) return;
  clearTimeout(teachSwapTimer);

  const apply = () => {
    box.innerHTML = html;
    hint.textContent = hintText;
    if (after) after();
  };

  if (noMotion()) {
    box.classList.remove("is-out", "is-in");
    apply();
    return;
  }

  box.classList.remove("is-in");
  box.classList.add("is-out");
  teachSwapTimer = setTimeout(() => {
    apply();
    box.classList.remove("is-out");
    box.classList.add("is-in");
    teachSwapTimer = setTimeout(() => box.classList.remove("is-in"), 220);
  }, 70);
}

function renderTeachers(q, mode) {
  const box = $("teachList");
  const hint = $("teachHint");
  if (!box || !hint) return;

  if (teacherOpen) {
    const t = buildTeachers().list.find((x) => x.name === teacherOpen);
    if (t) {
      paintTeachers(teacherLessonsHTML(t), "пары на этой неделе", () => scrollTeach(undefined, true));
      return;
    }
    teacherOpen = null;
  }

  const needle = String(q || "").trim().toLowerCase().replace(/ё/g, "е");
  const all = buildTeachers().list;
  const found = needle
    ? all.filter((t) => t.name.toLowerCase().replace(/ё/g, "е").includes(needle))
    : all;

  const hintText = found.length + " " +
    plural(found.length, "преподаватель", "преподавателя", "преподавателей");
  const html = found.length
    ? found.map((t) =>
      '<button type="button" class="teach" data-teach="' + esc(t.name) + '">' +
      "<span>" + esc(t.name) + "</span>" +
      '<span class="teach__count">' + t.lessons.length + " " +
      plural(t.lessons.length, "пара", "пары", "пар") + "</span></button>").join("")
    : '<p class="teach__empty">Никого не нашёл. Попробуй фамилию.</p>';

  paintTeachers(html, hintText, mode === "back" ? () => scrollTeach(teachListScroll, true) : undefined);
}

// «Справка»: переключатель между звонками и преподавателями.
// teacher — сразу открыть этого преподавателя (переход из карточки пары).
function setRefTab(name, teacher) {
  const tab = name === "teachers" ? "teachers" : "calls";
  const seg = $("refTabs");
  if (seg) seg.dataset.at = tab;
  document.querySelectorAll("#refTabs [data-ref]").forEach((b) => {
    const on = b.dataset.ref === tab;
    b.classList.toggle("is-on", on);
    b.setAttribute("aria-selected", on ? "true" : "false");
  });
  document.querySelectorAll("[data-refpanel]").forEach((p) => {
    p.hidden = p.dataset.refpanel !== tab;
  });
  if (tab !== "teachers") return;
  if (teacher) {
    teacherOpen = teacher;
    $("teachSearch").value = "";
  }
  renderTeachers(teacher ? "" : $("teachSearch").value);
}

/* мягкое открытие шторки: класс живёт только до конца въезда,
   чтобы повторное открытие снова анимировалось */
function showSheetSoft(sheet, focusDelay) {
  sheet.classList.remove("is-in");
  sheet.showModal();
  sheet.focus({ preventScroll: true });
  if (focusDelay) setTimeout(() => sheet.focus({ preventScroll: true }), focusDelay);
  void sheet.offsetWidth;
  sheet.classList.add("is-in");
  clearTimeout(sheet.__inTimer);
  sheet.__inTimer = setTimeout(() => sheet.classList.remove("is-in"), 420);
}

/* переход строки в шторку: shared-element через View Transitions,
   иначе — обычный showModal (там шторка въезжает css-анимацией) */
let lessonAbort = false;

function openLessonSheet(sourceRow) {
  const sheet = $("lessonSheet");
  const wrap = $("lessonWrap") || sheet;
  const canVT = typeof document.startViewTransition === "function" && sourceRow &&
    sourceRow.isConnected && !document.hidden && settings.motion !== "reduced" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  lessonAbort = false;

  if (!canVT) {
    showSheetSoft(sheet, 80);
    return;
  }

  const root = document.documentElement;
  let vt;
  try {
    sheet.classList.remove("is-in");
    sourceRow.style.viewTransitionName = "lesson";
    root.classList.add("vt-run");
    vt = document.startViewTransition(() => {
      // Пока шторка собиралась, человек мог уйти по ссылке (например,
      // на преподавателя). Тогда не открываем её поверх новой страницы.
      if (lessonAbort) {
        sourceRow.style.viewTransitionName = "";
        root.classList.remove("vt-run");
        return;
      }
      sourceRow.style.viewTransitionName = "";
      sourceRow.style.visibility = "hidden";
      sheet.showModal();
      setTimeout(() => sheet.focus({ preventScroll: true }), 80);
      wrap.style.viewTransitionName = "lesson";
    });
  } catch (e) {
    sourceRow.style.viewTransitionName = "";
    sourceRow.style.visibility = "";
    root.classList.remove("vt-run");
    showSheetSoft(sheet);
    return;
  }

  vt.ready.catch(() => {});
  vt.updateCallbackDone.catch(() => {});
  vt.finished.finally(() => {
    wrap.style.viewTransitionName = "";
    sourceRow.style.visibility = "";
    root.classList.remove("vt-run");
  }).catch(() => {});
}

function selectDay(date) {
  if (!date || date === state.weekDate) return;
  if (!dayByDate(date)) return;
  state.weekDate = date;
  renderWeek(true);
  const chip = $("dayChips").querySelector('[data-date="' + date + '"]');
  if (chip) {
    chip.classList.add("flip-in");
    chip.addEventListener("animationend", () => chip.classList.remove("flip-in"), { once: true });
  }
  haptic("select");
}

/* ---------- экраны ---------- */

let pagerProgrammatic = false;
let pagerTouching = false;
let pagerRaf = 0;
let pagerSettleTimer = 0;
let pagerLanded = 0;

function pagerIndex() {
  const main = $("main");
  const w = main.clientWidth || 1;
  return Math.max(0, Math.min(SCREENS.length - 1, Math.round(main.scrollLeft / w)));
}

function syncBar(page) {
  const bar = document.querySelector(".bar");
  if (bar && page) bar.classList.toggle("is-scrolled", page.scrollTop > 4);
}

function setActive(index) {
  const name = SCREENS[index];
  if (!name) return;
  state.screen = name;
  document.documentElement.dataset.screen = name;
  document.querySelectorAll(".tab").forEach((b) => {
    const on = b.dataset.screen === name;
    b.classList.toggle("is-on", on);
    if (on) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  $("tabsInk").style.setProperty("--tab", index);
  SCREENS.forEach((id, i) => {
    const page = $("screen-" + id);
    if (page) page.inert = i !== index;
  });
  syncBar($("screen-" + name));
}

function landInk() {
  const idx = pagerIndex();
  if (idx === pagerLanded) return;
  pagerLanded = idx;
  haptic("select");
  const ink = $("tabsInk");
  ink.classList.remove("ink-land");
  void ink.offsetWidth;
  ink.classList.add("ink-land");
  ink.addEventListener("animationend", () => ink.classList.remove("ink-land"), { once: true });
}

function pagerSettle() {
  if (pagerTouching) return;
  pagerProgrammatic = false;
  setActive(pagerIndex());
  landInk();
}

function goTo(name) {
  const idx = SCREENS.indexOf(name);
  if (idx < 0) return;
  const main = $("main");
  const reduced = settings.motion === "reduced" ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (idx === state.screen) {
    const page = $("screen-" + name);
    if (page) page.scrollTo({ top: 0, behavior: reduced ? "auto" : "smooth" });
    return;
  }
  if (reduced) {
    main.scrollTo({ left: idx * main.clientWidth, behavior: "auto" });
    pagerProgrammatic = false;
    setActive(idx);
    landInk();
    return;
  }
  pagerProgrammatic = true;
  setActive(idx);
  main.scrollTo({ left: idx * main.clientWidth, behavior: "smooth" });
}

function goToInitial(name) {
  const idx = SCREENS.indexOf(name);
  if (idx <= 0) { setActive(0); return; }
  const main = $("main");
  main.scrollTo({ left: idx * main.clientWidth, behavior: "auto" });
  setActive(idx);
  pagerLanded = idx;
}

/* ---------- старт ---------- */

function bind() {
  $("groupBtn").addEventListener("click", () => {
    haptic("soft");
    openGroups();
  });
  $("groupList").addEventListener("click", (e) => {
    const b = e.target.closest("[data-group]");
    if (b) pickGroup(b.dataset.group);
  });
  $("groupSearch").addEventListener("input", (e) => paintGroups(e.target.value));
  $("groupForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const first = $("groupList").querySelector("[data-group]");
    if (first) pickGroup(first.dataset.group);
  });
  $("groupClose").addEventListener("click", () => $("groupSheet").close());

  $("dayChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-date]");
    if (!b || b.disabled) return;
    selectDay(b.dataset.date);
  });

  const listTarget = (week) => (e) => {
    const row = e.target.closest(".pair");
    if (!row) return;
    haptic("soft");
    const date = week ? state.weekDate : isoToday();
    row.classList.remove("tap");
    void row.offsetWidth;
    row.classList.add("tap");
    row.addEventListener("animationend", () => row.classList.remove("tap"), { once: true });
    openLesson(date, Number(row.dataset.n), row);
  };
  $("todayList").addEventListener("click", listTarget(false));
  $("weekList").addEventListener("click", listTarget(true));

  const listKey = (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const row = e.target.closest(".pair");
    if (!row) return;
    e.preventDefault();
    row.click();
  };
  $("todayList").addEventListener("keydown", listKey);
  $("weekList").addEventListener("keydown", listKey);

  $("lessonClose").addEventListener("click", () => {
    haptic("soft");
    $("lessonSheet").close();
  });

  $("refTabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-ref]");
    if (!b) return;
    haptic("soft");
    setRefTab(b.dataset.ref);
  });
  $("teachSearch").addEventListener("input", (e) => {
    teacherOpen = null;
    renderTeachers(e.target.value);
  });
  $("teachList").addEventListener("click", (e) => {
    if (e.target.closest("[data-teach-back]")) {
      haptic("soft");
      teacherOpen = null;
      renderTeachers($("teachSearch").value, "back");
      return;
    }
    const row = e.target.closest("[data-teach]");
    if (!row) return;
    haptic("soft");
    const page = $("screen-calls");
    teachListScroll = page ? page.scrollTop : 0;
    teacherOpen = row.getAttribute("data-teach");
    $("teachSearch").value = "";
    renderTeachers("");
  });

  document.querySelectorAll(".tab").forEach((b) =>
    b.addEventListener("click", () => {
      haptic("select");
      b.classList.remove("spin");
      void b.offsetWidth;
      b.classList.add("spin");
      b.addEventListener("animationend", () => b.classList.remove("spin"), { once: true });
      goTo(b.dataset.screen);
    }));

  const main = $("main");

  main.addEventListener("scroll", () => {
    if (!pagerRaf) {
      pagerRaf = requestAnimationFrame(() => {
        pagerRaf = 0;
        if (!pagerProgrammatic) {
          const idx = pagerIndex();
          if (SCREENS[idx] !== state.screen) setActive(idx);
        }
      });
    }
    clearTimeout(pagerSettleTimer);
    pagerSettleTimer = setTimeout(pagerSettle, 130);
  }, { passive: true });

  main.addEventListener("pointerdown", () => { pagerTouching = true; }, { passive: true });
  const pagerRelease = () => {
    if (!pagerTouching) return;
    pagerTouching = false;
    clearTimeout(pagerSettleTimer);
    pagerSettleTimer = setTimeout(pagerSettle, 130);
  };
  main.addEventListener("pointerup", pagerRelease, { passive: true });
  main.addEventListener("pointercancel", pagerRelease, { passive: true });

  window.addEventListener("resize", () => {
    const w = main.clientWidth || 1;
    main.scrollTo({ left: SCREENS.indexOf(state.screen) * w, behavior: "auto" });
  });

  $("themePicker").addEventListener("click", (e) => {
    const b = e.target.closest("[data-theme-pick]");
    if (!b) return;
    setSetting("theme", b.dataset.themePick);
  });

  $("glassPicker").addEventListener("click", (e) => {
    const b = e.target.closest("[data-glass]");
    if (!b) return;
    setSetting("glass", b.dataset.glass);
  });

  $("bgModePicker").addEventListener("click", (e) => {
    const b = e.target.closest("[data-bgmode]");
    if (!b) return;
    const mode = b.dataset.bgmode;
    setBg({ mode });
    applyTheme();
    renderMore();
    haptic("soft");
  });

  $("bgC1").addEventListener("input", (e) => setBg({ c1: e.target.value }));
  $("bgC2").addEventListener("input", (e) => setBg({ c2: e.target.value }));

  $("bgDim").addEventListener("input", (e) => {
    const v = Number(e.target.value);
    $("bgDimVal").textContent = v + "%";
    setBg({ dim: v });
  });

  $("bgBlur").addEventListener("change", (e) => setBg({ blur: e.target.checked }));

  $("bgUpload").addEventListener("click", () => {
    haptic("soft");
    $("bgFile").click();
  });

  $("bgFile").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    $("bgHint").textContent = "Сжимаю фото…";
    try {
      const data = await compressImage(f);
      const lum = await brightnessOf(data);
      const dim = Math.max(28, Math.min(62, Math.round(30 + (lum / 255) * 30)));
      setBg({ mode: "image", image: data, dim });
      applyTheme();
      renderMore();
      haptic("select");
    } catch (err) {
      $("bgHint").textContent = "Не получилось прочитать фото. Попробуй другое.";
    }
    e.target.value = "";
  });

  $("bgClear").addEventListener("click", () => {
    haptic("soft");
    setBg({ image: "" });
    applyTheme();
    renderMore();
  });

  $("motionPicker").addEventListener("click", (e) => {
    const b = e.target.closest("[data-motion]");
    if (!b) return;
    setSetting("motion", b.dataset.motion);
  });

  $("sizePicker").addEventListener("click", (e) => {
    const b = e.target.closest("[data-size]");
    if (!b) return;
    setSetting("size", b.dataset.size);
  });

  $("optCompact").addEventListener("change", (e) => setSetting("compact", e.target.checked));
  $("optTeacher").addEventListener("change", (e) => setSetting("teacher", e.target.checked));
  $("optHaptics").addEventListener("change", (e) => setSetting("haptics", e.target.checked));
  $("optSnow").addEventListener("change", (e) => setSetting("snow", e.target.checked ? "on" : "off"));
  $("shareToday").addEventListener("click", () => shareSchedule(isoToday()));
  $("shareTomorrow").addEventListener("click", () => shareSchedule(isoPlus(1)));
  $("fbSend").addEventListener("click", sendFeedback);
  $("supportPay").addEventListener("click", () => {
    haptic("soft");
    openSupport();
  });
  $("addHome").addEventListener("click", addHomeClick);
  $("copyLink").addEventListener("click", copyAppLink);
  $("addCalendar").addEventListener("click", addToCalendar);
  $("examCalendar").addEventListener("click", examToCalendar);
  $("examShare").addEventListener("click", shareExams);
  $("newsClose").addEventListener("click", () => $("newsSheet").close());
  $("newsOk").addEventListener("click", () => $("newsSheet").close());
  $("newsSheet").addEventListener("close", markNewsSeen);
  $("groupChange").addEventListener("click", () => {
    haptic("soft");
    openGroups();
  });

  document.querySelectorAll(".page").forEach((p) => {
    p.addEventListener("scroll", () => {
      if (p.id === "screen-" + state.screen) syncBar(p);
    }, { passive: true });
  });

  window.addEventListener("online", () => { state.offline = false; renderOffline(); });
  window.addEventListener("offline", () => { state.offline = true; renderOffline(); });

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (settings.theme === "auto") applyTheme();
  });
}

function showSkeleton() {
  $("heroSlot").innerHTML = '<div class="sk sk-hero"></div>';
  $("todayList").innerHTML = Array.from({ length: 4 }, () => '<li class="pair"><div class="pair__time"></div><div class="sk sk-row" style="border:0;background:none"><div class="sk" style="height:16px;width:70%"></div><div class="sk" style="height:11px;width:45%;margin-top:6px"></div></div></li>').join("");
  $("todayList").hidden = false;
  $("todayStamp").innerHTML = '<span class="sk sk-line" style="display:block"></span>';
}

async function start() {
  applyTheme();
  renderSnow();
  window.__onTgScript();
  bind();
  showSkeleton();

  let ok = true;
  try {
    state.data = await load();
  } catch (e) {
    ok = false;
    $("alertSlot").innerHTML = '<div class="alert"><div><b>Не загрузилось расписание.</b> Проверь связь и открой заново.</div></div>';
    $("heroSlot").innerHTML = "";
    $("todayList").hidden = true;
  }
  hideSplash();
  if (!ok) return;

  changelog = await loadChangelog();
  exams = await loadExams();
  renderNews();

  const groups = allGroups();
  const saved = localStorage.getItem("chkt.group");
  const fromUrl = new URLSearchParams(location.search).get("g");
  state.chosenGroup = saved && groups.includes(saved) ? saved : null;
  if (fromUrl && groups.includes(fromUrl)) state.group = fromUrl;
  else if (saved && groups.includes(saved)) state.group = saved;
  else state.group = groups.includes("Ю-11") ? "Ю-11" : groups[0];
  $("groupValue").textContent = state.group;

  sendVisit();

  const screenParam = new URLSearchParams(location.search).get("s");
  state.screen = "today";
  renderToday(true);
  renderWeek(false);
  renderCalls();
  renderMore();
  syncExamsTab();
  renderExams();
  maybeShowNews();
  tickHero();
  setInterval(tickHero, 1000);
  goToInitial(screenParam && SCREENS.includes(screenParam) ? screenParam : "today");

  if (!saved && !fromUrl) setTimeout(openGroups, 450);

  setTimeout(hideSplash, 3000);

  if ("serviceWorker" in navigator) {
    const preview = location.hostname === "localhost" || location.hostname === "127.0.0.1" ||
      location.hostname.endsWith("trycloudflare.com");
    if (preview) {
      navigator.serviceWorker.getRegistrations()
        .then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
    } else {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
  }

  setInterval(() => {
    if (document.hidden) return;
    renderToday(false);
    renderWeek(false);
  }, 30000);

  document.addEventListener("visibilitychange", async () => {
    if (document.hidden || !state.data) return;
    const gen = state.data.generatedAt ? new Date(state.data.generatedAt) : null;
    const old = !gen || Date.now() - gen.getTime() > 6 * 3600 * 1000;
    if (old) {
      try {
        state.data = await load();
        renderToday(false);
        renderWeek(false);
      } catch (e) {}
    } else {
      renderToday(false);
      renderWeek(false);
    }
  });
}

function hideSplash() {
  const s = $("splash");
  if (!s || s.hidden) return;
  s.classList.add("is-off");
  setTimeout(() => { s.hidden = true; }, 500);
}

start();
