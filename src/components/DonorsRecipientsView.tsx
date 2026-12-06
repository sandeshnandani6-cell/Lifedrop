import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Droplets,
  Eye,
  MapPin,
  MessageCircle,
  MessageSquare,
  Phone,
  Plus,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  BLOOD_GROUPS,
  COMPATIBLE_DONORS,
  MIN_DONOR_AGE,
  calculateAgeFromDob,
  computeCooldownStatus,
  generateCertificateCode,
  getDefaultDobForAge,
  isDonorAgeEligible,
  type BloodBank,
  type BloodGroup,
  type BloodInventory,
  type DonorProfile,
  type DonorRecord,
  type EntryPrivateContact,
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
import { isSafeMediaUrl } from '../lib/mediaUtils';

interface DonorsRecipientsViewProps {
  user: User | null;
  userAccount: UserAccount | null;
  bloodBanks: BloodBank[];
  selfDonors: DonorProfile[];
  donorRecords: DonorRecord[];
  recipients: RecipientRecord[];
  onSignIn: () => void;
  onOpenAvailability: () => void;
  onEscalateRecipientToAlert: (recipient: RecipientRecord) => void;
  onNotifyEmergency: (payload: {
    title: string;
    message: string;
    phone?: string;
  }) => void;
}

export function DonorsRecipientsView({
  user,
  userAccount,
  bloodBanks,
  selfDonors,
  donorRecords,
  recipients,
  onSignIn,
  onOpenAvailability,
  onEscalateRecipientToAlert,
  onNotifyEmergency,
}: DonorsRecipientsViewProps) {
  const [activeTab, setActiveTab] = useState<'donors' | 'recipients'>('donors');
  const [filterBloodGroup, setFilterBloodGroup] = useState<BloodGroup | 'ALL'>('ALL');
  const [searchText, setSearchText] = useState('');
  const [donorStatusMsg, setDonorStatusMsg] = useState<string | null>(null);

  // Private contact reveal cache (only fetched by entry owner or hospital member)
  const [revealedContacts, setRevealedContacts] = useState<
    Record<string, EntryPrivateContact>
  >({});
  const [seedingSamples, setSeedingSamples] = useState(false);

  // Direct blood donation state for available database donors
  const [activeDonateKey, setActiveDonateKey] = useState<string | null>(null);
  const [donateBankId, setDonateBankId] = useState<string>(bloodBanks[0]?.id || '');
  const [donateUnits, setDonateUnits] = useState<number>(1);
  const [donatingKey, setDonatingKey] = useState<string | null>(null);
  const [donationActionMsg, setDonationActionMsg] = useState<string | null>(null);

  const fetchedContactKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const isHospitalRole =
      userAccount?.role === 'hospital' ||
      user?.email === 'sandeshnandani6@gmail.com';

    const toFetch: Array<{ collectionName: 'donorRecords' | 'recipients'; id: string }> = [];
    for (const d of donorRecords) {
      if ((d.ownerUid === user.uid || isHospitalRole) && !fetchedContactKeysRef.current.has(`donorRecords:${d.id}`)) {
        toFetch.push({ collectionName: 'donorRecords', id: d.id });
      }
    }
    for (const r of recipients) {
      if ((r.ownerUid === user.uid || isHospitalRole) && !fetchedContactKeysRef.current.has(`recipients:${r.id}`)) {
        toFetch.push({ collectionName: 'recipients', id: r.id });
      }
    }

    if (toFetch.length === 0) return;
    const batch = toFetch.slice(0, 20);
    batch.forEach((item) => fetchedContactKeysRef.current.add(`${item.collectionName}:${item.id}`));

    Promise.all(
      batch.map(async (item) => {
        try {
          const snap = await getDoc(
            doc(db, item.collectionName, item.id, 'private', 'contact')
          );
          if (snap.exists()) {
            return {
              key: `${item.collectionName}:${item.id}`,
              data: snap.data() as EntryPrivateContact,
            };
          }
        } catch {
          // Non-blocking reveal lookup
        }
        return null;
      })
    ).then((results) => {
      if (cancelled) return;
      const updates: Record<string, EntryPrivateContact> = {};
      for (const res of results) {
        if (res) updates[res.key] = res.data;
      }
      if (Object.keys(updates).length > 0) {
        setRevealedContacts((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [user, userAccount?.role, donorRecords, recipients]);

  useEffect(() => {
    if (!donateBankId && bloodBanks.length > 0) {
      setDonateBankId(bloodBanks[0].id);
    }
  }, [bloodBanks, donateBankId]);

  const handleToggleDonorAvailability = async (record: DonorRecord) => {
    if (!isDonorAgeEligible(record.age, record.dateOfBirth)) {
      setDonorStatusMsg(
        `${record.donorName} is under ${MIN_DONOR_AGE} years old and is not eligible to donate.`
      );
      return;
    }
    const cooldown = computeCooldownStatus(record.lastDonationDate);
    if (!cooldown.isCooldownClear && !record.isAvailable) {
      setDonorStatusMsg(
        `${record.donorName} can donate only once every 2 years (${cooldown.daysRemaining} days left until ${cooldown.nextEligibleDate}).`
      );
      return;
    }
    try {
      await updateDoc(doc(db, 'donorRecords', record.id), {
        isAvailable: !record.isAvailable,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `donorRecords/${record.id}`);
    }
  };

  const handleDeleteDonor = async (recordId: string) => {
    try {
      await deleteDoc(doc(db, 'donorRecords', recordId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `donorRecords/${recordId}`);
    }
  };

  const isAdminUser = user?.email === 'sandeshnandani6@gmail.com';

  const handleOpenDonatePanel = (key: string, donorCity: string) => {
    if (activeDonateKey === key) {
      setActiveDonateKey(null);
      return;
    }
    const cityMatch = bloodBanks.find(
      (b) => b.isActive && b.city.toLowerCase() === donorCity.toLowerCase()
    );
    setDonateBankId(cityMatch?.id || bloodBanks[0]?.id || '');
    setDonateUnits(1);
    setActiveDonateKey(key);
    setDonationActionMsg(null);
  };

  const handleConfirmDatabaseDonorDonation = async (params: {
    key: string;
    source: 'registry' | 'self';
    docId: string;
    ownerUid: string;
    donorName: string;
    bloodGroup: BloodGroup;
    totalDonations?: number;
  }) => {
    if (!user) {
      onSignIn();
      return;
    }
    const targetBank = bloodBanks.find((b) => b.id === donateBankId);
    if (!targetBank) {
      setDonationActionMsg('Please register or load a hospital before donating blood.');
      return;
    }

    const units = clampInt(donateUnits, 1, 2);
    const today = new Date().toISOString().slice(0, 10);
    const canManageHospital = targetBank.ownerUid === user.uid || isAdminUser;
    const canUpdateDonor = params.ownerUid === user.uid || isAdminUser;

    setDonatingKey(params.key);
    setDonationActionMsg(null);

    try {
      const donationId = `don_${Date.now()}_${user.uid.slice(0, 6)}`;
      const certId = canManageHospital ? generateCertificateCode() : '';

      // 1. Update donor cooldown & availability if owner/admin
      if (canUpdateDonor) {
        if (params.source === 'registry') {
          await updateDoc(doc(db, 'donorRecords', params.docId), {
            lastDonationDate: today,
            isAvailable: false,
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(doc(db, 'donors', params.docId), {
            lastDonationDate: today,
            isAvailable: false,
            totalDonations: clampInt((params.totalDonations || 0) + 1, 0, 500),
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 2. Record donation (verified immediately if hospital operator/admin, otherwise pending verification)
      await setDoc(doc(db, 'donations', donationId), {
        donorUid: params.source === 'self' ? params.docId : params.ownerUid,
        donorName: clampStr(params.donorName, 80),
        bloodGroup: params.bloodGroup,
        hospitalBankId: targetBank.id,
        hospitalOwnerUid: targetBank.ownerUid,
        hospitalName: targetBank.name,
        units,
        donationDate: today,
        status: canManageHospital ? 'verified' : 'pending',
        certificateId: certId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // 3. Increment hospital inventory & log transaction if managed by current user/admin
      if (canManageHospital) {
        const updatedInventory: BloodInventory = {
          ...targetBank.inventory,
          [params.bloodGroup]: clampInt(
            (targetBank.inventory[params.bloodGroup] ?? 0) + units,
            0,
            9999
          ),
        };
        await updateDoc(doc(db, 'bloodBanks', targetBank.id), {
          inventory: updatedInventory,
          updatedAt: serverTimestamp(),
        });

        const txId = `tx_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await setDoc(doc(db, 'bloodTransactions', txId), {
          hospitalBankId: targetBank.id,
          hospitalOwnerUid: targetBank.ownerUid,
          hospitalName: clampStr(targetBank.name, 100),
          txType: 'take_blood',
          bloodGroup: params.bloodGroup,
          units,
          personName: clampStr(params.donorName, 80),
          referenceId: params.docId,
          notes: `Database donor donation · Cert ${certId}`,
          createdAt: serverTimestamp(),
        });

        setDonationActionMsg(
          `${params.donorName} donated ${units} unit(s) of ${params.bloodGroup} to ${targetBank.name}. Hospital stock updated, 2-year cooldown started (once every 2 years), and certificate ${certId} issued.`
        );
      } else {
        setDonationActionMsg(
          `Submitted ${units} unit(s) ${params.bloodGroup} donation from ${params.donorName} to ${targetBank.name} for hospital verification.`
        );
      }

      setActiveDonateKey(null);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'donations');
    } finally {
      setDonatingKey(null);
    }
  };

  const handleUpdateRecipientStatus = async (
    recipientId: string,
    status: 'matched' | 'fulfilled'
  ) => {
    try {
      await updateDoc(doc(db, 'recipients', recipientId), {
        status,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `recipients/${recipientId}`);
    }
  };

  const handleDeleteRecipient = async (recipientId: string) => {
    try {
      await deleteDoc(doc(db, 'recipients', recipientId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `recipients/${recipientId}`);
    }
  };

  const handleRevealContact = async (
    collectionName: 'donorRecords' | 'recipients',
    id: string
  ) => {
    const key = `${collectionName}:${id}`;
    if (revealedContacts[key]) return;
    const path = `${collectionName}/${id}/private/contact`;
    try {
      const snap = await getDoc(doc(db, collectionName, id, 'private', 'contact'));
      if (snap.exists()) {
        setRevealedContacts((prev) => ({
          ...prev,
          [key]: snap.data() as EntryPrivateContact,
        }));
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, path);
    }
  };

  const handleLoadSampleEntries = async () => {
    if (!user) {
      onSignIn();
      return;
    }
    setSeedingSamples(true);
    try {
      const sampleDonors = [
        {
          id: `dnr_sample_1_${user.uid.slice(0, 6)}`,
          donorName: 'Rohan Kulkarni',
          age: 26,
          bloodGroup: 'O-' as BloodGroup,
          city: 'Bengaluru',
          area: 'Indiranagar',
          pincode: '560038',
          phone: '+91 98450 11223',
          lastDonationDate: '',
          notes: 'Available evenings and weekends',
        },
        {
          id: `dnr_sample_2_${user.uid.slice(0, 6)}`,
          donorName: 'Meera Nair',
          age: 29,
          bloodGroup: 'A+' as BloodGroup,
          city: 'Bengaluru',
          area: 'Koramangala',
          pincode: '560034',
          phone: '+91 98451 44556',
          lastDonationDate: '',
          notes: 'Regular voluntary donor',
        },
      ];

      for (const sd of sampleDonors) {
        await setDoc(doc(db, 'donorRecords', sd.id), {
          ownerUid: user.uid,
          donorName: sd.donorName,
          age: sd.age,
          dateOfBirth: getDefaultDobForAge(sd.age),
          bloodGroup: sd.bloodGroup,
          city: sd.city,
          area: sd.area,
          pincode: sd.pincode,
          lat: sd.area === 'Indiranagar' ? 12.9784 : 12.9352,
          lng: sd.area === 'Indiranagar' ? 77.6408 : 77.6245,
          lastDonationDate: sd.lastDonationDate,
          healthEligible: true,
          isAvailable: true,
          notes: sd.notes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'donorRecords', sd.id, 'private', 'contact'), {
          ownerUid: user.uid,
          contactName: sd.donorName,
          phone: sd.phone,
          updatedAt: serverTimestamp(),
        });
      }

      const recId = `rcp_sample_1_${user.uid.slice(0, 6)}`;
      await setDoc(doc(db, 'recipients', recId), {
        ownerUid: user.uid,
        recipientName: 'Ananya Rao',
        age: 42,
        dateOfBirth: getDefaultDobForAge(42),
        bloodGroup: 'A+' as BloodGroup,
        unitsRequired: 2,
        hospitalName: bloodBanks[0]?.name || 'Victoria Hospital Regional Blood Bank',
        city: 'Bengaluru',
        area: 'Kalasipalyam',
        pincode: '560002',
        lat: 12.9635,
        lng: 77.5738,
        urgency: 'urgent',
        status: 'open',
        notes: 'Scheduled orthopedic surgery requirement',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'recipients', recId, 'private', 'contact'), {
        ownerUid: user.uid,
        contactName: 'Karthik Rao',
        phone: '+91 99001 77889',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'donorRecords/recipients');
    } finally {
      setSeedingSamples(false);
    }
  };

  const filteredDonorRecords = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return donorRecords.filter((d) => {
      if (filterBloodGroup !== 'ALL' && d.bloodGroup !== filterBloodGroup) {
        return false;
      }
      if (q) {
        return (
          d.donorName.toLowerCase().includes(q) ||
          d.city.toLowerCase().includes(q) ||
          d.area.toLowerCase().includes(q) ||
          d.pincode.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [donorRecords, filterBloodGroup, searchText]);

  const filteredRecipients = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return recipients.filter((r) => {
      if (filterBloodGroup !== 'ALL' && r.bloodGroup !== filterBloodGroup) {
        return false;
      }
      if (q) {
        return (
          r.recipientName.toLowerCase().includes(q) ||
          r.hospitalName.toLowerCase().includes(q) ||
          r.city.toLowerCase().includes(q) ||
          r.area.toLowerCase().includes(q) ||
          r.pincode.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [recipients, filterBloodGroup, searchText]);

  const filteredSelfDonors = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return selfDonors.filter((d) => {
      if (filterBloodGroup !== 'ALL' && d.bloodGroup !== filterBloodGroup) {
        return false;
      }
      if (q) {
        return (
          d.displayName.toLowerCase().includes(q) ||
          d.city.toLowerCase().includes(q) ||
          d.pincode.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [selfDonors, filterBloodGroup, searchText]);

  const totalDonorCount = donorRecords.length + selfDonors.length;
  const availableDonorCount = useMemo(() => {
    const regAvail = donorRecords.filter(
      (r) =>
        isDonorAgeEligible(r.age, r.dateOfBirth) &&
        r.isAvailable &&
        r.healthEligible &&
        computeCooldownStatus(r.lastDonationDate).isCooldownClear
    ).length;
    const selfAvail = selfDonors.filter(
      (d) =>
        isDonorAgeEligible(d.age, d.dateOfBirth) &&
        d.isAvailable &&
        d.healthEligible &&
        computeCooldownStatus(d.lastDonationDate).isCooldownClear
    ).length;
    return regAvail + selfAvail;
  }, [donorRecords, selfDonors]);

  const urgentRecipientCount = useMemo(
    () =>
      recipients.filter(
        (r) => r.status !== 'fulfilled' && (r.urgency === 'critical' || r.urgency === 'urgent')
      ).length,
    [recipients]
  );

  if (!user) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-10 text-center max-w-xl mx-auto">
        <Users className="w-8 h-8 text-rose-700 mx-auto mb-3" />
        <h1 className="text-xl font-bold text-slate-900">
          Blood Donors & Recipients Details List
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          Sign in to view the complete blood donor and blood recipient directory with phone numbers, blood groups, hospital locations, and emergency alert actions.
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
    <div className="space-y-6">
      {/* Header & Mode Switch */}
      <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-[var(--page-border)]">
        <div>
          <p className="text-xs font-medium text-[var(--page-accent)] mb-2">
            Verified Blood Directory
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--page-text)]">
            Blood Donors & Blood Recipients Details List
          </h1>
          <p className="mt-2 text-sm text-[var(--page-muted)] max-w-2xl">
            Complete directory of registered blood donors and patient recipients with contact details, blood groups, locations, and instant WhatsApp, SMS, or app alerts. Register new entries from Availability.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onOpenAvailability}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Donor / Recipient on Availability
          </button>
          {donorRecords.length === 0 && recipients.length === 0 && (
            <button
              type="button"
              onClick={handleLoadSampleEntries}
              disabled={seedingSamples}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {seedingSamples ? 'Adding Samples...' : 'Load Sample Entries'}
            </button>
          )}
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('donors')}
              className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'donors'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Blood Donors ({totalDonorCount})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('recipients')}
              className={`px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === 'recipients'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Blood Recipients ({recipients.length})
            </button>
          </div>
        </div>
      </section>

      {/* Summary KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Registered Blood Donors</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {totalDonorCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Available Donors Now</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-emerald-700">
            {availableDonorCount}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Blood Recipients Listed</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
            {recipients.length}
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Critical / Urgent Patients</p>
          <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-rose-700">
            {urgentRecipientCount}
          </p>
        </div>
      </section>

      {/* Full-Width Filter & Details Directory */}
      <section className="space-y-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setFilterBloodGroup('ALL')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap cursor-pointer ${
                filterBloodGroup === 'ALL'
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
                onClick={() => setFilterBloodGroup(bg)}
                className={`px-3 py-1.5 text-xs font-mono font-medium rounded-md whitespace-nowrap cursor-pointer ${
                  filterBloodGroup === bg
                    ? 'bg-rose-700 text-white shadow-xs'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                {bg}
              </button>
            ))}
          </div>

          <div className="relative w-full lg:w-96">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder={
                activeTab === 'donors'
                  ? 'Search donor name, locality, city, or pin code...'
                  : 'Search recipient, hospital, locality, city, or pin code...'
              }
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
            />
          </div>
        </div>

        {donorStatusMsg && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-950">
            {donorStatusMsg}
          </div>
        )}

        {donationActionMsg && (
          <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 text-xs text-emerald-900">
            {donationActionMsg}
          </div>
        )}

        {activeTab === 'donors' ? (
          filteredDonorRecords.length === 0 && filteredSelfDonors.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
              <p className="text-sm font-medium text-slate-900">
                No donor details match your filter
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Add blood donor details from the Availability page or adjust your search filter.
              </p>
              <button
                type="button"
                onClick={onOpenAvailability}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Go to Availability to Add Donor
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filteredDonorRecords.map((record) => {
                  const cooldown = computeCooldownStatus(record.lastDonationDate);
                  const isOwner = record.ownerUid === user.uid || isAdminUser;
                  const computedAge = record.dateOfBirth
                    ? (calculateAgeFromDob(record.dateOfBirth) ?? record.age)
                    : record.age;
                  const ageOk = isDonorAgeEligible(record.age, record.dateOfBirth);
                  const canDonateNow =
                    ageOk &&
                    record.isAvailable &&
                    record.healthEligible &&
                    cooldown.isCooldownClear;
                  const contactKey = `donorRecords:${record.id}`;
                  const revealed = revealedContacts[contactKey];
                  const donateKey = `reg_${record.id}`;
                  const isDonateOpen = activeDonateKey === donateKey;
                  const hasPhoto = Boolean(record.photoUrl && isSafeMediaUrl(record.photoUrl));
                  const donorMsg = buildEmergencyDonorMessage({
                    donorName: record.donorName,
                    bloodGroup: record.bloodGroup,
                    city: record.city,
                    area: record.area,
                    pincode: record.pincode,
                    lat: record.lat,
                    lng: record.lng,
                  });

                  return (
                    <article
                      key={record.id}
                      className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-start gap-3 min-w-0">
                          {hasPhoto ? (
                            <img
                              src={record.photoUrl}
                              alt={record.donorName}
                              referrerPolicy="no-referrer"
                              className="w-12 h-12 rounded-full object-cover border border-slate-200 shrink-0 mt-0.5"
                            />
                          ) : (
                            <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center font-semibold text-sm text-rose-800 shrink-0 mt-0.5">
                              {record.donorName.trim().slice(0, 1).toUpperCase()}
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span
                                className={`font-medium ${
                                  canDonateNow ? 'text-emerald-700' : 'text-amber-700'
                                }`}
                              >
                                {!ageOk
                                  ? 'Ineligible (< 18 yrs)'
                                  : !cooldown.isCooldownClear
                                    ? `2-Yr Cooldown (${cooldown.daysRemaining}d left)`
                                    : canDonateNow
                                      ? 'Available to Donate'
                                      : 'Unavailable'}
                              </span>
                              <span aria-hidden="true" className="text-slate-300">
                                ·
                              </span>
                              <span className="text-slate-500">
                                {record.dateOfBirth ? `DOB: ${record.dateOfBirth} · ` : ''}Age {computedAge} yrs
                              </span>
                            </div>
                            <h3 className="text-base font-semibold text-slate-900 mt-0.5">
                              {record.donorName}
                            </h3>
                            <p className="inline-flex items-center gap-1 text-xs text-slate-600 mt-0.5">
                              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span>
                                {record.area}, {record.city} · {record.pincode}
                              </span>
                            </p>
                            {record.lastDonationDate && (
                              <p className="text-[11px] font-mono text-slate-500 mt-0.5">
                                Last Donated: {record.lastDonationDate}
                              </p>
                            )}
                            {record.notes && (
                              <p className="text-xs text-slate-500 mt-1">{record.notes}</p>
                            )}
                          </div>
                        </div>

                        <div className="shrink-0 w-12 h-12 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center font-mono font-semibold text-sm text-rose-800">
                          {record.bloodGroup}
                        </div>
                      </div>

                      {canDonateNow && (
                        <div className="pt-2 border-t border-slate-100 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="text-slate-500">
                              Eligible for whole blood donation
                            </span>
                            <button
                              type="button"
                              onClick={() => handleOpenDonatePanel(donateKey, record.city)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer"
                            >
                              <Droplets className="w-3.5 h-3.5" />
                              {isDonateOpen ? 'Close Donation' : 'Donate Blood'}
                            </button>
                          </div>

                          {isDonateOpen && (
                            <div className="pt-2.5 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                              <div className="sm:col-span-2">
                                <label className="block text-xs font-medium text-slate-700 mb-1">
                                  Select Hospital
                                </label>
                                <select
                                  value={donateBankId}
                                  onChange={(e) => setDonateBankId(e.target.value)}
                                  className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                                >
                                  {bloodBanks.length === 0 ? (
                                    <option value="">No registered hospitals yet</option>
                                  ) : (
                                    bloodBanks.map((b) => (
                                      <option key={b.id} value={b.id}>
                                        {b.name} ({b.city})
                                      </option>
                                    ))
                                  )}
                                </select>
                              </div>
                              <div>
                                <label className="block text-xs font-medium text-slate-700 mb-1">
                                  Units
                                </label>
                                <select
                                  value={donateUnits}
                                  onChange={(e) => setDonateUnits(Number(e.target.value))}
                                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                                >
                                  <option value={1}>1 unit</option>
                                  <option value={2}>2 units</option>
                                </select>
                              </div>
                              <button
                                type="button"
                                disabled={
                                  donatingKey === donateKey || bloodBanks.length === 0
                                }
                                onClick={() =>
                                  handleConfirmDatabaseDonorDonation({
                                    key: donateKey,
                                    source: 'registry',
                                    docId: record.id,
                                    ownerUid: record.ownerUid,
                                    donorName: record.donorName,
                                    bloodGroup: record.bloodGroup,
                                  })
                                }
                                className="px-3 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
                              >
                                {donatingKey === donateKey
                                  ? 'Processing...'
                                  : 'Confirm Donate'}
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={buildWhatsAppUrl(
                              revealed?.whatsappPhone || revealed?.phone,
                              donorMsg
                            )}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              triggerSmsDispatch(
                                revealed?.phone || revealed?.whatsappPhone,
                                donorMsg
                              );
                              onNotifyEmergency({
                                title: `Emergency Donor Alert: ${record.donorName} (${record.bloodGroup})`,
                                message: donorMsg,
                                phone: revealed?.whatsappPhone || revealed?.phone,
                              });
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded whitespace-nowrap"
                          >
                            <MessageCircle className="w-3 h-3" />
                            WhatsApp + Location
                          </a>
                          <a
                            href={buildSmsUrl(revealed?.phone, donorMsg)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded whitespace-nowrap"
                          >
                            <MessageSquare className="w-3 h-3" />
                            Normal SMS
                          </a>
                          <button
                            type="button"
                            onClick={() =>
                              onNotifyEmergency({
                                title: `Emergency Donor Alert: ${record.donorName} (${record.bloodGroup})`,
                                message: donorMsg,
                                phone: revealed?.whatsappPhone || revealed?.phone,
                              })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded whitespace-nowrap cursor-pointer"
                          >
                            <BellRing className="w-3 h-3" />
                            App Notify
                          </button>
                        </div>

                        {(isOwner || userAccount?.role === 'hospital') && (
                          <div className="flex flex-wrap items-center gap-2">
                            {revealed ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <a
                                  href={`tel:${revealed.phone}`}
                                  className="inline-flex items-center gap-1 font-mono font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1 rounded"
                                >
                                  <Phone className="w-3 h-3 text-rose-700" />
                                  Mob: {revealed.phone}
                                </a>
                                {revealed.whatsappPhone && (
                                  <a
                                    href={buildWhatsAppUrl(revealed.whatsappPhone, donorMsg)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 font-mono font-medium text-emerald-900 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 rounded"
                                  >
                                    <MessageCircle className="w-3 h-3 text-emerald-700" />
                                    WA: {revealed.whatsappPhone}
                                  </a>
                                )}
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  handleRevealContact('donorRecords', record.id)
                                }
                                className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 cursor-pointer"
                              >
                                <Eye className="w-3.5 h-3.5" />
                                View Mobile &amp; WhatsApp
                              </button>
                            )}
                            {isOwner && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleToggleDonorAvailability(record)}
                                  className="px-2.5 py-1 font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                                >
                                  {record.isAvailable ? 'Pause Availability' : 'Mark Available'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteDonor(record.id)}
                                  aria-label="Delete donor entry"
                                  className="p-1.5 text-slate-400 hover:text-rose-700 rounded cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}

                {/* Self-registered database donors with availability */}
                {filteredSelfDonors.map((donor) => {
                    const cooldown = computeCooldownStatus(donor.lastDonationDate);
                    const ageOk = isDonorAgeEligible(donor.age, donor.dateOfBirth);
                    const computedAge = donor.dateOfBirth
                      ? (calculateAgeFromDob(donor.dateOfBirth) ?? donor.age)
                      : donor.age;
                    const canDonateNow =
                      ageOk &&
                      donor.isAvailable &&
                      donor.healthEligible &&
                      cooldown.isCooldownClear;
                    const donateKey = `self_${donor.uid}`;
                    const isDonateOpen = activeDonateKey === donateKey;
                    const hasPhoto = Boolean(donor.photoUrl && isSafeMediaUrl(donor.photoUrl));

                    return (
                      <article
                        key={donateKey}
                        className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                      >
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex items-start gap-3 min-w-0">
                            {hasPhoto ? (
                              <img
                                src={donor.photoUrl}
                                alt={donor.displayName}
                                referrerPolicy="no-referrer"
                                className="w-12 h-12 rounded-full object-cover border border-slate-200 shrink-0 mt-0.5"
                              />
                            ) : (
                              <div className="w-12 h-12 rounded-full bg-rose-50 border border-rose-200 flex items-center justify-center font-semibold text-sm text-rose-800 shrink-0 mt-0.5">
                                {donor.displayName.trim().slice(0, 1).toUpperCase()}
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span
                                  className={`font-medium ${
                                    canDonateNow ? 'text-emerald-700' : 'text-amber-700'
                                  }`}
                                >
                                  {!ageOk
                                    ? 'Ineligible (< 18 yrs)'
                                    : canDonateNow
                                      ? 'Available to Donate'
                                      : 'Unavailable'}
                                </span>
                                <span aria-hidden="true" className="text-slate-300">
                                  ·
                                </span>
                                <span className="text-slate-500">
                                  {donor.dateOfBirth ? `DOB: ${donor.dateOfBirth} · ` : ''}
                                  {computedAge !== undefined ? `Age ${computedAge} yrs · ` : ''}
                                  Verified Donor · {donor.totalDonations} donation(s)
                                </span>
                              </div>
                              <h3 className="text-base font-semibold text-slate-900 mt-0.5">
                                {donor.displayName}
                              </h3>
                              <p className="inline-flex items-center gap-1 text-xs text-slate-600 mt-0.5">
                                <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                                <span>
                                  {donor.city} · {donor.pincode}
                                </span>
                              </p>
                            </div>
                          </div>

                          <div className="shrink-0 w-12 h-12 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center font-mono font-semibold text-sm text-rose-800">
                            {donor.bloodGroup}
                          </div>
                        </div>

                        {canDonateNow && (
                          <div className="pt-2 border-t border-slate-100 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="text-slate-500">
                                Eligible database donor ready to donate
                              </span>
                              <button
                                type="button"
                                onClick={() => handleOpenDonatePanel(donateKey, donor.city)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg cursor-pointer"
                              >
                                <Droplets className="w-3.5 h-3.5" />
                                {isDonateOpen ? 'Close Donation' : 'Donate Blood'}
                              </button>
                            </div>

                            {isDonateOpen && (
                              <div className="pt-2.5 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                                <div className="sm:col-span-2">
                                  <label className="block text-xs font-medium text-slate-700 mb-1">
                                    Select Hospital
                                  </label>
                                  <select
                                    value={donateBankId}
                                    onChange={(e) => setDonateBankId(e.target.value)}
                                    className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white"
                                  >
                                    {bloodBanks.length === 0 ? (
                                      <option value="">No registered hospitals yet</option>
                                    ) : (
                                      bloodBanks.map((b) => (
                                        <option key={b.id} value={b.id}>
                                          {b.name} ({b.city})
                                        </option>
                                      ))
                                    )}
                                  </select>
                                </div>
                                <div>
                                  <label className="block text-xs font-medium text-slate-700 mb-1">
                                    Units
                                  </label>
                                  <select
                                    value={donateUnits}
                                    onChange={(e) => setDonateUnits(Number(e.target.value))}
                                    className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-lg bg-white"
                                  >
                                    <option value={1}>1 unit</option>
                                    <option value={2}>2 units</option>
                                  </select>
                                </div>
                                <button
                                  type="button"
                                  disabled={
                                    donatingKey === donateKey || bloodBanks.length === 0
                                  }
                                  onClick={() =>
                                    handleConfirmDatabaseDonorDonation({
                                      key: donateKey,
                                      source: 'self',
                                      docId: donor.uid,
                                      ownerUid: donor.uid,
                                      donorName: donor.displayName,
                                      bloodGroup: donor.bloodGroup,
                                      totalDonations: donor.totalDonations,
                                    })
                                  }
                                  className="px-3 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
                                >
                                  {donatingKey === donateKey
                                    ? 'Processing...'
                                    : 'Confirm Donate'}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
              </div>
            )
          ) : filteredRecipients.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
              <p className="text-sm font-medium text-slate-900">
                No recipient details match your filter
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Add blood recipient details from the Availability page or adjust your search filter.
              </p>
              <button
                type="button"
                onClick={onOpenAvailability}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Go to Availability to Add Recipient
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {filteredRecipients.map((rec) => {
                const isOwner = rec.ownerUid === user.uid;
                const contactKey = `recipients:${rec.id}`;
                const revealed = revealedContacts[contactKey];
                const compat = COMPATIBLE_DONORS[rec.bloodGroup];

                const matchingDonorCount =
                  donorRecords.filter(
                    (d) =>
                      isDonorAgeEligible(d.age, d.dateOfBirth) &&
                      d.isAvailable &&
                      d.healthEligible &&
                      computeCooldownStatus(d.lastDonationDate).isCooldownClear &&
                      compat.includes(d.bloodGroup)
                  ).length +
                  selfDonors.filter(
                    (d) =>
                      isDonorAgeEligible(d.age, d.dateOfBirth) &&
                      d.isAvailable &&
                      d.healthEligible &&
                      computeCooldownStatus(d.lastDonationDate).isCooldownClear &&
                      compat.includes(d.bloodGroup)
                  ).length;

                const matchingBankUnits = bloodBanks
                  .filter((b) => b.isActive)
                  .reduce(
                    (sum, b) =>
                      sum +
                      compat.reduce((s, bg) => s + (b.inventory[bg] ?? 0), 0),
                    0
                  );

                const hasPhoto = Boolean(rec.photoUrl && isSafeMediaUrl(rec.photoUrl));
                const computedRecAge = rec.dateOfBirth
                  ? (calculateAgeFromDob(rec.dateOfBirth) ?? rec.age)
                  : rec.age;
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

                return (
                  <article
                    key={rec.id}
                    className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3 min-w-0">
                        {hasPhoto ? (
                          <img
                            src={rec.photoUrl}
                            alt={rec.recipientName}
                            referrerPolicy="no-referrer"
                            className="w-12 h-12 rounded-full object-cover border border-slate-200 shrink-0 mt-0.5"
                          />
                        ) : (
                          <div className="w-12 h-12 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center font-semibold text-sm text-amber-800 shrink-0 mt-0.5">
                            {rec.recipientName.trim().slice(0, 1).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span
                              className={`font-semibold capitalize ${
                                rec.urgency === 'critical'
                                  ? 'text-rose-700'
                                  : rec.urgency === 'urgent'
                                    ? 'text-amber-700'
                                    : 'text-slate-700'
                              }`}
                            >
                              {rec.urgency}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="text-slate-600 capitalize">
                              Status: {rec.status}
                            </span>
                            <span aria-hidden="true" className="text-slate-300">
                              ·
                            </span>
                            <span className="text-slate-500">
                              {rec.dateOfBirth ? `DOB: ${rec.dateOfBirth} · ` : ''}Age {computedRecAge} yrs
                            </span>
                          </div>

                          <h3 className="text-base font-semibold text-slate-900 mt-0.5">
                            {rec.recipientName} — {rec.hospitalName}
                          </h3>
                          <p className="inline-flex items-center gap-1 text-xs text-slate-600 mt-0.5">
                            <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span>
                              {rec.area}, {rec.city} · {rec.pincode}
                            </span>
                          </p>
                          {rec.notes && (
                            <p className="text-xs text-slate-500 mt-1">{rec.notes}</p>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 text-right">
                        <div className="inline-flex items-center justify-center px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 font-mono font-semibold text-sm text-rose-800">
                          {rec.bloodGroup}
                        </div>
                        <p className="text-xs font-mono tabular-nums text-slate-700 mt-1">
                          {rec.unitsRequired} unit{rec.unitsRequired > 1 ? 's' : ''}
                        </p>
                      </div>
                    </div>

                    <div className="bg-slate-50 border border-slate-100 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700">
                      <span>
                        Compatible supply: <strong className="font-mono tabular-nums">{matchingDonorCount}</strong> donors ·{' '}
                        <strong className="font-mono tabular-nums">{matchingBankUnits}</strong> bank units ({compat.join(', ')})
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={buildWhatsAppUrl(
                            revealed?.whatsappPhone || revealed?.phone,
                            recMsg
                          )}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            triggerSmsDispatch(
                              revealed?.phone || revealed?.whatsappPhone,
                              recMsg
                            );
                            onNotifyEmergency({
                              title: `Emergency Recipient Alert: ${rec.recipientName} (${rec.bloodGroup})`,
                              message: recMsg,
                              phone: revealed?.whatsappPhone || revealed?.phone,
                            });
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded whitespace-nowrap"
                        >
                          <MessageCircle className="w-3 h-3" />
                          WhatsApp + Location
                        </a>
                        <a
                          href={buildSmsUrl(revealed?.phone, recMsg)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded whitespace-nowrap"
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
                              phone: revealed?.whatsappPhone || revealed?.phone,
                            })
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 font-medium text-slate-700 bg-white hover:bg-slate-100 border border-slate-200 rounded whitespace-nowrap cursor-pointer"
                        >
                          <BellRing className="w-3 h-3" />
                          App Notify
                        </button>
                        {rec.status !== 'fulfilled' && (
                          <button
                            type="button"
                            onClick={() => onEscalateRecipientToAlert(rec)}
                            className="inline-flex items-center gap-1 text-rose-700 hover:text-rose-800 font-medium cursor-pointer"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                            Broadcast Alert
                          </button>
                        )}
                      </div>
                    </div>

                    {(isOwner || userAccount?.role === 'hospital' || isAdminUser) && (
                      <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div>
                          {revealed ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <a
                                href={`tel:${revealed.phone}`}
                                className="inline-flex items-center gap-1.5 font-mono font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 px-2.5 py-1 rounded"
                              >
                                <Phone className="w-3 h-3 text-rose-700" />
                                {revealed.contactName} · Mob: {revealed.phone}
                              </a>
                              {revealed.whatsappPhone && (
                                <a
                                  href={buildWhatsAppUrl(revealed.whatsappPhone, recMsg)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 font-mono font-medium text-emerald-900 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 rounded"
                                >
                                  <MessageCircle className="w-3 h-3 text-emerald-700" />
                                  WA: {revealed.whatsappPhone}
                                </a>
                              )}
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleRevealContact('recipients', rec.id)}
                              className="inline-flex items-center gap-1 text-slate-700 hover:text-slate-900 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              View Mobile &amp; WhatsApp
                            </button>
                          )}
                        </div>

                        {isOwner && (
                          <div className="flex items-center gap-2">
                            {rec.status === 'open' && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateRecipientStatus(rec.id, 'matched')
                                }
                                className="px-2.5 py-1 font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                              >
                                Mark Matched
                              </button>
                            )}
                            {rec.status !== 'fulfilled' && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpdateRecipientStatus(rec.id, 'fulfilled')
                                }
                                className="px-2.5 py-1 font-medium text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded cursor-pointer"
                              >
                                Mark Fulfilled
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleDeleteRecipient(rec.id)}
                              aria-label="Delete recipient entry"
                              className="p-1.5 text-slate-400 hover:text-rose-700 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
      </section>
    </div>
  );
}
