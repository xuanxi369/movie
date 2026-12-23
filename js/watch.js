// 中转页参数透传与鉴权前置分流
window.addEventListener('DOMContentLoaded', function () {
    const currentParams = new URLSearchParams(window.location.search);
    const playerUrlObj = new URL('player.html', window.location.origin);

    currentParams.forEach((value, key) => {
        playerUrlObj.searchParams.set(key, value);
    });

    const referrer = document.referrer;
    const backUrl = currentParams.get('back');

    let returnUrl = '/';
    if (backUrl) {
        try {
            returnUrl = decodeURIComponent(backUrl);
        } catch (e) {
            returnUrl = backUrl;
        }
    } else if (referrer && referrer.trim() !== '') {
        returnUrl = referrer;
    }

    if (!playerUrlObj.searchParams.has('returnUrl')) {
        playerUrlObj.searchParams.set('returnUrl', encodeURIComponent(returnUrl));
    }

    const finalPlayerUrl = playerUrlObj.toString();
    const manualRedirect = document.getElementById('manual-redirect');
    if (manualRedirect) {
        manualRedirect.href = finalPlayerUrl;
    }

    // 若当前站点启用了登录识别码且访问者尚未验证，不写入本地状态，立即送往播放页弹窗鉴权
    if (typeof window.isPasswordProtected === 'function' &&
        typeof window.isPasswordVerified === 'function' &&
        window.isPasswordProtected() &&
        !window.isPasswordVerified()) {
        window.location.replace(finalPlayerUrl);
        return;
    }

    try {
        localStorage.setItem('lastPageUrl', returnUrl);
        if (returnUrl.includes('/s=') || returnUrl.includes('?s=')) {
            localStorage.setItem('cameFromSearch', 'true');
            localStorage.setItem('searchPageUrl', returnUrl);
        }
    } catch (e) {}

    setTimeout(() => {
        window.location.replace(finalPlayerUrl);
    }, 180);
});
