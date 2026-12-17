/**
 * 股票財務儀表板 PWA - Apps Script API 相容層 (api.js)
 *
 * 提供 window.google.script.run 相容介面，讓原 Index.html 的
 * google.script.run.withSuccessHandler(...).withFailureHandler(...).函式名(...)
 * 用法不需改動即可在 GitHub Pages PWA 上運作。
 *
 * 設定（Web App 網址與 API Token）只存在使用者裝置的 localStorage，
 * 不寫死在程式碼，也不進 GitHub repo。
 */
(function () {
  'use strict';

  var CONFIG_KEY = 'stockDashboardConfig';

  function loadConfig() {
    try {
      var raw = window.localStorage.getItem(CONFIG_KEY);
      if (!raw) return { apiUrl: '', token: '' };
      var parsed = JSON.parse(raw);
      return {
        apiUrl: parsed && parsed.apiUrl ? String(parsed.apiUrl).trim() : '',
        token: parsed && parsed.token ? String(parsed.token) : ''
      };
    } catch (e) {
      return { apiUrl: '', token: '' };
    }
  }

  function saveConfig(config) {
    window.localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
  }

  function clearConfig() {
    window.localStorage.removeItem(CONFIG_KEY);
  }

  function isConfigured(config) {
    return !!(config && config.apiUrl && config.token);
  }

  // -------------------------------------------------------
  // 連線設定對話框（樣式配合原 teal 主題）
  // -------------------------------------------------------
  var modalEl = null;

  function ensureModal() {
    if (modalEl) return modalEl;

    var style = document.createElement('style');
    style.textContent = [
      '.sd-config-backdrop{position:fixed;inset:0;background:rgba(15,36,41,.48);backdrop-filter:blur(4px);display:none;place-items:center;z-index:200;padding:16px;}',
      '.sd-config-backdrop.open{display:grid;}',
      '.sd-config-modal{background:#fff;border:1px solid #e2ecee;border-radius:14px;box-shadow:0 24px 60px rgba(15,36,41,.28);width:100%;max-width:460px;max-height:90vh;overflow-y:auto;padding:20px 22px;font-family:inherit;}',
      '.sd-config-modal h3{margin:0 0 6px;font-size:16px;font-weight:700;color:#0f2429;}',
      '.sd-config-modal p{margin:0 0 14px;font-size:12.5px;color:#4b6369;line-height:1.6;}',
      '.sd-config-field{display:flex;flex-direction:column;gap:4px;margin-bottom:12px;}',
      '.sd-config-field label{font-size:12px;font-weight:600;color:#4b6369;}',
      '.sd-config-field input{width:100%;height:38px;padding:6px 10px;border:1px solid #cde0e3;border-radius:6px;background:#fff;color:#0f2429;font-family:inherit;font-size:13px;outline:none;box-sizing:border-box;}',
      '.sd-config-field input:focus{border-color:#0d9488;box-shadow:0 0 0 3px rgba(13,148,136,.14);}',
      '.sd-config-error{display:none;margin:0 0 12px;padding:8px 10px;border-radius:6px;background:#fef2f2;border:1px solid #fecaca;color:#dc2626;font-size:12.5px;}',
      '.sd-config-actions{display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:16px;}',
      '.sd-config-actions .sd-spacer{flex:1;}',
      '@media (max-width:640px){.sd-config-modal{padding:16px;}.sd-config-actions .btn{flex:1;}.sd-config-actions .sd-spacer{display:none;}}'
    ].join('\n');
    document.head.appendChild(style);

    modalEl = document.createElement('div');
    modalEl.className = 'sd-config-backdrop';
    modalEl.innerHTML =
      '<div class="sd-config-modal" role="dialog" aria-modal="true" aria-labelledby="sdConfigTitle">' +
        '<h3 id="sdConfigTitle">連線設定</h3>' +
        '<p>請輸入 Apps Script Web App 的部署網址（結尾為 /exec）與 API Token。' +
        '這兩項只會存在這台裝置的瀏覽器中，不會上傳到 GitHub。</p>' +
        '<div class="sd-config-error" id="sdConfigError"></div>' +
        '<div class="sd-config-field">' +
          '<label for="sdConfigApiUrl">Web App 網址</label>' +
          '<input type="url" id="sdConfigApiUrl" placeholder="https://script.google.com/macros/s/.../exec" autocomplete="off" />' +
        '</div>' +
        '<div class="sd-config-field">' +
          '<label for="sdConfigToken">API Token</label>' +
          '<input type="password" id="sdConfigToken" placeholder="與 Apps Script 指令碼屬性 API_TOKEN 相同" autocomplete="off" />' +
        '</div>' +
        '<div class="sd-config-actions">' +
          '<button type="button" class="btn btn-danger-ghost" id="sdConfigClear">清除設定</button>' +
          '<span class="sd-spacer"></span>' +
          '<button type="button" class="btn btn-ghost" id="sdConfigCancel">取消</button>' +
          '<button type="button" class="btn btn-primary" id="sdConfigSave">儲存</button>' +
        '</div>' +
      '</div>';

    modalEl.addEventListener('click', function (event) {
      if (event.target === modalEl) closeConfigModal();
    });
    modalEl.querySelector('#sdConfigCancel').addEventListener('click', closeConfigModal);
    modalEl.querySelector('#sdConfigSave').addEventListener('click', function () {
      var apiUrl = modalEl.querySelector('#sdConfigApiUrl').value.trim();
      var token = modalEl.querySelector('#sdConfigToken').value;
      var errorEl = modalEl.querySelector('#sdConfigError');
      if (!apiUrl || !token) {
        errorEl.textContent = 'Web App 網址與 API Token 都要填寫。';
        errorEl.style.display = 'block';
        return;
      }
      saveConfig({ apiUrl: apiUrl, token: token });
      window.location.reload();
    });
    modalEl.querySelector('#sdConfigClear').addEventListener('click', function () {
      clearConfig();
      window.location.reload();
    });

    document.body.appendChild(modalEl);
    return modalEl;
  }

  function openConfigModal() {
    var modal = ensureModal();
    var config = loadConfig();
    modal.querySelector('#sdConfigApiUrl').value = config.apiUrl || '';
    modal.querySelector('#sdConfigToken').value = config.token || '';
    modal.querySelector('#sdConfigError').style.display = 'none';
    modal.classList.add('open');
    var urlInput = modal.querySelector('#sdConfigApiUrl');
    if (urlInput) urlInput.focus();
  }

  function closeConfigModal() {
    if (modalEl) modalEl.classList.remove('open');
  }

  function injectSettingsButton() {
    var actions = document.querySelector('.topbar-actions');
    if (!actions || document.getElementById('sdConfigBtn')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'sdConfigBtn';
    btn.className = 'btn btn-ghost';
    btn.textContent = '連線設定';
    btn.addEventListener('click', openConfigModal);
    actions.insertBefore(btn, actions.firstChild);
  }

  // -------------------------------------------------------
  // google.script.run 相容層
  // -------------------------------------------------------
  function callApi(action, args, successHandler, failureHandler) {
    var config = loadConfig();

    function fail(message) {
      if (typeof failureHandler === 'function') {
        failureHandler(new Error(message));
      }
    }

    if (!isConfigured(config)) {
      openConfigModal();
      fail('請先完成連線設定');
      return;
    }

    fetch(config.apiUrl, {
      method: 'POST',
      // text/plain 避免 CORS preflight；Apps Script 端以 JSON 解析 body。
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: config.token, action: action, args: args })
    }).then(function (response) {
      return response.text().then(function (text) {
        var data = null;
        try {
          data = JSON.parse(text);
        } catch (e) {
          throw new Error('伺服器回應格式不正確');
        }
        if (!response.ok && !(data && data.ok === false)) {
          throw new Error('連線失敗（HTTP ' + response.status + '）');
        }
        return data;
      });
    }).then(function (data) {
      if (data && data.ok) {
        if (typeof successHandler === 'function') successHandler(data.result);
      } else if (data && data.error === 'unauthorized') {
        fail('驗證失敗，請檢查連線設定中的 API Token');
      } else {
        fail((data && data.error) || '伺服器發生未知錯誤');
      }
    }).catch(function (err) {
      fail(err && err.message ? err.message : '網路連線失敗');
    });
  }

  function createRunner(successHandler, failureHandler) {
    var runner = {
      withSuccessHandler: function (fn) {
        return createRunner(fn, failureHandler);
      },
      withFailureHandler: function (fn) {
        return createRunner(successHandler, fn);
      }
    };

    return new Proxy(runner, {
      get: function (target, prop) {
        if (prop in target) return target[prop];
        if (typeof prop !== 'string') return undefined;
        return function () {
          var args = Array.prototype.slice.call(arguments);
          callApi(prop, args, successHandler, failureHandler);
        };
      }
    });
  }

  window.google = window.google || {};
  window.google.script = window.google.script || {};
  window.google.script.run = createRunner(null, null);

  // -------------------------------------------------------
  // Service Worker 註冊（僅 https 或 localhost）
  // -------------------------------------------------------
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    var isLocalhost = window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1' ||
      window.location.hostname === '[::1]';
    if (window.location.protocol !== 'https:' && !isLocalhost) return;
    navigator.serviceWorker.register('sw.js').catch(function () {
      // 註冊失敗不影響主程式
    });
  }

  function init() {
    injectSettingsButton();
    registerServiceWorker();
    if (!isConfigured(loadConfig())) {
      openConfigModal();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
