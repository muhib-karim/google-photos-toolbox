/* global browser, chrome, document, window, CustomEvent */

(() => {
  const extApi = typeof browser !== 'undefined' ? browser : chrome;
  const ROOT_FLAG = 'gptbFirefoxBridgeInjected';

  function injectPageBundle() {
    const root = document.documentElement;
    if (!root || root.dataset[ROOT_FLAG] === '1') {
      return;
    }
    root.dataset[ROOT_FLAG] = '1';

    const script = document.createElement('script');
    script.type = 'text/javascript';
    script.src = extApi.runtime.getURL('page-bundle.js');
    script.async = false;
    script.addEventListener('load', () => script.remove(), { once: true });
    script.addEventListener('error', () => {
      delete root.dataset[ROOT_FLAG];
      script.remove();
    }, { once: true });

    (document.head || root).appendChild(script);
  }

  injectPageBundle();

  if (extApi && extApi.runtime && extApi.runtime.onMessage) {
    extApi.runtime.onMessage.addListener((message) => {
      if (message && message.type === 'gptb:toggle') {
        injectPageBundle();
        window.dispatchEvent(new CustomEvent('gptb:toggle'));
        return Promise.resolve({ ok: true });
      }
      return undefined;
    });
  }
})();
