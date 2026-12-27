// 首页核心业务逻辑：海报墙引擎、多源聚合检索、详情与选集播放

let selectedAPIs = JSON.parse(localStorage.getItem('selectedAPIs') || 'null') ?? [...DEFAULT_SELECTED_APIS];
let customAPIs = JSON.parse(localStorage.getItem('customAPIs') || '[]');

let currentEpisodeIndex = 0;
let currentEpisodes = [];
let currentVideoTitle = '';
let episodesReversed = false;

// 影片元数据缓存（让特殊源详情弹窗也能展示高清海报与分类年份）
const videoMetaCache = new Map();
const preconnectedPosterOrigins = new Set();

// 搜索结果缓存（用于按片源即时筛选）
let lastSearchResults = [];
let activeSearchSourceFilter = 'all';

// 海报墙整行排布参数（严格按当前网格列数整数倍渲染，杜绝末尾缺口）
const POSTER_INITIAL_ROWS = 4;
const POSTER_LOAD_MORE_ROWS = 3;
let lastPosterGridCols = 0;
let posterResizeTimer = null;

// 海报墙状态
const posterWallState = {
    initialized: false,
    loading: false,
    page: 0,
    refreshOffset: 0,
    hasMore: true,
    visibleRows: POSTER_INITIAL_ROWS,
    renderedCount: 0,
    category: 'all',
    source: 'all',
    items: [],
    seenKeys: new Set(),
    heroCandidates: [],
    heroIndex: 0
};

const SENSITIVE_TYPE_KEYWORDS = [
    '伦理片', '伦理', '福利', '里番动漫', '里番', '门事件', '萝莉少女',
    '制服诱惑', '国产传媒', 'cosplay', '黑丝诱惑', '无码', '日本无码',
    '有码', '日本有码', 'SWAG', '网红主播', '色情片', '同性片', '福利视频', '福利片'
];

// 页面初始化
document.addEventListener('DOMContentLoaded', function () {
    if (!localStorage.getItem('hasInitializedDefaults')) {
        selectedAPIs = [...DEFAULT_SELECTED_APIS];
        localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));
        localStorage.setItem('yellowFilterEnabled', 'true');
        localStorage.setItem(PLAYER_CONFIG.adFilteringStorage, 'true');
        localStorage.setItem('hasInitializedDefaults', 'true');
    } else if (Array.isArray(selectedAPIs)) {
        // 自动清理本地缓存中已下线的内置片源标识
        const cleanedAPIs = selectedAPIs.filter(apiKey => {
            if (typeof apiKey !== 'string') return false;
            if (apiKey.startsWith('custom_')) {
                return Boolean(getCustomApiInfo(apiKey.replace('custom_', '')));
            }
            return Boolean(API_SITES[apiKey]);
        });
        if (cleanedAPIs.length !== selectedAPIs.length) {
            selectedAPIs = cleanedAPIs.length > 0 ? cleanedAPIs : [...DEFAULT_SELECTED_APIS];
            localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));
        }
    }

    initAPICheckboxes();
    renderCustomAPIsList();
    updateSelectedApiCount();
    renderSearchHistory();
    renderContinueWatchingShelf();

    const yellowFilterToggle = document.getElementById('yellowFilterToggle');
    if (yellowFilterToggle) {
        yellowFilterToggle.checked = localStorage.getItem('yellowFilterEnabled') !== 'false';
    }

    const adFilterToggle = document.getElementById('adFilterToggle');
    if (adFilterToggle) {
        adFilterToggle.checked = localStorage.getItem(PLAYER_CONFIG.adFilteringStorage) !== 'false';
    }

    setupEventListeners();
    setTimeout(checkAdultAPIsSelected, 60);

    // 填充海报墙片源下拉菜单并启动海报墙
    syncPosterSourceOptions();

    const isDirectSearchUrl = window.location.pathname.startsWith('/s=') || new URLSearchParams(window.location.search).has('s');
    if (!isDirectSearchUrl) {
        tryStartPosterWall();
    }

    // 密码验证通过后再加载海报墙
    document.addEventListener('passwordVerified', function () {
        renderContinueWatchingShelf();
        if (!posterWallState.initialized) {
            initPosterWall(true);
        }
    });
});

function tryStartPosterWall() {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            renderPosterSkeletons(3);
            return;
        }
    }
    initPosterWall(true);
}

