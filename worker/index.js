const APP_URL = "https://mensori-dev.github.io/chkt/";
const API = "https://api.telegram.org/bot";

const WELCOME =
  "Это расписание пар ЧКТ без PDF.\n\n" +
  "Группу выбираешь один раз, дальше приложение сразу показывает, что идёт сейчас, сколько осталось и вся неделя.\n\n" +
  "Жми кнопку ниже ↓";

async function tg(env, method, body) {
  const r = await fetch(`${API}${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}

async function setup(env, origin) {
  const out = {};
  out.name = await tg(env, "setMyName", { name: "Расписание ЧКТ" });
  out.short = await tg(env, "setMyShortDescription", {
    short_description: "Пары Чебоксарского кооперативного техникума на сегодня и неделю.",
  });
  out.desc = await tg(env, "setMyDescription", {
    description:
      "Расписание занятий ЧКТ без PDF. Выбери группу один раз: покажем, что идёт сейчас, сколько осталось, что дальше и вся неделя. Данные с официального сайта техникума.",
  });
  out.commands = await tg(env, "setMyCommands", {
    commands: [{ command: "start", description: "Открыть расписание" }],
  });
  out.menu = await tg(env, "setChatMenuButton", {
    menu_button: { type: "web_app", text: "Расписание", web_app: { url: APP_URL } },
  });
  out.webhook = await tg(env, "setWebhook", {
    url: origin + "/",
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message"],
  });
  out.webhookInfo = await tg(env, "getWebhookInfo", {});
  try {
    const img = await fetch(`${APP_URL}avatar.jpg?t=${Date.now()}`);
    if (img.ok) {
      const form = new FormData();
      form.append("photo", JSON.stringify({ type: "static", photo: "attach://avatar" }));
      form.append("avatar", new Blob([await img.arrayBuffer()], { type: "image/jpeg" }), "avatar.jpg");
      const r = await fetch(`${API}${env.BOT_TOKEN}/setMyProfilePhoto`, { method: "POST", body: form });
      out.photo = await r.json();
    } else {
      out.photo = { ok: false, error: "avatar fetch " + img.status };
    }
  } catch (e) {
    out.photo = { ok: false, error: String(e) };
  }
  return out;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      return new Response(JSON.stringify(await setup(env, url.origin)), {
        headers: { "content-type": "application/json" },
      });
    }

    if (req.method !== "POST") return new Response("ok");

    const secret = req.headers.get("x-telegram-bot-api-secret-token");
    if (secret !== env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });

    let update;
    try {
      update = await req.json();
    } catch (e) {
      return new Response("ok");
    }

    const msg = update.message || update.edited_message;
    if (!msg || !msg.chat || !msg.text) return new Response("ok");

    await tg(env, "sendMessage", {
      chat_id: msg.chat.id,
      text: WELCOME,
      reply_markup: {
        inline_keyboard: [[{ text: "Открыть расписание", web_app: { url: APP_URL } }]],
      },
    });
    return new Response("ok");
  },
};
