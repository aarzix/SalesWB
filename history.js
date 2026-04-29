import { todayKey, ydayKey } from "./util.js";
import { fetchProductWB } from "./wb.js";
import { saveDB } from "./db.js";

export function upsertTodayPrice(item, price) {
  if (!item.history) item.history = [];
  const t = todayKey();
  const row = item.history.find(r => r.date === t);
  if (row) row.price = price; else item.history.push({ date: t, price });
}

export const getYesterdayPrice = item =>
  item.history?.find(r => r.date === ydayKey())?.price ?? null;

export async function ensureTodayPriceAndTitleSafe(item) {
  try {
    const { price, title } = await fetchProductWB(item.sku);
    if (title && title !== item.title) item.title = title;
    if (price != null) upsertTodayPrice(item, price);
    await saveDB();
    return price;
  } catch (e) {
    console.error("ensureTodayPriceAndTitleSafe error:", e?.message || e);
    return item.history?.find(r => r.date === todayKey())?.price ?? null;
  }
}
