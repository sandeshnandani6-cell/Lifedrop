import React, { useEffect, useMemo, useState } from 'react';
import { Award, CalendarClock, Camera, Crosshair, Printer, ShieldCheck, X } from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  deleteField,
  doc,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  BLOOD_GROUPS,
  CITY_PRESETS,
  MIN_DONOR_AGE,
  calculateAgeFromDob,
  computeCooldownStatus,
  getDefaultDobForAge,
  resolveCityCoordinates,
  type BloodBank,
  type BloodGroup,
  type DonationRecord,
  type DonorPrivateContact,
  type DonorProfile,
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
  compressImageFileToDataUrl,
  isSafeMediaUrl,
} from '../lib/mediaUtils';

interface DonorCertificatesViewProps {
  user: User | null;
  userAccount: UserAccount | null;
  donorProfile: DonorProfile | null;
  donorPrivateContact: DonorPrivateContact | null;
  bloodBanks: BloodBank[];
  donorDonations: DonationRecord[];
  onSignIn: () => void;
}

export function DonorCertificatesView({
  user,
  userAccount,
  donorProfile,
  donorPrivateContact,
  bloodBanks,
  donorDonations,
  onSignIn,
}: DonorCertificatesViewProps) {
  const [displayName, setDisplayName] = useState(
    donorProfile?.displayName || userAccount?.displayName || user?.displayName || ''
  );
  const [dateOfBirth, setDateOfBirth] = useState<string>(
    donorProfile?.dateOfBirth ||
      (typeof donorProfile?.age === 'number'
        ? getDefaultDobForAge(donorProfile.age)
        : getDefaultDobForAge(25))
  );
  const [bloodGroup, setBloodGroup] = useState<BloodGroup>(
    donorProfile?.bloodGroup || 'O+'
  );
  const [city, setCity] = useState(donorProfile?.city || userAccount?.city || 'Bengaluru');
  const [pincode, setPincode] = useState(
    donorProfile?.pincode || userAccount?.pincode || '560001'
  );
  const [phone, setPhone] = useState(
    donorPrivateContact?.phone || userAccount?.phone || '+91 98765 43210'
  );
  const [sameWhatsApp, setSameWhatsApp] = useState(
    !donorPrivateContact?.whatsappPhone ||
      donorPrivateContact.whatsappPhone === donorPrivateContact?.phone
  );
  const [whatsappPhone, setWhatsappPhone] = useState(
    donorPrivateContact?.whatsappPhone ||
      donorPrivateContact?.phone ||
      userAccount?.phone ||
      '+91 98765 43210'
  );
  const [photoUrl, setPhotoUrl] = useState(donorProfile?.photoUrl || '');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [healthEligible, setHealthEligible] = useState(
    donorProfile ? donorProfile.healthEligible : true
  );
  const [isAvailable, setIsAvailable] = useState(
    donorProfile ? donorProfile.isAvailable : true
  );
  const [lastDonationDate, setLastDonationDate] = useState(
    donorProfile?.lastDonationDate || ''
  );
  const [whatsappConsent, setWhatsappConsent] = useState(
    donorProfile?.whatsappConsent ?? true
  );
  const [locationConsent, setLocationConsent] = useState(
    donorProfile?.locationConsent ?? false
  );
  const [capturedCoords, setCapturedCoords] = useState<{ lat: number; lng: number } | null>(
    donorProfile ? { lat: donorProfile.lat, lng: donorProfile.lng } : null
  );
  const [capturingGps, setCapturingGps] = useState(false);
  const [savingDonor, setSavingDonor] = useState(false);
  const [donorMsg, setDonorMsg] = useState<string | null>(null);

  // Submit donation claim form
  const [claimBankId, setClaimBankId] = useState(bloodBanks[0]?.id || '');
  const [claimUnits, setClaimUnits] = useState(1);
  const [claimDate, setClaimDate] = useState(new Date().toISOString().slice(0, 10));
  const [submittingClaim, setSubmittingClaim] = useState(false);
  const [claimMsg, setClaimMsg] = useState<string | null>(null);

  // Selected certificate for digital preview / print
  const [selectedCert, setSelectedCert] = useState<DonationRecord | null>(null);

  useEffect(() => {
    if (donorProfile) {
      setDisplayName(donorProfile.displayName);
      if (donorProfile.dateOfBirth) {
        setDateOfBirth(donorProfile.dateOfBirth);
      } else if (typeof donorProfile.age === 'number') {
        setDateOfBirth(getDefaultDobForAge(donorProfile.age));
      }
      setBloodGroup(donorProfile.bloodGroup);
      setCity(donorProfile.city);
      setPincode(donorProfile.pincode);
      setHealthEligible(donorProfile.healthEligible);
      setIsAvailable(donorProfile.isAvailable);
      setLastDonationDate(donorProfile.lastDonationDate);
      setWhatsappConsent(donorProfile.whatsappConsent ?? true);
      setLocationConsent(donorProfile.locationConsent ?? false);
      setCapturedCoords({ lat: donorProfile.lat, lng: donorProfile.lng });
      setPhotoUrl(donorProfile.photoUrl || '');
    } else if (user) {
      setDisplayName(userAccount?.displayName || user.displayName || '');
    }
  }, [donorProfile, userAccount, user]);

  useEffect(() => {
    if (donorPrivateContact?.phone) {
      setPhone(donorPrivateContact.phone);
      const wa = donorPrivateContact.whatsappPhone || donorPrivateContact.phone;
      setWhatsappPhone(wa);
      setSameWhatsApp(wa === donorPrivateContact.phone);
    }
  }, [donorPrivateContact]);

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingPhoto(true);
    setDonorMsg(null);
    try {
      const dataUrl = await compressImageFileToDataUrl(file, 480);
      setPhotoUrl(dataUrl);
    } catch (err) {
      setDonorMsg(
        err instanceof Error ? err.message : 'Unable to process photo. Try another image.'
      );
    } finally {
      setUploadingPhoto(false);
      e.target.value = '';
    }
  };

  const handleUseCurrentGps = () => {
    if (!navigator.geolocation) {
      setDonorMsg('Browser geolocation is unavailable; city coordinates will be used.');
      return;
    }
    setCapturingGps(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCapturedCoords({
          lat: Math.round(pos.coords.latitude * 10000) / 10000,
          lng: Math.round(pos.coords.longitude * 10000) / 10000,
        });
        setLocationConsent(true);
        setCapturingGps(false);
      },
      () => {
        setCapturingGps(false);
        setDonorMsg('Location permission denied; using selected city coordinates instead.');
      },
      { enableHighAccuracy: true, timeout: 8000 }
    );
  };

  useEffect(() => {
    if (!claimBankId && bloodBanks.length > 0) {
      setClaimBankId(bloodBanks[0].id);
    }
  }, [bloodBanks, claimBankId]);

  // Factor in verified donations when calculating effective last donation date
  const verifiedDonations = useMemo(
    () =>
      donorDonations
        .filter((d) => d.status === 'verified')
        .sort((a, b) => b.donationDate.localeCompare(a.donationDate)),
    [donorDonations]
  );

  const effectiveLastDonationDate = useMemo(() => {
    const latestVerified = verifiedDonations[0]?.donationDate || '';
    if (!lastDonationDate) return latestVerified;
    if (!latestVerified) return lastDonationDate;
    return latestVerified > lastDonationDate ? latestVerified : lastDonationDate;
  }, [lastDonationDate, verifiedDonations]);

  const cooldown = useMemo(
    () => computeCooldownStatus(effectiveLastDonationDate),
    [effectiveLastDonationDate]
  );

  const calculatedAge = useMemo(
    () => calculateAgeFromDob(dateOfBirth),
    [dateOfBirth]
  );
  const isAgeEligible =
    calculatedAge !== null && calculatedAge >= MIN_DONOR_AGE;

  const handleSaveDonorProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }

    if (dateOfBirth.length !== 10 || calculatedAge === null) {
      setDonorMsg('Please enter a valid Date of Birth.');
      return;
    }

    if (!isAgeEligible) {
      setDonorMsg(
        `Ineligible: Calculated age is ${calculatedAge} yrs. Only people aged ${MIN_DONOR_AGE}+ are eligible to donate blood.`
      );
      return;
    }

    const cleanName = clampStr(displayName, 80);
    const cleanCity = clampStr(city, 60);
    const cleanPin = clampStr(pincode, 12);
    const cleanPhone = clampStr(phone, 24);
    const cleanWhatsApp = clampStr(sameWhatsApp ? phone : whatsappPhone, 24);
    const trimmedPhoto = photoUrl.trim();
    const safePhoto = trimmedPhoto && isSafeMediaUrl(trimmedPhoto) ? trimmedPhoto : '';

    if (
      cleanName.length < 2 ||
      cleanCity.length < 2 ||
      cleanPin.length < 4 ||
      cleanPhone.length < 5 ||
      cleanWhatsApp.length < 5
    ) {
      setDonorMsg('Please enter valid name, city, pin code, mobile number, and WhatsApp number.');
      return;
    }

    // Automatically enforce 2-year cooldown and 18+ age availability lock
    const effectiveAvailability =
      isAgeEligible && cooldown.isCooldownClear && healthEligible ? isAvailable : false;

    setSavingDonor(true);
    setDonorMsg(null);
    const coords = capturedCoords || resolveCityCoordinates(cleanCity);

    try {
      const donorPayload: Record<string, unknown> = {
        uid: user.uid,
        displayName: cleanName,
        age: clampInt(calculatedAge, MIN_DONOR_AGE, 120),
        dateOfBirth,
        bloodGroup,
        city: cleanCity,
        pincode: cleanPin,
        lat: coords.lat,
        lng: coords.lng,
        healthEligible,
        isAvailable: effectiveAvailability,
        lastDonationDate: effectiveLastDonationDate,
        totalDonations: Math.max(
          donorProfile?.totalDonations ?? 0,
          verifiedDonations.length
        ),
        whatsappConsent,
        locationConsent,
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

      setDonorMsg(
        !cooldown.isCooldownClear && isAvailable
          ? `Profile saved. Availability was set to Unavailable because donors can donate only once every 2 years (${cooldown.daysRemaining} day(s) remaining until ${cooldown.nextEligibleDate}).`
          : 'Donor profile and availability status saved.'
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `donors/${user.uid}`);
    } finally {
      setSavingDonor(false);
    }
  };

  const handleSubmitDonationClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }
    if (!isAgeEligible) {
      setClaimMsg(`Only people aged ${MIN_DONOR_AGE} years and above are eligible to donate blood.`);
      return;
    }
    if (!cooldown.isCooldownClear) {
      setClaimMsg(
        `You can donate blood only once every 2 years. Next eligible date: ${cooldown.nextEligibleDate} (${cooldown.daysRemaining} days remaining).`
      );
      return;
    }
    const targetBank = bloodBanks.find((b) => b.id === claimBankId);
    if (!targetBank) {
      setClaimMsg('Please select a registered blood bank.');
      return;
    }

    setSubmittingClaim(true);
    setClaimMsg(null);
    const donationId = `don_${Date.now()}_${user.uid.slice(0, 6)}`;

    try {
      await setDoc(doc(db, 'donations', donationId), {
        donorUid: user.uid,
        donorName: clampStr(displayName || user.displayName || 'Donor', 80),
        bloodGroup,
        hospitalBankId: targetBank.id,
        hospitalOwnerUid: targetBank.ownerUid,
        hospitalName: targetBank.name,
        units: clampInt(claimUnits, 1, 4),
        donationDate: claimDate,
        status: 'pending',
        certificateId: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setClaimMsg(
        `Donation claim submitted to ${targetBank.name} for hospital verification.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `donations/${donationId}`);
    } finally {
      setSubmittingClaim(false);
    }
  };

  if (!user) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-xl mx-auto">
        <Award className="w-8 h-8 text-rose-700 mx-auto mb-3" />
        <h1 className="text-xl font-bold text-slate-900">
          Donor Registry & Appreciation Certificates
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign in to register your blood group, verify 18+ age eligibility, track your 2-year donation interval, and download hospital-verified digital appreciation certificates.
        </p>
        <button
          type="button"
          onClick={onSignIn}
          className="mt-5 px-5 py-2.5 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
        >
          Sign In with Google
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <section className="no-print pb-6 border-b border-[var(--page-border)]">
        <p className="text-xs font-medium text-[var(--page-accent)] mb-2">
          Donor Profile · Age 18+ & 2-Year Interval · Certificates
        </p>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--page-text)]">
          Donor eligibility & appreciation certificates
        </h1>
        <p className="mt-2 text-sm text-[var(--page-muted)] max-w-2xl">
          Maintain your donor availability (eligible ages 18+, maximum once every 2 years) and view verified digital certificates issued by partner hospitals.
        </p>
      </section>

      <div className="no-print grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left: Donor Registration & 2-Year Cooldown */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Donor Registration & Availability
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Donor Account UID: <span className="font-mono">{user.uid}</span>
              </p>
            </div>
            <span
              className={`text-xs font-medium ${
                isAgeEligible && cooldown.isCooldownClear && healthEligible && isAvailable
                  ? 'text-emerald-700'
                  : 'text-amber-700'
              }`}
            >
              {!isAgeEligible
                ? 'Ineligible (< 18 yrs)'
                : cooldown.isCooldownClear
                  ? healthEligible
                    ? isAvailable
                      ? 'Available'
                      : 'Paused'
                    : 'Health Hold'
                  : `2-Yr Cooldown: ${cooldown.daysRemaining}d left`}
            </span>
          </div>

          {/* 2-Year Cooldown Status Panel */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-slate-800">
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock className="w-4 h-4 text-rose-700" />
                2-Year Blood Donation Interval Status
              </span>
              <span className="font-mono tabular-nums">
                {cooldown.daysSinceLastDonation === null
                  ? 'No prior donation'
                  : `${Math.min(cooldown.daysSinceLastDonation, cooldown.totalCooldownDays)} / ${cooldown.totalCooldownDays} days`}
              </span>
            </div>
            <div className="h-2 bg-slate-200 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all ${
                  cooldown.isCooldownClear ? 'bg-emerald-600' : 'bg-amber-600'
                }`}
                style={{
                  width: `${
                    cooldown.daysSinceLastDonation === null
                      ? 100
                      : Math.min(
                          100,
                          Math.round(
                            (cooldown.daysSinceLastDonation / cooldown.totalCooldownDays) * 100
                          )
                        )
                  }%`,
                }}
              />
            </div>
            <p className="text-xs text-slate-600">
              {cooldown.isCooldownClear
                ? '2-year interval complete. Donors aged 18+ are eligible to toggle Available.'
                : `Once every 2 years rule active. Next eligible donation date: ${cooldown.nextEligibleDate} (${cooldown.daysRemaining} days remaining).`}
            </p>
          </div>

          <form onSubmit={handleSaveDonorProfile} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Date of Birth ({MIN_DONOR_AGE}+)
                </label>
                <input
                  type="date"
                  required
                  max={new Date().toISOString().slice(0, 10)}
                  value={dateOfBirth}
                  onChange={(e) => setDateOfBirth(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
                {calculatedAge !== null && (
                  <p
                    className={`mt-1 text-[11px] font-medium ${
                      isAgeEligible ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    Age: {calculatedAge} yrs · {isAgeEligible ? '18+ Eligible' : 'Under 18'}
                  </p>
                )}
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Blood Group
                </label>
                <select
                  value={bloodGroup}
                  onChange={(e) => setBloodGroup(e.target.value as BloodGroup)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg bg-white"
                >
                  {BLOOD_GROUPS.map((bg) => (
                    <option key={bg} value={bg}>
                      {bg}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {calculatedAge !== null && !isAgeEligible && (
              <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                Ineligible: Calculated age is {calculatedAge} yrs. Only people aged {MIN_DONOR_AGE} years and above are eligible to donate blood.
              </p>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  City
                </label>
                <select
                  value={city}
                  onChange={(e) => {
                    setCity(e.target.value);
                    const preset = CITY_PRESETS.find((c) => c.city === e.target.value);
                    if (preset) setPincode(preset.pincode);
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
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Mobile Number
                </label>
                <input
                  type="tel"
                  required
                  minLength={5}
                  maxLength={24}
                  value={phone}
                  onChange={(e) => {
                    const next = e.target.value;
                    setPhone(next);
                    if (sameWhatsApp) setWhatsappPhone(next);
                  }}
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
                      checked={sameWhatsApp}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setSameWhatsApp(checked);
                        if (checked) setWhatsappPhone(phone);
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
                  value={sameWhatsApp ? phone : whatsappPhone}
                  disabled={sameWhatsApp}
                  onChange={(e) => setWhatsappPhone(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg disabled:bg-slate-50 disabled:text-slate-500"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2.5">
              <div className="flex items-center gap-3 min-w-0">
                {photoUrl && isSafeMediaUrl(photoUrl) ? (
                  <img
                    src={photoUrl}
                    alt={displayName || 'Donor photo preview'}
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-full bg-white border border-slate-200 flex items-center justify-center text-slate-400 shrink-0">
                    <Camera className="w-4 h-4" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-800">Person Photo (Optional)</p>
                  <p className="text-[11px] text-slate-500">Shown on Donor &amp; Availability cards</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-md cursor-pointer">
                  <Camera className="w-3.5 h-3.5 text-rose-700" />
                  {uploadingPhoto ? 'Compressing...' : 'Upload Photo'}
                  <input
                    type="file"
                    accept="image/*"
                    onChange={handlePhotoUpload}
                    className="hidden"
                  />
                </label>
                <input
                  type="url"
                  maxLength={500}
                  value={photoUrl.startsWith('data:') ? '' : photoUrl}
                  onChange={(e) => setPhotoUrl(e.target.value)}
                  placeholder="Or photo URL"
                  className="px-2.5 py-1.5 text-xs border border-slate-200 rounded-md bg-white w-40"
                />
                {photoUrl && (
                  <button
                    type="button"
                    onClick={() => setPhotoUrl('')}
                    className="px-2 py-1.5 text-xs text-rose-700 hover:bg-rose-50 rounded-md cursor-pointer"
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Last Donation Date (Leave empty if first-time donor)
              </label>
              <input
                type="date"
                max={new Date().toISOString().slice(0, 10)}
                value={lastDonationDate}
                onChange={(e) => setLastDonationDate(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
              />
            </div>

            <div className="space-y-2.5 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg text-xs">
                <span className="text-slate-600 font-mono">
                  Coords: {(capturedCoords || resolveCityCoordinates(city)).lat.toFixed(4)},{' '}
                  {(capturedCoords || resolveCityCoordinates(city)).lng.toFixed(4)}
                </span>
                <button
                  type="button"
                  onClick={handleUseCurrentGps}
                  disabled={capturingGps}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 font-medium text-rose-700 bg-white hover:bg-rose-50 border border-rose-200 rounded-md cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  {capturingGps ? 'Detecting GPS...' : 'Use Current GPS Location'}
                </button>
              </div>

              <label className="flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={healthEligible}
                  onChange={(e) => setHealthEligible(e.target.checked)}
                  className="w-4 h-4 accent-rose-700 rounded"
                />
                <span>I confirm I meet standard health & hemoglobin donation eligibility</span>
              </label>

              <label className="flex items-center gap-2.5 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isAvailable && isAgeEligible && cooldown.isCooldownClear && healthEligible}
                  disabled={!isAgeEligible || !cooldown.isCooldownClear || !healthEligible}
                  onChange={(e) => setIsAvailable(e.target.checked)}
                  className="w-4 h-4 accent-rose-700 rounded disabled:opacity-50"
                />
                <span>
                  Available for emergency blood requests{' '}
                  {!isAgeEligible
                    ? '(Minimum age 18 required)'
                    : !cooldown.isCooldownClear
                      ? '(Locked during 2-year cooldown)'
                      : ''}
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={whatsappConsent}
                  onChange={(e) => setWhatsappConsent(e.target.checked)}
                  className="w-4 h-4 accent-emerald-600 rounded"
                />
                <span>
                  I consent to receive official WhatsApp Business emergency alerts when my blood group is needed within 10–50 km.
                </span>
              </label>

              <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={locationConsent}
                  onChange={(e) => setLocationConsent(e.target.checked)}
                  className="w-4 h-4 accent-rose-700 rounded"
                />
                <span>
                  Allow distance-based emergency radius matching (live route tracking stays off unless I explicitly accept &amp; enable it per request).
                </span>
              </label>
            </div>

            {donorMsg && (
              <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                {donorMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={savingDonor}
              className="w-full px-4 py-2.5 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg cursor-pointer"
            >
              {savingDonor ? 'Saving Donor Profile...' : 'Save Donor Profile'}
            </button>
          </form>
        </section>

        {/* Right: Log Donation & History / Certificates */}
        <section className="lg:col-span-6 space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">
              Submit Donation for Hospital Verification
            </h2>

            {bloodBanks.length === 0 ? (
              <p className="text-xs text-slate-500">
                No registered blood banks found yet. Register or load sample blood banks first so you can link your donation visit.
              </p>
            ) : (
              <form onSubmit={handleSubmitDonationClaim} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hospital / Blood Bank Visited
                  </label>
                  <select
                    value={claimBankId}
                    onChange={(e) => setClaimBankId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    {bloodBanks.map((bank) => (
                      <option key={bank.id} value={bank.id}>
                        {bank.name} ({bank.city})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Donation Date
                    </label>
                    <input
                      type="date"
                      required
                      max={new Date().toISOString().slice(0, 10)}
                      value={claimDate}
                      onChange={(e) => setClaimDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Units Donated
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={4}
                      value={claimUnits}
                      onChange={(e) => setClaimUnits(Number(e.target.value))}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                    />
                  </div>
                </div>

                {claimMsg && (
                  <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                    {claimMsg}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submittingClaim}
                  className="w-full px-4 py-2.5 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {submittingClaim ? 'Submitting...' : 'Submit for Verification'}
                </button>
              </form>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h2 className="text-base font-semibold text-slate-900">
                Donation History & Certificates ({donorDonations.length})
              </h2>
            </div>

            {donorDonations.length === 0 ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                No donation records yet. Submit a visit above or get verified at a partner blood bank.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {donorDonations.map((don) => (
                  <div
                    key={don.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div>
                      <p className="text-sm font-semibold text-slate-900">
                        {don.hospitalName}
                      </p>
                      <p className="text-xs text-slate-500 mt-0.5 font-mono">
                        {don.bloodGroup} · {don.units} unit(s) · {don.donationDate} ·{' '}
                        <span
                          className={
                            don.status === 'verified'
                              ? 'text-emerald-700 font-semibold'
                              : don.status === 'rejected'
                                ? 'text-rose-700'
                                : 'text-amber-700'
                          }
                        >
                          {don.status.toUpperCase()}
                        </span>
                      </p>
                    </div>

                    {don.status === 'verified' && (
                      <button
                        type="button"
                        onClick={() => setSelectedCert(don)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-700 hover:text-white hover:bg-rose-700 border border-rose-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Award className="w-3.5 h-3.5" />
                        View Certificate
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Digital Appreciation Certificate Modal */}
      {selectedCert && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cert-title"
        >
          <div className="bg-white rounded-xl max-w-2xl w-full p-6 sm:p-8 shadow-2xl space-y-6">
            <div className="no-print flex items-center justify-between pb-3 border-b border-slate-100">
              <span className="text-xs font-mono text-slate-500">
                Verified Digital Certificate · {selectedCert.certificateId}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedCert(null)}
                  aria-label="Close certificate"
                  className="p-1.5 text-slate-500 hover:text-slate-800 rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="print-only-certificate border-2 border-slate-900 rounded-xl p-6 sm:p-8 bg-slate-50/40 text-center space-y-5">
              <div className="flex items-center justify-center gap-2 text-rose-700">
                <ShieldCheck className="w-6 h-6" />
                <span className="text-xs font-semibold tracking-wider uppercase">
                  Vitalis Blood Network · SDG 3 Initiative
                </span>
              </div>

              <h2
                id="cert-title"
                className="text-2xl sm:text-3xl font-bold text-slate-900 tracking-tight"
              >
                Certificate of Appreciation
              </h2>

              <p className="text-sm text-slate-600 max-w-md mx-auto">
                Presented with gratitude in recognition of voluntary life-saving blood donation
              </p>

              <div className="py-3 border-y border-slate-200 max-w-md mx-auto">
                <p className="text-2xl font-bold text-slate-900">
                  {selectedCert.donorName}
                </p>
                <p className="text-xs font-mono text-slate-600 mt-1">
                  Blood Group {selectedCert.bloodGroup} · {selectedCert.units} Unit(s) Whole Blood
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs text-slate-700 pt-2">
                <div>
                  <p className="text-slate-400">Verified Blood Bank</p>
                  <p className="font-semibold mt-0.5">{selectedCert.hospitalName}</p>
                </div>
                <div>
                  <p className="text-slate-400">Donation Date</p>
                  <p className="font-mono font-semibold mt-0.5">
                    {selectedCert.donationDate}
                  </p>
                </div>
                <div>
                  <p className="text-slate-400">Certificate Serial</p>
                  <p className="font-mono font-semibold mt-0.5 text-rose-800">
                    {selectedCert.certificateId}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
