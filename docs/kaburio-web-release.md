# KABURIO Web版の公開前チェックと監視

## ローカルおよびGitHubのチェック

Node.js 22.23.4 以上で以下を実行します。GitHub Actionsの「Build and verify APK distribution」でも同じチェックが実行されます。

```sh
npm ci --no-audit --no-fund
npm audit --omit=dev --audit-level=high
npm test
npm run verify:web
```

- 日英のページとインストール案内、通常／公開／プレビューのビルド、静的APKの混入を確認する。
- D1相当のテストDBでパスワード、Turnstile、セッション、停止、日次・月次上限、再開日時を確認する。上限は日次1,000件、月次10,000件。HEADとRangeも受理されたリクエスト単位で数える。日次／月次の境界はUTCで、再開案内は日本時間で表示する。
- 上限テストにはテスト用DBを使う。本番のカウンターに試験値を書き込まない。

## Cloudflareでの反映準備

1. 本番D1の既存2テーブル `kaburio_download_control` と `kaburio_password_download_control` で `id=1` の `enabled=0` を確認する。以前のPagesデプロイが読むため、両方とも停止状態を維持する。R2を非公開のままにする。
2. 本番D1に `0004_kaburio_turnstile_download_control.sql` を適用し、新しいテーブルの `id=1` も `enabled=0` であることを確認する。既存の配布カウンターを引き継ぐ。
3. Cloudflareで `tatto-lab.pages.dev` を許可ホスト名とする Managed ウィジェットを作成する。Pages Productionに `KABURIO_TURNSTILE_SITE_KEY` を変数、`KABURIO_TURNSTILE_SECRET_KEY` を暗号化したシークレットとして設定する。既存の `KABURIO_DOWNLOAD_AUTH`、D1・R2バインディングを確認する。Cloudflareの本番サイトにテスト用キーを登録しない。ウィジェットのプライバシー案内を確認する。
4. 停止した状態で反映し、`node scripts/monitor-website.mjs paused` で本番の日英ページと停止の案内を確認する。本番の認証有効時に使う正規ホストは `https://tatto-lab.pages.dev`。別ホストで実機確認する場合は、認証付きの隔離環境と専用のDB・バケット・ウィジェットを用意し、そのホスト向けの検証ビルドを使う。
5. 隔離環境でPixel／ChromeのTurnstile表示、誤入力、正しいパスワードでの確認完了、APK取得、停止後のアクセス拒否を確認する。公開許可後に配布を再開するときは新しいテーブルのみ `enabled=1` にし、GitHubのリポジトリ変数 `KABURIO_EXPECTED_STATE` を `protected` に更新して監視を手動実行する。停止時は新しいテーブルを `0`、監視の期待値を `paused` に戻す。

Cloudflare側のキーやパスワードをGitに記録しない。Turnstileのサーバー照合にはトークンと専用シークレットを送り、この照合リクエストにパスワードや利用者のIPアドレスを追加しない。ウィジェット自体のデータ処理はCloudflareのプライバシー文書を参照する。 [Turnstileサーバー検証](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) · [CloudflareのTurnstileプライバシー情報](https://www.cloudflare.com/turnstile-privacy-policy/)

## 定期監視と障害確認

- GitHub Actionsの「KABURIO website monitor」は既定ブランチへの反映後に毎時17分・47分を目安に実行する。既定値は `paused`。日英ページと未認証の配布応答を確認する。ログイン操作は行わない。Actionsで失敗を確認し、通知の受信はGitHubの設定と手動実行で確認する。 [GitHub Actionsの定期実行](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
- CloudflareのPagesリアルタイムログの `service: kaburio-download` で認証の成否、Turnstile障害、上限到達、R2・D1に関わる処理失敗を確認できる。アプリ独自ログの項目はサービス名・イベント名・HTTPステータス。稼働後のチャレンジ成功率はTurnstile Analyticsで確認する。 [Pages Functionsのログ](https://developers.cloudflare.com/pages/functions/debugging-and-logging/) · [Turnstile Analytics](https://developers.cloudflare.com/turnstile/turnstile-analytics/)
- 定期チェックは外部から見た応答を監視する。保存されたAPKの署名照合や、実際にログインした状態での取得確認は公開前の実機チェックで行う。
