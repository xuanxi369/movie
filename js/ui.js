// 通用 UI 交互与本地历史记录管理

const toastQueue = [];
let isShowingToast = false;

// HTML 转义工具函数
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// 常见命名 HTML 实体映射表（纯字典 + Unicode 码位解析，零 DOM 副作用且杜绝 XSS）
const HTML_NAMED_ENTITIES = {
    nbsp: ' ',
    ensp: ' ',
    emsp: ' ',
    thinsp: ' ',
    zwnj: '',
    zwj: '',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    ldquo: '“',
    rdquo: '”',
    lsquo: '‘',
    rsquo: '’',
    sbquo: '‚',
    bdquo: '„',
    hellip: '…',
    mdash: '—',
    ndash: '–',
    middot: '·',
    bull: '•',
    copy: '©',
    reg: '®',
    trade: '™',
    times: '×',
    divide: '÷',
    laquo: '«',
    raquo: '»',
    lsaquo: '‹',
    rsaquo: '›'
};

// 解码 HTML 实体字符（最多两轮以兼容采集源双重编码如 &amp;nbsp; / &amp;ldquo;）
function decodeHtmlEntities(input) {
    if (input === null || input === undefined) return '';
    let text = String(input);
    if (!text.includes('&')) return text;

    for (let pass = 0; pass < 2; pass++) {
        if (!text.includes('&')) break;
        const prev = text;
        text = text
            .replace(/&#x([0-9a-fA-F]{1,6});?/g, (match, hex) => {
                const code = parseInt(hex, 16);
                if (!Number.isNaN(code) && code > 0 && code <= 0x10ffff) {
                    try {
                        return String.fromCodePoint(code);
                    } catch (e) {
                        return match;
                    }
                }
                return match;
            })
            .replace(/&#(\d{1,7});?/g, (match, dec) => {
                const code = parseInt(dec, 10);
                if (!Number.isNaN(code) && code > 0 && code <= 0x10ffff) {
                    try {
                        return String.fromCodePoint(code);
                    } catch (e) {
                        return match;
                    }
                }
                return match;
            })
            .replace(/&([a-zA-Z]{2,10});?/g, (match, name, offset, fullStr) => {
                const hasSemi = match.endsWith(';');
                const key = name.toLowerCase();
                if (!Object.prototype.hasOwnProperty.call(HTML_NAMED_ENTITIES, key)) {
                    return match;
                }
                // 无分号结尾时仅对常见排版破坏实体（nbsp/quot/amp/lt/gt）且后续非字母数字时解码，防止误伤 URL 参数
                if (!hasSemi) {
                    if (!['nbsp', 'ensp', 'emsp', 'quot', 'ldquo', 'rdquo'].includes(key)) {
                        return match;
                    }
                    const nextChar = fullStr[offset + match.length] || '';
                    if (/[a-zA-Z0-9_=]/.test(nextChar)) {
                        return match;
                    }
                }
                return HTML_NAMED_ENTITIES[key];
            });

        if (text === prev) break;
    }

    return text;
}

// 清洗影视元数据与简介文本：剥离 HTML 标签、解码实体字符、收敛全角缩进与冗余空白
function cleanMediaText(raw, options = {}) {
    if (raw === null || raw === undefined) return '';
    const { preserveLineBreaks = false } = options;

    let text = String(raw);
    if (!text) return '';

    // 移除内联脚本与样式块
    text = text
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<style[\s\S]*?<\/style>/gi, '');

    if (preserveLineBreaks) {
        text = text
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote)>/gi, '\n');
    } else {
        text = text.replace(/<br\s*\/?>/gi, ' ');
    }

    // 剥离剩余 HTML 标签（先剥标签再解实体，防止实体解码出的 < > 被误认为标签）
    text = text.replace(/<[^>]+>/g, preserveLineBreaks ? '' : ' ');

    // 解码 HTML 实体字符（如 &nbsp;、&ldquo;、&#12288; 等）
    text = decodeHtmlEntities(text);

    // 清理零宽字符与不间断空格/全角空格缩进，并修复中文页面下英文缩写单引号（如 hasn’t）的全角字距问题
    text = text
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .replace(/([a-zA-Z])[\u2018\u2019]([a-zA-Z])/g, "$1'$2");

    if (preserveLineBreaks) {
        return text
            .replace(/\r\n?/g, '\n')
            .split('\n')
            .map(line => line.replace(/[\t\f\v \u00A0\u3000]+/g, ' ').trim())
            .filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== ''))
            .join('\n')
            .trim();
    }

    return text.replace(/[\s\u00A0\u3000]+/g, ' ').trim();
}

