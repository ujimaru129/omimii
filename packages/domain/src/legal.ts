import { REFUND_MAX_PLAYED_RATIO, REFUND_WINDOW_DAYS } from "./refund";
import { shopMinorLimitNote } from "./shop";

/**
 * 利用規約・特定商取引法に基づく表記 (ADR-0025). The text is the draft the operator asked for
 * (2026-12-15) and is NOT final: business facts come from the operator's settings (LEGAL_* below,
 * never invented here), open policy choices are written as visible 【運営者確認待ち：…】 markers,
 * and a page is only "final" once nothing is unfilled AND the operator sets LEGAL_APPROVED=true
 * after the legal review (open-questions B34).
 *
 * Two variants of the same text:
 * - "web": everything, including Web purchases, file saving and the accidental-purchase refund.
 * - "app": what applies to in-app purchases only. The app never mentions buying on the Web
 *   (store rules; CLAUDE.md), so Web-only clauses are left out and the articles renumbered.
 */

export type LegalVariant = "web" | "app";

/** Offline playback limits as enforced by the server (issue_device_license; LICENSE_TTL_DAYS). */
export const OFFLINE_LICENSE_DAYS = 7;
export const OFFLINE_DEVICE_LIMIT = 5;

/** Who runs the service. Set by the operator per deployment; empty = 運営者確認待ち. */
export interface LegalOperator {
  seller?: string;      // 販売事業者（法人名または氏名）
  manager?: string;     // 運営統括責任者
  representative?: string; // 代表者（法人の場合。個人情報保護法 32 条の公表事項）
  address?: string;     // 所在地（個人の場合は「請求があれば遅滞なく開示します」も可。B34）
  phone?: string;       // 電話番号（同上）
  phoneHours?: string;  // 受付時間
  email?: string;       // 問い合わせ用メールアドレス
  contactUrl?: string;  // お問い合わせフォームの URL
  court?: string;       // 第一審の専属的合意管轄裁判所（例：東京地方裁判所）
  effectiveDate?: string; // 施行日（例：2027年1月10日）
  approved: boolean;    // 専門家の確認を経て運営者が確定した
}

type EnvLike = Record<string, string | undefined>;
const opt = (v: string | undefined) => (v?.trim() ? v.trim() : undefined);

export function legalOperatorFromEnv(env: EnvLike): LegalOperator {
  const op: LegalOperator = { approved: env.LEGAL_APPROVED === "true" };
  const set = <K extends Exclude<keyof LegalOperator, "approved">>(k: K, v: string | undefined) => {
    const x = opt(v);
    if (x) op[k] = x;
  };
  set("seller", env.LEGAL_SELLER);
  set("manager", env.LEGAL_MANAGER);
  set("representative", env.LEGAL_REPRESENTATIVE);
  set("address", env.LEGAL_ADDRESS);
  set("phone", env.LEGAL_PHONE);
  set("phoneHours", env.LEGAL_PHONE_HOURS);
  set("email", env.LEGAL_EMAIL);
  set("contactUrl", env.LEGAL_CONTACT_URL);
  set("court", env.LEGAL_COURT);
  set("effectiveDate", env.LEGAL_EFFECTIVE_DATE);
  return op;
}

/** Every unfilled part of the text looks like this, so pages can highlight it and tests can find it. */
export const LEGAL_TBD_PATTERN = /【運営者確認待ち[^】]*】/g;
const tbd = (what: string) => `【運営者確認待ち：${what}】`;

export const LEGAL_DRAFT_NOTE =
  "この内容は下書きです。運営者と専門家の確認を経て確定します。【運営者確認待ち】の箇所は運営者が記入・決定します。";

// ---------------------------------------------------------------------------------------------
// Source text

interface Ctx {
  variant: LegalVariant;
  brand: string;
  op: LegalOperator;
  /** "第N条" or "第N条第M項" after the variant's renumbering. */
  ref: (article: string, para?: string) => string;
}
type Txt = string | ((c: Ctx) => string);
/** Per-variant text; `null` leaves the paragraph or item out of that variant. */
type VTxt = Txt | { web: Txt | null; app: Txt | null };
/** Text that exists only while the shop (ADR-0031), gifts (ADR-0032) or download cards (ADR-0040) are on. */
type FTxt = VTxt | { shop: VTxt } | { gift: VTxt } | { card: VTxt };
interface ParaSrc { id?: string; text: VTxt; items?: FTxt[]; shop?: boolean; gift?: boolean; card?: boolean }
interface ArticleSrc { id: string; heading: string; only?: LegalVariant; shop?: boolean; gift?: boolean; card?: boolean; paras: ParaSrc[] }

/** Optional parts of the service the documents describe only while they are switched on. */
export interface LegalFeatures {
  /** FEATURE_SHOP_GOODS or FEATURE_SHOP_LOTTERY (ADR-0031). */
  shop?: boolean;
  /** FEATURE_GIFTS (ADR-0032). Gifts are bought and received on the Web: the app documents do not describe them. */
  gifts?: boolean;
  /** FEATURE_DOWNLOAD_CARDS (ADR-0040). Cards are redeemed on the Web only: the app documents never mention them (App Store 3.1.1). */
  cards?: boolean;
}

/** Days after delivery within which defective / wrong goods are exchanged or refunded. */
export const SHOP_DEFECT_DAYS = 7;
/** Shipping addresses are erased this long after shipment or cancellation (ADR-0031). */
export const SHOP_ADDRESS_KEEP_DAYS = 180;

/**
 * Return / cancellation terms shown where a shop order is confirmed: the buy panel and
 * Stripe Checkout's submit text (特商法 12 条の 6, ADR-0031). Same wording as the terms.
 */
export function shopReturnSummary(kind: "goods" | "lottery", physical: boolean): string {
  const fixed = kind === "lottery" ? "くじの結果が決まった後の取り消し・引き直し・賞の交換はできません。" : "";
  return physical
    ? `${fixed}お客様のご都合による返品・交換はできません。初期不良・破損・誤配送は、到着から ${SHOP_DEFECT_DAYS} 日以内にご連絡いただければ交換または返金します。`
    : `${fixed}デジタル特典のため、お支払い後の返品・返金はできません。`;
}

const pct = Math.round(REFUND_MAX_PLAYED_RATIO * 100);