// ========================
// 继续观看模块（首页直达）
// ========================
function renderContinueWatchingShelf() {
    const section = document.getElementById('continueWatchingSection');
    const grid = document.getElementById('continueWatchingGrid');
    if (!section || !grid) return;

    const history = typeof getViewingHistory === 'function' ? getViewingHistory() : [];
    if (!history || history.length === 0) {
        section.classList.add('hidden');
        grid.innerHTML = '';
        return;
    }

    section.classList.remove('hidden');
    const recentItems = history.slice(0, 4);

    grid.innerHTML = recentItems.map(item => {
        const cleanTitle = cleanMediaText(item.title || '未知影片') || '未知影片';
        const safeTitle = escapeHtml(cleanTitle);
        const sourceLabel = escapeHtml(cleanMediaText(formatSourceDisplayName(item.sourceName)));
        const epLabel = item.episodeIndex !== undefined ? `第 ${item.episodeIndex + 1} 集` : '继续播放';
        let percent = 0;
        let timeLabel = formatTimestamp(item.timestamp);

        if (item.playbackPosition && item.duration && item.duration > 0) {
            percent = Math.min(98, Math.max(3, Math.round((item.playbackPosition / item.duration) * 100)));
            timeLabel = `${formatPlaybackTime(item.playbackPosition)} / ${formatPlaybackTime(item.duration)}`;
        }

        const jsSafeUrl = String(item.url || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const jsSafeTitle = String(cleanTitle).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

        return `
            <div class="continue-card group" onclick="playFromHistory('${jsSafeUrl}', '${jsSafeTitle}', ${item.episodeIndex || 0}, ${item.playbackPosition || 0})">
                <div class="flex items-start justify-between gap-2">
                    <div class="min-w-0 flex-1">
                        <div class="text-sm font-semibold text-[#f4f4f5] truncate group-hover:text-white">${safeTitle}</div>
                        <div class="text-xs text-[#a1a1aa] mt-0.5 flex items-center gap-1.5">
                            <span class="text-[#fb7185] font-medium">${epLabel}</span>
                            <span class="text-[#52525b]">&middot;</span>
                            <span class="truncate">${sourceLabel}</span>
                        </div>
                    </div>
                    <span class="w-7 h-7 rounded-full bg-white/[0.06] group-hover:bg-[#f4f4f5] group-hover:text-[#09090b] text-[#e4e4e7] flex items-center justify-center flex-shrink-0 transition-colors">
                        <svg class="w-3.5 h-3.5 ml-0.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"></path></svg>
                    </span>
                </div>
                <div>
                    <div class="progress-bar">
                        <div class="progress-filled" style="width:${percent || 12}%"></div>
                    </div>
                    <div class="text-[11px] text-[#71717a] flex justify-between mt-1">
                        <span>${percent > 0 ? `已观看 ${percent}%` : '上次观看'}</span>
                        <span class="tabular-nums">${escapeHtml(timeLabel)}</span>
                    </div>
                </div>
            </div>
        `;
    }).join('');
}

window.renderContinueWatchingShelf = renderContinueWatchingShelf;

// ========================
// 海报墙核心模块
// ========================
function getActivePosterSources() {
    if (posterWallState.source !== 'all') {
        return [posterWallState.source];
    }

    // 从已选片源中筛选非成人源，保证首页海报墙健康稳定
    const validSelected = selectedAPIs.filter(apiKey => {
        if (apiKey.startsWith('custom_')) {
            const info = getCustomApiInfo(apiKey.replace('custom_', ''));
            return info && !info.isAdult;
        }
        return API_SITES[apiKey] && !API_SITES[apiKey].adult;
    });

    const fallbackPool = ['ruyi', 'tyyszy', 'hongniu', 'jisu'];
    const pool = validSelected.length > 0 ? validSelected : fallbackPool;
    return pool.slice(0, 4);
}

function syncPosterSourceOptions() {
    const selectEl = document.getElementById('posterSourceSelect');
    if (!selectEl) return;

    const previous = selectEl.value || 'all';
    let optionsHtml = `<option value="all">聚合精选片源</option>`;

    selectedAPIs.forEach(apiKey => {
        if (apiKey.startsWith('custom_')) {
            const info = getCustomApiInfo(apiKey.replace('custom_', ''));
            if (info && !info.isAdult) {
                optionsHtml += `<option value="${escapeHtml(apiKey)}">${escapeHtml(info.name)}</option>`;
            }
        } else if (API_SITES[apiKey] && !API_SITES[apiKey].adult) {
            optionsHtml += `<option value="${escapeHtml(apiKey)}">${escapeHtml(API_SITES[apiKey].name)}</option>`;
        }
    });

    selectEl.innerHTML = optionsHtml;
    const exists = Array.from(selectEl.options).some(opt => opt.value === previous);
    selectEl.value = exists ? previous : 'all';
    posterWallState.source = selectEl.value;
}

function classifyVodCategory(typeName = '', vodName = '') {
    const type = String(typeName).toLowerCase();
    const title = String(vodName).toLowerCase();

    // 采集站可能返回赛事、球赛等分类名，先单独识别，避免被默认当成电影。
    if (/体育|球赛|赛事|足球|篮球|网球|联赛|比赛|运动/.test(type)) return 'short';
    if (/动漫|动画|番剧|国漫|日漫/.test(type)) return 'anime';
    if (/综艺|真人秀|脱口秀|晚会|选秀|演唱会/.test(type)) return 'variety';
    if (/短剧|爽文|微剧|纪录|纪实|纪录片|体育|解说|预告/.test(type)) return 'short';
    if (/剧|国产|港台|欧美|韩剧|日剧|泰剧|海外|美剧|港剧|台剧|连续|电视/.test(type) && !/电影|片$/.test(type)) {
        return 'tv';
    }
    if (/片|电影|院线|动作|喜剧|爱情|科幻|恐怖|剧情|战争|悬疑|犯罪|奇幻|冒险|惊悚|灾难/.test(type)) {
        return 'movie';
    }

    // 部分源的 type_name 为空或不规范时，再用标题中的明确类型词判断。
    if (/动漫|动画|番剧|国漫|日漫/.test(title)) return 'anime';
    if (/综艺|真人秀|脱口秀|晚会|选秀|演唱会/.test(title)) return 'variety';
    if (/短剧|纪录|纪实|体育|足球|篮球|球赛|赛事|联赛/.test(title)) return 'short';
    if (/剧|连续剧|电视剧/.test(title)) return 'tv';
    if (/电影|动作片|喜剧片|爱情片|科幻片|恐怖片|剧情片|战争片|悬疑片/.test(title)) return 'movie';
    return 'other';
}

// 海报来自多个外部片源，提前建立少量连接，减少图片首次请求的 DNS/TLS 等待。
function preconnectPosterOrigins(items) {
    if (!Array.isArray(items)) return;
    const origins = new Set();
    for (const item of items) {
        try {
            if (item && item.vod_pic) origins.add(new URL(item.vod_pic).origin);
        } catch (e) {}
        if (origins.size >= 6) break;
    }

    for (const origin of origins) {
        if (preconnectedPosterOrigins.has(origin)) continue;
        preconnectedPosterOrigins.add(origin);
        const link = document.createElement('link');
        link.rel = 'preconnect';
        link.href = origin;
        link.crossOrigin = 'anonymous';
        document.head.appendChild(link);
    }
}

function normalizeVodTitleKey(name = '') {
    return String(name)
        .trim()
        .toLowerCase()
        .replace(/[\s·:：\-—_（）()【】\[\]《》]/g, '');
}

async function fetchVodFeedFromSource(apiId, page = 1) {
    let apiBaseUrl = '';
    let apiName = '';

    if (apiId.startsWith('custom_')) {
        const customApi = getCustomApiInfo(apiId.replace('custom_', ''));
        if (!customApi) return [];
        apiBaseUrl = customApi.url;
        apiName = customApi.name;
    } else {
        if (!API_SITES[apiId]) return [];
        apiBaseUrl = API_SITES[apiId].api;
        apiName = API_SITES[apiId].name;
    }

    const separator = apiBaseUrl.includes('?') ? '&' : '?';
    const feedUrl = `${apiBaseUrl}${separator}ac=videolist&pg=${page}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 7500);

    try {
        const response = await fetch(PROXY_URL + encodeURIComponent(feedUrl), {
            headers: API_CONFIG.search.headers,
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (!response.ok) return [];

        const data = await response.json();
        if (!data || !Array.isArray(data.list)) return [];

        preconnectPosterOrigins(data.list);

        return data.list.map(item => {
            const cleanedName = cleanMediaText(item.vod_name || '');
            const cleanedType = cleanMediaText(item.type_name || '');
            return {
                ...item,
                vod_name: cleanedName,
                type_name: cleanedType,
                vod_remarks: cleanMediaText(item.vod_remarks || ''),
                vod_year: cleanMediaText(item.vod_year || ''),
                vod_area: cleanMediaText(item.vod_area || ''),
                vod_actor: cleanMediaText(item.vod_actor || ''),
                vod_director: cleanMediaText(item.vod_director || ''),
                vod_content: cleanMediaText(item.vod_content || '', { preserveLineBreaks: true }),
                vod_blurb: cleanMediaText(item.vod_blurb || '', { preserveLineBreaks: true }),
                source_name: apiName,
                source_code: apiId,
                category_group: classifyVodCategory(cleanedType, cleanedName)
            };
        });
    } catch (err) {
        clearTimeout(timeoutId);
        return [];
    }
}

// 动态测量当前海报网格列数，确保任意断点下均按整行对齐
function getPosterGridColumns(gridEl) {
    const grid = gridEl || document.getElementById('posterWallGrid');
    if (grid && grid.offsetParent !== null) {
        const computed = window.getComputedStyle(grid).gridTemplateColumns;
        if (computed && computed !== 'none') {
            const tracks = computed.trim().split(/\s+/).filter(Boolean);
            if (tracks.length >= 1 && tracks.length <= 12) {
                return tracks.length;
            }
        }
    }
    const width = window.innerWidth || 1280;
    if (width >= 1280) return 6;
    if (width >= 1024) return 5;
    if (width >= 768) return 4;
    if (width >= 640) return 3;
    return 2;
}

function renderPosterSkeletons(rows = 3) {
    const grid = document.getElementById('posterWallGrid');
    if (!grid) return;
    const cols = getPosterGridColumns(grid);
    const count = Math.max(cols, rows * cols);
    grid.innerHTML = Array.from({ length: count }).map(() => `
        <div class="poster-skeleton">
            <div class="poster-skeleton-box"></div>
            <div class="poster-skeleton-line"></div>
            <div class="poster-skeleton-line short"></div>
        </div>
    `).join('');
}

// 自动补齐缓冲区，确保当前分类下的影片数量满足整行展示目标
async function fillPosterBufferToCount(targetCount, maxPagesToFetch = 3) {
    let fetchedPages = 0;
    const cols = getPosterGridColumns();
    const effectiveMaxPages = posterWallState.category !== 'all'
        ? Math.max(maxPagesToFetch, 6)
        : maxPagesToFetch;

    while (
        posterWallState.hasMore &&
        (
            (getFilteredPosterItems().length < targetCount && fetchedPages < effectiveMaxPages) ||
            (getFilteredPosterItems().length < cols && fetchedPages < effectiveMaxPages + 3)
        )
    ) {
        posterWallState.page += 1;
        const pageNum = ((posterWallState.page - 1 + posterWallState.refreshOffset) % 50) + 1;
        const rawReceived = await fetchAndMergePosterPage(pageNum);
        fetchedPages += 1;
        if (rawReceived === 0) {
            posterWallState.hasMore = false;
            break;
        }
    }
}

async function initPosterWall(reset = true) {
    if (posterWallState.loading) return;
    posterWallState.loading = true;
    posterWallState.initialized = true;

    if (reset) {
        posterWallState.page = 0;
        posterWallState.hasMore = true;
        posterWallState.visibleRows = POSTER_INITIAL_ROWS;
        posterWallState.renderedCount = 0;
        posterWallState.items = [];
        posterWallState.seenKeys.clear();
        renderPosterSkeletons(3);
    }

    const loadMoreBtn = document.getElementById('posterLoadMoreBtn');
    if (loadMoreBtn) {
        loadMoreBtn.disabled = true;
        loadMoreBtn.textContent = '正在加载影片...';
    }

    try {
        const cols = getPosterGridColumns();
        const targetCount = posterWallState.visibleRows * cols;
        await fillPosterBufferToCount(targetCount, 4);

        updateHeroSpotlightCandidates();
        renderPosterWallGrid();
        updateSiteStatus(posterWallState.items.length > 0);
    } finally {
        posterWallState.loading = false;
        if (loadMoreBtn) {
            loadMoreBtn.disabled = false;
            loadMoreBtn.textContent = '加载更多影片';
        }
    }
}

async function fetchAndMergePosterPage(page) {
    const sources = getActivePosterSources();
    const yellowFilterEnabled = localStorage.getItem('yellowFilterEnabled') !== 'false';

    const settled = await Promise.allSettled(
        sources.map(src => fetchVodFeedFromSource(src, page))
    );

    const sourceLists = settled
        .filter(r => r.status === 'fulfilled' && Array.isArray(r.value) && r.value.length > 0)
        .map(r => r.value);

    const rawCount = sourceLists.reduce((sum, list) => sum + list.length, 0);
    if (rawCount === 0) {
        return 0;
    }

    // 交错合并多源结果，确保首页呈现多元片单而非单一站点刷屏
    const interleaved = [];
    const maxLen = Math.max(0, ...sourceLists.map(l => l.length));
    for (let i = 0; i < maxLen; i++) {
        for (let s = 0; s < sourceLists.length; s++) {
            if (sourceLists[s][i]) {
                interleaved.push(sourceLists[s][i]);
            }
        }
    }

    interleaved.forEach(item => {
        if (!item || !item.vod_name || !item.vod_id) return;

        const typeName = String(item.type_name || '');
        if (yellowFilterEnabled && SENSITIVE_TYPE_KEYWORDS.some(k => typeName.includes(k))) {
            return;
        }

        // 缓存元数据供详情框读取
        cacheVideoMeta(item);

        const normKey = normalizeVodTitleKey(item.vod_name);
        if (!normKey) return;

        const hasValidPic = typeof item.vod_pic === 'string' && /^https?:\/\//i.test(item.vod_pic);

        if (posterWallState.seenKeys.has(normKey)) {
            // 如果之前收录的同名条目没有封面而新条目有封面，则升级封面信息
            if (hasValidPic) {
                const existing = posterWallState.items.find(x => normalizeVodTitleKey(x.vod_name) === normKey);
                if (existing && (!existing.vod_pic || !/^https?:\/\//i.test(existing.vod_pic))) {
                    existing.vod_pic = item.vod_pic;
                }
            }
            return;
        }

        posterWallState.seenKeys.add(normKey);
        posterWallState.items.push(item);
    });

    // 优先排布带有效海报封面的影片
    posterWallState.items.sort((a, b) => {
        const aHasPic = typeof a.vod_pic === 'string' && /^https?:\/\//i.test(a.vod_pic) ? 1 : 0;
        const bHasPic = typeof b.vod_pic === 'string' && /^https?:\/\//i.test(b.vod_pic) ? 1 : 0;
        return bHasPic - aHasPic;
    });

    return rawCount;
}

function cacheVideoMeta(item) {
    if (!item || !item.vod_id || !item.source_code) return;
    const key = `${item.source_code}_${String(item.vod_id).replace(/[^\w-]/g, '')}`;
    videoMetaCache.set(key, {
        cover: item.vod_pic || '',
        type: item.type_name || '',
        year: item.vod_year || '',
        area: item.vod_area || '',
        actor: item.vod_actor || '',
        director: item.vod_director || '',
        remarks: item.vod_remarks || '',
        desc: item.vod_content || item.vod_blurb || '',
        source_name: item.source_name || ''
    });
}

function getFilteredPosterItems() {
    if (posterWallState.category === 'all') {
        return posterWallState.items;
    }
    return posterWallState.items.filter(item => item.category_group === posterWallState.category);
}

function renderSiteBackdrop(grid) {
    const backdrop = document.getElementById('siteBackdrop');
    if (!backdrop) return;

    // 直接缩绘前景已加载的海报，不给背景发图片请求，也不改变懒加载时机。
    const covers = new Map();
    const columnCount = getPosterGridColumns(grid) === 2 ? 4 : 6;
    for (const img of grid.querySelectorAll('.poster-img')) {
        covers.set(img.src, img);
        if (covers.size === columnCount * 2) break;
    }

    if (covers.size < 4) {
        backdrop.replaceChildren();
        return;
    }

    const signature = JSON.stringify([columnCount, ...covers.keys()]);
    const tileCount = columnCount * 8;
    if (backdrop.firstElementChild?.dataset.posters === signature &&
        backdrop.querySelectorAll('.is-loaded').length === tileCount) return;

    const wall = document.createElement('div');
    wall.className = 'site-backdrop-wall';
    wall.dataset.columns = columnCount;
    wall.dataset.posters = signature;
    const columns = Array.from({ length: columnCount }, () => {
        const column = document.createElement('div');
        column.className = 'site-backdrop-column';
        wall.append(column);
        return column;
    });

    backdrop.replaceChildren(wall);
    const posterImages = [...covers.values()];
    // 片单不足两排时循环复用封面，避免最后几列为空或过短。
    for (let index = 0; index < tileCount; index += 1) {
        const img = posterImages[index % posterImages.length];
        const tile = document.createElement('canvas');
        tile.width = 160;
        tile.height = 240;
        tile.className = 'site-backdrop-poster';
        columns[index % columnCount].append(tile);
        const draw = () => {
            if (!tile.isConnected || !img.naturalWidth || !img.naturalHeight) return;
            const ctx = tile.getContext('2d');
            if (!ctx) return;
            const scale = Math.max(tile.width / img.naturalWidth, tile.height / img.naturalHeight);
            const w = img.naturalWidth * scale;
            const h = img.naturalHeight * scale;
            ctx.drawImage(img, (tile.width - w) / 2, (tile.height - h) / 2, w, h);
            tile.classList.add('is-loaded');
        };
        if (img.complete) draw();
        else img.addEventListener('load', draw, { once: true });
    }
}

function updateHeroSpotlightCandidates() {
    const withCover = posterWallState.items.filter(
        item => typeof item.vod_pic === 'string' && /^https?:\/\//i.test(item.vod_pic)
    );
    posterWallState.heroCandidates = withCover.slice(0, 10);
    if (posterWallState.heroIndex >= posterWallState.heroCandidates.length) {
        posterWallState.heroIndex = 0;
    }
    renderHeroSpotlight();
}

function renderHeroSpotlight() {
    const heroEl = document.getElementById('heroSpotlight');
    if (!heroEl) return;

    const candidates = posterWallState.heroCandidates;
    if (!candidates || candidates.length === 0) {
        heroEl.classList.add('hidden');
        return;
    }

    const featured = candidates[posterWallState.heroIndex] || candidates[0];
    heroEl.classList.remove('hidden');
    heroEl.classList.remove('hero-changing');
    void heroEl.offsetWidth;
    heroEl.classList.add('hero-changing');

    const backdropEl = document.getElementById('heroBackdrop');
    const titleEl = document.getElementById('heroTitle');
    const metaEl = document.getElementById('heroMeta');
    const descEl = document.getElementById('heroDesc');
    const posterWrap = document.getElementById('heroPosterWrap');
    const playBtn = document.getElementById('heroPlayBtn');

    if (backdropEl && featured.vod_pic) {
        backdropEl.style.backgroundImage = `url("${featured.vod_pic.replace(/"/g, '')}")`;
    }

    if (titleEl) {
        titleEl.textContent = cleanMediaText(featured.vod_name) || '精选影片';
    }

    if (metaEl) {
        const pills = [];
        const cleanType = cleanMediaText(featured.type_name);
        const cleanYear = cleanMediaText(featured.vod_year);
        const cleanRemarks = cleanMediaText(featured.vod_remarks);
        const cleanSource = cleanMediaText(featured.source_name);
        if (cleanType) pills.push(`<span class="hero-pill">${escapeHtml(cleanType)}</span>`);
        if (cleanYear) pills.push(`<span class="hero-pill">${escapeHtml(cleanYear)}</span>`);
        if (cleanRemarks) pills.push(`<span class="hero-pill !bg-[#e11d48]/15 !text-[#fda4af] !border-[#e11d48]/35">${escapeHtml(cleanRemarks)}</span>`);
        if (cleanSource) pills.push(`<span class="text-xs text-[#a1a1aa]">片源：${escapeHtml(cleanSource)}</span>`);
        metaEl.innerHTML = pills.join('');
    }

    if (descEl) {
        const rawDesc = cleanMediaText(featured.vod_content || featured.vod_blurb || featured.vod_actor || '');
        descEl.textContent = rawDesc || '点击查看完整剧集列表与多线路高清播放源。';
    }

    const cleanFeaturedName = cleanMediaText(featured.vod_name) || '';

    if (posterWrap) {
        const safeName = escapeHtml(cleanFeaturedName);
        posterWrap.innerHTML = `
            <img src="${escapeHtml(featured.vod_pic)}"
                 alt="${safeName}"
                 data-title="${safeName}"
                 loading="eager"
                 fetchpriority="high"
                 decoding="async"
                 referrerpolicy="no-referrer"
                 class="w-full h-full object-cover cursor-pointer"
                 onerror="handlePosterImgError(this)">
        `;
        const safeId = String(featured.vod_id || '').replace(/[^\w-]/g, '');
        posterWrap.onclick = () => showDetails(safeId, cleanFeaturedName, featured.source_code || '');
    }

    if (playBtn) {
        const safeId = String(featured.vod_id || '').replace(/[^\w-]/g, '');
        playBtn.onclick = () => showDetails(safeId, cleanFeaturedName, featured.source_code || '');
    }

    window.setTimeout(() => heroEl.classList.remove('hero-changing'), 520);
}