// 统一海报加载失败回退处理（杜绝外部失效占位图服务）
function handlePosterImgError(imgEl) {
    if (!imgEl) return;
    imgEl.onerror = null;
    const title = imgEl.getAttribute('data-title') || imgEl.alt || '暂无海报';
    const parent = imgEl.parentElement;
    if (!parent) return;

    const fallback = document.createElement('div');
    fallback.className = 'poster-fallback';
    fallback.innerHTML = `
        <svg fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" stroke-width="1.6"></rect>
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M7 4v16M17 4v16M3 9h4M17 9h4M3 15h4M17 15h4"></path>
        </svg>
        <div class="poster-fallback-title">${escapeHtml(title)}</div>
    `;
    imgEl.replaceWith(fallback);
}

window.escapeHtml = escapeHtml;
window.decodeHtmlEntities = decodeHtmlEntities;
window.cleanMediaText = cleanMediaText;
window.handlePosterImgError = handlePosterImgError;

// 队列式轻提示 Toast
function showToast(message, type = 'error') {
    let toast = document.getElementById('toast');
    let toastMessage = document.getElementById('toastMessage');

    if (!toast) {
        toast = document.createElement('div');
        toast.id = 'toast';
        toast.className = 'fixed top-5 left-1/2 -translate-x-1/2 px-5 py-2.5 opacity-0 -translate-y-4 transition-all duration-300';
        toastMessage = document.createElement('p');
        toastMessage.id = 'toastMessage';
        toast.appendChild(toastMessage);
        document.body.appendChild(toast);
    }

    toastQueue.push({ message, type });
    if (!isShowingToast) {
        showNextToast();
    }
}

function showNextToast() {
    if (toastQueue.length === 0) {
        isShowingToast = false;
        return;
    }

    isShowingToast = true;
    const { message, type } = toastQueue.shift();

    const toast = document.getElementById('toast');
    const toastMessage = document.getElementById('toastMessage');

    const typeStyles = {
        error: 'bg-[#1c1214]/95 border border-red-500/40 text-red-200',
        success: 'bg-[#121a15]/95 border border-emerald-500/35 text-emerald-200',
        info: 'bg-[#141418]/95 border border-white/15 text-[#f4f4f5]',
        warning: 'bg-[#1c1811]/95 border border-amber-500/40 text-amber-200'
    };

    const styleClass = typeStyles[type] || typeStyles.info;
    toast.className = `fixed top-5 left-1/2 -translate-x-1/2 px-5 py-2.5 transition-all duration-300 ${styleClass}`;
    toastMessage.textContent = message;

    toast.style.opacity = '1';
    toast.style.transform = 'translateX(-50%) translateY(0)';

    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(-12px)';
        setTimeout(() => {
            showNextToast();
        }, 280);
    }, 2800);
}

// 全局加载遮罩控制
let loadingTimeoutId = null;

function showLoading(message = '正在加载...') {
    if (loadingTimeoutId) {
        clearTimeout(loadingTimeoutId);
    }

    const loading = document.getElementById('loading');
    if (!loading) return;
    const messageEl = loading.querySelector('p');
    if (messageEl) messageEl.textContent = message;
    loading.style.display = 'flex';

    loadingTimeoutId = setTimeout(() => {
        hideLoading();
        showToast('请求响应超时，请稍后重试或切换片源', 'warning');
    }, 30000);
}

function hideLoading() {
    if (loadingTimeoutId) {
        clearTimeout(loadingTimeoutId);
        loadingTimeoutId = null;
    }
    const loading = document.getElementById('loading');
    if (loading) {
        loading.style.display = 'none';
    }
}

