// 站点访问识别码与管理员权限验证模块

function isValidSha256Hash(value) {
    return typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value) && !/^0+$/.test(value);
}

/**
 * 是否启用了全站登录识别码保护（PASSWORD）
 */
function isPasswordProtected() {
    const pwd = window.__ENV__ && window.__ENV__.PASSWORD;
    return isValidSha256Hash(pwd);
}

/**
 * 是否启用了管理员设置密码保护（ADMINPASSWORD）
 */
function isAdminPasswordProtected() {
    const adminPwd = window.__ENV__ && window.__ENV__.ADMINPASSWORD;
    return isValidSha256Hash(adminPwd);
}

/**
 * SHA-256 哈希计算（优先使用 Web Crypto API，兼容非安全上下文回退）
 */
async function sha256(message) {
    if (window.crypto && crypto.subtle && crypto.subtle.digest) {
        const msgBuffer = new TextEncoder().encode(message);
        const hashBuffer = await crypto.subtle.digest('SHA-256', msgBuffer);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
    }
    if (typeof window._jsSha256 === 'function') {
        return window._jsSha256(message);
    }
    throw new Error('No SHA-256 implementation available.');
}

/**
 * 验证用户输入的识别码是否正确
 */
async function verifyPassword(password, passwordType = 'PASSWORD') {
    try {
        if (!password) return false;
        const inputHash = (await sha256(password)).toLowerCase();

        if (passwordType === 'ADMINPASSWORD') {
            if (!isAdminPasswordProtected()) return true;
            const adminHash = window.__ENV__.ADMINPASSWORD.toLowerCase();
            if (inputHash === adminHash) {
                localStorage.setItem(PASSWORD_CONFIG.adminLocalStorageKey, JSON.stringify({
                    verified: true,
                    timestamp: Date.now(),
                    passwordHash: adminHash
                }));
                return true;
            }
            return false;
        }

        // 全站访问验证：匹配 PASSWORD，或当配置了 ADMINPASSWORD 时输入管理员密码亦可通行
        const siteProtected = isPasswordProtected();
        const adminProtected = isAdminPasswordProtected();
        if (!siteProtected) return true;

        const siteHash = window.__ENV__.PASSWORD.toLowerCase();
        const adminHash = adminProtected ? window.__ENV__.ADMINPASSWORD.toLowerCase() : '';

        const matchedSite = inputHash === siteHash;
        const matchedAdmin = adminProtected && inputHash === adminHash;

        if (matchedSite || matchedAdmin) {
            localStorage.setItem(PASSWORD_CONFIG.localStorageKey, JSON.stringify({
                verified: true,
                timestamp: Date.now(),
                passwordHash: siteHash
            }));
            if (matchedAdmin) {
                localStorage.setItem(PASSWORD_CONFIG.adminLocalStorageKey, JSON.stringify({
                    verified: true,
                    timestamp: Date.now(),
                    passwordHash: adminHash
                }));
            }
            return true;
        }
        return false;
    } catch (error) {
        console.error(`验证 ${passwordType} 识别码时出错:`, error);
        return false;
    }
}

/**
 * 检查本地验证凭证是否有效且与当前服务端哈希一致
 */
