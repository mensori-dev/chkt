// Иконки приложения: node tools/icon.mjs
// Рисует tools/icon.html в точный размер и ждёт загрузки шрифта.
// Нужен Chrome с --remote-debugging-port=9222 и локальный сервер на 8137.
import fs from "node:fs";

const PORT = process.env.CDP_PORT || 9222;
const BASE = process.env.LOCAL_URL || "http://127.0.0.1:8137";
const base = `http://127.0.0.1:${PORT}`;

const targets = [
  { file: "icons/icon-192.png", size: 192, k: 1 },
  { file: "icons/icon-512.png", size: 512, k: 1 },
  { file: "icons/icon-maskable-512.png", size: 512, k: 0.78 },
  { file: "icons/apple-touch-icon-180.png", size: 180, k: 1 },
];

for (const t of targets) {
  const url = `${BASE}/tools/icon.html?s=${t.size}&k=${t.k}`;
  const tab = await (await fetch(`${base}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  let id = 0;
  const waiters = new Map();
  let loaded = false;

  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiters.has(msg.id)) {
      const { resolve, reject } = waiters.get(msg.id);
      waiters.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      return;
    }
    if (msg.method === "Page.loadEventFired") loaded = true;
  });

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      waiters.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
      setTimeout(() => {
        if (waiters.has(mid)) {
          waiters.delete(mid);
          reject(new Error(method + " timeout"));
        }
      }, 20000);
    });

  await new Promise((r) => ws.addEventListener("open", r));
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: t.size, height: t.size, deviceScaleFactor: 1, mobile: false,
  });
  await send("Page.navigate", { url });
  for (let i = 0; i < 60 && !loaded; i++) await new Promise((r) => setTimeout(r, 50));
  await send("Runtime.evaluate", {
    expression: "document.fonts.ready.then(() => true)", awaitPromise: true,
  });
  await new Promise((r) => setTimeout(r, 150));

  const shot = await send("Page.captureScreenshot", {
    format: "png", captureBeyondViewport: false,
  });
  fs.writeFileSync(t.file, Buffer.from(shot.data, "base64"));
  console.log(t.file, t.size + "px", fs.statSync(t.file).size + "b");

  await fetch(`${base}/json/close/${tab.id}`);
  ws.close();
}
