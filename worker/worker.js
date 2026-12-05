// Cloudflare Worker: Telegram-бот розкладу для всіх груп ПФК НЮУ (безкоштовний тариф).
// Розгортає Cloudflare Workers Builds при кожному пуші в main; прив'язки — у wrangler.json (KV створюється сам):
//   BOT_TOKEN (secret, задається в Cloudflare: Settings → Variables and Secrets) — токен бота; SITE_URL (var) — адреса сайту на GitHub Pages; USERS (KV) — підписники.
// Підписник = ключ "u:<chat id>" у KV, у metadata: { g: "СОБ-11", m: 1 (ранок), e: 1 (вечір), c: 1 (заміни) }.
// Інші ключі KV: "s:<розсилка>" — стан розсилок (bot.py), "hb" — останній запуск Actions, "wd" — тривога watchdog.
// Опційно: GH_DISPATCH_TOKEN (secret) — воркер сам запускає workflow, якщо GitHub пропускає cron; WATCHDOG_HOURS (var).

const DAYS = ["Неділя", "Понеділок", "Вівторок", "Середа", "Четвер", "П'ятниця", "Субота"];
const SHORT = ["Нд", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const MONTHS = ["Січень", "Лютий", "Березень", "Квітень", "Травень", "Червень", "Липень", "Серпень", "Вересень", "Жовтень", "Листопад", "Грудень"];
const MONTHS_SHORT = ["Січ", "Лют", "Бер", "Кві", "Тра", "Чер", "Лип", "Сер", "Вер", "Жов", "Лис", "Гру"];
const NUM = ["0️⃣", "1️⃣", "2️⃣", "3️⃣", "4️⃣", "5️⃣", "6️⃣", "7️⃣", "8️⃣"];
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const dow = (iso) => new Date(iso + "T12:00:00Z").getUTCDay();
const ddmm = (iso) => iso.slice(8, 10) + "." + iso.slice(5, 7);
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const kyivISO = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const mondayOf = (iso) => addDays(iso, dow(iso) === 0 ? -6 : 1 - dow(iso));
const norm = (s) => String(s || "").toUpperCase().replace(/[\s\-–'’ʼ]/g, "").replace(/I/g, "І").replace(/C/g, "С").replace(/O/g, "О").replace(/P/g, "Р").replace(/K/g, "К").replace(/A/g, "А").replace(/E/g, "Е");
const plural = (n) => (n % 10 === 1 && n % 100 !== 11 ? "пара" : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? "пари" : "пар");
// m/e/c/w — ранок/вечір/заміни/огляд тижня (1/0); mh/eh — година ранкової/вечірньої розсилки; s — беззвучно; sg — підгрупа (0 = усі)
const DEFAULTS = { m: 1, e: 1, c: 1, w: 1, s: 0, sg: 0, mh: 6, eh: 18 };
const MENU_VER = 3;
const MORNING_HOURS = [6, 7, 8, 9];
const EVENING_HOURS = [17, 18, 19, 20, 21];
const MORNING_UNTIL = 13;
const EVENING_UNTIL = 23;
const MAX_SENDS_PER_TICK = 35;
const SEND_TRIES = 3;
const MICRO_BATCH = 5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PERM_DROP_RE = /blocked|deactivated|not found|kicked|PEER_ID|chat_id is empty/i;
const hh = (h) => String(h).padStart(2, "0") + ":00";

const MENU = {
  keyboard: [
    [{ text: "📅 Сьогодні", style: "primary" }, { text: "➡️ Завтра", style: "primary" }],
    [{ text: "🗓 Тиждень" }, { text: "🔄 Заміни" }, { text: "📝 Відпрац." }],
    [{ text: "🔎 Де викладач?" }, { text: "⚙️ Налаштування" }],
  ],
  resize_keyboard: true, is_persistent: true, input_field_placeholder: "Обери кнопку або напиши групу, прізвище чи предмет",
};

async function secretOf(token) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("pfk-rozklad:" + token));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

// ---------------------------------------------------------------- дані з GitHub Pages або KV воркера
async function getJSON(env, path) {
  const base = env.SITE_URL.endsWith("/") ? env.SITE_URL : env.SITE_URL + "/";
  const r = await fetch(base + path, { cf: { cacheTtlByStatus: { "200-299": 120, "400-599": 0 } } });
  if (!r.ok) throw new Error(path + ": " + r.status);
  return r.json();
}
const tsOf = (x) => { const t = Date.parse(x?.updated || ""); return Number.isFinite(t) ? t : 0; };
async function loadSite(env) {
  const [pagesIndex, bundle] = await Promise.all([
    getJSON(env, "data/index.json").catch(() => null),
    env.USERS.get("s:site:bundle", "json").catch(() => null),
  ]);
  if (bundle?.index && (!pagesIndex || tsOf(bundle.index) >= tsOf(pagesIndex))) {
    return { index: bundle.index, groups: bundle.groups || null, fallbackGroups: bundle.groups || null, consultations: bundle.consultations || null };
  }
  if (pagesIndex) return { index: pagesIndex, groups: null, fallbackGroups: bundle?.groups || null, consultations: bundle?.consultations || null };
  throw new Error("data/index.json unavailable");
}
async function loadConsultations(env, site) {
  if (site?.consultations?.items?.length) return site.consultations;
  const fromPages = await getJSON(env, `data/consultations.json?v=${encodeURIComponent(site?.index?.hash || "")}`).catch(() => null);
  return fromPages || site?.consultations || { items: [], sources: [] };
}
const normSubj = (s) => String(s || "").toLowerCase().replace(/\([^)]*\)/g, " ").replace(/[«»"'’ʼ.,;]/g, " ").replace(/\s+/g, " ").trim();
const normTeacher = (s) => String(s || "")
  .trim()
  .replace(/^(?:(?:(?:к|д)\.\s*[а-яіїєґ]+\.\s*н\.|д\.\s*ф\.|доц\.|проф\.|ст\.\s*викл\.|викл\.)[\s,]*)+/i, "")
  .replace(/\s+/g, " ")
  .replace(/\.+$/, "")
  .toLowerCase();
const normTeacherKey = (s) => norm(normTeacher(s).replace(/[.,]/g, ""));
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
const toMin = (hm) => { const [h, m] = String(hm || "0:0").split(":").map(Number); return h * 60 + m; };
// дані групи/викладача з версією з index.json або зі свіжого KV-знімка
const groupJSON = (env, site, slug) => {
  if (site.groups?.[slug]) return Promise.resolve(site.groups[slug]);
  const dir = String(slug || "").startsWith("t-") ? "t" : "g";
  return getJSON(env, `data/${dir}/${slug}.json?v=${encodeURIComponent(site.index.hash || "")}`)
    .catch((err) => {
      if (site.fallbackGroups?.[slug]) return site.fallbackGroups[slug];
      throw err;
    });
};
const allGroups = (index) => Object.entries(index.courses || {}).flatMap(([c, gs]) => gs.map((g) => ({ ...g, course: +c, kind: "group" })));
const allTeachers = (index) => (index.teachers || []).map((t) => ({ ...t, kind: "teacher" }));
const findGroup = (index, name) => allGroups(index).find((g) => norm(g.name) === norm(name) || g.slug === String(name || "").toLowerCase());
const findTeacher = (index, q) => {
  const s = String(q || "").trim();
  if (!s) return null;
  const ns = norm(s);
  const nk = normTeacherKey(s);
  return allTeachers(index).find((t) =>
    t.slug === s.toLowerCase()
    || norm(t.name) === ns
    || (nk && normTeacherKey(t.name) === nk)
    || (t.aliases || []).some((a) => norm(a) === ns || (nk && normTeacherKey(a) === nk))
  ) || null;
};
const findTarget = (index, q) => findGroup(index, q) || findTeacher(index, q);
const searchTeachers = (index, q, consItems = []) => {
  const nk = normTeacherKey(q);
  if (nk.length < 2) return [];
  const fullBySlug = new Map();
  for (const c of consItems || []) {
    if (!c?.slug) continue;
    const arr = fullBySlug.get(c.slug) || [];
    if (c.full_name) arr.push(c.full_name);
    for (const a of c.aliases || []) arr.push(a);
    fullBySlug.set(c.slug, arr);
  }
  const scored = [];
  for (const t of allTeachers(index)) {
    const cands = [t.name, ...(t.aliases || []), ...(fullBySlug.get(t.slug) || [])];
    let best = 99;
    for (const cand of cands) {
      const ck = normTeacherKey(cand);
      const csur = norm(surnameOf(normTeacher(cand)));
      if (!ck) continue;
      if (ck === nk || (csur && csur === nk)) best = Math.min(best, 0);
      else if (nk.length >= 3 && (ck.startsWith(nk) || (csur && csur.startsWith(nk)))) best = Math.min(best, 1);
      else if (nk.length >= 3 && ck.includes(nk)) best = Math.min(best, 2);
    }
    if (best < 99) scored.push({ t, best });
  }
  scored.sort((a, b) => a.best - b.best || a.t.name.localeCompare(b.t.name, "uk"));
  return scored.map((x) => x.t);
};

function groupTeachers(index, groupDoc) {
  if (!groupDoc || groupDoc.kind === "teacher") return [];
  const allT = allTeachers(index);
  const byKey = new Map();
  const bySur = new Map();
  for (const t of allT) {
    for (const nm of [t.name, ...(t.aliases || [])]) {
      const k = normTeacherKey(nm);
      if (k) byKey.set(k, t);
      const sn = norm(surnameOf(normTeacher(nm)));
      if (sn.length >= 3) {
        if (!bySur.has(sn)) bySur.set(sn, new Set());
        bySur.get(sn).add(t.slug);
      }
    }
  }
  const tBySlug = new Map(allT.map((t) => [t.slug, t]));
  const found = new Map();
  const collect = (includeCancelled) => {
    for (const d of Object.values(groupDoc.days || {})) {
      for (const it of d.items || []) {
        if ((!includeCancelled && it.cancelled) || !it.teacher) continue;
        const k = normTeacherKey(it.teacher);
        let t = k ? byKey.get(k) : null;
        if (!t) {
          const sn = norm(surnameOf(normTeacher(it.teacher)));
          const slugs = sn.length >= 3 ? bySur.get(sn) : null;
          if (slugs?.size === 1) t = tBySlug.get([...slugs][0]);
        }
        if (t) found.set(t.slug, t);
      }
    }
  };
  collect(false);
  if (!found.size) collect(true);
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, "uk"));
}

// підписники (KV)
async function listUsers(env) {
  const users = [];
  let cursor;
  do {
    const r = await env.USERS.list({ prefix: "u:", cursor });
    for (const k of r.keys) if (k.metadata?.g) users.push({ id: k.name.slice(2), ...DEFAULTS, ...k.metadata });
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  return users;
}
async function getUser(env, id) {
  const r = await env.USERS.getWithMetadata("u:" + id);
  return r.metadata ? { ...DEFAULTS, ...r.metadata } : null;
}
const bit = (v) => (v ? 1 : 0);
const saveUser = (env, id, u) => env.USERS.put("u:" + id, "", { metadata: {
  g: u.g, m: bit(u.m), e: bit(u.e), c: bit(u.c), w: bit(u.w), s: bit(u.s), sg: +u.sg || 0, mh: +u.mh || DEFAULTS.mh, eh: +u.eh || DEFAULTS.eh, ...(u.mv ? { mv: +u.mv } : {}), ...(u.at ? { at: String(u.at) } : {}) } });
// підгрупа: показуємо спільні пари і пари своєї підгрупи (для викладачів підгруп немає)
const mine = (items, sg) => (sg ? items.filter((x) => !x.subgroup || x.subgroup === sg) : items);
const hasSubgroups = (g) => g?.kind !== "teacher" && Object.values(g.days).some((d) => d.items.some((x) => x.subgroup));

// ---------------------------------------------------------------- тексти
function lessonLine(it, isTeacher = false) {
  const n = NUM[it.pair] || it.pair + ".";
  if (it.cancelled) {
    const grp = isTeacher && it.group_label ? ` (${esc(it.group_label)})` : "";
    const note = it.cancel_note ? esc(it.cancel_note) : "вікно";
    return `${n} <s>${esc(it.subject)}${grp}</s> — <b>${note}</b>`;
  }
  const rm = it.room && !it.online ? (String(it.room).match(/^\d+$/) ? `ауд. ${it.room}` : it.room !== "потік" ? it.room : "") : "";
  const extra = isTeacher
    ? [it.choice ? "за вибором" : "", it.group_label ? `👥 ${esc(it.group_label)}` : "", esc(rm), it.online ? "онлайн" : ""].filter(Boolean)
    : [it.subgroup ? `${it.subgroup} підгр.` : it.choice ? "за вибором" : "", esc(it.teacher || ""), it.online ? "онлайн" : ""].filter(Boolean);
  return `${n} ${it.start}–${it.end}  <b>${esc(((it.type || "") + " " + it.subject).trim())}</b>${it.changed ? " 🔄" : ""}` + (extra.length ? `\n      <i>${extra.join(", ")}</i>` : "");
}

function fmtDay(g, iso, title, sg = 0) {
  const isT = g.kind === "teacher";
  const who = isT ? `🎓 ${esc(g.teacher || g.group)}` : esc(g.group);
  const head = `📅 <b>${title}: ${DAYS[dow(iso)]}, ${ddmm(iso)}</b> · ${who}`;
  const day0 = g.days[iso];
  const day = day0 && { ...day0, items: isT ? day0.items : mine(day0.items, sg) };
  if (!day) return [0, 6].includes(dow(iso)) ? `${head}\n😴 Вихідний` : `${head}\n⚠️ Розклад на цю дату ще не опубліковано`;
  if (!day.items.length) return `${head}\nПар немає 🎉`;
  const live = day.items.filter((x) => !x.cancelled);
  const out = [head, "", ...day.items.map((it) => lessonLine(it, isT))];
  if (day.items.some((x) => x.changed || x.cancelled)) out.push("\n🔄 — заміна з «Змін до розкладу»");
  if (live.length) {
    const nPairs = new Set(live.map((x) => x.pair)).size;
    out.push(`\n🏁 ${live[0].start}–${live[live.length - 1].end} · ${nPairs} ${plural(nPairs)}`);
  }
  return out.join("\n");
}

function fmtWeek(g, monday, sg = 0) {
  const isT = g.kind === "teacher";
  const who = isT ? `🎓 ${esc(g.teacher || g.group)}` : esc(g.group);
  const out = [`🗓 <b>Тиждень ${ddmm(monday)}–${ddmm(addDays(monday, 4))}</b> · ${who}`];
  let weekTotal = 0;
  let anyDay = false;
  for (let i = 0; i < 6; i++) {
    const iso = addDays(monday, i);
    const day = g.days[iso];
    if (!day) { if (i < 5) out.push(`<b>${SHORT[dow(iso)]} ${ddmm(iso)}</b>: ⚠️ ще не опубліковано`); continue; }
    anyDay = true;
    const L = (isT ? day.items : mine(day.items, sg)).filter((x) => !x.cancelled);
    if (!L.length) out.push(`<b>${SHORT[dow(iso)]} ${ddmm(iso)}</b>: пар немає 🎉`);
    else {
      weekTotal += isT ? L.length : new Set(L.map((x) => x.pair)).size;
      out.push(`<b>${SHORT[dow(iso)]} ${ddmm(iso)}</b> · ${L[0].start}–${L[L.length - 1].end}\n` + L.map((x) => `  ${x.pair}. ${esc(x.subject)}${isT && x.group_label ? ` (${esc(x.group_label)})` : ""}${x.changed ? " 🔄" : ""}`).join("\n"));
    }
  }
  if (weekTotal > 0) out.push(`📊 Разом за тиждень: <b>${weekTotal} ${plural(weekTotal)}</b> (${weekTotal * 2} год)`);
  else if (!anyDay) {
    const dates = availDatesOf(g);
    if (dates.length) out.push(`<i>Доступний розклад: ${ddmm(dates[0])}–${ddmm(dates[dates.length - 1])}</i>`);
  }
  return out.join("\n\n");
}

function fmtChanges(g) {
  const isT = g.kind === "teacher";
  const who = isT ? `🎓 ${esc(g.teacher || g.group)}` : esc(g.group);
  const rows = g.changes.filter((z) => z.date >= kyivISO());
  if (!rows.length) return `🔄 <b>Заміни</b> · ${who}\n\nНових замін немає ✅`;
  return `🔄 <b>Заміни</b> · ${who}\n\n` + rows.map((z) => {
    if (isT) {
      if (z.role === "removed") return `• ${ddmm(z.date)} (${SHORT[dow(z.date)]}), ${z.pair} пара · ${esc(z.group)}: <s>${esc(z.subject)}</s> — ${z.to === "вікно" ? "<b>вікно</b>" : "заміна → " + esc(z.to || "")}`;
      return `• ${ddmm(z.date)} (${SHORT[dow(z.date)]}), ${z.pair} пара · ${esc(z.group)}: <b>${esc(z.subject)}</b>`;
    }
    return `• ${ddmm(z.date)} (${SHORT[dow(z.date)]}), ${z.pair} пара: ${z.subject.toLowerCase() === "вікно" ? "<b>вікно</b>" : esc(z.subject + (z.teacher ? ", " + z.teacher : ""))}`;
  }).join("\n");
}

const helpText = (u, chatId, g) => [
  `Я бот розкладу <b>усіх груп і викладачів ПФК НЮУ</b> 👋`,
  u ? (g?.kind === "teacher" ? `🎓 Твій розклад: <b>${esc(g.teacher)}</b>` : `👥 Твоя група: <b>${esc(u.g)}</b>`) : "👥 Спершу обери групу (/group) або викладача (/teacher)",
  `<b>Кнопки внизу</b>\n📅 Сьогодні · ➡️ Завтра · 🗓 Тиждень · 🔄 Заміни · 📝 Відпрац. · 🔎 Де викладач? (/find)\n📊 Підрахунок пар — /count (напр. <code>/count 01.11-30.11</code> або <code>/count Гнідаш</code>)`,
  `<b>Сам пишу</b>\n🌅 зранку — пари на сьогодні\n🌆 увечері — пари на завтра\n🗓 у неділю — огляд тижня\n🔔 одразу — нові заміни й графік відпрацювань\n⏰ за 30 хв — нагадування на обрані консультації`,
  `Час, підгрупу й беззвучний режим — у ⚙️ <b>Налаштуваннях</b>.`,
  `Працюю і в груповому чаті: додай мене в чат і надішли /group.`,
  `<code>${chatId}</code>`,
].join("\n\n");

const kyivHM = (ms = Date.now()) => {
  const p = kyivParts(ms);
  return `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
};

const groupRoomMap = (index) => {
  const m = new Map();
  for (const g of allGroups(index)) {
    if (g.room) m.set(norm(g.name), String(g.room).trim());
  }
  return m;
};

const formatRoom = (r) => {
  const s = String(r || "").trim();
  if (!s) return "";
  return /^\d+(?:\s*,\s*\d+)*$/.test(s) ? `ауд. ${s}` : s;
};

function resolveRoom(it, index, roomMap = null) {
  if (!it) return "ауд. не вказано";
  if (it.online) return "дистанційно";
  const rawRoom = String(it.room || "").trim();
  if (rawRoom && rawRoom.toLowerCase() !== "потік") return formatRoom(rawRoom);
  const map = roomMap || groupRoomMap(index);
  const groups = it.groups?.length ? it.groups : (it.group_label ? [it.group_label] : []);
  const rooms = [...new Set(groups.map((gn) => map.get(norm(gn))).filter(Boolean))];
  if (rooms.length) return formatRoom(rooms.join(", "));
  return "ауд. не вказано";
}

function itemTimes(it, index) {
  const pairBell = index?.bells?.[String(it.pair)];
  const start = it.start || pairBell?.[0] || "";
  const end = it.end || pairBell?.[1] || "";
  return { start, end, startMin: start ? toMin(start) : 0, endMin: end ? toMin(end) : 0 };
}

function fmtDurMin(mins) {
  const mTotal = Math.max(1, Math.round(mins));
  const h = Math.floor(mTotal / 60), m = mTotal % 60;
  if (!h) return `${m} хв`;
  return m ? `${h} год ${m} хв` : `${h} год`;
}

function teacherConsultSlots(consItems, teacherDoc) {
  if (!consItems?.length || !teacherDoc) return [];
  const tKeys = new Set([teacherDoc.teacher, teacherDoc.group, ...(teacherDoc.aliases || [])].map(normTeacherKey).filter(Boolean));
  return consItems.filter((c) => {
    if (c.slug && teacherDoc.slug && c.slug === teacherDoc.slug) return true;
    return [c.teacher, ...(c.aliases || [])].map(normTeacherKey).some((k) => tKeys.has(k));
  });
}

function nearestConsult(slots, todayWd, curMin) {
  if (!slots?.length) return null;
  const todayLater = slots.filter((c) => c.day_num === todayWd && toMin(c.start) > curMin).sort((a, b) => toMin(a.start) - toMin(b.start));
  if (todayLater.length) return { slot: todayLater[0], offset: 0 };
  for (let off = 1; off <= 7; off++) {
    const wd = (todayWd + off) % 7;
    const daySlots = slots.filter((c) => c.day_num === wd).sort((a, b) => toMin(a.start) - toMin(b.start));
    if (daySlots.length) return { slot: daySlots[0], offset: off };
  }
  return null;
}

function locateTeacher(index, teacherDoc, consItems = [], nowMs = Date.now()) {
  const { iso: todayIso, hour, minute } = kyivParts(nowMs);
  const curMin = hour * 60 + minute;
  const todayWd = dow(todayIso);
  const todayDay = teacherDoc.days?.[todayIso] || null;
  const withTimes = (it) => {
    const tm = itemTimes(it, index);
    return { ...it, _start: tm.start, _end: tm.end, _startMin: tm.startMin, _endMin: tm.endMin };
  };
  const todayItems = (todayDay?.items || []).map(withTimes).sort((a, b) => a._startMin - b._startMin || a.pair - b.pair);
  const liveToday = todayItems.filter((it) => !it.cancelled);
  const cancelledToday = todayItems.filter((it) => it.cancelled);
  const currentLessons = liveToday.filter((it) => it._start && it._end && it._startMin <= curMin && curMin < it._endMin);
  const cancelledNow = cancelledToday.find((it) => it._start && it._end && it._startMin <= curMin && curMin < it._endMin) || null;
  const prevLesson = [...liveToday].reverse().find((it) => it._end && it._endMin <= curMin) || null;
  const nextLessonToday = liveToday.find((it) => it._start && it._startMin > curMin) || null;

  const cSlots = teacherConsultSlots(consItems, teacherDoc);
  const todayConsults = cSlots.filter((c) => c.day_num === todayWd).sort((a, b) => toMin(a.start) - toMin(b.start));
  const currentConsult = todayConsults.find((c) => toMin(c.start) <= curMin && curMin < toMin(c.end)) || null;
  const nextConsultToday = todayConsults.find((c) => toMin(c.start) > curMin) || null;

  let nextFutureLesson = null;
  for (const iso of Object.keys(teacherDoc.days || {}).sort()) {
    if (iso <= todayIso) continue;
    const futureItems = (teacherDoc.days[iso]?.items || []).filter((it) => !it.cancelled).map(withTimes)
      .sort((a, b) => a._startMin - b._startMin || a.pair - b.pair);
    if (futureItems.length) {
      nextFutureLesson = { iso, item: futureItems[0] };
      break;
    }
  }
  const nextConsult = nearestConsult(cSlots, todayWd, curMin);

  let state = "empty";
  let reason = "";
  if (currentLessons.length) {
    state = "lesson";
  } else if (currentConsult) {
    state = "consult";
  } else if (todayDay && (nextLessonToday || nextConsultToday)) {
    state = "break";
    if (cancelledNow) reason = "cancelled_window";
    else if (!nextLessonToday && nextConsultToday) reason = "before_consult";
    else if (!prevLesson && nextLessonToday) reason = "before";
    else if (prevLesson && nextLessonToday) {
      const gap = nextLessonToday._startMin - prevLesson._endMin;
      reason = nextLessonToday.pair - prevLesson.pair <= 1 && gap <= 35 ? "break" : "window";
    }
  } else if ([0, 6].includes(todayWd) && !todayItems.length) {
    state = "weekend";
  } else if (!todayDay) {
    state = "unpublished";
  } else if (liveToday.length) {
    state = "done";
  } else if (cancelledToday.length) {
    state = "cancelled_day";
  }

  return {
    todayIso, todayWd, curMin, todayDay, todayItems, liveToday, cancelledToday,
    currentLessons, cancelledNow, prevLesson, nextLessonToday,
    todayConsults, currentConsult, nextConsultToday, nextFutureLesson, nextConsult,
    state, reason,
  };
}

function fmtWhereTeacher(index, teacherDoc, consItems = [], nowMs = Date.now()) {
  const loc = locateTeacher(index, teacherDoc, consItems, nowMs);
  const roomMap = groupRoomMap(index);
  const name = teacherDoc.teacher || teacherDoc.group;
  const lines = [
    `🔎 <b>Де зараз ${esc(name)}</b>`,
    `🕒 ${DAYS[loc.todayWd]}, ${ddmm(loc.todayIso)} · ${kyivHM(nowMs)}`,
    "",
  ];

  const fmtLessonSummary = (it) => {
    const rm = resolveRoom(it, index, roomMap);
    const subj = ((it.type || "") + " " + it.subject).trim();
    const grp = it.group_label ? `👥 ${esc(it.group_label)}` : "";
    return `📍 <b>${esc(rm)}</b>\n${grp ? grp + " · " : ""}<b>${esc(subj)}</b>${it.changed ? " 🔄 <i>(заміна)</i>" : ""}`;
  };

  if (loc.state === "lesson") {
    for (const cur of loc.currentLessons) {
      const left = cur._endMin - loc.curMin;
      lines.push(`🟢 <b>Зараз іде ${cur.pair} пара</b> (${esc(cur._start)}–${esc(cur._end)}, ще ${fmtDurMin(left)})`);
      lines.push(fmtLessonSummary(cur));
    }
    if (loc.nextLessonToday) {
      const nx = loc.nextLessonToday;
      lines.push(`\n⏭ <b>Далі о ${esc(nx._start)}:</b> ${esc(resolveRoom(nx, index, roomMap))} · ${esc(nx.group_label || "—")} · ${esc(nx.subject)}${nx.changed ? " 🔄" : ""}`);
    } else if (loc.nextConsultToday) {
      const nc = loc.nextConsultToday;
      lines.push(`\n⏭ <b>Далі відпрацювання:</b> ${esc(nc.start)}–${esc(nc.end)} <i>(ауд. уточнюйте у викладача)</i>`);
    }
  } else if (loc.state === "consult") {
    const c = loc.currentConsult;
    const left = toMin(c.end) - loc.curMin;
    lines.push(`🟡 <b>Зараз відпрацювання / консультація</b> (${esc(c.start)}–${esc(c.end)}, ще ${fmtDurMin(left)})`);
    lines.push(`📍 <i>Аудиторію уточнюйте у викладача</i>`);
    if (c.subjects?.length) lines.push(`📚 ${esc(c.subjects.join("; "))}`);
    if (loc.nextLessonToday) {
      const nx = loc.nextLessonToday;
      lines.push(`\n⏭ <b>Далі о ${esc(nx._start)}:</b> ${esc(resolveRoom(nx, index, roomMap))} · ${esc(nx.group_label || "—")} · ${esc(nx.subject)}${nx.changed ? " 🔄" : ""}`);
    }
  } else if (loc.state === "break") {
    const titleByReason = {
      cancelled_window: `⚪️ <b>Зараз вікно</b> (${esc(loc.cancelledNow?.cancel_note || "пару скасовано")})`,
      before: `⏳ <b>Пари сьогодні ще не почались</b>`,
      break: `☕ <b>Зараз перерва</b>`,
      window: `🪟 <b>Зараз вікно між парами</b>`,
      before_consult: `⏳ <b>Пари завершились, попереду відпрацювання</b>`,
    };
    lines.push(titleByReason[loc.reason] || `☕ <b>Зараз перерва / вікно</b>`);
    if (loc.nextLessonToday) {
      const nx = loc.nextLessonToday;
      const wait = nx._startMin - loc.curMin;
      lines.push(`⏭ <b>Наступна: ${nx.pair} пара</b> через ${fmtDurMin(wait)} (${esc(nx._start)}–${esc(nx._end)})`);
      lines.push(fmtLessonSummary(nx));
    } else if (loc.nextConsultToday) {
      const nc = loc.nextConsultToday;
      const wait = toMin(nc.start) - loc.curMin;
      lines.push(`📝 <b>Консультація сьогодні</b> через ${fmtDurMin(wait)} (${esc(nc.start)}–${esc(nc.end)})`);
      if (nc.subjects?.length) lines.push(`📚 ${esc(nc.subjects.join("; "))}`);
      lines.push(`<i>Аудиторію уточнюйте у викладача</i>`);
    }
  } else {
    const idleTitle = {
      weekend: `😴 <b>Сьогодні вихідний</b>`,
      done: `🏁 <b>Сьогодні пари вже завершились</b>`,
      cancelled_day: `⚪️ <b>Сьогоднішні пари скасовано</b>`,
      unpublished: `⚠️ <b>Розклад на сьогодні ще не опубліковано</b>`,
      empty: `📭 <b>Сьогодні пар немає</b>`,
    }[loc.state];
    lines.push(idleTitle);
    if (loc.nextFutureLesson) {
      const { iso, item } = loc.nextFutureLesson;
      const dLabel = iso === addDays(loc.todayIso, 1) ? "Завтра" : DAYS[dow(iso)];
      lines.push(`⏭ <b>Найближча пара:</b> ${dLabel}, ${ddmm(iso)} о ${esc(item._start)}–${esc(item._end)} (${item.pair} п.)`);
      lines.push(`📍 <b>${esc(resolveRoom(item, index, roomMap))}</b> · ${item.group_label ? `👥 ${esc(item.group_label)} · ` : ""}${esc(item.subject)}${item.changed ? " 🔄" : ""}`);
    } else {
      lines.push(`<i>У найближчому опублікованому розкладі пар не знайдено.</i>`);
    }
    if (loc.nextConsult) {
      const { slot, offset } = loc.nextConsult;
      const dayLbl = offset === 0 ? "Сьогодні" : offset === 1 ? "Завтра" : slot.day;
      lines.push(`📝 <b>Найближче відпрацювання:</b> ${esc(dayLbl)}, ${esc(slot.start)}–${esc(slot.end)}`);
    }
  }

  if (loc.todayItems.length || loc.todayConsults.length) {
    lines.push("", `🗺 <b>Маршрут на сьогодні</b>`);
    for (const it of loc.todayItems) {
      if (it.cancelled) {
        const grp = it.group_label ? ` (${esc(it.group_label)})` : "";
        lines.push(`• ${it.pair} п. · ${esc(it._start)}–${esc(it._end)} · <s>${esc(it.subject)}${grp}</s> — <i>${esc(it.cancel_note || "скасовано")}</i>`);
      } else {
        const isNow = it._startMin <= loc.curMin && loc.curMin < it._endMin;
        const isDone = loc.curMin >= it._endMin;
        const mark = isNow ? "🟢" : isDone ? "✓" : "•";
        const rm = resolveRoom(it, index, roomMap);
        lines.push(`${mark} ${it.pair} п. · ${esc(it._start)}–${esc(it._end)} · <b>${esc(rm)}</b> · ${esc(it.group_label || "—")} · ${esc(it.subject)}${it.changed ? " 🔄" : ""}`);
      }
    }
    for (const c of loc.todayConsults) {
      const cNow = toMin(c.start) <= loc.curMin && loc.curMin < toMin(c.end);
      const subjs = c.subjects?.length ? ` · ${esc(c.subjects.join("; "))}` : "";
      lines.push(`${cNow ? "🟡" : "📝"} Консультація · ${esc(c.start)}–${esc(c.end)}${subjs} <i>(ауд. уточнюйте)</i>`);
    }
  }
  return lines.join("\n");
}

const whereSiteLink = (env, tDoc) => (env.SITE_URL.endsWith("/") ? env.SITE_URL : env.SITE_URL + "/") + `?find=${encodeURIComponent(tDoc.slug)}#where`;

function whereTeacherKb(env, tDoc, nowMs = Date.now()) {
  const today = kyivISO(new Date(nowMs));
  return {
    inline_keyboard: [
      [{ text: "🔄 Оновити", callback_data: "wh:" + tDoc.slug }, { text: "🗓 Весь тиждень викладача", callback_data: `whw:${tDoc.slug}:${mondayOf(today)}` }],
      [{ text: "🔎 Інший викладач", callback_data: "wh:menu" }, { text: "🌐 На сайті", url: whereSiteLink(env, tDoc) }],
    ],
  };
}

function whereWeekView(env, tDoc, monday) {
  const mon = monday || mondayOf(kyivISO());
  return [
    fmtWeek(tDoc, mon, 0),
    {
      inline_keyboard: [
        [{ text: "◀️ Попередній", callback_data: `whw:${tDoc.slug}:${addDays(mon, -7)}` }, { text: "Наступний ▶️", callback_data: `whw:${tDoc.slug}:${addDays(mon, 7)}` }],
        [{ text: "🔎 Де зараз?", callback_data: "wh:" + tDoc.slug }, { text: "📊 Підрахунок", callback_data: `cntt:${tDoc.slug}:w:${mon}` }],
        [{ text: "🔎 Інший викладач", callback_data: "wh:menu" }, { text: "🌐 Сайт", url: siteLink(env, tDoc) }],
      ],
    },
  ];
}

function whereTeachersKb(index, page = 0) {
  const list = allTeachers(index);
  const per = 14;
  const pages = Math.max(1, Math.ceil(list.length / per));
  const p = Math.max(0, Math.min(page, pages - 1));
  const slice = list.slice(p * per, (p + 1) * per);
  const rows = [];
  for (let i = 0; i < slice.length; i += 2) {
    rows.push(slice.slice(i, i + 2).map((t) => ({ text: t.name, callback_data: "wh:" + t.slug })));
  }
  if (pages > 1) {
    rows.push([
      { text: p > 0 ? "◀️ Назад" : "·", callback_data: `whp:${Math.max(0, p - 1)}` },
      { text: `${p + 1}/${pages}`, callback_data: `whp:${p}` },
      { text: p + 1 < pages ? "Далі ▶️" : "·", callback_data: `whp:${Math.min(pages - 1, p + 1)}` },
    ]);
  }
  return { inline_keyboard: rows };
}

function whereMenuView(index, userGroupDoc) {
  const myT = groupTeachers(index, userGroupDoc);
  if (myT.length) {
    const rows = [];
    for (let i = 0; i < myT.length; i += 2) {
      rows.push(myT.slice(i, i + 2).map((t) => ({ text: t.name, callback_data: "wh:" + t.slug })));
    }
    rows.push([{ text: "📋 Усі викладачі", callback_data: "whp:0" }]);
    return [
      `🔎 <b>Де знайти викладача?</b>\nВикладачі групи <b>${esc(userGroupDoc.group)}</b> — обери кнопкою або напиши будь-яке прізвище в чат (напр. <code>Губанов</code> або <code>/find Крайсвітня</code>).`,
      { inline_keyboard: rows },
    ];
  }
  return [
    `🔎 <b>Де знайти викладача?</b>\nОбери викладача зі списку або просто напиши прізвище в чат (напр. <code>Губанов</code> або <code>/find Крайсвітня</code>) 👇`,
    whereTeachersKb(index, 0),
  ];
}

function extractFindQuery(text) {
  const s = String(text || "").trim();
  if (/^\/\S+/.test(s)) return s.replace(/^\/\S+\s*/, "").trim();
  if (/де\s+викладач|знайти\s+викладач/i.test(s)) {
    return s.replace(/^.*?(?:де|знайти)\s+викладач[а-яіїєґ]*\??\s*/i, "").trim();
  }
  return s.replace(/^(?:де|знайти)\s+(?:зараз\s+)?/i, "").trim();
}

const availDatesOf = (g) => Object.keys(g?.days || {}).filter((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)).sort();
const availWeeksOf = (g) => [...new Set(availDatesOf(g).map((d) => mondayOf(d)))].sort();
const availMonthsOf = (g) => [...new Set(availDatesOf(g).map((d) => d.slice(0, 7)))].sort();

const MONTH_STEMS = [
  [1, "січ"], [2, "лют"], [3, "берез"], [4, "квіт"], [5, "трав"], [6, "черв"],
  [7, "лип"], [8, "серп"], [9, "верес"], [10, "жовт"], [11, "листопад"], [12, "груд"],
];

function parseDateRange(q, refIso = kyivISO()) {
  const s = String(q || "").trim();
  if (!s) return null;
  const refYear = +refIso.slice(0, 4);
  const pad2 = (n) => String(n).padStart(2, "0");

  // 1) YYYY-MM-DD .. YYYY-MM-DD
  let m = s.match(/(\d{4}-\d{2}-\d{2})\s*(?:-|–|—|\.\.|по|і|та|\s)\s*(\d{4}-\d{2}-\d{2})/i);
  if (m) {
    const fromIso = m[1] <= m[2] ? m[1] : m[2];
    const toIso = m[1] <= m[2] ? m[2] : m[1];
    return { mode: "r", val: `${fromIso.replace(/-/g, "")}-${toIso.replace(/-/g, "")}`, fromIso, toIso, label: `${ddmm(fromIso)}–${ddmm(toIso)}`, matchedText: m[0] };
  }

  // 2) DD.MM(.YYYY) - DD.MM(.YYYY)
  m = s.match(/(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?\s*(?:-|–|—|\.\.|по|\s)\s*(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?/i);
  if (m) {
    const d1 = +m[1], m1 = +m[2], y1Raw = m[3];
    const d2 = +m[4], m2 = +m[5], y2Raw = m[6];
    if (m1 >= 1 && m1 <= 12 && d1 >= 1 && d1 <= 31 && m2 >= 1 && m2 <= 12 && d2 >= 1 && d2 <= 31) {
      const normY = (y, def) => (!y ? def : y.length === 2 ? 2000 + +y : +y);
      let y1 = normY(y1Raw, refYear);
      let y2 = normY(y2Raw, y1);
      if (!y2Raw && m1 >= 9 && m2 <= 6) y2 = y1 + 1;
      const a = `${y1}-${pad2(m1)}-${pad2(d1)}`;
      const b = `${y2}-${pad2(m2)}-${pad2(d2)}`;
      const fromIso = a <= b ? a : b;
      const toIso = a <= b ? b : a;
      return { mode: "r", val: `${fromIso.replace(/-/g, "")}-${toIso.replace(/-/g, "")}`, fromIso, toIso, label: `${ddmm(fromIso)}–${ddmm(toIso)}`, matchedText: m[0] };
    }
  }

  // 3) Назва місяця (листопад, грудень, у листопаді...)
  const low = s.toLowerCase();
  for (const [mNum, stem] of MONTH_STEMS) {
    const re = new RegExp(`(?:^|\\s)(?:за\\s+|у\\s+|в\\s+)?(${stem}[а-яіїєґ]*)(?![а-яіїєґ])`, "i");
    const mm = low.match(re);
    if (mm) {
      const ym = `${refYear}-${pad2(mNum)}`;
      return { mode: "m", val: ym, fromIso: `${ym}-01`, toIso: `${ym}-31`, label: `${MONTHS[mNum - 1]} ${refYear}`, matchedText: mm[0] };
    }
  }
  return null;
}

function defaultCountMode(g, nowMs = Date.now()) {
  const todayIso = kyivISO(new Date(nowMs));
  const curMonth = todayIso.slice(0, 7);
  const months = availMonthsOf(g);
  if (months.includes(curMonth)) return { mode: "m", val: curMonth };
  if (months.length) return { mode: "m", val: months[months.length - 1] };
  return { mode: "all", val: "0" };
}

function resolveCountSpec(g, mode, val, onlyDone = false, nowMs = Date.now()) {
  const todayIso = kyivISO(new Date(nowMs));
  const dates = availDatesOf(g);
  if (mode === "w") {
    const mon = /^\d{4}-\d{2}-\d{2}$/.test(val || "") ? val : mondayOf(todayIso);
    return { mode: "w", val: mon, fromIso: mon, toIso: addDays(mon, 5), label: `Тиждень ${ddmm(mon)}–${ddmm(addDays(mon, 4))}`, onlyDone: !!onlyDone };
  }
  if (mode === "m") {
    const ym = /^\d{4}-\d{2}$/.test(val || "") ? val : defaultCountMode(g, nowMs).val;
    const mIdx = Math.max(0, Math.min(11, (+ym.slice(5, 7) || 1) - 1));
    return { mode: "m", val: ym, fromIso: `${ym}-01`, toIso: `${ym}-31`, label: `${MONTHS[mIdx]} ${ym.slice(0, 4)}`, onlyDone: !!onlyDone };
  }
  if (mode === "r") {
    const m = String(val || "").match(/^(\d{4})(\d{2})(\d{2})-(\d{4})(\d{2})(\d{2})$/);
    if (m) {
      const fromIso = `${m[1]}-${m[2]}-${m[3]}`;
      const toIso = `${m[4]}-${m[5]}-${m[6]}`;
      return { mode: "r", val, fromIso, toIso, label: `${ddmm(fromIso)}–${ddmm(toIso)}`, onlyDone: !!onlyDone };
    }
  }
  const fromIso = dates[0] || "";
  const toIso = dates[dates.length - 1] || "";
  const label = dates.length ? `Увесь період (${ddmm(fromIso)}–${ddmm(toIso)})` : "Увесь період";
  return { mode: "all", val: "0", fromIso, toIso, label, onlyDone: !!onlyDone };
}

function countPairs(g, { fromIso = "", toIso = "", sg = 0, onlyDone = false, todayIso = kyivISO() } = {}) {
  const isT = g?.kind === "teacher";
  const dates = availDatesOf(g).filter((iso) => (!fromIso || iso >= fromIso) && (!toIso || iso <= toIso));
  let totalPairs = 0;
  let conductedPairs = 0;
  let lk = 0;
  let pr = 0;
  let changedCount = 0;
  let cancelledCount = 0;
  let activeDays = 0;
  let hasFuture = false;
  const subjMap = new Map();

  const grpLabel = (it) => {
    if (Array.isArray(it.groups) && it.groups.length === 1) return it.groups[0];
    if (Array.isArray(it.groups) && it.groups.length === 2) return it.groups.join(", ");
    if ((Array.isArray(it.groups) && it.groups.length > 2) || it.stream) return "потік";
    return it.group_label || "інше";
  };

  for (const iso of dates) {
    const day = g.days[iso];
    const rawItems = isT ? (day?.items || []) : mine(day?.items || [], sg);
    const liveAll = rawItems.filter((x) => !x.cancelled);
    if (iso > todayIso && liveAll.length) hasFuture = true;
    if (onlyDone && iso > todayIso) continue;

    cancelledCount += rawItems.length - liveAll.length;
    if (!liveAll.length) continue;
    activeDays++;

    if (isT) {
      totalPairs += liveAll.length;
      if (iso <= todayIso) conductedPairs += liveAll.length;
      for (const it of liveAll) {
        if (it.type === "Лк") lk++;
        else if (it.type === "Пр") pr++;
        if (it.changed) changedCount++;
        const sName = it.subject || "Без назви";
        let ent = subjMap.get(sName);
        if (!ent) { ent = { subject: sName, count: 0, lk: 0, pr: 0, groups: new Map() }; subjMap.set(sName, ent); }
        ent.count++;
        if (it.type === "Лк") ent.lk++;
        else if (it.type === "Пр") ent.pr++;
        const gl = grpLabel(it);
        ent.groups.set(gl, (ent.groups.get(gl) || 0) + 1);
      }
    } else {
      const dayPairs = new Set(liveAll.map((x) => x.pair)).size;
      totalPairs += dayPairs;
      if (iso <= todayIso) conductedPairs += dayPairs;
      const seenPairSubj = new Set();
      for (const it of liveAll) {
        const sName = it.subject || "Без назви";
        const k = `${it.pair}\0${sName}`;
        if (seenPairSubj.has(k)) continue;
        seenPairSubj.add(k);
        if (it.type === "Лк") lk++;
        else if (it.type === "Пр") pr++;
        if (it.changed) changedCount++;
        let ent = subjMap.get(sName);
        if (!ent) { ent = { subject: sName, count: 0, lk: 0, pr: 0, groups: new Map() }; subjMap.set(sName, ent); }
        ent.count++;
        if (it.type === "Лк") ent.lk++;
        else if (it.type === "Пр") ent.pr++;
      }
    }
  }

  const subjects = [...subjMap.values()]
    .map((s) => ({
      ...s,
      groups: [...s.groups.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "uk")),
    }))
    .sort((a, b) => b.count - a.count || a.subject.localeCompare(b.subject, "uk"));

  return {
    totalPairs, conductedPairs, lk, pr, changedCount, cancelledCount,
    activeDays, daysCount: dates.length, hasFuture, subjects,
  };
}

function fmtCount(g, spec, sg = 0, nowMs = Date.now()) {
  const todayIso = kyivISO(new Date(nowMs));
  const isT = g.kind === "teacher";
  const who = isT ? `🎓 ${esc(g.teacher || g.group)}` : esc(g.group);
  const res = countPairs(g, { fromIso: spec.fromIso, toIso: spec.toIso, sg, onlyDone: spec.onlyDone, todayIso });
  const lines = [
    `📊 <b>Підрахунок пар</b> · ${who}`,
    `📆 <b>${esc(spec.label)}</b>${spec.onlyDone ? ` <i>(лише проведені до ${ddmm(todayIso)})</i>` : ""}`,
    "",
  ];
  if (!res.daysCount) {
    lines.push("На цей період даних розкладу немає.");
  } else {
    lines.push(`✅ Усього: <b>${res.totalPairs} ${plural(res.totalPairs)}</b> (${res.totalPairs * 2} год)`);
    if (!spec.onlyDone && res.hasFuture && res.conductedPairs !== res.totalPairs) {
      lines.push(`📌 Вже проведено до ${ddmm(todayIso)}: <b>${res.conductedPairs} ${plural(res.conductedPairs)}</b> (${res.conductedPairs * 2} год)`);
    }
    const meta = [
      res.pr ? `Пр: ${res.pr}` : "",
      res.lk ? `Лк: ${res.lk}` : "",
      res.changedCount ? `🔄 замін: ${res.changedCount}` : "",
      res.cancelledCount ? `скасовано: ${res.cancelledCount}` : "",
    ].filter(Boolean);
    if (meta.length) lines.push(meta.join(" · "));
    if (res.subjects.length) {
      lines.push("", `📚 <b>${isT ? "За предметами та групами" : "За предметами"}</b>`);
      for (const s of res.subjects.slice(0, 15)) {
        lines.push(`• <b>${esc(s.subject)}</b> — ${s.count} ${plural(s.count)} (${s.count * 2} год)`);
        if (isT && s.groups.length) {
          lines.push(`   <i>${s.groups.map(([gn, c]) => `${esc(gn)}: ${c}`).join(" · ")}</i>`);
        }
      }
      if (res.subjects.length > 15) lines.push(`<i>… та ще ${res.subjects.length - 15} предметів</i>`);
    }
  }
  const allD = availDatesOf(g);
  if (allD.length) {
    lines.push("", `<i>Історія: ${ddmm(allD[0])}–${ddmm(allD[allD.length - 1])}. Діапазон: <code>/count 01.11-30.11</code></i>`);
  }
  return [lines.join("\n"), res];
}

function countKb(env, g, spec, res, prefix = "cnt", nowMs = Date.now()) {
  const todayIso = kyivISO(new Date(nowMs));
  const curMon = [0, 6].includes(dow(todayIso)) ? mondayOf(addDays(todayIso, 2)) : mondayOf(todayIso);
  const prevMon = addDays(curMon, -7);
  const doneSuf = spec.onlyDone ? ":1" : "";
  const isAct = (m, v) => spec.mode === m && (!v || spec.val === v) ? { style: "primary" } : {};

  const rows = [
    [
      { text: "Цей тиждень", callback_data: `${prefix}:w:${curMon}${doneSuf}`, ...isAct("w", curMon) },
      { text: "Минулий", callback_data: `${prefix}:w:${prevMon}${doneSuf}`, ...isAct("w", prevMon) },
      { text: "Увесь період", callback_data: `${prefix}:all:0${doneSuf}`, ...isAct("all") },
    ],
  ];

  const months = availMonthsOf(g).slice(-4);
  if (months.length) {
    rows.push(months.map((ym) => {
      const mIdx = Math.max(0, Math.min(11, (+ym.slice(5, 7) || 1) - 1));
      return { text: MONTHS[mIdx], callback_data: `${prefix}:m:${ym}${doneSuf}`, ...isAct("m", ym) };
    }));
  }

  if (res?.hasFuture || spec.onlyDone) {
    const toggleSuf = spec.onlyDone ? "" : ":1";
    rows.push([{
      text: spec.onlyDone ? "📅 Показати з майбутніми" : `✅ Лише проведені до ${ddmm(todayIso)}`,
      callback_data: `${prefix}:${spec.mode}:${spec.val || "0"}${toggleSuf}`,
    }]);
  }

  const navMon = spec.mode === "w" ? spec.val : curMon;
  const backCb = prefix === "cnt" ? `w:${navMon}` : `whw:${g.slug}:${navMon}`;
  const url = siteLink(env, g).replace(/#.*$/, "") + "#count";
  rows.push([{ text: "🗓 Тиждень", callback_data: backCb }, { text: "🌐 На сайті", url }]);
  return { inline_keyboard: rows };
}

function parseCountCb(data, isTeacherPrefix) {
  const parts = data.split(":");
  // cnt:<mode>:<val>[:1]  OR  cntt:<slug>:<mode>:<val>[:1]
  const slug = isTeacherPrefix ? parts[1] : null;
  const off = isTeacherPrefix ? 2 : 1;
  const mode = parts[off] || "all";
  const val = parts[off + 1] || "0";
  const onlyDone = parts[off + 2] === "1";
  return { slug, mode, val, onlyDone };
}

async function getConsultSubs(env, chatId) {
  const v = await env.USERS.get("cs:" + chatId, "json").catch(() => null);
  return Array.isArray(v) ? v.map(String) : [];
}
async function saveConsultSubs(env, chatId, ids) {
  const uniq = [...new Set(ids.map(String))].slice(0, 10);
  if (!uniq.length) await env.USERS.delete("cs:" + chatId);
  else await env.USERS.put("cs:" + chatId, JSON.stringify(uniq));
  return uniq;
}

function searchConsultItems(items, query) {
  const qRaw = String(query || "").trim();
  const qLow = qRaw.toLowerCase();
  const qNorm = normSubj(qRaw);
  if (!qLow) return [];
  return items.filter((c) =>
    c.teacher.toLowerCase().includes(qLow)
    || (c.full_name || "").toLowerCase().includes(qLow)
    || (c.aliases || []).some((a) => a.toLowerCase().includes(qLow))
    || (c.subjects || []).some((s) => s.toLowerCase().includes(qLow) || (qNorm && normSubj(s).includes(qNorm)))
  );
}

function consultView(env, g, cons, mode, subs = [], query = "") {
  const items = cons?.items || [];
  const todayIso = kyivISO();
  const todayWd = dow(todayIso);
  const { hour, minute } = kyivParts(Date.now());
  const curMin = hour * 60 + minute;
  const subSet = new Set(subs);

  let title = "📝 <b>Відпрацювання</b>";
  let list = [];
  if (mode === "q" && query) {
    list = searchConsultItems(items, query);
    title = `📝 <b>Пошук відпрацювань:</b> «${esc(query)}»`;
  } else if (mode === "mine") {
    list = myConsultSlots(items, g);
    if (g?.kind === "teacher") title = `📝 <b>Мої консультації</b> · 🎓 ${esc(g.teacher)}`;
    else if (g) title = `📝 <b>Відпрацювання · мої викладачі (${esc(g.group)})</b>`;
  } else if (mode === "subs") {
    list = items.filter((c) => subSet.has(c.id));
    title = "🔔 <b>Мої нагадування про відпрацювання</b>";
  } else if (mode.startsWith("d:")) {
    const dnum = +mode.slice(2) || 1;
    list = items.filter((c) => c.day_num === dnum);
    title = `📝 <b>Відпрацювання · ${DAYS[dnum] || ""}</b>`;
  } else {
    const wd = todayWd >= 1 && todayWd <= 5 ? todayWd : 1;
    list = items.filter((c) => c.day_num === wd);
    title = `📝 <b>Відпрацювання · ${DAYS[wd]}</b>${wd === todayWd ? " (сьогодні)" : ""}`;
  }

  const lines = [title];
  if (!list.length) {
    lines.push(mode === "subs"
      ? "\nПоки немає підписок. Обери викладача нижче, щоб бот нагадав за 30 хв до консультації."
      : "\nКонсультацій за цим фільтром немає.");
  } else {
    lines.push("");
    for (const c of list.slice(0, 18)) {
      const liveNow = c.day_num === todayWd && toMin(c.start) <= curMin && curMin < toMin(c.end);
      const bell = subSet.has(c.id) ? " 🔔" : "";
      lines.push(`${liveNow ? "🟢 " : "• "}<b>${esc(c.teacher)}</b> — ${c.day}, ${c.start}–${c.end}${bell}\n   <i>${esc((c.subjects || []).join("; "))}</i>`);
    }
    if (list.length > 18) lines.push(`\n<i>Показано перші 18 з ${list.length}. Уточни запит або відкрий сайт.</i>`);
    lines.push("\n<i>Аудиторію уточнюйте у викладача. Пошук: напиши назву предмета в чат.</i>");
  }

  const subBtns = list.slice(0, 6).map((c) => ([{
    text: `${subSet.has(c.id) ? "🔕 Скасувати" : "🔔 Нагадати за 30 хв"} · ${c.teacher} (${SHORT[c.day_num]} ${c.start})`,
    callback_data: `co:sub:${c.id}:${mode}`,
  }]));
  const dayRow = [1, 2, 3, 4, 5].map((dn) => ({
    text: SHORT[dn],
    callback_data: `co:d:${dn}`,
    ...(mode === `d:${dn}` || (mode === "today" && dn === todayWd) ? { style: "primary" } : {}),
  }));
  const siteConsultUrl = (env.SITE_URL.endsWith("/") ? env.SITE_URL : env.SITE_URL + "/") + (g ? (g.kind === "teacher" ? `?t=${encodeURIComponent(g.teacher)}#consult` : `?g=${encodeURIComponent(g.group)}#consult`) : "#consult");
  const kb = {
    inline_keyboard: [
      [
        { text: "Сьогодні", callback_data: "co:today", ...(mode === "today" ? { style: "primary" } : {}) },
        { text: "Мої предмети", callback_data: "co:mine", ...(mode === "mine" ? { style: "primary" } : {}) },
        { text: `🔔 (${subs.length})`, callback_data: "co:subs", ...(mode === "subs" ? { style: "primary" } : {}) },
      ],
      dayRow,
      ...subBtns,
      g
        ? [{ text: "📅 Розклад", callback_data: "d:" + todayIso }, { text: "🌐 На сайті", url: siteConsultUrl }]
        : [{ text: "🌐 Усі відпрацювання на сайті", url: siteConsultUrl }],
    ],
  };
  return [lines.join("\n"), kb];
}

// ---------------------------------------------------------------- клавіатури
function coursesKb(index) {
  const cs = Object.keys(index.courses).sort();
  const rows = [cs.map((c) => ({ text: `${c} курс`, callback_data: "c:" + c }))];
  if (allTeachers(index).length) rows.push([{ text: "🎓 Я викладач", callback_data: "teachers:0" }]);
  return { inline_keyboard: rows };
}
function teachersKb(index, page = 0) {
  const list = allTeachers(index);
  const per = 14;
  const pages = Math.max(1, Math.ceil(list.length / per));
  const p = Math.max(0, Math.min(page, pages - 1));
  const slice = list.slice(p * per, (p + 1) * per);
  const rows = [];
  for (let i = 0; i < slice.length; i += 2) {
    rows.push(slice.slice(i, i + 2).map((t) => ({ text: t.name, callback_data: "g:" + t.slug })));
  }
  if (pages > 1) {
    rows.push([
      { text: p > 0 ? "◀️ Назад" : "·", callback_data: `teachers:${Math.max(0, p - 1)}` },
      { text: `${p + 1}/${pages}`, callback_data: `teachers:${p}` },
      { text: p + 1 < pages ? "Далі ▶️" : "·", callback_data: `teachers:${Math.min(pages - 1, p + 1)}` },
    ]);
  }
  rows.push([{ text: "◀️ До вибору курсу", callback_data: "courses" }]);
  return { inline_keyboard: rows };
}
function groupsKb(index, course) {
  const gs = index.courses[course] || [];
  const rows = [];
  for (let i = 0; i < gs.length; i += 3) rows.push(gs.slice(i, i + 3).map((g) => ({ text: g.name, callback_data: "g:" + g.slug })));
  rows.push([{ text: "◀️ Курси", callback_data: "courses" }]);
  return { inline_keyboard: rows };
}
const schoolDay = (iso, step) => { let d = addDays(iso, step); while ([0, 6].includes(dow(d))) d = addDays(d, step); return d; };
// рядок «Пн 02 · Вт 03 …» — швидкий перехід між днями тижня; обраний день підсвічено
function weekChips(monday, selected, today = kyivISO()) {
  return [0, 1, 2, 3, 4].map((i) => {
    const iso = addDays(monday, i);
    const label = `${SHORT[dow(iso)]} ${iso.slice(8, 10)}${iso === today ? " •" : ""}`;
    return { text: label, callback_data: "d:" + iso, ...(iso === selected ? { style: "primary" } : {}) };
  });
}
function dayKb(env, g, iso, today = kyivISO()) {
  return { inline_keyboard: [
    weekChips(mondayOf(iso), iso, today),
    [{ text: "◀️", callback_data: "d:" + schoolDay(iso, -1) }, { text: iso === today ? "📅 Сьогодні" : "↩️ Сьогодні", callback_data: "d:" + today }, { text: "▶️", callback_data: "d:" + schoolDay(iso, 1) }],
    [{ text: "🗓 Тиждень", callback_data: "w:" + mondayOf(iso) }, { text: "📝 Відпрац.", callback_data: "co:today" }],
    [{ text: "🔄 Заміни", callback_data: "changes" }, { text: "🌐 Сайт", url: siteLink(env, g) }],
  ] };
}
function weekKb(env, g, monday, today = kyivISO()) {
  return { inline_keyboard: [
    weekChips(monday, null, today),
    [{ text: "◀️ Попередній", callback_data: "w:" + addDays(monday, -7) }, { text: "Наступний ▶️", callback_data: "w:" + addDays(monday, 7) }],
    [{ text: "📊 Підрахунок пар", callback_data: "cnt:w:" + monday }, { text: "📅 Сьогодні", callback_data: "d:" + today }],
    [{ text: "📝 Відпрац.", callback_data: "co:today" }, { text: "🌐 Сайт", url: siteLink(env, g) }],
  ] };
}
const backKb = (env, g) => ({ inline_keyboard: [
  [{ text: "📅 Сьогодні", callback_data: "d:" + kyivISO() }, { text: "➡️ Завтра", callback_data: "d:" + schoolDay(kyivISO(), 1) }],
  [{ text: "📝 Відпрац.", callback_data: "co:today" }, { text: "🌐 Сайт", url: siteLink(env, g) }],
] });
const siteLink = (env, g) => (env.SITE_URL.endsWith("/") ? env.SITE_URL : env.SITE_URL + "/") + (g?.kind === "teacher" || String(g?.slug || "").startsWith("t-") ? "?t=" + encodeURIComponent(g.teacher || g.group) : "?g=" + encodeURIComponent(g.group));
const toggle = (on, label, data) => ({ text: `${on ? "✅" : "▫️"} ${label}`, callback_data: data, ...(on ? { style: "success" } : {}) });
function settingsText(u, g) {
  const isT = g?.kind === "teacher";
  const sub = !isT && g && hasSubgroups(g) ? ` · ${u.sg ? u.sg + " підгрупа" : "усі підгрупи"}` : "";
  const titleLine = isT ? `🎓 <b>${esc(g.teacher || g.group)}</b>` : `👥 <b>${esc(u.g)}</b>${g ? ` · ${g.course} курс` : ""}${sub}`;
  const line = (on, icon, text) => `${on ? "✅" : "▫️"} ${icon} ${text}`;
  return [
    `⚙️ <b>Налаштування</b>`,
    titleLine,
    [
      `<b>Що й коли надсилати</b>`,
      line(u.m, "🌅", `Зранку о ${hh(u.mh)} — пари на сьогодні`),
      line(u.e, "🌆", `Увечері о ${hh(u.eh)} — пари на завтра`),
      line(u.w, "🗓", `У неділю — огляд тижня`),
      line(u.c, "🔔", `Одразу — нові заміни й розклад`),
      `${u.s ? "🔕 Беззвучно" : "🔔 Зі звуком"}`,
    ].join("\n"),
    `<i>Розсилка приходить точно в обрану годину за київським часом.</i>`,
  ].join("\n\n");
}
function settingsKb(u, g) {
  const rows = [[{ text: g?.kind === "teacher" ? "🎓 Змінити викладача / групу" : "👥 Змінити групу", callback_data: "courses" }]];
  if (g && hasSubgroups(g)) rows[0].push({ text: `👤 ${u.sg ? u.sg + " підгрупа" : "Усі підгрупи"}`, callback_data: "s:sg" });
  rows.push(
    [toggle(u.m, "Ранок", "s:m"), { text: `⏰ ${hh(u.mh)}`, callback_data: "t:mh" }],
    [toggle(u.e, "Вечір", "s:e"), { text: `⏰ ${hh(u.eh)}`, callback_data: "t:eh" }],
    [toggle(u.w, "Тиждень у неділю", "s:w"), toggle(u.c, "Заміни", "s:c")],
    [{ text: u.s ? "🔕 Беззвучно" : "🔔 Зі звуком", callback_data: "s:s" }],
    [{ text: "ℹ️ Допомога", callback_data: "help" }, { text: "🚫 Відписатися", callback_data: "stop?", style: "danger" }],
  );
  return { inline_keyboard: rows };
}
function hoursKb(u, key) {
  const hours = key === "mh" ? MORNING_HOURS : EVENING_HOURS;
  const btn = (h) => ({ text: hh(h), callback_data: `h:${key}:${h}`, ...(+u[key] === h ? { style: "primary" } : {}) });
  return { inline_keyboard: [hours.map(btn), [{ text: "◀️ Назад", callback_data: "settings" }]] };
}
const stopKb = { inline_keyboard: [[{ text: "Так, відписатися", callback_data: "stop", style: "danger" }, { text: "◀️ Ні, назад", callback_data: "settings" }]] };

// ---------------------------------------------------------------- Telegram
async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json().catch(() => ({}));
}
const send = (env, chat_id, text, reply_markup, silent = false) =>
  tg(env, "sendMessage", { chat_id, text, parse_mode: "HTML", reply_markup, ...(silent ? { disable_notification: true } : {}), link_preview_options: { is_disabled: true } });
const edit = (env, msg, text, reply_markup) => tg(env, "editMessageText", { chat_id: msg.chat.id, message_id: msg.message_id, text, parse_mode: "HTML", reply_markup, link_preview_options: { is_disabled: true } });

function keyFromText(t) {
  t = t.toLowerCase().replace(/@\w+/, "").trim();
  if (t.startsWith("/start")) return "start";
  if (t.startsWith("/help") || t.includes("допомог")) return "help";
  if (t.startsWith("/count") || t.startsWith("/calc") || t.startsWith("/pary") || t.startsWith("/pars") || t.includes("підрахунок пар") || t.includes("порахувати пар") || t.includes("скільки пар")) return "count";
  if (t.startsWith("/find") || t.startsWith("/where") || t.includes("де викладач") || t.includes("знайти викладач") || /^(?:де|знайти)\s+(?:зараз\s+)?\S{2,}/i.test(t)) return "find";
  if (t.startsWith("/teacher") || t.startsWith("/vykladach") || t.includes("викладач")) return "teacher";
  if (t.startsWith("/group") || t.startsWith("/grupa") || t === "група" || t.includes("змінити групу")) return "group";
  if (t.startsWith("/settings") || t.includes("налаштув")) return "settings";
  if (t.startsWith("/stop")) return "stop";
  if (t.startsWith("/today") || t.includes("сьогодн")) return "today";
  if (t.startsWith("/tomorrow") || t.includes("завтра")) return "tomorrow";
  if (t.startsWith("/week") || t.includes("тижд")) return "week";
  if (t.startsWith("/consult") || t.includes("відпрац") || t.includes("консультац")) return "consult";
  if (t.startsWith("/changes") || t.includes("замін")) return "changes";
  if (t.startsWith("/stats") || t === "/stat") return "stats";
  return null;
}

function view(env, g, key, sg = 0) {
  const today = kyivISO();
  if (key.startsWith("d:")) { const iso = key.slice(2); return [fmtDay(g, iso, iso === today ? "Сьогодні" : iso === addDays(today, 1) ? "Завтра" : "День", sg), dayKb(env, g, iso)]; }
  if (key === "today") return [fmtDay(g, today, "Сьогодні", sg), dayKb(env, g, today)];
  if (key === "tomorrow") { const iso = schoolDay(today, 1); return [fmtDay(g, iso, iso === addDays(today, 1) ? "Завтра" : "Наступний навчальний день", sg), dayKb(env, g, iso)]; }
  if (key === "week" || key.startsWith("w:")) {
    const mon = key.startsWith("w:") ? key.slice(2) : [0, 6].includes(dow(today)) ? mondayOf(addDays(today, 2)) : mondayOf(today);
    return [fmtWeek(g, mon, sg), weekKb(env, g, mon)];
  }
  if (key === "changes") return [fmtChanges(g), backKb(env, g)];
  return null;
}

async function getAdmins(env, hbCached) {
  const hb = hbCached !== undefined ? hbCached : await env.USERS.get("hb", "json").catch(() => null);
  const admins = new Set([
    ...String(env.TELEGRAM_CHAT_ID || "").split(",").map((s) => s.trim()).filter(Boolean),
    ...((hb?.admins || []).map(String)),
  ]);
  return { admins, hb };
}

async function countConsultSubs(env) {
  let count = 0;
  let cursor;
  do {
    const r = await env.USERS.list({ prefix: "cs:", cursor });
    count += r.keys.length;
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  return count;
}

function statsView(site, users, csCount, hb, tab = "main", nowMs = Date.now()) {
  const idx = site.index || {};
  const today = kyivISO(new Date(nowMs));
  const total = users.length;
  const privateUsers = users.filter((u) => Number(u.id) > 0);
  const groupChats = users.filter((u) => Number(u.id) < 0);
  const todayNew = users.filter((u) => u.at === today).length;
  const newMenuCount = privateUsers.filter((u) => (u.mv || 0) >= MENU_VER).length;

  let studentCount = 0;
  let teacherUsers = 0;
  const courseCounts = new Map();
  const groupCounts = new Map();
  const teacherCounts = new Map();
  const morningHours = new Map();
  const eveningHours = new Map();
  let morningOn = 0, eveningOn = 0, changesOn = 0, weekOn = 0, silentOn = 0;

  for (const u of users) {
    if (u.m) {
      morningOn++;
      const mh = +u.mh || DEFAULTS.mh;
      morningHours.set(mh, (morningHours.get(mh) || 0) + 1);
    }
    if (u.e) {
      eveningOn++;
      const eh = +u.eh || DEFAULTS.eh;
      eveningHours.set(eh, (eveningHours.get(eh) || 0) + 1);
    }
    if (u.c) changesOn++;
    if (u.w) weekOn++;
    if (u.s) silentOn++;

    const tgt = findTarget(idx, u.g);
    const isT = String(u.g || "").startsWith("t-") || tgt?.kind === "teacher";
    if (isT) {
      teacherUsers++;
      const label = tgt?.name || u.g;
      teacherCounts.set(label, (teacherCounts.get(label) || 0) + 1);
    } else {
      studentCount++;
      const gName = tgt?.name || u.g;
      const crs = tgt?.course || 0;
      if (crs) courseCounts.set(crs, (courseCounts.get(crs) || 0) + 1);
      const cur = groupCounts.get(gName) || { name: gName, course: crs, count: 0 };
      cur.count++;
      groupCounts.set(gName, cur);
    }
  }

  const knownGroups = allGroups(idx);
  const coveredGroups = [...groupCounts.values()].filter((g) => knownGroups.some((k) => k.name === g.name)).length;
  const fmtHours = (mp) => [...mp.entries()].sort((a, b) => a[0] - b[0]).map(([h, n]) => `${hh(h)}(${n})`).join(", ");

  const lines = [];
  if (tab === "groups") {
    lines.push(`👥 <b>Підписники по групах</b> · ${studentCount} у ${groupCounts.size} групах`);
    const courses = [...new Set([...Object.keys(idx.courses || {}).map(Number), ...courseCounts.keys()])].filter((c) => c > 0).sort((a, b) => a - b);
    for (const c of courses) {
      const cGroups = [...groupCounts.values()].filter((g) => g.course === c).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "uk"));
      if (!cGroups.length) continue;
      lines.push(`\n<b>${c} курс (${courseCounts.get(c) || 0})</b>`);
      for (const g of cGroups) lines.push(`• ${esc(g.name)} — <b>${g.count}</b>`);
    }
    const zeroGroups = knownGroups.filter((g) => !groupCounts.has(g.name)).map((g) => g.name);
    if (zeroGroups.length) lines.push(`\n▫️ <i>Ще без підписників (${zeroGroups.length}):</i> ${esc(zeroGroups.join(", "))}`);
  } else if (tab === "teachers") {
    lines.push(`🎓 <b>Викладачі та групові чати</b>`);
    const tSorted = [...teacherCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "uk"));
    if (tSorted.length) {
      lines.push(`\n<b>Викладачі (${teacherUsers})</b>`);
      for (const [name, cnt] of tSorted) lines.push(`• ${esc(name)} — <b>${cnt}</b>`);
    } else {
      lines.push("\nПоки немає підписок викладачів.");
    }
    if (groupChats.length) {
      lines.push(`\n<b>Групові чати (${groupChats.length})</b>`);
      for (const gc of groupChats.slice(0, 20)) lines.push(`• <code>${esc(gc.id)}</code> → ${esc(gc.g)}`);
    } else {
      lines.push("\n<b>Групові чати:</b> 0");
    }
  } else {
    lines.push(`📊 <b>Статистика бота ПФК НЮУ</b>`);
    const topLine = [
      `👥 Усього підписників: <b>${total}</b>` + (todayNew ? ` (📈 сьогодні: <b>+${todayNew}</b>)` : ""),
      `👤 Приватних: <b>${privateUsers.length}</b> · 💬 Груп-чатів: <b>${groupChats.length}</b>`,
      `🎓 Студентів: <b>${studentCount}</b> · 👨‍🏫 Викладачів: <b>${teacherUsers}</b>`,
      `🏫 Охоплено груп: <b>${coveredGroups} / ${knownGroups.length}</b>`,
    ];
    lines.push("\n" + topLine.join("\n"));

    const coursesStr = [...courseCounts.entries()].sort((a, b) => a[0] - b[0]).map(([c, n]) => `${c} курс: <b>${n}</b>`).join(" · ");
    if (coursesStr) lines.push(`\n📚 ${coursesStr}`);

    const topGroups = [...groupCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "uk")).slice(0, 10);
    if (topGroups.length) {
      lines.push(`\n<b>Топ груп</b>`);
      for (const g of topGroups) lines.push(`• ${esc(g.name)} — <b>${g.count}</b>`);
    }

    lines.push(`\n<b>Розсилки та функції</b>`);
    lines.push(`🌅 Ранок: <b>${morningOn}</b>` + (morningOn ? ` (${fmtHours(morningHours)})` : ""));
    lines.push(`🌆 Вечір: <b>${eveningOn}</b>` + (eveningOn ? ` (${fmtHours(eveningHours)})` : ""));
    lines.push(`🔄 Заміни: <b>${changesOn}</b> · 🗓 Тиждень: <b>${weekOn}</b> · 🔕 Тихо: <b>${silentOn}</b>`);
    lines.push(`🔔 Відпрацювання (нагадування): <b>${csCount}</b>`);
    lines.push(`🆕 Оновлене меню: <b>${newMenuCount} / ${privateUsers.length}</b>`);

    const hbStr = hb?.ts ? `${kyivTime(hb.ts)}${hb.degraded ? " ⚠️" : ""}` : "немає";
    lines.push(`\n⚙️ Actions: <b>${esc(hbStr)}</b>` + (idx.updated ? ` · Дані: ${esc(idx.updated.slice(8, 10) + "." + idx.updated.slice(5, 7) + " " + idx.updated.slice(11, 16))}` : ""));
  }

  lines.push(`\n<i>Станом на ${kyivHMS(nowMs)} (Київ)</i>`);
  const kb = {
    inline_keyboard: [
      [
        { text: "📊 Огляд", callback_data: "st:main", ...(tab === "main" ? { style: "primary" } : {}) },
        { text: "👥 Групи", callback_data: "st:groups", ...(tab === "groups" ? { style: "primary" } : {}) },
        { text: "🎓 Викладачі", callback_data: "st:teachers", ...(tab === "teachers" ? { style: "primary" } : {}) },
      ],
      [{ text: "🔄 Оновити", callback_data: `st:${tab}` }],
    ],
  };
  return [lines.join("\n"), kb];
}

// кнопка «Меню» біля поля вводу відкриває сайт розкладу своєї групи або викладача прямо в Telegram (Mini App)
const setMenuButton = (env, chatId, g) => tg(env, "setChatMenuButton", { chat_id: chatId, menu_button: { type: "web_app", text: "Розклад", web_app: { url: siteLink(env, g) } } });

async function ensureMenu(env, chatId, user) {
  if (!(chatId > 0) || !user || (user.mv || 0) >= MENU_VER) return;
  user.mv = MENU_VER;
  await saveUser(env, chatId, user);
  await send(env, chatId, "✨ Оновлено меню внизу — додано кнопку <b>«🔎 Де викладач?»</b>.", MENU, true);
}

async function showSettings(env, chatId, site, user, msg) {
  const g = findTarget(site.index, user.g);
  const data = g ? await groupJSON(env, site, g.slug).catch(() => null) : null;
  const text = settingsText(user, data || g), kb = settingsKb(user, data || g);
  return msg ? edit(env, msg, text, kb) : send(env, chatId, text, kb);
}

async function chooseGroup(env, chatId, site, user, slugOrName, msg) {
  const g = findTarget(site.index, slugOrName);
  if (!g) return false;
  const isT = g.kind === "teacher";
  const keyVal = isT ? g.slug : g.name;
  const u = { ...DEFAULTS, ...(user || {}), g: keyVal };
  if (user && user.g !== keyVal) u.sg = 0; // нова група/режим — підгрупа скидається
  if (!u.at) u.at = kyivISO();
  if (chatId > 0) u.mv = MENU_VER;
  await saveUser(env, chatId, u);
  const data = await groupJSON(env, site, g.slug);
  if (chatId > 0) await setMenuButton(env, chatId, data);
  const text = isT
    ? `✅ Обрано розклад викладача: 🎓 <b>${esc(g.name)}</b>\n\nТепер я надсилатиму твій зведений розклад по всіх курсах і заміни. Кнопки внизу — щоб подивитися будь-коли.`
    : `✅ Твоя група: <b>${esc(g.name)}</b> (${g.course} курс)\n\nТепер я надсилатиму її розклад сам. Кнопки внизу — щоб подивитися будь-коли.`;
  if (msg) await edit(env, msg, text); else await send(env, chatId, text, MENU);
  if (msg) await send(env, chatId, "Меню 👇", MENU);
  const [t, kb] = view(env, data, "today", u.sg);
  await send(env, chatId, t, kb);
  return true;
}

async function onUpdate(env, upd) {
  if (upd.my_chat_member) { // бота заблокували/видалили з чату — прибираємо підписку
    const st = upd.my_chat_member.new_chat_member?.status;
    if (st === "kicked" || st === "left") await env.USERS.delete("u:" + upd.my_chat_member.chat.id);
    return;
  }
  const cb = upd.callback_query;
  const msg = upd.message;
  const chatId = cb ? cb.message.chat.id : msg?.chat.id;
  if (!chatId || (!cb && !msg.text)) return;
  const [site, user] = await Promise.all([loadSite(env), getUser(env, chatId)]);
  const index = site.index;
  const groupData = async (u) => { const g = u && findTarget(index, u.g); return g ? groupJSON(env, site, g.slug) : null; };

  if (cb) {
    const d = cb.data || "";
    if (d.startsWith("rs:")) {
      const { admins, hb } = await getAdmins(env);
      const fromId = String(cb.from?.id || "");
      if (admins.size && !admins.has(String(chatId)) && !admins.has(fromId)) {
        return tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Лише адмін може відповісти", show_alert: true });
      }
      const [, did, choice] = d.split(":");
      const doubt = did ? await env.USERS.get("s:doubt:" + did, "json").catch(() => null) : null;
      let entry = null, label = "";
      if (choice === "fix" && doubt?.suggested && doubt?.lesson) {
        entry = { action: "fix", field: doubt.field, suggested: doubt.suggested, lesson: doubt.lesson, by: fromId || String(chatId), at: new Date().toISOString() };
        label = `Виправити дату → ${ddmm(doubt.suggested)}`;
      } else if (choice === "ignore" && doubt) {
        entry = { action: "ignore", by: fromId || String(chatId), at: new Date().toISOString() };
        label = "Залишити без змін";
      } else {
        const opt = doubt?.options?.[+choice];
        const keep = choice === "all" ? "all" : opt?.subject ? [((opt.type || "") + " " + opt.subject).trim()] : null;
        if (keep) {
          entry = { keep, by: fromId || String(chatId), at: new Date().toISOString() };
          label = keep === "all" ? "Обидва (підгрупи)" : keep.join(", ");
        }
      }
      if (!did || !entry) {
        return tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Питання застаріло або варіант не знайдено" });
      }
      const res = (await env.USERS.get("s:resolutions", "json").catch(() => null)) || {};
      res[did] = entry;
      await env.USERS.put("s:resolutions", JSON.stringify(res), { expirationTtl: 180 * 86400 });
      await tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Прийнято" });
      const orig = esc(cb.message?.text || "Питання щодо розкладу");
      await edit(env, cb.message, `${orig}\n\n✅ <b>Прийнято:</b> ${esc(label)}`);
      const repo = hb?.repo || env.GITHUB_REPO || "";
      if (env.GH_DISPATCH_TOKEN && repo) {
        await fetch(`https://api.github.com/repos/${repo}/actions/workflows/rozklad.yml/dispatches`, {
          method: "POST",
          headers: { Authorization: "Bearer " + env.GH_DISPATCH_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "pfk-rozklad-worker", "content-type": "application/json" },
          body: JSON.stringify({ ref: "main", inputs: { mode: "auto" } }),
        }).catch(() => {});
      }
      return;
    }
    if (d.startsWith("st:")) {
      const { admins, hb } = await getAdmins(env);
      const fromId = String(cb.from?.id || "");
      if (!admins.size || (!admins.has(String(chatId)) && !admins.has(fromId))) {
        return tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Лише адмін може переглядати статистику", show_alert: true });
      }
      const tab = d.slice(3) || "main";
      const [users, csCount] = await Promise.all([listUsers(env), countConsultSubs(env)]);
      const [stText, stKb] = statsView(site, users, csCount, hb, tab);
      await tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Оновлено" });
      return edit(env, cb.message, stText, stKb);
    }
    if (d.startsWith("co:")) {
      tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
      const [cons, g, subs0] = await Promise.all([
        loadConsultations(env, site),
        groupData(user).catch(() => null),
        getConsultSubs(env, chatId),
      ]);
      let subs = subs0;
      let mode = d.slice(3);
      if (d.startsWith("co:sub:")) {
        const parts = d.split(":");
        const slotId = parts.slice(2, -1).join(":");
        mode = parts[parts.length - 1] || "today";
        subs = subs.includes(slotId) ? subs.filter((x) => x !== slotId) : [...subs, slotId];
        subs = await saveConsultSubs(env, chatId, subs);
      }
      const [ct, ckb] = consultView(env, g, cons, mode, subs);
      await edit(env, cb.message, ct, ckb);
      await ensureMenu(env, chatId, user);
      return;
    }
    if (d.startsWith("cntt:") || d.startsWith("cnt:")) {
      await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
      const isTgt = d.startsWith("cntt:");
      const parsed = parseCountCb(d, isTgt);
      const targetDoc = isTgt
        ? (findTarget(index, parsed.slug) ? await groupJSON(env, site, parsed.slug).catch(() => null) : null)
        : await groupData(user).catch(() => null);
      if (!targetDoc) return edit(env, cb.message, isTgt ? "⚠️ Не вдалося завантажити розклад." : "Спершу обери групу або викладача 👇", isTgt ? whereTeachersKb(index, 0) : coursesKb(index));
      const spec = resolveCountSpec(targetDoc, parsed.mode, parsed.val, parsed.onlyDone);
      const sg = isTgt ? 0 : (user?.sg || 0);
      const prefix = isTgt ? `cntt:${targetDoc.slug}` : "cnt";
      const [ct, res] = fmtCount(targetDoc, spec, sg);
      await edit(env, cb.message, ct, countKb(env, targetDoc, spec, res, prefix));
      await ensureMenu(env, chatId, user);
      return;
    }
    if (d === "wh:menu") {
      await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
      const g = await groupData(user).catch(() => null);
      const [wt, wkb] = whereMenuView(index, g);
      await edit(env, cb.message, wt, wkb);
      await ensureMenu(env, chatId, user);
      return;
    }
    if (d.startsWith("whp:")) {
      await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
      const page = +d.slice(4) || 0;
      await edit(env, cb.message, "🔎 <b>Усі викладачі</b> — обери або напиши прізвище в чат 👇", whereTeachersKb(index, page));
      await ensureMenu(env, chatId, user);
      return;
    }
    if (d.startsWith("whw:")) {
      await tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
      const [, slug, mon] = d.split(":");
      const tMeta = findTeacher(index, slug);
      const tDoc = tMeta ? await groupJSON(env, site, tMeta.slug).catch(() => null) : null;
      if (!tDoc) return edit(env, cb.message, "⚠️ Не вдалося знайти розклад викладача.", whereTeachersKb(index, 0));
      const [wt, wkb] = whereWeekView(env, tDoc, mon);
      await edit(env, cb.message, wt, wkb);
      await ensureMenu(env, chatId, user);
      return;
    }
    if (d.startsWith("wh:")) {
      const slug = d.slice(3);
      await tg(env, "answerCallbackQuery", { callback_query_id: cb.id, text: "Оновлено" });
      const tMeta = findTeacher(index, slug);
      const [tDoc, cons] = await Promise.all([tMeta ? groupJSON(env, site, tMeta.slug).catch(() => null) : null, loadConsultations(env, site)]);
      if (!tDoc) return edit(env, cb.message, "⚠️ Не вдалося завантажити дані викладача.", whereTeachersKb(index, 0));
      await edit(env, cb.message, fmtWhereTeacher(index, tDoc, cons.items || []), whereTeacherKb(env, tDoc));
      await ensureMenu(env, chatId, user);
      return;
    }
    tg(env, "answerCallbackQuery", { callback_query_id: cb.id });
    if (d === "courses") return edit(env, cb.message, "Обери свій курс або режим викладача 👇", coursesKb(index));
    if (d.startsWith("teachers:")) {
      const page = +d.split(":")[1] || 0;
      return edit(env, cb.message, "🎓 Обери викладача (або напиши прізвище в чат) 👇", teachersKb(index, page));
    }
    if (d.startsWith("c:")) return edit(env, cb.message, `${d.slice(2)} курс — обери групу 👇`, groupsKb(index, d.slice(2)));
    if (d.startsWith("g:")) return chooseGroup(env, chatId, site, user, d.slice(2), cb.message);
    if (d === "help") {
      const g = await groupData(user).catch(() => null);
      return edit(env, cb.message, helpText(user, chatId, g), { inline_keyboard: [[{ text: "⚙️ Налаштування", callback_data: "settings" }]] });
    }
    if (d === "stop?") return edit(env, cb.message, "Точно відписатися? Я перестану надсилати розклад.", stopKb);
    if (d === "stop") { await env.USERS.delete("u:" + chatId); return edit(env, cb.message, "Готово, я більше не писатиму. Повернутися — /start"); }
    if (["settings", "s:", "t:", "h:"].some((p) => d.startsWith(p))) {
      if (!user) return edit(env, cb.message, "Спершу обери групу 👇", coursesKb(index));
      if (d.startsWith("t:")) return edit(env, cb.message, d === "t:mh" ? "🌅 О котрій надсилати пари на сьогодні?" : "🌆 О котрій надсилати пари на завтра?", hoursKb(user, d.slice(2)));
      if (d.startsWith("h:")) { const [, k, h] = d.split(":"); if (["mh", "eh"].includes(k)) { user[k] = +h; user[k === "mh" ? "m" : "e"] = 1; } }
      else if (d === "s:sg") user.sg = (user.sg + 1) % 3;
      else if (d.startsWith("s:")) { const k = d.slice(2); if (["m", "e", "c", "w", "s"].includes(k)) user[k] = user[k] ? 0 : 1; }
      if (d !== "settings") await saveUser(env, chatId, user);
      await showSettings(env, chatId, site, user, cb.message);
      await ensureMenu(env, chatId, user);
      return;
    }
    const g = await groupData(user);
    if (!g) return edit(env, cb.message, "Спершу обери групу 👇", coursesKb(index));
    const r = view(env, g, d, user.sg);
    if (r) {
      await edit(env, cb.message, r[0], r[1]);
      await ensureMenu(env, chatId, user);
    }
    return;
  }

  const text = msg.text.trim();
  const key = keyFromText(text);
  if (key === "start") {
    const payload = text.split(/\s+/)[1]; // t.me/<бот>?start=sob-11 або t-... — одразу обрати групу/викладача
    if (payload && (await chooseGroup(env, chatId, site, user, payload))) return;
    if (!user) return send(env, chatId, "Привіт! Я бот розкладу ПФК НЮУ 👋\nОбери курс або режим викладача 👇", coursesKb(index));
    if (chatId > 0 && (user.mv || 0) < MENU_VER) { user.mv = MENU_VER; await saveUser(env, chatId, user); }
    await send(env, chatId, helpText(user, chatId, await groupData(user).catch(() => null)), MENU);
    return;
  }
  if (key === "help") {
    if (user && chatId > 0 && (user.mv || 0) < MENU_VER) { user.mv = MENU_VER; await saveUser(env, chatId, user); }
    return send(env, chatId, helpText(user, chatId, await groupData(user).catch(() => null)), MENU);
  }
  if (key === "group") return send(env, chatId, "Обери свій курс або режим викладача 👇", coursesKb(index));
  if (key === "teacher") return send(env, chatId, "🎓 Обери викладача (або просто напиши прізвище в чат) 👇", teachersKb(index, 0));
  if (key === "stop") { await env.USERS.delete("u:" + chatId); return send(env, chatId, "Готово, я більше не писатиму. Повернутися — /start", { remove_keyboard: true }); }
  if (key === "settings") {
    if (!user) return send(env, chatId, "Спершу обери групу або викладача 👇", coursesKb(index));
    await showSettings(env, chatId, site, user);
    return ensureMenu(env, chatId, user);
  }
  if (key === "stats") {
    const { admins, hb } = await getAdmins(env);
    const fromId = String(msg.from?.id || "");
    if (!admins.size || (!admins.has(String(chatId)) && !admins.has(fromId))) {
      return send(env, chatId, "⛔ Команда доступна лише адміністратору.");
    }
    const [users, csCount] = await Promise.all([listUsers(env), countConsultSubs(env)]);
    const [stText, stKb] = statsView(site, users, csCount, hb, "main");
    return send(env, chatId, stText, stKb);
  }
  if (key === "count") {
    let rawArg = /^\/\S+/.test(text)
      ? text.replace(/^\/\S+\s*/, "").trim()
      : text.replace(/^.*?(?:підрахунок\s+пар|порахувати\s+пар[иі]?|скільки\s+пар)\s*(?:у|для|за)?\s*/i, "").trim();
    const parsedRange = parseDateRange(rawArg);
    const targetQ = (parsedRange ? rawArg.replace(parsedRange.matchedText, " ") : rawArg).replace(/[?!.,]+$/g, "").replace(/\s+/g, " ").trim();

    let targetDoc = null;
    let isExternal = false;
    if (targetQ) {
      const cons = await loadConsultations(env, site);
      const direct = findTarget(index, targetQ);
      if (direct) {
        targetDoc = await groupJSON(env, site, direct.slug).catch(() => null);
        isExternal = true;
      } else {
        const tMatches = searchTeachers(index, targetQ, cons.items || []);
        if (tMatches.length === 1) {
          targetDoc = await groupJSON(env, site, tMatches[0].slug).catch(() => null);
          isExternal = true;
        } else if (tMatches.length > 1) {
          const shown = tMatches.slice(0, 8);
          const defVal = parsedRange ? parsedRange.val : kyivISO().slice(0, 7);
          const defMode = parsedRange ? parsedRange.mode : "m";
          await send(env, chatId, `📊 Для кого порахувати пари («${esc(targetQ)}»)?`, {
            inline_keyboard: shown.map((m) => [{ text: m.name, callback_data: `cntt:${m.slug}:${defMode}:${defVal}` }]),
          });
          return ensureMenu(env, chatId, user);
        } else {
          await send(env, chatId, `🤔 Не знайшов викладача чи групу «${esc(targetQ)}».\nСпробуй, наприклад: <code>/count Гнідаш</code> або <code>/count 01.11-30.11</code>`);
          return ensureMenu(env, chatId, user);
        }
      }
    } else {
      targetDoc = await groupData(user).catch(() => null);
    }

    if (!targetDoc) return send(env, chatId, "Спершу обери групу або викладача 👇 (або напиши <code>/count Гнідаш</code>)", coursesKb(index));
    const def = defaultCountMode(targetDoc);
    const spec = parsedRange
      ? { mode: parsedRange.mode, val: parsedRange.val, fromIso: parsedRange.fromIso, toIso: parsedRange.toIso, label: parsedRange.label, onlyDone: false }
      : resolveCountSpec(targetDoc, def.mode, def.val, false);
    const sg = isExternal ? 0 : (user?.sg || 0);
    const prefix = isExternal ? `cntt:${targetDoc.slug}` : "cnt";
    const [ct, res] = fmtCount(targetDoc, spec, sg);
    await send(env, chatId, ct, countKb(env, targetDoc, spec, res, prefix));
    return ensureMenu(env, chatId, user);
  }
  if (key === "find") {
    const q = extractFindQuery(text).replace(/[?!]+$/g, "").trim();
    if (!q) {
      const g = await groupData(user).catch(() => null);
      const [wt, wkb] = whereMenuView(index, g);
      await send(env, chatId, wt, wkb);
      return ensureMenu(env, chatId, user);
    }
    const cons = await loadConsultations(env, site);
    const exact = findTeacher(index, q);
    const matches = exact ? [exact] : searchTeachers(index, q, cons.items || []);
    if (matches.length === 1) {
      const tDoc = await groupJSON(env, site, matches[0].slug);
      await send(env, chatId, fmtWhereTeacher(index, tDoc, cons.items || []), whereTeacherKb(env, tDoc));
      return ensureMenu(env, chatId, user);
    }
    if (matches.length > 1) {
      const shown = matches.slice(0, 8);
      const extraNote = matches.length > 8 ? `\n<i>Показано перші 8 з ${matches.length} — уточни прізвище або ініціали.</i>` : "";
      await send(env, chatId, `🔎 Знайшов кількох викладачів за запитом «${esc(q)}» — обери потрібного 👇${extraNote}`, {
        inline_keyboard: [...shown.map((m) => [{ text: m.name, callback_data: "wh:" + m.slug }]), [{ text: "📋 Усі викладачі", callback_data: "whp:0" }]],
      });
      return ensureMenu(env, chatId, user);
    }
    const g = await groupData(user).catch(() => null);
    const [, wkb] = whereMenuView(index, g);
    await send(env, chatId, `🤔 Викладача за запитом «${esc(q)}» не знайдено.\nПеревір прізвище або обери зі списку 👇`, wkb);
    return ensureMenu(env, chatId, user);
  }
  if (key === "consult") {
    const cq = text.replace(/^\/\S+\s*/, "").trim();
    const isCmdQuery = text.startsWith("/consult") && cq.length >= 2;
    const [cons, g, subs] = await Promise.all([loadConsultations(env, site), groupData(user).catch(() => null), getConsultSubs(env, chatId)]);
    const [ct, ckb] = consultView(env, g, cons, isCmdQuery ? "q" : "today", subs, isCmdQuery ? cq : "");
    await send(env, chatId, ct, ckb);
    return ensureMenu(env, chatId, user);
  }
  if (key) {
    const g = await groupData(user);
    if (!g) return send(env, chatId, "Спершу обери групу або викладача 👇", coursesKb(index));
    const [t, kb] = view(env, g, key, user.sg);
    await send(env, chatId, t, kb);
    return ensureMenu(env, chatId, user);
  }
  // просто написали назву групи («соб-11») або прізвище викладача («Губанов»)
  if (findGroup(index, text)) return chooseGroup(env, chatId, site, user, text);
  const isStudentUser = !!(user && !String(user.g || "").startsWith("t-"));
  const exactT = findTeacher(index, text);
  if (exactT) {
    if (isStudentUser) {
      const [tDoc, cons] = await Promise.all([groupJSON(env, site, exactT.slug), loadConsultations(env, site)]);
      await send(env, chatId, fmtWhereTeacher(index, tDoc, cons.items || []), whereTeacherKb(env, tDoc));
      return ensureMenu(env, chatId, user);
    }
    return chooseGroup(env, chatId, site, user, exactT.slug);
  }
  const consForSearch = norm(text).length >= 2 ? await loadConsultations(env, site) : { items: [] };
  const tMatches = searchTeachers(index, text, consForSearch.items || []);
  if (tMatches.length === 1) {
    if (isStudentUser) {
      const tDoc = await groupJSON(env, site, tMatches[0].slug);
      await send(env, chatId, fmtWhereTeacher(index, tDoc, consForSearch.items || []), whereTeacherKb(env, tDoc));
      return ensureMenu(env, chatId, user);
    }
    return chooseGroup(env, chatId, site, user, tMatches[0].slug);
  }
  if (tMatches.length > 1 && tMatches.length <= 8) {
    const prefix = isStudentUser ? "wh:" : "g:";
    return send(env, chatId, isStudentUser ? "🔎 Знайшов кількох викладачів — обери, кого шукаємо 👇" : "🎓 Знайшов кількох викладачів — обери потрібного 👇", {
      inline_keyboard: tMatches.map((m) => [{ text: m.name, callback_data: prefix + m.slug }]),
    });
  }
  if (norm(text).length >= 3) {
    if (searchConsultItems(consForSearch.items || [], text).length) {
      await ensureMenu(env, chatId, user);
      const [g, subs] = await Promise.all([groupData(user).catch(() => null), getConsultSubs(env, chatId)]);
      const [ct, ckb] = consultView(env, g, consForSearch, "q", subs, text);
      return send(env, chatId, ct, ckb);
    }
  }
  if (msg.chat.type === "private") {
    if (user && (user.mv || 0) < MENU_VER) { user.mv = MENU_VER; await saveUser(env, chatId, user); }
    return send(env, chatId, "Не зрозумів 🤔 Натисни кнопку внизу або напиши назву групи (напр. СОБ-11), прізвище чи предмет.", MENU);
  }
}

// ---------------------------------------------------------------- API для GitHub Actions
async function api(env, path, request) {
  if (path === "/api/users") return { users: await listUsers(env) };
  const body = request.method === "POST" ? await request.json() : {};
  if (path === "/api/once") {
    const k = "o:" + body.key;
    if (await env.USERS.get(k)) return { first: false };
    await env.USERS.put(k, "1", { expirationTtl: 3 * 86400 });
    return { first: true };
  }
  if (path === "/api/add") {
    if (!(await getUser(env, body.id))) await saveUser(env, body.id, { ...DEFAULTS, g: body.g });
    return { ok: true };
  }
  if (path === "/api/drop") {
    await Promise.all((body.ids || []).map((id) => env.USERS.delete("u:" + id)));
    return { ok: true };
  }
  // стан розсилок: bot.py читає ДО відправки і записує ПІСЛЯ (хто отримав / кому повторити)
  if (path === "/api/state/get") {
    const keys = (body.keys || []).slice(0, 50);
    const vals = await Promise.all(keys.map((k) => env.USERS.get("s:" + k, "json")));
    return { values: Object.fromEntries(keys.map((k, i) => [k, vals[i]])) };
  }
  if (path === "/api/state/set") {
    const ttl = Math.max(60, Math.min(+body.ttl || 3 * 86400, 30 * 86400));
    await env.USERS.put("s:" + body.key, JSON.stringify(body.value ?? {}), { expirationTtl: ttl });
    return { ok: true };
  }
  // група стала супергрупою (новий chat id) — переносимо підписку з усіма налаштуваннями
  if (path === "/api/move") {
    const u = await getUser(env, body.from);
    if (u && !(await getUser(env, body.to))) await saveUser(env, body.to, u);
    if (u) await env.USERS.delete("u:" + body.from);
    return { ok: true, moved: !!u };
  }
  // «запуск GitHub Actions відбувся» — для зовнішнього контролю в scheduled()
  if (path === "/api/heartbeat") {
    await env.USERS.put("hb", JSON.stringify({ ts: Date.now(), admins: body.admins || [], degraded: !!body.degraded, run: body.run || "", repo: body.repo || "" }));
    return { ok: true };
  }
  return null;
}

// ---------------------------------------------------------------- планові розсилки й зовнішній контроль (Cron Trigger воркера)
// Воркер запускається щохвилини з :00 до :15 щогодини (cron "0-15 * * * *"):
// - рівно о :00 розсилає ранок (06–09) та вечір / недільний тиждень (17–21) за київським часом;
// - не більше MAX_SENDS_PER_TICK (35) Telegram-запитів за один запуск, щоб не впиратися в ліміт 50 subrequests безкоштовного тарифу;
// - якщо підписників більше — решта досилається частинами на :01..:15 через один ключ стану `s:<name>:<date>:<slot>`;
// - GitHub Actions (bot.py) використовує той самий ключ стану, тож дублів немає, а заміни й оголошення приходять з Actions.
const kyivParts = (ms = Date.now()) => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Kyiv",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(ms)).map((p) => [p.type, p.value])
  );
  const hour = +parts.hour === 24 ? 0 : +parts.hour;
  return { iso: `${parts.year}-${parts.month}-${parts.day}`, hour, minute: +parts.minute };
};
const kyivTime = (ms) => new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(ms));
const kyivHMS = (ms = Date.now()) => new Intl.DateTimeFormat("uk-UA", { timeZone: "Europe/Kyiv", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(ms));

async function loadSiteForCron(env) {
  const bundle = await env.USERS.get("s:site:bundle", "json").catch(() => null);
  if (bundle?.index) {
    const groups = bundle.groups || {};
    return { index: bundle.index, getGroup: async (slug) => groups[slug] || null };
  }
  const site = await loadSite(env);
  const cache = new Map();
  return {
    index: site.index,
    getGroup: (slug) => {
      if (!cache.has(slug)) cache.set(slug, groupJSON(env, site, slug).catch(() => null));
      return cache.get(slug);
    },
  };
}

function buildDigestMessage(env, g, u, kind, today, tomorrow, nextMon, staleNote) {
  if (!g) return null;
  const isT = g.kind === "teacher";
  const sg = +u.sg || 0;
  if (kind === "morning") {
    const day = g.days?.[today];
    if (!u.m || !day) return null;
    if (isT && !day.items?.some((x) => !x.cancelled || x.changed)) return null;
    return [fmtDay(g, today, "Сьогодні", sg) + staleNote, dayKb(env, g, today, today)];
  }
  const d = dow(today);
  if (d === 0) {
    const hasNextWeek = [0, 1, 2, 3, 4, 5].some((i) => {
      const dd = g.days?.[addDays(nextMon, i)];
      return isT ? !!dd?.items?.length : !!dd;
    });
    if (u.w && hasNextWeek) return [fmtWeek(g, nextMon, sg) + staleNote, weekKb(env, g, nextMon, today)];
    if (u.w) return null;
  }
  const tm = g.days?.[tomorrow];
  if (d !== 6 && u.e && tm) {
    if (isT && !tm.items?.some((x) => !x.cancelled || x.changed)) return null;
    return [fmtDay(g, tomorrow, "Завтра", sg) + staleNote, dayKb(env, g, tomorrow, today)];
  }
  return null;
}

async function deliverChunk(env, batch, budget) {
  const failed = [], rateLimited = [];
  let hit429 = false;
  for (let i = 0; i < batch.length; i += MICRO_BATCH) {
    if (hit429) {
      rateLimited.push(...batch.slice(i));
      break;
    }
    if (i > 0 && !env.NO_DELAY) await sleep(100);
    const chunk = batch.slice(i, i + MICRO_BATCH);
    await Promise.all(chunk.map(async (item) => {
      const { u, text, kb } = item;
      const silent = !!u.s;
      let r = null;
      try {
        budget.left--;
        r = await send(env, u.id, text, kb, silent);
      } catch {
        failed.push(String(u.id));
        return;
      }
      const newId = r?.parameters?.migrate_to_chat_id;
      if (!r?.ok && newId) {
        const meta = { g: u.g, m: bit(u.m), e: bit(u.e), c: bit(u.c), w: bit(u.w), s: bit(u.s), sg: +u.sg || 0, mh: +u.mh || DEFAULTS.mh, eh: +u.eh || DEFAULTS.eh, ...(u.mv ? { mv: +u.mv } : {}), ...(u.at ? { at: String(u.at) } : {}) };
        if (!(await getUser(env, newId))) await saveUser(env, newId, meta);
        await env.USERS.delete("u:" + u.id);
        if (budget.left > 0) {
          try {
            budget.left--;
            const r2 = await send(env, newId, text, kb, silent);
            if (r2?.ok) return;
            if (r2?.error_code === 429) { hit429 = true; rateLimited.push({ ...item, u: { ...u, id: String(newId) } }); return; }
          } catch { /* fall through to failed */ }
        }
        failed.push(String(newId));
        return;
      }
      if (r?.ok) return;
      const code = r?.error_code, desc = String(r?.description || "");
      if ((code === 400 || code === 403) && PERM_DROP_RE.test(desc)) {
        await env.USERS.delete("u:" + u.id);
      } else if (code === 429) {
        hit429 = true;
        rateLimited.push(item);
      } else if (code !== 400) {
        failed.push(String(u.id));
      }
    }));
  }
  return { failed, rateLimited, hit429 };
}

async function runScheduledDigests(env, nowMs = Date.now()) {
  const { iso: today, hour: h } = kyivParts(nowMs);
  const kind = h >= 6 && h < MORNING_UNTIL ? "morning" : h >= 17 && h < EVENING_UNTIL ? "evening" : null;
  if (!kind) return { skipped: "off-hours" };
  const wd = dow(today);
  if (kind === "evening" && wd === 6) return { skipped: "saturday-evening" };
  if (kind === "morning" && wd === 0) return { skipped: "sunday-morning" };

  const hourKey = kind === "morning" ? "mh" : "eh";
  const candidateSlots = (kind === "morning" ? MORNING_HOURS : EVENING_HOURS).filter((s) => s <= h);
  if (!candidateSlots.length) return { skipped: "no-due-slots" };

  const states = await Promise.all(
    candidateSlots.map((slot) => env.USERS.get("s:" + `${kind}:${today}:${slot}`, "json").catch(() => null))
  );
  const activeSlots = [];
  for (let i = 0; i < candidateSlots.length; i++) {
    const slot = candidateSlots[i];
    const key = `${kind}:${today}:${slot}`;
    const st = states[i];
    const pendingIds = Array.isArray(st?.pending) ? st.pending.map(String) : [];
    const retryIds = Array.isArray(st?.failed) ? st.failed.map(String) : [];
    const tries = st ? (+st.tries || (pendingIds.length ? 0 : 1)) : 0;
    if (st && !pendingIds.length && (!retryIds.length || tries >= SEND_TRIES)) continue;
    activeSlots.push({ slot, key, st, pendingIds, retryIds, tries });
  }
  if (!activeSlots.length) return { skipped: "all-done" };

  const users = await listUsers(env);
  if (!users.length) return { users: 0 };

  const tomorrow = addDays(today, 1);
  const nextMon = addDays(today, wd === 0 ? 1 : 8 - wd);
  const budget = { left: MAX_SENDS_PER_TICK };
  let site = null;
  const out = {};

  for (const { slot, key, st, pendingIds, retryIds, tries } of activeSlots) {
    if (budget.left <= 0) break;

    let slotUsers = users.filter((u) => (+u[hourKey] || DEFAULTS[hourKey]) === slot);
    let prevFailed = [];
    if (pendingIds.length) {
      const want = new Set(pendingIds);
      slotUsers = slotUsers.filter((u) => want.has(String(u.id)));
      prevFailed = retryIds;
    } else if (st) {
      const want = new Set(retryIds);
      slotUsers = slotUsers.filter((u) => want.has(String(u.id)));
    }

    const queue = [];
    if (slotUsers.length) {
      if (!site) site = await loadSiteForCron(env);
      const downTs = site.index?.source_down_since ? Date.parse(site.index.source_down_since) : NaN;
      const staleNote = Number.isFinite(downTs)
        ? `\n\n<i>⚠️ Сайт коледжу зараз недоступний (з ${kyivTime(downTs)}), це останній отриманий розклад.</i>`
        : "";
      for (const u of slotUsers) {
        const metaG = findTarget(site.index, u.g);
        const g = metaG ? await site.getGroup(metaG.slug) : null;
        const msg = buildDigestMessage(env, g, u, kind, today, tomorrow, nextMon, staleNote);
        if (msg) queue.push({ u, text: msg[0], kb: msg[1] });
      }
    }
    if (!queue.length && !st) {
      await env.USERS.put("s:" + key, JSON.stringify({
        failed: [],
        tries: SEND_TRIES,
        empty: true,
        at: new Date(nowMs).toISOString(),
        by: "worker",
      }), { expirationTtl: 3 * 86400 });
      continue;
    }

    const batch = queue.slice(0, budget.left);
    const unstarted = queue.slice(budget.left);
    const res = batch.length ? await deliverChunk(env, batch, budget) : { failed: [], rateLimited: [], hit429: false };
    const nextPending = [...res.rateLimited, ...unstarted].map((x) => String(x.u.id));
    const nextFailed = [...new Set([...prevFailed, ...res.failed])];
    const nextTries = nextPending.length ? tries : tries + 1;

    await env.USERS.put("s:" + key, JSON.stringify({
      failed: nextFailed,
      ...(nextPending.length ? { pending: nextPending } : {}),
      tries: nextTries,
      at: new Date(nowMs).toISOString(),
      by: "worker",
    }), { expirationTtl: 3 * 86400 });

    out[key] = { sent: batch.length - res.failed.length - res.rateLimited.length, pending: nextPending.length, failed: nextFailed.length };
    if (res.hit429) break;
  }
  return out;
}

async function runConsultReminders(env, nowMs = Date.now()) {
  const { iso: today, hour, minute } = kyivParts(nowMs);
  const wd = dow(today);
  if (wd < 1 || wd > 5) return { skipped: "weekend" };
  if (hour < 6 || hour > 20) return { skipped: "off-hours" };

  const bundle = await env.USERS.get("s:site:bundle", "json").catch(() => null);
  const cons = bundle ? (bundle.consultations || null) : await getJSON(env, "data/consultations.json").catch(() => null);
  const items = cons?.items || [];
  if (!items.length) return { skipped: "no-consult-data" };

  const curMin = hour * 60 + minute;
  const dueById = new Map();
  for (const c of items) {
    if (c.day_num !== wd) continue;
    const diff = toMin(c.start) - curMin;
    if (diff >= 25 && diff <= 35) dueById.set(c.id, { c, diff });
  }
  if (!dueById.size) return { skipped: "no-due-slots" };

  const subKeys = [];
  let cursor;
  do {
    const r = await env.USERS.list({ prefix: "cs:", cursor });
    subKeys.push(...r.keys.map((k) => k.name));
    cursor = r.list_complete ? null : r.cursor;
  } while (cursor);
  if (!subKeys.length) return { subs: 0 };

  let sent = 0;
  for (const k of subKeys) {
    if (sent >= MAX_SENDS_PER_TICK) break;
    const chatId = k.slice(3);
    const ids = await env.USERS.get(k, "json").catch(() => null);
    if (!Array.isArray(ids)) continue;
    for (const id of ids) {
      const hit = dueById.get(id);
      if (!hit) continue;
      const dedupKey = `s:crem:${today}:${id}:${chatId}`;
      if (await env.USERS.get(dedupKey)) continue;
      const { c, diff } = hit;
      const text = `🔔 <b>Нагадування про відпрацювання</b>\nЧерез ${diff} хв (о ${c.start}–${c.end}) консультує <b>${esc(c.teacher)}</b>\n📚 ${esc((c.subjects || []).join("; "))}\n\n<i>Аудиторію уточнюйте у викладача.</i>`;
      const r = await send(env, chatId, text, { inline_keyboard: [[{ text: "🔕 Вимкнути нагадування", callback_data: `co:sub:${c.id}:today` }]] }).catch(() => null);
      if (r?.ok) {
        await env.USERS.put(dedupKey, "1", { expirationTtl: 2 * 86400 });
        sent++;
      } else if ((r?.error_code === 400 || r?.error_code === 403) && PERM_DROP_RE.test(String(r?.description || ""))) {
        await env.USERS.delete(k);
      }
    }
  }
  return { sent };
}

async function scheduled(env, nowMs = Date.now()) {
  const { hour: h, minute } = kyivParts(nowMs);
  const consultRem = await runConsultReminders(env, nowMs).catch((e) => ({ error: String(e?.message || e) }));
  const digest = minute <= 15
    ? await runScheduledDigests(env, nowMs).catch((e) => ({ error: String(e?.message || e) }))
    : { skipped: "off-window" };
  if (minute > 0 && minute < 15) return { digest, consultRem };
  const hb = await env.USERS.get("hb", "json");
  if (!hb) return { digest, consultRem, skipped: "no heartbeat yet" };
  const ageH = (nowMs - hb.ts) / 3600e3;
  const res = { digest, consultRem, ageH: Math.round(ageH * 10) / 10 };
  const repo = hb.repo || env.GITHUB_REPO || "";
  if (minute >= 15 && env.GH_DISPATCH_TOKEN && repo && h >= 6 && h <= 22 && ageH >= 0.75) {
    const dispLock = await env.USERS.get("s:disp");
    if (!dispLock) {
      const r = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/rozklad.yml/dispatches`, {
        method: "POST",
        headers: { Authorization: "Bearer " + env.GH_DISPATCH_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "pfk-rozklad-worker", "content-type": "application/json" },
        body: JSON.stringify({ ref: "main", inputs: { mode: "auto" } }),
      });
      await env.USERS.put("s:disp", "1", { expirationTtl: 20 * 60 }).catch(() => {});
      res.dispatched = r.status;
    }
  }
  const limit = +env.WATCHDOG_HOURS || 4;
  const wd = await env.USERS.get("wd", "json");
  const tell = (text) => Promise.all((hb.admins || []).map((c) => send(env, c, text)));
  const actions = repo ? `https://github.com/${repo}/actions` : "";
  if (ageH > limit && h >= 9 && h <= 22) {
    if (!wd || nowMs - wd.alerted > 12 * 3600e3) {
      await tell(`⏰ <b>Розклад ПФК: GitHub Actions не запускався вже ~${Math.round(ageH)} год</b>\nОстанній запуск: ${kyivTime(hb.ts)}.\nРозклад не оновлюється, ранкові/вечірні розсилки можуть не прийти.${actions ? "\n" + actions : ""}`);
      await env.USERS.put("wd", JSON.stringify({ alerted: nowMs, since: wd?.since || hb.ts }));
      res.alerted = true;
    }
  } else if (wd && ageH <= limit) {
    await tell(`✅ <b>Розклад ПФК: запуски GitHub Actions відновилися</b> (перерва з ${kyivTime(wd.since)}).`);
    await env.USERS.delete("wd");
    res.recovered = true;
  }
  return res;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scheduled(env, event.scheduledTime).then((r) => console.log("watchdog", JSON.stringify(r))));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const secret = await secretOf(env.BOT_TOKEN);
    if (url.pathname.startsWith("/api/")) {
      if (request.headers.get("Authorization") !== "Bearer " + secret) return new Response("forbidden", { status: 403 });
      const r = await api(env, url.pathname, request);
      return r ? Response.json(r) : new Response("not found", { status: 404 });
    }
    if (request.method === "GET" && url.pathname.startsWith("/data/")) {
      const cors = { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=120" };
      try {
        const site = await loadSite(env);
        if (url.pathname === "/data/index.json") return Response.json(site.index, { headers: cors });
        if (url.pathname === "/data/consultations.json") return Response.json(await loadConsultations(env, site), { headers: cors });
        const m = url.pathname.match(/^\/data\/([gt])\/([a-z0-9-]+)\.json$/);
        if (m) {
          const g = await groupJSON(env, site, m[2]).catch(() => null);
          return g ? Response.json(g, { headers: cors }) : new Response("not found", { status: 404, headers: cors });
        }
      } catch {
        return new Response("unavailable", { status: 503, headers: cors });
      }
    }
    if (request.method !== "POST") return new Response("pfk-rozklad bot OK");
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) return new Response("forbidden", { status: 403 });
    const upd = await request.json();
    ctx.waitUntil(onUpdate(env, upd).catch(async (e) => {
      console.error(e);
      const chatId = upd.callback_query?.message.chat.id || upd.message?.chat.id;
      if (chatId) await send(env, chatId, "⚠️ Не вдалося отримати розклад. Спробуй за хвилину.");
    }));
    return new Response("ok");
  },
};
