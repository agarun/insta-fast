const DEFAULT_SETTINGS = {
  extensionEnabled: true,
  centerFirstPost: false,
  scrollSlides: 'image',
  scrollStyle: 'instant',
  hotkeys: {
    toggleExtension: { key: 'k', ctrl: true }, // Only toggle has Ctrl by default
    prevPost: { key: 'e', ctrl: false },
    nextPost: { key: 'd', ctrl: false },
    prevSlide: { key: 'r', ctrl: false },
    nextSlide: { key: 'f', ctrl: false },
    downloadImage: { key: 'g', ctrl: false },
  },
};

// Hotkey action mapping
const HOTKEY_ACTIONS = {
  toggleExtension: 'Toggle Extension',
  prevPost: 'Previous Post',
  nextPost: 'Next Post',
  prevSlide: 'Previous Slide',
  nextSlide: 'Next Slide',
  downloadImage: 'Download Image',
};

// Load saved settings
chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => {
  const settings = {
    ...DEFAULT_SETTINGS,
    ...items,
    hotkeys: { ...DEFAULT_SETTINGS.hotkeys, ...(items.hotkeys || {}) },
  };

  // Load basic settings
  document.getElementById('extensionEnabled').checked =
    settings.extensionEnabled;
  document.getElementById('centerFirstPost').checked = settings.centerFirstPost;
  document.getElementById('scrollSlides').value = settings.scrollSlides;
  document.getElementById('scrollStyle').value = settings.scrollStyle;

  // Load hotkeys
  for (const [action, hotkey] of Object.entries(settings.hotkeys)) {
    const keyInput = document.getElementById(`${action}_key`);
    const ctrlInput = document.getElementById(`${action}_ctrl`);

    if (keyInput && ctrlInput) {
      keyInput.value = hotkey.key.toUpperCase();
      ctrlInput.checked = hotkey.ctrl;
    }
  }
});

function saveSettings() {
  try {
    const settings = {
      extensionEnabled: document.getElementById('extensionEnabled').checked,
      centerFirstPost: document.getElementById('centerFirstPost').checked,
      scrollSlides: document.getElementById('scrollSlides').value,
      scrollStyle: document.getElementById('scrollStyle').value,
      hotkeys: {},
    };

    for (const action of Object.keys(HOTKEY_ACTIONS)) {
      const keyInput = document.getElementById(`${action}_key`);
      const ctrlInput = document.getElementById(`${action}_ctrl`);

      if (keyInput && ctrlInput) {
        const key = keyInput.value.trim().toLowerCase();

        if (!key) {
          showStatus('Please fill in all hotkeys', 'error');
          return;
        }

        settings.hotkeys[action] = {
          key: key,
          ctrl: ctrlInput.checked,
        };
      }
    }

    // Validate for conflicts
    const conflicts = findHotkeyConflicts(settings.hotkeys);
    if (conflicts.length > 0) {
      showStatus(`Conflict: ${conflicts.join(', ')}`, 'error');
      return;
    }

    // Save settings
    chrome.storage.sync.set(settings, () => {
      showStatus('Settings saved!', 'success');

      // Send message to content script to update
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]?.id) {
          chrome.tabs.sendMessage(tabs[0].id, {
            action: 'updateSettings',
            settings,
          });
        }
      });

      setTimeout(() => {
        showStatus('Settings saved', '');
      }, 2000);
    });
  } catch (error) {
    console.error('Error saving settings:', error);
    showStatus('Error saving settings', 'error');
  }
}

function findHotkeyConflicts(hotkeys) {
  const conflicts = [];
  const seen = new Map();

  for (const [action, hotkey] of Object.entries(hotkeys)) {
    const key = `${hotkey.ctrl ? 'ctrl+' : ''}${hotkey.key}`;

    if (seen.has(key)) {
      const otherAction = seen.get(key);
      conflicts.push(
        `${HOTKEY_ACTIONS[action]} and ${HOTKEY_ACTIONS[otherAction]} use ${key}`
      );
    } else {
      seen.set(key, action);
    }
  }

  return conflicts;
}

function showStatus(message, type) {
  const status = document.getElementById('status');
  status.textContent = message;
  status.className = 'status';

  if (type === 'success') {
    status.classList.add('success');
  } else if (type === 'error') {
    status.classList.add('error');
  }
}

// Add event listeners to all basic settings inputs
['extensionEnabled', 'centerFirstPost', 'scrollSlides', 'scrollStyle'].forEach(
  (id) => {
    document.getElementById(id).addEventListener('change', saveSettings);
  }
);

// Add event listeners to all hotkey inputs
for (const action of Object.keys(HOTKEY_ACTIONS)) {
  const keyInput = document.getElementById(`${action}_key`);
  const ctrlInput = document.getElementById(`${action}_ctrl`);

  if (keyInput && ctrlInput) {
    keyInput.addEventListener('input', saveSettings);
    keyInput.addEventListener('keydown', (e) => {
      // Prevent multi-character input
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        keyInput.value = e.key.toUpperCase();
        saveSettings();
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        keyInput.value = '';
      }
    });

    ctrlInput.addEventListener('change', saveSettings);
  }
}
