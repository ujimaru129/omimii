import { describe, expect, it } from "vitest";
import { authEmailTemplates } from "../src";

// Sign-in code e-mails for Supabase Auth (ADR-0034).

describe("sign-in code e-mails", () => {
  const brand = { name: "テストブランド", nameKana: "テストブランド" };

  it("shows the code, its lifetime and a warning; no sign-in link", () => {
    const t = authEmailTemplates(brand, { expiryMinutes: 10, contactUrl: "https://web.test/legal/contact" });
    expect(t.map((x) => x.kind)).toEqual(["confirmation", "magic_link"]);
    expect(t.map((x) => x.subject)).toEqual(["【テストブランド】登録の確認コード", "【テストブランド】ログインの確認コード"]);
    for (const x of t) {
      expect(x.html).toContain("{{ .Token }}");
      expect(x.html).toContain("有効期限は 10 分");
      expect(x.html).toContain("誰にも教えないでください");
      expect(x.html).toContain('href="https://web.test/legal/contact"');
      expect(x.html).not.toMatch(/ConfirmationURL|TokenHash|RedirectTo|SiteURL/);
      expect(x.html.match(/\{\{/g)).toHaveLength(1);
    }
  });

  it("the brand cannot inject markup or template code; bad options are refused", () => {
    const [t] = authEmailTemplates({ name: "<b>{{ .Email }}</b>", nameKana: "x" }, { expiryMinutes: 5 });
    expect(t!.html).not.toContain("<b>");
    expect(t!.html.match(/\{\{/g)).toHaveLength(1);
    expect(t!.subject).not.toContain("{{");
    expect(t!.html).not.toContain("お問い合わせ：");
    expect(() => authEmailTemplates(brand, { expiryMinutes: 0 })).toThrow();
    expect(() => authEmailTemplates(brand, { expiryMinutes: 10, contactUrl: "http://web.test" })).toThrow();
  });
});
