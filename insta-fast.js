(function () {
  'use strict';

  const DEFAULTS = {
    extensionEnabled: true,
    skipFirstPost: true,
    scrollSlides: true,
    scrollStyle: 'instant',
    hotkeys: {
      toggleExtension: { key: 'k', ctrl: false },
      prevPost: { key: 'e', ctrl: false },
      nextPost: { key: 'd', ctrl: false },
      prevSlide: { key: 'r', ctrl: false },
      nextSlide: { key: 'f', ctrl: false },
      downloadMedia: { key: 'g', ctrl: false },
    },
  };

  const SELECTORS = {
    post: 'article',
    main: 'main[role="main"], main',
    media: 'img, video',
    dialog: '[role="dialog"]',
    profileLink: 'a[href^="/"][href$="/"]',
    next: 'button[aria-label*="Next" i]',
    prev:
      'button[aria-label*="Previous" i], button[aria-label*="Go back" i]',
  };

  const state = {
    settings: structuredClone(DEFAULTS),
    hovered: null,
    posts: [],
    firstJumpDone: false,
    postLocked: false,
    slideLocked: false,
    slideWheelIdle: 0,
    wheelTotal: 0,
    wheelTimer: 0,
    pointer: null,
    observer: null,
  };

  chrome.storage.sync.get(DEFAULTS, (stored) => {
    state.settings = {
      ...DEFAULTS,
      ...stored,
      hotkeys: { ...DEFAULTS.hotkeys, ...(stored.hotkeys || {}) },
    };
    bind();
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.action !== 'settingsChanged') return;
    const settings = message.settings || {};
    state.settings = {
      ...DEFAULTS,
      ...settings,
      hotkeys: { ...DEFAULTS.hotkeys, ...(settings.hotkeys || {}) },
    };
  });

  function bind() {
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeydown);
    document.addEventListener('pointerover', (event) => {
      state.hovered = event.target;
    });
    document.addEventListener('pointermove', (event) => {
      state.pointer = { x: event.clientX, y: event.clientY };
    });

    state.observer = new MutationObserver(refreshPosts);
    state.observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    refreshPosts();
  }

  function onWheel(event) {
    if (!state.settings.extensionEnabled || isEditable(event.target)) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;

    const overSlide = state.settings.scrollSlides && isSlideScrollTarget(event.target);

    if (overSlide) {
      event.preventDefault();

      clearTimeout(state.slideWheelIdle);
      state.slideWheelIdle = setTimeout(() => {
        state.slideLocked = false;
      }, 120);

      if (state.slideLocked) return;

      const centeredPost = centeredPostOnFeed();
      const targetPost = event.target.closest?.(SELECTORS.post);

      if (!centeredPost || !targetPost || centeredPost === targetPost) {
        navigateSlide(event.target, event.deltaY > 0 ? 1 : -1);
        return;
      }
    }

    const media = event.target.closest?.(SELECTORS.media);
    if (media) {
      const centeredPost = centeredPostOnFeed();
      const targetPost = event.target.closest?.(SELECTORS.post);
      if (centeredPost && targetPost && centeredPost !== targetPost) return;

      if (state.settings.scrollSlides && navigateSlide(media, event.deltaY > 0 ? 1 : -1)) {
        event.preventDefault();
      }
      return;
    }

    if (event.target.closest?.(SELECTORS.dialog)) return;
    if (!isFeedLikePage()) return;

    event.preventDefault();
    queuePostJump(event.deltaY > 0 ? 1 : -1);
  }

  function onKeydown(event) {
    if (isEditable(event.target)) return;

    const { hotkeys } = state.settings;

    if (matchesHotkey(event, hotkeys.toggleExtension)) {
      event.preventDefault();
      state.settings.extensionEnabled = !state.settings.extensionEnabled;
      chrome.storage.sync.set({ extensionEnabled: state.settings.extensionEnabled });
      return;
    }

    if (!state.settings.extensionEnabled) return;

    if (matchesHotkey(event, hotkeys.prevPost)) {
      event.preventDefault();
      jumpPost(-1);
    } else if (matchesHotkey(event, hotkeys.nextPost)) {
      event.preventDefault();
      jumpPost(1);
    } else if (matchesHotkey(event, hotkeys.prevSlide)) {
      event.preventDefault();
      navigateSlide(state.hovered, -1);
    } else if (matchesHotkey(event, hotkeys.nextSlide)) {
      event.preventDefault();
      navigateSlide(state.hovered, 1);
    } else if (matchesHotkey(event, hotkeys.downloadMedia)) {
      event.preventDefault();
      downloadHoveredMedia();
    }
  }

  function matchesHotkey(event, hotkey) {
    if (!hotkey?.key) return false;
    return (
      event.key.toLowerCase() === hotkey.key.toLowerCase() &&
      event.ctrlKey === Boolean(hotkey.ctrl) &&
      !event.altKey &&
      !event.metaKey &&
      !event.shiftKey
    );
  }

  function queuePostJump(direction) {
    state.wheelTotal += direction;
    clearTimeout(state.wheelTimer);
    state.wheelTimer = setTimeout(() => {
      const finalDirection = state.wheelTotal > 0 ? 1 : -1;
      state.wheelTotal = 0;
      jumpPost(finalDirection);
    }, 90);
  }

  function jumpPost(direction) {
    if (state.postLocked) return;

    refreshPosts();
    if (!state.posts.length) return;

    let index = currentPostIndex();
    if (!state.firstJumpDone) {
      state.firstJumpDone = true;
      index = direction > 0 && state.settings.skipFirstPost ? index + 1 : index;
    } else {
      index += direction;
    }

    index = clamp(index, 0, state.posts.length - 1);
    scrollToPost(state.posts[index]);
  }

  function refreshPosts() {
    const root = document.querySelector(SELECTORS.main) || document.body;
    state.posts = Array.from(root.querySelectorAll(SELECTORS.post)).filter(
      (post) => post.offsetHeight > 240 && post.querySelector(SELECTORS.media),
    );
  }

  function currentPostIndex() {
    const center = window.innerHeight / 2;
    let bestIndex = 0;
    let bestDistance = Infinity;

    state.posts.forEach((post, index) => {
      const rect = post.getBoundingClientRect();
      const distance = Math.abs(rect.top + rect.height / 2 - center);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = index;
      }
    });

    return bestIndex;
  }

  function scrollToPost(post) {
    state.postLocked = true;
    const rect = post.getBoundingClientRect();
    const top = rect.top + rect.height / 2 - window.innerHeight / 2;

    window.scrollBy({ top, behavior: state.settings.scrollStyle });

    setTimeout(() => {
      if (nearPageBottom()) window.scrollBy({ top: 1, behavior: 'auto' });
      state.postLocked = false;
    }, state.settings.scrollStyle === 'smooth' ? 420 : 80);
  }

  function navigateSlide(start, direction) {
    if (!start || state.slideLocked) return false;

    const button = findSlideButton(start, direction);
    if (!button) return false;

    state.slideLocked = true;
    button.click();
    return true;
  }

  function isSlideScrollTarget(target) {
    if (!target?.closest) return false;
    if (target.closest(SELECTORS.media)) return true;
    if (target.closest('div._aagu, div._aagv, li[style*="transform"]')) return true;

    const container = mediaContainer(target);
    const button = container?.querySelector?.(`${SELECTORS.next}, ${SELECTORS.prev}`);
    return Boolean(button?.parentElement?.contains(target));
  }

  function findSlideButton(start, direction) {
    let current = start;
    while (current && current !== document.body) {
      const buttons = current.querySelectorAll
        ? visibleElements(current.querySelectorAll('button[aria-label]'))
        : [];

      for (const button of buttons) {
        const label = (button.getAttribute('aria-label') || '').toLowerCase();
        const isNext = label.includes('next') && !label.includes('previous');
        const isPrev = label.includes('previous') || label.includes('go back');
        if ((direction > 0 && isNext) || (direction < 0 && isPrev)) return button;
      }

      current = current.parentElement;
    }

    return null;
  }

  async function downloadHoveredMedia() {
    const target = state.pointer
      ? document.elementFromPoint(state.pointer.x, state.pointer.y)
      : state.hovered;
    const media = mediaAtPointer() || bestMedia(mediaContainer(target) || pageContainer(), target);
    if (!media) return;

    const container = mediaContainer(media) || pageContainer();
    const shortcode = findShortcode(media, container);
    const item = await mediaInfo(shortcode);
    const match = item ? matchMediaItem(item, media, shortcode) : null;
    const source = (match && sourceFromItem(match.node)) || domSource(media);
    if (!source?.url) return;

    const author = (item && authorsFromItem(item)) || authorsFor(container);

    chrome.runtime.sendMessage({
      action: 'downloadMedia',
      url: source.url,
      filename: filenameFor(author, shortcode, match?.index, source.ext),
    });
  }

  function mediaAtPointer() {
    if (!state.pointer) return null;
    for (const element of document.elementsFromPoint(state.pointer.x, state.pointer.y)) {
      if (element.matches(SELECTORS.media) && isRealMedia(element)) return element;
    }
    return null;
  }

  function domSource(media) {
    if (media.tagName === 'VIDEO') {
      for (const url of [media.currentSrc, media.src]) {
        if (url && !url.startsWith('blob:')) return { url, ext: 'mp4' };
      }
      if (media.poster) return { url: media.poster, ext: extensionFromUrl(media.poster, 'jpg') };
      return null;
    }

    const url = bestImageUrl(media);
    return url ? { url, ext: extensionFromUrl(url, 'jpg') } : null;
  }

  function bestImageUrl(img) {
    const candidates = (img.srcset || '')
      .split(',')
      .map((item) => {
        const [url, width = '0w'] = item.trim().split(/\s+/);
        return { url, width: parseInt(width, 10) || 0 };
      })
      .filter((item) => item.url);

    candidates.sort((a, b) => b.width - a.width);
    return candidates[0]?.url || img.currentSrc || img.src;
  }

  async function mediaInfo(shortcode) {
    if (!shortcode) return null;

    const mediaId = shortcodeToMediaId(shortcode);
    const headers = {
      'X-IG-App-ID': sessionStorage.getItem('__ig_app_id') || '936619743392459',
      'X-Requested-With': 'XMLHttpRequest',
    };

    for (const url of [
      `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
      `https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`,
    ]) {
      try {
        const response = await fetch(url, { headers, credentials: 'include' });
        if (!response.ok) continue;
        const data = await response.json();
        const item = data.items?.[0] || normalizeGraphql(data.graphql?.shortcode_media);
        if (item) return item;
      } catch (_error) {
        continue;
      }
    }

    return null;
  }

  function normalizeGraphql(node) {
    if (!node) return null;
    const convert = (entry) => ({
      video_versions: entry.video_url ? [{ url: entry.video_url }] : undefined,
      image_versions2: {
        candidates: (entry.display_resources || [{ src: entry.display_url }]).map((resource) => ({
          url: resource.src,
          width: resource.config_width || 0,
          height: resource.config_height || 0,
        })),
      },
    });
    return {
      ...convert(node),
      user: node.owner,
      carousel_media: node.edge_sidecar_to_children?.edges.map((edge) => convert(edge.node)),
    };
  }

  function matchMediaItem(item, media, shortcode) {
    const slides = item.carousel_media;
    if (!slides?.length) return { node: item, index: null };

    if (media.tagName === 'IMG') {
      const stem = urlStem(media.currentSrc || media.src);
      const index = slides.findIndex((slide) =>
        (slide.image_versions2?.candidates || []).some((candidate) => urlStem(candidate.url) === stem),
      );
      if (index >= 0) return { node: slides[index], index };
    }

    const index = slideIndex(media, slides.length, shortcode);
    if (index !== null) return { node: slides[index], index };

    if (media.tagName === 'VIDEO') {
      const videos = slides.filter((slide) => slide.video_versions?.length);
      if (videos.length === 1) return { node: videos[0], index: slides.indexOf(videos[0]) };
    }

    return null;
  }

  function slideIndex(media, count, shortcode) {
    const valid = (index) => Number.isInteger(index) && index >= 0 && index < count;

    const slide = media.closest('li');
    const offset = parseFloat(slide?.style.transform.match(/translateX\((-?[\d.]+)px\)/)?.[1]);
    const width = slide?.getBoundingClientRect().width;
    if (Number.isFinite(offset) && width > 1) {
      const index = Math.round(offset / width);
      if (valid(index) && Math.abs(offset - index * width) < 2) return index;
    }

    const dotIndex = activeDotIndex(slide || media, count);
    if (valid(dotIndex)) return dotIndex;

    if (shortcode && shortcode === pathShortcode()) {
      const param = parseInt(new URLSearchParams(location.search).get('img_index'), 10) - 1;
      if (valid(param)) return param;
    }

    return null;
  }

  function activeDotIndex(start, count) {
    let node = start.parentElement;
    for (let depth = 0; node && depth < 12; depth += 1, node = node.parentElement) {
      for (const row of node.querySelectorAll('div')) {
        const dots = Array.from(row.children);
        if (dots.length !== count || count < 2) continue;
        const tiny = dots.every((dot) => {
          const rect = dot.getBoundingClientRect();
          return rect.width > 0 && rect.width < 12 && rect.height < 12;
        });
        if (!tiny) continue;

        const classCounts = new Map();
        dots.forEach((dot) => classCounts.set(dot.className, (classCounts.get(dot.className) || 0) + 1));
        const active = dots.filter((dot) => classCounts.get(dot.className) === 1);
        if (active.length === 1) return dots.indexOf(active[0]);
      }
      if (node.matches(`${SELECTORS.post}, ${SELECTORS.dialog}`)) break;
    }
    return null;
  }

  function sourceFromItem(node) {
    const video = largest(node.video_versions);
    if (video?.url) return { url: decodeEscapedUrl(video.url), ext: 'mp4' };

    const image = largest(node.image_versions2?.candidates);
    if (image?.url) {
      const url = decodeEscapedUrl(image.url);
      return { url, ext: extensionFromUrl(url, 'jpg') };
    }

    return null;
  }

  function largest(versions) {
    if (!versions?.length) return null;
    return versions.reduce((best, version) =>
      (version.width || 0) * (version.height || 0) > (best.width || 0) * (best.height || 0)
        ? version
        : best,
    );
  }

  function urlStem(url) {
    try {
      return new URL(url, location.href).pathname.split('/').pop();
    } catch (_error) {
      return '';
    }
  }

  function authorsFromItem(item) {
    const names = [];
    addName(names, item.user?.username);
    for (const user of item.coauthor_producers || []) addName(names, user?.username);
    return names.length ? names.join('_') : '';
  }

  function bestMedia(container, pointerTarget) {
    if (!container) return null;

    const hoveredMedia = pointerTarget?.closest?.(SELECTORS.media);
    if (hoveredMedia && container.contains(hoveredMedia) && isRealMedia(hoveredMedia)) {
      return hoveredMedia;
    }

    const media = visibleElements(container.querySelectorAll(SELECTORS.media))
      .filter(isRealMedia)
      .map((element) => ({ element, score: mediaScore(element, container) }))
      .sort((a, b) => b.score - a.score);

    return media[0]?.element || null;
  }

  function mediaScore(element, container) {
    const rect = element.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const centerDistance = Math.abs(
      rect.left + rect.width / 2 - (containerRect.left + containerRect.width / 2),
    );
    return rect.width * rect.height - centerDistance * 200;
  }

  function isRealMedia(element) {
    const rect = element.getBoundingClientRect();
    if (rect.width < 180 || rect.height < 180) return false;
    if (element.tagName === 'IMG' && /profile picture/i.test(element.alt || '')) return false;
    return true;
  }

  function mediaContainer(start) {
    if (!start?.closest) return null;

    if (location.pathname.includes('/direct/')) {
      const button = start.closest('[role="button"]');
      if (button?.querySelector?.(SELECTORS.media)) return button;
    }

    return (
      start.closest(SELECTORS.post) ||
      start.closest(SELECTORS.dialog) ||
      start.closest('[role="listitem"]') ||
      start.closest(SELECTORS.main)
    );
  }

  function pageContainer() {
    return document.querySelector(SELECTORS.post) || document.querySelector(SELECTORS.main);
  }

  function authorsFor(container) {
    if (location.pathname.includes('/direct/')) {
      return nearbyDmAuthor(container) || 'instagram';
    }

    const header = container?.querySelector('header') || container;
    const names = [];

    for (const img of header?.querySelectorAll('img[alt*="profile picture" i]') || []) {
      addName(names, img.alt.match(/^(.+?)'s profile picture/i)?.[1]);
    }

    if (!names.length) {
      for (const link of header?.querySelectorAll(SELECTORS.profileLink) || []) {
        const username = link.getAttribute('href')?.replaceAll('/', '');
        if (isUsername(username)) {
          addName(names, username);
          break;
        }
      }
    }

    if (!names.length) {
      for (const img of container?.querySelectorAll('img[alt]') || []) {
        const match = img.alt.match(/(?:Photo|Video)(?: shared)? by ([\w.]+)/i)?.[1];
        if (match) {
          addName(names, match);
          break;
        }
      }
    }

    return names.length ? names.join('_') : 'instagram';
  }

  function nearbyDmAuthor(container) {
    let node = container;
    for (let depth = 0; node && depth < 8; depth += 1, node = node.parentElement) {
      const img = node.querySelector?.('img[alt*="profile picture" i]');
      const name = img?.alt.match(/^(.+?)'s profile picture/i)?.[1];
      if (name) return name;
    }
    return '';
  }

  function addName(names, value) {
    const name = sanitizePart(value);
    if (name && !names.includes(name)) names.push(name);
  }

  function filenameFor(author, shortcode, index, ext) {
    const parts = [sanitizePart(author) || 'instagram'];
    if (shortcode) {
      parts.push(sanitizePart(shortcode));
      if (Number.isInteger(index)) parts.push(String(index + 1));
    } else {
      parts.push(String(Date.now()));
    }
    return `${parts.join('_')}.${ext}`;
  }

  function findShortcode(media, container) {
    const linked = shortcodeFromHref(media?.closest?.('a[href]')?.getAttribute('href'));
    if (linked) return linked;

    const fromPath = pathShortcode();
    if (fromPath) return fromPath;

    for (const link of container?.querySelectorAll('a[href]') || []) {
      const match = shortcodeFromHref(link.getAttribute('href'));
      if (match) return match;
    }

    return null;
  }

  function pathShortcode() {
    return location.pathname.match(/^\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)/)?.[1] || null;
  }

  function shortcodeFromHref(href) {
    return href?.match(/\/(?:p|reels?|tv)\/([\w-]+)/)?.[1] || null;
  }

  function shortcodeToMediaId(shortcode) {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let id = 0n;
    for (const char of shortcode) id = id * 64n + BigInt(alphabet.indexOf(char));
    return id.toString();
  }

  function visibleElements(elements) {
    return Array.from(elements).filter((element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.opacity !== '0';
    });
  }

  function isFeedLikePage() {
    return (
      location.pathname === '/' ||
      location.pathname.startsWith('/explore') ||
      location.pathname.startsWith('/reels') ||
      state.posts.length > 1
    );
  }

  function centeredPostOnFeed() {
    if (location.pathname !== '/') return null;
    refreshPosts();
    return state.posts[currentPostIndex()] || null;
  }

  function isEditable(element) {
    return Boolean(element?.closest?.('input, textarea, select, [contenteditable="true"]'));
  }

  function nearPageBottom() {
    return document.documentElement.scrollHeight - (scrollY + innerHeight) < 1000;
  }

  function extensionFromUrl(url, fallback) {
    const ext = new URL(url, location.href).pathname.match(/\.([a-z0-9]{3,4})$/i)?.[1];
    return ext || fallback;
  }

  function decodeEscapedUrl(url) {
    return url.replaceAll('\\u0026', '&').replaceAll('\\/', '/');
  }

  function sanitizePart(value) {
    return String(value || '')
      .trim()
      .replace(/^@/, '')
      .replace(/[^\w.-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 90);
  }

  function isUsername(value) {
    return /^[\w.]{1,30}$/.test(value || '') && !['p', 'reel', 'tv', 'direct', 'explore'].includes(value);
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }
})();
