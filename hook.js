// X動画ダウンロード - ページ側(MAIN world)で動く傍受スクリプト
//
// Xのページが自分で取得したGraphQLのレスポンスを横から読み、
// 「ポストID → 動画(mp4)のURL」の対応表を作る。自分でAPIは呼ばない。
// manifest.json で run_at: "document_start" / world: "MAIN" を指定して読み込む。
// (ページ自身の最初の通信より前に fetch / XHR をラップしておく必要があるため)

(() => {
    'use strict';

    if (window.__xvdHooked) {
        return;
    }
    window.__xvdHooked = true;

    // 対応表に保持するポスト数の上限(超えたら古いものから捨てる)
    const MAX_TWEETS = 3000;

    // tweetId -> Map(mediaKey -> mp4のURL)
    // 同じポストが複数回出てきても、mediaKeyで重複を除く
    const store = new Map();

    // 旧UIは /i/api/graphql/、新UIは https://api.x.com/graphql/ に届く。両方に合うよう /graphql/ で見る。
    // (動画を含まないレスポンスは、processText の先頭で読み飛ばす)
    function isTargetUrl(url) {
        return typeof url === 'string' && url.indexOf('/graphql/') !== -1;
    }

    // variants の中から mp4 だけを対象に、最高ビットレートのURLを返す。
    // 通常ポストは 'bitrate'、記事(Article)内メディアは 'bit_rate' というキー名。
    function pickBestMp4(variants) {
        if (!Array.isArray(variants)) {
            return null;
        }
        let bestUrl = null;
        let bestRate = -1;
        for (const v of variants) {
            if (!v || v.content_type !== 'video/mp4' || !v.url) {
                continue;
            }
            const rate = Number(v.bitrate ?? v.bit_rate ?? 0);
            if (rate > bestRate) {
                bestRate = rate;
                bestUrl = v.url;
            }
        }
        return bestUrl;
    }

    function register(tweetId, mediaKey, url) {
        let medias = store.get(tweetId);
        if (!medias) {
            medias = new Map();
            store.set(tweetId, medias);
            if (store.size > MAX_TWEETS) {
                store.delete(store.keys().next().value);
            }
        }
        medias.set(mediaKey, url);
    }

    // 記事(Article)の media_entities は「メディアの一覧表」であって、記事本文に出てくる順ではない。
    // 本文の順は content_state.blocks の順に、各ブロックの entityRanges が指す
    // entityMap の MEDIA(mediaItems[].mediaId)をたどると分かる。
    // 本文の順に並べ直した media_entities を返す。本文から引けないものは末尾に元の順で付ける。
    function orderArticleMedia(article) {
        const entities = article.media_entities;
        const byId = new Map();
        for (const m of entities) {
            if (m && m.media_id != null) {
                byId.set(String(m.media_id), m);
            }
        }

        const ordered = [];
        const used = new Set();
        try {
            const cs = article.content_state;
            // 旧UIの通信は entityMap / entityRanges / mediaItems / mediaId、
            // 新UIの通信は entity_map / entity_ranges / media_items / media_id という表記。両方に対応する。
            const rawMap = cs && (cs.entityMap || cs.entity_map);
            if (cs && Array.isArray(cs.blocks) && rawMap) {
                const entityMap = new Map();
                if (Array.isArray(rawMap)) {
                    for (const item of rawMap) {
                        if (item && item.value) {
                            entityMap.set(String(item.key), item.value);
                        }
                    }
                } else {
                    for (const key of Object.keys(rawMap)) {
                        entityMap.set(String(key), rawMap[key]);
                    }
                }

                for (const block of cs.blocks) {
                    const ranges = (block && (block.entityRanges || block.entity_ranges)) || [];
                    for (const range of ranges) {
                        const entity = entityMap.get(String(range.key));
                        if (!entity || entity.type !== 'MEDIA') {
                            continue;
                        }
                        const items = (entity.data && (entity.data.mediaItems || entity.data.media_items)) || [];
                        for (const item of items) {
                            const m = byId.get(String(item.mediaId != null ? item.mediaId : item.media_id));
                            if (m && !used.has(m)) {
                                used.add(m);
                                ordered.push(m);
                            }
                        }
                    }
                }
            }
        } catch (e) {
            // 本文の解析に失敗しても、下で media_entities の順にフォールバックする
        }

        for (const m of entities) {
            if (!used.has(m)) {
                ordered.push(m);
            }
        }
        return ordered;
    }

    // ポストを表すオブジェクト(legacy.id_str を持つもの)から動画を集める
    function collectFromTweet(node) {
        const ids = [node.legacy.id_str];
        if (typeof node.rest_id === 'string' && node.rest_id !== node.legacy.id_str) {
            ids.push(node.rest_id);
        }

        // 1. 通常ポストの動画 / GIF
        const media = node.legacy.extended_entities && node.legacy.extended_entities.media;
        if (Array.isArray(media)) {
            for (const m of media) {
                if (!m || (m.type !== 'video' && m.type !== 'animated_gif')) {
                    continue;
                }
                const url = pickBestMp4(m.video_info && m.video_info.variants);
                if (!url) {
                    continue;
                }
                const key = m.media_key || m.id_str || url;
                ids.forEach(id => register(id, key, url));
            }
        }

        // 2. Xの記事(Article)内の動画
        collectArticleVideos(ids, node);
    }

    // ポストを表すオブジェクトに記事があれば、記事の中の動画を、ポストID(ids)の動画として登録する
    function collectArticleVideos(ids, tweet) {
        const article = tweet.article
            && tweet.article.article_results
            && tweet.article.article_results.result;
        if (article && Array.isArray(article.media_entities)) {
            for (const m of orderArticleMedia(article)) {
                if (!m || !m.media_info || m.media_info.__typename !== 'ApiVideo') {
                    continue;
                }
                const url = pickBestMp4(m.media_info.variants);
                if (!url) {
                    continue;
                }
                const key = m.media_key || m.media_id || url;
                ids.forEach(id => register(id, key, url));
            }
        }
    }

    // 新UIのポストから動画を集める。
    // 新UIは、投稿IDが rest_id、動画が media_entities2 に入っている(legacy.id_str や extended_entities は無い)。
    function collectFromNewTweet(node) {
        for (const m of node.media_entities2) {
            if (!m || (m.type !== 'video' && m.type !== 'animated_gif')) {
                continue;
            }
            const url = pickBestMp4(m.video_info && m.video_info.variants);
            if (!url) {
                continue;
            }
            register(node.rest_id, m.media_key || m.id_str || url, url);
        }
    }

    // JSON全体を再帰で辿る。構造(TweetDetail / タイムライン / ラッパー等)に依存せず、
    // リポストや引用ポストの入れ子の中のポストも拾える。
    function scan(node) {
        if (!node || typeof node !== 'object') {
            return;
        }
        if (Array.isArray(node)) {
            for (const child of node) {
                scan(child);
            }
            return;
        }
        if (node.legacy && typeof node.legacy === 'object' && typeof node.legacy.id_str === 'string') {
            collectFromTweet(node);
        }
        if (typeof node.rest_id === 'string' && Array.isArray(node.media_entities2)) {
            collectFromNewTweet(node);
        }
        // 新UIの記事の通信(ArticleByTweetId)は、投稿IDがツイート自身ではなく、1つ外側の枠(rest_id と result を持つ)にある
        if (typeof node.rest_id === 'string') {
            const owner = node.article ? node : (node.result && typeof node.result === 'object' && node.result.article ? node.result : null);
            if (owner) {
                collectArticleVideos([node.rest_id], owner);
            }
        }
        for (const key in node) {
            const child = node[key];
            if (child && typeof child === 'object') {
                scan(child);
            }
        }
    }

    function processObject(json) {
        try {
            scan(json);
        } catch (e) {
            console.debug('[XVD] scan failed:', e);
        }
    }

    function processText(text) {
        if (typeof text !== 'string') {
            return;
        }
        // 動画情報を含まないレスポンスは、重いJSON.parseを避けて読み飛ばす
        if (text.indexOf('video_info') === -1 && text.indexOf('media_entities') === -1) {
            return;
        }
        try {
            processObject(JSON.parse(text));
        } catch (e) {
            console.debug('[XVD] JSON.parse failed:', e);
        }
    }

    // ---- 初回読み込みのデータ(HTMLに埋め込まれたJSON)を読む仕組み ----
    // (x_video_dl と x_post_copy_save で同じ内容。どちらも同じページ(MAIN world)で動くので、
    //  先に動いたほうだけが仕掛け、もう一方は聞き役として登録するだけにする)
    //
    // 新UIは、最初に開いたページのデータを通信(fetch)ではなく、HTMLの <script> に埋め込んで届ける。
    // 旧形式は $R.tsr(配列)への { kind: 0, value: '{"data":…}' } の代入、
    // 新形式は data-graphql-request-stream のJSON配列を
    // x-web:graphql-request-stream イベントで渡す形。どちらも横から読むだけで、ページの動作は変えない。
    // 失敗してもページに影響しないよう、すべて try/catch で包む。
    function subscribeEmbeddedData(listener) {
        try {
            let hub = window.__xextEmbeddedHub;
            if (hub) {
                hub.listeners.push(listener);
                return;
            }
            hub = { listeners: [listener], seen: new WeakSet(), seenStreamTexts: new Set() };
            window.__xextEmbeddedHub = hub;

            const notifyText = (text) => {
                // '{"data":' で始まるものだけ(通信のレスポンス本文と同じ形)
                if (typeof text !== 'string' || text.charCodeAt(0) !== 123
                    || text.indexOf('"data"') < 0 || text.indexOf('"data"') > 3) return;
                hub.listeners.forEach((fn) => {
                    try { fn(text); } catch (e) { /* 無視 */ }
                });
            };

            const notify = (entry) => {
                try {
                    if (!entry || typeof entry !== 'object' || typeof entry.value !== 'string') return;
                    if (hub.seen.has(entry)) return;
                    hub.seen.add(entry);
                    notifyText(entry.value);
                } catch (e) {
                    // 無視
                }
            };

            // 新形式: [{ kind: 0, name: 'ArticleByTweetId' },
            //          { kind: 1, result: { kind: 0, value: { data: … } } }, …]
            // ページ自身がイベントで渡し、あとから drain イベントでも同じ文字列を渡すことがあるため、
            // 同じ文字列は1回だけ処理する。preventDefault はしない(ページ側の受け取りを止めない)。
            const notifyStream = (event) => {
                try {
                    const text = event && event.detail;
                    if (typeof text !== 'string' || hub.seenStreamTexts.has(text)) return;
                    if (hub.seenStreamTexts.size > 100) hub.seenStreamTexts.clear();
                    hub.seenStreamTexts.add(text);
                    const entries = JSON.parse(text);
                    if (!Array.isArray(entries)) return;
                    for (const entry of entries) {
                        const value = entry && entry.result && entry.result.value;
                        if (value && typeof value === 'object' && value.data) {
                            notifyText(JSON.stringify(value));
                        }
                    }
                } catch (e) {
                    // 無視
                }
            };
            document.addEventListener('x-web:graphql-request-stream', notifyStream);
            document.addEventListener('x-web:graphql-request-stream-drain', notifyStream);

            // 配列への代入(= $R.tsr[n] = …)を見張る。すでに入っている分も渡す
            const watch = (arr) => {
                if (!arr || typeof arr !== 'object') return arr;
                try {
                    for (let i = 0; i < arr.length; i++) notify(arr[i]);
                } catch (e) {
                    // 無視
                }
                return new Proxy(arr, {
                    set(target, key, value) {
                        const ok = Reflect.set(target, key, value);
                        notify(value);
                        return ok;
                    }
                });
            };

            const existing = window.$R;
            const holder = (existing && typeof existing === 'object') ? existing : {};
            let tsr = watch(holder.tsr);
            Object.defineProperty(holder, 'tsr', {
                configurable: true,
                enumerable: true,
                get() { return tsr; },
                set(value) { tsr = watch(value); }
            });
            if (!existing) {
                // ページが (self.$R = self.$R || {})["tsr"] = [] と書くので、$R は先に用意しておく。
                // 代入されたものは、用意したオブジェクトに取り込む。
                Object.defineProperty(window, '$R', {
                    configurable: true,
                    enumerable: true,
                    get() { return holder; },
                    set(value) {
                        if (value && value !== holder && typeof value === 'object') {
                            for (const key of Object.keys(value)) holder[key] = value[key];
                        }
                    }
                });
            }
        } catch (e) {
            // 無視(仕掛けに失敗しても、通信の傍受は動く)
        }
    }

    // 初回読み込みのデータ(新UI)も、通信のレスポンスと同じように読む
    subscribeEmbeddedData(processText);

    // ---- fetch をラップ ----
    const originalFetch = window.fetch;
    window.fetch = function (input) {
        const promise = originalFetch.apply(this, arguments);
        try {
            const url = typeof input === 'string' ? input : (input && input.url) || String(input);
            if (isTargetUrl(url)) {
                // ページ側がbodyを読む前に clone しておく。戻り値の promise は変えない。
                promise
                    .then(res => (res ? res.clone().text() : null))
                    .then(text => processText(text))
                    .catch(() => { /* 傍受の失敗はページの動作に影響させない */ });
            }
        } catch (e) {
            // 何もしない
        }
        return promise;
    };

    // ---- XMLHttpRequest をラップ ----
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url) {
        try {
            this.__xvdUrl = String(url);
        } catch (e) {
            // 何もしない
        }
        return originalOpen.apply(this, arguments);
    };

    const originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function () {
        try {
            if (isTargetUrl(this.__xvdUrl)) {
                this.addEventListener('load', () => {
                    try {
                        if (this.responseType === '' || this.responseType === 'text') {
                            processText(this.responseText);
                        } else if (this.responseType === 'json') {
                            processObject(this.response);
                        }
                    } catch (e) {
                        // 何もしない
                    }
                });
            }
        } catch (e) {
            // 何もしない
        }
        return originalSend.apply(this, arguments);
    };

    // ---- inject.js(ISOLATED world)からの問い合わせに答える ----
    // ボタンが押された時に inject.js が postMessage で聞いてくる。
    window.addEventListener('message', (event) => {
        if (event.source !== window) {
            return;
        }
        const data = event.data;
        if (!data || data.xvd !== 1 || data.type !== 'get') {
            return;
        }
        const medias = store.get(String(data.tweetId));
        window.postMessage({
            xvd: 1,
            type: 'result',
            reqId: data.reqId,
            urls: medias ? Array.from(medias.values()) : []
        }, window.location.origin);
    });
})();
