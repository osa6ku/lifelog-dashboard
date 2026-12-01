# OpenStreetMap (OSM) OAuth 2.0 初期設定手順（3-66）

ライフログ・ダッシュボードの「OSM登録キュー」から OpenStreetMap API 0.6 へ自動登録するための初期セットアップ手順です。

## 1. OSM 側で OAuth 2.0 アプリを登録する（初回のみ）
1. 本人の OpenStreetMap アカウントでログインし、**アカウント設定 → OAuth 2 アプリケーション → アプリケーションを登録** を開く。
   - URL: `https://www.openstreetmap.org/oauth2/applications/new`
2. 以下を入力して登録する：
   - **名前:** `Lifelog Dashboard`（任意）
   - **リダイレクト URI:** `urn:ietf:wg:oauth:2.0:oob`
   - **Confidential application:** チェック ON
   - **権限（Permissions）:** `地図を変更する`（`write_api`）のみチェック ON
3. 発行された **クライアント ID（Client ID）** と **クライアントシークレット（Client Secret）** を控える。
   - **視認注意:** クライアント ID / シークレットには英大文字の `O`（オー）と数字の `0`（ゼロ）、英小文字の `l`（エル）と英大文字の `I`（アイ）が混在することがあるため、手入力せず必ず画面のコピー機能でそのまま貼り付けてください。

## 2. GAS の ScriptProperties に認証情報を設定する
1. GAS エディタ（`https://script.google.com/d/14V2eljnWwG9y-FcL-7zVAEq3woxefdNh1aIhqkemLi3ZUeH5pAL3pEWg/edit`）を開く。
2. 左メニュー「プロジェクトの設定」→「スクリプト プロパティ」に以下を追加する：
   - `OSM_CLIENT_ID`: 手順1の Client ID
   - `OSM_CLIENT_SECRET`: 手順1の Client Secret
   - `OSM_REDIRECT_URI`: `urn:ietf:wg:oauth:2.0:oob`
   - （任意・サンドボックス検証時のみ）`OSM_API_BASE`: `https://master.apis.dev.openstreetmap.org`（本番は未設定で `https://api.openstreetmap.org` を使用）

## 3. 認可コードを取得してアクセストークンを保存する
1. GAS エディタで `gas/Osm.gs` を開き、`getOsmAuthorizeUrl` を実行する。
2. 実行ログに出力された URL をブラウザで開き、OSM アカウントで「許可（Authorize）」を押す。
3. 画面に表示された認可コードをコピーし、GAS エディタの一時呼び出しまたはデバッグ実行で `exchangeOsmAuthCode('<認可コード>')` を1回実行する。
4. `ScriptProperties` に `OSM_ACCESS_TOKEN`（および発行された場合は `OSM_REFRESH_TOKEN`）が自動保存されれば完了。

## 4. 自動実行トリガーを設定する
- スプレッドシートのカスタムメニュー **「🎬 ライフログ管理」→「⏱️ OSM登録キュー自動実行トリガーを設定（1時間毎）」** を実行する。
- 今すぐ実行したい場合は **「🗺️ OSM登録キューを今すぐ実行」** を選択する。

## 運用・安全仕様
- **1件＝1 changeset:** 現地来店時に本人がアプリ上で1件ずつピン位置調整・カテゴリ選択した登録である旨を changeset の `comment` に自動付与します。
- **二重登録防止:** 実行前に Overpass / Nominatim で半径 80m 以内の同名ノードを確認し、既存があれば `skipped_duplicate` としてスキップします。
- **認証エラー停止ガード:** 401/403 が返った場合はトークン更新を1回試行し、再失敗時は `auth_error` を記録してバッチ全体を安全停止します。
