// package.json: { "type": "module" }
// Node 18+, npm i telegraf node-cron
import { Telegraf } from "telegraf";
import { BOT_TOKEN, MAX_ITEMS_PER_USER } from "./config.js";
import { loadDB, saveDB, getUserRec, getDB } from "./db.js";
import { mainKb, askYesNoKb, numberPickerKb, detailInlineKb, sendWithExclusiveInline, LABELS, CANCEL_LABEL, slotsPurchaseKb } from "./ui.js";
import { installStarsHandlers, maybePromptBuyIfLimit, allowedSlotsForUser } from "./stars.js";
import { normalizeSku, skuLooksValid, toNumberOrNull, fmtDateTime, todayKey } from "./util.js";
import { ensureTodayPriceAndTitleSafe } from "./history.js";
import { renderListMessage, rerenderListIfOpen } from "./list.js";
import { nowCheckForUser, scheduleChecks } from "./checks.js";
import { fetchProductWB } from "./wb.js";
import { buildAnalysisTextForUser } from "./analyze.js";
import { buildStatsTextForUser } from "./stats.js";
import { startWebServer } from "./web/server.js";

if (!BOT_TOKEN) { console.error("BOT_TOKEN is not set"); process.exit(1); }

const bot = new Telegraf(BOT_TOKEN);
const sessions = new Map();
const lastNowAt = new Map();
installStarsHandlers(bot);

bot.catch(err => console.error("Telegraf error:", err.message || err));
process.on("unhandledRejection", e => console.error("unhandledRejection:", e?.message || e));

// Intercept /now to enforce 60s cooldown with friendly message
bot.use(async (ctx, next) => {
  try {
    const txt = ctx.update?.message?.text || ctx.update?.channel_post?.text;
    if (typeof txt === "string" && txt.startsWith("/now")) {
      const uid = ctx.from.id;
      const last = lastNowAt.get(uid) || 0;
      const diff = Date.now() - last;
      if (diff < 60_000) {
        const left = Math.ceil((60_000 - diff) / 1000);
        await ctx.reply(`Слишком часто. Повторите через ${left} сек.`);
        return; // stop propagation to default /now handler
      }
      lastNowAt.set(uid, Date.now());
    }
  } catch {}
  return next();
});

// Handle deep-link payload for auth (e.g., /start auth_<token>)
bot.use(async (ctx, next) => {
  try {
    const p = ctx.startPayload;
    if (typeof p === 'string' && p.startsWith('auth_')) {
      const token = p.slice(5);
      try { await handleWebAuthToken(ctx, token); } catch {}
    }
  } catch {}
  return next();
});

// /start
bot.start(async ctx => {
  await loadDB();
  const uid = ctx.from.id;
  const existed = !!getDB().users[String(uid)];
  sessions.delete(uid);
  const u = getUserRec(uid);
  // Store username and names in DB for admin lookup
  try {
    if (!existed && !u.createdAt) u.createdAt = Date.now();
    u.username = ctx.from.username || u.username || null;
    u.firstName = ctx.from.first_name || u.firstName || null;
    u.lastName = ctx.from.last_name || u.lastName || null;
    u.lastSeenAt = Date.now();
    await saveDB();
  } catch {}
  if (!existed) {
    try {
      u.createdAt = Date.now();
      await saveDB();
      const nameParts = [ctx.from.first_name || "", ctx.from.last_name || ""].filter(Boolean).join(" ");
      const uname = ctx.from.username ? `@${ctx.from.username}` : "";
      const pretty = [nameParts, uname].filter(Boolean).join(" ");
      // Уведомим админа о новом пользователе (при необходимости)
      try {
        await bot.telegram.sendMessage(380473409, `Новый пользователь\nID: ${uid}\nИмя: ${pretty || "-"}`);
      } catch {}
    } catch (e) {
      console.error("notify new user error:", e?.message || e);
    }
  }
  if (u.lastKbMsgId) {
    try { await bot.telegram.editMessageReplyMarkup(ctx.chat.id, u.lastKbMsgId, undefined, null); } catch {}
    u.lastKbMsgId = null; await saveDB();
  }
  await ctx.reply("Добро пожаловать! Выберите действие:", mainKb());
});

