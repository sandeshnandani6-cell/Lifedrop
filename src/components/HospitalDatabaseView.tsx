import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  Edit3,
  ExternalLink,
  Mail,
  MapPin,
  MessageCircle,
  Phone,
  Plus,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import type {
  HospitalDirectoryRecord,
  HospitalRegistrationStatus,
  HospitalType,
  HospitalVerificationStatus,
} from '../types/blood';
import {
  clampStr,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  BENGALURU_LOCALITIES,
  TARGET_BENGALURU_HOSPITALS,
  exportHospitalsToCsv,
  generateBengaluruHospitalDataset,
  parseHospitalsCsv,
} from '../lib/bengaluruHospitals';
import {
  buildGoogleMapsDirectionsUrl,
  buildHospitalInviteMessage,
  buildWhatsAppUrl,
  normalizeGoogleMapsUrl,
} from '../lib/messaging';

interface HospitalDatabaseViewProps {
  user: User | null;
  hospitals: HospitalDirectoryRecord[];
  loadingDirectory: boolean;
  initialRegisterHospitalId?: string | null;
  onClearInitialRegisterId?: () => void;
  onSignIn: () => void;
  onCreateAlertForHospital: (hospital: HospitalDirectoryRecord) => void;
}

const ADMIN_EMAIL = 'sandeshnandani6@gmail.com';

type CategoryTab = 'all' | 'registered' | 'not_registered' | 'pending';

interface HospitalFormState {
  hospitalId: string;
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
  registrationDate: string;
  verificationStatus: HospitalVerificationStatus;
}

function makeBlankForm(): HospitalFormState {
  const today = new Date().toISOString().slice(0, 10);
  const randSuffix = Math.floor(1501 + Math.random() * 8000);
  return {
    hospitalId: `BLR-HSP-${randSuffix}`,
    hospitalName: '',
    hospitalType: 'private',
    fullAddress: '',
    area: 'Koramangala',
    city: 'Bengaluru',
    pincode: '560034',
    lat: 12.9295,
    lng: 77.6213,
    googleMapsUrl: 'https://www.google.com/maps/search/?api=1&query=12.9295,77.6213',
    contactNumber: '+91 80 ',
    emailAddress: '',
    hasBloodBank: true,
    bloodBankDetails: '24x7 Whole Blood & Component Storage Unit',
    availableBloodGroups: 'A+, A-, B+, B-, AB+, AB-, O+, O-',
    emergencyContactNumber: '+91 80 ',
    registrationStatus: 'registered',
    registrationDate: today,
    verificationStatus: 'pending',
  };
}

