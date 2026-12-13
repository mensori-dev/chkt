import { diffDays, affectedGroups, buildMessages } from "./diff.js";

const APP_URL = "https://mensori-dev.github.io/chkt/";
const SUPPORT_URL = "https://t.tb.ru/pm_short/88vom2l1UZH";
const API = "https://api.telegram.org/bot";
// Запасной адрес воркера: нужен, чтобы крон мог сам переставить вебхук,
// если деплой не смог до него достучаться.
const SELF_FALLBACK = "https://chkt-bot.clownhaise.workers.dev";
// Функция автосборки в Яндекс Облаке: её дёргает кнопка в админке.
const REFRESH_URL = "https://functions.yandexcloud.net/d4euut5tee4ntq4qkbgv";
const FEEDBACK_ASK =
  "Напиши одним сообщением: чего не хватает, что неудобно или что сломалось. " +
  "Я прочитаю сам. Отмена — /menu.";
const TZ = 3 * 3600 * 1000;
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря"];

// Настройки уведомлений. Время сводки хранится минутами от полуночи,
// 450 = 7:30: так проще сравнивать с текущим временем в кроне.
const DIGEST_DEFAULT = 450;
const DIGEST_PRESETS = [390, 420, 450, 480, 510, 540]; // 6:30 … 9:00
const REMIND_PRESETS = [10, 15, 30, 60];
const AFTER_WINDOW = 10; // минут после конца пары, чтобы прислать «куда дальше»
// Free-план Cloudflare даёт 50 подзапросов на запуск, и каждый запрос к D1
// тоже считается. Отправка сообщения — один подзапрос, поэтому держим запас:
// 25 сообщений плюс чтения, отметки и служебные запросы укладываются в лимит.
// Больше 25 в минуту всё равно не влезет, остальное уходит следующим запуском.
const SEND_LIMIT = 25;
const CLAIM_CHUNK = 10;  // сколько отметок «отправлено» ставим за один запрос
const PRUNE_DAYS = 14;   // сколько дней храним отметки об отправках
const GROUP_DEFAULT_AT = 450; // группам по умолчанию сводка в 7:30
const SRC_ALERT_AFTER = 3 * 60 * 60 * 1000; // сколько ждём успешной проверки, прежде чем писать админу

/* ---------- телеграм ---------- */