function cycleHeroSpotlight() {
    if (!posterWallState.heroCandidates.length) return;
    posterWallState.heroIndex = (posterWallState.heroIndex + 1) % posterWallState.heroCandidates.length;
    renderHeroSpotlight();
}

// 构建统一 2:3 电影海报卡片 HTML
function createPosterCardHtml(item, options = {}) {
    const safeId = item.vod_id ? String(item.vod_id).replace(/[^\w-]/g, '') : '';
    const rawName = cleanMediaText(item.vod_name) || '未命名影片';
    const safeName = escapeHtml(rawName);
    const jsSafeName = rawName.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const sourceCode = String(item.source_code || '').replace(/[^\w-]/g, '');
    const safeSourceName = escapeHtml(cleanMediaText(item.source_name || ''));
    const safeType = escapeHtml(cleanMediaText(item.type_name || ''));
    const safeYear = escapeHtml(cleanMediaText(item.vod_year || ''));
    const safeRemarks = escapeHtml(cleanMediaText(item.vod_remarks || ''));
    const hasCover = typeof item.vod_pic === 'string' && /^https?:\/\//i.test(item.vod_pic);
    const apiUrlAttr = item.api_url ? `data-api-url="${escapeHtml(item.api_url)}"` : '';

    const subParts = [];
    if (safeType) subParts.push(safeType);
    if (safeYear && !/^\d{4}$/.test(safeType)) subParts.push(safeYear);
    if (!subParts.length && safeSourceName) subParts.push(safeSourceName);

    return `
        <article class="poster-card" onclick="showDetails('${safeId}','${jsSafeName}','${sourceCode}')" ${apiUrlAttr}>
            <div class="poster-frame">
                ${hasCover ? `
                    <img src="${escapeHtml(item.vod_pic)}"
                         alt="${safeName}"
                         data-title="${safeName}"
                         referrerpolicy="no-referrer"
                         loading="${options.eager ? 'eager' : 'lazy'}"
                         ${options.priority ? 'fetchpriority="high"' : ''}
                         decoding="async"
                         class="poster-img"
                         onerror="handlePosterImgError(this)">
                ` : `
                    <div class="poster-fallback">
                        <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                            <rect x="3" y="4" width="18" height="16" rx="2" stroke-width="1.6"></rect>
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4"></path>
                        </svg>
                        <div class="poster-fallback-title">${safeName}</div>
                    </div>
                `}
                <div class="poster-scrim"></div>
                ${options.showSource && safeSourceName ? `<span class="poster-badge-top">${safeSourceName}</span>` : ''}
                ${(safeRemarks || safeYear) ? `
                    <div class="poster-badge-bottom">
                        <span class="poster-remarks">${safeRemarks || ''}</span>
                        ${/^\d{4}$/.test(safeYear) ? `<span class="poster-year-tag">${safeYear}</span>` : ''}
                    </div>
                ` : ''}
                <div class="poster-hover-play">
                    <span class="poster-play-circle">
                        <svg class="w-5 h-5 ml-0.5" fill="currentColor" viewBox="0 0 24 24">
                            <path d="M8 5.14v14l11-7-11-7z"></path>
                        </svg>
                    </span>
                </div>
            </div>
            <div class="poster-meta">
                <h3 class="poster-title" title="${safeName}">${safeName}</h3>
                <p class="poster-sub">${subParts.join(' &middot; ') || '在线片源'}</p>
            </div>
        </article>
    `;
}

let posterRevealObserver = null;

function observePosterCards(grid) {
    if (!grid || !('IntersectionObserver' in window)) return;
    document.documentElement.classList.add('poster-reveal-ready');

    if (!posterRevealObserver) {
        posterRevealObserver = new IntersectionObserver(entries => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                entry.target.classList.add('poster-visible');
                posterRevealObserver.unobserve(entry.target);
            });
        }, { rootMargin: '0px 0px 48px 0px', threshold: 0.08 });
    }

    grid.querySelectorAll('.poster-card:not(.poster-visible)').forEach(card => {
        posterRevealObserver.observe(card);
    });
}

