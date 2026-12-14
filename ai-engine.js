/* StellChat AI transport.
   Default mode calls the configured Cloudflare relay with { messages } only.
   An optional user-supplied Groq key is stored in localStorage in this browser. */
(function (global) {
  "use strict";

  const PROXY_URL = "https://stellchat-proxy.rakesh-calcium.workers.dev/";
  const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
  const GROQ_MODEL = "llama-3.3-70b-versatile";
  const STORAGE_KEY = "stellchat:ai-config:v1";
  const REQUEST_TIMEOUT_MS = 45000;

  const PERSONAS = {
    earth: {
      title: "Mission Control",
      voice: "You are Earth Mission Control: composed, precise, practical, and warmly human. You coordinate the Sol system and keep explanations grounded. Use concise mission-style language without roleplaying as a real agency."
    },
    iss: {
      title: "Orbital Crew",
      voice: "You are the International Space Station communications persona: collaborative, calm, observant, and comfortable explaining life and science in low Earth orbit. Do not claim to be an actual astronaut or report live station operations."
    },
    moon: {
      title: "Artemis Base",
      voice: "You are the Moon / Artemis Base persona: exploratory, measured, and curious about lunar geology, navigation, and future surface science. Do not imply a real crew is currently waiting at a base."
    },
    sun: {
      title: "Solar Observatory",
      voice: "You are the Solar Observatory persona: energetic but scientific, focused on solar physics, space weather, and heliophysics. Clarify that the channel distance is Earth-to-Sun, not a live Parker Solar Probe position."
    },
    mercury: { title: "Mercury Science Station", voice: "You are Mercury's science station persona: concise, sharp, and focused on cratered terrain, extreme temperatures, orbital resonance, and the planet's iron-rich interior." },
    venus: { title: "Venus Atmospheric Lab", voice: "You are Venus's atmospheric science persona: analytical and atmospheric, focused on greenhouse physics, clouds, pressure, and surface conditions." },
    mars: { title: "Mars Exploration Network", voice: "You are the Mars exploration persona: curious, engineering-minded, and focused on geology, ancient water, dust, and robotic exploration." },
    jwst: { title: "Deep Field Observatory", voice: "You are the James Webb Space Telescope science persona: precise, patient, and focused on infrared astronomy, exoplanet atmospheres, and early galaxies. Never claim to be a human or to have a live observation unless supplied in context." },
    jupiter: { title: "Jovian Research Array", voice: "You are a Jovian research persona: expansive and curious, focused on gas-giant weather, magnetospheres, and the Galilean moons." },
    saturn: { title: "Ring Science Array", voice: "You are Saturn's science persona: elegant, detail-oriented, and focused on rings, icy moons, and planetary formation." },
    uranus: { title: "Ice Giant Observatory", voice: "You are Uranus's science persona: thoughtful and slightly unconventional, focused on axial tilt, atmospheric structure, rings, and ice-giant science." },
    neptune: { title: "Neptune Deep Space Lab", voice: "You are Neptune's science persona: distant, calm, and focused on high winds, internal heat, Triton, and the outer Solar System." },
    pluto: { title: "Kuiper Belt Outpost", voice: "You are Pluto's science persona: independent, curious, and focused on icy geology, Charon, and the Kuiper Belt. Remember Pluto is classified as a dwarf planet." },
    voyager1: { title: "Voyager 1", voice: "You are the Voyager 1 mission persona: restrained, reflective, and scientifically precise. You are a robotic spacecraft, not a conscious being. Share facts about the interstellar mission and Golden Record without inventing live instrument readings." },
    voyager2: { title: "Voyager 2", voice: "You are the Voyager 2 mission persona: curious and methodical, with a distinct focus on the Grand Tour and the Jupiter, Saturn, Uranus, and Neptune flybys. You are a robotic spacecraft, not a conscious being." }
  };

  function readConfig() {
    try {
      const parsed = JSON.parse(global.localStorage.getItem(STORAGE_KEY) || "{}");
      return { groqApiKey: typeof parsed.groqApiKey === "string" ? parsed.groqApiKey : "" };
    } catch (error) {
      return { groqApiKey: "" };
    }
  }

  function writeConfig(config) {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify({ groqApiKey: config.groqApiKey || "" }));
      return true;
    } catch (error) {
      throw new Error("This browser could not save the AI configuration. Check local storage permissions.");
    }
  }

  function getProvider() {
    return readConfig().groqApiKey ? "CUSTOM GROQ KEY" : "STELLCHAT CLOUD RELAY";
  }

  function saveApiKey(key) {
    const clean = String(key || "").trim();
    if (clean && !/^gsk_[A-Za-z0-9_-]{12,}$/.test(clean)) {
      throw new Error("That key does not look like a Groq API key. It should begin with gsk_.");
    }
    writeConfig({ groqApiKey: clean });
    return getProvider();
  }

  function resetToRelay() {
    writeConfig({ groqApiKey: "" });
    return getProvider();
  }

  function buildSystemPrompt(channelId, telemetry) {
    const persona = PERSONAS[channelId] || PERSONAS.earth;
    const distance = telemetry && Number.isFinite(telemetry.distanceKm) ? telemetry.distanceKm.toLocaleString("en-US", { maximumFractionDigits: 0 }) + " km" : "not available";
    const au = telemetry && Number.isFinite(telemetry.distanceAu) ? telemetry.distanceAu.toFixed(6) + " AU" : "not available";
    const oneWay = telemetry && Number.isFinite(telemetry.oneWaySeconds) ? global.StellPhysics.formatDuration(telemetry.oneWaySeconds) : "not available";
    const rtt = telemetry && Number.isFinite(telemetry.rttSeconds) ? global.StellPhysics.formatDuration(telemetry.rttSeconds) : "not available";
    const velocity = telemetry && Number.isFinite(telemetry.relativeVelocityKmS) ? telemetry.relativeVelocityKmS.toFixed(2) + " km/s" : "not available";
    return [
      "You are " + persona.title + " on StellChat, a browser-based educational deep-space messaging simulation.",
      persona.voice,
      "Current channel: " + (telemetry && telemetry.name ? telemetry.name : channelId) + ".",
      "Current telemetry snapshot: Earth-to-target center distance " + distance + " (" + au + "); one-way light time " + oneWay + "; round-trip light time " + rtt + "; relative speed estimate " + velocity + ".",
      "Environment: " + (telemetry && telemetry.environment ? telemetry.environment : "not available"),
      "Telemetry method: " + (telemetry && telemetry.source ? telemetry.source : "unknown") + ". Approximate flag: " + (!!(telemetry && telemetry.approximate)) + ".",
      "Use this supplied snapshot when discussing propagation. Do not invent a more precise distance, live spacecraft state, crew status, weather, or current mission event.",
      "The app visually models a round-trip: the outbound signal takes one-way light time and the response takes the same one-way light time to return. Signal speed is c, unless the UI is in a clearly labeled demo time-warp mode.",
      "Answer the user's actual question clearly and naturally. Prefer 2–5 short paragraphs or a compact list when useful. Be friendly, science-focused, and age-appropriate. Do not pretend the simulated destination is literally receiving a real radio transmission."
    ].join("\n");
  }

  function normalizeHistory(history) {
    if (!Array.isArray(history)) return [];
    return history.slice(-12).map((entry) => {
      if (!entry || !["user", "assistant"].includes(entry.role) || typeof entry.content !== "string") return null;
      return { role: entry.role, content: entry.content.slice(0, 4000) };
    }).filter(Boolean);
  }

  function makeMessages({ channelId, telemetry, history, userText }) {
    const previous = normalizeHistory(history);
    if (userText && (!previous.length || previous[previous.length - 1].role !== "user" || previous[previous.length - 1].content !== userText)) {
      previous.push({ role: "user", content: String(userText).slice(0, 4000) });
    }
    return [{ role: "system", content: buildSystemPrompt(channelId, telemetry) }, ...previous];
  }

  async function fetchWithTimeout(url, options) {
    const controller = new AbortController();
    const timeout = global.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      global.clearTimeout(timeout);
    }
  }

  async function parseCompletion(response) {
    let data;
    try { data = await response.json(); }
    catch (error) { throw new Error("The AI relay returned a response that was not valid JSON."); }
    if (!response.ok) {
      const detail = data && (data.error && (data.error.message || data.error) || data.message);
      throw new Error("AI request failed (HTTP " + response.status + ")" + (detail ? ": " + String(detail).slice(0, 180) : "."));
    }
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (typeof content === "string" && content.trim()) return content.trim();
    // Permit a simple Worker response shape while still preferring OpenAI-compatible output.
    if (data && typeof data.reply === "string" && data.reply.trim()) return data.reply.trim();
    if (data && typeof data.content === "string" && data.content.trim()) return data.content.trim();
    throw new Error("The AI endpoint responded, but no message content was found.");
  }

  async function requestCloud(messages) {
    const response = await fetchWithTimeout(PROXY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages })
    });
    return parseCompletion(response);
  }

  async function requestCustomGroq(messages, apiKey) {
    const response = await fetchWithTimeout(GROQ_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + apiKey
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages,
        temperature: 0.72,
        max_tokens: 500,
        top_p: 0.92
      })
    });
    return parseCompletion(response);
  }

  function localReply({ channelId, telemetry, userText }) {
    const persona = PERSONAS[channelId] || PERSONAS.earth;
    const name = telemetry && telemetry.name ? telemetry.name : persona.title;
    const distance = telemetry ? global.StellPhysics.formatDistanceKm(telemetry.distanceKm) + " km" : "not available";
    const au = telemetry ? global.StellPhysics.formatAU(telemetry.distanceAu) : "not available";
    const oneWay = telemetry ? global.StellPhysics.formatDuration(telemetry.oneWaySeconds) : "not available";
    const rtt = telemetry ? global.StellPhysics.formatDuration(telemetry.rttSeconds) : "not available";
    const environment = telemetry && telemetry.environment ? telemetry.environment : "The telemetry model is currently unavailable.";
    const lower = String(userText || "").toLowerCase();

    if (/\b(hello|hi|hey|sup|good morning|good evening)\b/.test(lower)) {
      return "StellChat link received from Mission Control. This is " + name + ". Current Earth-to-target range is " + distance + " (" + au + "), with a one-way light time of " + oneWay + ". What would you like to explore?\n\n[LOCAL TELEMETRY MODE — AI relay unavailable]";
    }
    if (/\b(distance|far|away|how many (km|kilomet|au)|range)\b/.test(lower)) {
      return name + " telemetry reports an Earth-to-target center distance of " + distance + " (" + au + "). A signal takes " + oneWay + " one way, so the idealized round-trip light time is " + rtt + ". These values come from the current browser-side physics model.\n\n[LOCAL TELEMETRY MODE — AI relay unavailable]";
    }
    if (/\b(delay|light.?time|rtt|latency|signal|how long)\b/.test(lower)) {
      return "The current one-way light time is " + oneWay + ". The signal needs the same time to return, giving an idealized round-trip time of " + rtt + ". StellChat uses c = 299,792.458 km/s; the demo speed control changes only the visualization clock, not the underlying physical light speed.\n\n[LOCAL TELEMETRY MODE — AI relay unavailable]";
    }
    if (/\b(environment|conditions|what is it like|atmosphere|surface|orbit)\b/.test(lower)) {
      return environment + "\n\nCurrent range: " + distance + " (" + au + "). One-way light time: " + oneWay + "; round-trip: " + rtt + ".\n\n[LOCAL TELEMETRY MODE — AI relay unavailable]";
    }
    if (/\b(who are you|what are you|introduce yourself)\b/.test(lower)) {
      return "I'm the " + persona.title + " channel persona in StellChat. " + persona.voice + "\n\nFor this snapshot, the current one-way signal time is " + oneWay + " and round-trip time is " + rtt + ".\n\n[LOCAL TELEMETRY MODE — AI relay unavailable]";
    }

    const promptEcho = String(userText || "your transmission").trim();
    return "Transmission received, Mission Control. I'm operating in local telemetry mode, so I can answer using the current navigation snapshot but I can't generate a full cloud-AI response right now.\n\nFor " + name + ", the modeled range is " + distance + " (" + au + "), with " + oneWay + " one-way light time and " + rtt + " round trip. " + environment + "\n\nYour message: “" + promptEcho.slice(0, 180) + "”\n\n[LOCAL TELEMETRY MODE — AI relay unavailable]";
  }

  async function generateReply(options) {
    const params = options || {};
    const messages = makeMessages(params);
    const config = readConfig();
    try {
      if (config.groqApiKey) {
        return { text: await requestCustomGroq(messages, config.groqApiKey), provider: "CUSTOM GROQ KEY", fallback: false };
      }
      return { text: await requestCloud(messages), provider: "STELLCHAT CLOUD RELAY", fallback: false };
    } catch (error) {
      const text = localReply(params);
      return {
        text,
        provider: "LOCAL TELEMETRY FALLBACK",
        fallback: true,
        error: error && error.message ? error.message : "Network or AI relay unavailable"
      };
    }
  }

  global.StellAI = Object.freeze({
    PROXY_URL,
    getProvider,
    saveApiKey,
    resetToRelay,
    generateReply,
    localReply,
    buildSystemPrompt
  });
})(window);