// /now
bot.command("now", async ctx => {
  const uid = ctx.from.id; const chatId = ctx.chat.id;
  await ctx.reply("Обновляю цены и уведомления…");
  const { updated, notified } = await nowCheckForUser(bot, uid);
  await rerenderListIfOpen(bot, uid, chatId);
  await ctx.reply(`Готово. Обновлено: ${updated}. Уведомлений: ${notified}.`);
});

// Новый артикул (добавление)
bot.hears(LABELS.add, async ctx => {
  sessions.set(ctx.from.id, { step: "await_sku", temp: {} });
  await ctx.reply("Отправьте артикул.", { reply_markup: { keyboard: [[CANCEL_LABEL]], resize_keyboard: true } });
});

// Просмотреть отслеживаемое
bot.hears(LABELS.list, async ctx => {
  await loadDB();
  const u = getUserRec(ctx.from.id);
  if (!u.items.length) {
    await ctx.reply("Список пуст. Добавьте артикул.", { reply_markup: { remove_keyboard: true } });
    await ctx.reply("Выберите действие:", mainKb());
    sessions.delete(ctx.from.id);
    return;
  }
  u.listState = { page: 1 }; await saveDB();
  await renderListMessage(bot, ctx, 1, { forceNew: true });
  await ctx.reply("Выберите номер товара для редактирования или нажмите Отмена:", numberPickerKb(u.items.length));
  sessions.set(ctx.from.id, { step: "await_pick_index" });
});

// Отмена
bot.hears(CANCEL_LABEL, async ctx => {
  sessions.delete(ctx.from.id);
  await ctx.reply("Действие отменено.", { reply_markup: { remove_keyboard: true } });
  await ctx.reply("Выберите действие:", mainKb());
});

