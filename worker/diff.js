// Сравнение расписания и тексты уведомлений.
// Чистые функции: ни сети, ни базы, поэтому проверяются отдельно.

const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря"];

function low(s) {
  return s ? s[0].toLowerCase() + s.slice(1) : s;
}

function roomOf(l) {
  const r = String((l && l.room) || "").trim();
  return r && r !== "-" && r !== "—" ? r : "";
}

function fmtDate(iso) {
  const d = new Date(String(iso) + "T12:00:00Z");
  if (isNaN(d.getTime())) return String(iso);
  return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()];
}

function fmtTime(t) {
  return String(t || "").replace(/\s*[-–]\s*/, "–").trim();
}

function samePair(a, b) {
  return String(a.subject || "") === String(b.subject || "") &&
    String(a.teacher || "") === String(b.teacher || "") &&
    roomOf(a) === roomOf(b) &&
    String(a.time || "") === String(b.time || "");
}

export function diffPairs(before, after) {
  const prev = new Map();
  for (const l of before || []) if (l && l.n > 0) prev.set(Number(l.n), l);
  const seen = new Set();
  const out = [];
  for (const l of after || []) {
    if (!l || !(l.n > 0)) continue;
    const n = Number(l.n);
    seen.add(n);
    const was = prev.get(n);
    if (!was) out.push({ n, kind: "added", after: l });
    else if (!samePair(was, l)) out.push({ n, kind: "changed", before: was, after: l });
  }
  for (const [n, was] of prev) if (!seen.has(n)) out.push({ n, kind: "removed", before: was });
  out.sort((x, y) => x.n - y.n);
  return out;
}

// Возвращает список дней, где что-то поменялось:
// { date, weekday, added, groups: [..], changes: [{ group, diffs }] }
export function diffDays(oldDays, newDays) {
  const before = new Map();
  for (const d of oldDays || []) if (d && d.date) before.set(d.date, d);

  const res = [];
  for (const d of newDays || []) {
    if (!d || !d.date) continue;
    const was = before.get(d.date);
    if (!was) {
      const pairs = {};
      for (const [g, list] of Object.entries(d.groups || {})) {
        const keep = (list || []).filter((l) => l && l.n > 0);
        if (keep.length) pairs[g] = keep;
      }
      const groups = Object.keys(pairs);
      if (groups.length) res.push({ date: d.date, weekday: d.weekday || "", added: true, groups, pairs, changes: [] });
      continue;
    }
    const changes = [];
    for (const [g, list] of Object.entries(d.groups || {})) {
      const diffs = diffPairs((was.groups || {})[g] || [], list || []);
      if (diffs.length) changes.push({ group: g, diffs });
    }
    if (changes.length) {
      res.push({ date: d.date, weekday: d.weekday || "", added: false, groups: changes.map((c) => c.group), changes });
    }
  }
  res.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return res;
}

export function affectedGroups(entries) {
  const set = new Set();
  for (const e of entries || []) for (const g of e.groups || []) set.add(g);
  return [...set];
}

function pairLine(l) {
  let s = l.time ? fmtTime(l.time) + " " : "";
  s += String(l.subject || "").trim();
  const r = roomOf(l);
  if (r) s += ", каб. " + r;
  return s;
}

function describe(d) {
  if (d.kind === "removed") return d.n + " пара отменена: «" + d.before.subject + "»";

  if (d.kind === "added") {
    const l = d.after;
    let s = d.n + " пара добавлена: «" + l.subject + "»";
    if (l.teacher) s += ", " + l.teacher;
    const r = roomOf(l);
    if (r) s += ", каб. " + r;
    if (l.time) s += ", " + fmtTime(l.time);
    return s;
  }

  const was = d.before, now = d.after;
  if (String(was.subject || "") !== String(now.subject || "")) {
    let s = d.n + " пара: вместо «" + was.subject + "» теперь «" + now.subject + "»";
    if (now.teacher && String(now.teacher) !== String(was.teacher || "")) s += " (" + now.teacher + ")";
    if (roomOf(was) !== roomOf(now)) s += ", каб. " + (roomOf(now) || "не указан");
    if (String(was.time || "") !== String(now.time || "")) s += ", " + fmtTime(now.time);
    return s;
  }

  const bits = [];
  if (String(was.teacher || "") !== String(now.teacher || "")) {
    bits.push("преподаватель " + (was.teacher || "не указан") + " → " + (now.teacher || "не указан"));
  }
  if (roomOf(was) !== roomOf(now)) {
    bits.push("кабинет " + (roomOf(was) || "не указан") + " → " + (roomOf(now) || "не указан"));
  }
  if (String(was.time || "") !== String(now.time || "")) {
    bits.push("время " + fmtTime(was.time) + " → " + fmtTime(now.time));
  }
  return d.n + " пара: " + bits.join(", ");
}

function dayBlock(e, group) {
  const head = e.added
    ? "Появилось расписание на " + low(e.weekday) + ", " + fmtDate(e.date)
    : "Расписание на " + low(e.weekday) + ", " + fmtDate(e.date) + " изменилось";
  const lines = [head + ", " + group + ":"];
  if (e.added) {
    const list = ((e.pairs && e.pairs[group]) || []).filter((l) => l && l.n > 0);
    if (!list.length) return "";
    for (const l of list.slice(0, 10)) lines.push(l.n + ". " + pairLine(l));
    if (list.length > 10) lines.push("и ещё " + (list.length - 10) + " пар");
  } else {
    const c = (e.changes || []).find((x) => x.group === group);
    if (!c) return "";
    for (const d of c.diffs) lines.push("• " + describe(d));
  }
  return lines.join("\n");
}

function pack(blocks, limit) {
  const out = [];
  let cur = "";
  for (const b of blocks) {
    if (!b) continue;
    if (cur && cur.length + 2 + b.length > limit) {
      out.push(cur);
      cur = b;
    } else {
      cur = cur ? cur + "\n\n" + b : b;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Тексты для одной группы. Может получиться несколько сообщений,
// если изменений много и всё не влезает в лимит telegram.
export function buildMessages(entries, group, limit) {
  const blocks = [];
  for (const e of entries || []) {
    if (!(e.groups || []).includes(group)) continue;
    blocks.push(dayBlock(e, group));
  }
  return pack(blocks, limit || 3800);
}
