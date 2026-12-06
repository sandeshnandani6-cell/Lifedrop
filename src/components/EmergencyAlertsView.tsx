import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Map as GoogleMap,
  AdvancedMarker,
  Pin,
  InfoWindow,
  useAdvancedMarkerRef,
} from '@vis.gl/react-google-maps';
import {
  Activity,
  AlertTriangle,
  Bell,
  BellRing,
  Camera,
  CheckCircle2,
  Clock,
  Copy,
  Crosshair,
  LocateFixed,
  MapPin,
  MessageCircle,
  MessageSquare,
  Navigation,
  Phone,
  Radio,
  RefreshCw,
  Send,
  ShieldCheck,
  UserPlus,
  XCircle,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  collection,
  deleteField,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  BLOOD_GROUPS,
  CITY_PRESETS,
  EMERGENCY_TRACKING_STEPS,
  MIN_DONOR_AGE,
  calculateAgeFromDob,
  calculateDistanceKm,
  computeAutoRadiusMatches,
  computeEffectiveTrackingStage,
  estimateEtaMinutes,
  getDefaultDobForAge,
  resolveCityCoordinates,
  type AlertResponse,
  type AlertResponseStatus,
  type BloodBank,
  type BloodGroup,
  type DonorPrivateContact,
  type DonorProfile,
  type EmergencyAlert,
  type HospitalDirectoryRecord,
  type UserAccount,
  type WhatsAppAlertLog,
} from '../types/blood';
import {
  clampInt,
  clampStr,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  buildGoogleMapsDirectionsUrl,
  buildHospitalAlertMessage,
  buildSmsUrl,
  buildWhatsAppUrl,
  normalizeGoogleMapsUrl,
  triggerSmsDispatch,
} from '../lib/messaging';
import {
  compressImageFileToDataUrl,
  isSafeMediaUrl,
} from '../lib/mediaUtils';

interface EmergencyAlertsViewProps {
  user: User | null;
  userAccount: UserAccount | null;
  donorProfile: DonorProfile | null;
  donorPrivateContact?: DonorPrivateContact | null;
  bloodBanks: BloodBank[];
  hospitalDirectory?: HospitalDirectoryRecord[];
  donors: DonorProfile[];
  alerts: EmergencyAlert[];
  preselectedBank: BloodBank | null;
  preselectedDirectoryHospital?: HospitalDirectoryRecord | null;
  preselectedBloodGroup: BloodGroup | null;
  hasMapsKey: boolean;
  onSignIn: () => void;
  onNotifyEmergency: (payload: {
    title: string;
    message: string;
    phone?: string;
  }) => void;
}

interface WhatsAppApiStatus {
  whatsappBusinessConfigured: boolean;
  webhookVerifyConfigured: boolean;
  apiVersion: string;
}

interface WhatsAppWebhookReplyItem {
  id: string;
  alertId: string;
  action: 'accept' | 'reject';
  maskedPhone: string;
  receivedAt: string;
}

interface DispatchResultItem {
  donorUid: string;
  status: 'sent' | 'consent_fallback' | 'skipped_no_consent' | 'skipped_no_phone' | 'failed';
  locationPinSent?: boolean;
  error?: string;
}

interface DispatchSummary {
  alertId: string;
  mode: string;
  configured: boolean;
  googleMapsUrl?: string;
  searchRadiusUsedKm: number;
  expandedTo50Km: boolean;
  matchedCount: number;
  consentedCount: number;
  sentCount: number;
  skippedNoConsentCount: number;
}

function formatTimestampTime(ts: unknown): string {
  if (!ts) return 'Just now';
  try {
    if (typeof ts === 'object' && ts !== null && 'toDate' in ts && typeof (ts as { toDate: () => Date }).toDate === 'function') {
      return (ts as { toDate: () => Date }).toDate().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    }
    if (typeof ts === 'string') {
      return new Date(ts).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      });
    }
  } catch {
    return 'Updated';
  }
  return 'Updated';
}

function formatResponseStatusLabel(status: AlertResponseStatus): string {
  switch (status) {
    case 'notified':
      return 'Notified';
    case 'pledged':
    case 'accepted':
      return 'Accepted';
    case 'on_the_way':
      return 'On The Way';
    case 'reached_hospital':
    case 'arrived':
      return 'Reached Hospital';
    case 'rejected':
      return 'Rejected';
    case 'withdrawn':
      return 'Withdrawn';
    default:
      return status;
  }
}

function getResponseStatusClasses(status: AlertResponseStatus): string {
  switch (status) {
    case 'notified':
      return 'bg-slate-100 text-slate-700 border-slate-200';
    case 'pledged':
    case 'accepted':
      return 'bg-sky-50 text-sky-800 border-sky-200';
    case 'on_the_way':
      return 'bg-amber-50 text-amber-800 border-amber-200';
    case 'reached_hospital':
    case 'arrived':
      return 'bg-emerald-50 text-emerald-800 border-emerald-200';
    case 'rejected':
    case 'withdrawn':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200';
  }
}

interface HospitalMarkerProps {
  alert: EmergencyAlert;
}

