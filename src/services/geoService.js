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

const INDIA_CITY_COORDS = {
  surat: [21.1702, 72.8311],
  katargam: [21.2248, 72.8342],
  adajan: [21.1959, 72.7933],
  vesu: [21.1418, 72.7709],
  varachha: [21.2143, 72.8634],
  ahmedabad: [23.0225, 72.5714],
  vadodara: [22.3072, 73.1812],
  rajkot: [22.3039, 70.8022],
  gandhinagar: [23.2156, 72.6369],
  bhavnagar: [21.7645, 72.1519],
  jamnagar: [22.4707, 70.0577],
  mumbai: [19.0760, 72.8777],
  thane: [19.2183, 72.9781],
  pune: [18.5204, 73.8567],
  nashik: [19.9975, 73.7898],
  nagpur: [21.1458, 79.0882],
  delhi: [28.6139, 77.2090],
  'new delhi': [28.6139, 77.2090],
  noida: [28.5355, 77.3910],
  gurgaon: [28.4595, 77.0266],
  gurugram: [28.4595, 77.0266],
  bengaluru: [12.9716, 77.5946],
  bangalore: [12.9716, 77.5946],
  chennai: [13.0827, 80.2707],
  hyderabad: [17.3850, 78.4867],
  kolkata: [22.5726, 88.3639],
  jaipur: [26.9124, 75.7873],
  indore: [22.7196, 75.8577],
  bhopal: [23.2599, 77.4126],
  lucknow: [26.8467, 80.9462],
  patna: [25.5941, 85.1376],
  chandigarh: [30.7333, 76.7794],
};

function deterministicAddressOffset(seedText) {
  let hash = 0;
  const s = String(seedText || '');
  for (let i = 0; i < s.length; i += 1) {
    hash = ((hash << 5) - hash + s.charCodeAt(i)) | 0;
  }
  const latOff = (((Math.abs(hash) % 100) - 50) / 100) * 0.008;
  const lngOff = (((Math.abs(hash >> 7) % 100) - 50) / 100) * 0.008;
  return { latOff, lngOff };
}

async function geocodePhysicalAddress({ address = '', city = '', state = '', pincode = '' } = {}) {
  const parts = [address, city, state, pincode]
    .map((p) => String(p || '').trim())
    .filter(Boolean);
  const fullQuery = parts.join(', ');
  if (!fullQuery) {
    return { latitude: 21.1702, longitude: 72.8311, source: 'default', query: '' };
  }

  // Try OpenStreetMap Nominatim with a tight timeout for exact physical address coordinates
  const queriesToTry = [fullQuery];
  if (city || pincode) {
    queriesToTry.push([city, state, pincode].map((p) => String(p || '').trim()).filter(Boolean).join(', '));
  }

  for (const q of queriesToTry) {
    if (!q) continue;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(q)}`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'LocalSetu-Marketplace/1.1' },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (resp.ok) {
        const rows = await resp.json().catch(() => []);
        if (Array.isArray(rows) && rows[0]?.lat && rows[0]?.lon) {
          const lat = Number(parseFloat(rows[0].lat).toFixed(6));
          const lng = Number(parseFloat(rows[0].lon).toFixed(6));
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            return { latitude: lat, longitude: lng, source: 'nominatim', query: q };
          }
        }
      }
    } catch {
      // Fallback gracefully if Nominatim times out or rate-limits
    }
  }

  const hay = fullQuery.toLowerCase();
  for (const [key, coords] of Object.entries(INDIA_CITY_COORDS)) {
    if (hay.includes(key)) {
      const { latOff, lngOff } = deterministicAddressOffset(fullQuery);
      return {
        latitude: Number((coords[0] + latOff).toFixed(6)),
        longitude: Number((coords[1] + lngOff).toFixed(6)),
        source: 'city_fallback',
        query: fullQuery,
      };
    }
  }

  const { latOff, lngOff } = deterministicAddressOffset(fullQuery);
  return {
    latitude: Number((21.1702 + latOff).toFixed(6)),
    longitude: Number((72.8311 + lngOff).toFixed(6)),
    source: 'address_hash',
    query: fullQuery,
  };
}

module.exports = {
  haversineKm,
  filterAndSortListings,
  collectLocationFacets,
  geocodePhysicalAddress,
};
