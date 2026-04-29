// wb.js — public card API v4, curl-based (bypasses TLS fingerprint blocking)
import { execFile } from "child_process";
import { promisify } from "util";
import { APP_TYPE, DEST, SPP, CARD_URL } from "./config.js";

const execFileAsync = promisify(execFile);

export function buildCardUrl(ids) {
  const idsParam = ids.map(String).join(";");
  return CARD_URL
    .replace("{app}", String(APP_TYPE))
    .replace("{dest}", String(DEST))
    .replace("{spp}", String(SPP))
    .replace("{ids}", idsParam);
}

export async function fetchJSON(url, { timeoutMs = 10000 } = {}, retries = 3) {
  let attempt = 0;
  while (true) {
    try {
      const { stdout } = await execFileAsync("curl", [
        "-s", "--max-time", String(Math.ceil(timeoutMs / 1000)),
        "--compressed",
        "-H", "Accept: application/json, text/plain, */*",
        "-H", "Accept-Language: ru-RU,ru;q=0.9",
        "-H", "Origin: https://www.wildberries.ru",
        "-H", "Referer: https://www.wildberries.ru/",
        "-H", "User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "-w", "\n%{http_code}",
        url,
      ], { maxBuffer: 20 * 1024 * 1024 });

      const nl = stdout.lastIndexOf("\n");
      const httpCode = parseInt(stdout.slice(nl + 1), 10);
      const body = stdout.slice(0, nl);

      if (httpCode >= 400) {
        console.error(`WB fetch failed: ${httpCode} for ${url.slice(-30)} | body: ${body.slice(0, 200)}`);
        throw new Error(`HTTP ${httpCode}`);
      }
      return JSON.parse(body);
    } catch (e) {
      attempt++;
      console.warn(`WB fetch attempt ${attempt} failed: ${e.message}. Retry in ${500 * attempt}ms`);
      if (attempt > retries) throw e;
      await new Promise(r => setTimeout(r, 500 * attempt));
    }
  }
}

export function extractPriceRub(p) {
  if (!Array.isArray(p?.sizes) || p.sizes.length === 0) {
    console.warn(`extractPriceRub: no sizes for ${p?.id}`);
    return null;
  }

  let found = null;

  for (const s of p.sizes) {
    const pr = s?.price;
    if (!pr) continue;

    const cents = pr.product ?? pr.total ?? pr.basic;
    if (Number.isFinite(cents) && cents > 0) {
      found = cents;
      break;
    }
  }

  if (!found) {
    console.warn(`extractPriceRub: no price fields for ${p?.id}`);
    return null;
  }

  return Math.round(found / 100);
}

export async function fetchProductsWB(ids) {
  const map = new Map();
  if (!Array.isArray(ids) || ids.length === 0) return map;

  const chunks = [];
  for (let i = 0; i < ids.length; i += 50) {
    chunks.push(ids.slice(i, i + 50));
  }

  for (const chunk of chunks) {
    try {
      console.log(`WB: fetching chunk ${chunk.length} ids: ${chunk.slice(0, 3).join(", ")}...`);
      const json = await fetchJSON(buildCardUrl(chunk), {}, 3);

      const products = json?.data?.products ?? json?.products ?? [];
      console.log(`WB: got ${products.length} products from chunk`);

      for (const p of products) {
        const id = p?.id;
        if (!id) continue;
        const price = extractPriceRub(p);
        const title = p?.name || p?.entity || "";
        if (price !== null) map.set(String(id), { price, title });
      }

      for (const id of chunk) {
        if (!map.has(String(id))) console.warn(`WB: product missing in response: ${id}`);
      }
    } catch (e) {
      console.error("fetchProductsWB chunk error:", e?.message || e);
    }
    await new Promise(r => setTimeout(r, 1000));
  }

  console.log(`WB: total ${map.size} products fetched`);
  return map;
}

export async function fetchProductWB(id) {
  const m = await fetchProductsWB([id]);
  return m.get(String(id)) ?? { price: null, title: "" };
}

export function usesWbCookies() { return false; }
export async function forceRefreshWBCookies() { return null; }