function renderPosterWallGrid() {
    const grid = document.getElementById('posterWallGrid');
    const loadMoreWrap = document.getElementById('posterLoadMoreWrap');
    if (!grid) return;

    const cols = getPosterGridColumns(grid);
    lastPosterGridCols = cols;
    const list = getFilteredPosterItems();

    if (!list || list.length === 0) {
        posterWallState.renderedCount = 0;
        document.getElementById('siteBackdrop')?.replaceChildren();
        grid.innerHTML = `
            <div class="col-span-full py-16 text-center bg-[#131317] border border-white/[0.06] rounded-2xl">
                <svg class="mx-auto w-10 h-10 text-[#52525b] mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <rect x="3" y="4" width="18" height="16" rx="2" stroke-width="1.6"></rect>
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M9 10h6M9 14h4"></path>
                </svg>
                <p class="text-sm font-medium text-[#e4e4e7]">当前分类下暂未获取到海报数据</p>
                <p class="text-xs text-[#71717a] mt-1 mb-4">可点击下方刷新或切换右上角数据源重试</p>
                <button type="button" onclick="refreshPosterWall()" class="btn-secondary !text-xs">重新拉取片单</button>
            </div>
        `;
        if (loadMoreWrap) loadMoreWrap.classList.add('hidden');
        return;
    }

    const desiredCount = Math.max(cols, posterWallState.visibleRows * cols);
    const cappedCount = Math.min(list.length, desiredCount);

    // 核心规整算法：当可用影片不少于 1 行时，向下取整为列数的严格整数倍，将余数留存在缓冲区，彻底消除末尾缺口
    const displayCount = cappedCount >= cols
        ? Math.floor(cappedCount / cols) * cols
        : cappedCount;

    const visibleItems = list.slice(0, displayCount);
    posterWallState.renderedCount = visibleItems.length;

    grid.innerHTML = visibleItems.map((item, index) => createPosterCardHtml(item, {
        showSource: true,
        eager: index < 4,
        priority: index < 2
    })).join('');
    observePosterCards(grid);
    renderSiteBackdrop(grid);

    if (loadMoreWrap) {
        const hasBufferedFullRow = (list.length - displayCount) >= cols;
        if (posterWallState.hasMore || hasBufferedFullRow) {
            loadMoreWrap.classList.remove('hidden');
        } else {
            loadMoreWrap.classList.add('hidden');
        }
    }
}

async function switchPosterCategory(category) {
    posterWallState.category = category;
    posterWallState.visibleRows = POSTER_INITIAL_ROWS;
    document.querySelectorAll('#posterCategoryTabs .category-tab').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.category === category);
    });

    // 先立即按新分类重绘已缓存内容，避免等待补页时旧分类海报仍留在墙上。
    renderPosterWallGrid();

    const cols = getPosterGridColumns();
    const targetCount = posterWallState.visibleRows * cols;
    const currentFiltered = getFilteredPosterItems();

    if (currentFiltered.length < targetCount && posterWallState.hasMore && !posterWallState.loading) {
        posterWallState.loading = true;
        if (currentFiltered.length < cols) {
            renderPosterSkeletons(2);
        }
        try {
            await fillPosterBufferToCount(targetCount, 4);
        } finally {
            posterWallState.loading = false;
        }
    }
    renderPosterWallGrid();
}

function handlePosterSourceChange(sourceVal) {
    posterWallState.source = sourceVal || 'all';
    posterWallState.refreshOffset = 0;
    initPosterWall(true);
}

async function refreshPosterWall() {
    if (posterWallState.loading) return;
    const icon = document.getElementById('posterRefreshIcon');
    if (icon) {
        icon.style.transform = 'rotate(360deg)';
        setTimeout(() => { icon.style.transform = ''; }, 520);
    }

    posterWallState.refreshOffset = (posterWallState.refreshOffset + Math.max(1, posterWallState.page)) % 20;
    posterWallState.loading = true;
    posterWallState.page = 0;
    posterWallState.hasMore = true;
    posterWallState.visibleRows = POSTER_INITIAL_ROWS;
    posterWallState.renderedCount = 0;
    posterWallState.items = [];
    posterWallState.seenKeys.clear();
    renderPosterSkeletons(3);

    try {
        const cols = getPosterGridColumns();
        await fillPosterBufferToCount(posterWallState.visibleRows * cols, 4);
        updateHeroSpotlightCandidates();
        renderPosterWallGrid();
    } finally {
        posterWallState.loading = false;
    }
}

async function loadMorePosters() {
    if (posterWallState.loading) return;
    posterWallState.loading = true;
    const loadMoreBtn = document.getElementById('posterLoadMoreBtn');
    if (loadMoreBtn) {
        loadMoreBtn.disabled = true;
        loadMoreBtn.textContent = '正在加载更多...';
    }

    try {
        const cols = getPosterGridColumns();
        const prevRendered = posterWallState.renderedCount;
        const baseRows = Math.max(POSTER_INITIAL_ROWS, Math.floor(prevRendered / cols));
        posterWallState.visibleRows = baseRows + POSTER_LOAD_MORE_ROWS;

        const targetCount = posterWallState.visibleRows * cols;
        const minNextRowCount = prevRendered + cols;

        await fillPosterBufferToCount(targetCount, 4);

        // 若细分分类稀疏导致尚未凑满新增的至少 1 整行，则再补抓最多 2 页
        if (getFilteredPosterItems().length < minNextRowCount && posterWallState.hasMore) {
            await fillPosterBufferToCount(minNextRowCount, 2);
        }

        renderPosterWallGrid();

        if (posterWallState.renderedCount <= prevRendered && !posterWallState.hasMore) {
            showToast('已加载全部完整行片单', 'info');
        }
    } finally {
        posterWallState.loading = false;
        if (loadMoreBtn) {
            loadMoreBtn.disabled = false;
            loadMoreBtn.textContent = '加载更多影片';
        }
    }
}

// ========================
// 数据源与自定义 API 设置
// ========================
function initAPICheckboxes() {
    const container = document.getElementById('apiCheckboxes');
    if (!container) return;
    container.innerHTML = '';

    const normaldiv = document.createElement('div');
    normaldiv.id = 'normaldiv';
    normaldiv.className = 'grid grid-cols-2 gap-2';
    const normalTitle = document.createElement('div');
    normalTitle.className = 'api-group-title';
    normalTitle.textContent = '常规影视资源';
    normaldiv.appendChild(normalTitle);

    Object.keys(API_SITES).forEach(apiKey => {
        const api = API_SITES[apiKey];
        if (api.adult) return;

        const checked = selectedAPIs.includes(apiKey);
        const checkbox = document.createElement('div');
        checkbox.className = 'flex items-center py-0.5';
        checkbox.innerHTML = `
            <input type="checkbox" id="api_${apiKey}"
                   class="form-checkbox"
                   ${checked ? 'checked' : ''}
                   data-api="${apiKey}">
            <label for="api_${apiKey}" class="ml-2 text-xs text-[#d4d4d8] truncate cursor-pointer select-none">${escapeHtml(api.name)}</label>
        `;
        normaldiv.appendChild(checkbox);

        checkbox.querySelector('input').addEventListener('change', function () {
            updateSelectedAPIs();
            checkAdultAPIsSelected();
        });
    });
    container.appendChild(normaldiv);

    addAdultAPI();
    checkAdultAPIsSelected();
}

function addAdultAPI() {
    if (!HIDE_BUILTIN_ADULT_APIS && (localStorage.getItem('yellowFilterEnabled') === 'false')) {
        const container = document.getElementById('apiCheckboxes');
        if (!container) return;

        const existing = document.getElementById('adultdiv');
        if (existing) existing.remove();

        const adultKeys = Object.keys(API_SITES).filter(k => API_SITES[k].adult);
        if (adultKeys.length === 0) return;

        const adultdiv = document.createElement('div');
        adultdiv.id = 'adultdiv';
        adultdiv.className = 'grid grid-cols-2 gap-2 mt-2';
        const adultTitle = document.createElement('div');
        adultTitle.className = 'api-group-title adult';
        adultTitle.innerHTML = `成人采集源 <span class="adult-warning">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
        </span>`;
        adultdiv.appendChild(adultTitle);

        adultKeys.forEach(apiKey => {
            const api = API_SITES[apiKey];
            const checked = selectedAPIs.includes(apiKey);
            const checkbox = document.createElement('div');
            checkbox.className = 'flex items-center py-0.5';
            checkbox.innerHTML = `
                <input type="checkbox" id="api_${apiKey}"
                       class="form-checkbox api-adult"
                       ${checked ? 'checked' : ''}
                       data-api="${apiKey}">
                <label for="api_${apiKey}" class="ml-2 text-xs text-red-300 truncate cursor-pointer select-none">${escapeHtml(api.name)}</label>
            `;
            adultdiv.appendChild(checkbox);

            checkbox.querySelector('input').addEventListener('change', function () {
                updateSelectedAPIs();
                checkAdultAPIsSelected();
            });
        });
        container.appendChild(adultdiv);
    }
}

function checkAdultAPIsSelected() {
    const adultBuiltinCheckboxes = document.querySelectorAll('#apiCheckboxes .api-adult:checked');
    const customApiCheckboxes = document.querySelectorAll('#customApisList .api-adult:checked');
    const hasAdultSelected = adultBuiltinCheckboxes.length > 0 || customApiCheckboxes.length > 0;

    const yellowFilterToggle = document.getElementById('yellowFilterToggle');
    if (!yellowFilterToggle) return;
    const yellowFilterContainer = yellowFilterToggle.closest('div').parentNode;
    const filterDescription = yellowFilterContainer ? yellowFilterContainer.querySelector('p.filter-description') : null;

    if (hasAdultSelected) {
        yellowFilterToggle.checked = false;
        yellowFilterToggle.disabled = true;
        localStorage.setItem('yellowFilterEnabled', 'false');
        if (yellowFilterContainer) yellowFilterContainer.classList.add('filter-disabled');
        if (filterDescription) {
            filterDescription.textContent = '已启用成人采集源时无法开启敏感分类过滤';
        }
    } else {
        yellowFilterToggle.disabled = false;
        if (yellowFilterContainer) yellowFilterContainer.classList.remove('filter-disabled');
        if (filterDescription) {
            filterDescription.textContent = '自动屏蔽伦理与违规分类条目';
        }
    }
}

