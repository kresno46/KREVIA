import crypto from "crypto";
import { generateBackgroundText } from "./llm";

export interface WhatsAppInboundEvent {
  waMessageId: string;
  from: string;
  profileName: string | null;
  messageType: string;
  text: string;
  timestamp: string | null;
  payload: string;
}

export interface WhatsAppConfig {
  verifyToken: string;
  accessToken: string;
  phoneNumberId: string;
  appSecret: string;
  autoReplyEnabled: boolean;
  autoReplyMode: "draft" | "auto";
}

export function getWhatsAppConfig(): WhatsAppConfig {
  return {
    verifyToken: process.env.WA_VERIFY_TOKEN || "",
    accessToken: process.env.WA_ACCESS_TOKEN || "",
    phoneNumberId: process.env.WA_PHONE_NUMBER_ID || "",
    appSecret: process.env.WA_APP_SECRET || "",
    autoReplyEnabled: (process.env.WA_AUTO_REPLY_ENABLED || "true").toLowerCase() === "true",
    autoReplyMode: (process.env.WA_AUTO_REPLY_MODE || "draft").toLowerCase() === "auto" ? "auto" : "draft",
  };
}

export function isWhatsAppConfigured(cfg = getWhatsAppConfig()): boolean {
  return Boolean(cfg.verifyToken && cfg.accessToken && cfg.phoneNumberId);
}

export function verifyWebhookToken(mode: string, token: string): boolean {
  const cfg = getWhatsAppConfig();
  return mode === "subscribe" && Boolean(cfg.verifyToken) && token === cfg.verifyToken;
}

export function verifyWebhookSignature(rawBody: Buffer, signatureHeader?: string): boolean {
  const cfg = getWhatsAppConfig();
  if (!cfg.appSecret) return true;
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) return false;

  const actualHex = signatureHeader.slice("sha256=".length);
  const expectedHex = crypto.createHmac("sha256", cfg.appSecret).update(rawBody).digest("hex");
  const actual = Buffer.from(actualHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function extractMessageText(msg: any): string {
  if (!msg || typeof msg !== "object") return "";
  if (msg.type === "text") return msg.text?.body || "";
  if (msg.type === "button") return msg.button?.text || "";
  if (msg.type === "interactive") {
    return msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title || "";
  }
  if (msg.type === "image") return msg.image?.caption || "[Image]";
  if (msg.type === "document") return msg.document?.caption || `[Document: ${msg.document?.filename || "file"}]`;
  if (msg.type === "audio") return "[Audio]";
  if (msg.type === "video") return msg.video?.caption || "[Video]";
  return `[${msg.type || "unknown"}]`;
}

export function parseInboundEvents(payload: any): WhatsAppInboundEvent[] {
  if (!payload || typeof payload !== "object") return [];
  const events: WhatsAppInboundEvent[] = [];
  const entries = Array.isArray(payload.entry) ? payload.entry : [];

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value;
      const contacts = Array.isArray(value?.contacts) ? value.contacts : [];
      const profileName = contacts[0]?.profile?.name || null;
      const messages = Array.isArray(value?.messages) ? value.messages : [];
      for (const msg of messages) {
        const waMessageId = msg?.id;
        const from = msg?.from;
        if (!waMessageId || !from) continue;
        const messageType = msg?.type || "unknown";
        const text = extractMessageText(msg).trim();
        if (!text) continue;
        events.push({
          waMessageId,
          from,
          profileName,
          messageType,
          text,
          timestamp: msg?.timestamp || null,
          payload: JSON.stringify(msg),
        });
      }
    }
  }
  return events;
}

function cleanDraftText(text: string): string {
  return text
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^KREVIA:\s*/i, "")
    .trim();
}

export async function generateWhatsAppDraftReply(params: {
  inboundText: string;
  contactName?: string | null;
}): Promise<string> {
  const prompt = `Kamu adalah KREVIA, asisten Kresno untuk balas WhatsApp.
Tujuan: bikin draft balasan WA yang singkat, sopan, natural, dan action-oriented.

KONTEKS:
- Nama pengirim: ${params.contactName || "Kontak"}
- Pesan masuk: ${params.inboundText}

ATURAN:
- Maksimal 80 kata.
- Bahasa Indonesia santai-profesional.
- Jangan halusinasi janji/angka.
- Kalau butuh waktu, arahkan bahwa Kresno akan follow up.
- Jangan pakai label "Broto/Rara/Rere".
- Output hanya isi balasan WA tanpa format markdown.`;

  const raw = await generateBackgroundText(prompt, 180);
  const cleaned = cleanDraftText(raw || "");
  if (cleaned) return cleaned;
  return "Makasih infonya. Saya teruskan dulu ke Kresno ya, nanti kami follow up secepatnya.";
}

export async function sendWhatsAppText(params: { to: string; text: string }) {
  const cfg = getWhatsAppConfig();
  if (!cfg.accessToken || !cfg.phoneNumberId) {
    throw new Error("WA access token atau phone number id belum diset");
  }

  const url = `https://graph.facebook.com/v21.0/${cfg.phoneNumberId}/messages`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: params.to,
      type: "text",
      text: { body: params.text },
    }),
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = (body as any)?.error?.message || `HTTP ${response.status}`;
    throw new Error(`Send WA gagal: ${msg}`);
  }

  const waMessageId = (body as any)?.messages?.[0]?.id;
  return { waMessageId: waMessageId || null, raw: body };
}
