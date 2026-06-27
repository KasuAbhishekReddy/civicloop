import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import type { View } from '../App';
import type { Category } from '../types';
import { submitReport, useUserLocation } from '../store';
import { CATEGORY_LABEL, CATEGORY_EMOJI } from '../ui';
import { hoverLift } from '../motion-tokens';
import LocationPicker, { type PickedLocation } from './LocationPicker';

const CATEGORIES: Category[] = ['pothole', 'water_leak', 'streetlight', 'waste', 'other'];
const SEVERITIES: { label: string; value: number }[] = [
  { label: 'Low', value: 2 },
  { label: 'Medium', value: 3 },
  { label: 'High', value: 4 },
  { label: 'Critical', value: 5 },
];

function toPicked(u: { lat: number; lng: number; label: string; city: string; address?: string; ward?: string }): PickedLocation {
  return { lat: u.lat, lng: u.lng, address: u.address, neighborhood: u.label, city: u.city, ward: u.ward };
}

export default function ReportFlow({ go }: { go: (v: View) => void }) {
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<string | undefined>();
  const [category, setCategory] = useState<Category | null>(null);
  const [severity, setSeverity] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const user = useUserLocation();
  const [loc, setLoc] = useState<PickedLocation | null>(user ? toPicked(user) : null);

  // Seed the picker from the detected location if it resolves after this screen mounts.
  useEffect(() => {
    if (user && !loc) setLoc(toPicked(user));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const onFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setPhoto(typeof reader.result === 'string' ? reader.result : undefined);
    reader.readAsDataURL(file);
  };

  const missing = [
    !photo && 'a photo',
    !note.trim() && 'a description',
    !category && 'a category',
    !loc && 'a location',
  ].filter(Boolean) as string[];
  const canSubmit = missing.length === 0;

  const sendCustom = async () => {
    if (busy || !canSubmit || !category) return;
    setBusy(true);
    setError(null);
    const r = await submitReport({
      note: note.trim() || undefined,
      photoDataUrl: photo,
      category,
      severity,
      location: loc
        ? { lat: loc.lat, lng: loc.lng, address: loc.address, neighborhood: loc.neighborhood, ward: loc.ward }
        : undefined,
    });
    if (!r.ok) {
      setError(r.reason);
      setBusy(false);
      return;
    }
    go({ name: 'case', caseId: r.caseId });
  };

  return (
    <div className="screen dispatch">
      <button className="back" onClick={() => go({ name: 'dashboard' })}>← Back</button>
      <h1>Report an issue</h1>
      <p className="muted">
        Snap a photo or describe the problem, pick the type and the exact spot — the AI caseworker categorizes,
        routes, self-corrects and escalates it live. You're signed in anonymously (no login).
      </p>

      <section className="panel">
        <label className="field">
          <span>Photo <em style={{ color: 'var(--danger)', fontStyle: 'normal' }}>*</em></span>
          <input type="file" accept="image/*" onChange={onFile} />
        </label>
        {photo && <img className="preview-img" src={photo} alt="report preview" style={{ borderRadius: 'var(--r-md)' }} />}

        <label className="field">
          <span>What's the problem? <em style={{ color: 'var(--danger)', fontStyle: 'normal' }}>*</em></span>
          <textarea
            rows={3}
            placeholder="e.g. Broken streetlight near the bus stop / overflowing garbage bin / pothole on the main road"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>

        <div className="field">
          <span>Category <em style={{ color: 'var(--danger)', fontStyle: 'normal' }}>*</em></span>
          <div className="opt-row">
            {CATEGORIES.map((c) => (
              <button type="button" key={c} className={`opt ${category === c ? 'sel' : ''}`} onClick={() => setCategory(c)}>
                {CATEGORY_EMOJI[c]} {CATEGORY_LABEL[c]}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span>Severity</span>
          <div className="opt-row">
            {SEVERITIES.map((s) => (
              <button type="button" key={s.value} className={`opt ${severity === s.value ? 'sel' : ''}`} onClick={() => setSeverity(s.value)}>
                {s.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span>Location <em style={{ color: 'var(--danger)', fontStyle: 'normal' }}>*</em></span>
          <LocationPicker value={loc} onChange={setLoc} />
        </div>

        <motion.button
          className="btn primary"
          onClick={sendCustom}
          disabled={!canSubmit || busy}
          {...(canSubmit && !busy ? hoverLift : {})}
        >
          {busy ? '🤖 Analyzing your report…' : 'Submit report →'}
        </motion.button>
        {!canSubmit && !error && <p className="form-hint">Add {missing.join(', ')} to submit.</p>}
        {error && <p className="form-error">⚠ {error}</p>}
      </section>
    </div>
  );
}