function isVerified(passwordType = 'PASSWORD') {
    try {
        if (passwordType === 'ADMINPASSWORD') {
            if (!isAdminPasswordProtected()) return true;
            const stored = localStorage.getItem(PASSWORD_CONFIG.adminLocalStorageKey);
            if (!stored) return false;
            const { verified, timestamp, passwordHash } = JSON.parse(stored);
            const currentHash = window.__ENV__.ADMINPASSWORD.toLowerCase();
            return Boolean(
                verified &&
                timestamp &&
                typeof passwordHash === 'string' &&
                passwordHash.toLowerCase() === currentHash &&
                Date.now() - timestamp < PASSWORD_CONFIG.verificationTTL
            );
        }

        if (!isPasswordProtected()) return true;

        const stored = localStorage.getItem(PASSWORD_CONFIG.localStorageKey);
        if (!stored) return false;

        const { verified, timestamp, passwordHash } = JSON.parse(stored);
        const currentHash = window.__ENV__.PASSWORD.toLowerCase();

        return Boolean(
            verified &&
            timestamp &&
            typeof passwordHash === 'string' &&
            passwordHash.toLowerCase() === currentHash &&
            Date.now() - timestamp < PASSWORD_CONFIG.verificationTTL
        );
    } catch (error) {
        console.error(`检查 ${passwordType} 验证状态时出错:`, error);
        return false;
    }
}

window.isPasswordProtected = isPasswordProtected;
window.isAdminPasswordProtected = isAdminPasswordProtected;
window.isPasswordVerified = () => isVerified('PASSWORD');
window.isAdminVerified = () => isVerified('ADMINPASSWORD');
window.verifyPassword = verifyPassword;

/**
 * 重置密码框为标准全站登录识别码模式
 */
function resetModalToSiteAuthMode() {
    const passwordModal = document.getElementById('passwordModal');
    if (!passwordModal) return;

    const isPlayerPage = window.location.pathname.includes('player');
    const titleEl = document.getElementById('passwordModalTitle') || passwordModal.querySelector('h2');
    const descEl = document.getElementById('passwordModalDesc') || passwordModal.querySelector('p');
    const inputEl = document.getElementById('passwordInput');
    const submitBtn = document.getElementById('passwordSubmitBtn');
    const formEl = document.getElementById('passwordForm');

    if (titleEl) titleEl.textContent = '访问身份验证';
    if (descEl) {
        descEl.textContent = isPlayerPage
            ? '当前站点已启用访问保护，请输入登录识别码继续观看。'
            : '当前站点已启用访问保护，请输入登录识别码继续浏览。';
    }
    if (inputEl) inputEl.placeholder = '请输入登录识别码';
    if (submitBtn) submitBtn.textContent = isPlayerPage ? '验证并播放' : '验证并进入';
    if (formEl) {
        formEl.onsubmit = function (e) {
            if (e) e.preventDefault();
            handlePasswordSubmit();
            return false;
        };
    }
}

/**
 * 显示登录识别码验证弹窗
 */
function showPasswordModal() {
    const passwordModal = document.getElementById('passwordModal');
    if (!passwordModal) return;

    resetModalToSiteAuthMode();
    hidePasswordError();

    if (isPasswordProtected() && !isVerified('PASSWORD')) {
        document.body.classList.add('auth-locked');
    }

    passwordModal.classList.remove('hidden');
    passwordModal.classList.add('flex');
    passwordModal.style.display = 'flex';

    setTimeout(() => {
        const passwordInput = document.getElementById('passwordInput');
        if (passwordInput) {
            passwordInput.focus();
        }
    }, 80);
}

/**
 * 隐藏密码验证弹窗
 */
function hidePasswordModal() {
    const passwordModal = document.getElementById('passwordModal');
    if (passwordModal) {
        passwordModal.classList.add('hidden');
        passwordModal.classList.remove('flex');
        passwordModal.style.display = 'none';
    }
    if (isVerified('PASSWORD')) {
        document.body.classList.remove('auth-locked');
    }
}

function showPasswordError() {
    const errorElement = document.getElementById('passwordError');
    if (errorElement) {
        errorElement.classList.remove('hidden');
    }
}

function hidePasswordError() {
    const errorElement = document.getElementById('passwordError');
    if (errorElement) {
        errorElement.classList.add('hidden');
    }
}

/**
 * 处理全站登录识别码提交
 */
