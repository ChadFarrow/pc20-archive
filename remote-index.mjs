/**
 * remote-index.mjs
 *
 * Lists the PC20-* files on the show's file server, for sync-nas.mjs, the feed builder and
 * transcribe.mjs.
 *
 * The files moved from mp3s.nashownotes.com to files.curry.com in November
 * 2026. The old host now lists only No Agenda files and redirects each PC20-*
 * file (302) to the new one.
 *
 * Plain Node, no dependencies: launchd runs it with no `npm install`.
 */

import { USER_AGENT } from "./user-agent.mjs";

export const INDEX_URL = "https://files.curry.com/";

const SERVER_ZONE = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Paris",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

// The wall clock in the server's zone at `ms`, as if it were UTC.
function wallClock(ms) {
  const p = Object.fromEntries(SERVER_ZONE.formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
}

// "2026-11-13 21:32" in the index is European local time (UTC+1, or +2 in
// summer): the same file's Last-Modified header says 20:32 GMT. Tries +2 first,
// so a time that happens twice in October gives the earlier one.
export function serverTime(text) {
  const wall = Date.parse(`${text.replace(" ", "T")}Z`);
  const summer = wall - 2 * 3_600_000;
  return new Date(wallClock(summer) === wall ? summer : wall - 3_600_000);
}

// Apache rows: <a href="PC20-...">PC20-...</a>   2026-11-13 21:32  138K
export function parseIndex(html) {
  const out = new Map();
  for (const m of html.matchAll(/<a href="(PC20-[^"?\/]+)">[^<]*<\/a>\s+(\d{4}-\d\d-\d\d \d\d:\d\d)\s/g)) {
    const filename = decodeURIComponent(m[1]);
    if (!out.has(filename)) out.set(filename, serverTime(m[2]));
  }
  return out;
}

// Status, content type, size and title: enough to tell a block or an error
// page from a new page layout.
function describe(res, body) {
  const title = body.match(/<title>([^<]*)/i)?.[1].trim().slice(0, 80);
  return [
    `HTTP ${res.status}`,
    res.headers.get("content-type") ?? "no content type",
    `${Buffer.byteLength(body)} bytes`,
    ...(title ? [`title "${title}"`] : []),
  ].join(", ");
}

export async function listRemote(fetchFn = fetch) {
  const res = await fetchFn(INDEX_URL, { headers: { "User-Agent": USER_AGENT } });
  const body = await res.text();
  if (!res.ok) throw new Error(`index ${INDEX_URL}: ${describe(res, body)}`);
  const files = parseIndex(body);
  if (files.size === 0) throw new Error(`index ${INDEX_URL}: no PC20-* files in the answer (${describe(res, body)})`);
  return files;
}
