// 動画のURLは、ページ側の傍受スクリプト(hook.js)が集めて inject.js 経由で渡してくる。
// ここではAPIを呼ばず、受け取ったURLをダウンロードするだけ。
// ファイル名の組み立て(テンプレートの検証・置換)は filename.js(XFN)が担当する。
importScripts('filename.js', 'history.js');

// 履歴(「済み」マーク)の書き換え依頼(Shift+クリック・オプションページ)を受け付ける
XHIST.installMessageHandler();

// ダウンロード対象は https://video.twimg.com/ の .mp4 だけに限定する
function isAllowedVideoUrl(url) {
    try {
        const u = new URL(url);
        return u.protocol === 'https:' && u.hostname === 'video.twimg.com' && u.pathname.endsWith('.mp4');
    } catch (e) {
        return false;
    }
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action !== "downloadVideo") {
        return;
    }

    const videoUrls = (Array.isArray(request.videoUrls) ? request.videoUrls : []).filter(isAllowedVideoUrl);

    // ダウンロード日時は、保存操作を受け取った時点で1回だけ決める(複数本でも同じ時刻になる)
    const downloadTimestamp = Date.now();

    if (videoUrls.length > 0) {
        // 履歴(「済み」マーク)には、ダウンロードの要求を出す時点で記録する。
        // 保存ダイアログが出る設定でキャンセルしても「済み」になる(その場合は、Shift+クリックなどで解除できる)。
        recordHistory(request.tweetInfo);
        startDownloads(request.tweetInfo, videoUrls, downloadTimestamp);
    }

    // sendResponse をこの場で同期的に呼ぶので、true を返してポートを開けたままにする必要はない
    sendResponse({ status: videoUrls.length > 0 ? "Download initiated" : "No video to download" });
});

function recordHistory(tweetInfo) {
    if (!tweetInfo || tweetInfo.tweetId == null) {
        return;
    }
    XHIST.add(String(tweetInfo.tweetId)).catch((e) => console.warn('Failed to record the history:', e));
}

async function startDownloads(tweetInfo, videoUrls, downloadTimestamp) {
    const settings = await XFN.loadSettings({ multiFile: true });

    videoUrls.forEach((videoUrl, index) => {
        const filename = generateFilename(settings.template, tweetInfo, index, downloadTimestamp, settings.timeZone);
        chrome.downloads.download({
            url: videoUrl,
            filename: filename,
            saveAs: settings.saveAs
        }, () => {
            if (chrome.runtime.lastError) {
                console.error(`Download failed for ${filename}:`, chrome.runtime.lastError.message);
            }
        });
    });
}

function generateFilename(template, tweetInfo, index, downloadTimestamp, timeZone) {
    return XFN.generateFilename(template, {
        displayName: tweetInfo.displayName || tweetInfo.username,
        account: tweetInfo.username,
        tweetId: tweetInfo.tweetId,
        postTimestamp: tweetInfo.timestamp,
        downloadTimestamp: downloadTimestamp,
        serial: index + 1
    }, 'mp4', { multiFile: true, timeZone: timeZone });
}
