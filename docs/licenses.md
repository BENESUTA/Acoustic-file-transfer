# 使用ソフトウェア

Sonora の配布用 HTML、JavaScript、CSS、アイコン、DSP、圧縮の呼び出しと UI に第三者製のコードやフォントを同梱していない。Web Crypto、Web Audio、MediaDevices、Compression Streams、Service Worker は各ブラウザの実装を利用する。ランタイムの npm 依存は 0 件。外部 CDN、WASM、外部 API、解析用タグは使用しない。

|開発・テストツール|版|ライセンスと出典|
|---|---|---|
|Node.js|24 系、計測環境 24.24.0|[MIT と各同梱物の条項](https://github.com/nodejs/node/blob/main/LICENSE)|
|Playwright / playwright-core|1.62.1|[Apache-2.0](https://github.com/microsoft/playwright/blob/main/LICENSE)|
|actions/checkout、actions/setup-node|v6|[checkout MIT](https://github.com/actions/checkout)、[setup-node MIT](https://github.com/actions/setup-node)|
|actions/configure-pages、actions/deploy-pages|v6 / v5|[configure-pages MIT](https://github.com/actions/configure-pages)、[deploy-pages MIT](https://github.com/actions/deploy-pages)|
|actions/upload-artifact、actions/upload-pages-artifact|v6 / v5|[upload-artifact MIT](https://github.com/actions/upload-artifact)、[upload-pages-artifact MIT](https://github.com/actions/upload-pages-artifact)|
|Noto CJK|Ubuntu の fonts-noto-cjk、画面テストのみ|[SIL Open Font License 1.1](https://github.com/notofonts/noto-cjk)|
|PulseAudio|Ubuntu の仮想スピーカー用|[LGPL 2.1 以降など、各構成要素の条件](https://www.freedesktop.org/wiki/Software/PulseAudio/)|

CI で使用する Chrome と Playwright 用 Firefox / WebKit のバイナリは成果物に含まない。各ブラウザのバージョンは Actions ログに記録される。アクションはメジャータグで更新を追い、実行時の解決 SHA は各 run に残る。

[ggwave](https://github.com/ggerganov/ggwave)、[Quiet](https://github.com/quiet/quiet)、[Quiet.js](https://github.com/quiet/quiet-js) は比較対象のみ。実装の取り込みや再配布はしていない。