function updateSiteStatus(isAvailable) {
    const statusEl = document.getElementById('siteStatus');
    if (!statusEl) return;
    if (isAvailable) {
        statusEl.innerHTML = '<span class="status-dot online"></span>可用';
    } else {
        statusEl.innerHTML = '<span class="status-dot offline"></span>不可用';
    }
}

function closeModal() {
    const modal = document.getElementById('modal');
    if (modal) modal.classList.add('hidden');
    const modalContent = document.getElementById('modalContent');
    if (modalContent) modalContent.innerHTML = '';
}

// 侧边栏遮罩同步
function syncDrawerBackdrop() {
    const historyPanel = document.getElementById('historyPanel');
    const settingsPanel = document.getElementById('settingsPanel');
    const historyOpen = Boolean(historyPanel && historyPanel.classList.contains('show'));
    const settingsOpen = Boolean(settingsPanel && settingsPanel.classList.contains('show'));

    if (historyPanel) historyPanel.setAttribute('aria-hidden', historyOpen ? 'false' : 'true');
    if (settingsPanel) settingsPanel.setAttribute('aria-hidden', settingsOpen ? 'false' : 'true');

    const backdrop = document.getElementById('drawerBackdrop');
    if (backdrop) {
        backdrop.classList.toggle('show', historyOpen || settingsOpen);
    }
}

function closeAllDrawers() {
    const historyPanel = document.getElementById('historyPanel');
    const settingsPanel = document.getElementById('settingsPanel');
    if (historyPanel) historyPanel.classList.remove('show');
    if (settingsPanel) settingsPanel.classList.remove('show');
    syncDrawerBackdrop();
}

window.syncDrawerBackdrop = syncDrawerBackdrop;
window.closeAllDrawers = closeAllDrawers;

// 搜索历史管理
function getSearchHistory() {
    try {
        const data = localStorage.getItem(SEARCH_HISTORY_KEY);
        if (!data) return [];
        const parsed = JSON.parse(data);
        if (!Array.isArray(parsed)) return [];
        return parsed.map(item => {
            if (typeof item === 'string') {
                return { text: cleanMediaText(item), timestamp: 0 };
            }
            if (item && item.text) {
                return { ...item, text: cleanMediaText(item.text) };
            }
            return item;
        }).filter(item => item && item.text);
    } catch (e) {
        return [];
    }
}

function saveSearchHistory(query) {
    if (!query || !query.trim()) return;
    query = cleanMediaText(query).substring(0, 50);
    if (!query) return;

    let history = getSearchHistory();
    const now = Date.now();

    history = history.filter(item =>
        typeof item === 'object' && item.timestamp && (now - item.timestamp < 5184000000)
    );
    history = history.filter(item =>
        typeof item === 'object' ? item.text !== query : item !== query
    );

    history.unshift({
        text: query,
        timestamp: now
    });

    if (history.length > MAX_HISTORY_ITEMS) {
        history = history.slice(0, MAX_HISTORY_ITEMS);
    }

    try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history));
    } catch (e) {
        try {
            localStorage.removeItem(SEARCH_HISTORY_KEY);
            localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history.slice(0, 3)));
        } catch (e2) {}
    }

    renderSearchHistory();
}

function renderSearchHistory() {
    const historyContainer = document.getElementById('recentSearches');
    if (!historyContainer) return;

    const history = getSearchHistory();
    if (history.length === 0) {
        historyContainer.innerHTML = '';
        return;
    }

    historyContainer.innerHTML = '';

    const label = document.createElement('span');
    label.className = 'text-xs text-[#71717a] mr-1';
    label.textContent = '最近搜索';
    historyContainer.appendChild(label);

    history.forEach(item => {
        const tag = document.createElement('button');
        tag.type = 'button';
        tag.className = 'search-tag';

        const textSpan = document.createElement('span');
        textSpan.textContent = item.text;
        tag.appendChild(textSpan);

        const deleteButton = document.createElement('span');
        deleteButton.className = 'text-[#71717a] hover:text-red-400 transition-colors inline-flex items-center';
        deleteButton.innerHTML = '<svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path></svg>';
        deleteButton.onclick = function (e) {
            e.stopPropagation();
            deleteSingleSearchHistory(item.text);
            renderSearchHistory();
        };
        tag.appendChild(deleteButton);

        if (item.timestamp) {
            tag.title = `搜索时间：${new Date(item.timestamp).toLocaleString()}`;
        }

        tag.onclick = function () {
            const input = document.getElementById('searchInput');
            if (input) {
                input.value = item.text;
                search();
            }
        };
        historyContainer.appendChild(tag);
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.id = 'clearHistoryBtn';
    clearBtn.className = 'text-xs text-[#71717a] hover:text-[#f4f4f5] transition-colors ml-auto';
    clearBtn.textContent = '清空';
    clearBtn.onclick = clearSearchHistory;
    historyContainer.appendChild(clearBtn);
}

function deleteSingleSearchHistory(query) {
    try {
        let history = getSearchHistory();
        history = history.filter(item => item.text !== query);
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history));
    } catch (e) {
        showToast('删除搜索记录失败', 'error');
    }
}

