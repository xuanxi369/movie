// 首页声明弹窗与直达检索 URL 解析
document.addEventListener('DOMContentLoaded', function () {
    const hasSeenDisclaimer = localStorage.getItem('hasSeenDisclaimer');
    if (!hasSeenDisclaimer) {
        const disclaimerModal = document.getElementById('disclaimerModal');
        if (disclaimerModal) {
            disclaimerModal.style.display = 'flex';
        }
        const acceptBtn = document.getElementById('acceptDisclaimerBtn');
        if (acceptBtn) {
            acceptBtn.addEventListener('click', function () {
                localStorage.setItem('hasSeenDisclaimer', 'true');
                if (disclaimerModal) disclaimerModal.style.display = 'none';
            });
        }
    }

    if (window.location.pathname.startsWith('/watch')) {
        return;
    }

    // 处理路径格式 /s=keyword
    const path = window.location.pathname;
    const searchPrefix = '/s=';
    if (path.startsWith(searchPrefix)) {
        const keyword = decodeURIComponent(path.substring(searchPrefix.length));
        if (keyword) {
            document.getElementById('searchInput').value = keyword;
            toggleClearButton();
            setTimeout(() => {
                search();
                try {
                    window.history.replaceState(
                        { search: keyword },
                        `搜索: ${keyword} - IIEAO 开源观影`,
                        window.location.href
                    );
                } catch (e) {}
            }, 250);
        }
        return;
    }

    // 处理查询参数格式 ?s=keyword
    const urlParams = new URLSearchParams(window.location.search);
    const searchQuery = urlParams.get('s');
    if (searchQuery) {
        document.getElementById('searchInput').value = searchQuery;
        toggleClearButton();
        setTimeout(() => {
            search();
            try {
                window.history.replaceState(
                    { search: searchQuery },
                    `搜索: ${searchQuery} - IIEAO 开源观影`,
                    `/s=${encodeURIComponent(searchQuery)}`
                );
            } catch (e) {}
        }, 250);
    }
});
