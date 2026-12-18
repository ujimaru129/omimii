/* global process, console */
// Writes the Supabase Auth sign-in code e-mails (ADR-0034) for the configured brand.
// Usage: BRAND_NAME=... BRAND_NAME_KANA=... WEB_BASE_URL=https://... [AUTH_OTP_EXPIRY_MINUTES=10] \
//        pnpm auth:email-templates [out-dir=dist/auth-email]
// Paste each subject and HTML into Supabase: Authentication → Emails → Templates
// ("Confirm signup" = confirmation, "Magic link" = magic_link).
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { authEmailTemplates, brandFromEnv } from "../packages/domain/src/index";

const out = resolve(process.argv[2] ?? "dist/auth-email");
const web = process.env.WEB_BASE_URL?.trim().replace(/\/+$/, "");
const templates = authEmailTemplates(brandFromEnv(process.env), {
  expiryMinutes: Number(process.env.AUTH_OTP_EXPIRY_MINUTES ?? 10),
  contactUrl: web?.startsWith("https://") ? `${web}/legal/contact` : undefined,
});
mkdirSync(out, { recursive: true });
for (const t of templates) {
  writeFileSync(join(out, `${t.kind}.html`), t.html);
  writeFileSync(join(out, `${t.kind}.subject.txt`), `${t.subject}\n`);
}
console.info(`wrote ${templates.length * 2} files to ${out}`);
