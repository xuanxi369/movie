const selectedAPIs = JSON.parse(localStorage.getItem('selectedAPIs') || '[]');
const customAPIs = JSON.parse(localStorage.getItem('customAPIs') || '[]'); // 存储自定义API列表

// 改进返回功能
function goBack(event) {
    // 防止默认链接行为
    if (event) event.preventDefault();

    // 1. 如果是在iframe中打开的（例如从观看记录/继续观看进入），优先关闭父窗口播放器层
    if (window.self !== window.top) {
        try {
            if (window.parent && typeof window.parent.closeVideoPlayer === 'function') {
                window.parent.closeVideoPlayer();
                return;
            }
        } catch (e) {
            console.error('调用父窗口closeVideoPlayer失败:', e);
        }
    }

    // 2. 检查URL参数中的returnUrl
    const urlParams = new URLSearchParams(window.location.search);
    const returnUrl = urlParams.get('returnUrl');

    if (returnUrl) {
        window.location.href = decodeURIComponent(returnUrl);
        return;
    }

    // 3. 检查localStorage中保存的lastPageUrl
    const lastPageUrl = localStorage.getItem('lastPageUrl');
    if (lastPageUrl && lastPageUrl !== window.location.href) {
        window.location.href = lastPageUrl;
        return;
    }

    // 4. 检查是否是从搜索页面进入的播放器
    const referrer = document.referrer;
    if (referrer && (referrer.includes('/s=') || referrer.includes('?s='))) {
        window.location.href = referrer;
        return;
    }

    // 5. 无法确定上一页，则返回首页
    if (!referrer || referrer === '') {
        window.location.href = '/';
        return;
    }

    // 6. 默认返回上一页
    window.history.back();
}

// 页面加载时保存当前URL到localStorage，作为返回目标
window.addEventListener('load', function () {
    if (typeof isPasswordVerified === 'function' && !isPasswordVerified()) {
        return;
    }

    // 保存前一页面URL
    if (document.referrer && document.referrer !== window.location.href) {
        localStorage.setItem('lastPageUrl', document.referrer);
    }

    // 提取当前URL中的重要参数，以便在需要时能够恢复当前页面
    const urlParams = new URLSearchParams(window.location.search);
    const videoId = urlParams.get('id');
    const sourceCode = urlParams.get('source');

    if (videoId && sourceCode) {
        // 保存当前播放状态，以便其他页面可以返回
        localStorage.setItem('currentPlayingId', videoId);
        localStorage.setItem('currentPlayingSource', sourceCode);
    }
});


// =================================
// ============== PLAYER ==========
// =================================
// 全局变量
let currentVideoTitle = '';
let currentEpisodeIndex = 0;
let art = null; // 用于 ArtPlayer 实例
let currentHls = null; // 跟踪当前HLS实例
let currentEpisodes = [];
let episodesReversed = false;
let autoplayEnabled = true; // 默认开启自动连播
let videoHasEnded = false; // 跟踪视频是否已经自然结束
let shortcutHintTimeout = null; // 用于控制快捷键提示显示时间
let adFilteringEnabled = true; // 默认开启广告过滤
let progressSaveInterval = null; // 定期保存进度的计时器
let currentVideoUrl = ''; // 记录当前实际的视频URL
let playerPageInitialized = false; // 防止重复初始化播放器
const isWebkit = (typeof window.webkitConvertPointFromNodeToPage === 'function');
Artplayer.FULLSCREEN_WEB_IN_BODY = true;

// 页面加载
document.addEventListener('DOMContentLoaded', function () {
    const modalEl = document.getElementById('modal');
    if (modalEl) {
        modalEl.addEventListener('click', function (e) {
            if (e.target === modalEl && typeof closeModal === 'function') {
                closeModal();
            }
        });
    }
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && modalEl && !modalEl.classList.contains('hidden')) {
            if (typeof closeModal === 'function') closeModal();
        }
    });

    // 严格校验登录识别码：未验证前锁死播放画布与剧集请求，杜绝分享链接免密观看
    if (!isPasswordVerified()) {
        document.body.classList.add('auth-locked');
        document.title = '访问身份验证 - IIEAO 开源观影';
        const videoTitleEl = document.getElementById('videoTitle');
        if (videoTitleEl) videoTitleEl.textContent = '访问受限 · 请输入登录识别码';
        const loadingEl = document.getElementById('player-loading');
        if (loadingEl) loadingEl.style.display = 'none';
        const stageLoadingTitle = document.getElementById('loading-title');
        if (stageLoadingTitle) stageLoadingTitle.textContent = '等待访问身份验证...';
        if (typeof showPasswordModal === 'function') {
            showPasswordModal();
        }
        return;
    }

    initializePageContent();
});

// 监听密码验证成功事件，验证通过后才拉取剧集并启动播放器
document.addEventListener('passwordVerified', () => {
    document.body.classList.remove('auth-locked');
    const loadingEl = document.getElementById('player-loading');
    if (loadingEl) loadingEl.style.display = 'flex';

    initializePageContent();
});

// 按影片 ID 与片源异步拉取剧集详情（支持他人打开分享链接时无本地缓存自动解析）
async function fetchEpisodesBySourceAndId(videoId, sourceCode) {
    if (!videoId || !sourceCode) return null;

    let apiParams = '';
    if (sourceCode.startsWith('custom_')) {
        const customIndex = sourceCode.replace('custom_', '');
        const customApi = typeof getCustomApiInfo === 'function' ? getCustomApiInfo(customIndex) : null;
        if (!customApi) return null;
        if (customApi.detail) {
            apiParams = '&customApi=' + encodeURIComponent(customApi.url) + '&customDetail=' + encodeURIComponent(customApi.detail) + '&source=custom';
        } else {
            apiParams = '&customApi=' + encodeURIComponent(customApi.url) + '&source=custom';
        }
    } else if (API_SITES[sourceCode]) {
        apiParams = '&source=' + encodeURIComponent(sourceCode);
    } else {
        return null;
    }

    const response = await fetch(`/api/detail?id=${encodeURIComponent(videoId)}${apiParams}&_t=${Date.now()}`);
    if (!response.ok) return null;
    const data = await response.json();
    if (!data || !Array.isArray(data.episodes) || data.episodes.length === 0) {
        return null;
    }
    return data;
}

