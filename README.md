# mlit-mcp-helper

上流の **MLIT Geospatial MCP Server（α版）** 向けの軽量ラッパー／地理空間補助 MCP サーバ（Node.js / TypeScript / stdio）です。

> **非公式**のツールです。国土交通省および MLIT Geospatial MCP Server の開発者とは関係ありません。上流サーバーと不動産情報ライブラリ API の利用には、それぞれの利用規約に従ってください（API キーは各自で取得してください）。

- **トークン爆発の防止**: GeoJSON の座標丸め・`centroid` / `bbox` / `none` 縮約・件数トリム・`rounded`→`centroid` 自動フォールバック・上限超過時の Spill-to-Disk 退避を行います。
- **地理空間クエリ補助**: 自治体名・表記揺れ・郡名付き住所・別名・5桁/6桁 JIS コードの解決、および JIS X 0410 標準地域メッシュ（1次/2次/3次）と安全キャップ付き BBox の算出をローカルで完結します。
- **上流キャッシュ**: 引数キー順を正規化したローカルディスクキャッシュ（既定 TTL 24 時間）を備え、`isError: true` のレスポンスはキャッシュしません。

## セットアップ

npm から使う場合は、MCP クライアントの設定で `npx -y mlit-mcp-helper` を起動します（下の接続設定例を参照）。Node.js 20 以上が必要です。

ソースから使う場合:

```bash
git clone https://github.com/soratochi/mlit-mcp-helper.git
cd mlit-mcp-helper
npm ci
npm run build
npm test
```

## 提供ツール一覧

| ツール名 | 概要 |
| --- | --- |
| `resolve_area` | 自治体名・行政区・別名・5/6桁 JIS コードを解決し、JIS コード・代表座標・BBox・標準地域メッシュを返却（重複名は `status: "ambiguous"` で候補一覧を返却、政令指定都市は `wards` を添付） |
| `build_spatial_query` | 中心座標（`lat`, `lng`）と半径 `radius_m` から安全上限検証済みの `bbox`, `bboxCsv`, `areaKm2`, JIS メッシュを算出 |
| `mesh_to_bbox` | 4桁 / 6桁 / 8桁の JIS X 0410 メッシュコードから `bbox` と `center` を逆算 |
| `mlit_list_tools` | 上流 MLIT MCP のツール一覧を動的取得・キャッシュ（既定 `include_schema=false` で必須/任意引数名のみ要約返却） |
| `mlit_call_compact` | 上流 MLIT MCP ツールをキャッシュ・GeoJSON 縮約・Spill-to-Disk 付きで呼び出し（巨大テキストも `.txt` として自動退避） |

## 環境変数

`.env.example` を参照してください。上流接続は **Streamable HTTP** または **stdio** のいずれか一方を設定します。

| 変数名 | 既定値 | 説明 |
| --- | --- | --- |
| `MLIT_MCP_URL` | - | 上流 MLIT MCP の Streamable HTTP エンドポイント URL |
| `MLIT_MCP_HEADERS_JSON` | - | HTTP 接続時の追加ヘッダ（JSON オブジェクト、例: `{"Authorization":"Bearer ..."}`） |
| `MLIT_MCP_COMMAND` | - | 上流 MLIT MCP を stdio 起動するコマンド（例: `npx`） |
| `MLIT_MCP_ARGS_JSON` | `[]` | stdio 起動時の引数配列（JSON 配列） |
| `MLIT_MAX_BYTES` | `12000` | 縮約後に許容する最大バイト数（超過時はディスク退避） |
| `MLIT_MAX_ITEMS` | `20` | 配列／FeatureCollection の最大返却件数 |
| `MLIT_MAX_RADIUS_M` | `10000` | `build_spatial_query` の最大検索半径（m） |
| `MLIT_SPILL_DIR` | `.cache/spill` | 巨大レスポンスの退避先ディレクトリ |
| `MLIT_MUNICIPALITY_DICT` | `data/municipalities.min.json` | 自治体辞書ファイルのパス |

## MCP クライアント接続設定例

Claude Desktop / Cursor などの MCP クライアント設定（`mcpServers`）に以下を追記します。ソースから使う場合は `"command": "node"`, `"args": ["/ABSOLUTE/PATH/TO/mlit-mcp-helper/dist/index.js"]` に置き換えてください。

### パターン A: 上流を Streamable HTTP で接続する場合

```json
{
  "mcpServers": {
    "mlit-mcp-helper": {
      "command": "npx",
      "args": ["-y", "mlit-mcp-helper"],
      "env": {
        "MLIT_MCP_URL": "https://example.mlit.go.jp/mcp",
        "MLIT_MCP_HEADERS_JSON": "{\"Authorization\":\"Bearer YOUR_TOKEN\"}",
        "MLIT_MAX_BYTES": "12000",
        "MLIT_MAX_ITEMS": "20",
        "MLIT_MAX_RADIUS_M": "10000"
      }
    }
  }
}
```

### パターン B: 上流を stdio 子プロセスで接続する場合

```json
{
  "mcpServers": {
    "mlit-mcp-helper": {
      "command": "npx",
      "args": ["-y", "mlit-mcp-helper"],
      "env": {
        "MLIT_MCP_COMMAND": "npx",
        "MLIT_MCP_ARGS_JSON": "[\"-y\",\"mlit-geospatial-mcp-server\"]",
        "MLIT_MAX_BYTES": "12000",
        "MLIT_MAX_ITEMS": "20",
        "MLIT_MAX_RADIUS_M": "10000"
      }
    }
  }
}
```