const TERMS: ArticleSrc[] = [
  { id: "scope", heading: "適用", paras: [
    { text: (c) => `この規約は、${c.op.seller ?? tbd("運営者名")}（以下「運営者」）が提供する${c.brand}（アプリと Web サイトを含みます。以下「本サービス」）の利用について定めます。` },
    { text: "本サービスを利用した方は、この規約に同意したものとみなします。プライバシーポリシーと、作品ページなどで運営者が示す個別の条件も、この規約の一部です。" },
    { text: "App Store または Google Play で購入する場合は、各ストアの利用規約も適用されます。" },
  ] },
  { id: "terms", heading: "用語", paras: [
    { text: "「作品」：本サービスで販売する音声作品（ボイス・ASMR など）とデジタル写真集。" },
    { text: "「利用者」：本サービスを利用するすべての方。「購入者」：作品を購入した利用者。" },
    { text: {
      web: "「ストア購入」：アプリ内で App Store または Google Play を通じて行う購入。「Web 購入」：本サービスの Web サイトで行う購入。",
      app: "「ストア購入」：アプリ内で App Store または Google Play を通じて行う購入。",
    } },
    { text: { web: "「ファイルの保存」：Web サイトで作品のファイルを端末に保存できる機能（作品ごとに提供の有無が異なります）。", app: null } },
    { text: "「購入特典」：作品の購入者に提供する壁紙・ボイス・動画など。" },
    { shop: true, text: "「グッズ」「くじ」：本サービスで販売する物品と、ボックス式のオンラインくじ（作品とは別に販売します）。" },
    { gift: true, text: { web: "「プレゼント」：Web サイトで作品を購入し、受け取り用のリンクで他の利用者に贈るもの。", app: null } },
    { card: true, text: { web: "「ダウンロードカード」：作品を受け取るためのシリアルコードを印刷したカード。", app: null } },
  ] },
  { id: "change", heading: "規約の変更", paras: [
    { text: "運営者は、民法の定型約款の定めに従い、この規約を変更できます。" },
    { text: `変更するときは、変更の内容と効力が生じる日を、効力が生じる日の${tbd("告知の期間。案：14 日")}前までに本サービス上で知らせます。利用者に不利な変更は、その理由も示します。` },
  ] },
  { id: "account", heading: "アカウント", paras: [
    { text: "作品の購入と一部の機能には、メールアドレスでのアカウント登録が必要です。" },
    { text: "利用者は、自分のアカウントとログインの情報を自分の責任で管理し、第三者に使わせてはいけません。" },
    { text: "未成年の方は、親権者など法定代理人の同意を得てから利用・購入してください。" },
  ] },
  { id: "purchase", heading: "作品の購入", paras: [
    { text: {
      web: "作品の価格は、各作品ページに税込で表示します。アプリと Web で価格が異なる場合があります。",
      app: "作品の価格は、各作品の購入画面に税込で表示します。",
    } },
    { text: {
      web: "購入の契約は、次の時点で成立します。ストア購入：ストアでの支払いが完了したとき。Web 購入：決済画面で支払いが完了したとき。",
      app: "購入の契約は、ストアでの支払いが完了したときに成立します。",
    } },
    { text: "作品は、支払いの確認後すぐにライブラリで再生・閲覧できるようになります。" },
    { text: "同じ作品は 1 つのアカウントで 1 回だけ購入できます。すでに持っている作品を含むセットは、購入の前に案内します。" },
    { gift: true, text: { web: (c) => `プレゼントとして購入する場合は、${c.ref("gift")}によります。`, app: null } },
    { text: "ストア購入の支払い・請求は、各ストアの規定に従います。" },
  ] },
  { id: "use", heading: "作品の利用の範囲", paras: [
    { text: "購入者が得るのは、作品を本サービスの中で、本人が個人的に楽しむために利用する権利です。作品の著作権その他の権利は、運営者または権利者に残ります。" },
    { text: "購入した作品の利用の権利は、他の人に譲ったり、貸したり、売ったりできません。" },
    { text: {
      web: (c) => `作品は、本サービスのアプリまたは Web サイトで再生・閲覧してください。ファイルの保存（${c.ref("files")}）を除き、作品のファイルを本サービスの外に取り出すことはできません。`,
      app: "作品は、本サービスの中で再生・閲覧してください。作品のファイルを本サービスの外に取り出すことはできません。",
    } },
  ] },
  { id: "offline", heading: "アプリでのオフライン再生・表示", paras: [
    { text: "アプリでは、購入した音声作品を端末にダウンロードしてオフラインで再生でき、デジタル写真集と購入特典のボイス・動画を端末に保存してオフラインで表示・再生できます。保存した写真集は暗号化され、その端末のアプリの中でのみ表示できます。保存した購入特典のボイス・動画は、その端末のアプリの中でのみ再生できます。" },
    { text: `オフライン再生・表示に使える端末は、音声作品・写真集・購入特典を合わせて、1 つのアカウントにつき ${OFFLINE_DEVICE_LIMIT} 台までです。` },
    { text: `オフライン再生・表示の利用の権利は ${OFFLINE_LICENSE_DAYS} 日ごとに更新が必要です。期限までにオンラインで本サービスに接続してください。返金・配信停止・ログアウト・退会のときは、端末のダウンロード、保存した写真集と購入特典は使えなくなり、削除されます。` },
    { text: "ダウンロードした作品、保存した写真集と購入特典は、端末のバックアップに含めません。機種変更やバックアップからの復元では引き継がれないため、新しい端末でもう一度ダウンロード・保存してください。" },
  ] },
  { id: "files", heading: "ファイルの保存", only: "web", paras: [
    { text: "運営者が作品ページで「ファイルを保存できる」と示した作品に限り、購入者は Web サイトから作品のファイル（音声は AAC 形式、写真は JPEG 形式）を保存できます。提供の有無と内容は作品ごとに異なり、権利者との契約により変更・終了することがあります。" },
    { text: "保存した写真には、購入を識別するための情報（購入コード）が含まれます。" },
    { text: "保存したファイルは、購入者本人が個人的に楽しむ範囲でのみ利用できます。" },
    { id: "no-refund", text: (c) => `ファイルを保存した作品は、誤って購入した場合の返金（${c.ref("refund", "accidental")}）の対象外になります。` },
    { text: "返金・退会などで作品の利用の権利がなくなったときは、保存したファイルを速やかに削除してください。" },
  ] },
  { id: "photobook", heading: "デジタル写真集と購入特典", paras: [
    { text: "デジタル写真集は、本サービスの中で表示します（アプリでは端末に保存してオフラインで表示できます）。写真集の写真には、購入を識別するための情報（購入コード）が含まれます。" },
    { text: "購入特典は、作品の購入者に提供します。壁紙は端末に保存できます（購入コードが含まれます）。ボイス・動画は本サービスの中での再生に限ります（アプリでは端末に保存してオフラインで再生できます）。" },
  ] },
  { id: "shop", heading: "グッズとくじ", shop: true, paras: [
    { text: "本サービスでは、作品のほかに、グッズ（物品）と、ボックス式のオンラインくじ（以下「くじ」）を販売することがあります。価格（税込）・送料・発送の時期・販売の期間と数量は、各商品ページに表示します。" },
    { text: {
      web: "グッズとグッズが当たるくじは、決済代行会社の決済画面で支払います。デジタル特典が当たるくじは、Web サイトでは同じ決済画面で、アプリでは App Store または Google Play で支払います。",
      app: "グッズとグッズが当たるくじは、ブラウザで開く決済代行会社の決済画面で支払います。デジタル特典が当たるくじは、App Store または Google Play で支払います。",
    } },
    { text: "グッズとくじの購入の契約は、支払いが完了したときに成立します。決済画面に進むと、在庫またはくじの回数をしばらくの間確保します。確保の期限を過ぎてから支払いが完了し、在庫が足りなかった場合は、運営者からご連絡のうえ代金を返金します。" },
    { id: "lottery", text: "くじは、すべての賞とその数をあらかじめ決めたボックス式で、ハズレはありません。1 回引くごとに、その時点でボックスに残っている賞の中から、残りの数に比例した確率で 1 つが選ばれ、選ばれた賞はボックスに戻りません。各賞の残りの数と、次の 1 回で出る確率は、商品ページに表示します。" },
    { id: "last-one", text: "くじに「ラストワン賞」がある場合は、商品ページに表示します。ラストワン賞はボックスに入らず、ボックスの最後の 1 回を引いた方に、その回の賞とは別に 1 つ差し上げます（確率と残りの数には入りません）。販売の期間が終わるまでにボックスが空にならなかったときは、どなたにも差し上げません。ラストワン賞を受け取った注文の代金を返金したときは、ラストワン賞も返金した賞と同じ扱いになります。" },
    { text: "抽選は運営者のサーバーで行い、支払いを確認したときに結果が決まります。結果が決まった後の取り消し・引き直し・賞の交換はできません。特定の賞をそろえることを条件に別の賞品を提供することはありません。" },
    { text: "グッズとグッズの賞は、日本国内に限り、決済画面で入力されたお届け先に発送します。お届け先の誤りや長期の不在で返送された場合の扱いは、" + tbd("返送されたときの扱い。案：ご連絡のうえ再発送（送料はお客様の負担）、連絡がつかない場合は返金なしで処分") + "とします。" },
    { text: "くじで当たったデジタル特典（壁紙・ボイス・動画）は、本サービスの中で表示・再生できます。壁紙は端末に保存でき（購入コードが含まれます）、ボイス・動画はアプリで端末に保存してオフラインで再生できます。利用の範囲、オフライン再生の台数と更新は、購入特典と同じです。くじの代金が返金されたときは、その回で当たったデジタル特典は表示・再生できなくなり、端末に保存したボイス・動画は削除されます。" },
    { id: "goods-return", text: `グッズとグッズの賞は、お客様のご都合による返品・交換はできません。初期不良・破損・誤配送の場合は、到着から ${SHOP_DEFECT_DAYS} 日以内にお問い合わせ窓口に連絡いただければ、交換または返金します（そのための送料は運営者が負担します）。デジタル特典が当たるくじは、デジタルコンテンツのため、返品・返金はできません（ストアでの購入は、ストアの規定によります）。` },
    { id: "minor", text: `未成年の方がくじを購入するときは、必ず親権者など法定代理人の同意を得てください。くじを初めて購入する前に、生まれた年と月を登録していただきます。${shopMinorLimitNote()}登録した生年月は、お客様ご自身では変更できません。ストアのアプリ内課金での購入には、各ストアの保護者による管理の機能（購入の承認など）もお使いいただけます。` },
  ] },
  { id: "gift", heading: "プレゼント", only: "web", gift: true, paras: [
    { text: "購入者は、Web 購入で作品をプレゼントとして購入できます。支払方法はクレジットカードに限ります。すでに持っている作品も贈れます。" },
    { text: "支払いの確認後、受け取り用のリンクを表示します。購入者は、LINE などで贈りたい相手にリンクを送ります。リンクを開いてログインした利用者が受け取り、その時点で作品がその利用者のライブラリに追加されます。リンクを知った人は誰でも受け取れるため、購入者はリンクを送る相手を確かめ、受け取られるまでほかの人に知られないように管理してください。購入者は、受け取られる前ならリンクを作り直すことができ、作り直すと前のリンクは使えなくなります。" },
    { text: (c) => `受け取った作品は、受け取った利用者が購入した作品と同じ条件（${c.ref("use")}から${c.ref("photobook")}まで）で利用できます。購入者は、受け取られた作品を利用できません。` },
    { id: "expiry", text: "プレゼントは、支払いから 180 日以内に受け取ってください。期限までに受け取られなかったプレゼントと、受け取る方がすでにその作品を持っていて購入者に戻したプレゼントは、購入者が自分のライブラリに入れるか、取り消すことができます。" },
    { id: "cancel", text: "購入者は、プレゼントが受け取られる前（期限が過ぎたもの、戻されたものを含みます）なら、プレゼントを取り消せます。取り消すとリンクは使えなくなり、運営者は代金の全額を購入に使った支払方法に返金します。" },
    { text: (c) => `受け取られたプレゼントは、取り消し・返金できません。ただし、作品に不具合がある場合は${c.ref("refund")}によります。受け取られたプレゼントは、誤って購入した場合の返金（${c.ref("refund", "accidental")}）の対象外です。` },
    { text: (c) => `購入者が入力した送り主の名前とメッセージは、リンクを開いた人に表示されます。他人の権利を侵害する内容や、${c.ref("prohibited")}にあたる内容を書いてはいけません。` },
    { text: "運営者は、不正な利用を防ぐため、一度に購入できるプレゼントの数を制限することがあります。" },
  ] },
  { id: "card", heading: "ダウンロードカード", only: "web", card: true, paras: [
    { text: "運営者または運営者が認めた販売店が販売・配布するダウンロードカード（以下「カード」）に印刷されたシリアルコードを Web サイトで入力すると、カードに対応する作品を受け取れます。受け取りにはログインが必要で、受け取った時点で作品がその利用者のライブラリに追加されます。1 枚のカードで受け取れるのは、1 つのアカウントで 1 回だけです。" },
    { text: (c) => `受け取った作品は、購入した作品と同じ条件（${c.ref("use")}から${c.ref("photobook")}まで）で利用できます。` },
    { text: "カードの有効期限は、カードまたは受け取りのページに表示します。期限を過ぎたカードは使えません。すでに持っている作品のカードのシリアルコードを入力しても、カードは使われません。" },
    { text: "カードの紛失・盗難・破損や、シリアルコードを他人に知られたことにより作品を受け取れなくなった場合、運営者はカードの再発行・返金をしません（運営者の責めに帰すべき事由による場合を除きます）。使われる前にカード番号またはシリアルコードをお問い合わせ窓口に知らせていただければ、そのカードを使えなくすることができます。印刷の不備でシリアルコードが読めない場合は、お問い合わせ窓口に知らせてください。確認のうえ対応します。" },
    { text: "盗難・偽造その他不正な方法で入手されたカードは、運営者が使えなくすることがあります。そのカードで受け取った作品は、受け取った後でも利用の権利を取り消すことがあります。" },
    { text: (c) => `カードの代金の返品・返金は、カードを販売した事業者の定めによります。受け取った作品は、作品に不具合がある場合（${c.ref("refund")}）を除き、返金の対象になりません。` },
  ] },
  { id: "withdraw-work", heading: "作品の配信停止と販売終了", paras: [
    { text: "運営者は、権利者との契約の終了、法令や権利上の問題その他やむを得ない理由があるときは、作品または購入特典の販売・配信を停止できます。" },
    { text: `購入済みの作品の再生・閲覧を止める場合は、できる限り事前に本サービス上で知らせます。その場合の扱いは、${tbd("購入済みの作品を止めるときの補償。案：代金の全額を返金する")}とします。` },
  ] },
  { id: "refund", heading: "返品・返金", paras: [
    { text: "作品はデジタルコンテンツのため、購入後の返品・キャンセル・返金は、原則としてできません。" },
    { text: {
      web: (c) => `Web 購入の作品に不具合があり（再生できない、ファイルが壊れているなど）、運営者のサポートでも解決できない場合は、購入の時期にかかわらず代金を返金します。ストア購入の作品は、${c.ref("refund", "store")}によります。`,
      app: "作品に不具合がある場合（再生できない、表示できないなど）は、お問い合わせ窓口にご連絡ください。",
    } },
    { id: "accidental", text: { web: "Web 購入の作品を誤って購入した場合は、次のすべてを満たすときに限り、返金します。", app: null }, items: [
      `購入日を含めて ${REFUND_WINDOW_DAYS} 日以内（日本時間。購入日を 1 日目とし、${REFUND_WINDOW_DAYS} 日目の 23 時 59 分まで）に、お問い合わせ窓口に申し出たこと`,
      "その購入でファイルの保存をしていないこと",
      `作品の再生が、全体の ${pct}% 未満であること（運営者が記録している再生の位置で判断します）`,
    ] },
    { text: { web: (c) => `運営者は、返金の申し出が繰り返されるなど、不正な利用のおそれがあると判断した場合は、${c.ref("refund", "accidental")}の返金をお断りすることがあります。`, app: null } },
    { id: "store", text: "ストア購入の返金は、App Store または Google Play の規定と手続きに従います。運営者は、ストア購入の返金を行うことも、ストアの判断を変えることもできません。" },
    { text: {
      web: "返金を受けた作品は、再生・閲覧できなくなります（オフライン再生のダウンロード、端末に保存した写真集と購入特典を含みます）。保存したファイルは削除してください。",
      app: "返金を受けた作品は、再生・閲覧できなくなります（オフライン再生のダウンロード、端末に保存した写真集と購入特典を含みます）。",
    } },
    { text: { web: "Web 購入の返金は、購入に使った支払方法に対して行います。", app: null } },
  ] },
  { id: "prohibited", heading: "禁止事項", paras: [
    { text: "利用者は、次のことをしてはいけません。", items: [
      "作品・購入特典を録音・録画・複製し、または第三者に配布・送信・公開すること（SNS・動画サイト・ファイル共有を含みます）",
      "作品を AI の学習・音声の複製・合成に使うこと",
      "作品に含まれる購入コードその他の識別情報を消したり、改変したりすること",
      "本サービスの保護の仕組みを回避し、または本サービスを解析・改変すること",
      "アカウントを他人と共有し、または他人のアカウントを使うこと",
      "返金の制度を不正に利用すること",
      "出演者・権利者・他の利用者・運営者の権利や名誉を侵害すること",
      "法令や公序良俗に反すること、その他運営者が不適切と判断する行為",
    ] },
  ] },
  { id: "suspend", heading: "利用の停止", paras: [
    { text: (c) => `利用者が${c.ref("prohibited")}に違反した場合その他この規約に違反した場合、運営者は事前の通知なく、アカウントの利用を停止し、または作品の再生を止めることができます。この場合、代金は返金しません。` },
  ] },
  { id: "leave", heading: "退会", paras: [
    { text: { web: "利用者は、アプリまたは Web サイトからいつでも退会できます。", app: "利用者は、アプリの「Me」タブからいつでも退会できます。" } },
    { text: "退会すると、購入した作品・購入特典は再生・閲覧できなくなり、退会の取り消しはできません。ストア購入の代金は、退会しても返金されません（ストアの返金の手続きとは別です）。" },
    { text: "会計のために必要な購入の記録は、個人を特定しない形で保存します。詳しくはプライバシーポリシーに定めます。" },
  ] },
  { id: "service", heading: "サービスの変更・中断・終了", paras: [
    { text: "運営者は、保守・障害・その他の理由で、本サービスの全部または一部を一時的に中断できます。" },
    { text: `運営者は、本サービスを終了する場合は、終了の${tbd("告知の期間。案：3 か月")}前までに本サービス上で知らせます。終了後の購入済み作品の扱いは、${tbd("終了時の扱い（返金・ファイルの提供など）")}とします。` },
  ] },
  { id: "liability", heading: "責任", paras: [
    { text: "運営者は、本サービスと作品が利用者の特定の目的に合うこと、すべての端末で動作することを保証しません。動作環境は特定商取引法に基づく表記に示します。" },
    { text: "運営者の故意または重大な過失による場合を除き、運営者が利用者に負う損害賠償の責任は、利用者が損害の原因となった作品に支払った代金の額を上限とします。" },
    { text: "前項は、消費者契約法その他の法令により運営者の責任を制限できない場合には適用しません。" },
  ] },
  { id: "privacy", heading: "個人情報", paras: [
    { text: "運営者は、利用者の個人情報をプライバシーポリシーに従って取り扱います。" },
  ] },
  { id: "notice", heading: "連絡", paras: [
    { text: "運営者から利用者への連絡は、本サービス上での表示または登録されたメールアドレスへの送信で行います。利用者から運営者への連絡は、お問い合わせ窓口で受け付けます。" },
  ] },
  { id: "law", heading: "準拠法・裁判管轄", paras: [
    { text: (c) => `この規約は日本法に従って解釈します。本サービスに関する紛争は、${c.op.court ?? tbd("運営者の所在地を管轄する地方裁判所")}を第一審の専属的合意管轄裁判所とします。` },
  ] },
];

