import React, { useMemo, useState } from 'react';
import {
  Map as GoogleMap,
  AdvancedMarker,
  Pin,
  InfoWindow,
  useAdvancedMarkerRef,
} from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  BellRing,
  Camera,
  Crosshair,
  HeartPulse,
  MapPin,
  MessageCircle,
  MessageSquare,
  Plus,
  Search,
  UserPlus,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  BLOOD_GROUPS,
  CITY_PRESETS,
  COMPATIBLE_DONORS,
  MIN_DONOR_AGE,
  PARTNER_HOSPITAL_PRESETS,
  calculateAgeFromDob,
  calculateDistanceKm,
  computeCooldownStatus,
  getDefaultDobForAge,
  isDonorAgeEligible,
  resolveAreaCoordinates,
  resolveCityCoordinates,
  type BloodBank,
  type BloodGroup,
  type DonorProfile,
  type DonorRecord,
  type NavSection,
  type RecipientRecord,
  type UserAccount,
} from '../types/blood';
import {
  clampInt,
  clampStr,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  buildEmergencyDonorMessage,
  buildEmergencyRecipientMessage,
  buildSmsUrl,
  buildWhatsAppUrl,
  triggerSmsDispatch,
} from '../lib/messaging';
import { compressImageFileToDataUrl, isSafeMediaUrl } from '../lib/mediaUtils';

interface BloodAvailabilityViewProps {
  user: User | null;
  userAccount?: UserAccount | null;
  bloodBanks: BloodBank[];
  donors: DonorProfile[];
  donorRecords: DonorRecord[];
  recipients: RecipientRecord[];
  loadingData: boolean;
  onSignIn: () => void;
  onNavigate: (section: NavSection) => void;
  onRaiseUrgentForBank: (bank: BloodBank, bloodGroup: BloodGroup | 'ALL') => void;
  onNotifyEmergency: (payload: {
    title: string;
    message: string;
    phone?: string;
  }) => void;
  hasMapsKey: boolean;
}

interface UnifiedDonorItem {
  id: string;
  displayName: string;
  bloodGroup: BloodGroup;
  city: string;
  area?: string;
  pincode: string;
  lat: number;
  lng: number;
  subtitle: string;
  distanceKm: number;
  photoUrl?: string;
  age?: number;
  dateOfBirth?: string;
}

interface BankMarkerProps {
  bank: BloodBank & { distanceKm: number };
  selectedBloodGroup: BloodGroup | 'ALL';
  onRaiseUrgent: () => void;
}

function BankMarkerItem({
  bank,
  selectedBloodGroup,
  onRaiseUrgent,
}: BankMarkerProps) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [open, setOpen] = useState(false);

  const totalUnits = BLOOD_GROUPS.reduce(
    (sum, bg) => sum + (bank.inventory[bg] ?? 0),
    0
  );
  const targetUnits =
    selectedBloodGroup === 'ALL'
      ? totalUnits
      : bank.inventory[selectedBloodGroup] ?? 0;

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: bank.lat, lng: bank.lng }}
        onClick={() => setOpen(true)}
        title={bank.name}
      >
        <Pin
          background={targetUnits > 0 ? '#be123c' : '#64748b'}
          borderColor="#881337"
          glyphColor="#ffffff"
          glyphText={selectedBloodGroup === 'ALL' ? 'H' : selectedBloodGroup}
        />
      </AdvancedMarker>

      {open && marker && (
        <InfoWindow
          anchor={marker}
          onCloseClick={() => setOpen(false)}
          maxWidth={260}
        >
          <div className="p-1 text-slate-900 space-y-1.5">
            <p className="font-semibold text-sm leading-snug">{bank.name}</p>
            <p className="text-xs text-slate-600">
              {bank.city} · {bank.pincode} · {bank.distanceKm} km away
            </p>
            <p className="text-xs font-mono text-slate-800">
              {selectedBloodGroup === 'ALL'
                ? `Total Units: ${totalUnits}`
                : `${selectedBloodGroup} Stock: ${targetUnits} units`}
            </p>
            <p className="text-xs text-slate-500">{bank.contactPhone}</p>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onRaiseUrgent();
              }}
              className="mt-1 w-full px-2.5 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded cursor-pointer"
            >
              Request Blood Here
            </button>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

interface DonorMarkerProps {
  donor: UnifiedDonorItem;
}

