/* Розклад ПФК — клієнтська частина. Дані: data/index.json + data/consultations.json + data/g|t/<slug>.json. */
const DAYS = ["Неділя", "Понеділок", "Вівторок", "Середа", "Четвер", "П'ятниця", "Субота"];
const SHORT = ["Нд", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const MONTHS = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
var SITE = null;       // дані обраної групи або викладача
var INDEX = null;      // список курсів, груп і викладачів
var CONSULT = null;    // графік консультацій (відпрацювань)
var TAB = location.hash.replace("#", "") || "today";
var DAY_MODE = "today";       // "today" | "tomorrow" на першій вкладці
var WEEK_MON = null;          // понеділок обраного тижня (YYYY-MM-DD)
var WEEK_SEL = null;          // обраний день тижня (YYYY-MM-DD)
var PICK_MODE = "student";
var CONSULT_MODE = "today";   // "today" | "week" | "mine"
var CONSULT_Q = "";
var WHERE_Q = "";
var WHERE_SLUG = "";
var WHERE_LOADING = false;
var WHERE_ERR = "";
var TEACHER_CACHE = {};
var INSTALL_OPEN = false;
var INSTALL_OS = typeof navigator !== "undefined" && /iphone|ipad|ipod/i.test(navigator.userAgent || "") ? "ios" : "android";
var COUNT_MODE = "month";   // "week" | "month" | "all"
var COUNT_VAL = "";
var COUNT_DONE = false;
var COUNT_COPIED = false;
if (TAB === "tomorrow") { TAB = "today"; DAY_MODE = "tomorrow"; }
const isTeacher = () => !!(SITE && SITE.kind === "teacher");

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? few : many);
const pluralPairs = (n) => plural(n, "пара", "пари", "пар");
const pluralTeachers = (n) => plural(n, "викладач", "викладачі", "викладачів");
const normSubj = (s) => String(s || "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[«»"'’ʼ.,;]/g, " ").replace(/\s+/g, " ").trim();
const normTeacher = (s) => String(s || "")
  .trim()
  .replace(/^(?:(?:(?:к|д)\.\s*[а-яіїєґ]+\.\s*н\.|д\.\s*ф\.|доц\.|проф\.|ст\.\s*викл\.|викл\.)[\s,]*)+/i, "")
  .replace(/\s+/g, " ")
  .replace(/\.+$/, "")
  .toLowerCase();
const surnameOf = (nt) => nt.split(/\s+/)[0] || "";
function myConsultSlots(items, site) {
  if (!items?.length) return [];
  if (!site) return items;
  if (site.kind === "teacher") return items.filter((c) => c.slug === site.slug);
  const teacherSubjs = new Map();
  const addFrom = (includeChanged) => {
    for (const d of Object.values(site.days || {})) {
      for (const it of d.items || []) {
        if (it.cancelled || (!includeChanged && it.changed) || !it.teacher) continue;
        const k = normTeacher(it.teacher);
        if (!k) continue;
        if (!teacherSubjs.has(k)) teacherSubjs.set(k, new Set());
        if (it.subject) teacherSubjs.get(k).add(normSubj(it.subject));
      }
    }
  };
  addFrom(false);
  if (!teacherSubjs.size) addFrom(true);
  const bySurname = new Map();
  for (const k of teacherSubjs.keys()) {
    const sn = surnameOf(k);
    if (sn.length >= 3) {
      if (!bySurname.has(sn)) bySurname.set(sn, []);
      bySurname.get(sn).push(k);
    }
  }
  const consSlugsBySurname = new Map();
  for (const c of items) {
    for (const nm of [c.teacher, ...(c.aliases || [])]) {
      const sn = surnameOf(normTeacher(nm));
      if (sn.length >= 3) {
        if (!consSlugsBySurname.has(sn)) consSlugsBySurname.set(sn, new Set());
        consSlugsBySurname.get(sn).add(c.slug);
      }
    }
  }
  const matched = [];
  for (const c of items) {
    const names = [c.teacher, ...(c.aliases || [])].map(normTeacher).filter(Boolean);
    let keys = names.filter((n) => teacherSubjs.has(n));
    if (!keys.length) {
      for (const n of names) {
        const sn = surnameOf(n);
        if (sn.length >= 3 && consSlugsBySurname.get(sn)?.size === 1 && bySurname.has(sn)) {
          keys = bySurname.get(sn);
          break;
        }
      }
    }
    if (keys.length) matched.push({ c, keys });
  }
  const bySlug = new Map();
  for (const m of matched) {
    if (!bySlug.has(m.c.slug)) bySlug.set(m.c.slug, []);
    bySlug.get(m.c.slug).push(m);
  }
  const keepIds = new Set();
  for (const arr of bySlug.values()) {
    if (arr.length === 1) { keepIds.add(arr[0].c.id); continue; }
    const subjs = new Set();
    for (const m of arr) for (const k of m.keys) for (const s of teacherSubjs.get(k) || []) subjs.add(s);
    const refined = arr.filter((m) => (m.c.subjects || []).some((s) => subjs.has(normSubj(s))));
    for (const m of (refined.length ? refined : arr)) keepIds.add(m.c.id);
  }
  return items.filter((c) => keepIds.has(c.id));
}

/* ---------- іконки (у стилі Lucide, MIT) ---------- */
const I = {
  scale: '<path d="M12 3v18M7 21h10M5 7h14M5 7l-3 7a3 3 0 0 0 6 0L5 7zM19 7l-3 7a3 3 0 0 0 6 0l-3-7z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  chart: '<path d="M3 3v18h18"/><path d="M7 15l4-4 3 3 5-6"/>',
  calc: '<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M8 6h8M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01M8 19h8"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5v14z"/><path d="M6.5 17A2.5 2.5 0 0 0 4 19.5 2.5 2.5 0 0 0 6.5 22H20v-5"/>',
  pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  flask: '<path d="M9 3h6M10 3v6L4.5 19A2 2 0 0 0 6.3 22h11.4a2 2 0 0 0 1.8-3L14 9V3"/><path d="M7 15h10"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  lang: '<path d="M5 8l6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  landmark: '<path d="M3 22h18M6 18v-7M10 18v-7M14 18v-7M18 18v-7M12 2l9 5H3z"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
  run: '<circle cx="13" cy="4" r="2"/><path d="M4 22l4-6 3 2 2-5 3 3h4M10 12l-2-3 4-2 3 3"/>',
  cap: '<path d="M22 10L12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 2 9 2 12 0v-5"/>',
  coffee: '<path d="M17 8h1a4 4 0 0 1 0 8h-1M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4z"/><path d="M6 2v2M10 2v2M14 2v2"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
  cal: '<rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18M12 14v5M9.5 16.5h5"/>',
  phone: '<rect x="6" y="2" width="12" height="20" rx="3"/><path d="M11 18h2"/>',
  bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 17h6"/>',
  ext: '<path d="M15 3h6v6M10 14L21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/>',
  pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
};
const svg = (k) => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[k] || I.cap}</svg>`;

/* ---------- тема (світла / темна / системна) ---------- */
function currentThemeMode() {
  const saved = localStorage.getItem("theme");
  return saved === "light" || saved === "dark" ? saved : "auto";
}
function resolvedTheme() {
  const m = currentThemeMode();
  if (m === "light" || m === "dark") return m;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}
function applyTheme(mode) {
  if (mode === "light" || mode === "dark") {
    localStorage.setItem("theme", mode);
    if (document.documentElement) document.documentElement.dataset.theme = mode;
  } else {
    if (localStorage.removeItem) localStorage.removeItem("theme"); else localStorage.setItem("theme", "");
    if (document.documentElement) delete document.documentElement.dataset.theme;
  }
  const actual = resolvedTheme();
  const btn = $("#theme-btn");
  if (btn) {
    btn.innerHTML = svg(actual === "dark" ? "sun" : "moon");
    btn.setAttribute("aria-label", actual === "dark" ? "Увімкнути світлу тему" : "Увімкнути темну тему");
  }
  const color = actual === "dark" ? "#15132A" : "#3E3577";
  document.querySelectorAll?.('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", color));
}

function subjectIcon(name) {
  const n = (name || "").toLowerCase();
  if (n.includes("теорія права") || n.includes("право")) return "scale";
  if (n.includes("захист")) return "shield";
  if (n.includes("економ")) return "chart";
  if (n.includes("математ")) return "calc";
  if (n.includes("літератур")) return "book";
  if (n.includes("українська мова") || n.includes("мова (за")) return "pen";
  if (n.includes("природн") || n.includes("хім") || n.includes("біолог")) return "flask";
  if (n.includes("історія")) return "landmark";
  if (n.includes("іноземна") || n.includes("англ")) return "lang";
  if (n.includes("інформат") || n.includes("комп")) return "monitor";
  if (n.includes("кураторськ")) return "users";
  if (n.includes("фізичн")) return "run";
  if (n.includes("всесвіт") || n.includes("географ")) return "globe";
  return "cap";
}
/* стабільні кольори предметів (усі ≥ 7:1 WCAG AAA на білому) */
const PALETTE = ["#075985", "#3E3577", "#0F5E46", "#9A3412", "#8B1E4F", "#155E75", "#5B21B6", "#991B1B", "#3F6212", "#6B21A8"];
function subjectColor(name) {
  let h = 0;
  for (const ch of (name || "").toLowerCase()) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/* ---------- час (Київ) ---------- */
function kyivNow() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t).value;
  const hh = g("hour") === "24" ? "00" : g("hour");
  return { iso: `${g("year")}-${g("month")}-${g("day")}`, hm: `${hh}:${g("minute")}`, sec: (+hh) * 3600 + (+g("minute")) * 60 + (+g("second")) };
}
const toSec = (hm) => { const [h, m] = hm.split(":").map(Number); return h * 3600 + m * 60; };
function addDays(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const dow = (iso) => new Date(iso + "T12:00:00Z").getUTCDay();
const mondayOf = (iso) => addDays(iso, dow(iso) === 0 ? -6 : 1 - dow(iso));
const ddmm = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
function dur(s) {
  s = Math.max(0, Math.round(s / 60));
  const h = Math.floor(s / 60), m = s % 60;
  return h ? `${h} год ${m} хв` : `${m} хв`;
}
function findDay(iso) {
  const d = SITE.days[iso];
  if (d) return { date: iso, items: d.items, url: d.url || "" };
  return { date: iso, items: [], error: [0, 6].includes(dow(iso)) ? null : "Розклад на цю дату ще не опубліковано" };
}
const live = (day) => (day.items || []).filter((i) => !i.cancelled);

function consultSlotsForTeacher(nameOrSlug) {
  const items = (CONSULT && CONSULT.items) || [];
  if (!nameOrSlug || !items.length) return [];
  const raw = String(nameOrSlug).trim().toLowerCase();
  const q = normTeacher(nameOrSlug);
  const base = surnameOf(q);
  return items.filter((c) => {
    const names = [c.teacher, ...(c.aliases || [])].map(normTeacher);
    return c.slug === raw || names.includes(q)
      || (base.length >= 3 && names.some((n) => n.startsWith(base + " ")));
  });
}
function fmtConsultSummary(slots) {
  return slots.map((c) => `${SHORT[c.day_num].toLowerCase()} ${c.start}–${c.end}`).join(", ");
}

/* ---------- компоненти ---------- */
function lessonHTML(it, state, dayUrl = "") {
  const c = it.cancelled ? "#8F1D21" : subjectColor(it.subject);
  const cls = ["lesson", "fade"];
  if (state === "now") cls.push("now");
  if (state === "done") cls.push("done");
  if (it.cancelled) cls.push("cancelled");
  const chip = it.type ? `<span class="chip ${it.type === "Лк" ? "lk" : "pr"}">${it.type === "Лк" ? "Лекція" : it.type === "Пр" ? "Практичне" : esc(it.type)}</span>` : "";
  const room = it.room ? (/^\d+$/.test(it.room) ? `ауд. ${esc(it.room)}` : esc(it.room)) : "";
  const grpChip = isTeacher() && it.group_label ? `<span class="chip grp">${esc(it.group_label)}</span>` : "";
  const info = isTeacher()
    ? [grpChip, it.choice ? "за вибором" : "", it.online ? "онлайн" : (room && room !== "потік" ? room : it.stream ? "потік" : "")].filter(Boolean).map((x) => x.startsWith("<span") ? x : `<span>${x}</span>`).join("")
    : [it.subgroup ? `${it.subgroup} підгр.` : it.choice ? "за вибором" : "", it.teacher ? esc(it.teacher) : "", it.online ? "онлайн" : room].filter(Boolean).map((x) => `<span>${x}</span>`).join("");
  let consultRow = "";
  if (!isTeacher() && !it.cancelled && it.teacher) {
    const cslots = consultSlotsForTeacher(it.teacher);
    if (cslots.length) {
      consultRow = `<button type="button" class="consult-hint" data-find-consult="${esc(cslots[0].teacher)}" aria-label="Консультація викладача ${esc(cslots[0].teacher)}: ${esc(fmtConsultSummary(cslots))}">${svg("clock")}<span>Консультація: ${esc(fmtConsultSummary(cslots))}</span></button>`;
    }
  }
  let note = "";
  if (it.cancelled) note = `<div class="note">${esc(it.cancel_note || "Вікно — пари немає")}</div>`;
  else if (it.changed) note = `<div class="note">Заміна${it.was ? ` · було: ${esc(it.was)}` : ""}</div>`;
  else if (it.doubt) note = `<div class="note warn">⚠ Можлива неточність у PDF — ${dayUrl ? `<a href="${esc(dayUrl)}" target="_blank" rel="noopener">звірте з офіційним розкладом</a>` : "звірте з офіційним розкладом"}</div>`;
  return `<article class="${cls.join(" ")}" style="--c:${c};--cs:${c}18">
    <div class="when"><span class="n">${it.pair}</span><span class="t">${esc(it.start)}</span></div>
    <div class="what">
      <div class="row1"><span class="ic">${svg(subjectIcon(it.subject))}</span><span class="name">${esc(it.subject)}</span></div>
      <div class="info">${chip}<span>${esc(it.start)}–${esc(it.end)}</span>${info}</div>${consultRow}${note}
    </div></article>`;
}

function dayListHTML(day, isToday) {
  const wd = dow(day.date);
  if ((wd === 0 || wd === 6) && !day.items.length) return `<div class="empty">${svg("coffee")}Вихідний — відпочивай</div>`;
  if (day.error) return `<div class="empty">${svg("file")}${esc(day.error)}<br><small>Щойно коледж його викладе — він з'явиться тут сам</small></div>`;
  if (!day.items.length) return `<div class="empty">${svg("check")}Пар немає</div>`;
  const now = kyivNow().sec;
  const out = [];
  day.items.forEach((it, k) => {
    let st = "";
    if (isToday && !it.cancelled) st = now >= toSec(it.end) ? "done" : now >= toSec(it.start) ? "now" : "";
    out.push(lessonHTML(it, st, day.url));
    const nx = day.items[k + 1];
    if (nx && !it.cancelled && !nx.cancelled) {
      const gap = (toSec(nx.start) - toSec(it.end)) / 60;
      if (gap >= 20) out.push(`<div class="break">перерва ${gap} хв</div>`);
    }
  });
  return `<div class="list">${out.join("")}</div>`;
}

