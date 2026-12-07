/* global browser, chrome, document, window, URL */

const extApi = typeof browser !== 'undefined' ? browser : chrome;
const PHOTOS_ORIGIN = 'https://photos.google.com';

async function getActiveTab() {
  const tabs = await extApi.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? null;
}

function isPhotosTab(tab) {
  if (!tab || typeof tab.url !== 'string') return false;
  try {
    return new URL(tab.url).origin === PHOTOS_ORIGIN;
  } catch {
    return false;
  }
}

async function initPopup() {
  const dot = document.getElementById('status-dot');
  const statusText = document.getElementById('status-text');
  const primaryBtn = document.getElementById('primary-btn');
  if (!dot || !statusText || !primaryBtn) return;

  const tab = await getActiveTab();
  const onPhotos = isPhotosTab(tab);

  if (onPhotos && tab && typeof tab.id === 'number') {
    dot.classList.add('active');
    statusText.textContent = 'Ready on photos.google.com';
    primaryBtn.textContent = 'Toggle Toolbox Drawer';
    primaryBtn.addEventListener('click', async () => {
      primaryBtn.disabled = true;
      try {
        await extApi.tabs.sendMessage(tab.id, { type: 'gptb:toggle' });
        window.close();
      } catch {
        statusText.textContent = 'Reload Google Photos tab once to activate Toolbox.';
        primaryBtn.disabled = false;
      }
    });
  } else {
    statusText.textContent = 'Not currently on Google Photos';
    primaryBtn.textContent = 'Open Google Photos';
    primaryBtn.addEventListener('click', async () => {
      await extApi.tabs.create({ url: `${PHOTOS_ORIGIN}/` });
      window.close();
    });
  }
}

void initPopup();
