import crypto from "crypto";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`;
const PACKAGES = new Set(["starter", "pro", "enterprise"]);

// Demo in-memory store keyed by chatId (use Redis/DB in production)
const sessions = new Map();

function getSession(chatId) {
  const key = String(chatId);
  if (!sessions.has(key)) {
    sessions.set(key, {
      chatId: key,
      packageId: null,
      loginSubmitted: false,
      otpVerified: false,
      pendingAction: "SELECT_PACKAGE",
      updatedAt: Date.now(),
    });
  }
  return sessions.get(key);
}

// --- Core state transitions (compiled from the 5 routes) ---

function selectPackage(chatId, packageId) {
  if (!PACKAGES.has(packageId)) return { ok: false, error: "Invalid package" };
  const s = getSession(chatId);
  s.packageId = packageId;
  s.pendingAction = "LOGIN_REQUIRED";
  s.updatedAt = Date.now();
  return { ok: true, session: s };
}

function submitLogin(chatId, identifier, password) {
  if (!identifier || !password) return { ok: false, error: "Missing credentials" };
  const s = getSession(chatId);
  s.loginSubmitted = true;
  s.identifierRef = crypto
    .createHash("sha256")
    .update(String(identifier).trim().toLowerCase())
    .digest("hex")
    .slice(0, 12);
  s.pendingAction = "OTP_REQUIRED";
  s.updatedAt = Date.now();
  return { ok: true, session: s };
}

function submitOtp(chatId, otp) {
  const s = getSession(chatId);
  if (!s.loginSubmitted) return { ok: false, error: "Complete login first" };
  if (!/^\d{6}$/.test(String(otp))) return { ok: false, error: "OTP must be 6 digits" };
  if (otp !== "123456") return { ok: false, error: "Invalid OTP (demo code: 123456)" };
  s.otpVerified = true;
  s.pendingAction = null;
  s.updatedAt = Date.now();
  return { ok: true, session: s };
}

function checkStatus(chatId) {
  return getSession(chatId);
}

function clearAction(chatId) {
  const s = getSession(chatId);
  s.pendingAction = null;
  s.updatedAt = Date.now();
  return s;
}

// --- Telegram outbound helper ---

async function sendTelegramMessage(chatId, text, replyMarkup) {
  if (!BOT_TOKEN) return;
  await fetch(`${TELEGRAM_API}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    }),
  });
}

// --- Single webhook / API handler ---

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const update = req.body || {};

  // 1. Inline button callbacks (e.g., selecting a package)
  if (update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message?.chat?.id;
    const data = cq.data || "";

    if (data.startsWith("pkg:")) {
      const pkg = data.replace("pkg:", "");
      const result = selectPackage(chatId, pkg);
      await sendTelegramMessage(
        chatId,
        result.ok
          ? `Selected ${pkg}. Send login as:\n/login user@example.com secret`
          : result.error
      );
    }
    return res.status(200).json({ ok: true });
  }

  // 2. Standard messages / commands
  const msg = update.message;
  if (!msg?.text) return res.status(200).json({ ok: true });

  const chatId = msg.chat.id;
  const text = msg.text.trim();

  if (text === "/start" || text === "/packages") {
    await sendTelegramMessage(chatId, "Choose a package:", {
      inline_keyboard: [
        [
          { text: "Starter", callback_data: "pkg:starter" },
          { text: "Pro", callback_data: "pkg:pro" },
          { text: "Enterprise", callback_data: "pkg:enterprise" },
        ],
      ],
    });
  } else if (text.startsWith("/login ")) {
    const [, identifier, password] = text.split(/\s+/);
    const result = submitLogin(chatId, identifier, password);
    await sendTelegramMessage(
      chatId,
      result.ok ? "Login recorded. Send /otp 123456 to verify." : result.error
    );
  } else if (text.startsWith("/otp ")) {
    const [, otp] = text.split(/\s+/);
    const result = submitOtp(chatId, otp);
    await sendTelegramMessage(
      chatId,
      result.ok ? "OTP verified. Flow complete." : result.error
    );
  } else if (text === "/status") {
    const s = checkStatus(chatId);
    await sendTelegramMessage(chatId, `Status: ${JSON.stringify(s)}`);
  } else if (text === "/clear") {
    clearAction(chatId);
    await sendTelegramMessage(chatId, "Pending action cleared.");
  } else {
    await sendTelegramMessage(
      chatId,
      "Commands: /packages, /login <user> <pass>, /otp <code>, /status, /clear"
    );
  }

  return res.status(200).json({ ok: true });
}