const PRIVACY: ArticleSrc[] = [
  { id: "scope", heading: "適用", paras: [
    { text: (c) => `このプライバシーポリシーは、${c.op.seller ?? tbd("運営者名")}（以下「運営者」）が提供する${c.brand}（アプリと Web サイトを含みます。以下「本サービス」）での、利用者の個人情報の取り扱いを定めます。` },
    { text: "運営者は、個人情報の保護に関する法律その他の法令とこのポリシーに従って、個人情報を取り扱います。" },
  ] },
  { id: "collect", heading: "取得する情報", paras: [
    { text: "運営者は、本サービスの提供のために、次の情報を取得します。", items: [
      "アカウント：メールアドレス、本サービスの中で使う利用者 ID。ログインはメールアドレスに届く確認コードで行い、パスワードは取得しません。",
      { web: "購入：購入した作品、日時、金額、購入の経路（App Store、Google Play、Web サイト）、ストアまたは決済代行会社の取引番号、返金・取り消しの記録。クレジットカードの番号は決済代行会社が直接受け取り、運営者は取得しません。",
        app: "購入：購入した作品、日時、金額、購入の経路（App Store、Google Play）、ストアの取引番号、返金・取り消しの記録。支払いの情報（カード番号など）は各ストアが取り扱い、運営者は取得しません。" },
      { web: "利用の記録：Like したキャストとお知らせの設定、作品ごとの最後に再生した位置、プレイリスト、作品のファイルを保存したかどうか。",
        app: "利用の記録：Like したキャストとお知らせの設定、作品ごとの最後に再生した位置、プレイリスト。" },
      "端末：アプリが端末の中で作る識別子（オフライン再生・表示の権利の確認に使います。広告用の識別子ではありません）、お知らせを受け取る設定にしたときの通知用トークン、端末の種類（iOS / Android）。",
      { shop: "グッズ・くじ：注文の内容、くじの結果、支払いの記録。グッズとグッズの賞のお届け先（氏名・住所・電話番号）は、決済代行会社の決済画面で入力されたものを受け取ります。くじを購入する方の生まれた年と月（ご本人の申告。日は取得しません）。" },
      { gift: { web: "プレゼント：贈った方が入力した送り主の名前とメッセージ、カードの種類、受け取った利用者と受け取りの日時。贈る相手の連絡先・住所は取得しません。", app: null } },
      { card: { web: "ダウンロードカード：受け取ったカードの番号、作品、受け取った利用者と日時。シリアルコードは、照合のための値だけを保存し、シリアルコードそのものは保存しません。", app: null } },
      "お問い合わせ：お問い合わせの内容、お知らせいただいたサポート ID・注文番号、やりとりの記録。",
      "通信の記録：IP アドレス、ブラウザ・アプリの種類、アクセスの日時など、サーバーとホスティング事業者が自動的に記録する情報。",
    ] },
  ] },
  { id: "notcollect", heading: "取得しない情報", paras: [
    { text: "本サービスは、位置情報、連絡先、端末に保存された写真、マイク、広告用の識別子（IDFA / AAID）を取得しません。広告やトラッキングのための外部のツールを使いません。" },
  ] },
  { id: "purpose", heading: "利用目的", paras: [
    { text: "運営者は、取得した情報を次の目的で利用します。", items: [
      "本人の確認とログインのため",
      "購入した作品・購入特典の提供、購入の復元、オフライン再生・表示の権利の管理のため",
      { web: "代金の決済、返金・取り消しへの対応のため（誤って購入した場合の返金は、購入日、ファイルの保存の有無、再生の割合で判断します）",
        app: "購入の確認、返金・取り消しへの対応のため" },
      { shop: "グッズ・くじの販売、グッズの発送、お届けについてのご連絡のため" },
      { shop: "18 歳未満の方のくじの購入金額の上限を守るため（生まれた年と月だけを使います）" },
      { gift: { web: "プレゼントを相手に届け、受け取りの状況を贈った方にお知らせするため", app: null } },
      { card: { web: "ダウンロードカードで作品を届け、カードの不正な利用を防ぐため（シリアルコードの確認の回数を、接続元ごとに数えて制限します）", app: null } },
      "お問い合わせへの対応、本人の確認のため",
      "Like したキャストの新作のお知らせのため（利用者がお知らせをオンにした場合だけ）",
      { shop: "ご注文のグッズを発送したことのお知らせのため（利用者がお知らせをオンにした場合だけ）" },
      { web: "ご注文についてのお知らせをメールで送るため（アプリのお知らせが届いた場合は送りません。広告のメールは送りません。アカウントのページで止められます）",
        app: "ご注文についてのお知らせをメールで送るため（広告のメールは送りません。お知らせのメールは止められます。止め方はメールに記載します）" },
      "不正な利用・不正な転載の防止と調査、本サービスの安全の確保のため",
      "キャスト・事務所への分配金の計算のため（作品ごとの売上を集計します。購入者を特定できる情報は渡しません）",
      "本サービスの改善のため（個人と結び付かない集計の情報を使います）",
      "規約の変更など、重要なお知らせのため",
      "法令に基づく記録の保存のため",
    ] },
  ] },
  { id: "mark", heading: "購入コードの埋め込み", paras: [
    { text: "写真集の写真、購入特典の壁紙など一部の画像には、購入を識別するための情報（購入コード）を目に見えない形で埋め込みます。" },
    { text: "購入コードは、画像が本サービスの外に転載されたときに、もとの購入を調べるためだけに使います。購入コードから分かる購入者の情報を公表することはありません。法令に基づく場合を除き、第三者に提供しません。" },
  ] },
  { id: "counts", heading: "利用状況の集計", paras: [
    { text: "作品ページの表示、試聴、再生の回数は、日ごとの合計だけを記録します。利用者 ID、端末の識別子、IP アドレスとは結び付けません。" },
    { text: { web: "ブラウザで「トラッキングの拒否」（Global Privacy Control または Do Not Track）を設定している場合は、回数を送信しません。", app: null } },
  ] },
  { id: "provide", heading: "第三者への提供", paras: [
    { text: "運営者は、次の場合を除き、利用者の同意なく個人データを第三者に提供しません。", items: [
      "法令に基づく場合",
      "人の生命、身体または財産の保護のために必要で、本人の同意を得ることが難しい場合",
      "国の機関などの法令の定める事務に協力する必要がある場合で、本人の同意を得るとその事務に支障が出るおそれがある場合",
      (c) => `${c.ref("outsource")}の委託をする場合`,
    ] },
    { text: "キャスト・事務所には、作品ごとの売上の集計を渡し、購入者の氏名・メールアドレスなど購入者を特定できる情報は渡しません。" },
    { gift: true, text: { web: "プレゼントの送り主の名前とメッセージは、贈った方が受け取り用のリンクを送った相手（リンクを開いた方）に表示します。贈った方には、受け取られたかどうかと受け取りの日時を表示し、受け取った方のメールアドレスなどは表示しません。受け取る方がすでにその作品を持っていて送り主に戻した場合は、贈った方に「すでに持っていたため戻ってきた」ことを表示します（戻す前の確認画面でお知らせします）。", app: null } },
  ] },
  { id: "outsource", heading: "業務の委託と外部のサービス", paras: [
    { text: "運営者は、本サービスの提供に必要な範囲で、次の事業者に個人データの取り扱いを委託します。委託先は、委託した業務のためだけに情報を取り扱います。", items: [
      "Supabase：ログインと、データベースへの保存",
      "Cloudflare：作品の保存と配信",
      { web: `${tbd("Web サイトとサーバーのホスティング事業者")}：Web サイトとサーバーの運用`, app: `${tbd("サーバーのホスティング事業者")}：サーバーの運用` },
      `${tbd("メールの送信事業者")}：ログインの確認コードと、ご注文のお知らせのメールの送信（メールアドレスと、お知らせの内容を渡します）`,
      "RevenueCat：アプリ内課金の購入の確認（利用者 ID と購入の記録）",
      "Apple・Google：アプリ内課金の決済、お知らせの配送",
      "Expo：お知らせの送信（お知らせをオンにした場合だけ。初期の設定では、キャスト名・作品名・商品名を送りません）",
      { web: "Stripe：Web サイトでの購入の決済", app: null },
      { shop: { web: "Stripe：グッズ・くじの決済と、決済画面で入力されたお届け先の受け取り", app: "Stripe：グッズ・くじの決済と、決済画面で入力されたお届け先の受け取り" } },
      { shop: `${tbd("配送事業者・発送の委託先")}：グッズの発送（お届け先の氏名・住所・電話番号を渡します）` },
    ] },
    { text: `これらの事業者の多くは米国などの外国の事業者で、情報が外国で保存・処理されることがあります。外国にある事業者に個人データを取り扱わせるときは、法令に従って必要な措置をとります。各事業者の所在国、その国の個人情報の保護の制度、事業者がとっている措置についての情報は、${tbd("示し方。案：このポリシーの別表に記載する、または請求に応じて提供する")}。` },
  ] },
  { id: "device", heading: "端末に保存する情報", paras: [
    { text: "アプリは、ログインの状態、オフライン再生・表示の権利、ダウンロードした作品、保存した写真集と購入特典を端末に保存します。保存した写真集は暗号化し、そのための鍵は端末の安全な保存領域に置きます。ダウンロードした作品、保存した写真集と購入特典は、端末のバックアップ（iCloud・パソコンへのバックアップなど）に含めません。" },
    { text: "ログアウトすると、そのアカウントの作品・権利・鍵を端末から削除します。" },
  ] },
  { id: "cookie", heading: "Cookie など", only: "web", paras: [
    { text: "Web サイトは、ログインの状態を保つために Cookie とブラウザの保存領域を使います。広告やトラッキングのための Cookie は使いません。" },
  ] },
  { id: "security", heading: "安全管理のための措置", paras: [
    { text: "運営者は、個人データの漏えい・滅失・毀損を防ぐため、次の措置をとります。", items: [
      "通信の暗号化（HTTPS）",
      "データベースは、利用者が自分の情報だけを扱えるようにし、管理用の鍵はサーバーだけに置く",
      "運営スタッフの権限を役割ごとに分け、管理画面での操作を記録する",
      "作品のファイルは公開しない保存領域に置き、短い時間だけ有効な許可で配信する",
      "外国の事業者を使うときは、その国の個人情報の保護の制度を把握したうえで措置をとる",
    ] },
  ] },
  { id: "retention", heading: "保存期間と退会", paras: [
    { text: "アカウントの情報は、退会するまで保存します。" },
    { text: "退会すると、メールアドレス、プロフィール（登録した生年月を含みます）、Like したキャスト、再生の位置、プレイリスト、お知らせの設定と端末の登録、オフライン再生・表示の権利を削除します。" },
    { text: `購入と返金の記録は、会計と法令に基づく記録のため、利用者と結び付かない形にして${tbd("保存期間。案：7 年（税法上の帳簿の保存期間）")}保存します。` },
    { shop: true, text: `グッズのお届け先（氏名・住所・電話番号）は、発送または取り消しから ${SHOP_ADDRESS_KEEP_DAYS} 日後、または退会したとき（発送前の注文は、発送した後）に削除します。注文とくじの結果は、購入の記録として保存します。` },
    { gift: true, text: { web: "プレゼントを贈った方が退会すると、送り主の名前とメッセージを削除します。受け取られていないプレゼントは、その後も受け取れます。", app: null } },
    { text: `お知らせの送信の履歴は 90 日、通信の記録は${tbd("保存期間。案：90 日")}、お問い合わせの記録は${tbd("保存期間。案：対応の完了から 3 年")}で削除します。` },
  ] },
  { id: "request", heading: "開示などの請求", paras: [
    { text: "利用者は、運営者が保有する自分の個人データについて、利用目的の通知、開示、訂正・追加・削除、利用の停止・消去、第三者への提供の停止、第三者への提供の記録の開示を請求できます。" },
    { text: (c) => `請求は${c.ref("contact")}の窓口で受け付けます。ご本人（または代理人）であることを確認したうえで、法令に従って遅滞なく対応します。手数料は${tbd("手数料。案：無料")}です。` },
    { text: { web: "退会は、アプリの「Me」タブ、または Web サイトの「アカウントの削除（退会）」のページ（/account/delete）からいつでもできます。", app: "退会は、アプリの「Me」タブからいつでもできます。" } },
  ] },
  { id: "minors", heading: "未成年の方", paras: [
    { text: "未成年の方は、親権者など法定代理人の同意を得てから本サービスを利用してください。" },
  ] },
  { id: "change", heading: "このポリシーの変更", paras: [
    { text: "運営者は、法令の変更や本サービスの変更に合わせて、このポリシーを変更することがあります。重要な変更は、本サービス上で事前に知らせます。法令で本人の同意が必要な変更は、同意を得てから行います。" },
  ] },
  { id: "contact", heading: "事業者の情報とお問い合わせ窓口", paras: [
    { text: "個人情報の取り扱いに関するお問い合わせ・苦情・請求の窓口は次のとおりです。", items: [
      (c) => `事業者：${c.op.seller ?? tbd("法人名または氏名")}`,
      (c) => `所在地：${c.op.address ?? tbd("住所")}`,
      (c) => `代表者：${c.op.representative ?? tbd("代表者の氏名（法人の場合）")}`,
      (c) => `窓口：${c.op.email ?? tbd("問い合わせ用メールアドレス")}${c.op.contactUrl ? `（お問い合わせフォーム：${c.op.contactUrl}）` : ""}`,
    ] },
  ] },
];

