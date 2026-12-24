var ZoteroYunpanSyncPane = (function () {
  var initialized = false;

  function element(id) { return document.getElementById(id); }
  function setText(id, value) {
    var node = element(id);
    if (!node) return;
    var text = String(value || '');
    node.textContent = text;
  }
  function setHidden(id, hidden) {
    var node = element(id);
    if (node) node.hidden = !!hidden;
  }
  function setDisabled(id, disabled) {
    var node = element(id);
    if (node) node.disabled = !!disabled;
  }
  function formatBytes(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var unit = 0;
    var result = value;
    while (result >= 1024 && unit < units.length - 1) {
      result /= 1024;
      unit++;
    }
    return Number(result.toFixed(unit === 0 ? 0 : 2)) + ' ' + units[unit];
  }
  function uploadLimitLabel() {
    var value = Zotero.YunpanSync.getMaxUploadBytes
      ? Zotero.YunpanSync.getMaxUploadBytes() : 300 * 1024 * 1024;
    var megabytes = value / (1024 * 1024);
    var display = Number.isInteger(megabytes) ? megabytes : Number(megabytes.toFixed(2));
    return '单文件（含上传包）大小上限为 ' + display + ' MB，超过上限将无法上传。';
  }
  function membershipLabel(profile) {
    if (!profile) return '未获取';
    if (profile.packageId === '8') return '免费会员';
    if (profile.expiresAt !== undefined && profile.expiresAt <= Date.now()) return '会员已过期';
    return profile.isVip ? (profile.vipLabel || '会员') : '普通用户';
  }
  function storageLabel(profile) {
    if (!profile) return '未获取';
    // Match the Obsidian plugin: use personal quota first, then enterprise
    // quota when the personal fields are absent.
    var usedBytes = profile.usedBytes !== undefined ? profile.usedBytes : profile.enterpriseUsedBytes;
    var totalBytes = profile.totalBytes !== undefined ? profile.totalBytes : profile.enterpriseTotalBytes;
    var used = formatBytes(usedBytes);
    var total = formatBytes(totalBytes);
    if (used && total) return used + ' / ' + total;
    return used || total || '未获取';
  }
  function setBusy(busy) {
    ['zotero-yunpan-sync-login', 'zotero-yunpan-sync-refresh-account', 'zotero-yunpan-sync-logout', 'zotero-yunpan-sync-copy-url', 'zotero-yunpan-sync-copy-user', 'zotero-yunpan-sync-official', 'zotero-yunpan-sync-feedback', 'zotero-yunpan-sync-group-chat', 'zotero-yunpan-sync-set-password'].forEach(function (id) {
      var node = element(id);
      if (node) node.disabled = !!busy;
    });
    setDisabled('zotero-yunpan-sync-cancel-login', false);
  }
  function clearOperationMessage() {
    setText('zotero-yunpan-sync-operation', '');
    setHidden('zotero-yunpan-sync-operation', true);
  }

  function render() {
    if (!Zotero.YunpanSync) return;
    var session = Zotero.YunpanSync.getSessionInfo();
    setText('zotero-yunpan-sync-file-limit', uploadLimitLabel());
    var settings = Zotero.YunpanSync.getWebdavSettings();
    setHidden('zotero-yunpan-sync-login', !!session);
    setHidden('zotero-yunpan-sync-cancel-login', true);
    setHidden('zotero-yunpan-sync-refresh-account', !session);
    setHidden('zotero-yunpan-sync-logout', !session);
    setHidden('zotero-yunpan-sync-account-section', !session);
    var profile = session ? Zotero.YunpanSync.getAccountProfile() : null;
    var profileError = session && Zotero.YunpanSync.getAccountProfileError
      ? Zotero.YunpanSync.getAccountProfileError() : null;
    var userName = profile && profile.userName ? profile.userName : '';
    var mobile = profile && profile.mobile ? profile.mobile : '';
    var accountIdentity = userName && mobile
      ? userName + ' (' + mobile + ')'
      : userName;
    setText('zotero-yunpan-sync-account', session
      ? '用户名：' + (accountIdentity || '未获取')
      : '用户名：未获取');
    setText('zotero-yunpan-sync-membership', '会员：' + membershipLabel(profile));
    setText('zotero-yunpan-sync-storage', '存储空间：' + storageLabel(profile));
    setText('zotero-yunpan-sync-profile-error', profileError || '');
    setHidden('zotero-yunpan-sync-profile-error', !profileError);
    setText('zotero-yunpan-sync-webdav-url', settings.url
      ? '地址：' + settings.url
      : '地址：尚未配置');
    // Only expose the username returned by User.getUserDetail. A stale Zotero
    // sync preference must not be shown as the current cloud account.
    setText('zotero-yunpan-sync-webdav-user', session && userName
      ? '用户名：' + userName
      : session ? '用户名：未获取' : '用户名：登录后显示');
    setDisabled('zotero-yunpan-sync-copy-url', !settings.url);
    setDisabled('zotero-yunpan-sync-copy-user', !(session && userName));
  }

  function showError(error) {
    // Transient failures must not discard the OAuthCode needed for renewal.
    // Authentication code expiry is handled by the session layer.
    clearOperationMessage();
    if (Zotero.YunpanSync.getSessionInfo()) {
      var message = error && error.webdavUserNameUnavailable
        ? error.message : '账户信息刷新失败，请稍后重试';
      setText('zotero-yunpan-sync-operation', message);
      setHidden('zotero-yunpan-sync-operation', false);
    }
    render();
  }

  async function login() {
    setBusy(true);
    setHidden('zotero-yunpan-sync-login', true);
    setHidden('zotero-yunpan-sync-cancel-login', false);
    clearOperationMessage();
    try {
      var result = await Zotero.YunpanSync.loginAndSave(window);
      if (result && result.webdavSaved === false) {
        setText('zotero-yunpan-sync-operation', '已完成登录，未写入 WebDAV 配置');
        setHidden('zotero-yunpan-sync-operation', false);
      }
      render();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
      render();
    }
  }

  function cancelLogin() {
    Zotero.YunpanSync.clearSession();
    clearOperationMessage();
    render();
  }

  async function refreshAccount() {
    setBusy(true);
    clearOperationMessage();
    try {
      await Zotero.YunpanSync.refreshAccountProfile();
      render();
    } catch (error) {
      setText('zotero-yunpan-sync-operation', '账户信息刷新失败，请稍后重试');
      setHidden('zotero-yunpan-sync-operation', false);
      render();
    } finally {
      setBusy(false);
      render();
    }
  }

  async function refresh() {
    setBusy(true);
    clearOperationMessage();
    try {
      await Zotero.YunpanSync.refreshIdentity();
      render();
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
      render();
    }
  }

  function logout() {
    Zotero.YunpanSync.clearSession();
    clearOperationMessage();
    render();
  }

  function openOfficialSite() {
    Zotero.YunpanSync.openOfficialSite();
  }

  function openFeedback() {
    Zotero.YunpanSync.openFeedback();
  }

  function openGroupChat() {
    Zotero.YunpanSync.openGroupChat();
  }

  function openPasswordSettings() {
    Zotero.YunpanSync.openPasswordSettings();
  }

  function copyValue(value, label) {
    if (!value) return;
    Zotero.YunpanSync.copy(value);
    setText('zotero-yunpan-sync-operation', label + '已复制');
    setHidden('zotero-yunpan-sync-operation', false);
  }

  function copyUrl() {
    var settings = Zotero.YunpanSync.getWebdavSettings();
    copyValue(settings.url, 'WebDAV 地址');
  }

  function copyUser() {
    if (!Zotero.YunpanSync.getSessionInfo()) return;
    var profile = Zotero.YunpanSync.getAccountProfile();
    if (profile) copyValue(profile.userName, 'WebDAV 用户名');
  }

  function bindCommand(id, handler) {
    var node = element(id);
    if (!node || !node.addEventListener || node.__zoteroYunpanBound) return;
    node.addEventListener('command', handler, false);
    node.__zoteroYunpanBound = true;
  }

  function bindEvents() {
    bindCommand('zotero-yunpan-sync-login', login);
    bindCommand('zotero-yunpan-sync-cancel-login', cancelLogin);
    bindCommand('zotero-yunpan-sync-refresh-account', refreshAccount);
    bindCommand('zotero-yunpan-sync-logout', logout);
    bindCommand('zotero-yunpan-sync-copy-url', copyUrl);
    bindCommand('zotero-yunpan-sync-copy-user', copyUser);
    bindCommand('zotero-yunpan-sync-official', openOfficialSite);
    bindCommand('zotero-yunpan-sync-feedback', openFeedback);
    bindCommand('zotero-yunpan-sync-group-chat', openGroupChat);
    bindCommand('zotero-yunpan-sync-set-password', openPasswordSettings);
  }

  function init() {
    if (initialized) return;
    if (!Zotero.YunpanSync) {
      setTimeout(init, 50);
      return;
    }
    initialized = true;
    bindEvents();
    render();
    if (Zotero.YunpanSync.getSessionInfo()) refresh();
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('load', init, false);
    setTimeout(init, 0);
  }

  return {
    init: init,
    login: login,
    refresh: refresh,
    logout: logout
  };
})();
