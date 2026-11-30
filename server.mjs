import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { classify as mockClassify } from "./mock-ai.mjs";

const TOPICS = new Set(["delivery", "pricing", "other"]);
export const MODEL_TIMEOUT_MS = 300;
const MANUAL = { status: "manual_review", topic: null, draft: null };

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

/** Тело запроса → непустая строка `text` или null (битый JSON, не строка, пусто). */
async function readText(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
  const text = body?.text;
  return typeof text === "string" && text.trim() !== "" ? text : null;
}

/** Ответ модели проверяем сами: HTTP-успех модели ещё не значит, что результат годен. */
export function parseModelOutput(raw) {
  let out;
  try {
    out = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!out || typeof out !== "object") return null;
  if (!TOPICS.has(out.topic)) return null;
  if (typeof out.draft !== "string" || out.draft.trim() === "") return null;
  return { topic: out.topic, draft: out.draft.trim() };
}

/** Модель с жёстким лимитом: отменяем запрос через signal и не ждём дольше лимита, даже если модель его игнорирует. */
async function callModel(classify, text, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("model timeout"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([classify(text, { signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createApp({ classify = mockClassify, timeoutMs = MODEL_TIMEOUT_MS } = {}) {
  async function handleTriage(request, response) {
    const text = await readText(request);
    if (text === null) return json(response, 400, { status: "invalid_input" });

    let result = null;
    try {
      result = parseModelOutput(await callModel(classify, text, timeoutMs));
    } catch (error) {
      console.warn(`triage: model failed: ${error.message}`);
    }
    if (!result) return json(response, 200, MANUAL);
    return json(response, 200, { status: "ready", ...result });
  }

  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createApp().listen(Number(process.env.PORT || 3000), "127.0.0.1");
}
