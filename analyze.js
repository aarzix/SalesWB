// analyze_humanized.js
// ESM модуль. Человечный вывод + ссылка на товар в конце строки + пустая строка-разделитель.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile as _execFile } from "node:child_process";
import { promisify } from "node:util";
import { loadDB, getUserRec } from "./db.js";
import { todayKey, ydayKey, cut } from "./util.js";

const execFile = promisify(_execFile);

// ---------- Настройки ----------
const DEFAULT_OPTS = {
  style: "friendly",      // "friendly" | "neutral"
  useEmoji: false,        // эмодзи тренда
  maxLines: 7,            // 3..10
  useLLM: true,           // можно отключить
  llmTimeoutMs: 25000,
  linkAtEnd: true,        // добавлять ссылку в конце строки
  separator: "\n\n",      // пустая строка между пунктами
  productUrl: (sku) => `https://www.wildberries.ru/catalog/${encodeURIComponent(String(sku))}/detail.aspx`,
};

// ---------- Форматирование ----------
const fmtMoney = n => Number.isFinite(n) ? `${Math.round(n)} ₽` : "-";
const pct = x => Number.isFinite(x) ? Math.round(x * 100) : null;

// ---------- Базовый расчёт по товару ----------
function sortByDateAsc(history = []) {
  return [...history].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

function statsForItem(item) {
  const h = sortByDateAsc(item.history || []);
  const prices = h.map(r => Number(r.price)).filter(Number.isFinite);
  const days = h.map(r => r.date);
  const uniqPrices = Array.from(new Set(prices));
  const n = prices.length;
  const lastIdx = n - 1;
  const current = n ? prices[lastIdx] : null;
  const yesterdayIdx = days.lastIndexOf(ydayKey());
  const yday = yesterdayIdx >= 0 ? prices[yesterdayIdx] : null;
  const min = n ? Math.min(...prices) : null;
  const max = n ? Math.max(...prices) : null;
  const changeDayPct = (Number.isFinite(current) && Number.isFinite(yday) && yday !== 0)
    ? (current - yday) / yday
    : null;
  const dropFromMaxPct = (Number.isFinite(current) && Number.isFinite(max) && max > 0)
    ? (max - current) / max
    : null;
  const sinceStartPct = (Number.isFinite(current) && n > 0 && prices[0] > 0)
    ? (current - prices[0]) / prices[0]
    : null;

  let tailNoChange = 0;
  for (let i = n - 1; i > 0; i--) {
    if (prices[i] === prices[i - 1]) tailNoChange++; else break;
  }

  const thr = Number(item.threshold);
  let aboveThrLast7 = false;
  if (Number.isFinite(thr) && n > 0) {
    const start = Math.max(0, n - 7);
    aboveThrLast7 = prices.slice(start).every(p => p > thr);
  }

  return {
    sku: String(item.sku),
    title: String(item.title || "-"),
    threshold: Number.isFinite(thr) ? thr : null,
    current, yday, min, max,
    changeDayPct, dropFromMaxPct, sinceStartPct,
    daysTracked: n,
    uniqPricesCount: uniqPrices.length,
    tailNoChange,
    aboveThrLast7,
    alert60: !!item.alert60,
    startedAt: item.startedAt || null,
  };
}

// ---------- Категоризация ----------
function pickCategories(itemsStats) {
  const buy = [], watch = [], raise = [], prune = [];
  for (const s of itemsStats) {
    if (!Number.isFinite(s.current)) continue;
    const t = s.threshold;
    const belowThr = Number.isFinite(t) && s.current <= t;
    const bigDrop = Number.isFinite(s.dropFromMaxPct) && s.dropFromMaxPct >= 0.15;
    const dayDrop = Number.isFinite(s.changeDayPct) && s.changeDayPct <= -0.07;
    const rising = Number.isFinite(s.sinceStartPct) && s.sinceStartPct >= 0.10;
    const longNoChange = s.tailNoChange >= 10 || (s.daysTracked >= 10 && s.uniqPricesCount === 1);
    const farAboveThr = Number.isFinite(t) && s.current > t * 1.3;

    if (belowThr || bigDrop || dayDrop) {
      if (belowThr || (Number.isFinite(t) && s.current <= t * 1.05)) buy.push(s);
      else watch.push(s);
      continue;
    }
    if (s.aboveThrLast7 && farAboveThr && rising && s.daysTracked >= 7) raise.push(s);
    if (longNoChange || (Number.isFinite(t) && s.daysTracked >= 14 && s.min > t * 2)) prune.push(s);
  }

  const scoreBuy = x => (Number.isFinite(x.threshold) && x.threshold > 0)
    ? (x.threshold - x.current) / x.threshold
    : (x.dropFromMaxPct ?? 0);
  const scoreWatch = x => (x.dropFromMaxPct ?? 0);
  const scoreRaise = x => (x.current / Math.max(1, x.threshold ?? 1)) + (x.sinceStartPct ?? 0);
  const scorePrune = x => x.daysTracked - (x.uniqPricesCount * 2) + (Number.isFinite(x.threshold) ? Math.max(0, (x.min ?? x.current) / x.threshold) : 0);

  buy.sort((a, b) => scoreBuy(b) - scoreBuy(a));
  watch.sort((a, b) => scoreWatch(b) - scoreWatch(a));
  raise.sort((a, b) => scoreRaise(b) - scoreRaise(a));
  prune.sort((a, b) => scorePrune(b) - scorePrune(a));

  return {
    buy: buy.slice(0, 5),
    watch: watch.slice(0, 5),
    raise: raise.slice(0, 5),
    prune: prune.slice(0, 5),
  };
}

// ---------- Микротексты ----------
const MICROCOPY = {
  friendly: {
    buy:    (t, cur, reason) => `— Советую купить: ${t}. Сейчас ${cur}${reason ? ` — ${reason}` : ""}.`,
    watch:  (t, cur, reason) => `— Возьмите на заметку: ${t}. Сейчас ${cur}${reason ? ` — ${reason}` : ""}.`,
    raise:  (t, cur, reason) => `— Похоже, пора поднять порог у ${t}: ${reason || "цена стабильно выше порога"}. Сейчас ${cur}.`,
    prune:  (t, _cur, reason) => `— Можно убрать из списка: ${t}. ${reason || "Давно без ощутимых изменений."}`,
    empty:  () => "Пока нет заметных изменений. Загляните позже — подскажу, когда будет выгодно.",
  },
  neutral: {
    buy:    (t, cur, reason) => `— Купить: ${t}. Текущая цена ${cur}${reason ? ` — ${reason}` : ""}.`,
    watch:  (t, cur, reason) => `— Присмотреться: ${t}. Текущая цена ${cur}${reason ? ` — ${reason}` : ""}.`,
    raise:  (t, cur, reason) => `— Поднять порог: ${t}. ${reason || "Цена стабильно выше порога"}. Сейчас ${cur}.`,
    prune:  (t, _cur, reason) => `— Удалить из списка: ${t}. ${reason || "Нет динамики / далёк от порога."}`,
    empty:  () => "Нет значимых сигналов. Проверьте позже.",
  }
};

function thrNote(s) {
  if (!Number.isFinite(s.threshold) || !Number.isFinite(s.current)) return null;
  if (s.current <= s.threshold) return `ниже порога ${fmtMoney(s.threshold)}`;
  if (s.current <= s.threshold * 1.05) return `рядом с порогом ${fmtMoney(s.threshold)}`;
  const gap = Math.round(((s.current - s.threshold) / s.threshold) * 100);
  if (gap > 0) return `до порога ≈${gap}%`;
  return null;
}
function dropNote(s) {
  const pm = pct(s.dropFromMaxPct);
  if (pm != null && pm > 0) return `от пика −${pm}%`;
  const pd = pct(s.changeDayPct);
  if (pd != null && pd < 0) return `сегодня −${Math.abs(pd)}%`;
  return null;
}
function growthNote(s) {
  const p = pct(s.sinceStartPct);
  if (p != null && p > 0) return `рост с начала +${p}%`;
  return null;
}
function stagnationNote(s) {
  if (s.daysTracked >= 10 && s.uniqPricesCount === 1) return `долго без движения (${s.daysTracked}д)`;
  if (Number.isFinite(s.threshold) && Number.isFinite(s.min) && s.min > s.threshold * 2)
    return `минимум ${fmtMoney(s.min)} далеко выше порога ${fmtMoney(s.threshold)}`;
  return null;
}

function trendEmoji(kind) {
  if (kind === "buy")   return " 🟢";
  if (kind === "watch") return " 🟡";
  if (kind === "raise") return " 🔼";
  if (kind === "prune") return " 🗑️";
  return "";
}

function lineForItemHuman(s, mode, opts) {
  const title = cut(s.title || "-", 50);
  const cur = fmtMoney(s.current);
  const e = opts.useEmoji ? trendEmoji(mode) : "";
  let base;
  if (mode === "buy") {
    const reason = [thrNote(s), dropNote(s)].filter(Boolean).slice(0, 2).join("; ");
    base = MICROCOPY[opts.style].buy(title, cur, reason) + e;
  } else if (mode === "watch") {
    const reason = [dropNote(s), thrNote(s)].filter(Boolean).slice(0, 2).join("; ");
    base = MICROCOPY[opts.style].watch(title, cur, reason) + e;
  } else if (mode === "raise") {
    const reason = [growthNote(s), (s.aboveThrLast7 ? "долго выше порога" : null), thrNote(s)]
      .filter(Boolean).slice(0, 2).join("; ");
    base = MICROCOPY[opts.style].raise(title, cur, reason) + e;
  } else if (mode === "prune") {
    const reason = stagnationNote(s);
    base = MICROCOPY[opts.style].prune(title, cur, reason) + e;
  } else {
    base = `— ${title}. Сейчас ${cur}.${e}`;
  }
  if (!opts.linkAtEnd) return base;
  const url = opts.productUrl ? opts.productUrl(s.sku) : null;
  // Append HTML link anchor at the end (no preview expected by caller)
  if (!url) return base;
  return `${base} <a href="${url}">Ссылка на товар</a>`;
}

function draftSummaryHuman(cats, opts) {
  const lines = [];
  for (const s of cats.buy)   lines.push(lineForItemHuman(s, "buy", opts));
  for (const s of cats.watch) lines.push(lineForItemHuman(s, "watch", opts));
  for (const s of cats.raise) lines.push(lineForItemHuman(s, "raise", opts));
  for (const s of cats.prune) lines.push(lineForItemHuman(s, "prune", opts));
  if (!lines.length) return MICROCOPY[opts.style].empty();
  return lines.slice(0, Math.max(3, Math.min(opts.maxLines, 10))).join(opts.separator);
}

// ---------- LLM ----------
function buildLLMPrompt(cats, opts) {
  const header = [
    "Сделай 5–7 коротких дружелюбных советов по товарам ниже.",
    "Пиши по-русски, мягко и по делу. Каждая строка начинается с '— '.",
    "Без заголовков, без Markdown и без эмодзи.",
    "Типы советов: купить / присмотреться / поднять порог / удалить.",
    "Укажи короткую причину: ниже/рядом с порогом, откат от пика, рост, застой.",
    "Не добавляй ссылки. Ссылки добавит система.",
  ].join(" ");
  const lines = [];
  const add = (label, arr, mode) => {
    if (!arr.length) return;
    lines.push(`${label}:`);
    for (const s of arr) {
      const parts = [
        `sku=${s.sku}`,
        `title=${cut(s.title, 60)}`,
        `price=${Math.round(s.current)}`,
      ];
      if (Number.isFinite(s.threshold)) parts.push(`threshold=${Math.round(s.threshold)}`);
      if (mode === "buy" || mode === "watch") {
        const p = pct(s.dropFromMaxPct); if (p != null) parts.push(`dropFromMaxPct=${p}`);
      }
      if (mode === "raise") {
        const p = pct(s.sinceStartPct); if (p != null) parts.push(`sinceStartPct=${p}`);
      }
      parts.push(`days=${s.daysTracked}`);
      lines.push(`- ${parts.join(", ")}`);
    }
  };
  add("Купить", cats.buy, "buy");
  add("Присмотреться", cats.watch, "watch");
  add("Порог поднять", cats.raise, "raise");
  add("Удалить?", cats.prune, "prune");
  return `${header}\n\nДанные:\n${lines.join("\n")}`;
}

async function askFreeGpt(prompt, timeoutMs) {
  try {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const script = path.join(__dirname, "freeGpt.js");
    const { stdout } = await execFile(process.execPath, [script, prompt], {
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024
    });
    return String(stdout || "").trim();
  } catch {
    return null;
  }
}

function isGoodLLMText(text) {
  if (!text) return false;
  const lines = text.split(/\r?\n/).filter(Boolean);
  if (lines.length < 3) return false;
  const bulletsOk = lines.filter(l => l.trim().startsWith("— ")).length >= Math.min(3, lines.length);
  const hasNumbers = /[0-9%]/.test(text) || /порог|цена|₽/i.test(text);
  const hasGarbage = /#{1,}|[*_]{2,}|```|<[^>]+>/.test(text);
  return bulletsOk && hasNumbers && !hasGarbage;
}

// ---------- Публичная функция ----------
export async function buildAnalysisTextForUser(userId, options = {}) {
  const opts = { ...DEFAULT_OPTS, ...options };
  await loadDB();
  const u = getUserRec(userId);
  if (!u?.items?.length) return "У вас пока нет товаров для анализа.";

  const itemsStats = u.items.map(statsForItem);
  const cats = pickCategories(itemsStats);
  const fallback = draftSummaryHuman(cats, opts);

  if (!opts.useLLM) return fallback;

  const prompt = buildLLMPrompt(cats, opts);
  const llm = await askFreeGpt(prompt, opts.llmTimeoutMs);
  if (isGoodLLMText(llm)) {
    const lines = llm.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      .filter(s => s.startsWith("— "));
    const limited = lines.slice(0, Math.max(3, Math.min(opts.maxLines, 10)));
    // добавляем ссылки и разделители
    const withLinks = limited.map(l => {
      // пытаемся найти SKU из cats.* по названию, иначе без ссылки
      const all = [...cats.buy, ...cats.watch, ...cats.raise, ...cats.prune];
      const hit = all.find(s => l.includes(cut(s.title, 30)));
      if (!opts.linkAtEnd || !hit) return l;
      const url = opts.productUrl ? opts.productUrl(hit.sku) : null;
      return url ? `${l} <a href="${url}">Ссылка на товар</a>` : l;
    });
    return withLinks.join(opts.separator);
  }
  return fallback;
}
