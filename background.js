chrome.runtime.onMessage.addListener((message) => {
  if (message?.action !== 'downloadMedia') return;

  chrome.storage.sync.get({ downloadFolder: '' }, ({ downloadFolder }) => {
    const folder = sanitizeFolder(downloadFolder);
    chrome.downloads.download(
      {
        url: message.url,
        filename: folder ? `${folder}/${message.filename}` : message.filename,
        conflictAction: 'uniquify',
        saveAs: false,
      },
      () => {
        if (chrome.runtime.lastError) {
          console.error(
            'Insta Fast download failed:',
            chrome.runtime.lastError.message,
            message,
          );
        }
      },
    );
  });
});

function sanitizeFolder(folder) {
  return String(folder || '')
    .split(/[\\/]+/)
    .map((part) =>
      part
        .replace(/[<>:"|?*\x00-\x1f]/g, '')
        .trim()
        .replace(/[. ]+$/, ''),
    )
    .filter((part) => part && part !== '.' && part !== '..')
    .join('/');
}
