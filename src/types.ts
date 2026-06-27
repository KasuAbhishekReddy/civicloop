// CivicLoop — shared client types (mirrors the Firestore data model).

export type Category = 'pothole' | 'water_leak' | 'streetlight' | 'waste' | 'other';

export type Status =
  | 'new'
  | 'routed'
  | 'in_progress'
  | 'escalated'
  | 'resolved'
  | 'needs_human_review';

export type DecisionStep =
  | 'plan'
  | 'intake'
  | 'geo'
  | 'dedup'
  | 'route'
  | 'reflect'
  | 'escalate'
  | 'resolve';

export interface Decision {
  step: DecisionStep;
  agent: string;
  goal: string;
  toolChosen: string;
  toolInput?: unknown;
  result: unknown; // string or object — rendered via the Ledger
  reasoning: string;
  confidence: number;
  wasCorrection: boolean;
  createdAt: string;
}

export interface Department {
  name: string;
  contact: string;
  tier: number;
}

export interface GeoLocation {
  lat: number;
  lng: number;
  address: string;
  neighborhood: string;
  ward: string;
}

export interface Sla {
  dueAt: string;
  tier: number;
  breached: boolean;
}

export interface CivicCase {
  caseId: string;
  title: string;
  category: Category;
  severity: number;
  hazardFlags: string[];
  description: string;
  status: Status;
  confidence: number;
  photoUrl?: string;
  photoDataUrl?: string;
  location: GeoLocation;
  routedDepartment?: Department;
  sla?: Sla;
  voteCount: number;
  confirmations?: string[];
  createdBy?: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt?: string | null;
  decisions: Decision[];
}

export interface Metrics {
  reported: number;
  deduped: number;
  routed: number;
  resolved: number;
  escalated: number;
  avgTimeToRouteMins: number;
  routingAccuracy: string;
  lastUpdated: string;
}
