// ESM
import path from "path";
export const BOT_TOKEN = process.env.BOT_TOKEN || "";
export const DB_PATH = path.resolve(process.env.DB_PATH || "./db.json");
export const TZ = "Europe/Moscow";

// limits
export const MAX_ITEMS_PER_USER = 300;
// Slots
export const FREE_SLOTS = 15;
export const SLOTS_PACKS = [
  { id: "mini",       title: "Мини",        slots: 3,  stars: 15 },
  { id: "standard",   title: "Стандарт",    slots: 7,  stars: 27 },
  { id: "pro",        title: "Продвинутый", slots: 15, stars: 50 },
  { id: "max",        title: "Максимум",    slots: 30, stars: 100 },
];
export const MIN_SKU_LEN = 6;
export const MAX_SKU_LEN = 12;

// WB
export const APP_TYPE = 1;
export const DEST = -1257786;
export const SPP = 30;
export const CARD_URL =
  "https://card.wb.ru/cards/v4/detail?appType={app}&curr=rub&dest={dest}&spp={spp}&nm={ids}";
export const WB_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "ru-RU,ru;q=0.9",
  "Origin": "https://www.wildberries.ru",
  "Referer": "https://www.wildberries.ru/",
};

// UI
export const PER_PAGE = 8;
