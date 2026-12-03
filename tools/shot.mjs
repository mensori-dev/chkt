// Скриншот страницы через CDP: node tools/shot.mjs <url> <out.png> [ширина] [высота] [dark]
import fs from "node:fs";

const [url, out, w = "390", h = "844", mode = "light", js = ""] = process.argv.slice(2);
if (!url || !out) {
  console.error("usage: node tools/shot.mjs <url> <out.png> [w] [h] [dark]");
  process.exit(2);
}

const PORT = process.env.CDP_PORT || 9222;
const base = `http://127.0.0.1:${PORT}`;

const tab = await (await fetch(`${base}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
let id = 0;
const waiters = new Map();
const errors = [];
let loaded = false;

ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && waiters.has(msg.id)) {
    const { resolve, reject } = waiters.get(msg.id);
    waiters.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    return;
  }
  if (msg.method === "Runtime.exceptionThrown") {
    errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
  }
  if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
    errors.push(msg.params.entry.text);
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
await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", {
  width: Number(w), height: Number(h), deviceScaleFactor: 2, mobile: true,
});
await send("Emulation.setEmulatedMedia", {
  features: [{ name: "prefers-color-scheme", value: mode === "dark" ? "dark" : "light" }],
});
await send("Page.navigate", { url });
for (let i = 0; i < 40 && !loaded; i++) await new Promise((r) => setTimeout(r, 100));
await new Promise((r) => setTimeout(r, 1200));

if (js) {
  await send("Runtime.evaluate", { expression: js, awaitPromise: true });
  await new Promise((r) => setTimeout(r, 500));
}

const shot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
fs.writeFileSync(out, Buffer.from(shot.data, "base64"));

const info = await send("Runtime.evaluate", {
  expression: `JSON.stringify({ errors: window.__err || null, title: document.title, h: document.documentElement.scrollHeight, w: document.documentElement.clientWidth, sw: document.documentElement.scrollWidth, groups: document.querySelectorAll('.grp').length })`,
  returnByValue: true,
});
console.log(info.result.value);
if (errors.length) console.log("console errors:", JSON.stringify(errors.slice(0, 5)));
await fetch(`${base}/json/close/${tab.id}`);
ws.close();
