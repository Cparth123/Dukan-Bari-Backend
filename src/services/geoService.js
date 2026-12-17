function haversineKm(lat1, lng1, lat2, lng2) {
  const la1 = Number(lat1);
  const lo1 = Number(lng1);
  const la2 = Number(lat2);
  const lo2 = Number(lng2);
  if (![la1, lo1, la2, lo2].every(Number.isFinite)) return null;
  if (la1 === 0 && lo1 === 0) return null;
  if (la2 === 0 && lo2 === 0) return null;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(la2 - la1);
  const dLon = toRad(lo2 - lo1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(la1)) * Math.cos(toRad(la2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

function filterAndSortListings(items = [], query = {}, searchFields = []) {
  const scope = String(query.scope || 'nearest').toLowerCase();
  const cityFilter = String(query.city || '').trim().toLowerCase();
  const stateFilter = String(query.state || '').trim().toLowerCase();
  const search = String(query.search || '').trim().toLowerCase();
  const userLat = Number(query.lat ?? query.latitude);
  const userLng = Number(query.lng ?? query.longitude);
  const hasGps = Number.isFinite(userLat) && Number.isFinite(userLng) && userLat !== 0 && userLng !== 0;
  const radiusKm = Number(query.radiusKm || query.radius_km || 25);

  const enriched = items.map((item) => {
    const d = hasGps ? haversineKm(userLat, userLng, item.latitude, item.longitude) : null;
    return {
      ...item,
      distance_km: d,
    };
  });

  const filtered = enriched.filter((item) => {
    const iCity = String(item.city || '').trim().toLowerCase();
    const iState = String(item.state || '').trim().toLowerCase();

    if (scope === 'city' && cityFilter) {
      if (!iCity.includes(cityFilter)) return false;
    } else if (scope === 'state' && stateFilter) {
      if (!iState.includes(stateFilter)) return false;
    } else if (scope === 'nearest' && hasGps && Number.isFinite(radiusKm) && radiusKm > 0) {
      // Keep items within radiusKm OR matching same city/state if item coords missing
      if (item.distance_km !== null) {
        if (item.distance_km > radiusKm) return false;
      } else if (cityFilter && !iCity.includes(cityFilter)) {
        return false;
      }
    } else {
      // Explicit city / state secondary filters (work even under All India / Nearest)
      if (cityFilter && !iCity.includes(cityFilter)) return false;
      if (stateFilter && !iState.includes(stateFilter)) return false;
    }

    if (search) {
      const hay = searchFields.map((f) => String(item[f] || '')).join(' ').toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (scope === 'nearest' && hasGps) {
      const da = a.distance_km ?? 999999;
      const dbVal = b.distance_km ?? 999999;
      if (da !== dbVal) return da - dbVal;
    }
    return (Date.parse(b.created_at || 0) || 0) - (Date.parse(a.created_at || 0) || 0);
  });

  return filtered;
}

function collectLocationFacets(items = []) {
  const cities = Array.from(new Set(items.map((i) => String(i.city || '').trim()).filter(Boolean))).sort();
  const states = Array.from(new Set(items.map((i) => String(i.state || '').trim()).filter(Boolean))).sort();
  return { cities, states };
}

module.exports = {
  haversineKm,
  filterAndSortListings,
  collectLocationFacets,
};
