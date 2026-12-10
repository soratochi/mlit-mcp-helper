# 街のワンショット診断＆比較レポート（MLIT Geospatial MCP）

- 生成日時: 2026-12-08T13:30:09.339Z
- 対象レイヤー: `get_multi_api`（API `3, 5, 11, 13, 15, 25, 26, 29` / 検索半径 `425m`）

## 1. 横並び比較サマリー

| エリア | JIS5 | 代表地価（前年比） | 最寄駅（2024乗降客数） | 用途地域（建/容） | 250m人口 2020→2050 | 液状化傾向 | 洪水浸水想定 | 土砂警戒 | 医療機関 | 圧縮実績 |
| --- | :---: | --- | --- | --- | --- | --- | --- | :---: | :---: | --- |
| **東京都北区** | `13117` | 1,360,000(円/㎡) (12.4%) | 東十条 (45,690人) | 近隣商業地域 (80.0%/300.0%) | 1,560→1,493 (-4.3%) | やや液状化しやすい (後背湿地) | 荒川:0.5〜3.0m | なし | 41件 | 75.7 KB→spilled |
| **神奈川県横浜市西区** | `14103` | 690,000(円/㎡) (15.0%) | 戸部 (16,413人) | 商業地域 (80%/500%) | 2,094→2,165 (+3.4%) | 液状化しやすい (三角州・海岸低地) | 帷子川:0.5m未満 | なし | 23件 | 93.4 KB→spilled |
| **JR春日井駅** | `-` | 193,000(円/㎡) (5.5%) | 春日井 (28,784人) | 商業地域 (80%/400%) | 329→335 (+1.8%) | やや液状化しやすい (後背湿地) | 内津川:0.5〜3.0m / 庄内川:3.0〜5.0m | なし | 9件 | 182.5 KB→spilled |

## 2. エリア別ワンショット診断カード