// ---------------------------------------------------------------------------------------------
// Rendering

export interface LegalParagraph { no: number | null; text: string; items: string[] }
export interface LegalArticle { no: number; heading: string; paras: LegalParagraph[] }
export interface RenderedTerms { title: string; articles: LegalArticle[]; supplement: string; unfilled: string[] }
export interface LegalRow { label: string; value: string }
export interface RenderedTokushoho { title: string; rows: LegalRow[]; unfilled: string[] }

const pick = (t: VTxt, v: LegalVariant): Txt | null =>
  typeof t === "object" && t !== null && "web" in t ? t[v] : (t as Txt);
const pickF = (t: FTxt, v: LegalVariant, f: LegalFeatures): Txt | null =>
  typeof t === "object" && t !== null && "shop" in t ? (f.shop ? pick(t.shop, v) : null)
    : typeof t === "object" && t !== null && "gift" in t ? (f.gifts ? pick(t.gift, v) : null)
      : typeof t === "object" && t !== null && "card" in t ? (f.cards ? pick(t.card, v) : null)
        : pick(t as VTxt, v);
const run = (t: Txt, c: Ctx) => (typeof t === "function" ? t(c) : t);

function unfilledIn(texts: string[]): string[] {
  const found = texts.flatMap((t) => t.match(LEGAL_TBD_PATTERN) ?? []);
  return [...new Set(found)];
}

