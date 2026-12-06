import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Check,
  Copy,
  Droplets,
  ExternalLink,
  MapPin,
  MessageCircle,
  MessageSquare,
  Minus,
  Navigation,
  Phone,
  Plus,
  Radio,
  Send,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  BLOOD_GROUPS,
  CITY_PRESETS,
  COMPATIBLE_DONORS,
  MIN_DONOR_AGE,
  PARTNER_HOSPITAL_PRESETS,
  calculateAgeFromDob,
  calculateDistanceKm,
  computeAutoRadiusMatches,
  computeCooldownStatus,
  createEmptyInventory,
  estimateEtaMinutes,
  generateCertificateCode,
  isDonorAgeEligible,
  resolveCityCoordinates,
  type AvailableDbDonor,
  type BloodBank,
  type BloodGroup,
  type BloodInventory,
  type BloodTransaction,
  type DonationRecord,
  type DonorPrivateContact,
  type DonorProfile,
  type DonorRecord,
  type EmergencyAlert,
  type EntryPrivateContact,
  type RecipientRecord,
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
import { isSafeMediaUrl } from '../lib/mediaUtils';

interface HospitalConsoleViewProps {
  user: User | null;
  userAccount?: UserAccount | null;
  bloodBanks: BloodBank[];
  hospitalDonations: DonationRecord[];
  availableDbDonors: AvailableDbDonor[];
  matchDonors?: DonorProfile[];
  donorRecords?: DonorRecord[];
  recipients: RecipientRecord[];
  activeAlerts: EmergencyAlert[];
  bloodTransactions: BloodTransaction[];
  onSignIn: () => void;
  onOpenAccountModal?: () => void;
  onNotifyEmergency?: (payload: {
    title: string;
    message: string;
    phone?: string;
  }) => void;
  onOpenUrgentAlerts?: (bank?: BloodBank, bloodGroup?: BloodGroup) => void;
}

