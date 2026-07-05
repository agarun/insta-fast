chrome.runtime.onMessage.addListener((message) => {
  if (message?.action !== 'downloadMedia') return;

  chrome.downloads.download({
    url: message.url,
    filename: message.filename,
    conflictAction: 'uniquify',
    saveAs: false,
  });
});
