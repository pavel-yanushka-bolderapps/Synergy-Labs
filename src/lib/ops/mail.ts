// Sending email from Ops through Resend (the same account the contact form
// uses). Sender: OPS_FROM_EMAIL, else CONTACT_FROM_EMAIL -- on a domain
// verified in Resend.
import { Resend } from "resend";
import { SITE } from "./health";

const env = (k: string) => process.env[k] || (import.meta.env as Record<string, string | undefined>)[k] || "";

export async function sendTo(to: string[], subject: string, html: string) {
  if (!env("RESEND_API_KEY") || !to.length) throw new Error("Email not configured: set RESEND_API_KEY and a recipient");
  const from = env("OPS_FROM_EMAIL") || env("CONTACT_FROM_EMAIL");
  if (!from) throw new Error("Email not configured: set OPS_FROM_EMAIL (or CONTACT_FROM_EMAIL)");
  const { error } = await new Resend(env("RESEND_API_KEY")).emails.send({ from, to, subject, html });
  if (error) throw new Error(`Resend: ${error.message}`);
}

/** The Ops email frame: label, title, body, and a button to the dashboard (optionally a tab, e.g. "#synergy/Requests"). */
export const emailWrap = (title: string, body: string, hash = "") => `<!doctype html><html><body style="margin:0;background:#f6f7f6">
<div style="max-width:640px;margin:0 auto;padding:24px;font:15px/1.5 Arial,sans-serif;color:#1b1b1b">
<p style="margin:0;color:#007244;font-weight:600;font-size:12px;letter-spacing:.1em;text-transform:uppercase">Website Ops</p>
<h1 style="font:500 26px/1.25 Georgia,serif;margin:4px 0 0">${title}</h1>
${body}
<p style="margin-top:32px"><a href="${SITE()}/ops${hash}" style="background:#0a332c;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Open Website Ops</a></p>
</div></body></html>`;
