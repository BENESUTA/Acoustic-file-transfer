# 開発記録

## 2026-12-25

|工程|判断、検証と変更|
|---|---|
|初期化|BENESUTA/Acoustic-file-transfer は公開、デフォルト main、履歴とブランチは空。初期コミット後に Node 24 と GitHub Actions の構文検査を確認。公開範囲、ブランチ保護や外部サービスの権限は変更していない。|
|モデム|直交 4-FSK と差動 OFDM を実装し、同じデータと雑音条件で比較。高域での失敗に対応し、75 Bd のプロファイルを冗長性の異なる 2 種類に分けた。制御信号には低い周波数と長いプレフィックスを採用。|
|信頼性|時間方向の誤りが続いたため全符号語の順列で分散。CRC-16 と CRC-32、畳み込み符号、Viterbi、ファイル単位 SHA-256 をテスト。範囲チェック後にバッファを確保。確認要求を独立させて、最後の DATA や返信音が欠けても同じ区間を照会できるようにした。|
|性能|論理ブロックと物理パケットを分離して 128 B 単位の再送を維持。複数ブロックの集約と単発欠損に対する減速の猶予を導入。[測定表](tables.md) に失敗した条件も保存。CPU 計測でリアルタイム処理に余裕があり、JS のままとした。|
|UI とプライバシー|マイクは明示的な操作から開始。標準の AudioWorklet に加えて ScriptProcessor をフォールバックにした。音声はローカル Worker に転送。検査済みのデータだけから Blob URL を作り、プレビュー変更やページ終了で破棄。能動的な形式や PDF を埋め込まない。|
|配布|相対パス、Service Worker と PWA 用アイコン、CSP 付き単体 HTML を生成。初回ビルドで DOM 取得用の $ をエクスポートとして扱えない問題を修正し、スクリプトの再構文検査と DOM ID の検査を追加した。|
|Chrome の検証|開発環境からブラウザを取得できなかったため GitHub Actions の仮想マイクで試験。最初の試験は単体 HTML でも AudioWorklet を必須としたため失敗。受信自体は成功していたので file URL ではフォールバックの動作を検証し、HTTP(S) 版は AudioWorklet を引き続き要求。オフライン再読み込み後の保存ファイルをバイト比較。|
|公開・再送試験|Pages が既に利用できる状態だったため configure-pages の自動有効化は不要だった。Chrome で [本番 HTTPS 上の往復](https://github.com/BENESUTA/Acoustic-file-transfer/actions/runs/51766394780) を確認。最初の DATA を 1 個失わせ、音声フレームの再送・応答、元ファイルとの一致を確認した。|
|互換性試験|初回の Firefox は音声初期化が待機したまま、WebKit はマイク許可で停止。テスト専用サーバーから実行時のコードに先立って仮想入力を設定し、Linux CI に仮想スピーカーを追加。[Firefox 153 と WebKit 26.5 の再試験](https://github.com/BENESUTA/Acoustic-file-transfer/actions/runs/51767061130) は両方成功。|

## 保守

- UI の起点は `src/app.js`。`src/audio/port.js` がデバイスの寿命と半二重の発音を管理。`src/workers/capture.js` は入力、`src/workers/codec.js` は変復調、`src/protocol/transfer.js` はファイルの再構成・再送と適応を担当する。`benchmarks/link.js` は同じ送受信手順を使う。
- `scripts/build.js` は静的な名前付き import と宣言形式の export を対象にした小さなバンドラー。外部コード読み込みや eval は使わない。新しい構文を加えるときはビルドと単体版の CSP ハッシュ検査を通す。`src/sw.js` と成果物のハッシュからキャッシュ名を決め、スコープごとに古い世代だけを削除する。通信中の強制リロードを避けるため skipWaiting を使わない。
- main への push、PR、手動実行で [CI](../.github/workflows/pages.yml) が動作する。構文・単体・仮想通信・ビルド・成果物・Chrome・Firefox/WebKit の検証を通過した main だけを公開。PR からはデプロイしない。ビルドは contents read、デプロイはさらに pages write と id-token write。個人トークンは不要。公開後は独立した live ジョブで実 URL を開く。公開後の試験に失敗しても公開済みの内容は自動ロールバックされない。
- 失敗時は Actions の失敗ステップと直前の公開 SHA を確認し、同じ操作をローカルまたは CI の仮想デバイスで再現する。修正後に再ビルドして main へ反映する。Pages の公開元は GitHub Actions。通常の更新で公開設定を操作する必要はない。初回と更新後の確認には新しいブラウザプロファイルを使う。
- 機能変更時は `npm test`、`npm run build`、`npm run verify`、`npm run browser` を実行する。伝送条件やモデムの変更時は `npm run bench` 後に JSON と表を両方更新し、要約との整合性を確認する。

## 未解決の課題

実機の反射と機種別の高域特性、端末による通話用処理の強制、iOS の割り込み復帰、入出力遅延による応答衝突、環境音下の距離別 PER は未評価。次は [試験条件](results.md) を固定して実機を比較し、区間ごとのパイロット推定、帯域制限付きレート変換、信号待ち時の消費電力を調べる。大容量でのディスク退避、受信途中の永続化、PDF の隔離表示、任意の暗号化は未実装。

## 参照した仕様

- [GitHub Pages の公式カスタムワークフロー](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
- [MediaDevices.getUserMedia](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
- [AudioWorklet](https://developer.mozilla.org/en-US/docs/Web/API/AudioWorklet)
- [AudioContext.setSinkId](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/setSinkId)
- [BaseAudioContext の中断状態と iOS の例](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/state)

## 公開元の競合対策

最終確認で [GitHub 標準のブランチ公開](https://github.com/BENESUTA/Acoustic-file-transfer/actions/runs/51767593858) も動いていることが分かった。標準の公開が独自ワークフローより先に終了すると、ルートに index.html がない間は README が表示された。初回の設定確認では見落としていた。

そこで [テスト済みビルド](https://github.com/BENESUTA/Acoustic-file-transfer/actions/runs/51767595274) を展開して手元の再ビルドと全ファイルを照合し、ルートに同じ 11 ファイルを配置した。_config.yml はブランチからの公開で開発ファイルを除外する。通常の開発対象は src 以下。ブランチ公開でも直近の検証済み版を維持する場合は、新版のテスト成功を確認してから対応する Sonora 成果物をルートに反映する。独自の公開ジョブは毎回 src からビルドし、テスト通過時だけ dist をデプロイする。

この二重実行をなくす場合はリポジトリの Settings → Pages → Build and deployment → Source で GitHub Actions を選択する。今回利用した連携ではこの設定を直接更新できない。切り替え後はルートの写しを更新する必要はない。リポジトリの公開範囲や権限の追加は不要。