// 初始化页面内容
async function initializePageContent() {
    if (!isPasswordVerified()) {
        if (typeof showPasswordModal === 'function') showPasswordModal();
        return;
    }
    if (playerPageInitialized) return;
    playerPageInitialized = true;
    document.body.classList.remove('auth-locked');

    // 解析URL参数
    const urlParams = new URLSearchParams(window.location.search);
    let videoUrl = urlParams.get('url');
    const title = urlParams.get('title');
    const sourceCode = urlParams.get('source') || '';
    const videoId = urlParams.get('id') || '';
    let index = parseInt(urlParams.get('index') || '0', 10);
    if (isNaN(index) || index < 0) index = 0;
    const episodesList = urlParams.get('episodes');

    // 解决历史记录嵌套链接解析
    if (videoUrl && videoUrl.includes('player.html')) {
        try {
            const nestedUrlParams = new URLSearchParams(videoUrl.split('?')[1]);
            const nestedVideoUrl = nestedUrlParams.get('url');
            const nestedPosition = nestedUrlParams.get('position');
            const nestedIndex = nestedUrlParams.get('index');
            const nestedTitle = nestedUrlParams.get('title');

            if (nestedVideoUrl) {
                videoUrl = nestedVideoUrl;
                const url = new URL(window.location.href);
                if (!urlParams.has('position') && nestedPosition) {
                    url.searchParams.set('position', nestedPosition);
                }
                if (!urlParams.has('index') && nestedIndex) {
                    url.searchParams.set('index', nestedIndex);
                }
                if (!urlParams.has('title') && nestedTitle) {
                    url.searchParams.set('title', nestedTitle);
                }
                window.history.replaceState({}, '', url);
            } else {
                videoUrl = '';
            }
        } catch (e) {}
    }

    // 对内置片源的分享地址自动剥离裸露的 m3u8 url 参数，避免链接直接暴露流媒体直链
    if (videoId && sourceCode && API_SITES[sourceCode] && urlParams.has('url')) {
        try {
            const sanitizedUrl = new URL(window.location.href);
            sanitizedUrl.searchParams.delete('url');
            window.history.replaceState({}, '', sanitizedUrl);
        } catch (e) {}
    }

    currentVideoTitle = title || localStorage.getItem('currentVideoTitle') || '正在加载影片';
    currentEpisodeIndex = index;

    // 设置自动连播与广告过滤开关状态
    autoplayEnabled = localStorage.getItem('autoplayEnabled') !== 'false';
    const autoplayEl = document.getElementById('autoplayToggle');
    if (autoplayEl) {
        autoplayEl.checked = autoplayEnabled;
        autoplayEl.addEventListener('change', function (e) {
            autoplayEnabled = e.target.checked;
            localStorage.setItem('autoplayEnabled', autoplayEnabled);
        });
    }
    adFilteringEnabled = localStorage.getItem(PLAYER_CONFIG.adFilteringStorage) !== 'false';

    // 仅当本地缓存剧集与当前 URL 的 (id, source) 匹配时才复用缓存，防止跨影片串集
    try {
        if (episodesList) {
            currentEpisodes = JSON.parse(decodeURIComponent(episodesList));
        } else {
            const storedId = localStorage.getItem('currentPlayingId') || '';
            const storedSource = localStorage.getItem('currentPlayingSource') || '';
            const isSameMedia = (!videoId || storedId === String(videoId)) &&
                                (!sourceCode || storedSource === String(sourceCode));
            currentEpisodes = isSameMedia
                ? JSON.parse(localStorage.getItem('currentEpisodes') || '[]')
                : [];
        }
        episodesReversed = localStorage.getItem('episodesReversed') === 'true';
    } catch (e) {
        currentEpisodes = [];
        episodesReversed = false;
    }

    // 若通过分享链接打开（本地无剧集缓存或无直链），验证通过后自动根据 id + source 拉取详情与剧集
    if ((currentEpisodes.length === 0 || !videoUrl) && videoId && sourceCode) {
        const stageLoadingTitle = document.getElementById('loading-title');
        if (stageLoadingTitle) stageLoadingTitle.textContent = '正在同步剧集列表与播放线路...';
        try {
            const detailData = await fetchEpisodesBySourceAndId(videoId, sourceCode);
            if (detailData && Array.isArray(detailData.episodes) && detailData.episodes.length > 0) {
                currentEpisodes = detailData.episodes;
                if (!title && detailData.videoInfo && detailData.videoInfo.title) {
                    currentVideoTitle = detailData.videoInfo.title;
                }
                try {
                    localStorage.setItem('currentEpisodes', JSON.stringify(currentEpisodes));
                    localStorage.setItem('currentVideoTitle', currentVideoTitle);
                    localStorage.setItem('currentPlayingId', String(videoId));
                    localStorage.setItem('currentPlayingSource', String(sourceCode));
                    if (detailData.videoInfo && detailData.videoInfo.cover) {
                        localStorage.setItem('currentVideoCover', detailData.videoInfo.cover);
                    }
                } catch (e) {}
            }
        } catch (err) {
            console.error('自动同步剧集详情失败:', err);
        }
    }

    // 修正集数索引边界
    if (currentEpisodes.length > 0 && index >= currentEpisodes.length) {
        index = currentEpisodes.length - 1;
        const newUrl = new URL(window.location.href);
        newUrl.searchParams.set('index', index);
        window.history.replaceState({}, '', newUrl);
    }
    currentEpisodeIndex = index;

    if (!videoUrl && currentEpisodes.length > 0) {
        videoUrl = currentEpisodes[currentEpisodeIndex] || currentEpisodes[0] || '';
    }
    currentVideoUrl = videoUrl || '';

    if (currentVideoTitle === '正在加载影片') {
        currentVideoTitle = '未知视频';
    }

    // 设置页面标题
    document.title = currentVideoTitle + ' - IIEAO 开源观影';
    const videoTitleEl = document.getElementById('videoTitle');
    if (videoTitleEl) videoTitleEl.textContent = currentVideoTitle;

    // 初始化播放器
    if (currentVideoUrl) {
        initPlayer(currentVideoUrl);
    } else {
        showError('无法解析该视频播放地址，请尝试切换片源或返回首页重新选择');
    }

    // 渲染源信息与选集控制台
    renderResourceInfoBar();
    updateEpisodeInfo();
    renderEpisodes();
    updateButtonStates();
    updateOrderButton();

    // 添加键盘快捷键事件监听
    document.addEventListener('keydown', handleKeyboardShortcuts);

    // 添加页面离开事件监听，保存播放位置
    window.addEventListener('beforeunload', saveCurrentProgress);

    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') {
            saveCurrentProgress();
        }
    });

    // 视频暂停与进度变化时节流保存
    const waitForVideo = setInterval(() => {
        if (art && art.video) {
            art.video.addEventListener('pause', saveCurrentProgress);

            let lastSave = 0;
            art.video.addEventListener('timeupdate', function() {
                const now = Date.now();
                if (now - lastSave > 5000) {
                    saveCurrentProgress();
                    lastSave = now;
                }
            });

            clearInterval(waitForVideo);
        }
    }, 200);
}

