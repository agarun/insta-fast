(function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    extensionEnabled: true,
    centerFirstPost: false,
    scrollSlides: 'image',
    scrollStyle: 'instant',
    hotkeys: {
      toggleExtension: { key: 'k', ctrl: true },
      prevPost: { key: 'e', ctrl: false },
      nextPost: { key: 'd', ctrl: false },
      prevSlide: { key: 'r', ctrl: false },
      nextSlide: { key: 'f', ctrl: false },
      downloadImage: { key: 'g', ctrl: false },
    },
  };

  let settings = { ...DEFAULT_SETTINGS };
  let isPostScrolling = false;
  let isSlideScrolling = false;
  let hasScrolledOnce = false;
  let posts = [];
  let hoveredPost = null;

  // Debounce state for post scrolling
  let scrollAccumulator = 0;
  let scrollDebounceTimeout = null;
  const SCROLL_DEBOUNCE_MS = 150;
  const SCROLL_THRESHOLD = 50;

  // Debounce state for slide navigation
  let slideDebounceTimeout = null;
  const SLIDE_DEBOUNCE_MS = 200;

  // Check if we're on the Instagram homepage
  function isOnHomepage() {
    const path = window.location.pathname;
    return path === '/' || path === '';
  }

  chrome.storage.sync.get(DEFAULT_SETTINGS, (items) => {
    settings = { ...DEFAULT_SETTINGS, ...items };
    settings.hotkeys = {
      ...DEFAULT_SETTINGS.hotkeys,
      ...(items.hotkeys || {}),
    };
    if (settings.extensionEnabled) {
      initialize();
    }
  });

  chrome.runtime.onMessage.addListener((request, _sender, _sendResponse) => {
    if (request.action === 'updateSettings') {
      settings = { ...DEFAULT_SETTINGS, ...request.settings };
      settings.hotkeys = {
        ...DEFAULT_SETTINGS.hotkeys,
        ...(request.settings.hotkeys || {}),
      };
      if (settings.extensionEnabled) {
        initialize();
      } else {
        cleanup();
      }
    }
  });

  function initialize() {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', setupScrollHandler);
    } else {
      setupScrollHandler();
    }
  }

  function setupScrollHandler() {
    window.removeEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('wheel', handleWheel, { passive: false });

    window.removeEventListener('keydown', handleKeydown);
    window.addEventListener('keydown', handleKeydown);

    document.removeEventListener('mouseover', handleMouseOver);
    document.addEventListener('mouseover', handleMouseOver);

    observePosts();
  }

  function cleanup() {
    window.removeEventListener('wheel', handleWheel, { passive: false });
    window.removeEventListener('keydown', handleKeydown);
    document.removeEventListener('mouseover', handleMouseOver);
    hasScrolledOnce = false;
    scrollAccumulator = 0;
    hoveredPost = null;
    clearTimeout(scrollDebounceTimeout);
    clearTimeout(slideDebounceTimeout);
  }

  function handleMouseOver(e) {
    // Prefer article (homepage feed), then dialog (modal popups)
    const article = e.target.closest('article');
    if (article) {
      hoveredPost = article;
      return;
    }
    const dialog = e.target.closest('div[role="dialog"]');
    if (dialog) {
      hoveredPost = dialog;
      return;
    }
    // DM pages: match the clickable media container
    if (window.location.pathname.includes('/direct/')) {
      const dmMedia = e.target.closest('div[role="button"]');
      if (dmMedia && dmMedia.querySelector('img')) {
        hoveredPost = dmMedia;
        return;
      }
    }
    // Fallback for /p/ and /reel/ pages: overlay divs may sit outside the
    // article DOM tree, so grab the page's sole article or main element
    if (window.location.pathname.match(/^\/(p|reel)\//)) {
      const mainArticle = document.querySelector('article');
      if (mainArticle) {
        hoveredPost = mainArticle;
        return;
      }
      // Some /p/ pages (especially videos) have no <article> at all
      const mainEl =
        document.querySelector('main[role="main"]') ||
        document.querySelector('main');
      if (mainEl) {
        hoveredPost = mainEl;
        return;
      }
    }
  }

  function handleKeydown(e) {
    // Don't handle if typing in an input field
    if (e.target.matches('input, textarea, [contenteditable="true"]')) {
      return;
    }

    const hotkeys = settings.hotkeys;

    if (matchesHotkey(e, hotkeys.toggleExtension)) {
      e.preventDefault();
      toggleExtension();
    } else if (settings.extensionEnabled) {
      if (isOnHomepage() && matchesHotkey(e, hotkeys.prevPost)) {
        e.preventDefault();
        navigatePost(-1);
      } else if (isOnHomepage() && matchesHotkey(e, hotkeys.nextPost)) {
        e.preventDefault();
        navigatePost(1);
      } else if (matchesHotkey(e, hotkeys.prevSlide)) {
        e.preventDefault();
        navigateSlideByHotkey('prev');
      } else if (matchesHotkey(e, hotkeys.nextSlide)) {
        e.preventDefault();
        navigateSlideByHotkey('next');
      } else if (matchesHotkey(e, hotkeys.downloadImage)) {
        e.preventDefault();
        downloadCurrentImage();
      }
    }
  }

  function matchesHotkey(e, hotkey) {
    const keyMatch = e.key.toLowerCase() === hotkey.key.toLowerCase();
    const ctrlMatch = e.ctrlKey === hotkey.ctrl;
    return keyMatch && ctrlMatch && !e.altKey && !e.shiftKey && !e.metaKey;
  }

  function toggleExtension() {
    settings.extensionEnabled = !settings.extensionEnabled;

    chrome.storage.sync.set({ extensionEnabled: settings.extensionEnabled });

    if (settings.extensionEnabled) {
      initialize();
      showNotification('Extension Enabled');
    } else {
      cleanup();
      showNotification('Extension Disabled');
    }
  }

  function navigatePost(direction) {
    if (isPostScrolling) return;

    updatePostsList();
    if (posts.length === 0) return;

    const currentIndex = findCurrentPostIndex();
    let targetIndex = currentIndex + direction;

    // Handle first scroll
    if (!hasScrolledOnce && direction > 0) {
      hasScrolledOnce = true;
      targetIndex = settings.centerFirstPost ? 0 : 1;
    } else if (!hasScrolledOnce && direction < 0) {
      hasScrolledOnce = true;
      targetIndex = 0;
    } else {
      hasScrolledOnce = true;
    }

    targetIndex = Math.max(0, Math.min(targetIndex, posts.length - 1));
    scrollToPost(targetIndex);
  }

  function navigateSlideByHotkey(direction) {
    if (!hoveredPost || isSlideScrolling) return;

    navigateSlide(hoveredPost, direction);
  }

  /**
   * Extract the author username from a post container.
   * Searches the post's <header> for profile picture alt text first,
   * then falls back to profile links and alt text on the main image.
   */
  function extractAuthorName(container) {
    const authors = [];

    // Strategy 1: Look in the post header for profile pictures
    const header = container.querySelector('header');
    if (header) {
      const profileImgs = header.querySelectorAll(
        'img[alt*="profile picture"]',
      );
      profileImgs.forEach((img) => {
        const match = img.alt.match(/^(.+?)'s profile picture/);
        if (match && !authors.includes(match[1])) {
          authors.push(match[1]);
        }
      });
    }

    // Strategy 2: Look for profile links in the header or container
    if (authors.length === 0) {
      const searchArea = header || container;
      const links = searchArea.querySelectorAll('a[href]');
      for (const link of links) {
        const href = link.getAttribute('href');
        if (
          href &&
          href.match(/^\/[a-zA-Z0-9_.]+\/$/) &&
          !href.includes('/p/') &&
          !href.includes('/reel/') &&
          !href.includes('/direct/') &&
          !href.includes('/explore/')
        ) {
          const username = href.replace(/\//g, '');
          if (username && !authors.includes(username)) {
            authors.push(username);
            break;
          }
        }
      }
    }

    // Strategy 3: Parse the alt text of the main image
    if (authors.length === 0) {
      const imgs = container.querySelectorAll('img');
      for (const img of imgs) {
        const alt = img.getAttribute('alt') || '';
        const byMatch = alt.match(/(?:Photo|Video)(?: shared)? by ([\w._]+)/i);
        if (byMatch && byMatch[1]) {
          authors.push(byMatch[1]);
          break;
        }
      }
    }

    // Strategy 4: DM context — walk up from the container to find the
    // sender's profile picture or a profile link nearby
    if (authors.length === 0 && window.location.pathname.includes('/direct/')) {
      let parent = container.parentElement;
      for (let i = 0; i < 8 && parent && parent !== document.body; i++) {
        // Check for a profile picture
        const profileImg = parent.querySelector('img[alt*="profile picture"]');
        if (profileImg) {
          const match = profileImg.alt.match(/^(.+?)'s profile picture/);
          if (match) {
            authors.push(match[1]);
            break;
          }
        }
        // Check for a profile link
        const profileLink = parent.querySelector('a[href]');
        if (profileLink) {
          const href = profileLink.getAttribute('href');
          if (
            href &&
            href.match(/^\/[a-zA-Z0-9_.]+\/$/) &&
            !href.includes('/p/') &&
            !href.includes('/reel/') &&
            !href.includes('/direct/') &&
            !href.includes('/explore/')
          ) {
            const username = href.replace(/\//g, '');
            if (username) {
              authors.push(username);
              break;
            }
          }
        }
        parent = parent.parentElement;
      }
    }

    return authors.length > 0 ? authors.join('_') : 'instagram';
  }

  /**
   * Extract the post shortcode from the URL or from links inside a container.
   */
  function findShortcode(container) {
    const pathMatch = window.location.pathname.match(/^\/(p|reel)\/([^/]+)/);
    if (pathMatch) return pathMatch[2];

    if (container) {
      const links = container.querySelectorAll('a[href]');
      for (const link of links) {
        const m = link.getAttribute('href').match(/\/(p|reel)\/([^/]+)/);
        if (m) return m[2];
      }
    }
    return null;
  }

  /**
   * Convert Instagram shortcode to numeric media ID.
   */
  function shortcodeToMediaId(shortcode) {
    const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = BigInt(0);
    for (const char of shortcode) {
      id = id * BigInt(64) + BigInt(alphabet.indexOf(char));
    }
    return id.toString();
  }

  async function fetchVideoUrl(shortcode) {
    if (!shortcode) return null;

    const headers = {
      'X-IG-App-ID': '936619743392459',
      'X-Requested-With': 'XMLHttpRequest',
    };

    // 1. Primary: /api/v1/media/{id}/info/ (same API Instagram's frontend uses)
    try {
      const mediaId = shortcodeToMediaId(shortcode);
      const resp = await fetch(
        `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
        {
          headers,
          credentials: 'include',
        },
      );
      if (resp.ok) {
        const data = await resp.json();
        const item = data?.items?.[0];
        if (item?.video_versions?.length > 0) {
          return item.video_versions[0].url;
        }
      }
    } catch (e) {
      console.error('fetchVideoUrl media/info failed:', e);
    }

    // 2. Fallback: ?__a=1&__d=dis with proper headers
    try {
      const resp = await fetch(
        `https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`,
        {
          headers,
          credentials: 'include',
        },
      );
      if (resp.ok) {
        const text = await resp.text();
        try {
          const data = JSON.parse(text);
          const item = data?.items?.[0];
          if (item?.video_versions?.length > 0)
            return item.video_versions[0].url;
          const media = data?.graphql?.shortcode_media;
          if (media?.video_url) return media.video_url;
        } catch (_) {
          const m = text.match(/"video_url"\s*:\s*"(https?:[^"]+)"/);
          if (m) return m[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
        }
      }
    } catch (e) {
      console.error('fetchVideoUrl __a=1 failed:', e);
    }

    // 3. Last resort: embed page
    try {
      const resp = await fetch(
        `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
        {
          credentials: 'include',
        },
      );
      if (resp.ok) {
        const html = await resp.text();
        const m = html.match(/"video_url"\s*:\s*"([^"]+)"/);
        if (m) return m[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
      }
    } catch (e) {
      console.error('fetchVideoUrl embed failed:', e);
    }

    return null;
  }

  /**
   * Helper to determine if a media element is truly visible (handling carousel clipping).
   */
  function isMediaInView(element) {
    if (!isElementVisible(element)) return false;

    // Find the first clipping container (overflow:hidden/auto) above the element
    let clipRect = null;
    let current = element.parentElement;

    // We only want to look up a few levels to find the immediate carousel mask,
    // not all the way up the document which might have global hidden overflows.
    let depth = 0;
    while (current && current !== document.body && depth < 8) {
      const style = window.getComputedStyle(current);
      if (
        style.overflow === 'hidden' ||
        style.overflowX === 'hidden' ||
        style.overflowX === 'auto' ||
        style.overflowX === 'scroll'
      ) {
        clipRect = current.getBoundingClientRect();
        break;
      }
      current = current.parentElement;
      depth++;
    }

    if (clipRect) {
      const elRect = element.getBoundingClientRect();
      const overlap = Math.max(
        0,
        Math.min(clipRect.right, elRect.right) -
          Math.max(clipRect.left, elRect.left),
      );
      // Return false if less than 50% of the media width is visible within the clipping mask
      if (overlap < elRect.width * 0.5) {
        return false;
      }
    }
    return true;
  }

  function getBestMediaElement(container) {
    const mediaElements = Array.from(container.querySelectorAll('img, video'));
    const containerRect = container.getBoundingClientRect();
    const containerCenterX = containerRect.left + containerRect.width / 2;

    let bestMedia = null;
    let maxArea = 0;
    let minDistance = Infinity;

    for (const el of mediaElements) {
      const isVideo = el.tagName === 'VIDEO';

      // Basic image filters
      if (!isVideo) {
        // Skip small images (like profile pictures / icons, usually 150px)
        if (el.naturalWidth < 200 || el.naturalHeight < 200) continue;
        // Skip profile pictures / avatars by alt text
        if (el.alt && el.alt.includes('profile picture')) continue;
      }

      // Check if physically inside clipping mask
      if (!isMediaInView(el)) continue;

      // Check if hidden via opacity/visibility/display (important for stacked carousels)
      let isHidden = false;
      let current = el;
      while (current && current !== document.body && current !== container.parentElement) {
        const style = window.getComputedStyle(current);
        if (style.opacity === '0' || style.visibility === 'hidden' || style.display === 'none') {
          isHidden = true;
          break;
        }
        current = current.parentElement;
      }
      if (isHidden) continue;

      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;
      const distance = Math.abs((rect.left + rect.width / 2) - containerCenterX);

      // Group elements by roughly the same size (e.g. carousel slides are identical size)
      // If an element is significantly larger (>10%), it wins automatically (e.g. main post vs thumbnails)
      if (area > maxArea * 1.1) {
        maxArea = area;
        minDistance = distance;
        bestMedia = el;
      } else if (area >= maxArea * 0.9) {
        // Tie-breaker for elements of similar size: pick the one closest to horizontal center
        if (distance < minDistance) {
          maxArea = Math.max(maxArea, area);
          minDistance = distance;
          bestMedia = el;
        }
      }
    }

    return bestMedia;
  }

  async function downloadCurrentImage() {
    let container = hoveredPost;

    // Auto-detect on /p/ and /reel/ pages (handles refresh where mouse hasn't moved)
    if (!container && window.location.pathname.match(/^\/(p|reel)\//)) {
      container =
        document.querySelector('article') ||
        document.querySelector('main[role="main"]') ||
        document.querySelector('main');
    }

    if (!container) {
      showNotification('No post hovered');
      return;
    }

    try {
      const targetMedia = getBestMediaElement(container);

      if (!targetMedia) {
        showNotification('No media found');
        return;
      }

      const authorNames = extractAuthorName(container);
      const timestamp = Date.now();

      if (targetMedia.tagName === 'VIDEO') {
        let videoUrl = null;

        // 1. Direct non-blob src
        if (targetMedia.src && !targetMedia.src.startsWith('blob:')) {
          videoUrl = targetMedia.src;
        }

        // 2. Blob src — use Instagram API to get the real video URL
        if (!videoUrl) {
          const shortcode = findShortcode(container);
          if (shortcode) {
            showNotification('Fetching video URL...');
            videoUrl = await fetchVideoUrl(shortcode);
          }
        }

        if (videoUrl) {
          const filename = `${authorNames}_${timestamp}.mp4`;
          try {
            const response = await fetch(videoUrl);
            const blob = await response.blob();
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 100);
            showNotification('Video downloaded');
          } catch (err) {
            console.error('Video download failed:', err);
            showNotification('Video download failed');
          }
        } else {
          showNotification('Could not find video URL');
        }
        return; // NEVER fall through to image download for videos
      }

      // It's an image
      const highestResImage = targetMedia;

      // Get the highest quality src from srcset
      const srcset = highestResImage.srcset;
      let imageUrl = highestResImage.src;

      if (srcset) {
        const sources = srcset.split(',').map((s) => s.trim());
        let maxWidth = 0;

        for (const source of sources) {
          const parts = source.split(' ');
          const url = parts[0];
          const descriptor = parts[1];

          if (descriptor) {
            const width = parseInt(descriptor);
            if (width > maxWidth) {
              maxWidth = width;
              imageUrl = url;
            }
          }
        }
      }

      // Download the image
      const response = await fetch(imageUrl);
      const blob = await response.blob();
      const blobUrl = URL.createObjectURL(blob);

      const filename = `${authorNames}_${timestamp}.jpg`;

      // Create download link
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);

      // Clean up
      setTimeout(() => URL.revokeObjectURL(blobUrl), 100);

      showNotification('Image downloaded');
    } catch (error) {
      console.error('Download failed:', error);
      showNotification('Download failed');
    }
  }

  function showNotification(message) {
    const toast = document.createElement('div');
    toast.textContent = message;
    toast.style.cssText = `
      position: fixed;
      top: 20px;
      right: 20px;
      background: rgba(0, 0, 0, 0.8);
      color: white;
      padding: 12px 20px;
      border-radius: 8px;
      font-size: 14px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      z-index: 10000;
      animation: fadeInOut 2s ease-in-out;
    `;

    // Add animation
    const style = document.createElement('style');
    style.textContent = `
      @keyframes fadeInOut {
        0% { opacity: 0; transform: translateY(-10px); }
        10% { opacity: 1; transform: translateY(0); }
        90% { opacity: 1; transform: translateY(0); }
        100% { opacity: 0; transform: translateY(-10px); }
      }
    `;
    document.head.appendChild(style);

    document.body.appendChild(toast);

    setTimeout(() => {
      if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
      if (style.parentNode) {
        style.parentNode.removeChild(style);
      }
    }, 2000);
  }

  function observePosts() {
    const observer = new MutationObserver(() => {
      updatePostsList();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    });

    updatePostsList();
  }

  function updatePostsList() {
    const feedElement = document.querySelector('main[role="main"]');
    if (!feedElement) return;

    posts = Array.from(feedElement.querySelectorAll('article')).filter(
      (article) => article.offsetHeight > 200,
    );
  }

  function handleWheel(e) {
    if (!settings.extensionEnabled) return;

    // Only handle vertical scrolling
    if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;

    // Check if we should handle slideshow navigation first (works globally)
    if (settings.scrollSlides !== 'never') {
      if (getSlideNavigationTarget(e.target)) {
        // On the homepage, only slide-scroll the currently centered post
        // to avoid accidentally scrolling a different post's carousel
        if (isOnHomepage()) {
          updatePostsList();
          const currentIndex = findCurrentPostIndex();
          const centeredPost = posts[currentIndex];
          const targetArticle = e.target.closest('article');
          if (targetArticle && centeredPost && targetArticle !== centeredPost) {
            // Target is a different post's carousel — fall through to post nav
          } else {
            e.preventDefault();
            handleSlideScroll(e.target, e.deltaY);
            return;
          }
        } else {
          e.preventDefault();
          handleSlideScroll(e.target, e.deltaY);
          return;
        }
      }
    }

    // Only do vertical post-to-post navigation on the homepage feed
    if (!isOnHomepage()) return;

    // Check if we're in a modal or popup
    if (isInModal(e.target)) return;

    // Handle post navigation
    e.preventDefault();
    handlePostScroll(e.deltaY);
  }

  function getSlideNavigationTarget(target) {
    if (settings.scrollSlides === 'arrows') {
      const arrowButton = target.closest('button');
      if (arrowButton) {
        const ariaLabel = arrowButton.getAttribute('aria-label') || '';
        const labelLower = ariaLabel.toLowerCase();
        if (
          labelLower.includes('next') ||
          labelLower.includes('previous') ||
          labelLower.includes('go to next') ||
          labelLower.includes('go to previous') ||
          labelLower.includes('go back')
        ) {
          return true;
        }
      }
    } else if (settings.scrollSlides === 'image') {
      if (
        target.tagName === 'IMG' ||
        target.closest('div._aagu') !== null ||
        target.closest('div._aagv') !== null ||
        target.closest('li[style*="transform"]') !== null
      ) {
        return true;
      }

      // Check if hovering inside the carousel area of an article or dialog
      const container =
        target.closest('article') || target.closest('div[role="dialog"]');
      if (container) {
        const nextBtn = container.querySelector(
          'button[aria-label*="Next"], button[aria-label*="next"]',
        );
        const backBtn = container.querySelector(
          'button[aria-label*="Go back"], button[aria-label*="go back"]',
        );
        const btn = nextBtn || backBtn;
        if (btn && btn.parentElement && btn.parentElement.contains(target)) {
          if (btn.parentElement !== container) {
            return true;
          }
        }
      }
    }
    return false;
  }

  function handleSlideScroll(targetElement, deltaY) {
    if (isSlideScrolling) return;

    clearTimeout(slideDebounceTimeout);
    slideDebounceTimeout = setTimeout(() => {
      const direction = deltaY > 0 ? 'next' : 'prev';
      navigateSlide(targetElement, direction);
    }, 50);
  }

  function navigateSlide(startElement, direction) {
    isSlideScrolling = true;

    let targetButton = null;
    let current = startElement;

    // Walk up the DOM tree to find the tightest scoped navigation button
    while (current && current !== document.body) {
      const buttons = current.querySelectorAll
        ? Array.from(current.querySelectorAll('button[aria-label]'))
        : [];

      for (const button of buttons) {
        const label = (button.getAttribute('aria-label') || '').toLowerCase();

        let isDirectionMatch = false;
        if (
          direction === 'next' &&
          label.includes('next') &&
          !label.includes('previous')
        ) {
          isDirectionMatch = true;
        } else if (
          direction === 'prev' &&
          (label.includes('previous') || label.includes('go back'))
        ) {
          isDirectionMatch = true;
        }

        if (isDirectionMatch && isElementVisible(button)) {
          targetButton = button;
          break;
        }
      }

      if (targetButton) break;
      current = current.parentElement;
    }

    if (targetButton) {
      targetButton.click();
    }

    setTimeout(() => {
      isSlideScrolling = false;
    }, SLIDE_DEBOUNCE_MS);
  }

  function isElementVisible(element) {
    return (
      element.offsetParent !== null &&
      element.offsetWidth > 0 &&
      element.offsetHeight > 0
    );
  }

  function handlePostScroll(deltaY) {
    // Accumulate scroll direction
    scrollAccumulator += deltaY;

    // Clear existing timeout
    clearTimeout(scrollDebounceTimeout);

    // Set new timeout to process accumulated scroll
    scrollDebounceTimeout = setTimeout(() => {
      if (isPostScrolling) {
        scrollAccumulator = 0;
        return;
      }

      // Only trigger if accumulated scroll exceeds threshold
      if (Math.abs(scrollAccumulator) < SCROLL_THRESHOLD) {
        scrollAccumulator = 0;
        return;
      }

      const direction = scrollAccumulator > 0 ? 1 : -1;
      scrollAccumulator = 0;

      processPostNavigation(direction);
    }, SCROLL_DEBOUNCE_MS);
  }

  function processPostNavigation(direction) {
    updatePostsList();

    if (posts.length === 0) return;

    // Find the current post based on viewport position
    const currentIndex = findCurrentPostIndex();

    let targetIndex;

    if (!hasScrolledOnce) {
      hasScrolledOnce = true;
      if (direction > 0) {
        // Scrolling down
        targetIndex = settings.centerFirstPost ? 0 : 1;
      } else {
        // Scrolling up from initial position - stay at top
        targetIndex = 0;
      }
    } else {
      // Calculate target based on direction and current position
      targetIndex = currentIndex + direction;
    }

    // Clamp to valid range
    targetIndex = Math.max(0, Math.min(targetIndex, posts.length - 1));

    scrollToPost(targetIndex);
  }

  function findCurrentPostIndex() {
    if (posts.length === 0) return 0;

    const viewportCenter = window.innerHeight / 2;
    let closestIndex = 0;
    let closestDistance = Infinity;

    posts.forEach((post, index) => {
      const rect = post.getBoundingClientRect();
      const postCenter = rect.top + rect.height / 2;
      const distance = Math.abs(postCenter - viewportCenter);

      if (distance < closestDistance) {
        closestDistance = distance;
        closestIndex = index;
      }
    });

    return closestIndex;
  }

  function isInModal(element) {
    return element.closest('[role="dialog"]') !== null;
  }

  function scrollToPost(index) {
    if (index < 0 || index >= posts.length) return;

    isPostScrolling = true;

    const post = posts[index];
    const rect = post.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const postCenter = rect.top + rect.height / 2;
    const viewportCenter = viewportHeight / 2;
    const scrollAmount = postCenter - viewportCenter;

    if (settings.scrollStyle === 'instant') {
      window.scrollBy({
        top: scrollAmount,
        behavior: 'instant',
      });

      // Trigger a small additional scroll to ensure Instagram's infinite scroll detects we're near the bottom
      setTimeout(() => {
        // Check if we're near the bottom and trigger lazy loading
        const scrollPosition = window.scrollY + window.innerHeight;
        const pageHeight = document.documentElement.scrollHeight;

        if (pageHeight - scrollPosition < 1000) {
          // Scroll a tiny bit more to trigger Instagram's intersection observer
          window.scrollBy({ top: 1, behavior: 'auto' });
        }

        isPostScrolling = false;
      }, 100);
    } else {
      window.scrollBy({
        top: scrollAmount,
        behavior: 'smooth',
      });
      // Wait for smooth scroll animation to complete
      setTimeout(() => {
        isPostScrolling = false;
      }, 400);
    }
  }

  initialize();
})();
