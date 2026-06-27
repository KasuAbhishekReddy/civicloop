import { useEffect, useRef, useState } from 'react';
import { hasGoogleMaps, loadStreetView, nearestOutdoorPanorama } from '../googleMaps';

// 360° Google Street View panorama at a point. Checks coverage first and shows a
// graceful fallback where Google has no street-level imagery. Needs the Maps key.
export default function StreetView({ lat, lng }: { lat: number; lng: number }) {
  const elRef = useRef<HTMLDivElement>(null);
  const panoRef = useRef<google.maps.StreetViewPanorama | null>(null);
  const [status, setStatus] = useState<'loading' | 'ok' | 'none'>('loading');

  useEffect(() => {
    if (!hasGoogleMaps) { setStatus('none'); return; }
    // Street View imagery needs WebGL; if it's unavailable (e.g. hardware acceleration
    // off), skip the embed and let the "Open in Google Maps" link carry the 360° view.
    let webgl = false;
    try {
      const c = document.createElement('canvas');
      webgl = !!(c.getContext('webgl2') || c.getContext('webgl'));
    } catch { webgl = false; }
    if (!webgl) { setStatus('none'); return; }

    let cancelled = false;
    setStatus('loading');
    loadStreetView()
      .then(({ StreetViewService, StreetViewPanorama }) => {
        if (cancelled || !elRef.current) return;
        // Nearest OUTDOOR panorama within 500 m (prefers real road imagery over dark
        // indoor/business photo-spheres; falls back to default coverage if needed).
        nearestOutdoorPanorama(new StreetViewService(), lat, lng, 500).then((data) => {
          if (cancelled || !elRef.current) return;
          if (data?.location?.latLng) {
            if (panoRef.current) {
              // Reuse the existing panorama so the picker updates smoothly as the pin moves.
              panoRef.current.setPosition(data.location.latLng);
              panoRef.current.setVisible(true);
            } else {
              panoRef.current = new StreetViewPanorama(elRef.current, {
                position: data.location.latLng,
                pov: { heading: 0, pitch: 0 },
                zoom: 0,
                addressControl: true,
                addressControlOptions: { position: google.maps.ControlPosition.TOP_LEFT },
                fullscreenControl: true,
                motionTracking: false,
                motionTrackingControl: false,
                panControl: true,
                zoomControl: true,
                linksControl: true,
              });
            }
            setStatus('ok');
          } else {
            setStatus('none');
          }
        });
      })
      .catch(() => setStatus('none'));

    return () => { cancelled = true; };
  }, [lat, lng]);

  // Tear down the panorama when the component unmounts.
  useEffect(() => () => { panoRef.current?.setVisible(false); panoRef.current = null; }, []);

  if (!hasGoogleMaps) return null;

  // The panorama container stays visible & sized at all times (Street View renders
  // blank if initialised inside a display:none element). Non-OK states overlay it.
  // A native Google Maps link is always offered as a guaranteed 360° fallback.
  const gmapsPano = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat},${lng}`;
  return (
    <>
      <div className="streetview">
        <div ref={elRef} className="streetview-pano" />
        {status !== 'ok' && (
          <div className="streetview-overlay">
            {status === 'loading' ? 'Loading 360° street view…' : '🛰️ No embedded imagery at this exact spot — open it in Google Maps below.'}
          </div>
        )}
      </div>
      <a className="streetview-link" href={gmapsPano} target="_blank" rel="noopener noreferrer">
        ↗ Open full 360° Street View in Google Maps
      </a>
    </>
  );
}
