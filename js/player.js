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
let autoSwitchEnabled = localStorage.getItem('autoSwitchSourceEnabled') !== 'false'; // 默认开启故障自动换源
let isAutoFailingOver = false; // 防止重复触发自动换源
const triedFailoverSources = new Set(); // 当前集已尝试过的故障源
let stallWatchdogTimer = null; // 播放卡死巡检定时器
let loadingSlowHintTimer = null; // 慢加载提示定时器
let prefetchedEpisodeUrl = ''; // 已静默预热的下一集地址
const sourceDetailProbeCache = new Map(); // 片源详情与实时测速缓存
let currentStreamProbeState = null; // 当前线路实时延迟状态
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

    const rawTitle = title || localStorage.getItem('currentVideoTitle') || '正在加载影片';
    currentVideoTitle = (typeof cleanMediaText === 'function' ? cleanMediaText(rawTitle) : rawTitle) || '正在加载影片';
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
                    currentVideoTitle = typeof cleanMediaText === 'function'
                        ? cleanMediaText(detailData.videoInfo.title)
                        : detailData.videoInfo.title;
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
    probeCurrentActiveStream();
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

// 清理播放器关联的巡检与提示定时器
function clearPlayerRuntimeTimers() {
    if (stallWatchdogTimer) {
        clearInterval(stallWatchdogTimer);
        stallWatchdogTimer = null;
    }
    if (loadingSlowHintTimer) {
        clearTimeout(loadingSlowHintTimer);
        loadingSlowHintTimer = null;
    }
}

// 启动/重置播放器卡死巡检看门狗与慢加载提示定时器（切集与换源全程生效）
function startPlayerRuntimeTimers() {
    clearPlayerRuntimeTimers();

    let lastWatchTime = -1;
    let stalledSeconds = 0;
    stallWatchdogTimer = setInterval(() => {
        if (!art || !art.video) return;
        const v = art.video;
        if (v.paused || v.ended || videoHasEnded || isAutoFailingOver || document.hidden) {
            stalledSeconds = 0;
            lastWatchTime = v.currentTime;
            return;
        }

        const progressed = lastWatchTime >= 0 && Math.abs(v.currentTime - lastWatchTime) >= 0.08;
        lastWatchTime = v.currentTime;

        if (!progressed && v.readyState < 3) {
            stalledSeconds += 2;
            if (stalledSeconds === 6) {
                tryJumpBufferHole(v);
                if (currentHls) {
                    try {
                        currentHls.startLoad(v.currentTime > 1 ? Math.floor(v.currentTime) : -1);
                    } catch (e) {}
                }
            } else if (stalledSeconds >= 16) {
                stalledSeconds = 0;
                handleUnrecoverableStreamError('当前线路持续缓冲超时');
            }
        } else {
            stalledSeconds = 0;
        }
    }, 2000);

    loadingSlowHintTimer = setTimeout(function () {
        if ((art && art.video && art.video.currentTime > 0) || isAutoFailingOver) {
            return;
        }
        const loadingElement = document.getElementById('player-loading');
        if (loadingElement && loadingElement.style.display !== 'none') {
            loadingElement.innerHTML = `
                <div class="loading-spinner"></div>
                <div class="text-sm text-[#e4e4e7] font-medium">当前线路响应较慢，正在加速建立缓冲...</div>
                <div class="text-xs text-[#a1a1aa]">若持续无响应，系统将自动为您切换更快片源</div>
            `;
        }
    }, 8000);
}

// 尝试微跳跨越解码缓冲区微小时间轴空洞，避免画面定格
function tryJumpBufferHole(video) {
    if (!video || !video.buffered || video.buffered.length === 0) return false;
    const cur = video.currentTime || 0;
    for (let i = 0; i < video.buffered.length; i++) {
        const start = video.buffered.start(i);
        const end = video.buffered.end(i);
        if (start > cur && start - cur <= 4.0 && end > start + 0.2) {
            video.currentTime = start + 0.05;
            video.play().catch(() => {});
            return true;
        }
    }
    return false;
}

// 下一集 M3U8 静默预解析（距离本集结束 <= 60s 且开启自动连播时预热 DNS/TLS 与索引）
async function prefetchNextEpisodeIfNeeded() {
    if (!autoplayEnabled || !art || !art.video) return;
    const duration = art.video.duration;
    const currentTime = art.video.currentTime;
    if (!duration || isNaN(duration) || duration < 60) return;

    const remaining = duration - currentTime;
    if (remaining > 60 || remaining < 1.5) return;

    const nextIndex = currentEpisodeIndex + 1;
    if (nextIndex >= currentEpisodes.length) return;

    const nextUrl = currentEpisodes[nextIndex];
    if (!nextUrl || prefetchedEpisodeUrl === nextUrl) return;
    prefetchedEpisodeUrl = nextUrl;

    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const resp = await fetch(nextUrl, {
            method: 'GET',
            mode: 'cors',
            credentials: 'omit',
            signal: controller.signal
        });
        clearTimeout(timer);
        if (!resp.ok) return;
        const text = await resp.text();
        // 若为主索引列表（Master Playlist），继续静默预热首个子清晰度索引以建立边缘节点连接
        if (text && text.includes('#EXT-X-STREAM-INF')) {
            const lines = text.split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
                const line = lines[i].trim();
                if (line && !line.startsWith('#')) {
                    const subUrl = new URL(line, resp.url || nextUrl).toString();
                    const subCtrl = new AbortController();
                    const subTimer = setTimeout(() => subCtrl.abort(), 4000);
                    fetch(subUrl, { method: 'GET', mode: 'cors', credentials: 'omit', signal: subCtrl.signal })
                        .then(() => clearTimeout(subTimer))
                        .catch(() => clearTimeout(subTimer));
                    break;
                }
            }
        }
    } catch (e) {
        // 预热失败静默忽略，不影响当前播放
    }
}