/** Article documents (terms, privacy policy): numbering, per-variant clauses, cross references. */
function renderArticles(src: ArticleSrc[], variant: LegalVariant, brand: string, op: LegalOperator, title: string, supplement: string, f: LegalFeatures): RenderedTerms {
  // Pass 1: what this variant (and the features switched on) keeps, and the numbers it ends up with.
  const kept = src.filter((a) => (!a.only || a.only === variant) && (!a.shop || f.shop) && (!a.gift || f.gifts) && (!a.card || f.cards)).map((a) => ({
    a,
    paras: a.paras.filter((p) => pick(p.text, variant) !== null && (!p.shop || f.shop) && (!p.gift || f.gifts) && (!p.card || f.cards)),
  }));
  const numbers = new Map<string, { no: number; paras: Map<string, number> }>();
  kept.forEach(({ a, paras }, i) => {
    const pm = new Map<string, number>();
    paras.forEach((p, j) => { if (p.id) pm.set(p.id, j + 1); });
    numbers.set(a.id, { no: i + 1, paras: pm });
  });
  const ref = (article: string, para?: string) => {
    const n = numbers.get(article);
    if (!n) throw new Error(`legal: ${variant} refers to article "${article}", which it leaves out`);
    if (!para) return `第${n.no}条`;
    const p = n.paras.get(para);
    if (!p) throw new Error(`legal: ${variant} refers to paragraph "${article}/${para}", which it leaves out`);
    return `第${n.no}条第${p}項`;
  };
  const c: Ctx = { variant, brand, op, ref };

  // Pass 2: the text.
  const articles = kept.map(({ a, paras }, i): LegalArticle => ({
    no: i + 1,
    heading: a.heading,
    paras: paras.map((p, j) => ({
      no: paras.length > 1 ? j + 1 : null,
      text: run(pick(p.text, variant) as Txt, c),
      items: (p.items ?? []).map((it) => pickF(it, variant, f)).filter((t): t is Txt => t !== null).map((t) => run(t, c)),
    })),
  }));
  const all = [supplement, ...articles.flatMap((a) => a.paras.flatMap((p) => [p.text, ...p.items]))];
  return { title, articles, supplement, unfilled: unfilledIn(all) };
}