// Пошаговые сценарии
bot.on("text", async (ctx, next) => {
  await loadDB();
  const uid = ctx.from.id; const chatId = ctx.chat.id;
  const s = sessions.get(uid); if (!s) return next();

  // Выбор товара из списка по номеру
  if (s.step === "await_pick_index") {
    const n = Number(ctx.message.text.trim());
    const u = getUserRec(uid);
    if (!Number.isInteger(n) || n < 1 || n > u.items.length) {
      return ctx.reply("Введите корректный номер из списка или Отмена.");
    }
    const it = u.items[n - 1];
    const started = it.startedAt ? fmtDateTime.format(new Date(it.startedAt)) : "-";
    const today = it.history?.find(r => r.date === todayKey())?.price ?? "-";
    const txt = [
      `1) Артикул: ${it.sku}`,
      `2) Название: ${it.title || '-'}`,
      `3) Начало: ${started}`,
      `4) Порог: ${it.threshold ?? '-'} ₽`,
      `5) Сегодня: ${today ?? '-'} ₽`,
      `6) -60%: ${it.alert60 ? 'вкл' : 'выкл'}`,
    ].join("\n");
    await sendWithExclusiveInline(bot, ctx, txt, detailInlineKb(it.sku));
    return;
  }

  if (s.step === "await_sku") {
    const sku = normalizeSku(ctx.message.text);
    if (!skuLooksValid(sku)) return ctx.reply("Артикул должен быть 6–12 цифр. Например: 12345678.");

    const u0 = getUserRec(uid);
    if (await maybePromptBuyIfLimit(bot, ctx, u0)) { sessions.delete(uid); return; }
    // Enforce per-user allowed slots (FREE_SLOTS + extraSlots)
    {
      const allowed = allowedSlotsForUser(u0);
      if (u0.items.length >= allowed) {
        sessions.delete(uid);
        const text = [
          "У вас закончились ячейки под новые товары, удалите старые.",
          "Либо вы можете докупить дополнительные которые у вас сохранятся навсегда."
        ].join("\n");
        await sendWithExclusiveInline(bot, ctx, text, slotsPurchaseKb());
        await ctx.reply("Открыто главное меню:", mainKb());
        return;
      }
    }
    if (u0.items.length >= (MAX_ITEMS_PER_USER || 300)) {
      sessions.delete(uid);
      await ctx.reply("Достигнут лимит 300 товаров.", { reply_markup: { remove_keyboard: true } });
      await ctx.reply("Выберите действие:", mainKb());
      return;
    }

    const existing = u0.items.find(it => String(it.sku) === sku);
    if (existing) {
      const today = await ensureTodayPriceAndTitleSafe(existing); await saveDB();
      const started = existing.startedAt ? fmtDateTime.format(new Date(existing.startedAt)) : "-";
      const txt =
        `Уже добавлено.\n\n1) Артикул: ${existing.sku}\n2) Название: ${existing.title || '-'}` +
        `\n3) Начало: ${started}\n4) Порог: ${existing.threshold} ₽\n5) Сегодня: ${today ?? '-'} ₽\n6) -60%: ${existing.alert60 ? 'вкл' : 'выкл'}`;
      await sendWithExclusiveInline(bot, ctx, txt, detailInlineKb(existing.sku));
      sessions.delete(uid); return;
    }

    // Попробуем подтянуть с WB
    let price = null, title = "";
    try {
      const res = await fetchProductWB(sku);
      price = res?.price ?? null; title = res?.title ?? "";
    } catch {}
    if (!title && price == null) return ctx.reply("Не найдено. Проверьте, что SKU существует. Например: 12345678.");

    s.temp = { sku, title: title || "", initPrice: price };
    s.step = "await_threshold";
    return ctx.reply("Пожалуйста, введите минимальную цену (только число). Как только цена товара станет ниже этого значения, я сразу пришлю вам уведомление:");
  }

  if (s.step === "await_threshold") {
    const n = toNumberOrNull(ctx.message.text);
    if (n === null) return ctx.reply("Введите положительное число. Попробуйте ещё раз.");
    s.temp.newThreshold = n; s.step = "edit_alert60";
    return ctx.reply("Включить оповещения о резком снижении цены на 60% (даже если порог не будет преодолен, я пришлю уведомление)?", askYesNoKb());
  }

  if (s.step === "edit_alert60") {
    const v = ctx.message.text.trim().toLowerCase();
    const yes = v.includes("да");
    const no = v.includes("нет");
    if (!yes && !no) return ctx.reply("Выберите 'Да' или 'Нет'.", askYesNoKb());
    const alert60 = yes;

    const u = getUserRec(uid);
    // Новая позиция
    if (!s.pickSku) {
      const it = { sku: s.temp.sku, title: s.temp.title || "", threshold: s.temp.newThreshold, alert60, startedAt: new Date().toISOString(), history: [] };
      if (Number.isFinite(s.temp.initPrice)) it.history.push({ date: todayKey(), price: s.temp.initPrice });
      u.items.push(it); await saveDB();
      sessions.delete(uid);
      await ctx.reply(`Добавлено:\nАртикул: ${it.sku}\nНазвание: ${it.title || '-'}\nПорог: ${it.threshold} ₽\n-60%: ${it.alert60 ? 'вкл' : 'выкл'}.`, { reply_markup: { remove_keyboard: true } });
      await rerenderListIfOpen(bot, uid, chatId);
      await ctx.reply("Выберите действие:", mainKb());
      return;
    }

    // Редактирование порога для выбранного SKU
    const idx = u.items.findIndex(it => String(it.sku) === s.pickSku);
    if (idx === -1) { sessions.delete(uid); return ctx.reply("Элемент не найден. Возврат в меню.", mainKb()); }
    u.items[idx].threshold = s.temp.newThreshold; u.items[idx].alert60 = alert60; await saveDB();
    sessions.delete(uid);
    await ctx.reply(`Обновлено:\nАртикул: ${u.items[idx].sku}\nНазвание: ${u.items[idx].title || '-'}\nПорог: ${u.items[idx].threshold} ₽\n-60%: ${u.items[idx].alert60 ? 'вкл' : 'выкл'}.`, { reply_markup: { remove_keyboard: true } });
    await rerenderListIfOpen(bot, uid, chatId);
    await ctx.reply("Выберите действие:", mainKb());
    return;
  }
});