function clearSearchHistory() {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    try {
        localStorage.removeItem(SEARCH_HISTORY_KEY);
        renderSearchHistory();
        showToast('搜索历史已清空', 'success');
    } catch (e) {
        showToast('清空搜索历史失败', 'error');
    }
}

// 观看历史面板切换
function toggleHistory(e) {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    if (e) e.stopPropagation();

    const panel = document.getElementById('historyPanel');
    if (panel) {
        panel.classList.toggle('show');
        if (panel.classList.contains('show')) {
            loadViewingHistory();
        }
        const settingsPanel = document.getElementById('settingsPanel');
        if (settingsPanel && settingsPanel.classList.contains('show')) {
            settingsPanel.classList.remove('show');
        }
        syncDrawerBackdrop();
    }
}

function formatTimestamp(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const now = new Date();
    const diff = now - date;

    if (diff < 3600000) {
        const minutes = Math.floor(diff / 60000);
        return minutes <= 0 ? '刚刚' : `${minutes} 分钟前`;
    }
    if (diff < 86400000) {
        return `${Math.floor(diff / 3600000)} 小时前`;
    }
    if (diff < 604800000) {
        return `${Math.floor(diff / 86400000)} 天前`;
    }

    const year = date.getFullYear();
    const month = (date.getMonth() + 1).toString().padStart(2, '0');
    const day = date.getDate().toString().padStart(2, '0');
    const hour = date.getHours().toString().padStart(2, '0');
    const minute = date.getMinutes().toString().padStart(2, '0');
    return `${year}-${month}-${day} ${hour}:${minute}`;
}

function getViewingHistory() {
    try {
        const data = localStorage.getItem('viewingHistory');
        return data ? JSON.parse(data) : [];
    } catch (e) {
        return [];
    }
}

function formatSourceDisplayName(rawSource) {
    if (!rawSource) return '未知片源';
    if (typeof API_SITES === 'object' && API_SITES[rawSource]) {
        return API_SITES[rawSource].name;
    }
    if (String(rawSource).startsWith('custom_') && typeof getCustomApiInfo === 'function') {
        const info = getCustomApiInfo(String(rawSource).replace('custom_', ''));
        if (info && info.name) return info.name;
    }
    return String(rawSource);
}

window.formatSourceDisplayName = formatSourceDisplayName;

