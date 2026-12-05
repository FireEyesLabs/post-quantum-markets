/** Operator notifications. Telegram is used when its secrets are set; otherwise this is a no-op. */
import type { Env } from "./env.js";

/** Sends `text` to the operator. Returns false when no channel is configured. */
export async function notifyOperator(env: Env, text: string): Promise<boolean> {
  if (env.TELEGRAM_BOT_TOKEN === undefined || env.TELEGRAM_CHAT_ID === undefined) return false;
  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text, disable_web_page_preview: true }),
    },
  );
  if (!response.ok)
    throw new Error(`Telegram sendMessage failed with HTTP ${response.status.toString()}`);
  return true;
}
