import type { BloodGroup } from '../types/blood';

/**
 * Formats a phone string into digits for WhatsApp wa.me links.
 * Defaults 10-digit Indian mobile numbers to country code 91.
 */
export function sanitizePhoneForWhatsApp(phone?: string | null): string {
  if (!phone) return '';
  const digits = phone.replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length >= 11 && digits.length <= 15) return digits;
  return '';
}

/**
 * Formats a phone string for sms: URI links.
 */
export function sanitizePhoneForSms(phone?: string | null): string {
  if (!phone) return '';
  return phone.replace(/[^\d+]/g, '');
}

/**
 * Builds a WhatsApp click-to-chat URL with pre-filled emergency text.
 * Uses target phone number when available, otherwise opens WhatsApp message share.
 */
export function buildWhatsAppUrl(
  phone: string | null | undefined,
  message: string
): string {
  const cleanDigits = sanitizePhoneForWhatsApp(phone);
  const encoded = encodeURIComponent(message);
  return cleanDigits
    ? `https://wa.me/${cleanDigits}?text=${encoded}`
    : `https://wa.me/?text=${encoded}`;
}

/**
 * Builds a device Normal Message (SMS) URI with pre-filled emergency text.
 */
export function buildSmsUrl(
  phone: string | null | undefined,
  message: string
): string {
  const cleanPhone = sanitizePhoneForSms(phone);
  const encoded = encodeURIComponent(message);
  return cleanPhone
    ? `sms:${cleanPhone}?body=${encoded}`
    : `sms:?body=${encoded}`;
}

export function triggerSmsDispatch(
  phone: string | null | undefined,
  message: string
): void {
  if (typeof document === 'undefined') return;
  const smsHref = buildSmsUrl(phone, message);
  const link = document.createElement('a');
  link.href = smsHref;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export function buildEmergencyDonorMessage(params: {
  donorName: string;
  bloodGroup: BloodGroup;
  city: string;
  area?: string;
  pincode: string;
  hospitalName?: string;
  urgency?: string;
  lat?: number;
  lng?: number;
  googleMapsUrl?: string;
}): string {
  const location = params.area
    ? `${params.area}, ${params.city} (${params.pincode})`
    : `${params.city} (${params.pincode})`;
  const hospitalNote = params.hospitalName
    ? ` Destination: ${params.hospitalName}.`
    : '';
  const urgencyLabel = params.urgency
    ? `${params.urgency.toUpperCase()} `
    : '';
  const mapsUrl =
    params.googleMapsUrl ||
    (typeof params.lat === 'number' && typeof params.lng === 'number'
      ? buildGoogleMapsPlaceUrl(params.lat, params.lng)
      : '');
  const mapNote = mapsUrl ? ` Google Maps Location: ${mapsUrl}` : '';

  return `${urgencyLabel}EMERGENCY BLOOD DONOR ALERT: Eligible ${params.bloodGroup} donor ${params.donorName} in ${location}.${hospitalNote}${mapNote} Please reply urgently via Vitalis Blood Network.`;
}

export function buildEmergencyRecipientMessage(params: {
  recipientName: string;
  bloodGroup: BloodGroup;
  unitsRequired: number;
  hospitalName: string;
  city: string;
  area?: string;
  pincode: string;
  urgency: string;
  lat?: number;
  lng?: number;
  googleMapsUrl?: string;
}): string {
  const location = params.area
    ? `${params.area}, ${params.city} (${params.pincode})`
    : `${params.city} (${params.pincode})`;
  const mapsUrl =
    params.googleMapsUrl ||
    (typeof params.lat === 'number' && typeof params.lng === 'number'
      ? buildGoogleMapsPlaceUrl(params.lat, params.lng)
      : '');
  const mapNote = mapsUrl ? ` Google Maps Location: ${mapsUrl}` : '';

  return `${params.urgency.toUpperCase()} BLOOD REQUIREMENT: Patient ${params.recipientName} needs ${params.unitsRequired} unit(s) of ${params.bloodGroup} blood at ${params.hospitalName}, ${location}.${mapNote} Reply if you can donate or coordinate immediately.`;
}

export function buildBloodCampMessage(params: {
  campTitle: string;
  organizerType: 'doctor' | 'hospital';
  doctorName: string;
  hospitalName: string;
  campDate: string;
  startTime: string;
  endTime: string;
  venue: string;
  city: string;
  pincode: string;
  bloodGroupsNeeded: string;
  helplinePhone: string;
}): string {
  const orgLabel = params.organizerType === 'doctor' ? 'Doctor-Led' : 'Hospital-Organized';
  return `UPCOMING BLOOD DONATION CAMP (${orgLabel}): "${params.campTitle}" by ${params.doctorName} & ${params.hospitalName} on ${params.campDate} (${params.startTime}-${params.endTime}) at ${params.venue}, ${params.city} (${params.pincode}). Needed: ${params.bloodGroupsNeeded}. Helpline: ${params.helplinePhone}.`;
}

export function buildCampPostMessage(params: {
  authorName: string;
  campTitle: string;
  hospitalName: string;
  city: string;
  mediaType: 'photo' | 'video' | 'vlog';
  caption: string;
}): string {
  const kind =
    params.mediaType === 'vlog'
      ? 'Doctor/Camp Vlog'
      : params.mediaType === 'video'
        ? 'Camp Video'
        : 'Camp Photo Update';
  return `BLOOD CAMP ${kind.toUpperCase()} by ${params.authorName} (${params.hospitalName}, ${params.city}) · ${params.campTitle}: "${params.caption}" — View & join on Vitalis Blood Network.`;
}

export function buildGoogleMapsPlaceUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(4)},${lng.toFixed(4)}`;
}

export function buildGoogleMapsDirectionsUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(4)},${lng.toFixed(4)}`;
}

