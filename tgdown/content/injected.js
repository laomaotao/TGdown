(function () {
  const logger = {
    info: (message, fileName = null) => {
      console.log(`[Tel Download] ${fileName ? `${fileName}: ` : ""}${message}`);
    },
    error: (message, fileName = null) => {
      console.error(`[Tel Download] ${fileName ? `${fileName}: ` : ""}${message}`);
    },
  };

  const DOWNLOAD_ICON = "\ue979";
  const FORWARD_ICON = "\ue99a";
  const contentRangeRegex = /^bytes (\d+)-(\d+)\/(\d+)$/;
  const REFRESH_DELAY = 500;

  const hashCode = (s) => {
    var h = 0, l = s.length, i = 0;
    if (l > 0) {
      while (i < l) {
        h = ((h << 5) - h + s.charCodeAt(i++)) | 0;
      }
    }
    return h >>> 0;
  };

  // ========== Sequential filename helper ==========
  // 使用 localStorage 维护计数器，不依赖 chrome.runtime（injected.js 在页面上下文运行，无 chrome API 权限）
  async function nextFileName(mediaType, ext) {
    return new Promise((resolve) => {
      const key = 'tel_dl_counter_' + mediaType;
      let count = parseInt(localStorage.getItem(key) || '0', 10);
      count++;
      localStorage.setItem(key, String(count));
      const num = String(count).padStart(6, '0');
      resolve(mediaType + num + '.' + ext);
    });
  }

  // ========== 纯下载函数（不做权限检查，由 content.js 负责）==========
  const tel_download_video = (url) => {
    // Resolve relative stream URLs (e.g. "stream/%7B...%7D") to absolute
    if (url && !url.startsWith("http") && !url.startsWith("blob:")) {
      url = new URL(url, location.href).href;
    }
    console.log('[Tel Download] Downloading video:', url.substring(0, 80));

    let _blobs = [];
    let _next_offset = 0;
    let _total_size = null;
    let _file_extension = "mp4";

    const videoId = (Math.random() + 1).toString(36).substring(2, 10) + "_" + Date.now().toString();
    // Sequential filename — fetched async, used once available
    let fileName = "video000000.mp4"; // placeholder until async resolves
    nextFileName("video", _file_extension).then(n => { fileName = n; });

    logger.info(`URL: ${url}`, fileName);

    const fetchNextPart = (_writable) => {
      fetch(url, {
        method: "GET",
        headers: { Range: `bytes=${_next_offset}-` },
      })
      .then((res) => {
        if (![200, 206].includes(res.status)) {
          throw new Error("Non 200/206 response: " + res.status);
        }
        const mime = res.headers.get("Content-Type").split(";")[0];
        if (!mime.startsWith("video/")) {
          throw new Error("Non video MIME: " + mime);
        }
        _file_extension = mime.split("/")[1];
        // Keep the video prefix, only update extension
        fileName = fileName.replace(/\.\w+$/, '.' + _file_extension);

        const match = res.headers.get("Content-Range").match(contentRangeRegex);
        const startOffset = parseInt(match[1]);
        const endOffset = parseInt(match[2]);
        const totalSize = parseInt(match[3]);

        if (startOffset !== _next_offset) throw "Gap detected";
        if (_total_size && totalSize !== _total_size) throw "Total size differs";

        _next_offset = endOffset + 1;
        _total_size = totalSize;

        updateProgress(videoId, fileName, ((_next_offset * 100) / _total_size).toFixed(0));
        return res.blob();
      })
      .then((resBlob) => {
        if (_writable !== null) {
          _writable.write(resBlob).then(() => {});
        } else {
          _blobs.push(resBlob);
        }
      })
      .then(() => {
        if (!_total_size) throw new Error("_total_size is NULL");
        if (_next_offset < _total_size) {
          fetchNextPart(_writable);
        } else {
          if (_writable !== null) {
            _writable.close().then(() => logger.info("Download finished", fileName));
          } else {
            save();
          }
          completeProgress(videoId);
        }
      })
      .catch((reason) => {
        logger.error(reason, fileName);
        AbortProgress(videoId);
      });
    };

    const save = () => {
      const blob = new Blob(_blobs, { type: "video/mp4" });
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      document.body.appendChild(a);
      a.href = blobUrl;
      a.download = fileName;
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(blobUrl);
      logger.info("Download triggered", fileName);
    };

    fetchNextPart(null);
    createProgressBar(videoId);
  };

  const tel_download_audio = (url) => {
    if (url && !url.startsWith("http") && !url.startsWith("blob:")) {
      url = new URL(url, location.href).href;
    }
    console.log('[Tel Download] Downloading audio:', url.substring(0, 80));

    let _blobs = [];
    let _next_offset = 0;
    let _total_size = null;
    // Sequential filename resolved async; closure captures the let binding
    let fileName = "audio000000.ogg";
    nextFileName("audio", "ogg").then(n => { fileName = n; });

    const fetchNextPart = (_writable) => {
      fetch(url, { method: "GET", headers: { Range: `bytes=${_next_offset}-` } })
      .then((res) => {
        if (res.status !== 206 && res.status !== 200) {
          logger.error("Non 200/206: " + res.status, fileName); return;
        }
        const mime = res.headers.get("Content-Type").split(";")[0];
        if (!mime.startsWith("audio/")) throw "Non audio MIME: " + mime;

        try {
          const match = res.headers.get("Content-Range").match(contentRangeRegex);
          const startOffset = parseInt(match[1]);
          const endOffset = parseInt(match[2]);
          const totalSize = parseInt(match[3]);
          if (startOffset !== _next_offset) throw "Gap detected";
          if (_total_size && totalSize !== _total_size) throw "Total size differs";
          _next_offset = endOffset + 1;
          _total_size = totalSize;
        } finally {
          return res.blob();
        }
      })
      .then((resBlob) => {
        if (_writable !== null) _writable.write(resBlob).then(() => {});
        else _blobs.push(resBlob);
      })
      .then(() => {
        if (_next_offset < _total_size) fetchNextPart(_writable);
        else {
          if (_writable !== null) _writable.close().then(() => logger.info("Finished", fileName));
          else save();
        }
      })
      .catch((reason) => logger.error(reason, fileName));
    };

    const save = () => {
      let blob = new Blob(_blobs, { type: "audio/ogg" });
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      document.body.appendChild(a);
      a.href = blobUrl;
      a.download = fileName;
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(blobUrl);
      logger.info("Download triggered", fileName);
    };

    fetchNextPart(null);
  };

  const tel_download_image = (imageUrl) => {
    console.log('[Tel Download] Downloading image:', imageUrl.substring(0, 50));

    nextFileName("image", "jpeg").then((fileName) => {
      const a = document.createElement("a");
      document.body.appendChild(a);
      a.href = imageUrl;
      a.download = fileName;
      a.click();
      document.body.removeChild(a);
      logger.info("Download triggered", fileName);
    });
  };

  logger.info("Initialized");
  // ========== 下载权限控制（与 content.js 通过 postMessage 通信）==========
  const downloadQueue = new Map();
  let requestIdCounter = 0;

  function requestDownload(url, mediaType, onApproved) {
    return new Promise((resolve, reject) => {
      const requestId = ++requestIdCounter;
      downloadQueue.set(requestId, { resolve, reject, onApproved });
      window.postMessage({ type: 'TEL_DOWNLOAD_REQUEST', requestId, url, mediaType }, '*');
    });
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    if (!e.data || e.data.type !== 'TEL_DOWNLOAD_RESPONSE') return;

    const { requestId, allowed, url, mediaType, reason } = e.data;
    const req = downloadQueue.get(requestId);
    if (!req) return;
    downloadQueue.delete(requestId);

    if (allowed) {
      req.resolve(true);
      if (req.onApproved) req.onApproved(url, mediaType);
    } else {
      req.reject(new Error(reason || '下载被拒绝'));
    }
  });



  // ========== Chat-list bubble injection (download without opening viewer) ==========
  // Injects a small download button directly on each media bubble in the chat list.
  // This works on both /k/ and /a/ and is the primary download path so that every
  // download routes through content.js → background.js for permission checking and
  // free-tier counting.

  function createBubbleDownloadBtn(onClick) {
    const btn = document.createElement("button");
    btn.className = "tel-bubble-dl tel-download";
    btn.setAttribute("title", "Download");
    btn.setAttribute("aria-label", "Download");
    btn.setAttribute("type", "button");
    btn.style.cssText = `
      position: absolute; bottom: 4px; right: 4px;
      width: 36px; height: 36px; border-radius: 50%;
      background: rgba(0,0,0,0.65); border: none; cursor: pointer;
      display: flex; align-items: center; justify-content: center;
      z-index: 999; color: #fff; font-size: 18px; line-height: 1;
    `;
    btn.innerHTML = `<span style="font-family:tgico,sans-serif">${DOWNLOAD_ICON}</span>`;
    btn.onclick = async (e) => {
      e.stopPropagation();
      e.preventDefault();
      btn.disabled = true;
      btn.style.opacity = "0.4";
      try {
        await onClick();
      } finally {
        btn.disabled = false;
        btn.style.opacity = "1";
      }
    };
    return btn;
  }

  // Helper: wait for a selector to appear in the DOM, up to `timeout` ms
  function waitForElement(selector, timeout = 4000) {
    return new Promise((resolve) => {
      const el = document.querySelector(selector);
      if (el) return resolve(el);
      const obs = new MutationObserver(() => {
        const found = document.querySelector(selector);
        if (found) { obs.disconnect(); resolve(found); }
      });
      obs.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => { obs.disconnect(); resolve(null); }, timeout);
    });
  }

  // Helper: dismiss the media viewer if it opened
  function closeMediaViewer() {
    const closeBtn = document.querySelector(
      ".media-viewer-topbar .btn-icon.tgico-close, " +
      "#MediaViewer .btn-icon.tgico-close, " +
      ".MediaViewer .close"
    );
    if (closeBtn) closeBtn.click();
  }

  function injectBubbleButtons() {
    // ---- Telegram Web K: .bubble-content-wrapper ----
    document.querySelectorAll(".bubble-content-wrapper").forEach((bubble) => {
      if (bubble.querySelector(".tel-bubble-dl")) return;

      const img     = bubble.querySelector("img.media-photo");
      const audioEl = bubble.querySelector("audio-element");
      // .video-time is Telegram Web K's duration badge — present on all video bubbles
      // The <video> element itself does NOT exist in the list; only in the viewer.
      const videoTime = bubble.querySelector(".video-time");

      if (!img || audioEl) return;

      const target = img.closest(".media-container") || img.parentElement;
      if (!target) return;
      if (getComputedStyle(target).position === "static") target.style.position = "relative";

      if (videoTime) {
        // ---- VIDEO bubble ----
        // Strategy: click the thumbnail to open the media viewer, wait for the
        // <video> element to appear inside it, grab its src, download, close viewer.
        const btn = createBubbleDownloadBtn(async () => {
          btn.innerHTML = `<span style="font-size:10px;color:#fff">...</span>`;

          try {
            // Open the viewer by clicking the thumbnail image
            img.click();

            // Wait for the viewer's <video> element to get a populated src
            const viewerVideoSelector =
              ".media-viewer-whole video, #MediaViewer video, .media-viewer-aspecter video";

            const viewerVideo = await waitForElement(viewerVideoSelector, 5000);
            if (!viewerVideo) throw new Error("Viewer video element not found");

            // src may still be empty right after element appears — poll briefly
            let src = "";
            for (let i = 0; i < 20; i++) {
              src = viewerVideo.src || viewerVideo.currentSrc
                    || viewerVideo.querySelector?.("source")?.src || "";
              if (src && src !== location.href && src !== window.location.href) break;
              await new Promise(r => setTimeout(r, 200));
            }

            // Close the viewer before we start the download
            closeMediaViewer();

            if (!src || src === location.href) {
              throw new Error("Could not read video src from viewer");
            }

            const absUrl = (src.startsWith("http") || src.startsWith("blob:"))
              ? src : new URL(src, location.href).href;

            await requestDownload(absUrl, 'video', (url) => tel_download_video(url));
          } catch (err) {
            logger.error("Video bubble download failed: " + err.message);
            closeMediaViewer();
          } finally {
            btn.innerHTML = `<span style="font-family:tgico,sans-serif">${DOWNLOAD_ICON}</span>`;
          }
        });
        target.appendChild(btn);

      } else {
        // ---- IMAGE bubble ----
        const btn = createBubbleDownloadBtn(async () => {
          await requestDownload(img.src, 'image', (url) => tel_download_image(url));
        });
        target.appendChild(btn);
      }
    });

    // ---- Telegram Web A: .media-container inside .message ----
    document.querySelectorAll(".message .media-container, .Message .media-container").forEach((container) => {
      if (container.querySelector(".tel-bubble-dl")) return;

      // On Web A, <video> IS present in the list (autoplay muted previews)
      const video = container.querySelector("video");
      const img   = container.querySelector("img:not([class*='thumb']):not([class*='poster'])");

      if (video) {
        if (getComputedStyle(container).position === "static") container.style.position = "relative";
        const btn = createBubbleDownloadBtn(async () => {
          let src = video.src || video.currentSrc
            || video.querySelector("source")?.src || "";
          if (!src || src === location.href) {
            container.querySelectorAll("[src]").forEach(el => {
              const s = el.getAttribute("src") || "";
              if (s.includes("stream/") || s.startsWith("blob:")) src = s;
            });
          }
          if (!src || src === location.href) throw new Error("No video src found");
          const absUrl = (src.startsWith("http") || src.startsWith("blob:"))
            ? src : new URL(src, location.href).href;
          await requestDownload(absUrl, 'video', (url) => tel_download_video(url));
        });
        container.appendChild(btn);
      } else if (img) {
        if (getComputedStyle(container).position === "static") container.style.position = "relative";
        const btn = createBubbleDownloadBtn(async () => {
          await requestDownload(img.src, 'image', (url) => tel_download_image(url));
        });
        container.appendChild(btn);
      }
    });
  }

  // Run on interval and also watch for new messages via MutationObserver
  setInterval(injectBubbleButtons, REFRESH_DELAY);

  const _bubbleObserver = new MutationObserver(() => injectBubbleButtons());
  _bubbleObserver.observe(document.body, { childList: true, subtree: true });

  // ========== UI 注入逻辑 ==========
  // For webz /a/ webapp
  setInterval(() => {
    const storiesContainer = document.getElementById("StoryViewer");
    if (storiesContainer) {
      const createDownloadButton = () => {
        const downloadIcon = document.createElement("i");
        downloadIcon.className = "icon icon-download";
        const downloadButton = document.createElement("button");
        downloadButton.className = "Button TkphaPyQ tiny translucent-white round tel-download";
        downloadButton.appendChild(downloadIcon);
        downloadButton.setAttribute("type", "button");
        downloadButton.setAttribute("title", "Download");
        downloadButton.setAttribute("aria-label", "Download");
        downloadButton.onclick = () => {
          const video = storiesContainer.querySelector("video");
          const videoSrc = video?.src || video?.currentSrc || video?.querySelector("source")?.src;
          if (videoSrc) tel_download_video(videoSrc);
          else {
            const images = storiesContainer.querySelectorAll("img.PVZ8TOWS");
            if (images.length > 0) {
              const imageSrc = images[images.length - 1]?.src;
              if (imageSrc) tel_download_image(imageSrc);
            }
          }
        };
        return downloadButton;
      };

      const storyHeader = storiesContainer.querySelector(".GrsJNw3y") ||
        storiesContainer.querySelector(".DropdownMenu").parentNode;
      if (storyHeader && !storyHeader.querySelector(".tel-download")) {
        storyHeader.insertBefore(createDownloadButton(), storyHeader.querySelector("button"));
      }
    }

    const mediaContainer = document.querySelector("#MediaViewer .MediaViewerSlide--active");
    const mediaViewerActions = document.querySelector("#MediaViewer .MediaViewerActions");
    if (!mediaContainer || !mediaViewerActions) return;

    const videoPlayer = mediaContainer.querySelector(".MediaViewerContent > .VideoPlayer");
    const img = mediaContainer.querySelector(".MediaViewerContent > div > img");
    const downloadIcon = document.createElement("i");
    downloadIcon.className = "icon icon-download";
    const downloadButton = document.createElement("button");
    downloadButton.className = "Button smaller translucent-white round tel-download";
    downloadButton.setAttribute("type", "button");
    downloadButton.setAttribute("title", "Download");
    downloadButton.setAttribute("aria-label", "Download");

    if (videoPlayer) {
      const videoUrl = videoPlayer.querySelector("video").currentSrc;
      downloadButton.setAttribute("data-tel-download-url", videoUrl);
      downloadButton.appendChild(downloadIcon);
      downloadButton.onclick = async () => {
        await requestDownload(videoUrl, 'video', (url) => tel_download_video(url));
      };

      const controls = videoPlayer.querySelector(".VideoPlayerControls");
      if (controls) {
        const buttons = controls.querySelector(".buttons");
        if (!buttons.querySelector("button.tel-download")) {
          const spacer = buttons.querySelector(".spacer");
          spacer.after(downloadButton);
        }
      }

      if (mediaViewerActions.querySelector("button.tel-download")) {
        const telDownloadButton = mediaViewerActions.querySelector("button.tel-download");
        if (mediaViewerActions.querySelectorAll('button[title="Download"]').length > 1) {
          mediaViewerActions.querySelector("button.tel-download").remove();
          mediaViewerActions.querySelectorAll('button[title="Download"]:not(.tel-download)')
            .forEach(b => b.style.display = 'none');
          const freshBtn = downloadButton.cloneNode(true);
          freshBtn.onclick = async () => {
            await requestDownload(videoUrl, 'video', (url) => tel_download_video(url));
          };
          mediaViewerActions.prepend(freshBtn);
        } else if (telDownloadButton.getAttribute("data-tel-download-url") !== videoUrl) {
          telDownloadButton.onclick = async () => {
            await requestDownload(videoUrl, 'video', (url) => tel_download_video(url));
          };
          telDownloadButton.setAttribute("data-tel-download-url", videoUrl);
        }
      } else {
        mediaViewerActions.querySelectorAll('button[title="Download"]:not(.tel-download)')
          .forEach(b => b.style.display = 'none');
        mediaViewerActions.prepend(downloadButton);
      }
    } else if (img && img.src) {
      downloadButton.setAttribute("data-tel-download-url", img.src);
      downloadButton.appendChild(downloadIcon);
      downloadButton.onclick = async () => {
        await requestDownload(img.src, 'image', (url) => tel_download_image(url));
      };

      if (mediaViewerActions.querySelector("button.tel-download")) {
        const telDownloadButton = mediaViewerActions.querySelector("button.tel-download");
        if (mediaViewerActions.querySelectorAll('button[title="Download"]').length > 1) {
          mediaViewerActions.querySelector("button.tel-download").remove();
          mediaViewerActions.querySelectorAll('button[title="Download"]:not(.tel-download)')
            .forEach(b => b.style.display = 'none');
          const freshBtn = downloadButton.cloneNode(true);
          freshBtn.onclick = async () => {
            await requestDownload(img.src, 'image', (url) => tel_download_image(url));
          };
          mediaViewerActions.prepend(freshBtn);
        } else if (telDownloadButton.getAttribute("data-tel-download-url") !== img.src) {
          telDownloadButton.onclick = async () => {
            await requestDownload(img.src, 'image', (url) => tel_download_image(url));
          };
          telDownloadButton.setAttribute("data-tel-download-url", img.src);
        }
      } else {
        mediaViewerActions.querySelectorAll('button[title="Download"]:not(.tel-download)')
          .forEach(b => b.style.display = 'none');
        mediaViewerActions.prepend(downloadButton);
      }
    }
  }, REFRESH_DELAY);

  // For webk /k/ webapp
  setInterval(() => {
    const pinnedAudio = document.body.querySelector(".pinned-audio");
    let dataMid;
    let downloadButtonPinnedAudio = document.body.querySelector("._tel_download_button_pinned_container") ||
      document.createElement("button");
    if (pinnedAudio) {
      dataMid = pinnedAudio.getAttribute("data-mid");
      downloadButtonPinnedAudio.className = "btn-icon tgico-download _tel_download_button_pinned_container";
      downloadButtonPinnedAudio.innerHTML = `<span class="tgico button-icon">${DOWNLOAD_ICON}</span>`;
    }
    const audioElements = document.body.querySelectorAll("audio-element");
    audioElements.forEach((audioElement) => {
      const bubble = audioElement.closest(".bubble");
      if (!bubble || bubble.querySelector("._tel_download_button_pinned_container")) return;
      if (dataMid && downloadButtonPinnedAudio.getAttribute("data-mid") !== dataMid &&
        audioElement.getAttribute("data-mid") === dataMid) {
        const link = audioElement.audio && audioElement.audio.getAttribute("src");
        const isAudio = audioElement.audio && audioElement.audio instanceof HTMLAudioElement;
        downloadButtonPinnedAudio.onclick = async (e) => {
          e.stopPropagation();
          if (isAudio) {
            await requestDownload(link, 'audio', (url) => tel_download_audio(url));
          } else {
            await requestDownload(link, 'video', (url) => tel_download_video(url));
          }
        };
        downloadButtonPinnedAudio.setAttribute("data-mid", dataMid);
        if (link) {
          pinnedAudio.querySelector(".pinned-container-wrapper-utils").appendChild(downloadButtonPinnedAudio);
        }
      }
    });

    const storiesContainer = document.getElementById("stories-viewer");
    if (storiesContainer) {
      const createDownloadButton = () => {
        const downloadButton = document.createElement("button");
        downloadButton.className = "btn-icon rp tel-download";
        downloadButton.innerHTML = `<span class="tgico">${DOWNLOAD_ICON}</span><div class="c-ripple"></div>`;
        downloadButton.setAttribute("type", "button");
        downloadButton.setAttribute("title", "Download");
        downloadButton.setAttribute("aria-label", "Download");
        downloadButton.onclick = async () => {
          const video = storiesContainer.querySelector("video.media-video");
          const videoSrc = video?.src || video?.currentSrc || video?.querySelector("source")?.src;
          if (videoSrc) {
            await requestDownload(videoSrc, 'video', (url) => tel_download_video(url));
          } else {
            const imageSrc = storiesContainer.querySelector("img.media-photo")?.src;
            if (imageSrc) await requestDownload(imageSrc, 'image', (url) => tel_download_image(url));
          }
        };
        return downloadButton;
      };

      const storyHeader = storiesContainer.querySelector("[class^='_ViewerStoryHeaderRight']");
      if (storyHeader && !storyHeader.querySelector(".tel-download")) {
        storyHeader.prepend(createDownloadButton());
      }
      const storyFooter = storiesContainer.querySelector("[class^='_ViewerStoryFooterRight']");
      if (storyFooter && !storyFooter.querySelector(".tel-download")) {
        storyFooter.prepend(createDownloadButton());
      }
    }

    const mediaContainer = document.querySelector(".media-viewer-whole");
    if (!mediaContainer) return;
    const mediaAspecter = mediaContainer.querySelector(".media-viewer-movers .media-viewer-aspecter");
    const mediaButtons = mediaContainer.querySelector(".media-viewer-topbar .media-viewer-buttons");
    if (!mediaAspecter || !mediaButtons) return;

    // Do NOT unhide Telegram's native hidden buttons — we inject our own
    // custom .tel-download button so all clicks route through content.js
    // for permission checks and download counting.
    // (Unhiding the native button would bypass the CHECK_DOWNLOAD message.)
    const hiddenButtons = mediaButtons.querySelectorAll("button.btn-icon.hide");
    let onDownload = null;
    for (const btn of hiddenButtons) {
      if (btn.textContent === FORWARD_ICON) {
        // Only restore the forward button (harmless)
        btn.classList.remove("hide");
        btn.classList.add("tgico-forward");
      }
      // Leave the native download button hidden — our custom button handles it
    }

    if (mediaAspecter.querySelector(".ckin__player")) {
      const controls = mediaAspecter.querySelector(".default__controls.ckin__controls");
      if (controls && !controls.querySelector(".tel-download")) {
        const brControls = controls.querySelector(".bottom-controls .right-controls");
        const downloadButton = document.createElement("button");
        downloadButton.className = "btn-icon default__button tgico-download tel-download";
        downloadButton.innerHTML = `<span class="tgico">${DOWNLOAD_ICON}</span>`;
        downloadButton.setAttribute("type", "button");
        downloadButton.setAttribute("title", "Download");
        downloadButton.setAttribute("aria-label", "Download");
        const videoSrc = mediaAspecter.querySelector("video").src;
        downloadButton.onclick = onDownload || (async () => {
          await requestDownload(videoSrc, 'video', (url) => tel_download_video(url));
        });
        brControls.prepend(downloadButton);
      }
    } else if (mediaAspecter.querySelector("video") &&
      !mediaButtons.querySelector("button.btn-icon.tgico-download")) {
      const downloadButton = document.createElement("button");
      downloadButton.className = "btn-icon tgico-download tel-download";
      downloadButton.innerHTML = `<span class="tgico button-icon">${DOWNLOAD_ICON}</span>`;
      downloadButton.setAttribute("type", "button");
      downloadButton.setAttribute("title", "Download");
      downloadButton.setAttribute("aria-label", "Download");
      const videoSrc = mediaAspecter.querySelector("video").src;
      downloadButton.onclick = onDownload || (async () => {
        await requestDownload(videoSrc, 'video', (url) => tel_download_video(url));
      });
      mediaButtons.prepend(downloadButton);
    } else if (!mediaButtons.querySelector("button.btn-icon.tgico-download")) {
      if (!mediaAspecter.querySelector("img.thumbnail") || !mediaAspecter.querySelector("img.thumbnail").src) return;
      const downloadButton = document.createElement("button");
      downloadButton.className = "btn-icon tgico-download tel-download";
      downloadButton.innerHTML = `<span class="tgico button-icon">${DOWNLOAD_ICON}</span>`;
      downloadButton.setAttribute("type", "button");
      downloadButton.setAttribute("title", "Download");
      downloadButton.setAttribute("aria-label", "Download");
      const imgSrc = mediaAspecter.querySelector("img.thumbnail").src;
      downloadButton.onclick = onDownload || (async () => {
        await requestDownload(imgSrc, 'image', (url) => tel_download_image(url));
      });
      mediaButtons.prepend(downloadButton);
    }
  }, REFRESH_DELAY);

  // ========== Progress bar functions ==========
  (function setupProgressBar() {
    const body = document.querySelector("body");
    const container = document.createElement("div");
    container.id = "tel-downloader-progress-bar-container";
    container.style.cssText = `
      position: fixed; bottom: 20px; right: 20px;
      z-index: ${location.pathname.startsWith("/k/") ? 4 : 1600};
      display: flex; flex-direction: column; gap: 8px;
      font-family: sans-serif; font-size: 13px;
    `;
    body.appendChild(container);
  })();

  function createProgressBar(videoId) {
    const container = document.getElementById("tel-downloader-progress-bar-container");
    if (!container || document.getElementById("tel-pb-" + videoId)) return;
    const bar = document.createElement("div");
    bar.id = "tel-pb-" + videoId;
    bar.style.cssText = `
      background: rgba(30,30,30,0.92); color: #fff; border-radius: 8px;
      padding: 8px 14px; min-width: 200px; box-shadow: 0 2px 8px rgba(0,0,0,0.4);
    `;
    bar.innerHTML = `
      <div class="tel-pb-name" style="margin-bottom:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px"></div>
      <div style="background:#444;border-radius:4px;height:6px;overflow:hidden">
        <div class="tel-pb-fill" style="background:#3390ec;height:100%;width:0%;transition:width 0.2s"></div>
      </div>
      <div class="tel-pb-pct" style="margin-top:4px;text-align:right;color:#aaa">0%</div>
    `;
    container.appendChild(bar);
  }

  function updateProgress(videoId, fileName, percent) {
    const bar = document.getElementById("tel-pb-" + videoId);
    if (!bar) return;
    bar.querySelector(".tel-pb-name").textContent = fileName || "";
    bar.querySelector(".tel-pb-fill").style.width = percent + "%";
    bar.querySelector(".tel-pb-pct").textContent = percent + "%";
  }

  function completeProgress(videoId) {
    const bar = document.getElementById("tel-pb-" + videoId);
    if (!bar) return;
    bar.querySelector(".tel-pb-fill").style.background = "#4caf50";
    bar.querySelector(".tel-pb-pct").textContent = "✓ Done";
    setTimeout(() => bar && bar.remove(), 2500);
  }

  function AbortProgress(videoId) {
    const bar = document.getElementById("tel-pb-" + videoId);
    if (!bar) return;
    bar.querySelector(".tel-pb-fill").style.background = "#e53935";
    bar.querySelector(".tel-pb-pct").textContent = "✗ Error";
    setTimeout(() => bar && bar.remove(), 3000);
  }

  logger.info("Completed script setup.");
})();