function loadViewingHistory() {
    const historyList = document.getElementById('historyList');
    const history = getViewingHistory();

    if (typeof window.renderContinueWatchingShelf === 'function') {
        window.renderContinueWatchingShelf();
    }

    if (!historyList) return;

    if (history.length === 0) {
        historyList.innerHTML = `<div class="text-center text-[#71717a] py-12 text-sm">暂无观看记录</div>`;
        return;
    }

    historyList.innerHTML = history.map(item => {
        const cleanTitle = cleanMediaText(item.title || '未知影片') || '未知影片';
        const safeTitle = escapeHtml(cleanTitle);
        const safeSource = escapeHtml(cleanMediaText(formatSourceDisplayName(item.sourceName)));
        const episodeText = item.episodeIndex !== undefined ? `第 ${item.episodeIndex + 1} 集` : '';

        let episodeInfoHtml = '';
        if (item.episodes && Array.isArray(item.episodes) && item.episodes.length > 0) {
            const totalEpisodes = item.episodes.length;
            const syncBadge = item.lastSyncTime
                ? `<span class="text-emerald-400 text-[11px]" title="剧集列表已同步">已同步</span>`
                : `<span class="text-[#71717a] text-[11px]" title="使用本地缓存剧集">缓存</span>`;
            episodeInfoHtml = `<span class="text-xs text-[#71717a]">共 ${totalEpisodes} 集 &middot; ${syncBadge}</span>`;
        }

        let progressHtml = '';
        if (item.playbackPosition && item.duration && item.playbackPosition > 10 && item.playbackPosition < item.duration * 0.95) {
            const percent = Math.round((item.playbackPosition / item.duration) * 100);
            const formattedTime = formatPlaybackTime(item.playbackPosition);
            const formattedDuration = formatPlaybackTime(item.duration);
            progressHtml = `
                <div class="history-progress">
                    <div class="progress-bar">
                        <div class="progress-filled" style="width:${percent}%"></div>
                    </div>
                    <div class="progress-text">${formattedTime} / ${formattedDuration}</div>
                </div>
            `;
        }

        const safeURL = encodeURIComponent(item.url || '');
        const jsSafeUrl = String(item.url || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const jsSafeTitle = String(cleanTitle).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

        return `
            <div class="history-item cursor-pointer group" onclick="playFromHistory('${jsSafeUrl}', '${jsSafeTitle}', ${item.episodeIndex || 0}, ${item.playbackPosition || 0})">
                <button type="button" onclick="event.stopPropagation(); deleteHistoryItem('${safeURL}')"
                        class="absolute right-2.5 top-2.5 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity text-[#71717a] hover:text-red-400 p-1.5 rounded hover:bg-white/[0.06] z-10"
                        title="移除该记录" aria-label="移除该记录">
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"></path>
                    </svg>
                </button>
                <div class="history-info">
                    <div class="history-title">${safeTitle}</div>
                    <div class="history-meta">
                        ${episodeText ? `<span class="history-episode">${episodeText}</span><span class="history-separator">&middot;</span>` : ''}
                        <span class="history-source">${safeSource}</span>
                        ${episodeInfoHtml ? `<span class="history-separator">&middot;</span>${episodeInfoHtml}` : ''}
                    </div>
                    ${progressHtml}
                    <div class="history-time">${formatTimestamp(item.timestamp)}</div>
                </div>
            </div>
        `;
    }).join('');
}

function formatPlaybackTime(seconds) {
    if (!seconds || isNaN(seconds)) return '00:00';
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = Math.floor(seconds % 60);
    return `${minutes.toString().padStart(2, '0')}:${remainingSeconds.toString().padStart(2, '0')}`;
}

function deleteHistoryItem(encodedUrl) {
    try {
        const url = decodeURIComponent(encodedUrl);
        const history = getViewingHistory();
        const newHistory = history.filter(item => item.url !== url);
        localStorage.setItem('viewingHistory', JSON.stringify(newHistory));
        loadViewingHistory();
        showToast('记录已移除', 'success');
    } catch (e) {
        showToast('移除记录失败', 'error');
    }
}

async function playFromHistory(url, title, episodeIndex, playbackPosition = 0) {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    try {
        let episodesList = [];
        let historyItem = null;

        const historyRaw = localStorage.getItem('viewingHistory');
        if (historyRaw) {
            const history = JSON.parse(historyRaw);
            historyItem = history.find(item => item.url === url);
            if (historyItem && historyItem.episodes && Array.isArray(historyItem.episodes)) {
                episodesList = historyItem.episodes;
            }
        }

        if (historyItem && historyItem.vod_id && historyItem.sourceName) {
            showToast('正在同步最新剧集信息...', 'info');
            try {
                const timestamp = Date.now();
                const apiUrl = `/api/detail?id=${encodeURIComponent(historyItem.vod_id)}&source=${encodeURIComponent(historyItem.sourceName)}&_t=${timestamp}`;
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 10000);

                const response = await fetch(apiUrl, { signal: controller.signal });
                clearTimeout(timeoutId);

                if (response.ok) {
                    const videoDetails = await response.json();
                    if (videoDetails && videoDetails.episodes && videoDetails.episodes.length > 0) {
                        const oldEpisodeCount = episodesList.length;
                        episodesList = videoDetails.episodes;
                        const newEpisodeCount = episodesList.length;
                        if (newEpisodeCount > oldEpisodeCount) {
                            showToast(`已同步最新剧集（共 ${newEpisodeCount} 集，更新 ${newEpisodeCount - oldEpisodeCount} 集）`, 'success');
                        }

                        historyItem.episodes = [...episodesList];
                        historyItem.lastSyncTime = Date.now();
                        const history = JSON.parse(historyRaw);
                        const idx = history.findIndex(item => item.url === url);
                        if (idx !== -1) {
                            history[idx] = { ...history[idx], ...historyItem };
                            localStorage.setItem('viewingHistory', JSON.stringify(history));
                        }
                    }
                }
            } catch (fetchError) {
                showToast('使用本地缓存剧集继续播放', 'info');
            }
        }

        if (episodesList.length === 0) {
            try {
                const storedEpisodes = JSON.parse(localStorage.getItem('currentEpisodes') || '[]');
                if (storedEpisodes.length > 0) {
                    episodesList = storedEpisodes;
                }
            } catch (e) {}
        }

        if (episodesList.length > 0) {
            localStorage.setItem('currentEpisodes', JSON.stringify(episodesList));
        }

        let currentPath;
        if (window.location.pathname.startsWith('/player.html') || window.location.pathname.startsWith('/watch.html')) {
            currentPath = localStorage.getItem('lastPageUrl') || '/';
        } else {
            currentPath = window.location.origin + window.location.pathname + window.location.search;
        }
        localStorage.setItem('lastPageUrl', currentPath);

        let playerUrl;
        const sourceNameForUrl = historyItem ? historyItem.sourceName : (new URLSearchParams(new URL(url, window.location.origin).search)).get('source');
        const sourceCodeForUrl = historyItem ? historyItem.sourceCode || historyItem.sourceName : (new URLSearchParams(new URL(url, window.location.origin).search)).get('source_code');
        const idForUrl = historyItem ? historyItem.vod_id : '';

        if (episodesList.length > 0) {
            try {
                localStorage.setItem('currentPlayingId', String(idForUrl || ''));
                localStorage.setItem('currentPlayingSource', String(sourceCodeForUrl || sourceNameForUrl || ''));
            } catch (e) {}
        }

        if (url.includes('player.html') || url.includes('watch.html')) {
            try {
                const nestedUrl = new URL(url, window.location.origin);
                const nestedParams = nestedUrl.searchParams;
                const realVideoUrl = nestedParams.get('url') || url;
                playerUrl = `player.html?url=${encodeURIComponent(realVideoUrl)}&title=${encodeURIComponent(title)}&index=${episodeIndex}&position=${Math.floor(playbackPosition || 0)}&returnUrl=${encodeURIComponent(currentPath)}`;
            } catch (e) {
                playerUrl = `player.html?url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}&index=${episodeIndex}&position=${Math.floor(playbackPosition || 0)}&returnUrl=${encodeURIComponent(currentPath)}`;
            }
            if (sourceNameForUrl) playerUrl += `&source=${encodeURIComponent(sourceNameForUrl)}`;
            if (sourceCodeForUrl) playerUrl += `&source_code=${encodeURIComponent(sourceCodeForUrl)}`;
            if (idForUrl) playerUrl += `&id=${encodeURIComponent(idForUrl)}`;
        } else {
            const playUrl = new URL(url, window.location.origin);
            if (!playUrl.searchParams.has('index') && episodeIndex > 0) {
                playUrl.searchParams.set('index', episodeIndex);
            }
            playUrl.searchParams.set('position', Math.floor(playbackPosition || 0).toString());
            playUrl.searchParams.set('returnUrl', encodeURIComponent(currentPath));
            if (sourceNameForUrl) playUrl.searchParams.set('source', sourceNameForUrl);
            if (sourceCodeForUrl) playUrl.searchParams.set('source_code', sourceCodeForUrl);
            if (idForUrl) playUrl.searchParams.set('id', idForUrl);
            playerUrl = playUrl.toString();
        }

        closeAllDrawers();
        showVideoPlayer(playerUrl);
    } catch (e) {
        const simpleUrl = `player.html?url=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}&index=${episodeIndex}`;
        showVideoPlayer(simpleUrl);
    }
}

