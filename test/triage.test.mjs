import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server.mjs";

let server;
let base;

before(async () => {
  server = createApp();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function triage(body, raw = false) {
  const response = await fetch(`${base}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: raw ? body : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

const MANUAL = { status: "manual_review", topic: null, draft: null };

describe("ввод", () => {
  for (const [name, body, raw] of [
    ["пустая строка", { text: "" }],
    ["только пробелы", { text: "   \n" }],
    ["нет поля text", {}],
    ["text не строка", { text: 42 }],
    ["битый JSON", "{not json", true],
    ["null вместо объекта", "null", true],
  ]) {
    test(`${name} → 400 invalid_input`, async () => {
      const r = await triage(body, raw);
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { status: "invalid_input" });
    });
  }
});

describe("успех", () => {
  test("доставка → ready, тема и непустой черновик", async () => {
    const r = await triage({ text: "Когда будет доставка заказа?" });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "ready");
    assert.equal(r.body.topic, "delivery");
    assert.ok(r.body.draft.trim().length > 0);
  });

  test("цена → pricing", async () => {
    const r = await triage({ text: "Какая стоимость подписки?" });
    assert.equal(r.body.topic, "pricing");
  });
});

describe("сбой модели → manual_review", () => {
  test("таймаут: ответ не дольше лимита 300 мс (+ запас)", async () => {
    const started = Date.now();
    const r = await triage({ text: "Где мой заказ? [timeout]" });
    const elapsed = Date.now() - started;
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, MANUAL);
    assert.ok(elapsed < 800, `ждали ${elapsed} мс, имитатор отвечает за 1200`);
  });

  for (const tag of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
    test(`${tag} → 200 manual_review без темы и черновика`, async () => {
      const r = await triage({ text: `Вопрос по доставке ${tag}` });
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, MANUAL);
    });
  }
});

describe("модель игнорирует отмену", () => {
  test("всё равно отвечаем по таймауту", async () => {
    const app = createApp({ classify: () => new Promise(() => {}), timeoutMs: 50 });
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${app.address().port}/api/triage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "любая заявка" }),
      });
      assert.deepEqual(await response.json(), MANUAL);
    } finally {
      await new Promise((resolve) => app.close(resolve));
    }
  });
});
