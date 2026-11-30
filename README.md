# SHIORI（しおり）

旅行会社の担当者が、確定した手配から、お客様のスマートフォンで開く「旅のしおり」を作るためのツールです。

*Turn confirmed bookings into a one-file, offline travel itinerary your customers open on their phones — without letting AI invent times or prices.*

![SHIORI: 確定した手配を、電波なしで開ける 1 枚のしおりに。](assets/hero.png)

**できあがりの見本（架空の旅程）：[シンガポール 5 日間](https://yukijames25.github.io/shiori/sample-singapore.html) ／ [長崎 2泊3日](https://yukijames25.github.io/shiori/sample-nagasaki.html)**

オーダーメイドの旅行では、しおりを 1 件ごとに Word や Excel で作り直し、便やホテルが変わるたびに作り直すことになります。汎用の AI に頼むと、もっともらしい時刻や料金を埋めてしまいます。旅程表の誤りは、そのまま会社の責任とクレームにつながります。

SHIORI に入れるのは、**すでに確定した手配だけ**です。それを、画面の上に日付のタブがあり、今日の日付が自動で開き、電波がなくても開ける 1 枚の HTML に清書します。時刻と料金のひとつひとつに「どこで確かめたか（出典）」を付け、出典のない値は「未確認」と表示します。

## 何ができるか
*What it does*

| 機能 | 内容 |
|---|---|
| しおり（1 枚の HTML） | 日付タブ、今日のひと言、路線の色で塗った移動のカード、番号つきの地図、食事の候補、1 日の予算（現地通貨と円）、貴社のご提案の枠、版番号。電波がなくても開けます。 |
| SHIORI Studio | 担当者が使う編集画面です。この PC の中だけで動き（`127.0.0.1`）、`SHIORI-Studio.cmd` をダブルクリックすると開きます。 |
| 材料から作る | 予約確認メールを貼り付けて **この PC の中で** 読み取る（AI は使いません）。Excel・CSV の日程表を貼り付ける。前回のしおりを複製して日付をずらす。 |
| 点検 | 出典のない時刻・料金、日付の食い違い、前のお客様の予約番号の残りなどを、書き出す前に知らせます。 |
| 保存と回復 | 前の版（20 版）、ごみ箱、1 ファイルのバックアップ、壊れたファイルの読み込み時の回復。 |
| 渡し方 | 書き出した直後に、保存先・メール添付の仕方・QR コード（この PC の中で作る）を案内します。 |
| AI（任意・既定は使わない） | 取り込みと「この日のメモ」の 2 か所だけ。使うには、その都度、同意のチェックが要ります。AI が読んだ値も原文と照らし合わせ、合わなければ「未確認」にします。 |

![SHIORI Studio：前回のしおりを複製する画面](agency/studio/shots/10_v3_copy_previous.png)

## 測定結果
*Measured results*

実在の旅行会社の担当者には、まだ使ってもらっていません。下の数字は、架空の旅程と架空の予約確認メールを使った代役テストで測ったものです。時間は「1 操作あたりの秒数」を決めて足した見積もりです。詳しくは [agency/EVALUATION_studio.md](agency/EVALUATION_studio.md) と [agency/EVALUATION_import.md](agency/EVALUATION_import.md) に書いています。

| 場面 | 前（v2） | 後（v3） |
|---|---|---|
| 同じしおり（シンガポール 5 日間）を作り直す | 694 操作・70〜103 分 | **221 操作・19〜34 分**（中身の違い 0、HTML も同一） |
| 新しい旅（予約メール 6 通＋日程表） | 207 操作・19〜23 分 | **30 操作・約 3 分** |
| 前回のしおりを別のお客様に複製 | 52 操作・6〜10 分 | **22 操作・約 2 分**（前のお客様の予約は「未確認・前回の写し」になる） |

| 基準 | 測定値 |
|---|---|
| 予約確認メールの読み取り（AI なし） | 1 組目 59/59、2 組目 44/44。照合済みのまま出た誤りは 0 |
| QR コード | 別の実装（OpenCV）で 6/6 が元の文字に戻った |
| 自動テスト | `run_tests` 65、Studio 41、ブラウザ操作 31、AI メモ 17。すべて成功 |

**まだ分からないこと**：実在の予約メール（PDF からのコピー、HTML メール）をどのくらい読めるか。1 つのセルに 1 日分を書いた日程表は読めません。

## 使い方
*Quick start*

必要なのは [Node.js](https://nodejs.org/ja) 18 以上だけです。ほかに入れるものはありません（依存パッケージ 0）。

```bash
git clone https://github.com/yukijames25/shiori && cd shiori

# 担当者の画面（Windows は agency\SHIORI-Studio.cmd をダブルクリックでも可）
node agency/studio/server.mjs --open

# JSON から、しおりの HTML を書き出す
node agency/render.mjs agency/fixtures/sg_trip.json -o out/sg.html

# 点検だけ（見本の sg_trip には、出典が未確認の時刻・料金がわざと残してあり、22 件のエラーが出ます）
node agency/validate.mjs agency/fixtures/sg_trip.json

# テスト
node agency/tests/run_tests.mjs
node agency/studio/test.mjs
```

担当者向けの手順は [agency/MANUAL.md](agency/MANUAL.md)、導入を決める方向けの確認事項（個人情報、AI を使う場合の同意、オフライン運用）は [agency/ONBOARDING.md](agency/ONBOARDING.md)、データの形は [agency/SCHEMA.md](agency/SCHEMA.md) にあります。

## 個人情報の扱い
*Privacy*

- Studio は `127.0.0.1` にだけ待ち受け、起動のたびに変わる合言葉がないと開けません。画面からは外のサーバーへ通信できません（CSP）。
- 既定では AI を使いません。旅程も同意も、ブラウザの保存領域には置きません。データは `agency/studio/data/` にだけ保存します（Git の対象外）。
- このリポジトリに入っている名前・予約番号・旅程は、すべて架空です。

## 構成
*Layout*

```
agency/render.mjs     しおり JSON → 1 枚の HTML
agency/validate.mjs   点検（出典・日付・予定と事実の区別）
agency/import/        予約確認メールの取り込み（local.mjs は AI なし、ground.mjs は原文との照合）
agency/advise/        「この日のメモ」（AI・事実の照合つき）
agency/studio/        担当者の編集画面（server.mjs・app.html・ops.mjs・sheet.mjs・recover.mjs・qr.mjs）
agency/fixtures/      架空の旅程 2 本
agency/tests/         自動テストと、架空の予約確認メール
docs/                 見本のしおり（GitHub Pages）
```

## 限界
*Limitations*

- 予約・申し込み・決済はしません。しおりは、旅行条件書や確定書面の代わりにはなりません。
- 使う各パソコンに Node.js を入れる必要があります。
- 複製のとき、文の中に残った前のお客様の名前などは自動では見つけません（見つけるのは予約番号だけ）。
- お客様に渡す前の最終確認は、担当者の仕事です。

## License

MIT