// Листинг: пагинация и CRUD
bot.action(/^lst:(\d+)$/, async ctx => {
  const page = Number(ctx.match[1]);
  await loadDB();
  const uid = ctx.from.id;
  await renderListMessage(bot, ctx, page);
  await ctx.answerCbQuery().catch(() => {});
  // Show number picker only if user is currently in pick flow
  const s = sessions.get(uid);
  if (s?.step === "await_pick_index") {
    const u = getUserRec(uid);
    await ctx.reply("Выберите номер товара для редактирования или нажмите Отмена:", numberPickerKb(u.items.length));
  }
});
bot.action("noop", async ctx => { await ctx.answerCbQuery().catch(() => {}); });

bot.action(/^del:(\d+)$/, async ctx => {
  await loadDB();
  const uid = ctx.from.id; const chatId = ctx.chat.id;
  const msgId = ctx.callbackQuery?.message?.message_id; const sku = ctx.match[1];

  const u = getUserRec(uid);
  const idx = u.items.findIndex(it => String(it.sku) === sku);
  if (idx === -1) {
    await ctx.answerCbQuery("Не найдено");
    try { if (msgId) await bot.telegram.editMessageReplyMarkup(chatId, msgId, undefined, null); } catch {}
    return;
  }
  const [removed] = u.items.splice(idx, 1); await saveDB();

  if (msgId) { try { await bot.telegram.editMessageReplyMarkup(chatId, msgId, undefined, null); } catch {} }
  await ctx.answerCbQuery("Удалено");
  await ctx.reply(`Удалено: ${removed.sku} — ${removed.title || '-'}`);
  await rerenderListIfOpen(bot, uid, chatId);
  const u2 = getUserRec(uid);
  if (u2.items.length > 0) {
    await ctx.reply("Выберите номер товара для редактирования или нажмите Отмена:", numberPickerKb(u2.items.length));
    sessions.set(uid, { step: "await_pick_index" });
  } else {
    sessions.delete(uid);
    await ctx.reply("Список пуст.", { reply_markup: { remove_keyboard: true } });
    await ctx.reply("Выберите действие:", mainKb());
  }
});

bot.action(/^edit:(\d+)$/, async ctx => {
  await loadDB();
  const uid = ctx.from.id; const sku = ctx.match[1];
  const u = getUserRec(uid);
  const it = u.items.find(x => String(x.sku) === sku);
  if (!it) { await ctx.answerCbQuery("Не найдено"); return; }
  sessions.set(uid, { step: "await_threshold", pickSku: String(sku), temp: {} });
  await ctx.answerCbQuery().catch(() => {});
  await ctx.reply(`Текущий порог: ${it.threshold} ₽\nВведите новый порог (₽).`);
});

bot.action(/^rm:(\d+)$/, async ctx => {
  await loadDB();
  const uid = ctx.from.id; const chatId = ctx.chat.id;
  const msg = ctx.callbackQuery?.message; const sku = ctx.match[1];
  const u = getUserRec(uid);
  const idx = u.items.findIndex(it => String(it.sku) === sku);
  if (idx === -1) {
    await ctx.answerCbQuery("Не найдено");
    try { await bot.telegram.editMessageReplyMarkup(chatId, msg?.message_id, undefined, null); } catch {}
    return;
  }
  const [removed] = u.items.splice(idx, 1); await saveDB();
  const baseText = (msg?.text || msg?.caption || "").trim();
  const add = `\n\n${removed.title || removed.sku} удалён из отслеживания.`;
  try { await bot.telegram.editMessageText(chatId, msg.message_id, undefined, baseText + add); }
  catch { await ctx.reply(`${removed.title || removed.sku} удалён из отслеживания.`); }
  try { await bot.telegram.editMessageReplyMarkup(chatId, msg.message_id, undefined, null); } catch {}
  await ctx.answerCbQuery("Удалено");
  await rerenderListIfOpen(bot, uid, chatId);
  sessions.delete(uid);
  await ctx.reply("Выберите действие:", mainKb());
});