function heroHTML(day) {
  const wd = dow(day.date);
  const L = live(day);
  const now = kyivNow().sec;
  if (day.error || !L.length) {
    const nextIso = nextSchoolDay(1);
    const nd = findDay(nextIso);
    const first = live(nd)[0];
    return `<section class="hero calm fade"><div class="label">${wd === 0 || wd === 6 ? "Вихідний" : "Сьогодні пар немає"}</div>
      <div class="big">${first ? `${DAYS[dow(nextIso)]}: перша пара о ${esc(first.start)}` : "Відпочивай"}</div>
      <div class="meta">${first ? esc(first.subject) : ""}</div></section>`;
  }
  const cur = L.find((i) => now >= toSec(i.start) && now < toSec(i.end));
  const nxt = L.find((i) => toSec(i.start) > now);
  if (cur) {
    const total = toSec(cur.end) - toSec(cur.start), passed = now - toSec(cur.start);
    const curWho = isTeacher() ? cur.group_label : cur.teacher;
    return `<section class="hero fade"><div class="label">Зараз · ${cur.pair} пара</div>
      <div class="big">${esc(cur.subject)}</div>
      <div class="meta">${[curWho, cur.room && /^\d+$/.test(cur.room) ? "ауд. " + cur.room : cur.room].filter(Boolean).map(esc).join(" · ")}</div>
      <div class="timer" aria-live="polite"><b data-countdown="${toSec(cur.end)}">${dur(toSec(cur.end) - now)}</b><span>до кінця</span></div>
      <div class="bar"><i style="width:${Math.min(100, (passed / total) * 100).toFixed(1)}%"></i></div>
      ${nxt ? `<div class="meta" style="margin-top:10px">Далі о ${esc(nxt.start)} — ${esc(nxt.subject)}${isTeacher() && nxt.group_label ? ` (${esc(nxt.group_label)})` : ""}</div>` : `<div class="meta" style="margin-top:10px">Це остання пара сьогодні</div>`}</section>`;
  }
  if (nxt) {
    const first = nxt === L[0];
    return `<section class="hero fade"><div class="label">${first ? "Перша пара" : "Наступна пара"} · ${nxt.pair}</div>
      <div class="big">${esc(nxt.subject)}</div>
      <div class="meta">о ${esc(nxt.start)}${isTeacher() && nxt.group_label ? ` · ${esc(nxt.group_label)}` : ""}${nxt.room && /^\d+$/.test(nxt.room) ? " · ауд. " + esc(nxt.room) : ""}</div>
      <div class="timer" aria-live="polite"><b data-countdown="${toSec(nxt.start)}">${dur(toSec(nxt.start) - now)}</b><span>до початку</span></div></section>`;
  }
  return `<section class="hero calm fade"><div class="label">На сьогодні все</div><div class="big">Пари закінчились</div>
    <div class="meta">${(() => { const n = nextSchoolDay(1); const f = live(findDay(n))[0]; return f ? `${DAYS[dow(n)]}: перша о ${esc(f.start)} — ${esc(f.subject)}` : ""; })()}</div></section>`;
}

function nextSchoolDay(offset) {
  let o = offset;
  const t = kyivNow().iso;
  while ([0, 6].includes(dow(addDays(t, o)))) o++;
  return addDays(t, o);
}

function availWeeks(today) {
  const curMon = mondayOf(today);
  const startMon = [0, 6].includes(dow(today)) ? addDays(curMon, 7) : curMon;
  const set = new Set([startMon]);
  for (const iso of Object.keys((SITE && SITE.days) || {})) set.add(mondayOf(iso));
  return { startMon, weeks: [...set].sort() };
}

function teacherConsultCardHTML() {
  if (!isTeacher()) return "";
  const slots = consultSlotsForTeacher(SITE.slug) || [];
  if (!slots.length) return "";
  return `<button type="button" class="consult-bar" data-find-consult="${esc(SITE.teacher)}" aria-label="Відпрацювання: ${esc(fmtConsultSummary(slots))}">
    <span class="cb-ic">${svg("clock")}</span>
    <span class="cb-body"><b>Консультація: ${esc(fmtConsultSummary(slots))}</b><small>Аудиторію уточнюйте у викладача · натисніть, щоб переглянути графік</small></span>
  </button>`;
}