function addToViewingHistory(videoInfo) {
    if (window.isPasswordProtected && window.isPasswordVerified) {
        if (window.isPasswordProtected() && !window.isPasswordVerified()) {
            showPasswordModal && showPasswordModal();
            return;
        }
    }
    try {
        const history = getViewingHistory();
        if (!videoInfo.showIdentifier) {
            if (videoInfo.sourceName && videoInfo.vod_id) {
                videoInfo.showIdentifier = `${videoInfo.sourceName}_${videoInfo.vod_id}`;
            } else {
                videoInfo.showIdentifier = (videoInfo.episodes && videoInfo.episodes.length > 0) ? videoInfo.episodes[0] : videoInfo.directVideoUrl;
            }
        }

        const existingIndex = history.findIndex(item =>
            item.title === videoInfo.title &&
            item.sourceName === videoInfo.sourceName &&
            item.showIdentifier === videoInfo.showIdentifier
        );

        if (existingIndex !== -1) {
            const existingItem = history[existingIndex];
            existingItem.episodeIndex = videoInfo.episodeIndex;
            existingItem.timestamp = Date.now();
            existingItem.sourceName = videoInfo.sourceName || existingItem.sourceName;
            existingItem.sourceCode = videoInfo.sourceCode || existingItem.sourceCode;
            existingItem.vod_id = videoInfo.vod_id || existingItem.vod_id;
            existingItem.directVideoUrl = videoInfo.directVideoUrl || existingItem.directVideoUrl;
            existingItem.url = videoInfo.url || existingItem.url;
            existingItem.playbackPosition = videoInfo.playbackPosition > 10 ? videoInfo.playbackPosition : (existingItem.playbackPosition || 0);
            existingItem.duration = videoInfo.duration || existingItem.duration;

            if (videoInfo.episodes && Array.isArray(videoInfo.episodes) && videoInfo.episodes.length > 0) {
                existingItem.episodes = [...videoInfo.episodes];
            }

            history.splice(existingIndex, 1);
            history.unshift(existingItem);
        } else {
            const newItem = {
                ...videoInfo,
                timestamp: Date.now(),
                episodes: Array.isArray(videoInfo.episodes) ? [...videoInfo.episodes] : []
            };
            history.unshift(newItem);
        }

        if (history.length > 50) {
            history.splice(50);
        }
        localStorage.setItem('viewingHistory', JSON.stringify(history));
    } catch (e) {}
}

