import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { getUserCoords, reverseGeocode } from '../geo';
import { hasGoogleMaps, loadMaps, loadStreetView, nearestOutdoorPanorama } from '../googleMaps';

export interface PickedLocation {
  lat: number;
  lng: number;
  address?: string;
  neighborhood?: string;
  city?: string;
  ward?: string;
}

type PickerProps = { value: PickedLocation | null; onChange: (l: PickedLocation) => void };

const DEFAULT = { lat: 12.962, lng: 77.64 };

/** Location picker: a draggable map pin + "use my current location", reverse-geocoded.
 *  Real Google Map when a key is configured; Leaflet + CARTO otherwise. */
export default function LocationPicker({ value, onChange }: PickerProps) {
  return hasGoogleMaps ? <GooglePicker value={value} onChange={onChange} /> : <LeafletPicker value={value} onChange={onChange} />;
}

function Bar({
  value,
  resolving,
  onUseMyLocation,
}: {
  value: PickedLocation | null;
  resolving: boolean;
  onUseMyLocation: () => void;
}) {
  const text = resolving
    ? 'Locating address…'
    : value?.address || (value ? `${value.lat.toFixed(5)}, ${value.lng.toFixed(5)}` : 'Tap the map or use your current location');
  return (
    <div className="picker-bar">
      <button type="button" className="picker-btn" onClick={onUseMyLocation}>📍 Use my current location</button>
      <span className="picker-readout"><i className="picker-dot" /> {text}</span>
    </div>
  );
}

// ---- Google Maps picker: map + 360° Street View, two-way linked ----
function GooglePicker({ value, onChange }: PickerProps) {
  const mapElRef = useRef<HTMLDivElement>(null);
  const svElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<google.maps.Map | null>(null);
  const markerRef = useRef<google.maps.Marker | null>(null);
  const panoRef = useRef<google.maps.StreetViewPanorama | null>(null);
  const svMarkerRef = useRef<google.maps.Marker | null>(null);
  const svcRef = useRef<google.maps.StreetViewService | null>(null);
  const suppressRef = useRef(false); // ignore the position_changed our own setPosition triggers
  const svEmitRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [resolving, setResolving] = useState(false);
  const [svStatus, setSvStatus] = useState<'loading' | 'ok' | 'none'>('loading');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const emit = async (lat: number, lng: number) => {
    onChangeRef.current({ lat, lng });
    setResolving(true);
    try {
      const p = await reverseGeocode(lat, lng);
      onChangeRef.current({ lat, lng, address: p.address, neighborhood: p.label, city: p.city, ward: p.ward });
    } catch {
      /* keep the bare coords */
    }
    setResolving(false);
  };

  // Keep the report pin in sync on BOTH the map AND inside the 360° panorama.
  const setPin = (lat: number, lng: number) => {
    markerRef.current?.setPosition({ lat, lng });
    svMarkerRef.current?.setPosition({ lat, lng });
  };

  // Point Street View at the nearest panorama to (lat,lng) — without moving the pin.
  const showStreetView = (lat: number, lng: number) => {
    const svc = svcRef.current, pano = panoRef.current;
    if (!svc || !pano) return;
    setSvStatus('loading');
    nearestOutdoorPanorama(svc, lat, lng, 500).then((data) => {
      if (data?.location?.latLng) {
        suppressRef.current = true; // our setPosition shouldn't drag the pin
        pano.setPosition(data.location.latLng);
        pano.setVisible(true);
        setSvStatus('ok');
      } else {
        setSvStatus('none');
      }
    });
  };

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadMaps(), loadStreetView()])
      .then(([{ Map }, { StreetViewService, StreetViewPanorama, StreetViewCoverageLayer }]) => {
        if (cancelled || !mapElRef.current || !svElRef.current || mapRef.current) return;
        const start = value ? { lat: value.lat, lng: value.lng } : DEFAULT;
        const map = new Map(mapElRef.current, {
          center: start, zoom: value ? 16 : 13, mapTypeControl: false,
          streetViewControl: true, fullscreenControl: false, clickableIcons: false, gestureHandling: 'greedy',
        });
        const marker = new google.maps.Marker({ position: start, map, draggable: true });
        const pano = new StreetViewPanorama(svElRef.current, {
          position: start, pov: { heading: 0, pitch: 0 }, zoom: 0,
          addressControl: true, addressControlOptions: { position: google.maps.ControlPosition.TOP_LEFT },
          fullscreenControl: true, motionTracking: false, motionTrackingControl: false, panControl: true, zoomControl: true,
        });
        map.setStreetView(pano); // native link (pegman + position)
        new StreetViewCoverageLayer().setMap(map); // blue lines = streets that HAVE 360° coverage
        const svMarker = new google.maps.Marker({ position: start, map: pano, title: 'Reported spot' }); // the mark, shown INSIDE the 360°
        mapRef.current = map; markerRef.current = marker; panoRef.current = pano; svcRef.current = new StreetViewService(); svMarkerRef.current = svMarker;

        // Map → pin: drag/click sets the report location AND moves Street View.
        const fromMap = (lat: number, lng: number) => { setPin(lat, lng); emit(lat, lng); showStreetView(lat, lng); };
        marker.addListener('dragend', () => { const p = marker.getPosition(); if (p) fromMap(p.lat(), p.lng()); });
        map.addListener('click', (e: google.maps.MapMouseEvent) => { if (e.latLng) fromMap(e.latLng.lat(), e.latLng.lng()); });

        // Street View → pin: walking in 360° moves the pin + report location (debounced geocode).
        pano.addListener('position_changed', () => {
          if (suppressRef.current) { suppressRef.current = false; return; }
          const p = pano.getPosition();
          if (!p) return;
          const mp = marker.getPosition();
          if (mp && Math.abs(mp.lat() - p.lat()) < 1e-5 && Math.abs(mp.lng() - p.lng()) < 1e-5) return; // init / no real move
          setPin(p.lat(), p.lng());
          map.panTo(p);
          if (svEmitRef.current) clearTimeout(svEmitRef.current);
          svEmitRef.current = setTimeout(() => emit(p.lat(), p.lng()), 500);
        });

        showStreetView(start.lat, start.lng);
      })
      .catch(() => setSvStatus('none'));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-sync when `value` changes from outside (e.g. seeded after mount).
  useEffect(() => {
    const map = mapRef.current, marker = markerRef.current;
    if (!map || !marker || !value) return;
    const pos = marker.getPosition();
    if (pos && Math.abs(pos.lat() - value.lat) < 1e-6 && Math.abs(pos.lng() - value.lng) < 1e-6) return;
    setPin(value.lat, value.lng);
    map.setCenter({ lat: value.lat, lng: value.lng });
    showStreetView(value.lat, value.lng);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value?.lat, value?.lng]);

  // Tear down on unmount.
  useEffect(() => () => { panoRef.current?.setVisible(false); }, []);

  const useMyLocation = async () => {
    const c = await getUserCoords();
    if (!c) return;
    setPin(c.lat, c.lng);
    mapRef.current?.setCenter(c);
    mapRef.current?.setZoom(16);
    showStreetView(c.lat, c.lng);
    emit(c.lat, c.lng);
  };

  return (
    <div className="picker">
      <Bar value={value} resolving={resolving} onUseMyLocation={useMyLocation} />
      <div ref={mapElRef} className="picker-map" />
      <p className="picker-hint">Drag the pin or tap the map — Street View follows. <b>Blue lines = streets with 360°.</b></p>
      <div className="picker-sv-label">🧭 360° linked view of the selected spot</div>
      <div className="streetview">
        <div ref={svElRef} className="streetview-pano" />
        {svStatus !== 'ok' && (
          <div className="streetview-overlay">
            {svStatus === 'loading' ? 'Loading 360°…' : '🛰️ No 360° imagery near this spot.'}
          </div>
        )}
      </div>
    </div>
  );
}