// 初始化播放器
function initPlayer(videoUrl, resumePositionOverride = null) {
    if (!videoUrl) {
        return;
    }

    clearPlayerRuntimeTimers();

    // 清理旧 HLS 与 ArtPlayer 实例
    if (currentHls && currentHls.destroy) {
        try {
            currentHls.destroy();
        } catch (e) {}
        currentHls = null;
    }
    if (art) {
        try {
            art.destroy();
        } catch (e) {}
        art = null;
    }

    const errorEl = document.getElementById('error');
    if (errorEl) errorEl.style.display = 'none';
    const loadingEl = document.getElementById('player-loading');
    if (loadingEl) {
        loadingEl.style.display = 'flex';
        loadingEl.innerHTML = `
            <div class="loading-spinner"></div>
            <div class="text-sm text-[#e4e4e7] font-medium">正在缓冲高清视频流...</div>
        `;
    }

    // 高吞吐防卡顿 HLS.js 参数配置
    const hlsConfig = {
        debug: false,
        loader: adFilteringEnabled ? CustomHlsJsLoader : Hls.DefaultConfig.loader,
        enableWorker: true,
        lowLatencyMode: false,
        // 缩减回看缓存（30s）释放内存，大幅扩容前向预加载缓冲池（60s~180s / 90MB）
        backBufferLength: 30,
        maxBufferLength: 60,
        maxMaxBufferLength: 180,
        maxBufferSize: 90 * 1000 * 1000,
        maxBufferHole: 0.8,
        highBufferWatchdogPeriod: 2,
        nudgeOffset: 0.2,
        nudgeMaxRetry: 8,
        maxFragLookUpTolerance: 0.25,
        // 快速超时与高频重试：单分片 10s 无响应即切换重试，避免等空缓冲池
        manifestLoadingTimeOut: 10000,
        manifestLoadingMaxRetry: 4,
        manifestLoadingRetryDelay: 500,
        manifestLoadingMaxRetryTimeout: 8000,
        levelLoadingTimeOut: 10000,
        levelLoadingMaxRetry: 4,
        levelLoadingRetryDelay: 500,
        levelLoadingMaxRetryTimeout: 8000,
        fragLoadingTimeOut: 10000,
        fragLoadingMaxRetry: 6,
        fragLoadingRetryDelay: 500,
        fragLoadingMaxRetryTimeout: 8000,
        startFragPrefetch: true,
        testBandwidth: true,
        startLevel: -1,
        abrEwmaDefaultEstimate: 1200000,
        abrBandWidthFactor: 0.9,
        abrBandWidthUpFactor: 0.7,
        abrMaxWithRealBitrate: true,
        stretchShortVideoTrack: true,
        appendErrorMaxRetry: 6,
        liveSyncDurationCount: 3,
        liveDurationInfinity: false
    };

    // 创建 ArtPlayer 实例（移除强制 crossOrigin: 'anonymous' 以避免第三方 CDN 无 CORS 头导致黑屏拦截）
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
        screenshot: false,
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
        theme: '#e11d48',
        lang: navigator.language.toLowerCase(),
        customType: {
            m3u8: function (video, url) {
                if (currentHls && currentHls.destroy) {
                    try {
                        currentHls.destroy();
                    } catch (e) {}
                    currentHls = null;
                }

                const hideOverlays = () => {
                    const pLoading = document.getElementById('player-loading');
                    if (pLoading) pLoading.style.display = 'none';
                    const pErr = document.getElementById('error');
                    if (pErr) pErr.style.display = 'none';
                };

                video.addEventListener('playing', hideOverlays);
                video.addEventListener('canplay', hideOverlays);

                // 优先使用 HLS.js（支持 MSE 的全平台现代浏览器），不支持 MSE 的 iOS Safari 自动回退原生播放
                if (typeof Hls !== 'undefined' && Hls.isSupported()) {
                    const hls = new Hls(hlsConfig);
                    currentHls = hls;

                    let networkRetryCount = 0;
                    let mediaRecoverCount = 0;
                    let lastMediaRecoverAt = 0;
                    let appendErrorCount = 0;

                    hls.loadSource(url);
                    hls.attachMedia(video);

                    let sourceElement = video.querySelector('source');
                    if (sourceElement) {
                        sourceElement.src = url;
                    } else {
                        sourceElement = document.createElement('source');
                        sourceElement.src = url;
                        video.appendChild(sourceElement);
                    }
                    video.disableRemotePlayback = false;

                    hls.on(Hls.Events.MANIFEST_PARSED, function () {
                        video.play().catch(() => {});
                    });

                    hls.on(Hls.Events.FRAG_LOADED, function () {
                        networkRetryCount = 0;
                        appendErrorCount = 0;
                        hideOverlays();
                    });

                    hls.on(Hls.Events.LEVEL_LOADED, function () {
                        hideOverlays();
                    });

                    // 全时段流媒体自愈状态机（播放全程生效，不因已开播而失效）
                    hls.on(Hls.Events.ERROR, function (event, data) {
                        if (currentHls !== hls) return;

                        // 非致命错误自愈：微跳跨过缓冲孔洞或热重置解码缓冲
                        if (!data.fatal) {
                            if (data.details === 'bufferStalledError' || data.details === 'bufferSeekOverHole') {
                                tryJumpBufferHole(video);
                            } else if (data.details === 'bufferAppendError') {
                                appendErrorCount++;
                                if (appendErrorCount >= 3) {
                                    appendErrorCount = 0;
                                    try {
                                        hls.recoverMediaError();
                                    } catch (e) {}
                                }
                            }
                            return;
                        }

                        // 致命错误全程接管自愈
                        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                            const statusCode = data.response && data.response.code;
                            const isHardDead = statusCode === 403 || statusCode === 404 || statusCode === 410;

                            if (!isHardDead && networkRetryCount < 4) {
                                networkRetryCount++;
                                const backoffMs = Math.min(400 * Math.pow(1.8, networkRetryCount - 1), 3000);
                                if (networkRetryCount === 2 && typeof showToast === 'function') {
                                    showToast('网络波动，正在自动重连视频流...', 'info');
                                }
                                setTimeout(() => {
                                    if (currentHls === hls) {
                                        const resumeAt = video.currentTime > 1 ? Math.floor(video.currentTime) : -1;
                                        hls.startLoad(resumeAt);
                                    }
                                }, backoffMs);
                            } else {
                                handleUnrecoverableStreamError(isHardDead ? '当前片源链接已失效或受限' : '当前播放线路连接超时');
                            }
                        } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
                            const now = Date.now();
                            if (now - lastMediaRecoverAt > 15000) {
                                mediaRecoverCount = 0;
                            }
                            mediaRecoverCount++;
                            lastMediaRecoverAt = now;

                            if (mediaRecoverCount === 1) {
                                try {
                                    hls.recoverMediaError();
                                    video.play().catch(() => {});
                                } catch (e) {
                                    handleUnrecoverableStreamError('当前片源视频流解码失败');
                                }
                            } else if (mediaRecoverCount === 2) {
                                try {
                                    hls.swapAudioCodec();
                                    hls.recoverMediaError();
                                    video.play().catch(() => {});
                                } catch (e) {
                                    handleUnrecoverableStreamError('当前片源音视频编码不兼容');
                                }
                            } else {
                                handleUnrecoverableStreamError('当前片源视频流解码异常');
                            }
                        } else {
                            handleUnrecoverableStreamError('视频流无法加载或格式不兼容');
                        }
                    });
                } else if (video.canPlayType('application/vnd.apple.mpegurl') || video.canPlayType('audio/mpegurl')) {
                    // iOS Safari 等不支持 MSE 的环境回退原生 HLS 播放
                    video.src = url;
                    video.addEventListener('loadedmetadata', function () {
                        hideOverlays();
                        video.play().catch(() => {});
                    }, { once: true });
                    video.addEventListener('error', function () {
                        handleUnrecoverableStreamError('当前片源在原生播放器下无法加载');
                    }, { once: true });
                } else {
                    handleUnrecoverableStreamError('当前浏览器环境不支持 HLS 视频流播放');
                }
            }
        }
    });

    // 自动隐藏工具栏的逻辑
    let hideTimer;
    const HIDE_DELAY = 2000;
    let isMouseActive = false;
    let isMouseOverPlayer = false;

    function hideControls() {
        if (!art || isMouseActive || !isMouseOverPlayer) return;
        art.controls.classList.add('art-controls-hide');
    }

    function showControls() {
        if (!art) return;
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

    const markPlayerEnter = () => { isMouseOverPlayer = true; };
    const markPlayerLeave = () => { isMouseOverPlayer = false; };

    function handleMouseLeave() {
        hideControls();
        clearTimeout(hideTimer);
    }

    function handleMouseEnter() {
        isMouseActive = true;
        resetHideTimer();
    }

    art.on('fullscreenWeb:enter', () => {
        document.addEventListener('mousemove', resetHideTimer);
        document.addEventListener('mouseleave', handleMouseLeave);
        document.addEventListener('mouseenter', handleMouseEnter);
        art.player.addEventListener('mouseenter', markPlayerEnter);
        art.player.addEventListener('mouseleave', markPlayerLeave);
        isMouseOverPlayer = true;
        resetHideTimer();
    });

    art.on('fullscreenWeb:exit', () => {
        document.removeEventListener('mousemove', resetHideTimer);
        document.removeEventListener('mouseleave', handleMouseLeave);
        document.removeEventListener('mouseenter', handleMouseEnter);
        art.player.removeEventListener('mouseenter', markPlayerEnter);
        art.player.removeEventListener('mouseleave', markPlayerLeave);
        clearTimeout(hideTimer);
        showControls();
    });

    art.on('ready', () => {
        art.controls.classList.add('art-controls-hide');
        if (art.video) {
            art.video.addEventListener('pause', saveCurrentProgress);
            let lastSave = 0;
            art.video.addEventListener('timeupdate', function () {
                const now = Date.now();
                if (now - lastSave > 5000) {
                    saveCurrentProgress();
                    lastSave = now;
                }
                prefetchNextEpisodeIfNeeded();
            });
        }
    });

    art.on('fullscreen', function () {
        if (window.screen.orientation && window.screen.orientation.lock) {
            window.screen.orientation.lock('landscape').catch(() => {});
        }
    });

    let pendingResumeOverride = (typeof resumePositionOverride === 'number' && resumePositionOverride > 2)
        ? resumePositionOverride
        : null;

    art.on('video:loadedmetadata', function () {
        const pLoading = document.getElementById('player-loading');
        if (pLoading) pLoading.style.display = 'none';
        videoHasEnded = false;

        const consumedOverride = pendingResumeOverride;
        pendingResumeOverride = null;

        const urlParams = new URLSearchParams(window.location.search);
        const paramPos = parseInt(urlParams.get('position') || '0', 10);
        const targetPosition = (typeof consumedOverride === 'number' && consumedOverride > 2)
            ? consumedOverride
            : paramPos;

        if (targetPosition > 2 && art.duration > 0 && targetPosition < art.duration - 2) {
            art.currentTime = targetPosition;
            showPositionRestoreHint(targetPosition);
        } else {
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
            } catch (e) {}
        }

        setTimeout(saveToHistory, 3000);
        startProgressSaveInterval();
    });

    // 绑定移动端长按三倍速播放
    setupLongPressSpeedControl();

    // 视频自然播完连播下一集
    art.on('video:ended', function () {
        videoHasEnded = true;
        clearVideoProgress();

        if (autoplayEnabled && currentEpisodeIndex < currentEpisodes.length - 1) {
            setTimeout(() => {
                playNextEpisode();
                videoHasEnded = false;
            }, 600);
        } else if (art) {
            art.fullscreen = false;
        }
    });

    // 双击切换全屏（只绑定一次，避免每次缓冲恢复重复叠加监听器）
    let dblClickBound = false;
    art.on('video:playing', () => {
        if (art && art.video && !dblClickBound) {
            dblClickBound = true;
            art.video.addEventListener('dblclick', () => {
                art.fullscreen = !art.fullscreen;
                art.play();
            });
        }
    });

    startPlayerRuntimeTimers();
}