function consultHTML() {
  const items = (CONSULT && CONSULT.items) || [];
  if (!items.length) return `<div class="section-title"><h2>Відпрацювання</h2></div><div class="empty">${svg("clock")}Графік консультацій ще завантажується або поки недоступний.</div>`;
  const kn = kyivNow();
  const todayWd = dow(kn.iso);
  const nowSec = kn.sec;
  const liveNow = items.filter((c) => c.day_num === todayWd && toSec(c.start) <= nowSec && nowSec < toSec(c.end));
  const laterToday = items.filter((c) => c.day_num === todayWd && toSec(c.start) > nowSec).sort((a, b) => toSec(a.start) - toSec(b.start));
  let liveBar = "";
  if (liveNow.length) {
    const nextOne = laterToday[0];
    const maxEnd = liveNow.map((c) => c.end).sort().pop();
    const meta = nextOne ? `Далі: ${nextOne.teacher} о ${nextOne.start}` : `До ${maxEnd} · аудиторію уточнюйте у викладача`;
    liveBar = `<div class="consult-live fade" role="status"><span class="chip live">● зараз</span><div class="cl-body"><b>Консультують ${liveNow.length} ${pluralTeachers(liveNow.length)}</b><small>${esc(meta)}</small></div></div>`;
  }

  const qRaw = CONSULT_Q.trim();
  const qNorm = normSubj(qRaw);
  const qLow = qRaw.toLowerCase();
  let shown;
  if (qLow) {
    shown = items.filter((c) =>
      c.teacher.toLowerCase().includes(qLow)
      || (c.full_name || "").toLowerCase().includes(qLow)
      || (c.aliases || []).some((a) => a.toLowerCase().includes(qLow))
      || (c.subjects || []).some((s) => s.toLowerCase().includes(qLow) || (qNorm && normSubj(s).includes(qNorm)))
    );
  } else if (CONSULT_MODE === "today") {
    shown = items.filter((c) => c.day_num === todayWd);
  } else if (CONSULT_MODE === "mine") {
    shown = myConsultSlots(items, SITE);
  } else {
    shown = items;
  }

  const seg = `<div class="seg seg-3" role="tablist" aria-label="Фільтр відпрацювань">
    <button type="button" role="tab" aria-selected="${CONSULT_MODE === "today"}" tabindex="${CONSULT_MODE === "today" ? 0 : -1}" data-cmode="today" class="${CONSULT_MODE === "today" ? "active" : ""}">Сьогодні</button>
    <button type="button" role="tab" aria-selected="${CONSULT_MODE === "week"}" tabindex="${CONSULT_MODE === "week" ? 0 : -1}" data-cmode="week" class="${CONSULT_MODE === "week" ? "active" : ""}">Тиждень</button>
    <button type="button" role="tab" aria-selected="${CONSULT_MODE === "mine"}" tabindex="${CONSULT_MODE === "mine" ? 0 : -1}" data-cmode="mine" class="${CONSULT_MODE === "mine" ? "active" : ""}">Мої предмети</button>
  </div>`;
  const search = `<div class="search-wrap"><label class="sr-only" for="consult-q">Пошук консультацій за предметом або викладачем</label>
    <input type="search" id="consult-q" class="search-input" value="${esc(CONSULT_Q)}" placeholder="Предмет або викладач, напр. «Теорія права»…" autocomplete="off"></div>`;
  const secTitle = qLow
    ? `<div class="section-title"><h2>Результати пошуку</h2><span>${shown.length}</span></div>`
    : CONSULT_MODE === "today"
      ? `<div class="section-title"><h2>${DAYS[todayWd] || "Сьогодні"}, ${ddmm(kn.iso)}</h2><span>${shown.length}</span></div>`
      : CONSULT_MODE === "mine"
        ? `<div class="section-title"><h2>${isTeacher() ? "Мої консультації" : "Мої викладачі (" + esc(SITE.group) + ")"}</h2><span>${shown.length}</span></div>`
        : `<div class="section-title"><h2>Увесь тиждень</h2><span>${shown.length}</span></div>`;

  const cards = shown.length
    ? `<div class="list">${shown.map((c) => {
        const isLive = c.day_num === todayWd && toSec(c.start) <= nowSec && nowSec < toSec(c.end);
        const showDay = qLow || CONSULT_MODE !== "today";
        return `<article class="lesson fade ${isLive ? "now" : ""}">
          <div class="when consult-slot ${isLive ? "live" : ""}">
            <span class="n">${showDay ? SHORT[c.day_num] : esc(c.start)}</span>
            <span class="t">${showDay ? `${esc(c.start)}–${esc(c.end)}` : esc(c.end)}</span>
          </div>
          <div class="what">
            <div class="row1"><span class="name">${esc(c.teacher)}</span>${isLive ? `<span class="chip live">● зараз</span>` : ""}</div>
            <div class="info"><span>${esc((c.subjects || []).join("; "))}</span></div>
            <div class="muted" style="font-size:.78rem;margin-top:4px">${esc(c.day)} ${esc(c.start)}–${esc(c.end)} · аудиторію уточнюйте у викладача</div>
          </div>
        </article>`;
      }).join("")}</div>`
    : `<div class="empty">${svg("clock")}${qLow ? `Нічого не знайдено за запитом «${esc(qRaw)}»` : CONSULT_MODE === "today" ? "Сьогодні консультацій немає — відкрийте «Тиждень» або «Мої предмети»" : "Не знайдено консультацій для обраного фільтра"}</div>`;

  const srcCard = (CONSULT.sources || []).length
    ? `<div class="section-title"><h2>Офіційні графіки (PDF)</h2></div><div class="card">${CONSULT.sources.map((s) =>
        `<a class="link-row" href="${esc(s.url)}" target="_blank" rel="noopener">${svg("file")}<div>${esc(s.title)}<small>nlu.edu.ua</small></div></a>`).join("")}</div>`
    : "";

  return liveBar + search + seg + secTitle + cards + srcCard;
}

