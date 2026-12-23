async function searchByAPIAndKeyWord(apiId, query, maxPagesOverride) {
    try {
        let apiUrl, apiName, apiBaseUrl;
        
        // 处理自定义API
        if (apiId.startsWith('custom_')) {
            const customIndex = apiId.replace('custom_', '');
            const customApi = getCustomApiInfo(customIndex);
            if (!customApi) return [];
            
            apiBaseUrl = customApi.url;
            apiUrl = apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
            apiName = customApi.name;
        } else {
            // 内置API
            if (!API_SITES[apiId]) return [];
            apiBaseUrl = API_SITES[apiId].api;
            apiUrl = apiBaseUrl + API_CONFIG.search.path + encodeURIComponent(query);
            apiName = API_SITES[apiId].name;
        }
        
        // 添加超时处理
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        
        const response = await fetch(PROXY_URL + encodeURIComponent(apiUrl), {
            headers: API_CONFIG.search.headers,
            signal: controller.signal
        });
        
        clearTimeout(timeoutId);
        
        if (!response.ok) {
            return [];
        }
        
        const data = await response.json();
        
        if (!data || !data.list || !Array.isArray(data.list) || data.list.length === 0) {
            return [];
        }
        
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
                source_name: apiName,
                source_code: apiId,
                api_url: apiId.startsWith('custom_') ? getCustomApiInfo(apiId.replace('custom_', ''))?.url : undefined
            };
        };

        // 处理第一页结果
        const results = data.list.map(sanitizeSearchItem);
        
        // 获取总页数
        const pageCount = data.pagecount || 1;
        const maxPagesLimit = (typeof maxPagesOverride === 'number' && maxPagesOverride >= 1)
            ? maxPagesOverride
            : API_CONFIG.search.maxPages;
        // 确定需要获取的额外页数 (最多获取maxPagesLimit页)
        const pagesToFetch = Math.min(pageCount - 1, maxPagesLimit - 1);
        
        // 如果有额外页数，获取更多页的结果
        if (pagesToFetch > 0) {
            const additionalPagePromises = [];
            
            for (let page = 2; page <= pagesToFetch + 1; page++) {
                // 构建分页URL
                const pageUrl = apiBaseUrl + API_CONFIG.search.pagePath
                    .replace('{query}', encodeURIComponent(query))
                    .replace('{page}', page);
                
                // 创建获取额外页的Promise
                const pagePromise = (async () => {
                    try {
                        const pageController = new AbortController();
                        const pageTimeoutId = setTimeout(() => pageController.abort(), 8000);
                        
                        const pageResponse = await fetch(PROXY_URL + encodeURIComponent(pageUrl), {
                            headers: API_CONFIG.search.headers,
                            signal: pageController.signal
                        });
                        
                        clearTimeout(pageTimeoutId);
                        
                        if (!pageResponse.ok) return [];
                        
                        const pageData = await pageResponse.json();
                        
                        if (!pageData || !pageData.list || !Array.isArray(pageData.list)) return [];
                        
                        // 处理当前页结果
                        return pageData.list.map(sanitizeSearchItem);
                    } catch (error) {
                        console.warn(`API ${apiId} 第${page}页搜索失败:`, error);
                        return [];
                    }
                })();
                
                additionalPagePromises.push(pagePromise);
            }
            
            // 等待所有额外页的结果
            const additionalResults = await Promise.all(additionalPagePromises);
            
            // 合并所有页的结果
            additionalResults.forEach(pageResults => {
                if (pageResults.length > 0) {
                    results.push(...pageResults);
                }
            });
        }
        
        return results;
    } catch (error) {
        console.warn(`API ${apiId} 搜索失败:`, error);
        return [];
    }
}