export function normalizeGoogleMapsUrl(
  rawUrl: string | undefined | null,
  lat: number,
  lng: number
): string {
  const trimmed = (rawUrl || '').trim();
  if (
    trimmed.startsWith('https://www.google.com/maps/') ||
    trimmed.startsWith('https://maps.google.com/')
  ) {
    return trimmed.slice(0, 240);
  }
  return buildGoogleMapsPlaceUrl(lat, lng);
}

export function buildHospitalAlertMessage(params: {
  hospitalName: string;
  hospitalAddress?: string;
  city: string;
  pincode: string;
  bloodGroup: BloodGroup;
  unitsNeeded: number;
  urgency: string;
  emergencyPhone?: string;
  googleMapsUrl?: string;
  radiusKm: number;
}): string {
  const addressPart = params.hospitalAddress
    ? `${params.hospitalAddress}, ${params.city} (${params.pincode})`
    : `${params.city} (${params.pincode})`;
  const phonePart = params.emergencyPhone
    ? ` Emergency Helpline: ${params.emergencyPhone}.`
    : '';
  const mapPart = params.googleMapsUrl
    ? ` Google Maps Location: ${params.googleMapsUrl}`
    : '';

  return `URGENT BLOOD ALERT (${params.urgency.toUpperCase()}): ${params.unitsNeeded} unit(s) of ${params.bloodGroup} needed at ${params.hospitalName}, ${addressPart} (Radius: ${params.radiusKm} km).${phonePart}${mapPart}`;
}

export function buildHospitalInviteMessage(params: {
  hospitalId: string;
  hospitalName: string;
  area: string;
  city: string;
  inviteUrl: string;
}): string {
  return `Invitation to Join Vitalis Emergency Blood Network: Hello ${params.hospitalName} (${params.area}, ${params.city}) team — your facility (ID: ${params.hospitalId}) is listed in the Bengaluru Hospital Database. Register & verify your blood bank profile to launch 10–50 km WhatsApp emergency blood alerts and live donor tracking: ${params.inviteUrl}`;
}

export type BrowserNotificationResult = 'sent' | 'denied' | 'unsupported';

/**
 * Fires a browser desktop/mobile notification if supported and permitted.
 */
export async function triggerBrowserNotification(
  title: string,
  body: string
): Promise<BrowserNotificationResult> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return 'unsupported';
  }

  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      return 'denied';
    }
  }

  if (permission !== 'granted') {
    return 'denied';
  }

  try {
    new Notification(title, {
      body,
      tag: `vitalis-alert-${Date.now()}`,
    });
    return 'sent';
  } catch {
    return 'unsupported';
  }
}
