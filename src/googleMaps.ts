// Centralized Google Maps Platform loader — one Loader instance for the whole app
// (geocoding + the interactive map), so options stay consistent. Key comes from
// VITE_GOOGLE_MAPS_API_KEY; when it's absent the app uses its keyless fallbacks.

import { Loader } from '@googlemaps/js-api-loader';

const RAW = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
// Treat empty / placeholder values (e.g. the .env.example default) as "no key".
const KEY = RAW && RAW.trim() && !RAW.includes('your-') ? RAW.trim() : '';

/** True when a usable Google Maps Platform key is configured. */
export const hasGoogleMaps = !!KEY;

let loader: Loader | null = null;
function getLoader(): Loader {
  if (!loader) loader = new Loader({ apiKey: KEY, version: 'weekly' });
  return loader;
}

export const loadGeocoding = (): Promise<google.maps.GeocodingLibrary> => getLoader().importLibrary('geocoding');
export const loadMaps = (): Promise<google.maps.MapsLibrary> => getLoader().importLibrary('maps');
export const loadStreetView = (): Promise<google.maps.StreetViewLibrary> => getLoader().importLibrary('streetView');

/**
 * Find the nearest Street View panorama, preferring Google's official OUTDOOR
 * (street-car) imagery. Without this filter getPanorama can snap to dark indoor /
 * business photo-spheres (common in dense areas like Electronic City), which look
 * like a black "empty" view. We only fall back to the default set when no outdoor
 * coverage exists nearby. Resolves with the panorama data, or null if none found.
 * Callers must invoke this only after loadStreetView() has resolved.
 */
export function nearestOutdoorPanorama(
  svc: google.maps.StreetViewService,
  lat: number,
  lng: number,
  radius = 500,
): Promise<google.maps.StreetViewPanoramaData | null> {
  const ask = (source?: google.maps.StreetViewSource) =>
    new Promise<google.maps.StreetViewPanoramaData | null>((resolve) => {
      const req: google.maps.StreetViewLocationRequest = {
        location: { lat, lng },
        radius,
        preference: google.maps.StreetViewPreference.NEAREST,
      };
      if (source) req.source = source;
      svc.getPanorama(req, (data, status) =>
        resolve(status === google.maps.StreetViewStatus.OK && data?.location?.latLng ? data : null),
      );
    });
  return ask(google.maps.StreetViewSource.OUTDOOR).then((d) => d ?? ask());
}