// 自定义 M3U8 Loader：精准剔除异源插播广告块，完整保留合法正片的 #EXT-X-DISCONTINUITY 时间轴衔接标记
class CustomHlsJsLoader extends Hls.DefaultConfig.loader {
    constructor(config) {
        super(config);
        const load = this.load.bind(this);
        this.load = function (context, config, callbacks) {
            if (context.type === 'manifest' || context.type === 'level') {
                const onSuccess = callbacks.onSuccess;
                callbacks.onSuccess = function (response, stats, context) {
                    if (response.data && typeof response.data === 'string') {
                        response.data = filterAdsFromM3U8(response.data, response.url || context.url);
                    }
                    return onSuccess(response, stats, context);
                };
            }
            load(context, config, callbacks);
        };
    }
}

// 提取分片 URL 的「域名 + 归一化目录」签名，用于区分正片分片流与插播广告流
function getSegmentStreamSignature(uri, baseUrl) {
    try {
        const resolved = new URL(uri, baseUrl || window.location.href);
        const lastSlash = resolved.pathname.lastIndexOf('/');
        const dir = lastSlash >= 0 ? resolved.pathname.substring(0, lastSlash) : '';
        const normalizedDir = dir.replace(/\/\d{1,4}$/, '');
        return `${resolved.host}${normalizedDir}`;
    } catch (e) {
        return uri.split('/').slice(0, -1).join('/');
    }
}

