var Cc = Components.classes;
var Ci = Components.interfaces;
var ZoteroYunpanSync = (function () {
  var config = {};
  try {
    Services.scriptloader.loadSubScript('chrome://zotero-yunpan-sync/content/config.js', config);
  } catch (e) {
    config = { ZoteroYunpanConfig: {} };
  }
  var settings = config.ZoteroYunpanConfig || {};
  var menuItems = [];
  var preferencePaneId = null;
  var oauthProtocol = null;
  var oauthRedirectUri = 'zotero://yunpan-sync';
  var pendingOAuth = null;
  var DEFAULT_MAX_UPLOAD_BYTES = 300 * 1024 * 1024;
  var maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES;
  var uploadLimitHook = null;
  var accountProfile = null;
  var accountProfileError = null;
  var sessionEpoch = 0;
  var pendingSessionRefresh = null;

  function isCloudDriveUpload(request) {
    var controller = request && request.engine && request.engine.controller;
    if (!controller || controller.mode !== 'webdav') return false;
    try {
      var expected = new URL(settings.webdavUrl);
      var target = controller.rootURI
        ? controller.rootURI.spec
        : Zotero.Prefs.get('sync.storage.url');
      var actual = new URL(target);
      var expectedPath = expected.pathname.replace(/\/+$/, '');
      var actualPath = actual.pathname.replace(/\/+$/, '');
      return actual.origin === expected.origin &&
        (actualPath === expectedPath || actualPath === expectedPath + '/zotero');
    } catch (e) {
      return false;
    }
  }

  function uploadFileSize(file) {
    var size = file.fileSize;
    if (!Number.isFinite(size) || size < 0) throw new Error('无法读取附件大小，请检查文件后重试。');
    return size;
  }

  function uploadLimitError(filename) {
    var limitMb = maxUploadBytes / (1024 * 1024);
    var displayMb = Number.isInteger(limitMb) ? limitMb : Number(limitMb.toFixed(2));
    return '360AI 云盘单文件最大支持 ' + displayMb + 'MB，「' + filename + '」已超出限制。您可以压缩文件重新上传，若要删除该文件，请前往回收站永久删除后再操作。';
  }

  function debug(message) {
    if (typeof Zotero !== 'undefined' && Zotero.debug) Zotero.debug('zotero-yunpan-sync ' + message);
  }

  function normalizeMaxUploadBytes(value) {
    var number;
    if (typeof value === 'number') {
      if (!Number.isSafeInteger(value) || value < 0) return undefined;
      return value;
    }
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return undefined;
    number = Number(value);
    return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
  }

  function updateMaxUploadBytes(identity) {
    var normalized = normalizeMaxUploadBytes(identity && identity.max_file_bytes);
    if (normalized === undefined) {
      maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES;
      debug('WebDAV max_file_bytes missing or invalid; using 300 MiB default');
      return maxUploadBytes;
    }
    maxUploadBytes = normalized;
    return maxUploadBytes;
  }


  function installUploadLimit() {
    if (uploadLimitHook) return;
    var utilities = Zotero.Sync && Zotero.Sync.Storage && Zotero.Sync.Storage.Utilities;
    if (!utilities || typeof utilities.createUploadFile !== 'function') return;
    var hook = { active: true, utilities: utilities, original: utilities.createUploadFile };
    hook.wrapper = async function (request) {
      if (!hook.active || !isCloudDriveUpload(request)) return hook.original.apply(this, arguments);
      var item = utilities.getItemFromRequest(request);
      var path = await item.getFilePathAsync();
      if (hook.active && path && uploadFileSize(Zotero.File.pathToFile(path)) > maxUploadBytes) {
        throw new Error(uploadLimitError(item.attachmentFilename));
      }
      var created = await hook.original.apply(this, arguments);
      if (!created || !hook.active) return created;
      // Zotero uploads a ZIP, including snapshot resources. Check the actual
      // payload before WebDAV deletes metadata or starts its PUT request.
      var archive = Zotero.getTempDirectory();
      archive.append(item.key + '.zip');
      if (uploadFileSize(archive) > maxUploadBytes) {
        try { archive.remove(false); } catch (e) {}
        throw new Error(uploadLimitError(item.attachmentFilename));
      }
      return created;
    };
    utilities.createUploadFile = hook.wrapper;
    uploadLimitHook = hook;
  }

  function uninstallUploadLimit() {
    var hook = uploadLimitHook;
    if (!hook) return;
    hook.active = false;
    if (hook.utilities.createUploadFile === hook.wrapper) hook.utilities.createUploadFile = hook.original;
    uploadLimitHook = null;
  }

  function randomBytes(size) {
    var bytes = new Uint8Array(size);
    crypto.getRandomValues(bytes);
    return bytes;
  }

  function base64Url(bytes) {
    var text = '';
    for (var i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  async function sha256Base64Url(value) {
    var digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return base64Url(new Uint8Array(digest));
  }

  function request(method, url, options) {
    options = options || {};
    return Zotero.HTTP.request(method, url, {
      body: options.body,
      headers: options.headers || {},
      responseType: options.responseType || 'text',
      timeout: options.timeout || 15000,
      successCodes: options.successCodes || [200, 201, 204]
    });
  }

  // Zotero.HTTP.request rejects non-2xx responses unless they are listed in
  // successCodes. OpenAPI still returns a useful JSON envelope for many of
  // those responses, so keep the body available for safe diagnostics.
  var openApiResponseCodes = [200, 201, 204, 400, 401, 403, 404, 408, 409, 429, 500, 502, 503, 504];

  function responseJson(response) {
    var value = response.responseText || response.response || response;
    if (typeof value === 'string') value = JSON.parse(value);
    if (!value || typeof value !== 'object') throw new Error('服务未返回有效 JSON');
    return value;
  }

  // OpenAPI deployments have returned errno as both 0 and "0". Keep the
  // envelope handling compatible with the Obsidian client.
  function numericErrno(value) {
    if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
    if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) return Number(value);
    return undefined;
  }

  function sessionKey() { return 'extensions.zotero-yunpan-sync.oauth-session'; }

  function readSession() {
    var value = Zotero.Prefs.get(sessionKey());
    if (!value) return null;
    try {
      var session = JSON.parse(value);
      if (!session.access_token || !session.qid) return null;
      return session;
    } catch (e) {
      return null;
    }
  }

  function saveSession(session) {
    if (!session || !session.access_token || !session.qid) return;
    Zotero.Prefs.set(sessionKey(), JSON.stringify(session));
  }

  function clearSession() {
    sessionEpoch++;
    pendingSessionRefresh = null;
    cancelPendingOAuth('OAuth 授权已取消');
    accountProfile = null;
    accountProfileError = null;
    maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES;
    Zotero.Prefs.clear(sessionKey());
  }

  function getSessionInfo() {
    var session = readSession();
    if (!session) return null;
    return { qid: String(session.qid), expires_at: Number(session.expires_at || 0) };
  }

  function getAccountProfile() {
    if (!readSession() || !accountProfile) return null;
    return Object.assign({}, accountProfile);
  }

  function getAccountProfileError() {
    if (!readSession()) return null;
    return accountProfileError;
  }

  function phpEncode(value) {
    return encodeURIComponent(String(value)).replace(/%20/g, '+').replace(/[!'()*~]/g, function (c) {
      return '%' + c.charCodeAt(0).toString(16).toUpperCase();
    });
  }

  function md5(value) {
    // TextEncoder is already required by the PKCE SHA-256 path above and is
    // available in supported Zotero versions. The old
    // nsIScriptableUnicodeConverter.convertToByteArray API is not available
    // in the native Zotero runtime.
    var data = new TextEncoder().encode(String(value));
    var hash = Cc['@mozilla.org/security/hash;1'].createInstance(Ci.nsICryptoHash);
    hash.init(hash.MD5);
    hash.update(data, data.length);
    var binary = hash.finish(false);
    var result = '';
    for (var i = 0; i < binary.length; i++) result += ('0' + binary.charCodeAt(i).toString(16)).slice(-2);
    return result;
  }

  function sign(params) {
    var keys = Object.keys(params).sort();
    var text = keys.map(function (key) { return key + '=' + phpEncode(params[key]); }).join('&');
    return md5(text + settings.openApiSigningSecret);
  }

  function trustedOAuthEndpoint(value, issuer, fallbackPath) {
    var candidate = value;
    if (typeof candidate !== 'string' || !candidate) candidate = issuer + fallbackPath;
    var url;
    try { url = new URL(candidate); } catch (e) { throw new Error('OAuth 服务返回了无效地址'); }
    var issuerUrl = new URL(issuer);
    if (url.origin !== issuerUrl.origin || url.username || url.password || url.hash) {
      throw new Error('OAuth 服务返回了不受信任的地址');
    }
    return url.toString();
  }

  function cancelPendingOAuth(message) {
    var pending = pendingOAuth;
    if (!pending) return;
    pendingOAuth = null;
    clearTimeout(pending.timer);
    pending.rejectCancellation(new Error(message));
  }

  // Every asynchronous boundary races cancellation, so late HTTP responses
  // cannot reopen the browser or save credentials after timeout/unload/logout.
  async function oauthStep(pending, operation) {
    var value = await Promise.race([operation, pending.cancellation]);
    if (pendingOAuth !== pending) throw new Error('OAuth 授权已取消');
    return value;
  }

  async function authorize() {
    if (pendingOAuth) throw new Error('OAuth 登录正在进行中');
    if (!registerOAuthProtocol()) throw new Error('Zotero 回调协议不可用，请重启 Zotero 后重试');
    sessionEpoch++;
    pendingSessionRefresh = null;
    accountProfile = null;
    accountProfileError = null;
    maxUploadBytes = DEFAULT_MAX_UPLOAD_BYTES;
    var pending = {
      state: base64Url(randomBytes(24)),
      verifier: base64Url(randomBytes(32)),
      issuer: settings.oauthIssuer,
      clientId: null,
      expiresAt: Date.now() + 180000,
      waiting: false
    };
    var callback = new Promise(function (resolve) { pending.resolveCallback = resolve; });
    pending.cancellation = new Promise(function (resolve, reject) { pending.rejectCancellation = reject; });
    pendingOAuth = pending;
    pending.timer = setTimeout(function () {
      if (pendingOAuth === pending) cancelPendingOAuth('等待 OAuth 授权超时');
    }, 180000);
    try {
      var issuer = pending.issuer;
      var metadataUrl = new URL('/.well-known/oauth-authorization-server', issuer).toString();
      var metadata = responseJson(await oauthStep(pending, request('GET', metadataUrl)));
      var authorizationEndpoint = trustedOAuthEndpoint(metadata.authorization_endpoint, issuer, '/authorize');
      var registrationEndpoint = trustedOAuthEndpoint(metadata.registration_endpoint, issuer, '/register');
      var registered = responseJson(await oauthStep(pending, request('POST', registrationEndpoint, {
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          client_name: 'Zotero 360AI云盘',
          redirect_uris: [oauthRedirectUri],
          response_types: ['code'],
          grant_types: ['authorization_code'],
          token_endpoint_auth_method: 'none'
        })
      })));
      if (typeof registered.client_id !== 'string' || !registered.client_id) throw new Error('OAuth 客户端注册失败');
      pending.clientId = registered.client_id;
      var authorization = new URL(authorizationEndpoint);
      authorization.searchParams.set('client_id', pending.clientId);
      authorization.searchParams.set('redirect_uri', oauthRedirectUri);
      authorization.searchParams.set('response_type', 'code');
      authorization.searchParams.set('login_surface', 'desktop');
      authorization.searchParams.set('src', 'zotero');
      authorization.searchParams.set('completion_mode', 'page');
      authorization.searchParams.set('state', pending.state);
      authorization.searchParams.set('code_challenge', await oauthStep(pending, sha256Base64Url(pending.verifier)));
      authorization.searchParams.set('code_challenge_method', 'S256');
      authorization.searchParams.set('scope', 'cloud:read cloud:write');
      // Install pending state before launching: the OS may deliver immediately.
      pending.waiting = true;
      Zotero.launchURL(authorization.toString());
      var params = await oauthStep(pending, callback);
      if (params.error) throw new Error('OAuth 授权被取消');
      if (!params.code) throw new Error('OAuth 回调缺少授权码');
      var exchanged = responseJson(await oauthStep(pending, request('POST', trustedOAuthEndpoint(issuer + '/oauth/360/exchange', issuer, '/oauth/360/exchange'), {
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: pending.clientId,
          code: params.code,
          redirect_uri: oauthRedirectUri,
          code_verifier: pending.verifier
        }).toString()
      })));
      var oauthCode = exchanged.oauth_code;
      if (!oauthCode) throw new Error('OAuth 授权已失效');
      var session = await exchangeOAuthCode(oauthCode, pending);
      var identity = await requestLoginInfo(session, pending);
      saveSession(session);
      await refreshAccountProfile(session, pending);
      saveSession(session);
      identity.oauth_session = session;
      return identity;
    } finally {
      clearTimeout(pending.timer);
      if (pendingOAuth === pending) pendingOAuth = null;
    }
  }

  function parseOAuthCallbackUri(uri) {
    // Windows may deliver a registered custom-scheme URI with a trailing
    // slash after handing it through the shell. The OAuth server still uses
    // the exact registered redirect URI, so accept only that harmless path
    // normalization and keep authority/path validation strict.
    var spec = typeof uri === 'string' ? uri : uri && uri.spec;
    if (!spec || typeof spec !== 'string') return null;
    var parsed;
    try { parsed = new URL(spec); } catch (e) { return null; }
    if (String(parsed.protocol).toLowerCase() !== 'zotero:' ||
        String(parsed.hostname).toLowerCase() !== 'yunpan-sync' ||
        parsed.username || parsed.password || parsed.port || parsed.hash ||
        (parsed.pathname !== '' && parsed.pathname !== '/')) return null;
    var params = Object.create(null);
    try {
      for (var entry of parsed.searchParams.entries()) {
        var key = entry[0];
        if (Object.prototype.hasOwnProperty.call(params, key)) return null;
        params[key] = entry[1];
      }
    } catch (e) {
      return null;
    }
    return params;
  }

  function receiveOAuthCallback(uri) {
    var pending = pendingOAuth;
    if (!pending || !pending.waiting) return;
    try {
      var params = parseOAuthCallbackUri(uri);
      if (!params || !params.state || params.state !== pending.state) return;
      if (Date.now() >= pending.expiresAt) return cancelPendingOAuth('等待 OAuth 授权超时');
      pending.waiting = false;
      clearTimeout(pending.timer);
      focusZoteroWindow();
      pending.resolveCallback(params);
    } catch (e) {
      // Malformed or unrelated callbacks must not consume the current login.
    }
  }

  function focusZoteroWindow() {
    var win = Services.wm.getMostRecentWindow('navigator:browser') || Services.wm.getMostRecentWindow('zotero:main');
    if (win && win.focus) {
      try { win.focus(); } catch (e) {}
    }
  }

  function registerOAuthProtocol() {
    if (oauthProtocol) return oauthProtocol.extensions[oauthProtocol.uri] === oauthProtocol.value;
    try {
      var handler = Services.io.getProtocolHandler('zotero');
      var extensions = handler.wrappedJSObject && handler.wrappedJSObject._extensions;
      if (!extensions) return false;
      var uri = oauthRedirectUri;
      var protocol = {
        noContent: true,
        doAction: receiveOAuthCallback,
        newChannel: receiveOAuthCallback
      };
      if (extensions[uri]) return false;
      extensions[uri] = protocol;
      if (extensions[uri] !== protocol) return false;
      oauthProtocol = { uri: uri, value: protocol, extensions: extensions };
      return true;
    } catch (e) {
      if (typeof Zotero !== 'undefined' && Zotero.debug) Zotero.debug('zotero-yunpan-sync protocol registration failed');
      return false;
    }
  }

  function unregisterOAuthProtocol() {
    if (!oauthProtocol) return;
    try {
      if (oauthProtocol.extensions[oauthProtocol.uri] === oauthProtocol.value) {
        delete oauthProtocol.extensions[oauthProtocol.uri];
      }
    } catch (e) {}
    oauthProtocol = null;
  }


  function reloginRequired() {
    var error = new Error('OAuth 授权已失效，请重新登录');
    error.reloginRequired = true;
    return error;
  }

  function accessTokenExpiresAt(value) {
    var expiry = Number(value);
    if (!Number.isFinite(expiry) || expiry <= 0) return Date.now() + 3600000;
    // OpenAPI returns a Unix timestamp; also accept millisecond timestamps
    // and the relative TTL used by earlier deployments.
    if (expiry > 1000000000000) return expiry;
    if (expiry > 1000000000) return expiry * 1000;
    return Date.now() + expiry * 1000;
  }

  async function exchangeOAuthCode(oauthCode, pending) {
    var url = new URL(settings.openApiUrl);
    var params = {
      method: 'Oauth.getAccessTokenByOauthCode', oauth_code: oauthCode,
      client_env: settings.clientEnv, client_src: settings.clientSrc,
      grant_type: 'authorization_code', sub_channel: ''
    };
    Object.keys(params).forEach(function (key) { url.searchParams.set(key, params[key]); });
    var operation = request('GET', url.toString(), {
      headers: { Accept: 'application/json' }, successCodes: openApiResponseCodes
    });
    var response;
    try {
      response = await (pending ? oauthStep(pending, operation) : operation);
    } catch (error) {
      if (pending && pendingOAuth !== pending) throw new Error('OAuth 授权已取消');
      throw new Error('云盘授权刷新失败，请稍后重试');
    }
    var token = responseJson(response);
    if (numericErrno(token.errno) === 311) throw reloginRequired();
    var status = responseStatus(response);
    if ((status && (status < 200 || status >= 300)) || numericErrno(token.errno) !== 0 ||
        !token.data || !token.data.access_token || !token.data.qid) {
      throw new Error('云盘授权刷新失败，请稍后重试');
    }
    return {
      access_token: token.data.access_token, qid: String(token.data.qid),
      oauth_code: oauthCode, expires_at: accessTokenExpiresAt(token.data.access_token_expire)
    };
  }

  function sameAuthorization(left, right) {
    return left && right && left.qid === right.qid && left.oauth_code === right.oauth_code;
  }

  async function renewSession(session, pending) {
    if (!session.oauth_code) {
      if (!pending && readSession()?.access_token === session.access_token) clearSession();
      throw reloginRequired();
    }
    if (pending) {
      try {
        var renewed = await exchangeOAuthCode(session.oauth_code, pending);
        if (renewed.qid !== session.qid) throw reloginRequired();
        Object.assign(session, renewed);
        return session;
      } catch (error) {
        if (error.reloginRequired && pendingOAuth === pending && readSession()?.access_token === session.access_token) clearSession();
        throw error;
      }
    }
    var current = readSession();
    if (!sameAuthorization(current, session)) throw new Error('账户已变更，请重试');
    if (current.access_token !== session.access_token) return current;
    var key = Zotero.Prefs.get(sessionKey());
    if (pendingSessionRefresh && pendingSessionRefresh.key === key) return pendingSessionRefresh.promise;
    var epoch = sessionEpoch;
    var task = { key: key, promise: null };
    task.promise = (async function () {
      try {
        var renewed = await exchangeOAuthCode(session.oauth_code);
        if (epoch !== sessionEpoch || Zotero.Prefs.get(sessionKey()) !== key) throw new Error('账户已变更，请重试');
        if (renewed.qid !== session.qid) throw reloginRequired();
        saveSession(renewed);
        return renewed;
      } catch (error) {
        if (error.reloginRequired && epoch === sessionEpoch && Zotero.Prefs.get(sessionKey()) === key) clearSession();
        throw error;
      } finally {
        if (pendingSessionRefresh === task) pendingSessionRefresh = null;
      }
    })();
    pendingSessionRefresh = task;
    return task.promise;
  }

  async function requestAuthenticated(session, method, signed, pending) {
    var epoch = sessionEpoch;
    var refreshed = false;
    if (session.expires_at && Date.now() >= Number(session.expires_at) - 60000) {
      session = await renewSession(session, pending);
      refreshed = true;
    }
    while (true) {
      if (epoch !== sessionEpoch) throw new Error('账户已变更，请重试');
      var url = new URL(settings.openApiUrl);
      var params = { method: method, access_token: session.access_token, qid: session.qid, sub_channel: '' };
      Object.keys(params).forEach(function (key) { url.searchParams.set(key, params[key]); });
      if (signed) url.searchParams.set('sign', sign({ method: method, access_token: session.access_token, qid: session.qid }));
      var response;
      try {
        var operation = request('GET', url.toString(), {
          headers: { 'Access-Token': session.access_token, Accept: 'application/json' },
          successCodes: openApiResponseCodes
        });
        response = await (pending ? oauthStep(pending, operation) : operation);
      } catch (error) {
        if (epoch !== sessionEpoch || (pending && pendingOAuth !== pending)) throw new Error('OAuth 授权已取消');
        if (responseStatus(error) === 401 || isExpiredTokenError(error)) response = { status: 401 };
        else throw new Error('云盘服务请求失败，请稍后重试');
      }
      if (epoch !== sessionEpoch) throw new Error('账户已变更，请重试');
      var detail;
      try { detail = responseJson(response); } catch (error) {
        if (responseStatus(response) !== 401) throw new Error('服务未返回有效 JSON');
      }
      if (!refreshed && (responseStatus(response) === 401 || isExpiredTokenError(detail))) {
        session = await renewSession(session, pending);
        refreshed = true;
        continue;
      }
      var status = responseStatus(response);
      if ((status && (status < 200 || status >= 300)) || numericErrno(detail?.errno) !== 0 || !detail?.data) throw response;
      return detail.data;
    }
  }

  async function requestLoginInfo(session, pending) {
    var identity = await requestAuthenticated(session, 'Webdav.getLoginInfo', false, pending);
    updateMaxUploadBytes(identity);
    return identity;
  }

  function nonNegativeNumber(value) {
    if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '') return undefined;
    var result = Number(value);
    return Number.isFinite(result) && result >= 0 ? result : undefined;
  }

  function epochMilliseconds(value) {
    var result = nonNegativeNumber(value);
    if (result === undefined || result === 0) return undefined;
    return result > 1000000000000 ? result : result * 1000;
  }

  function textValue(value) {
    if (value === undefined || value === null) return '';
    return String(value).trim();
  }

  function normalizeAccountProfile(data) {
    data = data && typeof data === 'object' ? data : {};
    var enterprise = data.enterprise && typeof data.enterprise === 'object' ? data.enterprise : {};
    var isVip = data.is_vip === true || data.is_vip === 1 || data.is_vip === '1';
    return {
      userName: textValue(data.userName),
      mobile: textValue(data.mobile),
      isVip: isVip,
      vipLabel: isVip ? (textValue(data.vip_desc) || '会员') : '普通用户',
      packageId: textValue(data.package_id),
      expiresAt: epochMilliseconds(data.expire),
      usedBytes: nonNegativeNumber(data.used_size),
      totalBytes: nonNegativeNumber(data.total_size),
      availableBytes: nonNegativeNumber(data.available_size),
      enterpriseUsedBytes: nonNegativeNumber(enterprise.used_size) ?? nonNegativeNumber(data.e_used_size),
      enterpriseTotalBytes: nonNegativeNumber(enterprise.total_size) ?? nonNegativeNumber(data.e_total_size),
      enterpriseAvailableBytes: nonNegativeNumber(enterprise.available_size) ?? nonNegativeNumber(data.e_available_size)
    };
  }

  function responseStatus(response) {
    if (!response || typeof response !== 'object') return undefined;
    var value = response.status !== undefined ? response.status : response.statusCode;
    var result = Number(value);
    return Number.isFinite(result) ? result : undefined;
  }

  function safeErrorText(value) {
    if (value === undefined || value === null) return '';
    var text = String(value).replace(/[\r\n\t]+/g, ' ').trim();
    return text.length > 160 ? text.slice(0, 160) + '…' : text;
  }

  function accountProfileErrorMessage(error) {
    var status = responseStatus(error);
    var detail;
    try {
      detail = responseJson(error);
    } catch (e) {
      detail = null;
    }
    var errno = detail && numericErrno(detail.errno);
    var message = detail && (detail.errmsg || detail.message || detail.error);
    if (status && (status < 200 || status >= 300)) {
      return '账户信息接口请求失败（HTTP ' + status + '）' + (message ? '：' + safeErrorText(message) : '');
    }
    if (errno !== undefined && errno !== 0) {
      return '账户信息接口返回错误（错误码 ' + errno + '）' + (message ? '：' + safeErrorText(message) : '');
    }
    var text = error && error.message ? safeErrorText(error.message) : '';
    return text ? '账户信息暂时无法获取：' + text : '账户信息暂时无法获取，请点击“刷新账户信息”重试';
  }

  async function requestUserDetail(session, pending) {
    return normalizeAccountProfile(await requestAuthenticated(session, 'User.getUserDetail', true, pending));
  }

  async function refreshAccountProfile(session, pending) {
    var epoch = sessionEpoch;
    try {
      var profile = await requestUserDetail(session, pending);
      if (epoch !== sessionEpoch) return getAccountProfile();
      accountProfile = profile;
      accountProfileError = null;
    } catch (error) {
      if (pending && pendingOAuth !== pending) throw new Error('OAuth 授权已取消');
      if (epoch !== sessionEpoch) return getAccountProfile();
      // Membership metadata is supplemental. Keep the authenticated WebDAV
      // session usable when this optional request is unavailable.
      accountProfileError = accountProfileErrorMessage(error);
      if (typeof Zotero !== 'undefined' && Zotero.debug) {
        Zotero.debug('zotero-yunpan-sync account profile unavailable: ' + accountProfileError);
      }
    }
    return getAccountProfile();
  }

  function isExpiredTokenError(error) {
    var text = '';
    try {
      text = typeof error === 'string' ? error : (error?.message || JSON.stringify(error));
    } catch (e) {
      text = error && error.message ? String(error.message) : '';
    }
    return /expired[_\s-]*token|token[_\s-]*expired/i.test(text || '');
  }

  async function refreshIdentity() {
    var session = readSession();
    if (!session) throw new Error('OAuth 会话已失效，请重新授权');
    var identity = await requestLoginInfo(session);
    await refreshAccountProfile(readSession() || session);
    return identity;
  }

  async function loginAndSave(parentWindow) {
    var identity = await authorize();
    var profile = getAccountProfile();
    var loginIdentity = profile && profile.userName;
    if (!identity.webdav_url) throw new Error('授权成功，但服务未返回 WebDAV 地址');
    if (!loginIdentity) {
      var error = new Error('已完成登录，但未获取到云盘用户名，未写入 WebDAV 配置。请点击“刷新账户信息”重试，或在 Zotero 同步设置中手动输入手机号。');
      error.webdavUserNameUnavailable = true;
      throw error;
    }
    if (!confirmWebdavWrite(identity.webdav_url, loginIdentity, parentWindow)) {
      return { identity: identity, webdavSaved: false };
    }
    saveWebdavSettings(identity.webdav_url, loginIdentity);
    openFileSyncPreferences();
    identity.webdavSaved = true;
    return identity;
  }

  function getWebdavSettings() {
    return {
      url: String(Zotero.Prefs.get('sync.storage.url') || ''),
      username: String(Zotero.Prefs.get('sync.storage.username') || ''),
      protocol: String(Zotero.Prefs.get('sync.storage.protocol') || '')
    };
  }

  function saveWebdavSettings(url, identity) {
    if (url) {
      var parsed = new URL(url);
      Zotero.Prefs.set('sync.storage.protocol', 'webdav');
      Zotero.Prefs.set('sync.storage.url', parsed.toString().replace(/\/$/, ''));
    }
    if (identity) Zotero.Prefs.set('sync.storage.username', identity);
    // Never accept or generate a WebDAV password. Clear a previous password
    // so the user must enter the current one in Zotero's own sync settings.
    if (Zotero.Prefs.clear) Zotero.Prefs.clear('sync.storage.password');
    Zotero.Prefs.set('sync.storage.verified', false);
  }

  function confirmWebdavWrite(url, identity, parentWindow) {
    var text = '是否自动写入360AI云盘webdav配置（密码需手动输入）';
    if (Zotero.Prompt && Zotero.Prompt.confirm) {
      return Zotero.Prompt.confirm({
        window: parentWindow,
        title: '360AI云盘 WebDAV',
        text: text,
        button0: '取消',
        button1: '写入',
        defaultButton: 1
      }) === 1;
    }
    var flags = Services.prompt.BUTTON_POS_0 * Services.prompt.BUTTON_TITLE_CANCEL +
      Services.prompt.BUTTON_POS_1 * Services.prompt.BUTTON_TITLE_IS_STRING;
    return Services.prompt.confirmEx(parentWindow || null, '360AI云盘 WebDAV', text, flags, '取消', '写入', null, null, {}) === 1;
  }

  function openPreferences() {
    if (Zotero.Utilities && Zotero.Utilities.Internal && Zotero.Utilities.Internal.openPreferences) {
      Zotero.Utilities.Internal.openPreferences('zotero-yunpan-sync-preferences');
    }
  }

  function openFileSyncPreferences() {
    if (Zotero.Utilities && Zotero.Utilities.Internal && Zotero.Utilities.Internal.openPreferences) {
      Zotero.Utilities.Internal.openPreferences('sync');
    }
  }

  function openExternal(url) {
    if (!url || !/^https:\/\//i.test(String(url))) throw new Error('链接地址无效');
    Zotero.launchURL(String(url));
  }

  function openOfficialSite() {
    openExternal(settings.officialSiteUrl);
  }

  function openGroupChat() {
    openExternal(settings.groupChatUrl);
  }

  function openFeedback() {
    var url = new URL(String(settings.feedbackUrl || ''));
    url.searchParams.set('from', 'zotero');
    var session = readSession();
    if (session && session.qid) {
      url.searchParams.set('qid', String(session.qid));
    }
    openExternal(url.toString());
  }

  function openPasswordSettings() {
    openExternal('https://i.360.cn/profile/chuserpwd');
  }

  // Zotero loads registered preference panes as XUL fragments.  The
  // PreferencePanes `scripts` option is not consistently applied across
  // Zotero 7/8/10, so load the pane controller from the fragment's own
  // window when its root groupbox fires onload.  This is the same lifecycle
  // used by the Nutstore Zotero plugin and keeps the UI in the settings page.
  function onPaneLoad(paneWindow) {
    var target = paneWindow || (typeof window !== 'undefined' ? window : null);
    if (!target) return;
    try {
      if (!target.ZoteroYunpanSyncPane) {
        Services.scriptloader.loadSubScript(
          'chrome://zotero-yunpan-sync/content/pane.js',
          target
        );
      }
      if (target.ZoteroYunpanSyncPane && target.ZoteroYunpanSyncPane.init) {
        target.ZoteroYunpanSyncPane.init();
      }
    } catch (e) {
      if (typeof Zotero !== 'undefined' && Zotero.debug) {
        Zotero.debug('zotero-yunpan-sync pane load failed: ' + (e && e.message ? e.message : e));
      }
    }
  }

  function copy(value) {
    var helper = Cc['@mozilla.org/widget/clipboardhelper;1'].getService(Ci.nsIClipboardHelper);
    helper.copyString(String(value || ''));
  }

  function startup(win) {
    installUploadLimit();
    if (!win || !win.document) return;
    var popup = win.document.getElementById('menu_ToolsPopup');
    if (!popup || win.document.getElementById('zotero-yunpan-sync-menu')) return;
    var item = win.document.createXULElement('menuitem');
    item.id = 'zotero-yunpan-sync-menu';
      item.label = '配置 360AI云盘 Zotero WebDAV';
    item.addEventListener('command', openPreferences);
    popup.appendChild(item);
    menuItems.push(item);
  }

  async function registerPreferences(pluginID) {
    installUploadLimit();
    if (preferencePaneId || !Zotero.PreferencePanes || !Zotero.PreferencePanes.register) return;
    // The pane script can execute while register() is creating the pane. Set
    // the shared API first so its initial render never races initialization.
    Zotero.YunpanSync = ZoteroYunpanSync;
    registerOAuthProtocol();
    preferencePaneId = await Zotero.PreferencePanes.register({
      pluginID: pluginID || 'zotero-yunpan-sync@example.com',
      id: 'zotero-yunpan-sync-preferences',
      label: '360AI云盘',
      image: 'icon.png',
      src: 'content/pane.xhtml',
      scripts: ['content/pane.js'],
      // pane.xhtml is a XUL fragment (the same markup used by Zotero's
      // built-in preference panes), rather than an HTML document.
      defaultXUL: true
    });
  }

  function removeWindow(win) {
    menuItems = menuItems.filter(function (item) {
      if (item.ownerDocument === win.document) {
        if (item.parentNode) item.parentNode.removeChild(item);
        return false;
      }
      return true;
    });
  }

  function shutdown() {
    sessionEpoch++;
    pendingSessionRefresh = null;
    uninstallUploadLimit();
    cancelPendingOAuth('插件已卸载，OAuth 授权已取消');
    menuItems.forEach(function (item) { if (item && item.parentNode) item.parentNode.removeChild(item); });
    menuItems = [];
    if (preferencePaneId && Zotero.PreferencePanes && Zotero.PreferencePanes.unregister) {
      Zotero.PreferencePanes.unregister(preferencePaneId);
    }
    preferencePaneId = null;
    unregisterOAuthProtocol();
    if (Zotero.YunpanSync === ZoteroYunpanSync) delete Zotero.YunpanSync;
  }

  return {
    startup: startup,
    removeWindow: removeWindow,
    shutdown: shutdown,
    authorize: authorize,
    loginAndSave: loginAndSave,
    refreshIdentity: refreshIdentity,
    getMaxUploadBytes: function () { return maxUploadBytes; },
    getSessionInfo: getSessionInfo,
    getAccountProfile: getAccountProfile,
    getAccountProfileError: getAccountProfileError,
    refreshAccountProfile: async function () {
      var session = readSession();
      if (!session) throw new Error('OAuth 会话已失效，请重新授权');
      // Refresh the WebDAV identity and limit alongside the account profile.
      // A transient limit request failure keeps the last valid account value.
      try { await requestLoginInfo(session); }
      catch (error) { debug('WebDAV limit refresh failed; keeping the last valid limit'); }
      return refreshAccountProfile(readSession() || session);
    },
    getWebdavSettings: getWebdavSettings,
    saveWebdavSettings: saveWebdavSettings,
    confirmWebdavWrite: confirmWebdavWrite,
    clearSession: clearSession,
    copy: copy,
    openPreferences: openPreferences,
    openFileSyncPreferences: openFileSyncPreferences,
    openOfficialSite: openOfficialSite,
    openFeedback: openFeedback,
    openGroupChat: openGroupChat,
    openPasswordSettings: openPasswordSettings,
    onPaneLoad: onPaneLoad,
    registerPreferences: registerPreferences
  };
})();
