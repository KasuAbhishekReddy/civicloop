/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Google Maps Platform JS API key (Geocoding). Optional — falls back to OSM Nominatim. */
  readonly VITE_GOOGLE_MAPS_API_KEY?: string;
  /** Supabase project URL. Optional — when unset the app runs local-only (localStorage). */
  readonly VITE_SUPABASE_URL?: string;
  /** Supabase anon (public) key. Optional — pairs with VITE_SUPABASE_URL. */
  readonly VITE_SUPABASE_ANON_KEY?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