function HospitalDestinationMarker({ alert }: HospitalMarkerProps) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [open, setOpen] = useState(false);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: alert.lat, lng: alert.lng }}
        onClick={() => setOpen(true)}
        title={alert.hospitalName}
      >
        <Pin
          background="#be123c"
          borderColor="#881337"
          glyphColor="#ffffff"
          glyphText="H"
          scale={1.15}
        />
      </AdvancedMarker>
      {open && marker && (
        <InfoWindow anchor={marker} onCloseClick={() => setOpen(false)} maxWidth={240}>
          <div className="p-1 text-slate-900 space-y-1">
            <p className="text-xs font-semibold text-rose-700">Hospital Destination</p>
            <p className="text-sm font-bold leading-snug">{alert.hospitalName}</p>
            <p className="text-xs text-slate-600">
              {alert.city} ({alert.pincode}) · Needs {alert.unitsNeeded} unit(s) {alert.bloodGroup}
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

interface LiveDonorMarkerProps {
  donorIndex: number;
  response: AlertResponse;
  isFocused: boolean;
}

function LiveDonorMarker({ donorIndex, response, isFocused }: LiveDonorMarkerProps) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [open, setOpen] = useState(false);

  if (
    response.locationSharingConsented !== true ||
    typeof response.liveLat !== 'number' ||
    typeof response.liveLng !== 'number'
  ) {
    return null;
  }

  const isOnWay = response.status === 'on_the_way';
  const isReached = response.status === 'reached_hospital' || response.status === 'arrived';

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: response.liveLat, lng: response.liveLng }}
        onClick={() => setOpen(true)}
        title={`Donor ${donorIndex}: ${response.donorName}`}
      >
        <Pin
          background={isReached ? '#059669' : isOnWay ? '#d97706' : '#0284c7'}
          borderColor={isFocused ? '#0f172a' : '#ffffff'}
          glyphColor="#ffffff"
          glyphText={`D${donorIndex}`}
          scale={isFocused ? 1.2 : 1.0}
        />
      </AdvancedMarker>
      {open && marker && (
        <InfoWindow anchor={marker} onCloseClick={() => setOpen(false)} maxWidth={230}>
          <div className="p-1 text-slate-900 space-y-1">
            <p className="text-xs font-semibold text-slate-500">
              Tracked Donor #{donorIndex}
            </p>
            <p className="text-sm font-bold">{response.donorName}</p>
            <p className="text-xs font-mono text-slate-700">
              {response.bloodGroup} · {formatResponseStatusLabel(response.status)}
            </p>
            <p className="text-xs text-slate-600">
              {typeof response.distanceKm === 'number' ? `${response.distanceKm} km away · ` : ''}
              ETA {response.etaMinutes} min
            </p>
            <p className="text-[11px] text-emerald-700 font-medium">
              Live GPS shared with consent
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

interface LiveTrackingMapPanelProps {
  alert: EmergencyAlert;
  trackedResponses: AlertResponse[];
  hasMapsKey: boolean;
  focusedDonorUid: string | null;
}

function LiveTrackingMapPanel({
  alert,
  trackedResponses,
  hasMapsKey,
  focusedDonorUid,
}: LiveTrackingMapPanelProps) {
  const activeGpsDonors = trackedResponses.filter(
    (r) =>
      r.locationSharingConsented === true &&
      typeof r.liveLat === 'number' &&
      typeof r.liveLng === 'number'
  );

  const focusedDonor = activeGpsDonors.find((r) => r.donorUid === focusedDonorUid);
  const mapCenter =
    focusedDonor &&
    typeof focusedDonor.liveLat === 'number' &&
    typeof focusedDonor.liveLng === 'number'
      ? { lat: focusedDonor.liveLat, lng: focusedDonor.liveLng }
      : { lat: alert.lat, lng: alert.lng };

  return (
    <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50">
      <div className="px-3.5 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-slate-900">
          <Navigation className="w-4 h-4 text-rose-700" />
          <span>Live Multi-Donor Route &amp; ETA Monitor</span>
        </div>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-700 inline-block" />
            H: Hospital
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-600 inline-block" />
            D1/D2…: En-route Donor (GPS Consented)
          </span>
        </div>
      </div>

      {hasMapsKey ? (
        <div className="h-64 w-full relative">
          <GoogleMap
            mapId="DEMO_MAP_ID"
            center={mapCenter}
            defaultZoom={12}
            gestureHandling="greedy"
            disableDefaultUI={false}
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            className="w-full h-full"
          >
            <HospitalDestinationMarker alert={alert} />
            {trackedResponses.map((resp, idx) => (
              <LiveDonorMarker
                key={resp.id}
                donorIndex={idx + 1}
                response={resp}
                isFocused={focusedDonorUid === resp.donorUid}
              />
            ))}
          </GoogleMap>
        </div>
      ) : (
        <div className="p-4 text-xs text-slate-600 space-y-2">
          <p className="font-medium text-slate-800">
            Hospital Coordinates: <span className="font-mono">{alert.lat.toFixed(4)}, {alert.lng.toFixed(4)}</span>
          </p>
          {activeGpsDonors.length === 0 ? (
            <p className="text-slate-500">
              No donors are currently sharing live GPS coordinates. Live coordinates appear here as soon as an accepted donor grants explicit location sharing permission.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {trackedResponses.map((resp, idx) =>
                resp.locationSharingConsented &&
                typeof resp.liveLat === 'number' &&
                typeof resp.liveLng === 'number' ? (
                  <div key={resp.id} className="p-2.5 bg-white border border-slate-200 rounded-lg">
                    <p className="font-semibold text-slate-900">
                      Donor #{idx + 1}: {resp.donorName} ({resp.bloodGroup})
                    </p>
                    <p className="font-mono text-[11px] text-slate-600 mt-0.5">
                      GPS: {resp.liveLat.toFixed(4)}, {resp.liveLng.toFixed(4)} ·{' '}
                      {typeof resp.distanceKm === 'number' ? `${resp.distanceKm} km` : 'Nearby'} · ETA {resp.etaMinutes}m
                    </p>
                  </div>
                ) : null
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function EmergencyAlertsView({
  user,
  userAccount,
  donorProfile,
  donorPrivateContact,
  bloodBanks,
  hospitalDirectory = [],
  donors,
  alerts,
  preselectedBank,
  preselectedDirectoryHospital,
  preselectedBloodGroup,
  hasMapsKey,
  onSignIn,
  onNotifyEmergency,
}: EmergencyAlertsViewProps) {
  // Quick Donor Registration state (Requirement 1)
  const [showDonorRegCard, setShowDonorRegCard] = useState(!donorProfile);
  const [regName, setRegName] = useState(
    donorProfile?.displayName || userAccount?.displayName || user?.displayName || ''
  );
  const [regPhone, setRegPhone] = useState(
    donorPrivateContact?.phone || userAccount?.phone || '+91 98765 43210'
  );
  const [regSameWhatsApp, setRegSameWhatsApp] = useState(
    !donorPrivateContact?.whatsappPhone ||
      donorPrivateContact.whatsappPhone === donorPrivateContact?.phone
  );
  const [regWhatsApp, setRegWhatsApp] = useState(
    donorPrivateContact?.whatsappPhone ||
      donorPrivateContact?.phone ||
      userAccount?.phone ||
      '+91 98765 43210'
  );
  const [regPhotoUrl, setRegPhotoUrl] = useState(donorProfile?.photoUrl || '');
  const [uploadingRegPhoto, setUploadingRegPhoto] = useState(false);
  const [regDob, setRegDob] = useState(
    () =>
      donorProfile?.dateOfBirth ||
      (typeof donorProfile?.age === 'number'
        ? getDefaultDobForAge(donorProfile.age)
        : getDefaultDobForAge(25))
  );
  const regAge = useMemo(() => calculateAgeFromDob(regDob), [regDob]);
  const regAgeEligible = regAge !== null && regAge >= MIN_DONOR_AGE;
  const [regBloodGroup, setRegBloodGroup] = useState<BloodGroup>(
    donorProfile?.bloodGroup || 'O+'
  );
  const [regCity, setRegCity] = useState(donorProfile?.city || userAccount?.city || 'Bengaluru');
  const [regPincode, setRegPincode] = useState(
    donorProfile?.pincode || userAccount?.pincode || '560001'
  );
  const [regCoords, setRegCoords] = useState<{ lat: number; lng: number } | null>(
    donorProfile ? { lat: donorProfile.lat, lng: donorProfile.lng } : null
  );
  const [regWhatsappConsent, setRegWhatsappConsent] = useState(
    donorProfile?.whatsappConsent ?? true
  );
  const [regLocationConsent, setRegLocationConsent] = useState(
    donorProfile?.locationConsent ?? true
  );
  const [regCapturingGps, setRegCapturingGps] = useState(false);
  const [regSaving, setRegSaving] = useState(false);
  const [regMessage, setRegMessage] = useState<string | null>(null);

  // Emergency Request Form state (Requirement 2 & 3)
  const [requesterName, setRequesterName] = useState(
    userAccount?.displayName || user?.displayName || ''
  );
  const [hospitalName, setHospitalName] = useState(
    preselectedDirectoryHospital?.hospitalName ||
      preselectedBank?.name ||
      bloodBanks[0]?.name ||
      'Victoria Hospital Regional Blood Bank'
  );
  const [hospitalAddress, setHospitalAddress] = useState(
    preselectedDirectoryHospital?.fullAddress ||
      preselectedBank?.address ||
      bloodBanks[0]?.address ||
      'Fort Road, Kalasipalyam, Bengaluru'
  );
  const [bloodGroup, setBloodGroup] = useState<BloodGroup>(
    preselectedBloodGroup || 'O-'
  );
  const [unitsNeeded, setUnitsNeeded] = useState(2);
  const [urgency, setUrgency] = useState<'critical' | 'urgent'>('critical');
  const [city, setCity] = useState(
    preselectedDirectoryHospital?.city ||
      preselectedBank?.city ||
      userAccount?.city ||
      'Bengaluru'
  );
  const [pincode, setPincode] = useState(
    preselectedDirectoryHospital?.pincode ||
      preselectedBank?.pincode ||
      userAccount?.pincode ||
      '560001'
  );
  const [hospitalGpsCoords, setHospitalGpsCoords] = useState<{ lat: number; lng: number } | null>(
    preselectedDirectoryHospital
      ? { lat: preselectedDirectoryHospital.lat, lng: preselectedDirectoryHospital.lng }
      : preselectedBank
        ? { lat: preselectedBank.lat, lng: preselectedBank.lng }
        : null
  );
  const [targetDispatchPhone, setTargetDispatchPhone] = useState(
    preselectedDirectoryHospital?.emergencyContactNumber ||
      preselectedDirectoryHospital?.contactNumber ||
      preselectedBank?.contactPhone ||
      userAccount?.phone ||
      ''
  );
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [lastBroadcastSummary, setLastBroadcastSummary] = useState<string | null>(null);
  const [dispatchSummary, setDispatchSummary] = useState<DispatchSummary | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // WhatsApp Business Platform API readiness & webhook replies
  const [waApiStatus, setWaApiStatus] = useState<WhatsAppApiStatus | null>(null);
  const [webhookRepliesByAlert, setWebhookRepliesByAlert] = useState<
    Record<string, WhatsAppWebhookReplyItem[]>
  >({});
  const [checkingRepliesAlertId, setCheckingRepliesAlertId] = useState<string | null>(null);

  // Donor confirmation form state per alert (Requirement 5)
  const [pledgeAlertId, setPledgeAlertId] = useState<string | null>(null);
  const [etaMinutes, setEtaMinutes] = useState(20);
  const [pledgePhone, setPledgePhone] = useState(
    donorPrivateContact?.phone || userAccount?.phone || '+91 98765 43210'
  );
  const [pledgeAllowLiveGps, setPledgeAllowLiveGps] = useState(true);
  const [pledgeSaving, setPledgeSaving] = useState(false);

  // Active live GPS watch tracking state (Requirement 7)
  const [activeTrackingAlertId, setActiveTrackingAlertId] = useState<string | null>(null);
  const [trackingError, setTrackingError] = useState<string | null>(null);
  const [focusedDonorByAlert, setFocusedDonorByAlert] = useState<Record<string, string | null>>({});
  const watchIdRef = useRef<number | null>(null);
  const lastGpsPushMsRef = useRef<number>(0);

  // Responses & WhatsApp audit logs tracked for alerts
  const [responsesByAlert, setResponsesByAlert] = useState<Record<string, AlertResponse[]>>({});
  const [waLogsByAlert, setWaLogsByAlert] = useState<Record<string, WhatsAppAlertLog[]>>({});

  useEffect(() => {
    setShowDonorRegCard(!donorProfile);
    if (donorProfile) {
      setRegName(donorProfile.displayName);
      if (donorProfile.dateOfBirth && donorProfile.dateOfBirth.length === 10) {
        setRegDob(donorProfile.dateOfBirth);
      } else if (typeof donorProfile.age === 'number') {
        setRegDob(getDefaultDobForAge(donorProfile.age));
      }
      setRegBloodGroup(donorProfile.bloodGroup);
      setRegCity(donorProfile.city);
      setRegPincode(donorProfile.pincode);
      setRegCoords({ lat: donorProfile.lat, lng: donorProfile.lng });
      setRegWhatsappConsent(donorProfile.whatsappConsent ?? true);
      setRegLocationConsent(donorProfile.locationConsent ?? true);
      setRegPhotoUrl(donorProfile.photoUrl || '');
    }
  }, [donorProfile]);

  useEffect(() => {
    if (donorPrivateContact?.phone) {
      setRegPhone(donorPrivateContact.phone);
      setPledgePhone(donorPrivateContact.phone);
      const wa = donorPrivateContact.whatsappPhone || donorPrivateContact.phone;
      setRegWhatsApp(wa);
      setRegSameWhatsApp(wa === donorPrivateContact.phone);
    } else if (userAccount?.phone) {
      setRegPhone(userAccount.phone);
      setRegWhatsApp(userAccount.phone);
      setRegSameWhatsApp(true);
      setPledgePhone(userAccount.phone);
      if (!targetDispatchPhone) setTargetDispatchPhone(userAccount.phone);
    }
  }, [donorPrivateContact, userAccount, targetDispatchPhone]);

  useEffect(() => {
    if (preselectedDirectoryHospital) {
      setHospitalName(preselectedDirectoryHospital.hospitalName);
      setHospitalAddress(preselectedDirectoryHospital.fullAddress);
      setCity(preselectedDirectoryHospital.city);
      setPincode(preselectedDirectoryHospital.pincode);
      setHospitalGpsCoords({
        lat: preselectedDirectoryHospital.lat,
        lng: preselectedDirectoryHospital.lng,
      });
      setTargetDispatchPhone(
        preselectedDirectoryHospital.emergencyContactNumber ||
          preselectedDirectoryHospital.contactNumber
      );
    } else if (preselectedBank) {
      setHospitalName(preselectedBank.name);
      setHospitalAddress(preselectedBank.address);
      setCity(preselectedBank.city);
      setPincode(preselectedBank.pincode);
      setHospitalGpsCoords({ lat: preselectedBank.lat, lng: preselectedBank.lng });
      if (preselectedBank.contactPhone) {
        setTargetDispatchPhone(preselectedBank.contactPhone);
      }
    }
    if (preselectedBloodGroup) {
      setBloodGroup(preselectedBloodGroup);
    }
  }, [preselectedBank, preselectedDirectoryHospital, preselectedBloodGroup]);

  useEffect(() => {
    if (userAccount?.displayName && !requesterName) {
      setRequesterName(userAccount.displayName);
    }
    if (userAccount?.displayName && !regName) {
      setRegName(userAccount.displayName);
    }
  }, [userAccount, requesterName, regName]);

  // Check WhatsApp Business server status on mount
  useEffect(() => {
    let active = true;
    fetch('/api/whatsapp/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: WhatsAppApiStatus | null) => {
        if (active && data) setWaApiStatus(data);
      })
      .catch(() => {
        // Non-blocking readiness check
      });
    return () => {
      active = false;
    };
  }, []);

  // Cleanup geolocation watch on unmount
  useEffect(() => {
    return () => {
      if (watchIdRef.current !== null && navigator.geolocation) {
        navigator.geolocation.clearWatch(watchIdRef.current);
      }
    };
  }, []);

  // Listen to responses and WhatsApp audit logs for alerts
  useEffect(() => {
    if (!user || alerts.length === 0) {
      setResponsesByAlert({});
      setWaLogsByAlert({});
      return;
    }

    const unsubs: (() => void)[] = [];
    for (const alert of alerts) {
      const responsesCol = collection(db, 'emergencyAlerts', alert.id, 'responses');
      const q =
        alert.creatorUid === user.uid
          ? query(responsesCol, where('alertCreatorUid', '==', user.uid))
          : query(responsesCol, where('donorUid', '==', user.uid));

      const unsub = onSnapshot(
        q,
        (snap) => {
          const items: AlertResponse[] = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<AlertResponse, 'id'>),
          }));
          setResponsesByAlert((prev) => ({ ...prev, [alert.id]: items }));
        },
        (err) => {
          handleFirestoreError(
            err,
            OperationType.LIST,
            `emergencyAlerts/${alert.id}/responses`
          );
        }
      );
      unsubs.push(unsub);

      if (alert.creatorUid === user.uid) {
        const logsQuery = query(
          collection(db, 'emergencyAlerts', alert.id, 'whatsappLogs'),
          where('alertCreatorUid', '==', user.uid)
        );
        const unsubLogs = onSnapshot(
          logsQuery,
          (snap) => {
            const logs: WhatsAppAlertLog[] = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<WhatsAppAlertLog, 'id'>),
            }));
            setWaLogsByAlert((prev) => ({ ...prev, [alert.id]: logs }));
          },
          (err) => {
            handleFirestoreError(
              err,
              OperationType.LIST,
              `emergencyAlerts/${alert.id}/whatsappLogs`
            );
          }
        );
        unsubs.push(unsubLogs);
      }
    }

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [user, alerts]);

  // Creator auto-sync: keep alert.trackingStage synced with latest donor response progression
  useEffect(() => {
    if (!user) return;
    for (const alert of alerts) {
      if (alert.creatorUid !== user.uid || alert.status !== 'active') continue;
      const responses = responsesByAlert[alert.id] || [];
      const effectiveStage = computeEffectiveTrackingStage(alert, responses);
      if (alert.trackingStage && effectiveStage !== alert.trackingStage && effectiveStage !== 'request_completed') {
        void updateDoc(doc(db, 'emergencyAlerts', alert.id), {
          trackingStage: effectiveStage,
          updatedAt: serverTimestamp(),
        }).catch(() => {
          // Non-fatal background sync
        });
      }
    }
  }, [user, alerts, responsesByAlert]);

  const registeredDirectoryHospitals = useMemo(
    () =>
      hospitalDirectory.filter((h) => h.registrationStatus === 'registered').slice(0, 120),
    [hospitalDirectory]
  );

  const targetCoords = useMemo(() => {
    if (hospitalGpsCoords) return hospitalGpsCoords;
    const matchedDir = hospitalDirectory.find((h) => h.hospitalName === hospitalName);
    if (matchedDir) return { lat: matchedDir.lat, lng: matchedDir.lng };
    const matchedBank = bloodBanks.find((b) => b.name === hospitalName);
    if (matchedBank) return { lat: matchedBank.lat, lng: matchedBank.lng };
    return resolveCityCoordinates(city);
  }, [hospitalGpsCoords, hospitalDirectory, bloodBanks, hospitalName, city]);

  const targetGoogleMapsUrl = useMemo(
    () => normalizeGoogleMapsUrl('', targetCoords.lat, targetCoords.lng),
    [targetCoords.lat, targetCoords.lng]
  );

  // Requirement 3: Automatic 10 km -> 50 km exact blood-group matching
  const autoMatch = useMemo(
    () => computeAutoRadiusMatches(donors, bloodGroup, targetCoords.lat, targetCoords.lng),
    [donors, bloodGroup, targetCoords.lat, targetCoords.lng]
  );

  // Emergency Dashboard summary metrics across active alerts
  const dashboardTotals = useMemo(() => {
    const activeOnly = alerts.filter((a) => a.status === 'active');
    let notified = 0;
    let accepted = 0;
    let onTheWay = 0;
    let reached = 0;

    for (const alert of activeOnly) {
      const resps = responsesByAlert[alert.id] || [];
      const acceptedForAlert = resps.filter((r) =>
        ['accepted', 'pledged', 'on_the_way', 'reached_hospital', 'arrived'].includes(r.status)
      ).length;
      const onWayForAlert = resps.filter((r) => r.status === 'on_the_way').length;
      const reachedForAlert = resps.filter(
        (r) => r.status === 'reached_hospital' || r.status === 'arrived'
      ).length;
      const notifiedForAlert = Math.max(alert.notifiedDonorCount ?? 0, resps.length);

      notified += notifiedForAlert;
      accepted += acceptedForAlert;
      onTheWay += onWayForAlert;
      reached += reachedForAlert;
    }

    return {
      activeAlerts: activeOnly.length,
      notified,
      accepted,
      onTheWay,
      reached,
    };
  }, [alerts, responsesByAlert]);

  const stopLiveGpsTracking = useCallback(async (alertId?: string, revokeConsent = false) => {
    if (watchIdRef.current !== null && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setActiveTrackingAlertId(null);

    if (revokeConsent && alertId && user) {
      try {
        await updateDoc(doc(db, 'emergencyAlerts', alertId, 'responses', user.uid), {
          locationSharingConsented: false,
          liveLat: deleteField(),
          liveLng: deleteField(),
          trackingUpdatedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `emergencyAlerts/${alertId}/responses/${user.uid}`
        );
      }
    }
  }, [user]);

  const pushGpsPosition = useCallback(
    async (
      alert: EmergencyAlert,
      coords: { lat: number; lng: number },
      nextStatus?: AlertResponseStatus
    ) => {
      if (!user) return;
      const distKm = calculateDistanceKm(alert.lat, alert.lng, coords.lat, coords.lng);
      const nextEta = estimateEtaMinutes(distKm);
      const payload: Record<string, unknown> = {
        locationSharingConsented: true,
        liveLat: coords.lat,
        liveLng: coords.lng,
        distanceKm: distKm,
        etaMinutes: nextEta,
        trackingUpdatedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (nextStatus) {
        payload.status = nextStatus;
      }

      try {
        await updateDoc(doc(db, 'emergencyAlerts', alert.id, 'responses', user.uid), payload);
      } catch (err) {
        handleFirestoreError(
          err,
          OperationType.UPDATE,
          `emergencyAlerts/${alert.id}/responses/${user.uid}`
        );
      }
    },
    [user]
  );

  const startLiveGpsTracking = useCallback(
    (alert: EmergencyAlert, nextStatus?: AlertResponseStatus) => {
      if (!user) return;
      if (!navigator.geolocation) {
        setTrackingError('Geolocation is not supported in this browser.');
        return;
      }
      if (watchIdRef.current !== null) {
        navigator.geolocation.clearWatch(watchIdRef.current);
        watchIdRef.current = null;
      }

      setTrackingError(null);
      setActiveTrackingAlertId(alert.id);
      lastGpsPushMsRef.current = 0;

      watchIdRef.current = navigator.geolocation.watchPosition(
        (pos) => {
          const now = Date.now();
          if (now - lastGpsPushMsRef.current < 4500 && !nextStatus) return;
          lastGpsPushMsRef.current = now;
          const coords = {
            lat: Math.round(pos.coords.latitude * 10000) / 10000,
            lng: Math.round(pos.coords.longitude * 10000) / 10000,
          };
          void pushGpsPosition(alert, coords, nextStatus);
        },
        () => {
          setTrackingError(
            'Unable to read live GPS. Please allow browser location access to share live location.'
          );
          setActiveTrackingAlertId(null);
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 }
      );
    },
    [user, pushGpsPosition]
  );

  const handleCaptureDonorRegGps = () => {
    if (!navigator.geolocation) {
      setRegMessage('Geolocation unavailable in this browser; selected city coordinates will be used.');
      return;
    }
    setRegCapturingGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setRegCoords({
          lat: Math.round(pos.coords.latitude * 10000) / 10000,
          lng: Math.round(pos.coords.longitude * 10000) / 10000,
        });
        setRegLocationConsent(true);
        setRegCapturingGps(false);
      },
      () => {
        setRegCapturingGps(false);
        setRegMessage('Location permission denied; selected city coordinates will be used.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const handleCaptureHospitalGps = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setHospitalGpsCoords({
          lat: Math.round(pos.coords.latitude * 10000) / 10000,
          lng: Math.round(pos.coords.longitude * 10000) / 10000,
        });
      },
      () => {
        setHospitalGpsCoords(null);
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const handleRegPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingRegPhoto(true);
    setRegMessage(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 480);
      setRegPhotoUrl(dataUrl);
    } catch (err) {
      setRegMessage(
        err instanceof Error ? err.message : 'Unable to process photo. Try another image.'
      );
    } finally {
      setUploadingRegPhoto(false);
      e.target.value = '';
    }
  };

  const handleSaveQuickDonor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }

    if (regDob.length !== 10 || regAge === null || regAge < MIN_DONOR_AGE) {
      setRegMessage(
        `Ineligible: Minimum age ${MIN_DONOR_AGE}+ (verified via Date of Birth) is required to donate blood.`
      );
      return;
    }

    const cleanName = clampStr(regName, 80);
    const cleanPhone = clampStr(regPhone, 24);
    const cleanWhatsApp = clampStr(regSameWhatsApp ? regPhone : regWhatsApp, 24);
    const cleanCity = clampStr(regCity, 60);
    const cleanPin = clampStr(regPincode, 12);
    const trimmedPhoto = regPhotoUrl.trim();
    const safePhoto = trimmedPhoto && isSafeMediaUrl(trimmedPhoto) ? trimmedPhoto : '';

    if (
      cleanName.length < 2 ||
      cleanPhone.length < 5 ||
      cleanWhatsApp.length < 5 ||
      cleanCity.length < 2 ||
      cleanPin.length < 4
    ) {
      setRegMessage('Please enter valid name, mobile number, WhatsApp number, city, and pin code.');
      return;
    }

    setRegSaving(true);
    setRegMessage(null);
    const coords = regCoords || resolveCityCoordinates(cleanCity);

    try {
      const donorPayload: Record<string, unknown> = {
        uid: user.uid,
        displayName: cleanName,
        age: clampInt(regAge, MIN_DONOR_AGE, 120),
        dateOfBirth: regDob,
        bloodGroup: regBloodGroup,
        city: cleanCity,
        pincode: cleanPin,
        lat: coords.lat,
        lng: coords.lng,
        healthEligible: true,
        isAvailable: true,
        lastDonationDate: donorProfile?.lastDonationDate || '',
        totalDonations: donorProfile?.totalDonations ?? 0,
        whatsappConsent: regWhatsappConsent,
        locationConsent: regLocationConsent,
        createdAt: donorProfile?.createdAt ? donorProfile.createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (safePhoto) {
        donorPayload.photoUrl = safePhoto;
      } else if (donorProfile?.photoUrl) {
        donorPayload.photoUrl = deleteField();
      }

      await setDoc(doc(db, 'donors', user.uid), donorPayload);

      await setDoc(doc(db, 'donors', user.uid, 'private', 'contact'), {
        uid: user.uid,
        phone: cleanPhone,
        whatsappPhone: cleanWhatsApp,
        email: clampStr(user.email || 'donor@example.com', 120),
        updatedAt: serverTimestamp(),
      });

      setRegMessage('Donor profile registered! You will now be matched automatically within 10–50 km.');
      setShowDonorRegCard(false);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `donors/${user.uid}`);
    } finally {
      setRegSaving(false);
    }
  };

  const handleBroadcast = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }

    const cleanReq = clampStr(requesterName || user.displayName || 'Requester', 80);
    const cleanHosp = clampStr(hospitalName, 100);
    const cleanCity = clampStr(city, 60);
    const cleanPin = clampStr(pincode, 12);
    const cleanAddress = clampStr(hospitalAddress || `${cleanCity} (${cleanPin})`, 180);
    const cleanPhone = clampStr(targetDispatchPhone, 24);
    const cleanNotes = clampStr(notes, 300);
    const safeMapsUrl = normalizeGoogleMapsUrl(targetGoogleMapsUrl, targetCoords.lat, targetCoords.lng);

    if (cleanReq.length < 2 || cleanHosp.length < 2 || cleanCity.length < 2 || cleanPin.length < 4) {
      setFormError('Please provide requester name, hospital, city, and pin code.');
      return;
    }

    setSubmitting(true);
    setFormError(null);
    setDispatchSummary(null);

    const alertId = `alert_${Date.now()}_${user.uid.slice(0, 6)}`;
    const creatorRole: 'patient' | 'hospital' =
      userAccount?.role === 'hospital' ? 'hospital' : 'patient';

    const matchedList = autoMatch.matchedDonors;
    const radiusUsed = autoMatch.searchRadiusUsedKm;
    const initialStage = matchedList.length > 0 ? 'donor_notified' : 'request_sent';

    try {
      await setDoc(doc(db, 'emergencyAlerts', alertId), {
        creatorUid: user.uid,
        creatorRole,
        requesterName: cleanReq,
        hospitalName: cleanHosp,
        hospitalAddress: cleanAddress,
        googleMapsUrl: safeMapsUrl,
        bloodGroup,
        unitsNeeded: clampInt(unitsNeeded, 1, 50),
        urgency,
        city: cleanCity,
        pincode: cleanPin,
        radiusKm: radiusUsed,
        searchRadiusUsedKm: radiusUsed,
        lat: targetCoords.lat,
        lng: targetCoords.lng,
        status: 'active',
        notes: cleanNotes,
        matchedDonorCount: matchedList.length,
        notifiedDonorCount: matchedList.length,
        contactPhone: cleanPhone,
        trackingStage: initialStage,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // Initialize 'notified' tracking entries for matched nearby donors (consent-safe, no live GPS coords)
      const notifyBatch = matchedList.slice(0, 20);
      await Promise.all(
        notifyBatch.map((item) =>
          setDoc(doc(db, 'emergencyAlerts', alertId, 'responses', item.donor.uid), {
            alertId,
            alertCreatorUid: user.uid,
            donorUid: item.donor.uid,
            donorName: clampStr(item.donor.displayName, 80),
            bloodGroup: item.donor.bloodGroup,
            contactPhone: '',
            etaMinutes: estimateEtaMinutes(item.distanceKm),
            status: 'notified',
            locationSharingConsented: false,
            whatsappConsent: item.donor.whatsappConsent === true,
            distanceKm: item.distanceKm,
            notificationChannel: item.donor.whatsappConsent ? 'whatsapp_business' : 'in_app',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }).catch(() => {
            // Skip duplicate or non-blocking sub-write errors
          })
        )
      );

      // Dispatch consent-gated alerts via official WhatsApp Business Cloud API endpoint (with automatic hospital address + Maps pin)
      const idToken = await user.getIdToken();
      const recipientsPayload = notifyBatch.map((item) => ({
        donorUid: item.donor.uid,
        donorName: item.donor.displayName,
        phone:
          item.donor.uid === user.uid
            ? donorPrivateContact?.whatsappPhone || donorPrivateContact?.phone || cleanPhone
            : cleanPhone,
        consentGranted: item.donor.whatsappConsent === true,
        distanceKm: item.distanceKm,
      }));

      let apiResult: {
        configured?: boolean;
        mode?: string;
        googleMapsUrl?: string;
        consentedCount?: number;
        sentCount?: number;
        skippedNoConsentCount?: number;
        results?: DispatchResultItem[];
      } | null = null;

      try {
        const waRes = await fetch('/api/whatsapp/dispatch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            alertId,
            bloodGroup,
            hospitalName: cleanHosp,
            hospitalAddress: cleanAddress,
            emergencyPhone: cleanPhone,
            googleMapsUrl: safeMapsUrl,
            lat: targetCoords.lat,
            lng: targetCoords.lng,
            city: cleanCity,
            urgency,
            unitsNeeded: clampInt(unitsNeeded, 1, 50),
            radiusKm: radiusUsed,
            recipients: recipientsPayload,
          }),
        });
        if (waRes.ok) {
          apiResult = await waRes.json();
        }
      } catch {
        // Non-blocking fallback
      }

      // Persist immutable WhatsApp Alert Audit Logs in Firestore
      const deliveryMode: 'whatsapp_business_cloud_api' | 'consent_fallback' =
        apiResult?.configured ? 'whatsapp_business_cloud_api' : 'consent_fallback';
      const resultMap = new globalThis.Map<string, DispatchResultItem>();
      if (Array.isArray(apiResult?.results)) {
        for (const r of apiResult.results) {
          resultMap.set(r.donorUid, r);
        }
      }

      await Promise.all(
        notifyBatch.map((item, idx) => {
          const dispatchItem = resultMap.get(item.donor.uid);
          const deliveryStatus: WhatsAppAlertLog['deliveryStatus'] =
            dispatchItem?.status === 'sent'
              ? 'sent'
              : dispatchItem?.status === 'skipped_no_consent' || !item.donor.whatsappConsent
                ? 'skipped_no_consent'
                : dispatchItem?.status === 'failed'
                  ? 'failed'
                  : 'queued_fallback';
          const logId = `wa_${idx}_${item.donor.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48)}`;
          return setDoc(doc(db, 'emergencyAlerts', alertId, 'whatsappLogs', logId), {
            alertId,
            alertCreatorUid: user.uid,
            donorUid: item.donor.uid,
            donorName: clampStr(item.donor.displayName, 80),
            bloodGroup,
            hospitalName: cleanHosp,
            hospitalAddress: cleanAddress,
            googleMapsUrl: safeMapsUrl,
            emergencyPhone: cleanPhone,
            searchRadiusKm: radiusUsed,
            deliveryMode,
            deliveryStatus,
            consentGranted: item.donor.whatsappConsent === true,
            createdAt: serverTimestamp(),
          }).catch(() => {
            // Non-blocking audit log write
          });
        })
      );

      setDispatchSummary({
        alertId,
        mode: apiResult?.mode || 'consent_fallback',
        configured: Boolean(apiResult?.configured),
        googleMapsUrl: apiResult?.googleMapsUrl || safeMapsUrl,
        searchRadiusUsedKm: radiusUsed,
        expandedTo50Km: autoMatch.expandedTo50Km,
        matchedCount: matchedList.length,
        consentedCount: apiResult?.consentedCount ?? matchedList.filter((m) => m.donor.whatsappConsent).length,
        sentCount: apiResult?.sentCount ?? 0,
        skippedNoConsentCount:
          apiResult?.skippedNoConsentCount ?? matchedList.filter((m) => !m.donor.whatsappConsent).length,
      });

      const dispatchMsg = `${buildHospitalAlertMessage({
        hospitalName: cleanHosp,
        hospitalAddress: cleanAddress,
        city: cleanCity,
        pincode: cleanPin,
        bloodGroup,
        unitsNeeded: clampInt(unitsNeeded, 1, 50),
        urgency,
        emergencyPhone: cleanPhone,
        googleMapsUrl: safeMapsUrl,
        radiusKm: radiusUsed,
      })}${cleanNotes ? ` Notes: ${cleanNotes}.` : ''} Contact: ${cleanReq}.`;

      setLastBroadcastSummary(dispatchMsg);
      setNotes('');
      onNotifyEmergency({
        title: `Urgent ${bloodGroup} Alert at ${cleanHosp}`,
        message: dispatchMsg,
        phone: cleanPhone,
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, `emergencyAlerts/${alertId}`);
      } catch (wrapped) {
        setFormError(wrapped instanceof Error ? wrapped.message : 'Unable to broadcast alert.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmAccept = async (alert: EmergencyAlert) => {
    if (!user) {
      onSignIn();
      return;
    }
    const cleanPhone = clampStr(pledgePhone, 24);
    if (cleanPhone.length < 5) {
      setTrackingError('Please provide a valid mobile number before accepting.');
      return;
    }

    setPledgeSaving(true);
    setTrackingError(null);
    const path = `emergencyAlerts/${alert.id}/responses/${user.uid}`;

    const initialDonorLat = donorProfile?.lat;
    const initialDonorLng = donorProfile?.lng;
    const estDistance =
      typeof initialDonorLat === 'number' && typeof initialDonorLng === 'number'
        ? calculateDistanceKm(alert.lat, alert.lng, initialDonorLat, initialDonorLng)
        : 0;

    try {
      const payload: Record<string, unknown> = {
        alertId: alert.id,
        alertCreatorUid: alert.creatorUid,
        donorUid: user.uid,
        donorName: clampStr(donorProfile?.displayName || user.displayName || 'Volunteer Donor', 80),
        bloodGroup: donorProfile?.bloodGroup || alert.bloodGroup,
        contactPhone: cleanPhone,
        etaMinutes: clampInt(etaMinutes, 1, 360),
        status: 'accepted',
        locationSharingConsented: pledgeAllowLiveGps,
        whatsappConsent: donorProfile?.whatsappConsent ?? true,
        distanceKm: estDistance,
        notificationChannel: 'web',
        createdAt:
          (responsesByAlert[alert.id]?.find((r) => r.donorUid === user.uid)?.createdAt as unknown) ||
          serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      if (pledgeAllowLiveGps && typeof initialDonorLat === 'number' && typeof initialDonorLng === 'number') {
        payload.liveLat = initialDonorLat;
        payload.liveLng = initialDonorLng;
        payload.trackingUpdatedAt = serverTimestamp();
      }

      await setDoc(doc(db, 'emergencyAlerts', alert.id, 'responses', user.uid), payload);
      setPledgeAlertId(null);

      if (pledgeAllowLiveGps) {
        startLiveGpsTracking(alert);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    } finally {
      setPledgeSaving(false);
    }
  };

  const handleRejectAlert = async (alert: EmergencyAlert) => {
    if (!user) {
      onSignIn();
      return;
    }
    setTrackingError(null);
    const existingResp = responsesByAlert[alert.id]?.find((r) => r.donorUid === user.uid);
    try {
      await stopLiveGpsTracking(alert.id, false);
      await setDoc(doc(db, 'emergencyAlerts', alert.id, 'responses', user.uid), {
        alertId: alert.id,
        alertCreatorUid: alert.creatorUid,
        donorUid: user.uid,
        donorName: clampStr(donorProfile?.displayName || user.displayName || 'Donor', 80),
        bloodGroup: donorProfile?.bloodGroup || alert.bloodGroup,
        contactPhone: '',
        etaMinutes: 0,
        status: 'rejected',
        locationSharingConsented: false,
        whatsappConsent: donorProfile?.whatsappConsent ?? false,
        notificationChannel: 'web',
        createdAt: existingResp?.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.WRITE,
        `emergencyAlerts/${alert.id}/responses/${user.uid}`
      );
    }
  };

  const handleDonorJourneyUpdate = async (
    alert: EmergencyAlert,
    myResp: AlertResponse,
    nextStatus: 'on_the_way' | 'reached_hospital' | 'withdrawn'
  ) => {
    if (!user) return;
    setTrackingError(null);

    try {
      if (nextStatus === 'on_the_way') {
        await updateDoc(doc(db, 'emergencyAlerts', alert.id, 'responses', user.uid), {
          status: 'on_the_way',
          updatedAt: serverTimestamp(),
        });
        if (myResp.locationSharingConsented) {
          startLiveGpsTracking(alert, 'on_the_way');
        }
      } else {
        await stopLiveGpsTracking(alert.id, false);
        await updateDoc(doc(db, 'emergencyAlerts', alert.id, 'responses', user.uid), {
          status: nextStatus,
          etaMinutes: nextStatus === 'reached_hospital' ? 0 : myResp.etaMinutes,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `emergencyAlerts/${alert.id}/responses/${user.uid}`
      );
    }
  };

  const handleToggleDonorLiveGps = async (alert: EmergencyAlert, myResp: AlertResponse) => {
    if (!user) return;
    setTrackingError(null);
    if (myResp.locationSharingConsented) {
      await stopLiveGpsTracking(alert.id, true);
    } else {
      startLiveGpsTracking(alert);
    }
  };

  const handleManualGpsPing = (alert: EmergencyAlert) => {
    if (!navigator.geolocation) {
      setTrackingError('Geolocation unavailable in this browser.');
      return;
    }
    setTrackingError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        void pushGpsPosition(alert, {
          lat: Math.round(pos.coords.latitude * 10000) / 10000,
          lng: Math.round(pos.coords.longitude * 10000) / 10000,
        });
      },
      () => {
        setTrackingError('Unable to fetch GPS fix right now.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  const handleAlertStatusChange = async (
    alertId: string,
    newStatus: 'fulfilled' | 'cancelled'
  ) => {
    try {
      await updateDoc(doc(db, 'emergencyAlerts', alertId), {
        status: newStatus,
        trackingStage: newStatus === 'fulfilled' ? 'request_completed' : 'cancelled',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `emergencyAlerts/${alertId}`);
    }
  };

  const handleMarkDonorArrived = async (alertId: string, donorUid: string) => {
    try {
      await updateDoc(doc(db, 'emergencyAlerts', alertId, 'responses', donorUid), {
        status: 'reached_hospital',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `emergencyAlerts/${alertId}/responses/${donorUid}`
      );
    }
  };

  const handleCheckWhatsAppReplies = async (alertId: string) => {
    if (!user) return;
    setCheckingRepliesAlertId(alertId);
    try {
      const idToken = await user.getIdToken();
      const resp = await fetch(`/api/whatsapp/replies?alertId=${encodeURIComponent(alertId)}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (resp.ok) {
        const data = (await resp.json()) as { replies?: WhatsAppWebhookReplyItem[] };
        setWebhookRepliesByAlert((prev) => ({
          ...prev,
          [alertId]: Array.isArray(data.replies) ? data.replies : [],
        }));
      }
    } catch {
      // Non-fatal
    } finally {
      setCheckingRepliesAlertId(null);
    }
  };

  const handleCopyDispatch = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  const activeAlerts = alerts.filter((a) => a.status === 'active');
  const archivedAlerts = alerts.filter((a) => a.status !== 'active');

  return (
    <div className="space-y-8">
      {/* Header & Official Platform Readiness */}
      <section className="pb-6 border-b border-[var(--page-border)] flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[var(--page-accent)] mb-2">
            Smart Emergency Dispatch · 10 km → 50 km Auto-Radius · Live Donor Tracking
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--page-text)]">
            Emergency blood alerts &amp; live donor tracking
          </h1>
          <p className="mt-2 text-sm sm:text-base text-[var(--page-muted)] max-w-2xl">
            Automatically matches registered donors with the same blood group within 10 km (extending to 50 km if needed), sends consent-verified WhatsApp Business alerts, and tracks each accepted donor’s live ETA and location with explicit permission.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="px-3 py-1.5 rounded-lg bg-white/95 border border-slate-200 text-xs text-slate-700 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-700" />
            <span>
              WhatsApp Business API:{' '}
              <strong className={waApiStatus?.whatsappBusinessConfigured ? 'text-emerald-700' : 'text-amber-700'}>
                {waApiStatus?.whatsappBusinessConfigured ? 'Connected' : 'Consent Fallback Ready'}
              </strong>
            </span>
          </div>
          {user && (
            <button
              type="button"
              onClick={() => setShowDonorRegCard((prev) => !prev)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-800 bg-white hover:bg-rose-50 border border-rose-200 rounded-lg cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              {donorProfile ? 'Update Emergency Donor Profile' : 'Register as Emergency Donor'}
            </button>
          )}
        </div>
      </section>

      {/* Emergency Dashboard Live Summary Strip (Requirement 8) */}
      {user && (
        <section
          aria-label="Emergency Dashboard Totals"
          className="grid grid-cols-2 sm:grid-cols-5 gap-3"
        >
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Active Requests</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-rose-700">
              {dashboardTotals.activeAlerts}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Donors Notified</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
              {dashboardTotals.notified}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">Donors Accepted</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-sky-700">
              {dashboardTotals.accepted}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4">
            <p className="text-xs text-slate-500">On The Way</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
              {dashboardTotals.onTheWay}
            </p>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-4 col-span-2 sm:col-span-1">
            <p className="text-xs text-slate-500">Reached Hospital</p>
            <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
              {dashboardTotals.reached}
            </p>
          </div>
        </section>
      )}

      {/* Requirement 1: Quick Donor Registration & Explicit Consents */}
      {user && showDonorRegCard && (
        <section className="bg-white border border-rose-200 rounded-xl p-5 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Emergency Blood Donor Registration &amp; Consent
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Register your name, mobile number, blood group, and current location to receive nearby 10 km / 50 km emergency alerts.
              </p>
            </div>
            {donorProfile && (
              <button
                type="button"
                onClick={() => setShowDonorRegCard(false)}
                className="text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                Hide
              </button>
            )}
          </div>

          <form onSubmit={handleSaveQuickDonor} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
              <div className="lg:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Full Name
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mobile Number
                </label>
                <input
                  type="tel"
                  required
                  minLength={5}
                  maxLength={24}
                  value={regPhone}
                  onChange={(e) => {
                    const next = e.target.value;
                    setRegPhone(next);
                    if (regSameWhatsApp) setRegWhatsApp(next);
                  }}
                  placeholder="+91 98765 43210"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="text-xs font-medium text-slate-700">
                    WhatsApp Number
                  </label>
                  <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={regSameWhatsApp}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setRegSameWhatsApp(checked);
                        if (checked) setRegWhatsApp(regPhone);
                      }}
                      className="w-3 h-3 accent-emerald-600 rounded"
                    />
                    Same
                  </label>
                </div>
                <input
                  type="tel"
                  required
                  minLength={5}
                  maxLength={24}
                  value={regSameWhatsApp ? regPhone : regWhatsApp}
                  disabled={regSameWhatsApp}
                  onChange={(e) => setRegWhatsApp(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Blood Group
                </label>
                <select
                  value={regBloodGroup}
                  onChange={(e) => setRegBloodGroup(e.target.value as BloodGroup)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg bg-white"
                >
                  {BLOOD_GROUPS.map((bg) => (
                    <option key={bg} value={bg}>
                      {bg}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-700">
                    Date of Birth (18+)
                  </label>
                  <span
                    className={`text-[11px] font-mono font-semibold ${
                      regAgeEligible ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {regAge === null ? 'Select' : `${regAge}y`}
                  </span>
                </div>
                <input
                  type="date"
                  required
                  max={new Date().toISOString().slice(0, 10)}
                  value={regDob}
                  onChange={(e) => setRegDob(e.target.value)}
                  aria-label="Donor date of birth"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  City
                </label>
                <select
                  value={regCity}
                  onChange={(e) => {
                    const next = e.target.value;
                    setRegCity(next);
                    const preset = CITY_PRESETS.find((c) => c.city === next);
                    if (preset) {
                      setRegPincode(preset.pincode);
                      setRegCoords({ lat: preset.lat, lng: preset.lng });
                    }
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  {CITY_PRESETS.map((c) => (
                    <option key={c.city} value={c.city}>
                      {c.city}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5">
              <div className="flex items-center gap-3 min-w-0">
                {regPhotoUrl && isSafeMediaUrl(regPhotoUrl) ? (
                  <img
                    src={regPhotoUrl}
                    alt={regName || 'Donor photo preview'}
                    referrerPolicy="no-referrer"
                    className="w-11 h-11 rounded-full object-cover border border-slate-200 shrink-0"
                  />
                ) : (
                  <div className="w-11 h-11 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-400 shrink-0">
                    <Camera className="w-4 h-4" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-800">
                    Person Photo (Optional)
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Shown alongside your verified emergency donor card
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-md cursor-pointer">
                  <Camera className="w-3.5 h-3.5 text-rose-700" />
                  {uploadingRegPhoto ? 'Compressing...' : 'Upload Photo'}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handleRegPhotoUpload}
                    className="hidden"
                  />
                </label>
                <input
                  type="url"
                  maxLength={500}
                  value={regPhotoUrl.startsWith('data:') ? '' : regPhotoUrl}
                  onChange={(e) => setRegPhotoUrl(e.target.value)}
                  placeholder="Or paste photo URL (https://...)"
                  className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white w-48"
                />
                {regPhotoUrl && (
                  <button
                    type="button"
                    onClick={() => setRegPhotoUrl('')}
                    className="px-2 py-1.5 text-xs text-rose-700 hover:bg-rose-50 rounded-md cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-slate-600">
                  Pin Code:{' '}
                  <input
                    type="text"
                    required
                    minLength={4}
                    maxLength={12}
                    value={regPincode}
                    onChange={(e) => setRegPincode(e.target.value)}
                    className="w-24 px-2 py-1 ml-1 font-mono bg-white border border-slate-200 rounded"
                  />
                </span>
                <span className="font-mono text-slate-500">
                  GPS: {(regCoords || resolveCityCoordinates(regCity)).lat.toFixed(4)},{' '}
                  {(regCoords || resolveCityCoordinates(regCity)).lng.toFixed(4)}
                </span>
              </div>

              <button
                type="button"
                onClick={handleCaptureDonorRegGps}
                disabled={regCapturingGps}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-rose-700 bg-white hover:bg-rose-50 border border-rose-200 rounded-md cursor-pointer"
              >
                <Crosshair className="w-3.5 h-3.5" />
                {regCapturingGps ? 'Detecting GPS...' : 'Use Current GPS Location'}
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-slate-700">
              <label className="flex items-start gap-2.5 p-2.5 border border-slate-200 rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={regWhatsappConsent}
                  onChange={(e) => setRegWhatsappConsent(e.target.checked)}
                  className="w-4 h-4 mt-0.5 accent-emerald-600 rounded"
                />
                <span>
                  I explicitly consent to receive emergency alerts via the official WhatsApp Business Platform when my blood group is needed.
                </span>
              </label>

              <label className="flex items-start gap-2.5 p-2.5 border border-slate-200 rounded-lg cursor-pointer">
                <input
                  type="checkbox"
                  checked={regLocationConsent}
                  onChange={(e) => setRegLocationConsent(e.target.checked)}
                  className="w-4 h-4 mt-0.5 accent-rose-700 rounded"
                />
                <span>
                  Allow hospital radius matching (live location sharing stays strictly off until I explicitly accept &amp; enable it per request).
                </span>
              </label>
            </div>

            {!regAgeEligible && (
              <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                Only people aged {MIN_DONOR_AGE} years and above (based on Date of Birth) are eligible to register as a blood donor.
              </p>
            )}

            {regMessage && (
              <p
                className={`text-xs rounded-lg px-3 py-2 border ${
                  regMessage.startsWith('Ineligible')
                    ? 'text-rose-800 bg-rose-50 border-rose-200'
                    : 'text-emerald-800 bg-emerald-50 border-emerald-200'
                }`}
              >
                {regMessage}
              </p>
            )}

            <button
              type="submit"
              disabled={regSaving || !regAgeEligible}
              className="px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {regSaving ? 'Saving Donor Registration...' : 'Save Donor Registration'}
            </button>
          </form>
        </section>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Emergency Request Form + Auto 10km->50km Radius Preview */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">
              Create Emergency Blood Request
            </h2>
            <span className="text-xs font-mono text-rose-700 font-semibold">
              {autoMatch.matchedDonors.length} {bloodGroup} in {autoMatch.searchRadiusUsedKm} km
            </span>
          </div>

          {/* Automatic 10 km -> 50 km Blood Group Matching Banner (Requirement 3) */}
          <div
            className={`p-3 rounded-lg border text-xs space-y-1.5 ${
              autoMatch.matchedDonors.length > 0
                ? autoMatch.expandedTo50Km
                  ? 'bg-amber-50 border-amber-200 text-amber-900'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <div className="flex items-center justify-between gap-2 font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <Radio className="w-3.5 h-3.5" />
                {autoMatch.expandedTo50Km
                  ? 'Auto-Extended Search Radius: 50 km'
                  : 'Primary Search Radius: 10 km'}
              </span>
              <span className="font-mono">
                Exact {bloodGroup}: {autoMatch.matchedDonors.length} donor(s)
              </span>
            </div>
            <p className="leading-relaxed">
              {autoMatch.expandedTo50Km
                ? autoMatch.within50KmCount > 0
                  ? `0 available ${bloodGroup} donors within 10 km — automatically expanded to 50 km and found ${autoMatch.within50KmCount} matching donor(s).`
                  : `0 available ${bloodGroup} donors within 10 km — automatically extended to 50 km radius. Broadcast remains live for new incoming donors.`
                : `${autoMatch.within10KmCount} eligible ${bloodGroup} donor(s) located within 10 km of ${hospitalName}.`}
            </p>
            {autoMatch.matchedDonors.length > 0 && (
              <div className="pt-1 flex flex-wrap gap-1.5">
                {autoMatch.matchedDonors.slice(0, 4).map((m) => (
                  <span
                    key={m.donor.uid}
                    className="inline-flex items-center gap-1 px-2 py-0.5 bg-white/80 border border-black/10 rounded text-[11px] font-mono"
                  >
                    {m.donor.displayName} ({m.distanceKm} km ·{' '}
                    {m.donor.whatsappConsent ? 'WhatsApp Opt-In' : 'Web Alert'})
                  </span>
                ))}
              </div>
            )}
          </div>

          {!user ? (
            <div className="py-6 text-center space-y-3">
              <p className="text-sm text-slate-600">
                Sign in with a verified account to create an emergency request, notify nearby donors via WhatsApp Business, and track live donor arrivals.
              </p>
              <button
                type="button"
                onClick={onSignIn}
                className="px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
              >
                Sign In to Continue
              </button>
            </div>
          ) : (
            <form onSubmit={handleBroadcast} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hospital / Contact Person Name
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={requesterName}
                  onChange={(e) => setRequesterName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hospital Destination (Registered Hospitals &amp; Blood Banks)
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  list="registered-hospitals"
                  value={hospitalName}
                  onChange={(e) => {
                    const nextName = e.target.value;
                    setHospitalName(nextName);
                    const matchedDir = registeredDirectoryHospitals.find(
                      (h) => h.hospitalName === nextName
                    );
                    if (matchedDir) {
                      setHospitalAddress(matchedDir.fullAddress);
                      setCity(matchedDir.city);
                      setPincode(matchedDir.pincode);
                      setHospitalGpsCoords({ lat: matchedDir.lat, lng: matchedDir.lng });
                      setTargetDispatchPhone(
                        matchedDir.emergencyContactNumber || matchedDir.contactNumber
                      );
                      return;
                    }
                    const matchedBank = bloodBanks.find((b) => b.name === nextName);
                    if (matchedBank) {
                      setHospitalAddress(matchedBank.address);
                      setCity(matchedBank.city);
                      setPincode(matchedBank.pincode);
                      setHospitalGpsCoords({ lat: matchedBank.lat, lng: matchedBank.lng });
                      if (matchedBank.contactPhone) {
                        setTargetDispatchPhone(matchedBank.contactPhone);
                      }
                    }
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
                <datalist id="registered-hospitals">
                  {bloodBanks.map((b) => (
                    <option key={b.id} value={b.name} />
                  ))}
                  {registeredDirectoryHospitals.map((h) => (
                    <option key={h.id} value={h.hospitalName} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Full Hospital Address (Shared Automatically via WhatsApp)
                </label>
                <input
                  type="text"
                  maxLength={180}
                  value={hospitalAddress}
                  onChange={(e) => setHospitalAddress(e.target.value)}
                  placeholder="Street, Road, Landmark, Bengaluru"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Blood Group
                  </label>
                  <select
                    value={bloodGroup}
                    onChange={(e) => setBloodGroup(e.target.value as BloodGroup)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
                  >
                    {BLOOD_GROUPS.map((bg) => (
                      <option key={bg} value={bg}>
                        {bg}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Units
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={unitsNeeded}
                    onChange={(e) => setUnitsNeeded(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Urgency
                  </label>
                  <select
                    value={urgency}
                    onChange={(e) => setUrgency(e.target.value as 'critical' | 'urgent')}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
                  >
                    <option value="critical">Critical</option>
                    <option value="urgent">Urgent</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hospital City
                  </label>
                  <select
                    value={city}
                    onChange={(e) => {
                      const next = e.target.value;
                      setCity(next);
                      setHospitalGpsCoords(null);
                      const preset = CITY_PRESETS.find((c) => c.city === next);
                      if (preset) setPincode(preset.pincode);
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
                  >
                    {CITY_PRESETS.map((c) => (
                      <option key={c.city} value={c.city}>
                        {c.city}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Pin Code
                  </label>
                  <input
                    type="text"
                    required
                    minLength={4}
                    maxLength={12}
                    value={pincode}
                    onChange={(e) => setPincode(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                <span className="font-mono text-slate-600">
                  Pin: {targetCoords.lat.toFixed(4)}, {targetCoords.lng.toFixed(4)}
                </span>
                <div className="flex items-center gap-3">
                  <a
                    href={targetGoogleMapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-sky-700 hover:underline"
                  >
                    Preview Maps Link
                  </a>
                  <button
                    type="button"
                    onClick={handleCaptureHospitalGps}
                    className="inline-flex items-center gap-1 font-medium text-rose-700 hover:text-rose-800 cursor-pointer"
                  >
                    <MapPin className="w-3.5 h-3.5" />
                    Use My GPS
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hospital Contact Phone / Opted-in WhatsApp Dispatch Number
                </label>
                <input
                  type="tel"
                  maxLength={24}
                  value={targetDispatchPhone}
                  onChange={(e) => setTargetDispatchPhone(e.target.value)}
                  placeholder="+91 98765 43210"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Ward / Clinical Details (Optional)
                </label>
                <textarea
                  rows={2}
                  maxLength={300}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ward / ICU bed number, emergency contact extension..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              {formError && (
                <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                  {formError}
                </p>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer"
              >
                <Send className="w-4 h-4" />
                {submitting
                  ? 'Matching & Dispatching WhatsApp Alerts...'
                  : `Send Emergency Alert (${autoMatch.searchRadiusUsedKm} km Auto-Search)`}
              </button>
            </form>
          )}

          {lastBroadcastSummary && (
            <div className="mt-4 p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-emerald-700">
                  {dispatchSummary?.configured
                    ? `WhatsApp Business API: ${dispatchSummary.sentCount} Sent (${dispatchSummary.searchRadiusUsedKm} km)`
                    : `Consent-Verified Dispatch Ready (${dispatchSummary?.searchRadiusUsedKm || 10} km)`}
                </span>
                <button
                  type="button"
                  onClick={() => handleCopyDispatch('latest', lastBroadcastSummary)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {copiedId === 'latest' ? 'Copied' : 'Copy Text'}
                </button>
              </div>
              {dispatchSummary && (
                <p className="text-[11px] text-slate-600">
                  Matched {dispatchSummary.matchedCount} exact {bloodGroup} donor(s) ·{' '}
                  {dispatchSummary.consentedCount} WhatsApp opt-in ·{' '}
                  {dispatchSummary.skippedNoConsentCount} web-only (skipped WhatsApp due to no opt-in).
                </p>
              )}
              <p className="text-xs text-slate-600 leading-relaxed">{lastBroadcastSummary}</p>
              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={buildWhatsAppUrl(targetDispatchPhone, lastBroadcastSummary)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    triggerSmsDispatch(targetDispatchPhone, lastBroadcastSummary);
                    onNotifyEmergency({
                      title: 'Emergency Blood Broadcast',
                      message: lastBroadcastSummary,
                      phone: targetDispatchPhone,
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg whitespace-nowrap"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  WhatsApp + Location + SMS
                </a>
                <a
                  href={buildSmsUrl(targetDispatchPhone, lastBroadcastSummary)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-lg whitespace-nowrap"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Normal SMS
                </a>
                <button
                  type="button"
                  onClick={() =>
                    onNotifyEmergency({
                      title: 'Emergency Blood Broadcast',
                      message: lastBroadcastSummary,
                      phone: targetDispatchPhone,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
                >
                  <BellRing className="w-3.5 h-3.5" />
                  Notify Browser
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Right: Emergency Dashboard + 6-Stage Pipeline + Multi-Donor Live Tracker */}
        <section className="lg:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-slate-900">
              Live Emergency Dashboard &amp; Donor Tracking ({activeAlerts.length})
            </h2>
            {trackingError && (
              <span className="text-xs text-rose-700 bg-rose-50 border border-rose-200 px-2.5 py-1 rounded-md">
                {trackingError}
              </span>
            )}
          </div>

          {!user ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <Bell className="w-6 h-6 text-slate-400 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-900">
                Sign in to view active blood requests, respond via web, or track arriving donors
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Live donor location sharing is strictly protected behind verified authentication and explicit donor consent.
              </p>
            </div>
          ) : activeAlerts.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-900">
                No active emergency blood requests
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Create a request on the left to test the 10 km → 50 km auto-matcher, WhatsApp notifications, and live donor tracker.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {activeAlerts.map((alert) => {
                const isCreator = alert.creatorUid === user.uid;
                const responses = responsesByAlert[alert.id] || [];
                const myResponse = responses.find((r) => r.donorUid === user.uid);
                const effectiveStage = computeEffectiveTrackingStage(alert, responses);
                const activeStageIdx = Math.max(
                  0,
                  EMERGENCY_TRACKING_STEPS.findIndex((s) => s.key === effectiveStage)
                );

                // Per-alert Dashboard Counts (Requirement 8)
                const notifiedCount = Math.max(alert.notifiedDonorCount ?? 0, responses.length);
                const acceptedList = responses.filter((r) =>
                  ['accepted', 'pledged', 'on_the_way', 'reached_hospital', 'arrived'].includes(
                    r.status
                  )
                );
                const onTheWayCount = responses.filter((r) => r.status === 'on_the_way').length;
                const reachedCount = responses.filter(
                  (r) => r.status === 'reached_hospital' || r.status === 'arrived'
                ).length;
                const rejectedCount = responses.filter(
                  (r) => r.status === 'rejected' || r.status === 'withdrawn'
                ).length;

                const isExactMatch = donorProfile
                  ? donorProfile.bloodGroup === alert.bloodGroup
                  : true;
                const radiusUsed = alert.searchRadiusUsedKm || alert.radiusKm;
                const alertMapsUrl = normalizeGoogleMapsUrl(alert.googleMapsUrl, alert.lat, alert.lng);
                const alertDirectionsUrl = buildGoogleMapsDirectionsUrl(alert.lat, alert.lng);
                const smsText = buildHospitalAlertMessage({
                  hospitalName: alert.hospitalName,
                  hospitalAddress: alert.hospitalAddress,
                  city: alert.city,
                  pincode: alert.pincode,
                  bloodGroup: alert.bloodGroup,
                  unitsNeeded: alert.unitsNeeded,
                  urgency: alert.urgency,
                  emergencyPhone: alert.contactPhone,
                  googleMapsUrl: alertMapsUrl,
                  radiusKm: radiusUsed,
                });
                const mapDonors = isCreator
                  ? acceptedList
                  : myResponse &&
                      ['accepted', 'pledged', 'on_the_way', 'reached_hospital', 'arrived'].includes(
                        myResponse.status
                      )
                    ? [myResponse]
                    : [];
                const replies = webhookRepliesByAlert[alert.id] || [];
                const waLogs = waLogsByAlert[alert.id] || [];

                return (
                  <article
                    key={alert.id}
                    className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 shadow-xs"
                  >
                    {/* Header Info */}
                    <div className="flex items-start justify-between gap-4">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span
                            className={`font-semibold ${
                              alert.urgency === 'critical' ? 'text-rose-700' : 'text-amber-700'
                            }`}
                          >
                            {alert.urgency === 'critical'
                              ? 'Critical Emergency'
                              : 'Urgent Emergency'}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-mono text-slate-600">
                            {radiusUsed} km auto-radius
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="text-slate-500 capitalize">
                            {alert.creatorRole} request
                          </span>
                        </div>

                        <h3 className="text-base font-semibold text-slate-900">
                          {alert.hospitalName}
                        </h3>
                        <p className="text-xs text-slate-600">
                          {alert.hospitalAddress ? `${alert.hospitalAddress}, ` : ''}
                          {alert.city} ({alert.pincode}) · Emergency Helpline:{' '}
                          <span className="font-mono font-semibold text-slate-900">
                            {alert.contactPhone || alert.requesterName}
                          </span>
                        </p>
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          <a
                            href={alertDirectionsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-sky-900 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-md"
                          >
                            <Navigation className="w-3 h-3" />
                            Navigate to Hospital (Google Maps)
                          </a>
                          {alert.contactPhone && (
                            <a
                              href={`tel:${alert.contactPhone.replace(/[^+\d]/g, '')}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md font-mono"
                            >
                              <Phone className="w-3 h-3" />
                              Call {alert.contactPhone}
                            </a>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 text-right">
                        <div className="inline-flex items-center justify-center px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 font-mono font-semibold text-base text-rose-800">
                          {alert.bloodGroup}
                        </div>
                        <p className="mt-1 text-xs font-mono tabular-nums text-slate-700">
                          {alert.unitsNeeded} unit{alert.unitsNeeded > 1 ? 's' : ''}
                        </p>
                      </div>
                    </div>

                    {/* Requirement 9: 6-Stage Automatic Request Status Bar */}
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-800 inline-flex items-center gap-1.5">
                          <Activity className="w-3.5 h-3.5 text-rose-700" />
                          Request Status Progression
                        </span>
                        <span className="font-semibold text-rose-700">
                          {EMERGENCY_TRACKING_STEPS[activeStageIdx]?.label || 'Request Sent'}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-6 gap-1.5">
                        {EMERGENCY_TRACKING_STEPS.map((step, idx) => {
                          const completed = idx <= activeStageIdx;
                          const current = idx === activeStageIdx;
                          return (
                            <div
                              key={step.key}
                              className={`px-2 py-1.5 rounded border text-[11px] leading-tight transition-colors ${
                                current
                                  ? 'bg-rose-700 text-white border-rose-800 font-semibold'
                                  : completed
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200 font-medium'
                                    : 'bg-white text-slate-400 border-slate-200'
                              }`}
                            >
                              {idx + 1}. {step.label}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Requirement 8: Per-Alert Hospital Counts */}
                    {isCreator && (
                      <div className="grid grid-cols-4 gap-2 text-center bg-slate-50 border border-slate-200 rounded-lg p-2.5 text-xs">
                        <div>
                          <p className="text-[11px] text-slate-500">Notified</p>
                          <p className="font-mono font-bold text-slate-900 text-sm">
                            {notifiedCount}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500">Accepted</p>
                          <p className="font-mono font-bold text-sky-700 text-sm">
                            {acceptedList.length}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500">On The Way</p>
                          <p className="font-mono font-bold text-amber-700 text-sm">
                            {onTheWayCount}
                          </p>
                        </div>
                        <div>
                          <p className="text-[11px] text-slate-500">Reached</p>
                          <p className="font-mono font-bold text-emerald-700 text-sm">
                            {reachedCount}
                          </p>
                        </div>
                      </div>
                    )}

                    {alert.notes && (
                      <p className="text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2">
                        {alert.notes}
                      </p>
                    )}

                    {/* Action Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                        <a
                          href={buildWhatsAppUrl(alert.contactPhone || targetDispatchPhone, smsText)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            const dispatchPhone = alert.contactPhone || targetDispatchPhone;
                            triggerSmsDispatch(dispatchPhone, smsText);
                            onNotifyEmergency({
                              title: `Urgent ${alert.bloodGroup} Alert · ${alert.hospitalName}`,
                              message: smsText,
                              phone: dispatchPhone,
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded whitespace-nowrap"
                        >
                          <MessageCircle className="w-3 h-3" />
                          WhatsApp + Location + SMS
                        </a>
                        <a
                          href={buildSmsUrl(alert.contactPhone || targetDispatchPhone, smsText)}
                          className="inline-flex items-center gap-1 px-2 py-1 font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded whitespace-nowrap"
                        >
                          <MessageSquare className="w-3 h-3" />
                          Normal SMS
                        </a>
                        <button
                          type="button"
                          onClick={() => handleCopyDispatch(alert.id, smsText)}
                          className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          {copiedId === alert.id ? 'Copied' : 'Copy'}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isCreator ? (
                          <>
                            <button
                              type="button"
                              onClick={() => handleCheckWhatsAppReplies(alert.id)}
                              disabled={checkingRepliesAlertId === alert.id}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                            >
                              <RefreshCw
                                className={`w-3 h-3 ${checkingRepliesAlertId === alert.id ? 'animate-spin' : ''}`}
                              />
                              Sync WA Replies
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAlertStatusChange(alert.id, 'fulfilled')}
                              className="px-3 py-1.5 text-xs font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg cursor-pointer"
                            >
                              Complete Request
                            </button>
                            <button
                              type="button"
                              onClick={() => handleAlertStatusChange(alert.id, 'cancelled')}
                              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
                            >
                              Cancel
                            </button>
                          </>
                        ) : !myResponse || myResponse.status === 'notified' || myResponse.status === 'rejected' || myResponse.status === 'withdrawn' ? (
                          <div className="flex flex-wrap items-center gap-2">
                            {myResponse?.status === 'notified' && (
                              <span className="text-[11px] font-medium text-amber-800 bg-amber-50 border border-amber-200 px-2 py-1 rounded">
                                Alert Sent To You
                              </span>
                            )}
                            {myResponse?.status === 'rejected' && (
                              <span className="text-[11px] font-medium text-slate-500">
                                Declined
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setPledgeAlertId(alert.id)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {isExactMatch ? 'Accept Request' : 'Accept / Assist'}
                            </button>
                            {myResponse?.status !== 'rejected' && (
                              <button
                                type="button"
                                onClick={() => handleRejectAlert(alert)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg cursor-pointer"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                Reject
                              </button>
                            )}
                          </div>
                        ) : (
                          <span
                            className={`px-2.5 py-1 text-xs font-semibold border rounded-md ${getResponseStatusClasses(
                              myResponse.status
                            )}`}
                          >
                            {formatResponseStatusLabel(myResponse.status)} · ETA {myResponse.etaMinutes} min
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Donor Confirmation Panel with Explicit Live GPS Permission Checkbox (Requirement 5 & 7) */}
                    {pledgeAlertId === alert.id && !isCreator && (
                      <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
                        <p className="text-xs font-semibold text-slate-900">
                          Confirm Emergency Blood Donation Response
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Your Contact Mobile
                            </label>
                            <input
                              type="tel"
                              value={pledgePhone}
                              onChange={(e) => setPledgePhone(e.target.value)}
                              className="w-full px-3 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-medium text-slate-700 mb-1">
                              Estimated Arrival Time (Minutes)
                            </label>
                            <input
                              type="number"
                              min={5}
                              max={360}
                              value={etaMinutes}
                              onChange={(e) => setEtaMinutes(Number(e.target.value))}
                              className="w-full px-3 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg"
                            />
                          </div>
                        </div>

                        <label className="flex items-start gap-2.5 text-xs text-slate-700 bg-white border border-slate-200 rounded-lg p-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={pledgeAllowLiveGps}
                            onChange={(e) => setPledgeAllowLiveGps(e.target.checked)}
                            className="w-4 h-4 mt-0.5 accent-rose-700 rounded"
                          />
                          <span>
                            <strong>Permission for Live Location Tracking:</strong> Allow the hospital/requester to view my live GPS route and updated arrival ETA until I reach {alert.hospitalName}. (You can pause or revoke this anytime.)
                          </span>
                        </label>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={pledgeSaving}
                            onClick={() => handleConfirmAccept(alert)}
                            className="px-4 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer"
                          >
                            {pledgeSaving ? 'Confirming...' : 'Confirm & Accept'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setPledgeAlertId(null)}
                            className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Donor Live Journey Controls (Requirement 5 & 7) */}
                    {!isCreator &&
                      myResponse &&
                      ['accepted', 'pledged', 'on_the_way'].includes(myResponse.status) && (
                        <div className="p-3.5 bg-sky-50/70 border border-sky-200 rounded-lg space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="font-semibold text-slate-900 inline-flex items-center gap-1.5">
                              <Navigation className="w-3.5 h-3.5 text-sky-700" />
                              Your Donor Journey &amp; Live Location Controls
                            </span>
                            <span className="font-mono text-slate-600">
                              {activeTrackingAlertId === alert.id
                                ? 'Live GPS Stream Active'
                                : myResponse.locationSharingConsented
                                  ? 'Live GPS Consented'
                                  : 'Live GPS Paused (Privacy On)'}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            {myResponse.status !== 'on_the_way' && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleDonorJourneyUpdate(alert, myResponse, 'on_the_way')
                                }
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg cursor-pointer"
                              >
                                <Navigation className="w-3.5 h-3.5" />
                                I&apos;m On The Way
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => handleToggleDonorLiveGps(alert, myResponse)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border rounded-lg cursor-pointer ${
                                myResponse.locationSharingConsented
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                              }`}
                            >
                              <LocateFixed className="w-3.5 h-3.5" />
                              {myResponse.locationSharingConsented
                                ? 'Live GPS Sharing: Allowed (Turn Off)'
                                : 'Allow Live GPS Sharing'}
                            </button>

                            {myResponse.locationSharingConsented && (
                              <button
                                type="button"
                                onClick={() => handleManualGpsPing(alert)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-sky-800 bg-white hover:bg-sky-50 border border-sky-200 rounded-lg cursor-pointer"
                              >
                                <Crosshair className="w-3.5 h-3.5" />
                                Ping GPS Now
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() =>
                                handleDonorJourneyUpdate(alert, myResponse, 'reached_hospital')
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              Reached Hospital
                            </button>

                            <button
                              type="button"
                              onClick={() =>
                                handleDonorJourneyUpdate(alert, myResponse, 'withdrawn')
                              }
                              className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-rose-700 cursor-pointer"
                            >
                              Withdraw
                            </button>
                          </div>
                        </div>
                      )}

                    {/* WhatsApp Business Webhook Replies (if received) */}
                    {isCreator && replies.length > 0 && (
                      <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg space-y-1 text-xs">
                        <p className="font-semibold text-emerald-900">
                          Verified WhatsApp Webhook Replies ({replies.length})
                        </p>
                        {replies.map((ev) => (
                          <p key={ev.id} className="text-emerald-800 font-mono">
                            Phone {ev.maskedPhone} replied <strong>{ev.action.toUpperCase()}</strong> at{' '}
                            {formatTimestampTime(ev.receivedAt)}
                          </p>
                        ))}
                      </div>
                    )}

                    {/* Persistent WhatsApp & Hospital Location Dispatch Audit Log */}
                    {isCreator && waLogs.length > 0 && (
                      <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-slate-800">
                            Stored WhatsApp Alert &amp; Hospital Location Audit ({waLogs.length})
                          </span>
                          <a
                            href={alertMapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[11px] font-medium text-sky-700 hover:underline"
                          >
                            Shared Hospital Pin
                          </a>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {waLogs.slice(0, 6).map((log) => (
                            <span
                              key={log.id}
                              className="px-2 py-0.5 rounded border bg-white border-slate-200 text-[11px] font-mono text-slate-700"
                            >
                              {log.donorName} · {log.deliveryStatus.replace(/_/g, ' ')}
                            </span>
                          ))}
                          {waLogs.length > 6 && (
                            <span className="text-[11px] text-slate-500 self-center">
                              +{waLogs.length - 6} more logged
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Requirement 6 & 7: Separate Per-Donor Live Tracking Cards + Map */}
                    {mapDonors.length > 0 && (
                      <div className="pt-3 border-t border-slate-100 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-slate-800">
                            {isCreator
                              ? `Separate Live Donor Tracking (${acceptedList.length} accepted${rejectedCount > 0 ? ` · ${rejectedCount} declined` : ''})`
                              : 'Your Live Route Map to Hospital'}
                          </p>
                        </div>

                        <LiveTrackingMapPanel
                          alert={alert}
                          trackedResponses={mapDonors}
                          hasMapsKey={hasMapsKey}
                          focusedDonorUid={focusedDonorByAlert[alert.id] || null}
                        />

                        {isCreator && (
                          <div className="grid grid-cols-1 gap-2.5">
                            {acceptedList.map((resp, idx) => {
                              const hasLiveGps =
                                resp.locationSharingConsented === true &&
                                typeof resp.liveLat === 'number' &&
                                typeof resp.liveLng === 'number';
                              const isArrived =
                                resp.status === 'reached_hospital' || resp.status === 'arrived';

                              return (
                                <div
                                  key={resp.id}
                                  className="p-3 border border-slate-200 rounded-lg bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                                >
                                  <div className="space-y-1 min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="px-1.5 py-0.5 font-mono font-bold bg-slate-900 text-white rounded text-[11px]">
                                        Donor #{idx + 1}
                                      </span>
                                      <span className="font-semibold text-slate-900">
                                        {resp.donorName}
                                      </span>
                                      <span className="font-mono font-semibold text-rose-800">
                                        {resp.bloodGroup}
                                      </span>
                                      <span
                                        className={`px-2 py-0.5 text-[11px] font-semibold border rounded ${getResponseStatusClasses(
                                          resp.status
                                        )}`}
                                      >
                                        {formatResponseStatusLabel(resp.status)}
                                      </span>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-3 text-slate-600 font-mono text-[11px]">
                                      {resp.contactPhone && (
                                        <span className="inline-flex items-center gap-1">
                                          <Phone className="w-3 h-3" />
                                          {resp.contactPhone}
                                        </span>
                                      )}
                                      <span className="inline-flex items-center gap-1">
                                        <Clock className="w-3 h-3" />
                                        ETA {resp.etaMinutes} min
                                      </span>
                                      {typeof resp.distanceKm === 'number' && (
                                        <span>{resp.distanceKm} km away</span>
                                      )}
                                      {hasLiveGps ? (
                                        <span className="text-emerald-700 font-semibold">
                                          Live GPS ({resp.liveLat?.toFixed(3)}, {resp.liveLng?.toFixed(3)}) · Updated{' '}
                                          {formatTimestampTime(resp.trackingUpdatedAt)}
                                        </span>
                                      ) : (
                                        <span className="text-slate-500">
                                          Live GPS not shared yet
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    {hasLiveGps && (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setFocusedDonorByAlert((prev) => ({
                                            ...prev,
                                            [alert.id]: resp.donorUid,
                                          }))
                                        }
                                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded cursor-pointer"
                                      >
                                        <LocateFixed className="w-3 h-3" />
                                        Focus Map
                                      </button>
                                    )}
                                    {resp.contactPhone && (
                                      <a
                                        href={buildWhatsAppUrl(
                                          resp.contactPhone,
                                          `Hi ${resp.donorName}, thank you for accepting the ${resp.bloodGroup} emergency request at ${alert.hospitalName}. Google Maps Location: ${alertMapsUrl}${alert.contactPhone ? ` | Helpline: ${alert.contactPhone}` : ''}`
                                        )}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={() => {
                                          const donorFollowupMsg = `Hi ${resp.donorName}, thank you for accepting the ${resp.bloodGroup} emergency request at ${alert.hospitalName}. Google Maps Location: ${alertMapsUrl}${alert.contactPhone ? ` | Helpline: ${alert.contactPhone}` : ''}`;
                                          triggerSmsDispatch(resp.contactPhone, donorFollowupMsg);
                                          onNotifyEmergency({
                                            title: `${alert.bloodGroup} Donor Update · ${resp.donorName}`,
                                            message: donorFollowupMsg,
                                            phone: resp.contactPhone,
                                          });
                                        }}
                                        className="inline-flex items-center gap-1 px-2 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded"
                                      >
                                        <MessageCircle className="w-3 h-3" />
                                        WhatsApp + Location + SMS
                                      </a>
                                    )}
                                    {!isArrived && (
                                      <button
                                        type="button"
                                        onClick={() => handleMarkDonorArrived(alert.id, resp.donorUid)}
                                        className="px-2.5 py-1 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded cursor-pointer"
                                      >
                                        Confirm Reached
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Notified Donors Summary (before any accept) */}
                    {isCreator && acceptedList.length === 0 && responses.length > 0 && (
                      <div className="pt-3 border-t border-slate-100 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Awaiting confirmation from {notifiedCount} notified {alert.bloodGroup} donor(s) within {radiusUsed} km.
                        </span>
                        {rejectedCount > 0 && (
                          <span className="text-rose-700 font-medium">
                            {rejectedCount} declined
                          </span>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}

          {archivedAlerts.length > 0 && (
            <div className="pt-4 space-y-2">
              <h3 className="text-xs font-semibold text-slate-500">
                Completed &amp; Closed Emergency Requests
              </h3>
              <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
                {archivedAlerts.slice(0, 5).map((alert) => (
                  <div
                    key={alert.id}
                    className="px-4 py-3 flex items-center justify-between text-xs"
                  >
                    <div>
                      <span className="font-medium text-slate-800">{alert.hospitalName}</span>
                      <span className="text-slate-500 ml-2">
                        {alert.bloodGroup} · {alert.unitsNeeded} units · {alert.city}
                      </span>
                    </div>
                    <span className="font-semibold text-emerald-700 capitalize">
                      {alert.status === 'fulfilled' ? 'Request Completed' : alert.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