// 处理键盘快捷键
function handleKeyboardShortcuts(e) {
    if (!isPasswordVerified()) return;
    // 忽略输入框中的按键事件
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    // Alt + 左箭头 = 上一集
    if (e.altKey && e.key === 'ArrowLeft') {
        if (currentEpisodeIndex > 0) {
            playPreviousEpisode();
            showShortcutHint('上一集', 'left');
            e.preventDefault();
        }
    }

    // Alt + 右箭头 = 下一集
    if (e.altKey && e.key === 'ArrowRight') {
        if (currentEpisodeIndex < currentEpisodes.length - 1) {
            playNextEpisode();
            showShortcutHint('下一集', 'right');
            e.preventDefault();
        }
    }

    // 左箭头 = 快退
    if (!e.altKey && e.key === 'ArrowLeft') {
        if (art && art.currentTime > 5) {
            art.currentTime -= 5;
            showShortcutHint('快退', 'left');
            e.preventDefault();
        }
    }

    // 右箭头 = 快进
    if (!e.altKey && e.key === 'ArrowRight') {
        if (art && art.currentTime < art.duration - 5) {
            art.currentTime += 5;
            showShortcutHint('快进', 'right');
            e.preventDefault();
        }
    }

    // 上箭头 = 音量+
    if (e.key === 'ArrowUp') {
        if (art && art.volume < 1) {
            art.volume += 0.1;
            showShortcutHint('音量+', 'up');
            e.preventDefault();
        }
    }

    // 下箭头 = 音量-
    if (e.key === 'ArrowDown') {
        if (art && art.volume > 0) {
            art.volume -= 0.1;
            showShortcutHint('音量-', 'down');
            e.preventDefault();
        }
    }

    // 空格 = 播放/暂停
    if (e.key === ' ') {
        if (art) {
            art.toggle();
            showShortcutHint('播放/暂停', 'play');
            e.preventDefault();
        }
    }

    // f 键 = 切换全屏
    if (e.key === 'f' || e.key === 'F') {
        if (art) {
            art.fullscreen = !art.fullscreen;
            showShortcutHint('切换全屏', 'fullscreen');
            e.preventDefault();
        }
    }
}

// 显示快捷键提示
function showShortcutHint(text, direction) {
    const hintElement = document.getElementById('shortcutHint');
    const textElement = document.getElementById('shortcutText');
    const iconElement = document.getElementById('shortcutIcon');

    // 清除之前的超时
    if (shortcutHintTimeout) {
        clearTimeout(shortcutHintTimeout);
    }

    // 设置文本和图标方向
    textElement.textContent = text;

    if (direction === 'left') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"></path>';
    } else if (direction === 'right') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>';
    }  else if (direction === 'up') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7"></path>';
    } else if (direction === 'down') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>';
    } else if (direction === 'fullscreen') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5v-4m0 4h-4m4 0l-5-5"></path>';
    } else if (direction === 'play') {
        iconElement.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 3l14 9-14 9V3z"></path>';
    }

    // 显示提示
    hintElement.classList.add('show');

    // 两秒后隐藏
    shortcutHintTimeout = setTimeout(() => {
        hintElement.classList.remove('show');
    }, 2000);
}

