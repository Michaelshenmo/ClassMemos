import { h } from './ui.js';

const DEFAULT_SCRIPT_URL = 'https://www.recaptcha.net/recaptcha/api.js?render=explicit';
const scriptPromises = new Map();

function resolveDocumentTheme() {
  const explicit = document.documentElement.dataset.theme;
  if (explicit === 'dark') return 'dark';
  if (explicit === 'light') return 'light';
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function normalizeScriptUrl(url) {
  const value = String(url || '').trim() || DEFAULT_SCRIPT_URL;
  if (/([?&])render=/.test(value)) return value;
  return `${value}${value.includes('?') ? '&' : '?'}render=explicit`;
}

function waitForRecaptcha() {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const check = () => {
      const grecaptcha = window.grecaptcha;
      if (grecaptcha && typeof grecaptcha.render === 'function') {
        resolve(grecaptcha);
        return;
      }
      if (grecaptcha && typeof grecaptcha.ready === 'function') {
        try {
          grecaptcha.ready(() => resolve(window.grecaptcha));
          return;
        } catch {
          /* Fall through to polling. */
        }
      }
      attempts += 1;
      if (attempts > 120) {
        reject(new Error('reCAPTCHA 加载超时'));
        return;
      }
      window.setTimeout(check, 50);
    };
    check();
  });
}

function loadRecaptchaScript(url) {
  if (window.grecaptcha && typeof window.grecaptcha.render === 'function') {
    return Promise.resolve(window.grecaptcha);
  }
  const existingPromise = scriptPromises.get(url);
  if (existingPromise) return existingPromise;

  const promise = new Promise((resolve, reject) => {
    const selector = `script[data-recaptcha-url="${CSS.escape(url)}"]`;
    let script = document.querySelector(selector);
    const onLoad = () => {
      waitForRecaptcha().then(resolve).catch(reject);
    };
    const onError = () => {
      scriptPromises.delete(url);
      reject(new Error('reCAPTCHA 脚本加载失败，请检查网络或脚本地址'));
    };

    if (script) {
      if (script.dataset.loaded === '1') onLoad();
      else {
        script.addEventListener('load', onLoad, { once: true });
        script.addEventListener('error', onError, { once: true });
      }
      return;
    }

    script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.defer = true;
    script.dataset.recaptchaUrl = url;
    script.addEventListener(
      'load',
      () => {
        if (script) script.dataset.loaded = '1';
        onLoad();
      },
      { once: true }
    );
    script.addEventListener('error', onError, { once: true });
    document.head.appendChild(script);
  });

  scriptPromises.set(url, promise);
  promise.catch(() => scriptPromises.delete(url));
  return promise;
}

/**
 * Vanilla reCAPTCHA v2 explicit widget, adapted from UNOnline2's RecaptchaField.
 * Returns { el, reset, destroy }.
 */
export function createRecaptchaField({ siteKey = '', scriptUrl = '', onChange = () => {} } = {}) {
  const widget = h('div', { class: 'recaptcha-widget' });
  const errorEl = h('div', { class: 'recaptcha-error hidden' });
  const root = h('div', { class: 'recaptcha-field' }, widget, errorEl);

  const normalizedKey = String(siteKey || '').trim();
  const normalizedUrl = normalizeScriptUrl(scriptUrl);
  let widgetId = null;
  let currentTheme = resolveDocumentTheme();
  let renderVersion = 0;
  let disposed = false;

  const setError = (message) => {
    errorEl.textContent = message || '';
    errorEl.classList.toggle('hidden', !message);
  };

  const emit = (token) => {
    if (!disposed) onChange(token);
  };

  const clearWidget = () => {
    const id = widgetId;
    widgetId = null;
    if (id !== null) {
      try {
        window.grecaptcha?.reset?.(id);
      } catch {
        /* ignore */
      }
    }
    widget.replaceChildren();
  };

  const mount = () => {
    const version = ++renderVersion;
    if (!normalizedKey) {
      setError('未配置 reCAPTCHA Site Key');
      return;
    }
    setError('');
    loadRecaptchaScript(normalizedUrl)
      .then((grecaptcha) => {
        if (disposed || version !== renderVersion || widgetId !== null) return;
        try {
          widget.replaceChildren();
          const id = grecaptcha.render(widget, {
            sitekey: normalizedKey,
            theme: currentTheme,
            callback: (token) => {
              if (!disposed && version === renderVersion) emit(token);
            },
            'expired-callback': () => {
              if (!disposed && version === renderVersion) emit('');
            },
            'error-callback': () => {
              if (disposed || version !== renderVersion) return;
              emit('');
              setError('人机验证加载失败，请稍后重试');
            }
          });
          widgetId = id;
        } catch (err) {
          if (disposed || version !== renderVersion) return;
          emit('');
          setError(`人机验证初始化失败：${err?.message || '未知错误'}`);
        }
      })
      .catch((err) => {
        if (disposed || version !== renderVersion) return;
        emit('');
        setError(err?.message || 'reCAPTCHA 加载失败');
      });
  };

  const updateTheme = () => {
    const next = resolveDocumentTheme();
    if (next === currentTheme || disposed) return;
    currentTheme = next;
    renderVersion += 1;
    clearWidget();
    setError('');
    emit('');
    mount();
  };

  const observer = new MutationObserver(updateTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  });
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (media) {
    if (typeof media.addEventListener === 'function') media.addEventListener('change', updateTheme);
    else if (typeof media.addListener === 'function') media.addListener(updateTheme);
  }
  window.addEventListener('storage', updateTheme);

  mount();

  return {
    el: root,
    reset() {
      emit('');
      setError('');
      if (widgetId !== null) {
        try {
          window.grecaptcha?.reset?.(widgetId);
        } catch {
          /* ignore */
        }
      } else {
        mount();
      }
    },
    destroy() {
      disposed = true;
      renderVersion += 1;
      observer.disconnect();
      if (media) {
        if (typeof media.removeEventListener === 'function') {
          media.removeEventListener('change', updateTheme);
        } else if (typeof media.removeListener === 'function') {
          media.removeListener(updateTheme);
        }
      }
      window.removeEventListener('storage', updateTheme);
      clearWidget();
    }
  };
}
