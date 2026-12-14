/* StellChat application controller: chat history, delayed delivery, time-warp,
   Web Audio status chirps, responsive navigation, and the 2D signal radar. */
(function (global) {
  "use strict";

  const HISTORY_KEY = "stellchat:history:v1";
  const PENDING_KEY = "stellchat:pending:v1";
  const UNREAD_KEY = "stellchat:unread:v1";
  const SPEED_KEY = "stellchat:speed:v1";
  const MAX_MESSAGES_PER_CHANNEL = 120;
  const MAX_PENDING_TASKS = 24;
  const UPDATE_INTERVAL_MS = 1000;

  const $ = (selector, root) => (root || document).querySelector(selector);
  const $$ = (selector, root) => Array.from((root || document).querySelectorAll(selector));

  const elements = {
    feed: $("#message-feed"),
    welcome: $("#welcome-card"),
    form: $("#message-form"),
    input: $("#message-input"),
    send: $("#send-button"),
    count: $("#character-count"),
    transit: $("#transit-panel"),
    transitLabel: $("#transit-phase-label"),
    transitPercent: $("#transit-percent"),
    transitProgress: $("#transit-progress"),
    transitFill: $("#transit-progress-fill"),
    transitPhoton: $("#transit-photon"),
    transitRoute: $("#transit-route-label"),
    transitDetail: $("#transit-detail-label"),
    channelName: $("#active-channel-name"),
    channelSubtitle: $("#active-channel-subtitle"),
    channelDescription: $("#active-channel-description"),
    channelSymbol: $("#active-channel-symbol"),
    distanceKm: $("#telemetry-distance-km"),
    distanceAu: $("#telemetry-distance-au"),
    oneWay: $("#telemetry-one-way"),
    rtt: $("#telemetry-rtt"),
    velocity: $("#telemetry-velocity"),
    signalSpeed: $("#telemetry-speed"),
    environment: $("#telemetry-environment"),
    frame: $("#telemetry-reference-frame"),
    radarMode: $("#radar-mode-label"),
    radarScale: $("#radar-scale-label"),
    radar: $("#signal-radar"),
    networkStatus: $("#network-status-label"),
    networkDot: $("#network-status-dot"),
    relayStatus: $("#relay-status-label"),
    networkClock: $("#network-clock"),
    telemetryUpdated: $("#telemetry-updated"),
    telemetryTimestamp: $("#telemetry-timestamp"),
    sessionState: $("#session-state-label"),
    sidebar: $("#channel-sidebar"),
    sidebarOpen: $("#sidebar-open"),
    sidebarClose: $("#sidebar-close"),
    sidebarScrim: $("#sidebar-scrim"),
    speedButtons: $$("[data-speed]"),
    audioToggle: $("#audio-toggle"),
    configButton: $("#ai-config-button"),
    configDialog: $("#ai-config-modal"),
    configClose: $("#config-close"),
    configForm: $("#ai-config-form"),
    keyInput: $("#custom-groq-key"),
    keyVisibility: $("#toggle-key-visibility"),
    resetRelay: $("#reset-cloud-relay"),
    configError: $("#config-error"),
    providerLabel: $("#config-provider-label"),
    relayCurrentLabel: $("#relay-current-label"),
    toastRegion: $("#toast-region")
  };

  function safeRead(key, fallback) {
    try {
      const raw = global.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function safeWrite(key, value) {
    try {
      global.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      toast("Browser storage is unavailable. This session may not persist after closing the tab.", true);
      return false;
    }
  }

  function createId() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") return global.crypto.randomUUID();
    return "sc-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function validMessage(item) {
    return item && typeof item.id === "string" && ["user", "assistant"].includes(item.role) && typeof item.content === "string";
  }

  const initialHistory = safeRead(HISTORY_KEY, {});
  const initialUnread = safeRead(UNREAD_KEY, {});
  const initialPending = safeRead(PENDING_KEY, []);
  const storedSpeed = Number(safeRead(SPEED_KEY, 1));

  const state = {
    selectedChannel: "earth",
    speed: [1, 1000, 10000].includes(storedSpeed) ? storedSpeed : 1,
    audioEnabled: false,
    audioContext: null,
    history: {},
    unread: {},
    pending: Array.isArray(initialPending) ? initialPending.filter((task) => task && typeof task.id === "string" && typeof task.channelId === "string") : [],
    telemetry: null,
    radarSnapshot: null,
    lastTelemetryUpdate: 0,
    lastProgressUpdate: 0,
    rafId: 0,
    destroyed: false
  };

  global.StellPhysics.getChannelList().forEach((channel) => {
    const raw = initialHistory && initialHistory[channel.id];
    state.history[channel.id] = Array.isArray(raw) ? raw.filter(validMessage).slice(-MAX_MESSAGES_PER_CHANNEL) : [];
    state.unread[channel.id] = Math.max(0, Number(initialUnread && initialUnread[channel.id]) || 0);
  });

  function persistHistory() { safeWrite(HISTORY_KEY, state.history); }
  function persistPending() { safeWrite(PENDING_KEY, state.pending); }
  function persistUnread() { safeWrite(UNREAD_KEY, state.unread); }

  function toast(message, warning) {
    if (!elements.toastRegion) return;
    const node = document.createElement("div");
    node.className = "toast" + (warning ? " is-warning" : "");
    node.textContent = message;
    elements.toastRegion.appendChild(node);
    global.setTimeout(() => {
      node.style.opacity = "0";
      node.style.transform = "translateY(5px)";
      global.setTimeout(() => node.remove(), 220);
    }, 3500);
  }

  function formatClock(date) {
    return date.toLocaleTimeString("en-GB", { hour12: false, timeZone: "UTC" }) + " UTC";
  }

  function setText(element, value) {
    if (element) element.textContent = value;
  }

  function messageTime(timestamp) {
    const date = new Date(timestamp || Date.now());
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  function messageStatusNode(message) {
    const status = document.createElement("div");
    const isPending = message.status === "in-transit";
    status.className = "message-status" + (isPending ? " is-pending" : " is-delivered");
    const dot = document.createElement("span");
    dot.className = "tiny-dot";
    dot.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = isPending ? "IN TRANSIT · AWAITING RETURN" : (message.role === "assistant" ? (message.provider || "DELIVERED") : "TRANSMITTED");
    status.append(dot, label);
    return status;
  }

  function buildMessageNode(message) {
    const row = document.createElement("article");
    row.className = "message-row " + (message.role === "user" ? "is-user" : "is-assistant") + (message.status === "in-transit" ? " is-pending" : "");
    row.dataset.messageId = message.id;

    const avatar = document.createElement("div");
    avatar.className = "message-avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = message.role === "user" ? "MC" : (message.avatar || "SC");

    const content = document.createElement("div");
    content.className = "message-content";
    const meta = document.createElement("div");
    meta.className = "message-meta";
    const author = document.createElement("strong");
    author.textContent = message.role === "user" ? "Mission Control" : (message.author || "StellChat");
    const time = document.createElement("time");
    time.dateTime = new Date(message.timestamp || Date.now()).toISOString();
    time.textContent = messageTime(message.timestamp);
    meta.append(author, time);

    const bubble = document.createElement("div");
    bubble.className = "message-bubble";
    bubble.textContent = message.content;
    content.append(meta, bubble);
    if (message.status || message.provider) content.appendChild(messageStatusNode(message));
    if (message.note) {
      const footnote = document.createElement("div");
      footnote.className = "message-footnote";
      footnote.textContent = message.note;
      content.appendChild(footnote);
    }
    row.append(avatar, content);
    return row;
  }

  function scrollFeedToBottom() {
    if (!elements.feed) return;
    elements.feed.scrollTop = elements.feed.scrollHeight;
  }

  function renderHistory(channelId) {
    if (!elements.feed) return;
    const list = state.history[channelId] || [];
    elements.feed.replaceChildren();
    const divider = document.createElement("div");
    divider.className = "feed-date-divider";
    const dividerText = document.createElement("span");
    dividerText.textContent = list.length ? "MISSION TRANSMISSION LOG" : "MISSION LOG INITIATED";
    divider.appendChild(dividerText);
    elements.feed.appendChild(divider);

    if (!list.length) {
      const welcome = elements.welcome ? elements.welcome.cloneNode(true) : document.createElement("div");
      welcome.hidden = false;
      welcome.id = "welcome-card-active";
      elements.feed.appendChild(welcome);
    } else {
      list.forEach((message) => elements.feed.appendChild(buildMessageNode(message)));
    }
    scrollFeedToBottom();
  }

  function updateUnreadBadges() {
    Object.keys(state.unread).forEach((channelId) => {
      const badge = $('[data-unread="' + channelId + '"]');
      if (!badge) return;
      const count = state.unread[channelId] || 0;
      badge.hidden = count <= 0;
      badge.textContent = count > 99 ? "99+" : String(count);
    });
  }

  function markChannelRead(channelId) {
    state.unread[channelId] = 0;
    persistUnread();
    updateUnreadBadges();
  }

  function updateActiveChannel(channelId) {
    const meta = global.StellPhysics.CHANNELS[channelId];
    if (!meta) return;
    state.selectedChannel = channelId;
    $$(".channel-button").forEach((button) => {
      const active = button.dataset.channel === channelId;
      button.classList.toggle("is-active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    setText(elements.channelName, meta.name);
    setText(elements.channelSubtitle, meta.subtitle);
    setText(elements.channelDescription, meta.description);
    setText(elements.channelSymbol, meta.symbol);
    if (elements.input) elements.input.placeholder = "Transmit a message to " + meta.name + "…";
    markChannelRead(channelId);
    renderHistory(channelId);
    updateTelemetry(true);
    updateTransitUI(Date.now(), true);
    closeSidebar();
  }

  function updateSpeedControls() {
    elements.speedButtons.forEach((button) => {
      const active = Number(button.dataset.speed) === state.speed;
      button.classList.toggle("is-selected", active);
      button.setAttribute("aria-pressed", String(active));
    });
    setText(elements.signalSpeed, state.speed.toLocaleString("en-US") + "× c");
  }

  function updateProviderUI() {
    const provider = global.StellAI.getProvider();
    setText(elements.relayStatus, provider === "STELLCHAT CLOUD RELAY" ? "CLOUD" : "CUSTOM");
    setText(elements.providerLabel, provider);
    setText(elements.relayCurrentLabel, provider === "STELLCHAT CLOUD RELAY" ? "ACTIVE" : "AVAILABLE");
    if (elements.keyInput && document.activeElement !== elements.keyInput) {
      // Do not repopulate a password field with an existing key; indicate presence in the placeholder.
      elements.keyInput.value = "";
      elements.keyInput.placeholder = provider === "STELLCHAT CLOUD RELAY" ? "gsk_••••••••••••••••••••••••" : "Saved key is active · enter a new key to replace";
    }
  }

  function updateTelemetry(force) {
    const now = new Date();
    const telemetry = global.StellPhysics.getTelemetry(state.selectedChannel, now);
    state.telemetry = telemetry;
    state.radarSnapshot = global.StellPhysics.getRadarPositions(now);
    state.lastTelemetryUpdate = now.getTime();

    setText(elements.distanceKm, global.StellPhysics.formatDistanceKm(telemetry.distanceKm) + " km");
    setText(elements.distanceAu, global.StellPhysics.formatAU(telemetry.distanceAu));
    setText(elements.oneWay, global.StellPhysics.formatDuration(telemetry.oneWaySeconds));
    setText(elements.rtt, global.StellPhysics.formatDuration(telemetry.rttSeconds));
    setText(elements.velocity, global.StellPhysics.formatVelocity(telemetry.relativeVelocityKmS));
    setText(elements.environment, telemetry.environment);
    setText(elements.frame, telemetry.referenceFrame);
    setText(elements.radarMode, telemetry.kind === "iss" || telemetry.kind === "moon" || telemetry.kind === "jwst" ? "LOCAL / SOL" : (telemetry.kind === "voyager" ? "INTERSTELLAR" : "HELIOCENTRIC"));
    setText(elements.radarScale, telemetry.kind === "iss" || telemetry.kind === "moon" || telemetry.kind === "jwst" ? "LOCAL TARGET OFFSET" : "LOG SCALE · AU");
    setText(elements.telemetryTimestamp, now.toISOString().slice(11, 19));
    setText(elements.telemetryUpdated, telemetry.approximate ? "MODEL / EST." : "EPHEMERIS LIVE");
    setText(elements.networkClock, now.toISOString().slice(11, 19) + " UTC");

    $$("[data-rtt]").forEach((badge) => {
      const id = badge.dataset.rtt;
      try {
        const info = global.StellPhysics.getTelemetry(id, now);
        badge.textContent = "RTT " + global.StellPhysics.formatDuration(info.rttSeconds, { compact: true });
      } catch (error) {
        badge.textContent = "RTT —";
      }
    });
    updateTransitUI(Date.now(), force);
  }

  function getSelectedTask() {
    const candidates = state.pending.filter((task) => task.channelId === state.selectedChannel);
    if (!candidates.length) return null;
    return candidates.sort((a, b) => b.createdAt - a.createdAt)[0];
  }

  function pathDescription(channelId, phase) {
    const names = {
      earth: "Local loopback", iss: "Crossing low Earth orbit", moon: "Crossing cislunar space", sun: "Crossing the inner heliosphere",
      mercury: "Crossing the inner Solar System", venus: "Crossing the inner Solar System", mars: "Crossing interplanetary space",
      jwst: "Routing toward the Sun–Earth L2 region", jupiter: "Crossing the asteroid belt and outer system", saturn: "Crossing the outer Solar System",
      uranus: "Crossing the outer heliosphere", neptune: "Approaching the Kuiper Belt", pluto: "Approaching the Kuiper Belt",
      voyager1: "Crossing interstellar space", voyager2: "Crossing interstellar space"
    };
    if (phase === "uplink") return names[channelId] || "Crossing deep space";
    return "Approaching Earth · downlink";
  }

  function updateTransitUI(now, force) {
    if (!elements.transit) return;
    const task = getSelectedTask();
    if (!task) {
      elements.transit.hidden = true;
      setText(elements.sessionState, "CHANNEL OPEN");
      return;
    }
    elements.transit.hidden = false;
    const totalMs = Math.max(0, (Number(task.rttSeconds) || 0) * 1000 / Math.max(1, Number(task.speedMultiplier) || 1));
    const elapsed = Math.max(0, now - task.createdAt);
    const overall = totalMs <= 0 ? 1 : Math.max(0, Math.min(1, elapsed / totalMs));
    const phase = overall < 0.5 ? "uplink" : "downlink";
    const phaseProgress = phase === "uplink" ? overall * 2 : (overall - .5) * 2;
    const percent = Math.round(overall * 100);
    const replyWaiting = task.aiStatus !== "ready";

    setText(elements.transitLabel, phase === "uplink" ? "UPLINK IN PROGRESS" : (replyWaiting ? "TARGET RECEIVING & TRANSMITTING…" : "DOWNLINK IN PROGRESS"));
    setText(elements.transitPercent, percent + "%");
    setText(elements.transitRoute, phase === "uplink" ? "EARTH → " + (global.StellPhysics.CHANNELS[task.channelId].name.toUpperCase()) : global.StellPhysics.CHANNELS[task.channelId].name.toUpperCase() + " → EARTH");
    setText(elements.transitDetail, replyWaiting && overall >= .5 ? "Target packet received · Awaiting response" : pathDescription(task.channelId, phase));
    elements.transitFill.style.width = percent + "%";
    elements.transitPhoton.style.left = percent + "%";
    elements.transitProgress.setAttribute("aria-valuenow", String(percent));
    setText(elements.sessionState, "SIGNAL IN TRANSIT");
    task._visualProgress = overall;
    task._phase = phase;
    task._phaseProgress = phaseProgress;
    task._replyWaiting = replyWaiting;
    if (force) drawRadar();
  }

  function updateMessageStatus(messageId, status) {
    const channelId = state.pending.find((task) => task.messageId === messageId)?.channelId || state.selectedChannel;
    const item = (state.history[channelId] || []).find((message) => message.id === messageId);
    if (item) item.status = status;
    persistHistory();
    if (channelId === state.selectedChannel) renderHistory(channelId);
  }

  function synthesizeTone(type) {
    if (!state.audioEnabled) return;
    const AudioContextClass = global.AudioContext || global.webkitAudioContext;
    if (!AudioContextClass) return;
    try {
      if (!state.audioContext) state.audioContext = new AudioContextClass();
      const context = state.audioContext;
      if (context.state === "suspended") context.resume();
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = context.currentTime;
      oscillator.type = "sine";
      if (type === "uplink") {
        oscillator.frequency.setValueAtTime(880, start);
        oscillator.frequency.exponentialRampToValueAtTime(1320, start + .09);
      } else if (type === "downlink") {
        oscillator.frequency.setValueAtTime(660, start);
        oscillator.frequency.exponentialRampToValueAtTime(990, start + .12);
      } else {
        oscillator.frequency.setValueAtTime(520, start);
        oscillator.frequency.exponentialRampToValueAtTime(780, start + .1);
      }
      gain.gain.setValueAtTime(.0001, start);
      gain.gain.exponentialRampToValueAtTime(.045, start + .012);
      gain.gain.exponentialRampToValueAtTime(.0001, start + .18);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + .19);
    } catch (error) {
      // Audio is an optional enhancement and must never affect messaging.
    }
  }

  function appendHistory(channelId, message) {
    state.history[channelId].push(message);
    if (state.history[channelId].length > MAX_MESSAGES_PER_CHANNEL) {
      state.history[channelId] = state.history[channelId].slice(-MAX_MESSAGES_PER_CHANNEL);
    }
    persistHistory();
    if (channelId === state.selectedChannel) renderHistory(channelId);
  }

  function compactContext(channelId) {
    return state.history[channelId].filter((message) => ["user", "assistant"].includes(message.role)).slice(-12).map((message) => ({
      role: message.role,
      content: message.content
    }));
  }

  function startAIRequest(task) {
    if (task._aiStarted) return;
    task._aiStarted = true;
    task.aiStatus = "loading";
    persistPending();
    global.StellAI.generateReply({
      channelId: task.channelId,
      telemetry: task.telemetry,
      history: task.contextHistory,
      userText: task.userText
    }).then((result) => {
      task.replyText = result.text;
      task.provider = result.provider;
      task.fallback = !!result.fallback;
      task.aiError = result.error || "";
      task.aiStatus = "ready";
      persistPending();
      processPending(Date.now());
      updateTransitUI(Date.now(), true);
    }).catch((error) => {
      // generateReply normally resolves with local fallback; this is a final safety net.
      task.replyText = global.StellAI.localReply({ channelId: task.channelId, telemetry: task.telemetry, userText: task.userText });
      task.provider = "LOCAL TELEMETRY FALLBACK";
      task.fallback = true;
      task.aiError = error && error.message ? error.message : "AI request failed";
      task.aiStatus = "ready";
      persistPending();
      processPending(Date.now());
    });
  }

  function deliverTask(task) {
    if (task.completed || !task.replyText) return;
    task.completed = true;
    const channelId = task.channelId;
    const userMessage = (state.history[channelId] || []).find((message) => message.id === task.messageId);
    if (userMessage) userMessage.status = "delivered";
    const meta = global.StellPhysics.CHANNELS[channelId];
    const assistantMessage = {
      id: createId(),
      role: "assistant",
      content: task.replyText,
      author: meta.name,
      avatar: channelId === "earth" ? "MC" : meta.symbol,
      timestamp: Date.now(),
      provider: task.provider || "DELIVERED",
      status: "delivered",
      note: "RTT " + global.StellPhysics.formatDuration(task.rttSeconds, { compact: true }) + " · SIGNAL SPEED " + Number(task.speedMultiplier || 1).toLocaleString("en-US") + "×"
    };
    state.history[channelId].push(assistantMessage);
    state.history[channelId] = state.history[channelId].slice(-MAX_MESSAGES_PER_CHANNEL);
    state.pending = state.pending.filter((entry) => entry.id !== task.id);
    persistHistory();
    persistPending();

    if (channelId !== state.selectedChannel) {
      state.unread[channelId] = (state.unread[channelId] || 0) + 1;
      persistUnread();
      updateUnreadBadges();
    } else {
      renderHistory(channelId);
    }
    synthesizeTone("downlink");
    if (task.fallback) {
      // The response itself identifies local mode; toast only if the relay error is useful to surface.
      if (task.aiError && /429|rate|limit|Failed to fetch|Network|HTTP 5/i.test(task.aiError)) {
        toast("Cloud relay unavailable or rate-limited. Local telemetry mode supplied the reply.", true);
      }
    }
    updateTransitUI(Date.now(), true);
    drawRadar();
    if (state.pending.length === 0) setText(elements.networkStatus, "SIGNAL NOMINAL");
  }

  function processPending(now) {
    const current = state.pending.slice();
    current.forEach((task) => {
      if (task.aiStatus === "ready" && task.replyText) {
        const totalMs = Math.max(0, (Number(task.rttSeconds) || 0) * 1000 / Math.max(1, Number(task.speedMultiplier) || 1));
        const elapsed = Math.max(0, now - Number(task.createdAt || now));
        if (elapsed >= totalMs) deliverTask(task);
      }
    });
  }

  function sendMessage(textValue) {
    const userText = String(textValue || "").trim();
    if (!userText) return;
    if (state.pending.length >= MAX_PENDING_TASKS) {
      toast("Transmission queue is full. Wait for a reply before sending another long-range signal.", true);
      return;
    }
    const channelId = state.selectedChannel;
    const meta = global.StellPhysics.CHANNELS[channelId];
    const telemetry = global.StellPhysics.getTelemetry(channelId, new Date());
    const priorContext = compactContext(channelId);
    const now = Date.now();
    const userMessage = {
      id: createId(),
      role: "user",
      content: userText,
      timestamp: now,
      status: "in-transit"
    };
    appendHistory(channelId, userMessage);

    const task = {
      id: createId(),
      channelId,
      messageId: userMessage.id,
      userText,
      createdAt: now,
      rttSeconds: telemetry.rttSeconds,
      oneWaySeconds: telemetry.oneWaySeconds,
      speedMultiplier: state.speed,
      telemetry,
      contextHistory: [...priorContext, { role: "user", content: userText }].slice(-13),
      aiStatus: "queued",
      replyText: "",
      provider: "",
      fallback: false,
      aiError: ""
    };
    state.pending.push(task);
    persistPending();
    elements.input.value = "";
    resizeComposer();
    updateCharacterCount();
    updateTransitUI(Date.now(), true);
    synthesizeTone("uplink");
    setText(elements.networkStatus, "SIGNAL TRANSMITTING");
    startAIRequest(task);
    if (telemetry.rttSeconds === 0) setText(elements.transitDetail, "Earth local loop · AI response pending");
    else toast("Signal transmitted to " + meta.name + " · physical RTT " + global.StellPhysics.formatDuration(telemetry.rttSeconds) + ".");
  }

  function resizeComposer() {
    if (!elements.input) return;
    elements.input.style.height = "auto";
    elements.input.style.height = Math.min(elements.input.scrollHeight, 150) + "px";
  }

  function updateCharacterCount() {
    if (!elements.input || !elements.count) return;
    setText(elements.count, elements.input.value.length + " / 4000");
  }

  function openSidebar() {
    if (!elements.sidebar) return;
    elements.sidebar.classList.add("is-open");
    elements.sidebarScrim.hidden = false;
    elements.sidebarOpen.setAttribute("aria-expanded", "true");
  }

  function closeSidebar() {
    if (!elements.sidebar) return;
    elements.sidebar.classList.remove("is-open");
    elements.sidebarScrim.hidden = true;
    if (elements.sidebarOpen) elements.sidebarOpen.setAttribute("aria-expanded", "false");
  }

  function setAudioEnabled(enabled) {
    state.audioEnabled = !!enabled;
    if (elements.audioToggle) {
      elements.audioToggle.setAttribute("aria-pressed", String(state.audioEnabled));
      elements.audioToggle.setAttribute("aria-label", state.audioEnabled ? "Mute telemetry sounds" : "Unmute telemetry sounds");
      elements.audioToggle.title = "Telemetry audio: " + (state.audioEnabled ? "on" : "muted");
    }
    if (state.audioEnabled) synthesizeTone("confirm");
  }

  function showConfigError(message) {
    if (!elements.configError) return;
    elements.configError.hidden = !message;
    elements.configError.textContent = message || "";
  }

  function openConfig() {
    updateProviderUI();
    showConfigError("");
    if (elements.configDialog && typeof elements.configDialog.showModal === "function") elements.configDialog.showModal();
  }

  function closeConfig() {
    if (elements.configDialog && elements.configDialog.open) elements.configDialog.close();
  }

  function saveAIConfig(event) {
    event.preventDefault();
    const value = elements.keyInput ? elements.keyInput.value.trim() : "";
    try {
      if (value) global.StellAI.saveApiKey(value);
      else global.StellAI.resetToRelay();
      updateProviderUI();
      showConfigError("");
      closeConfig();
      toast(value ? "Custom Groq provider saved in this browser." : "StellChat Cloud Relay restored.");
    } catch (error) {
      showConfigError(error.message || "Unable to save this configuration.");
    }
  }

  // Canvas radar helpers ----------------------------------------------------
  const radar = {
    ctx: null,
    cssWidth: 0,
    cssHeight: 0,
    dpr: 1,
    stars: []
  };

  function initRadar() {
    if (!elements.radar) return;
    radar.ctx = elements.radar.getContext("2d");
    let seed = 7919;
    const random = () => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    radar.stars = Array.from({ length: 75 }, () => ({ x: random(), y: random(), alpha: .12 + random() * .35, radius: .35 + random() * .8 }));
    resizeRadar();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(resizeRadar);
      observer.observe(elements.radar.parentElement);
    } else {
      global.addEventListener("resize", resizeRadar);
    }
  }

  function resizeRadar() {
    if (!elements.radar || !radar.ctx) return;
    const rect = elements.radar.getBoundingClientRect();
    const width = Math.max(250, rect.width || 360);
    const height = width * 560 / 720;
    radar.dpr = Math.min(global.devicePixelRatio || 1, 2);
    radar.cssWidth = width;
    radar.cssHeight = height;
    const pixelWidth = Math.round(width * radar.dpr);
    const pixelHeight = Math.round(height * radar.dpr);
    if (elements.radar.width !== pixelWidth || elements.radar.height !== pixelHeight) {
      elements.radar.width = pixelWidth;
      elements.radar.height = pixelHeight;
    }
    elements.radar.style.height = height + "px";
    radar.ctx.setTransform(radar.dpr, 0, 0, radar.dpr, 0, 0);
    drawRadar();
  }

  function mapOrbitPoint(vector, centerX, centerY, radius) {
    const radialAu = Math.hypot(vector.x, vector.y);
    const angle = Math.atan2(vector.y, vector.x);
    const maxRange = 200;
    const scaled = Math.log1p(Math.min(radialAu, maxRange)) / Math.log1p(maxRange);
    const r = scaled * radius;
    return { x: centerX + Math.cos(angle) * r, y: centerY - Math.sin(angle) * r, r, angle, radialAu };
  }

  function getSelectedVisualTransit() {
    const task = getSelectedTask();
    if (!task) return null;
    const duration = Math.max(0, (Number(task.rttSeconds) || 0) * 1000 / Math.max(1, Number(task.speedMultiplier) || 1));
    const progress = duration <= 0 ? 1 : Math.max(0, Math.min(1, (Date.now() - task.createdAt) / duration));
    const uplink = progress < .5;
    const local = uplink ? progress * 2 : (progress - .5) * 2;
    return { progress, uplink, fraction: local };
  }

  function drawRadar() {
    if (!radar.ctx || !radar.cssWidth || !state.radarSnapshot) return;
    const ctx = radar.ctx;
    const width = radar.cssWidth;
    const height = radar.cssHeight;
    const cx = width * .5;
    const cy = height * .51;
    const outerRadius = Math.min(width, height) * .405;
    const snapshot = state.radarSnapshot;
    const meta = global.StellPhysics.CHANNELS[state.selectedChannel];
    const isLocal = ["iss", "moon", "jwst"].includes(meta.kind);
    const now = Date.now();

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "rgba(5, 11, 8, .58)";
    ctx.fillRect(0, 0, width, height);

    // Low-contrast radar grid and background stars.
    ctx.save();
    ctx.strokeStyle = "rgba(97, 155, 115, .075)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= width; x += 28) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
    }
    for (let y = 0; y <= height; y += 28) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
    }
    radar.stars.forEach((star, index) => {
      ctx.globalAlpha = star.alpha * (.78 + .22 * Math.sin(now / 850 + index));
      ctx.fillStyle = "#a6d5b3";
      ctx.beginPath(); ctx.arc(star.x * width, star.y * height, star.radius, 0, Math.PI * 2); ctx.fill();
    });
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "rgba(0,255,102,.13)";
    ctx.setLineDash([2, 5]);
    [1, 5, 10, 20, 50, 100, 200].forEach((au) => {
      const r = Math.log1p(au) / Math.log1p(200) * outerRadius;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = "rgba(126,174,139,.46)";
      ctx.font = "7px monospace";
      ctx.fillText(au + " AU", cx + r + 3, cy - 2);
    });
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(0,255,102,.17)";
    ctx.beginPath(); ctx.moveTo(cx - outerRadius - 4, cy); ctx.lineTo(cx + outerRadius + 4, cy); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx, cy - outerRadius - 4); ctx.lineTo(cx, cy + outerRadius + 4); ctx.stroke();
    ctx.restore();

    const sun = { x: cx, y: cy };
    const earth = mapOrbitPoint(snapshot.earth, cx, cy, outerRadius);
    let target = mapOrbitPoint(snapshot.targets[state.selectedChannel] || snapshot.earth, cx, cy, outerRadius);
    if (isLocal) {
      // Local targets are too close to Earth to separate on a Solar System scale.
      // Deliberately offset the marker for visibility; telemetry retains actual distance.
      const localOffset = meta.kind === "iss" ? 12 : meta.kind === "jwst" ? 17 : 23;
      const angle = meta.kind === "jwst" ? earth.angle : (now / 16000 + .75);
      target = { x: earth.x + Math.cos(angle) * localOffset, y: earth.y - Math.sin(angle) * localOffset };
    }

    // Highlight the selected destination's radial path.
    ctx.save();
    ctx.strokeStyle = "rgba(244,199,104,.34)";
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath(); ctx.moveTo(earth.x, earth.y); ctx.lineTo(target.x, target.y); ctx.stroke();
    ctx.setLineDash([]);

    if (meta.kind === "iss") {
      ctx.strokeStyle = "rgba(122,190,246,.38)";
      ctx.beginPath(); ctx.arc(earth.x, earth.y, 10, 0, Math.PI * 2); ctx.stroke();
    }
    if (meta.kind === "jwst") {
      ctx.strokeStyle = "rgba(207,165,255,.42)";
      ctx.beginPath(); ctx.arc(earth.x, earth.y, 14, 0, Math.PI * 2); ctx.stroke();
    }

    // Sun glow and center marker.
    const glow = ctx.createRadialGradient(sun.x, sun.y, 1, sun.x, sun.y, 15);
    glow.addColorStop(0, "rgba(255,218,124,.95)");
    glow.addColorStop(.25, "rgba(255,181,74,.35)");
    glow.addColorStop(1, "rgba(255,181,74,0)");
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(sun.x, sun.y, 15, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#ffd879";
    ctx.beginPath(); ctx.arc(sun.x, sun.y, 3.1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(255,220,151,.78)";
    ctx.font = "8px monospace";
    ctx.fillText("SUN", sun.x + 7, sun.y - 7);

    // Earth marker.
    ctx.fillStyle = "rgba(104,157,255,.2)";
    ctx.beginPath(); ctx.arc(earth.x, earth.y, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#83b7ff";
    ctx.beginPath(); ctx.arc(earth.x, earth.y, 3.1, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(153,190,255,.9)";
    ctx.font = "8px monospace";
    ctx.fillText("EARTH", earth.x + 7, earth.y + 12);

    // Target marker; selected targets pulse gently.
    const pulse = 3.8 + Math.sin(now / 240) * .8;
    ctx.strokeStyle = "rgba(244,199,104,.46)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(target.x, target.y, pulse + 3, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "#f4c768";
    ctx.beginPath(); ctx.arc(target.x, target.y, 3, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "rgba(246,218,163,.92)";
    ctx.font = "8px monospace";
    const label = meta.name.toUpperCase();
    const labelX = Math.min(width - 62, target.x + 7);
    const labelY = target.y - 7;
    ctx.fillText(label, labelX, labelY);

    // Animated photon / radio packet. It reverses direction halfway through RTT.
    const transit = getSelectedVisualTransit();
    if (transit) {
      const packetX = transit.uplink
        ? earth.x + (target.x - earth.x) * transit.fraction
        : target.x + (earth.x - target.x) * transit.fraction;
      const packetY = transit.uplink
        ? earth.y + (target.y - earth.y) * transit.fraction
        : target.y + (earth.y - target.y) * transit.fraction;
      ctx.strokeStyle = "rgba(0,255,102,.24)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(transit.uplink ? earth.x : target.x, transit.uplink ? earth.y : target.y);
      ctx.lineTo(packetX, packetY);
      ctx.stroke();
      const packetGlow = ctx.createRadialGradient(packetX, packetY, 1, packetX, packetY, 11);
      packetGlow.addColorStop(0, "rgba(0,255,102,.95)");
      packetGlow.addColorStop(1, "rgba(0,255,102,0)");
      ctx.fillStyle = packetGlow;
      ctx.beginPath(); ctx.arc(packetX, packetY, 11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#d9ffe5";
      ctx.beginPath(); ctx.arc(packetX, packetY, 2.2, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();

    if (isLocal) {
      ctx.fillStyle = "rgba(140,178,151,.68)";
      ctx.font = "7px monospace";
      ctx.fillText("LOCAL TARGET OFFSET · NOT TO SCALE", 9, height - 11);
    }
  }

  function animationFrame(timestamp) {
    if (state.destroyed) return;
    const now = Date.now();
    if (now - state.lastProgressUpdate >= 100) {
      updateTransitUI(now, false);
      processPending(now);
      state.lastProgressUpdate = now;
    }
    if (now - state.lastTelemetryUpdate >= UPDATE_INTERVAL_MS) updateTelemetry(false);
    drawRadar();
    state.rafId = global.requestAnimationFrame(animationFrame);
  }

  function restorePendingTasks() {
    const now = Date.now();
    state.pending = state.pending.filter((task) => {
      if (!task || !global.StellPhysics.CHANNELS[task.channelId]) return false;
      if (!Number.isFinite(Number(task.createdAt))) task.createdAt = now;
      if (!Number.isFinite(Number(task.rttSeconds))) task.rttSeconds = 0;
      if (!Number.isFinite(Number(task.speedMultiplier))) task.speedMultiplier = 1;
      task.contextHistory = Array.isArray(task.contextHistory) ? task.contextHistory : [{ role: "user", content: task.userText || "" }];
      task.aiStatus = task.replyText ? "ready" : "queued";
      return true;
    });
    persistPending();
    state.pending.forEach((task) => {
      if (task.aiStatus !== "ready") startAIRequest(task);
    });
    processPending(now);
  }

  function bindEvents() {
    $$(".channel-button").forEach((button) => {
      button.addEventListener("click", () => updateActiveChannel(button.dataset.channel));
    });

    elements.form.addEventListener("submit", (event) => {
      event.preventDefault();
      sendMessage(elements.input.value);
    });
    elements.input.addEventListener("input", () => {
      resizeComposer();
      updateCharacterCount();
    });
    elements.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        if (typeof elements.form.requestSubmit === "function") elements.form.requestSubmit();
        else sendMessage(elements.input.value);
      }
    });

    elements.speedButtons.forEach((button) => {
      button.addEventListener("click", () => {
        state.speed = Number(button.dataset.speed);
        safeWrite(SPEED_KEY, state.speed);
        updateSpeedControls();
        updateTransitUI(Date.now(), true);
        toast("Signal visualization speed set to " + state.speed.toLocaleString("en-US") + "×.");
      });
    });

    elements.audioToggle.addEventListener("click", () => setAudioEnabled(!state.audioEnabled));
    elements.configButton.addEventListener("click", openConfig);
    elements.configClose.addEventListener("click", closeConfig);
    elements.configForm.addEventListener("submit", saveAIConfig);
    elements.resetRelay.addEventListener("click", () => {
      try {
        global.StellAI.resetToRelay();
        if (elements.keyInput) elements.keyInput.value = "";
        updateProviderUI();
        showConfigError("");
        closeConfig();
        toast("StellChat Cloud Relay restored.");
      } catch (error) {
        showConfigError(error.message || "Could not reset provider.");
      }
    });
    elements.keyVisibility.addEventListener("click", () => {
      const visible = elements.keyInput.type === "text";
      elements.keyInput.type = visible ? "password" : "text";
      elements.keyVisibility.textContent = visible ? "SHOW" : "HIDE";
      elements.keyVisibility.setAttribute("aria-label", visible ? "Show API key" : "Hide API key");
      elements.keyVisibility.setAttribute("aria-pressed", String(!visible));
    });
    elements.configDialog.addEventListener("click", (event) => {
      if (event.target === elements.configDialog) closeConfig();
    });

    elements.sidebarOpen.addEventListener("click", openSidebar);
    elements.sidebarClose.addEventListener("click", closeSidebar);
    elements.sidebarScrim.addEventListener("click", closeSidebar);
    global.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeSidebar();
    });
  }

  function init() {
    if (!global.StellPhysics || !global.StellAI) {
      setText(elements.networkStatus, "SYSTEM INITIALIZATION ERROR");
      toast("StellChat could not load a required engine. Check the CDN connection and reload.", true);
      return;
    }
    bindEvents();
    initRadar();
    updateSpeedControls();
    updateProviderUI();
    updateActiveChannel("earth");
    updateUnreadBadges();
    restorePendingTasks();
    updateTelemetry(true);
    global.requestAnimationFrame(animationFrame);
    setText(elements.networkStatus, "SIGNAL NOMINAL");
    elements.networkDot.classList.add("status-dot-live");
    resizeComposer();
    updateCharacterCount();
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        updateTelemetry(true);
        processPending(Date.now());
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})(window);
