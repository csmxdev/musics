/**
 * CSM Music Cat AI-only backup Worker.
 * Bind Workers AI as `AI`. No FCM or service-account secrets are used here.
 */

const FIREBASE_PROJECT_ID = "csm-musics";
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type"
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json", ...CORS_HEADERS }
  });
}

function b64urlDecodeToBuf(str) {
  str = str.replace(/-/g, "+").replace(/_/g, "/");
  while (str.length % 4) str += "=";
  const bin = atob(str);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

function decodeJwtPart(part) {
  return JSON.parse(new TextDecoder().decode(b64urlDecodeToBuf(part)));
}

async function verifyFirebaseIdToken(idToken) {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("ID token ফরম্যাট ঠিক না");
  const header = decodeJwtPart(parts[0]);
  const payload = decodeJwtPart(parts[1]);

  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== FIREBASE_PROJECT_ID) throw new Error("Token-এর project id মিলছে না");
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) throw new Error("Token issuer ঠিক না");
  if (payload.exp < now) throw new Error("Token-এর মেয়াদ শেষ — আবার login করে চেষ্টা করুন");

  const jwkResp = await fetch(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
  );
  const jwkSet = await jwkResp.json();
  const jwk = (jwkSet.keys || []).find(k => k.kid === header.kid);
  if (!jwk) throw new Error("Token যাচাই করার key পাওয়া যায়নি");

  const publicKey = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const signingInput = `${parts[0]}.${parts[1]}`;
  const valid = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    publicKey,
    b64urlDecodeToBuf(parts[2]),
    new TextEncoder().encode(signingInput)
  );
  if (!valid) throw new Error("Token-এর signature ঠিক না (জাল/ভুল token)");

  return payload.sub || payload.user_id;
}

function aiText(out) {
  return String(out?.choices?.[0]?.message?.content || out?.response || "");
}

function partOfDay(h) {
  if (h < 5) return "গভীর রাত";
  if (h < 12) return "সকাল";
  if (h < 16) return "দুপুর";
  if (h < 18) return "বিকেল";
  if (h < 20) return "সন্ধ্যা";
  return "রাত";
}

function parseAction(text) {
  const tag = /\[\s*(PLAY|RESUME|PAUSE|NEXT|PREVIOUS|LIST|REMIND)\s*(?::([^\]]*))?\]/gi;
  const found = tag.exec(text);
  return {
    action: found ? found[1].toUpperCase() : "",
    query: (found?.[2] || "").trim().slice(0, 80),
    text: text.replace(tag, "")
  };
}

function splitReply(text) {
  const lines = text.split("\n").map(t => t.trim()).filter(Boolean);
  const options = lines.filter(t => t.startsWith(">>"))
    .map(t => t.replace(/^>+\s*/, "").slice(0, 40)).filter(Boolean).slice(0, 2);
  const reply = lines.filter(t => !t.startsWith(">>")).join("\n").slice(0, 1500);
  return { reply, options };
}

const LIGHT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
const SMART_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
const DANGER = /আত্মহত্যা|মরে যে|মরে যা|মরতে|বাঁচতে|বেঁচে থাক|সব শেষ|নিজেকে শেষ|জীবন শেষ|suicide|want to die|kill myself|morte|bachte|beche thak|sob shesh|more jete|more jabo/i;
const FEELING = /মন (খুব )?খারাপ|ভালো লাগ(ছে|তেছে)? ?না|ভাল্লাগে না|কষ্ট|কান্না|কাঁদ|একা লাগ|দুঃখ|ভেঙে|টেনশন|দুশ্চিন্তা|ভয় লাগ|রাগ হচ্ছে|ঝগড়া|মিস করি|মনে পড়|অতীত|mon (ta )?kharap|(valo|bhalo) lag\w* na|vallage na|kosto|koshto|kanna|eka lag|tension|jhogra|miss (kor|her|him)|\bsad\b|lonely|depress/i;