/* ---------- вкладки ---------- */
/* ---------- де викладач зараз ---------- */
const normTeacherSearch = (s) => normTeacher(s).replace(/[.,'’ʼ\-\s]+/g, "");
function teacherItemTimes(it) {
  const b = INDEX?.bells?.[String(it.pair)];
  const start = it.start || b?.[0] || "";
  const end = it.end || b?.[1] || "";
  return { start, end, startSec: start ? toSec(start) : 0, endSec: end ? toSec(end) : 0 };
}
function resolveTeacherRoom(it) {
  if (!it) return "ауд. не вказано";
  if (it.online) return "дистанційно";
  const raw = String(it.room || "").trim();
  if (raw && raw.toLowerCase() !== "потік") {
    return /^\d+(?:\s*,\s*\d+)*$/.test(raw) ? `ауд. ${raw}` : raw;
  }
  const byName = new Map();
  for (const gs of Object.values(INDEX?.courses || {})) {
    for (const g of gs) if (g.room) byName.set(g.name.toLowerCase(), String(g.room).trim());
  }
  const groups = it.groups?.length ? it.groups : (it.group_label ? [it.group_label] : []);
  const rooms = [...new Set(groups.map((gn) => byName.get(String(gn).toLowerCase())).filter(Boolean))];
  if (rooms.length) {
    const joined = rooms.join(", ");
    return /^\d+(?:\s*,\s*\d+)*$/.test(joined) ? `ауд. ${joined}` : joined;
  }
  return "ауд. не вказано";
}
function myGroupTeachers() {
  if (!SITE || isTeacher() || !INDEX?.teachers?.length) return [];
  const byKey = new Map(), bySur = new Map();
  for (const t of INDEX.teachers) {
    for (const nm of [t.name, ...(t.aliases || [])]) {
      const k = normTeacherSearch(nm);
      if (k) byKey.set(k, t);
      const sn = surnameOf(normTeacher(nm));
      if (sn.length >= 3) {
        if (!bySur.has(sn)) bySur.set(sn, new Set());
        bySur.get(sn).add(t.slug);
      }
    }
  }
  const bySlug = new Map(INDEX.teachers.map((t) => [t.slug, t]));
  const found = new Map();
  for (const d of Object.values(SITE.days || {})) {
    for (const it of d.items || []) {
      if (it.cancelled || !it.teacher) continue;
      let t = byKey.get(normTeacherSearch(it.teacher));
      if (!t) {
        const slugs = bySur.get(surnameOf(normTeacher(it.teacher)));
        if (slugs?.size === 1) t = bySlug.get([...slugs][0]);
      }
      if (t) found.set(t.slug, t);
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, "uk"));
}
async function loadTeacherForWhere(slug) {
  WHERE_SLUG = slug;
  WHERE_ERR = "";
  if (TEACHER_CACHE[slug]) { WHERE_LOADING = false; render(); return; }
  WHERE_LOADING = true;
  render();
  try {
    const r = await fetch(`data/t/${slug}.json?` + encodeURIComponent(INDEX?.hash || Date.now()), { cache: "no-cache" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    TEACHER_CACHE[slug] = await r.json();
  } catch (e) {
    WHERE_ERR = "Не вдалося завантажити розклад викладача. Перевір інтернет і спробуй ще раз.";
  } finally {
    WHERE_LOADING = false;
    render();
  }
}
function locateTeacherNow(tDoc) {
  const kn = kyivNow();
  const todayIso = kn.iso, nowSec = kn.sec, todayWd = dow(todayIso);
  const todayDay = tDoc.days?.[todayIso] || null;
  const withTm = (it) => { const t = teacherItemTimes(it); return { ...it, _start: t.start, _end: t.end, _startSec: t.startSec, _endSec: t.endSec }; };
  const todayItems = (todayDay?.items || []).map(withTm).sort((a, b) => a._startSec - b._startSec || a.pair - b.pair);
  const liveToday = todayItems.filter((it) => !it.cancelled);
  const cancelledToday = todayItems.filter((it) => it.cancelled);
  const currentLessons = liveToday.filter((it) => it._start && it._end && it._startSec <= nowSec && nowSec < it._endSec);
  const cancelledNow = cancelledToday.find((it) => it._start && it._end && it._startSec <= nowSec && nowSec < it._endSec) || null;
  const prevLesson = [...liveToday].reverse().find((it) => it._end && it._endSec <= nowSec) || null;
  const nextLessonToday = liveToday.find((it) => it._start && it._startSec > nowSec) || null;

  const cSlots = consultSlotsForTeacher(tDoc.slug || tDoc.teacher);
  const todayConsults = cSlots.filter((c) => c.day_num === todayWd).sort((a, b) => toSec(a.start) - toSec(b.start));
  const currentConsult = todayConsults.find((c) => toSec(c.start) <= nowSec && nowSec < toSec(c.end)) || null;
  const nextConsultToday = todayConsults.find((c) => toSec(c.start) > nowSec) || null;

  let nextFutureLesson = null;
  for (const iso of Object.keys(tDoc.days || {}).sort()) {
    if (iso <= todayIso) continue;
    const fut = (tDoc.days[iso]?.items || []).filter((it) => !it.cancelled).map(withTm).sort((a, b) => a._startSec - b._startSec || a.pair - b.pair);
    if (fut.length) { nextFutureLesson = { iso, item: fut[0] }; break; }
  }
  let nextConsult = null;
  if (nextConsultToday) nextConsult = { slot: nextConsultToday, offset: 0 };
  else {
    for (let off = 1; off <= 7; off++) {
      const wd = (todayWd + off) % 7;
      const ds = cSlots.filter((c) => c.day_num === wd).sort((a, b) => toSec(a.start) - toSec(b.start));
      if (ds.length) { nextConsult = { slot: ds[0], offset: off }; break; }
    }
  }

  let state = "empty", reason = "";
  if (currentLessons.length) state = "lesson";
  else if (currentConsult) state = "consult";
  else if (todayDay && (nextLessonToday || nextConsultToday)) {
    state = "break";
    if (cancelledNow) reason = "cancelled_window";
    else if (!nextLessonToday && nextConsultToday) reason = "before_consult";
    else if (!prevLesson && nextLessonToday) reason = "before";
    else if (prevLesson && nextLessonToday) {
      reason = nextLessonToday.pair - prevLesson.pair <= 1 && (nextLessonToday._startSec - prevLesson._endSec) <= 35 * 60 ? "break" : "window";
    }
  } else if ([0, 6].includes(todayWd) && !todayItems.length) state = "weekend";
  else if (!todayDay) state = "unpublished";
  else if (liveToday.length) state = "done";
  else if (cancelledToday.length) state = "cancelled_day";

  return { todayIso, todayWd, nowSec, todayItems, currentLessons, cancelledNow, nextLessonToday, todayConsults, currentConsult, nextConsultToday, nextFutureLesson, nextConsult, state, reason };
}
function whereStatusHTML(tDoc) {
  const loc = locateTeacherNow(tDoc);
  let hero = "";
  if (loc.state === "lesson") {
    const cur = loc.currentLessons[0];
    const rm = resolveTeacherRoom(cur);
    const total = cur._endSec - cur._startSec, passed = loc.nowSec - cur._startSec;
    const nxt = loc.nextLessonToday;
    hero = `<section class="hero fade">
      <div class="label">Зараз · ${cur.pair} пара · ${esc(tDoc.teacher)}</div>
      <div class="big">${esc(((cur.type || "") + " " + cur.subject).trim())}</div>
      <div class="meta">${cur.group_label ? esc(cur.group_label) + " · " : ""}${esc(cur._start)}–${esc(cur._end)}${cur.changed ? " · Заміна" : ""}</div>
      <div class="where-room">${svg("pin")}<span>${esc(rm)}</span></div>
      <div class="timer" aria-live="polite"><b data-countdown="${cur._endSec}">${dur(cur._endSec - loc.nowSec)}</b><span>до кінця</span></div>
      <div class="bar"><i style="width:${Math.min(100, (passed / total) * 100).toFixed(1)}%"></i></div>
      ${nxt ? `<div class="meta" style="margin-top:10px">Далі о ${esc(nxt._start)} — ${esc(resolveTeacherRoom(nxt))} (${esc(nxt.group_label || "—")})</div>` : loc.nextConsultToday ? `<div class="meta" style="margin-top:10px">Далі консультація о ${esc(loc.nextConsultToday.start)}–${esc(loc.nextConsultToday.end)}</div>` : `<div class="meta" style="margin-top:10px">Це остання пара сьогодні</div>`}
    </section>`;
  } else if (loc.state === "consult") {
    const c = loc.currentConsult;
    const stS = toSec(c.start), enS = toSec(c.end), total = enS - stS, passed = loc.nowSec - stS;
    hero = `<section class="hero fade">
      <div class="label">Зараз · Консультація · ${esc(tDoc.teacher)}</div>
      <div class="big">Відпрацювання та консультація</div>
      <div class="meta">${esc(c.start)}–${esc(c.end)} · ${(c.subjects || []).map(esc).join("; ")}</div>
      <div class="where-room">${svg("pin")}<span>Аудиторію уточнюйте у викладача</span></div>
      <div class="timer" aria-live="polite"><b data-countdown="${enS}">${dur(enS - loc.nowSec)}</b><span>до кінця</span></div>
      <div class="bar"><i style="width:${Math.min(100, (passed / total) * 100).toFixed(1)}%"></i></div>
    </section>`;
  } else if (loc.state === "break") {
    const lblMap = {
      cancelled_window: `Вікно (${esc(loc.cancelledNow?.cancel_note || "пару скасовано")})`,
      before: "Пари ще не почалися",
      break: "Зараз перерва",
      window: "Зараз вікно",
      before_consult: "Попереду консультація",
    };
    const nx = loc.nextLessonToday, nc = loc.nextConsultToday;
    if (nx) {
      hero = `<section class="hero fade">
        <div class="label">${lblMap[loc.reason] || "Перерва"} · ${esc(tDoc.teacher)}</div>
        <div class="big">Наступна: ${esc(nx.subject)}</div>
        <div class="meta">${nx.pair} пара · ${esc(nx._start)}–${esc(nx._end)}${nx.group_label ? " · " + esc(nx.group_label) : ""}${nx.changed ? " · Заміна" : ""}</div>
        <div class="where-room">${svg("pin")}<span>${esc(resolveTeacherRoom(nx))}</span></div>
        <div class="timer" aria-live="polite"><b data-countdown="${nx._startSec}">${dur(nx._startSec - loc.nowSec)}</b><span>до початку</span></div>
      </section>`;
    } else if (nc) {
      const stS = toSec(nc.start);
      hero = `<section class="hero fade">
        <div class="label">${lblMap[loc.reason] || "Перерва"} · ${esc(tDoc.teacher)}</div>
        <div class="big">Консультація о ${esc(nc.start)}</div>
        <div class="meta">${esc(nc.start)}–${esc(nc.end)} · аудиторію уточнюйте у викладача</div>
        <div class="timer" aria-live="polite"><b data-countdown="${stS}">${dur(stS - loc.nowSec)}</b><span>до початку</span></div>
      </section>`;
    }
  } else {
    const idleLabel = { weekend: "Вихідний", done: "На сьогодні все", cancelled_day: "Пари скасовано", unpublished: "Не опубліковано", empty: "Сьогодні пар немає" }[loc.state];
    const fut = loc.nextFutureLesson;
    const futDay = fut ? (fut.iso === addDays(loc.todayIso, 1) ? "Завтра" : `${DAYS[dow(fut.iso)]}, ${ddmm(fut.iso)}`) : "";
    const nc = loc.nextConsult;
    const ncText = nc ? `Відпрацювання: ${nc.offset === 0 ? "сьогодні" : nc.offset === 1 ? "завтра" : nc.slot.day}, ${nc.slot.start}–${nc.slot.end}` : "";
    hero = `<section class="hero calm fade">
      <div class="label">${idleLabel} · ${esc(tDoc.teacher)}</div>
      <div class="big">${fut ? `${futDay}: ${esc(fut.item._start)} · ${esc(resolveTeacherRoom(fut.item))}` : "Найближчих пар не знайдено"}</div>
      <div class="meta">${fut ? `${fut.item.group_label ? esc(fut.item.group_label) + " · " : ""}${esc(fut.item.subject)}` : ""}${fut && ncText ? " · " : ""}${esc(ncText)}</div>
    </section>`;
  }

  const routeRows = [];
  for (const it of loc.todayItems) {
    const rm = resolveTeacherRoom(it);
    const isNow = !it.cancelled && it._startSec <= loc.nowSec && loc.nowSec < it._endSec;
    const isDone = !it.cancelled && loc.nowSec >= it._endSec;
    const cls = ["lesson", "fade", isNow ? "now" : "", isDone ? "done" : "", it.cancelled ? "cancelled" : ""].filter(Boolean).join(" ");
    const c = it.cancelled ? "#8F1D21" : subjectColor(it.subject);
    routeRows.push(`<article class="${cls}" style="--c:${c};--cs:${c}18">
      <div class="when"><span class="n">${it.pair}</span><span class="t">${esc(it._start)}</span></div>
      <div class="what">
        <div class="row1"><span class="ic">${svg(subjectIcon(it.subject))}</span><span class="name">${esc(it.subject)}</span></div>
        <div class="info">${it.group_label ? `<span class="chip grp">${esc(it.group_label)}</span>` : ""}<span>${esc(it._start)}–${esc(it._end)}</span><span><b>${esc(rm)}</b></span></div>
        ${it.cancelled ? `<div class="note">${esc(it.cancel_note || "Пару скасовано")}</div>` : it.changed ? `<div class="note">Заміна</div>` : ""}
      </div></article>`);
  }
  for (const c of loc.todayConsults) {
    const cNow = toSec(c.start) <= loc.nowSec && loc.nowSec < toSec(c.end);
    routeRows.push(`<article class="lesson fade ${cNow ? "now" : ""}">
      <div class="when consult-slot ${cNow ? "live" : ""}"><span class="n">${esc(c.start)}</span><span class="t">${esc(c.end)}</span></div>
      <div class="what">
        <div class="row1"><span class="name">Консультація / відпрацювання</span>${cNow ? `<span class="chip live">● зараз</span>` : ""}</div>
        <div class="info"><span>${esc((c.subjects || []).join("; "))}</span></div>
        <div class="muted" style="font-size:.78rem;margin-top:4px">Аудиторію уточнюйте у викладача</div>
      </div></article>`);
  }
  const route = routeRows.length
    ? `<div class="section-title"><h2>Маршрут на сьогодні</h2><span>${DAYS[loc.todayWd]}, ${ddmm(loc.todayIso)}</span></div><div class="list">${routeRows.join("")}</div>`
    : "";
  const actions = `<div class="where-actions">
    <button type="button" class="where-btn primary" id="where-open-full">Відкрити тиждень викладача</button>
    <button type="button" class="where-btn" id="where-back">← Інший викладач</button>
  </div>`;
  return hero + actions + route;
}
function whereHTML() {
  const search = `<div class="search-wrap"><label class="sr-only" for="where-q">Пошук викладача за прізвищем або предметом</label>
    <input type="search" id="where-q" class="search-input" value="${esc(WHERE_Q)}" placeholder="Прізвище або предмет, напр. «Кришталь»…" autocomplete="off"></div>`;
  const head = `<div class="section-title"><h2>Де викладач зараз?</h2><span>${(INDEX?.teachers || []).length}</span></div>`;
  if (WHERE_SLUG) {
    if (WHERE_LOADING) return head + search + `<div class="empty">${svg("clock")}Завантажуємо розклад викладача…</div>`;
    if (WHERE_ERR) return head + search + `<div class="empty">${svg("file")}${esc(WHERE_ERR)}<div class="where-actions" style="justify-content:center;margin-top:12px"><button type="button" class="where-btn" id="where-back">← До списку</button></div></div>`;
    if (TEACHER_CACHE[WHERE_SLUG]) return head + search + whereStatusHTML(TEACHER_CACHE[WHERE_SLUG]);
  }
  const qNorm = normTeacherSearch(WHERE_Q);
  const qLow = WHERE_Q.trim().toLowerCase();
  const fullBySlug = new Map();
  for (const c of (CONSULT && CONSULT.items) || []) {
    if (c.slug && c.full_name) fullBySlug.set(c.slug, c.full_name);
  }
  const list = (INDEX?.teachers || []).filter((t) => {
    if (!qLow) return true;
    const full = fullBySlug.get(t.slug) || "";
    return t.name.toLowerCase().includes(qLow)
      || (qNorm && normTeacherSearch(t.name).includes(qNorm))
      || (t.aliases || []).some((a) => a.toLowerCase().includes(qLow) || (qNorm && normTeacherSearch(a).includes(qNorm)))
      || (full && (full.toLowerCase().includes(qLow) || (qNorm && normTeacherSearch(full).includes(qNorm))))
      || (t.subjects || []).some((s) => s.toLowerCase().includes(qLow));
  });
  const myT = !qLow ? myGroupTeachers() : [];
  const mySection = myT.length
    ? `<div class="section-title"><h2>Викладачі ${esc(SITE.group)}</h2><span>${myT.length}</span></div>
       <div class="where-chips">${myT.map((t) => `<button type="button" class="where-chip" data-where-slug="${esc(t.slug)}">${esc(t.name)}</button>`).join("")}</div>`
    : "";
  const allSection = `<div class="section-title"><h2>${qLow ? "Результати пошуку" : "Усі викладачі"}</h2><span>${list.length}</span></div>`
    + (list.length
      ? `<div class="days pick teachers">${list.map((t) =>
          `<button type="button" data-where-slug="${esc(t.slug)}" aria-label="Де зараз ${esc(t.name)}"><span>${esc(t.name)}</span><small>${esc((t.subjects || []).slice(0, 2).join(" · ") || "Викладач")}</small></button>`
        ).join("")}</div>`
      : `<div class="empty">${svg("users")}Нікого не знайдено за «${esc(WHERE_Q)}»</div>`);
  return head + search + mySection + allSection;
}
function installGuideHTML() {
  if (!INSTALL_OPEN) return "";
  const steps = INSTALL_OS === "ios"
    ? `<ol class="install-steps">
        <li>Якщо відкрито в <b>Telegram</b> — натисни значок <b>Safari</b> (або <b>⋯ → Відкрити в браузері</b>).</li>
        <li>У Safari натисни кнопку <b>«Поділитися»</b> (квадрат зі стрілкою вгору).</li>
        <li>Обери <b>«На початковий екран»</b> → <b>«Додати»</b>.</li>
      </ol>`
    : `<ol class="install-steps">
        <li>Якщо відкрито в <b>Telegram</b> — натисни <b>⋮</b> угорі праворуч → <b>«Відкрити в браузері»</b> (Chrome).</li>
        <li>У Chrome натисни <b>⋮</b> → <b>«Додати на головний екран»</b> (або <b>«Встановити застосунок»</b>).</li>
        <li>Підтвердь — іконка «Розклад» з'явиться на екрані й відкриватиметься без інтернету.</li>
      </ol>`;
  return `<div class="install-guide fade">
    <div class="install-badge">✓ Працює офлайн — розклад зберігається на пристрої</div>
    <div class="seg" role="tablist" aria-label="Пристрій">
      <button type="button" role="tab" aria-selected="${INSTALL_OS === "android"}" data-ios="android" class="${INSTALL_OS === "android" ? "active" : ""}">Android (Chrome)</button>
      <button type="button" role="tab" aria-selected="${INSTALL_OS === "ios"}" data-ios="ios" class="${INSTALL_OS === "ios" ? "active" : ""}">iPhone (Safari)</button>
    </div>
    ${steps}
    ${INSTALL_OS === "android" && deferredPrompt ? `<div class="where-actions"><button type="button" class="where-btn primary" id="install-now">📲 Встановити зараз</button></div>` : ""}
  </div>`;
}

/* ---------- підрахунок пар ---------- */
function availMonths() {
  const set = new Set();
  for (const iso of Object.keys((SITE && SITE.days) || {})) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) set.add(iso.slice(0, 7));
  }
  return [...set].sort();
}
function computePairStats(site, fromIso, toIso, onlyDone) {
  const isT = !!(site && site.kind === "teacher");
  const today = kyivNow().iso;
  const dates = Object.keys((site && site.days) || {}).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && (!fromIso || k >= fromIso) && (!toIso || k <= toIso)).sort();
  let totalPairs = 0, conductedPairs = 0, lk = 0, pr = 0, changedCount = 0, cancelledCount = 0, hasFuture = false;
  const subjMap = new Map();
  const grpLabel = (it) => {
    if (Array.isArray(it.groups) && it.groups.length === 1) return it.groups[0];
    if (Array.isArray(it.groups) && it.groups.length === 2) return it.groups.join(", ");
    if ((Array.isArray(it.groups) && it.groups.length > 2) || it.stream) return "потік";
    return it.group_label || "інше";
  };
  for (const iso of dates) {
    const raw = site.days[iso]?.items || [];
    const liveAll = raw.filter((x) => !x.cancelled);
    if (iso > today && liveAll.length) hasFuture = true;
    if (onlyDone && iso > today) continue;
    cancelledCount += raw.length - liveAll.length;
    if (!liveAll.length) continue;
    if (isT) {
      totalPairs += liveAll.length;
      if (iso <= today) conductedPairs += liveAll.length;
      for (const it of liveAll) {
        if (it.type === "Лк") lk++;
        else if (it.type === "Пр") pr++;
        if (it.changed) changedCount++;
        const sName = it.subject || "Без назви";
        let ent = subjMap.get(sName);
        if (!ent) { ent = { subject: sName, count: 0, groups: new Map() }; subjMap.set(sName, ent); }
        ent.count++;
        const gl = grpLabel(it);
        ent.groups.set(gl, (ent.groups.get(gl) || 0) + 1);
      }
    } else {
      const dp = new Set(liveAll.map((x) => x.pair)).size;
      totalPairs += dp;
      if (iso <= today) conductedPairs += dp;
      const seen = new Set();
      for (const it of liveAll) {
        const sName = it.subject || "Без назви";
        const k = `${it.pair}\0${sName}`;
        if (seen.has(k)) continue;
        seen.add(k);
        if (it.type === "Лк") lk++;
        else if (it.type === "Пр") pr++;
        if (it.changed) changedCount++;
        let ent = subjMap.get(sName);
        if (!ent) { ent = { subject: sName, count: 0, groups: new Map() }; subjMap.set(sName, ent); }
        ent.count++;
      }
    }
  }
  const subjects = [...subjMap.values()]
    .map((s) => ({ ...s, groups: [...s.groups.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "uk")) }))
    .sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject, "uk"));
  return { totalPairs, conductedPairs, lk, pr, changedCount, cancelledCount, daysCount: dates.length, hasFuture, subjects };
}
function buildPlainCountReport(site, label, stats) {
  const who = site.kind === "teacher" ? site.teacher : site.group;
  const lines = [
    `Підрахунок пар · ${who}`,
    `Період: ${label}${COUNT_DONE ? " (лише проведені)" : ""}`,
    `Усього: ${stats.totalPairs} ${pluralPairs(stats.totalPairs)} (${stats.totalPairs * 2} год)`,
  ];
  for (const s of stats.subjects) {
    const gr = site.kind === "teacher" && s.groups.length ? ` (${s.groups.map(([gn, c]) => `${gn}: ${c}`).join(", ")})` : "";
    lines.push(`- ${s.subject}: ${s.count} ${pluralPairs(s.count)} (${s.count * 2} год)${gr}`);
  }
  return lines.join("\n");
}
function countHTML() {
  const today = kyivNow().iso;
  const { startMon, weeks } = availWeeks(today);
  const months = availMonths();
  const curMonth = today.slice(0, 7);
  if (COUNT_MODE === "week") {
    if (!COUNT_VAL || !weeks.includes(COUNT_VAL)) COUNT_VAL = WEEK_MON && weeks.includes(WEEK_MON) ? WEEK_MON : startMon;
  } else if (COUNT_MODE === "month") {
    if (!COUNT_VAL || !months.includes(COUNT_VAL)) COUNT_VAL = months.includes(curMonth) ? curMonth : (months[months.length - 1] || curMonth);
  }
  let fromIso = "", toIso = "", label = "";
  if (COUNT_MODE === "week") {
    fromIso = COUNT_VAL;
    toIso = addDays(COUNT_VAL, 5);
    label = `Тиждень ${ddmm(fromIso)}–${ddmm(addDays(fromIso, 4))}`;
  } else if (COUNT_MODE === "month") {
    fromIso = `${COUNT_VAL}-01`;
    toIso = `${COUNT_VAL}-31`;
    const mIdx = Math.max(0, Math.min(11, (+COUNT_VAL.slice(5, 7) || 1) - 1));
    label = `${MONTHS[mIdx]} ${COUNT_VAL.slice(0, 4)}`;
  } else {
    const dates = Object.keys(SITE.days || {}).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
    fromIso = dates[0] || "";
    toIso = dates[dates.length - 1] || "";
    label = dates.length ? `Увесь період (${ddmm(fromIso)}–${ddmm(toIso)})` : "Увесь період";
  }
  const stats = computePairStats(SITE, fromIso, toIso, COUNT_DONE);
  const who = isTeacher() ? SITE.teacher : SITE.group;

  const seg = `<div class="seg seg-3" role="tablist" aria-label="Період підрахунку">
    <button type="button" role="tab" aria-selected="${COUNT_MODE === "week"}" data-cntmode="week" class="${COUNT_MODE === "week" ? "active" : ""}">Тиждень</button>
    <button type="button" role="tab" aria-selected="${COUNT_MODE === "month"}" data-cntmode="month" class="${COUNT_MODE === "month" ? "active" : ""}">Місяць</button>
    <button type="button" role="tab" aria-selected="${COUNT_MODE === "all"}" data-cntmode="all" class="${COUNT_MODE === "all" ? "active" : ""}">Увесь період</button>
  </div>`;

  let picker = "";
  if (COUNT_MODE === "week") {
    const wi = weeks.indexOf(COUNT_VAL);
    picker = `<div class="week-nav" style="margin:4px 0 10px">
      <div class="week-capsule">
        <button type="button" class="cap-btn" data-cntwstep="-1" ${wi <= 0 ? "disabled" : ""} aria-label="Попередній тиждень">‹</button>
        <span class="week-range">${ddmm(COUNT_VAL)}–${ddmm(addDays(COUNT_VAL, 4))}</span>
        <button type="button" class="cap-btn" data-cntwstep="1" ${wi >= weeks.length - 1 ? "disabled" : ""} aria-label="Наступний тиждень">›</button>
      </div>
    </div>`;
  } else if (COUNT_MODE === "month" && months.length) {
    picker = `<div class="where-chips">${months.map((ym) => {
      const mIdx = Math.max(0, Math.min(11, (+ym.slice(5, 7) || 1) - 1));
      return `<button type="button" class="where-chip ${ym === COUNT_VAL ? "active" : ""}" data-cntmonth="${esc(ym)}">${MONTHS[mIdx]}</button>`;
    }).join("")}</div>`;
  }

  const doneToggle = (stats.hasFuture || COUNT_DONE)
    ? `<div class="count-toggle"><button type="button" class="where-btn" id="cnt-done-toggle">${COUNT_DONE ? "📅 Показати з майбутніми" : `✅ Лише проведені до ${ddmm(today)}`}</button></div>`
    : "";

  const grid = `<div class="count-grid">
    <div class="count-stat"><b>${stats.totalPairs}</b><small>${pluralPairs(stats.totalPairs)}</small></div>
    <div class="count-stat"><b>${stats.totalPairs * 2}</b><small>академ. год</small></div>
    <div class="count-stat"><b>${stats.pr} / ${stats.lk}</b><small>Пр / Лк</small></div>
  </div>`;

  const metaParts = [];
  if (!COUNT_DONE && stats.hasFuture && stats.conductedPairs !== stats.totalPairs) {
    metaParts.push(`Вже проведено до ${ddmm(today)}: <b>${stats.conductedPairs} ${pluralPairs(stats.conductedPairs)}</b> (${stats.conductedPairs * 2} год)`);
  }
  if (stats.changedCount) metaParts.push(`замін: ${stats.changedCount}`);
  if (stats.cancelledCount) metaParts.push(`скасовано: ${stats.cancelledCount}`);
  const metaLine = metaParts.length ? `<p class="muted" style="margin:4px 2px 10px">${metaParts.join(" · ")}</p>` : "";

  const subjList = stats.subjects.length
    ? `<div class="section-title"><h2>${isTeacher() ? "За предметами та групами" : "За предметами"}</h2><span>${stats.subjects.length}</span></div>
       <div class="list">${stats.subjects.map((s) => `<div class="count-subj fade">
         <div class="count-subj-top"><b>${esc(s.subject)}</b><span>${s.count} ${pluralPairs(s.count)} · ${s.count * 2} год</span></div>
         ${isTeacher() && s.groups.length ? `<div class="count-groups">${s.groups.map(([gn, c]) => `<span class="chip">${esc(gn)}: ${c}</span>`).join("")}</div>` : ""}
       </div>`).join("")}</div>`
    : `<div class="empty">${svg("chart")}На цей період проведених пар немає.</div>`;

  const actions = `<div class="where-actions">
    <button type="button" class="where-btn primary" id="count-copy">${COUNT_COPIED ? "✓ Скопійовано" : "📋 Скопіювати звіт"}</button>
    <button type="button" class="where-btn" id="count-to-week">🗓 До тижня</button>
  </div>`;

  window.__LAST_COUNT_REPORT = buildPlainCountReport(SITE, label, stats);
  return `<div class="section-title"><h2>Підрахунок пар</h2><span>${esc(who)}</span></div>`
    + seg + picker + `<div class="section-title"><h2>${esc(label)}</h2></div>`
    + doneToggle + grid + metaLine + subjList + actions;
}