### 東京都北区
- **基本位置**: JIS `13117` / 座標 `(35.7659, 139.72892)` / 3次メッシュ `53395518`
- **資産性（地価公示・調査 3件）**: 最高 **1,360,000(円/㎡)**（前年比 12.4% / 商業地 / 東京都北区東十条三丁目９番３４ / 東十条駅 160m）
- **交通（駅別乗降客数）**: 東十条（東日本旅客鉄道・東北線: 45,690人/日 / 2019比 94%）
- **医療インフラ**: 半径 425m 以内に **41 件**（例: 医療法人財団 明理会 明理会中央総合病院[病院]、医療法人社団 慈光会 八木病院[病院]、医療法人社団 田島厚生会 神谷病院[病院]、わたなべ耳鼻咽喉科、うえやま眼科）
- **都市計画（用途地域）**: 近隣商業地域（建ぺい率 80.0% / 容積率 300.0%）
- **将来推計人口（250mメッシュ `5339551834`）**: 2020年 1,560人 → 2030年 1,575人 → 2050年 1,493人 → 2070年 1,356人（65歳以上比率: 2025年 24.2% → 2050年 28.9%）
- **防災・地盤ハザード**: 液状化: やや液状化しやすい（地形: 後背湿地 / Lv.3） / 洪水浸水想定: 荒川 0.5〜3.0m / 土砂災害警戒区域: 該当なし
- **MCP 圧縮実績**: 生データ 75.7 KB → Spill-to-Disk / キャッシュ: `true`
- **不動産情報ライブラリ地図**: [公式マップで開く](https://www.reinfolib.mlit.go.jp/map?surveyYear=2025&layers=publicNotices&publicNotices=00&publicNotices=03&publicNotices=05&publicNotices=07&publicNotices=09&publicNotices=10&publicNotices=13&publicNotices=20&layers=surveys&publicNotices=00&publicNotices=03&publicNotices=05&publicNotices=07&publicNotices=09&publicNotices=10&publicNotices=13&publicNotices=20&layers=useAreaLayer&layers=medicalInstitution&layers=hospitalLayer&layers=clinicLayer&layers=dentalClinicLayer&layers=passengersByStationLayer&layers=liqueFactionLayer&layers=shinsuishin-layer&layers=sedimentDisasterArea&layers=dosekiryukeikaikuikiLayer&layers=kyukeishakeikaikuikiLayer&layers=jisuberikeikaikuikiLayer&x=35.7659&y=139.72892&zoom=16)

### 神奈川県横浜市西区
- **基本位置**: JIS `14103` / 座標 `(35.4568, 139.61859)` / 3次メッシュ `53391449`
- **資産性（地価公示・調査 7件）**: 最高 **690,000(円/㎡)**（前年比 15.0% / 商業地 / 神奈川県横浜市西区戸部町７丁目２４１番２外 / 高島町駅 150m）
- **交通（駅別乗降客数）**: 戸部（京浜急行電鉄・本線: 16,413人/日 / 2019比 97%）、平沼橋（相模鉄道・相鉄本線: 9,177人/日 / 2019比 103%）
- **医療インフラ**: 半径 425m 以内に **23 件**（例: 医療法人恵仁会松島病院[病院]、コンフォート横浜クリニック、平沼橋こどもみらいクリニック、一般社団法人横浜市西区医師会 西区休日急患診療所、吉村耳鼻咽喉科医院）
- **都市計画（用途地域）**: 商業地域（建ぺい率 80% / 容積率 500%）
- **将来推計人口（250mメッシュ `5339144934`）**: 2020年 2,094人 → 2030年 2,193人 → 2050年 2,165人 → 2070年 1,906人（65歳以上比率: 2025年 15.0% → 2050年 34.3%）
- **防災・地盤ハザード**: 液状化: 液状化しやすい（地形: 三角州・海岸低地 / Lv.2） / 洪水浸水想定: 帷子川 0.5m未満 / 土砂災害警戒区域: 該当なし
- **MCP 圧縮実績**: 生データ 93.4 KB → Spill-to-Disk / キャッシュ: `true`
- **不動産情報ライブラリ地図**: [公式マップで開く](https://www.reinfolib.mlit.go.jp/map?surveyYear=2025&layers=publicNotices&publicNotices=00&publicNotices=03&publicNotices=05&publicNotices=07&publicNotices=09&publicNotices=10&publicNotices=13&publicNotices=20&layers=surveys&publicNotices=00&publicNotices=03&publicNotices=05&publicNotices=07&publicNotices=09&publicNotices=10&publicNotices=13&publicNotices=20&layers=useAreaLayer&layers=medicalInstitution&layers=hospitalLayer&layers=clinicLayer&layers=dentalClinicLayer&layers=passengersByStationLayer&layers=liqueFactionLayer&layers=shinsuishin-layer&layers=sedimentDisasterArea&layers=dosekiryukeikaikuikiLayer&layers=kyukeishakeikaikuikiLayer&layers=jisuberikeikaikuikiLayer&x=35.4568&y=139.61859&zoom=16)

### JR春日井駅
- **基本位置**: JIS `-` / 座標 `(35.243, 136.9854)` / 3次メッシュ `52366798`
- **資産性（地価公示・調査 2件）**: 最高 **193,000(円/㎡)**（前年比 5.5% / 商業地 / 愛知県春日井市中央通１丁目９０番 / 春日井駅 0m）
- **交通（駅別乗降客数）**: 春日井（東海旅客鉄道・中央線: 28,784人/日 / 2019比 91%）
- **医療インフラ**: 半径 425m 以内に **9 件**（例: あいち心身クリニック、たかしまファミリークリニック、わかばこどもクリニック、医療法人啓生会 春日井セントラルクリニック、岩塚クリニック）
- **都市計画（用途地域）**: 商業地域（建ぺい率 80% / 容積率 400%）
- **将来推計人口（250mメッシュ `5236679822`）**: 2020年 329人 → 2030年 349人 → 2050年 335人 → 2070年 278人（65歳以上比率: 2025年 16.3% → 2050年 37.5%）
- **防災・地盤ハザード**: 液状化: やや液状化しやすい（地形: 後背湿地 / Lv.3） / 洪水浸水想定: 内津川 0.5〜3.0m・庄内川 3.0〜5.0m / 土砂災害警戒区域: 該当なし
- **MCP 圧縮実績**: 生データ 182.5 KB → Spill-to-Disk / キャッシュ: `false`
- **不動産情報ライブラリ地図**: [公式マップで開く](https://www.reinfolib.mlit.go.jp/map?surveyYear=2025&layers=publicNotices&publicNotices=00&publicNotices=03&publicNotices=05&publicNotices=07&publicNotices=09&publicNotices=10&publicNotices=13&publicNotices=20&layers=surveys&publicNotices=00&publicNotices=03&publicNotices=05&publicNotices=07&publicNotices=09&publicNotices=10&publicNotices=13&publicNotices=20&layers=useAreaLayer&layers=medicalInstitution&layers=hospitalLayer&layers=clinicLayer&layers=dentalClinicLayer&layers=passengersByStationLayer&layers=liqueFactionLayer&layers=shinsuishin-layer&layers=sedimentDisasterArea&layers=dosekiryukeikaikuikiLayer&layers=kyukeishakeikaikuikiLayer&layers=jisuberikeikaikuikiLayer&x=35.243&y=136.9854&zoom=16)

## 出典

- このサービスは、国土交通省の不動産情報ライブラリのAPI機能を使用していますが、提供情報の最新性、正確性、完全性等が保証されたものではありません
- 出典：国土交通省 不動産情報ライブラリ（https://www.reinfolib.mlit.go.jp/）。本レポートは API の提供情報を取得・加工・集計して作成したもので、国土交通省が作成したものではありません。
- 代表点 1 地点の周辺データであり、自治体全域の統計ではありません。重要事項説明等には使えない参考情報です。