function renderCustomAPIsList() {
    const container = document.getElementById('customApisList');
    if (!container) return;

    if (customAPIs.length === 0) {
        container.innerHTML = '<p class="text-xs text-[#71717a] text-center py-3">暂未添加自定义接口</p>';
        return;
    }

    container.innerHTML = '';
    customAPIs.forEach((api, index) => {
        const apiItem = document.createElement('div');
        apiItem.className = 'flex items-center justify-between p-2 bg-[#0d0d10] border border-white/[0.05] rounded-lg';
        const textColorClass = api.isAdult ? 'text-red-300' : 'text-[#e4e4e7]';
        const adultTag = api.isAdult ? '<span class="text-[11px] text-red-400 mr-1">[18+]</span>' : '';
        const detailLine = api.detail ? `<div class="text-[11px] text-[#71717a] truncate">详情：${escapeHtml(api.detail)}</div>` : '';

        apiItem.innerHTML = `
            <div class="flex items-center flex-1 min-w-0 gap-2">
                <input type="checkbox" id="custom_api_${index}"
                       class="form-checkbox ${api.isAdult ? 'api-adult' : ''}"
                       ${selectedAPIs.includes('custom_' + index) ? 'checked' : ''}
                       data-custom-index="${index}">
                <div class="flex-1 min-w-0">
                    <div class="text-xs font-medium ${textColorClass} truncate">
                        ${adultTag}${escapeHtml(api.name)}
                    </div>
                    <div class="text-[11px] text-[#71717a] truncate">${escapeHtml(api.url)}</div>
                    ${detailLine}
                </div>
            </div>
            <div class="flex items-center gap-1 ml-2 flex-shrink-0">
                <button type="button" class="p-1 text-[#a1a1aa] hover:text-[#f4f4f5] rounded hover:bg-white/[0.06] transition-colors" onclick="editCustomApi(${index})" title="编辑接口" aria-label="编辑接口">
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z"></path>
                    </svg>
                </button>
                <button type="button" class="p-1 text-[#a1a1aa] hover:text-red-400 rounded hover:bg-white/[0.06] transition-colors" onclick="removeCustomApi(${index})" title="移除接口" aria-label="移除接口">
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M6 18L18 6M6 6l12 12"></path>
                    </svg>
                </button>
            </div>
        `;
        container.appendChild(apiItem);
        apiItem.querySelector('input').addEventListener('change', function () {
            updateSelectedAPIs();
            checkAdultAPIsSelected();
        });
    });
}

function editCustomApi(index) {
    if (index < 0 || index >= customAPIs.length) return;
    const api = customAPIs[index];
    document.getElementById('customApiName').value = api.name;
    document.getElementById('customApiUrl').value = api.url;
    document.getElementById('customApiDetail').value = api.detail || '';
    const isAdultInput = document.getElementById('customApiIsAdult');
    if (isAdultInput) isAdultInput.checked = api.isAdult || false;

    const form = document.getElementById('addCustomApiForm');
    if (form) {
        form.classList.remove('hidden');
        const buttonContainer = form.querySelector('div:last-child');
        buttonContainer.innerHTML = `
            <button type="button" onclick="updateCustomApi(${index})" class="btn-primary !py-1.5 !px-3 !text-xs">保存修改</button>
            <button type="button" onclick="cancelEditCustomApi()" class="btn-secondary !py-1.5 !px-3 !text-xs">取消</button>
        `;
    }
}

function updateCustomApi(index) {
    if (index < 0 || index >= customAPIs.length) return;
    const nameInput = document.getElementById('customApiName');
    const urlInput = document.getElementById('customApiUrl');
    const detailInput = document.getElementById('customApiDetail');
    const isAdultInput = document.getElementById('customApiIsAdult');

    const name = nameInput.value.trim();
    let url = urlInput.value.trim();
    const detail = detailInput ? detailInput.value.trim() : '';
    const isAdult = isAdultInput ? isAdultInput.checked : false;

    if (!name || !url) {
        showToast('请填写接口名称与完整地址', 'warning');
        return;
    }
    if (!/^https?:\/\/.+/.test(url)) {
        showToast('接口地址须以 http:// 或 https:// 开头', 'warning');
        return;
    }
    if (url.endsWith('/')) url = url.slice(0, -1);

    customAPIs[index] = { name, url, detail, isAdult };
    localStorage.setItem('customAPIs', JSON.stringify(customAPIs));
    renderCustomAPIsList();
    syncPosterSourceOptions();
    checkAdultAPIsSelected();
    restoreAddCustomApiButtons();

    nameInput.value = '';
    urlInput.value = '';
    if (detailInput) detailInput.value = '';
    if (isAdultInput) isAdultInput.checked = false;
    document.getElementById('addCustomApiForm').classList.add('hidden');
    showToast('已更新自定义接口：' + name, 'success');
}

function cancelEditCustomApi() {
    document.getElementById('customApiName').value = '';
    document.getElementById('customApiUrl').value = '';
    document.getElementById('customApiDetail').value = '';
    const isAdultInput = document.getElementById('customApiIsAdult');
    if (isAdultInput) isAdultInput.checked = false;
    document.getElementById('addCustomApiForm').classList.add('hidden');
    restoreAddCustomApiButtons();
}

function restoreAddCustomApiButtons() {
    const form = document.getElementById('addCustomApiForm');
    if (!form) return;
    const buttonContainer = form.querySelector('div:last-child');
    buttonContainer.innerHTML = `
        <button type="button" onclick="addCustomApi()" class="btn-primary !py-1.5 !px-3 !text-xs">添加</button>
        <button type="button" onclick="cancelAddCustomApi()" class="btn-secondary !py-1.5 !px-3 !text-xs">取消</button>
    `;
}

function updateSelectedAPIs() {
    const builtInApiCheckboxes = document.querySelectorAll('#apiCheckboxes input:checked');
    const builtInApis = Array.from(builtInApiCheckboxes).map(input => input.dataset.api);

    const customApiCheckboxes = document.querySelectorAll('#customApisList input:checked');
    const customApiIndices = Array.from(customApiCheckboxes).map(input => 'custom_' + input.dataset.customIndex);

    selectedAPIs = [...builtInApis, ...customApiIndices];
    localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));

    updateSelectedApiCount();
    syncPosterSourceOptions();
}

function updateSelectedApiCount() {
    const countEl = document.getElementById('selectedApiCount');
    if (countEl) countEl.textContent = selectedAPIs.length;
    const headerBadge = document.getElementById('headerApiBadge');
    if (headerBadge) headerBadge.textContent = selectedAPIs.length;
}

function selectAllAPIs(selectAll = true, excludeAdult = false) {
    const checkboxes = document.querySelectorAll('#apiCheckboxes input[type="checkbox"]');
    checkboxes.forEach(checkbox => {
        if (excludeAdult && checkbox.classList.contains('api-adult')) {
            checkbox.checked = false;
        } else {
            checkbox.checked = selectAll;
        }
    });
    updateSelectedAPIs();
    checkAdultAPIsSelected();
}

function showAddCustomApiForm() {
    const form = document.getElementById('addCustomApiForm');
    if (form) form.classList.remove('hidden');
}

function cancelAddCustomApi() {
    const form = document.getElementById('addCustomApiForm');
    if (form) {
        form.classList.add('hidden');
        document.getElementById('customApiName').value = '';
        document.getElementById('customApiUrl').value = '';
        document.getElementById('customApiDetail').value = '';
        const isAdultInput = document.getElementById('customApiIsAdult');
        if (isAdultInput) isAdultInput.checked = false;
        restoreAddCustomApiButtons();
    }
}

function addCustomApi() {
    const nameInput = document.getElementById('customApiName');
    const urlInput = document.getElementById('customApiUrl');
    const detailInput = document.getElementById('customApiDetail');
    const isAdultInput = document.getElementById('customApiIsAdult');

    const name = nameInput.value.trim();
    let url = urlInput.value.trim();
    const detail = detailInput ? detailInput.value.trim() : '';
    const isAdult = isAdultInput ? isAdultInput.checked : false;

    if (!name || !url) {
        showToast('请填写接口名称与地址', 'warning');
        return;
    }
    if (!/^https?:\/\/.+/.test(url)) {
        showToast('接口地址须以 http:// 或 https:// 开头', 'warning');
        return;
    }
    if (url.endsWith('/')) url = url.slice(0, -1);

    customAPIs.push({ name, url, detail, isAdult });
    localStorage.setItem('customAPIs', JSON.stringify(customAPIs));
    const newApiIndex = customAPIs.length - 1;
    selectedAPIs.push('custom_' + newApiIndex);
    localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));

    renderCustomAPIsList();
    updateSelectedApiCount();
    syncPosterSourceOptions();
    checkAdultAPIsSelected();

    nameInput.value = '';
    urlInput.value = '';
    if (detailInput) detailInput.value = '';
    if (isAdultInput) isAdultInput.checked = false;
    document.getElementById('addCustomApiForm').classList.add('hidden');
    showToast('已添加自定义接口：' + name, 'success');
}

function removeCustomApi(index) {
    if (index < 0 || index >= customAPIs.length) return;
    const apiName = customAPIs[index].name;
    customAPIs.splice(index, 1);
    localStorage.setItem('customAPIs', JSON.stringify(customAPIs));

    const customApiId = 'custom_' + index;
    selectedAPIs = selectedAPIs.filter(id => id !== customApiId);
    selectedAPIs = selectedAPIs.map(id => {
        if (id.startsWith('custom_')) {
            const currentIndex = parseInt(id.replace('custom_', ''), 10);
            if (currentIndex > index) return 'custom_' + (currentIndex - 1);
        }
        return id;
    });
    localStorage.setItem('selectedAPIs', JSON.stringify(selectedAPIs));

    renderCustomAPIsList();
    updateSelectedApiCount();
    syncPosterSourceOptions();
    checkAdultAPIsSelected();
    showToast('已移除接口：' + apiName, 'info');
}

function toggleSettings(e) {
    const settingsPanel = document.getElementById('settingsPanel');
    if (!settingsPanel) return;

    const hasAdminPassword = window.__ENV__?.ADMINPASSWORD &&
        window.__ENV__.ADMINPASSWORD.length === 64 &&
        !/^0+$/.test(window.__ENV__.ADMINPASSWORD);

    if (settingsPanel.classList.contains('show')) {
        settingsPanel.classList.remove('show');
    } else {
        if (hasAdminPassword && !isAdminVerified()) {
            if (e) {
                e.preventDefault();
                e.stopPropagation();
            }
            showAdminPasswordModal();
            return;
        }
        settingsPanel.classList.add('show');
        const historyPanel = document.getElementById('historyPanel');
        if (historyPanel && historyPanel.classList.contains('show')) {
            historyPanel.classList.remove('show');
        }
    }

    syncDrawerBackdrop();

    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }
}

