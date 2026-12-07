(() => {
  const player = document.getElementById('player');
  const selector = 'zimu-csui#DraggableSubtitleList';
  const marker = 'data-jpl-empty-zimu';
  const style = document.createElement('style');
  style.textContent = `#player:fullscreen ${selector}[${marker}]:popover-open {
    background-color: transparent !important;
    border-color: transparent !important;
  }`;
  document.head.append(style);

  // Only the empty scaffold observed in 一字幕 0.8.2 is eligible.
  // Unknown elements, including controls and non-text subtitles, keep their chrome.
  function isEmptyScaffold(host, root) {
    if (!root || host.childNodes.length) return false;
    const container = root.querySelector('div#plasmo-shadow-container');
    const overlay = container?.firstElementChild;
    const leaf = overlay?.firstElementChild;
    return container?.parentNode === root &&
      [...root.childNodes].every(n => n === container || n.nodeName === 'STYLE') &&
      container.childNodes.length === 1 &&
      overlay?.matches('div.plasmo-csui-container') &&
      overlay.childNodes.length === 1 &&
      leaf?.matches('div:not([class]):not([id]):not([style])') &&
      !leaf.hasAttributes() && !leaf.childNodes.length && !leaf.shadowRoot;
  }

  let host;
  let root;
  function update() {
    if (host) host.toggleAttribute(marker, Boolean(isEmptyScaffold(host, root)));
  }
  const contentObserver = new MutationObserver(update);
  function bind() {
    const next = player.querySelector(selector);
    if (next === host && next?.shadowRoot === root) return;
    contentObserver.disconnect();
    host?.removeAttribute(marker);
    host = next;
    root = host?.shadowRoot;
    if (host) contentObserver.observe(host, { childList: true });
    if (root) contentObserver.observe(root, {
      subtree: true, attributes: true, childList: true, characterData: true
    });
    update();
  }
  const playerObserver = new MutationObserver(bind);
  document.addEventListener('fullscreenchange', () => {
    playerObserver.disconnect();
    player.removeEventListener('toggle', bind, true);
    if (document.fullscreenElement === player) {
      playerObserver.observe(player, { subtree: true, childList: true });
      player.addEventListener('toggle', bind, true);
      bind();
    } else {
      contentObserver.disconnect();
      host?.removeAttribute(marker);
      host = root = undefined;
    }
  });
})();
