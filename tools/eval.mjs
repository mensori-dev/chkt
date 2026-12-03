// Выполнить JS на странице через CDP и напечатать результат.
// node tools/eval.mjs <url> "<expression>" [ms]
const [url, expr, wait = "1500"] = process.argv.slice(2);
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
    const w = waiters.get(m.id); waiters.delete(m.id);
    m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
  }
  if (m.method === "Runtime.exceptionThrown") {
    errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  }
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error") errors.push(m.params.entry.text);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const mid = ++id;
  waiters.set(mid, { resolve, reject });
  ws.send(JSON.stringify({ id: mid, method, params }));
  setTimeout(() => { if (waiters.has(mid)) { waiters.delete(mid); reject(new Error(method + " timeout")); } }, 15000);
});
await new Promise((r) => ws.addEventListener("open", r));
await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
await send("Page.navigate", { url });
await new Promise((r) => setTimeout(r, Number(wait)));
for (let i = 0; i < 30; i++) {
  const r = await send("Runtime.evaluate", { expression: "location.href", returnByValue: true });
  if (r.result.value && r.result.value !== "about:blank" && r.result.value.startsWith("http")) break;
  await new Promise((r2) => setTimeout(r2, 200));
}
const res = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
console.log(JSON.stringify(res.result.value ?? res.result.description ?? null, null, 1));
if (errors.length) console.log("errors:", JSON.stringify(errors.slice(0, 6), null, 1));
await fetch(`${base}/json/close/${tab.id}`);
ws.close();