// 初始化播放器
function initPlayer(videoUrl) {
    if (!videoUrl) {
        return
    }

    // 销毁旧实例
    if (art) {
        art.destroy();
        art = null;
    }

    // 配置HLS.js选项
    const hlsConfig = {
        debug: false,
        loader: adFilteringEnabled ? CustomHlsJsLoader : Hls.DefaultConfig.loader,
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 90,
        maxBufferLength: 30,
        maxMaxBufferLength: 60,
        maxBufferSize: 30 * 1000 * 1000,
        maxBufferHole: 0.5,
        fragLoadingMaxRetry: 6,
        fragLoadingMaxRetryTimeout: 64000,
        fragLoadingRetryDelay: 1000,
        manifestLoadingMaxRetry: 3,
        manifestLoadingRetryDelay: 1000,
        levelLoadingMaxRetry: 4,
        levelLoadingRetryDelay: 1000,
        startLevel: -1,
        abrEwmaDefaultEstimate: 500000,
        abrBandWidthFactor: 0.95,
        abrBandWidthUpFactor: 0.7,
        abrMaxWithRealBitrate: true,
        stretchShortVideoTrack: true,
        appendErrorMaxRetry: 5,  // 增加尝试次数
        liveSyncDurationCount: 3,
        liveDurationInfinity: false
    };

    // Create new ArtPlayer instance
    art = new Artplayer({
        container: '#player',
        url: videoUrl,
        type: 'm3u8',
        title: currentVideoTitle,
        volume: 0.8,
        isLive: false,
        muted: false,
        autoplay: true,
        pip: true,
        autoSize: false,
        autoMini: true,
        screenshot: true,
        setting: true,
        loop: false,
        flip: false,
        playbackRate: true,
        aspectRatio: false,
        fullscreen: true,
        fullscreenWeb: true,
        subtitleOffset: false,
        miniProgressBar: true,
        mutex: true,
        backdrop: true,
        playsInline: true,
        autoPlayback: false,
        airplay: true,
        hotkey: false,
        theme: '#d4a853',
        lang: navigator.language.toLowerCase(),
        moreVideoAttr: {
            crossOrigin: 'anonymous',
        },
        customType: {
            m3u8: function (video, url) {
                // 清理之前的HLS实例
                if (currentHls && currentHls.destroy) {
                    try {
                        currentHls.destroy();
                    } catch (e) {
                    }
                }

                // 创建新的HLS实例
                const hls = new Hls(hlsConfig);
                currentHls = hls;

                // 跟踪是否已经显示错误
                let errorDisplayed = false;
                // 跟踪是否有错误发生
                let errorCount = 0;
                // 跟踪视频是否开始播放
                let playbackStarted = false;
                // 跟踪视频是否出现bufferAppendError
                let bufferAppendErrorCount = 0;

                // 监听视频播放事件
                video.addEventListener('playing', function () {
                    playbackStarted = true;
                    document.getElementById('player-loading').style.display = 'none';
                    document.getElementById('error').style.display = 'none';
                });

                // 监听视频进度事件
                video.addEventListener('timeupdate', function () {
                    if (video.currentTime > 1) {
                        // 视频进度超过1秒，隐藏错误（如果存在）
                        document.getElementById('error').style.display = 'none';
                    }
                });

                hls.loadSource(url);
                hls.attachMedia(video);

                // enable airplay, from https://github.com/video-dev/hls.js/issues/5989
                // 检查是否已存在source元素，如果存在则更新，不存在则创建
                let sourceElement = video.querySelector('source');
                if (sourceElement) {
                    // 更新现有source元素的URL
                    sourceElement.src = videoUrl;
                } else {
                    // 创建新的source元素
                    sourceElement = document.createElement('source');
                    sourceElement.src = videoUrl;
                    video.appendChild(sourceElement);
                }
                video.disableRemotePlayback = false;

                hls.on(Hls.Events.MANIFEST_PARSED, function () {
                    video.play().catch(e => {
                    });
                });

                hls.on(Hls.Events.ERROR, function (event, data) {
                    // 增加错误计数
                    errorCount++;

                    // 处理bufferAppendError
                    if (data.details === 'bufferAppendError') {
                        bufferAppendErrorCount++;
                        // 如果视频已经开始播放，则忽略这个错误
                        if (playbackStarted) {
                            return;
                        }

                        // 如果出现多次bufferAppendError但视频未播放，尝试恢复
                        if (bufferAppendErrorCount >= 3) {
                            hls.recoverMediaError();
                        }
                    }

                    // 如果是致命错误，且视频未播放
                    if (data.fatal && !playbackStarted) {
                        // 尝试恢复错误
                        switch (data.type) {
                            case Hls.ErrorTypes.NETWORK_ERROR:
                                hls.startLoad();
                                break;
                            case Hls.ErrorTypes.MEDIA_ERROR:
                                hls.recoverMediaError();
                                break;
                            default:
                                // 仅在多次恢复尝试后显示错误
                                if (errorCount > 3 && !errorDisplayed) {
                                    errorDisplayed = true;
                                    showError('视频加载失败，可能是格式不兼容或源不可用');
                                }
                                break;
                        }
                    }
                });

                // 监听分段加载事件
                hls.on(Hls.Events.FRAG_LOADED, function () {
                    document.getElementById('player-loading').style.display = 'none';
                });

                // 监听级别加载事件
                hls.on(Hls.Events.LEVEL_LOADED, function () {
                    document.getElementById('player-loading').style.display = 'none';
                });
            }
        }
    });

    // 自动隐藏工具栏的逻辑
    let hideTimer;
    const HIDE_DELAY = 2000; // 2秒后隐藏

    // 创建鼠标跟踪状态
    let isMouseActive = false;
    let isMouseOverPlayer = false;

    function hideControls() {
        if (isMouseActive || !isMouseOverPlayer) return;
        art.controls.classList.add('art-controls-hide');
    }

    function showControls() {
        art.controls.classList.remove('art-controls-hide');
    }

    function resetHideTimer() {
        clearTimeout(hideTimer);
        showControls();
        isMouseActive = true;

        hideTimer = setTimeout(() => {
            isMouseActive = false;
            hideControls();
        }, HIDE_DELAY);
    }

    // 监听全屏状态变化
    art.on('fullscreenWeb:enter', () => {
        // 添加全局事件监听
        document.addEventListener('mousemove', resetHideTimer);
        document.addEventListener('mouseleave', handleMouseLeave);
        document.addEventListener('mouseenter', handleMouseEnter);

        // 添加播放器区域事件
        art.player.addEventListener('mouseenter', () => isMouseOverPlayer = true);
        art.player.addEventListener('mouseleave', () => isMouseOverPlayer = false);

        // 初始状态
        isMouseOverPlayer = true;
        resetHideTimer();
    });

    art.on('fullscreenWeb:exit', () => {
        // 移除所有事件监听
        document.removeEventListener('mousemove', resetHideTimer);
        document.removeEventListener('mouseleave', handleMouseLeave);
        document.removeEventListener('mouseenter', handleMouseEnter);

        art.player.removeEventListener('mouseenter', () => isMouseOverPlayer = true);
        art.player.removeEventListener('mouseleave', () => isMouseOverPlayer = false);

        // 清除定时器并显示控件
        clearTimeout(hideTimer);
        showControls();
    });

    // 处理鼠标离开浏览器窗口
    function handleMouseLeave() {
        // 立即隐藏工具栏
        hideControls();
        clearTimeout(hideTimer);
    }
    
    // 处理鼠标返回浏览器窗口
    function handleMouseEnter() {
        isMouseActive = true;
        resetHideTimer();
    }

    // 播放器加载完成后初始隐藏工具栏
    art.on('ready', () => {
        art.controls.classList.add('art-controls-hide');
    });

    // 全屏模式处理
    art.on('fullscreen', function () {
        if (window.screen.orientation && window.screen.orientation.lock) {
            window.screen.orientation.lock('landscape')
                .then(() => {
                })
                .catch((error) => {
                });
        }
    });

    art.on('video:loadedmetadata', function() {
        document.getElementById('player-loading').style.display = 'none';
        videoHasEnded = false; // 视频加载时重置结束标志
        // 优先使用URL传递的position参数
        const urlParams = new URLSearchParams(window.location.search);
        const savedPosition = parseInt(urlParams.get('position') || '0');

        if (savedPosition > 10 && savedPosition < art.duration - 2) {
            // 如果URL中有有效的播放位置参数，直接使用它
            art.currentTime = savedPosition;
            showPositionRestoreHint(savedPosition);
        } else {
            // 否则尝试从本地存储恢复播放进度
            try {
                const progressKey = 'videoProgress_' + getVideoId();
                const progressStr = localStorage.getItem(progressKey);
                if (progressStr && art.duration > 0) {
                    const progress = JSON.parse(progressStr);
                    if (
                        progress &&
                        typeof progress.position === 'number' &&
                        progress.position > 10 &&
                        progress.position < art.duration - 2
                    ) {
                        art.currentTime = progress.position;
                        showPositionRestoreHint(progress.position);
                    }
                }
            } catch (e) {
            }
        }

        // 视频加载成功后，在稍微延迟后将其添加到观看历史
        setTimeout(saveToHistory, 3000);

        // 启动定期保存播放进度
        startProgressSaveInterval();
    })

    // 错误处理
    art.on('video:error', function (error) {
        // 如果正在切换视频，忽略错误
        if (window.isSwitchingVideo) {
            return;
        }

        // 隐藏所有加载指示器
        const loadingElements = document.querySelectorAll('#player-loading, .player-loading-container');
        loadingElements.forEach(el => {
            if (el) el.style.display = 'none';
        });

        showError('视频播放失败: ' + (error.message || '未知错误'));
    });

    // 添加移动端长按三倍速播放功能
    setupLongPressSpeedControl();

    // 视频播放结束事件
    art.on('video:ended', function () {
        videoHasEnded = true;

        clearVideoProgress();

        // 如果自动播放下一集开启，且确实有下一集
        if (autoplayEnabled && currentEpisodeIndex < currentEpisodes.length - 1) {
            // 稍长延迟以确保所有事件处理完成
            setTimeout(() => {
                // 确认不是因为用户拖拽导致的假结束事件
                playNextEpisode();
                videoHasEnded = false; // 重置标志
            }, 1000);
        } else {
            art.fullscreen = false;
        }
    });

    // 添加双击全屏支持
    art.on('video:playing', () => {
        // 绑定双击事件到视频容器
        if (art.video) {
            art.video.addEventListener('dblclick', () => {
                art.fullscreen = !art.fullscreen;
                art.play();
            });
        }
    });

    // 10秒后如果仍在加载，但不立即显示错误
    setTimeout(function () {
        // 如果视频已经播放开始，则不显示错误
        if (art && art.video && art.video.currentTime > 0) {
            return;
        }

        const loadingElement = document.getElementById('player-loading');
        if (loadingElement && loadingElement.style.display !== 'none') {
            loadingElement.innerHTML = `
                <div class="loading-spinner"></div>
                <div>视频加载时间较长，请耐心等待...</div>
                <div style="font-size: 12px; color: #aaa; margin-top: 10px;">如长时间无响应，请尝试其他视频源</div>
            `;
        }
    }, 10000);
}

// 自定义M3U8 Loader用于过滤广告
class CustomHlsJsLoader extends Hls.DefaultConfig.loader {
    constructor(config) {
        super(config);
        const load = this.load.bind(this);
        this.load = function (context, config, callbacks) {
            // 拦截manifest和level请求
            if (context.type === 'manifest' || context.type === 'level') {
                const onSuccess = callbacks.onSuccess;
                callbacks.onSuccess = function (response, stats, context) {
                    // 如果是m3u8文件，处理内容以移除广告分段
                    if (response.data && typeof response.data === 'string') {
                        // 过滤掉广告段 - 实现更精确的广告过滤逻辑
                        response.data = filterAdsFromM3U8(response.data, true);
                    }
                    return onSuccess(response, stats, context);
                };
            }
            // 执行原始load方法
            load(context, config, callbacks);
        };
    }
}

