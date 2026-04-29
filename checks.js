import cron from "node-cron";
import { TZ } from "./config.js";
import { loadDB, getUserRec, saveDB, getDB } from "./db.js";
import { todayKey } from "./util.js";
import { fetchProductsWB, forceRefreshWBCookies, usesWbCookies } from "./wb.js";
import { upsertTodayPrice, getYesterdayPrice } from "./history.js";
import { notifRemoveKb } from "./ui.js";
import { buildStatsTextForUser } from "./stats.js";

// Simple in-process lock to serialize price checks and avoid duplicate notifications
let priceCheckBusy = false;
let statsDigestBusy = false;
let cookieRefreshBusy = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export function scheduleChecks(bot) {
  cron.schedule("*/30 * * * *", () => halfHourlyCheck(bot), { timezone: TZ });
  // Every 4 days at 15:00 MSK
  cron.schedule("0 15 */4 * *", () => dailyStatsDigest(bot), { timezone: TZ });
  try {
    console.log("Scheduled: price checks every 30 minutes (", TZ, ")");
    console.log("Scheduled: stats digest every 4 days at 15:00 (", TZ, ")");
    if (usesWbCookies()) {
      console.log("Scheduled: WB cookie refresh daily at 00:10 (", TZ, ")");
    }
  } catch {}
  if (usesWbCookies()) {
    // Daily cookie refresh at 00:10 MSK
    cron.schedule("10 0 * * *", () => refreshWBCookiesJob(), { timezone: TZ });
    refreshWBCookiesJob();
  }
}

async function refreshWBCookiesJob() {
  try {
    if (!usesWbCookies()) return;
    if (cookieRefreshBusy) return;
    cookieRefreshBusy = true;
    while (priceCheckBusy) { await sleep(50); }
    const cookie = await forceRefreshWBCookies();
    if (cookie) console.log("WB cookies refreshed.");
    else console.warn("WB cookies refresh returned empty value.");
  } catch (e) {
    console.error("WB cookie refresh error:", e?.message || e);
  } finally {
    cookieRefreshBusy = false;
  }
}


export async function halfHourlyCheck(bot) {
  try {
    if (priceCheckBusy) return;
    priceCheckBusy = true;
    await loadDB();
    for (const [userId, urec] of Object.entries(getDB().users)) {
      const ids = urec.items.map(it => it.sku);
      const prodMap = await fetchProductsWB(ids);
      for (const item of urec.items) {
        const rec = prodMap.get(String(item.sku));
        if (!rec) continue;
        if (rec.title && rec.title !== item.title) item.title = rec.title;
        if (rec.price != null) upsertTodayPrice(item, rec.price);

        if (Number.isFinite(item.threshold) && rec.price != null && rec.price < item.threshold) {
          if (item.lastThresholdAt !== todayKey()) {
            await bot.telegram.sendMessage(userId,
              `Цена на товар упала ниже порога.    ${rec.price} рублей!\nАртикул: ${item.sku}\nНазвание: ${item.title || "-"}\nЦена на данный момент: ${rec.price} рублей\nВаш выставленный порог на этот товар ${item.threshold} рублей\n\nhttps://www.wildberries.ru/catalog/${item.sku}/detail.aspx`,
              notifRemoveKb(item.sku));
            item.lastThresholdAt = todayKey();
          }
        }
        if (item.alert60 && rec.price != null) {
          const yd = getYesterdayPrice(item);
          if (Number.isFinite(yd) && yd > 0 && rec.price <= yd * 0.4) {
            if (item.lastSale60At !== todayKey()) {
              await bot.telegram.sendMessage(userId,
                `Скидка может быть ≥60%\nАртикул: ${item.sku}\nНазвание: ${item.title || "-"}`,
                notifRemoveKb(item.sku));
              item.lastSale60At = todayKey();
            }
          }
        }
      }
      urec.lastPricesAt = Date.now();
    }
    await saveDB();
  } catch (e) { console.error("halfHourlyCheck error", e?.message || e); }
  finally { priceCheckBusy = false; }
}

export async function dailyStatsDigest(bot) {
  try {
    if (statsDigestBusy) return;
    statsDigestBusy = true;
    while (priceCheckBusy) { await sleep(50); }
    await loadDB();
    const users = getDB().users || {};
    for (const [userId, urec] of Object.entries(users)) {
      const text = buildStatsTextForUser(urec);
      if (!text) continue;
      try {
        await bot.telegram.sendMessage(userId, text, { parse_mode: "HTML", disable_web_page_preview: true });
      } catch (err) {
        console.error("dailyStatsDigest send error", err?.message || err);
      }
    }
  } catch (e) {
    console.error("dailyStatsDigest error", e?.message || e);
  } finally {
    statsDigestBusy = false;
  }
}

export async function nowCheckForUser(bot, userId) {
  // Wait if periodic check is running to prevent race conditions
  while (priceCheckBusy) { await sleep(50); }
  await loadDB();
  const urec = getUserRec(userId);
  if (!urec.items.length) return { updated: 0, notified: 0 };

  const ids = urec.items.map(it => it.sku);
  const prodMap = await fetchProductsWB(ids);

  let updated = 0, notified = 0;

  for (const item of urec.items) {
    const rec = prodMap.get(String(item.sku));
    if (!rec) continue;
    if (rec.title && rec.title !== item.title) item.title = rec.title;

    const before = item.history?.find(r => r.date === todayKey())?.price ?? null;
    if (rec.price != null) { upsertTodayPrice(item, rec.price); if (before !== rec.price) updated++; }

    if (Number.isFinite(item.threshold) && rec.price != null && rec.price < item.threshold) {
      if (item.lastThresholdAt !== todayKey()) {
        await bot.telegram.sendMessage(userId,
          `Цена на товар упала ниже порога.    ${rec.price} рублей!\nАртикул: ${item.sku}\nНазвание: ${item.title || "-"}\nЦена на данный момент: ${rec.price} рублей\nВаш выставленный порог на этот товар ${item.threshold} рублей\n\nhttps://www.wildberries.ru/catalog/${item.sku}/detail.aspx`,
              notifRemoveKb(item.sku));
        item.lastThresholdAt = todayKey(); notified++;
      }
    }
    if (item.alert60 && rec.price != null) {
      const yd = getYesterdayPrice(item);
      if (Number.isFinite(yd) && yd > 0 && rec.price <= yd * 0.4) {
        if (item.lastSale60At !== todayKey()) {
          await bot.telegram.sendMessage(userId,
            `Резкое снижение больше 60%\nАртикул: ${item.sku}\nНазвание: ${item.title || "-"}\n`,
            notifRemoveKb(item.sku));
          item.lastSale60At = todayKey(); notified++;
        }
      }
    }
  }
  urec.lastPricesAt = Date.now();
  await saveDB();
  return { updated, notified };
}
