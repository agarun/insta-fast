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
    const article = e.target.closest('article');
    if (article && posts.includes(article)) {
      hoveredPost = article;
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
    } else if (settings.extensionEnabled && isOnHomepage()) {
      if (matchesHotkey(e, hotkeys.prevPost)) {
        e.preventDefault();
        navigatePost(-1);
      } else if (matchesHotkey(e, hotkeys.nextPost)) {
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

  async function downloadCurrentImage() {
    if (!hoveredPost) {
      showNotification('No post hovered');
      return;
    }

    try {
      // Find the highest resolution image in the hovered post
      const images = hoveredPost.querySelectorAll('img');
      let highestResImage = null;
      let maxResolution = 0;

      for (const img of images) {
        // Skip small images (like profile pictures)
        if (img.naturalWidth < 200 || img.naturalHeight < 200) continue;

        const resolution = img.naturalWidth * img.naturalHeight;
        if (resolution > maxResolution) {
          maxResolution = resolution;
          highestResImage = img;
        }
      }

      if (!highestResImage) {
        showNotification('No image found');
        return;
      }

      // Get the highest quality src
      const srcset = highestResImage.srcset;
      let imageUrl = highestResImage.src;

      if (srcset) {
        // Parse srcset to find the highest resolution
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

      // Extract a filename from the post (use timestamp as fallback)
      const timestamp = Date.now();
      const filename = `instagram_${timestamp}.jpg`;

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
      (article) => article.offsetHeight > 200
    );
  }

  function handleWheel(e) {
    if (!settings.extensionEnabled) return;

    // Only work on the homepage
    if (!isOnHomepage()) return;

    // Only handle vertical scrolling
    if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;

    // Check if we're in a modal or popup
    if (isInModal(e.target)) return;

    // Check if we should handle slideshow navigation first
    if (settings.scrollSlides !== 'never') {
      const slideTarget = getSlideNavigationTarget(e.target);
      if (slideTarget) {
        e.preventDefault();
        handleSlideScroll(slideTarget, e.deltaY);
        return;
      }
    }

    // Handle post navigation
    e.preventDefault();
    handlePostScroll(e.deltaY);
  }

  function getSlideNavigationTarget(target) {
    if (settings.scrollSlides === 'arrows') {
      // Check if hovering over navigation arrows - use case-insensitive matching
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
          return arrowButton.closest('article');
        }
      }
    } else if (settings.scrollSlides === 'image') {
      const articleElement = target.closest('article');
      if (articleElement) {
        // Check if this post has a carousel
        const nextBtn = articleElement.querySelector('button[aria-label*="Next"], button[aria-label*="next"]');
        const backBtn = articleElement.querySelector('button[aria-label*="Go back"], button[aria-label*="go back"]');
        const btn = nextBtn || backBtn;

        if (btn) {
          let isOnImage = false;
          
          // 1. Check if hovering within the carousel container (wrapper of the buttons)
          if (btn.parentElement && btn.parentElement.contains(target)) {
            isOnImage = true;
          }
          
          // 2. Check common Instagram image wrappers or direct IMG tag
          if (!isOnImage) {
            isOnImage = target.tagName === 'IMG' ||
              target.closest('div._aagu') !== null ||
              target.closest('div._aagv') !== null ||
              target.closest('li[style*="transform"]') !== null;
          }

          if (isOnImage) {
            return articleElement;
          }
        }
      }
    }
    return null;
  }

  function handleSlideScroll(postElement, deltaY) {
    if (isSlideScrolling) return;

    // Debounce slide navigation
    clearTimeout(slideDebounceTimeout);
    slideDebounceTimeout = setTimeout(() => {
      const direction = deltaY > 0 ? 'next' : 'prev';
      navigateSlide(postElement, direction);
    }, 50);
  }

  function navigateSlide(postElement, direction) {
    isSlideScrolling = true;

    // Find navigation buttons with more flexible selectors
    const allButtons = postElement.querySelectorAll('button[aria-label]');
    let targetButton = null;

    for (const button of allButtons) {
      const label = (button.getAttribute('aria-label') || '').toLowerCase();

      if (direction === 'next') {
        if (label.includes('next') && !label.includes('previous')) {
          targetButton = button;
          break;
        }
      } else {
        if (label.includes('previous') || label.includes('go back')) {
          targetButton = button;
          break;
        }
      }
    }

    if (targetButton && isElementVisible(targetButton)) {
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