// 过滤可疑的广告内容
function filterAdsFromM3U8(m3u8Content, strictMode = false) {
    if (!m3u8Content) return '';

    // 按行分割M3U8内容
    const lines = m3u8Content.split('\n');
    const filteredLines = [];

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];

        // 只过滤#EXT-X-DISCONTINUITY标识
        if (!line.includes('#EXT-X-DISCONTINUITY')) {
            filteredLines.push(line);
        }
    }

    return filteredLines.join('\n');
}


// 显示错误
function showError(message) {
    // 在视频已经播放的情况下不显示错误
    if (art && art.video && art.video.currentTime > 1) {
        return;
    }
    const loadingEl = document.getElementById('player-loading');
    if (loadingEl) loadingEl.style.display = 'none';
    const errorEl = document.getElementById('error');
    if (errorEl) errorEl.style.display = 'flex';
    const errorMsgEl = document.getElementById('error-message');
    if (errorMsgEl) errorMsgEl.textContent = message;
}

// 更新集数信息
function updateEpisodeInfo() {
    if (currentEpisodes.length > 0) {
        document.getElementById('episodeInfo').textContent = `第 ${currentEpisodeIndex + 1} / ${currentEpisodes.length} 集`;
    } else {
        document.getElementById('episodeInfo').textContent = '暂无剧集信息';
    }
}

// 更新按钮状态
function updateButtonStates() {
    const prevButton = document.getElementById('prevButton');
    const nextButton = document.getElementById('nextButton');
    if (!prevButton || !nextButton) return;

    if (currentEpisodeIndex > 0) {
        prevButton.classList.remove('is-disabled');
        prevButton.removeAttribute('disabled');
    } else {
        prevButton.classList.add('is-disabled');
        prevButton.setAttribute('disabled', '');
    }

    if (currentEpisodeIndex < currentEpisodes.length - 1) {
        nextButton.classList.remove('is-disabled');
        nextButton.removeAttribute('disabled');
    } else {
        nextButton.classList.add('is-disabled');
        nextButton.setAttribute('disabled', '');
    }
}

// 渲染集数按钮
function renderEpisodes() {
    const episodesList = document.getElementById('episodesList');
    if (!episodesList) return;

    if (!currentEpisodes || currentEpisodes.length === 0) {
        episodesList.innerHTML = '<div class="col-span-full text-center text-[#71717a] text-sm py-8">当前没有可播放的剧集</div>';
        return;
    }

    const episodes = episodesReversed ? [...currentEpisodes].reverse() : currentEpisodes;
    let html = '';

    episodes.forEach((episode, index) => {
        const realIndex = episodesReversed ? currentEpisodes.length - 1 - index : index;
        const isActive = realIndex === currentEpisodeIndex;

        html += `
            <button type="button" id="episode-${realIndex}" 
                    onclick="playEpisode(${realIndex})" 
                    class="player-ep-btn ${isActive ? 'episode-active' : ''}">
                <span>第 ${realIndex + 1} 集</span>
            </button>
        `;
    });

    episodesList.innerHTML = html;
}

// 播放指定集数
function playEpisode(index) {
    if (!isPasswordVerified()) {
        if (typeof showPasswordModal === 'function') showPasswordModal();
        return;
    }

    // 确保index在有效范围内
    if (index < 0 || index >= currentEpisodes.length) {
        return;
    }

    // 保存当前播放进度（如果正在播放）
    if (art && art.video && !art.video.paused && !videoHasEnded) {
        saveCurrentProgress();
    }

    // 清除进度保存计时器
    if (progressSaveInterval) {
        clearInterval(progressSaveInterval);
        progressSaveInterval = null;
    }

    // 首先隐藏之前可能显示的错误
    document.getElementById('error').style.display = 'none';
    // 显示加载指示器
    document.getElementById('player-loading').style.display = 'flex';
    document.getElementById('player-loading').innerHTML = `
        <div class="loading-spinner"></div>
        <div>正在加载视频...</div>
    `;

    // 准备切换剧集的URL
    const url = currentEpisodes[index];

    // 更新当前剧集索引
    currentEpisodeIndex = index;
    currentVideoUrl = url;
    videoHasEnded = false; // 重置视频结束标志

    clearVideoProgress();

    // 更新URL参数（内置片源不将裸 m3u8 写入地址栏，避免分享泄露）
    const currentUrl = new URL(window.location.href);
    currentUrl.searchParams.set('index', index);
    const activeId = currentUrl.searchParams.get('id');
    const activeSource = currentUrl.searchParams.get('source');
    if (activeId && activeSource && API_SITES[activeSource]) {
        currentUrl.searchParams.delete('url');
    } else {
        currentUrl.searchParams.set('url', url);
    }
    currentUrl.searchParams.delete('position');
    window.history.replaceState({}, '', currentUrl.toString());

    if (isWebkit || !art) {
        initPlayer(url);
    } else {
        art.switch = url;
    }

    // 更新UI
    updateEpisodeInfo();
    updateButtonStates();
    renderEpisodes();

    // 三秒后保存到历史记录
    setTimeout(() => saveToHistory(), 3000);
}

// 播放上一集
function playPreviousEpisode() {
    if (!isPasswordVerified()) {
        if (typeof showPasswordModal === 'function') showPasswordModal();
        return;
    }
    if (currentEpisodeIndex > 0) {
        playEpisode(currentEpisodeIndex - 1);
    }
}

// 播放下一集
function playNextEpisode() {
    if (!isPasswordVerified()) {
        if (typeof showPasswordModal === 'function') showPasswordModal();
        return;
    }
    if (currentEpisodeIndex < currentEpisodes.length - 1) {
        playEpisode(currentEpisodeIndex + 1);
    }
}

// 复制播放链接
function copyLinks() {
    if (!isPasswordVerified()) {
        if (typeof showPasswordModal === 'function') showPasswordModal();
        return;
    }
    const urlParams = new URLSearchParams(window.location.search);
    const linkUrl = currentVideoUrl || urlParams.get('url') || '';
    if (linkUrl !== '') {
        navigator.clipboard.writeText(linkUrl).then(() => {
            showToast('当前集播放直链已复制', 'success');
        }).catch(() => {
            showToast('复制失败，请检查浏览器权限', 'error');
        });
    } else {
        showToast('当前暂无可复制的视频直链', 'warning');
    }
}

// 切换集数排序
function toggleEpisodeOrder() {
    episodesReversed = !episodesReversed;

    // 保存到localStorage
    localStorage.setItem('episodesReversed', episodesReversed);

    // 重新渲染集数列表
    renderEpisodes();

    // 更新排序按钮
    updateOrderButton();
}

// 更新排序按钮状态
function updateOrderButton() {
    const orderText = document.getElementById('orderText');
    const orderIcon = document.getElementById('orderIcon');

    if (orderText && orderIcon) {
        orderText.textContent = episodesReversed ? '正序排列' : '倒序排列';
        orderIcon.style.transform = episodesReversed ? 'rotate(180deg)' : '';
    }
}