export function HospitalDatabaseView({
  user,
  hospitals,
  loadingDirectory,
  initialRegisterHospitalId,
  onClearInitialRegisterId,
  onSignIn,
  onCreateAlertForHospital,
}: HospitalDatabaseViewProps) {
  const isAdmin =
    Boolean(user?.emailVerified) &&
    user?.email?.toLowerCase() === ADMIN_EMAIL;

  // Filters & Pagination
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryTab, setCategoryTab] = useState<CategoryTab>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | HospitalType>('all');
  const [bloodBankFilter, setBloodBankFilter] = useState<'all' | 'yes' | 'no'>('all');
  const [areaFilter, setAreaFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  // Batch seeding / CSV import state
  const [seedingProgress, setSeedingProgress] = useState<{
    active: boolean;
    done: number;
    total: number;
  } | null>(null);
  const [statusBanner, setStatusBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  // Add / Edit / Register modal state
  const [modalMode, setModalMode] = useState<'create' | 'edit' | 'claim' | null>(null);
  const [editingRecord, setEditingRecord] = useState<HospitalDirectoryRecord | null>(null);
  const [formState, setFormState] = useState<HospitalFormState>(() => makeBlankForm());
  const [savingForm, setSavingForm] = useState(false);

  // Invite modal state
  const [inviteTarget, setInviteTarget] = useState<HospitalDirectoryRecord | null>(null);
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);

  // Two-step delete confirmation
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Deep-link register/claim handler (?registerHospitalId=...)
  useEffect(() => {
    if (!initialRegisterHospitalId || hospitals.length === 0) return;
    const match = hospitals.find((h) => h.hospitalId === initialRegisterHospitalId);
    if (match) {
      openClaimOrEditModal(match, match.registrationStatus === 'not_registered' ? 'claim' : 'edit');
      onClearInitialRegisterId?.();
    }
  }, [initialRegisterHospitalId, hospitals, onClearInitialRegisterId]);

  const kpis = useMemo(() => {
    let registered = 0;
    let notRegistered = 0;
    let verified = 0;
    let pending = 0;
    let withBloodBank = 0;

    for (const h of hospitals) {
      if (h.registrationStatus === 'registered') {
        registered += 1;
        if (h.verificationStatus === 'verified') verified += 1;
        else if (h.verificationStatus === 'pending') pending += 1;
      } else {
        notRegistered += 1;
      }
      if (h.hasBloodBank) withBloodBank += 1;
    }

    return {
      total: hospitals.length,
      registered,
      notRegistered,
      verified,
      pending,
      withBloodBank,
      coveragePct: Math.min(
        100,
        Math.round((hospitals.length / TARGET_BENGALURU_HOSPITALS) * 100)
      ),
    };
  }, [hospitals]);

  const uniqueAreas = useMemo(() => {
    const set = new Set<string>();
    for (const h of hospitals) {
      if (h.area) set.add(h.area);
    }
    return Array.from(set).sort();
  }, [hospitals]);

  const filteredHospitals = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return hospitals
      .filter((h) => {
        if (categoryTab === 'registered' && h.registrationStatus !== 'registered') {
          return false;
        }
        if (categoryTab === 'not_registered' && h.registrationStatus !== 'not_registered') {
          return false;
        }
        if (
          categoryTab === 'pending' &&
          !(h.registrationStatus === 'registered' && h.verificationStatus === 'pending')
        ) {
          return false;
        }
        if (typeFilter !== 'all' && h.hospitalType !== typeFilter) return false;
        if (bloodBankFilter === 'yes' && !h.hasBloodBank) return false;
        if (bloodBankFilter === 'no' && h.hasBloodBank) return false;
        if (areaFilter !== 'ALL' && h.area !== areaFilter) return false;
        if (q) {
          const hay = `${h.hospitalId} ${h.hospitalName} ${h.area} ${h.pincode} ${h.contactNumber} ${h.emailAddress} ${h.fullAddress}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => a.hospitalId.localeCompare(b.hospitalId));
  }, [hospitals, categoryTab, typeFilter, bloodBankFilter, areaFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredHospitals.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedHospitals = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredHospitals.slice(start, start + pageSize);
  }, [filteredHospitals, safePage, pageSize]);

  useEffect(() => {
    setPage(1);
  }, [searchQuery, categoryTab, typeFilter, bloodBankFilter, areaFilter, pageSize]);

  function openCreateModal() {
    if (!user) {
      onSignIn();
      return;
    }
    setEditingRecord(null);
    setFormState(makeBlankForm());
    setModalMode('create');
  }

  function openClaimOrEditModal(
    record: HospitalDirectoryRecord,
    mode: 'edit' | 'claim'
  ) {
    if (!user) {
      onSignIn();
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    setEditingRecord(record);
    setFormState({
      hospitalId: record.hospitalId,
      hospitalName: record.hospitalName,
      hospitalType: record.hospitalType,
      fullAddress: record.fullAddress,
      area: record.area,
      city: record.city,
      pincode: record.pincode,
      lat: record.lat,
      lng: record.lng,
      googleMapsUrl: record.googleMapsUrl,
      contactNumber: record.contactNumber,
      emailAddress: record.emailAddress,
      hasBloodBank: record.hasBloodBank,
      bloodBankDetails: record.bloodBankDetails,
      availableBloodGroups: record.availableBloodGroups,
      emergencyContactNumber: record.emergencyContactNumber || record.contactNumber,
      registrationStatus: mode === 'claim' ? 'registered' : record.registrationStatus,
      registrationDate:
        mode === 'claim'
          ? record.registrationDate || today
          : record.registrationDate,
      verificationStatus:
        mode === 'claim'
          ? isAdmin
            ? 'verified'
            : 'pending'
          : record.verificationStatus,
    });
    setModalMode(mode);
  }

  const handleSeed1500Hospitals = async () => {
    if (!user || !isAdmin) return;
    setStatusBanner(null);
    const dataset = generateBengaluruHospitalDataset(user.uid, TARGET_BENGALURU_HOSPITALS);
    setSeedingProgress({ active: true, done: 0, total: dataset.length });

    try {
      const CHUNK_SIZE = 400;
      for (let i = 0; i < dataset.length; i += CHUNK_SIZE) {
        const chunk = dataset.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const item of chunk) {
          const ref = doc(db, 'hospitalDirectory', item.hospitalId);
          batch.set(ref, {
            hospitalId: item.hospitalId,
            ownerUid: item.ownerUid,
            hospitalName: item.hospitalName,
            hospitalType: item.hospitalType,
            fullAddress: item.fullAddress,
            area: item.area,
            city: item.city,
            pincode: item.pincode,
            lat: item.lat,
            lng: item.lng,
            googleMapsUrl: item.googleMapsUrl,
            contactNumber: item.contactNumber,
            emailAddress: item.emailAddress,
            hasBloodBank: item.hasBloodBank,
            bloodBankDetails: item.bloodBankDetails,
            availableBloodGroups: item.availableBloodGroups,
            emergencyContactNumber: item.emergencyContactNumber,
            registrationStatus: item.registrationStatus,
            registrationDate: item.registrationDate,
            verificationStatus: item.verificationStatus,
            invitedAt: item.invitedAt || '',
            inviteCount: item.inviteCount ?? 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
        setSeedingProgress({
          active: true,
          done: Math.min(i + chunk.length, dataset.length),
          total: dataset.length,
        });
      }
      setStatusBanner({
        type: 'success',
        text: `Loaded all ${dataset.length.toLocaleString()} Bengaluru hospitals into the centralized database.`,
      });
    } catch (err) {
      setStatusBanner({
        type: 'error',
        text:
          err instanceof Error
            ? err.message
            : 'Unable to seed 1,500 Bengaluru hospitals.',
      });
      handleFirestoreError(err, OperationType.WRITE, 'hospitalDirectory');
    } finally {
      setSeedingProgress(null);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !user || !isAdmin) return;

    try {
      const text = await file.text();
      const parsed = parseHospitalsCsv(text, user.uid);
      if (parsed.length === 0) {
        setStatusBanner({
          type: 'error',
          text: 'No valid hospital rows detected in CSV. Ensure columns include Hospital Name and City/Area.',
        });
        return;
      }

      setSeedingProgress({ active: true, done: 0, total: parsed.length });
      const CHUNK_SIZE = 400;
      for (let i = 0; i < parsed.length; i += CHUNK_SIZE) {
        const chunk = parsed.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const item of chunk) {
          batch.set(doc(db, 'hospitalDirectory', item.hospitalId), {
            ...item,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
        setSeedingProgress({
          active: true,
          done: Math.min(i + chunk.length, parsed.length),
          total: parsed.length,
        });
      }

      setStatusBanner({
        type: 'success',
        text: `Imported ${parsed.length} hospital record(s) from ${file.name}.`,
      });
    } catch (err) {
      setStatusBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to import CSV records.',
      });
    } finally {
      setSeedingProgress(null);
    }
  };

  const handleExportCsv = () => {
    const csv = exportHospitalsToCsv(filteredHospitals);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bengaluru-hospital-database-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSaveHospitalForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }

    const cleanId = formState.hospitalId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    const cleanName = clampStr(formState.hospitalName, 140);
    const cleanAddr = clampStr(formState.fullAddress, 240);
    const cleanArea = clampStr(formState.area, 80);
    const cleanCity = clampStr(formState.city, 60);
    const cleanPin = clampStr(formState.pincode, 12);
    const cleanPhone = clampStr(formState.contactNumber, 24);
    const cleanEmergency = clampStr(formState.emergencyContactNumber, 24);
    const cleanEmail = clampStr(formState.emailAddress, 120);
    const cleanBankDetails = clampStr(formState.bloodBankDetails, 200);
    const cleanGroups = clampStr(formState.availableBloodGroups, 80);
    const lat = Number.isFinite(formState.lat) ? formState.lat : 12.9716;
    const lng = Number.isFinite(formState.lng) ? formState.lng : 77.5946;
    const safeMapUrl = normalizeGoogleMapsUrl(formState.googleMapsUrl, lat, lng);

    if (
      cleanId.length < 2 ||
      cleanName.length < 2 ||
      cleanAddr.length < 4 ||
      cleanArea.length < 2 ||
      cleanCity.length < 2 ||
      cleanPin.length < 4 ||
      cleanPhone.length < 5
    ) {
      setStatusBanner({
        type: 'error',
        text: 'Please fill valid Hospital ID, Name, Full Address (4+ chars), Area, Pin Code, and Contact Number.',
      });
      return;
    }

    setSavingForm(true);
    setStatusBanner(null);

    try {
      if (modalMode === 'create') {
        const regStatus: HospitalRegistrationStatus = isAdmin
          ? formState.registrationStatus
          : 'registered';
        const verStatus: HospitalVerificationStatus = isAdmin
          ? formState.verificationStatus
          : 'pending';
        const regDate =
          regStatus === 'registered'
            ? formState.registrationDate && formState.registrationDate.length === 10
              ? formState.registrationDate
              : new Date().toISOString().slice(0, 10)
            : '';

        await setDoc(doc(db, 'hospitalDirectory', cleanId), {
          hospitalId: cleanId,
          ownerUid: user.uid,
          hospitalName: cleanName,
          hospitalType: formState.hospitalType,
          fullAddress: cleanAddr,
          area: cleanArea,
          city: cleanCity,
          pincode: cleanPin,
          lat,
          lng,
          googleMapsUrl: safeMapUrl,
          contactNumber: cleanPhone,
          emailAddress: cleanEmail,
          hasBloodBank: formState.hasBloodBank,
          bloodBankDetails: cleanBankDetails,
          availableBloodGroups: cleanGroups,
          emergencyContactNumber: cleanEmergency,
          registrationStatus: regStatus,
          registrationDate: regDate,
          verificationStatus: verStatus,
          inviteCount: 0,
          invitedAt: '',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        setStatusBanner({
          type: 'success',
          text: `${cleanName} (${cleanId}) added to Hospital Database.`,
        });
      } else if (modalMode === 'claim' && editingRecord) {
        const today = new Date().toISOString().slice(0, 10);
        await updateDoc(doc(db, 'hospitalDirectory', editingRecord.id), {
          ownerUid: user.uid,
          hospitalName: cleanName,
          hospitalType: formState.hospitalType,
          fullAddress: cleanAddr,
          area: cleanArea,
          city: cleanCity,
          pincode: cleanPin,
          lat,
          lng,
          googleMapsUrl: safeMapUrl,
          contactNumber: cleanPhone,
          emailAddress: cleanEmail,
          hasBloodBank: formState.hasBloodBank,
          bloodBankDetails: cleanBankDetails,
          availableBloodGroups: cleanGroups,
          emergencyContactNumber: cleanEmergency,
          registrationStatus: 'registered',
          registrationDate:
            formState.registrationDate && formState.registrationDate.length === 10
              ? formState.registrationDate
              : today,
          verificationStatus: isAdmin ? formState.verificationStatus : 'pending',
          updatedAt: serverTimestamp(),
        });

        setStatusBanner({
          type: 'success',
          text: `${cleanName} has been officially registered${isAdmin ? '' : ' and queued for admin verification'}.`,
        });
      } else if (modalMode === 'edit' && editingRecord) {
        const basePayload: Record<string, unknown> = {
          hospitalName: cleanName,
          hospitalType: formState.hospitalType,
          fullAddress: cleanAddr,
          area: cleanArea,
          city: cleanCity,
          pincode: cleanPin,
          lat,
          lng,
          googleMapsUrl: safeMapUrl,
          contactNumber: cleanPhone,
          emailAddress: cleanEmail,
          hasBloodBank: formState.hasBloodBank,
          bloodBankDetails: cleanBankDetails,
          availableBloodGroups: cleanGroups,
          emergencyContactNumber: cleanEmergency,
          updatedAt: serverTimestamp(),
        };

        if (isAdmin) {
          basePayload.registrationStatus = formState.registrationStatus;
          basePayload.verificationStatus = formState.verificationStatus;
          basePayload.registrationDate =
            formState.registrationStatus === 'registered'
              ? formState.registrationDate && formState.registrationDate.length === 10
                ? formState.registrationDate
                : new Date().toISOString().slice(0, 10)
              : '';
        }

        await updateDoc(doc(db, 'hospitalDirectory', editingRecord.id), basePayload);
        setStatusBanner({
          type: 'success',
          text: `Updated record for ${cleanName}.`,
        });
      }

      setModalMode(null);
      setEditingRecord(null);
    } catch (err) {
      setStatusBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unable to save hospital record.',
      });
      handleFirestoreError(err, OperationType.WRITE, `hospitalDirectory/${cleanId}`);
    } finally {
      setSavingForm(false);
    }
  };

  const handleAdminVerificationChange = async (
    record: HospitalDirectoryRecord,
    nextVerification: HospitalVerificationStatus
  ) => {
    if (!isAdmin) return;
    try {
      await updateDoc(doc(db, 'hospitalDirectory', record.id), {
        registrationStatus: 'registered',
        registrationDate:
          record.registrationDate || new Date().toISOString().slice(0, 10),
        verificationStatus: nextVerification,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `hospitalDirectory/${record.id}`
      );
    }
  };

  const handleLogInviteSent = async (record: HospitalDirectoryRecord) => {
    if (!user) return;
    try {
      await updateDoc(doc(db, 'hospitalDirectory', record.id), {
        invitedAt: new Date().toISOString().slice(0, 24),
        inviteCount: Math.min(1000, (record.inviteCount || 0) + 1),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `hospitalDirectory/${record.id}`
      );
    }
  };

  const handleDeleteHospital = async (recordId: string) => {
    if (!isAdmin) return;
    try {
      await deleteDoc(doc(db, 'hospitalDirectory', recordId));
      setConfirmDeleteId(null);
      setStatusBanner({
        type: 'success',
        text: `Removed hospital entry ${recordId}.`,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `hospitalDirectory/${recordId}`);
    }
  };

  const buildInviteUrlForHospital = (hospitalId: string) => {
    if (typeof window === 'undefined') return `?registerHospitalId=${hospitalId}`;
    return `${window.location.origin}${window.location.pathname}?registerHospitalId=${encodeURIComponent(hospitalId)}`;
  };

  const handleCopyInvite = async (record: HospitalDirectoryRecord) => {
    const inviteUrl = buildInviteUrlForHospital(record.hospitalId);
    const msg = buildHospitalInviteMessage({
      hospitalId: record.hospitalId,
      hospitalName: record.hospitalName,
      area: record.area,
      city: record.city,
      inviteUrl,
    });
    try {
      await navigator.clipboard.writeText(msg);
      setCopiedInviteId(record.hospitalId);
      setTimeout(() => setCopiedInviteId(null), 2000);
      await handleLogInviteSent(record);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Admin Action Controls */}
      <section className="pb-6 border-b border-[var(--page-border)] flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <p className="text-xs font-medium text-[var(--page-accent)] mb-2">
            Centralized Bengaluru Hospital Registry · Registered &amp; Non-Registered Management
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[var(--page-text)]">
            Hospital database &amp; admin directory
          </h1>
          <p className="mt-2 text-sm sm:text-base text-[var(--page-muted)] max-w-2xl">
            Tracks registered hospitals with verified profiles and instant emergency alert dispatch alongside non-registered Bengaluru hospitals (1,500 target capacity) with one-click registration invitations.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {isAdmin && (
            <>
              <button
                type="button"
                disabled={Boolean(seedingProgress?.active)}
                onClick={handleSeed1500Hospitals}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Database className="w-3.5 h-3.5" />
                {seedingProgress?.active
                  ? `Loading ${seedingProgress.done}/${seedingProgress.total}...`
                  : hospitals.length >= TARGET_BENGALURU_HOSPITALS
                    ? 'Refresh 1,500 Bengaluru Hospitals'
                    : 'Seed 1,500 Bengaluru Hospitals'}
              </button>

              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleCsvUpload}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => csvInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                Import CSV
              </button>
            </>
          )}

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredHospitals.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-200 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV ({filteredHospitals.length})
          </button>

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            {isAdmin ? 'Add Hospital' : 'Register My Hospital'}
          </button>
        </div>
      </section>

      {/* Admin Dashboard KPI Row (Requirement 5) */}
      <section aria-label="Hospital Database Statistics" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Total Hospitals</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {kpis.total.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            {kpis.coveragePct}% of 1,500 target
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Registered Hospitals</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-emerald-700">
            {kpis.registered.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Official alert partners</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Non-Registered</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-amber-700">
            {kpis.notRegistered.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Ready for invitation</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Verified Hospitals</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-sky-700">
            {kpis.verified.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Admin verified</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">Pending Approval</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-rose-700">
            {kpis.pending.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Awaiting verification</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-xs text-slate-500">With Blood Bank</p>
          <p className="mt-1 text-2xl font-bold font-mono tabular-nums text-slate-900">
            {kpis.withBloodBank.toLocaleString()}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">On-site storage units</p>
        </div>
      </section>

      {statusBanner && (
        <div
          className={`rounded-xl px-4 py-3 text-xs flex items-center justify-between gap-3 border ${
            statusBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{statusBanner.text}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            aria-label="Close message"
            className="p-1 hover:opacity-75 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Search & Category Tabs */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist">
            {(
              [
                { id: 'all', label: `All (${kpis.total})` },
                { id: 'registered', label: `Registered (${kpis.registered})` },
                { id: 'not_registered', label: `Non-Registered (${kpis.notRegistered})` },
                { id: 'pending', label: `Pending Approval (${kpis.pending})` },
              ] as Array<{ id: CategoryTab; label: string }>
            ).map((tab) => {
              const active = categoryTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setCategoryTab(tab.id)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                    active
                      ? 'bg-rose-700 text-white border-rose-800'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span>Rows per page:</span>
            <select
              value={pageSize}
              onChange={(e) => setPageSize(Number(e.target.value))}
              className="px-2 py-1 border border-slate-200 rounded bg-white font-mono"
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Hospital ID, Name, Area, Pincode, Phone or Email..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
            />
          </div>

          <select
            value={areaFilter}
            onChange={(e) => setAreaFilter(e.target.value)}
            className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
          >
            <option value="ALL">All Bengaluru Areas ({uniqueAreas.length})</option>
            {uniqueAreas.map((area) => (
              <option key={area} value={area}>
                {area}
              </option>
            ))}
          </select>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | HospitalType)}
            className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
          >
            <option value="all">All Hospital Types</option>
            <option value="government">Government Hospitals</option>
            <option value="private">Private Hospitals</option>
          </select>

          <select
            value={bloodBankFilter}
            onChange={(e) => setBloodBankFilter(e.target.value as 'all' | 'yes' | 'no')}
            className="px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
          >
            <option value="all">All Blood Bank Status</option>
            <option value="yes">Has Blood Bank</option>
            <option value="no">No Dedicated Blood Bank</option>
          </select>
        </div>
      </section>

      {/* Hospital Records Directory */}
      {loadingDirectory ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center text-sm text-slate-500">
          Loading Bengaluru hospital directory...
        </div>
      ) : paginatedHospitals.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <Building2 className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-900">
            {hospitals.length === 0
              ? 'No hospitals loaded in database yet'
              : 'No hospitals match your current filters'}
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {hospitals.length === 0
              ? isAdmin
                ? 'Click "Seed 1,500 Bengaluru Hospitals" above to populate all government and private hospital records across Bengaluru.'
                : 'Sign in as administrator or click "Register My Hospital" to add your hospital.'
              : 'Try clearing the search term or switching category tabs.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {paginatedHospitals.map((h) => {
            const isRegistered = h.registrationStatus === 'registered';
            const isOwner = Boolean(user && h.ownerUid === user.uid);
            const canEdit = isAdmin || (isRegistered && isOwner);
            const dirsUrl = buildGoogleMapsDirectionsUrl(h.lat, h.lng);

            return (
              <article
                key={h.id}
                className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3 hover:border-slate-300 transition-colors"
              >
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="px-2 py-0.5 font-mono font-semibold bg-slate-100 text-slate-800 border border-slate-200 rounded">
                        {h.hospitalId}
                      </span>
                      <span
                        className={`px-2 py-0.5 font-semibold rounded border capitalize ${
                          h.hospitalType === 'government'
                            ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        {h.hospitalType}
                      </span>
                      {isRegistered ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 rounded">
                          <CheckCircle2 className="w-3 h-3" />
                          Registered
                          {h.registrationDate ? ` · ${h.registrationDate}` : ''}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 font-semibold bg-amber-50 text-amber-800 border border-amber-200 rounded">
                          <AlertTriangle className="w-3 h-3" />
                          Not Registered
                        </span>
                      )}

                      {h.verificationStatus === 'verified' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 font-semibold bg-sky-50 text-sky-800 border border-sky-200 rounded">
                          <ShieldCheck className="w-3 h-3" />
                          Verified
                        </span>
                      ) : h.verificationStatus === 'pending' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 font-semibold bg-rose-50 text-rose-800 border border-rose-200 rounded">
                          <Clock className="w-3 h-3" />
                          Pending Verification
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 font-medium bg-slate-100 text-slate-600 border border-slate-200 rounded">
                          <ShieldAlert className="w-3 h-3" />
                          Unverified Directory Entry
                        </span>
                      )}
                    </div>

                    <h3 className="text-base font-semibold text-slate-900">
                      {h.hospitalName}
                    </h3>

                    <p className="text-xs text-slate-600 flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-rose-700 shrink-0 mt-0.5" />
                      <span>
                        {h.fullAddress} · <strong>{h.area}</strong>, {h.city} ({h.pincode})
                      </span>
                    </p>
                  </div>

                  {/* Right Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <a
                      href={h.googleMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg whitespace-nowrap"
                    >
                      <MapPin className="w-3.5 h-3.5" />
                      Maps Link
                      <ExternalLink className="w-3 h-3" />
                    </a>

                    <a
                      href={dirsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap"
                    >
                      Navigate
                    </a>

                    {isRegistered ? (
                      <button
                        type="button"
                        onClick={() => onCreateAlertForHospital(h)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        <Send className="w-3.5 h-3.5" />
                        Emergency Blood Request
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            if (!user) {
                              onSignIn();
                              return;
                            }
                            setInviteTarget(h);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg cursor-pointer whitespace-nowrap"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          Invite to Register
                          {(h.inviteCount ?? 0) > 0 ? ` (${h.inviteCount})` : ''}
                        </button>

                        <button
                          type="button"
                          onClick={() => openClaimOrEditModal(h, 'claim')}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer whitespace-nowrap"
                        >
                          Register Hospital
                        </button>
                      </>
                    )}

                    {isAdmin && h.verificationStatus !== 'verified' && (
                      <button
                        type="button"
                        onClick={() => handleAdminVerificationChange(h, 'verified')}
                        className="px-2.5 py-1.5 text-xs font-semibold text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        Approve &amp; Verify
                      </button>
                    )}

                    {isAdmin && h.verificationStatus === 'verified' && (
                      <button
                        type="button"
                        onClick={() => handleAdminVerificationChange(h, 'pending')}
                        className="px-2.5 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg cursor-pointer whitespace-nowrap"
                      >
                        Set Pending
                      </button>
                    )}

                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => openClaimOrEditModal(h, 'edit')}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit
                      </button>
                    )}

                    {isAdmin &&
                      (confirmDeleteId === h.id ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleDeleteHospital(h.id)}
                            className="px-2 py-1.5 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="px-2 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(h.id)}
                          aria-label={`Delete ${h.hospitalName}`}
                          className="p-1.5 text-slate-400 hover:text-rose-700 border border-slate-200 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      ))}
                  </div>
                </div>

                {/* Metadata Grid: Contact, Email, Blood Bank, Blood Groups, Emergency Phone */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-3 border-t border-slate-100 text-xs">
                  <div className="bg-slate-50 border border-slate-100 rounded-lg px-3 py-2">
                    <p className="text-[11px] text-slate-500">Contact &amp; Emergency</p>
                    <p className="font-mono text-slate-800 font-medium mt-0.5 flex items-center gap-1">
                      <Phone className="w-3 h-3 text-slate-500 shrink-0" />
                      {h.contactNumber}
                    </p>
                    {h.emergencyContactNumber && (
                      <p className="font-mono text-rose-700 font-semibold mt-0.5">
                        24x7 Emergency: {h.emergencyContactNumber}
                      </p>
                    )}
                  </div>

                  <div className="bg-slate-50 border border-slate-100 rounded-lg px-3 py-2">
                    <p className="text-[11px] text-slate-500">Official Email</p>
                    <p className="text-slate-800 font-medium mt-0.5 truncate flex items-center gap-1">
                      <Mail className="w-3 h-3 text-slate-500 shrink-0" />
                      {h.emailAddress || 'Not listed'}
                    </p>
                    <p className="font-mono text-[11px] text-slate-500 mt-0.5">
                      GPS: {h.lat.toFixed(4)}, {h.lng.toFixed(4)}
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-100 rounded-lg px-3 py-2">
                    <p className="text-[11px] text-slate-500">Blood Bank Details</p>
                    <p className="text-slate-800 font-medium mt-0.5">
                      {h.hasBloodBank ? 'Available' : 'No On-Site Bank'}
                    </p>
                    <p className="text-[11px] text-slate-600 mt-0.5 line-clamp-2">
                      {h.bloodBankDetails || 'General hospital care'}
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-100 rounded-lg px-3 py-2">
                    <p className="text-[11px] text-slate-500">Available Blood Groups</p>
                    <p className="font-mono text-slate-800 font-semibold mt-0.5">
                      {h.availableBloodGroups || (h.hasBloodBank ? 'Standard 8 Groups' : 'Referral Only')}
                    </p>
                  </div>
                </div>
              </article>
            );
          })}

          {/* Pagination Footer */}
          <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <span>
              Showing {(safePage - 1) * pageSize + 1}–
              {Math.min(safePage * pageSize, filteredHospitals.length)} of{' '}
              <strong>{filteredHospitals.length.toLocaleString()}</strong> hospitals
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>
              <span className="font-mono font-semibold text-slate-800">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 rounded-lg bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Invite Non-Registered Hospital Modal */}
      {inviteTarget && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Invite hospital to register"
        >
          <div className="bg-white border border-slate-200 rounded-2xl max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-emerald-700">
                  Invite Non-Registered Hospital
                </p>
                <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                  {inviteTarget.hospitalName}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {inviteTarget.hospitalId} · {inviteTarget.area}, {inviteTarget.city}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInviteTarget(null)}
                className="p-1.5 text-slate-400 hover:text-slate-800 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs text-slate-700 space-y-2">
              <p className="font-medium text-slate-900">Invitation Message Preview:</p>
              <p className="leading-relaxed break-words">
                {buildHospitalInviteMessage({
                  hospitalId: inviteTarget.hospitalId,
                  hospitalName: inviteTarget.hospitalName,
                  area: inviteTarget.area,
                  city: inviteTarget.city,
                  inviteUrl: buildInviteUrlForHospital(inviteTarget.hospitalId),
                })}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-2">
              <a
                href={buildWhatsAppUrl(
                  inviteTarget.contactNumber,
                  buildHospitalInviteMessage({
                    hospitalId: inviteTarget.hospitalId,
                    hospitalName: inviteTarget.hospitalName,
                    area: inviteTarget.area,
                    city: inviteTarget.city,
                    inviteUrl: buildInviteUrlForHospital(inviteTarget.hospitalId),
                  })
                )}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => void handleLogInviteSent(inviteTarget)}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg"
              >
                <MessageCircle className="w-4 h-4" />
                Send WhatsApp Invite
              </a>

              {inviteTarget.emailAddress && (
                <a
                  href={`mailto:${encodeURIComponent(inviteTarget.emailAddress)}?subject=${encodeURIComponent(
                    `Vitalis Blood Network Registration Invite (${inviteTarget.hospitalId})`
                  )}&body=${encodeURIComponent(
                    buildHospitalInviteMessage({
                      hospitalId: inviteTarget.hospitalId,
                      hospitalName: inviteTarget.hospitalName,
                      area: inviteTarget.area,
                      city: inviteTarget.city,
                      inviteUrl: buildInviteUrlForHospital(inviteTarget.hospitalId),
                    })
                  )}`}
                  onClick={() => void handleLogInviteSent(inviteTarget)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg"
                >
                  <Mail className="w-4 h-4" />
                  Send Email Invite
                </a>
              )}

              <button
                type="button"
                onClick={() => handleCopyInvite(inviteTarget)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedInviteId === inviteTarget.hospitalId ? 'Copied & Logged' : 'Copy Invite Link'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit / Claim Hospital Modal */}
      {modalMode && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label="Hospital record form"
        >
          <div className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full p-6 my-8 space-y-4 shadow-xl">
            <div className="flex items-start justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  {modalMode === 'create'
                    ? isAdmin
                      ? 'Add Hospital to Bengaluru Database'
                      : 'Register Your Hospital Profile'
                    : modalMode === 'claim'
                      ? 'Register & Verify Listed Hospital'
                      : 'Edit Hospital Details'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  All hospital fields, GPS coordinates, blood bank capacity, and verification statuses are stored securely in Firestore.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setModalMode(null);
                  setEditingRecord(null);
                }}
                className="p-1.5 text-slate-400 hover:text-slate-800 rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveHospitalForm} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hospital ID
                  </label>
                  <input
                    type="text"
                    required
                    disabled={modalMode !== 'create'}
                    value={formState.hospitalId}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, hospitalId: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg disabled:bg-slate-100"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hospital Name
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    maxLength={140}
                    value={formState.hospitalName}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, hospitalName: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Hospital Type
                  </label>
                  <select
                    value={formState.hospitalType}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        hospitalType: e.target.value as HospitalType,
                      }))
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="private">Private</option>
                    <option value="government">Government</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Bengaluru Area / Locality
                  </label>
                  <input
                    type="text"
                    required
                    list="blr-localities"
                    value={formState.area}
                    onChange={(e) => {
                      const nextArea = e.target.value;
                      const locMatch = BENGALURU_LOCALITIES.find(
                        (l) => l.area.toLowerCase() === nextArea.toLowerCase()
                      );
                      setFormState((s) => ({
                        ...s,
                        area: nextArea,
                        pincode: locMatch ? locMatch.pincode : s.pincode,
                        lat: locMatch ? locMatch.lat : s.lat,
                        lng: locMatch ? locMatch.lng : s.lng,
                        googleMapsUrl: locMatch
                          ? normalizeGoogleMapsUrl('', locMatch.lat, locMatch.lng)
                          : s.googleMapsUrl,
                      }));
                    }}
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                  <datalist id="blr-localities">
                    {BENGALURU_LOCALITIES.map((loc) => (
                      <option key={loc.area} value={loc.area} />
                    ))}
                  </datalist>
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
                    value={formState.pincode}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, pincode: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Full Hospital Address
                </label>
                <input
                  type="text"
                  required
                  minLength={4}
                  maxLength={240}
                  value={formState.fullAddress}
                  onChange={(e) =>
                    setFormState((s) => ({ ...s, fullAddress: e.target.value }))
                  }
                  placeholder="Street, building, landmark, locality, Bengaluru"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Main Contact Number
                  </label>
                  <input
                    type="tel"
                    required
                    minLength={5}
                    maxLength={24}
                    value={formState.contactNumber}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, contactNumber: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Emergency Contact Number
                  </label>
                  <input
                    type="tel"
                    maxLength={24}
                    value={formState.emergencyContactNumber}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        emergencyContactNumber: e.target.value,
                      }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    maxLength={120}
                    value={formState.emailAddress}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, emailAddress: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Latitude
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    value={formState.lat}
                    onChange={(e) => {
                      const nextLat = Number(e.target.value);
                      setFormState((s) => ({
                        ...s,
                        lat: nextLat,
                        googleMapsUrl: normalizeGoogleMapsUrl('', nextLat, s.lng),
                      }));
                    }}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Longitude
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    value={formState.lng}
                    onChange={(e) => {
                      const nextLng = Number(e.target.value);
                      setFormState((s) => ({
                        ...s,
                        lng: nextLng,
                        googleMapsUrl: normalizeGoogleMapsUrl('', s.lat, nextLng),
                      }));
                    }}
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Google Maps URL
                  </label>
                  <input
                    type="url"
                    maxLength={240}
                    value={formState.googleMapsUrl}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, googleMapsUrl: e.target.value }))
                    }
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 mb-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formState.hasBloodBank}
                      onChange={(e) =>
                        setFormState((s) => ({ ...s, hasBloodBank: e.target.checked }))
                      }
                      className="w-4 h-4 accent-rose-700 rounded"
                    />
                    Has On-Site Blood Bank
                  </label>
                  <input
                    type="text"
                    maxLength={200}
                    value={formState.bloodBankDetails}
                    onChange={(e) =>
                      setFormState((s) => ({ ...s, bloodBankDetails: e.target.value }))
                    }
                    placeholder="Blood bank accreditation / unit details"
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5">
                    Available Blood Groups
                  </label>
                  <input
                    type="text"
                    maxLength={80}
                    value={formState.availableBloodGroups}
                    onChange={(e) =>
                      setFormState((s) => ({
                        ...s,
                        availableBloodGroups: e.target.value,
                      }))
                    }
                    placeholder="A+, A-, B+, B-, AB+, AB-, O+, O-"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg"
                  />
                </div>
              </div>

              {isAdmin && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Registration Status
                    </label>
                    <select
                      value={formState.registrationStatus}
                      onChange={(e) =>
                        setFormState((s) => ({
                          ...s,
                          registrationStatus: e.target.value as HospitalRegistrationStatus,
                        }))
                      }
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded bg-white"
                    >
                      <option value="registered">Registered</option>
                      <option value="not_registered">Not Registered</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Verification Status
                    </label>
                    <select
                      value={formState.verificationStatus}
                      onChange={(e) =>
                        setFormState((s) => ({
                          ...s,
                          verificationStatus: e.target.value as HospitalVerificationStatus,
                        }))
                      }
                      className="w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded bg-white"
                    >
                      <option value="verified">Verified</option>
                      <option value="pending">Pending</option>
                      <option value="unverified">Unverified</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Registration Date
                    </label>
                    <input
                      type="date"
                      value={formState.registrationDate}
                      onChange={(e) =>
                        setFormState((s) => ({ ...s, registrationDate: e.target.value }))
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded bg-white"
                    />
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setModalMode(null);
                    setEditingRecord(null);
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingForm}
                  className="px-5 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg cursor-pointer"
                >
                  {savingForm
                    ? 'Saving...'
                    : modalMode === 'claim'
                      ? 'Complete Hospital Registration'
                      : modalMode === 'create'
                        ? 'Save Hospital Record'
                        : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