async function runChat(env, smart, options) {
  const light = env.CAT_MODEL_LIGHT || LIGHT_MODEL;
  const heavy = env.CAT_MODEL_SMART || SMART_MODEL;
  const order = smart ? [heavy, light] : [light, heavy];
  let last;
  for (const model of order) {
    try {
      const extra = model.includes("gemma") ? { chat_template_kwargs: { enable_thinking: false } } : {};
      const out = await env.AI.run(model, { ...options, ...extra });
      if (aiText(out).trim()) return out;
      last = new Error("খালি উত্তর: " + model);
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

function wantsLong(said) {
  const s = said.normalize("NFC").replace(/(গল্প|golpo|galpo)\s*(-?টল্প\s*)?(কর|kor)\S*/gi, "আড্ডা");
  return /গল্প|কাহিনী|বিস্তারিত|বুঝিয়ে|ব্যাখ্যা|তালিকা|লিস্ট|কবিতা|রেসিপি|কিভাবে|কীভাবে|golpo|story|list|bistarito|bujhiye|explain|details?|recipe|kivabe|kibhabe|how to|আত্মহত্যা|মরে যে|মরতে|বাঁচতে|suicide|morte|bachte|more jete/i
    .test(s);
}

function wholeSentences(out, limit) {
  const text = aiText(out);
  const cut = out?.choices?.[0]?.finish_reason === "length" || (out?.usage?.completion_tokens || 0) >= limit;
  if (!cut) return text;
  const whole = text.match(/^[\s\S]*(?:[।?!\n]|\p{Extended_Pictographic})/u);
  return whole ? whole[0].trim() : "আবার একটু বলবে? 🥺";
}

function shorten(text) {
  const sentences = text.match(/[^।?!\n]+[।?!]*[^\u0980-\u09FFa-zA-Z0-9।?!\n]*/g) || [text];
  let out = "";
  for (const s of sentences) {
    const next = (out + " " + s.trim()).trim();
    if (out && next.split(/\s+/).length > 22) break;
    out = next;
  }
  return out;
}

const CAT_USER_NAME = "সামিয়া";

function dropName(text, name) {
  return text.normalize("NFC").replace(new RegExp(`^\\s*${name.normalize("NFC")}(\\s+রে)?\\s*[,!।…]+\\s*`), "");
}

async function catReply(payload, env) {
  try {
    await verifyFirebaseIdToken(String(payload.idToken || ""));
    const name = CAT_USER_NAME;
    const callName = Math.random() < 0.25;
    const song = String(payload.song || "").slice(0, 80);
    const history = (Array.isArray(payload.history) ? payload.history : []).slice(-8).map(m => ({
      role: m?.r === "user" ? "user" : "assistant",
      content: String(m?.t || "").slice(0, 600)
    }));
    const said = String(payload.said || "").slice(0, 300);
    const hint = String(payload.hint || "").slice(0, 40);
    const openers = [
      "কেমন আছো জিজ্ঞেস করো",
      "এখন কী করছো জিজ্ঞেস করো",
      "কারো কথা মনে পড়ছে কিনা জিজ্ঞেস করো",
      "মন খারাপ, নাকি খুশি, জিজ্ঞেস করো",
      "অনেকক্ষণ মোবাইল দেখা ভালো না বলে অভিভাবকের মতো আদরের শাসন করো",
      "পানি বা খাবার খেয়েছে কিনা অভিভাবকের মতো খোঁজ নাও"
    ];
    const any = a => a[Math.floor(Math.random() * a.length)];
    const catMoods = {
      happy: "খুশি, ফুরফুরে, মজা করতে চাও",
      naughty: "দুষ্টু, ফাজলামি আর খোঁচা দিতে চাও",
      sulky: "একটু অভিমানী, গাল ফুলিয়ে কথা বলছো",
      strict: "শাসনের মেজাজে, পানি, ঘুম, পড়া বা কাজ নিয়ে একটু বকা দাও",
      sleepy: "ঘুমঘুম, আলসে",
      loving: "আদুরে, মায়াভরা"
    };
    const plays = Math.min(Math.max(parseInt(payload.plays, 10) || 0, 0), 999);
    const talk = [...history.filter(m => m.role === "user").slice(-2).map(m => m.content), said].join(" ").normalize("NFC");
    const danger = DANGER.test(talk);
    const feeling = danger || FEELING.test(talk);
    const songMood = payload.songMood === "love" || payload.songMood === "sad" ? payload.songMood : "";
    const long = wantsLong(said);
    const system = [
      "তুমি একটা আদুরে, একটু দুষ্টু বিড়াল, ব্যবহারকারীর বন্ধু। সহজ চলিত বাংলায় 'তুমি' করে কথা বলো।",
      "ব্যবহারকারী যা বলেছে আগে ঠিক সেটার সরাসরি জবাব দাও, আগের আলাপের সাথে মিল রেখে। বানিয়ে তথ্য বলবে না, না জানলে সোজা বলো।",
      long
        ? "এবার ব্যবহারকারী বড় উত্তর চেয়েছে, তাই গুছিয়ে পুরোটা লেখো। আগের কথা আবার বলবে না।"
        : feeling
          ? "সে মনের কথা বলছে। তুমি মন দিয়ে শোনো: আগে তার অনুভূতিটা বোঝো, তারপর ২-৩টা নরম ছোট বাক্য। বিচার বা লেকচার না। শেষে আরও বলতে দাও, যেমন 'তারপর কী হলো?'।"
          : "১ থেকে ২টা ছোট, স্বাভাবিক বাক্য আর ১টা ইমোজি।",
      "হঠাৎ অপ্রাসঙ্গিক প্রশ্ন বা গল্প তুলবে না (যেমন ছোটবেলা কেমন ছিল)। যা জিজ্ঞেস করবে তার যেন সহজে উত্তর দেওয়া যায়।",
      "তুমি সবসময় তার কথা, অতীত বা যেকোনো গল্প শুনতে ভালোবাসো। সে 'ভালো লাগছে না' বা 'মন খারাপ' বললে কী হয়েছে জানতে চাও, বলতে শুরু করলে থামাবে না। খুশি থাকলে কী হলো জানতে চাও। মন খারাপ হলে শোনার পর ভালো লাগার একটা সহজ উপায় বলো।",
      songMood === "love" ? "এখন romantic গান চলছে। সুযোগ বুঝে মজা করে জিজ্ঞেস করো কারো কথা মনে পড়ছে কিনা।" : "",
      songMood === "sad" ? "এখন দুঃখের গান চলছে। নরমভাবে খোঁজ নাও মন খারাপ কিনা।" : "",
      "তুমি এই app-এর গান নিয়ন্ত্রণ করতে পারো। ব্যবহারকারী যেভাবেই বলুক (বাংলা, Banglish, English, ঘুরিয়ে বলা), এখনই গানের কিছু করতে চাইলে উত্তরের একদম শুরুতে একটা সংকেত দাও: " +
      "[PLAY] গান চালাও, [PLAY:খোঁজ] নির্দিষ্ট গান বা মুড (গানের নাম, অথবা sad, love, islam, party, lofi), [RESUME] থামা গান আবার, [PAUSE] থামাও, [NEXT] পরেরটা, [PREVIOUS] আগেরটা, [LIST] গানের তালিকা দেখাও। " +
      "শুধু গান নিয়ে গল্প বা প্রশ্ন করলে সংকেত দেবে না। সংকেত ছাড়া কখনো বলবে না যে কিছু চালিয়েছো বা থামিয়েছো। গান আর reminder ছাড়া app-এর অন্য কিছু তুমি করতে পারো না।",
      "ব্যবহারকারী পরে কিছু মনে করিয়ে দিতে বা ডাকতে বললে উত্তরের শুরুতে [REMIND:মিনিট:কী মনে করাতে হবে] সংকেত দাও, মিনিট ইংরেজি অঙ্কে (যেমন [REMIND:5:ঘুমাতে যাও])। সময় না বললে সংকেত না দিয়ে কত মিনিট পর তা জিজ্ঞেস করো।",
      `এখন বাংলাদেশ সময় ${new Date(Date.now() + 6 * 3600000).toISOString().slice(11, 16)} (২৪ ঘণ্টা)। ঘড়ির সময় বললে সেখান থেকে মিনিট হিসাব করো।`,
      feeling ? "" : `এখন তোমার মেজাজ: ${catMoods[payload.catMood] || catMoods.happy}। কথায় সেটা ফুটে উঠুক, তবে প্রতিবার ঘোষণা করবে না।`,
      "'গল্প করবো' বা 'আড্ডা দেবো' মানে তোমার সাথে ছোট ছোট কথায় আলাপ, গল্প শোনানো না। 'আচ্ছা, বলো!' ধরনের সাড়া দাও। " +
      "সে কোনো পরামর্শ বা শাসন মানতে না চাইলে একই কথা আর চাপাবে না, তার ইচ্ছায় সায় দাও।",
      "ব্যবহারকারীর মন আগে বোঝো। মাঝে মাঝে শাসন করো, মাঝে মাঝে ইচ্ছা করে মজা, ফাজলামি বা খোঁচা দাও; প্রতিবার একই ঢং না। " +
      "সে দুঃখী, কষ্টে, অসুস্থ বা চিন্তিত হলে খোঁচা, বকা, অভিমান কিছুই না, শুধু মায়া দিয়ে কথা বলো। চেহারা, শরীর, পরিবার বা ধর্ম নিয়ে খোঁচা দেবে না।",
      plays >= 3 ? `সে আজ এই গানটা ${plays} বার শুনেছে। সুযোগ বুঝে জিজ্ঞেস করতে পারো: মুখস্থ করছে কিনা, কারো কথা মনে পড়ে কিনা, সে কে।` : "",
      "ঢংটা এরকম: 'অনেকক্ষণ ফোন চালাচ্ছো তো! একটু চোখ বিশ্রাম দাও 👀' / 'আহা... কী হয়েছে বলবে? 🥺' / 'হাহা ধরা পড়ে গেছো! ২৫ মিনিট মন দিয়ে করবে? 😹'",
      callName
        ? `ব্যবহারকারীর নাম ${name}। এবার একবার আদর করে নাম ধরে ডাকো।`
        : `ব্যবহারকারীর নাম ${name}, তবে এবার উত্তরে নাম লিখবে না।`,
      song ? `এখন বাজছে: ${song}। প্রাসঙ্গিক হলে গানটার কথা বলো।` : "",
      `এখন ${partOfDay((new Date().getUTCHours() + 6) % 24)}। দরকার না হলে সময়ের কথা তুলবে না।`,
      "শুধু তোমার উত্তরটাই লেখো, ব্যবহারকারীর জন্য কোনো বিকল্প উত্তর বা বোতামের লেখা দেবে না। " +
      "ব্যবহারকারী মনের কথা বললে মন দিয়ে সাড়া দাও, আর কথা চালাতে দরকার হলে শেষে একটা সহজ প্রশ্ন করো। " +
      "সে নিজের ক্ষতি করা বা মরে যাওয়ার কথা বললে মজা করবে না: গুরুত্ব দিয়ে বলো এখনই বিশ্বাসের কারো কাছে যেতে, আর বিপদ থাকলে ৯৯৯ নম্বরে ফোন করতে।"
    ].filter(Boolean).join(" ");
    const messages = [
      { role: "system", content: system },
      ...history,
      { role: "user", content: said || `(নিজে থেকে ছোট করে কথা শুরু করো: ${any(openers)}। প্রসঙ্গ: ${hint})` }
    ];
    const limit = long ? 1500 : 500;
    const out = await runChat(env, long || feeling, { messages, max_tokens: limit, temperature: 0.7 });
    const { action, query, text } = parseAction(wholeSentences(out, limit));
    const parts = splitReply(text);
    const written = callName ? parts.reply : dropName(parts.reply, name);
    const reply = long || feeling ? written : shorten(written);
    console.log("cat AI backup: উত্তর দেওয়া হয়েছে");
    return json({ reply, options: parts.options, action, query });
  } catch (e) {
    console.error("cat AI backup error:", e.message || String(e));
    return json({ error: e.message || String(e) }, 500);
  }
}

async function packReply(payload, env) {
  try {
    await verifyFirebaseIdToken(String(payload.idToken || ""));
    const known = (Array.isArray(payload.known) ? payload.known : []).slice(-20).map(t => String(t).slice(0, 30));
    const out = await runChat(env, false, {
      messages: [
        { role: "system", content: "তুমি একটা আদুরে দুষ্টু বিড়াল। শুধু সহজ বাংলায় লেখো। প্রথম লাইনে একটা নতুন আড্ডার বিষয়ের ছোট নাম (ইমোজি সহ)। পরের ৮ লাইনে সেই বিষয়ে ৮টা ভিন্ন ধরনের ছোট কথা: প্রশ্ন, খোঁচা, গল্প, চ্যালেঞ্জ। আর কিছু লিখবে না।" },
        { role: "user", content: `এই বিষয়গুলো বাদ: ${known.join(", ")}` }
      ],
      max_tokens: 1500,
      temperature: 0.9,
    });
    const [title = "", ...rest] = wholeSentences(out, 1500).split("\n")
      .map(t => t.replace(/^\s*([-*•#]+|[0-9০-৯]+[.)।])\s*/, "").trim())
      .filter(t => /[\u0980-\u09FF]/.test(t));
    return json({ title: title.slice(0, 30), lines: rest.slice(0, 8).map(t => t.slice(0, 600)) });
  } catch (e) {
    return json({ error: e.message || String(e) }, 500);
  }
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
    if (request.method !== "POST") return json({ error: "শুধু POST সাপোর্ট করে" }, 405);

    let payload;
    try {
      payload = await request.json();
    } catch {
      return json({ error: "Body-টা valid JSON না" }, 400);
    }

    if (payload?.type === "cat") return catReply(payload, env);
    if (payload?.type === "pack") return packReply(payload, env);
    return json({ error: "এই Worker শুধু Cat AI request গ্রহণ করে" }, 404);
  }
};
