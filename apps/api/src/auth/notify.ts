import nodemailer from "nodemailer";
import type { Config } from "../config.js";

export interface Notifier {
  email(to: string, subject: string, text: string): Promise<void>;
  sms(phone: string, code: string): Promise<void>;
  readonly smsEnabled: boolean;
  /** Last messages (console driver only) — used by tests and local development. */
  outbox: Array<{ channel: "email" | "sms"; to: string; text: string }>;
}

export function createNotifier(cfg: Config): Notifier {
  const outbox: Notifier["outbox"] = [];
  const transport = cfg.MAIL_DRIVER === "smtp" && cfg.SMTP_URL ? nodemailer.createTransport(cfg.SMTP_URL) : null;
  const remember = (m: Notifier["outbox"][number]) => { outbox.push(m); if (outbox.length > 50) outbox.shift(); };
  return {
    outbox,
    smsEnabled: cfg.SMS_DRIVER !== "none",
    async email(to, subject, text) {
      if (!transport) {
        remember({ channel: "email", to, text });
        if (cfg.NODE_ENV !== "test") console.log(JSON.stringify({ level: "info", msg: "email (console driver)", to, subject, text }));
        return;
      }
      await transport.sendMail({ from: cfg.MAIL_FROM, to, subject, text });
    },
    async sms(phone, code) {
      if (cfg.SMS_DRIVER === "none") throw new Error("SMS is not configured");
      if (cfg.SMS_DRIVER === "console") {
        remember({ channel: "sms", to: phone, text: code });
        if (cfg.NODE_ENV !== "test") console.log(JSON.stringify({ level: "info", msg: "sms (console driver)", to: phone, code }));
        return;
      }
      // MSG91 OTP via a DLT-approved Flow template with an ##otp## variable. Untested until the sender ID and template are approved.
      const r = await fetch("https://control.msg91.com/api/v5/flow", {
        method: "POST",
        headers: { authkey: cfg.MSG91_AUTH_KEY!, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ template_id: cfg.MSG91_TEMPLATE_ID, short_url: "0", recipients: [{ mobiles: phone, otp: code }] }),
      });
      if (!r.ok) throw new Error(`SMS provider returned ${r.status}`);
    },
  };
}