// 在播放器初始化后添加视频到历史记录
function saveToHistory() {
    // 确保 currentEpisodes 非空且有当前视频URL
    if (!currentEpisodes || currentEpisodes.length === 0 || !currentVideoUrl) {
        return;
    }

    // 尝试从URL中获取参数
    const urlParams = new URLSearchParams(window.location.search);
    const sourceName = urlParams.get('source') || '';
    const sourceCode = urlParams.get('source') || '';
    const id_from_params = urlParams.get('id'); // Get video ID from player URL (passed as 'id')

    // 获取当前播放进度
    let currentPosition = 0;
    let videoDuration = 0;

    if (art && art.video) {
        currentPosition = art.video.currentTime;
        videoDuration = art.video.duration;
    }

    // Define a show identifier: Prioritize sourceName_id, fallback to first episode URL or current video URL
    let show_identifier_for_video_info;
    if (sourceName && id_from_params) {
        show_identifier_for_video_info = `${sourceName}_${id_from_params}`;
    } else {
        show_identifier_for_video_info = (currentEpisodes && currentEpisodes.length > 0) ? currentEpisodes[0] : currentVideoUrl;
    }

    // 构建要保存的视频信息对象
    const savedCover = localStorage.getItem('currentVideoCover') || '';
    const videoInfo = {
        title: currentVideoTitle,
        cover: savedCover,
        directVideoUrl: currentVideoUrl, // Current episode's direct URL
        url: `player.html?url=${encodeURIComponent(currentVideoUrl)}&title=${encodeURIComponent(currentVideoTitle)}&source=${encodeURIComponent(sourceName)}&source_code=${encodeURIComponent(sourceCode)}&id=${encodeURIComponent(id_from_params || '')}&index=${currentEpisodeIndex}&position=${Math.floor(currentPosition || 0)}`,
        episodeIndex: currentEpisodeIndex,
        sourceName: sourceName,
        vod_id: id_from_params || '', // Store the ID from params as vod_id in history item
        sourceCode: sourceCode,
        showIdentifier: show_identifier_for_video_info, // Identifier for the show/series
        timestamp: Date.now(),
        playbackPosition: currentPosition,
        duration: videoDuration,
        episodes: currentEpisodes && currentEpisodes.length > 0 ? [...currentEpisodes] : []
    };
    
    try {
        const history = JSON.parse(localStorage.getItem('viewingHistory') || '[]');

        // 检查是否已经存在相同的系列记录 (基于标题、来源和 showIdentifier)
        const existingIndex = history.findIndex(item => 
            item.title === videoInfo.title && 
            item.sourceName === videoInfo.sourceName && 
            item.showIdentifier === videoInfo.showIdentifier
        );

        if (existingIndex !== -1) {
            // 存在则更新现有记录的当前集数、时间戳、播放进度和URL等
            const existingItem = history[existingIndex];
            existingItem.episodeIndex = videoInfo.episodeIndex;
            existingItem.timestamp = videoInfo.timestamp;
            existingItem.sourceName = videoInfo.sourceName; // Should be consistent, but update just in case
            existingItem.sourceCode = videoInfo.sourceCode;
            existingItem.vod_id = videoInfo.vod_id;
            if (videoInfo.cover) {
                existingItem.cover = videoInfo.cover;
            }
            
            // Update URLs to reflect the current episode being watched
            existingItem.directVideoUrl = videoInfo.directVideoUrl; // Current episode's direct URL
            existingItem.url = videoInfo.url; // Player link for the current episode

            // 更新播放进度信息
            existingItem.playbackPosition = videoInfo.playbackPosition > 10 ? videoInfo.playbackPosition : (existingItem.playbackPosition || 0);
            existingItem.duration = videoInfo.duration || existingItem.duration;
            
            // 更新集数列表（如果新的集数列表与存储的不同，例如集数增加了）
            if (videoInfo.episodes && videoInfo.episodes.length > 0) {
                if (!existingItem.episodes || 
                    !Array.isArray(existingItem.episodes) || 
                    existingItem.episodes.length !== videoInfo.episodes.length || 
                    !videoInfo.episodes.every((ep, i) => ep === existingItem.episodes[i])) { // Basic check for content change
                    existingItem.episodes = [...videoInfo.episodes]; // Deep copy
                }
            }
            
            // 移到最前面
            const updatedItem = history.splice(existingIndex, 1)[0];
            history.unshift(updatedItem);
        } else {
            // 添加新记录到最前面
            history.unshift(videoInfo);
        }

        // 限制历史记录数量为50条
        if (history.length > 50) history.splice(50);

        localStorage.setItem('viewingHistory', JSON.stringify(history));
    } catch (e) {
    }
}

// 显示恢复位置提示
function showPositionRestoreHint(position) {
    if (!position || position < 10) return;

    // 创建提示元素
    const hint = document.createElement('div');
    hint.className = 'position-restore-hint';
    hint.innerHTML = `
        <div class="hint-content">
            已从 ${formatTime(position)} 继续播放
        </div>
    `;

    // 添加到播放器容器
    const playerContainer = document.querySelector('.player-container'); // Ensure this selector is correct
    if (playerContainer) { // Check if playerContainer exists
        playerContainer.appendChild(hint);
    } else {
        return; // Exit if container not found
    }

    // 显示提示
    setTimeout(() => {
        hint.classList.add('show');

        // 3秒后隐藏
        setTimeout(() => {
            hint.classList.remove('show');
            setTimeout(() => hint.remove(), 300);
        }, 3000);
    }, 100);
}

