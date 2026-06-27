// Real device geolocation + reverse geocoding.
// Reverse geocoding uses the **Google Maps Geocoding API** when a key is configured
// (VITE_GOOGLE_MAPS_API_KEY) and transparently falls back to OpenStreetMap Nominatim
// when it isn't — so the app works with or without a key. Device position itself
// always comes from the browser Geolocation API (a key can't improve the GPS fix).

import { hasGoogleMaps, loadGeocoding } from './googleMaps';

export interface UserLocation {
  lat: number;
  lng: number;
  label: string; // suburb / neighbourhood
  city: string;
  address?: string; // full formatted street address (when available)
  ward?: string; // civic ward / sub-locality (when available)
}

export interface GeoPlace {
  label: string;
  city: string;
  address?: string;
  ward?: string;
}

// Google key detection + the shared Maps loader live in ./googleMaps.
export { hasGoogleMaps };

/** Ask the browser for the device's real location (accurate GPS where available). */
export function getUserCoords(): Promise<{ lat: number; lng: number } | null> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 9000, maximumAge: 60000 },
    );
  });
}

// ---- Google Maps Geocoding (client-side SDK Geocoder; loaded once, lazily) ----
let geocoderPromise: Promise<google.maps.Geocoder> | null = null;
function getGoogleGeocoder(): Promise<google.maps.Geocoder> {
  if (!geocoderPromise) {
    geocoderPromise = loadGeocoding().then(({ Geocoder }) => new Geocoder());
  }
  return geocoderPromise;
}

/** First address component matching any of the preferred types (in order). */
function pick(components: google.maps.GeocoderAddressComponent[], types: string[]): string | undefined {
  for (const t of types) {
    const c = components.find((x) => x.types.includes(t));
    if (c) return c.long_name;
  }
  return undefined;
}

async function googleReverseGeocode(lat: number, lng: number): Promise<GeoPlace> {
  const geocoder = await getGoogleGeocoder();
  const { results } = await geocoder.geocode({ location: { lat, lng } });
  if (!results || results.length === 0) throw new Error('no google results');
  const comps = results[0].address_components || [];
  const label =
    pick(comps, ['sublocality_level_1', 'neighborhood', 'sublocality', 'sublocality_level_2', 'route']) ||
    pick(comps, ['locality', 'postal_town', 'administrative_area_level_2']) ||
    'your area';
  const city =
    pick(comps, ['locality', 'postal_town', 'administrative_area_level_2', 'administrative_area_level_1']) || '';
  // A precise sub-locality reads as a civic "ward"; avoid the coarse district name.
  const ward = pick(comps, ['sublocality_level_2', 'sublocality_level_3', 'neighborhood', 'administrative_area_level_3']);
  return { label, city, address: results[0].formatted_address, ward };
}

async function nominatimReverseGeocode(lat: number, lng: number): Promise<GeoPlace> {
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=16&addressdetails=1&lat=${lat}&lon=${lng}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  const j = await res.json();
  const a = j.address || {};
  const label =
    a.suburb || a.neighbourhood || a.quarter || a.residential || a.village || a.town || a.city_district || a.city || a.county || 'your area';
  const city = a.city || a.town || a.municipality || a.state_district || a.state || a.county || '';
  const ward = a.city_district || a.suburb || a.county || undefined;
  return { label, city, address: j.display_name, ward };
}

/**
 * Turn coordinates into a human place (neighbourhood + city + address + ward).
 * Uses Google when a key is configured; otherwise OSM Nominatim. Always resolves.
 */
export async function reverseGeocode(lat: number, lng: number): Promise<GeoPlace> {
  if (hasGoogleMaps) {
    try {
      return await googleReverseGeocode(lat, lng);
    } catch {
      // Bad key / quota / ZERO_RESULTS / blocked script → reset and fall back.
      geocoderPromise = null;
    }
  }
  try {
    return await nominatimReverseGeocode(lat, lng);
  } catch {
    return { label: 'your area', city: '' };
  }
}
