import { MAX_ITEMS_PER_USER, FREE_SLOTS, SLOTS_PACKS } from "./config.js";
import { loadDB, saveDB, getUserRec } from "./db.js";
import { slotsPurchaseKb, mainKb, sendWithExclusiveInline } from "./ui.js";

const ADMIN_ID = 380473409;

export function allowedSlotsForUser(u) {
  const absMax = MAX_ITEMS_PER_USER || 300;
  const base = Number.isFinite(FREE_SLOTS) ? FREE_SLOTS : 15;
  const extra = Number.isFinite(u?.extraSlots) ? u.extraSlots : 0;
  return Math.min(absMax, base + extra);
}

export async function maybePromptBuyIfLimit(bot, ctx, u) {
  try {
    const allowed = allowedSlotsForUser(u);
    if ((u.items?.length || 0) >= allowed) {
      const text = [
        "У вас закончились ячейки под новые товары, удалите старые.",
        "Либо вы можете докупить дополнительные которые у вас сохранятся навсегда.",
      ].join("\n");
      await sendWithExclusiveInline(bot, ctx, text, slotsPurchaseKb());
      await ctx.reply("Открыто главное меню:", mainKb());
      return true;
    }
    return false;
  } catch (e) {
    console.error("maybePromptBuyIfLimit error:", e?.message || e);
    return false;
  }
}

export function installStarsHandlers(bot) {
  // Purchase via inline keyboard
  bot.action(/^buyslots:(\w+)$/, async ctx => {
    await loadDB();
    const uid = ctx.from.id;
    const packId = ctx.match[1];
    const pack = SLOTS_PACKS.find(p => p.id === packId);
    if (!pack) { await ctx.answerCbQuery("Пакет не найден", { show_alert: true }).catch(() => {}); return; }
    const u = getUserRec(uid);
    const absMax = MAX_ITEMS_PER_USER || 300;
    const allowed = allowedSlotsForUser(u);
    if (allowed >= absMax) {
      await ctx.answerCbQuery("Достигнут максимальный предел по ячейкам.", { show_alert: true }).catch(() => {});
      return;
    }
    try { await ctx.answerCbQuery().catch(() => {}); } catch {}
    const payload = `SLOTS:${pack.id}:${Date.now()}`;
    try {
      await ctx.replyWithInvoice({
        title: `Пакет: ${pack.title}`,
        description: `${pack.slots} ячейки навсегда`,
        currency: "XTR",
        prices: [{ label: `${pack.title} — ${pack.slots} ячеек`, amount: pack.stars }],
        payload,
      });
    } catch (e) {
      console.error("send invoice error:", e?.message || e);
      await ctx.reply("Не удалось создать счет. Попробуйте позже.");
    }
  });

  // Stars payments
  bot.on("pre_checkout_query", async ctx => {
    try { await ctx.answerPreCheckoutQuery(true); } catch {}
  });

  bot.on("successful_payment", async ctx => {
    try {
      await loadDB();
      const sp = ctx.message?.successful_payment;
      const payload = sp?.invoice_payload || "";
      if (!payload.startsWith("SLOTS:")) return;
      const [, packId] = payload.split(":");
      const pack = SLOTS_PACKS.find(p => p.id === packId);
      if (!pack) return;
      const uid = ctx.from.id;
      const u = getUserRec(uid);
      u.extraSlots = (Number.isFinite(u.extraSlots) ? u.extraSlots : 0) + pack.slots;
      (u.purchases ||= []).push({ id: pack.id, title: pack.title, slots: pack.slots, stars: pack.stars, at: Date.now(), payload });
      await saveDB();
      const totalAllowed = allowedSlotsForUser(u);
      await ctx.reply(`Оплата успешна ✅\nНачислено: ${pack.slots} ячеек\nВсего доступно: ${totalAllowed}`);
    } catch (e) {
      console.error("successful_payment handler error:", e?.message || e);
    }
  });

  // Admin manual credit
  bot.command("pay_approve", async ctx => {
    if (ctx.from?.id !== ADMIN_ID) return;
    const text = ctx.update?.message?.text || "";
    const m = text.match(/^\/pay_approve(?:@\w+)?\s+(\d+)\s+(\d+)/i);
    if (!m) { await ctx.reply("Использование: /pay_approve <id_пользователя> <сколько_ячеек>"); return; }
    const targetId = Number(m[1]);
    const slots = Number(m[2]);
    if (!Number.isInteger(slots) || slots <= 0) { await ctx.reply("Количество ячеек должно быть положительным целым числом."); return; }
    try {
      await loadDB();
      const u = getUserRec(targetId);
      const beforeAllowed = allowedSlotsForUser(u);
      u.extraSlots = (Number.isFinite(u.extraSlots) ? u.extraSlots : 0) + slots;
      (u.purchases ||= []).push({ id: "manual", title: "Ручное начисление", slots, stars: 0, at: Date.now(), payload: `ADMIN:${ctx.from.id}` });
      await saveDB();
      const afterAllowed = allowedSlotsForUser(u);
      await ctx.reply(`Начислено: ${slots} ячеек пользователю ${targetId}\nДоступно было: ${beforeAllowed}\nДоступно стало: ${afterAllowed}`);
      try { await bot.telegram.sendMessage(targetId, `Вам начислено ${slots} ячеек. Теперь доступно: ${afterAllowed}.`); } catch {}
    } catch (e) {
      console.error("pay_approve error:", e?.message || e);
      await ctx.reply("Ошибка при начислении. Попробуйте позже.");
    }
  });
}

