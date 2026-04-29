import fs from "fs/promises";
import { DB_PATH } from "./config.js";

let DB = { users: {}, webAuthTokens: {}, imageCache: {}, wbCookies: null };
let loaded = false;
let writing = false;
const writeQueue = [];

export async function loadDB() {
  if (loaded) return DB;
  try { DB = JSON.parse(await fs.readFile(DB_PATH, "utf-8")); }
  catch { DB = { users: {}, webAuthTokens: {}, imageCache: {}, wbCookies: null }; await saveDB(); }
  // Backward-compat for old DBs without new fields
  if (!DB.users) DB.users = {};
  if (!DB.webAuthTokens) DB.webAuthTokens = {};
  if (!DB.imageCache) DB.imageCache = {};
  if (!("wbCookies" in DB)) DB.wbCookies = null;
  loaded = true;
  return DB;
}

export async function saveDB() {
  writeQueue.push(JSON.stringify(DB, null, 2));
  if (writing) return;
  writing = true;
  while (writeQueue.length) {
    const data = writeQueue.pop();
    try { await fs.writeFile(DB_PATH, data, "utf-8"); }
    catch (e) { console.error("saveDB error:", e?.message || e); }
  }
  writing = false;
}

export function getDB() { return DB; }

export function getUserRec(userId) {
  const id = String(userId);
  if (!DB.users[id]) DB.users[id] = {
    items: [],
    lastKbMsgId: null,
    lastListMsgId: null,
    listState: { page: 1 },
    extraSlots: 0, // purchased slots in addition to FREE_SLOTS
    purchases: [], // { id, title, slots, stars, at, payload }
    // profile
    username: null,
    firstName: null,
    lastName: null,
    avatarFileId: null,
    createdAt: null,
    lastSeenAt: null,
  };
  return DB.users[id];
}
