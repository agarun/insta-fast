chrome.runtime.onMessage.addListener((message) => {
  if (message?.action !== 'downloadMedia') return;

  chrome.downloads.download(
    {
      url: message.url,
      filename: message.filename,
      conflictAction: 'uniquify',
      saveAs: false,
    },
    () => {
      if (chrome.runtime.lastError) {
        console.error('Insta Fast download failed:', chrome.runtime.lastError.message, message);
      }
    },
  );
});
