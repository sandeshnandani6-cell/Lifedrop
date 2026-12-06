export type BloodGroup = 'A+' | 'A-' | 'B+' | 'B-' | 'AB+' | 'AB-' | 'O+' | 'O-';

export const BLOOD_GROUPS: BloodGroup[] = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

export type UserRole = 'patient' | 'donor' | 'hospital';

export type NavSection =
  | 'availability'
  | 'donors-recipients'
  | 'camps'
  | 'alerts'
  | 'hospital'
  | 'certificates';

export type BloodInventory = Record<BloodGroup, number>;

export interface UserAccount {
  uid: string;
  displayName: string;
  email: string;
  phone: string;
  role: UserRole;
  city: string;
  pincode: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DonorProfile {
  uid: string;
  displayName: string;
  bloodGroup: BloodGroup;
  city: string;
  pincode: string;
  lat: number;
  lng: number;
  healthEligible: boolean;
  isAvailable: boolean;
  lastDonationDate: string; // YYYY-MM-DD or ""
  totalDonations: number;
  age?: number;
  dateOfBirth?: string; // YYYY-MM-DD
  photoUrl?: string;
  whatsappConsent?: boolean;
  locationConsent?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DonorPrivateContact {
  uid: string;
  phone: string;
  whatsappPhone?: string;
  email: string;
  updatedAt?: unknown;
}

export interface DonorRecord {
  id: string;
  ownerUid: string;
  donorName: string;
  age: number;
  dateOfBirth?: string; // YYYY-MM-DD
  bloodGroup: BloodGroup;
  city: string;
  area: string;
  pincode: string;
  lat: number;
  lng: number;
  lastDonationDate: string;
  healthEligible: boolean;
  isAvailable: boolean;
  notes: string;
  photoUrl?: string;
  whatsappConsent?: boolean;
  locationConsent?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface RecipientRecord {
  id: string;
  ownerUid: string;
  recipientName: string;
  age: number;
  dateOfBirth?: string; // YYYY-MM-DD
  bloodGroup: BloodGroup;
  unitsRequired: number;
  hospitalName: string;
  city: string;
  area: string;
  pincode: string;
  lat: number;
  lng: number;
  urgency: 'critical' | 'urgent' | 'scheduled';
  status: 'open' | 'matched' | 'fulfilled';
  notes: string;
  photoUrl?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface EntryPrivateContact {
  ownerUid: string;
  contactName: string;
  phone: string;
  whatsappPhone?: string;
  updatedAt?: unknown;
}

export interface BloodBank {
  id: string;
  ownerUid: string;
  name: string;
  licenseNumber: string;
  city: string;
  pincode: string;
  address: string;
  contactPhone: string;
  lat: number;
  lng: number;
  isActive: boolean;
  inventory: BloodInventory;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type EmergencyTrackingStage =
  | 'request_sent'
  | 'donor_notified'
  | 'donor_accepted'
  | 'donor_on_the_way'
  | 'donor_reached_hospital'
  | 'request_completed'
  | 'cancelled';

export const EMERGENCY_TRACKING_STEPS: ReadonlyArray<{
  key: Exclude<EmergencyTrackingStage, 'cancelled'>;
  label: string;
}> = [
  { key: 'request_sent', label: 'Request Sent' },
  { key: 'donor_notified', label: 'Donor Notified' },
  { key: 'donor_accepted', label: 'Donor Accepted' },
  { key: 'donor_on_the_way', label: 'Donor On The Way' },
  { key: 'donor_reached_hospital', label: 'Donor Reached Hospital' },
  { key: 'request_completed', label: 'Request Completed' },
];

export type AlertResponseStatus =
  | 'notified'
  | 'pledged'
  | 'accepted'
  | 'on_the_way'
  | 'reached_hospital'
  | 'arrived'
  | 'rejected'
  | 'withdrawn';

export interface EmergencyAlert {
  id: string;
  creatorUid: string;
  creatorRole: 'patient' | 'hospital';
  requesterName: string;
  hospitalName: string;
  hospitalAddress?: string;
  googleMapsUrl?: string;
  bloodGroup: BloodGroup;
  unitsNeeded: number;
  urgency: 'critical' | 'urgent';
  city: string;
  pincode: string;
  radiusKm: number;
  lat: number;
  lng: number;
  status: 'active' | 'fulfilled' | 'cancelled';
  notes: string;
  matchedDonorCount: number;
  contactPhone?: string;
  trackingStage?: EmergencyTrackingStage;
  searchRadiusUsedKm?: number;
  notifiedDonorCount?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface WhatsAppAlertLog {
  id: string;
  alertId: string;
  alertCreatorUid: string;
  donorUid: string;
  donorName: string;
  bloodGroup: BloodGroup;
  hospitalName: string;
  hospitalAddress: string;
  googleMapsUrl: string;
  emergencyPhone: string;
  searchRadiusKm: number;
  deliveryMode: 'whatsapp_business_cloud_api' | 'consent_fallback';
  deliveryStatus: 'sent' | 'queued_fallback' | 'skipped_no_consent' | 'failed';
  consentGranted: boolean;
  createdAt?: unknown;
}

export type HospitalType = 'government' | 'private';
export type HospitalRegistrationStatus = 'registered' | 'not_registered';
export type HospitalVerificationStatus = 'verified' | 'pending' | 'unverified';

export interface HospitalDirectoryRecord {
  id: string;
  hospitalId: string;
  ownerUid: string;
  hospitalName: string;
  hospitalType: HospitalType;
  fullAddress: string;
  area: string;
  city: string;
  pincode: string;
  lat: number;
  lng: number;
  googleMapsUrl: string;
  contactNumber: string;
  emailAddress: string;
  hasBloodBank: boolean;
  bloodBankDetails: string;
  availableBloodGroups: string;
  emergencyContactNumber: string;
  registrationStatus: HospitalRegistrationStatus;
  registrationDate: string; // YYYY-MM-DD or ""
  verificationStatus: HospitalVerificationStatus;
  invitedAt?: string;
  inviteCount?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AlertResponse {
  id: string;
  alertId: string;
  alertCreatorUid: string;
  donorUid: string;
  donorName: string;
  bloodGroup: BloodGroup;
  contactPhone: string;
  etaMinutes: number;
  status: AlertResponseStatus;
  locationSharingConsented?: boolean;
  whatsappConsent?: boolean;
  liveLat?: number;
  liveLng?: number;
  distanceKm?: number;
  trackingUpdatedAt?: unknown;
  notificationChannel?: 'whatsapp_business' | 'in_app' | 'web';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DonationRecord {
  id: string;
  donorUid: string;
  donorName: string;
  bloodGroup: BloodGroup;
  hospitalBankId: string;
  hospitalOwnerUid: string;
  hospitalName: string;
  units: number;
  donationDate: string; // YYYY-MM-DD
  status: 'pending' | 'verified' | 'rejected';
  certificateId: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface BloodTransaction {
  id: string;
  hospitalBankId: string;
  hospitalOwnerUid: string;
  hospitalName: string;
  txType: 'take_blood' | 'give_emergency';
  bloodGroup: BloodGroup;
  units: number;
  personName: string;
  referenceId: string;
  notes: string;
  createdAt?: unknown;
}

export interface BloodCamp {
  id: string;
  ownerUid: string;
  campTitle: string;
  organizerType: 'doctor' | 'hospital';
  doctorName: string;
  hospitalName: string;
  campDate: string; // YYYY-MM-DD
  startTime: string;
  endTime: string;
  city: string;
  venue: string;
  pincode: string;
  lat: number;
  lng: number;
  targetUnits: number;
  bloodGroupsNeeded: string;
  helplinePhone: string;
  status: 'upcoming' | 'ongoing' | 'completed' | 'cancelled';
  notes: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CampRegistration {
  id: string;
  campId: string;
  campOwnerUid: string;
  donorUid: string;
  donorName: string;
  bloodGroup: BloodGroup;
  preferredSlot: string;
  status: 'registered' | 'checked_in' | 'cancelled';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type CampPostMediaType = 'photo' | 'video' | 'vlog';

export interface CampPost {
  id: string;
  ownerUid: string;
  authorName: string;
  authorRole: 'doctor' | 'hospital' | 'donor';
  campId: string;
  campTitle: string;
  hospitalName: string;
  city: string;
  mediaType: CampPostMediaType;
  mediaUrl: string;
  caption: string;
  tags: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface CampPostLike {
  id: string;
  postId: string;
  userUid: string;
  createdAt?: unknown;
}

export interface CampPostComment {
  id: string;
  postId: string;
  authorUid: string;
  authorName: string;
  authorRole: 'doctor' | 'hospital' | 'donor' | 'patient';
  text: string;
  createdAt?: unknown;
}

export interface AvailableDbDonor {
  key: string;
  source: 'self' | 'registry';
  docId: string;
  ownerUid: string;
  donorUidForCert: string;
  displayName: string;
  bloodGroup: BloodGroup;
  city: string;
  area?: string;
  pincode: string;
  lat: number;
  lng: number;
  lastDonationDate: string;
  totalDonations: number;
  age?: number;
  dateOfBirth?: string;
  healthEligible: boolean;
  isAvailable: boolean;
  photoUrl?: string;
}

export interface CityCoordinate {
  city: string;
  pincode: string;
  lat: number;
  lng: number;
}

export const CITY_PRESETS: CityCoordinate[] = [
  { city: 'Bengaluru', pincode: '560001', lat: 12.9716, lng: 77.5946 },
  { city: 'Mysuru', pincode: '570001', lat: 12.2958, lng: 76.6394 },
  { city: 'Hubballi', pincode: '580020', lat: 15.3647, lng: 75.124 },
  { city: 'Mangaluru', pincode: '575001', lat: 12.9141, lng: 74.856 },
  { city: 'Belagavi', pincode: '590001', lat: 15.8497, lng: 74.4977 },
  { city: 'Hyderabad', pincode: '500001', lat: 17.385, lng: 78.4867 },
  { city: 'Chennai', pincode: '600001', lat: 13.0827, lng: 80.2707 },
  { city: 'Mumbai', pincode: '400001', lat: 19.076, lng: 72.8777 },
  { city: 'Pune', pincode: '411001', lat: 18.5204, lng: 73.8567 },
  { city: 'New Delhi', pincode: '110001', lat: 28.6139, lng: 77.209 },
];

export function resolveCityCoordinates(cityInput: string): { lat: number; lng: number } {
  const normalized = cityInput.trim().toLowerCase();
  const match = CITY_PRESETS.find((c) => c.city.toLowerCase() === normalized);
  if (match) {
    return { lat: match.lat, lng: match.lng };
  }
  return { lat: 12.9716, lng: 77.5946 };
}

export function resolveAreaCoordinates(
  cityInput: string,
  areaInput: string
): { lat: number; lng: number } {
  const base = resolveCityCoordinates(cityInput);
  const str = areaInput.trim().toLowerCase();
  if (!str) return base;
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) % 1000;
  }
  const latOffset = ((hash % 41) - 20) * 0.0014;
  const lngOffset = (((hash * 7) % 41) - 20) * 0.0014;
  return {
    lat: Math.round((base.lat + latOffset) * 10000) / 10000,
    lng: Math.round((base.lng + lngOffset) * 10000) / 10000,
  };
}

/**
 * Haversine great-circle distance in kilometers.
 */
export function calculateDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

export const MIN_DONOR_AGE = 18;
export const DONATION_COOLDOWN_YEARS = 2;

export function getDefaultDobForAge(yearsAgo: number): string {
  const now = new Date();
  const yyyy = now.getFullYear() - Math.max(0, Math.round(yearsAgo));
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function calculateAgeFromDob(dateOfBirth?: string): number | null {
  if (!dateOfBirth) return null;
  const trimmed = dateOfBirth.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [yStr, mStr, dStr] = trimmed.split('-');
  const yyyy = Number(yStr);
  const mm = Number(mStr);
  const dd = Number(dStr);
  const birth = new Date(yyyy, mm - 1, dd);
  if (
    Number.isNaN(birth.getTime()) ||
    birth.getFullYear() !== yyyy ||
    birth.getMonth() !== mm - 1 ||
    birth.getDate() !== dd
  ) {
    return null;
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (birth.getTime() > today.getTime()) return null;

  let age = today.getFullYear() - yyyy;
  const monthDiff = today.getMonth() - (mm - 1);
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < dd)) {
    age -= 1;
  }
  if (age < 0 || age > 120) return null;
  return age;
}

export function isDonorAgeEligible(age?: number, dateOfBirth?: string): boolean {
  if (dateOfBirth && dateOfBirth.trim().length > 0) {
    const dobAge = calculateAgeFromDob(dateOfBirth);
    return dobAge !== null && dobAge >= MIN_DONOR_AGE;
  }
  if (age === undefined || age === null) return true;
  return Number.isFinite(age) && age >= MIN_DONOR_AGE;
}

export interface CooldownStatus {
  isCooldownClear: boolean;
  daysSinceLastDonation: number | null;
  daysRemaining: number;
  totalCooldownDays: number;
  nextEligibleDate: string | null;
}

/**
 * Mandatory 2-year (1 donation every 2 years) whole blood donation cooldown calculator.
 */
export function computeCooldownStatus(lastDonationDate: string): CooldownStatus {
  if (!lastDonationDate || lastDonationDate.trim().length !== 10) {
    return {
      isCooldownClear: true,
      daysSinceLastDonation: null,
      daysRemaining: 0,
      totalCooldownDays: 730,
      nextEligibleDate: null,
    };
  }
  const parsed = new Date(`${lastDonationDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return {
      isCooldownClear: true,
      daysSinceLastDonation: null,
      daysRemaining: 0,
      totalCooldownDays: 730,
      nextEligibleDate: null,
    };
  }
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const nextDate = new Date(
    parsed.getFullYear() + DONATION_COOLDOWN_YEARS,
    parsed.getMonth(),
    parsed.getDate()
  );
  const diffMs = todayMidnight.getTime() - parsed.getTime();
  const daysElapsed = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
  const totalCooldownDays = Math.max(
    730,
    Math.round((nextDate.getTime() - parsed.getTime()) / (1000 * 60 * 60 * 24))
  );
  const isCooldownClear = todayMidnight.getTime() >= nextDate.getTime();
  const daysRemaining = isCooldownClear
    ? 0
    : Math.max(
        1,
        Math.ceil((nextDate.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24))
      );

  const yyyy = nextDate.getFullYear();
  const mm = String(nextDate.getMonth() + 1).padStart(2, '0');
  const dd = String(nextDate.getDate()).padStart(2, '0');
  const nextEligibleDate = `${yyyy}-${mm}-${dd}`;

  return {
    isCooldownClear,
    daysSinceLastDonation: daysElapsed,
    daysRemaining,
    totalCooldownDays,
    nextEligibleDate,
  };
}

/**
 * Red blood cell compatibility: which donor blood groups can safely donate to a recipient group.
 */
export const COMPATIBLE_DONORS: Record<BloodGroup, BloodGroup[]> = {
  'O-': ['O-'],
  'O+': ['O-', 'O+'],
  'A-': ['O-', 'A-'],
  'A+': ['O-', 'O+', 'A-', 'A+'],
  'B-': ['O-', 'B-'],
  'B+': ['O-', 'O+', 'B-', 'B+'],
  'AB-': ['O-', 'A-', 'B-', 'AB-'],
  'AB+': ['O-', 'O+', 'A-', 'A+', 'B-', 'B+', 'AB-', 'AB+'],
};

export interface MatchedDonorWithDistance {
  donor: DonorProfile;
  distanceKm: number;
}

export interface AutoRadiusMatchResult {
  searchRadiusUsedKm: 10 | 50;
  expandedTo50Km: boolean;
  within10KmCount: number;
  within50KmCount: number;
  matchedDonors: MatchedDonorWithDistance[];
}

/**
 * Automatically searches eligible donors with exact same blood group within 10 km;
 * extends search radius to 50 km automatically when no 10 km match is available.
 */
export function computeAutoRadiusMatches(
  donors: DonorProfile[],
  bloodGroup: BloodGroup,
  targetLat: number,
  targetLng: number
): AutoRadiusMatchResult {
  const exactEligible = donors
    .filter((d) => {
      const cooldown = computeCooldownStatus(d.lastDonationDate);
      return (
        d.isAvailable &&
        d.healthEligible &&
        isDonorAgeEligible(d.age, d.dateOfBirth) &&
        cooldown.isCooldownClear &&
        d.bloodGroup === bloodGroup
      );
    })
    .map((donor) => ({
      donor,
      distanceKm: calculateDistanceKm(targetLat, targetLng, donor.lat, donor.lng),
    }))
    .sort((a, b) => a.distanceKm - b.distanceKm);

  const within10Km = exactEligible.filter((item) => item.distanceKm <= 10);
  const within50Km = exactEligible.filter((item) => item.distanceKm <= 50);

  if (within10Km.length > 0) {
    return {
      searchRadiusUsedKm: 10,
      expandedTo50Km: false,
      within10KmCount: within10Km.length,
      within50KmCount: within50Km.length,
      matchedDonors: within10Km,
    };
  }

  return {
    searchRadiusUsedKm: 50,
    expandedTo50Km: true,
    within10KmCount: 0,
    within50KmCount: within50Km.length,
    matchedDonors: within50Km,
  };
}

export function estimateEtaMinutes(distanceKm: number): number {
  if (!Number.isFinite(distanceKm) || distanceKm <= 0) return 5;
  return Math.max(3, Math.min(360, Math.round((distanceKm / 25) * 60) + 3));
}

export function computeEffectiveTrackingStage(
  alert: EmergencyAlert,
  responses: AlertResponse[]
): EmergencyTrackingStage {
  if (alert.status === 'cancelled') return 'cancelled';
  if (alert.status === 'fulfilled' || alert.trackingStage === 'request_completed') {
    return 'request_completed';
  }
  if (
    responses.some((r) => r.status === 'reached_hospital' || r.status === 'arrived') ||
    alert.trackingStage === 'donor_reached_hospital'
  ) {
    return 'donor_reached_hospital';
  }
  if (
    responses.some((r) => r.status === 'on_the_way') ||
    alert.trackingStage === 'donor_on_the_way'
  ) {
    return 'donor_on_the_way';
  }
  if (
    responses.some((r) => r.status === 'accepted' || r.status === 'pledged') ||
    alert.trackingStage === 'donor_accepted'
  ) {
    return 'donor_accepted';
  }
  if (
    (alert.notifiedDonorCount ?? 0) > 0 ||
    responses.some((r) => r.status === 'notified') ||
    alert.trackingStage === 'donor_notified'
  ) {
    return 'donor_notified';
  }
  return 'request_sent';
}

export function createEmptyInventory(): BloodInventory {
  return {
    'A+': 0,
    'A-': 0,
    'B+': 0,
    'B-': 0,
    'AB+': 0,
    'AB-': 0,
    'O+': 0,
    'O-': 0,
  };
}

export function generateCertificateCode(): string {
  const year = new Date().getFullYear();
  const rand = Math.random().toString(36).substring(2, 6).toUpperCase();
  const tail = Date.now().toString().slice(-4);
  return `CERT-VTL-${year}-${rand}${tail}`;
}

export interface HospitalPreset {
  slug: string;
  name: string;
  licenseNumber: string;
  city: string;
  pincode: string;
  address: string;
  contactPhone: string;
  lat: number;
  lng: number;
  inventory: BloodInventory;
}

export const PARTNER_HOSPITAL_PRESETS: HospitalPreset[] = [
  {
    slug: 'victoria',
    name: 'Victoria Hospital Regional Blood Bank',
    licenseNumber: 'KA-BLR-BB-0104',
    city: 'Bengaluru',
    pincode: '560002',
    address: 'Fort Road, Kalasipalyam, Bengaluru',
    contactPhone: '+91 80 2670 1150',
    lat: 12.9634,
    lng: 77.5738,
    inventory: { 'A+': 18, 'A-': 4, 'B+': 22, 'B-': 5, 'AB+': 9, 'AB-': 2, 'O+': 27, 'O-': 6 },
  },
  {
    slug: 'stjohns',
    name: "St. John's Medical College Blood Centre",
    licenseNumber: 'KA-BLR-BB-0218',
    city: 'Bengaluru',
    pincode: '560034',
    address: 'Sarjapur Road, Koramangala, Bengaluru',
    contactPhone: '+91 80 2206 5000',
    lat: 12.9295,
    lng: 77.6213,
    inventory: { 'A+': 14, 'A-': 3, 'B+': 16, 'B-': 2, 'AB+': 7, 'AB-': 1, 'O+': 19, 'O-': 4 },
  },
  {
    slug: 'manipal',
    name: 'Manipal Hospital Transfusion Centre',
    licenseNumber: 'KA-BLR-BB-0342',
    city: 'Bengaluru',
    pincode: '560017',
    address: '98 HAL Old Airport Road, Bengaluru',
    contactPhone: '+91 80 2502 4444',
    lat: 12.9592,
    lng: 77.648,
    inventory: { 'A+': 11, 'A-': 2, 'B+': 15, 'B-': 3, 'AB+': 5, 'AB-': 2, 'O+': 21, 'O-': 3 },
  },
  {
    slug: 'narayana',
    name: 'Narayana Health City Blood Bank',
    licenseNumber: 'KA-BLR-BB-0419',
    city: 'Bengaluru',
    pincode: '560099',
    address: '258/A Bommasandra Industrial Area, Hosur Road, Bengaluru',
    contactPhone: '+91 80 7122 2222',
    lat: 12.8087,
    lng: 77.6946,
    inventory: { 'A+': 20, 'A-': 6, 'B+': 19, 'B-': 4, 'AB+': 8, 'AB-': 3, 'O+': 24, 'O-': 7 },
  },
  {
    slug: 'apollo_blr',
    name: 'Apollo Hospitals Bannerghatta Blood Bank',
    licenseNumber: 'KA-BLR-BB-0527',
    city: 'Bengaluru',
    pincode: '560076',
    address: '154/11 Bannerghatta Road, Opp. IIM-B, Bengaluru',
    contactPhone: '+91 80 2630 4050',
    lat: 12.8959,
    lng: 77.5985,
    inventory: { 'A+': 12, 'A-': 3, 'B+': 14, 'B-': 2, 'AB+': 6, 'AB-': 1, 'O+': 16, 'O-': 5 },
  },
  {
    slug: 'jss_mysuru',
    name: 'JSS Medical College Hospital Blood Bank',
    licenseNumber: 'KA-MYS-BB-0112',
    city: 'Mysuru',
    pincode: '570004',
    address: 'MG Road, Agrahara, Mysuru',
    contactPhone: '+91 821 233 5555',
    lat: 12.2995,
    lng: 76.6542,
    inventory: { 'A+': 15, 'A-': 4, 'B+': 18, 'B-': 3, 'AB+': 6, 'AB-': 2, 'O+': 22, 'O-': 4 },
  },
  {
    slug: 'kmc_mangaluru',
    name: 'KMC Hospital Ambedkar Circle Blood Centre',
    licenseNumber: 'KA-MNG-BB-0205',
    city: 'Mangaluru',
    pincode: '575001',
    address: 'Dr. B R Ambedkar Circle, Balmatta, Mangaluru',
    contactPhone: '+91 824 244 4590',
    lat: 12.8716,
    lng: 74.8473,
    inventory: { 'A+': 13, 'A-': 3, 'B+': 11, 'B-': 2, 'AB+': 5, 'AB-': 1, 'O+': 17, 'O-': 3 },
  },
  {
    slug: 'kims_hubballi',
    name: 'KIMS Hospital Regional Blood Bank',
    licenseNumber: 'KA-HBL-BB-0309',
    city: 'Hubballi',
    pincode: '580021',
    address: 'PB Road, Vidyanagar, Hubballi',
    contactPhone: '+91 836 237 0057',
    lat: 15.3607,
    lng: 75.1268,
    inventory: { 'A+': 10, 'A-': 2, 'B+': 14, 'B-': 2, 'AB+': 4, 'AB-': 1, 'O+': 15, 'O-': 2 },
  },
  {
    slug: 'kle_belagavi',
    name: 'KLE Dr. Prabhakar Kore Hospital Blood Bank',
    licenseNumber: 'KA-BLG-BB-0411',
    city: 'Belagavi',
    pincode: '590010',
    address: 'Nehru Nagar, Belagavi',
    contactPhone: '+91 831 247 3777',
    lat: 15.8819,
    lng: 74.5171,
    inventory: { 'A+': 16, 'A-': 5, 'B+': 17, 'B-': 3, 'AB+': 7, 'AB-': 2, 'O+': 20, 'O-': 5 },
  },
  {
    slug: 'nims_hyd',
    name: 'NIMS Emergency & Transfusion Blood Centre',
    licenseNumber: 'TS-HYD-BB-0602',
    city: 'Hyderabad',
    pincode: '500082',
    address: 'Punjagutta Market Road, Hyderabad',
    contactPhone: '+91 40 2348 9000',
    lat: 17.4216,
    lng: 78.4519,
    inventory: { 'A+': 21, 'A-': 4, 'B+': 25, 'B-': 6, 'AB+': 9, 'AB-': 3, 'O+': 30, 'O-': 8 },
  },
];

export function getUpcomingIsoDate(daysFromToday: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysFromToday);
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export interface BloodCampPreset {
  slug: string;
  campTitle: string;
  organizerType: 'doctor' | 'hospital';
  doctorName: string;
  hospitalName: string;
  daysFromToday: number;
  startTime: string;
  endTime: string;
  city: string;
  venue: string;
  pincode: string;
  lat: number;
  lng: number;
  targetUnits: number;
  bloodGroupsNeeded: string;
  helplinePhone: string;
  status: 'upcoming' | 'ongoing';
  notes: string;
}

export const SAMPLE_BLOOD_CAMPS: BloodCampPreset[] = [
  {
    slug: 'stjohns_cardiac_camp',
    campTitle: 'Bengaluru Mega Voluntary Blood Donation Camp',
    organizerType: 'hospital',
    doctorName: 'Dr. Kavitha Rao (Chief Transfusion Officer)',
    hospitalName: "St. John's Medical College Blood Centre",
    daysFromToday: 3,
    startTime: '09:00',
    endTime: '16:30',
    city: 'Bengaluru',
    venue: 'Main Auditorium, Sarjapur Road, Koramangala',
    pincode: '560034',
    lat: 12.9295,
    lng: 77.6213,
    targetUnits: 180,
    bloodGroupsNeeded: 'All Blood Groups (Priority: O-, A-, B-)',
    helplinePhone: '+91 80 2206 5000',
    status: 'upcoming',
    notes: 'Free hemoglobin screening, medical checkup, refreshments & verified digital donor certificates issued on-site.',
  },
  {
    slug: 'dr_mehta_indiranagar',
    campTitle: 'Dr. Arjun Mehta Community Hematology Blood Drive',
    organizerType: 'doctor',
    doctorName: 'Dr. Arjun Mehta (MD, Hematology)',
    hospitalName: 'Manipal Hospital Transfusion Centre',
    daysFromToday: 6,
    startTime: '08:30',
    endTime: '14:30',
    city: 'Bengaluru',
    venue: '100 Feet Road Medical Pavilion, Indiranagar',
    pincode: '560038',
    lat: 12.9784,
    lng: 77.6408,
    targetUnits: 90,
    bloodGroupsNeeded: 'O+, O-, A+, B+',
    helplinePhone: '+91 80 2502 4444',
    status: 'upcoming',
    notes: 'Doctor-supervised mobile apheresis & whole-blood unit collection. Eligible for donors aged 18+ (2-year interval).',
  },
  {
    slug: 'victoria_emergency_camp',
    campTitle: 'Victoria Hospital Trauma & Thalassemia Support Camp',
    organizerType: 'hospital',
    doctorName: 'Dr. Priya Nair (Medical Superintendent)',
    hospitalName: 'Victoria Hospital Regional Blood Bank',
    daysFromToday: 10,
    startTime: '09:30',
    endTime: '17:00',
    city: 'Bengaluru',
    venue: 'Centenary Block Hall, Fort Road, Kalasipalyam',
    pincode: '560002',
    lat: 12.9634,
    lng: 77.5738,
    targetUnits: 220,
    bloodGroupsNeeded: 'All Blood Groups (Urgent: AB-, O-)',
    helplinePhone: '+91 80 2670 1150',
    status: 'upcoming',
    notes: 'Supporting emergency trauma wards and pediatric thalassemia transfusions. Walk-in and pre-booked donor slots open.',
  },
  {
    slug: 'dr_deshmukh_mysuru',
    campTitle: 'Mysuru Doctors Guild & JSS Hospital Blood Camp',
    organizerType: 'doctor',
    doctorName: 'Dr. Sameer Deshmukh (Senior Pathologist)',
    hospitalName: 'JSS Medical College Hospital Blood Bank',
    daysFromToday: 14,
    startTime: '09:00',
    endTime: '15:30',
    city: 'Mysuru',
    venue: 'JSS Health Sciences Courtyard, MG Road, Agrahara',
    pincode: '570004',
    lat: 12.2995,
    lng: 76.6542,
    targetUnits: 140,
    bloodGroupsNeeded: 'All Blood Groups',
    helplinePhone: '+91 821 233 5555',
    status: 'upcoming',
    notes: 'Joint camp led by Mysuru clinical physicians and JSS transfusion specialists. Bring valid ID proof.',
  },
];

export interface CampPostPreset {
  slug: string;
  authorName: string;
  authorRole: 'doctor' | 'hospital' | 'donor';
  campTitle: string;
  hospitalName: string;
  city: string;
  mediaType: CampPostMediaType;
  mediaUrl: string;
  caption: string;
  tags: string;
}

export const SAMPLE_CAMP_POSTS: CampPostPreset[] = [
  {
    slug: 'dr_kavitha_briefing_post',
    authorName: 'Dr. Kavitha Rao (Chief Transfusion Officer)',
    authorRole: 'doctor',
    campTitle: 'Bengaluru Mega Voluntary Blood Donation Camp',
    hospitalName: "St. John's Medical College Blood Centre",
    city: 'Bengaluru',
    mediaType: 'photo',
    mediaUrl: '/src/assets/images/doctor_camp_briefing_1796305892583.jpg',
    caption: 'Morning briefing with our medical volunteers & screening desk before opening donor slots! Eligible donors aged 18+ (2-year interval) can book their preferred morning slot right here.',
    tags: '#BloodDonationCamp #Bengaluru #SaveLives #VitalisBlood',
  },
  {
    slug: 'stjohns_community_hall_post',
    authorName: "St. John's Blood Centre Team",
    authorRole: 'hospital',
    campTitle: 'Bengaluru Mega Voluntary Blood Donation Camp',
    hospitalName: "St. John's Medical College Blood Centre",
    city: 'Bengaluru',
    mediaType: 'photo',
    mediaUrl: '/src/assets/images/blood_camp_community_1796305891938.jpg',
    caption: 'Calm, welcoming screening & donation lounge ready for community blood donors today! Every single unit helps trauma and thalassemia patients across the region.',
    tags: '#DonateBlood #CommunityHealth #BloodCamp #HospitalDrive',
  },
];
