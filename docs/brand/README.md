# ブランド素材（memimi）

- `memimi-icon-ink.svg` … アプリアイコン（B-1 墨版：生成り地 #F6F4EF × 墨 #1F1D24）
- `memimi-icon-dark.svg` … 暗い背景用（墨地 × 生成り）
- `memimi-wordmark-ink.svg` / `memimi-wordmark-cream.svg` … 文字ロゴ（W-2：i の点が閉じた目。線で描いた小文字）

ロゴ・アイコンの色は墨と生成りの 2 色だけ。紫は使わない。アプリの画面はライム `#DDE768`・赤 `#B8322F` を小さな強調にだけ使い、文字は Noto Sans JP／Jost の 400（MARUMIE CAMERA と同じ家族、ADR-0030）。アプリ内の PNG は `apps/mobile/assets/brand/`（mark.png 192px、wordmark.png 312×84 = 高さ 28pt の @3x、暗い画面用に生成り色）。
ブランド名は今後変わりうるため、コード・DB にはこの素材のファイルパス以外で名前を埋め込まない（読み上げ用の名前は `BRAND_NAME` / `BRAND_NAME_KANA` から）。
