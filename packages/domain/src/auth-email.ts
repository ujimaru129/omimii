import type { Brand } from "./config";

/**
 * The sign-in code e-mails Supabase Auth sends (ADR-0034). Supabase fills `{{ .Token }}` with the
 * 6-digit code; there is no link to click (codes only, so a link opened in another browser or a mail
 * app's preview cannot sign anyone in). The brand comes from configuration: the files are generated with
 * `pnpm auth:email-templates` and pasted into the Supabase dashboard (or config) by the operator.
 */
export type AuthEmailKind = "confirmation" | "magic_link";

export interface AuthEmailTemplate {
  kind: AuthEmailKind;
  subject: string;
  html: string;
}

export interface AuthEmailOptions {
  /** Minutes the code is valid; must match Auth → Email OTP expiration. */
  expiryMinutes: number;
  /** Public contact page (https), e.g. `${WEB_BASE_URL}/legal/contact`. Omitted when unknown. */
  contactUrl?: string | undefined;
}

const ENTITY: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ENTITY[c] ?? c);
/** Supabase templates are Go templates: a brand containing `{{` must not become template code. */
const plain = (s: string) => esc(s.replace(/[{}]/g, ""));

export function authEmailTemplates(brand: Pick<Brand, "name" | "nameKana">, opts: AuthEmailOptions): AuthEmailTemplate[] {
  if (!Number.isInteger(opts.expiryMinutes) || opts.expiryMinutes < 1 || opts.expiryMinutes > 60) throw new Error("expiryMinutes must be 1-60");
  if (opts.contactUrl !== undefined && !/^https:\/\/[^\s"<>{}]+$/.test(opts.contactUrl)) throw new Error("contactUrl must be an https URL");
  const name = plain(brand.name);
  const subjectName = brand.name.replace(/[{}\r\n]/g, "");
  const body = (lead: string) => `<!doctype html>
<html lang="ja">
<body style="margin:0;padding:24px;background:#ffffff;color:#1a1a1a;font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Noto Sans JP',sans-serif;font-size:15px;line-height:1.7;">
<p>${lead}</p>
<p>確認コード</p>
<p style="font-size:32px;letter-spacing:6px;margin:8px 0 16px;">{{ .Token }}</p>
<p>ログインの画面にこのコードを入力してください。コードの有効期限は ${opts.expiryMinutes} 分です。</p>
<p>このコードは誰にも教えないでください。運営者からコードをおたずねすることはありません。</p>
<p>お心当たりがない場合は、このメールを無視してください。コードが入力されなければ、ログインも登録もされません。</p>
<hr style="border:none;border-top:1px solid #dddddd;margin:24px 0;">
<p style="font-size:12px;color:#666666;">このメールは送信専用です。返信には対応していません。${opts.contactUrl ? `<br>お問い合わせ：<a href="${esc(opts.contactUrl)}" style="color:#666666;">${esc(opts.contactUrl)}</a>` : ""}<br>${name}</p>
</body>
</html>
`;
  return [
    { kind: "confirmation", subject: `【${subjectName}】登録の確認コード`, html: body(`${name} への登録のお申し込みを受け付けました。`) },
    { kind: "magic_link", subject: `【${subjectName}】ログインの確認コード`, html: body(`${name} のログインの確認コードをお送りします。`) },
  ];
}