function clearViewingHistory() {
    try {
        localStorage.removeItem('viewingHistory');
        loadViewingHistory();
        showToast('观看记录已清空', 'success');
    } catch (e) {
        showToast('清空观看记录失败', 'error');
    }
}

// 清除本地缓存确认框
function clearLocalStorage() {
    let modal = document.getElementById('messageBoxModal');
    if (modal) {
        document.body.removeChild(modal);
    }

    modal = document.createElement('div');
    modal.id = 'messageBoxModal';
    modal.className = 'fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 z-50';

    modal.innerHTML = `
        <div class="modal-shell p-6 max-w-md w-full relative">
            <div class="flex justify-between items-center mb-3">
                <h3 class="text-base font-bold text-[#f4f4f5]">清除本地数据</h3>
                <button type="button" id="closeBoxModal" class="close-btn" aria-label="关闭">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M6 18L18 6M6 6l12 12"></path></svg>
                </button>
            </div>
            <p class="text-sm text-[#a1a1aa] leading-relaxed mb-5">
                确定要清除本地存储吗？该操作将清空观看记录、搜索历史、自定义接口与偏好配置，且不可恢复。
            </p>
            <div class="flex justify-end gap-2.5">
                <button type="button" id="cancelBoxModal" class="btn-secondary">取消</button>
                <button type="button" id="confirmBoxModal" class="btn-danger-subtle">确认清除</button>
            </div>
        </div>`;

    document.body.appendChild(modal);

    document.getElementById('closeBoxModal').addEventListener('click', () => document.body.removeChild(modal));
    document.getElementById('cancelBoxModal').addEventListener('click', () => document.body.removeChild(modal));
    document.getElementById('confirmBoxModal').addEventListener('click', function () {
        localStorage.clear();
        const cookies = document.cookie.split(';');
        for (let i = 0; i < cookies.length; i++) {
            const cookie = cookies[i];
            const eqPos = cookie.indexOf('=');
            const name = eqPos > -1 ? cookie.substr(0, eqPos).trim() : cookie.trim();
            document.cookie = name + '=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/';
        }

        modal.innerHTML = `
            <div class="modal-shell p-6 max-w-md w-full text-center">
                <h3 class="text-base font-bold text-[#f4f4f5] mb-2">本地缓存已清除</h3>
                <p class="text-sm text-[#a1a1aa]"><span id="countdown">2</span> 秒后自动刷新页面...</p>
            </div>`;

        let countdown = 2;
        const countdownElement = document.getElementById('countdown');
        const countdownInterval = setInterval(() => {
            countdown--;
            if (countdown >= 0 && countdownElement) {
                countdownElement.textContent = countdown;
            } else {
                clearInterval(countdownInterval);
                window.location.reload();
            }
        }, 1000);
    });

    modal.addEventListener('click', (e) => {
        if (e.target === modal) document.body.removeChild(modal);
    });
}

