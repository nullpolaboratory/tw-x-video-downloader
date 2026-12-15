// ポップアップの表示内容。3つの拡張機能で同じ構造にしてある(違うのは表示名・説明文と、x_img_dl のチェックボックスだけ)。
// バージョンは manifest.json から取得する(版を上げても、ここを書き換える必要がないようにするため)。
// 表示言語は、オプションページで選んだ言語(既定は日本語)に従う。
const DISPLAY_NAME = 'X Video Downloader';

I18N.extend({
  ja: { 'ext.popupDesc': "X（旧Twitter）から動画をダウンロードするChromeブラウザ拡張機能" },
  en: { 'ext.popupDesc': "Chrome extension that downloads videos from X (formerly Twitter) posts." }
});

document.addEventListener('DOMContentLoaded', async () => {
  await I18N.load();
  I18N.watch();
  I18N.onChange(() => I18N.applyDom());
  I18N.applyDom();

  const manifest = chrome.runtime.getManifest();

  const nameElement = document.getElementById('app-name');
  if (nameElement) {
    nameElement.textContent = DISPLAY_NAME;
    document.title = DISPLAY_NAME;
  }

  const versionElement = document.getElementById('version-info');
  if (versionElement && manifest.version) {
    versionElement.textContent = `v${manifest.version}`;
  }

  // ファイル名・保存ダイアログの設定ページ(オプションページ)を開く
  const optionsButton = document.getElementById('open-options');
  if (optionsButton) {
    optionsButton.addEventListener('click', () => {
      chrome.runtime.openOptionsPage();
      window.close();
    });
  }
});
