import { todayKey, escapeHtml } from "./util.js";

const fmtRub = n => (Number.isFinite(n) ? `${n}₽` : "—");

function earliestPrice(item) {
  if (!Array.isArray(item?.history) || item.history.length === 0) return null;
  let minDate = item.history[0].date;
  let price = Number.isFinite(item.history[0].price) ? item.history[0].price : null;
  for (const rec of item.history) {
    if (!Number.isFinite(rec?.price)) continue;
    if (rec.date < minDate || price == null) {
      minDate = rec.date;
      price = rec.price;
    }
  }
  return Number.isFinite(price) ? price : null;
}

function currentPrice(item, today) {
  return item?.history?.find(r => r.date === today)?.price ?? null;
}

function deltaString(start, current) {
  if (!(Number.isFinite(start) && Number.isFinite(current) && start > 0)) return "—";
  const delta = ((current - start) / start) * 100;
  const arrow = delta > 0 ? "ЦЕНА ПОДНЯЛАСЬ 🟥📈" : (delta < 0 ? "ЦЕНА УПАЛА 🟩📉" : "ЦЕНА НЕ ИЗМЕНИЛАСЬ ⬜➡️");
  return `${arrow} ${delta.toFixed(1)}%`;
}

export function buildStatsTextForUser(user) {
  if (!user?.items?.length) return null;
  const today = todayKey();
  const lines = ["<b>Статистика</b>"];
  for (const it of user.items) {
    const start = earliestPrice(it);
    const cur = currentPrice(it, today);
    const delta = deltaString(start, cur);
    const safeTitle = escapeHtml(it.title || "");
    if (lines.length > 1) lines.push("");
    lines.push(`<b>${it.sku}</b> · ${safeTitle}`);
    lines.push(`<code>${fmtRub(start)}</code> → <code>${fmtRub(cur)}</code> • ${delta} • <a href="https://www.wildberries.ru/catalog/${it.sku}/detail.aspx">WB</a>`);
  }
  return lines.join("\n");
}
