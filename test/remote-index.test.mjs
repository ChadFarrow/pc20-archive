import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { INDEX_URL, listRemote, parseIndex, serverTime } from "../remote-index.mjs";
import { USER_AGENT } from "../user-agent.mjs";

// Trimmed copies of the two live pages, saved 2026-12-22.
const page = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const curry = page("files-curry-index.html");
const nashow = page("mp3s-nashownotes-index.html");

const answer = (body, init) => async () => new Response(body, init);
const html = { headers: { "content-type": "text/html" } };

test("parses the files.curry.com index: PC20-* files only", () => {
  const files = parseIndex(curry);
  assert.equal(files.size, 18);
  assert.ok([...files.keys()].every((f) => f.startsWith("PC20-")));
  assert.ok(files.has("PC20-280-2026-12-11-Final.mp3"));
  assert.ok(files.has("PC20-2025-06-06-Final.mp3"));
  assert.ok(files.has("PC20-87-2024-08-02-Final.mp3.filepart"));
});

// Read as UTC, these dates are 1-2 h newer than the copies on the NAS, and the
// sync downloads 57 unchanged files again. 20:32 is that file's Last-Modified.
test("index dates are European local time, not UTC", () => {
  const files = parseIndex(curry);
  assert.equal(files.get("PC20-260-2026-05-15-Final.mp3").toISOString(), "2026-05-15T19:31:00.000Z");
  assert.equal(files.get("PC20-278-Captions.srt").toISOString(), "2026-11-13T20:32:00.000Z");
});

test("serverTime around the clock changes", () => {
  assert.equal(serverTime("2026-03-29 01:59").toISOString(), "2026-03-29T00:59:00.000Z");
  assert.equal(serverTime("2026-03-29 03:00").toISOString(), "2026-03-29T01:00:00.000Z");
  // 02:30 happens twice: the earlier one, so an unchanged file never looks newer.
  assert.equal(serverTime("2026-10-25 02:30").toISOString(), "2026-10-25T00:30:00.000Z");
  assert.equal(serverTime("2026-10-25 03:00").toISOString(), "2026-10-25T02:00:00.000Z");
});

test("listRemote asks the index with the repo's User-Agent", async () => {
  const calls = [];
  const files = await listRemote(async (url, init) => {
    calls.push([url, init.headers["User-Agent"]]);
    return new Response(curry, html);
  });
  assert.equal(files.size, 18);
  assert.deepEqual(calls, [[INDEX_URL, USER_AGENT]]);
});

test("a page with no PC20-* files: the error says what came back", async () => {
  const size = Buffer.byteLength(nashow);
  await assert.rejects(listRemote(answer(nashow, html)), (e) => {
    assert.match(e.message, /no PC20-\* files/);
    assert.match(e.message, /HTTP 200, text\/html, /);
    assert.ok(e.message.includes(`${size} bytes`), e.message);
    assert.ok(e.message.includes("No Agenda Show - episodes"), e.message);
    return true;
  });
});

test("a block: the error has the status, the type and the size", async () => {
  const res = answer("<title>403 Forbidden</title>", { status: 403, ...html });
  await assert.rejects(listRemote(res), /HTTP 403, text\/html, 28 bytes, title "403 Forbidden"/);
});

test("an empty answer with no content type", async () => {
  await assert.rejects(listRemote(answer(null, { status: 503 })), /HTTP 503, no content type, 0 bytes/);
});
