const DEFAULTS = {
  extensionEnabled: true,
  skipFirstPost: true,
  scrollSlides: true,
  scrollStyle: 'instant',
  downloadFolder: '',
  hotkeys: {
    toggleExtension: { key: 'k', ctrl: false },
    prevPost: { key: 'e', ctrl: false },
    nextPost: { key: 'd', ctrl: false },
    prevSlide: { key: 'r', ctrl: false },
    nextSlide: { key: 'f', ctrl: false },
    downloadMedia: { key: 'g', ctrl: false },
  },
};

const HOTKEY_LABELS = {
  toggleExtension: 'Toggle',
  prevPost: 'Prev post',
  nextPost: 'Next post',
  prevSlide: 'Prev slide',
  nextSlide: 'Next slide',
  downloadMedia: 'Download',
};

chrome.storage.sync.get(DEFAULTS, (stored) => {
  const settings = {
    ...DEFAULTS,
    ...stored,
    hotkeys: { ...DEFAULTS.hotkeys, ...(stored.hotkeys || {}) },
  };

  render(settings);
  bind();
});

function render(settings) {
  document.getElementById('extensionEnabled').checked = settings.extensionEnabled;
  document.getElementById('skipFirstPost').checked = settings.skipFirstPost;
  document.getElementById('scrollSlides').checked = settings.scrollSlides;
  document.getElementById('scrollStyle').value = settings.scrollStyle;
  document.getElementById('downloadFolder').value = settings.downloadFolder;

  document.getElementById('hotkeys').innerHTML = Object.entries(HOTKEY_LABELS)
    .map(([id, label]) => {
      const hotkey = settings.hotkeys[id];
      return `
        <div class="row">
          <label for="${id}_key">${label}</label>
          <div class="hotkey">
            <input id="${id}_key" class="key" type="text" maxlength="1" value="${hotkey.key.toUpperCase()}" />
          </div>
        </div>
      `;
    })
    .join('');
}

function bind() {
  document.body.addEventListener('change', save);
  document.getElementById('downloadFolder').addEventListener('input', save);
  document.body.addEventListener('keydown', (event) => {
    if (!event.target.matches('input.key')) return;

    event.preventDefault();
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.target.value = '';
    } else if (event.key.length === 1 && !event.altKey && !event.metaKey) {
      event.target.value = event.key.toUpperCase();
    }
    save();
  });
}

function readSettings() {
  const settings = {
    extensionEnabled: document.getElementById('extensionEnabled').checked,
    skipFirstPost: document.getElementById('skipFirstPost').checked,
    scrollSlides: document.getElementById('scrollSlides').checked,
    scrollStyle: document.getElementById('scrollStyle').value,
    downloadFolder: document.getElementById('downloadFolder').value.trim(),
    hotkeys: {},
  };

  for (const id of Object.keys(HOTKEY_LABELS)) {
    settings.hotkeys[id] = {
      key: document.getElementById(`${id}_key`).value.trim().toLowerCase(),
      ctrl: false,
    };
  }

  return settings;
}

function save() {
  const settings = readSettings();
  const conflict = hotkeyConflict(settings.hotkeys);

  if (conflict) {
    showError(conflict);
    return;
  }

  if (Object.values(settings.hotkeys).some((hotkey) => !hotkey.key)) {
    showError('Missing key');
    return;
  }

  chrome.storage.sync.set(settings, () => {
    clearError();
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      if (tab?.id) {
        chrome.tabs.sendMessage(tab.id, { action: 'settingsChanged', settings });
      }
    });
  });
}

function hotkeyConflict(hotkeys) {
  const used = new Map();
  for (const [id, hotkey] of Object.entries(hotkeys)) {
    const value = `${hotkey.ctrl ? 'ctrl+' : ''}${hotkey.key}`;
    if (used.has(value)) return `${HOTKEY_LABELS[id]} conflicts`;
    used.set(value, id);
  }
  return '';
}

function showError(text) {
  document.body.dataset.error = text;
  document.getElementById('hotkeys').classList.add('error');
}

function clearError() {
  document.body.dataset.error = '';
  document.getElementById('hotkeys').classList.remove('error');
}