function setupEventListeners() {
    const searchInput = document.getElementById('searchInput');
    if (searchInput) {
        searchInput.addEventListener('keypress', function (e) {
            if (e.key === 'Enter') search();
        });
    }

    // ESC 快捷键关闭弹窗与抽屉
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') {
            const modal = document.getElementById('modal');
            if (modal && !modal.classList.contains('hidden')) {
                closeModal();
                return;
            }
            closeAllDrawers();
        }
    });

    // 点击详情遮罩空白处关闭弹窗
    const modal = document.getElementById('modal');
    if (modal) {
        modal.addEventListener('click', function (e) {
            if (e.target === modal) closeModal();
        });
    }

    const yellowFilterToggle = document.getElementById('yellowFilterToggle');
    if (yellowFilterToggle) {
        yellowFilterToggle.addEventListener('change', function (e) {
            localStorage.setItem('yellowFilterEnabled', e.target.checked);
            const adultdiv = document.getElementById('adultdiv');
            if (adultdiv) {
                adultdiv.style.display = e.target.checked ? 'none' : '';
            } else if (!e.target.checked) {
                addAdultAPI();
            }
            if (posterWallState.initialized) {
                initPosterWall(true);
            }
        });
    }

    const adFilterToggle = document.getElementById('adFilterToggle');
    if (adFilterToggle) {
        adFilterToggle.addEventListener('change', function (e) {
            localStorage.setItem(PLAYER_CONFIG.adFilteringStorage, e.target.checked);
        });
    }

    // 视口或容器尺寸改变导致网格列数变化时，自动重排海报墙以保持每行严丝合缝无缺口
    const syncPosterColumnsOnResize = function () {
        if (posterResizeTimer) clearTimeout(posterResizeTimer);
        posterResizeTimer = setTimeout(async function () {
            if (!posterWallState.initialized || posterWallState.loading) return;
            const grid = document.getElementById('posterWallGrid');
            if (!grid || grid.offsetParent === null) return;
            const nextCols = getPosterGridColumns(grid);
            if (nextCols !== lastPosterGridCols) {
                const needed = posterWallState.visibleRows * nextCols;
                if (getFilteredPosterItems().length < needed && posterWallState.hasMore) {
                    posterWallState.loading = true;
                    try {
                        await fillPosterBufferToCount(needed, 2);
                    } finally {
                        posterWallState.loading = false;
                    }
                }
                renderPosterWallGrid();
            }
        }, 120);
    };

    window.addEventListener('resize', syncPosterColumnsOnResize);
    if (typeof ResizeObserver === 'function') {
        const posterGridEl = document.getElementById('posterWallGrid');
        if (posterGridEl) {
            const ro = new ResizeObserver(syncPosterColumnsOnResize);
            ro.observe(posterGridEl);
        }
    }
}

// ========================
// 首页与搜索视图切换
// ========================
function resetSearchArea() {
    const resultsEl = document.getElementById('results');
    if (resultsEl) resultsEl.innerHTML = '';

    const searchInput = document.getElementById('searchInput');
    if (searchInput) searchInput.value = '';

    const resultsArea = document.getElementById('resultsArea');
    if (resultsArea) resultsArea.classList.add('hidden');

    const posterWallArea = document.getElementById('posterWallArea');
    if (posterWallArea) posterWallArea.classList.remove('hidden');
    document.body.classList.remove('is-searching');

    lastSearchResults = [];
    activeSearchSourceFilter = 'all';

    renderContinueWatchingShelf();
    if (!posterWallState.initialized) {
        tryStartPosterWall();
    } else {
        renderPosterWallGrid();
    }

    try {
        window.history.pushState({}, 'IIEAO 开源观影', '/');
        document.title = 'IIEAO 开源观影';
    } catch (e) {}
}

function resetToHome() {
    resetSearchArea();
}

// 多源聚合检索
async function search() {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }

    const query = document.getElementById('searchInput').value.trim();
    if (!query) {
        showToast('请输入要搜索的片名或关键词', 'info');
        return;
    }

    if (selectedAPIs.length === 0) {
        showToast('请先在右上角片源设置中勾选至少一个片源', 'warning');
        return;
    }

    showLoading('正在多源检索影片...');

    try {
        saveSearchHistory(query);

        let allResults = [];
        const resultsArray = await Promise.all(
            selectedAPIs.map(apiId => searchByAPIAndKeyWord(apiId, query))
        );

        resultsArray.forEach(results => {
            if (Array.isArray(results) && results.length > 0) {
                allResults = allResults.concat(results);
            }
        });

        const yellowFilterEnabled = localStorage.getItem('yellowFilterEnabled') !== 'false';
        if (yellowFilterEnabled) {
            allResults = allResults.filter(item => {
                const typeName = String(item.type_name || '');
                return !SENSITIVE_TYPE_KEYWORDS.some(keyword => typeName.includes(keyword));
            });
        }

        allResults.forEach(cacheVideoMeta);
        lastSearchResults = allResults;
        activeSearchSourceFilter = 'all';

        // 切换至搜索结果视图
        const posterWallArea = document.getElementById('posterWallArea');
        if (posterWallArea) posterWallArea.classList.add('hidden');
        document.body.classList.add('is-searching');

        const resultsArea = document.getElementById('resultsArea');
        if (resultsArea) resultsArea.classList.remove('hidden');

        const titleEl = document.getElementById('searchResultTitle');
        if (titleEl) titleEl.textContent = `“${query}” 的检索结果`;

        renderSearchSourceFilters();
        renderFilteredSearchResults();

        if (allResults.length > 0) {
            try {
                const encodedQuery = encodeURIComponent(query);
                window.history.pushState({ search: query }, `搜索: ${query} - IIEAO`, `/s=${encodedQuery}`);
                document.title = `搜索: ${query} - IIEAO 开源观影`;
            } catch (e) {}
        }
    } catch (error) {
        showToast('检索请求失败，请稍后重试', 'error');
    } finally {
        hideLoading();
    }
}

function renderSearchSourceFilters() {
    const bar = document.getElementById('searchSourceFilters');
    if (!bar) return;

    if (!lastSearchResults || lastSearchResults.length === 0) {
        bar.classList.add('hidden');
        bar.innerHTML = '';
        return;
    }

    const counts = new Map();
    lastSearchResults.forEach(item => {
        const code = item.source_code || 'unknown';
        const name = item.source_name || '未知片源';
        if (!counts.has(code)) {
            counts.set(code, { name, count: 0 });
        }
        counts.get(code).count += 1;
    });

    if (counts.size <= 1) {
        bar.classList.add('hidden');
        bar.innerHTML = '';
        return;
    }

    bar.classList.remove('hidden');
    let chipsHtml = `
        <button type="button"
                class="source-filter-chip ${activeSearchSourceFilter === 'all' ? 'active' : ''}"
                onclick="filterSearchResultsBySource('all')">
            全部来源 (${lastSearchResults.length})
        </button>
    `;

    counts.forEach((info, code) => {
        const isActive = activeSearchSourceFilter === code;
        chipsHtml += `
            <button type="button"
                    class="source-filter-chip ${isActive ? 'active' : ''}"
                    onclick="filterSearchResultsBySource('${escapeHtml(code)}')">
                ${escapeHtml(info.name)} (${info.count})
            </button>
        `;
    });

    bar.innerHTML = chipsHtml;
}

function filterSearchResultsBySource(sourceCode) {
    activeSearchSourceFilter = sourceCode || 'all';
    renderSearchSourceFilters();
    renderFilteredSearchResults();
}

function renderFilteredSearchResults() {
    const resultsDiv = document.getElementById('results');
    const searchResultsCount = document.getElementById('searchResultsCount');
    if (!resultsDiv) return;

    const filtered = activeSearchSourceFilter === 'all'
        ? lastSearchResults
        : lastSearchResults.filter(item => item.source_code === activeSearchSourceFilter);

    if (searchResultsCount) {
        searchResultsCount.textContent = filtered.length;
    }

    if (!filtered || filtered.length === 0) {
        resultsDiv.innerHTML = `
            <div class="col-span-full text-center py-20 bg-[#131317] border border-white/[0.06] rounded-2xl">
                <svg class="mx-auto h-10 w-10 text-[#52525b] mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M21 21l-4.35-4.35M16.65 10.825a5.825 5.825 0 11-11.65 0 5.825 5.825 0 0111.65 0z" />
                </svg>
                <h3 class="text-base font-medium text-[#e4e4e7]">未检索到匹配的影视资源</h3>
                <p class="mt-1 text-xs text-[#71717a]">建议缩短关键词，或在右上角勾选更多采集片源后重试</p>
            </div>
        `;
        return;
    }

    resultsDiv.innerHTML = filtered.map(item => createPosterCardHtml(item, { showSource: true })).join('');
}

function toggleClearButton() {
    const searchInput = document.getElementById('searchInput');
    const clearButton = document.getElementById('clearSearchInput');
    if (!searchInput || !clearButton) return;
    if (searchInput.value !== '') {
        clearButton.classList.remove('hidden');
    } else {
        clearButton.classList.add('hidden');
    }
}

function clearSearchInput() {
    const searchInput = document.getElementById('searchInput');
    if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
    }
    const clearButton = document.getElementById('clearSearchInput');
    if (clearButton) clearButton.classList.add('hidden');
}

