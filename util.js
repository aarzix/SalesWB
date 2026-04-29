import { TZ, MIN_SKU_LEN, MAX_SKU_LEN } from "./config.js";

const fmtDay = new Intl.DateTimeFormat("en-CA", { 
  timeZone: TZ, 
  year: "numeric", 
  month: "2-digit", 
  day: "2-digit" 
});

export const todayKey = () => fmtDay.format(new Date());
export const ydayKey  = () => fmtDay.format(new Date(Date.now() - 24*3600*1000));

export const fmtDateTime = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, dateStyle: "short", timeStyle: "short" });

export const onlyDigits = s => /^\d+$/.test(String(s).trim());
export const normalizeSku = s => String(s).trim();
export const skuLooksValid = s => onlyDigits(s) && s.length >= MIN_SKU_LEN && s.length <= MAX_SKU_LEN;

export const toNumberOrNull = s => {
  const n = Number(String(s).trim().replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? n : null;
};
export const cut = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "-");
export const escapeHtml = (s = "") =>
  s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
