const MINUTE = 60_000;

export function createRegionalWeatherCache({ load, ttlMs, now = Date.now }) {
  const cache = new Map();
  const pending = new Map();
  const failures = new Map();
  let providerRetryAt = 0;
  let rateLimitDelay = 15 * MINUTE;

  return async function get(zone) {
    const key = zone.id;
    const cached = cache.get(key);
    if (cached && now() - cached.at < ttlMs) return { ...cached.data, _cached: true };
    if (providerRetryAt > now()) throw new Error("weather_provider_cooldown");
    if (failures.get(key) > now()) throw new Error("weather_zone_cooldown");
    if (pending.has(key)) return pending.get(key);

    const job = Promise.resolve().then(async () => {
      try {
        const data = await load(zone);
        if (!data?.current || !Array.isArray(data?.hourly?.time) || !data.hourly.time.length) {
          throw new Error("weather_provider_invalid_data");
        }
        cache.set(key, { at: now(), data });
        failures.delete(key);
        return { ...data, _cached: false };
      } catch (error) {
        if (error.status === 429) {
          const header = error.retryAfter;
          const retryAt = header && /^\d+$/.test(header)
            ? now() + Number(header) * 1000
            : Date.parse(header || "");
          providerRetryAt = Math.max(providerRetryAt, now() + rateLimitDelay, Number.isFinite(retryAt) ? retryAt : 0);
          rateLimitDelay = Math.min(rateLimitDelay * 2, 60 * MINUTE);
        } else {
          failures.set(key, now() + 2 * MINUTE);
        }
        throw error;
      } finally {
        pending.delete(key);
      }
    });
    pending.set(key, job);
    return job;
  };
}

export function regionalWeatherCoverage(available, total) {
  return { available, total, status: available === 0 ? "unavailable" : available < total ? "partial" : "full" };
}

export function regionalWeatherSummaryText(coverage, finding) {
  if (coverage.status === "unavailable") return "Data o počasí nejsou dostupná.";
  if (coverage.status === "partial") {
    return `Načteno ${coverage.available} z ${coverage.total} oblastí. ${finding || "Z dostupných dat nelze posoudit celý kraj."}`;
  }
  return finding || "V regionech Středočeského kraje není aktuálně výrazná meteorologická anomálie.";
}