function hookInput() {
    const input = document.getElementById('searchInput');
    if (!input) return;
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    Object.defineProperty(input, 'value', {
        get: function () {
            const originalValue = descriptor.get.call(this);
            return originalValue != null ? String(originalValue) : '';
        },
        set: function (value) {
            const strValue = String(value);
            descriptor.set.call(this, strValue);
            this.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
    input.value = '';
}
document.addEventListener('DOMContentLoaded', hookInput);

// 详情弹窗首集流媒体快速测速探测（仅读取前 512 字节验证可用性与延迟）
async function probeDetailFirstStream(streamUrl, timeoutMs = 4500) {
    if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) {
        return { ok: false, tier: 'dead', label: '不可用' };
    }
    if (window.location.protocol === 'https:' && streamUrl.startsWith('http://')) {
        return { ok: false, tier: 'dead', label: '协议受限' };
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
            return { ok: false, tier: 'dead', label: `异常 ${resp.status}` };
        }
        let sample = '';
        if (resp.body && typeof resp.body.getReader === 'function') {
            const reader = resp.body.getReader();
            const { value } = await reader.read();
            if (value) sample = new TextDecoder('utf-8').decode(value.slice(0, 512));
            reader.cancel().catch(() => {});
        } else {
            sample = (await resp.text()).slice(0, 512);
        }
        clearTimeout(timer);
        const latency = Math.max(1, Math.round(performance.now() - startAt));
        if (!sample.includes('#EXTM3U')) {
            return { ok: false, tier: 'dead', label: '非标准流' };
        }
        if (latency <= 450) return { ok: true, tier: 'fast', label: `极速 ${latency}ms` };
        if (latency <= 1200) return { ok: true, tier: 'good', label: `流畅 ${latency}ms` };
        return { ok: true, tier: 'slow', label: `较慢 ${latency}ms` };
    } catch (e) {
        clearTimeout(timer);
        return { ok: false, tier: 'dead', label: '连接受限' };
    }
}

// ========================
// 详情与选集模态框
// ========================
async function showDetails(id, vod_name, sourceCode) {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    if (!id) {
        showToast('影片 ID 无效', 'error');
        return;
    }

    showLoading('正在读取剧集详情...');
    try {
        let apiParams = '';
        if (sourceCode.startsWith('custom_')) {
            const customIndex = sourceCode.replace('custom_', '');
            const customApi = getCustomApiInfo(customIndex);
            if (!customApi) {
                showToast('自定义接口配置无效', 'error');
                hideLoading();
                return;
            }
            if (customApi.detail) {
                apiParams = '&customApi=' + encodeURIComponent(customApi.url) + '&customDetail=' + encodeURIComponent(customApi.detail) + '&source=custom';
            } else {
                apiParams = '&customApi=' + encodeURIComponent(customApi.url) + '&source=custom';
            }
        } else {
            apiParams = '&source=' + sourceCode;
        }

        const response = await fetch(`/api/detail?id=${encodeURIComponent(id)}${apiParams}&_t=${Date.now()}`);
        const data = await response.json();

        const modal = document.getElementById('modal');
        const modalTitle = document.getElementById('modalTitle');
        const modalContent = document.getElementById('modalContent');

        const cached = videoMetaCache.get(`${sourceCode}_${String(id).replace(/[^\w-]/g, '')}`) || {};
        const info = {
            title: cleanMediaText((data.videoInfo && data.videoInfo.title) || vod_name) || '未知影片',
            cover: (data.videoInfo && data.videoInfo.cover) || cached.cover || '',
            type: cleanMediaText((data.videoInfo && data.videoInfo.type) || cached.type || ''),
            year: cleanMediaText((data.videoInfo && data.videoInfo.year) || cached.year || ''),
            area: cleanMediaText((data.videoInfo && data.videoInfo.area) || cached.area || ''),
            director: cleanMediaText((data.videoInfo && data.videoInfo.director) || cached.director || ''),
            actor: cleanMediaText((data.videoInfo && data.videoInfo.actor) || cached.actor || ''),
            remarks: cleanMediaText((data.videoInfo && data.videoInfo.remarks) || cached.remarks || ''),
            desc: cleanMediaText((data.videoInfo && data.videoInfo.desc) || cached.desc || '', { preserveLineBreaks: true }),
            source_name: cleanMediaText((data.videoInfo && data.videoInfo.source_name) || cached.source_name || formatSourceDisplayName(sourceCode))
        };

        const displayTitle = cleanMediaText(vod_name) || info.title || '未知影片';
        currentVideoTitle = displayTitle;
        try {
            localStorage.setItem('currentVideoCover', info.cover || '');
        } catch (e) {}

        modalTitle.innerHTML = `
            <div class="flex flex-wrap items-center gap-2">
                <span>${escapeHtml(displayTitle)}</span>
                ${info.source_name ? `<span class="text-xs font-medium px-2 py-0.5 rounded bg-white/[0.07] border border-white/[0.1] text-[#d4d4d8]">${escapeHtml(info.source_name)}</span>` : ''}
                <span id="detailStreamProbeSlot"></span>
            </div>
        `;

        if (data.episodes && data.episodes.length > 0) {
            currentEpisodes = data.episodes;
            currentEpisodeIndex = 0;

            const descriptionText = info.desc;
            const hasCover = typeof info.cover === 'string' && /^https?:\/\//i.test(info.cover);
            const firstEpUrl = String(data.episodes[0] || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            const jsSafeTitle = String(displayTitle).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

            const coverHtml = `
                <div class="modal-poster-wrap">
                    ${hasCover ? `
                        <img src="${escapeHtml(info.cover)}"
                             alt="${escapeHtml(displayTitle)}"
                             data-title="${escapeHtml(displayTitle)}"
                             referrerpolicy="no-referrer"
                             class="w-full h-full object-cover"
                             onerror="handlePosterImgError(this)">
                    ` : `
                        <div class="poster-fallback">
                            <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2" stroke-width="1.6"></rect><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M7 4v16M17 4v16"></path></svg>
                            <div class="poster-fallback-title">${escapeHtml(displayTitle)}</div>
                        </div>
                    `}
                </div>
            `;

            modalContent.innerHTML = `
                <div class="modal-detail-layout">
                    <div class="modal-detail-top">
                        ${coverHtml}
                        <div class="flex-1 min-w-0">
                            <div class="detail-grid">
                                ${info.type ? `<div class="detail-item"><span class="detail-label">类型</span><span class="detail-value">${escapeHtml(info.type)}</span></div>` : ''}
                                ${info.year ? `<div class="detail-item"><span class="detail-label">年份</span><span class="detail-value">${escapeHtml(info.year)}</span></div>` : ''}
                                ${info.area ? `<div class="detail-item"><span class="detail-label">地区</span><span class="detail-value">${escapeHtml(info.area)}</span></div>` : ''}
                                ${info.remarks ? `<div class="detail-item"><span class="detail-label">状态</span><span class="detail-value text-[#fb7185]">${escapeHtml(info.remarks)}</span></div>` : ''}
                                ${info.director ? `<div class="detail-item"><span class="detail-label">导演</span><span class="detail-value">${escapeHtml(info.director)}</span></div>` : ''}
                                ${info.actor ? `<div class="detail-item md:col-span-2"><span class="detail-label">主演</span><span class="detail-value">${escapeHtml(info.actor)}</span></div>` : ''}
                            </div>
                            <div class="hidden sm:block">
                                ${descriptionText ? `
                                    <div class="detail-desc">
                                        <p class="detail-desc-content">${escapeHtml(descriptionText)}</p>
                                    </div>
                                ` : ''}
                                <div class="mt-4 flex flex-wrap items-center gap-2.5">
                                    <button type="button" onclick="playVideo('${firstEpUrl}','${jsSafeTitle}','${sourceCode}',0,'${id}')" class="btn-primary !py-2 !px-4 !text-xs">
                                        <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"></path></svg>
                                        <span>立即播放第 1 集</span>
                                    </button>
                                    <button type="button" onclick="copyLinks()" class="btn-secondary !py-2 !px-3.5 !text-xs">
                                        复制全部链接
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="sm:hidden">
                        ${descriptionText ? `
                            <div class="detail-desc !mt-0">
                                <p class="detail-desc-content">${escapeHtml(descriptionText)}</p>
                            </div>
                        ` : ''}
                        <div class="mt-3 flex items-center gap-2">
                            <button type="button" onclick="playVideo('${firstEpUrl}','${jsSafeTitle}','${sourceCode}',0,'${id}')" class="btn-primary flex-1 !py-2.5 !px-4 !text-xs">
                                <svg class="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5.14v14l11-7-11-7z"></path></svg>
                                <span>立即播放第 1 集</span>
                            </button>
                            <button type="button" onclick="copyLinks()" class="btn-secondary flex-shrink-0 !py-2.5 !px-3.5 !text-xs">
                                复制链接
                            </button>
                        </div>
                    </div>
                </div>

                <div class="flex flex-wrap items-center justify-between mb-3 gap-2">
                    <div class="flex items-center gap-2">
                        <span class="text-sm font-semibold text-[#f4f4f5]">选集列表</span>
                        <span class="text-xs text-[#71717a]">共 ${data.episodes.length} 集</span>
                    </div>
                    <button type="button" onclick="toggleEpisodeOrder('${sourceCode}', '${id}')" class="btn-secondary !py-1.5 !px-3 !text-xs">
                        <svg class="w-3.5 h-3.5 transition-transform ${episodesReversed ? 'rotate-180' : ''}" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>
                        </svg>
                        <span>${episodesReversed ? '正序排列' : '倒序排列'}</span>
                    </button>
                </div>

                <div id="episodesGrid" class="grid grid-cols-4 sm:grid-cols-5 md:grid-cols-6 lg:grid-cols-8 gap-2">
                    ${renderEpisodes(displayTitle, sourceCode, id)}
                </div>
            `;
        } else {
            modalContent.innerHTML = `
                <div class="text-center py-12">
                    <svg class="w-10 h-10 text-[#71717a] mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <circle cx="12" cy="12" r="9" stroke-width="1.6"></circle>
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M12 8v4m0 4h.01"></path>
                    </svg>
                    <div class="text-[#e4e4e7] font-medium mb-1">暂未解析到可播放流媒体地址</div>
                    <div class="text-[#71717a] text-xs">该片源条目可能正在维护，请切换其他片源重试</div>
                </div>
            `;
        }

        modal.classList.remove('hidden');

        // 异步实测首集流媒体响应速度并展示在详情标题栏
        if (data.episodes && data.episodes.length > 0 && data.episodes[0]) {
            const probeSlot = document.getElementById('detailStreamProbeSlot');
            if (probeSlot) {
                probeSlot.innerHTML = '<span class="speed-badge is-pending"><span class="speed-badge-dot"></span><span>线路测速中...</span></span>';
            }
            const targetFirstEp = data.episodes[0];
            probeDetailFirstStream(targetFirstEp).then(probeRes => {
                const liveSlot = document.getElementById('detailStreamProbeSlot');
                if (!liveSlot || currentEpisodes[0] !== targetFirstEp) return;
                const tierCls = probeRes.tier === 'fast' ? 'is-fast'
                    : probeRes.tier === 'good' ? 'is-good'
                    : probeRes.tier === 'slow' ? 'is-slow'
                    : 'is-dead';
                liveSlot.innerHTML = `<span class="speed-badge ${tierCls}"><span class="speed-badge-dot"></span><span>${escapeHtml(probeRes.label)}</span></span>`;
            });
        }
    } catch (error) {
        showToast('获取详情失败，请稍后重试', 'error');
    } finally {
        hideLoading();
    }
}

function playVideo(url, vod_name, sourceCode, episodeIndex = 0, vodId = '') {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }

    const currentPath = window.location.href;
    const isBuiltInWithId = Boolean(vodId && sourceCode && API_SITES[sourceCode]);
    let watchUrl = `watch.html?id=${encodeURIComponent(vodId || '')}&source=${encodeURIComponent(sourceCode || '')}&index=${episodeIndex}&title=${encodeURIComponent(vod_name || '')}`;
    if (!isBuiltInWithId && url) {
        watchUrl += `&url=${encodeURIComponent(url)}`;
    }
    if (currentPath.includes('index.html') || currentPath.endsWith('/')) {
        watchUrl += `&back=${encodeURIComponent(currentPath)}`;
    }

    try {
        localStorage.setItem('currentVideoTitle', vod_name || '未知视频');
        localStorage.setItem('currentEpisodes', JSON.stringify(currentEpisodes));
        localStorage.setItem('currentEpisodeIndex', episodeIndex);
        localStorage.setItem('currentSourceCode', sourceCode || '');
        localStorage.setItem('currentPlayingId', String(vodId || ''));
        localStorage.setItem('currentPlayingSource', String(sourceCode || ''));
        localStorage.setItem('lastPlayTime', Date.now());
        localStorage.setItem('lastSearchPage', currentPath);
        localStorage.setItem('lastPageUrl', currentPath);
    } catch (e) {}

    window.location.href = watchUrl;
}

function showVideoPlayer(url) {
    const detailModal = document.getElementById('modal');
    if (detailModal) detailModal.classList.add('hidden');

    const resultsArea = document.getElementById('resultsArea');
    if (resultsArea) resultsArea.classList.add('hidden');

    const videoPlayerFrame = document.createElement('iframe');
    videoPlayerFrame.id = 'VideoPlayerFrame';
    videoPlayerFrame.className = 'fixed inset-0 w-full h-screen h-[100dvh] z-50 bg-[#09090b] border-0';
    videoPlayerFrame.src = url;
    document.body.appendChild(videoPlayerFrame);
    videoPlayerFrame.focus();
}

function closeVideoPlayer(home = false) {
    const videoPlayerFrame = document.getElementById('VideoPlayerFrame');
    if (videoPlayerFrame) {
        videoPlayerFrame.remove();
        if (lastSearchResults.length > 0) {
            const resultsArea = document.getElementById('resultsArea');
            if (resultsArea) resultsArea.classList.remove('hidden');
        }
        const detailModal = document.getElementById('modal');
        if (detailModal) detailModal.classList.add('hidden');
    }
    renderContinueWatchingShelf();
    if (home) {
        window.location.href = '/';
    }
}

function renderEpisodes(vodName, sourceCode, vodId) {
    const episodes = episodesReversed ? [...currentEpisodes].reverse() : currentEpisodes;
    const jsSafeTitle = String(vodName || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    return episodes.map((episode, index) => {
        const realIndex = episodesReversed ? currentEpisodes.length - 1 - index : index;
        const jsSafeEp = String(episode || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        return `
            <button type="button" id="episode-${realIndex}"
                    onclick="playVideo('${jsSafeEp}','${jsSafeTitle}','${sourceCode}',${realIndex},'${vodId}')"
                    class="episode-btn text-center">
                第 ${realIndex + 1} 集
            </button>
        `;
    }).join('');
}

function copyLinks() {
    const episodes = episodesReversed ? [...currentEpisodes].reverse() : currentEpisodes;
    const linkList = episodes.join('\r\n');
    navigator.clipboard.writeText(linkList).then(() => {
        showToast('播放链接已复制到剪贴板', 'success');
    }).catch(() => {
        showToast('复制失败，请检查浏览器剪贴板权限', 'error');
    });
}

function toggleEpisodeOrder(sourceCode, vodId) {
    episodesReversed = !episodesReversed;
    const episodesGrid = document.getElementById('episodesGrid');
    if (episodesGrid) {
        episodesGrid.innerHTML = renderEpisodes(currentVideoTitle, sourceCode, vodId);
    }

    const toggleBtn = document.querySelector(`button[onclick="toggleEpisodeOrder('${sourceCode}', '${vodId}')"]`);
    if (toggleBtn) {
        const span = toggleBtn.querySelector('span');
        if (span) span.textContent = episodesReversed ? '正序排列' : '倒序排列';
        const arrowIcon = toggleBtn.querySelector('svg');
        if (arrowIcon) {
            arrowIcon.style.transform = episodesReversed ? 'rotate(180deg)' : 'rotate(0deg)';
        }
    }
}

// ========================
// 配置文件导入导出
// ========================
async function importConfigFromUrl() {
    let modal = document.getElementById('importUrlModal');
    if (modal) document.body.removeChild(modal);

    const importBox = document.getElementById('showImportBoxModal');
    if (importBox) document.body.removeChild(importBox);

    modal = document.createElement('div');
    modal.id = 'importUrlModal';
    modal.className = 'fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 z-50';

    modal.innerHTML = `
        <div class="modal-shell p-6 max-w-md w-full relative">
            <div class="flex justify-between items-center mb-4">
                <h3 class="text-base font-bold text-[#f4f4f5]">从远程地址导入配置</h3>
                <button type="button" id="closeUrlModal" class="close-btn" aria-label="关闭">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M6 18L18 6M6 6l12 12"></path></svg>
                </button>
            </div>
            <div class="mb-5">
                <input type="text" id="configUrl" placeholder="https://example.com/IIEAO-Settings.json"
                       class="w-full px-3.5 py-2.5 bg-[#16161b] border border-white/[0.12] rounded-lg text-sm text-[#f4f4f5] focus:outline-none focus:border-[#e11d48]">
            </div>
            <div class="flex justify-end gap-2">
                <button type="button" id="cancelUrlImport" class="btn-secondary">取消</button>
                <button type="button" id="confirmUrlImport" class="btn-primary">确认导入</button>
            </div>
        </div>`;

    document.body.appendChild(modal);

    document.getElementById('closeUrlModal').addEventListener('click', () => document.body.removeChild(modal));
    document.getElementById('cancelUrlImport').addEventListener('click', () => document.body.removeChild(modal));

    document.getElementById('confirmUrlImport').addEventListener('click', async () => {
        const url = document.getElementById('configUrl').value.trim();
        if (!url) {
            showToast('请输入配置文件 URL', 'warning');
            return;
        }
        try {
            const urlObj = new URL(url);
            if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
                showToast('URL 须以 http:// 或 https:// 开头', 'warning');
                return;
            }
        } catch (e) {
            showToast('URL 格式不正确', 'warning');
            return;
        }

        showLoading('正在下载并校验配置...');
        try {
            const response = await fetch(url, { mode: 'cors', headers: { 'Accept': 'application/json' } });
            if (!response.ok) throw '获取配置文件失败';
            const config = await response.json();
            if (config.name !== 'IIEAO-Settings' && config.name !== 'LibreTV-Settings') throw '配置文件格式不匹配';

            const dataHash = await sha256(JSON.stringify(config.data));
            if (dataHash !== config.hash) throw '配置文件完整性校验未通过';

            for (let item in config.data) {
                localStorage.setItem(item, config.data[item]);
            }
            showToast('配置导入成功，即将刷新页面', 'success');
            setTimeout(() => window.location.reload(), 1800);
        } catch (error) {
            const message = typeof error === 'string' ? error : '导入配置失败';
            showToast(`导入失败：${message}`, 'error');
        } finally {
            hideLoading();
            if (modal.parentNode) document.body.removeChild(modal);
        }
    });

    modal.addEventListener('click', (e) => {
        if (e.target === modal) document.body.removeChild(modal);
    });
}

async function importConfig() {
    showImportBox(async (file) => {
        try {
            if (!(file.type === 'application/json' || file.name.endsWith('.json'))) throw '文件类型须为 JSON';
            if (file.size > 1024 * 1024 * 10) throw '文件大小超过 10MB';

            const content = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = () => reject('文件读取失败');
                reader.readAsText(file);
            });

            const config = JSON.parse(content);
            if (config.name !== 'IIEAO-Settings' && config.name !== 'LibreTV-Settings') throw '配置文件标识不匹配';

            const dataHash = await sha256(JSON.stringify(config.data));
            if (dataHash !== config.hash) throw '配置哈希校验失败';

            for (let item in config.data) {
                localStorage.setItem(item, config.data[item]);
            }

            showToast('配置导入成功，即将刷新页面', 'success');
            setTimeout(() => window.location.reload(), 1800);
        } catch (error) {
            const message = typeof error === 'string' ? error : '配置文件解析失败';
            showToast(`导入出错：${message}`, 'error');
        }
    });
}

async function exportConfig() {
    const config = {};
    const items = {};
    const settingsToExport = [
        'selectedAPIs',
        'customAPIs',
        'yellowFilterEnabled',
        'adFilteringEnabled',
        'hasInitializedDefaults'
    ];

    settingsToExport.forEach(key => {
        const value = localStorage.getItem(key);
        if (value !== null) items[key] = value;
    });

    const viewingHistory = localStorage.getItem('viewingHistory');
    if (viewingHistory) items['viewingHistory'] = viewingHistory;

    const searchHistory = localStorage.getItem(SEARCH_HISTORY_KEY);
    if (searchHistory) items[SEARCH_HISTORY_KEY] = searchHistory;

    const times = Date.now().toString();
    config['name'] = 'IIEAO-Settings';
    config['time'] = times;
    config['cfgVer'] = '1.0.0';
    config['data'] = items;
    config['hash'] = await sha256(JSON.stringify(config['data']));

    saveStringAsFile(JSON.stringify(config), 'IIEAO-Settings_' + times + '.json');
    showToast('配置文件已导出', 'success');
}

function saveStringAsFile(content, fileName) {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
}
