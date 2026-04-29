import { PER_PAGE } from "./config.js";
import { escapeHtml, cut, todayKey } from "./util.js";
import { getUserRec, saveDB } from "./db.js";
import { fetchProductsWB } from "./wb.js";
import { Markup } from "telegraf";

export const calcPages = n => Math.max(1, Math.ceil(n / PER_PAGE));
export function sliceByPage(items, page) {
  const totalPages = calcPages(items.length);
  const p = Math.min(Math.max(1, page), totalPages);
  const start = (p - 1) * PER_PAGE;
  const end = start + PER_PAGE;
  return { page: p, totalPages, slice: items.slice(start, end) };
}

export function listInlineNav(page, totalPages) {
  const left  = page > 1 ? Markup.button.callback("◀️", `lst:${page - 1}`) : Markup.button.callback("—", "noop");
  const right = page < totalPages ? Markup.button.callback("▶️", `lst:${page + 1}`) : Markup.button.callback("—", "noop");
  const indicator = Markup.button.callback(`${page}/${totalPages}`, "noop");
  return Markup.inlineKeyboard([[left, indicator, right]]);
}

export function renderCompactHTML(items, page, totalPages) {
  let out = "<b>Отслеживаемые товары</b> (" + page + "/" + totalPages + ")";
  const lines = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const idx = (page - 1) * PER_PAGE + i + 1;
    const today = it.history?.find(r => r.date === todayKey())?.price ?? "-";
    const safeTitle = escapeHtml(cut(it.title, 48));
    const alert60 = it.alert60 ? "вкл" : "выкл";
    const link = "🔗 <a href=\"https://www.wildberries.ru/catalog/" + it.sku + "/detail.aspx\">Открыть WB</a>";
    const line = "<b>" + idx + ") " + it.sku + "</b> · " + safeTitle + " · Порог: <code>" + (it.threshold ?? '-') + "</code>₽ · Сегодня: <code>" + today + "</code>₽ · 60%: " + alert60 + " · " + link;
    lines.push(line);
  }
  if (items.length === 0) {
    out += "\nПока пусто.";
  } else {
    out += "\n" + lines.join("\n\n");
  }
  return out.trim();
}

export async function renderListMessage(bot, ctx, page, { forceNew = false } = {}) {
  const uid = ctx.from.id; const chatId = ctx.chat.id;
  const u = getUserRec(uid);

  try {
    const isFresh = u.lastPricesAt && (Date.now() - u.lastPricesAt < 60_000);
    if (!isFresh) {
      const ids = u.items.map(it => it.sku);
      const prodMap = await fetchProductsWB(ids);
      for (const it of u.items) {
        const rec = prodMap.get(String(it.sku));
        if (rec) {
          if (rec.title && rec.title !== it.title) it.title = rec.title;
          if (rec.price != null) {
            const row = it.history?.find(r => r.date === todayKey());
            if (row) row.price = rec.price; else (it.history ??= []).push({ date: todayKey(), price: rec.price });
          }
        }
      }
      u.lastPricesAt = Date.now();
      await saveDB();
    }
  } catch (e) { console.error("renderListMessage fetch batch error:", e?.message || e); }

  const { page: p, totalPages, slice } = sliceByPage(u.items, page);
  const text = renderCompactHTML(slice, p, totalPages);
  const kb = listInlineNav(p, totalPages);
  u.listState = { page: p }; await saveDB();

  if (u.lastListMsgId && !forceNew) {
    try {
      await bot.telegram.editMessageText(chatId, u.lastListMsgId, undefined, text, { parse_mode: "HTML", reply_markup: kb.reply_markup, disable_web_page_preview: true });
      return;
    } catch (e) {
      const msg = (e?.description || "").toString();
      if (!msg.includes("message is not modified")) {
        try { await bot.telegram.deleteMessage(chatId, u.lastListMsgId); } catch {}
        u.lastListMsgId = null; await saveDB();
      }
    }
  }
  const m = await ctx.reply(text, { parse_mode: "HTML", disable_web_page_preview: true, ...kb });
  u.lastListMsgId = m.message_id; await saveDB();
}

export async function rerenderListIfOpen(bot, uid, chatId) {
  const u = getUserRec(uid);
  if (!u.lastListMsgId) return;
  const fakeCtx = { from: { id: uid }, chat: { id: chatId }, reply: (...args) => bot.telegram.sendMessage(chatId, ...args) };
  const totalPages = calcPages(u.items.length);
  const clamped = Math.min(Math.max(1, u.listState?.page || 1), totalPages);
  await renderListMessage(bot, fakeCtx, clamped);
}