export function HospitalConsoleView({
  user,
  userAccount = null,
  bloodBanks,
  hospitalDonations,
  availableDbDonors,
  matchDonors,
  donorRecords = [],
  recipients,
  activeAlerts,
  bloodTransactions,
  onSignIn,
  onOpenAccountModal,
  onNotifyEmergency,
  onOpenUrgentAlerts,
}: HospitalConsoleViewProps) {
  const isAdminUser = user?.email === 'sandeshnandani6@gmail.com';

  const ownedBanks = useMemo(() => {
    if (!user) return [];
    return bloodBanks.filter((b) => b.ownerUid === user.uid || isAdminUser);
  }, [bloodBanks, user, isAdminUser]);

  const [selectedBankId, setSelectedBankId] = useState<string>('');
  const activeBank = useMemo(() => {
    if (ownedBanks.length === 0) return null;
    return ownedBanks.find((b) => b.id === selectedBankId) || ownedBanks[0];
  }, [ownedBanks, selectedBankId]);

  const missingPresetHospitals = useMemo(() => {
    return PARTNER_HOSPITAL_PRESETS.filter(
      (preset) => !bloodBanks.some((b) => b.name === preset.name)
    );
  }, [bloodBanks]);

  // Register new Blood Bank state
  const [showRegisterForm, setShowRegisterForm] = useState(false);
  const [name, setName] = useState('');
  const [licenseNumber, setLicenseNumber] = useState('KA-BLR-BB-0412');
  const [city, setCity] = useState('Bengaluru');
  const [pincode, setPincode] = useState('560001');
  const [address, setAddress] = useState('');
  const [contactPhone, setContactPhone] = useState('+91 80 2222 4444');
  const [initialUnitsPerGroup, setInitialUnitsPerGroup] = useState(5);
  const [savingBank, setSavingBank] = useState(false);
  const [seedingBanks, setSeedingBanks] = useState(false);
  const [bankError, setBankError] = useState<string | null>(null);

  // Operational Feedback Banner
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  // Urgent Blood Group Customer Lookup + WhatsApp / Normal SMS / Hospital Location
  const [urgentSourceAlertId, setUrgentSourceAlertId] = useState<string>('custom');
  const [urgentBloodGroup, setUrgentBloodGroup] = useState<BloodGroup>('O-');
  const [urgentUnits, setUrgentUnits] = useState<number>(2);
  const [urgentTargetPhone, setUrgentTargetPhone] = useState<string>('');
  const [urgentIncludeCompatible, setUrgentIncludeCompatible] = useState<boolean>(false);
  const [customerTab, setCustomerTab] = useState<'donors' | 'recipients'>('donors');
  const [urgentDispatching, setUrgentDispatching] = useState(false);
  const [urgentCopied, setUrgentCopied] = useState(false);
  const [customerContacts, setCustomerContacts] = useState<
    Record<string, { phone: string; whatsappPhone?: string; contactName?: string }>
  >({});
  const fetchedCustomerKeysRef = useRef<Set<string>>(new Set());

  // Take Blood (Intake) Tabs
  const [intakeTab, setIntakeTab] = useState<'db_donors' | 'pending' | 'walk_in'>('db_donors');
  const [donorFilterBg, setDonorFilterBg] = useState<BloodGroup | 'ALL'>('ALL');
  const [intakeUnitsMap, setIntakeUnitsMap] = useState<Record<string, number>>({});
  const [busyDonorKey, setBusyDonorKey] = useState<string | null>(null);

  // Direct walk-in donation state
  const [walkInDonorName, setWalkInDonorName] = useState('');
  const [walkInDonorUid, setWalkInDonorUid] = useState('');
  const [walkInBloodGroup, setWalkInBloodGroup] = useState<BloodGroup>('O+');
  const [walkInUnits, setWalkInUnits] = useState(1);
  const [walkInDate, setWalkInDate] = useState(new Date().toISOString().slice(0, 10));
  const [issuingCert, setIssuingCert] = useState(false);

  // Give Blood to Emergency Patient state
  const [dispatchTab, setDispatchTab] = useState<'queue' | 'direct'>('queue');
  const [dispatchSelectionBg, setDispatchSelectionBg] = useState<Record<string, BloodGroup>>({});
  const [busyDispatchId, setBusyDispatchId] = useState<string | null>(null);

  // Direct Emergency Patient form state
  const [emgPatientName, setEmgPatientName] = useState('');
  const [emgBloodGroup, setEmgBloodGroup] = useState<BloodGroup>('O-');
  const [emgUnits, setEmgUnits] = useState(1);
  const [emgNotes, setEmgNotes] = useState('');
  const [issuingEmergency, setIssuingEmergency] = useState(false);

  const handleLoadPartnerHospitals = async () => {
    if (!user) {
      onSignIn();
      return;
    }
    setSeedingBanks(true);
    setBankError(null);
    setActionError(null);
    try {
      for (const sample of missingPresetHospitals) {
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
      setActionMessage(
        `Added ${missingPresetHospitals.length} partner hospital(s) to your live blood network.`
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, 'bloodBanks');
      } catch (wrapped) {
        setBankError(wrapped instanceof Error ? wrapped.message : 'Unable to load partner hospitals.');
      }
    } finally {
      setSeedingBanks(false);
    }
  };

  const handleRegisterBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }

    const cleanName = clampStr(name, 100);
    const cleanLicense = clampStr(licenseNumber, 40);
    const cleanCity = clampStr(city, 60);
    const cleanPin = clampStr(pincode, 12);
    const cleanAddr = clampStr(address, 160);
    const cleanPhone = clampStr(contactPhone, 24);

    if (cleanName.length < 2 || cleanLicense.length < 3 || cleanAddr.length < 4) {
      setBankError('Please enter valid hospital name, license number, and street address.');
      return;
    }

    setSavingBank(true);
    setBankError(null);
    const bankId = `bank_${Date.now()}_${user.uid.slice(0, 6)}`;
    const coords = resolveCityCoordinates(cleanCity);
    const seedUnits = clampInt(initialUnitsPerGroup, 0, 500);
    const starterInventory = createEmptyInventory();
    for (const bg of BLOOD_GROUPS) {
      starterInventory[bg] = seedUnits;
    }

    try {
      await setDoc(doc(db, 'bloodBanks', bankId), {
        ownerUid: user.uid,
        name: cleanName,
        licenseNumber: cleanLicense,
        city: cleanCity,
        pincode: cleanPin,
        address: cleanAddr,
        contactPhone: cleanPhone,
        lat: coords.lat,
        lng: coords.lng,
        isActive: true,
        inventory: starterInventory,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setSelectedBankId(bankId);
      setShowRegisterForm(false);
      setName('');
      setAddress('');
      setActionMessage(`Registered hospital "${cleanName}" in ${cleanCity}.`);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, `bloodBanks/${bankId}`);
      } catch (wrapped) {
        setBankError(wrapped instanceof Error ? wrapped.message : 'Unable to register blood bank.');
      }
    } finally {
      setSavingBank(false);
    }
  };

  const handleAdjustUnit = async (bank: BloodBank, bg: BloodGroup, delta: number) => {
    const nextUnits = clampInt((bank.inventory[bg] ?? 0) + delta, 0, 9999);
    const updatedInventory: BloodInventory = {
      ...bank.inventory,
      [bg]: nextUnits,
    };
    try {
      await updateDoc(doc(db, 'bloodBanks', bank.id), {
        inventory: updatedInventory,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `bloodBanks/${bank.id}`);
    }
  };

  const logBloodTransaction = async (
    bank: BloodBank,
    txType: 'take_blood' | 'give_emergency',
    bloodGroup: BloodGroup,
    units: number,
    personName: string,
    referenceId: string,
    notes: string
  ) => {
    const txId = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    await setDoc(doc(db, 'bloodTransactions', txId), {
      hospitalBankId: bank.id,
      hospitalOwnerUid: bank.ownerUid,
      hospitalName: clampStr(bank.name, 100),
      txType,
      bloodGroup,
      units: clampInt(units, 1, 20),
      personName: clampStr(personName, 80),
      referenceId: clampStr(referenceId, 128),
      notes: clampStr(notes, 200),
      createdAt: serverTimestamp(),
    });
  };

  // Hospital takes blood from an available database donor
  const handleTakeBloodFromDbDonor = async (donor: AvailableDbDonor) => {
    if (!user || !activeBank) return;
    const units = clampInt(intakeUnitsMap[donor.key] ?? 1, 1, 2);
    const today = new Date().toISOString().slice(0, 10);
    const certId = generateCertificateCode();
    const donationId = `don_${Date.now()}_${user.uid.slice(0, 6)}`;

    setBusyDonorKey(donor.key);
    setActionMessage(null);
    setActionError(null);

    try {
      // 1. Add blood units to hospital inventory
      const updatedInventory: BloodInventory = {
        ...activeBank.inventory,
        [donor.bloodGroup]: clampInt(
          (activeBank.inventory[donor.bloodGroup] ?? 0) + units,
          0,
          9999
        ),
      };
      await updateDoc(doc(db, 'bloodBanks', activeBank.id), {
        inventory: updatedInventory,
        updatedAt: serverTimestamp(),
      });

      // 2. Update database donor availability + 2-year cooldown if permitted by ownership/admin
      if (donor.ownerUid === user.uid || isAdminUser) {
        if (donor.source === 'registry') {
          await updateDoc(doc(db, 'donorRecords', donor.docId), {
            lastDonationDate: today,
            isAvailable: false,
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(doc(db, 'donors', donor.docId), {
            lastDonationDate: today,
            isAvailable: false,
            totalDonations: clampInt((donor.totalDonations || 0) + 1, 0, 500),
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 3. Issue verified donation certificate record
      await setDoc(doc(db, 'donations', donationId), {
        donorUid: donor.donorUidForCert,
        donorName: clampStr(donor.displayName, 80),
        bloodGroup: donor.bloodGroup,
        hospitalBankId: activeBank.id,
        hospitalOwnerUid: activeBank.ownerUid,
        hospitalName: activeBank.name,
        units: clampInt(units, 1, 4),
        donationDate: today,
        status: 'verified',
        certificateId: certId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // 4. Record hospital blood intake transaction
      await logBloodTransaction(
        activeBank,
        'take_blood',
        donor.bloodGroup,
        units,
        donor.displayName,
        donor.docId,
        `Collected from database donor (${donor.city}) · Cert ${certId}`
      );

      setActionMessage(
        `${activeBank.name} collected ${units} unit(s) of ${donor.bloodGroup} from ${donor.displayName}. Stock updated & Certificate ${certId} issued.`
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, `bloodBanks/${activeBank.id}`);
      } catch (wrapped) {
        setActionError(wrapped instanceof Error ? wrapped.message : 'Unable to record blood intake.');
      }
    } finally {
      setBusyDonorKey(null);
    }
  };

  const handleVerifyDonation = async (
    donation: DonationRecord,
    decision: 'verified' | 'rejected'
  ) => {
    const certId = decision === 'verified' ? generateCertificateCode() : '';
    setActionMessage(null);
    setActionError(null);

    try {
      await updateDoc(doc(db, 'donations', donation.id), {
        status: decision,
        certificateId: certId,
        updatedAt: serverTimestamp(),
      });

      if (decision === 'verified') {
        const targetBank =
          ownedBanks.find((b) => b.id === donation.hospitalBankId) || activeBank;
        if (targetBank) {
          const updatedInventory: BloodInventory = {
            ...targetBank.inventory,
            [donation.bloodGroup]: clampInt(
              (targetBank.inventory[donation.bloodGroup] ?? 0) + donation.units,
              0,
              9999
            ),
          };
          await updateDoc(doc(db, 'bloodBanks', targetBank.id), {
            inventory: updatedInventory,
            updatedAt: serverTimestamp(),
          });
          await logBloodTransaction(
            targetBank,
            'take_blood',
            donation.bloodGroup,
            donation.units,
            donation.donorName,
            donation.id,
            `Verified donor submission · Cert ${certId}`
          );
        }
      }

      setActionMessage(
        decision === 'verified'
          ? `Verified donation for ${donation.donorName} (+${donation.units} ${donation.bloodGroup} added to stock). Certificate ${certId} issued.`
          : `Donation record marked as rejected.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `donations/${donation.id}`);
    }
  };

  const handleDirectVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !activeBank) return;

    const cleanName = clampStr(walkInDonorName || user.displayName || 'Donor', 80);
    const targetUid = clampStr(walkInDonorUid || user.uid, 128);
    if (cleanName.length < 2 || !/^[a-zA-Z0-9_-]+$/.test(targetUid)) {
      setActionError('Donor UID must be alphanumeric (or leave blank to issue for your own UID).');
      return;
    }

    setIssuingCert(true);
    setActionMessage(null);
    setActionError(null);
    const donationId = `don_${Date.now()}_${user.uid.slice(0, 6)}`;
    const certId = generateCertificateCode();
    const units = clampInt(walkInUnits, 1, 4);

    try {
      await setDoc(doc(db, 'donations', donationId), {
        donorUid: targetUid,
        donorName: cleanName,
        bloodGroup: walkInBloodGroup,
        hospitalBankId: activeBank.id,
        hospitalOwnerUid: activeBank.ownerUid,
        hospitalName: activeBank.name,
        units,
        donationDate: walkInDate,
        status: 'verified',
        certificateId: certId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const updatedInventory: BloodInventory = {
        ...activeBank.inventory,
        [walkInBloodGroup]: clampInt(
          (activeBank.inventory[walkInBloodGroup] ?? 0) + units,
          0,
          9999
        ),
      };
      await updateDoc(doc(db, 'bloodBanks', activeBank.id), {
        inventory: updatedInventory,
        updatedAt: serverTimestamp(),
      });

      await logBloodTransaction(
        activeBank,
        'take_blood',
        walkInBloodGroup,
        units,
        cleanName,
        donationId,
        `Walk-in donor intake · Cert ${certId}`
      );

      setWalkInDonorName('');
      setWalkInDonorUid('');
      setActionMessage(
        `Collected ${units} unit(s) of ${walkInBloodGroup} from ${cleanName}. Stock updated & Certificate ${certId} generated.`
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `donations/${donationId}`);
    } finally {
      setIssuingCert(false);
    }
  };

  // Hospital gives blood to an emergency recipient / alert
  const handleGiveBloodToEmergencyQueue = async (
    item:
      | { kind: 'recipient'; data: RecipientRecord }
      | { kind: 'alert'; data: EmergencyAlert }
  ) => {
    if (!user || !activeBank) return;
    const itemKey = `${item.kind}_${item.data.id}`;
    const neededGroup = item.data.bloodGroup;
    const compatGroups = COMPATIBLE_DONORS[neededGroup];
    const defaultStockGroup =
      (activeBank.inventory[neededGroup] ?? 0) > 0
        ? neededGroup
        : compatGroups.find((g) => (activeBank.inventory[g] ?? 0) > 0) || neededGroup;
    const chosenGroup = dispatchSelectionBg[itemKey] || defaultStockGroup;
    const availableStock = activeBank.inventory[chosenGroup] ?? 0;
    const requestedUnits =
      item.kind === 'recipient' ? item.data.unitsRequired : item.data.unitsNeeded;
    const unitsToGive = Math.min(availableStock, requestedUnits, 20);

    if (availableStock <= 0 || unitsToGive <= 0) {
      setActionError(
        `${activeBank.name} currently has 0 units of ${chosenGroup}. Collect blood from an available donor or choose another compatible group.`
      );
      return;
    }

    const patientName =
      item.kind === 'recipient'
        ? item.data.recipientName
        : `${item.data.requesterName} (${item.data.hospitalName})`;

    setBusyDispatchId(itemKey);
    setActionMessage(null);
    setActionError(null);

    try {
      const updatedInventory: BloodInventory = {
        ...activeBank.inventory,
        [chosenGroup]: clampInt(availableStock - unitsToGive, 0, 9999),
      };
      await updateDoc(doc(db, 'bloodBanks', activeBank.id), {
        inventory: updatedInventory,
        updatedAt: serverTimestamp(),
      });

      const isFullFill = unitsToGive >= requestedUnits;
      if (item.kind === 'recipient') {
        if (item.data.ownerUid === user.uid || isAdminUser) {
          await updateDoc(doc(db, 'recipients', item.data.id), {
            status: isFullFill ? 'fulfilled' : 'matched',
            updatedAt: serverTimestamp(),
          });
        }
      } else {
        if ((item.data.creatorUid === user.uid || isAdminUser) && isFullFill) {
          await updateDoc(doc(db, 'emergencyAlerts', item.data.id), {
            status: 'fulfilled',
            updatedAt: serverTimestamp(),
          });
        }
      }

      await logBloodTransaction(
        activeBank,
        'give_emergency',
        chosenGroup,
        unitsToGive,
        patientName,
        item.data.id,
        `Emergency dispatch for ${neededGroup} request (${unitsToGive}/${requestedUnits} units)`
      );

      setActionMessage(
        `Issued ${unitsToGive} unit(s) of ${chosenGroup} from ${activeBank.name} to emergency patient ${patientName}.`
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, `bloodBanks/${activeBank.id}`);
      } catch (wrapped) {
        setActionError(wrapped instanceof Error ? wrapped.message : 'Unable to dispatch blood.');
      }
    } finally {
      setBusyDispatchId(null);
    }
  };

  const handleDirectEmergencyDispatch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !activeBank) return;

    const cleanPatient = clampStr(emgPatientName, 80);
    const units = clampInt(emgUnits, 1, 20);
    const stock = activeBank.inventory[emgBloodGroup] ?? 0;

    if (cleanPatient.length < 2) {
      setActionError('Please enter emergency patient name.');
      return;
    }
    if (stock < units) {
      setActionError(
        `Insufficient ${emgBloodGroup} stock at ${activeBank.name} (${stock} unit(s) available).`
      );
      return;
    }

    setIssuingEmergency(true);
    setActionMessage(null);
    setActionError(null);

    try {
      const updatedInventory: BloodInventory = {
        ...activeBank.inventory,
        [emgBloodGroup]: clampInt(stock - units, 0, 9999),
      };
      await updateDoc(doc(db, 'bloodBanks', activeBank.id), {
        inventory: updatedInventory,
        updatedAt: serverTimestamp(),
      });

      await logBloodTransaction(
        activeBank,
        'give_emergency',
        emgBloodGroup,
        units,
        cleanPatient,
        'direct_emergency',
        emgNotes || 'Direct emergency ward / ICU dispatch'
      );

      setEmgPatientName('');
      setEmgNotes('');
      setActionMessage(
        `Dispatched ${units} unit(s) of ${emgBloodGroup} to emergency patient ${cleanPatient}.`
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, `bloodBanks/${activeBank.id}`);
      } catch (wrapped) {
        setActionError(wrapped instanceof Error ? wrapped.message : 'Unable to issue blood.');
      }
    } finally {
      setIssuingEmergency(false);
    }
  };

  const filteredDbDonors = useMemo(() => {
    if (donorFilterBg === 'ALL') return availableDbDonors;
    return availableDbDonors.filter((d) => d.bloodGroup === donorFilterBg);
  }, [availableDbDonors, donorFilterBg]);

  const emergencyQueue = useMemo(() => {
    const recItems = recipients
      .filter((r) => r.status !== 'fulfilled')
      .map((r) => ({
        kind: 'recipient' as const,
        key: `recipient_${r.id}`,
        priority: r.urgency === 'critical' ? 0 : r.urgency === 'urgent' ? 1 : 2,
        title: r.recipientName,
        subtitle: `${r.hospitalName} · ${r.area}, ${r.city}`,
        bloodGroup: r.bloodGroup,
        units: r.unitsRequired,
        urgency: r.urgency,
        data: r,
      }));

    const alertItems = activeAlerts.map((a) => ({
      kind: 'alert' as const,
      key: `alert_${a.id}`,
      priority: a.urgency === 'critical' ? 0 : 1,
      title: `${a.requesterName} (Alert)`,
      subtitle: `${a.hospitalName} · ${a.city} (${a.pincode})`,
      bloodGroup: a.bloodGroup,
      units: a.unitsNeeded,
      urgency: a.urgency,
      data: a,
    }));

    return [...recItems, ...alertItems].sort((a, b) => a.priority - b.priority);
  }, [recipients, activeAlerts]);

  const activeBankTransactions = useMemo(() => {
    if (!activeBank) return [];
    return bloodTransactions
      .filter((tx) => tx.hospitalBankId === activeBank.id)
      .slice()
      .reverse();
  }, [bloodTransactions, activeBank]);

  // Derived pool of DonorProfiles for exact 10 km -> 50 km auto-radius matching
  const effectiveMatchDonorPool = useMemo<DonorProfile[]>(() => {
    if (matchDonors && matchDonors.length > 0) return matchDonors;
    return availableDbDonors.map((d) => ({
      uid: d.docId,
      displayName: d.displayName,
      bloodGroup: d.bloodGroup,
      age: d.age,
      dateOfBirth: d.dateOfBirth,
      city: d.city,
      pincode: d.pincode,
      lat: d.lat,
      lng: d.lng,
      healthEligible: d.healthEligible,
      isAvailable: d.isAvailable,
      lastDonationDate: d.lastDonationDate,
      totalDonations: d.totalDonations,
      whatsappConsent: true,
      locationConsent: true,
    }));
  }, [matchDonors, availableDbDonors]);

  const selectedUrgentAlert = useMemo(
    () => activeAlerts.find((a) => a.id === urgentSourceAlertId) || null,
    [activeAlerts, urgentSourceAlertId]
  );

  const urgentHospitalContext = useMemo(() => {
    if (selectedUrgentAlert) {
      const mapsUrl = normalizeGoogleMapsUrl(
        selectedUrgentAlert.googleMapsUrl,
        selectedUrgentAlert.lat,
        selectedUrgentAlert.lng
      );
      return {
        bank:
          bloodBanks.find((b) => b.name === selectedUrgentAlert.hospitalName) ||
          activeBank ||
          bloodBanks[0] ||
          null,
        hospitalName: selectedUrgentAlert.hospitalName,
        hospitalAddress:
          selectedUrgentAlert.hospitalAddress ||
          `${selectedUrgentAlert.city} (${selectedUrgentAlert.pincode})`,
        city: selectedUrgentAlert.city,
        pincode: selectedUrgentAlert.pincode,
        lat: selectedUrgentAlert.lat,
        lng: selectedUrgentAlert.lng,
        emergencyPhone:
          selectedUrgentAlert.contactPhone ||
          activeBank?.contactPhone ||
          userAccount?.phone ||
          '+91 80 2670 1150',
        mapsUrl,
        directionsUrl: buildGoogleMapsDirectionsUrl(
          selectedUrgentAlert.lat,
          selectedUrgentAlert.lng
        ),
        bloodGroup: selectedUrgentAlert.bloodGroup,
        unitsNeeded: selectedUrgentAlert.unitsNeeded,
        urgency: selectedUrgentAlert.urgency,
      };
    }

    const fallbackBank = activeBank || bloodBanks[0] || null;
    const hospName = fallbackBank?.name || 'Bengaluru Emergency Blood Centre';
    const hospCity = fallbackBank?.city || userAccount?.city || 'Bengaluru';
    const hospPin = fallbackBank?.pincode || userAccount?.pincode || '560001';
    const coords = fallbackBank
      ? { lat: fallbackBank.lat, lng: fallbackBank.lng }
      : resolveCityCoordinates(hospCity);
    const hospAddress =
      fallbackBank?.address || `${hospCity} (${hospPin})`;
    const mapsUrl = normalizeGoogleMapsUrl('', coords.lat, coords.lng);

    return {
      bank: fallbackBank,
      hospitalName: hospName,
      hospitalAddress: hospAddress,
      city: hospCity,
      pincode: hospPin,
      lat: coords.lat,
      lng: coords.lng,
      emergencyPhone:
        fallbackBank?.contactPhone || userAccount?.phone || '+91 80 2670 1150',
      mapsUrl,
      directionsUrl: buildGoogleMapsDirectionsUrl(coords.lat, coords.lng),
      bloodGroup: urgentBloodGroup,
      unitsNeeded: clampInt(urgentUnits, 1, 50),
      urgency: 'critical' as const,
    };
  }, [
    selectedUrgentAlert,
    bloodBanks,
    activeBank,
    userAccount,
    urgentBloodGroup,
    urgentUnits,
  ]);

  const urgentAutoMatch = useMemo(
    () =>
      computeAutoRadiusMatches(
        effectiveMatchDonorPool,
        urgentHospitalContext.bloodGroup,
        urgentHospitalContext.lat,
        urgentHospitalContext.lng
      ),
    [
      effectiveMatchDonorPool,
      urgentHospitalContext.bloodGroup,
      urgentHospitalContext.lat,
      urgentHospitalContext.lng,
    ]
  );

  const urgentBroadcastMessage = useMemo(
    () =>
      buildHospitalAlertMessage({
        hospitalName: urgentHospitalContext.hospitalName,
        hospitalAddress: urgentHospitalContext.hospitalAddress,
        city: urgentHospitalContext.city,
        pincode: urgentHospitalContext.pincode,
        bloodGroup: urgentHospitalContext.bloodGroup,
        unitsNeeded: urgentHospitalContext.unitsNeeded,
        urgency: urgentHospitalContext.urgency,
        emergencyPhone: urgentHospitalContext.emergencyPhone,
        googleMapsUrl: urgentHospitalContext.mapsUrl,
        radiusKm: urgentAutoMatch.searchRadiusUsedKm,
      }),
    [urgentHospitalContext, urgentAutoMatch.searchRadiusUsedKm]
  );

  // Matching blood group customers across website (Donors + Recipients) for Hospital Members
  const isHospitalMember =
    userAccount?.role === 'hospital' || ownedBanks.length > 0 || isAdminUser;
  const hasHospitalAccountRole =
    userAccount?.role === 'hospital' || isAdminUser;

  const urgentCustomerDonors = useMemo(() => {
    const neededBg = urgentHospitalContext.bloodGroup;
    const compatSet = new Set(COMPATIBLE_DONORS[neededBg]);
    const hLat = urgentHospitalContext.lat;
    const hLng = urgentHospitalContext.lng;

    type MatchedCustomerDonor = {
      key: string;
      sourceCollection: 'donorRecords' | 'donors';
      docId: string;
      ownerUid: string;
      displayName: string;
      bloodGroup: BloodGroup;
      age?: number;
      dateOfBirth?: string;
      area?: string;
      city: string;
      pincode: string;
      distanceKm: number;
      exactMatch: boolean;
      canDonateNow: boolean;
      statusLabel: string;
      notes?: string;
      photoUrl?: string;
      whatsappConsent: boolean;
    };

    const list: MatchedCustomerDonor[] = [];
    const seenIds = new Set<string>();

    for (const r of donorRecords) {
      const exactMatch = r.bloodGroup === neededBg;
      if (!exactMatch && (!urgentIncludeCompatible || !compatSet.has(r.bloodGroup))) {
        continue;
      }
      seenIds.add(`donorRecords:${r.id}`);
      const resolvedAge = calculateAgeFromDob(r.dateOfBirth) ?? r.age;
      const ageOk = isDonorAgeEligible(r.age, r.dateOfBirth);
      const cooldown = computeCooldownStatus(r.lastDonationDate);
      const canDonateNow =
        ageOk && r.isAvailable && r.healthEligible && cooldown.isCooldownClear;
      const statusLabel = !ageOk
        ? `Under ${MIN_DONOR_AGE} yrs`
        : !cooldown.isCooldownClear
          ? `Cooldown (${cooldown.daysRemaining}d left)`
          : canDonateNow
            ? 'Available Now'
            : 'Unavailable';

      const distanceKm =
        Math.round(calculateDistanceKm(hLat, hLng, r.lat, r.lng) * 10) / 10;

      list.push({
        key: `donorRecords:${r.id}`,
        sourceCollection: 'donorRecords',
        docId: r.id,
        ownerUid: r.ownerUid,
        displayName: r.donorName,
        bloodGroup: r.bloodGroup,
        age: resolvedAge,
        dateOfBirth: r.dateOfBirth,
        area: r.area,
        city: r.city,
        pincode: r.pincode,
        distanceKm,
        exactMatch,
        canDonateNow,
        statusLabel,
        notes: r.notes,
        photoUrl: r.photoUrl,
        whatsappConsent: r.whatsappConsent ?? true,
      });
    }

    for (const d of availableDbDonors) {
      if (d.source !== 'self') continue;
      const exactMatch = d.bloodGroup === neededBg;
      if (!exactMatch && (!urgentIncludeCompatible || !compatSet.has(d.bloodGroup))) {
        continue;
      }
      if (seenIds.has(`donors:${d.docId}`)) continue;
      seenIds.add(`donors:${d.docId}`);

      const resolvedAge = calculateAgeFromDob(d.dateOfBirth) ?? d.age;
      const ageOk = isDonorAgeEligible(d.age, d.dateOfBirth);
      const cooldown = computeCooldownStatus(d.lastDonationDate);
      const canDonateNow =
        ageOk && d.isAvailable && d.healthEligible && cooldown.isCooldownClear;
      const statusLabel = !ageOk
        ? `Under ${MIN_DONOR_AGE} yrs`
        : canDonateNow
          ? 'Available Now'
          : 'Cooldown / Paused';
      const distanceKm =
        Math.round(calculateDistanceKm(hLat, hLng, d.lat, d.lng) * 10) / 10;

      list.push({
        key: `donors:${d.docId}`,
        sourceCollection: 'donors',
        docId: d.docId,
        ownerUid: d.ownerUid,
        displayName: d.displayName,
        bloodGroup: d.bloodGroup,
        age: resolvedAge,
        dateOfBirth: d.dateOfBirth,
        area: d.area,
        city: d.city,
        pincode: d.pincode,
        distanceKm,
        exactMatch,
        canDonateNow,
        statusLabel,
        notes: `${d.totalDonations} verified donation(s)`,
        photoUrl: d.photoUrl,
        whatsappConsent: true,
      });
    }

    return list.sort((a, b) => {
      if (a.exactMatch !== b.exactMatch) return a.exactMatch ? -1 : 1;
      if (a.canDonateNow !== b.canDonateNow) return a.canDonateNow ? -1 : 1;
      return a.distanceKm - b.distanceKm;
    });
  }, [
    donorRecords,
    availableDbDonors,
    urgentHospitalContext.bloodGroup,
    urgentHospitalContext.lat,
    urgentHospitalContext.lng,
    urgentIncludeCompatible,
  ]);

  const urgentCustomerRecipients = useMemo(() => {
    const neededBg = urgentHospitalContext.bloodGroup;
    const hLat = urgentHospitalContext.lat;
    const hLng = urgentHospitalContext.lng;

    return recipients
      .filter((r) => r.bloodGroup === neededBg && r.status !== 'fulfilled')
      .map((r) => ({
        record: r,
        distanceKm: calculateDistanceKm(hLat, hLng, r.lat, r.lng),
      }))
      .sort((a, b) => {
        const rank = (u: string) => (u === 'critical' ? 0 : u === 'urgent' ? 1 : 2);
        const diff = rank(a.record.urgency) - rank(b.record.urgency);
        if (diff !== 0) return diff;
        return a.distanceKm - b.distanceKm;
      });
  }, [recipients, urgentHospitalContext.bloodGroup, urgentHospitalContext.lat, urgentHospitalContext.lng]);

  // Bounded one-time contact lookup for matching blood-group customers (Hospital Members / Owners)
  useEffect(() => {
    if (!user) return;
    let cancelled = false;

    const toFetch: Array<{
      key: string;
      collectionName: 'donorRecords' | 'donors' | 'recipients';
      docId: string;
    }> = [];

    for (const d of urgentCustomerDonors.slice(0, 25)) {
      if (
        (hasHospitalAccountRole || d.ownerUid === user.uid) &&
        !fetchedCustomerKeysRef.current.has(d.key)
      ) {
        toFetch.push({
          key: d.key,
          collectionName: d.sourceCollection,
          docId: d.docId,
        });
      }
    }

    for (const item of urgentCustomerRecipients.slice(0, 25)) {
      const key = `recipients:${item.record.id}`;
      if (
        (hasHospitalAccountRole || item.record.ownerUid === user.uid) &&
        !fetchedCustomerKeysRef.current.has(key)
      ) {
        toFetch.push({
          key,
          collectionName: 'recipients',
          docId: item.record.id,
        });
      }
    }

    if (toFetch.length === 0) return;
    toFetch.forEach((t) => fetchedCustomerKeysRef.current.add(t.key));

    Promise.all(
      toFetch.map(async (item) => {
        try {
          const snap = await getDoc(
            doc(db, item.collectionName, item.docId, 'private', 'contact')
          );
          if (!snap.exists()) return null;
          if (item.collectionName === 'donors') {
            const data = snap.data() as DonorPrivateContact;
            return {
              key: item.key,
              info: {
                phone: data.phone,
                whatsappPhone: data.whatsappPhone || data.phone,
              },
            };
          }
          const data = snap.data() as EntryPrivateContact;
          return {
            key: item.key,
            info: {
              phone: data.phone,
              whatsappPhone: data.whatsappPhone || data.phone,
              contactName: data.contactName,
            },
          };
        } catch {
          return null;
        }
      })
    ).then((results) => {
      if (cancelled) return;
      const updates: Record<
        string,
        { phone: string; whatsappPhone?: string; contactName?: string }
      > = {};
      for (const r of results) {
        if (r && r.info.phone) {
          updates[r.key] = r.info;
        }
      }
      if (Object.keys(updates).length > 0) {
        setCustomerContacts((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [user, hasHospitalAccountRole, urgentCustomerDonors, urgentCustomerRecipients]);

  const handleBroadcastUrgentFromHospital = async () => {
    if (!user) {
      onSignIn();
      return;
    }

    const cleanHosp = clampStr(urgentHospitalContext.hospitalName, 100);
    const cleanCity = clampStr(urgentHospitalContext.city, 60);
    const cleanPin = clampStr(urgentHospitalContext.pincode, 12);
    const cleanAddress = clampStr(urgentHospitalContext.hospitalAddress, 180);
    const cleanPhone = clampStr(
      urgentTargetPhone.trim() || urgentHospitalContext.emergencyPhone,
      24
    );
    const cleanReq = clampStr(
      userAccount?.displayName || user.displayName || cleanHosp,
      80
    );
    const safeMapsUrl = normalizeGoogleMapsUrl(
      urgentHospitalContext.mapsUrl,
      urgentHospitalContext.lat,
      urgentHospitalContext.lng
    );

    if (cleanHosp.length < 2 || cleanCity.length < 2 || cleanPin.length < 4) {
      setActionError('Hospital name, city, and pincode are required to send an urgent alert.');
      return;
    }

    setUrgentDispatching(true);
    setActionError(null);
    setActionMessage(null);

    const matchedList = urgentAutoMatch.matchedDonors;
    const radiusUsed = urgentAutoMatch.searchRadiusUsedKm;
    const alertId =
      selectedUrgentAlert && (selectedUrgentAlert.creatorUid === user.uid || isAdminUser)
        ? selectedUrgentAlert.id
        : `alert_${Date.now()}_${user.uid.slice(0, 6)}`;
    const isUpdatingExisting =
      Boolean(selectedUrgentAlert) &&
      (selectedUrgentAlert?.creatorUid === user.uid || isAdminUser);

    try {
      if (isUpdatingExisting) {
        await updateDoc(doc(db, 'emergencyAlerts', alertId), {
          matchedDonorCount: matchedList.length,
          notifiedDonorCount: matchedList.length,
          searchRadiusUsedKm: radiusUsed,
          radiusKm: radiusUsed,
          hospitalAddress: cleanAddress,
          googleMapsUrl: safeMapsUrl,
          contactPhone: cleanPhone,
          trackingStage: matchedList.length > 0 ? 'donor_notified' : 'request_sent',
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'emergencyAlerts', alertId), {
          creatorUid: user.uid,
          creatorRole: 'hospital',
          requesterName: cleanReq,
          hospitalName: cleanHosp,
          hospitalAddress: cleanAddress,
          googleMapsUrl: safeMapsUrl,
          bloodGroup: urgentHospitalContext.bloodGroup,
          unitsNeeded: urgentHospitalContext.unitsNeeded,
          urgency: urgentHospitalContext.urgency,
          city: cleanCity,
          pincode: cleanPin,
          radiusKm: radiusUsed,
          searchRadiusUsedKm: radiusUsed,
          lat: urgentHospitalContext.lat,
          lng: urgentHospitalContext.lng,
          status: 'active',
          notes: `Dispatched from Hospital Console (${matchedList.length} matched website donors within ${radiusUsed} km).`,
          matchedDonorCount: matchedList.length,
          notifiedDonorCount: matchedList.length,
          contactPhone: cleanPhone,
          trackingStage: matchedList.length > 0 ? 'donor_notified' : 'request_sent',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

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
            // Skip duplicate response rows
          })
        )
      );

      let apiConfigured = false;
      let sentCount = 0;
      const resultStatuses = new globalThis.Map<string, string>();

      try {
        const idToken = await user.getIdToken();
        const waResp = await fetch('/api/whatsapp/dispatch', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({
            alertId,
            bloodGroup: urgentHospitalContext.bloodGroup,
            hospitalName: cleanHosp,
            hospitalAddress: cleanAddress,
            emergencyPhone: cleanPhone,
            googleMapsUrl: safeMapsUrl,
            lat: urgentHospitalContext.lat,
            lng: urgentHospitalContext.lng,
            city: cleanCity,
            urgency: urgentHospitalContext.urgency,
            unitsNeeded: urgentHospitalContext.unitsNeeded,
            radiusKm: radiusUsed,
            recipients: notifyBatch.map((item) => {
              const contactMatch =
                customerContacts[`donors:${item.donor.uid}`] ||
                customerContacts[`donorRecords:${item.donor.uid}`];
              return {
                donorUid: item.donor.uid,
                donorName: item.donor.displayName,
                phone: contactMatch?.whatsappPhone || contactMatch?.phone || cleanPhone,
                consentGranted: item.donor.whatsappConsent === true,
                distanceKm: item.distanceKm,
              };
            }),
          }),
        });
        if (waResp.ok) {
          const parsed = (await waResp.json()) as {
            configured?: boolean;
            sentCount?: number;
            results?: Array<{ donorUid: string; status: string }>;
          };
          apiConfigured = Boolean(parsed.configured);
          sentCount = parsed.sentCount ?? 0;
          if (Array.isArray(parsed.results)) {
            for (const r of parsed.results) {
              resultStatuses.set(r.donorUid, r.status);
            }
          }
        }
      } catch {
        // Fallback to instant browser/WhatsApp/SMS channels
      }

      const deliveryMode: WhatsAppAlertLog['deliveryMode'] = apiConfigured
        ? 'whatsapp_business_cloud_api'
        : 'consent_fallback';

      await Promise.all(
        notifyBatch.map((item, idx) => {
          const status = resultStatuses.get(item.donor.uid);
          const deliveryStatus: WhatsAppAlertLog['deliveryStatus'] =
            status === 'sent'
              ? 'sent'
              : status === 'skipped_no_consent' || !item.donor.whatsappConsent
                ? 'skipped_no_consent'
                : status === 'failed'
                  ? 'failed'
                  : 'queued_fallback';
          const logId = `wa_hosp_${idx}_${item.donor.uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 42)}`;
          return setDoc(doc(db, 'emergencyAlerts', alertId, 'whatsappLogs', logId), {
            alertId,
            alertCreatorUid: user.uid,
            donorUid: item.donor.uid,
            donorName: clampStr(item.donor.displayName, 80),
            bloodGroup: urgentHospitalContext.bloodGroup,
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

      onNotifyEmergency?.({
        title: `Urgent ${urgentHospitalContext.bloodGroup} Alert · ${cleanHosp}`,
        message: urgentBroadcastMessage,
        phone: urgentTargetPhone.trim() || undefined,
      });

      setActionMessage(
        `Emergency ${urgentHospitalContext.bloodGroup} alert dispatched for ${matchedList.length} website donor(s) within ${radiusUsed} km of ${cleanHosp} with Hospital Google Maps location${apiConfigured ? ` (${sentCount} delivered via WhatsApp Business API)` : ' (WhatsApp, Normal SMS & Web alert ready)'}.`
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, `emergencyAlerts/${alertId}`);
      } catch (wrapped) {
        setActionError(
          wrapped instanceof Error ? wrapped.message : 'Unable to send emergency donor alert.'
        );
      }
    } finally {
      setUrgentDispatching(false);
    }
  };

  const handleCopyUrgentAlert = async () => {
    try {
      await navigator.clipboard.writeText(urgentBroadcastMessage);
      setUrgentCopied(true);
      setTimeout(() => setUrgentCopied(false), 2000);
    } catch {
      setActionMessage(urgentBroadcastMessage);
    }
  };

  if (!user) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-xl mx-auto">
        <Building2 className="w-8 h-8 text-rose-700 mx-auto mb-3" />
        <h1 className="text-xl font-bold text-slate-900">Hospital & Blood Bank Console</h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign in with your hospital administrator account to manage live unit inventory, collect blood from available donors, and dispatch emergency units to patients.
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

  const pendingDonations = hospitalDonations.filter((d) => d.status === 'pending');
  const completedDonations = hospitalDonations.filter((d) => d.status !== 'pending');

  return (
    <div className="space-y-8">
      <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--page-border)]">
        <div>
          <p className="text-xs font-medium text-[var(--page-accent)] mb-2">
            Hospital & Blood Bank Operations
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--page-text)]">
            Hospital blood intake & emergency patient dispatch
          </h1>
          <p className="mt-2 text-sm text-[var(--page-muted)] max-w-2xl">
            Manage registered hospitals, collect blood from available database donors, and issue emergency blood units to patients in critical need.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {missingPresetHospitals.length > 0 && (
            <button
              type="button"
              onClick={handleLoadPartnerHospitals}
              disabled={seedingBanks}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-medium text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {seedingBanks
                ? 'Adding Hospitals...'
                : `Add ${missingPresetHospitals.length} Partner Hospitals`}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowRegisterForm((v) => !v)}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {showRegisterForm ? 'Close Form' : 'Register New Hospital'}
          </button>
        </div>
      </section>

      {actionMessage && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 text-xs sm:text-sm text-emerald-900">
          {actionMessage}
        </div>
      )}

      {actionError && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 text-xs sm:text-sm text-rose-800">
          {actionError}
        </div>
      )}

      {showRegisterForm && (
        <section className="bg-white border border-slate-200 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900 mb-4">
            Register New Hospital / Blood Bank
          </h2>
          <form onSubmit={handleRegisterBank} className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Hospital / Blood Bank Name
              </label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. City General Blood Centre"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                License / Registration ID
              </label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={40}
                value={licenseNumber}
                onChange={(e) => setLicenseNumber(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Reception Phone
              </label>
              <input
                type="text"
                required
                minLength={5}
                maxLength={24}
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
              />
            </div>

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

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Initial Units Per Blood Group
              </label>
              <input
                type="number"
                min={0}
                max={500}
                value={initialUnitsPerGroup}
                onChange={(e) => setInitialUnitsPerGroup(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Street Address
              </label>
              <input
                type="text"
                required
                minLength={4}
                maxLength={160}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder="Street, area, landmark"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            {bankError && (
              <p className="md:col-span-3 text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
                {bankError}
              </p>
            )}

            <div className="md:col-span-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRegisterForm(false)}
                className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingBank}
                className="px-4 py-2 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
              >
                {savingBank ? 'Registering...' : 'Save Hospital'}
              </button>
            </div>
          </form>
        </section>
      )}

      {/* Urgent Blood Group Customers Lookup + WhatsApp, Normal Message & Hospital Location */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 bg-rose-50/50 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Radio className="w-4 h-4 text-rose-700 shrink-0" />
              <h2 className="text-base sm:text-lg font-bold tracking-tight text-slate-900">
                Urgent Blood Group Alert · Matching Customer Details for Hospital Members
              </h2>
            </div>
            <p className="text-xs text-slate-600">
              {urgentHospitalContext.hospitalName} · {urgentHospitalContext.hospitalAddress} ·{' '}
              <span className="font-mono">
                {urgentHospitalContext.lat.toFixed(4)}, {urgentHospitalContext.lng.toFixed(4)}
              </span>{' '}
              · Auto-radius:{' '}
              <span className="font-semibold text-rose-800">
                {urgentAutoMatch.searchRadiusUsedKm} km
                {urgentAutoMatch.expandedTo50Km ? ' (Expanded 10 -> 50 km)' : ''}
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {activeAlerts.length > 0 && (
              <select
                value={urgentSourceAlertId}
                onChange={(e) => setUrgentSourceAlertId(e.target.value)}
                aria-label="Select urgent alert or custom blood group"
                className="px-3 py-2 text-xs font-medium border border-slate-200 rounded-lg bg-white max-w-[210px]"
              >
                <option value="custom">Custom Urgent Blood Group</option>
                {activeAlerts.map((a) => (
                  <option key={a.id} value={a.id}>
                    Alert: {a.bloodGroup} · {a.hospitalName}
                  </option>
                ))}
              </select>
            )}

            {urgentSourceAlertId === 'custom' && (
              <select
                value={urgentUnits}
                onChange={(e) => setUrgentUnits(Number(e.target.value))}
                aria-label="Units needed"
                className="px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg bg-white"
              >
                {[1, 2, 3, 4, 5, 6].map((u) => (
                  <option key={u} value={u}>
                    {u} unit{u > 1 ? 's' : ''}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              disabled={urgentDispatching}
              onClick={handleBroadcastUrgentFromHospital}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              {urgentDispatching
                ? 'Sending Alert...'
                : `Send Emergency Alert (${urgentAutoMatch.matchedDonors.length})`}
            </button>

            {onOpenUrgentAlerts && (
              <button
                type="button"
                onClick={() =>
                  onOpenUrgentAlerts(
                    urgentHospitalContext.bank || undefined,
                    urgentHospitalContext.bloodGroup
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Live Tracker
              </button>
            )}
          </div>
        </div>

        {/* 1-Click Urgent Blood Group Selector Bar */}
        <div className="px-6 py-3.5 bg-white border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-700 mr-1.5">
              Urgent Blood Group Needed:
            </span>
            {BLOOD_GROUPS.map((bg) => {
              const isSelected = urgentHospitalContext.bloodGroup === bg;
              const matchCount =
                donorRecords.filter((d) => d.bloodGroup === bg).length +
                availableDbDonors.filter(
                  (d) => d.source === 'self' && d.bloodGroup === bg
                ).length +
                recipients.filter((r) => r.bloodGroup === bg && r.status !== 'fulfilled')
                  .length;

              return (
                <button
                  key={bg}
                  type="button"
                  onClick={() => {
                    setUrgentSourceAlertId('custom');
                    setUrgentBloodGroup(bg);
                  }}
                  className={`px-3 py-1.5 text-xs font-mono font-semibold rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                    isSelected
                      ? 'bg-rose-700 text-white border-rose-700'
                      : 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-rose-50 hover:border-rose-200'
                  }`}
                >
                  {bg}
                  <span
                    className={`ml-1.5 text-[11px] font-sans font-normal ${
                      isSelected ? 'text-rose-100' : 'text-slate-500'
                    }`}
                  >
                    ({matchCount})
                  </span>
                </button>
              );
            })}
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer shrink-0">
            <input
              type="checkbox"
              checked={urgentIncludeCompatible}
              onChange={(e) => setUrgentIncludeCompatible(e.target.checked)}
              className="w-4 h-4 accent-rose-700 rounded"
            />
            <span>
              Include compatible donor groups (
              {COMPATIBLE_DONORS[urgentHospitalContext.bloodGroup].join(', ')})
            </span>
          </label>
        </div>

        {/* Full-Width Dispatch Message + Multi-Channel Action Bar */}
        <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="text-xs font-medium text-slate-700">
              Auto-composed Alert with Hospital Name, Full Address, Helpline & Google Maps Pin:
            </p>
            <p className="text-xs text-slate-700 bg-white border border-slate-200 rounded-lg px-3 py-2 leading-relaxed">
              {urgentBroadcastMessage}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row items-stretch sm:items-center gap-2 shrink-0">
            <input
              type="tel"
              maxLength={24}
              value={urgentTargetPhone}
              onChange={(e) => setUrgentTargetPhone(e.target.value)}
              placeholder="Optional target mobile (+91...)"
              aria-label="Optional recipient mobile for direct WhatsApp or SMS"
              className="px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg bg-white w-full sm:w-52"
            />
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={buildWhatsAppUrl(urgentTargetPhone || null, urgentBroadcastMessage)}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  const smsPhone = urgentTargetPhone.trim() || urgentHospitalContext.emergencyPhone;
                  triggerSmsDispatch(smsPhone, urgentBroadcastMessage);
                  onNotifyEmergency?.({
                    title: `Urgent ${urgentHospitalContext.bloodGroup} Alert · ${urgentHospitalContext.hospitalName}`,
                    message: urgentBroadcastMessage,
                    phone: smsPhone,
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                WhatsApp + Location + SMS
              </a>
              <a
                href={buildSmsUrl(urgentTargetPhone || null, urgentBroadcastMessage)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-900 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg whitespace-nowrap"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Normal SMS + Location
              </a>
              <a
                href={urgentHospitalContext.directionsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-800 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg whitespace-nowrap"
              >
                <Navigation className="w-3.5 h-3.5" />
                Hospital Map
              </a>
              <button
                type="button"
                onClick={handleCopyUrgentAlert}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                {urgentCopied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        </div>

        {/* Hospital Members Notice if account role isn't hospital yet */}
        {!hasHospitalAccountRole && (
          <div className="px-6 py-3 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900">
            <span>
              Switch your workspace role to <strong>Hospital</strong> to display customer contact phone numbers for all registered {urgentHospitalContext.bloodGroup} donors and recipients across the site.
            </span>
            {onOpenAccountModal && (
              <button
                type="button"
                onClick={onOpenAccountModal}
                className="px-3 py-1.5 font-semibold text-white bg-amber-800 hover:bg-amber-900 rounded-lg whitespace-nowrap cursor-pointer"
              >
                Activate Hospital Member Role
              </button>
            )}
          </div>
        )}

        {/* Matching Blood Group Customers List (Donors + Recipients) for Hospital Members */}
        <div className="px-6 py-4 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-rose-700" />
              <p className="text-xs sm:text-sm font-semibold text-slate-900">
                Matching <span className="font-mono text-rose-700">{urgentHospitalContext.bloodGroup}</span> Customer Details{' '}
                <span className="text-slate-500 font-normal">
                  ({isHospitalMember ? 'Hospital Member View' : 'Hospital Directory View'})
                </span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setCustomerTab('donors')}
                  className={`px-3 py-1 text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer ${
                    customerTab === 'donors'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Matching Donors ({urgentCustomerDonors.length})
                </button>
                <button
                  type="button"
                  onClick={() => setCustomerTab('recipients')}
                  className={`px-3 py-1 text-xs font-semibold rounded-md whitespace-nowrap cursor-pointer ${
                    customerTab === 'recipients'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Matching Patients / Recipients ({urgentCustomerRecipients.length})
                </button>
              </div>
              <span className="text-xs text-slate-500">
                Helpline: <span className="font-mono">{urgentHospitalContext.emergencyPhone}</span>
              </span>
            </div>
          </div>

          {customerTab === 'donors' ? (
            urgentCustomerDonors.length === 0 ? (
              <div className="py-5 px-4 bg-slate-50 rounded-lg border border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <p className="text-xs text-slate-600">
                  No registered donors with blood group {urgentHospitalContext.bloodGroup} found yet. Toggle "Include compatible donor groups" above or broadcast WhatsApp / SMS alert with hospital location.
                </p>
                <a
                  href={urgentHospitalContext.mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-800 bg-white border border-slate-200 rounded-lg whitespace-nowrap shrink-0"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  Open Hospital Location
                </a>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {urgentCustomerDonors.slice(0, 20).map((donor) => {
                  const contact = customerContacts[donor.key];
                  const smsTargetPhone = contact?.phone || urgentTargetPhone || null;
                  const waTargetPhone =
                    contact?.whatsappPhone || contact?.phone || urgentTargetPhone || null;
                  const perDonorMessage = `${buildHospitalAlertMessage({
                    hospitalName: urgentHospitalContext.hospitalName,
                    hospitalAddress: urgentHospitalContext.hospitalAddress,
                    city: urgentHospitalContext.city,
                    pincode: urgentHospitalContext.pincode,
                    bloodGroup: urgentHospitalContext.bloodGroup,
                    unitsNeeded: urgentHospitalContext.unitsNeeded,
                    urgency: urgentHospitalContext.urgency,
                    emergencyPhone: urgentHospitalContext.emergencyPhone,
                    googleMapsUrl: urgentHospitalContext.mapsUrl,
                    radiusKm: urgentAutoMatch.searchRadiusUsedKm,
                  })} Dear ${donor.displayName} (${donor.bloodGroup}), you are ${donor.distanceKm} km from ${urgentHospitalContext.hospitalName}. Please reply to confirm.`;

                  return (
                    <div
                      key={donor.key}
                      className="px-4 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white hover:bg-slate-50/70"
                    >
                      <div className="min-w-0 flex items-start gap-3">
                        {donor.photoUrl && isSafeMediaUrl(donor.photoUrl) ? (
                          <img
                            src={donor.photoUrl}
                            alt={donor.displayName}
                            referrerPolicy="no-referrer"
                            className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0 mt-0.5"
                          />
                        ) : (
                          <div className="w-10 h-10 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center text-xs font-bold text-rose-700 shrink-0 mt-0.5">
                            {donor.displayName.charAt(0).toUpperCase() || 'D'}
                          </div>
                        )}
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono font-bold text-rose-700">
                              {donor.bloodGroup}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="font-semibold text-slate-900">
                              {donor.displayName}
                            </span>
                            {(donor.dateOfBirth || donor.age !== undefined) && (
                              <>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                <span className="text-slate-600">
                                  {donor.dateOfBirth ? `DOB ${donor.dateOfBirth} · ` : ''}
                                  {donor.age !== undefined ? `Age ${donor.age} yrs` : ''}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span
                              className={`font-medium ${
                                donor.canDonateNow ? 'text-emerald-700' : 'text-amber-700'
                              }`}
                            >
                              {donor.statusLabel}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="font-mono tabular-nums text-slate-600">
                              {donor.distanceKm} km away
                            </span>
                          </div>
                          <p className="text-xs text-slate-600">
                            {donor.area ? `${donor.area}, ` : ''}
                            {donor.city} ({donor.pincode})
                            {donor.notes ? ` · ${donor.notes}` : ''}
                          </p>
                          {contact?.phone ? (
                            <div className="flex flex-wrap items-center gap-3 text-xs font-mono font-semibold text-slate-900">
                              <span className="inline-flex items-center gap-1">
                                <Phone className="w-3.5 h-3.5 text-rose-700" />
                                <a href={`tel:${contact.phone}`} className="hover:underline">
                                  Mob: {contact.phone}
                                </a>
                              </span>
                              <span className="inline-flex items-center gap-1 text-emerald-800">
                                <MessageCircle className="w-3.5 h-3.5 text-emerald-700" />
                                WA: {contact.whatsappPhone || contact.phone}
                              </span>
                            </div>
                          ) : (
                            <p className="text-[11px] text-slate-500">
                              {hasHospitalAccountRole
                                ? 'Phone contact unavailable on file'
                                : 'Activate Hospital role to view customer phone'}
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {contact?.phone && (
                          <a
                            href={`tel:${contact.phone}`}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
                          >
                            <Phone className="w-3.5 h-3.5 text-rose-700" />
                            Call
                          </a>
                        )}
                        <a
                          href={buildWhatsAppUrl(waTargetPhone, perDonorMessage)}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            triggerSmsDispatch(smsTargetPhone, perDonorMessage);
                            onNotifyEmergency?.({
                              title: `Urgent ${urgentHospitalContext.bloodGroup} · ${donor.displayName}`,
                              message: perDonorMessage,
                              phone: smsTargetPhone || waTargetPhone || undefined,
                            });
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          WhatsApp + Location + SMS
                        </a>
                        <a
                          href={buildSmsUrl(smsTargetPhone, perDonorMessage)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          Normal SMS
                        </a>
                        <a
                          href={urgentHospitalContext.mapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-rose-800 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg whitespace-nowrap"
                        >
                          <MapPin className="w-3.5 h-3.5" />
                          Send Location
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : urgentCustomerRecipients.length === 0 ? (
            <div className="py-5 px-4 bg-slate-50 rounded-lg border border-slate-100 text-xs text-slate-600">
              No active patients/recipients currently requesting {urgentHospitalContext.bloodGroup} on the website.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {urgentCustomerRecipients.slice(0, 20).map(({ record: rec, distanceKm }) => {
                const contact = customerContacts[`recipients:${rec.id}`];
                const smsTargetPhone = contact?.phone || urgentTargetPhone || null;
                const waTargetPhone =
                  contact?.whatsappPhone || contact?.phone || urgentTargetPhone || null;
                const patientMsg = `Hospital Update from ${urgentHospitalContext.hospitalName}: Regarding ${rec.bloodGroup} (${rec.unitsRequired} unit(s)) for ${rec.recipientName}. Hospital Location: ${urgentHospitalContext.mapsUrl} | Helpline: ${urgentHospitalContext.emergencyPhone}`;

                return (
                  <div
                    key={rec.id}
                    className="px-4 py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-white hover:bg-slate-50/70"
                  >
                    <div className="min-w-0 flex items-start gap-3">
                      {rec.photoUrl && isSafeMediaUrl(rec.photoUrl) ? (
                        <img
                          src={rec.photoUrl}
                          alt={rec.recipientName}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0 mt-0.5"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center text-xs font-bold text-rose-700 shrink-0 mt-0.5">
                          {rec.recipientName.charAt(0).toUpperCase() || 'R'}
                        </div>
                      )}
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-bold text-rose-700">
                            {rec.bloodGroup}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-semibold text-slate-900">
                            {rec.recipientName}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="text-slate-600">
                            {rec.dateOfBirth ? `DOB ${rec.dateOfBirth} · ` : ''}
                            Age {calculateAgeFromDob(rec.dateOfBirth) ?? rec.age} yrs
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-mono text-slate-700">
                            {rec.unitsRequired} unit{rec.unitsRequired > 1 ? 's' : ''}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span
                            className={`font-semibold capitalize ${
                              rec.urgency === 'critical' ? 'text-rose-700' : 'text-amber-700'
                            }`}
                          >
                            {rec.urgency} ({rec.status})
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-mono tabular-nums text-slate-600">
                            {distanceKm} km away
                          </span>
                        </div>
                        <p className="text-xs text-slate-600">
                          {rec.hospitalName} · {rec.area}, {rec.city} ({rec.pincode})
                          {rec.notes ? ` · ${rec.notes}` : ''}
                        </p>
                        {contact?.phone ? (
                          <div className="flex flex-wrap items-center gap-3 text-xs font-mono font-semibold text-slate-900">
                            <span className="inline-flex items-center gap-1">
                              <Phone className="w-3.5 h-3.5 text-rose-700" />
                              <span>
                                {contact.contactName ? `${contact.contactName} · ` : ''}
                                <a href={`tel:${contact.phone}`} className="hover:underline">
                                  Mob: {contact.phone}
                                </a>
                              </span>
                            </span>
                            <span className="inline-flex items-center gap-1 text-emerald-800">
                              <MessageCircle className="w-3.5 h-3.5 text-emerald-700" />
                              WA: {contact.whatsappPhone || contact.phone}
                            </span>
                          </div>
                        ) : (
                          <p className="text-[11px] text-slate-500">
                            {hasHospitalAccountRole
                              ? 'Attendant phone unavailable on file'
                              : 'Activate Hospital role to view attendant phone'}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {contact?.phone && (
                        <a
                          href={`tel:${contact.phone}`}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
                        >
                          <Phone className="w-3.5 h-3.5 text-rose-700" />
                          Call
                        </a>
                      )}
                      <a
                        href={buildWhatsAppUrl(waTargetPhone, patientMsg)}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => {
                          triggerSmsDispatch(smsTargetPhone, patientMsg);
                          onNotifyEmergency?.({
                            title: `Patient Alert · ${rec.recipientName} (${rec.bloodGroup})`,
                            message: patientMsg,
                            phone: smsTargetPhone || waTargetPhone || undefined,
                          });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        WhatsApp + Location + SMS
                      </a>
                      <a
                        href={buildSmsUrl(smsTargetPhone, patientMsg)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap"
                      >
                        <MessageSquare className="w-3.5 h-3.5" />
                        Normal SMS
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {ownedBanks.length === 0 ? (
        <section className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            No hospitals managed by your account yet
          </h2>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Add our 10 regional partner hospitals with one click or register a new hospital above to take blood from donors and dispatch emergency units to patients.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {missingPresetHospitals.length > 0 && (
              <button
                type="button"
                onClick={handleLoadPartnerHospitals}
                disabled={seedingBanks}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                {seedingBanks
                  ? 'Adding Hospitals...'
                  : `Add ${missingPresetHospitals.length} Partner Hospitals`}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowRegisterForm(true)}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Register Custom Hospital
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Facility Selector + Live Inventory Editor */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Live Unit Inventory Manager ({ownedBanks.length} Hospital{ownedBanks.length > 1 ? 's' : ''})
                </h2>
                {activeBank && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    {activeBank.licenseNumber} · {activeBank.city} ({activeBank.pincode}) · {activeBank.contactPhone}
                  </p>
                )}
              </div>

              <select
                value={activeBank?.id || ''}
                onChange={(e) => setSelectedBankId(e.target.value)}
                aria-label="Select hospital facility"
                className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
              >
                {ownedBanks.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.city})
                  </option>
                ))}
              </select>
            </div>

            {activeBank && (
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
                {BLOOD_GROUPS.map((bg) => {
                  const units = activeBank.inventory[bg] ?? 0;
                  return (
                    <div
                      key={bg}
                      className="border border-slate-200 rounded-xl p-3 flex flex-col items-center justify-between gap-2 bg-slate-50/50"
                    >
                      <span className="font-mono font-semibold text-sm text-rose-800">
                        {bg}
                      </span>
                      <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                        {units}
                      </span>
                      <div className="flex items-center gap-1.5 w-full">
                        <button
                          type="button"
                          onClick={() => handleAdjustUnit(activeBank, bg, -1)}
                          aria-label={`Decrease ${bg} stock`}
                          className="flex-1 py-1.5 flex items-center justify-center bg-white hover:bg-slate-100 border border-slate-200 rounded-md text-slate-700 cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAdjustUnit(activeBank, bg, 1)}
                          aria-label={`Increase ${bg} stock`}
                          className="flex-1 py-1.5 flex items-center justify-center bg-white hover:bg-slate-100 border border-slate-200 rounded-md text-slate-700 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Core Dual Workflow: Take Blood vs Give to Emergency Patient */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* LEFT: HOSPITAL TAKES BLOOD */}
            <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <ArrowDownLeft className="w-4 h-4 text-emerald-700" />
                  <h2 className="text-base font-semibold text-slate-900">
                    Take Blood Into Hospital Stock
                  </h2>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setIntakeTab('db_donors')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                      intakeTab === 'db_donors'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    DB Donors ({availableDbDonors.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setIntakeTab('pending')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                      intakeTab === 'pending'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Claims ({pendingDonations.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setIntakeTab('walk_in')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                      intakeTab === 'walk_in'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Walk-In
                  </button>
                </div>
              </div>

              {intakeTab === 'db_donors' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-slate-500">
                      Available, cooldown-cleared donors ready to donate to {activeBank?.name}
                    </p>
                    <select
                      value={donorFilterBg}
                      onChange={(e) => setDonorFilterBg(e.target.value as BloodGroup | 'ALL')}
                      className="px-2.5 py-1 text-xs font-mono border border-slate-200 rounded-md bg-white"
                    >
                      <option value="ALL">All Groups</option>
                      {BLOOD_GROUPS.map((bg) => (
                        <option key={bg} value={bg}>
                          {bg}
                        </option>
                      ))}
                    </select>
                  </div>

                  {filteredDbDonors.length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      No available database donors match this filter. Register donors in Donors & Recipients or Certificates & Donor Profile.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {filteredDbDonors.map((donor) => {
                        const units = intakeUnitsMap[donor.key] ?? 1;
                        return (
                          <div
                            key={donor.key}
                            className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                          >
                            <div className="min-w-0 flex items-center gap-3">
                              {donor.photoUrl && isSafeMediaUrl(donor.photoUrl) ? (
                                <img
                                  src={donor.photoUrl}
                                  alt={donor.displayName}
                                  referrerPolicy="no-referrer"
                                  className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
                                />
                              ) : (
                                <div className="w-9 h-9 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center text-xs font-bold text-rose-700 shrink-0">
                                  {donor.displayName.charAt(0).toUpperCase() || 'D'}
                                </div>
                              )}
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 text-xs">
                                  <span className="font-mono font-semibold text-rose-700">
                                    {donor.bloodGroup}
                                  </span>
                                  <span aria-hidden="true" className="text-slate-300">
                                    ·
                                  </span>
                                  <span className="text-emerald-700 font-medium">Available</span>
                                </div>
                                <p className="text-sm font-semibold text-slate-900 truncate">
                                  {donor.displayName}
                                </p>
                                <p className="text-xs text-slate-500">
                                  {donor.area ? `${donor.area}, ` : ''}{donor.city} · {donor.pincode}
                                </p>
                              </div>
                            </div>

                            <div className="flex items-center gap-2 shrink-0">
                              <select
                                value={units}
                                onChange={(e) =>
                                  setIntakeUnitsMap((prev) => ({
                                    ...prev,
                                    [donor.key]: Number(e.target.value),
                                  }))
                                }
                                aria-label="Units to collect"
                                className="px-2 py-1.5 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                              >
                                <option value={1}>1 unit</option>
                                <option value={2}>2 units</option>
                              </select>
                              <button
                                type="button"
                                disabled={busyDonorKey === donor.key}
                                onClick={() => handleTakeBloodFromDbDonor(donor)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg whitespace-nowrap cursor-pointer"
                              >
                                <Droplets className="w-3.5 h-3.5" />
                                {busyDonorKey === donor.key ? 'Collecting...' : 'Take Blood'}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {intakeTab === 'pending' && (
                <div className="space-y-3">
                  {pendingDonations.length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      No pending donor claims waiting for approval.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {pendingDonations.map((don) => (
                        <div
                          key={don.id}
                          className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              {don.donorName} ·{' '}
                              <span className="font-mono text-rose-700">{don.bloodGroup}</span>
                            </p>
                            <p className="text-xs text-slate-500 mt-0.5">
                              {don.hospitalName} · {don.units} unit(s) · {don.donationDate}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleVerifyDonation(don, 'verified')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg whitespace-nowrap cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              Accept & Verify
                            </button>
                            <button
                              type="button"
                              onClick={() => handleVerifyDonation(don, 'rejected')}
                              className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                              Reject
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {intakeTab === 'walk_in' && (
                <form onSubmit={handleDirectVerifySubmit} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Walk-In Donor Name
                    </label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={80}
                      value={walkInDonorName}
                      onChange={(e) => setWalkInDonorName(e.target.value)}
                      placeholder={user.displayName || 'Full donor name'}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Donor Account UID (optional, defaults to your UID)
                    </label>
                    <input
                      type="text"
                      maxLength={128}
                      value={walkInDonorUid}
                      onChange={(e) => setWalkInDonorUid(e.target.value)}
                      placeholder={user.uid}
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                    />
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Blood Group
                      </label>
                      <select
                        value={walkInBloodGroup}
                        onChange={(e) => setWalkInBloodGroup(e.target.value as BloodGroup)}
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
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Units
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={4}
                        value={walkInUnits}
                        onChange={(e) => setWalkInUnits(Number(e.target.value))}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Date
                      </label>
                      <input
                        type="date"
                        required
                        value={walkInDate}
                        onChange={(e) => setWalkInDate(e.target.value)}
                        className="w-full px-2.5 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={issuingCert || !activeBank}
                    className="w-full px-4 py-2.5 text-sm font-medium text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 rounded-lg cursor-pointer"
                  >
                    {issuingCert ? 'Recording Intake...' : 'Collect Blood & Issue Certificate'}
                  </button>
                </form>
              )}
            </section>

            {/* RIGHT: HOSPITAL GIVES BLOOD TO EMERGENCY PATIENTS */}
            <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <ArrowUpRight className="w-4 h-4 text-rose-700" />
                  <h2 className="text-base font-semibold text-slate-900">
                    Give Blood to Emergency Patient
                  </h2>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setDispatchTab('queue')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                      dispatchTab === 'queue'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Emergency Queue ({emergencyQueue.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setDispatchTab('direct')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                      dispatchTab === 'direct'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Direct Patient Issue
                  </button>
                </div>
              </div>

              {dispatchTab === 'queue' ? (
                emergencyQueue.length === 0 ? (
                  <p className="text-xs text-slate-500 py-6 text-center">
                    No active emergency recipients or urgent broadcasts right now. Use Direct Patient Issue to dispatch blood immediately to an emergency patient.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {emergencyQueue.map((entry) => {
                      const compat = COMPATIBLE_DONORS[entry.bloodGroup];
                      const inStockOptions = compat.filter(
                        (g) => (activeBank?.inventory[g] ?? 0) > 0
                      );
                      const chosenBg =
                        dispatchSelectionBg[entry.key] ||
                        (inStockOptions.includes(entry.bloodGroup)
                          ? entry.bloodGroup
                          : inStockOptions[0] || entry.bloodGroup);
                      const chosenStock = activeBank?.inventory[chosenBg] ?? 0;

                      return (
                        <div key={entry.key} className="py-3.5 space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 text-xs">
                                <span
                                  className={`font-semibold capitalize ${
                                    entry.urgency === 'critical'
                                      ? 'text-rose-700'
                                      : 'text-amber-700'
                                  }`}
                                >
                                  {entry.urgency}
                                </span>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                <span className="font-mono text-slate-600">
                                  Needs {entry.bloodGroup} ({entry.units} unit{entry.units > 1 ? 's' : ''})
                                </span>
                              </div>
                              <p className="text-sm font-semibold text-slate-900 truncate">
                                {entry.title}
                              </p>
                              <p className="text-xs text-slate-500 truncate">{entry.subtitle}</p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex items-center gap-2">
                              <span className="text-slate-500">Issue from stock:</span>
                              <select
                                value={chosenBg}
                                onChange={(e) =>
                                  setDispatchSelectionBg((prev) => ({
                                    ...prev,
                                    [entry.key]: e.target.value as BloodGroup,
                                  }))
                                }
                                className="px-2 py-1 text-xs font-mono border border-slate-200 rounded bg-white"
                              >
                                {compat.map((bg) => (
                                  <option key={bg} value={bg}>
                                    {bg} ({activeBank?.inventory[bg] ?? 0} avail)
                                  </option>
                                ))}
                              </select>
                            </div>

                            <button
                              type="button"
                              disabled={chosenStock <= 0 || busyDispatchId === entry.key}
                              onClick={() =>
                                handleGiveBloodToEmergencyQueue(
                                  entry.kind === 'recipient'
                                    ? { kind: 'recipient', data: entry.data }
                                    : { kind: 'alert', data: entry.data }
                                )
                              }
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:bg-slate-300 rounded-lg whitespace-nowrap cursor-pointer"
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              {busyDispatchId === entry.key
                                ? 'Issuing...'
                                : chosenStock <= 0
                                  ? 'Out of Stock'
                                  : `Give ${Math.min(chosenStock, entry.units)} Unit(s)`}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <form onSubmit={handleDirectEmergencyDispatch} className="space-y-3.5">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Emergency Patient Full Name
                    </label>
                    <input
                      type="text"
                      required
                      minLength={2}
                      maxLength={80}
                      value={emgPatientName}
                      onChange={(e) => setEmgPatientName(e.target.value)}
                      placeholder="e.g. Suresh Babu (Emergency Trauma Ward)"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Blood Group to Issue
                      </label>
                      <select
                        value={emgBloodGroup}
                        onChange={(e) => setEmgBloodGroup(e.target.value as BloodGroup)}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg bg-white"
                      >
                        {BLOOD_GROUPS.map((bg) => (
                          <option key={bg} value={bg}>
                            {bg} ({activeBank?.inventory[bg] ?? 0} units)
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">
                        Units Issued
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={20}
                        value={emgUnits}
                        onChange={(e) => setEmgUnits(Number(e.target.value))}
                        className="w-full px-3 py-2 text-sm font-mono border border-slate-200 rounded-lg"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Ward / Emergency Case Note (Optional)
                    </label>
                    <input
                      type="text"
                      maxLength={200}
                      value={emgNotes}
                      onChange={(e) => setEmgNotes(e.target.value)}
                      placeholder="ICU / OT / Emergency casualty dispatch"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={issuingEmergency || !activeBank}
                    className="w-full px-4 py-2.5 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg cursor-pointer"
                  >
                    {issuingEmergency
                      ? 'Dispatching Blood...'
                      : `Give Blood to Emergency Patient`}
                  </button>
                </form>
              )}
            </section>
          </div>

          {/* Hospital Blood Intake & Emergency Dispatch Ledger */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-rose-700" />
                <h2 className="text-base font-semibold text-slate-900">
                  Blood Intake & Emergency Dispatch Ledger ({activeBankTransactions.length})
                </h2>
              </div>
              {completedDonations.length > 0 && (
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {completedDonations.length} processed certificate(s)
                </span>
              )}
            </div>

            {activeBankTransactions.length === 0 ? (
              <p className="text-xs text-slate-500 p-6 text-center">
                No blood intake or emergency dispatch transactions recorded for {activeBank?.name} yet.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[680px]">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-600">
                      <th className="py-2.5 px-4">Operation</th>
                      <th className="py-2.5 px-4">Donor / Patient</th>
                      <th className="py-2.5 px-4">Blood Group</th>
                      <th className="py-2.5 px-4 text-right">Units</th>
                      <th className="py-2.5 px-4">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {activeBankTransactions.slice(0, 15).map((tx) => (
                      <tr key={tx.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-medium">
                          <span
                            className={
                              tx.txType === 'take_blood'
                                ? 'text-emerald-700'
                                : 'text-rose-700'
                            }
                          >
                            {tx.txType === 'take_blood'
                              ? 'Blood Taken (+)'
                              : 'Emergency Issued (-)'}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-semibold text-slate-900">
                          {tx.personName}
                        </td>
                        <td className="py-3 px-4 font-mono font-semibold text-slate-800">
                          {tx.bloodGroup}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {tx.txType === 'take_blood' ? `+${tx.units}` : `-${tx.units}`}
                        </td>
                        <td className="py-3 px-4 text-slate-500">{tx.notes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