## 自治体辞書（`data/municipalities.min.json`）の生成

`resolve_area` を実データで利用するには、国土数値情報 **N03（行政区域データ）** をダウンロードして `raw/n03/`（`.gitignore` 対象）に配置し、以下のいずれかのスクリプトで辞書を生成します。

### 方法 1: Node.js 版（推奨・外部パッケージ不要 / GeoJSON・GeoJSONL 対応）

Node.js 20+ の標準モジュールのみで巨大 GeoJSON をストリーム処理して辞書を生成できます。

```bash
node scripts/build-municipality-dict.mjs \
  --input raw/n03 \
  --output data/municipalities.min.json \
  --source "MLIT N03"
```

### 方法 2: Python 版（GeoPackage / Shapefile / ZIP にも対応）

```bash
# 前提: Python 3.10+ および geopandas, shapely
pip install geopandas shapely

python scripts/build-municipality-dict.py \
  --input raw/n03 \
  --output data/municipalities.min.json \
  --source "MLIT N03"
```

生成後のスモーク確認例:

```bash
node -e "import('./dist/spatial/resolve.js').then(({ getMunicipalityResolver }) => { const r = getMunicipalityResolver(); for (const q of ['東京都北区', '北区', '横浜市', '春日井市', '13117']) console.log(q, '=>', JSON.stringify(r.resolve(q), null, 2)); })"
```

## 圧縮応答とローカル保存

`mlit_call_compact` の `max_bytes` は MCP ツール結果の UTF-8 サイズに適用されます。`geometry_mode: "centroid"` の座標は BBox の中心です。退避が発生すると `savedFile` にファイル名が入ります。`MLIT_SPILL_DIR`（既定はパッケージ内の `.cache/spill`）から参照してください。`npx` で使う場合はパッケージが npm のキャッシュに置かれるので、`MLIT_SPILL_DIR` に自分で見つけやすいディレクトリを指定してください。

新しいキャッシュと退避ファイルは、それぞれのディレクトリで次回書き込み時に期限（既定 24 時間）と容量（64 MiB、128 件まで）を整理します。`MLIT_SPILL_DIR` を設定する場合は、利用ユーザーだけがアクセスできるディレクトリを選んでください。

## 商用利用できないデータの除外

商用利用でも使えるように、[コンテンツの出典](https://www.reinfolib.mlit.go.jp/help/contents/)で「一部非商用」とされているレイヤー（小学校区・中学校区・保育園等・福祉施設・災害危険区域・自然公園地域・地すべり防止地区・急傾斜地崩壊危険区域・津波浸水想定・土砂災害警戒区域）から、非商用一覧に載っている都道府県・市区町村の地物を除外します（`src/proxy/commercial.ts`）。

- `mlit_call_compact` と `area:report` の両方に適用します。上流の応答は `file_name` でレイヤーを判別します。
- 除外があったレイヤーには `restricted: { withheld }` が付き、応答の `data.usage_restrictions` に内訳が入ります。「該当なし」ではありません。`area:report` では「対象外（商用利用不可の地域）」と表示します。
- 所在地を判定できない地物や、JSON として解釈できない応答に含まれる対象レイヤーは返しません（安全側）。
- 除外は常に有効で、設定で外すことはできません。
- 判定表は公式一覧を手で写したものです。公式一覧は更新されることがあるので、最新の状態は[コンテンツの出典](https://www.reinfolib.mlit.go.jp/help/contents/)で確認してください。
- 上流サーバーを `save_file: true` で呼ぶと、上流がローカルに生データを保存します。この保存は helper の除外の対象外です。

## エリア診断レポート（HTML）

`area:report` はソースから使う場合のみ利用できます（npm パッケージには含みません）。`area:report` に `--html <path>` を付けると、地価・駅乗降客数の棒グラフ、250m メッシュ将来人口（2020年=100）の折れ線、横並び比較表を含む単一 HTML を出力します（外部アセット不要、ライト/ダーク対応、ホバーで実数表示）。

```bash
npm run area:report -- "東京都北区" "横浜市西区" "王子駅@35.7528,139.7381" --html .cache/area-report.html
```

サンプル: `docs/sample-area-report.html`

- **地価の対象年**: 既定は公表済みの最新年です（日本時間 4 月以降は今年、1〜3 月は前年）。上流サーバーの既定値（前年）より新しいデータを使います。`--year 2025` のように指定もできます。
- **駅乗降客数**: データにある最新年の値を使い、年をあわせて表示します。
- **代表点の注意**: 自治体名で指定した場合は面積上の中心を使うため、山間部などに落ちることがあります。代表点の 250m メッシュ人口が 100 人未満のときは ⚠ を表示します。市街地を見るときは `ラベル@緯度,経度` で駅や市役所を指定してください。

## データの出典とライセンス

- コードは [MIT License](LICENSE) です。
- 同梱の自治体辞書 `data/municipalities.min.json` は、「国土数値情報（行政区域データ）」（国土交通省）（https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2026.html ）をもとに soratochi が加工・作成したものです（2026年1月1日時点。代表点・範囲・コードを抽出）。[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja) で提供されています。詳しくは [NOTICE](NOTICE) を参照してください。
- 上流サーバー経由で取得するデータの出典は「国土交通省 不動産情報ライブラリ」（https://www.reinfolib.mlit.go.jp/ ）です。利用者に表示する際は、[不動産情報ライブラリの利用規約](https://www.reinfolib.mlit.go.jp/help/termsOfUse/)が定めるクレジットを表示してください（`area:report` は自動で表示します）。
