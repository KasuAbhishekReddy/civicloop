import { useEffect, useRef } from 'react';
import { motion } from 'motion/react';
import type { CivicCase, Status } from '../types';
import type { UserLocation } from '../geo';
import { loadMaps } from '../googleMaps';

const STATUS_COLOR: Record<Status, string> = {
  new: '#94A3B8',
  routed: '#2563EB',
  in_progress: '#1D4ED8',
  escalated: '#F59E0B',
  resolved: '#10B981',
  needs_human_review: '#7C3AED',
};

// The genuine Google Maps experience (tiles, labels, Map/Satellite toggle).
// Used when VITE_GOOGLE_MAPS_API_KEY is set; otherwise MiniMap falls back to Leaflet.
export default function GoogleMiniMap({
  cases,
  onSelect,
  userLocation,
}: {
  cases: CivicCase[];
  onSelect: (id: string) => void;
  userLocation?: UserLocation | null;
}) {
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const infoRef = useRef<google.maps.InfoWindow | null>(null);
  const markersRef = useRef<google.maps.Marker[]>([]);
  const fitSigRef = useRef<string>('');
  // keep latest props for the render closure without re-initialising the map
  const dataRef = useRef({ cases, onSelect, userLocation });
  dataRef.current = { cases, onSelect, userLocation };

  function renderMarkers() {
    const map = mapRef.current;
    if (!map) return;
    const { cases: cs, onSelect: sel, userLocation: you } = dataRef.current;

    markersRef.current.forEach((m) => m.setMap(null));
    markersRef.current = [];
    const bounds = new google.maps.LatLngBounds();
    let count = 0;

    cs.filter((c) => c.location && Number.isFinite(c.location.lat) && Number.isFinite(c.location.lng)).forEach((c) => {
      const color = STATUS_COLOR[c.status] || '#2563EB';
      const big = c.severity >= 4 || c.status === 'escalated';
      const marker = new google.maps.Marker({
        position: { lat: c.location.lat, lng: c.location.lng },
        map,
        title: c.title,
        icon: {
          path: google.maps.SymbolPath.CIRCLE,
          fillColor: color,
          fillOpacity: 1,
          strokeColor: '#ffffff',
          strokeWeight: 2,
          scale: big ? 9 : 6.5,
        },
      });
      const html = `<div style="font-family:Inter,system-ui,sans-serif;font-size:13px;max-width:210px;line-height:1.4">
        <b>${c.title}</b><br/>${c.routedDepartment?.name || '—'} · <span style="text-transform:capitalize">${c.status.replace(/_/g, ' ')}</span>
        <br/><span style="color:#64748B">${c.location.neighborhood} · ${c.caseId}</span></div>`;
      marker.addListener('mouseover', () => { infoRef.current?.setContent(html); infoRef.current?.open({ map, anchor: marker }); });
      marker.addListener('click', () => sel(c.caseId));
      markersRef.current.push(marker);
      bounds.extend({ lat: c.location.lat, lng: c.location.lng });
      count++;
    });

    if (you) {
      const youMarker = new google.maps.Marker({
        position: { lat: you.lat, lng: you.lng },
        map,
        title: 'You are here',
        zIndex: 1000,
        icon: { path: google.maps.SymbolPath.CIRCLE, fillColor: '#2563EB', fillOpacity: 1, strokeColor: '#ffffff', strokeWeight: 3, scale: 7.5 },
      });
      const addr = you.address || `${you.label}${you.city ? ', ' + you.city : ''}`;
      const html = `<div style="font-family:Inter,system-ui,sans-serif;font-size:13px"><b>📍 You are here</b><br/><span style="color:#64748B">${addr}</span></div>`;
      youMarker.addListener('mouseover', () => { infoRef.current?.setContent(html); infoRef.current?.open({ map, anchor: youMarker }); });
      markersRef.current.push(youMarker);
      bounds.extend({ lat: you.lat, lng: you.lng });
      count++;
    }

    // Only re-fit when the SET of points changes — not on every status/color tick
    // during the live pipeline (which would keep yanking the viewport).
    const sig = [
      ...cs.filter((c) => c.location && Number.isFinite(c.location.lat) && Number.isFinite(c.location.lng)).map((c) => `${c.location.lat.toFixed(5)},${c.location.lng.toFixed(5)}`),
      you ? `you:${you.lat.toFixed(5)},${you.lng.toFixed(5)}` : '',
    ].sort().join('|');
    if (count > 0 && sig !== fitSigRef.current) {
      fitSigRef.current = sig;
      if (count === 1) {
        map.setCenter(bounds.getCenter());
        map.setZoom(15);
      } else {
        map.fitBounds(bounds, 56);
      }
    }
  }

  // Init the map once.
  useEffect(() => {
    let cancelled = false;
    loadMaps()
      .then(({ Map, InfoWindow }) => {
        if (cancelled || !elRef.current || mapRef.current) return;
        mapRef.current = new Map(elRef.current, {
          center: { lat: 12.962, lng: 77.64 },
          zoom: 12,
          mapTypeControl: true,
          mapTypeControlOptions: { position: google.maps.ControlPosition.TOP_RIGHT },
          streetViewControl: true, // pegman → drop into 360° Street View
          streetViewControlOptions: { position: google.maps.ControlPosition.RIGHT_BOTTOM },
          fullscreenControl: false,
          zoomControl: true,
          clickableIcons: false,
          gestureHandling: 'greedy',
        });
        infoRef.current = new InfoWindow();
        renderMarkers();
      })
      .catch(() => { /* fallback handled by MiniMap; nothing to do here */ });
    return () => {
      cancelled = true;
      markersRef.current.forEach((m) => m.setMap(null));
      markersRef.current = [];
      infoRef.current?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-render markers whenever the data changes.
  useEffect(() => {
    renderMarkers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cases, userLocation]);

  return (
    <motion.div className="map" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.5 }}>
      <div ref={elRef} style={{ height: 380, width: '100%', background: '#e8eef6' }} />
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