// ---- Leaflet (keyless) picker ----
function LeafletPicker({ value, onChange }: PickerProps) {
  const elRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const [resolving, setResolving] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const emit = async (lat: number, lng: number) => {
    onChangeRef.current({ lat, lng });
    setResolving(true);
    try {
      const p = await reverseGeocode(lat, lng);
      onChangeRef.current({ lat, lng, address: p.address, neighborhood: p.label, city: p.city, ward: p.ward });
    } catch {
      /* keep the bare coords */
    }
    setResolving(false);
  };

  useEffect(() => {
    if (!elRef.current || mapRef.current) return;
    const start: [number, number] = value ? [value.lat, value.lng] : [DEFAULT.lat, DEFAULT.lng];
    const map = L.map(elRef.current, { zoomControl: true, scrollWheelZoom: false }).setView(start, value ? 16 : 13);
    L.tileLayer('https://{s}.basemaps.cartocdn.com/voyager/{z}/{x}/{y}{r}.png', {
      attribution: '&copy; OpenStreetMap &copy; CARTO',
      subdomains: 'abcd',
      maxZoom: 19,
    }).addTo(map);
    const icon = L.divIcon({ className: 'user-pin', html: '<span></span>', iconSize: [22, 22], iconAnchor: [11, 11] });
    const marker = L.marker(start, { icon, draggable: true }).addTo(map);
    marker.on('dragend', () => { const p = marker.getLatLng(); emit(p.lat, p.lng); });
    map.on('click', (e: L.LeafletMouseEvent) => { marker.setLatLng(e.latlng); emit(e.latlng.lat, e.latlng.lng); });
    mapRef.current = map;
    markerRef.current = marker;
    return () => { map.remove(); mapRef.current = null; markerRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-sync the pin when `value` changes from outside (e.g. seeded after mount).
  useEffect(() => {
    const map = mapRef.current;
    const marker = markerRef.current;
    if (!map || !marker || !value) return;
    const pos = marker.getLatLng();
    if (Math.abs(pos.lat - value.lat) < 1e-6 && Math.abs(pos.lng - value.lng) < 1e-6) return;
    marker.setLatLng([value.lat, value.lng]);
    map.setView([value.lat, value.lng], map.getZoom());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value?.lat, value?.lng]);

  const useMyLocation = async () => {
    const c = await getUserCoords();
    if (!c) return;
    markerRef.current?.setLatLng([c.lat, c.lng]);
    mapRef.current?.setView([c.lat, c.lng], 16);
    emit(c.lat, c.lng);
  };

  return (
    <div className="picker">
      <Bar value={value} resolving={resolving} onUseMyLocation={useMyLocation} />
      <div ref={elRef} className="picker-map" />
      <p className="picker-hint">Drag the pin or tap the map to set the exact spot.</p>
    </div>
  );
}
