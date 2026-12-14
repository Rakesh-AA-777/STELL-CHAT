/* StellChat orbital geometry and light-time model.
   Planetary ephemerides use Astronomy Engine when its CDN script is available.
   The embedded Kepler model is a graceful, lower-precision fallback for offline use.
   ISS/JWST are explicit orbit approximations. Voyager seeds are JPL-Horizons-derived
   reference distances with linear velocity extrapolation, not a live Horizons feed. */
(function (global) {
  "use strict";

  const C_KM_S = 299792.458;
  const AU_KM = 149597870.7;
  const EARTH_RADIUS_KM = 6371.0;
  const J2000_MS = Date.UTC(2000, 0, 1, 12, 0, 0);
  const VOYAGER_EPOCH_MS = Date.UTC(2026, 11, 14, 0, 10, 0);
  const OBLIQUITY = 23.4392911 * Math.PI / 180;

  const CHANNELS = {
    earth: { name: "Earth", subtitle: "Mission Control", description: "Local loop · No propagation delay", symbol: "◎", kind: "local", environment: "Earth local network. Signal path is nominal and propagation delay is negligible.", frame: "EARTH-CENTERED" },
    iss: { name: "ISS", subtitle: "Low Earth Orbit", description: "International Space Station · approximate 408 km LEO", symbol: "⌁", kind: "iss", environment: "Low Earth orbit at an illustrative 408 km altitude. The station's orbital phase is animated; this is not a live TLE solution.", frame: "EARTH-CENTERED" },
    moon: { name: "The Moon", subtitle: "Artemis Base", description: "Lunar communications · live geocentric ephemeris", symbol: "◐", kind: "moon", environment: "Lunar environment. Distance changes with the Moon's orbit; local topography and relay-network availability are not modeled.", frame: "EARTH-CENTERED" },
    sun: { name: "The Sun", subtitle: "Solar Observatory", description: "Sun channel · live Earth–Sun range", symbol: "☼", kind: "sun", environment: "Solar observation channel. The distance is the live Earth–Sun center-to-center range; it is not a Parker Solar Probe ephemeris.", frame: "HELIOCENTRIC" },
    mercury: { name: "Mercury", subtitle: "Inner planet", description: "Inner-system planetary channel", symbol: "●", kind: "planet", body: "Mercury", environment: "Airless rocky planet with extreme day–night temperature variation and a large iron-rich core.", frame: "HELIOCENTRIC" },
    venus: { name: "Venus", subtitle: "Inner planet", description: "Inner-system planetary channel", symbol: "●", kind: "planet", body: "Venus", environment: "Dense carbon-dioxide atmosphere, sulfuric-acid cloud layers, and an exceptionally hot surface.", frame: "HELIOCENTRIC" },
    mars: { name: "Mars", subtitle: "Red planet", description: "Inner-system planetary channel", symbol: "●", kind: "planet", body: "Mars", environment: "Cold, thin-atmosphere rocky world with polar caps, dust storms, and evidence of ancient surface water.", frame: "HELIOCENTRIC" },
    jwst: { name: "JWST", subtitle: "Sun–Earth L2", description: "James Webb Space Telescope · L2 approximation", symbol: "✳", kind: "jwst", environment: "Sun–Earth L2 region, about 1.5 million km beyond Earth away from the Sun. The point is an idealized collinear approximation; Webb follows a halo orbit.", frame: "EARTH-CENTERED / L2" },
    jupiter: { name: "Jupiter", subtitle: "Gas giant", description: "Outer-system planetary channel", symbol: "◉", kind: "planet", body: "Jupiter", environment: "Gas giant with powerful magnetosphere, deep atmospheric bands, and a large satellite system.", frame: "HELIOCENTRIC" },
    saturn: { name: "Saturn", subtitle: "Ringed giant", description: "Outer-system planetary channel", symbol: "⦿", kind: "planet", body: "Saturn", environment: "Gas giant surrounded by an extensive ring system, with many icy moons including Titan and Enceladus.", frame: "HELIOCENTRIC" },
    uranus: { name: "Uranus", subtitle: "Ice giant", description: "Outer-system planetary channel", symbol: "●", kind: "planet", body: "Uranus", environment: "Ice giant with a strongly tilted rotation axis, faint rings, and a cold hydrogen–helium atmosphere.", frame: "HELIOCENTRIC" },
    neptune: { name: "Neptune", subtitle: "Ice giant", description: "Outer-system planetary channel", symbol: "●", kind: "planet", body: "Neptune", environment: "Distant ice giant with supersonic atmospheric winds and the large moon Triton.", frame: "HELIOCENTRIC" },
    pluto: { name: "Pluto", subtitle: "Dwarf planet", description: "Kuiper Belt planetary channel", symbol: "◌", kind: "planet", body: "Pluto", environment: "Icy dwarf planet in the Kuiper Belt, accompanied by a large moon, Charon, and a complex seasonal atmosphere.", frame: "HELIOCENTRIC" },
    voyager1: { name: "Voyager 1", subtitle: "Interstellar probe", description: "Interstellar uplink · extrapolated trajectory", symbol: "➤", kind: "voyager", environment: "Interstellar spacecraft beyond the heliosphere. Position is extrapolated from a dated JPL-Horizons-derived reference range and nominal cruise speed; it is not queried live from JPL.", frame: "SOLAR-SYSTEM / EXTRAPOLATED" },
    voyager2: { name: "Voyager 2", subtitle: "Interstellar probe", description: "Interstellar uplink · extrapolated trajectory", symbol: "➤", kind: "voyager", environment: "Interstellar spacecraft beyond the heliosphere. Position is extrapolated from a dated JPL-Horizons-derived reference range and nominal cruise speed; its direction is approximate.", frame: "SOLAR-SYSTEM / EXTRAPOLATED" }
  };

  // Approximate J2000 mean elements used only if Astronomy Engine is unavailable.
  // L, longitude of perihelion, node, and n are degrees / degrees per day.
  const ELEMENTS = {
    Mercury: { a: .387099, e: .205636, i: 7.005, L: 252.251, peri: 77.457, node: 48.330, n: 4.09233445 },
    Venus:   { a: .723336, e: .006777, i: 3.395, L: 181.979, peri: 131.602, node: 76.680, n: 1.60213034 },
    Earth:   { a: 1.000003, e: .016709, i: .00005, L: 100.464, peri: 102.937, node: 0.0, n: .98560910 },
    Mars:    { a: 1.523710, e: .093394, i: 1.850, L: 355.453, peri: 336.041, node: 49.558, n: .52402068 },
    Jupiter: { a: 5.202900, e: .048491, i: 1.303, L: 34.404, peri: 14.753, node: 100.464, n: .08308529 },
    Saturn:  { a: 9.536700, e: .053862, i: 2.485, L: 49.944, peri: 92.432, node: 113.665, n: .03344414 },
    Uranus:  { a: 19.1892, e: .047257, i: .773, L: 313.232, peri: 170.964, node: 74.006, n: .01172834 },
    Neptune: { a: 30.0699, e: .008590, i: 1.770, L: 304.880, peri: 44.971, node: 131.784, n: .00598103 },
    Pluto:   { a: 39.482, e: .248827, i: 17.140, L: 238.929, peri: 224.066, node: 110.299, n: .003964 },
  };

  // Reference state at 2026-12-14 00:10 UTC. Distances and cruise speeds are
  // advanced linearly; a constant direction is a deliberately disclosed approximation.
  const VOYAGER = {
    voyager1: { earthAu: 173.442, speedKmS: 16.92, eclipticLon: 265.0, eclipticLat: 35.0, label: "JPL-HORIZONS-DERIVED SEED" },
    voyager2: { earthAu: 145.4, speedKmS: 15.26, eclipticLon: 292.0, eclipticLat: -48.0, label: "JPL-HORIZONS-DERIVED SEED" }
  };

  const V = {
    add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }),
    sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }),
    scale: (a, k) => ({ x: a.x * k, y: a.y * k, z: a.z * k }),
    length: (a) => Math.hypot(a.x, a.y, a.z),
    unit: (a) => { const n = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / n, y: a.y / n, z: a.z / n }; },
    finite: (a) => !!a && Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z)
  };

  function normalizeAngle(degrees) {
    return ((degrees % 360) + 360) % 360;
  }

  function fallbackHelioVector(body, date) {
    const el = ELEMENTS[body];
    if (!el) return { x: 0, y: 0, z: 0 };
    const days = (date.getTime() - J2000_MS) / 86400000;
    const meanAnomaly = normalizeAngle(el.L + el.n * days - el.peri) * Math.PI / 180;
    let eccentricAnomaly = meanAnomaly;
    for (let i = 0; i < 7; i += 1) {
      eccentricAnomaly -= (eccentricAnomaly - el.e * Math.sin(eccentricAnomaly) - meanAnomaly) /
        (1 - el.e * Math.cos(eccentricAnomaly));
    }
    const xp = el.a * (Math.cos(eccentricAnomaly) - el.e);
    const yp = el.a * Math.sqrt(1 - el.e * el.e) * Math.sin(eccentricAnomaly);
    const inc = el.i * Math.PI / 180;
    const node = el.node * Math.PI / 180;
    const peri = (el.peri - el.node) * Math.PI / 180;
    const cO = Math.cos(node), sO = Math.sin(node);
    const cw = Math.cos(peri), sw = Math.sin(peri);
    const ci = Math.cos(inc), si = Math.sin(inc);
    return {
      x: (cO * cw - sO * sw * ci) * xp + (-cO * sw - sO * cw * ci) * yp,
      y: (sO * cw + cO * sw * ci) * xp + (-sO * sw + cO * cw * ci) * yp,
      z: (sw * si) * xp + (cw * si) * yp
    };
  }

  function astronomyBody(name) {
    const astro = global.Astronomy;
    if (!astro || !astro.Body) return name;
    return astro.Body[name] !== undefined ? astro.Body[name] : name;
  }

  function helioVector(body, date) {
    const astro = global.Astronomy;
    if (astro && typeof astro.HelioVector === "function") {
      try {
        const vec = astro.HelioVector(astronomyBody(body), date);
        if (V.finite(vec)) return { x: vec.x, y: vec.y, z: vec.z };
      } catch (error) {
        // A missing body or CDN runtime issue falls through to the Kepler model.
      }
    }
    return fallbackHelioVector(body, date);
  }

  function moonGeocentricVector(date) {
    const astro = global.Astronomy;
    if (astro && typeof astro.GeoVector === "function") {
      try {
        const vec = astro.GeoVector(astronomyBody("Moon"), date, false);
        if (V.finite(vec)) return { x: vec.x, y: vec.y, z: vec.z };
      } catch (error) {
        // Use the low-precision lunar orbit below if GeoVector is unavailable.
      }
    }
    const days = (date.getTime() - Date.UTC(2000, 0, 6, 18, 14, 0)) / 86400000;
    const phase = (days / 27.321661) * Math.PI * 2;
    const r = 384400 / AU_KM;
    const inc = 5.145 * Math.PI / 180;
    return { x: r * Math.cos(phase), y: r * Math.sin(phase) * Math.cos(inc), z: r * Math.sin(phase) * Math.sin(inc) };
  }

  function issGeocentricVector(date) {
    const elapsed = (date.getTime() - Date.UTC(2026, 0, 1, 0, 0, 0)) / 1000;
    const period = 92.68 * 60;
    const phase = ((elapsed % period) / period) * Math.PI * 2;
    const radiusAu = 408 / AU_KM;
    const inclination = 51.64 * Math.PI / 180;
    const node = 18 * Math.PI / 180;
    const x0 = radiusAu * Math.cos(phase);
    const y0 = radiusAu * Math.sin(phase) * Math.cos(inclination);
    const z0 = radiusAu * Math.sin(phase) * Math.sin(inclination);
    return {
      x: x0 * Math.cos(node) - y0 * Math.sin(node),
      y: x0 * Math.sin(node) + y0 * Math.cos(node),
      z: z0
    };
  }

  function eclipticToEquatorial(vector) {
    return {
      x: vector.x,
      y: vector.y * Math.cos(OBLIQUITY) - vector.z * Math.sin(OBLIQUITY),
      z: vector.y * Math.sin(OBLIQUITY) + vector.z * Math.cos(OBLIQUITY)
    };
  }

  function voyagerGeocentricVector(id, date) {
    const seed = VOYAGER[id];
    const elapsedSeconds = (date.getTime() - VOYAGER_EPOCH_MS) / 1000;
    const rangeAu = seed.earthAu + (seed.speedKmS * elapsedSeconds / AU_KM);
    const lon = seed.eclipticLon * Math.PI / 180;
    const lat = seed.eclipticLat * Math.PI / 180;
    const ecliptic = {
      x: rangeAu * Math.cos(lat) * Math.cos(lon),
      y: rangeAu * Math.cos(lat) * Math.sin(lon),
      z: rangeAu * Math.sin(lat)
    };
    return { relative: eclipticToEquatorial(ecliptic), rangeAu };
  }

  function getEarthPosition(date) {
    return helioVector("Earth", date);
  }

  function getTargetPosition(id, date, earthPosition) {
    const meta = CHANNELS[id];
    if (!meta) throw new Error("Unknown StellChat channel: " + id);
    if (meta.kind === "local") return earthPosition;
    if (meta.kind === "iss") return V.add(earthPosition, issGeocentricVector(date));
    if (meta.kind === "moon") return V.add(earthPosition, moonGeocentricVector(date));
    if (meta.kind === "sun") return { x: 0, y: 0, z: 0 };
    if (meta.kind === "jwst") {
      const awayFromSun = V.unit(earthPosition);
      return V.add(earthPosition, V.scale(awayFromSun, 1500000 / AU_KM));
    }
    if (meta.kind === "voyager") {
      return V.add(earthPosition, voyagerGeocentricVector(id, date).relative);
    }
    return helioVector(meta.body, date);
  }

  function relativeVelocity(id, date, earthNow, targetNow) {
    const meta = CHANNELS[id];
    if (meta.kind === "local") return 0;
    if (meta.kind === "iss") return 7.66;
    if (meta.kind === "moon") return 1.022;
    if (meta.kind === "jwst") return 0.3;
    if (meta.kind === "sun") return 29.78;
    if (meta.kind === "voyager") return VOYAGER[id].speedKmS;
    const later = new Date(date.getTime() + 60000);
    const earthLater = getEarthPosition(later);
    const targetLater = getTargetPosition(id, later, earthLater);
    const relativeNow = V.sub(targetNow, earthNow);
    const relativeLater = V.sub(targetLater, earthLater);
    return V.length(V.sub(relativeLater, relativeNow)) * AU_KM / 60;
  }

  function getTelemetry(id, dateInput) {
    const date = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    const meta = CHANNELS[id];
    if (!meta) throw new Error("Unknown StellChat channel: " + id);
    const earth = getEarthPosition(date);
    const target = getTargetPosition(id, date, earth);
    const relative = V.sub(target, earth);
    const distanceAu = V.length(relative);
    const distanceKm = distanceAu * AU_KM;
    const oneWaySeconds = distanceKm / C_KM_S;
    const rttSeconds = oneWaySeconds * 2;
    const approximate = meta.kind !== "local" && (["iss", "jwst", "voyager"].includes(meta.kind) || !global.Astronomy);
    const velocity = relativeVelocity(id, date, earth, target);
    let environment = meta.environment;
    if (meta.kind === "voyager") {
      environment += " Estimated cruise speed: " + VOYAGER[id].speedKmS.toFixed(2) + " km/s; reference: " + VOYAGER[id].label + ".";
    } else if (meta.kind === "planet" && !global.Astronomy) {
      environment += " Planetary positions currently use the embedded low-precision Kepler fallback.";
    }
    return {
      id,
      name: meta.name,
      subtitle: meta.subtitle,
      kind: meta.kind,
      date: date.toISOString(),
      distanceKm,
      distanceAu,
      oneWaySeconds,
      rttSeconds,
      relativeVelocityKmS: velocity,
      environment,
      referenceFrame: meta.frame,
      positionAu: target,
      earthPositionAu: earth,
      relativePositionAu: relative,
      approximate,
      source: meta.kind === "local" ? "LOCAL LOOPBACK" : (meta.kind === "planet" || meta.kind === "sun" || meta.kind === "moon"
        ? (global.Astronomy ? "ASTRONOMY ENGINE 2.1.19" : "LOW-PRECISION KEPLER FALLBACK")
        : meta.kind === "voyager" ? "DATED TRAJECTORY EXTRAPOLATION" : "ORBITAL APPROXIMATION")
    };
  }

  function formatDistanceKm(km) {
    if (!Number.isFinite(km)) return "—";
    if (km === 0) return "0";
    if (km >= 1e12) return (km / 1e12).toFixed(3) + " trillion";
    if (km >= 1e9) return (km / 1e9).toFixed(3) + " billion";
    if (km >= 1e6) return (km / 1e6).toFixed(3) + " million";
    return Math.round(km).toLocaleString("en-US");
  }

  function formatAU(au) {
    if (!Number.isFinite(au)) return "—";
    if (au === 0) return "0.000000 AU";
    if (au >= 100) return au.toFixed(3) + " AU";
    if (au >= 10) return au.toFixed(4) + " AU";
    return au.toFixed(6) + " AU";
  }

  function formatDuration(seconds, options) {
    const opts = options || {};
    if (!Number.isFinite(seconds)) return "—";
    if (seconds <= 0) return opts.compact ? "0.00s" : "0.00 s";
    if (seconds < 1) {
      const ms = seconds * 1000;
      return (opts.compact ? ms.toFixed(ms < 10 ? 2 : 1) + "ms" : ms.toFixed(ms < 10 ? 2 : 1) + " ms");
    }
    if (seconds < 60) return seconds.toFixed(seconds < 10 ? 2 : 1) + (opts.compact ? "s" : " s");
    let remaining = Math.round(seconds);
    const days = Math.floor(remaining / 86400); remaining %= 86400;
    const hours = Math.floor(remaining / 3600); remaining %= 3600;
    const minutes = Math.floor(remaining / 60); const secs = remaining % 60;
    const parts = [];
    if (days) parts.push(days + "d");
    if (hours || days) parts.push(hours + "h");
    if (minutes || hours || days) parts.push(minutes + "m");
    parts.push(secs + "s");
    return parts.join(" ");
  }

  function formatVelocity(kmS) {
    if (!Number.isFinite(kmS)) return "—";
    if (kmS < .01) return (kmS * 1000).toFixed(1) + " m/s";
    return kmS.toFixed(2) + " km/s";
  }

  function getRadarPositions(dateInput) {
    const date = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    const earth = getEarthPosition(date);
    const targets = {};
    Object.keys(CHANNELS).forEach((id) => {
      try { targets[id] = getTargetPosition(id, date, earth); }
      catch (error) { targets[id] = earth; }
    });
    return { date: date.toISOString(), sun: { x: 0, y: 0, z: 0 }, earth, targets, maxRangeAu: 200 };
  }

  function getChannelList() {
    return Object.keys(CHANNELS).map((id) => ({ id, ...CHANNELS[id] }));
  }

  global.StellPhysics = Object.freeze({
    C_KM_S,
    AU_KM,
    EARTH_RADIUS_KM,
    CHANNELS,
    getTelemetry,
    getRadarPositions,
    getChannelList,
    formatDistanceKm,
    formatAU,
    formatDuration,
    formatVelocity
  });
})(window);
