/* global chrome, document, window, CustomEvent, URL */

const PHOTOS_ORIGIN = 'https://photos.google.com';

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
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

async function toggleToolboxInTab(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: () => {
      window.dispatchEvent(new CustomEvent('gptb:toggle'));
    },
  });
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
        await toggleToolboxInTab(tab.id);
        window.close();
      } catch (err) {
        statusText.textContent = `Could not toggle: ${err instanceof Error ? err.message : String(err)}`;
        primaryBtn.disabled = false;
      }
    });
  } else {
    statusText.textContent = 'Not currently on Google Photos';
    primaryBtn.textContent = 'Open Google Photos';
    primaryBtn.addEventListener('click', async () => {
      await chrome.tabs.create({ url: `${PHOTOS_ORIGIN}/` });
      window.close();
    });
  }
}

void initPopup();