function DonorMarkerItem({ donor }: DonorMarkerProps) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [open, setOpen] = useState(false);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: donor.lat, lng: donor.lng }}
        onClick={() => setOpen(true)}
        title={`${donor.displayName} (${donor.bloodGroup})`}
      >
        <Pin
          background="#0f766e"
          borderColor="#115e59"
          glyphColor="#ffffff"
          glyphText={donor.bloodGroup}
          scale={0.9}
        />
      </AdvancedMarker>

      {open && marker && (
        <InfoWindow
          anchor={marker}
          onCloseClick={() => setOpen(false)}
          maxWidth={230}
        >
          <div className="p-1 text-slate-900 space-y-1">
            <p className="font-semibold text-sm">{donor.displayName}</p>
            <p className="text-xs text-slate-700">
              Blood Group: <span className="font-mono font-semibold">{donor.bloodGroup}</span>
            </p>
            <p className="text-xs text-slate-600">
              {donor.area ? `${donor.area}, ` : ''}{donor.city} · {donor.pincode} · {donor.distanceKm} km
            </p>
            <p className="text-xs text-emerald-700 font-medium">
              Eligible & Available
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

interface RecipientMarkerProps {
  recipient: RecipientRecord & { distanceKm: number };
}

function RecipientMarkerItem({ recipient }: RecipientMarkerProps) {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [open, setOpen] = useState(false);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: recipient.lat, lng: recipient.lng }}
        onClick={() => setOpen(true)}
        title={`Recipient: ${recipient.recipientName} (${recipient.bloodGroup})`}
      >
        <Pin
          background="#d97706"
          borderColor="#92400e"
          glyphColor="#ffffff"
          glyphText={recipient.bloodGroup}
          scale={0.9}
        />
      </AdvancedMarker>

      {open && marker && (
        <InfoWindow
          anchor={marker}
          onCloseClick={() => setOpen(false)}
          maxWidth={240}
        >
          <div className="p-1 text-slate-900 space-y-1">
            <p className="font-semibold text-sm">
              Recipient: {recipient.recipientName}
            </p>
            <p className="text-xs text-slate-700">
              Needs <span className="font-mono font-semibold">{recipient.bloodGroup}</span> · {recipient.unitsRequired} unit(s)
            </p>
            <p className="text-xs text-slate-600">{recipient.hospitalName}</p>
            <p className="text-xs text-slate-500">
              {recipient.area}, {recipient.city} · {recipient.pincode} · {recipient.distanceKm} km
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
}

export function BloodAvailabilityView({
  user,
  userAccount,
  bloodBanks,
  donors,
  donorRecords,
  recipients,
  loadingData,
  onSignIn,
  onNavigate,
  onRaiseUrgentForBank,
  onNotifyEmergency,
  hasMapsKey,
}: BloodAvailabilityViewProps) {
  const [selectedBloodGroup, setSelectedBloodGroup] = useState<BloodGroup | 'ALL'>('ALL');
  const [includeCompatible, setIncludeCompatible] = useState(false);
  const [cityQuery, setCityQuery] = useState('');
  const [referenceCity, setReferenceCity] = useState('Bengaluru');
  const [maxDistanceKm, setMaxDistanceKm] = useState<number>(50);
  const [userCoords, setUserCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [seedError, setSeedError] = useState<string | null>(null);

  // First-page quick-add options for Blood Donor & Blood Recipient
  const [quickAddMode, setQuickAddMode] = useState<'donor' | 'recipient' | null>(null);
  const [donorName, setDonorName] = useState('');
  const [donorDob, setDonorDob] = useState(() => getDefaultDobForAge(25));
  const [donorBloodGroup, setDonorBloodGroup] = useState<BloodGroup>('O+');
  const [donorCity, setDonorCity] = useState('Bengaluru');
  const [donorArea, setDonorArea] = useState('Indiranagar');
  const [donorPincode, setDonorPincode] = useState('560038');
  const [donorPhone, setDonorPhone] = useState('+91 98765 43210');
  const [donorSameWhatsApp, setDonorSameWhatsApp] = useState(true);
  const [donorWhatsApp, setDonorWhatsApp] = useState('+91 98765 43210');
  const [donorPhotoUrl, setDonorPhotoUrl] = useState('');
  const [uploadingDonorPhoto, setUploadingDonorPhoto] = useState(false);
  const [donorLastDate, setDonorLastDate] = useState('');
  const [donorAvailable, setDonorAvailable] = useState(true);
  const [savingDonor, setSavingDonor] = useState(false);
  const [donorStatusMsg, setDonorStatusMsg] = useState<string | null>(null);
  const [lastSavedDonorDispatch, setLastSavedDonorDispatch] = useState<{
    name: string;
    phone: string;
    whatsappPhone: string;
    message: string;
  } | null>(null);

  const [recipientName, setRecipientName] = useState('');
  const [recipientDob, setRecipientDob] = useState(() => getDefaultDobForAge(34));
  const [recipientBloodGroup, setRecipientBloodGroup] = useState<BloodGroup>('A+');
  const [unitsRequired, setUnitsRequired] = useState(2);
  const [recipientHospital, setRecipientHospital] = useState(
    bloodBanks[0]?.name || 'Victoria Hospital Regional Blood Bank'
  );
  const [recipientCity, setRecipientCity] = useState('Bengaluru');
  const [recipientArea, setRecipientArea] = useState('Kalasipalyam');
  const [recipientPincode, setRecipientPincode] = useState('560002');
  const [recipientPhone, setRecipientPhone] = useState('+91 98765 43210');
  const [recipientSameWhatsApp, setRecipientSameWhatsApp] = useState(true);
  const [recipientWhatsApp, setRecipientWhatsApp] = useState('+91 98765 43210');
  const [recipientPhotoUrl, setRecipientPhotoUrl] = useState('');
  const [uploadingRecipientPhoto, setUploadingRecipientPhoto] = useState(false);
  const [recipientUrgency, setRecipientUrgency] = useState<'critical' | 'urgent' | 'scheduled'>('urgent');
  const [broadcastEmergencyOnSave, setBroadcastEmergencyOnSave] = useState(true);
  const [savingRecipient, setSavingRecipient] = useState(false);
  const [recipientStatusMsg, setRecipientStatusMsg] = useState<string | null>(null);
  const [lastSavedRecipientDispatch, setLastSavedRecipientDispatch] = useState<{
    name: string;
    phone: string;
    whatsappPhone: string;
    message: string;
  } | null>(null);

  const donorAge = useMemo(() => calculateAgeFromDob(donorDob), [donorDob]);
  const donorAgeEligible = donorAge !== null && donorAge >= MIN_DONOR_AGE;
  const recipientAge = useMemo(() => calculateAgeFromDob(recipientDob), [recipientDob]);

  const donorCooldown = useMemo(
    () => computeCooldownStatus(donorLastDate),
    [donorLastDate]
  );

  const handlePhotoUpload = async (
    file: File | undefined,
    target: 'donor' | 'recipient'
  ) => {
    if (!file) return;
    if (target === 'donor') {
      setUploadingDonorPhoto(true);
      setDonorStatusMsg(null);
    } else {
      setUploadingRecipientPhoto(true);
      setRecipientStatusMsg(null);
    }
    try {
      const compressed = await compressImageFileToDataUrl(file, 480);
      if (target === 'donor') {
        setDonorPhotoUrl(compressed);
      } else {
        setRecipientPhotoUrl(compressed);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Unable to process selected photo.';
      if (target === 'donor') setDonorStatusMsg(msg);
      else setRecipientStatusMsg(msg);
    } finally {
      if (target === 'donor') setUploadingDonorPhoto(false);
      else setUploadingRecipientPhoto(false);
    }
  };

  const handleQuickAddDonor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }

    const cleanName = clampStr(donorName, 80);
    const cleanCity = clampStr(donorCity, 60);
    const cleanArea = clampStr(donorArea, 100);
    const cleanPin = clampStr(donorPincode, 12);
    const cleanPhone = clampStr(donorPhone, 24);
    const cleanWhatsApp = clampStr(
      donorSameWhatsApp ? donorPhone : donorWhatsApp || donorPhone,
      24
    );
    const trimmedPhoto = donorPhotoUrl.trim();
    const safePhoto = trimmedPhoto && isSafeMediaUrl(trimmedPhoto) ? trimmedPhoto : '';

    if (donorDob.length !== 10 || donorAge === null || donorAge < MIN_DONOR_AGE) {
      setDonorStatusMsg(
        `Ineligible: Only people aged ${MIN_DONOR_AGE} years and above (based on Date of Birth) are eligible to donate blood.`
      );
      return;
    }
    if (
      cleanName.length < 2 ||
      cleanCity.length < 2 ||
      cleanArea.length < 2 ||
      cleanPin.length < 4 ||
      cleanPhone.length < 5
    ) {
      setDonorStatusMsg(
        'Please fill donor name, city, area/locality, pin code, mobile number, and WhatsApp number.'
      );
      return;
    }

    setSavingDonor(true);
    setDonorStatusMsg(null);
    setLastSavedDonorDispatch(null);
    const recordId = `dnr_${Date.now()}_${user.uid.slice(0, 6)}`;
    const coords = resolveAreaCoordinates(cleanCity, cleanArea);
    const computedAge = clampInt(donorAge, MIN_DONOR_AGE, 120);
    const effectiveAvail =
      computedAge >= MIN_DONOR_AGE && donorCooldown.isCooldownClear ? donorAvailable : false;

    try {
      const donorDoc: Record<string, unknown> = {
        ownerUid: user.uid,
        donorName: cleanName,
        age: computedAge,
        dateOfBirth: donorDob,
        bloodGroup: donorBloodGroup,
        city: cleanCity,
        area: cleanArea,
        pincode: cleanPin,
        lat: coords.lat,
        lng: coords.lng,
        lastDonationDate: donorLastDate.length === 10 ? donorLastDate : '',
        healthEligible: true,
        isAvailable: effectiveAvail,
        notes: '',
        whatsappConsent: true,
        locationConsent: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (safePhoto) {
        donorDoc.photoUrl = safePhoto;
      }

      await setDoc(doc(db, 'donorRecords', recordId), donorDoc);

      await setDoc(doc(db, 'donorRecords', recordId, 'private', 'contact'), {
        ownerUid: user.uid,
        contactName: cleanName,
        phone: cleanPhone,
        whatsappPhone: cleanWhatsApp,
        updatedAt: serverTimestamp(),
      });

      const msg = buildEmergencyDonorMessage({
        donorName: cleanName,
        bloodGroup: donorBloodGroup,
        city: cleanCity,
        area: cleanArea,
        pincode: cleanPin,
        lat: coords.lat,
        lng: coords.lng,
      });

      setDonorName('');
      setDonorPhotoUrl('');
      setLastSavedDonorDispatch({
        name: cleanName,
        phone: cleanPhone,
        whatsappPhone: cleanWhatsApp,
        message: msg,
      });
      setDonorStatusMsg(
        !donorCooldown.isCooldownClear && donorAvailable
          ? `Added ${cleanName} (${donorBloodGroup}). Availability stays locked for ${donorCooldown.daysRemaining} remaining days in the 2-year cooldown.`
          : `Added blood donor ${cleanName} (${donorBloodGroup}) in ${cleanArea}, ${cleanCity}.`
      );
      onNotifyEmergency({
        title: `Blood Donor Stored: ${cleanName} (${donorBloodGroup})`,
        message: msg,
        phone: cleanWhatsApp || cleanPhone,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `donorRecords/${recordId}`);
    } finally {
      setSavingDonor(false);
    }
  };

  const handleQuickAddRecipient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }

    const cleanName = clampStr(recipientName, 80);
    const cleanHospital = clampStr(recipientHospital, 100);
    const cleanCity = clampStr(recipientCity, 60);
    const cleanArea = clampStr(recipientArea, 100);
    const cleanPin = clampStr(recipientPincode, 12);
    const cleanPhone = clampStr(recipientPhone, 24);
    const cleanWhatsApp = clampStr(
      recipientSameWhatsApp ? recipientPhone : recipientWhatsApp || recipientPhone,
      24
    );
    const cleanAttendant = clampStr(user.displayName || 'Coordinator', 80);
    const trimmedPhoto = recipientPhotoUrl.trim();
    const safePhoto = trimmedPhoto && isSafeMediaUrl(trimmedPhoto) ? trimmedPhoto : '';

    if (recipientDob.length !== 10 || recipientAge === null) {
      setRecipientStatusMsg('Please enter a valid patient Date of Birth.');
      return;
    }
    if (
      cleanName.length < 2 ||
      cleanHospital.length < 2 ||
      cleanCity.length < 2 ||
      cleanArea.length < 2 ||
      cleanPin.length < 4 ||
      cleanPhone.length < 5
    ) {
      setRecipientStatusMsg(
        'Please fill patient name, hospital, city, area, pin code, mobile number, and WhatsApp number.'
      );
      return;
    }

    setSavingRecipient(true);
    setRecipientStatusMsg(null);
    setLastSavedRecipientDispatch(null);
    const recipientId = `rcp_${Date.now()}_${user.uid.slice(0, 6)}`;
    const coords = resolveAreaCoordinates(cleanCity, cleanArea);
    const units = clampInt(unitsRequired, 1, 20);

    try {
      const recipientDoc: Record<string, unknown> = {
        ownerUid: user.uid,
        recipientName: cleanName,
        age: clampInt(recipientAge, 0, 120),
        dateOfBirth: recipientDob,
        bloodGroup: recipientBloodGroup,
        unitsRequired: units,
        hospitalName: cleanHospital,
        city: cleanCity,
        area: cleanArea,
        pincode: cleanPin,
        lat: coords.lat,
        lng: coords.lng,
        urgency: recipientUrgency,
        status: 'open',
        notes: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (safePhoto) {
        recipientDoc.photoUrl = safePhoto;
      }

      await setDoc(doc(db, 'recipients', recipientId), recipientDoc);

      await setDoc(doc(db, 'recipients', recipientId, 'private', 'contact'), {
        ownerUid: user.uid,
        contactName: cleanAttendant,
        phone: cleanPhone,
        whatsappPhone: cleanWhatsApp,
        updatedAt: serverTimestamp(),
      });

      if (broadcastEmergencyOnSave && recipientUrgency !== 'scheduled') {
        const alertId = `alert_${Date.now()}_${user.uid.slice(0, 6)}`;
        await setDoc(doc(db, 'emergencyAlerts', alertId), {
          creatorUid: user.uid,
          creatorRole: userAccount?.role === 'hospital' ? 'hospital' : 'patient',
          requesterName: cleanAttendant,
          hospitalName: cleanHospital,
          bloodGroup: recipientBloodGroup,
          unitsNeeded: units,
          urgency: recipientUrgency === 'critical' ? 'critical' : 'urgent',
          city: cleanCity,
          pincode: cleanPin,
          radiusKm: 25,
          lat: coords.lat,
          lng: coords.lng,
          status: 'active',
          notes: `Emergency recipient ${cleanName} (${cleanArea}). Mobile: ${cleanPhone} | WhatsApp: ${cleanWhatsApp}`,
          matchedDonorCount: donors.length + donorRecords.length,
          contactPhone: cleanWhatsApp || cleanPhone,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      const msg = buildEmergencyRecipientMessage({
        recipientName: cleanName,
        bloodGroup: recipientBloodGroup,
        unitsRequired: units,
        hospitalName: cleanHospital,
        city: cleanCity,
        area: cleanArea,
        pincode: cleanPin,
        urgency: recipientUrgency,
        lat: coords.lat,
        lng: coords.lng,
      });

      setRecipientName('');
      setRecipientPhotoUrl('');
      setLastSavedRecipientDispatch({
        name: cleanName,
        phone: cleanPhone,
        whatsappPhone: cleanWhatsApp,
        message: msg,
      });
      setRecipientStatusMsg(
        `Registered recipient ${cleanName} needing ${units} unit(s) of ${recipientBloodGroup} at ${cleanHospital}${
          broadcastEmergencyOnSave && recipientUrgency !== 'scheduled'
            ? ' & broadcast live emergency alert.'
            : '.'
        }`
      );
      onNotifyEmergency({
        title: `Emergency Recipient Alert: ${cleanName} (${recipientBloodGroup})`,
        message: msg,
        phone: cleanWhatsApp || cleanPhone,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `recipients/${recipientId}`);
    } finally {
      setSavingRecipient(false);
    }
  };

  const originCoords = useMemo(() => {
    if (userCoords) return userCoords;
    return resolveCityCoordinates(referenceCity);
  }, [userCoords, referenceCity]);

  const acceptedBloodGroups = useMemo(() => {
    if (selectedBloodGroup === 'ALL') return BLOOD_GROUPS;
    if (includeCompatible) return COMPATIBLE_DONORS[selectedBloodGroup];
    return [selectedBloodGroup];
  }, [selectedBloodGroup, includeCompatible]);

  const filteredBanks = useMemo(() => {
    const q = cityQuery.trim().toLowerCase();
    return bloodBanks
      .filter((bank) => bank.isActive)
      .map((bank) => ({
        ...bank,
        distanceKm: calculateDistanceKm(originCoords.lat, originCoords.lng, bank.lat, bank.lng),
      }))
      .filter((bank) => {
        if (q) {
          const matchesLoc =
            bank.city.toLowerCase().includes(q) ||
            bank.pincode.toLowerCase().includes(q) ||
            bank.name.toLowerCase().includes(q);
          if (!matchesLoc) return false;
        }
        if (maxDistanceKm < 500 && bank.distanceKm > maxDistanceKm) {
          return false;
        }
        if (selectedBloodGroup !== 'ALL') {
          const hasMatchingStock = acceptedBloodGroups.some(
            (bg) => (bank.inventory[bg] ?? 0) > 0
          );
          if (!hasMatchingStock) return false;
        }
        return true;
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [bloodBanks, originCoords, cityQuery, maxDistanceKm, selectedBloodGroup, acceptedBloodGroups]);

  const filteredDonors = useMemo(() => {
    const q = cityQuery.trim().toLowerCase();
    const combined: UnifiedDonorItem[] = [
      ...donors
        .filter((d) => {
          const cooldown = computeCooldownStatus(d.lastDonationDate);
          return (
            d.isAvailable &&
            d.healthEligible &&
            isDonorAgeEligible(d.age, d.dateOfBirth) &&
            cooldown.isCooldownClear
          );
        })
        .map((d) => {
          const resolvedAge = calculateAgeFromDob(d.dateOfBirth) ?? d.age;
          return {
            id: `self_${d.uid}`,
            displayName: d.displayName,
            bloodGroup: d.bloodGroup,
            city: d.city,
            pincode: d.pincode,
            lat: d.lat,
            lng: d.lng,
            subtitle: `Available · ${
              resolvedAge !== undefined ? `Age ${resolvedAge} yrs · ` : ''
            }${d.totalDonations} verified donations`,
            distanceKm: calculateDistanceKm(originCoords.lat, originCoords.lng, d.lat, d.lng),
            photoUrl: d.photoUrl,
            age: resolvedAge,
            dateOfBirth: d.dateOfBirth,
          };
        }),
      ...donorRecords
        .filter((r) => {
          const cooldown = computeCooldownStatus(r.lastDonationDate);
          return (
            r.isAvailable &&
            r.healthEligible &&
            isDonorAgeEligible(r.age, r.dateOfBirth) &&
            cooldown.isCooldownClear
          );
        })
        .map((r) => {
          const resolvedAge = calculateAgeFromDob(r.dateOfBirth) ?? r.age;
          return {
            id: `rec_${r.id}`,
            displayName: r.donorName,
            bloodGroup: r.bloodGroup,
            city: r.city,
            area: r.area,
            pincode: r.pincode,
            lat: r.lat,
            lng: r.lng,
            subtitle: `Available · ${
              r.dateOfBirth ? `DOB ${r.dateOfBirth} · ` : ''
            }Age ${resolvedAge} yrs`,
            distanceKm: calculateDistanceKm(originCoords.lat, originCoords.lng, r.lat, r.lng),
            photoUrl: r.photoUrl,
            age: resolvedAge,
            dateOfBirth: r.dateOfBirth,
          };
        }),
    ];

    return combined
      .filter((d) => {
        if (q) {
          const matchesLoc =
            d.city.toLowerCase().includes(q) ||
            (d.area ? d.area.toLowerCase().includes(q) : false) ||
            d.pincode.toLowerCase().includes(q) ||
            d.displayName.toLowerCase().includes(q);
          if (!matchesLoc) return false;
        }
        if (maxDistanceKm < 500 && d.distanceKm > maxDistanceKm) {
          return false;
        }
        if (selectedBloodGroup !== 'ALL') {
          return acceptedBloodGroups.includes(d.bloodGroup);
        }
        return true;
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [donors, donorRecords, originCoords, cityQuery, maxDistanceKm, selectedBloodGroup, acceptedBloodGroups]);

  const filteredRecipients = useMemo(() => {
    const q = cityQuery.trim().toLowerCase();
    return recipients
      .filter((r) => r.status !== 'fulfilled')
      .map((r) => ({
        ...r,
        distanceKm: calculateDistanceKm(originCoords.lat, originCoords.lng, r.lat, r.lng),
      }))
      .filter((r) => {
        if (q) {
          const matchesLoc =
            r.city.toLowerCase().includes(q) ||
            r.area.toLowerCase().includes(q) ||
            r.pincode.toLowerCase().includes(q) ||
            r.recipientName.toLowerCase().includes(q) ||
            r.hospitalName.toLowerCase().includes(q);
          if (!matchesLoc) return false;
        }
        if (maxDistanceKm < 500 && r.distanceKm > maxDistanceKm) {
          return false;
        }
        if (selectedBloodGroup !== 'ALL') {
          return r.bloodGroup === selectedBloodGroup;
        }
        return true;
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [recipients, originCoords, cityQuery, maxDistanceKm, selectedBloodGroup]);

  const totalAvailableUnits = useMemo(() => {
    return filteredBanks.reduce((sum, bank) => {
      if (selectedBloodGroup === 'ALL') {
        return sum + BLOOD_GROUPS.reduce((s, bg) => s + (bank.inventory[bg] ?? 0), 0);
      }
      return (
        sum +
        acceptedBloodGroups.reduce((s, bg) => s + (bank.inventory[bg] ?? 0), 0)
      );
    }, 0);
  }, [filteredBanks, selectedBloodGroup, acceptedBloodGroups]);

  const handleUseBrowserLocation = () => {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setUserCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      },
      () => {
        setUserCoords(null);
      }
    );
  };

  const missingPresets = useMemo(() => {
    return PARTNER_HOSPITAL_PRESETS.filter(
      (preset) => !bloodBanks.some((b) => b.name === preset.name)
    );
  }, [bloodBanks]);

  const handleSeedSampleBanks = async () => {
    if (!user) {
      onSignIn();
      return;
    }
    setSeeding(true);
    setSeedError(null);

    try {
      for (const sample of missingPresets) {
        const bankId = `bank_${sample.slug}_${user.uid.slice(0, 8)}`;
        await setDoc(doc(db, 'bloodBanks', bankId), {
          ownerUid: user.uid,
          name: sample.name,
          licenseNumber: sample.licenseNumber,
          city: sample.city,
          pincode: sample.pincode,
          address: sample.address,
          contactPhone: sample.contactPhone,
          lat: sample.lat,
          lng: sample.lng,
          isActive: true,
          inventory: sample.inventory,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, 'bloodBanks');
      } catch (wrapped) {
        setSeedError(wrapped instanceof Error ? wrapped.message : 'Failed to initialize sample hospitals.');
      }
    } finally {
      setSeeding(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Hero / Focal Header with Single Blood Drop Backdrop */}
      <section className="relative overflow-hidden rounded-2xl border border-slate-200 dark:border-white/15 bg-gradient-to-br from-rose-950 via-rose-900 to-slate-900 text-white">
        <img
          src="/src/assets/images/single_blood_drop_backdrop_1796298066329.jpg"
          alt="Single ruby crimson blood droplet resting gently over a calm reflective surface"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover object-center opacity-55"
        />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-rose-950/92 via-rose-950/72 to-rose-950/30"
        />

        <div className="relative z-10 p-6 sm:p-8 lg:p-10 flex flex-col lg:flex-row lg:items-end justify-between gap-6">
          <div className="max-w-2xl">
            <p className="text-xs font-medium text-rose-200 mb-2">
              SDG 3 · Good Health & Well-Being · Real-Time Coordination
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-white [text-wrap:balance]">
              Real-time blood bank inventory & eligible donor finder
            </h1>
            <p className="mt-2.5 text-sm sm:text-base text-rose-100/90 leading-relaxed">
              Search live unit counts across registered blood banks, filter cooldown-cleared donors by blood group and distance, or broadcast an urgent request to nearby donors.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('alerts')}
              className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[42px] text-sm font-medium text-white bg-rose-600 hover:bg-rose-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <AlertTriangle className="w-4 h-4" />
              Broadcast Urgent Request
            </button>
            <button
              type="button"
              onClick={() =>
                setQuickAddMode((prev) => (prev === 'donor' ? null : 'donor'))
              }
              className="px-4 py-2.5 min-h-[42px] text-sm font-medium text-slate-900 bg-white hover:bg-rose-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Add Donor / Recipient
            </button>
          </div>
        </div>
      </section>

      {/* Big Prominent First-Page Options: Add Blood Donor & Add Blood Recipient */}
      <section aria-label="Quick donor and recipient actions" className="space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Big Option 1: Add Blood Donor */}
          <div
            className={`bg-white rounded-2xl p-6 flex flex-col justify-between gap-5 border transition-colors ${
              quickAddMode === 'donor'
                ? 'border-rose-600 ring-2 ring-rose-600/15'
                : 'border-slate-200 hover:border-rose-300'
            }`}
          >
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-700 shrink-0">
                <UserPlus className="w-7 h-7" />
              </div>
              <div className="min-w-0">
                <h2 className="text-xl font-bold text-slate-900 tracking-tight">
                  Add Blood Donor
                </h2>
                <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                  Register a donor with blood group, age 18+ eligibility, 2-year donation interval, city, and pin code.
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  Ages 18+ eligible · Once every 2 years · {user ? `${filteredDonors.length} available nearby` : 'Live map & stock sync'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() =>
                  setQuickAddMode((prev) => (prev === 'donor' ? null : 'donor'))
                }
                className={`inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[44px] text-sm font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer ${
                  quickAddMode === 'donor'
                    ? 'bg-slate-900 text-white hover:bg-slate-800'
                    : 'bg-rose-700 text-white hover:bg-rose-800'
                }`}
              >
                <Plus className="w-4 h-4" />
                {quickAddMode === 'donor' ? 'Close Donor Form' : 'Add Blood Donor'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('donors-recipients')}
                className="text-xs font-medium text-slate-600 hover:text-rose-700 whitespace-nowrap cursor-pointer"
              >
                Open Full Donor Registry
              </button>
            </div>
          </div>

          {/* Big Option 2: Add Blood Recipient */}
          <div
            className={`bg-white rounded-2xl p-6 flex flex-col justify-between gap-5 border transition-colors ${
              quickAddMode === 'recipient'
                ? 'border-amber-600 ring-2 ring-amber-600/15'
                : 'border-slate-200 hover:border-amber-300'
            }`}
          >
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-700 shrink-0">
                <HeartPulse className="w-7 h-7" />
              </div>
              <div className="min-w-0">
                <h2 className="text-xl font-bold text-slate-900 tracking-tight">
                  Add Blood Recipient
                </h2>
                <p className="mt-1 text-sm text-slate-600 leading-relaxed">
                  Register a patient requiring blood units with target hospital, urgency level, city, and pin code.
                </p>
                <p className="mt-2 text-xs text-slate-500">
                  Critical & urgent queue · Hospital dispatch ready · {user ? `${filteredRecipients.length} open requests` : 'Instant matching'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() =>
                  setQuickAddMode((prev) => (prev === 'recipient' ? null : 'recipient'))
                }
                className={`inline-flex items-center justify-center gap-2 px-5 py-3 min-h-[44px] text-sm font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer ${
                  quickAddMode === 'recipient'
                    ? 'bg-slate-900 text-white hover:bg-slate-800'
                    : 'bg-amber-700 text-white hover:bg-amber-800'
                }`}
              >
                <Plus className="w-4 h-4" />
                {quickAddMode === 'recipient' ? 'Close Recipient Form' : 'Add Blood Recipient'}
              </button>
              <button
                type="button"
                onClick={() => onNavigate('donors-recipients')}
                className="text-xs font-medium text-slate-600 hover:text-amber-800 whitespace-nowrap cursor-pointer"
              >
                Open Recipient Directory
              </button>
            </div>
          </div>
        </div>

        {/* Inline Quick-Add Form Panel */}
        {quickAddMode === 'donor' && (
          <form
            onSubmit={handleQuickAddDonor}
            className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Quick Register Blood Donor
                </h3>
                <p className="text-xs text-slate-500">
                  Eligible for donors aged {MIN_DONOR_AGE}+ · Whole blood donation permitted once every 2 years
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuickAddMode(null)}
                aria-label="Close donor form"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!user && (
              <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-rose-900">
                  Sign in with Google to save donor profiles directly to the live registry.
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg whitespace-nowrap cursor-pointer"
                >
                  Sign In Now
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Donor Full Name
                </label>
                <input
                  type="text"
                  required
                  value={donorName}
                  onChange={(e) => setDonorName(e.target.value)}
                  placeholder="e.g. Rohan Kulkarni"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-700">
                    Date of Birth ({MIN_DONOR_AGE}+ Eligible)
                  </label>
                  <span
                    className={`text-[11px] font-mono font-semibold ${
                      donorAgeEligible ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {donorAge === null
                      ? 'Select DOB'
                      : donorAgeEligible
                        ? `Age ${donorAge} · 18+ Eligible`
                        : `Age ${donorAge} · Under ${MIN_DONOR_AGE}`}
                  </span>
                </div>
                <input
                  type="date"
                  required
                  max={new Date().toISOString().slice(0, 10)}
                  value={donorDob}
                  onChange={(e) => setDonorDob(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Blood Group
                </label>
                <select
                  value={donorBloodGroup}
                  onChange={(e) => setDonorBloodGroup(e.target.value as BloodGroup)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white font-mono focus:outline-none focus:border-rose-700"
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
                  Mobile Number
                </label>
                <input
                  type="tel"
                  required
                  value={donorPhone}
                  onChange={(e) => {
                    const next = e.target.value;
                    setDonorPhone(next);
                    if (donorSameWhatsApp) setDonorWhatsApp(next);
                  }}
                  placeholder="+91 98765 43210"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-700">
                    WhatsApp Number
                  </label>
                  <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={donorSameWhatsApp}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setDonorSameWhatsApp(checked);
                        if (checked) setDonorWhatsApp(donorPhone);
                      }}
                      className="w-3.5 h-3.5 accent-emerald-600 rounded"
                    />
                    <span>Same</span>
                  </label>
                </div>
                <input
                  type="tel"
                  required
                  value={donorSameWhatsApp ? donorPhone : donorWhatsApp}
                  onChange={(e) => {
                    setDonorSameWhatsApp(false);
                    setDonorWhatsApp(e.target.value);
                  }}
                  placeholder="+91 98765 43210"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  City
                </label>
                <select
                  value={donorCity}
                  onChange={(e) => {
                    const next = e.target.value;
                    setDonorCity(next);
                    const preset = CITY_PRESETS.find((c) => c.city === next);
                    if (preset) setDonorPincode(preset.pincode);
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
                  Area / Locality
                </label>
                <input
                  type="text"
                  required
                  value={donorArea}
                  onChange={(e) => setDonorArea(e.target.value)}
                  placeholder="e.g. Indiranagar"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Pin Code
                </label>
                <input
                  type="text"
                  required
                  value={donorPincode}
                  onChange={(e) => setDonorPincode(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Last Donation Date (Optional)
                </label>
                <input
                  type="date"
                  value={donorLastDate}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => setDonorLastDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>
            </div>

            {/* Person Photo Upload & Preview */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                {donorPhotoUrl && isSafeMediaUrl(donorPhotoUrl) ? (
                  <img
                    src={donorPhotoUrl}
                    alt="Donor preview"
                    referrerPolicy="no-referrer"
                    className="w-14 h-14 rounded-full object-cover border border-slate-300 shrink-0"
                  />
                ) : (
                  <div className="w-14 h-14 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-400 shrink-0">
                    <Camera className="w-5 h-5" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800">
                    Donor Photo (Optional)
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Upload a clear headshot or paste an HTTPS photo link to display on donor details.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg cursor-pointer">
                  <Camera className="w-3.5 h-3.5 text-rose-700" />
                  {uploadingDonorPhoto ? 'Compressing...' : 'Upload Photo'}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => void handlePhotoUpload(e.target.files?.[0], 'donor')}
                    className="hidden"
                  />
                </label>
                <input
                  type="url"
                  value={donorPhotoUrl.startsWith('data:') ? '' : donorPhotoUrl}
                  onChange={(e) => setDonorPhotoUrl(e.target.value)}
                  placeholder="or paste https:// photo URL"
                  aria-label="Donor photo URL"
                  className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white w-48"
                />
                {donorPhotoUrl && (
                  <button
                    type="button"
                    onClick={() => setDonorPhotoUrl('')}
                    className="px-2.5 py-1.5 text-xs text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>

            {!donorAgeEligible && (
              <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                Only people aged {MIN_DONOR_AGE} years and above (verified via Date of Birth) are eligible to donate blood.
              </p>
            )}

            {donorStatusMsg && (
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 space-y-2.5">
                <p className="text-xs font-medium text-emerald-900">{donorStatusMsg}</p>
                {lastSavedDonorDispatch && (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={buildWhatsAppUrl(
                        lastSavedDonorDispatch.whatsappPhone || lastSavedDonorDispatch.phone,
                        lastSavedDonorDispatch.message
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        triggerSmsDispatch(
                          lastSavedDonorDispatch.phone || lastSavedDonorDispatch.whatsappPhone,
                          lastSavedDonorDispatch.message
                        );
                        onNotifyEmergency({
                          title: `Emergency Donor Alert: ${lastSavedDonorDispatch.name}`,
                          message: lastSavedDonorDispatch.message,
                          phone: lastSavedDonorDispatch.whatsappPhone || lastSavedDonorDispatch.phone,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg whitespace-nowrap"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp + Location + SMS
                    </a>
                    <a
                      href={buildSmsUrl(
                        lastSavedDonorDispatch.phone,
                        lastSavedDonorDispatch.message
                      )}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-lg whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Normal SMS
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        onNotifyEmergency({
                          title: `Emergency Donor Alert: ${lastSavedDonorDispatch.name}`,
                          message: lastSavedDonorDispatch.message,
                          phone: lastSavedDonorDispatch.whatsappPhone || lastSavedDonorDispatch.phone,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      <BellRing className="w-3.5 h-3.5" />
                      Send App Alert
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={donorAvailable && donorAgeEligible && donorCooldown.isCooldownClear}
                  disabled={!donorAgeEligible || !donorCooldown.isCooldownClear}
                  onChange={(e) => setDonorAvailable(e.target.checked)}
                  className="w-4 h-4 accent-rose-700 rounded"
                />
                <span>
                  Mark donor immediately available for emergency requests
                </span>
              </label>

              <button
                type="submit"
                disabled={savingDonor || !donorAgeEligible}
                className="px-5 py-2.5 text-sm font-semibold text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-xl whitespace-nowrap cursor-pointer"
              >
                {savingDonor ? 'Saving Donor...' : 'Save Blood Donor'}
              </button>
            </div>
          </form>
        )}

        {quickAddMode === 'recipient' && (
          <form
            onSubmit={handleQuickAddRecipient}
            className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Quick Register Blood Recipient
                </h3>
                <p className="text-xs text-slate-500">
                  Add patient blood group, units needed, admitting hospital, and contact coordinates
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQuickAddMode(null)}
                aria-label="Close recipient form"
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {!user && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <p className="text-xs text-amber-900">
                  Sign in with Google to publish recipient requests to nearby hospitals and donors.
                </p>
                <button
                  type="button"
                  onClick={onSignIn}
                  className="px-3.5 py-1.5 text-xs font-medium text-white bg-amber-700 hover:bg-amber-800 rounded-lg whitespace-nowrap cursor-pointer"
                >
                  Sign In Now
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Patient / Recipient Name
                </label>
                <input
                  type="text"
                  required
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  placeholder="e.g. Kavita Nair"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-amber-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-700">
                    Patient Date of Birth
                  </label>
                  <span className="text-[11px] font-mono text-slate-600">
                    {recipientAge !== null ? `Age ${recipientAge} yrs` : 'Select DOB'}
                  </span>
                </div>
                <input
                  type="date"
                  required
                  max={new Date().toISOString().slice(0, 10)}
                  value={recipientDob}
                  onChange={(e) => setRecipientDob(e.target.value)}
                  aria-label="Recipient date of birth"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-amber-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Blood Group Needed
                </label>
                <select
                  value={recipientBloodGroup}
                  onChange={(e) => setRecipientBloodGroup(e.target.value as BloodGroup)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white font-mono focus:outline-none focus:border-amber-700"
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
                  Units Required
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  required
                  value={unitsRequired}
                  onChange={(e) => setUnitsRequired(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-amber-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Urgency
                </label>
                <select
                  value={recipientUrgency}
                  onChange={(e) =>
                    setRecipientUrgency(e.target.value as 'critical' | 'urgent' | 'scheduled')
                  }
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-amber-700"
                >
                  <option value="critical">Critical</option>
                  <option value="urgent">Urgent</option>
                  <option value="scheduled">Scheduled</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hospital Name
                </label>
                <input
                  type="text"
                  required
                  value={recipientHospital}
                  onChange={(e) => setRecipientHospital(e.target.value)}
                  placeholder="e.g. Victoria Hospital Regional Blood Bank"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-amber-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  City
                </label>
                <select
                  value={recipientCity}
                  onChange={(e) => {
                    const next = e.target.value;
                    setRecipientCity(next);
                    const preset = CITY_PRESETS.find((c) => c.city === next);
                    if (preset) setRecipientPincode(preset.pincode);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-amber-700"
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
                  Area / Ward
                </label>
                <input
                  type="text"
                  required
                  value={recipientArea}
                  onChange={(e) => setRecipientArea(e.target.value)}
                  placeholder="e.g. Kalasipalyam"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-amber-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Pin Code
                </label>
                <input
                  type="text"
                  required
                  value={recipientPincode}
                  onChange={(e) => setRecipientPincode(e.target.value)}
                  aria-label="Recipient pin code"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-amber-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mobile Number
                </label>
                <input
                  type="tel"
                  required
                  value={recipientPhone}
                  onChange={(e) => {
                    const next = e.target.value;
                    setRecipientPhone(next);
                    if (recipientSameWhatsApp) setRecipientWhatsApp(next);
                  }}
                  placeholder="+91 98765 43210"
                  aria-label="Recipient mobile number"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-amber-700"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-medium text-slate-700">
                    WhatsApp Number
                  </label>
                  <label className="inline-flex items-center gap-1 text-[11px] text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={recipientSameWhatsApp}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setRecipientSameWhatsApp(checked);
                        if (checked) setRecipientWhatsApp(recipientPhone);
                      }}
                      className="w-3.5 h-3.5 accent-emerald-600 rounded"
                    />
                    <span>Same</span>
                  </label>
                </div>
                <input
                  type="tel"
                  required
                  value={recipientSameWhatsApp ? recipientPhone : recipientWhatsApp}
                  onChange={(e) => {
                    setRecipientSameWhatsApp(false);
                    setRecipientWhatsApp(e.target.value);
                  }}
                  placeholder="+91 98765 43210"
                  aria-label="Recipient WhatsApp number"
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-amber-700"
                />
              </div>
            </div>

            {/* Recipient Photo Upload & Preview */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                {recipientPhotoUrl && isSafeMediaUrl(recipientPhotoUrl) ? (
                  <img
                    src={recipientPhotoUrl}
                    alt="Recipient preview"
                    referrerPolicy="no-referrer"
                    className="w-14 h-14 rounded-full object-cover border border-slate-300 shrink-0"
                  />
                ) : (
                  <div className="w-14 h-14 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-400 shrink-0">
                    <Camera className="w-5 h-5" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800">
                    Patient / Recipient Photo (Optional)
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Upload patient or attendant photo or paste an HTTPS photo link for hospital &amp; donor verification.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg cursor-pointer">
                  <Camera className="w-3.5 h-3.5 text-amber-700" />
                  {uploadingRecipientPhoto ? 'Compressing...' : 'Upload Photo'}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={(e) => void handlePhotoUpload(e.target.files?.[0], 'recipient')}
                    className="hidden"
                  />
                </label>
                <input
                  type="url"
                  value={recipientPhotoUrl.startsWith('data:') ? '' : recipientPhotoUrl}
                  onChange={(e) => setRecipientPhotoUrl(e.target.value)}
                  placeholder="or paste https:// photo URL"
                  aria-label="Recipient photo URL"
                  className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white w-48"
                />
                {recipientPhotoUrl && (
                  <button
                    type="button"
                    onClick={() => setRecipientPhotoUrl('')}
                    className="px-2.5 py-1.5 text-xs text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>

            {recipientStatusMsg && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 space-y-2.5">
                <p className="text-xs font-medium text-amber-950">{recipientStatusMsg}</p>
                {lastSavedRecipientDispatch && (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={buildWhatsAppUrl(
                        lastSavedRecipientDispatch.whatsappPhone || lastSavedRecipientDispatch.phone,
                        lastSavedRecipientDispatch.message
                      )}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        triggerSmsDispatch(
                          lastSavedRecipientDispatch.phone || lastSavedRecipientDispatch.whatsappPhone,
                          lastSavedRecipientDispatch.message
                        );
                        onNotifyEmergency({
                          title: `Emergency Recipient Alert: ${lastSavedRecipientDispatch.name}`,
                          message: lastSavedRecipientDispatch.message,
                          phone: lastSavedRecipientDispatch.whatsappPhone || lastSavedRecipientDispatch.phone,
                        });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg whitespace-nowrap"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp + Location + SMS
                    </a>
                    <a
                      href={buildSmsUrl(
                        lastSavedRecipientDispatch.phone,
                        lastSavedRecipientDispatch.message
                      )}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-lg whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Normal SMS
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        onNotifyEmergency({
                          title: `Emergency Recipient Alert: ${lastSavedRecipientDispatch.name}`,
                          message: lastSavedRecipientDispatch.message,
                          phone: lastSavedRecipientDispatch.whatsappPhone || lastSavedRecipientDispatch.phone,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      <BellRing className="w-3.5 h-3.5" />
                      Send App Alert
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
                <div className="flex items-center gap-2">
                  <span>Calculated Patient Age:</span>
                  <span className="font-mono font-semibold text-slate-900">
                    {recipientAge !== null ? `${recipientAge} years` : '—'}
                  </span>
                  <span className="text-[11px] text-slate-500">(All ages allowed for recipients)</span>
                </div>
                {recipientUrgency !== 'scheduled' && (
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={broadcastEmergencyOnSave}
                      onChange={(e) => setBroadcastEmergencyOnSave(e.target.checked)}
                      className="w-4 h-4 accent-rose-700 rounded"
                    />
                    <span>Send in-app emergency alert to matching donors</span>
                  </label>
                )}
              </div>

              <button
                type="submit"
                disabled={savingRecipient}
                className="px-5 py-2.5 text-sm font-semibold text-white bg-amber-700 hover:bg-amber-800 disabled:opacity-60 rounded-xl whitespace-nowrap cursor-pointer"
              >
                {savingRecipient ? 'Saving Recipient...' : 'Save & Notify'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Summary KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Matching Blood Units</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {totalAvailableUnits}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Registered Blood Banks</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {filteredBanks.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Eligible Nearby Donors</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {user ? filteredDonors.length : '—'}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Search Radius</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {maxDistanceKm >= 500 ? 'All' : `${maxDistanceKm} km`}
          </p>
        </div>
      </section>

      {/* Filter Toolbar */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-slate-700 block">
              Blood Group Filter
            </span>
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setSelectedBloodGroup('ALL')}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedBloodGroup === 'ALL'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All Groups
              </button>
              {BLOOD_GROUPS.map((bg) => (
                <button
                  key={bg}
                  type="button"
                  onClick={() => setSelectedBloodGroup(bg)}
                  className={`px-3 py-1.5 text-xs font-mono font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedBloodGroup === bg
                      ? 'bg-rose-700 text-white shadow-xs'
                      : 'text-slate-700 hover:text-slate-900'
                  }`}
                >
                  {bg}
                </button>
              ))}
            </div>
          </div>

          {selectedBloodGroup !== 'ALL' && (
            <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeCompatible}
                onChange={(e) => setIncludeCompatible(e.target.checked)}
                className="w-4 h-4 accent-rose-700 rounded"
              />
              <span>
                Include compatible donors ({COMPATIBLE_DONORS[selectedBloodGroup].join(', ')})
              </span>
            </label>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-100">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={cityQuery}
              onChange={(e) => setCityQuery(e.target.value)}
              placeholder="Filter by city, pin code, or hospital..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
            />
          </div>

          <div className="flex items-center gap-2">
            <MapPin className="w-4 h-4 text-slate-400 shrink-0" />
            <select
              value={referenceCity}
              onChange={(e) => {
                setUserCoords(null);
                setReferenceCity(e.target.value);
              }}
              aria-label="Reference city for distance"
              className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
            >
              {CITY_PRESETS.map((preset) => (
                <option key={preset.city} value={preset.city}>
                  Near {preset.city} ({preset.pincode})
                </option>
              ))}
            </select>
          </div>

          <select
            value={maxDistanceKm}
            onChange={(e) => setMaxDistanceKm(Number(e.target.value))}
            aria-label="Maximum distance"
            className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
          >
            <option value={10}>Within 10 km</option>
            <option value={25}>Within 25 km</option>
            <option value={50}>Within 50 km</option>
            <option value={200}>Within 200 km</option>
            <option value={500}>Any distance</option>
          </select>

          <button
            type="button"
            onClick={handleUseBrowserLocation}
            className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Crosshair className="w-3.5 h-3.5" />
            {userCoords ? 'GPS Active' : 'Use My GPS Location'}
          </button>
        </div>
      </section>

      {/* Interactive Google Map */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Live Geographic Distribution
            </h2>
            <p className="text-xs text-slate-500">
              Crimson pins: blood banks · Teal: donors · Amber: recipients
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {originCoords.lat.toFixed(4)}, {originCoords.lng.toFixed(4)}
          </span>
        </div>

        <div className="h-[380px] lg:h-[440px] w-full bg-slate-100">
          {hasMapsKey ? (
            <GoogleMap
              defaultCenter={originCoords}
              center={originCoords}
              defaultZoom={12}
              mapId="DEMO_MAP_ID"
              gestureHandling="greedy"
              internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
              style={{ width: '100%', height: '100%' }}
            >
              {filteredBanks.map((bank) => (
                <BankMarkerItem
                  key={bank.id}
                  bank={bank}
                  selectedBloodGroup={selectedBloodGroup}
                  onRaiseUrgent={() => onRaiseUrgentForBank(bank, selectedBloodGroup)}
                />
              ))}
              {user &&
                filteredDonors.map((donor) => (
                  <DonorMarkerItem key={donor.id} donor={donor} />
                ))}
              {user &&
                filteredRecipients.map((recipient) => (
                  <RecipientMarkerItem key={recipient.id} recipient={recipient} />
                ))}
            </GoogleMap>
          ) : (
            <div className="h-full flex items-center justify-center p-6 text-center">
              <p className="text-sm text-slate-500">
                Google Maps API key not detected. Configure VITE_GOOGLE_MAPS_API_KEY to enable interactive map pins.
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Live Blood Bank Inventory Matrix */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[var(--page-text)]">
              Registered Blood Bank Stock
            </h2>
            <p className="text-xs text-[var(--page-muted)]">
              Live unit counts updated directly by hospital blood bank operators
            </p>
          </div>
          {missingPresets.length > 0 && (
            <button
              type="button"
              onClick={handleSeedSampleBanks}
              disabled={seeding}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {seeding
                ? 'Adding Hospitals...'
                : bloodBanks.length === 0
                  ? `Load Partner Hospitals (${missingPresets.length})`
                  : `Add ${missingPresets.length} More Hospitals`}
            </button>
          )}
        </div>

        {seedError && (
          <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
            {seedError}
          </p>
        )}

        {loadingData ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
            <div className="h-5 bg-slate-100 rounded w-1/3" />
            <div className="h-10 bg-slate-100 rounded w-full" />
            <div className="h-10 bg-slate-100 rounded w-full" />
          </div>
        ) : filteredBanks.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
            <h3 className="text-sm font-semibold text-slate-900">
              No matching blood banks in this range
            </h3>
            <p className="mt-1 text-xs text-slate-500 max-w-md mx-auto">
              {bloodBanks.length === 0
                ? 'No blood banks are registered yet. Load sample regional blood banks or register a hospital facility in the Hospital Console.'
                : 'Try expanding your distance radius, clearing the city search, or toggling compatible blood groups.'}
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-3">
              {bloodBanks.length === 0 && (
                <button
                  type="button"
                  onClick={handleSeedSampleBanks}
                  disabled={seeding}
                  className="px-4 py-2 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
                >
                  {seeding ? 'Initializing...' : 'Load Sample Regional Blood Banks'}
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('hospital')}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                Open Hospital Console
              </button>
            </div>
          </div>
        ) : (
          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[820px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                  <th className="py-3 px-4">Blood Bank / Hospital</th>
                  {BLOOD_GROUPS.map((bg) => (
                    <th
                      key={bg}
                      className={`py-3 px-2.5 text-center font-mono ${
                        selectedBloodGroup === bg ? 'text-rose-700 bg-rose-50' : ''
                      }`}
                    >
                      {bg}
                    </th>
                  ))}
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredBanks.map((bank) => (
                  <tr key={bank.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-4">
                      <p className="font-medium text-slate-900">{bank.name}</p>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {bank.city} · {bank.pincode} · {bank.distanceKm} km · {bank.contactPhone}
                      </p>
                    </td>
                    {BLOOD_GROUPS.map((bg) => {
                      const count = bank.inventory[bg] ?? 0;
                      const isTarget =
                        selectedBloodGroup !== 'ALL' && acceptedBloodGroups.includes(bg);
                      return (
                        <td
                          key={bg}
                          className={`py-3.5 px-2.5 text-center font-mono tabular-nums text-xs ${
                            isTarget ? 'bg-rose-50/70 font-semibold' : ''
                          }`}
                        >
                          <span
                            className={`inline-block min-w-[28px] py-1 px-1.5 rounded ${
                              count === 0
                                ? 'text-slate-400 bg-slate-100'
                                : count <= 3
                                  ? 'text-amber-800 bg-amber-100'
                                  : 'text-slate-900 bg-slate-100'
                            }`}
                          >
                            {count}
                          </span>
                        </td>
                      );
                    })}
                    <td className="py-3.5 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => onRaiseUrgentForBank(bank, selectedBloodGroup)}
                        className="px-3 py-1.5 text-xs font-medium text-rose-700 hover:text-white hover:bg-rose-700 border border-rose-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Request
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Eligible Community Donors Directory */}
      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold text-[var(--page-text)]">
            Eligible Available Donors
          </h2>
          <p className="text-xs text-[var(--page-muted)]">
            Filtered automatically by 2-year donation cooldown, age 18+ eligibility, health eligibility, and donor availability toggle
          </p>
        </div>

        {!user ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-slate-900">
                Sign in to view verified available donors
              </p>
              <p className="text-xs text-slate-500 mt-0.5">
                Donor contact privacy is protected. Sign in to filter nearby eligible donors or respond to urgent broadcasts.
              </p>
            </div>
            <button
              type="button"
              onClick={onSignIn}
              className="px-4 py-2 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign In with Google
            </button>
          </div>
        ) : filteredDonors.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-6 text-center">
            <p className="text-sm font-medium text-slate-900">
              No eligible donors match the current filter
            </p>
            <p className="text-xs text-slate-500 mt-1">
              Register yourself as a Blood Donor under Certificates & Donor Profile, or broaden your distance filter.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredDonors.map((donor) => {
              const donorMsg = buildEmergencyDonorMessage({
                donorName: donor.displayName,
                bloodGroup: donor.bloodGroup,
                city: donor.city,
                area: donor.area,
                pincode: donor.pincode,
                lat: donor.lat,
                lng: donor.lng,
              });
              const hasPhoto = Boolean(donor.photoUrl && isSafeMediaUrl(donor.photoUrl));
              return (
                <div
                  key={donor.id}
                  className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      {hasPhoto ? (
                        <img
                          src={donor.photoUrl}
                          alt={donor.displayName}
                          referrerPolicy="no-referrer"
                          className="w-11 h-11 rounded-full object-cover border border-slate-200 shrink-0"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center font-semibold text-sm text-rose-800 shrink-0">
                          {donor.displayName.trim().slice(0, 1).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900 truncate">
                          {donor.displayName}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {donor.area ? `${donor.area}, ` : ''}{donor.city} · {donor.pincode} · {donor.distanceKm} km
                        </p>
                        <p className="text-xs text-emerald-700 mt-1">
                          {donor.subtitle}
                        </p>
                      </div>
                    </div>
                    <div className="shrink-0 w-12 h-12 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center font-mono font-semibold text-sm text-rose-800">
                      {donor.bloodGroup}
                    </div>
                  </div>
                  <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
                    <a
                      href={buildWhatsAppUrl(null, donorMsg)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        triggerSmsDispatch(null, donorMsg);
                        onNotifyEmergency({
                          title: `Emergency Donor Alert: ${donor.displayName} (${donor.bloodGroup})`,
                          message: donorMsg,
                        });
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md whitespace-nowrap"
                    >
                      <MessageCircle className="w-3 h-3" />
                      WhatsApp + Location
                    </a>
                    <a
                      href={buildSmsUrl(null, donorMsg)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-md whitespace-nowrap"
                    >
                      <MessageSquare className="w-3 h-3" />
                      Normal SMS
                    </a>
                    <button
                      type="button"
                      onClick={() =>
                        onNotifyEmergency({
                          title: `Emergency Donor Alert: ${donor.displayName} (${donor.bloodGroup})`,
                          message: donorMsg,
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md whitespace-nowrap cursor-pointer"
                    >
                      <BellRing className="w-3 h-3" />
                      Notify
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Active Blood Recipients Directory */}
      {user && (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-[var(--page-text)]">
                Active Blood Recipients ({filteredRecipients.length})
              </h2>
              <p className="text-xs text-[var(--page-muted)]">
                Patients currently awaiting compatible blood units within your selected radius
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('donors-recipients')}
              className="px-3.5 py-2 text-xs font-medium text-rose-700 bg-white hover:bg-rose-50 border border-rose-200 rounded-lg cursor-pointer"
            >
              Add Donor / Recipient
            </button>
          </div>

          {filteredRecipients.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-6 text-center">
              <p className="text-sm font-medium text-slate-900">
                No active recipients match the current filter
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Add a blood recipient request under Donors & Recipients to coordinate matching units.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredRecipients.map((rec) => {
                const recMsg = buildEmergencyRecipientMessage({
                  recipientName: rec.recipientName,
                  bloodGroup: rec.bloodGroup,
                  unitsRequired: rec.unitsRequired,
                  hospitalName: rec.hospitalName,
                  city: rec.city,
                  area: rec.area,
                  pincode: rec.pincode,
                  urgency: rec.urgency,
                  lat: rec.lat,
                  lng: rec.lng,
                });
                const hasPhoto = Boolean(rec.photoUrl && isSafeMediaUrl(rec.photoUrl));
                return (
                  <div
                    key={rec.id}
                    className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex items-center gap-3 min-w-0">
                        {hasPhoto ? (
                          <img
                            src={rec.photoUrl}
                            alt={rec.recipientName}
                            referrerPolicy="no-referrer"
                            className="w-11 h-11 rounded-full object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-11 h-11 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center font-semibold text-sm text-amber-800 shrink-0">
                            {rec.recipientName.trim().slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            {rec.recipientName}
                          </p>
                          <p className="text-xs text-slate-600 truncate">
                            {rec.hospitalName}
                          </p>
                          <p className="text-xs text-slate-500 mt-0.5">
                            {rec.area}, {rec.city} · {rec.pincode} · {rec.distanceKm} km
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {rec.dateOfBirth ? `DOB: ${rec.dateOfBirth} · ` : ''}
                            Age: {calculateAgeFromDob(rec.dateOfBirth) ?? rec.age} yrs
                          </p>
                          <p className="text-xs text-amber-700 font-medium mt-1 capitalize">
                            {rec.urgency} · {rec.unitsRequired} unit(s) · {rec.status}
                          </p>
                        </div>
                      </div>
                      <div className="shrink-0 w-12 h-12 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-center font-mono font-semibold text-sm text-amber-800">
                        {rec.bloodGroup}
                      </div>
                    </div>
                    <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
                      <a
                        href={buildWhatsAppUrl(null, recMsg)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          triggerSmsDispatch(null, recMsg);
                          onNotifyEmergency({
                            title: `Emergency Recipient Alert: ${rec.recipientName} (${rec.bloodGroup})`,
                            message: recMsg,
                          });
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md whitespace-nowrap"
                      >
                        <MessageCircle className="w-3 h-3" />
                        WhatsApp + Location
                      </a>
                      <a
                        href={buildSmsUrl(null, recMsg)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-md whitespace-nowrap"
                      >
                        <MessageSquare className="w-3 h-3" />
                        Normal SMS
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          onNotifyEmergency({
                            title: `Emergency Recipient Alert: ${rec.recipientName} (${rec.bloodGroup})`,
                            message: recMsg,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md whitespace-nowrap cursor-pointer"
                      >
                        <BellRing className="w-3 h-3" />
                        Notify
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