// 格式化时间为 mm:ss 格式
function formatTime(seconds) {
    if (isNaN(seconds)) return '00:00';

    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);

    return `${minutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
}

// 开始定期保存播放进度
function startProgressSaveInterval() {
    // 清除可能存在的旧计时器
    if (progressSaveInterval) {
        clearInterval(progressSaveInterval);
    }

    // 每30秒保存一次播放进度
    progressSaveInterval = setInterval(saveCurrentProgress, 30000);
}

// 保存当前播放进度
function saveCurrentProgress() {
    if (!art || !art.video) return;
    const currentTime = art.video.currentTime;
    const duration = art.video.duration;
    if (!duration || currentTime < 1) return;

    // 在localStorage中保存进度
    const progressKey = `videoProgress_${getVideoId()}`;
    const progressData = {
        position: currentTime,
        duration: duration,
        timestamp: Date.now()
    };
    try {
        localStorage.setItem(progressKey, JSON.stringify(progressData));
        // --- 新增：同步更新 viewingHistory 中的进度 ---
        try {
            const historyRaw = localStorage.getItem('viewingHistory');
            if (historyRaw) {
                const history = JSON.parse(historyRaw);
                // 用 title + 集数索引唯一标识
                const idx = history.findIndex(item =>
                    item.title === currentVideoTitle &&
                    (item.episodeIndex === undefined || item.episodeIndex === currentEpisodeIndex)
                );
                if (idx !== -1) {
                    // 只在进度有明显变化时才更新，减少写入
                    if (
                        Math.abs((history[idx].playbackPosition || 0) - currentTime) > 2 ||
                        Math.abs((history[idx].duration || 0) - duration) > 2
                    ) {
                        history[idx].playbackPosition = currentTime;
                        history[idx].duration = duration;
                        history[idx].timestamp = Date.now();
                        localStorage.setItem('viewingHistory', JSON.stringify(history));
                    }
                }
            }
        } catch (e) {
        }
    } catch (e) {
    }
}

// 设置移动端长按三倍速播放功能
function setupLongPressSpeedControl() {
    if (!art || !art.video) return;

    const playerElement = document.getElementById('player');
    let longPressTimer = null;
    let originalPlaybackRate = 1.0;
    let isLongPress = false;

    // 显示快速提示
    function showSpeedHint(speed) {
        showShortcutHint(`${speed}倍速`, 'right');
    }

    // 禁用右键
    playerElement.oncontextmenu = () => {
        // 检测是否为移动设备
        const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);

        // 只在移动设备上禁用右键
        return !isMobile;
    };

    // 触摸开始事件
    playerElement.addEventListener('touchstart', function (e) {
        // 检查视频是否正在播放，如果没有播放则不触发长按功能
        if (art.video.paused) {
            return; // 视频暂停时不触发长按功能
        }

        // 保存原始播放速度
        originalPlaybackRate = art.video.playbackRate;

        // 设置长按计时器
        longPressTimer = setTimeout(() => {
            // 再次检查视频是否仍在播放
            if (art.video.paused) {
                clearTimeout(longPressTimer);
                longPressTimer = null;
                return;
            }

            // 长按超过500ms，设置为3倍速
            art.video.playbackRate = 3.0;
            isLongPress = true;
            showSpeedHint(3.0);

            // 只在确认为长按时阻止默认行为
            e.preventDefault();
        }, 500);
    }, { passive: false });

    // 触摸结束事件
    playerElement.addEventListener('touchend', function (e) {
        // 清除长按计时器
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }

        // 如果是长按状态，恢复原始播放速度
        if (isLongPress) {
            art.video.playbackRate = originalPlaybackRate;
            isLongPress = false;
            showSpeedHint(originalPlaybackRate);

            // 阻止长按后的点击事件
            e.preventDefault();
        }
        // 如果不是长按，则允许正常的点击事件（暂停/播放）
    });

    // 触摸取消事件
    playerElement.addEventListener('touchcancel', function () {
        // 清除长按计时器
        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }

        // 如果是长按状态，恢复原始播放速度
        if (isLongPress) {
            art.video.playbackRate = originalPlaybackRate;
            isLongPress = false;
        }
    });

    // 触摸移动事件 - 防止在长按时触发页面滚动
    playerElement.addEventListener('touchmove', function (e) {
        if (isLongPress) {
            e.preventDefault();
        }
    }, { passive: false });

    // 视频暂停时取消长按状态
    art.video.addEventListener('pause', function () {
        if (isLongPress) {
            art.video.playbackRate = originalPlaybackRate;
            isLongPress = false;
        }

        if (longPressTimer) {
            clearTimeout(longPressTimer);
            longPressTimer = null;
        }
    });
}

// 清除视频进度记录
function clearVideoProgress() {
    const progressKey = `videoProgress_${getVideoId()}`;
    try {
        localStorage.removeItem(progressKey);
    } catch (e) {
    }
}

// 获取视频唯一标识
function getVideoId() {
    // 使用视频标题和集数索引作为唯一标识
    // If currentVideoUrl is available and more unique, prefer it. Otherwise, fallback.
    if (currentVideoUrl) {
        return `${encodeURIComponent(currentVideoUrl)}`;
    }
    return `${encodeURIComponent(currentVideoTitle)}_${currentEpisodeIndex}`;
}

let controlsLocked = false;
function toggleControlsLock() {
    const container = document.getElementById('playerContainer');
    const lockBtn = document.getElementById('lockToggle');
    controlsLocked = !controlsLocked;
    if (container) container.classList.toggle('controls-locked', controlsLocked);
    if (lockBtn) lockBtn.classList.toggle('is-locked', controlsLocked);
    const icon = document.getElementById('lockIcon');
    if (icon) {
        icon.innerHTML = controlsLocked
            ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"/>'
            : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z"/>';
    }
    if (typeof showToast === 'function') {
        showToast(controlsLocked ? '已锁定播放器控制栏' : '已解锁播放器控制栏', 'info');
    }
}

function renderResourceInfoBar() {
    const container = document.getElementById('resourceInfoBarContainer');
    if (!container) return;

    const urlParams = new URLSearchParams(window.location.search);
    const currentSource = urlParams.get('source') || '';

    let resourceName = currentSource || '默认线路';
    if (currentSource && API_SITES[currentSource]) {
        resourceName = API_SITES[currentSource].name;
    } else if (currentSource.startsWith('custom_')) {
        const customList = JSON.parse(localStorage.getItem('customAPIs') || '[]');
        const customIndex = parseInt(currentSource.replace('custom_', ''), 10);
        if (customList[customIndex]) {
            resourceName = customList[customIndex].name || '自定义片源';
        }
    }

    const safeName = typeof escapeHtml === 'function' ? escapeHtml(resourceName) : resourceName;

    container.innerHTML = `
        <div class="resource-info-bar-left">
            <span class="resource-source-pill">
                <span class="resource-source-dot"></span>
                <span>当前线路：${safeName}</span>
            </span>
            <span class="resource-info-bar-videos">共 ${currentEpisodes.length} 集</span>
        </div>
        <button type="button" class="resource-switch-btn" id="switchResourceBtn" onclick="showSwitchResourceModal()">
            <span class="resource-switch-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg">
                    <path d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
            </span>
            <span>切换片源</span>
        </button>
    `;
}

async function showSwitchResourceModal() {
    if (!isPasswordVerified()) {
        if (typeof showPasswordModal === 'function') showPasswordModal();
        return;
    }
    const urlParams = new URLSearchParams(window.location.search);
    const currentSourceCode = urlParams.get('source');
    const currentVideoId = urlParams.get('id');

    const modal = document.getElementById('modal');
    const modalTitle = document.getElementById('modalTitle');
    const modalContent = document.getElementById('modalContent');

    const safeVideoTitle = typeof escapeHtml === 'function' ? escapeHtml(currentVideoTitle) : currentVideoTitle;
    modalTitle.innerHTML = `<span class="break-words">切换片源 &middot; ${safeVideoTitle}</span>`;
    modalContent.innerHTML = `
        <div class="flex flex-col items-center justify-center py-14 text-[#a1a1aa] gap-3">
            <div class="w-6 h-6 border-2 border-[#d4a853] border-t-transparent rounded-full animate-spin"></div>
            <span class="text-sm">正在并发检索可用片源...</span>
        </div>
    `;
    modal.classList.remove('hidden');

    const activeSelected = JSON.parse(localStorage.getItem('selectedAPIs') || '[]');
    const activeCustom = JSON.parse(localStorage.getItem('customAPIs') || '[]');
    const candidateKeys = activeSelected.length > 0 ? activeSelected : selectedAPIs;

    const validCandidateKeys = candidateKeys.filter((curr) => {
        if (typeof curr !== 'string') return false;
        if (curr.startsWith('custom_')) {
            const customIndex = parseInt(curr.replace('custom_', ''), 10);
            return Boolean(activeCustom[customIndex]);
        }
        return Boolean(API_SITES[curr]);
    });

    const resourceOptions = validCandidateKeys.map((curr) => {
        if (API_SITES[curr]) {
            return { key: curr, name: API_SITES[curr].name };
        }
        const customIndex = parseInt(curr.replace('custom_', ''), 10);
        return { key: curr, name: activeCustom[customIndex]?.name || '自定义片源' };
    });

    const allResults = {};
    await Promise.all(resourceOptions.map(async (opt) => {
        const queryResult = await searchByAPIAndKeyWord(opt.key, currentVideoTitle);
        if (!queryResult || queryResult.length === 0) {
            return;
        }
        let result = queryResult[0];
        queryResult.forEach((res) => {
            if (res.vod_name === currentVideoTitle) {
                result = res;
            }
        });
        allResults[opt.key] = result;
    }));

    const sortedResults = Object.entries(allResults).sort(([keyA, resultA], [keyB, resultB]) => {
        const isCurrentA = String(keyA) === String(currentSourceCode) && String(resultA.vod_id) === String(currentVideoId);
        const isCurrentB = String(keyB) === String(currentSourceCode) && String(resultB.vod_id) === String(currentVideoId);

        if (isCurrentA && !isCurrentB) return -1;
        if (!isCurrentA && isCurrentB) return 1;

        const indexA = candidateKeys.indexOf(keyA);
        const indexB = candidateKeys.indexOf(keyB);
        return indexA - indexB;
    });

    if (sortedResults.length === 0) {
        modalContent.innerHTML = `
            <div class="text-center py-14 text-[#71717a]">
                <p class="text-sm text-[#e4e4e7] font-medium mb-1">未检索到其他同名片源</p>
                <p class="text-xs">可返回首页在右上角「片源设置」中勾选更多采集源后再试</p>
            </div>
        `;
        return;
    }

    let html = '<div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3.5 py-2">';

    for (const [sourceKey, result] of sortedResults) {
        if (!result) continue;

        const isCurrentSource = String(sourceKey) === String(currentSourceCode) && String(result.vod_id) === String(currentVideoId);
        const sourceName = resourceOptions.find(opt => opt.key === sourceKey)?.name || '未知片源';
        const safeName = typeof escapeHtml === 'function' ? escapeHtml(result.vod_name || '') : (result.vod_name || '');
        const safeSource = typeof escapeHtml === 'function' ? escapeHtml(sourceName) : sourceName;
        const safeRemarks = typeof escapeHtml === 'function' ? escapeHtml(result.vod_remarks || '') : (result.vod_remarks || '');
        const safePic = typeof escapeHtml === 'function' ? escapeHtml(result.vod_pic || '') : (result.vod_pic || '');
        const hasValidPic = typeof result.vod_pic === 'string' && /^https?:\/\//i.test(result.vod_pic);
        const safeVodId = String(result.vod_id || '').replace(/[^\w-]/g, '');

        html += `
            <article class="poster-card ${isCurrentSource ? 'opacity-85 cursor-default' : ''}"
                     ${!isCurrentSource ? `onclick="switchToResource('${sourceKey}', '${safeVodId}')"` : ''}>
                <div class="poster-frame ${isCurrentSource ? '!border-[#d4a853]/65' : ''}">
                    ${hasValidPic ? `
                        <img src="${safePic}"
                             alt="${safeName}"
                             data-title="${safeName}"
                             referrerpolicy="no-referrer"
                             loading="lazy"
                             class="poster-img"
                             onerror="handlePosterImgError(this)">
                    ` : `
                        <div class="poster-fallback">
                            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" stroke-width="1.6"></rect><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M7 4v16M17 4v16"></path></svg>
                            <div class="poster-fallback-title">${safeName}</div>
                        </div>
                    `}
                    <div class="poster-scrim"></div>
                    <span class="poster-badge-top">${safeSource}</span>
                    ${safeRemarks ? `
                        <div class="poster-badge-bottom">
                            <span class="poster-remarks">${safeRemarks}</span>
                        </div>
                    ` : ''}
                    ${isCurrentSource ? `
                        <div class="absolute inset-0 z-10 bg-black/55 flex items-center justify-center">
                            <span class="px-2.5 py-1 rounded-md bg-[#d4a853] text-[#09090b] text-xs font-semibold shadow">当前线路</span>
                        </div>
                    ` : ''}
                </div>
                <div class="poster-meta">
                    <h3 class="poster-title">${safeName}</h3>
                    <p class="poster-sub">${safeSource}</p>
                </div>
            </article>
        `;
    }

    html += '</div>';
    modalContent.innerHTML = html;
}

// 切换资源的函数
async function switchToResource(sourceKey, vodId) {
    document.getElementById('modal').classList.add('hidden');

    showLoading();
    try {
        let apiParams = '';

        if (sourceKey.startsWith('custom_')) {
            const customIndex = sourceKey.replace('custom_', '');
            const customApi = getCustomApiInfo(customIndex);
            if (!customApi) {
                showToast('自定义片源配置无效', 'error');
                hideLoading();
                return;
            }
            if (customApi.detail) {
                apiParams = '&customApi=' + encodeURIComponent(customApi.url) + '&customDetail=' + encodeURIComponent(customApi.detail) + '&source=custom';
            } else {
                apiParams = '&customApi=' + encodeURIComponent(customApi.url) + '&source=custom';
            }
        } else {
            apiParams = '&source=' + sourceKey;
        }

        const timestamp = new Date().getTime();
        const response = await fetch(`/api/detail?id=${encodeURIComponent(vodId)}${apiParams}&_t=${timestamp}`);
        const data = await response.json();

        if (!data.episodes || data.episodes.length === 0) {
            showToast('该线路暂未解析到可播放剧集', 'error');
            hideLoading();
            return;
        }

        const currentIndex = currentEpisodeIndex;
        let targetIndex = 0;
        if (currentIndex < data.episodes.length) {
            targetIndex = currentIndex;
        }

        const targetUrl = data.episodes[targetIndex];
        const nextTitle = (data.videoInfo && data.videoInfo.title) || data.vod_name || currentVideoTitle || '未知视频';
        const isBuiltInWithId = Boolean(vodId && sourceKey && API_SITES[sourceKey]);
        let watchUrl = `player.html?id=${encodeURIComponent(vodId)}&source=${encodeURIComponent(sourceKey)}&index=${targetIndex}&title=${encodeURIComponent(nextTitle)}`;
        if (!isBuiltInWithId && targetUrl) {
            watchUrl += `&url=${encodeURIComponent(targetUrl)}`;
        }

        try {
            localStorage.setItem('currentVideoTitle', nextTitle);
            if (data.videoInfo && data.videoInfo.cover) {
                localStorage.setItem('currentVideoCover', data.videoInfo.cover);
            }
            localStorage.setItem('currentEpisodes', JSON.stringify(data.episodes));
            localStorage.setItem('currentEpisodeIndex', targetIndex);
            localStorage.setItem('currentSourceCode', sourceKey);
            localStorage.setItem('currentPlayingId', String(vodId));
            localStorage.setItem('currentPlayingSource', String(sourceKey));
            localStorage.setItem('lastPlayTime', Date.now());
        } catch (e) {
            console.error('保存播放状态失败:', e);
        }

        window.location.href = watchUrl;
    } catch (error) {
        console.error('切换资源失败:', error);
        showToast('切换片源失败，请稍后重试', 'error');
    } finally {
        hideLoading();
    }
}