async function handlePasswordSubmit() {
    const passwordInput = document.getElementById('passwordInput');
    const password = passwordInput ? passwordInput.value.trim() : '';
    if (await verifyPassword(password, 'PASSWORD')) {
        if (passwordInput) passwordInput.value = '';
        hidePasswordError();
        hidePasswordModal();
        document.dispatchEvent(new CustomEvent('passwordVerified'));
    } else {
        showPasswordError();
        if (passwordInput) {
            passwordInput.value = '';
            passwordInput.focus();
        }
    }
}

/**
 * 显示管理员权限验证弹窗（用于片源设置面板）
 */
function showAdminPasswordModal() {
    const passwordModal = document.getElementById('passwordModal');
    if (!passwordModal) return;

    hidePasswordError();
    const passwordInput = document.getElementById('passwordInput');
    if (passwordInput) {
        passwordInput.value = '';
        passwordInput.placeholder = '请输入管理员识别码';
    }

    const titleEl = document.getElementById('passwordModalTitle') || passwordModal.querySelector('h2');
    const descEl = document.getElementById('passwordModalDesc') || passwordModal.querySelector('p');
    const submitBtn = document.getElementById('passwordSubmitBtn');

    if (titleEl) titleEl.textContent = '管理员权限验证';
    if (descEl) descEl.textContent = '请输入管理员识别码以解锁片源与偏好设置。';
    if (submitBtn) submitBtn.textContent = '验证并打开设置';

    passwordModal.classList.remove('hidden');
    passwordModal.classList.add('flex');
    passwordModal.style.display = 'flex';

    const form = document.getElementById('passwordForm');
    if (form) {
        form.onsubmit = async function (e) {
            e.preventDefault();
            const inputVal = document.getElementById('passwordInput')?.value.trim() || '';
            if (await verifyPassword(inputVal, 'ADMINPASSWORD')) {
                if (passwordInput) passwordInput.value = '';
                hidePasswordError();
                hidePasswordModal();
                resetModalToSiteAuthMode();
                const settingsPanel = document.getElementById('settingsPanel');
                if (settingsPanel) {
                    settingsPanel.classList.add('show');
                    settingsPanel.setAttribute('aria-hidden', 'false');
                }
                if (typeof syncDrawerBackdrop === 'function') {
                    syncDrawerBackdrop();
                }
            } else {
                showPasswordError();
                if (passwordInput) {
                    passwordInput.value = '';
                    passwordInput.focus();
                }
            }
        };
    }

    setTimeout(() => {
        if (passwordInput) passwordInput.focus();
    }, 80);
}

/**
 * 初始化密码保护拦截
 */
function initPasswordProtection() {
    if (isPasswordProtected() && !isVerified('PASSWORD')) {
        document.body.classList.add('auth-locked');
        showPasswordModal();
    }

    // 当处于管理员验证弹窗（且已通过全站识别码）时支持点击遮罩或按 ESC 关闭管理员弹窗
    const passwordModal = document.getElementById('passwordModal');
    if (passwordModal && !passwordModal.dataset.boundClose) {
        passwordModal.dataset.boundClose = 'true';
        passwordModal.addEventListener('click', function (e) {
            if (e.target === passwordModal && isVerified('PASSWORD')) {
                hidePasswordModal();
                resetModalToSiteAuthMode();
            }
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && !passwordModal.classList.contains('hidden') && isVerified('PASSWORD')) {
                hidePasswordModal();
                resetModalToSiteAuthMode();
            }
        });
    }

    const settingsBtn = document.querySelector('[onclick="toggleSettings(event)"]');
    if (settingsBtn && !settingsBtn.dataset.boundAuth) {
        settingsBtn.dataset.boundAuth = 'true';
        settingsBtn.addEventListener('click', function (e) {
            if (isPasswordProtected() && !isVerified('PASSWORD')) {
                e.preventDefault();
                e.stopPropagation();
                showPasswordModal();
            }
        }, true);
    }
}

document.addEventListener('DOMContentLoaded', function () {
    initPasswordProtection();
});
