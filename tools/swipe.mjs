// Жест по странице через CDP: node tools/swipe.mjs <url> <dx> [dy] [x] [y] [w] [h]
const [url, dx = "0", dy = "0", x = "195", y = "420", w = "390", h = "844"] = process.argv.slice(2);
const PORT = process.env.CDP_PORT || 9222;
const base = `http://127.0.0.1:${PORT}`;

const tab = await (await fetch(`${base}/json/new?${encodeURIComponent(url)}`, { method: "PUT" })).json();
const ws = new WebSocket(tab.webSocketDebuggerUrl);
let id = 0;
const waiters = new Map();
const errors = [];
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiters.has(m.id)) {
    const w2 = waiters.get(m.id);
    waiters.delete(m.id);
    m.error ? w2.reject(new Error(m.error.message)) : w2.resolve(m.result);
  }
  if (m.method === "Runtime.exceptionThrown") {
    errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  }
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const mid = ++id;
  waiters.set(mid, { resolve, reject });
  ws.send(JSON.stringify({ id: mid, method, params }));
  setTimeout(() => { if (waiters.has(mid)) { waiters.delete(mid); reject(new Error(method + " timeout")); } }, 20000);
});
await new Promise((r) => ws.addEventListener("open", r));
await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: +w, height: +h, deviceScaleFactor: 2, mobile: true });
await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
await send("Page.navigate", { url });
await new Promise((r) => setTimeout(r, 2600));
await send("Page.bringToFront").catch(() => {});

const state = async () => {
  const r = await send("Runtime.evaluate", {
    expression: "JSON.stringify({sl:Math.round(document.getElementById('main').scrollLeft),st:Math.round(((document.querySelector('.page:not([inert])'))||{scrollTop:0}).scrollTop),tab:(document.querySelector('.tab.is-on')||{dataset:{}}).dataset.screen,inert:Array.from(document.querySelectorAll('.page')).map(p=>p.inert)})",
    returnByValue: true,
  });
  return JSON.parse(r.result.value);
};

const before = await state();
const sx = +x, sy = +y;
await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: sx, y: sy, id: 0 }] });
const STEPS = 10;
for (let i = 1; i <= STEPS; i++) {
  await new Promise((r) => setTimeout(r, 16));
  await send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x: sx + (+dx * i) / STEPS, y: sy + (+dy * i) / STEPS, id: 0 }],
  });
}
await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
await new Promise((r) => setTimeout(r, 1300));
const after = await state();
console.log(JSON.stringify({ dx: +dx, before, after, errors }, null, 1));
await fetch(`${base}/json/close/${tab.id}`);
ws.close();
