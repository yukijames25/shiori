# しおりデータの形（agency プロトタイプ）

旅行会社が確定させた手配から、オフラインで開けるしおり HTML を作るためのデータです。
`render.mjs` がこの JSON を1枚の HTML に変えます。例は `fixtures/sg_trip.json`（シンガポール 5日間、予約番号は架空）です。

## 決まりごと

- **文章のフィールドはすべてエスケープして表示します。** HTML は書けません。太字だけ `**ここ**` で書けます。
- **出典 `src`**：時刻・料金・営業時間・予約番号の正しさを示します。
  - 形：`{ "kind": "booking" | "official" | "timetable" | "user" | "ai", "ref": "どこで確かめたか", "checked": "YYYY-MM-DD" }`
  - `kind: "ai"` の値は「未確認」として表示します。
  - `validate.mjs` は、時刻か料金を持つ項目に出典がない場合と、出典が `ai` の場合を一覧にします。
- **予定・見積もり `planned`**（timeline / budget の項目だけ）：`"planned": true, "plannedNote": "理由", "plannedChecked": "YYYY-MM-DD"`
  - 「この行の時刻・金額は外の事実ではなく、自分たちで決めた予定・見積もり」という担当者の確認です。`validate.mjs` はこの行に出典がなくてもエラーにしません。
  - Studio では、行ごとの「予定・見積もりにする…」で理由を書き、確認のチェックを入れたときだけ付きます。複製・取り込み・まとめて入れる操作では付かず、引き継ぎもしません。
  - 便・時刻表・営業時間・料金・予約番号には使いません（出典を付けます）。エラーを消すためだけに付けたり、「約」「目安」を書き足したりしません。確かめていない値は `src: { kind: "ai", ref, checked }` にします。
- 座標は `[緯度, 経度]` です。

## 全体

```jsonc
{
  "version": 1,
  "agency": { "name", "tagline", "color", "contact", "footer" },     // 会社のロゴ・色・連絡先
  "trip": {
    "eyebrow", "title", "subtitle", "rev": { "version", "note" },
    "start": "YYYY-MM-DD", "end": "YYYY-MM-DD", "timezone",
    "currency": { "local": "SGD", "home": "JPY", "rate": 113, "rateSrc": src },
    "base": { "name", "address", "tel", "at": [lat, lng] },
    "brandBar": ["#色", ...]                                          // 表紙の帯
  },
  "days": [ Day ],
  "memo": { "title", "sections": [ Section ] }                       // 最後のタブ
}
```

## Day

```jsonc
{
  "date": "YYYY-MM-DD", "label": "DAY 1", "title", "chips": ["XX101", ...],
  "now": "今日のひと言（**太字**可）",
  "routeLink": { "label", "from": [lat,lng], "to": [lat,lng], "mode": "transit|walking|driving", "via": [[lat,lng]] },
  "map": { "caption", "pins": [ { "n": "1", "label", "at": [lat,lng], "color" } ],
           "lines": [ { "color", "from": "1", "to": "2", "dashed": false } ] },
  "sections": [ Section ]
}
```

## Section（`kind` で種類を分ける）

| kind | 中身 |
|---|---|
| `timeline` | `items: [{ time, title, note, hi, src }]` |
| `route` | `steps: [{ type: "stop", n, name, code, color, sub, tip } \| { type: "leg", line, color, dir, facts, dashed }]` |
| `flights` / `bookings` | `items: [{ tag, title, note, src }]`（予約のまとめにも使う） |
| `meals` | `note, cands: [{ rank, name, tag, desc, hours, at, place, mode, src }]` |
| `legs` | `note, legs: [{ title, dist, note, from, to, toName, mode }]`（徒歩区間のリンク集） |
| `notes` | `items: ["文", ...]`, `tip` |
| `budget` | `items: [{ label, amount, note }]`, `total`, `tip` |
| `promo` | 旅行会社の提案枠。`head, body, notes, at, place, mode, offer`（`offer` があれば「この会社で予約」ボタン） |
| `checklist` | `items: ["文", ...]` |

各 Section は `title` と `open`（最初から開くか）を持ちます。

## 前回のしおりの写し（Studio v3）

- 前回のしおりを複製すると、出典が `booking`（予約）・`user`（お客様）だった項目は、前のお客様の事実なので
  `src: { "kind": "ai", "ref": "前回のしおりの写し「保存名」（前回：予約・確認先）。今回の予約・お客様で確かめる", "checked": 複製した日 }` になります。
  新しい欄は足していません。`ref` が「前回のしおりの写し」で始まる `ai` の出典が、その印です。
- 今回の予約の候補を入れるとき、同じ便（フライト）・同じ日の同じ時刻（タイムライン）の写しの行は、今回の予約の行で置き換わります。
- `planned` は複製に引き継ぎません。`公式`・`時刻表` の出典と確認日はそのまま残ります（確認日は前回のまま）。