async function tg(env, method, body) {
  const r = await fetch(`${API}${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  try {
    return await r.json();
  } catch (e) {
    return { ok: false };
  }
}

function appButton() {
  return { inline_keyboard: [[{ text: "Открыть расписание", web_app: { url: APP_URL } }]] };
}

// В группах web_app-кнопка не открывается, поэтому там обычная ссылка.
// Страница сама знает группу из ?g= и работает в браузере.
function groupAppButton(grp) {
  const url = grp ? APP_URL + "?g=" + encodeURIComponent(grp) : APP_URL;
  return { inline_keyboard: [[{ text: "Открыть расписание", url }]] };
}

function say(env, chatId, text, markup) {
  return tg(env, "sendMessage", {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    ...(markup ? { reply_markup: markup } : {}),
  });
}

// Перерисовываем то же сообщение, если оно есть (кнопки в чате остаются
// актуальными), иначе отправляем новое.
async function editOrSay(env, chatId, cb, text, kb) {
  if (cb && cb.message && cb.message.message_id) {
    const r = await tg(env, "editMessageText", {
      chat_id: chatId, message_id: cb.message.message_id, text, reply_markup: kb,
    });
    if (r && r.ok) return;
  }
  await say(env, chatId, text, kb);
}

/* ---------- время и расписание ---------- */

function localNow() {
  const d = new Date(Date.now() + TZ);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return {
    date: d.toISOString().slice(0, 10),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    hhmm: hh + ":" + mm,
  };
}

function isoDaysAgo(n) {
  const d = new Date(Date.now() + TZ - n * 86400000);
  return d.toISOString().slice(0, 10);
}

function fmtDay(iso) {
  const d = new Date(String(iso) + "T12:00:00Z");
  if (isNaN(d.getTime())) return String(iso);
  return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()];
}

function parseRange(time) {
  const m = /(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})/.exec(time || "");
  if (!m) return null;
  return { start: +m[1] * 60 + +m[2], end: +m[3] * 60 + +m[4] };
}

// Конец последней пары перед указанной. Нужен, чтобы после пары подсказать,
// куда идти, и не дублировать это напоминанием за N минут.
function prevEnd(lessons, lesson) {
  let end = null;
  for (const x of lessons) {
    if (!x.n || x.n >= lesson.n) continue;
    const r = parseRange(x.time);
    if (r && (end === null || r.end > end)) end = r.end;
  }
  return end;
}

function hhmm(m) {
  const n = Number(m);
  if (!Number.isFinite(n) || n < 0) return "7:30";
  return Math.floor(n / 60) + ":" + String(n % 60).padStart(2, "0");
}

function digestAt(u) {
  const n = Number(u && u.digest_at);
  return Number.isFinite(n) && n >= 0 ? n : DIGEST_DEFAULT;
}

function remindMin(u) {
  const n = Number(u && u.remind_min);
  return REMIND_PRESETS.includes(n) ? n : 15;
}

// Принимает «7:45», «07.45», «7 45», «745». Возвращает минуты или null.
function parseTimeInput(text) {
  const m = /^(\d{1,2})[:.\s]?(\d{2})$/.exec(String(text || "").trim());
  if (!m) return null;
  const h = +m[1];
  const min = +m[2];
  if (min > 59 || h > 23) return null;
  return h * 60 + min;
}

async function getSchedule() {
  // Без кэша: иначе после публикации воркер несколько минут видит старый файл
  // и путает направления изменений (дубли уведомлений 08.12).
  const r = await fetch(APP_URL + "schedule.json?t=" + Date.now(), { cf: { cacheTtl: 0 } });
  if (!r.ok) return null;
  try {
    return await r.json();
  } catch (e) {
    return null;
  }
}

async function getChangelog() {
  try {
    const r = await fetch(APP_URL + "changelog.json?t=" + Date.now(), { cf: { cacheTtl: 300 } });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  }
}

async function getExams() {
  try {
    const r = await fetch(APP_URL + "exams.json?t=" + Date.now(), { cf: { cacheTtl: 300 } });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  }
}

function examsText(group, data) {
  const today = localNow().date;
  const list = ((data && data.entries) || [])
    .filter((e) => e.group === group && e.date >= today)
    .sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
  if (!list.length) return "";

  const lines = list.map((e) => {
    const d = new Date(e.date + "T12:00:00Z");
    const when = d.toLocaleDateString("ru-RU", {
      day: "numeric", month: "long", weekday: "long", timeZone: "UTC",
    });
    const meta = [e.room ? "каб. " + e.room : "", e.teacher || ""].filter(Boolean).join(" · ");
    return when + (e.time ? ", " + e.time : "") + "\n" + e.subject + (meta ? "\n" + meta : "");
  });

  return "Экзамены · " + group + "\n\n" + lines.join("\n\n");
}

async function sendExams(env, chatId) {
  const u = await getUser(env, chatId);
  if (!u || !u.grp) {
    const p = await pickerKb(env, null);
    await say(env, chatId, "Сначала выбери группу, тогда покажу экзамены:", p.kb);
    return;
  }
  const text = examsText(u.grp, await getExams());
  await say(env, chatId, text || "У группы " + u.grp + " впереди экзаменов нет.", appButton());
}

function roomOf(l) {
  const r = (l.room || "").trim();
  return r && r !== "-" && r !== "—" ? r : "";
}

function normGroup(s) {
  return String(s || "").toUpperCase().replace(/[\s.]/g, "");
}

// «расписание» или «пары на завтра» обычным текстом. В чате группы так просят
// чаще, чем командой, а в личке это просто удобно.
function plainDay(text) {
  const s = String(text || "").toLowerCase().replace(/ё/g, "е")
    .replace(/[«»"'.,!?():;]/g, " ").replace(/\s+/g, " ").trim();
  if (!/^(расписание|пары)( на (завтра|сегодня))?$/.test(s)) return null;
  return /завтра/.test(s) ? 1 : 0;
}

function groupsOf(sched) {
  const set = new Set();
  for (const d of (sched && sched.days) || []) {
    for (const g of Object.keys(d.groups || {})) set.add(g);
  }
  return [...set];
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}

/* ---------- счётчик приложения ---------- */

const encoder = new TextEncoder();

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(key, msg) {
  const k = await crypto.subtle.importKey(
    "raw", typeof key === "string" ? encoder.encode(key) : key,
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  return crypto.subtle.sign("HMAC", k, typeof msg === "string" ? encoder.encode(msg) : msg);
}

async function initDataUser(initData, botToken) {
  if (!initData || !botToken) return null;
  let params;
  try {
    params = new URLSearchParams(initData);
  } catch (e) {
    return null;
  }
  const hash = params.get("hash") || "";
  if (!hash) return null;
  params.delete("hash");

  const pairs = [...params.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => k + "=" + v);
  const secret = await hmac("WebAppData", botToken);
  const sig = hex(await hmac(secret, pairs.join("\n")));
  if (sig.length !== hash.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ hash.charCodeAt(i);
  if (diff !== 0) return null;

  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Math.abs(Date.now() / 1000 - authDate) > 86400) return null;

  let user = null;
  try {
    user = JSON.parse(params.get("user") || "null");
  } catch (e) {}
  return user && user.id ? user : null;
}

function cleanGroup(s) {
  return String(s || "").replace(/[^\wА-Яа-яЁё-]/g, "").slice(0, 24) || null;
}

async function recordVisit(env, req) {
  let body;
  try {
    body = new URLSearchParams(await req.text());
  } catch (e) {
    return false;
  }

  const initData = body.get("initData") || "";
  const user = initData ? await initDataUser(initData, env.BOT_TOKEN) : null;
  if (initData && !user) return false;

  let uid = "";
  let kind = "";
  if (user) {
    uid = "tg:" + user.id;
    kind = "tg";
  } else {
    const device = (body.get("device") || "").replace(/[^a-z0-9-]/gi, "").slice(0, 40);
    if (device.length < 8) return false;
    uid = "web:" + device;
    kind = "web";
  }

  const group = body.get("chosen") === "1" ? cleanGroup(body.get("group")) : null;
  const lp = localNow();

  await env.DB.prepare(
    "INSERT INTO app_users (uid, kind, grp, created, last_seen) VALUES (?, ?, ?, ?, ?) " +
    "ON CONFLICT(uid) DO UPDATE SET kind = excluded.kind, last_seen = excluded.last_seen, " +
    "grp = COALESCE(excluded.grp, app_users.grp)"
  ).bind(uid, kind, group, lp.date, lp.date).run();

  await env.DB.prepare(
    "INSERT INTO app_visits (uid, day, grp) VALUES (?, ?, ?) " +
    "ON CONFLICT(uid, day) DO UPDATE SET grp = COALESCE(excluded.grp, app_visits.grp)"
  ).bind(uid, lp.date, group).run();

  return true;
}

/* ---------- фидбек ---------- */

const FEEDBACK_PER_DAY = 5;

async function feedbackToday(env, uid) {
  const lp = localNow();
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM feedback WHERE uid = ? AND created >= ?"
  ).bind(uid, lp.date).first();
  return row ? Number(row.n || 0) : 0;
}

async function saveFeedback(env, uid, chatId, grp, text) {
  const lp = localNow();
  await env.DB.prepare(
    "INSERT INTO feedback (uid, chat_id, grp, text, created) VALUES (?, ?, ?, ?, ?)"
  ).bind(uid, chatId, grp || null, text, lp.date + " " + lp.hhmm).run();
}

// Приём фидбека из приложения. Отвечает кодом: ok, short, limit, auth, device.
async function recordFeedback(env, req) {
  let body;
  try {
    body = new URLSearchParams(await req.text());
  } catch (e) {
    return "error";
  }

  const text = String(body.get("text") || "").trim().slice(0, 2000);
  if (text.length < 2) return "short";

  const initData = body.get("initData") || "";
  const user = initData ? await initDataUser(initData, env.BOT_TOKEN) : null;
  if (initData && !user) return "auth";

  let uid = "";
  let chatId = null;
  if (user) {
    uid = "tg:" + user.id;
    chatId = user.id;
  } else {
    const device = (body.get("device") || "").replace(/[^a-z0-9-]/gi, "").slice(0, 40);
    if (device.length < 8) return "device";
    uid = "web:" + device;
  }

  if ((await feedbackToday(env, uid)) >= FEEDBACK_PER_DAY) return "limit";

  const group = body.get("chosen") === "1" ? cleanGroup(body.get("group")) : null;
  await saveFeedback(env, uid, chatId, group, text);
  return "ok";
}

/* ---------- база ---------- */

async function touch(env, chatId) {
  const lp = localNow();
  await env.DB.prepare(
    "INSERT INTO users (chat_id, created, last_seen) VALUES (?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET last_seen = excluded.last_seen"
  ).bind(chatId, lp.date, lp.date).run();
}

function getUser(env, chatId) {
  return env.DB.prepare("SELECT * FROM users WHERE chat_id = ?").bind(chatId).first();
}

function setMeta(env, key, value) {
  return env.DB.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(key, value).run();
}

async function meta(env, key) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = ?").bind(key).first();
  return row ? row.value : "";
}

// Несколько ключей одним запросом. Три очереди читаются на каждом запуске
// крона, и три отдельных запроса съедали подзапросы, которых всего 50.
async function metaMany(env, keys) {
  const list = (keys || []).filter(Boolean);
  if (!list.length) return {};
  const r = await env.DB.prepare(
    "SELECT key, value FROM meta WHERE key IN (" + list.map(() => "?").join(",") + ")"
  ).bind(...list).all();
  const out = {};
  for (const row of (r && r.results) || []) out[row.key] = row.value || "";
  return out;
}

/* ---------- отметки об отправке ---------- */

// Отметку «уже отправлено» ставим ДО отправки и одной пачкой. Если писать её
// после, любой сбой на последнем шаге запуска (лимит подзапросов, ошибка D1)
// заставлял следующий запуск отправить то же самое ещё раз. 10 декабря так
// и вышло: одно напоминание повторялось каждую минуту.
async function claimRows(env, table, cols, rows, returning) {
  if (!rows.length) return [];
  const values = rows.map(() => "(" + cols.map(() => "?").join(",") + ")").join(",");
  const binds = [];
  for (const r of rows) {
    for (let i = 0; i < cols.length; i++) binds.push(r[i]);
  }
  const res = await env.DB.prepare(
    "INSERT OR IGNORE INTO " + table + " (" + cols.join(", ") + ") VALUES " + values +
    " RETURNING " + returning
  ).bind(...binds).all();
  return (res && res.results) || [];
}

function dropRow(env, table, cols, row) {
  return env.DB.prepare(
    "DELETE FROM " + table + " WHERE " + cols.map((c) => c + " = ?").join(" AND ")
  ).bind(...row).run();
}

/* ---------- тексты ---------- */

function welcomeText() {
  return "Расписание ЧКТ\n\n" +
    "Выбери группу, и покажу, что идёт сейчас, сколько осталось и что дальше. Расписание открывается кнопкой, данные с сайта техникума.\n\n" +
    "Напоминание придёт заранее, время настраивается. Утром — сводка на день, время тоже можно выбрать. Когда выложат новое расписание или поменяют пары, пришлю сообщение с изменениями. Каждое можно выключить.\n\n" +
    "Можно добавить меня в чат группы: если в названии есть код группы, расписание будет приходить туда каждый день.";
}

function settingsText(u) {
  const g = u && u.grp ? u.grp : "не выбрана";
  const n = notifCount(u);
  return "Меню\n\n" +
    "Группа: " + g + "\n" +
    "Уведомления: " + n + " из 4" + (n === 4 ? ", все включены" : n === 0 ? ", все выключены" : "");
}

function notifCount(u) {
  if (!u) return 0;
  return (u.remind ? 1 : 0) + (u.digest ? 1 : 0) + (u.notify ? 1 : 0) + (u.after_next ? 1 : 0);
}

function notifText(u) {
  const on = (v) => (v ? "вкл" : "выкл");
  return "Уведомления\n\n" +
    "Напоминание за " + remindMin(u) + " минут: " + on(u && u.remind) + "\n" +
    "Сводка утром в " + hhmm(digestAt(u)) + ": " + on(u && u.digest) + "\n" +
    "После пары — куда дальше: " + on(u && u.after_next) + "\n" +
    "Новое расписание и замены: " + on(u && u.notify) + "\n\n" +
    "Нажми на строку, чтобы настроить.";
}

function notifKb(u) {
  const all = notifCount(u) === 4;
  return {
    inline_keyboard: [
      [{ text: "Напоминание: за " + remindMin(u) + " мин · " + (u && u.remind ? "вкл" : "выкл"), callback_data: "remind_open" }],
      [{ text: "Сводка: " + hhmm(digestAt(u)) + " · " + (u && u.digest ? "вкл" : "выкл"), callback_data: "digest_open" }],
      [{ text: "После пары — куда дальше · " + (u && u.after_next ? "вкл" : "выкл"), callback_data: "after" }],
      [{ text: "Новое расписание · " + (u && u.notify ? "вкл" : "выкл"), callback_data: "notify" }],
      [{ text: all ? "Выключить всё" : "Включить всё", callback_data: all ? "notif_off" : "notif_on" }],
      [{ text: "В меню", callback_data: "menu" }],
    ],
  };
}

function presetBtn(label, data, active) {
  return { text: (active ? "• " : "") + label, callback_data: data };
}

function remindPage(u) {
  return "Напоминание\n\n" +
    (u && u.remind ? "Сейчас: за " + remindMin(u) + " минут до пары." : "Сейчас выключено.") + "\n" +
    "Напишу, какая пара, кабинет и время.";
}

function remindKb(u) {
  const on = u && u.remind;
  const cur = remindMin(u);
  return {
    inline_keyboard: [
      REMIND_PRESETS.slice(0, 2).map((m) => presetBtn(m + " мин", "rmin:" + m, on && cur === m)),
      REMIND_PRESETS.slice(2).map((m) => presetBtn(m + " мин", "rmin:" + m, on && cur === m)),
      [{ text: on ? "Выключить напоминания" : "Включить напоминания", callback_data: "rtoggle" }],
      [{ text: "Назад", callback_data: "notif" }],
    ],
  };
}

function digestPage(u) {
  return "Сводка утром\n\n" +
    (u && u.digest ? "Сейчас: " + hhmm(digestAt(u)) + ", включена." : "Сейчас выключена.") + "\n" +
    "Приходит раз в день, когда на сегодня есть пары. Время можно поставить любое, от 5:00 до 12:00.";
}

function digestKb(u) {
  const on = u && u.digest;
  const cur = digestAt(u);
  const row = DIGEST_PRESETS.map((m) => presetBtn(hhmm(m), "dtime:" + m, on && cur === m));
  return {
    inline_keyboard: [
      row.slice(0, 3),
      row.slice(3),
      [{ text: "Своё время", callback_data: "dtime_custom" }],
      [{ text: on ? "Выключить сводку" : "Включить сводку", callback_data: "dtoggle" }],
      [{ text: "Назад", callback_data: "notif" }],
    ],
  };
}

function settingsKb(u) {
  const g = u && u.grp ? u.grp : "не выбрана";
  const n = notifCount(u);
  return {
    inline_keyboard: [
      [{ text: "Открыть расписание", web_app: { url: APP_URL } }],
      [
        { text: "На сегодня", callback_data: "day:today" },
        { text: "На завтра", callback_data: "day:tomorrow" },
      ],
      [{ text: "Экзамены", callback_data: "exams" }],
      [{ text: "Группа: " + g, callback_data: "gp" }],
      [{ text: "Уведомления · " + n + " из 4", callback_data: "notif" }],
      [
        { text: "Поделиться расписанием", callback_data: "share" },
        { text: "Что нового", callback_data: "news" },
      ],
      [
        { text: "Добавить в группу", callback_data: "addgroup" },
        { text: "Написать нам", callback_data: "fb" },
      ],
      [{ text: "Поддержать проект", callback_data: "support" }],
    ],
  };
}

function menuKb() {
  return {
    keyboard: [[{ text: "Меню" }]],
    resize_keyboard: true,
    is_persistent: true,
  };
}

async function pickerKb(env, prefix, ns) {
  const groups = groupsOf(await getSchedule());
  const group = ns === "group";
  if (!prefix) {
    const prefixes = [...new Set(groups.map((g) => String(g).split("-")[0]))]
      .sort((a, b) => a.localeCompare(b, "ru"));
    const rows = [];
    for (let i = 0; i < prefixes.length; i += 4) {
      rows.push(prefixes.slice(i, i + 4).map((p) => ({ text: p, callback_data: (group ? "gdir:" : "g:") + p })));
    }
    return { text: "Выбери направление:", kb: { inline_keyboard: rows } };
  }
  const list = groups.filter((g) => String(g).startsWith(prefix + "-")).sort((a, b) => a.localeCompare(b, "ru"));
  const rows = [];
  for (let i = 0; i < list.length; i += 3) {
    rows.push(list.slice(i, i + 3).map((g) => ({ text: g, callback_data: (group ? "gset:" : "s:") + g })));
  }
  rows.push([{ text: "Назад", callback_data: group ? "gmenu" : "gp" }]);
  return { text: "Группа " + prefix + ", выбери свою:", kb: { inline_keyboard: rows } };
}

function digestText(date, lessons, day, extra) {
  if (!day) return "На сегодня расписания на сайте ещё нет. Как появится, приложение покажет.";
  if (!lessons.length) return "Сегодня пар нет." + (extra ? "\n\n" + extra : "");
  const d = new Date(date + "T12:00:00");
  const head = "Сегодня, " + d.getDate() + " " + MONTHS[d.getMonth()] + ": " +
    lessons.length + " " + plural(lessons.length, "пара", "пары", "пар") + ".";
  const lines = lessons.map((l) =>
    String(l.time || "").split(/[-–]/)[0] + " " + l.subject + (roomOf(l) ? ", каб. " + roomOf(l) : ""));
  return head + "\n" + lines.join("\n") + (extra ? "\n\n" + extra : "");
}

function examLineFor(group, data, date) {
  const e = ((data && data.entries) || []).find((x) => x.group === group && x.date === date);
  if (!e) return "";
  return "Экзамен" + (e.time ? " в " + e.time : "") + ": " + e.subject +
    (e.room ? ", каб. " + e.room : "");
}

/* ---------- группы ---------- */

// Код группы из названия чата. Границы нужны, чтобы «Т-11» не находился
// внутри «СТ-11», а «Ю-11» не совпадал с «Ю-111».
function groupInTitle(code, title) {
  const c = String(code || "").trim();
  if (!c) return false;
  const body = c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("-", "[-\\s]?");
  const re = new RegExp("(^|[^0-9A-Za-zА-Яа-яЁё])" + body + "(?![0-9])", "i");
  return re.test(String(title || ""));
}

async function guessGroupForTitle(env, title) {
  const hits = groupsOf(await getSchedule()).filter((g) => groupInTitle(g, title));
  return hits.length === 1 ? hits[0] : null;
}

function groupAt(g) {
  const n = Number(g && g.digest_at);
  return Number.isFinite(n) && n >= 0 ? n : GROUP_DEFAULT_AT;
}

function getGroupChat(env, chatId) {
  return env.DB.prepare("SELECT * FROM group_chats WHERE chat_id = ?").bind(chatId).first();
}

function deactivateGroup(env, chatId) {
  return env.DB.prepare("UPDATE group_chats SET active = 0 WHERE chat_id = ?").bind(chatId).run();
}

async function ensureGroupChat(env, chat) {
  const lp = localNow();
  await env.DB.prepare(
    "INSERT INTO group_chats (chat_id, title, digest, digest_at, notify, active, created, last_seen) " +
    "VALUES (?, ?, 1, ?, 1, 1, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET " +
    "title = excluded.title, active = 1, last_seen = excluded.last_seen"
  ).bind(chat.id, chat.title || "", GROUP_DEFAULT_AT, lp.date, lp.date).run();
  return getGroupChat(env, chat.id);
}

async function isChatAdmin(env, chatId, userId) {
  if (!chatId || !userId) return false;
  const r = await tg(env, "getChatMember", { chat_id: chatId, user_id: userId });
  const st = r && r.ok && r.result && r.result.status;
  return st === "creator" || st === "administrator";
}

function groupWelcomeText(grp) {
  return "Привет! Я расписание ЧКТ.\n\n" +
    (grp ? "Похоже, это чат группы " + grp + ". " : "") +
    "Каждый день пришлю расписание на сегодня, а если на сайте поменяют пары — сообщу.\n\n" +
    "Настраивать может администратор чата.";
}

function groupSettingsText(g) {
  const on = (v) => (v ? "вкл" : "выкл");
  return "Расписание ЧКТ · " + (g && g.grp ? g.grp : "группа не выбрана") + "\n\n" +
    "Утренняя сводка: " + on(g && g.digest) + ", " + hhmm(groupAt(g)) + "\n" +
    "Новое расписание и замены: " + on(g && g.notify) + "\n\n" +
    "Настраивать может администратор чата.";
}

function groupSettingsKb(g) {
  return {
    inline_keyboard: [
      [
        { text: "Прислать сейчас", callback_data: "gnow" },
        { text: "Время сводки", callback_data: "gtime" },
      ],
      [
        { text: "Сводка: " + (g && g.digest ? "вкл" : "выкл"), callback_data: "gdig" },
        { text: "Изменения: " + (g && g.notify ? "вкл" : "выкл"), callback_data: "gnotify" },
      ],
      [{ text: "Сменить группу", callback_data: "gpick" }],
    ],
  };
}

function groupTimePage(g) {
  return "Сводка утром\n\n" +
    (g && g.digest ? "Сейчас: " + hhmm(groupAt(g)) + ", включена." : "Сейчас выключена.") + "\n" +
    "Приходит раз в день, когда на сегодня есть пары.";
}

function groupTimeKb(g) {
  const on = g && g.digest;
  const cur = groupAt(g);
  const row = DIGEST_PRESETS.map((m) => presetBtn(hhmm(m), "gt:" + m, on && cur === m));
  return {
    inline_keyboard: [
      row.slice(0, 3),
      row.slice(3),
      [{ text: "Назад", callback_data: "gmenu" }],
    ],
  };
}

function groupDayText(date, grp, lessons, day, tomorrow) {
  const when = tomorrow ? "Завтра" : "Сегодня";
  if (!day) return when + " расписания пока нет. Как появится, пришлю.";
  if (!lessons.length) return when + ", " + fmtDay(date) + ", " + grp + ": пар нет.";
  const lines = lessons.map((l) =>
    l.n + ". " + l.time + " " + l.subject + (roomOf(l) ? ", каб. " + roomOf(l) : ""));
  return when + ", " + fmtDay(date) + ", " + grp + ":\n" + lines.join("\n");
}

async function sendGroupDay(env, chatId, grp, offset) {
  const lp = localNow();
  let date = lp.date;
  if (offset) {
    const d = new Date(lp.date + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + offset);
    date = d.toISOString().slice(0, 10);
  }
  const sched = await getSchedule();
  const day = ((sched && sched.days) || []).find((d) => d.date === date) || null;
  const lessons = ((day && day.groups[grp]) || []).filter((l) => l.n > 0);
  await say(env, chatId, groupDayText(date, grp, lessons, day, !!offset), groupAppButton(grp));
}

// Расписание в личку. Вынесено из обработчика кнопок, чтобы то же самое
// работало на слово «расписание» в чате.
async function sendUserDay(env, chatId, offset, share) {
  const u = await getUser(env, chatId);
  if (!u || !u.grp) {
    const p = await pickerKb(env, null);
    await say(env, chatId, "Сначала выбери группу:", p.kb);
    return;
  }

  const lp = localNow();
  let date = lp.date;
  if (offset) {
    const d = new Date(lp.date + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + offset);
    date = d.toISOString().slice(0, 10);
  }
  const sched = await getSchedule();
  const day = ((sched && sched.days) || []).find((d) => d.date === date);
  const lessons = ((day && day.groups[u.grp]) || []).filter((l) => l.n > 0);
  const url = APP_URL + "?g=" + encodeURIComponent(u.grp);
  const lines = lessons.map((l) => l.n + ". " + l.time + " " + l.subject +
    (roomOf(l) ? ", каб. " + roomOf(l) : "")).join("\n");

  let text;
  if (!day) {
    text = (offset ? "На завтра" : "На сегодня") + " расписания пока нет.\n\nПриложение: " + url;
  } else if (!lessons.length) {
    text = (offset ? "Завтра" : "Сегодня") + ", " + fmtDay(date) + ": пар нет.\n\nПриложение: " + url;
  } else if (share) {
    text = "Расписание ЧКТ · " + u.grp + " · сегодня, " + fmtDay(date) + ":\n" +
      lines + "\n\nПриложение: " + url;
  } else {
    text = (offset ? "Завтра" : "Сегодня") + ", " + fmtDay(date) + ", " + u.grp + ":\n" +
      lines + "\n\nПриложение: " + url;
  }
  await say(env, chatId, text, appButton());
}

/* ---------- сообщения ---------- */

async function onMessage(env, msg) {
  const chatId = msg.chat.id;
  await touch(env, chatId);
  const text = (msg.text || "").trim();
  const cmd = (text.split(/\s+/)[0] || "").replace(/@\w+$/i, "").toLowerCase();

  // режим «написать нам»: следующее обычное сообщение уходит в фидбек
  const fbAt = Number(await meta(env, "fb:" + chatId) || 0);
  const isCommand = text.startsWith("/") || cmd === "меню";
  if (fbAt && isCommand) await setMeta(env, "fb:" + chatId, "");
  if (fbAt && !isCommand) {
    await setMeta(env, "fb:" + chatId, "");
    const u = await getUser(env, chatId);
    if (Date.now() - fbAt > 30 * 60 * 1000) {
      await say(env, chatId, "Прошло много времени, отменил. Напиши ещё раз через «Написать нам».", settingsKb(u));
      return;
    }
    if ((await feedbackToday(env, "tg:" + chatId)) >= FEEDBACK_PER_DAY) {
      await say(env, chatId, "Ты уже писал сегодня несколько раз. Попробуй завтра.", settingsKb(u));
      return;
    }
    await saveFeedback(env, "tg:" + chatId, chatId, u && u.grp, text.slice(0, 2000));
    await say(env, chatId, "Спасибо, записал. Если что-то ещё, кнопка «Написать нам» в меню.", settingsKb(u));
    return;
  }

  // режим «своё время сводки»: следующее обычное сообщение — это время
  const digAt = Number(await meta(env, "setdig:" + chatId) || 0);
  if (digAt && isCommand) await setMeta(env, "setdig:" + chatId, "");
  if (digAt && !isCommand) {
    if (Date.now() - digAt > 10 * 60 * 1000) {
      await setMeta(env, "setdig:" + chatId, "");
      await say(env, chatId, "Прошло много времени, отменил. Время сводки можно поменять в уведомлениях.",
        settingsKb(await getUser(env, chatId)));
      return;
    }
    const mins = parseTimeInput(text);
    if (mins === null || mins < 300 || mins > 720) {
      await say(env, chatId, "Не понял. Напиши время как 7:45, от 5:00 до 12:00.", {
        inline_keyboard: [[{ text: "Отмена", callback_data: "dtime_cancel" }]],
      });
      return;
    }
    await setMeta(env, "setdig:" + chatId, "");
    await env.DB.prepare("UPDATE users SET digest_at = ?, digest = 1 WHERE chat_id = ?").bind(mins, chatId).run();
    const fresh = await getUser(env, chatId);
    await say(env, chatId, "Готово: сводка будет приходить в " + hhmm(mins) + ".", notifKb(fresh));
    return;
  }

  if (cmd === "/start") {
    await say(env, chatId, "Кнопка «Меню» теперь внизу.", menuKb());
  }

  // Обычный текст «расписание» (и «пары на завтра») без команд.
  const dOff = plainDay(text);
  if (dOff !== null) {
    await sendUserDay(env, chatId, dOff, false);
    return;
  }

  if (cmd === "/group") {
    const want = text.replace(/^\/group(@\w+)?\s*/i, "").trim();
    if (!want) {
      const p = await pickerKb(env, null);
      await say(env, chatId, p.text, p.kb);
      return;
    }
    const sched = await getSchedule();
    const found = groupsOf(sched).find((g) => normGroup(g) === normGroup(want));
    if (!found) {
      await say(env, chatId, "Не нашёл группу «" + want + "». Выбери кнопкой:", (await pickerKb(env, null)).kb);
      return;
    }
    await env.DB.prepare("UPDATE users SET grp = ? WHERE chat_id = ?").bind(found, chatId).run();
    await say(env, chatId, settingsText(await getUser(env, chatId)), settingsKb(await getUser(env, chatId)));
    return;
  }

  if (cmd === "/notify" || cmd === "/settings" || cmd === "/menu") {
    const u = await getUser(env, chatId);
    await say(env, chatId, settingsText(u), settingsKb(u));
    return;
  }

  if (cmd === "/id") {
    await say(env, chatId, "Твой chat_id: " + chatId);
    return;
  }

  if (cmd === "/экзамены" || cmd === "/exams" || text.toLowerCase() === "экзамены") {
    await sendExams(env, chatId);
    return;
  }

  if (cmd === "/stop") {
    await env.DB.prepare("UPDATE users SET remind = 0, digest = 0, notify = 0, after_next = 0 WHERE chat_id = ?").bind(chatId).run();
    const u = await getUser(env, chatId);
    await say(env, chatId, notifText(u), notifKb(u));
    return;
  }

  if (cmd === "/forget") {
    await env.DB.prepare("DELETE FROM users WHERE chat_id = ?").bind(chatId).run();
    await env.DB.prepare("DELETE FROM digest_sent WHERE chat_id = ?").bind(chatId).run();
    await env.DB.prepare("DELETE FROM reminded WHERE chat_id = ?").bind(chatId).run();
    await env.DB.prepare("DELETE FROM after_sent WHERE chat_id = ?").bind(chatId).run();
    await env.DB.prepare("DELETE FROM announce_sent WHERE chat_id = ?").bind(chatId).run();
    await env.DB.prepare("DELETE FROM app_users WHERE uid = ?").bind("tg:" + chatId).run();
    await env.DB.prepare("DELETE FROM app_visits WHERE uid = ?").bind("tg:" + chatId).run();
    await say(env, chatId, "Удалил твои данные. Если захочешь снова, нажми Start.");
    return;
  }

  if (text.toLowerCase() === "меню") {
    const u = await getUser(env, chatId);
    await say(env, chatId, settingsText(u), settingsKb(u));
    return;
  }

  const u = await getUser(env, chatId);
  if (u && u.grp) {
    await say(env, chatId, settingsText(u), settingsKb(u));
  } else {
    await say(env, chatId, welcomeText(), {
      inline_keyboard: [[
        { text: "Выбрать группу", callback_data: "gp" },
        { text: "Открыть расписание", web_app: { url: APP_URL } },
      ]],
    });
  }
}

async function onCallback(env, cb) {
  await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
  const chatId = cb.message && cb.message.chat ? cb.message.chat.id : (cb.from && cb.from.id);
  if (!chatId) return;
  await touch(env, chatId);
  const data = cb.data || "";

  if (data === "gp" || data.startsWith("g:") || data.startsWith("s:")) {
    if (data.startsWith("s:")) {
      const want = data.slice(2);
      const found = groupsOf(await getSchedule()).find((g) => g === want);
      if (!found) {
        const p = await pickerKb(env, null);
        await say(env, chatId, "Такой группы в расписании нет. Выбери заново:", p.kb);
        return;
      }
      await env.DB.prepare("UPDATE users SET grp = ? WHERE chat_id = ?").bind(found, chatId).run();
      const fresh = await getUser(env, chatId);
      await say(env, chatId, settingsText(fresh), settingsKb(fresh));
      return;
    }
    const p = await pickerKb(env, data === "gp" ? null : data.slice(2));
    await say(env, chatId, p.text, p.kb);
    return;
  }

  if (data === "menu") {
    const u = await getUser(env, chatId);
    await say(env, chatId, settingsText(u), settingsKb(u));
    return;
  }

  if (data === "exams") {
    await sendExams(env, chatId);
    return;
  }

  if (data === "share" || data === "day:today" || data === "day:tomorrow") {
    await sendUserDay(env, chatId, data === "day:tomorrow" ? 1 : 0, data === "share");
    return;
  }

  if (data === "news") {
    const cl = await getChangelog();
    if (!cl || !Array.isArray(cl.entries) || !cl.entries.length) {
      await say(env, chatId, "Не получилось загрузить список изменений. Попробуй позже.");
      return;
    }
    const e = cl.entries.find((x) => x.v === cl.current) || cl.entries[0];
    const text = "Что нового · " + e.v + (e.date ? " · " + fmtDay(e.date) : "") + "\n\n" +
      (e.items || []).map((i) => "• " + i).join("\n");
    await say(env, chatId, text, appButton());
    return;
  }

  if (data === "fb") {
    await setMeta(env, "fb:" + chatId, String(Date.now()));
    await say(env, chatId, FEEDBACK_ASK, {
      inline_keyboard: [[{ text: "Отмена", callback_data: "fb_cancel" }]],
    });
    return;
  }

  if (data === "support") {
    await say(env, chatId,
      "Расписание делаю сам, приложение бесплатное и без рекламы. " +
      "Если хочется отблагодарить, вот ссылка, сумма любая.",
      { inline_keyboard: [[{ text: "Перевести в Т-Банке", url: SUPPORT_URL }]] });
    return;
  }

  if (data === "addgroup") {
    const bu = await botUsername(env);
    const url = bu ? "https://t.me/" + bu + "?startgroup=true" : "";
    await say(env, chatId,
      url
        ? "Добавь меня в чат группы, и расписание будет приходить туда. Если код группы есть в названии чата, я подставлю его сам, иначе попрошу выбрать."
        : "Не смог узнать свою ссылку. Попробуй ещё раз позже.",
      url ? { inline_keyboard: [[{ text: "Добавить в группу", url }]] } : undefined);
    return;
  }

  if (data === "fb_cancel") {
    await setMeta(env, "fb:" + chatId, "");
    const u = await getUser(env, chatId);
    await say(env, chatId, settingsText(u), settingsKb(u));
    return;
  }

  if (data === "notif") {
    const u = await getUser(env, chatId);
    if (!u) return;
    await say(env, chatId, notifText(u), notifKb(u));
    return;
  }

  if (data === "notif_on" || data === "notif_off") {
    const on = data === "notif_on" ? 1 : 0;
    await env.DB.prepare("UPDATE users SET remind = ?, digest = ?, notify = ?, after_next = ? WHERE chat_id = ?")
      .bind(on, on, on, on, chatId).run();
    const fresh = await getUser(env, chatId);
    await editOrSay(env, chatId, cb, notifText(fresh), notifKb(fresh));
    return;
  }

  // «remind» и «digest» открывают настройку: старые сообщения с этими
  // callback-ами всё ещё висят в чатах, поэтому они должны работать.
  if (data === "remind" || data === "remind_open") {
    const u = await getUser(env, chatId);
    if (!u) return;
    await say(env, chatId, remindPage(u), remindKb(u));
    return;
  }

  if (data === "digest" || data === "digest_open") {
    const u = await getUser(env, chatId);
    if (!u) return;
    await say(env, chatId, digestPage(u), digestKb(u));
    return;
  }

  if (data === "rtoggle" || data === "dtoggle") {
    const u = await getUser(env, chatId);
    if (!u) return;
    const field = data === "rtoggle" ? "remind" : "digest";
    await env.DB.prepare("UPDATE users SET " + field + " = ? WHERE chat_id = ?").bind(u[field] ? 0 : 1, chatId).run();
    const fresh = await getUser(env, chatId);
    if (data === "rtoggle") await editOrSay(env, chatId, cb, remindPage(fresh), remindKb(fresh));
    else await editOrSay(env, chatId, cb, digestPage(fresh), digestKb(fresh));
    return;
  }

  if (data.startsWith("rmin:")) {
    const m = Number(data.slice(5));
    if (!REMIND_PRESETS.includes(m)) return;
    await env.DB.prepare("UPDATE users SET remind_min = ?, remind = 1 WHERE chat_id = ?").bind(m, chatId).run();
    const fresh = await getUser(env, chatId);
    await editOrSay(env, chatId, cb, remindPage(fresh), remindKb(fresh));
    return;
  }

  if (data.startsWith("dtime:")) {
    const m = Number(data.slice(6));
    if (!DIGEST_PRESETS.includes(m)) return;
    await env.DB.prepare("UPDATE users SET digest_at = ?, digest = 1 WHERE chat_id = ?").bind(m, chatId).run();
    const fresh = await getUser(env, chatId);
    await editOrSay(env, chatId, cb, digestPage(fresh), digestKb(fresh));
    return;
  }

  if (data === "dtime_custom") {
    await setMeta(env, "setdig:" + chatId, String(Date.now()));
    await editOrSay(env, chatId, cb,
      "Напиши время сводки одним сообщением, например 7:45. Подойдёт любое от 5:00 до 12:00.",
      { inline_keyboard: [[{ text: "Отмена", callback_data: "dtime_cancel" }]] });
    return;
  }

  if (data === "dtime_cancel") {
    await setMeta(env, "setdig:" + chatId, "");
    const fresh = await getUser(env, chatId);
    if (!fresh) return;
    await editOrSay(env, chatId, cb, digestPage(fresh), digestKb(fresh));
    return;
  }

  if (data === "after" || data === "notify") {
    const u = await getUser(env, chatId);
    if (!u) return;
    const field = data === "after" ? "after_next" : "notify";
    await env.DB.prepare("UPDATE users SET " + field + " = ? WHERE chat_id = ?").bind(u[field] ? 0 : 1, chatId).run();
    const fresh = await getUser(env, chatId);
    await editOrSay(env, chatId, cb, notifText(fresh), notifKb(fresh));
    return;
  }
}

/* ---------- группы: добавление, команды и настройки ---------- */

async function onMembership(env, m) {
  const chat = m && m.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) return;

  const status = m.new_chat_member && m.new_chat_member.status;
  const old = m.old_chat_member && m.old_chat_member.status;
  const wasIn = old === "member" || old === "administrator" || old === "restricted";

  if (status !== "member" && status !== "administrator") {
    await deactivateGroup(env, chat.id);
    return;
  }

  const existing = await getGroupChat(env, chat.id);
  if (existing) {
    // Повышение до админа или снятие ограничения не повод здороваться заново.
    if (wasIn) {
      await env.DB.prepare("UPDATE group_chats SET title = ?, active = 1, last_seen = ? WHERE chat_id = ?")
        .bind(chat.title || "", localNow().date, chat.id).run();
      return;
    }
    // Повторное добавление: включаем чат условным UPDATE. Если параллельный
    // апдейт уже это сделал, второй раз не здороваемся.
    const on = await env.DB.prepare(
      "UPDATE group_chats SET active = 1, title = ?, last_seen = ? WHERE chat_id = ? AND active = 0"
    ).bind(chat.title || "", localNow().date, chat.id).run();
    if (!on || !on.meta || !on.meta.changes) return;
    if (existing.grp) {
      await say(env, chat.id,
        "Я снова в чате. Расписание для " + existing.grp + " будет приходить как раньше.",
        groupSettingsKb(existing));
    } else {
      const p = await pickerKb(env, null, "group");
      await say(env, chat.id, groupWelcomeText("") + "\n\n" + p.text, p.kb);
    }
    return;
  }

  // Строки может не быть, если бот уже был в чате до появления таблицы.
  if (wasIn) {
    await ensureGroupChat(env, chat);
    return;
  }

  const guess = await guessGroupForTitle(env, chat.title);
  // INSERT OR IGNORE вместо ensureGroupChat: кто первый вставил строку,
  // тот и здоровается. Второй апдейт про то же добавление молча выходит,
  // иначе в чат приходят два одинаковых приветствия.
  const lp = localNow();
  const ins = await env.DB.prepare(
    "INSERT OR IGNORE INTO group_chats (chat_id, title, digest, digest_at, notify, active, created, last_seen) " +
    "VALUES (?, ?, 1, ?, 1, 1, ?, ?)"
  ).bind(chat.id, chat.title || "", GROUP_DEFAULT_AT, lp.date, lp.date).run();
  if (!ins || !ins.meta || !ins.meta.changes) return;

  if (guess) {
    await env.DB.prepare("UPDATE group_chats SET grp = ? WHERE chat_id = ?").bind(guess, chat.id).run();
    await say(env, chat.id,
      groupWelcomeText(guess) + "\n\nЕсли это не так, нажми «Другая группа».",
      {
        inline_keyboard: [[
          { text: "Всё верно", callback_data: "gmenu" },
          { text: "Другая группа", callback_data: "gpick" },
        ]],
      });
    return;
  }

  const p = await pickerKb(env, null, "group");
  await say(env, chat.id, groupWelcomeText("") + "\n\n" + p.text, p.kb);
}

async function onGroupMessage(env, msg) {
  const chat = msg && msg.chat;
  if (!chat || (chat.type !== "group" && chat.type !== "supergroup")) return;

  const text = String(msg.text || "").trim();
  if (!text) return;

  let g = await getGroupChat(env, chat.id);
  if (!g) g = await ensureGroupChat(env, chat);

  const lp = localNow();
  await env.DB.prepare("UPDATE group_chats SET title = ?, last_seen = ? WHERE chat_id = ?")
    .bind(chat.title || "", lp.date, chat.id).run();

  const first = text.split(/\s+/)[0] || "";
  const cmd = first.replace(/@\w+$/i, "").toLowerCase();
  const arg = text.split(/\s+/).slice(1).join(" ").trim();

  // Ссылка «добавить в группу» умеет передавать группу: /start Ю-11.
  if (cmd === "/start" && arg) {
    const want = groupsOf(await getSchedule()).find((x) => normGroup(x) === normGroup(arg));
    if (want) {
      await env.DB.prepare("UPDATE group_chats SET grp = ? WHERE chat_id = ?").bind(want, chat.id).run();
      g = await getGroupChat(env, chat.id);
    }
  }

  // Слово «расписание» в чате присылает расписание на сегодня в любое время.
  // Не чаще раза в минуту на чат, иначе в разговоре бот будет спамить.
  const dayOffset = plainDay(text);
  if (dayOffset !== null) {
    if (!g.grp) {
      const p = await pickerKb(env, null, "group");
      await say(env, chat.id, "Сначала выбери группу:\n\n" + p.text, p.kb);
      return;
    }
    const floodKey = "word:" + chat.id;
    const last = Number(await meta(env, floodKey) || 0);
    if (Date.now() - last < 60 * 1000) return;
    await setMeta(env, floodKey, String(Date.now()));
    await sendGroupDay(env, chat.id, g.grp, dayOffset);
    return;
  }

  if (cmd === "/start" || cmd === "/help" || cmd === "/меню" || cmd === "/menu") {
    if (g.grp) {
      await say(env, chat.id, groupSettingsText(g), groupSettingsKb(g));
    } else {
      const p = await pickerKb(env, null, "group");
      await say(env, chat.id, groupWelcomeText("") + "\n\n" + p.text, p.kb);
    }
    return;
  }

  if (cmd === "/group" || cmd === "/settings" || cmd === "/настройки") {
    if (g.grp) {
      await say(env, chat.id, groupSettingsText(g), groupSettingsKb(g));
    } else {
      const p = await pickerKb(env, null, "group");
      await say(env, chat.id, p.text, p.kb);
    }
    return;
  }

  const today = cmd === "/сегодня" || cmd === "/today";
  const tomorrow = cmd === "/завтра" || cmd === "/tomorrow";
  if (today || tomorrow) {
    if (!g.grp) {
      const p = await pickerKb(env, null, "group");
      await say(env, chat.id, "Сначала выбери группу:\n\n" + p.text, p.kb);
      return;
    }
    await sendGroupDay(env, chat.id, g.grp, tomorrow ? 1 : 0);
  }
}

async function onGroupCallback(env, cb) {
  const chat = cb.message && cb.message.chat;
  if (!chat) return;
  const chatId = chat.id;
  const data = cb.data || "";
  const needsAdmin = data.startsWith("gset:") || data.startsWith("gt:") ||
    data === "gdig" || data === "gnotify" || data === "gnow";

  if (needsAdmin && !(await isChatAdmin(env, chatId, cb.from && cb.from.id))) {
    await tg(env, "answerCallbackQuery", {
      callback_query_id: cb.id,
      text: "Настраивать может администратор чата",
      show_alert: true,
    });
    return;
  }
  await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });

  let g = await getGroupChat(env, chatId);
  if (!g) g = await ensureGroupChat(env, chat);

  if (data === "gmenu") {
    await editOrSay(env, chatId, cb, groupSettingsText(g), groupSettingsKb(g));
    return;
  }

  if (data === "gpick") {
    const p = await pickerKb(env, null, "group");
    await say(env, chatId, p.text, p.kb);
    return;
  }

  if (data.startsWith("gdir:")) {
    const p = await pickerKb(env, data.slice(5), "group");
    await say(env, chatId, p.text, p.kb);
    return;
  }

  if (data.startsWith("gset:")) {
    const want = data.slice(5);
    const found = groupsOf(await getSchedule()).find((x) => x === want);
    if (!found) {
      const p = await pickerKb(env, null, "group");
      await say(env, chatId, "Такой группы в расписании нет. Выбери заново:\n\n" + p.text, p.kb);
      return;
    }
    await env.DB.prepare("UPDATE group_chats SET grp = ? WHERE chat_id = ?").bind(found, chatId).run();
    g = await getGroupChat(env, chatId);
    await editOrSay(env, chatId, cb, "Готово: " + found + ".\n\n" + groupSettingsText(g), groupSettingsKb(g));
    return;
  }

  if (data === "gtime") {
    await editOrSay(env, chatId, cb, groupTimePage(g), groupTimeKb(g));
    return;
  }

  if (data.startsWith("gt:")) {
    const m = Number(data.slice(3));
    if (!DIGEST_PRESETS.includes(m)) return;
    await env.DB.prepare("UPDATE group_chats SET digest_at = ?, digest = 1 WHERE chat_id = ?").bind(m, chatId).run();
    g = await getGroupChat(env, chatId);
    await editOrSay(env, chatId, cb, groupTimePage(g), groupTimeKb(g));
    return;
  }

  if (data === "gdig" || data === "gnotify") {
    const field = data === "gdig" ? "digest" : "notify";
    await env.DB.prepare("UPDATE group_chats SET " + field + " = ? WHERE chat_id = ?").bind(g[field] ? 0 : 1, chatId).run();
    g = await getGroupChat(env, chatId);
    await editOrSay(env, chatId, cb, groupSettingsText(g), groupSettingsKb(g));
    return;
  }

  if (data === "gnow") {
    if (!g.grp) {
      const p = await pickerKb(env, null, "group");
      await say(env, chatId, "Сначала выбери группу:\n\n" + p.text, p.kb);
      return;
    }
    await sendGroupDay(env, chatId, g.grp, 0);
  }
}

/* ---------- крон: уведомление о новом расписании ---------- */

// Хеши версий расписания, которые воркер уже видел. Нужны, потому что после
// публикации Pages и кэш Cloudflare могут отдать старый файл: снимок откатится
// назад, а когда вернётся свежий — изменение «появится» второй раз.
const SEEN_MAX = 12;

async function knownHashes(env) {
  const raw = await meta(env, "days_seen");
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((h) => typeof h === "string") : [];
  } catch (e) {
    return [];
  }
}

async function rememberHash(env, h) {
  const list = await knownHashes(env);
  if (list.includes(h)) return;
  list.push(h);
  await setMeta(env, "days_seen", JSON.stringify(list.slice(-SEEN_MAX)));
}

// Номера уже поставленных в очередь рассылок. Номер считается по содержимому
// изменений, поэтому одинаковое изменение не уйдёт второй раз даже после
// пересборки снимка.
async function announcedIds(env) {
  const raw = await meta(env, "announced_ids");
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch (e) {
    return [];
  }
}

async function queueChange(env, entries, lp) {
  if (await meta(env, "announce_queue")) return false;
  const id = "chg:" + (await sha256(JSON.stringify(entries)));
  const done = await announcedIds(env);
  if (done.includes(id)) return false;

  await setMeta(env, "announce_queue", JSON.stringify({
    id,
    at: lp.date + " " + lp.hhmm,
    entries,
    groups: affectedGroups(entries),
    sent: 0,
  }));
  done.push(id);
  await setMeta(env, "announced_ids", JSON.stringify(done.slice(-20)));
  await setMeta(env, "last_schedule_change", lp.date + " " + lp.hhmm);
  return true;
}

// Отметки рассылки одной пачкой: по одному запросу на получателя — это
// ещё столько же подзапросов, сколько самих сообщений, а их всего 50.
function markSentMany(env, ids, id) {
  if (!ids.length) return Promise.resolve();
  const values = ids.map(() => "(?, ?)").join(",");
  const binds = [];
  for (const chatId of ids) binds.push(chatId, id);
  return env.DB.prepare("INSERT OR IGNORE INTO announce_sent (chat_id, announce_id) VALUES " + values)
    .bind(...binds).run();
}

async function watchSchedule(env, sched, lp) {
  const days = (sched && sched.days) || [];
  if (!days.length) return;

  const json = JSON.stringify(days);
  const prev = await meta(env, "days_snapshot");

  // Снимок, который уже лежит в базе, по определению видели. Без этого после
  // деплоя или пересборки откат кэша к старому файлу и возврат свежего снова
  // выглядел бы как новое изменение.
  if (prev) await rememberHash(env, await sha256(prev));

  if (prev === json) return;

  const h = await sha256(json);
  const seen = await knownHashes(env);

  // Эту версию уже видели: скорее всего, кэш отдал старый файл после нового.
  // Возвращаем снимок в актуальное состояние и молчим.
  if (seen.includes(h)) {
    await setMeta(env, "days_snapshot", json);
    return;
  }

  await setMeta(env, "days_snapshot", json);
  await rememberHash(env, h);

  let oldDays = null;
  try { oldDays = JSON.parse(prev); } catch (e) {}
  if (!Array.isArray(oldDays)) return;

  const entries = diffDays(oldDays, days).filter((e) => e.date >= lp.date);
  if (!entries.length) return;

  await queueChange(env, entries, lp);
}

async function runAnnounce(env, raw, budget) {
  if (!raw || budget.n <= 0) return 0;

  let q = null;
  try { q = JSON.parse(raw); } catch (e) {}
  if (!q || !q.id || !Array.isArray(q.groups) || !q.groups.length) {
    await setMeta(env, "announce_queue", "");
    return 0;
  }

  const marks = q.groups.map(() => "?").join(",");
  const due = (await env.DB.prepare(
    "SELECT u.chat_id, u.grp FROM users u WHERE u.notify = 1 AND u.grp IN (" + marks + ") " +
    "AND NOT EXISTS (SELECT 1 FROM announce_sent a WHERE a.chat_id = u.chat_id AND a.announce_id = ?) " +
    "ORDER BY u.chat_id LIMIT 20"
  ).bind(...q.groups, q.id).all()).results;

  const cache = new Map();
  let sent = 0;
  const marked = [];
  for (const u of due) {
    let texts = cache.get(u.grp);
    if (!texts) {
      texts = buildMessages(q.entries || [], u.grp);
      cache.set(u.grp, texts);
    }
    if (!texts.length) {
      marked.push(u.chat_id);
      continue;
    }
    // Человеку уходит весь набор или ничего: половина сообщений хуже,
    // чем повтор целого набора в следующий запуск.
    if (texts.length > budget.n) break;
    budget.n -= texts.length;

    let ok = true;
    for (const t of texts) {
      const r = await say(env, u.chat_id, t, appButton());
      if (r && r.ok) continue;
      const code = r && r.error_code;
      if (code === 400 || code === 403) continue; // заблокировал бота, повторять бессмысленно
      ok = false;
      break;
    }
    if (!ok) break;
    marked.push(u.chat_id);
    sent++;
    if (marked.length >= CLAIM_CHUNK) await markSentMany(env, marked.splice(0), q.id);
  }
  await markSentMany(env, marked.splice(0), q.id);

  // Те же изменения уходят в чаты групп. Их немного, поэтому лимит отдельный,
  // а отметки пишем одной пачкой, чтобы не тратить подзапросы.
  const gdue = (await env.DB.prepare(
    "SELECT chat_id, grp FROM group_chats WHERE active = 1 AND notify = 1 AND grp IN (" + marks + ") " +
    "AND NOT EXISTS (SELECT 1 FROM announce_sent a WHERE a.chat_id = group_chats.chat_id AND a.announce_id = ?) " +
    "ORDER BY chat_id LIMIT 5"
  ).bind(...q.groups, q.id).all()).results;

  let gsent = 0;
  const gmarks = [];
  for (const g of gdue) {
    let texts = cache.get(g.grp);
    if (!texts) {
      texts = buildMessages(q.entries || [], g.grp);
      cache.set(g.grp, texts);
    }
    if (!texts.length) {
      gmarks.push(g.chat_id);
      continue;
    }
    if (texts.length > budget.n) break;
    budget.n -= texts.length;

    let ok = true;
    for (const t of texts) {
      const r = await say(env, g.chat_id, t, groupAppButton(g.grp));
      if (r && r.ok) continue;
      const code = r && r.error_code;
      if (code === 400 || code === 403) {
        await deactivateGroup(env, g.chat_id);
        continue;
      }
      ok = false;
      break;
    }
    if (!ok) break;
    gmarks.push(g.chat_id);
    gsent++;
  }
  await markSentMany(env, gmarks, q.id);

  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM users u WHERE u.notify = 1 AND u.grp IN (" + marks + ") " +
    "AND NOT EXISTS (SELECT 1 FROM announce_sent a WHERE a.chat_id = u.chat_id AND a.announce_id = ?)"
  ).bind(...q.groups, q.id).first();
  const gleft = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM group_chats WHERE active = 1 AND notify = 1 AND grp IN (" + marks + ") " +
    "AND NOT EXISTS (SELECT 1 FROM announce_sent a WHERE a.chat_id = group_chats.chat_id AND a.announce_id = ?)"
  ).bind(...q.groups, q.id).first();

  q.sent = (q.sent || 0) + sent + gsent;
  if ((!left || !Number(left.n)) && (!gleft || !Number(gleft.n))) {
    await setMeta(env, "announce_queue", "");
    await setMeta(env, "last_announce", q.at + ", групп " + q.groups.length + ", отправлено " + q.sent);
  } else {
    await setMeta(env, "announce_queue", JSON.stringify(q));
  }
  return sent + gsent;
}

/* ---------- крон: рассылка релиза ---------- */

async function queueRelease(env, version) {
  const cl = await getChangelog();
  if (!cl || !Array.isArray(cl.entries) || !cl.entries.length) {
    return { ok: false, error: "нет changelog" };
  }
  const v = version || cl.current;
  const e = cl.entries.find((x) => x.v === v);
  if (!e) return { ok: false, error: "нет версии " + v };
  if (await meta(env, "release_sent:" + v)) return { ok: true, skipped: true, version: v };
  if (await meta(env, "release_queue")) return { ok: false, error: "рассылка уже идёт" };

  const lp = localNow();
  const text = "Что нового · " + v + "\n\n" + (e.items || []).map((i) => "• " + i).join("\n");
  const totalRow = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE notify = 1").first();
  await setMeta(env, "release_queue", JSON.stringify({
    id: "release:" + v, v, at: lp.date + " " + lp.hhmm, text, sent: 0,
    total: totalRow ? Number(totalRow.n || 0) : 0,
  }));
  return { ok: true, queued: true, version: v };
}

async function runRelease(env, raw, budget) {
  if (!raw || budget.n <= 0) return 0;

  let q = null;
  try { q = JSON.parse(raw); } catch (e) {}
  if (!q || !q.id || !q.text) {
    await setMeta(env, "release_queue", "");
    return 0;
  }

  const due = (await env.DB.prepare(
    "SELECT chat_id FROM users u WHERE u.notify = 1 " +
    "AND NOT EXISTS (SELECT 1 FROM announce_sent a WHERE a.chat_id = u.chat_id AND a.announce_id = ?) " +
    "ORDER BY chat_id LIMIT 25"
  ).bind(q.id).all()).results;

  let sent = 0;
  const marked = [];
  for (const u of due) {
    if (budget.n <= 0) break;
    const r = await say(env, u.chat_id, q.text, appButton());
    budget.n--;
    if (r && r.ok) {
      marked.push(u.chat_id);
      sent++;
    } else if (r && (r.error_code === 400 || r.error_code === 403)) {
      marked.push(u.chat_id);
    } else break;
    if (marked.length >= CLAIM_CHUNK) {
      await markSentMany(env, marked.splice(0), q.id);
    }
  }
  await markSentMany(env, marked, q.id);

  const left = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM users u WHERE u.notify = 1 " +
    "AND NOT EXISTS (SELECT 1 FROM announce_sent a WHERE a.chat_id = u.chat_id AND a.announce_id = ?)"
  ).bind(q.id).first();

  q.sent = (q.sent || 0) + sent;
  if (!left || !Number(left.n)) {
    await setMeta(env, "release_queue", "");
    await setMeta(env, "release_sent:" + q.v, String(q.sent));
    await setMeta(env, "last_release", q.v + ", " + q.at + ", отправлено " + q.sent);
  } else {
    await setMeta(env, "release_queue", JSON.stringify(q));
  }
  return sent;
}

/* ---------- крон: ручная рассылка и вебхук ---------- */

async function queueBroadcast(env, text, audience) {
  const t = String(text || "").trim();
  if (t.length < 2) return { ok: false, error: "Пустой текст." };
  if (t.length > 3500) return { ok: false, error: "Длиннее 3500 символов Телеграм не пропустит." };
  if (await meta(env, "broadcast_queue")) return { ok: false, error: "Уже идёт другая рассылка." };

  const lp = localNow();
  const aud = audience === "all" ? "all" : "group";
  const cond = aud === "all" ? "" : " WHERE grp IS NOT NULL AND notify = 1";
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM users" + cond).first();
  const total = row ? Number(row.n || 0) : 0;
  if (!total) return { ok: false, error: "Некому отправлять." };

  await setMeta(env, "broadcast_queue", JSON.stringify({
    id: "msg:" + (await sha256(t + "|" + aud)),
    text: t,
    audience: aud,
    at: lp.date + " " + lp.hhmm,
    sent: 0,
    total,
  }));
  return { ok: true, total };
}

async function runBroadcast(env, raw, budget) {
  if (!raw || budget.n <= 0) return 0;

  let q = null;
  try { q = JSON.parse(raw); } catch (e) {}
  if (!q || !q.id || !q.text) {
    await setMeta(env, "broadcast_queue", "");
    return 0;
  }

  const cond = q.audience === "all" ? "" : " AND u.grp IS NOT NULL AND u.notify = 1";
  const base =
    "FROM users u WHERE NOT EXISTS (SELECT 1 FROM announce_sent a " +
    "WHERE a.chat_id = u.chat_id AND a.announce_id = ?)" + cond;

  const due = (await env.DB.prepare(
    "SELECT u.chat_id " + base + " ORDER BY u.chat_id LIMIT 25"
  ).bind(q.id).all()).results;

  let sent = 0;
  const marked = [];
  for (const u of due) {
    if (budget.n <= 0) break;
    const r = await say(env, u.chat_id, q.text, appButton());
    budget.n--;
    if (r && r.ok) {
      marked.push(u.chat_id);
      sent++;
    } else if (r && (r.error_code === 400 || r.error_code === 403)) {
      marked.push(u.chat_id);
    } else break;
    if (marked.length >= CLAIM_CHUNK) {
      await markSentMany(env, marked.splice(0), q.id);
    }
  }
  await markSentMany(env, marked, q.id);

  const left = await env.DB.prepare("SELECT COUNT(*) AS n " + base).bind(q.id).first();
  q.sent = (q.sent || 0) + sent;
  if (!left || !Number(left.n)) {
    await setMeta(env, "broadcast_queue", "");
    await setMeta(env, "last_broadcast", q.at + ", отправлено " + q.sent + " из " + q.total);
  } else {
    await setMeta(env, "broadcast_queue", JSON.stringify(q));
  }
  return sent;
}

async function sendToAdmin(env, text) {
  const row = await meta(env, "admin_chat");
  const chatId = Number(String(row || "").trim());
  if (!chatId) return { ok: false, error: "Сначала укажи свой chat_id." };
  const r = await say(env, chatId, text, appButton());
  return { ok: !!(r && r.ok), error: r && r.description };
}

// Имя бота нужно для ссылки «добавить в группу». setup кладёт его в meta,
// но если меты нет, спросим у Телеграма один раз и запомним.
async function botUsername(env) {
  let u = await meta(env, "bot_username");
  if (u) return u;
  const r = await tg(env, "getMe", {});
  if (r && r.ok && r.result && r.result.username) {
    u = r.result.username;
    await setMeta(env, "bot_username", u);
  }
  return u || "";
}

// Вебхук лечит себя сам: если Телеграм жалуется или адрес не тот,
// ставим заново с нашим секретом. Раз в пять минут, чтобы не зря дёргать API.
async function ensureWebhook(env) {
  const last = Number(await meta(env, "webhook_checked") || 0);
  if (Date.now() - last < 5 * 60 * 1000) return;

  const info = await tg(env, "getWebhookInfo", {});
  if (!info || !info.ok || !info.result) {
    await setMeta(env, "last_webhook", "не смог узнать: " + ((info && info.description) || "нет ответа"));
    await setMeta(env, "webhook_checked", String(Date.now()));
    return;
  }
  const r = info.result;
  await setMeta(env, "last_webhook",
    (r.url || "адреса нет") + " · в очереди " + Number(r.pending_update_count || 0) +
    (r.last_error_message ? " · " + r.last_error_message : ""));

  const base = ((await meta(env, "base_url")) || SELF_FALLBACK).replace(/\/+$/, "");
  const want = base + "/";
  const allowed = Array.isArray(r.allowed_updates) ? r.allowed_updates : [];
  const missing = allowed.length > 0 && !allowed.includes("my_chat_member");
  if (env.WEBHOOK_SECRET && (r.url !== want || r.last_error_message || missing)) {
    const fix = await tg(env, "setWebhook", {
      url: want,
      secret_token: env.WEBHOOK_SECRET,
      allowed_updates: ["message", "callback_query", "my_chat_member"],
    });
    const lp = localNow();
    await setMeta(env, "last_webhook_fix",
      lp.date + " " + lp.hhmm + (fix && fix.ok ? " починил" : " не вышло: " + ((fix && fix.description) || "?")));
  }
  await setMeta(env, "webhook_checked", String(Date.now()));
}


/* ---------- крон: напоминания и сводка ---------- */

// Утренняя сводка в чаты групп. Окно десять минут, как у людей: если
// в минуту не влезли в SEND_LIMIT, остаток уйдёт следующим запуском.
async function runGroupDigest(env, day, lp, limit, examData) {
  if (!day || limit <= 0) return 0;

  const due = (await env.DB.prepare(
    "SELECT chat_id, grp FROM group_chats WHERE active = 1 AND digest = 1 AND grp IS NOT NULL " +
    "AND COALESCE(digest_at, ?) > ? AND COALESCE(digest_at, ?) <= ? " +
    "AND NOT EXISTS (SELECT 1 FROM digest_sent d WHERE d.chat_id = group_chats.chat_id AND d.day = ?) " +
    "ORDER BY chat_id LIMIT 10"
  ).bind(GROUP_DEFAULT_AT, lp.minutes - 10, GROUP_DEFAULT_AT, lp.minutes, lp.date).all()).results;
  if (!due.length) return 0;

  const batchDue = due.slice(0, Math.max(0, limit - 1));
  const claimed = new Set(
    (await claimRows(env, "digest_sent", ["chat_id", "day"],
      batchDue.map((g) => [g.chat_id, lp.date]), "chat_id"))
      .map((r) => r.chat_id)
  );
  if (!claimed.size) return 0;

  const exams = examData || await getExams();
  let sent = 0;
  let stop = false;
  for (const g of batchDue) {
    if (stop || !claimed.has(g.chat_id)) continue;
    const lessons = (day.groups[g.grp] || []).filter((l) => l.n > 0);
    const notes = [];
    const todayExam = examLineFor(g.grp, exams, lp.date);
    if (todayExam) notes.push(todayExam);
    const tomorrowExam = examLineFor(g.grp, exams, isoDaysAgo(-1));
    if (tomorrowExam) notes.push("Завтра " + tomorrowExam);
    const text = "Расписание · " + g.grp + "\n\n" + digestText(lp.date, lessons, day, notes.join("\n"));
    const r = await say(env, g.chat_id, text, groupAppButton(g.grp));
    if (r && r.ok) {
      sent++;
    } else if (r && (r.error_code === 400 || r.error_code === 403)) {
      await deactivateGroup(env, g.chat_id);
    } else {
      // Телеграм просит подождать: снимаем отметки, чтобы сводка пришла
      // следующим запуском, и больше в этом запуске не шлём.
      for (const rest of batchDue) {
        if (claimed.has(rest.chat_id)) {
          await dropRow(env, "digest_sent", ["chat_id", "day"], [rest.chat_id, lp.date]);
        }
      }
      stop = true;
    }
  }
  if (sent) {
    await setMeta(env, "last_group_digest", lp.date + " " + lp.hhmm + ", групп " + sent);
  }
  return sent;
}

// Ночью раз в сутки убираем старые отметки: без этого таблицы растут
// и выборка «что уже отправлено» каждый раз читает всё больше строк.
async function pruneOld(env) {
  const before = isoDaysAgo(PRUNE_DAYS);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM reminded WHERE day < ?").bind(before),
    env.DB.prepare("DELETE FROM after_sent WHERE day < ?").bind(before),
    env.DB.prepare("DELETE FROM digest_sent WHERE day < ?").bind(before),
    env.DB.prepare("DELETE FROM updates_seen WHERE at < ?").bind(before),
  ]);
}

async function runCron(env) {
  const lp = localNow();
  await ensureWebhook(env);
  // Проверяем раньше расписания: если автосборка замолчала совсем, это не
  // должно зависеть от того, удалось ли воркеру скачать schedule.json.
  try { await checkSourceSilence(env); } catch (e) {}
  const sched = await getSchedule();
  if (!sched) {
    await setMeta(env, "last_cron", lp.date + " " + lp.hhmm + " нет расписания");
    return;
  }
  if (lp.minutes >= 185 && lp.minutes < 190) await pruneOld(env);

  const day = (sched.days || []).find((d) => d.date === lp.date) || null;
  await watchSchedule(env, sched, lp);
  const rows = (await env.DB.prepare(
    "SELECT chat_id, grp, remind, digest, notify, after_next, digest_at, remind_min FROM users " +
    "WHERE grp IS NOT NULL AND (remind = 1 OR after_next = 1)"
  ).all()).results;
  // Очереди читаем одним запросом и делим общий бюджет отправок между ними.
  const queues = await metaMany(env, ["release_queue", "broadcast_queue", "announce_queue"]);
  // Бюджет объектом: функции-рассылки тратят его на каждую попытку отправки,
  // включая неудачные, иначе счётчик врёт при ошибках Телеграма.
  const budget = { n: SEND_LIMIT };
  const relSent = await runRelease(env, queues.release_queue || "", budget);
  const bcSent = await runBroadcast(env, queues.broadcast_queue || "", budget);
  const anSent = await runAnnounce(env, queues.announce_queue || "", budget);
  let sent = relSent + bcSent + anSent;
  let examData = null;

  if (day && lp.minutes >= 420 && lp.minutes <= 1230) {
    const doneRows = (await env.DB.prepare("SELECT chat_id, n FROM reminded WHERE day = ?").bind(lp.date).all()).results;
    const done = new Set(doneRows.map((r) => r.chat_id + ":" + r.n));
    const due = [];
    for (const u of rows) {
      if (!u.remind) continue;
      const limit = remindMin(u);
      const lessons = day.groups[u.grp] || [];
      for (const l of lessons) {
        if (!l.n || l.n <= 0) continue;
        const r = parseRange(l.time);
        if (!r) continue;
        const left = r.start - lp.minutes;
        if (left <= 0 || left > limit) continue;
        if (done.has(u.chat_id + ":" + l.n)) continue;
        // Если человек включил подсказку после пары и перемена короткая,
        // она и будет напоминанием: второе сообщение только мешает.
        const prev = prevEnd(lessons, l);
        if (u.after_next && prev !== null && r.start - prev < limit + AFTER_WINDOW) continue;
        due.push({ u, l, left });
      }
    }
    due.sort((a, b) => a.left - b.left);

    // Отправляем пачками: сначала ставим отметку, потом шлём. Если запуск
    // оборвётся, повтора не будет, а неотправленное подхватит следующая минута.
    while (due.length && budget.n > 0) {
      const take = Math.min(CLAIM_CHUNK, budget.n, due.length);
      const chunk = due.splice(0, take);
      const claimed = await claimRows(env, "reminded", ["chat_id", "day", "n"],
        chunk.map((d) => [d.u.chat_id, lp.date, d.l.n]), "chat_id, n");
      if (!claimed.length) break;
      const byKey = new Map(chunk.map((d) => [d.u.chat_id + ":" + d.l.n, d]));
      for (const row of claimed) {
        const d = byKey.get(row.chat_id + ":" + row.n);
        if (!d) continue;
        const room = roomOf(d.l);
        const text = "Через " + d.left + " мин: " + d.l.n + " пара, " + d.l.subject +
          (room ? ", каб. " + room : "") + ", " + d.l.time;
        const res = await say(env, d.u.chat_id, text, appButton());
        if (res && res.ok) {
          sent++;
          budget.n--;
          continue;
        }
        const code = res && res.error_code;
        // 400/403: чат закрыт или бот заблокирован, повторять бессмысленно.
        if (code === 400 || code === 403) continue;
        // 429 или 5xx: снимаем отметку, чтобы напомнить в следующий запуск.
        // Дальше в этом запуске не шлём: если Телеграм просит подождать,
        // остальные сообщения тоже не пройдут.
        await dropRow(env, "reminded", ["chat_id", "day", "n"], [d.u.chat_id, lp.date, d.l.n]);
        budget.n = 0;
        break;
      }
    }

    // «куда дальше» приходит сразу после пары, если следующая есть.
    // Отметка ставится по номеру закончившейся пары, чтобы не повторяться.
    const afterRows = (await env.DB.prepare("SELECT chat_id, n FROM after_sent WHERE day = ?").bind(lp.date).all()).results;
    const afterDone = new Set(afterRows.map((r) => r.chat_id + ":" + r.n));
    const afterDue = [];
    for (const u of rows) {
      if (!u.after_next) continue;
      const lessons = day.groups[u.grp] || [];
      for (const l of lessons) {
        if (!l.n || l.n <= 0) continue;
        const r = parseRange(l.time);
        if (!r) continue;
        const gone = lp.minutes - r.end;
        if (gone < 0 || gone >= AFTER_WINDOW) continue;
        if (afterDone.has(u.chat_id + ":" + l.n)) continue;
        const next = lessons.filter((x) => x.n > l.n && x.n > 0).sort((a, b) => a.n - b.n)[0];
        if (!next) continue;
        const nr = parseRange(next.time);
        if (nr && nr.start <= lp.minutes) continue;
        afterDue.push({ u, l, next });
      }
    }
    afterDue.sort((a, b) => a.l.n - b.l.n);

    while (afterDue.length && budget.n > 0) {
      const take = Math.min(CLAIM_CHUNK, budget.n, afterDue.length);
      const chunk = afterDue.splice(0, take);
      const claimed = await claimRows(env, "after_sent", ["chat_id", "day", "n"],
        chunk.map((d) => [d.u.chat_id, lp.date, d.l.n]), "chat_id, n");
      if (!claimed.length) break;
      const byKey = new Map(chunk.map((d) => [d.u.chat_id + ":" + d.l.n, d]));
      for (const row of claimed) {
        const d = byKey.get(row.chat_id + ":" + row.n);
        if (!d) continue;
        const room = roomOf(d.next);
        const at = String(d.next.time || "").split(/[-–]/)[0].trim();
        const text = "Дальше" + (at ? " в " + at : "") + ": " + d.next.subject + (room ? ", каб. " + room : "");
        const res = await say(env, d.u.chat_id, text, appButton());
        if (res && res.ok) {
          sent++;
          budget.n--;
          continue;
        }
        const code = res && res.error_code;
        if (code === 400 || code === 403) continue;
        await dropRow(env, "after_sent", ["chat_id", "day", "n"], [d.u.chat_id, lp.date, d.l.n]);
        budget.n = 0;
        break;
      }
    }
  }

  // утренняя сводка: у каждого своё время, окно 10 минут на доставку
  if (day) {
    const due = (await env.DB.prepare(
      "SELECT u.chat_id, u.grp FROM users u WHERE u.digest = 1 AND u.grp IS NOT NULL " +
      "AND COALESCE(u.digest_at, 450) > ? AND COALESCE(u.digest_at, 450) <= ? " +
      "AND NOT EXISTS (SELECT 1 FROM digest_sent d WHERE d.chat_id = u.chat_id AND d.day = ?) LIMIT 30"
    ).bind(lp.minutes - 10, lp.minutes, lp.date).all()).results;

    // Отметки ставим до отправки: сбой на последнем шаге не должен
    // превращать утреннюю сводку в сообщение каждую минуту.
    const tomorrow = isoDaysAgo(-1);
    if (due.length) examData = examData || await getExams();
    while (due.length && budget.n > 0) {
      const take = Math.min(CLAIM_CHUNK, Math.max(0, budget.n - 1), due.length);
      if (take <= 0) break;
      const chunk = due.splice(0, take);
      const claimed = new Set(
        (await claimRows(env, "digest_sent", ["chat_id", "day"],
          chunk.map((u) => [u.chat_id, lp.date]), "chat_id"))
          .map((r) => r.chat_id)
      );
      if (!claimed.size) break;
      for (const u of chunk) {
        if (!claimed.has(u.chat_id)) continue;
        const lessons = day ? (day.groups[u.grp] || []).filter((l) => l.n > 0) : [];
        const notes = [];
        const todayExam = examLineFor(u.grp, examData, lp.date);
        if (todayExam) notes.push(todayExam);
        const tomorrowExam = examLineFor(u.grp, examData, tomorrow);
        if (tomorrowExam) notes.push("Завтра " + tomorrowExam);
        const res = await say(env, u.chat_id, digestText(lp.date, lessons, day, notes.join("\n")), appButton());
        if (res && res.ok) {
          sent++;
          budget.n--;
          continue;
        }
        const code = res && res.error_code;
        if (code === 400 || code === 403) continue;
        await dropRow(env, "digest_sent", ["chat_id", "day"], [u.chat_id, lp.date]);
        budget.n = 0;
        break;
      }
    }
  }

  const gsent = await runGroupDigest(env, day, lp, Math.max(0, budget.n), examData);
  sent += gsent;
  budget.n -= gsent;

  // поздравление с Новым годом, 31 декабря с 10:00 до 11:00, один раз
  if (lp.date.endsWith("-12-31") && lp.minutes >= 600 && lp.minutes < 660 && budget.n > 0) {
    const nyId = "ny:" + lp.date;
    const list = (await env.DB.prepare(
      "SELECT chat_id FROM users WHERE grp IS NOT NULL AND (remind = 1 OR digest = 1 OR notify = 1) LIMIT 25"
    ).all()).results;
    const batch = list.slice(0, Math.max(0, budget.n - 1));
    const claimed = new Set(
      (await claimRows(env, "announce_sent", ["chat_id", "announce_id"],
        batch.map((u) => [u.chat_id, nyId]), "chat_id")).map((r) => r.chat_id)
    );
    for (const u of batch) {
      if (!claimed.has(u.chat_id) || budget.n <= 0) continue;
      const r = await say(env, u.chat_id,
        "С Новым годом! Спасибо, что пользуешься расписанием. Хороших каникул, увидимся в январе.", appButton());
      if (r && r.ok) {
        sent++;
        budget.n--;
        continue;
      }
      const code = r && r.error_code;
      if (code === 400 || code === 403) continue;
      await dropRow(env, "announce_sent", ["chat_id", "announce_id"], [u.chat_id, nyId]);
      break;
    }
  }

  if (sent > 0 || lp.minutes % 10 === 0) {
    await setMeta(env, "last_cron", lp.date + " " + lp.hhmm + ", отправлено " + sent);
    // Дошли до конца: сбой, если был, больше не актуален.
    if (lp.minutes % 10 === 0) await setMeta(env, "last_cron_error", "");
  }
}

/* ---------- приём расписания от сборщика ---------- */

const REPO = "mensori-dev/chkt";
const FILE = "schedule.json";

function b64utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function hashDays(days) {
  return sha256(JSON.stringify(days));
}

async function gh(env, path, method, body) {
  const r = await fetch("https://api.github.com/repos/" + REPO + path, {
    method: method || "GET",
    headers: {
      authorization: "Bearer " + env.GITHUB_TOKEN,
      accept: "application/vnd.github+json",
      "user-agent": "chkt-bot",
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await r.json();
  } catch (e) {}
  return { status: r.status, data: data };
}

async function publishSchedule(env, payload, opts) {
  const lp = localNow();
  const dry = !!(opts && opts.dry);
  const days = payload && payload.days;
  if (!Array.isArray(days) || days.length < 2) return { ok: false, error: "дней меньше двух" };
  for (const d of days) {
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(String(d.date)) || !d.groups) {
      return { ok: false, error: "битый день" };
    }
  }

  const h = await hashDays(days);
  const stored = await meta(env, "days_hash");
  const parts = stored.split(" ");
  if (!dry && parts[0] === h && Date.now() - Number(parts[1] || 0) < 3600 * 1000) {
    await setMeta(env, "last_build", lp.date + " " + lp.hhmm + " без изменений");
    return { ok: true, changed: false };
  }

  let current = null;
  try {
    const r = await fetch(APP_URL + FILE + "?t=" + Date.now(), { cf: { cacheTtl: 0 } });
    if (r.ok) current = await r.json();
  } catch (e) {}

  if (dry) {
    const entries = diffDays((current && current.days) || [], days);
    return {
      ok: true, dry: true, changed: entries.length > 0,
      entries: entries.map((e) => ({ date: e.date, added: e.added, groups: e.groups })),
      preview: opts.group ? buildMessages(entries, opts.group) : [],
    };
  }

  if (current && JSON.stringify(current.days) === JSON.stringify(days)) {
    await setMeta(env, "days_hash", h + " " + Date.now());
    await setMeta(env, "last_build", lp.date + " " + lp.hhmm + " без изменений");
    return { ok: true, changed: false };
  }

  const info = await gh(env, "/contents/" + FILE + "?ref=main");
  const sha = info.data && info.data.sha;
  if (info.status !== 200 || !sha) {
    await setMeta(env, "last_build", lp.date + " " + lp.hhmm + " ошибка github " + info.status);
    return { ok: false, error: "github " + info.status };
  }

  const text = JSON.stringify(payload, null, 1) + "\n";
  const put = await gh(env, "/contents/" + FILE, "PUT", {
    message: "Расписание обновлено автоматически",
    content: b64utf8(text),
    sha: sha,
    branch: "main",
  });
  if (put.status !== 200 && put.status !== 201) {
    const why = (put.data && put.data.message) || "";
    await setMeta(env, "last_build", lp.date + " " + lp.hhmm + " ошибка github " + put.status);
    return { ok: false, error: "github " + put.status, detail: why };
  }
  await setMeta(env, "days_hash", h + " " + Date.now());
  await setMeta(env, "last_build", lp.date + " " + lp.hhmm + " опубликовано, дней " + days.length);
  await setMeta(env, "days_snapshot", JSON.stringify(days));
  await rememberHash(env, h);

  // ставим в очередь уведомление об изменениях, рассылает ежеминутный крон
  const entries = (current && Array.isArray(current.days) ? diffDays(current.days, days) : [])
    .filter((e) => e.date >= lp.date);
  const announced = entries.length ? await queueChange(env, entries, lp) : false;
  return { ok: true, changed: true, announced, commit: put.data && put.data.commit && put.data.commit.sha };
}

/* ---------- проверки источника ---------- */

// Функция Яндекса после каждого запуска рассказывает, что ответил сайт
// колледжа. Первый отчёт задаёт ключ: так воркер узнаёт ключ без отдельного
// секрета в Cloudflare.
async function recordSourceCheck(env, req) {
  let body = null;
  try { body = await req.json(); } catch (e) { return { ok: false, error: "не json" }; }
  const key = String((body && body.key) || "");
  if (!key) return { ok: false, error: "нет ключа" };

  let stored = await meta(env, "refresh_key");
  if (!stored) {
    await setMeta(env, "refresh_key", key);
    stored = key;
  }
  if (key !== stored) return { ok: false, error: "чужой ключ" };

  const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v) || 0)));
  const at = new Date().toISOString();
  const changed = body.changed ? 1 : 0;
  const days = clamp(body.days, 60);
  await env.DB.prepare(
    "INSERT INTO source_checks (at, ok, ms, days, changed, exams, note) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(at, body.ok ? 1 : 0, clamp(body.ms, 600000), days, changed, clamp(body.exams, 1000),
    String(body.note || "").slice(0, 300)).run();
  if (changed) await setMeta(env, "source_last_change", at + " · дней " + days);
  // Отчёт уже записан; сбой самой проверки не должен валить ответ функции.
  try {
    await noteSourceState(env, {
      ok: !!body.ok, at, ms: clamp(body.ms, 600000), note: String(body.note || "").slice(0, 300),
    });
  } catch (e) {}

  // старые строки не нужны; чистим не на каждом отчёте, чтобы не тратить запросы
  if (Math.random() < 0.05) {
    const cut = new Date(Date.now() - 14 * 86400000).toISOString();
    await env.DB.prepare("DELETE FROM source_checks WHERE at < ?").bind(cut).run();
  }
  return { ok: true };
}

// Источник считаем живым, пока есть успешная проверка за последние три часа.
// «Сбоев подряд» считать нельзя: источник, падающий через раз, серию в шесть
// не наберёт, а лежать будет сутками. Отметку занимаем атомарно, иначе таймер
// и кнопка из админки, придя одновременно, пошлют два сообщения.
async function noteSourceState(env, r) {
  const row = await env.DB.prepare(
    "SELECT MAX(CASE WHEN ok = 1 THEN at END) AS ok_at, MIN(at) AS first_at FROM source_checks"
  ).first();
  const mark = Date.parse((row && (row.ok_at || row.first_at)) || "");
  const idle = isNaN(mark) ? 0 : Date.now() - mark;

  if (idle < SRC_ALERT_AFTER) {
    if (!(await meta(env, "src_alert_sent"))) return;
    await setMeta(env, "src_alert_sent", "");
    try { await sendToAdmin(env, "Источник снова отвечает."); } catch (e) {}
    return;
  }

  const claim = await env.DB.prepare(
    "INSERT INTO meta (key, value) VALUES ('src_alert_sent', ?) " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value = ''"
  ).bind(String(Date.now())).run();
  if (!claim.meta || !claim.meta.changes) return;

  const hours = Math.floor(idle / 3600000);
  const mins = Math.round((idle % 3600000) / 60000);
  const d = new Date(Date.parse(r.at) + TZ);
  const when = isNaN(d.getTime()) ? r.at
    : String(d.getUTCDate()).padStart(2, "0") + "." + String(d.getUTCMonth() + 1).padStart(2, "0") +
      " " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0");
  const took = r.ms >= 1000 ? Math.round(r.ms / 1000) + " с" : (r.ms ? r.ms + " мс" : "ответа не было");
  const text = "Автосборка расписания: успешной проверки нет " +
    (hours ? hours + " ч " : "") + mins + " мин." +
    "\nПоследний отчёт " + when + ", " + took + "." +
    (r.note ? "\nПричина: " + r.note : "") +
    "\nЧто делать: открой 21chkt.ru/raspisanie с телефона. Не открывается — дело в сайте, " +
    "открывается — в админке нажми «Проверить и обновить» и посмотри ответ.";

  // Ошибку отправки не глотаем молча: снимаем отметку для повтора и оставляем след.
  try {
    const out = await sendToAdmin(env, text);
    if (!out || !out.ok) {
      await setMeta(env, "src_alert_sent", "");
      await setMeta(env, "src_alert_error", when + " · " + ((out && out.error) || "нет ответа"));
    } else {
      await setMeta(env, "src_alert_error", "");
    }
  } catch (e) {
    await setMeta(env, "src_alert_sent", "");
    await setMeta(env, "src_alert_error", when + " · " + e);
  }
}

// Крон видит и полную тишину: recordSourceCheck вызывается только когда отчёт
// пришёл, поэтому замолчавшая автосборка раньше не давала алерта. Смотрим
// MAX(at) и пишем, если отчётов нет дольше трёх часов. Отметку делим с
// noteSourceState, чтобы два сценария не прислали два сообщения.
async function checkSourceSilence(env) {
  const row = await env.DB.prepare(
    "SELECT (SELECT at FROM source_checks ORDER BY at DESC LIMIT 1) AS at, " +
    "(SELECT ms FROM source_checks ORDER BY at DESC LIMIT 1) AS ms, " +
    "(SELECT note FROM source_checks ORDER BY at DESC LIMIT 1) AS note, " +
    "(SELECT value FROM meta WHERE key = 'src_alert_sent') AS alert"
  ).first();
  if (row && row.alert) return;

  const mark = Date.parse((row && row.at) || "");
  const idle = isNaN(mark) ? SRC_ALERT_AFTER + 1 : Date.now() - mark;
  if (idle < SRC_ALERT_AFTER) return;

  const claim = await env.DB.prepare(
    "INSERT INTO meta (key, value) VALUES ('src_alert_sent', ?) " +
    "ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE meta.value = ''"
  ).bind(String(Date.now())).run();
  if (!claim.meta || !claim.meta.changes) return;

  const advice = "\nЧто делать: открой 21chkt.ru/raspisanie с телефона. Не открывается — дело в сайте, " +
    "открывается — проверь функцию chkt-schedule в Яндекс Облаке.";
  let text;
  if (!row || !row.at) {
    text = "Автосборка расписания молчит: в source_checks нет ни одного отчёта." + advice;
  } else {
    const hours = Math.floor(idle / 3600000);
    const mins = Math.round((idle % 3600000) / 60000);
    const d = new Date(Date.parse(row.at) + TZ);
    const when = isNaN(d.getTime()) ? row.at
      : String(d.getUTCDate()).padStart(2, "0") + "." + String(d.getUTCMonth() + 1).padStart(2, "0") +
        " " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0");
    const took = row.ms >= 1000 ? Math.round(row.ms / 1000) + " с" : (row.ms ? row.ms + " мс" : "ответа не было");
    text = "Автосборка расписания: отчётов нет уже " +
      (hours ? hours + " ч " : "") + mins + " мин." +
      "\nПоследний отчёт " + when + ", " + took + "." +
      (row.note ? "\nПричина: " + row.note : "") + advice;
  }

  try {
    const out = await sendToAdmin(env, text);
    if (!out || !out.ok) {
      await setMeta(env, "src_alert_sent", "");
      await setMeta(env, "src_alert_error", "молчание · " + ((out && out.error) || "нет ответа"));
    } else {
      await setMeta(env, "src_alert_error", "");
    }
  } catch (e) {
    await setMeta(env, "src_alert_sent", "");
    await setMeta(env, "src_alert_error", "молчание · " + e);
  }
}

/* ---------- админка ---------- */

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

const ADMIN_CSS = `
*{box-sizing:border-box}
body{margin:0;background:#0a0614;color:#f0eaff;font:15px/1.45 "Golos Text",-apple-system,Segoe UI,Roboto,sans-serif;-webkit-font-smoothing:antialiased}
body::before{content:"";position:fixed;inset:0;z-index:0;pointer-events:none;background:
radial-gradient(60% 50% at 12% 0%,rgba(124,58,237,.42),transparent 70%),
radial-gradient(50% 40% at 92% 6%,rgba(99,102,241,.2),transparent 70%),
radial-gradient(60% 50% at 50% 112%,rgba(76,29,149,.5),transparent 70%),#0a0614}
.wrap{position:relative;z-index:1;max-width:1080px;margin:0 auto;padding:22px 16px 70px}
.top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.logo{display:flex;gap:10px;align-items:center}
.logo i{width:34px;height:34px;border-radius:11px;background:linear-gradient(135deg,#c084fc,#7c3aed);display:grid;place-items:center;font-style:normal;font-weight:700;color:#150625;box-shadow:inset 0 1px 0 rgba(255,255,255,.4),0 10px 24px -10px rgba(168,85,247,.9)}
.logo b{display:block;font-size:16px;letter-spacing:-.01em}
.logo small{display:block;color:#a996d2;font-size:11.5px;margin-top:2px}
.status{display:flex;align-items:center;gap:7px;font-size:11.5px;color:#a996d2}
.status i{width:7px;height:7px;border-radius:50%;background:#a855f7;box-shadow:0 0 0 4px rgba(168,85,247,.18),0 0 12px #a855f7}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:11.5px;letter-spacing:.12em;text-transform:uppercase;color:#a996d2;margin:0 0 10px}
.muted{color:#a996d2;font-size:12.5px;line-height:1.45}
.tabs{position:sticky;top:0;z-index:6;display:flex;gap:4px;overflow-x:auto;padding:6px;margin:0 -6px 14px;background:rgba(10,6,20,.74);backdrop-filter:blur(18px) saturate(150%);-webkit-backdrop-filter:blur(18px) saturate(150%);border-bottom:1px solid rgba(255,255,255,.08);scrollbar-width:none}
.tabs::-webkit-scrollbar{display:none}
.tabs button{flex:0 0 auto;font:inherit;font-size:12.5px;color:#a996d2;background:transparent;border:0;padding:8px 13px;border-radius:999px;cursor:pointer;white-space:nowrap}
.tabs button.on{background:linear-gradient(160deg,#a855f7,#6d28d9);color:#fff;box-shadow:inset 0 1px 0 rgba(255,255,255,.35),0 10px 22px -12px rgba(168,85,247,.9)}
.panel[hidden]{display:none}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:10px;margin:0 0 12px}
.card,section,details{background:linear-gradient(155deg,rgba(255,255,255,.1),rgba(255,255,255,.03));border:1px solid rgba(255,255,255,.12);border-radius:18px;box-shadow:inset 0 1px 0 rgba(255,255,255,.14)}
.card{padding:14px}
.card b{display:block;font-size:30px;line-height:1;letter-spacing:-.03em}
.card span{display:block;font-size:11.5px;color:#a996d2;margin-top:7px;line-height:1.35}
section{padding:15px;margin-top:12px}
section:first-child{margin-top:0}
details{padding:13px 15px;margin-top:12px}
summary{cursor:pointer;font-size:11.5px;letter-spacing:.1em;text-transform:uppercase;color:#a996d2;font-weight:600}
table{width:100%;border-collapse:collapse;font-size:13.5px}
th{text-align:left;font-size:10.5px;letter-spacing:.08em;text-transform:uppercase;color:#a996d2;font-weight:600}
td,th{padding:7px 5px;border-top:1px solid rgba(255,255,255,.08)}
tr:first-child td,tr:first-child th{border-top:0}
.num{text-align:right;position:relative}
.bar{position:absolute;left:0;bottom:2px;height:2px;background:linear-gradient(90deg,#a855f7,#6366f1);border-radius:2px;opacity:.7}
.btn,.rel{display:inline-block;margin:6px 6px 0 0;padding:10px 15px;border:0;border-radius:12px;background:linear-gradient(160deg,#a855f7,#6d28d9);color:#fff;text-decoration:none;font-size:13.5px;font-weight:600;cursor:pointer;box-shadow:inset 0 1px 0 rgba(255,255,255,.32),0 14px 26px -16px rgba(168,85,247,.9)}
.btn--ghost{background:rgba(255,255,255,.07);color:#e2d6f8;border:1px solid rgba(255,255,255,.12);box-shadow:none}
.btn[disabled]{opacity:.5;cursor:default}
#srcOut{min-height:18px}
textarea,.input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid rgba(255,255,255,.12);border-radius:12px;font:inherit;font-size:13.5px;color:#f0eaff;background:rgba(0,0,0,.28);resize:vertical}
textarea{min-height:96px}
.radios{margin:8px 0}
.radios label{display:block;font-size:13.5px;margin:4px 0}
.flash{background:linear-gradient(155deg,rgba(168,85,247,.22),rgba(124,58,237,.08));border:1px solid rgba(168,85,247,.34);border-radius:14px;padding:11px 13px;margin:12px 0;font-size:13.5px}
.fb{border-top:1px solid rgba(255,255,255,.08);padding:11px 0}
.fb:first-of-type{border-top:0;padding-top:0}
.fb__head{font-size:12.5px;color:#a996d2}
.fb__text{white-space:pre-wrap;font-size:14px;margin:4px 0 6px}
.fb__ans{background:rgba(168,85,247,.14);border-radius:10px;padding:7px 9px;font-size:13px;margin:6px 0}
.pre{white-space:pre-wrap;background:rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.1);border-radius:12px;padding:11px 13px;font-size:14px}
a{color:#c4a7ff}
@media (max-width:640px){
.wrap{padding:18px 12px 60px}
.cards{grid-template-columns:repeat(2,1fr)}
table{display:table;overflow:visible;white-space:normal;font-size:12.5px}
.gt th:nth-child(3),.gt td:nth-child(3),.gt th:nth-child(4),.gt td:nth-child(4){display:none}
.gt td,.gt th{padding:8px 4px}
.gt .btn{padding:8px 10px;font-size:12px;margin:0}
.logo small{max-width:220px}
}
`;

const FLASH = {
  bcast: "Рассылка поставлена в очередь. Разойдётся за несколько минут.",
  bcast_cancel: "Рассылка отменена.",
  bcast_test: "Тест ушёл тебе в чат.",
  bcast_test_no: "Тест не ушёл. Проверь свой chat_id и что бот не заблокирован.",
  bcast_fail: "Не поставил рассылку: пустой текст, слишком длинно или уже идёт другая.",
  release_queued: "Очередь «что нового» поставлена. Разойдётся партиями за несколько минут.",
  release_skip: "Эта версия уже разослана, повторно не отправляю.",
  release_fail: "Не поставил рассылку: версия не в changelog или другая рассылка ещё идёт.",
  fb_seen: "Отметил прочитанным.",
  fb_reply: "Ответ ушёл.",
  fb_reply_no: "Ответ не ушёл: человек заблокировал бота или писал без Телеграма.",
  admin_chat: "chat_id сохранён.",
  admin_chat_bad: "chat_id должен быть числом.",
  group_toggle: "Группа обновлена.",
  src_reset: "Ключ проверки сброшен. Следующий отчёт функции задаст новый.",
};

async function adminPage(env, url) {
  const lp = localNow();
  const weekAgo = isoDaysAgo(6);
  const one = async (sql, ...args) => {
    const row = await env.DB.prepare(sql).bind(...args).first();
    return row ? Number(row.n || 0) : 0;
  };
  const many = async (sql, ...args) => (await env.DB.prepare(sql).bind(...args).all()).results;

  const total = await one("SELECT COUNT(*) AS n FROM users");
  const withGroup = await one("SELECT COUNT(*) AS n FROM users WHERE grp IS NOT NULL");
  const remindOn = await one("SELECT COUNT(*) AS n FROM users WHERE remind = 1 AND grp IS NOT NULL");
  const digestOn = await one("SELECT COUNT(*) AS n FROM users WHERE digest = 1 AND grp IS NOT NULL");
  const notifyOn = await one("SELECT COUNT(*) AS n FROM users WHERE notify = 1 AND grp IS NOT NULL");
  const afterOn = await one("SELECT COUNT(*) AS n FROM users WHERE after_next = 1 AND grp IS NOT NULL");
  const activeToday = await one("SELECT COUNT(*) AS n FROM users WHERE last_seen = ?", lp.date);
  const activeWeek = await one("SELECT COUNT(*) AS n FROM users WHERE last_seen >= ?", weekAgo);
  const appPeople = await one("SELECT COUNT(*) AS n FROM app_users WHERE kind = 'tg'");
  const appWeb = await one("SELECT COUNT(*) AS n FROM app_users WHERE kind = 'web'");
  const appToday = await one("SELECT COUNT(DISTINCT uid) AS n FROM app_visits WHERE day = ?", lp.date);
  const appWeek = await one("SELECT COUNT(DISTINCT uid) AS n FROM app_visits WHERE day >= ?", weekAgo);
  const appInBot = await one("SELECT COUNT(*) AS n FROM app_users a JOIN users u ON a.uid = 'tg:' || u.chat_id");
  const topApp = await many("SELECT grp, COUNT(*) AS n FROM app_users WHERE kind = 'tg' AND grp IS NOT NULL GROUP BY grp ORDER BY n DESC LIMIT 12");
  const appNoGroup = await one("SELECT COUNT(*) AS n FROM app_users WHERE kind = 'tg' AND grp IS NULL");
  const topBot = await many("SELECT grp, COUNT(*) AS n FROM users WHERE grp IS NOT NULL GROUP BY grp ORDER BY n DESC LIMIT 12");
  const fbUnread = await one("SELECT COUNT(*) AS n FROM feedback WHERE seen = 0");
  const fbList = await many("SELECT * FROM feedback ORDER BY seen ASC, id DESC LIMIT 30");
  const groupActive = await one("SELECT COUNT(*) AS n FROM group_chats WHERE active = 1");
  const groupReady = await one("SELECT COUNT(*) AS n FROM group_chats WHERE active = 1 AND grp IS NOT NULL");
  const groupList = await many("SELECT * FROM group_chats ORDER BY active DESC, created DESC LIMIT 40");

  const iso24 = new Date(Date.now() - 86400000).toISOString();
  const iso7 = new Date(Date.now() - 7 * 86400000).toISOString();
  const src24 = await env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(ok), 0) AS o FROM source_checks WHERE at >= ?").bind(iso24).first();
  const src7 = await env.DB.prepare(
    "SELECT COUNT(*) AS n, COALESCE(SUM(ok), 0) AS o FROM source_checks WHERE at >= ?").bind(iso7).first();
  const srcLast = await env.DB.prepare("SELECT * FROM source_checks ORDER BY id DESC LIMIT 1").first();
  const srcBad = await env.DB.prepare("SELECT * FROM source_checks WHERE ok = 0 ORDER BY id DESC LIMIT 1").first();
  const srcKey = await meta(env, "refresh_key");
  const srcChange = await meta(env, "source_last_change");

  const lastCron = await meta(env, "last_cron");
  const lastCronError = await meta(env, "last_cron_error");
  const srcAlertError = await meta(env, "src_alert_error");
  const lastBuild = await meta(env, "last_build");
  const lastAnnounce = await meta(env, "last_announce");
  const lastRelease = await meta(env, "last_release");
  const lastBroadcast = await meta(env, "last_broadcast");
  const lastWebhook = await meta(env, "last_webhook");
  const lastWebhookFix = await meta(env, "last_webhook_fix");
  const lastGroupDigest = await meta(env, "last_group_digest");
  const botUser = await botUsername(env);
  const adminChat = await meta(env, "admin_chat");
  const cl = await getChangelog();
  const curVersion = cl && cl.current ? cl.current : "";
  const releaseSent = curVersion ? await meta(env, "release_sent:" + curVersion) : "";

  let bq = null;
  try { bq = JSON.parse((await meta(env, "broadcast_queue")) || "null"); } catch (e) {}
  let rq = null;
  try { rq = JSON.parse((await meta(env, "release_queue")) || "null"); } catch (e) {}

  const flashCode = url.searchParams.get("m") || "";
  const flash = FLASH[flashCode] ? '<div class="flash">' + esc(FLASH[flashCode]) + "</div>" : "";
  const key = esc(url.searchParams.get("key") || "");

  let scheduleStamp = "нет данных";
  let schedDays = 0;
  let schedLessons = 0;
  let schedRange = "";
  try {
    const s = await getSchedule();
    if (s && s.generatedAt) scheduleStamp = new Date(s.generatedAt).toLocaleString("ru-RU", {
      timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    const list = (s && s.days) || [];
    schedDays = list.length;
    for (const d of list) {
      for (const g of Object.keys(d.groups || {})) schedLessons += (d.groups[g] || []).length;
    }
    if (list.length) {
      schedRange = fmtDay(list[0].date) + (list.length > 1 ? " – " + fmtDay(list[list.length - 1].date) : "");
    }
  } catch (e) {}

  const rows = (list) => {
    if (!list.length) return '<p class="muted">пока пусто</p>';
    const max = Math.max(...list.map((x) => Number(x.n)));
    return '<table><tr><th></th><th>группа</th><th class="num">сколько</th></tr>' + list.map((x, i) =>
      '<tr><td class="muted">' + (i + 1) + '</td><td>' + esc(x.grp) + '</td><td class="num">' + Number(x.n) +
      '<span class="bar" style="width:' + Math.round((Number(x.n) / max) * 100) + '%"></span></td></tr>').join("") + "</table>";
  };

  const fbBlock = fbList.length ? fbList.map((f) => {
    const when = String(f.created || "").replace(/^\d{4}-/, "");
    const canReply = !!Number(f.chat_id);
    return '<div class="fb">' +
      '<div class="fb__head">#' + Number(f.id) + " · " + esc(f.grp || "без группы") + " · " + esc(when) +
      " · " + (f.seen ? "прочитано" : "новое") + (canReply ? "" : " · без Телеграма, ответить нельзя") + "</div>" +
      '<div class="fb__text">' + esc(f.text) + "</div>" +
      (f.answer ? '<div class="fb__ans">ответ: ' + esc(f.answer) + "</div>" : "") +
      '<form method="post" action="/admin?key=' + key + '">' +
      '<input type="hidden" name="id" value="' + Number(f.id) + '">' +
      (canReply
        ? '<textarea name="answer" placeholder="Ответить человеку" style="min-height:64px"></textarea>' +
          '<button class="btn" name="action" value="fb_reply">Ответить</button>'
        : "") +
      (f.seen ? "" : '<button class="btn btn--ghost" name="action" value="fb_seen">Прочитано</button>') +
      "</form></div>";
  }).join("") : '<p class="muted">Пока ни одного сообщения. Как появится, будет здесь.</p>';

  const groupBlock = groupList.length
    ? '<table class="gt"><tr><th>чат</th><th>группа</th><th>сводка</th><th>изменения</th><th></th></tr>' +
      groupList.map((g) =>
        "<tr><td>" + esc(g.title || g.chat_id) + "</td>" +
        "<td>" + esc(g.grp || "не выбрана") + "</td>" +
        "<td>" + (g.digest ? hhmm(groupAt(g)) : "выкл") + "</td>" +
        "<td>" + (g.notify ? "вкл" : "выкл") + "</td>" +
        '<td class="num"><form method="post" action="/admin?key=' + key + '">' +
        '<input type="hidden" name="chat_id" value="' + Number(g.chat_id) + '">' +
        '<button class="btn btn--ghost" name="action" value="group_toggle">' +
        (g.active ? "Выключить" : "Включить") + "</button></form></td></tr>").join("") +
      "</table>"
    : '<p class="muted">Бота пока не добавляли в чаты. Как добавят, чат появится здесь.</p>';

  const addGroupLink = botUser
    ? '<p class="muted">Добавить в чат: <a href="https://t.me/' + esc(botUser) +
      '?startgroup=true" target="_blank" rel="noopener">t.me/' + esc(botUser) + "</a></p>"
    : "";

  const broadcastBlock = bq
    ? '<p><b>' + Number(bq.sent || 0) + " из " + Number(bq.total || 0) + "</b> отправлено · поставлено " + esc(bq.at || "") + "</p>" +
      '<p class="pre">' + esc(bq.text) + "</p>" +
      '<form method="post" action="/admin?key=' + key + '">' +
      '<button class="btn btn--ghost" name="action" value="bcast_cancel">Отменить остаток</button></form>'
    : '<form method="post" action="/admin?key=' + key + '">' +
      '<textarea name="text" maxlength="3500" placeholder="Текст сообщения. К нему добавится кнопка «Открыть расписание»."></textarea>' +
      '<div class="radios">' +
      '<label><input type="radio" name="audience" value="group" checked> кто выбрал группу и не выключил «новое расписание»</label>' +
      '<label><input type="radio" name="audience" value="all"> все, кто хоть раз нажимал Start</label>' +
      "</div>" +
      '<button class="btn" name="action" value="bcast_preview">Проверить и отправить</button>' +
      "</form>" +
      '<p class="muted">Сообщение уйдёт партиями по 25 человек в минуту. Перед отправкой покажу, скольким людям и как это выглядит.</p>';

  const pct = (ok, all) => (Number(all) ? Math.round((Number(ok) / Number(all)) * 100) + "%" : "—");
  const whenRu = (iso) => {
    const d = new Date(String(iso || ""));
    if (isNaN(d.getTime())) return String(iso || "");
    return d.toLocaleString("ru-RU", {
      timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
    });
  };

  const srcLine = srcLast
    ? "последняя проверка: " + whenRu(srcLast.at) + " · " + (Number(srcLast.ok)
      ? "сайт ответил за " + (Number(srcLast.ms) / 1000).toFixed(1).replace(".", ",") + " с · дней: " +
        Number(srcLast.days) + (Number(srcLast.changed) ? " · было новое расписание" : " · изменений не было")
      : "сайт не ответил" + (srcLast.note ? ": " + srcLast.note : ""))
    : "проверок ещё не было";

  const srcStats = "за сутки: " + Number((src24 && src24.o) || 0) + " из " + Number((src24 && src24.n) || 0) +
    " (" + pct(src24 && src24.o, src24 && src24.n) + ") · за неделю: " + Number((src7 && src7.o) || 0) +
    " из " + Number((src7 && src7.n) || 0) + " (" + pct(src7 && src7.o, src7 && src7.n) + ")";

  const srcBadLine = srcBad && String(srcBad.at) >= iso7
    ? "последний сбой: " + whenRu(srcBad.at) + (srcBad.note ? " · " + srcBad.note : "")
    : "";

  let srcChangeLine = "";
  if (srcChange) {
    const parts = String(srcChange).split(" · ");
    srcChangeLine = "последнее новое расписание: " + whenRu(parts[0]) +
      (parts.length > 1 ? " · " + parts.slice(1).join(" · ") : "");
  }

  const refreshJs = srcKey ? (
    "<script>(function(){" +
    "var url=" + JSON.stringify(REFRESH_URL + "?key=" + encodeURIComponent(srcKey)) + ";" +
    "var b=document.getElementById('srcGo'),o=document.getElementById('srcOut');" +
    "if(!b||!o)return;" +
    "b.addEventListener('click',function(){" +
    "if(b.dataset.busy)return;" +
    "b.dataset.busy='1';b.disabled=true;" +
    "var t0=Date.now();" +
    "o.textContent='спрашиваю сайт колледжа, это до минуты...';" +
    "var tick=setInterval(function(){o.textContent='спрашиваю сайт колледжа, прошло '+Math.round((Date.now()-t0)/1000)+' с...';},1000);" +
    "var ctl=new AbortController();" +
    "var stop=setTimeout(function(){ctl.abort();},150000);" +
    "function done(){clearInterval(tick);clearTimeout(stop);delete b.dataset.busy;b.disabled=false;}" +
    "fetch(url+'&t='+Date.now(),{signal:ctl.signal,cache:'no-store'})" +
    ".then(function(r){return r.json();})" +
    ".then(function(j){" +
    "var site=String(Math.round((j.site_ms||j.ms||0)/100)/10).replace('.',',');" +
    "var all=String(Math.round((j.ms||0)/100)/10).replace('.',',');" +
    "if(j.ok){" +
    "var t='сайт ответил за '+site+' с · вся проверка '+all+' с · дней: '+(j.days||0);" +
    "if(j.exams&&j.exams.entries)t+=' · экзаменов: '+j.exams.entries;" +
    "t+=' · '+((j.github&&j.github.changed)?'новое расписание опубликовано':'изменений нет');" +
    "o.textContent=t+((j.github&&j.github.changed)?' · страница обновится через полминуты':' · обновляю страницу...');" +
    "setTimeout(function(){location.reload();},(j.github&&j.github.changed)?25000:8000);" +
    "}else{o.textContent='не получилось: '+(j.error||'без объяснения');}" +
    "})" +
    ".catch(function(e){o.textContent='не получилось: '+(e&&e.name==='AbortError'?'сайт не ответил за 150 секунд':(e&&e.message)||e);})" +
    ".then(done,done);" +
    "});" +
    "})();</script>"
  ) : "";

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Админка ЧКТ</title>
<style>${ADMIN_CSS}</style></head><body><div class="wrap">
<header class="top">
 <div class="logo"><i>Ч</i><div><b>ЧКТ · панель</b><small>данные обновлены: ${esc(scheduleStamp)} · крон: ${esc(lastCron || "ещё не запускался")} · сборка: ${esc(lastBuild || "ещё не было")}</small></div></div>
 <div class="status"><i></i> работает</div>
</header>
${flash}
<nav class="tabs" id="admTabs">
 <button type="button" data-tab="overview" class="on">Сводка</button>
 <button type="button" data-tab="groups">Группы${groupActive ? " · " + groupActive : ""}</button>
 <button type="button" data-tab="broadcast">Рассылка</button>
 <button type="button" data-tab="feedback">Обратная связь${fbUnread ? " · " + fbUnread : ""}</button>
 <button type="button" data-tab="tech">Техника</button>
</nav>

<div class="panel" data-panel="overview">
<div class="cards">
<div class="card"><b>${total}</b><span>в боте всего<br>кто нажимал Start</span></div>
<div class="card"><b>${withGroup}</b><span>с группой<br>реально пользуются</span></div>
<div class="card"><b>${activeWeek}</b><span>заходили за 7 дней<br>живые в боте</span></div>
<div class="card"><b>${appToday}</b><span>сегодня в приложении<br>открывали мини-апп</span></div>
</div>
<section><h2>Расписание</h2>
<p class="muted">в файле: ${schedDays} ${plural(schedDays, "день", "дня", "дней")}${schedRange ? " (" + esc(schedRange) + ")" : ""} · ${schedLessons} ${plural(schedLessons, "пара", "пары", "пар")} · собрано ${esc(scheduleStamp)}</p>
<p class="muted">${esc(srcLine)}</p>
<p class="muted">${esc(srcStats)}</p>
${srcChangeLine ? '<p class="muted">' + esc(srcChangeLine) + "</p>" : ""}
${srcBadLine ? '<p class="muted">' + esc(srcBadLine) + "</p>" : ""}
${srcAlertError ? '<p class="muted">алерт не ушёл: ' + esc(srcAlertError) + "</p>" : ""}
<button class="btn" id="srcGo"${srcKey ? "" : " disabled"}>Проверить и обновить</button>
<a class="btn btn--ghost" href="https://21chkt.ru/raspisanie" target="_blank" rel="noopener">Сайт колледжа</a>
<p class="muted" id="srcOut">${srcKey ? "кнопка спросит сайт колледжа и, если расписание изменилось, опубликует его." : "кнопка включится, когда функция автосборки пришлёт первый отчёт."}</p>
${refreshJs}
</section>
<details><summary>Остальные цифры</summary>
<p class="muted">активны сегодня: ${activeToday} · всего в приложении: ${appPeople} · браузерных устройств: ${appWeb} · заходили за 7 дней: ${appWeek} · из приложения уже в боте: ${appInBot}</p>
<p class="muted">напоминания: ${remindOn} · сводка утром: ${digestOn} · после пары: ${afterOn} · новое расписание: ${notifyOn} · в приложении без группы: ${appNoGroup}</p>
<p class="muted">разбивка по группам ниже.</p>
${rows(topApp)}
${topBot.length ? "<p class=\"muted\" style=\"margin-top:12px\">группы у бота</p>" + rows(topBot) : ""}
</details>
</div>

<div class="panel" data-panel="groups" hidden>
<section><h2>Группы · ${groupActive}</h2>
<p class="muted">чатов: ${groupActive}, с выбранной группой: ${groupReady}${lastGroupDigest ? " · последняя сводка: " + esc(lastGroupDigest) : ""}</p>
${addGroupLink}
${groupBlock}
</section>
</div>

<div class="panel" data-panel="broadcast" hidden>
<section><h2>Рассылка</h2>
${broadcastBlock}
<p class="muted">последняя: ${esc(lastBroadcast || "ещё не рассылали")}</p>
<form method="post" action="/admin?key=${key}" style="margin-top:10px">
<label class="muted" for="ac">мой chat_id для теста (узнать: напиши боту /id)</label>
<input class="input" id="ac" name="chat_id" value="${esc(adminChat)}" inputmode="numeric" placeholder="123456789" style="margin-top:4px">
<button class="btn btn--ghost" name="action" value="admin_chat">Сохранить</button>
</form>
</section>
</div>

<div class="panel" data-panel="feedback" hidden>
<section><h2>Фидбек${fbUnread ? " · новых " + fbUnread : ""}</h2>
${fbBlock}
</section>
</div>

<div class="panel" data-panel="tech" hidden>
<section><h2>Техника</h2>
<p class="muted">крон: ${esc(lastCron || "ещё не запускался")}</p>
<p class="muted">сбой крона: ${lastCronError ? '<span style="color:#ff9b9b">' + esc(lastCronError) + "</span>" : "не было"}</p>
<p class="muted">вебхук: ${esc(lastWebhook || "ещё не проверял")}${lastWebhookFix ? " · чинил: " + esc(lastWebhookFix) : ""}</p>
<p class="muted">рассылка о новом расписании: ${esc(lastAnnounce || "ещё не было")}</p><p class="muted">релиз: ${esc(lastRelease || "ещё не рассылали")}${curVersion ? " · версия " + esc(curVersion) : ""}</p>
${rq ? '<p class="muted">релиз ' + esc(rq.v || "") + " идёт: отправлено " + Number(rq.sent || 0) + " из " + Number(rq.total || 0) + ", ещё не всё</p>" : ""}
${curVersion && !releaseSent && !rq ? '<a class="rel" href="/release?key=' + encodeURIComponent(env.ADMIN_KEY) + "&v=" + encodeURIComponent(curVersion) + '">разослать «что нового»</a>' : ""}
${srcKey ? '<form method="post" action="/admin?key=' + key + '" style="margin-top:8px"><button class="btn btn--ghost" name="action" value="src_reset">Сбросить ключ проверки</button></form>' : ""}
</section>
</div>

<script>
(function () {
  var tabs = document.querySelectorAll("#admTabs [data-tab]");
  var panels = document.querySelectorAll("[data-panel]");
  function show(name) {
    var found = false;
    panels.forEach(function (p) {
      var on = p.dataset.panel === name;
      p.hidden = !on;
      if (on) found = true;
    });
    if (!found) return;
    tabs.forEach(function (t) { t.classList.toggle("on", t.dataset.tab === name); });
    try { localStorage.setItem("chkt.adm.tab", name); } catch (e) {}
  }
  tabs.forEach(function (t) {
    t.addEventListener("click", function () { show(t.dataset.tab); });
  });
  var start = "overview";
  try { start = localStorage.getItem("chkt.adm.tab") || "overview"; } catch (e) {}
  if (!document.querySelector('[data-panel="' + start + '"]')) start = "overview";
  show(start);
})();
</script>
</div></body></html>`;
}

async function adminPreview(env, url, text, audience) {
  const aud = audience === "all" ? "all" : "group";
  const cond = aud === "all" ? "" : " WHERE grp IS NOT NULL AND notify = 1";
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM users" + cond).first();
  const n = row ? Number(row.n || 0) : 0;
  const key = esc(url.searchParams.get("key") || "");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>Проверка рассылки</title>
<style>${ADMIN_CSS}</style></head><body><div class="wrap">
<h1>Проверка рассылки</h1>
<p class="muted">получателей: <b>${n}</b> (${aud === "all" ? "все, кто нажимал Start" : "выбрали группу и не выключили уведомления"})</p>
<p class="pre">${esc(text)}</p>
<form method="post" action="/admin?key=${key}">
<input type="hidden" name="text" value="${esc(text)}">
<input type="hidden" name="audience" value="${aud}">
<button class="btn btn--ghost" name="action" value="bcast_test">Отправить себе</button>
<button class="btn" name="action" value="bcast_send">Разослать ${n}</button>
</form>
<p class="muted">К сообщению добавится кнопка «Открыть расписание». Отменить можно в админке, пока очередь не дошла до конца.</p>
<p><a class="muted" href="/admin?key=${key}">назад</a></p>
</div></body></html>`;
}

async function adminAction(env, req, url) {
  const form = await req.formData();
  const action = String(form.get("action") || "");
  const text = String(form.get("text") || "").trim();
  const audience = String(form.get("audience") || "group");
  const back = (m) => Response.redirect(
    url.origin + "/admin?key=" + encodeURIComponent(env.ADMIN_KEY) + "&m=" + encodeURIComponent(m), 303);

  if (action === "bcast_preview") {
    return new Response(await adminPreview(env, url, text, audience), {
      headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" },
    });
  }
  if (action === "bcast_send") {
    const r = await queueBroadcast(env, text, audience);
    return back(r.ok ? "bcast" : "bcast_fail");
  }
  if (action === "bcast_test") {
    const r = await sendToAdmin(env, text);
    return back(r.ok ? "bcast_test" : "bcast_test_no");
  }
  if (action === "bcast_cancel") {
    await setMeta(env, "broadcast_queue", "");
    return back("bcast_cancel");
  }
  if (action === "admin_chat") {
    const id = String(form.get("chat_id") || "").replace(/[^0-9-]/g, "");
    if (!id) return back("admin_chat_bad");
    await setMeta(env, "admin_chat", id);
    return back("admin_chat");
  }
  if (action === "group_toggle") {
    const id = Number(form.get("chat_id") || 0);
    if (id) await env.DB.prepare("UPDATE group_chats SET active = 1 - active WHERE chat_id = ?").bind(id).run();
    return back("group_toggle");
  }
  if (action === "src_reset") {
    await setMeta(env, "refresh_key", "");
    return back("src_reset");
  }
  if (action === "fb_seen") {
    const id = Number(form.get("id") || 0);
    if (id) await env.DB.prepare("UPDATE feedback SET seen = 1 WHERE id = ?").bind(id).run();
    return back("fb_seen");
  }
  if (action === "fb_reply") {
    const id = Number(form.get("id") || 0);
    const answer = String(form.get("answer") || "").trim().slice(0, 2000);
    if (!id || !answer) return back("fb_reply_no");
    const row = await env.DB.prepare("SELECT chat_id FROM feedback WHERE id = ?").bind(id).first();
    const chatId = row && Number(row.chat_id);
    if (!chatId) return back("fb_reply_no");
    const r = await say(env, chatId, "Ответ на твоё сообщение:\n\n" + answer);
    if (r && r.ok) {
      await env.DB.prepare("UPDATE feedback SET seen = 1, answer = ? WHERE id = ?").bind(answer, id).run();
      return back("fb_reply");
    }
    return back("fb_reply_no");
  }
  return back("");
}

/* ---------- setup ---------- */

async function setup(env, origin) {
  const out = {};
  out.name = await tg(env, "setMyName", { name: "Расписание ЧКТ" });
  out.short = await tg(env, "setMyShortDescription", {
    short_description: "Пары Чебоксарского кооперативного техникума на сегодня и неделю.",
  });
  out.desc = await tg(env, "setMyDescription", {
    description:
      "Расписание занятий ЧКТ без PDF. Выбери группу один раз: покажем, что идёт сейчас, сколько осталось, что дальше и вся неделя. Можно добавить бота в чат группы, тогда расписание будет приходить туда. Данные с официального сайта техникума.",
  });
  out.me = await tg(env, "getMe", {});
  if (out.me && out.me.ok && out.me.result && out.me.result.username) {
    await setMeta(env, "bot_username", out.me.result.username);
  }
  out.commands = await tg(env, "deleteMyCommands", {});
  out.menu = await tg(env, "setChatMenuButton", {
    menu_button: { type: "web_app", text: "Расписание", web_app: { url: APP_URL } },
  });
  out.webhook = await tg(env, "setWebhook", {
    url: origin + "/",
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query", "my_chat_member"],
  });
  out.webhookInfo = await tg(env, "getWebhookInfo", {});
  try {
    const img = await fetch(`${APP_URL}avatar.jpg?t=${Date.now()}`);
    if (img.ok) {
      const form = new FormData();
      form.append("photo", JSON.stringify({ type: "static", photo: "attach://avatar" }));
      form.append("avatar", new Blob([await img.arrayBuffer()], { type: "image/jpeg" }), "avatar.jpg");
      const r = await fetch(`${API}${env.BOT_TOKEN}/setMyProfilePhoto`, { method: "POST", body: form });
      out.photo = await r.json();
    } else {
      out.photo = { ok: false, error: "avatar fetch " + img.status };
    }
  } catch (e) {
    out.photo = { ok: false, error: String(e) };
  }
  return out;
}

/* ---------- вход ---------- */

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (url.pathname === "/setup") {
      const key = url.searchParams.get("key") || req.headers.get("x-setup-key") || "";
      if (!env.WEBHOOK_SECRET || key !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      await setMeta(env, "base_url", url.origin);
      await setMeta(env, "webhook_checked", "0");
      return new Response(JSON.stringify(await setup(env, url.origin)), {
        headers: { "content-type": "application/json" },
      });
    }

    if (url.pathname === "/admin") {
      if (!env.ADMIN_KEY || url.searchParams.get("key") !== env.ADMIN_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      if (req.method === "POST") return adminAction(env, req, url);
      return new Response(await adminPage(env, url), {
        headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" },
      });
    }

    if (url.pathname === "/release") {
      if (!env.ADMIN_KEY || url.searchParams.get("key") !== env.ADMIN_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      const out = await queueRelease(env, url.searchParams.get("v") || "");
      const back = "/admin?key=" + encodeURIComponent(env.ADMIN_KEY);
      const code = out.ok ? (out.queued ? "release_queued" : "release_skip") : "release_fail";
      return new Response(null, { status: 303, headers: { location: back + "&m=" + code } });
    }

    if (url.pathname === "/ping") {
      const g = (url.searchParams.get("g") || "").replace(/[^\wА-Яа-яЁё-]/g, "").slice(0, 24);
      if (g) {
        const lp = localNow();
        await env.DB.prepare(
          "INSERT INTO pings (day, grp, n) VALUES (?, ?, 1) ON CONFLICT(day, grp) DO UPDATE SET n = n + 1"
        ).bind(lp.date, g).run();
      }
      return new Response("ok", {
        headers: { "content-type": "text/plain", "access-control-allow-origin": "*" },
      });
    }

    if (url.pathname === "/visit") {
      if (req.method !== "POST") return new Response("post only", { status: 405 });
      try {
        await recordVisit(env, req);
      } catch (e) {}
      return new Response("ok", {
        headers: { "content-type": "text/plain", "access-control-allow-origin": "*" },
      });
    }

    if (url.pathname === "/feedback") {
      if (req.method !== "POST") return new Response("post only", { status: 405 });
      let code = "error";
      try {
        code = await recordFeedback(env, req);
      } catch (e) {}
      return new Response(code, {
        headers: { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" },
      });
    }

    if (url.pathname === "/source-status") {
      if (req.method !== "POST") return new Response("post only", { status: 405 });
      let out = { ok: false, error: "error" };
      try {
        out = await recordSourceCheck(env, req);
      } catch (e) {}
      return new Response(JSON.stringify(out), {
        status: out.ok ? 200 : 403,
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    if (url.pathname === "/schedule") {
      if (!env.SCHEDULE_KEY || url.searchParams.get("key") !== env.SCHEDULE_KEY) {
        return new Response("forbidden", { status: 403 });
      }
      if (req.method !== "POST") return new Response("post only", { status: 405 });
      let payload = null;
      try {
        payload = await req.json();
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: "не json" }), {
          status: 400, headers: { "content-type": "application/json" },
        });
      }
      const out = await publishSchedule(env, payload, {
        dry: url.searchParams.get("dry") === "1",
        group: url.searchParams.get("group") || "",
      });
      return new Response(JSON.stringify(out), {
        status: out.ok ? 200 : 400,
        headers: { "content-type": "application/json" },
      });
    }

    if (req.method !== "POST") return new Response("ok");

    const secret = req.headers.get("x-telegram-bot-api-secret-token");
    if (secret !== env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });

    let update;
    try {
      update = await req.json();
    } catch (e) {
      return new Response("ok");
    }

    // Один апдейт Телеграм может доставить дважды, если не дождался ответа.
    // Отметка не даёт ответить на него второй раз: жалоба про два приветствия.
    const updateId = Number(update.update_id) || 0;
    if (updateId) {
      const ins = await env.DB.prepare(
        "INSERT OR IGNORE INTO updates_seen (update_id, at) VALUES (?, ?)"
      ).bind(updateId, localNow().date).run();
      if (!ins || !ins.meta || !ins.meta.changes) return new Response("ok");
    }

    if (update.my_chat_member) {
      await onMembership(env, update.my_chat_member);
    } else if (update.message && update.message.chat) {
      if (update.message.chat.type === "private") await onMessage(env, update.message);
      else await onGroupMessage(env, update.message);
    } else if (update.callback_query) {
      const chat = update.callback_query.message && update.callback_query.message.chat;
      if (chat && chat.type !== "private") await onGroupCallback(env, update.callback_query);
      else await onCallback(env, update.callback_query);
    }
    return new Response("ok");
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runCron(env).catch(async (e) => {
      // Сбой крона раньше был невидим: просто «крон давно не запускался».
      // Пишем текст ошибки, его показывает админка на вкладке «Техника».
      try {
        const lp = localNow();
        const msg = String((e && e.message) || e).slice(0, 300);
        await setMeta(env, "last_cron_error", lp.date + " " + lp.hhmm + ": " + msg);
      } catch (e2) {}
    }));
  },
};
