import { useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { CivicCase, Status } from '../types';
import type { UserLocation } from '../geo';
import { hasGoogleMaps } from '../googleMaps';
import GoogleMiniMap from './GoogleMiniMap';

const STATUS_COLOR: Record<Status, string> = {
  new: '#94A3B8',
  routed: '#2563EB',
  in_progress: '#1D4ED8',
  escalated: '#F59E0B',
  resolved: '#10B981',
  needs_human_review: '#7C3AED',
};

// Map switch: the real Google Map when a key is configured, else the keyless
// Leaflet + CARTO fallback defined below.
export default function MiniMap(props: {
  cases: CivicCase[];
  onSelect: (id: string) => void;
  userLocation?: UserLocation | null;
}) {
  return hasGoogleMaps ? <GoogleMiniMap {...props} /> : <LeafletMiniMap {...props} />;
}

// Leaflet + free CARTO light tiles (no API key).
// IMPORTANT: never put a CSS transform / motion `layout` on the map container — Leaflet uses transforms.
function LeafletMiniMap({
  cases,
  onSelect,
  userLocation,
}: {
  cases: CivicCase[];
  onSelect: (id: string) => void;
  userLocation?: UserLocation | null;
}) {
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!elRef.current || mapRef.current) return;
    const map = L.map(elRef.current, { zoomControl: false, scrollWheelZoom: false }).setView([12.962, 77.64], 12);
    // Zoom control top-right so it never collides with the GRID pill at top-left.
    L.control.zoom({ position: 'topright' }).addTo(map);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/voyager/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd',
      maxZoom: 19,
    }).addTo(map);
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    const pts = cases.filter((c) => c.location && Number.isFinite(c.location.lat) && Number.isFinite(c.location.lng));
    const latlngs: [number, number][] = [];

    pts.forEach((c, i) => {
      const color = STATUS_COLOR[c.status] || '#2563EB';
      const big = c.severity >= 4 || c.status === 'escalated';
      const icon = L.divIcon({
        className: 'pin-div' + (big ? ' big' : ''),
        html: `<span style="background:${color};--pc:${color};animation-delay:${Math.min(i * 0.04, 0.8)}s"></span>`,
        iconSize: big ? [20, 20] : [16, 16],
        iconAnchor: big ? [10, 10] : [8, 8],
      });
      const m = L.marker([c.location.lat, c.location.lng], { icon }).addTo(layer);
      m.bindPopup(
        `<b>${c.title}</b><br/>${c.routedDepartment?.name || '—'} · <span style="text-transform:capitalize">${c.status.replace(/_/g, ' ')}</span><br/><span style="color:#64748B">${c.location.neighborhood} · ${c.caseId}</span>`,
      );
      m.on('click', () => onSelect(c.caseId));
      latlngs.push([c.location.lat, c.location.lng]);
    });

    if (userLocation) {
      const youIcon = L.divIcon({
        className: 'user-pin',
        html: `<span></span>`,
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });
      L.marker([userLocation.lat, userLocation.lng], { icon: youIcon, zIndexOffset: 1000 })
        .addTo(layer)
        .bindPopup(`<b>📍 You are here</b><br/><span style="color:#64748B">${userLocation.address || `${userLocation.label}${userLocation.city ? ', ' + userLocation.city : ''}`}</span>`);
      latlngs.push([userLocation.lat, userLocation.lng]);
    }

    if (latlngs.length > 0) {
      map.fitBounds(L.latLngBounds(latlngs).pad(0.18), { maxZoom: 15 });
    }
  }, [cases, onSelect, userLocation]);

  return (
    <motion.div className="map" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.5 }}>
      <div ref={elRef} className="leaflet-map" />
      <div className="map-legend">
        {(['routed', 'in_progress', 'escalated', 'resolved', 'needs_human_review'] as Status[]).map((s) => (
          <span key={s} className="legend-item">
            <i style={{ background: STATUS_COLOR[s] }} /> {s.replace(/_/g, ' ')}
          </span>
        ))}
        {userLocation && <span className="legend-item"><i style={{ background: '#2563EB', boxShadow: '0 0 0 3px rgba(37,99,235,0.3)' }} /> you</span>}
      </div>
    </motion.div>
  );
}
