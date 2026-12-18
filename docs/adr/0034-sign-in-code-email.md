# ADR-0034 ログインの確認コードのメールの文面

- 状態：採用（2026-12-18、運営者が「ログインのメールの文面」を選択）
- 関連：ADR-0003（認証。メールの確認コードでログイン）、ADR-0033（ご注文のお知らせメール）、operator-setup.md 1.5、verification.md C58

## 背景
ログインと新規登録は、Supabase Auth がメールで送る 6 桁のコードで行う（アプリ・Web とも `signInWithOtp` → `verifyOtp`）。Supabase の既定のメールは英語で、ログイン用のリンクも入る。

## 決定
1. **コードだけを送る**。リンクは入れない（別のブラウザやメールアプリのプレビューで開いても何も起きない。アプリはコードの入力だけに対応）。テンプレートで使う変数は `{{ .Token }}` だけ。
2. 文面：件名【ブランド名】登録の確認コード／ログインの確認コード、本文にコード・有効期限・「誰にも教えない（運営者がたずねることはない）」・心当たりがない場合は無視・送信専用とお問い合わせのページ。
3. **ブランド名はコードに書かない**：`packages/domain/src/auth-email.ts` が設定（`BRAND_NAME`）から作り、`pnpm auth:email-templates` で `dist/auth-email/` に書き出す。運営者が Supabase の管理画面（Authentication → Emails → Templates の「Confirm signup」と「Magic link」）に貼る。ブランド名の `{{` `}}` は取り除き、HTML はエスケープする（テンプレートのコードにならない）。
4. 有効期限は 10 分を推奨（Supabase の Email OTP expiration を 600 秒にして、`AUTH_OTP_EXPIRY_MINUTES` と合わせる）。
5. 送信には独自の SMTP が要る（Supabase 標準の送信は回数の制限が厳しい）。ご注文のお知らせメールと同じ事業者にするかは B46。

## 未検証
- 実際の Supabase から日本語の件名・本文が崩れずに届くか、迷惑メールに入らないか、「Confirm signup」で `{{ .Token }}` が使えるか（C58）。
