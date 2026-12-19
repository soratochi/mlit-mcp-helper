# AGENTS.md (mlit-mcp-helper)

## 基本ルール
- `main` への直接 push はせず、PR を作り CI（`.github/workflows/ci.yml`）が通ってから取り込む
- 秘密情報（API キー・トークン・`.env`）、ローカルの絶対パス、個人名・個人メールアドレスをコミットしない
- 1MB を超える生成データや生データはコミットしない。辞書を作り直す場合は `raw/`（Git 管理外）を使う
- ライセンスや出典を確認していないデータを追加しない。データを追加・更新したら `NOTICE` と README の出典を更新する
- 一部非商用レイヤーの除外（`src/proxy/commercial.ts`）は、公式の[コンテンツの出典](https://www.reinfolib.mlit.go.jp/help/contents/)と一致させる

## 確認コマンド
```bash
npm ci
npm run typecheck
npm test
npm run build
```

## リリース
`package.json` の version と `CHANGELOG.md` を更新して main に取り込み、`v<version>` タグを push すると `publish.yml` が npm に公開する（Trusted Publishing）。

## Public repository privacy

Follow [.github/privacy/README.md](/.github/privacy/README.md). Use soratochi-bot for both Git identities. Never bypass checks or expose personal names, private addresses, local paths or secrets in code, logs, discussions or releases. Use relative paths and the trusted workflow for npm publication.