// 智能 M3U8 广告块过滤算法：仅剔除插播广告分片块，严禁盲删正片 #EXT-X-DISCONTINUITY 导致解码时间轴断层
function filterAdsFromM3U8(m3u8Content, playlistUrl = '') {
    if (!m3u8Content || typeof m3u8Content !== 'string') return '';
    // 主清晰度索引表（Master Playlist）不做分片级过滤
    if (m3u8Content.includes('#EXT-X-STREAM-INF')) return m3u8Content;
    // 无不连续标记的纯净单段流直接原样返回，零性能损耗
    if (!m3u8Content.includes('#EXT-X-DISCONTINUITY')) return m3u8Content;

    const rawLines = m3u8Content.split(/\r?\n/);
    const headerLines = [];
    const blocks = [];
    let hasEndList = false;

    let inBody = false;
    let currentBlock = { segments: [], extraTags: [] };
    let pendingMeta = [];
    let pendingDuration = 0;

    for (let i = 0; i < rawLines.length; i++) {
        const line = rawLines[i];
        const trimmed = line.trim();
        if (!trimmed) continue;

        if (trimmed === '#EXT-X-ENDLIST') {
            hasEndList = true;
            continue;
        }

        if (!inBody) {
            if (trimmed === '#EXT-X-DISCONTINUITY') {
                inBody = true;
                currentBlock = { segments: [], extraTags: [], hadLeadingDiscontinuity: true };
                continue;
            }
            if (trimmed.startsWith('#EXTINF:')) {
                inBody = true;
            } else {
                headerLines.push(line);
                continue;
            }
        }

        if (trimmed === '#EXT-X-DISCONTINUITY') {
            if (currentBlock.segments.length > 0 || currentBlock.extraTags.length > 0) {
                blocks.push(currentBlock);
            }
            currentBlock = { segments: [], extraTags: [], hadLeadingDiscontinuity: true };
            pendingMeta = [];
            pendingDuration = 0;
            continue;
        }

        if (trimmed.startsWith('#EXTINF:')) {
            const durMatch = trimmed.match(/#EXTINF:([\d.]+)/);
            pendingDuration = durMatch ? parseFloat(durMatch[1]) || 0 : 0;
            pendingMeta.push(line);
        } else if (trimmed.startsWith('#')) {
            pendingMeta.push(line);
        } else {
            currentBlock.segments.push({
                meta: pendingMeta,
                uri: line,
                duration: pendingDuration,
                sig: getSegmentStreamSignature(trimmed, playlistUrl)
            });
            pendingMeta = [];
            pendingDuration = 0;
        }
    }

    if (currentBlock.segments.length > 0 || currentBlock.extraTags.length > 0) {
        blocks.push(currentBlock);
    }

    if (blocks.length <= 1) {
        return m3u8Content;
    }

    // 统计全片主导流签名与总时长
    const sigDurationMap = new Map();
    let totalDuration = 0;
    let totalSegments = 0;

    blocks.forEach(block => {
        block.totalDuration = 0;
        block.segments.forEach(seg => {
            block.totalDuration += seg.duration;
            totalDuration += seg.duration;
            totalSegments += 1;
            sigDurationMap.set(seg.sig, (sigDurationMap.get(seg.sig) || 0) + seg.duration);
        });
    });

    let dominantSig = '';
    let dominantDuration = 0;
    sigDurationMap.forEach((dur, sig) => {
        if (dur > dominantDuration) {
            dominantDuration = dur;
            dominantSig = sig;
        }
    });

    const hasClearDominantStream = totalDuration >= 90 && totalSegments >= 10 && (dominantDuration / totalDuration >= 0.65);
    const explicitAdPattern = /(?:^|[\/_.-])(?:ad|ads|advert|adjump|guanggao)(?:[\/_.-]|$)/i;

    const keptBlocks = blocks.filter(block => {
        if (block.segments.length === 0) return false;
        const hasExplicitAdUrl = block.segments.some(seg => explicitAdPattern.test(seg.uri));
        if (hasExplicitAdUrl && block.totalDuration <= 90) {
            return false;
        }
        if (hasClearDominantStream) {
            const allForeignSig = block.segments.every(seg => seg.sig !== dominantSig);
            if (allForeignSig && block.totalDuration <= 45 && block.segments.length <= 15) {
                return false;
            }
        }
        return true;
    });

    if (keptBlocks.length === 0) {
        return m3u8Content;
    }

    const outputLines = [...headerLines];
    keptBlocks.forEach((block, idx) => {
        if (idx > 0) {
            outputLines.push('#EXT-X-DISCONTINUITY');
        }
        block.segments.forEach(seg => {
            outputLines.push(...seg.meta);
            outputLines.push(seg.uri);
        });
    });

    if (hasEndList) {
        outputLines.push('#EXT-X-ENDLIST');
    }

    return outputLines.join('\n');
}

// 处理不可恢复流错误：优先自动测速无缝切换备用片源，兜底展示错误面板
function handleUnrecoverableStreamError(message) {
    if (window.isSwitchingVideo || isAutoFailingOver) return;
    if (autoSwitchEnabled) {
        attemptAutoFailoverSource(message, false);
        return;
    }
    showError(message);
}

// 显示错误遮罩
function showError(message) {
    clearPlayerRuntimeTimers();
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

    // 更新当前剧集索引并重置单集换源/预热状态
    currentEpisodeIndex = index;
    currentVideoUrl = url;
    videoHasEnded = false;
    prefetchedEpisodeUrl = '';
    triedFailoverSources.clear();
    currentStreamProbeState = null;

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
        startPlayerRuntimeTimers();
        art.switch = url;
    }

    // 更新UI并异步刷新当前集延迟状态
    renderResourceInfoBar();
    probeCurrentActiveStream();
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

// =====================================================
// 多片源流媒体实时测速、动态优选排序与故障无缝自动换源
// =====================================================

// 实测单条 M3U8 流真实连通性、CORS/协议兼容性与首包延迟（仅读取前 512 字节即释放连接，极低流量开销）
async function probeM3u8Stream(streamUrl, timeoutMs = 4500) {
    if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) {
        return { ok: false, latency: Infinity, tier: 'dead', label: '不可用' };
    }
    if (window.location.protocol === 'https:' && streamUrl.startsWith('http://')) {
        return { ok: false, latency: Infinity, tier: 'dead', label: '协议受限' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startAt = performance.now();

    try {
        const resp = await fetch(streamUrl, {
            method: 'GET',
            mode: 'cors',
            credentials: 'omit',
            cache: 'no-store',
            signal: controller.signal
        });

        if (!resp.ok) {
            clearTimeout(timer);
            return { ok: false, latency: Infinity, tier: 'dead', label: `异常 ${resp.status}` };
        }

        let sample = '';
        if (resp.body && typeof resp.body.getReader === 'function') {
            const reader = resp.body.getReader();
            const { value } = await reader.read();
            if (value) {
                sample = new TextDecoder('utf-8').decode(value.slice(0, 512));
            }
            reader.cancel().catch(() => {});
        } else {
            const fullText = await resp.text();
            sample = fullText.slice(0, 512);
        }

        clearTimeout(timer);
        const latency = Math.max(1, Math.round(performance.now() - startAt));

        if (!sample.includes('#EXTM3U')) {
            return { ok: false, latency: Infinity, tier: 'dead', label: '非标准流' };
        }

        if (latency <= 450) {
            return { ok: true, latency, tier: 'fast', label: `极速 ${latency}ms` };
        }
        if (latency <= 1200) {
            return { ok: true, latency, tier: 'good', label: `流畅 ${latency}ms` };
        }
        return { ok: true, latency, tier: 'slow', label: `较慢 ${latency}ms` };
    } catch (e) {
        clearTimeout(timer);
        return { ok: false, latency: Infinity, tier: 'dead', label: '超时/受限' };
    }
}

function buildSpeedBadgeHtml(probeState, extraClass = '') {
    if (!probeState || probeState.tier === 'pending') {
        return `<span class="speed-badge is-pending ${extraClass}"><span class="speed-badge-dot"></span><span>测速中...</span></span>`;
    }
    const tierClass = probeState.tier === 'fast' ? 'is-fast'
        : probeState.tier === 'good' ? 'is-good'
        : probeState.tier === 'slow' ? 'is-slow'
        : 'is-dead';
    const safeLabel = typeof escapeHtml === 'function' ? escapeHtml(probeState.label) : probeState.label;
    return `<span class="speed-badge ${tierClass} ${extraClass}"><span class="speed-badge-dot"></span><span>${safeLabel}</span></span>`;
}

function getSourceDisplayNameByKey(sourceKey) {
    if (!sourceKey) return '默认线路';
    if (API_SITES[sourceKey]) return API_SITES[sourceKey].name;
    if (sourceKey.startsWith('custom_')) {
        const customList = JSON.parse(localStorage.getItem('customAPIs') || '[]');
        const customIndex = parseInt(sourceKey.replace('custom_', ''), 10);
        if (customList[customIndex]) {
            return customList[customIndex].name || '自定义片源';
        }
    }
    return sourceKey;
}

function toggleAutoSwitchSource(enabled) {
    autoSwitchEnabled = Boolean(enabled);
    try {
        localStorage.setItem('autoSwitchSourceEnabled', autoSwitchEnabled ? 'true' : 'false');
    } catch (e) {}
    if (typeof showToast === 'function') {
        showToast(autoSwitchEnabled ? '已开启故障自动优选换源' : '已关闭故障自动换源', 'info');
    }
}

async function probeCurrentActiveStream() {
    if (!currentVideoUrl) return;
    const targetSnapshot = currentVideoUrl;
    currentStreamProbeState = { tier: 'pending', label: '测速中...' };
    const slot = document.getElementById('currentSourceSpeedSlot');
    if (slot) slot.innerHTML = buildSpeedBadgeHtml(currentStreamProbeState);

    const result = await probeM3u8Stream(targetSnapshot, 4500);
    if (currentVideoUrl !== targetSnapshot) return;
    currentStreamProbeState = result;
    const updatedSlot = document.getElementById('currentSourceSpeedSlot');
    if (updatedSlot) updatedSlot.innerHTML = buildSpeedBadgeHtml(result);
}

function renderResourceInfoBar() {
    const container = document.getElementById('resourceInfoBarContainer');
    if (!container) return;

    const urlParams = new URLSearchParams(window.location.search);
    const currentSource = urlParams.get('source') || '';
    const resourceName = getSourceDisplayNameByKey(currentSource);
    const safeName = typeof escapeHtml === 'function' ? escapeHtml(resourceName) : resourceName;
    const speedHtml = currentStreamProbeState ? buildSpeedBadgeHtml(currentStreamProbeState) : '';

    container.innerHTML = `
        <div class="resource-info-bar-left">
            <span class="resource-source-pill">
                <span class="resource-source-dot"></span>
                <span class="truncate">当前线路：${safeName}</span>
            </span>
            <span class="resource-info-bar-videos">共 ${currentEpisodes.length} 集</span>
            <span id="currentSourceSpeedSlot">${speedHtml}</span>
        </div>
        <div class="resource-info-bar-right">
            <label class="inline-flex items-center gap-1.5 sm:gap-2 cursor-pointer select-none" title="当前线路卡死或失效时，自动测速并切换至延迟最低的备用片源">
                <span class="text-xs text-[#a1a1aa]">自动换源</span>
                <span class="switch">
                    <input type="checkbox" id="autoSwitchToggle" ${autoSwitchEnabled ? 'checked' : ''} onchange="toggleAutoSwitchSource(this.checked)">
                    <span class="slider"></span>
                </span>
            </label>
            <button type="button" class="resource-switch-btn" id="switchResourceBtn" onclick="showSwitchResourceModal()">
                <span class="resource-switch-icon">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" xmlns="http://www.w3.org/2000/svg">
                        <path d="M8 7h12m0 0l-4-4m4 4l-4 4m0 6H4m0 0l4 4m-4-4l4-4" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                    </svg>
                </span>
                <span>测速换源</span>
            </button>
        </div>
    `;
}

// 获取候选片源列表（若访客直接打开分享链接尚未初始化本地片源设置，自动回退全部非成人内置片源）
function getCandidateResourceOptions(ensureFallbackPool = false) {
    const activeSelected = JSON.parse(localStorage.getItem('selectedAPIs') || '[]');
    const activeCustom = JSON.parse(localStorage.getItem('customAPIs') || '[]');
    let candidateKeys = activeSelected.length > 0 ? [...activeSelected] : [...selectedAPIs];

    if (candidateKeys.length === 0 || (ensureFallbackPool && candidateKeys.length < 3)) {
        const builtinKeys = Object.keys(API_SITES).filter(k => !API_SITES[k].adult);
        const merged = new Set([...candidateKeys, ...builtinKeys]);
        candidateKeys = Array.from(merged);
    }

    const validCandidateKeys = candidateKeys.filter((curr) => {
        if (typeof curr !== 'string') return false;
        if (curr.startsWith('custom_')) {
            const customIndex = parseInt(curr.replace('custom_', ''), 10);
            return Boolean(activeCustom[customIndex]);
        }
        return Boolean(API_SITES[curr]);
    });

    return validCandidateKeys.map((curr) => {
        if (API_SITES[curr]) {
            return { key: curr, name: API_SITES[curr].name };
        }
        const customIndex = parseInt(curr.replace('custom_', ''), 10);
        return { key: curr, name: activeCustom[customIndex]?.name || '自定义片源' };
    });
}

// 拉取单个候选源详情并实测对应集数的流媒体延迟（带 60 秒内存缓存，避免重复请求）
async function fetchAndProbeCandidateSource(sourceKey, vodId, targetEpisodeIndex) {
    const cacheKey = `${sourceKey}_${vodId}_${targetEpisodeIndex}`;
    const cached = sourceDetailProbeCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < 60000) {
        return cached;
    }

    const detailData = await fetchEpisodesBySourceAndId(vodId, sourceKey);
    if (!detailData || !Array.isArray(detailData.episodes) || detailData.episodes.length === 0) {
        const deadEntry = {
            sourceKey,
            vodId,
            detailData: null,
            probeResult: { ok: false, latency: Infinity, tier: 'dead', label: '无有效流' },
            timestamp: Date.now()
        };
        sourceDetailProbeCache.set(cacheKey, deadEntry);
        return deadEntry;
    }

    const epIdx = targetEpisodeIndex < detailData.episodes.length ? targetEpisodeIndex : 0;
    const streamUrl = detailData.episodes[epIdx];
    const probeResult = await probeM3u8Stream(streamUrl, 4500);

    const entry = {
        sourceKey,
        vodId,
        detailData,
        probeResult,
        hasExactEpisode: targetEpisodeIndex < detailData.episodes.length,
        timestamp: Date.now()
    };
    sourceDetailProbeCache.set(cacheKey, entry);
    return entry;
}

function normalizeMediaTitle(title) {
    return String(title || '').replace(/[\s·:：\-—_（）()【】\[\]]+/g, '').toLowerCase();
}

async function showSwitchResourceModal() {
    if (!isPasswordVerified()) {
        if (typeof showPasswordModal === 'function') showPasswordModal();
        return;
    }
    const urlParams = new URLSearchParams(window.location.search);
    const currentSourceCode = urlParams.get('source') || '';
    const currentVideoId = urlParams.get('id') || '';

    const modal = document.getElementById('modal');
    const modalTitle = document.getElementById('modalTitle');
    const modalContent = document.getElementById('modalContent');

    const safeVideoTitle = typeof escapeHtml === 'function' ? escapeHtml(currentVideoTitle) : currentVideoTitle;
    modalTitle.innerHTML = `<span class="break-words">测速切换片源 &middot; ${safeVideoTitle}</span>`;
    modalContent.innerHTML = `
        <div class="flex flex-col items-center justify-center py-14 text-[#a1a1aa] gap-3">
            <div class="w-6 h-6 border-2 border-[#e11d48] border-t-transparent rounded-full animate-spin"></div>
            <span class="text-sm">正在并发检索并实测各片源流媒体延迟...</span>
        </div>
    `;
    modal.classList.remove('hidden');

    const resourceOptions = getCandidateResourceOptions(true);
    const targetNormTitle = normalizeMediaTitle(currentVideoTitle);

    const allResults = {};
    await Promise.all(resourceOptions.map(async (opt) => {
        // 换源仅拉取第 1 页精准匹配，大幅降低等待时间
        const queryResult = await searchByAPIAndKeyWord(opt.key, currentVideoTitle, 1);
        if (!queryResult || queryResult.length === 0) return;

        let exactMatch = queryResult.find(res => res.vod_name === currentVideoTitle);
        if (!exactMatch && targetNormTitle) {
            exactMatch = queryResult.find(res => normalizeMediaTitle(res.vod_name) === targetNormTitle);
        }
        allResults[opt.key] = exactMatch || queryResult[0];
    }));

    const candidateOrder = resourceOptions.map(o => o.key);
    const sortedResults = Object.entries(allResults).sort(([keyA, resultA], [keyB, resultB]) => {
        const isCurrentA = String(keyA) === String(currentSourceCode) && String(resultA.vod_id) === String(currentVideoId);
        const isCurrentB = String(keyB) === String(currentSourceCode) && String(resultB.vod_id) === String(currentVideoId);
        if (isCurrentA && !isCurrentB) return -1;
        if (!isCurrentA && isCurrentB) return 1;
        return candidateOrder.indexOf(keyA) - candidateOrder.indexOf(keyB);
    });

    if (sortedResults.length === 0) {
        modalContent.innerHTML = `
            <div class="text-center py-14 text-[#71717a]">
                <p class="text-sm text-[#e4e4e7] font-medium mb-1">未检索到其他同名片源</p>
                <p class="text-xs">可返回首页在右上角「片源设置」中启用更多采集源后再试</p>
            </div>
        `;
        return;
    }

    let cardsHtml = '';
    for (const [sourceKey, result] of sortedResults) {
        if (!result) continue;

        const isCurrentSource = String(sourceKey) === String(currentSourceCode) && String(result.vod_id) === String(currentVideoId);
        const sourceName = resourceOptions.find(opt => opt.key === sourceKey)?.name || '未知片源';
        const cleanedVodName = typeof cleanMediaText === 'function' ? cleanMediaText(result.vod_name || '') : (result.vod_name || '');
        const cleanedRemarks = typeof cleanMediaText === 'function' ? cleanMediaText(result.vod_remarks || '') : (result.vod_remarks || '');
        const safeName = typeof escapeHtml === 'function' ? escapeHtml(cleanedVodName) : cleanedVodName;
        const safeSource = typeof escapeHtml === 'function' ? escapeHtml(sourceName) : sourceName;
        const safeRemarks = typeof escapeHtml === 'function' ? escapeHtml(cleanedRemarks) : cleanedRemarks;
        const safePic = typeof escapeHtml === 'function' ? escapeHtml(result.vod_pic || '') : (result.vod_pic || '');
        const hasValidPic = typeof result.vod_pic === 'string' && /^https?:\/\//i.test(result.vod_pic);
        const safeVodId = String(result.vod_id || '').replace(/[^\w-]/g, '');
        const cardDomId = `switch-card-${sourceKey}-${safeVodId}`;

        cardsHtml += `
            <article id="${cardDomId}"
                     data-current="${isCurrentSource ? '1' : '0'}"
                     data-latency="999999"
                     class="poster-card ${isCurrentSource ? 'opacity-90 cursor-default' : ''}"
                     ${!isCurrentSource ? `onclick="switchToResource('${sourceKey}', '${safeVodId}')"` : ''}>
                <div class="poster-frame ${isCurrentSource ? '!border-[#e11d48]/70' : ''}">
                    ${hasValidPic ? `
                        <img src="${safePic}"
                             alt="${safeName}"
                             data-title="${safeName}"
                             referrerpolicy="no-referrer"
                             loading="lazy"
                             decoding="async"
                             class="poster-img"
                             onerror="handlePosterImgError(this)">
                    ` : `
                        <div class="poster-fallback">
                            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" stroke-width="1.6"></rect><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M7 4v16M17 4v16"></path></svg>
                            <div class="poster-fallback-title">${safeName}</div>
                        </div>
                    `}
                    <div class="poster-scrim"></div>
                    <span class="poster-badge-top poster-badge-top-compact">${safeSource}</span>
                    <div class="poster-speed-corner" data-role="speed-slot">
                        ${buildSpeedBadgeHtml({ tier: 'pending' })}
                    </div>
                    ${safeRemarks ? `
                        <div class="poster-badge-bottom">
                            <span class="poster-remarks">${safeRemarks}</span>
                        </div>
                    ` : ''}
                    ${isCurrentSource ? `
                        <div class="absolute inset-0 z-10 bg-black/55 flex items-center justify-center pointer-events-none">
                            <span class="px-2.5 py-1 rounded-md bg-[#e11d48] text-white text-xs font-semibold shadow">当前线路</span>
                        </div>
                    ` : ''}
                </div>
                <div class="poster-meta">
                    <h3 class="poster-title">${safeName}</h3>
                    <p class="poster-sub" data-role="sub-meta">${safeSource}</p>
                </div>
            </article>
        `;
    }

    modalContent.innerHTML = `
        <div id="switchProbeSummaryBar" class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-3.5 px-3 sm:px-3.5 py-2.5 rounded-lg bg-white/[0.03] border border-white/[0.07] text-xs text-[#a1a1aa]">
            <span id="switchProbeStatusText" class="leading-relaxed">正在实测 ${sortedResults.length} 条线路的流媒体首包延迟，最快线路将自动置顶...</span>
            <div id="switchFastestActionSlot" class="w-full sm:w-auto flex-shrink-0"></div>
        </div>
        <div id="switchSourceGrid" class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 sm:gap-3.5 py-1">
            ${cardsHtml}
        </div>
    `;

    // 并发探测各候选片源真实 M3U8 延迟并实时按速度重排卡片
    let finishedCount = 0;
    let bestAlt = null;

    const reorderSwitchGrid = () => {
        const grid = document.getElementById('switchSourceGrid');
        if (!grid) return;
        const cards = Array.from(grid.children);
        cards.sort((a, b) => {
            const curA = a.dataset.current === '1';
            const curB = b.dataset.current === '1';
            if (curA && !curB) return -1;
            if (!curA && curB) return 1;
            return Number(a.dataset.latency || 999999) - Number(b.dataset.latency || 999999);
        });
        cards.forEach(c => grid.appendChild(c));
    };

    sortedResults.forEach(async ([sourceKey, result]) => {
        if (!result) return;
        const safeVodId = String(result.vod_id || '').replace(/[^\w-]/g, '');
        const isCurrentSource = String(sourceKey) === String(currentSourceCode) && String(result.vod_id) === String(currentVideoId);
        const sourceName = resourceOptions.find(opt => opt.key === sourceKey)?.name || '未知片源';
        const cardDomId = `switch-card-${sourceKey}-${safeVodId}`;

        const probed = await fetchAndProbeCandidateSource(sourceKey, safeVodId, currentEpisodeIndex);
        finishedCount++;

        const cardEl = document.getElementById(cardDomId);
        if (cardEl) {
            const speedSlot = cardEl.querySelector('[data-role="speed-slot"]');
            if (speedSlot) {
                speedSlot.innerHTML = buildSpeedBadgeHtml(probed.probeResult);
            }
            const subMeta = cardEl.querySelector('[data-role="sub-meta"]');
            if (subMeta && probed.detailData && Array.isArray(probed.detailData.episodes)) {
                const safeSource = typeof escapeHtml === 'function' ? escapeHtml(sourceName) : sourceName;
                subMeta.textContent = `${safeSource} · 共 ${probed.detailData.episodes.length} 集`;
            }
            cardEl.dataset.latency = probed.probeResult.ok ? String(probed.probeResult.latency) : '9999999';
            if (!probed.probeResult.ok && !isCurrentSource) {
                cardEl.classList.add('opacity-60');
            }
        }

        if (!isCurrentSource && probed.probeResult.ok) {
            if (!bestAlt || probed.probeResult.latency < bestAlt.latency) {
                bestAlt = {
                    sourceKey,
                    vodId: safeVodId,
                    sourceName,
                    latency: probed.probeResult.latency
                };
            }
        }

        reorderSwitchGrid();

        const statusTextEl = document.getElementById('switchProbeStatusText');
        const actionSlotEl = document.getElementById('switchFastestActionSlot');
        if (statusTextEl) {
            if (finishedCount < sortedResults.length) {
                statusTextEl.textContent = `已测速 ${finishedCount} / ${sortedResults.length} 条线路...`;
            } else if (bestAlt) {
                statusTextEl.innerHTML = `测速完成 &middot; 推荐最快备用源：<strong class="text-[#34d399] font-semibold">${typeof escapeHtml === 'function' ? escapeHtml(bestAlt.sourceName) : bestAlt.sourceName} (${bestAlt.latency}ms)</strong>`;
            } else {
                statusTextEl.textContent = '全部候选线路测速完成';
            }
        }
        if (actionSlotEl && bestAlt) {
            actionSlotEl.innerHTML = `
                <button type="button" onclick="switchToResource('${bestAlt.sourceKey}', '${bestAlt.vodId}')" class="btn-primary w-full sm:w-auto !py-2 sm:!py-1.5 !px-3 !text-xs">
                    一键切换最快线路 (${bestAlt.latency}ms)
                </button>
            `;
        }
    });
}

// 原地无刷新热切换片源（保留全屏/滚动上下文与当前观看秒数）
function applySourceSwitchInPlace(sourceKey, vodId, detailData, resumePosition = 0, knownProbeState = null) {
    const episodes = detailData.episodes;
    const targetIndex = currentEpisodeIndex < episodes.length ? currentEpisodeIndex : 0;
    const targetUrl = episodes[targetIndex];
    const rawNextTitle = (detailData.videoInfo && detailData.videoInfo.title) || detailData.vod_name || currentVideoTitle || '未知视频';
    const nextTitle = (typeof cleanMediaText === 'function' ? cleanMediaText(rawNextTitle) : rawNextTitle) || '未知视频';

    currentEpisodes = episodes;
    currentEpisodeIndex = targetIndex;
    currentVideoTitle = nextTitle;
    currentVideoUrl = targetUrl;
    videoHasEnded = false;
    prefetchedEpisodeUrl = '';
    currentStreamProbeState = knownProbeState || null;

    // 同步地址栏参数（内置源不暴露裸 m3u8）
    try {
        const nextUrlObj = new URL(window.location.href);
        nextUrlObj.searchParams.set('id', vodId);
        nextUrlObj.searchParams.set('source', sourceKey);
        nextUrlObj.searchParams.set('index', String(targetIndex));
        nextUrlObj.searchParams.set('title', nextTitle);
        nextUrlObj.searchParams.delete('position');
        if (vodId && sourceKey && API_SITES[sourceKey]) {
            nextUrlObj.searchParams.delete('url');
        } else if (targetUrl) {
            nextUrlObj.searchParams.set('url', targetUrl);
        }
        window.history.replaceState({}, '', nextUrlObj.toString());
    } catch (e) {}

    try {
        localStorage.setItem('currentVideoTitle', nextTitle);
        if (detailData.videoInfo && detailData.videoInfo.cover) {
            localStorage.setItem('currentVideoCover', detailData.videoInfo.cover);
        }
        localStorage.setItem('currentEpisodes', JSON.stringify(episodes));
        localStorage.setItem('currentEpisodeIndex', String(targetIndex));
        localStorage.setItem('currentSourceCode', sourceKey);
        localStorage.setItem('currentPlayingId', String(vodId));
        localStorage.setItem('currentPlayingSource', String(sourceKey));
        localStorage.setItem('lastPlayTime', String(Date.now()));
    } catch (e) {}

    document.title = nextTitle + ' - IIEAO 开源观影';
    const videoTitleEl = document.getElementById('videoTitle');
    if (videoTitleEl) videoTitleEl.textContent = nextTitle;

    renderResourceInfoBar();
    if (!knownProbeState) {
        probeCurrentActiveStream();
    }
    updateEpisodeInfo();
    renderEpisodes();
    updateButtonStates();

    initPlayer(targetUrl, resumePosition);
}

// 手动点击卡片切换片源
async function switchToResource(sourceKey, vodId) {
    const modalEl = document.getElementById('modal');
    if (modalEl) modalEl.classList.add('hidden');

    const resumePos = (art && art.video && art.video.currentTime > 2) ? Math.floor(art.video.currentTime) : 0;
    const cacheKey = `${sourceKey}_${vodId}_${currentEpisodeIndex}`;
    const cached = sourceDetailProbeCache.get(cacheKey);

    if (cached && cached.detailData && Array.isArray(cached.detailData.episodes) && cached.detailData.episodes.length > 0) {
        triedFailoverSources.clear();
        applySourceSwitchInPlace(sourceKey, vodId, cached.detailData, resumePos, cached.probeResult);
        if (typeof showToast === 'function') {
            showToast(`已切换至「${getSourceDisplayNameByKey(sourceKey)}」`, 'success');
        }
        return;
    }

    showLoading();
    try {
        const detailData = await fetchEpisodesBySourceAndId(vodId, sourceKey);
        if (!detailData || !detailData.episodes || detailData.episodes.length === 0) {
            showToast('该线路暂未解析到可播放剧集', 'error');
            return;
        }
        triedFailoverSources.clear();
        applySourceSwitchInPlace(sourceKey, vodId, detailData, resumePos, null);
        if (typeof showToast === 'function') {
            showToast(`已切换至「${getSourceDisplayNameByKey(sourceKey)}」`, 'success');
        }
    } catch (error) {
        console.error('切换资源失败:', error);
        showToast('切换片源失败，请稍后重试', 'error');
    } finally {
        hideLoading();
    }
}

// 错误遮罩上的「智能优选最快线路」按钮触发入口
function triggerManualFastestSwitch() {
    triedFailoverSources.clear();
    attemptAutoFailoverSource('正在重新优选线路', true);
}

// 故障自动换源核心流程：并发搜索同名剧集 -> 实测对应集 M3U8 延迟 -> 无缝切至最低延迟可用源续播
async function attemptAutoFailoverSource(reason, isManualTrigger = false) {
    if (isAutoFailingOver) return;

    const urlParams = new URLSearchParams(window.location.search);
    const currentSourceCode = urlParams.get('source') || '';
    if (currentSourceCode) {
        triedFailoverSources.add(currentSourceCode);
    }

    // 自动模式下单集最多连续切换 3 次，避免全网片源均异常时死循环
    if (!isManualTrigger && triedFailoverSources.size > 3) {
        showError(`${reason}，已尝试多条备用线路仍无法连接，请手动选择片源`);
        return;
    }

    if (!currentVideoTitle || currentVideoTitle === '未知视频') {
        showError(reason);
        return;
    }

    isAutoFailingOver = true;
    clearPlayerRuntimeTimers();

    const resumePos = (art && art.video && art.video.currentTime > 2) ? Math.floor(art.video.currentTime) : 0;
    const errorEl = document.getElementById('error');
    if (errorEl) errorEl.style.display = 'none';
    const loadingEl = document.getElementById('player-loading');
    if (loadingEl) {
        loadingEl.style.display = 'flex';
        const safeReason = typeof escapeHtml === 'function' ? escapeHtml(reason) : reason;
        loadingEl.innerHTML = `
            <div class="loading-spinner"></div>
            <div class="text-sm text-[#e4e4e7] font-medium">${safeReason}，正在并发测速优选最快备用片源...</div>
            <div class="text-xs text-[#a1a1aa]">找到可用低延迟线路后将自动从当前进度续播</div>
        `;
    }

    try {
        const resourceOptions = getCandidateResourceOptions(true).filter(
            opt => !triedFailoverSources.has(opt.key)
        );

        if (resourceOptions.length === 0) {
            isAutoFailingOver = false;
            showError(`${reason}，暂无更多未尝试的备用片源`);
            return;
        }

        const targetNormTitle = normalizeMediaTitle(currentVideoTitle);
        const matchedCandidates = [];

        await Promise.all(resourceOptions.map(async (opt) => {
            const queryResult = await searchByAPIAndKeyWord(opt.key, currentVideoTitle, 1);
            if (!queryResult || queryResult.length === 0) return;

            // 自动换源严格要求片名一致，防止切错其他季节或衍生剧集
            const exact = queryResult.find(
                res => res.vod_name === currentVideoTitle || (targetNormTitle && normalizeMediaTitle(res.vod_name) === targetNormTitle)
            );
            if (exact && exact.vod_id) {
                matchedCandidates.push({
                    sourceKey: opt.key,
                    sourceName: opt.name,
                    vodId: String(exact.vod_id).replace(/[^\w-]/g, '')
                });
            }
        }));

        if (matchedCandidates.length === 0) {
            isAutoFailingOver = false;
            showError(`${reason}，未检索到其他同名备用片源`);
            return;
        }

        const probeResults = await Promise.all(
            matchedCandidates.map(c => fetchAndProbeCandidateSource(c.sourceKey, c.vodId, currentEpisodeIndex))
        );

        const healthyList = probeResults
            .filter(item => item && item.probeResult && item.probeResult.ok && item.hasExactEpisode)
            .sort((a, b) => a.probeResult.latency - b.probeResult.latency);

        const fallbackAnyEp = healthyList.length > 0
            ? healthyList
            : probeResults
                .filter(item => item && item.probeResult && item.probeResult.ok)
                .sort((a, b) => a.probeResult.latency - b.probeResult.latency);

        if (fallbackAnyEp.length === 0) {
            isAutoFailingOver = false;
            showError(`${reason}，实测其余同名片源当前均不可达`);
            return;
        }

        const winner = fallbackAnyEp[0];
        triedFailoverSources.add(winner.sourceKey);
        isAutoFailingOver = false;

        applySourceSwitchInPlace(winner.sourceKey, winner.vodId, winner.detailData, resumePos, winner.probeResult);

        if (typeof showToast === 'function') {
            const winnerName = getSourceDisplayNameByKey(winner.sourceKey);
            showToast(`已自动切换至最快线路「${winnerName}」(${winner.probeResult.latency}ms)`, 'success');
        }
    } catch (err) {
        console.error('自动优选换源失败:', err);
        isAutoFailingOver = false;
        showError(`${reason}，自动换源未成功，请手动选择片源`);
    }
}
