# ADR-0017 支払レポートの照合と精算の拡張（Phase2 P2-4）

- 状態: 採用（2026-12-20）
- 関連: ADR-0011（月次ロイヤリティ精算）、ADR-0012（決済の運用・返金）、ADR-0015（Phase2 の進め方）、open-questions B15・B17、verification.md C26

## 背景
ADR-0011 の精算では、ストア・Stripe の手数料を**設定の概算率**で計算し、確定の前に人が照合する前提だった（B17）。P2-4 では、各社の支払レポートを取り込んで注文と突き合わせ、合う注文は実額の手数料で計算できるようにする。あわせて、運用で必要になる手動の調整と、返金が売上を上回った月の繰越を決める。

外部の準備（各社のレポートの実物、税理士の確認）はまだないため、**公開されている列名に合わせた読み取りまでを実装し、実物での確認は C26 として残す**。

## 決定
### 1. 範囲
- 取り込めるレポート（1 ファイル 10MB・10 万行まで）
  - **Stripe**：入金の照合レポート（項目別 / itemized）。CSV。列 `balance_transaction_id`・`created_utc`（または `created`）・`currency`・`gross`・`fee`・`net`・`reporting_category`・`payment_intent_id` が必要
  - **Google Play**：Play Console の収益レポート（Earnings）。CSV。`Description`（注文 ID、`GPA.…`）・`Transaction Date`・`Transaction Type`・`Merchant Currency`・`Amount (Merchant Currency)`、任意で `Product id` / `Sku Id`
  - **App Store**：App Store Connect の財務レポート（Financial Report）。タブ区切り。`Start Date`・`End Date`・`Vendor Identifier`・`Quantity`・`Partner Share`・`Extended Partner Share`・`Partner Share Currency`・`Sales or Return`・`Customer Price`・`Customer Currency`
- 列は見出しの名前で探す（順番に依存しない、BOM・CRLF・引用符を許す）。必要な列がなければ 400 `invalid_input`（`missing_columns: …`）で、どの列が足りないかを画面に出す。
- 円（JPY）以外の行、売上・返金以外の行（入金・調整・チャージバックなど）は取り込まず、種類ごとの件数だけ「対象外」として残す。為替の扱いは B17 で決める。
- やらないこと：各社 API からの自動取得（鍵と契約が要る）、円以外の通貨、チャージバックの自動処理。

### 2. 個人情報を持たない
レポートには購入者のメール・郵便番号・国などが入ることがある。**保存するのは照合に要る列だけ**（取引 ID・注文 ID、SKU、件数、金額、日付）で、ファイル本体も保存しない。同じファイルかどうかは内容の SHA-256 で判定する（BOM・改行コードの違いは同じとみなす）。

### 3. レポートは権利を作らない・止めない（CLAUDE.md の厳守事項）
- 支払レポートはファイルを持っている人なら誰でも作れる。**取り込みの結果で grant を付けたり止めたりはしない**。付与は従来どおり `apply_verified_purchase()` だけ、停止は返金通知か、人が注文画面で判断した場合だけ。
- 「返金が反映されていない」（レポートに返金があるのに注文が支払い済み）の場合は、照合画面の「注文を要確認にする」で、その注文に `needs_review` と理由（`payout report refund 期間 金額 JPY`）を付けるだけ。権利を止めるかどうかは、従来の注文画面（ADR-0012 の `orders/:id/review`、revoke は finance / admin）で人が決める。返金済み・取消済みの注文には付けられない（409 `reason: nothing_to_flag`）。
- 「注文がレポートにない」は、「決済会社に再確認」（既存の recheck）で支払いの状態を確かめる。recheck は付与だけを行い、取り消しはしない（ADR-0012 のまま）。

### 4. 照合の規則
- **Stripe / Google Play**：1 行 = 1 取引。`payment_intent_id` / 注文 ID を `orders.external_tx_id` と突き合わせる。
  - 注文がない → `not_found`
  - 売上の金額が注文と違う → `amount_mismatch`
  - 返金行があるのに注文が `paid` → `refund_missing`、返金額が注文額より少なく `paid` → `partial_refund_missing`
  - Google は 1 つの注文の「Charge」「Google fee」「Tax」の行を、注文・種類・日ごとにまとめて 1 行にする（日の違う 2 回の一部返金は 2 行。Phase2 のまとめで、日をまとめていた不具合を修正）。