// /help
bot.command("help", async ctx => {
  const msg = [
    "Помощь:",
    "",
    "• ➕ Новый артикул — добавьте артикул сообщением (только цифры).",
    "• 📋 Просмотреть отслеживаемое — список ваших позиций, можно редактировать удалять.",
    "• ✏️ В карточке — изменяйте порог и уведомления о 60%.",
    "• /now — ручное обновление цен (если хотите прямо здесь и сейчас).",
    "• /showStats — сводка цен: показывает цену на момент отслеживания, какая сейчас. На сколько процентов изменилась цена.",
    "• /analyze - экспериментальная команда. Если вы уже давно отслеживаете товары то нейросеть проанализирует и покажет вам краткую выжимку к каким товарам стоит приглядеться. (пока может показывать вне контекста)",
    "• По всем вопросам, если что-то не понятно, и т.д, пишите мне https://t.me/Lexlexer отвечу быстро.",
  ].join("\n");
  await ctx.reply(msg, { reply_markup: { remove_keyboard: true } });
  await ctx.reply("Выберите действие:", mainKb());
});

// /showStats — сводка по позициям: стартовая цена, текущая цена, изменение %
// /analyze — краткий анализ динамики цен и рекомендаций
bot.command("analyze", async ctx => {
  try {
    const uid = ctx.from.id;
    await ctx.reply("Анализирую цены по вашим товарам…");
    const text = await buildAnalysisTextForUser(uid);
    await ctx.reply(text, { parse_mode: "HTML", disable_web_page_preview: true });
  } catch (e) {
    console.error("/analyze error:", e?.message || e);
    await ctx.reply("Не удалось выполнить анализ сейчас. Попробуйте позже.");
  }
});
bot.command(["showstats", "showStats"], async ctx => {
  await loadDB();
  const u = getUserRec(ctx.from.id);
  const text = buildStatsTextForUser(u);
  if (!text) {
    await ctx.reply("Список пуст.", { reply_markup: { remove_keyboard: true } });
    await ctx.reply("Выберите действие:", mainKb());
    return;
  }
  await ctx.reply(text, { parse_mode: "HTML", disable_web_page_preview: true });
});

// --- Web auth integration ---
// Support deep-link auth: /start auth_<token>
bot.hears(/^\/start\s+auth_(\S+)/, async ctx => {
  try {
    const token = ctx.match?.[1];
    if (token) await handleWebAuthToken(ctx, token);
  } catch (e) {
    console.error("deep-link auth error:", e?.message || e);
  }
});

// /auth <token>
bot.command("auth", async ctx => {
  try {
    const txt = ctx.update?.message?.text || "";
    const token = String(txt).split(" ").slice(1).join(" ").trim();
    if (!token) {
      await ctx.reply("Отправьте /auth <код> или нажмите кнопку 'Авторизоваться' на сайте.");
      return;
    }
    await handleWebAuthToken(ctx, token);
  } catch (e) {
    console.error("/auth error:", e?.message || e);
  }
});

async function handleWebAuthToken(ctx, token) {
  try {
    await loadDB();
    const db = getDB();
    if (!token || !db.webAuthTokens || !db.webAuthTokens[token]) {
      await ctx.reply("Токен не найден или истёк. Откройте сайт и начните авторизацию заново.");
      return;
    }
    const uid = ctx.from.id;
    const u = getUserRec(uid);
    // Save latest profile
    u.username = ctx.from.username || u.username || null;
    u.firstName = ctx.from.first_name || u.firstName || null;
    u.lastName = ctx.from.last_name || u.lastName || null;
    u.lastSeenAt = Date.now();
    // Try to capture avatar file_id for website avatar proxy
    try {
      const ph = await bot.telegram.getUserProfilePhotos(uid, { limit: 1 });
      const sizes = ph?.photos?.[0];
      const fileId = sizes?.[sizes.length - 1]?.file_id;
      if (fileId) u.avatarFileId = fileId;
    } catch {}
    db.webAuthTokens[token] = {
      ...(db.webAuthTokens[token] || {}),
      userId: uid,
      approvedAt: Date.now(),
      username: u.username || null,
      firstName: u.firstName || null,
      lastName: u.lastName || null,
    };
    await saveDB();
    await ctx.reply("Готово! Вернитесь на сайт — авторизация завершится автоматически.");
  } catch (e) {
    console.error("handleWebAuthToken error:", e?.message || e);
    try { await ctx.reply("Не удалось авторизовать. Попробуйте ещё раз."); } catch {}
  }
}


// Bootstrap
await loadDB();
scheduleChecks(bot);
bot.launch();

// Start the web server that mirrors bot data
startWebServer(bot).catch(err => console.error("web server error:", err?.message || err));

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));