// 导入配置弹窗
function showImportBox(fun) {
    let modal = document.getElementById('showImportBoxModal');
    if (modal) {
        document.body.removeChild(modal);
    }

    modal = document.createElement('div');
    modal.id = 'showImportBoxModal';
    modal.className = 'fixed inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 z-50';

    modal.innerHTML = `
        <div class="modal-shell p-6 max-w-md w-full relative">
            <div class="flex justify-between items-center mb-4">
                <h3 class="text-base font-bold text-[#f4f4f5]">导入配置文件</h3>
                <button type="button" id="closeBoxModal" class="close-btn" aria-label="关闭">
                    <svg fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M6 18L18 6M6 6l12 12"></path></svg>
                </button>
            </div>
            <div id="dropZone" class="w-full py-8 px-4 bg-[#16161b] rounded-xl border border-dashed border-white/[0.16] hover:border-[#e11d48]/60 transition-colors text-center">
                <svg class="mx-auto w-9 h-9 text-[#a1a1aa] mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.6" d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"></path>
                </svg>
                <p class="text-sm text-[#e4e4e7] mb-4">将 JSON 配置文件拖放至此处，或选择导入方式</p>
                <div class="flex items-center justify-center gap-2.5">
                    <label class="btn-primary !py-1.5 !px-4 !text-xs cursor-pointer">
                        <input type="file" id="ChooseFile" accept=".json,application/json" hidden />
                        <span>选择本地文件</span>
                    </label>
                    <button type="button" onclick="importConfigFromUrl()" class="btn-secondary !py-1.5 !px-4 !text-xs">从 URL 导入</button>
                </div>
            </div>
        </div>`;

    document.body.appendChild(modal);

    document.getElementById('closeBoxModal').addEventListener('click', () => document.body.removeChild(modal));
    modal.addEventListener('click', (e) => {
        if (e.target === modal) document.body.removeChild(modal);
    });

    const dropZone = document.getElementById('dropZone');
    const fileInput = document.getElementById('ChooseFile');

    dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('border-[#e11d48]');
    });

    dropZone.addEventListener('dragleave', () => {
        dropZone.classList.remove('border-[#e11d48]');
    });

    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('border-[#e11d48]');
        if (e.dataTransfer.files && e.dataTransfer.files[0]) {
            fun(e.dataTransfer.files[0]);
            if (modal.parentNode) document.body.removeChild(modal);
        }
    });

    fileInput.addEventListener('change', () => {
        if (fileInput.files && fileInput.files[0]) {
            fun(fileInput.files[0]);
            if (modal.parentNode) document.body.removeChild(modal);
        }
    });
}