function renderTabsState() {
  document.querySelectorAll(".tabbar button").forEach((b) => {
    const active = b.dataset.tab === TAB;
    b.classList.toggle("active", active);
    b.setAttribute("aria-selected", active ? "true" : "false");
    b.setAttribute("tabindex", active ? "0" : "-1");
  });
  const wb = $("#where-btn");
  if (wb) wb.classList.toggle("active", TAB === "where");
}

function wireConsultHints(container) {
  if (!container || !container.querySelectorAll) return;
  container.querySelectorAll("[data-find-consult]").forEach((btn) => {
    btn.addEventListener("click", () => {
      CONSULT_Q = btn.dataset.findConsult || "";
      CONSULT_MODE = "week";
      TAB = "consult";
      history.replaceState(null, "", location.pathname + location.search + "#consult");
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  });
}

function render() {
  renderTabsState();
  const today = kyivNow().iso;
  const v = $("#view");
  if (TAB === "today") {
    const daySeg = `<div class="seg" role="tablist" aria-label="День розкладу">
      <button type="button" role="tab" aria-selected="${DAY_MODE === "today"}" tabindex="${DAY_MODE === "today" ? 0 : -1}" data-dmode="today" class="${DAY_MODE === "today" ? "active" : ""}">Сьогодні</button>
      <button type="button" role="tab" aria-selected="${DAY_MODE === "tomorrow"}" tabindex="${DAY_MODE === "tomorrow" ? 0 : -1}" data-dmode="tomorrow" class="${DAY_MODE === "tomorrow" ? "active" : ""}">Завтра</button>
    </div>`;
    if (DAY_MODE === "tomorrow") {
      const iso = nextSchoolDay(1);
      const d = findDay(iso);
      const L = live(d);
      const title = iso === addDays(today, 1) ? "Завтра" : "Наступний навчальний день";
      const nP = new Set(L.map((x) => x.pair)).size;
      const summary = nP ? `${nP} ${pluralPairs(nP)} · ${L[0].start}–${L[L.length - 1].end}` : "";
      const pdfLnk = d.url ? ` · <a href="${esc(d.url)}" target="_blank" rel="noopener">PDF ↗</a>` : "";
      v.innerHTML = daySeg + `<div class="section-title"><h2>${title}</h2><span>${DAYS[dow(iso)]}, ${ddmm(iso)}${pdfLnk}</span></div>` +
        (summary ? `<p class="muted" style="margin:0 2px 10px">${summary}</p>` : "") + dayListHTML(d, false) + teacherConsultCardHTML();
    } else {
      const d = findDay(today);
      const pdfLnk = d.url ? ` · <a href="${esc(d.url)}" target="_blank" rel="noopener">PDF ↗</a>` : "";
      v.innerHTML = daySeg + heroHTML(d) + `<div class="section-title"><h2>Сьогодні</h2><span>${DAYS[dow(today)]}, ${ddmm(today)}${pdfLnk}</span></div>` + dayListHTML(d, true) + teacherConsultCardHTML();
    }
    v.querySelectorAll?.("[data-dmode]").forEach((b) => b.addEventListener("click", () => { DAY_MODE = b.dataset.dmode; render(); }));
    wireConsultHints(v);
  } else if (TAB === "week") {
    const { startMon, weeks } = availWeeks(today);
    if (!WEEK_MON || !weeks.includes(WEEK_MON)) WEEK_MON = startMon;
    const wi = weeks.indexOf(WEEK_MON);
    const week = [0, 1, 2, 3, 4].map((i) => addDays(WEEK_MON, i));
    if (!WEEK_SEL || !week.includes(WEEK_SEL)) WEEK_SEL = week.includes(today) ? today : week[0];
    const wd = findDay(WEEK_SEL);
    const nP = new Set(live(wd).map((x) => x.pair)).size;
    const weekTotal = [0, 1, 2, 3, 4, 5].reduce((acc, i) => {
      const L = live(findDay(addDays(WEEK_MON, i)));
      return acc + (isTeacher() ? L.length : new Set(L.map((x) => x.pair)).size);
    }, 0);
    const pdfLnk = wd.url ? ` · <a href="${esc(wd.url)}" target="_blank" rel="noopener">PDF ↗</a>` : "";
    v.innerHTML = `<div class="section-title"><h2>Тиждень</h2>
      <div class="week-nav">
        ${WEEK_MON !== startMon ? `<button type="button" class="nav-pill" data-wjump="${startMon}" aria-label="Повернутися на поточний тиждень">Цей тиждень</button>` : ""}
        <div class="week-capsule">
          <button type="button" class="cap-btn" data-wstep="-1" ${wi <= 0 ? "disabled" : ""} aria-label="Попередній тиждень">‹</button>
          <span class="week-range">${ddmm(week[0])}–${ddmm(week[4])}</span>
          <button type="button" class="cap-btn" data-wstep="1" ${wi >= weeks.length - 1 ? "disabled" : ""} aria-label="Наступний тиждень">›</button>
        </div>
      </div></div>
      <div class="days" role="tablist" aria-label="Дні тижня">${week.map((iso) => `<button type="button" role="tab" aria-selected="${iso === WEEK_SEL}" tabindex="${iso === WEEK_SEL ? 0 : -1}" aria-label="${DAYS[dow(iso)]}, ${ddmm(iso)}" data-day="${iso}" class="${iso === WEEK_SEL ? "active" : ""} ${iso === today ? "today" : ""}">${SHORT[dow(iso)]}<small>${ddmm(iso)}</small></button>`).join("")}</div>
      <div class="week-summary"><span>Разом за тиждень: <b>${weekTotal} ${pluralPairs(weekTotal)}</b> (${weekTotal * 2} год)</span><button type="button" class="nav-pill" id="week-count-btn">📊 Підрахунок пар</button></div>
      <div class="section-title"><h2>${DAYS[dow(WEEK_SEL)]}</h2><span>${nP} ${pluralPairs(nP)}${pdfLnk}</span></div>` + dayListHTML(wd, WEEK_SEL === today) + teacherConsultCardHTML();
    v.querySelectorAll?.("[data-day]").forEach((b) => b.addEventListener("click", () => { WEEK_SEL = b.dataset.day; render(); }));
    v.querySelectorAll?.("[data-wstep]").forEach((b) => b.addEventListener("click", () => {
      const nextIdx = wi + (+b.dataset.wstep);
      if (nextIdx >= 0 && nextIdx < weeks.length) {
        WEEK_MON = weeks[nextIdx];
        const nextWeek = [0, 1, 2, 3, 4].map((i) => addDays(WEEK_MON, i));
        WEEK_SEL = nextWeek.includes(today) ? today : nextWeek[0];
        render();
      }
    }));
    const jbtn = v.querySelector?.("[data-wjump]");
    if (jbtn) jbtn.addEventListener("click", () => { WEEK_MON = jbtn.dataset.wjump; WEEK_SEL = null; render(); });
    const wcBtn = $("#week-count-btn");
    if (wcBtn) wcBtn.addEventListener("click", () => { COUNT_MODE = "week"; COUNT_VAL = WEEK_MON; COUNT_COPIED = false; TAB = "count"; history.replaceState(null, "", location.pathname + location.search + "#count"); render(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    wireConsultHints(v);
  } else if (TAB === "consult") {
    v.innerHTML = consultHTML();
    v.querySelectorAll?.("[data-cmode]").forEach((b) => b.addEventListener("click", () => {
      CONSULT_MODE = b.dataset.cmode;
      render();
    }));
    const cq = $("#consult-q");
    if (cq) {
      cq.addEventListener("input", () => {
        const pos = cq.selectionStart;
        CONSULT_Q = cq.value;
        render();
        const nextQ = $("#consult-q");
        if (nextQ) { nextQ.focus(); if (typeof pos === "number") nextQ.setSelectionRange(pos, pos); }
      });
    }
  } else if (TAB === "changes") {
    const rows = SITE.changes.filter((z) => z.date >= addDays(today, -7)).sort((a, b) => (a.date + a.pair).localeCompare(b.date + b.pair));
    v.innerHTML = `<div class="section-title"><h2>Заміни</h2><span>${esc(isTeacher() ? SITE.teacher : SITE.group)}</span></div>` +
      (rows.length ? `<div class="list">${rows.map((z) => {
        const removed = isTeacher() && z.role === "removed";
        const win = removed ? z.to === "вікно" : z.subject.toLowerCase() === "вікно";
        const headTxt = removed ? `${esc(z.subject)} — ${win ? "вікно" : "заміна → " + esc(z.to || "")}` : win ? "Вікно — пари немає" : esc(z.subject);
        const subTxt = isTeacher()
          ? [z.group, z.kind, z.room ? "ауд. " + z.room : ""].filter(Boolean).map(esc).join(" · ")
          : [z.teacher, z.kind, z.group !== SITE.group ? z.group : ""].filter(Boolean).map(esc).join(" · ");
        return `<div class="change ${win || removed ? "win" : ""} ${z.date < today ? "past" : ""} fade"><div class="d">${ddmm(z.date)}<small>${SHORT[dow(z.date)]} · ${z.pair} п.</small></div>
          <div class="body"><b>${headTxt}</b><span>${subTxt}</span></div></div>`;
      }).join("")}</div>` : `<div class="empty">${svg("check")}Замін немає</div>`) +
      `<p class="muted" style="margin:12px 2px">Минулі заміни показуються блідими ще тиждень.</p>`;
  } else if (TAB === "count") {
    v.innerHTML = countHTML();
    v.querySelectorAll?.("[data-cntmode]").forEach((b) => b.addEventListener("click", () => {
      COUNT_MODE = b.dataset.cntmode;
      COUNT_VAL = "";
      COUNT_COPIED = false;
      render();
    }));
    v.querySelectorAll?.("[data-cntwstep]").forEach((b) => b.addEventListener("click", () => {
      const { weeks } = availWeeks(today);
      const nextIdx = weeks.indexOf(COUNT_VAL) + (+b.dataset.cntwstep);
      if (nextIdx >= 0 && nextIdx < weeks.length) { COUNT_VAL = weeks[nextIdx]; COUNT_COPIED = false; render(); }
    }));
    v.querySelectorAll?.("[data-cntmonth]").forEach((b) => b.addEventListener("click", () => {
      COUNT_VAL = b.dataset.cntmonth;
      COUNT_COPIED = false;
      render();
    }));
    $("#cnt-done-toggle")?.addEventListener("click", () => { COUNT_DONE = !COUNT_DONE; COUNT_COPIED = false; render(); });
    $("#count-to-week")?.addEventListener("click", () => {
      if (COUNT_MODE === "week" && COUNT_VAL) { WEEK_MON = COUNT_VAL; WEEK_SEL = null; }
      TAB = "week";
      history.replaceState(null, "", location.pathname + location.search + "#week");
      render();
    });
    $("#count-copy")?.addEventListener("click", async () => {
      try { await navigator.clipboard?.writeText(window.__LAST_COUNT_REPORT || ""); COUNT_COPIED = true; render(); } catch {}
    });
    return;
  } else if (TAB === "where") {
    v.innerHTML = whereHTML();
    const wq = $("#where-q");
    if (wq) {
      wq.addEventListener("input", () => {
        const pos = wq.selectionStart;
        WHERE_Q = wq.value;
        WHERE_SLUG = "";
        WHERE_ERR = "";
        render();
        const nextW = $("#where-q");
        if (nextW) { nextW.focus(); if (typeof pos === "number") nextW.setSelectionRange(pos, pos); }
      });
    }
    v.querySelectorAll?.("[data-where-slug]").forEach((b) => b.addEventListener("click", () => loadTeacherForWhere(b.dataset.whereSlug)));
    const wbBack = $("#where-back");
    if (wbBack) wbBack.addEventListener("click", () => { WHERE_SLUG = ""; WHERE_ERR = ""; render(); });
    const wbFull = $("#where-open-full");
    if (wbFull && WHERE_SLUG) wbFull.addEventListener("click", () => selectGroup(WHERE_SLUG));
    return;
  } else if (TAB === "pick") {
    v.innerHTML = pickerHTML();
    v.querySelectorAll?.("[data-pmode]").forEach((b) => b.addEventListener("click", () => { PICK_MODE = b.dataset.pmode; render(); }));
    const bindPick = () => v.querySelectorAll?.("[data-group]").forEach((b) => b.addEventListener("click", () => selectGroup(b.dataset.group)));
    bindPick();
    const q = $("#teacher-q");
    if (q) {
      q.addEventListener("input", () => {
        $("#teacher-list").innerHTML = teacherCardsHTML(q.value);
        bindPick();
      });
    }
    return;
  } else {
    const ics = `ics/${SITE.slug}.ics`;
    const webcal = new URL(ics, location.href).href.replace(/^https?:/, "webcal:");
    const pdfs = INDEX.pdfs.filter((p) => p.kind === "changes" || (isTeacher() ? (SITE.courses || []).includes(p.course) : p.course === SITE.course));
    const nowLabel = isTeacher() ? esc(SITE.teacher) : `${esc(SITE.group)}, ${SITE.course} курс`;
    const botDesc = isTeacher() ? `Розклад ${esc(SITE.teacher)} по всіх курсах і заміни одразу` : `Розклад ${esc(SITE.group)} щоранку й заміни одразу`;
    const tMode = currentThemeMode();
    const tLabel = tMode === "dark" ? "Темна («нічна лаванда»)" : tMode === "light" ? "Світла («лаванда коледжу»)" : `Системна (${resolvedTheme() === "dark" ? "темна" : "світла"})`;
    v.innerHTML = `<div class="section-title"><h2>Ще</h2></div>
      <div class="card">
        <a class="link-row" href="#where" id="open-where">${svg("search")}<div>Де знайти викладача зараз<small>Аудиторія, пара чи консультація наживо</small></div></a>
        <a class="link-row" href="#count" id="open-count">${svg("chart")}<div>Підрахунок пар<small>Тиждень, місяць, предмети та групи</small></div></a>
        <a class="link-row" href="#pick" id="change-group">${svg("users")}<div>${isTeacher() ? "Змінити викладача або групу" : "Змінити групу"}<small>Зараз: ${nowLabel}</small></div></a>
        <a class="link-row" href="#theme" id="theme-cycle">${svg(resolvedTheme() === "dark" ? "sun" : "moon")}<div>Тема оформлення<small>${esc(tLabel)} · натисни, щоб змінити</small></div></a>
        ${INDEX.bot ? `<a class="link-row" href="https://t.me/${esc(INDEX.bot)}?start=${esc(SITE.slug)}" target="_blank" rel="noopener">${svg("bot")}<div>Telegram-бот<small>${botDesc}</small></div></a>` : ""}
        <a class="link-row" href="${esc(webcal)}">${svg("cal")}<div>Підписатися в календарі<small>Google Calendar / iPhone — оновлюється сам</small></div></a>
        <a class="link-row" href="${esc(ics)}" download>${svg("file")}<div>Завантажити .ics<small>Разовий імпорт у календар</small></div></a>
        <a class="link-row" href="#install" id="install">${svg("phone")}<div>Встановити як застосунок<small id="install-hint">Працює офлайн · покрокова інструкція</small></div></a>
        <a class="link-row" href="${esc(INDEX.source_page)}" target="_blank" rel="noopener">${svg("ext")}<div>Сторінка розкладу коледжу<small>nlu.edu.ua</small></div></a>
      </div>
      ${installGuideHTML()}
      <div class="section-title"><h2>PDF на сайті коледжу</h2></div>
      <div class="card">${pdfs.map((p) => `<a class="link-row" href="${esc(p.url)}" target="_blank" rel="noopener">${svg("file")}<div>${esc(p.title)}</div></a>`).join("") || '<p class="muted">Немає</p>'}</div>`;
    $("#open-where")?.addEventListener("click", (e) => { e.preventDefault(); TAB = "where"; history.replaceState(null, "", location.pathname + location.search + "#where"); render(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    $("#open-count")?.addEventListener("click", (e) => { e.preventDefault(); COUNT_COPIED = false; TAB = "count"; history.replaceState(null, "", location.pathname + location.search + "#count"); render(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    $("#change-group").addEventListener("click", (e) => { e.preventDefault(); PICK_MODE = isTeacher() ? "teacher" : "student"; TAB = "pick"; render(); });
    v.querySelectorAll?.("[data-ios]").forEach((b) => b.addEventListener("click", () => { INSTALL_OS = b.dataset.ios; render(); }));
    $("#install-now")?.addEventListener("click", async () => { if (deferredPrompt) { deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; render(); } });
    $("#theme-cycle").addEventListener("click", (e) => {
      e.preventDefault();
      const cur = currentThemeMode();
      applyTheme(cur === "auto" ? (resolvedTheme() === "dark" ? "light" : "dark") : cur === "light" ? "dark" : "auto");
      render();
    });
    setupInstall();
  }
}

/* ---------- PWA ---------- */
let deferredPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredPrompt = e; });
function setupInstall() {
  const a = $("#install"), hint = $("#install-hint");
  if (!a) return;
  if (window.matchMedia("(display-mode: standalone)").matches) hint.textContent = "Вже встановлено ✓ · працює офлайн";
  a.addEventListener("click", (e) => {
    e.preventDefault();
    INSTALL_OPEN = !INSTALL_OPEN;
    render();
  });
}
let SW_REG = null;
if ("serviceWorker" in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener?.("controllerchange", () => {
    if (hadController && !reloaded) { reloaded = true; location.reload(); }
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").then((reg) => { SW_REG = reg; }).catch(() => {});
  });
}

/* ---------- таймер ---------- */
function tick() {
  const now = kyivNow().sec;
  let rerender = false;
  document.querySelectorAll("[data-countdown]").forEach((el) => {
    const left = +el.dataset.countdown - now;
    if (left <= 0) rerender = true; else el.textContent = dur(left);
  });
  if (rerender) render();
}

/* ---------- вибір групи або викладача ---------- */
function teacherCardsHTML(query = "") {
  const q = String(query || "").trim().toLowerCase();
  const list = (INDEX.teachers || []).filter((t) =>
    !q || t.name.toLowerCase().includes(q)
    || (t.aliases || []).some((a) => a.toLowerCase().includes(q))
    || (t.subjects || []).some((s) => s.toLowerCase().includes(q))
  );
  if (!list.length) return `<div class="empty">${svg("users")}Нікого не знайдено за «${esc(query)}»</div>`;
  return `<div class="days pick teachers">${list.map((t) =>
    `<button type="button" data-group="${esc(t.slug)}" aria-label="Обрати викладача ${esc(t.name)}" class="${SITE && SITE.slug === t.slug ? "active" : ""}"><span>${esc(t.name)}</span><small>${esc((t.subjects || []).slice(0, 2).join(" · ") || t.degree || "Викладач")}</small></button>`
  ).join("")}</div>`;
}

function pickerHTML() {
  const hasT = (INDEX.teachers || []).length > 0;
  const seg = hasT ? `<div class="seg" role="tablist" aria-label="Режим розкладу">
    <button type="button" data-pmode="student" role="tab" aria-selected="${PICK_MODE === "student"}" tabindex="${PICK_MODE === "student" ? 0 : -1}" class="${PICK_MODE === "student" ? "active" : ""}">👥 Студент</button>
    <button type="button" data-pmode="teacher" role="tab" aria-selected="${PICK_MODE === "teacher"}" tabindex="${PICK_MODE === "teacher" ? 0 : -1}" class="${PICK_MODE === "teacher" ? "active" : ""}">🎓 Викладач</button>
  </div>` : "";
  if (hasT && PICK_MODE === "teacher") {
    return `${seg}<div class="section-title"><h2>Обери викладача</h2><span>${INDEX.teachers.length}</span></div>
      <div class="search-wrap"><label class="sr-only" for="teacher-q">Пошук викладача</label>
      <input type="search" id="teacher-q" class="search-input" placeholder="Пошук за прізвищем або дисципліною…" autocomplete="off"></div>
      <div id="teacher-list">${teacherCardsHTML()}</div>`;
  }
  return `${seg}<div class="section-title"><h2>Обери свою групу</h2></div>` + Object.entries(INDEX.courses).map(([c, gs]) =>
    `<div class="section-title"><h2>${esc(c)} курс</h2></div><div class="days pick">${gs.map((g) =>
      `<button type="button" data-group="${esc(g.name)}" aria-label="Обрати групу ${esc(g.name)}" class="${SITE && SITE.group === g.name && !isTeacher() ? "active" : ""}">${esc(g.name)}${g.room ? `<small>${esc(g.room)} ауд.</small>` : ""}</button>`).join("")}</div>`).join("");
}

function targetByNameOrSlug(name) {
  const raw = String(name || "").trim();
  if (!raw) return null;
  for (const gs of Object.values(INDEX.courses || {})) {
    for (const g of gs) if (g.name === raw || g.slug === raw) return { ...g, kind: "group" };
  }
  const low = raw.toLowerCase();
  const firstWord = low.split(/\s+/)[0];
  const t = (INDEX.teachers || []).find((x) =>
    x.name === raw || x.slug === low || x.name.toLowerCase() === low
    || (x.aliases || []).some((a) => a.toLowerCase() === low)
  ) || (firstWord.length >= 3 ? (INDEX.teachers || []).find((x) =>
    x.name.toLowerCase().startsWith(firstWord + " ")
    || (x.aliases || []).some((a) => a.toLowerCase().startsWith(firstWord + " "))
  ) : null);
  return t ? { ...t, kind: "teacher" } : null;
}

function syncSiteStatus() {
  if (!SITE) return;
  const today = kyivNow().iso;
  const banner = $("#banner");
  const weekDays = [0, 1, 2, 3, 4].map((i) => addDays(mondayOf(today), i));
  if (banner) {
    if (!weekDays.some((d) => SITE.days[d])) { banner.innerHTML = "Розклад на цей тиждень ще не опубліковано — щойно коледж його викладе, він з'явиться тут сам."; banner.hidden = false; }
    else banner.hidden = true;
  }
  const dot = $("#changes-dot");
  if (dot) dot.hidden = !SITE.changes.some((z) => z.date >= today);
}

function updateFooterMeta() {
  if (!INDEX) return;
  const ch = $("#checked");
  if (ch) {
    ch.textContent = INDEX.updated ? `Дані оновлено ${INDEX.updated.slice(8, 10)}.${INDEX.updated.slice(5, 7)} о ${INDEX.updated.slice(11, 16)}` : "";
    const down = INDEX.source_down_since;
    if (down) ch.textContent += ` · ⚠️ сайт коледжу недоступний з ${down.slice(8, 10)}.${down.slice(5, 7)} ${down.slice(11, 16)}, показано останній отриманий розклад`;
  }
  const src = $("#src");
  if (src) src.href = INDEX.source_page;
}

let LAST_CHECK = 0;
let CHECKING = false;
async function checkUpdates(force = false) {
  if (CHECKING || !INDEX || (!force && (document.hidden || Date.now() - LAST_CHECK < 60000))) return false;
  CHECKING = true;
  LAST_CHECK = Date.now();
  try {
    const r = await fetch("data/index.json?" + Date.now(), { cache: "no-store" });
    if (!r.ok) return false;
    const fresh = await r.json();
    const hashChanged = Boolean(fresh.hash && fresh.hash !== INDEX.hash);
    const metaChanged = fresh.updated !== INDEX.updated || fresh.source_down_since !== INDEX.source_down_since;
    if (hashChanged || metaChanged) {
      INDEX = fresh;
      updateFooterMeta();
    }
    if (!hashChanged) return false;
    TEACHER_CACHE = {};
    const v = encodeURIComponent(fresh.hash);
    const reqs = [
      fetch(`data/consultations.json?${v}`, { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null),
      SITE ? fetch(`data/${isTeacher() ? "t" : "g"}/${SITE.slug}.json?${v}`, { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null) : Promise.resolve(null),
    ];
    const [cons, grp] = await Promise.all(reqs);
    if (cons) CONSULT = cons;
    if (grp) SITE = grp;
    syncSiteStatus();
    const sr = $("#sr-status");
    if (sr) sr.textContent = "Дані розкладу оновлено";
    render();
    return true;
  } catch {
    return false;
  } finally {
    CHECKING = false;
  }
}

async function selectGroup(name) {
  const g = targetByNameOrSlug(name);
  if (!g) { TAB = "pick"; render(); return; }
  const isT = g.kind === "teacher" || String(g.slug || "").startsWith("t-");
  const path = isT ? `data/t/${g.slug}.json` : `data/g/${g.slug}.json`;
  try {
    SITE = await (await fetch(`${path}?` + (INDEX.hash || Date.now()), { cache: "no-cache" })).json();
  } catch (e) {
    $("#view").innerHTML = `<div class="empty">${svg("file")}Не вдалося завантажити розклад. Перевір інтернет і онови сторінку.</div>`;
    return;
  }
  WEEK_MON = null;
  WEEK_SEL = null;
  COUNT_VAL = "";
  COUNT_COPIED = false;
  localStorage.setItem("group", isT ? g.slug : g.name);
  const u = new URL(location.href);
  if (isT) { u.searchParams.delete("g"); u.searchParams.set("t", SITE.teacher); }
  else { u.searchParams.delete("t"); u.searchParams.set("g", SITE.group); }
  history.replaceState(null, "", u.pathname + u.search + location.hash);
  if (isT) {
    $("#title").textContent = SITE.teacher;
    document.title = `Розклад · ${SITE.teacher} · ${INDEX.short || "ПФК НЮУ"}`;
    const subParts = [SITE.degree, "Викладач", (SITE.courses || []).length ? `${SITE.courses.join(", ")} курс` : ""].filter(Boolean);
    $("#subtitle").textContent = subParts.join(" · ");
  } else {
    $("#title").textContent = `Розклад ${SITE.group}`;
    document.title = `Розклад ${SITE.group} · ${INDEX.short || "ПФК НЮУ"}`;
    $("#subtitle").textContent = `${SITE.course} курс · ${INDEX.short || "ПФК НЮУ"}${SITE.room ? ` · ${SITE.room} ауд.` : ""}`;
  }
  $("#ics").href = `ics/${SITE.slug}.ics`;
  syncSiteStatus();
  if (TAB === "pick") TAB = "today";
  render();
}

function wireTablistKeyboard() {
  document.addEventListener("keydown", (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('[role="tab"]') : null;
    if (!btn) return;
    const list = btn.closest('[role="tablist"]');
    if (!list) return;
    const tabs = [...list.querySelectorAll('[role="tab"]')];
    const i = tabs.indexOf(btn);
    if (i < 0) return;
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = tabs.length - 1;
    if (next >= 0) {
      e.preventDefault();
      tabs[next].click();
      tabs[next].focus();
    }
  });
}

async function init() {
  try {
    const [idx, cons] = await Promise.all([
      fetch("data/index.json?" + Date.now(), { cache: "no-store" }).then((r) => r.json()),
      fetch("data/consultations.json?" + Date.now(), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    INDEX = idx;
    CONSULT = cons;
  } catch (e) {
    $("#view").innerHTML = `<div class="empty">${svg("file")}Не вдалося завантажити дані. Перевір інтернет і онови сторінку.</div>`;
    return;
  }
  updateFooterMeta();
  document.querySelectorAll(".tabbar button").forEach((b) => b.addEventListener("click", () => {
    if (!SITE) return;
    TAB = b.dataset.tab; history.replaceState(null, "", location.pathname + location.search + "#" + TAB); render(); window.scrollTo({ top: 0, behavior: "smooth" });
  }));
  wireTablistKeyboard();
  const brand = $("#brand-btn");
  if (brand) {
    brand.addEventListener("click", () => {
      PICK_MODE = isTeacher() ? "teacher" : "student";
      TAB = "pick";
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }
  const wb = $("#where-btn");
  if (wb) {
    wb.addEventListener("click", () => {
      if (!INDEX) return;
      TAB = TAB === "where" ? (SITE ? "today" : "pick") : "where";
      if (TAB !== "pick") history.replaceState(null, "", location.pathname + location.search + "#" + TAB);
      render();
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }
  if (!["today", "week", "consult", "changes", "more", "where", "count"].includes(TAB)) TAB = "today";
  const qs = new URLSearchParams(location.search);
  const themeParam = qs.get("theme");
  applyTheme(["light", "dark"].includes(themeParam) ? themeParam : currentThemeMode());
  const tb = $("#theme-btn");
  if (tb) tb.addEventListener("click", () => {
    applyTheme(resolvedTheme() === "dark" ? "light" : "dark");
    if (TAB === "more") render();
  });
  const tParam = qs.get("t");
  const wanted = tParam || qs.get("g") || localStorage.getItem("group");
  if (tParam) PICK_MODE = "teacher";
  const findParam = qs.get("find");
  if (wanted && targetByNameOrSlug(wanted)) await selectGroup(wanted);
  else if (!findParam) { TAB = "pick"; $("#subtitle").textContent = INDEX.short || "ПФК НЮУ"; render(); }
  if (findParam) {
    const ft = targetByNameOrSlug(findParam);
    TAB = "where";
    if (!SITE) $("#subtitle").textContent = INDEX.short || "ПФК НЮУ";
    if (ft && ft.kind === "teacher") await loadTeacherForWhere(ft.slug);
    else { WHERE_Q = findParam; render(); }
  }
  setInterval(() => (SITE || TAB === "where") && tick(), 20000);
  setInterval(() => { if (!document.hidden && SITE) checkUpdates(); }, 600000);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      if (SITE || TAB === "where") render();
      checkUpdates();
      SW_REG?.update?.().catch(() => {});
    }
  });
}
init();