- **App Store**：財務レポートには取引 ID がなく、SKU × 価格 × 件数の集計しかない。そこで SKU（`skus.external_id`）・価格・期間で注文を数え、件数が違えば `count_mismatch` を出す。期間は Apple の会計月（太平洋時間）とみなし、注文の支払時刻を `America/Los_Angeles` の日付にして比べる（C26 で要確認）。期間が重なる App Store のレポートは 409 `report_overlap`。
- **注文がレポートにない**（`not_in_report`）：同じ決済のレポートの期間内（境界の 1 日を除く。タイムゾーンのずれで誤検知しないため）に支払われたのに売上行がない Stripe / Google の注文。
- 照合の結果は保存せず、表示のたびに計算する（注文の状態が変われば結果も変わる。例：要確認 → revoke で `refund_missing` が消える）。人が確認した行は「確認済み」とメモ（5〜200 文字）を残し、一覧から外せる。

### 5. 重複と取り消し
- 同じファイル（SHA-256 が同じ）は 409 `report_duplicate`。
- 行ごとに一意のキー（Stripe は balance transaction ID、Google は `注文ID|種類|日`）を持ち、期間が重なる別のファイルでも同じ行は 1 回だけ入る。新しい行が 1 件もなければ 409 `report_duplicate`。
- 取り込んだレポートは削除できる（間違えたファイルのやり直し）。ただし**確定した月の手数料の根拠になったレポートは削除できない**（409 `report_locked`）。
- 取り込み・削除・確認済み・要確認化はすべて監査ログに残す（`payout.import` / `payout.delete` / `payout.ack` / `order.flag_payout`）。

### 6. 手数料の実額
- 未確定の月の明細では、注文ごとに**レポートの実額があれば実額、なければ設定の概算率**を使う。明細の行は「手数料（実額）」と「手数料（概算）」を分けて表示し、CSV にも「手数料の根拠」列を出す。
- 実額を使う条件（合わないものは概算のまま）
  - Stripe / Google：その注文の売上行の合計が注文額と一致し、手数料が 0〜注文額の範囲
  - App Store：SKU と価格が一致し、支払日（太平洋時間）がレポートの期間内。手数料 = 顧客価格 − 1 件あたりの Partner Share
- 月を確定すると、その時の手数料と根拠（実額 / 概算、どのレポートか）を明細に固定する。確定後に取り込んだレポートは、その月には反映しない。
- **未確認（B15）**：App Store の Partner Share は消費税の扱い（Apple が納税する分）を含むことがあり、「顧客価格 − Partner Share」が純粋な手数料にならない可能性がある。Google の Tax 行も同じ。税理士の確認（B15）と実物（C26）で確かめるまで、この差は手数料として扱う（タレントの分配額は少なめに出る側）。
- 精算画面に、決済ごとの実額の件数（「App Store 実額 4 / 60 件」）と、照合の未確認の件数を出し、確定の前に警告する。

### 7. 手動の調整
- 未確定で、次に確定する月以降・今月まで（未来の月は不可）のタレント（＋支払先）に、±1,000 万円までの 0 以外の円の整数で調整を加えられる。理由（5〜200 文字）は必須。確定済みの月は 409 `month_closed`。次に確定する月より前（まだ一度も確定していない時の古い月など）は 400。古い月に調整を入れると「次に確定する月」がその月まで戻ってしまうため（Phase2 のまとめで DB でも拒否するよう修正。以前は管理画面だけ）。
- 調整は分配額に足してから源泉徴収を計算する（分配額 + 調整 = 支払前の額）。
- 追加・削除は finance / admin のみで、監査ログに残す（`royalty.adjust` / `royalty.adjust_delete`）。

### 8. 返金が売上を上回った月の繰越
- ADR-0011 では負の支払額をそのまま表示していた。これを、**その月の支払は 0、負の額は確定時に翌月へ「前月からの繰越」として自動で入れる**に変える（1 円未満は切り捨て）。
- 繰越は確定の処理の中で作り、人は削除できない（409）。翌月の未確定の明細に「前月からの繰越」として出る。
- 次に確定する月の判定（`royalty_first_open_month`）は調整・繰越も考える。

## 権限
- すべて finance / admin。editor・support は 403（監査ログに拒否を残す）。画面のメニューを隠すのは表示のためで、認可はサーバーで行う。
- 新しい表・関数は RLS 強制、anon / authenticated に権限なし（`20261210000900_security.sql` の既定のまま service_role のみ）。

## 未検証（成功扱いにしていないもの）
- 各社のレポートの実物（列名・符号・日付形式・Google の注文 ID の書式・Apple の期間のタイムゾーン）。公開資料に合わせたテスト用のファイルでしか確かめていない（verification.md C26）。
- 手数料と消費税の分け方（B15）、円以外の通貨（B17）。
- Stripe の手数料に消費税が含まれるか（日本の Stripe アカウントの請求の扱い）。
