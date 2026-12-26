function normalizeSearchText(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase()
        .replace(/[\s\u200B-\u200D\uFEFF·・:：\-–—_()【】\[\]《》]+/g, '');
}

function filterSearchMatches(items, query) {
    const keyword = normalizeSearchText(query);
    if (!keyword) return [];

    const clean = typeof cleanMediaText === 'function' ? cleanMediaText : value => value;
    return items.filter(item => item && [
        item.vod_name, item.vod_sub, item.vod_en, item.vod_actor, item.vod_director
    ].some(value => normalizeSearchText(clean(value)).includes(keyword)));
}

async function searchByAPIAndKeyWord(apiId, query, maxPagesOverride) {
    try {
        if (!normalizeSearchText(query)) return [];

        const isCustom = apiId.startsWith('custom_');
        const source = isCustom ? getCustomApiInfo(apiId.slice(7)) : API_SITES[apiId];
        const apiBaseUrl = isCustom ? source?.url : source?.api;
        if (!apiBaseUrl) return [];
        
        const sanitizeSearchItem = (item) => {
            const cleanFn = typeof cleanMediaText === 'function' ? cleanMediaText : (v => String(v || '').trim());
            return {
                ...item,
                vod_name: cleanFn(item.vod_name || ''),
                type_name: cleanFn(item.type_name || ''),
                vod_remarks: cleanFn(item.vod_remarks || ''),
                vod_year: cleanFn(item.vod_year || ''),
                vod_area: cleanFn(item.vod_area || ''),
                vod_actor: cleanFn(item.vod_actor || ''),
                vod_director: cleanFn(item.vod_director || ''),
                vod_content: cleanFn(item.vod_content || '', { preserveLineBreaks: true }),
                vod_blurb: cleanFn(item.vod_blurb || '', { preserveLineBreaks: true }),
                source_name: source.name,
                source_code: apiId,
                api_url: isCustom ? apiBaseUrl : undefined
            };
        };

        const encodedQuery = encodeURIComponent(query);
        const fetchPage = async (page) => {
            const path = page === 1
                ? API_CONFIG.search.path + encodedQuery
                : API_CONFIG.search.pagePath.replace('{query}', encodedQuery).replace('{page}', page);
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 8000);
            try {
                const response = await fetch(PROXY_URL + encodeURIComponent(apiBaseUrl + path), {
                    headers: API_CONFIG.search.headers,
                    signal: controller.signal
                });
                if (!response.ok) return null;
                const data = await response.json();
                if (!Array.isArray(data?.list)) return null;
                return {
                    pageCount: Number(data.pagecount) || 1,
                    // 片源可能忽略 wd 并返回最新影片，每页均须验证关键词。
                    items: filterSearchMatches(data.list, query).map(sanitizeSearchItem)
                };
            } catch (error) {
                console.warn(`API ${apiId} 第${page}页搜索失败:`, error);
                return null;
            } finally {
                clearTimeout(timeoutId);
            }
        };

        const firstPage = await fetchPage(1);
        if (!firstPage) return [];

        const maxPagesLimit = (typeof maxPagesOverride === 'number' && maxPagesOverride >= 1)
            ? maxPagesOverride
            : API_CONFIG.search.maxPages;
        const pages = [firstPage];
        const requests = [];
        const lastPage = Math.min(firstPage.pageCount, maxPagesLimit);
        for (let page = 2; page <= lastPage; page++) {
            requests.push(fetchPage(page));
        }
        pages.push(...await Promise.all(requests));
        return pages.flatMap(page => page?.items ?? []);
    } catch (error) {
        console.warn(`API ${apiId} 搜索失败:`, error);
        return [];
    }
}