export function renderTerms(variant: LegalVariant, brand: string, op: LegalOperator, features: LegalFeatures = {}): RenderedTerms {
  return renderArticles(TERMS, variant, brand, op, `${brand} 利用規約`, `附則：この規約は、${op.effectiveDate ?? tbd("施行日")}から施行します。`, features);
}

/** プライバシーポリシー (ADR-0025 追記): what the service really collects, per variant. */
export function renderPrivacy(variant: LegalVariant, brand: string, op: LegalOperator, features: LegalFeatures = {}): RenderedTerms {
  return renderArticles(PRIVACY, variant, brand, op, `${brand} プライバシーポリシー`, `附則：このポリシーは、${op.effectiveDate ?? tbd("制定日")}から適用します。`, features);
}

export function renderTokushoho(variant: LegalVariant, op: LegalOperator, features: LegalFeatures = {}): RenderedTokushoho {
  const phone = op.phone ? (op.phoneHours ? `${op.phone}（受付時間：${op.phoneHours}）` : op.phone) : tbd("電話番号と受付時間");
  const mail = op.email
    ? (op.contactUrl ? `${op.email}（お問い合わせフォーム：${op.contactUrl}）` : op.email)
    : tbd("問い合わせ用メールアドレス");
  const appOs = tbd("アプリの対応 OS。案：iOS 17 以上・Android 10 以上。公開前の実機の確認で決める");
  const web = variant === "web";
  const rows: LegalRow[] = [
    { label: "販売事業者", value: op.seller ?? tbd("法人名または氏名") },
    { label: "運営統括責任者", value: op.manager ?? tbd("氏名") },
    { label: "所在地", value: op.address ?? tbd("住所") },
    { label: "電話番号", value: phone },
    { label: "メールアドレス", value: mail },
    { label: "販売価格", value: web ? "各作品ページに税込で表示します。アプリと Web で異なる場合があります。" : "各作品の購入画面に税込で表示します。" },
    { label: "商品代金以外の必要料金", value: "インターネット接続の通信料はお客様のご負担です。" },
    { label: "支払方法", value: web ? "Web：クレジットカード等（決済画面で選べるもの）。アプリ：App Store または Google Play の決済。" : "App Store または Google Play の決済。" },
    { label: "支払時期", value: web ? "Web：決済画面で支払いを完了した時点。アプリ：各ストアの規定によります。" : "各ストアの規定によります。" },
    { label: "提供時期", value: "支払いの確認後すぐに、ライブラリで再生・閲覧できます。" },
    { label: "販売数量", value: web && features.gifts ? "同じ作品は 1 つのアカウントにつき 1 点です（プレゼントとして購入する場合を除きます）。" : "同じ作品は 1 つのアカウントにつき 1 点です。" },
    {
      label: "返品・キャンセル",
      value: web
        ? `デジタルコンテンツのため、購入後の返品・キャンセルは原則できません。ただし、(1) Web で購入した作品に不具合があり、サポートでも解決できない場合は返金します。(2) Web で購入した作品を誤って購入した場合で、購入日を含めて ${REFUND_WINDOW_DAYS} 日以内に申し出があり、その作品のファイルを保存しておらず、再生が全体の ${pct}% 未満のときは返金します。アプリで購入した作品は、App Store または Google Play の規定によります。返金した作品は再生・閲覧できなくなります。`
        : "デジタルコンテンツの性質上、原則としてできません。返金は App Store または Google Play の規定によります。作品の不具合はお問い合わせください。返金を受けた作品は再生・閲覧できなくなります。",
    },
    { label: "動作環境", value: web ? `アプリ：${appOs}。Web：最新版の Chrome、Safari、Edge、Firefox。` : `${appOs}。` },
    {
      label: "特別な販売条件",
      value: web
        ? `ファイルの保存は、作品ページに「保存できる」と表示した作品だけです。オフライン再生・表示はアプリで音声・写真集・購入特典を合わせて ${OFFLINE_DEVICE_LIMIT} 台まで、${OFFLINE_LICENSE_DAYS} 日ごとにオンラインでの更新が必要です。`
        : `オフライン再生・表示は音声・写真集・購入特典を合わせて ${OFFLINE_DEVICE_LIMIT} 台まで、${OFFLINE_LICENSE_DAYS} 日ごとにオンラインでの更新が必要です。`,
    },
  ];
  if (web && features.gifts) {
    rows.push(
      { label: "プレゼントの支払方法", value: "クレジットカード（決済画面で入力）。決済画面で支払いを完了した時点でお支払いいただきます。" },
      { label: "プレゼントの引渡時期", value: "支払いの確認後に受け取り用のリンクを表示します。リンクを開いてログインした方のライブラリに、受け取った時点で追加します。受け取りの期限は支払いから 180 日です。" },
      { label: "プレゼントの取り消し・返金", value: "受け取られる前（期限が過ぎたもの、相手がすでに持っていて戻されたものを含みます）は、取り消して代金の全額を返金します。受け取られた後は、作品の不具合の場合を除き返金できません。" },
    );
  }
  if (features.shop) {
    rows.push(
      { label: "グッズ・くじの販売価格と送料", value: "各商品ページに税込で表示します。送料は 1 回のお支払いごとで、商品ページと決済画面に表示します（カートで複数のグッズをまとめて買う場合は、そのうち最も高い送料を 1 回だけいただきます）。" },
      {
        label: "グッズ・くじの支払方法と時期",
        value: web
          ? "グッズとグッズが当たるくじ：クレジットカード等（決済画面で選べるもの）。決済画面で支払いを完了した時点。デジタル特典が当たるくじ：Web はクレジットカード等、アプリは App Store または Google Play の決済。"
          : "グッズとグッズが当たるくじ：ブラウザで開く決済画面でクレジットカード等（決済画面で選べるもの）。支払いを完了した時点。デジタル特典が当たるくじ：App Store または Google Play の決済。",
      },
      { label: "グッズの引渡時期", value: "商品ページに表示する時期に発送します（日本国内のみ）。くじで当たったデジタル特典は、支払いの確認後すぐに表示できます。" },
      {
        label: "グッズ・くじの返品・交換",
        value: `お客様のご都合による返品・交換はお受けできません。初期不良・破損・誤配送の場合は、到着から ${SHOP_DEFECT_DAYS} 日以内にご連絡いただければ、交換または返金します（送料は当方負担）。くじの結果が決まった後の取り消し・引き直しはできません。デジタル特典が当たるくじは返品できません${web ? "（アプリでの購入は各ストアの規定によります）" : "（各ストアの規定によります）"}。`,
      },
      { label: "くじの内容", value: "ボックス式・ハズレなし。賞の種類と数は商品ページに表示し、1 回ごとに残っている賞の中から残りの数に比例した確率で選ばれます（選ばれた賞は戻りません）。ラストワン賞がある場合は、ボックスの最後の 1 回を引いた方に差し上げます。" },
      { label: "グッズ・くじの販売数量", value: "商品ページに表示する在庫・くじの残りの数まで。1 回の注文の上限は商品ページに表示します。" },
    );
  }
  return { title: "特定商取引法に基づく表記", rows, unfilled: unfilledIn(rows.map((r) => r.value)) };
}

/** Final only when nothing is left to fill AND the operator approved the reviewed text. */
export function legalIsFinal(rendered: { unfilled: string[] }, op: LegalOperator): boolean {
  return op.approved && rendered.unfilled.length === 0;
}

/** Splits text into plain parts and 運営者確認待ち markers, for highlighting. */
export function splitLegalText(text: string): { text: string; tbd: boolean }[] {
  const out: { text: string; tbd: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(LEGAL_TBD_PATTERN)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at), tbd: false });
    out.push({ text: m[0], tbd: true });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), tbd: false });
  return out;
}
