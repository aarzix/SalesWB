import { Markup } from "telegraf";
import { saveDB, getUserRec } from "./db.js";
import { SLOTS_PACKS } from "./config.js";

// Common labels for consistency across UI
export const LABELS = Object.freeze({
  add: "➕ Новый артикул",
  list: "📋 Просмотреть отслеживаемое",
  cancel: "↩️ Отмена",
});
export const CANCEL_LABEL = LABELS.cancel;

export const mainKb = () => Markup.keyboard([[LABELS.add, LABELS.list]]).resize();
export const askYesNoKb = () => Markup.keyboard([["✅ Да"], ["❌ Нет"]]).resize().oneTime();

export function numberPickerKb(n) {
  if (n === 0) return Markup.keyboard([[CANCEL_LABEL]]).resize();
  const btns = [];
  const limit = n > 100 ? 100 : n; // ограничим до 100 для удобства
  for (let i = 1; i <= limit; i++) btns.push(String(i));
  const rows = [];
  for (let i = 0; i < btns.length; i += 5) rows.push(btns.slice(i, i + 5));
  rows.push([CANCEL_LABEL]);
  return Markup.keyboard(rows).resize();
}

export const detailInlineKb = sku =>
  Markup.inlineKeyboard([[Markup.button.callback("✏️ Редактировать", `edit:${sku}`),
                          Markup.button.callback("🗑 Удалить", `del:${sku}`)]]);

export const notifRemoveKb = sku =>
  Markup.inlineKeyboard([[Markup.button.callback("🗑 Удалить из отслеживания", `rm:${sku}`)]]);

// Очистить предыдущую инлайн-клавиатуру пользователя
export async function clearLastInlineForUser(bot, userId, chatId) {
  const u = getUserRec(userId);
  if (!u.lastKbMsgId) return;
  try { await bot.telegram.editMessageReplyMarkup(chatId, u.lastKbMsgId, undefined, null); } catch {}
  u.lastKbMsgId = null; await saveDB();
}

export async function sendWithExclusiveInline(bot, ctx, text, inlineKb) {
  const uid = ctx.from.id; const chatId = ctx.chat.id;
  await clearLastInlineForUser(bot, uid, chatId);
  const msg = await ctx.reply(text, inlineKb);
  const u = getUserRec(uid);
  u.lastKbMsgId = msg.message_id; await saveDB();
}

// Inline keyboard for buying extra slots
export function slotsPurchaseKb() {
  const rows = [];
  const icons = ["1️⃣", "2️⃣", "3️⃣", "4️⃣"];
  SLOTS_PACKS.forEach((p, i) => {
    const title = `${icons[i] || ''} ${p.title}\t${p.slots} ячейки\t ${p.stars} ⭐`;
    rows.push([Markup.button.callback(title, `buyslots:${p.id}`)]);
  });
  return Markup.inlineKeyboard(rows);
}
