import React, { useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  Building2,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  Eye,
  MapPin,
  MessageCircle,
  MessageSquare,
  Phone,
  Plus,
  Search,
  Stethoscope,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  BLOOD_GROUPS,
  CITY_PRESETS,
  MIN_DONOR_AGE,
  SAMPLE_BLOOD_CAMPS,
  computeCooldownStatus,
  getUpcomingIsoDate,
  isDonorAgeEligible,
  resolveAreaCoordinates,
  type BloodBank,
  type BloodCamp,
  type BloodGroup,
  type CampPost,
  type CampPostComment,
  type CampPostLike,
  type CampRegistration,
  type DonorProfile,
  type UserAccount,
} from '../types/blood';
import { CampMediaFeed } from './CampMediaFeed';
import {
  clampInt,
  clampStr,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  buildBloodCampMessage,
  buildSmsUrl,
  buildWhatsAppUrl,
} from '../lib/messaging';

interface BloodCampsViewProps {
  user: User | null;
  userAccount: UserAccount | null;
  donorProfile: DonorProfile | null;
  bloodBanks: BloodBank[];
  camps: BloodCamp[];
  campPosts: CampPost[];
  campPostLikes: CampPostLike[];
  campPostComments: CampPostComment[];
  initialSubTab?: 'schedules' | 'feed';
  initialComposePost?: boolean;
  onSignIn: () => void;
  onNotifyEmergency: (payload: {
    title: string;
    message: string;
    phone?: string;
  }) => void;
}

const TIME_SLOTS = [
  '09:00 - 11:00',
  '11:00 - 13:00',
  '13:30 - 15:30',
  '15:30 - 17:30',
];

export function BloodCampsView({
  user,
  userAccount,
  donorProfile,
  bloodBanks,
  camps,
  campPosts,
  campPostLikes,
  campPostComments,
  initialSubTab = 'schedules',
  initialComposePost = false,
  onSignIn,
  onNotifyEmergency,
}: BloodCampsViewProps) {
  const [activeTab, setActiveTab] = useState<'schedules' | 'feed'>(initialSubTab);
  const [showPostForm, setShowPostForm] = useState(false);
  const [selectedCamp, setSelectedCamp] = useState<BloodCamp | null>(null);

  useEffect(() => {
    setActiveTab(initialSubTab);
  }, [initialSubTab]);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [organizerFilter, setOrganizerFilter] = useState<'all' | 'doctor' | 'hospital'>('all');
  const [statusFilter, setStatusFilter] = useState<'active' | 'completed' | 'all'>('active');

  // Post camp form fields
  const [campTitle, setCampTitle] = useState('');
  const [organizerType, setOrganizerType] = useState<'doctor' | 'hospital'>(
    userAccount?.role === 'hospital' ? 'hospital' : 'doctor'
  );
  const [doctorName, setDoctorName] = useState('');
  const [hospitalName, setHospitalName] = useState(
    bloodBanks[0]?.name || "St. John's Medical College Blood Centre"
  );
  const [campDate, setCampDate] = useState(() => getUpcomingIsoDate(5));
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('16:00');
  const [city, setCity] = useState(userAccount?.city || 'Bengaluru');
  const [venue, setVenue] = useState('');
  const [pincode, setPincode] = useState(userAccount?.pincode || '560001');
  const [targetUnits, setTargetUnits] = useState(120);
  const [bloodGroupsNeeded, setBloodGroupsNeeded] = useState('All Blood Groups');
  const [helplinePhone, setHelplinePhone] = useState(userAccount?.phone || '+91 80 2206 5000');
  const [initialStatus, setInitialStatus] = useState<'upcoming' | 'ongoing'>('upcoming');
  const [notes, setNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [formMsg, setFormMsg] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // RSVP slot booking state for the selected camp detail view
  const [campRegistrations, setCampRegistrations] = useState<CampRegistration[]>([]);
  const [myRsvp, setMyRsvp] = useState<CampRegistration | null>(null);
  const [rsvpName, setRsvpName] = useState(
    donorProfile?.displayName || userAccount?.displayName || user?.displayName || ''
  );
  const [rsvpBloodGroup, setRsvpBloodGroup] = useState<BloodGroup>(
    donorProfile?.bloodGroup || 'O+'
  );
  const [rsvpSlot, setRsvpSlot] = useState(TIME_SLOTS[0]);
  const [savingRsvp, setSavingRsvp] = useState(false);
  const [rsvpMsg, setRsvpMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!rsvpName && (donorProfile?.displayName || userAccount?.displayName || user?.displayName)) {
      setRsvpName(donorProfile?.displayName || userAccount?.displayName || user?.displayName || '');
    }
    if (donorProfile?.bloodGroup) {
      setRsvpBloodGroup(donorProfile.bloodGroup);
    }
  }, [donorProfile, userAccount, user, rsvpName]);

  // Real-time listener for selected camp RSVP (donor's own or all if organizer)
  useEffect(() => {
    if (!user || !selectedCamp) {
      setCampRegistrations([]);
      setMyRsvp(null);
      return;
    }

    if (selectedCamp.ownerUid === user.uid) {
      const unsubList = onSnapshot(
        collection(db, 'bloodCamps', selectedCamp.id, 'registrations'),
        (snap) => {
          const rows: CampRegistration[] = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CampRegistration, 'id'>),
          }));
          setCampRegistrations(rows);
          setMyRsvp(rows.find((r) => r.donorUid === user.uid) || null);
        },
        (err) =>
          handleFirestoreError(
            err,
            OperationType.LIST,
            `bloodCamps/${selectedCamp.id}/registrations`
          )
      );
      return () => unsubList();
    }

    const unsubOwn = onSnapshot(
      doc(db, 'bloodCamps', selectedCamp.id, 'registrations', user.uid),
      (snap) => {
        if (snap.exists()) {
          const rec: CampRegistration = {
            id: snap.id,
            ...(snap.data() as Omit<CampRegistration, 'id'>),
          };
          setMyRsvp(rec);
          setCampRegistrations([rec]);
        } else {
          setMyRsvp(null);
          setCampRegistrations([]);
        }
      },
      (err) =>
        handleFirestoreError(
          err,
          OperationType.GET,
          `bloodCamps/${selectedCamp.id}/registrations/${user.uid}`
        )
    );
    return () => unsubOwn();
  }, [user, selectedCamp]);

  const myCooldown = useMemo(
    () => (donorProfile ? computeCooldownStatus(donorProfile.lastDonationDate) : null),
    [donorProfile]
  );

  const canRsvpEligible = useMemo(() => {
    if (!donorProfile) return true;
    const ageOk = isDonorAgeEligible(donorProfile.age);
    const cdOk = myCooldown ? myCooldown.isCooldownClear : true;
    return ageOk && cdOk && donorProfile.healthEligible;
  }, [donorProfile, myCooldown]);

  const missingSampleCamps = useMemo(() => {
    return SAMPLE_BLOOD_CAMPS.filter(
      (preset) => !camps.some((c) => c.campTitle === preset.campTitle)
    );
  }, [camps]);

  const sortedAndFilteredCamps = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...camps]
      .filter((c) => {
        if (statusFilter === 'active') {
          if (c.status !== 'upcoming' && c.status !== 'ongoing') return false;
        } else if (statusFilter === 'completed') {
          if (c.status !== 'completed') return false;
        }
        if (organizerFilter !== 'all' && c.organizerType !== organizerFilter) {
          return false;
        }
        if (q) {
          const hit =
            c.campTitle.toLowerCase().includes(q) ||
            c.doctorName.toLowerCase().includes(q) ||
            c.hospitalName.toLowerCase().includes(q) ||
            c.city.toLowerCase().includes(q) ||
            c.venue.toLowerCase().includes(q) ||
            c.pincode.toLowerCase().includes(q) ||
            c.bloodGroupsNeeded.toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => a.campDate.localeCompare(b.campDate));
  }, [camps, searchQuery, organizerFilter, statusFilter]);

  const upcomingCount = useMemo(
    () => camps.filter((c) => c.status === 'upcoming' || c.status === 'ongoing').length,
    [camps]
  );

  const doctorLedCount = useMemo(
    () => camps.filter((c) => c.organizerType === 'doctor' && (c.status === 'upcoming' || c.status === 'ongoing')).length,
    [camps]
  );

  const hospitalLedCount = useMemo(
    () => camps.filter((c) => c.organizerType === 'hospital' && (c.status === 'upcoming' || c.status === 'ongoing')).length,
    [camps]
  );

  const handleLoadSampleCamps = async () => {
    if (!user) {
      onSignIn();
      return;
    }
    setSeeding(true);
    setFormError(null);
    setFormMsg(null);
    try {
      for (const preset of missingSampleCamps) {
        const campId = `camp_${preset.slug}_${user.uid.slice(0, 8)}`;
        await setDoc(doc(db, 'bloodCamps', campId), {
          ownerUid: user.uid,
          campTitle: preset.campTitle,
          organizerType: preset.organizerType,
          doctorName: preset.doctorName,
          hospitalName: preset.hospitalName,
          campDate: getUpcomingIsoDate(preset.daysFromToday),
          startTime: preset.startTime,
          endTime: preset.endTime,
          city: preset.city,
          venue: preset.venue,
          pincode: preset.pincode,
          lat: preset.lat,
          lng: preset.lng,
          targetUnits: preset.targetUnits,
          bloodGroupsNeeded: preset.bloodGroupsNeeded,
          helplinePhone: preset.helplinePhone,
          status: preset.status,
          notes: preset.notes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setFormMsg(`Published ${missingSampleCamps.length} upcoming doctor & hospital blood donation camps.`);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, 'bloodCamps');
      } catch (wrapped) {
        setFormError(wrapped instanceof Error ? wrapped.message : 'Unable to load sample camps.');
      }
    } finally {
      setSeeding(false);
    }
  };

  const handlePostCamp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }
    setFormError(null);
    setFormMsg(null);

    const cleanTitle = clampStr(campTitle, 120);
    const cleanDoctor = clampStr(doctorName, 80);
    const cleanHospital = clampStr(hospitalName, 100);
    const cleanCity = clampStr(city, 60);
    const cleanVenue = clampStr(venue, 120);
    const cleanPin = clampStr(pincode, 12);
    const cleanGroups = clampStr(bloodGroupsNeeded, 80);
    const cleanPhone = clampStr(helplinePhone, 24);
    const cleanNotes = clampStr(notes, 300);

    if (
      cleanTitle.length < 3 ||
      cleanDoctor.length < 2 ||
      cleanHospital.length < 2 ||
      campDate.length !== 10 ||
      cleanCity.length < 2 ||
      cleanVenue.length < 2 ||
      cleanPin.length < 4 ||
      cleanPhone.length < 5
    ) {
      setFormError(
        'Please complete camp title, doctor name, hospital/clinic, date, city, venue, pin code, and helpline phone.'
      );
      return;
    }

    setSubmitting(true);
    const campId = `camp_${Date.now()}_${user.uid.slice(0, 6)}`;
    const coords = resolveAreaCoordinates(cleanCity, cleanVenue);

    try {
      await setDoc(doc(db, 'bloodCamps', campId), {
        ownerUid: user.uid,
        campTitle: cleanTitle,
        organizerType,
        doctorName: cleanDoctor,
        hospitalName: cleanHospital,
        campDate,
        startTime: clampStr(startTime, 10) || '09:00',
        endTime: clampStr(endTime, 10) || '16:00',
        city: cleanCity,
        venue: cleanVenue,
        pincode: cleanPin,
        lat: coords.lat,
        lng: coords.lng,
        targetUnits: clampInt(targetUnits, 5, 2000),
        bloodGroupsNeeded: cleanGroups || 'All Blood Groups',
        helplinePhone: cleanPhone,
        status: initialStatus,
        notes: cleanNotes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const msg = buildBloodCampMessage({
        campTitle: cleanTitle,
        organizerType,
        doctorName: cleanDoctor,
        hospitalName: cleanHospital,
        campDate,
        startTime: clampStr(startTime, 10) || '09:00',
        endTime: clampStr(endTime, 10) || '16:00',
        venue: cleanVenue,
        city: cleanCity,
        pincode: cleanPin,
        bloodGroupsNeeded: cleanGroups || 'All Blood Groups',
        helplinePhone: cleanPhone,
      });

      setFormMsg(`Published blood donation camp "${cleanTitle}" scheduled for ${campDate}.`);
      setCampTitle('');
      setVenue('');
      setNotes('');
      setShowPostForm(false);

      onNotifyEmergency({
        title: `New Blood Donation Camp Posted: ${cleanTitle}`,
        message: msg,
        phone: cleanPhone,
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, `bloodCamps/${campId}`);
      } catch (wrapped) {
        setFormError(wrapped instanceof Error ? wrapped.message : 'Unable to post blood donation camp.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateCampStatus = async (
    camp: BloodCamp,
    nextStatus: 'upcoming' | 'ongoing' | 'completed' | 'cancelled'
  ) => {
    if (!user) {
      onSignIn();
      return;
    }
    try {
      await updateDoc(doc(db, 'bloodCamps', camp.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      if (selectedCamp?.id === camp.id) {
        setSelectedCamp({ ...camp, status: nextStatus });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `bloodCamps/${camp.id}`);
    }
  };

  const handleDeleteCamp = async (campId: string) => {
    if (!user) return;
    try {
      await deleteDoc(doc(db, 'bloodCamps', campId));
      if (selectedCamp?.id === campId) {
        setSelectedCamp(null);
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `bloodCamps/${campId}`);
    }
  };

  const handleRsvpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }
    if (!selectedCamp) return;

    const cleanName = clampStr(rsvpName, 80);
    if (cleanName.length < 2) {
      setRsvpMsg('Please enter your donor name before booking a slot.');
      return;
    }
    if (!canRsvpEligible) {
      setRsvpMsg(
        'Your donor profile is currently within the 2-year donation cooldown or marked ineligible.'
      );
      return;
    }

    setSavingRsvp(true);
    setRsvpMsg(null);
    const rsvpRef = doc(db, 'bloodCamps', selectedCamp.id, 'registrations', user.uid);

    try {
      if (myRsvp) {
        await updateDoc(rsvpRef, {
          preferredSlot: clampStr(rsvpSlot, 40),
          status: 'registered',
          updatedAt: serverTimestamp(),
        });
        setRsvpMsg(`Updated your donor slot to ${rsvpSlot}.`);
      } else {
        await setDoc(rsvpRef, {
          campId: selectedCamp.id,
          campOwnerUid: selectedCamp.ownerUid,
          donorUid: user.uid,
          donorName: cleanName,
          bloodGroup: rsvpBloodGroup,
          preferredSlot: clampStr(rsvpSlot, 40),
          status: 'registered',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setRsvpMsg(`Slot reserved (${rsvpSlot}) for ${selectedCamp.campTitle}.`);
      }
    } catch (err) {
      try {
        handleFirestoreError(
          err,
          OperationType.WRITE,
          `bloodCamps/${selectedCamp.id}/registrations/${user.uid}`
        );
      } catch (wrapped) {
        setRsvpMsg(wrapped instanceof Error ? wrapped.message : 'Unable to save donor slot.');
      }
    } finally {
      setSavingRsvp(false);
    }
  };

  const handleCancelRsvp = async () => {
    if (!user || !selectedCamp || !myRsvp) return;
    setSavingRsvp(true);
    try {
      await updateDoc(
        doc(db, 'bloodCamps', selectedCamp.id, 'registrations', user.uid),
        {
          status: 'cancelled',
          updatedAt: serverTimestamp(),
        }
      );
      setRsvpMsg('Your donor slot RSVP was cancelled.');
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `bloodCamps/${selectedCamp.id}/registrations/${user.uid}`
      );
    } finally {
      setSavingRsvp(false);
    }
  };

  const handleMarkCheckedIn = async (reg: CampRegistration) => {
    if (!user || !selectedCamp) return;
    try {
      await updateDoc(
        doc(db, 'bloodCamps', selectedCamp.id, 'registrations', reg.donorUid),
        {
          status: 'checked_in',
          updatedAt: serverTimestamp(),
        }
      );
    } catch (err) {
      handleFirestoreError(
        err,
        OperationType.UPDATE,
        `bloodCamps/${selectedCamp.id}/registrations/${reg.donorUid}`
      );
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--page-text)]">
            Upcoming Blood Donation Camps
          </h1>
          <p className="mt-1 text-sm text-[var(--page-muted)]">
            Browse, view schedules, book donor slots, or post upcoming blood donation camps organized by doctors and hospitals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {missingSampleCamps.length > 0 && (
            <button
              type="button"
              onClick={handleLoadSampleCamps}
              disabled={seeding}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-medium text-slate-900 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
            >
              <Calendar className="w-3.5 h-3.5 text-indigo-700" />
              {seeding
                ? 'Loading Camps...'
                : `Load Doctor & Hospital Camps (${missingSampleCamps.length})`}
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('feed')}
            className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[42px] text-sm font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg whitespace-nowrap cursor-pointer"
          >
            <Camera className="w-4 h-4" />
            Camp Photos & Vlogs ({campPosts.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setActiveTab('schedules');
              setShowPostForm((prev) => !prev);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 min-h-[42px] text-sm font-semibold text-white bg-indigo-700 hover:bg-indigo-800 rounded-lg whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {showPostForm ? 'Close Camp Form' : 'Post Blood Donation Camp'}
          </button>
        </div>
      </div>

      {/* Sub-Section Switcher */}
      <div className="bg-white border border-slate-200 rounded-xl p-1.5 inline-flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setActiveTab('schedules')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
            activeTab === 'schedules'
              ? 'bg-indigo-700 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Calendar className="w-3.5 h-3.5" />
          Upcoming Camp Schedules ({camps.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('feed')}
          className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
            activeTab === 'feed'
              ? 'bg-rose-700 text-white'
              : 'text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Camera className="w-3.5 h-3.5" />
          Camp Feed: Photos, Videos & Vlogs ({campPosts.length})
        </button>
      </div>

      {activeTab === 'feed' ? (
        <CampMediaFeed
          user={user}
          userAccount={userAccount}
          camps={camps}
          campPosts={campPosts}
          campPostLikes={campPostLikes}
          campPostComments={campPostComments}
          onSignIn={onSignIn}
          onNotifyEmergency={onNotifyEmergency}
          initialComposeOpen={initialComposePost}
        />
      ) : (
        <>

      {/* KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-500">Upcoming & Ongoing Camps</p>
            <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {upcomingCount}
            </p>
          </div>
          <Calendar className="w-6 h-6 text-indigo-600" />
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-500">Doctor-Led Drives</p>
            <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {doctorLedCount}
            </p>
          </div>
          <Stethoscope className="w-6 h-6 text-rose-600" />
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex items-center justify-between">
          <div>
            <p className="text-xs text-slate-500">Hospital Blood Camps</p>
            <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
              {hospitalLedCount}
            </p>
          </div>
          <Building2 className="w-6 h-6 text-emerald-600" />
        </div>
      </section>

      {formError && (
        <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">
          {formError}
        </p>
      )}
      {formMsg && (
        <p className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">
          {formMsg}
        </p>
      )}

      {/* Post Upcoming Blood Donation Camp Form */}
      {showPostForm && (
        <form
          onSubmit={handlePostCamp}
          className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Post Upcoming Blood Donation Camp
              </h2>
              <p className="text-xs text-slate-500">
                Publish a verified schedule organized by a physician or regional hospital so nearby donors can RSVP and share alerts.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPostForm(false)}
              aria-label="Close post camp form"
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {!user && (
            <div className="bg-indigo-50 border border-indigo-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-indigo-950">
                Sign in with Google to publish a doctor or hospital blood donation camp.
              </p>
              <button
                type="button"
                onClick={onSignIn}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-indigo-700 hover:bg-indigo-800 rounded-lg whitespace-nowrap cursor-pointer"
              >
                Sign In Now
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div className="sm:col-span-2 lg:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Camp Title
              </label>
              <input
                type="text"
                required
                value={campTitle}
                onChange={(e) => setCampTitle(e.target.value)}
                placeholder="e.g. City Central Cardiology & Red Cross Blood Camp"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Organized By
              </label>
              <select
                value={organizerType}
                onChange={(e) => setOrganizerType(e.target.value as 'doctor' | 'hospital')}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-700"
              >
                <option value="doctor">Doctor / Medical Officer</option>
                <option value="hospital">Hospital / Blood Bank</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Supervising Doctor Name
              </label>
              <input
                type="text"
                required
                value={doctorName}
                onChange={(e) => setDoctorName(e.target.value)}
                placeholder="e.g. Dr. Kavitha Rao (MD)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Hospital / Clinic Partner
              </label>
              <input
                type="text"
                required
                value={hospitalName}
                onChange={(e) => setHospitalName(e.target.value)}
                placeholder="e.g. St. John's Medical College Blood Centre"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Camp Helpline Phone
              </label>
              <input
                type="tel"
                required
                value={helplinePhone}
                onChange={(e) => setHelplinePhone(e.target.value)}
                placeholder="+91 80 2206 5000"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Camp Date
              </label>
              <input
                type="date"
                required
                value={campDate}
                onChange={(e) => setCampDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Start Time
                </label>
                <input
                  type="time"
                  required
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="w-full px-2.5 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  End Time
                </label>
                <input
                  type="time"
                  required
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="w-full px-2.5 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Camp Status
              </label>
              <select
                value={initialStatus}
                onChange={(e) => setInitialStatus(e.target.value as 'upcoming' | 'ongoing')}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-700"
              >
                <option value="upcoming">Upcoming</option>
                <option value="ongoing">Ongoing Today</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                City
              </label>
              <select
                value={city}
                onChange={(e) => {
                  const next = e.target.value;
                  setCity(next);
                  const preset = CITY_PRESETS.find((c) => c.city === next);
                  if (preset) setPincode(preset.pincode);
                }}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-700"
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
                Venue / Hall / Locality
              </label>
              <input
                type="text"
                required
                value={venue}
                onChange={(e) => setVenue(e.target.value)}
                placeholder="e.g. Main Auditorium, Koramangala"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Pin Code
                </label>
                <input
                  type="text"
                  required
                  value={pincode}
                  onChange={(e) => setPincode(e.target.value)}
                  className="w-full px-2.5 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-indigo-700"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Target Units
                </label>
                <input
                  type="number"
                  min={5}
                  max={2000}
                  required
                  value={targetUnits}
                  onChange={(e) => setTargetUnits(Number(e.target.value))}
                  className="w-full px-2.5 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-indigo-700"
                />
              </div>
            </div>

            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Blood Groups Needed
              </label>
              <input
                type="text"
                required
                value={bloodGroupsNeeded}
                onChange={(e) => setBloodGroupsNeeded(e.target.value)}
                placeholder="e.g. All Blood Groups (Priority: O-, A-)"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Clinical Notes / Facilities
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. Free Hb test, refreshments & donor certificate"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-slate-100">
            <p className="text-xs text-slate-500">
              Standard donor rules apply: Donors must be aged {MIN_DONOR_AGE}+ and adhere to the 2-year donation interval.
            </p>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2.5 text-sm font-semibold text-white bg-indigo-700 hover:bg-indigo-800 disabled:opacity-60 rounded-xl whitespace-nowrap cursor-pointer"
            >
              {submitting ? 'Publishing Camp...' : 'Publish Blood Donation Camp'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Filter Toolbar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by camp name, doctor, hospital, city, venue, or pin code..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-indigo-700"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium">
            {(['all', 'doctor', 'hospital'] as const).map((type) => (
              <button
                key={type}
                type="button"
                onClick={() => setOrganizerFilter(type)}
                className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  organizerFilter === type
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {type === 'all' ? 'All Organizers' : type === 'doctor' ? 'Doctor-Led' : 'Hospital'}
              </button>
            ))}
          </div>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'active' | 'completed' | 'all')}
            aria-label="Filter camps by status"
            className="px-3 py-2 text-xs font-medium border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-indigo-700"
          >
            <option value="active">Upcoming & Ongoing</option>
            <option value="completed">Completed Camps</option>
            <option value="all">All Statuses</option>
          </select>
        </div>
      </section>

      {/* Selected Camp Detailed View & Donor Slot Booking Drawer */}
      {selectedCamp && (
        <section
          aria-label="Selected blood camp details"
          className="bg-white border-2 border-indigo-600 rounded-2xl p-6 space-y-5"
        >
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
            <div className="space-y-1.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide rounded-md ${
                    selectedCamp.organizerType === 'doctor'
                      ? 'bg-rose-50 text-rose-800 border border-rose-200'
                      : 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                  }`}
                >
                  {selectedCamp.organizerType === 'doctor' ? 'Doctor-Led Camp' : 'Hospital Camp'}
                </span>
                <span
                  className={`px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide rounded-md ${
                    selectedCamp.status === 'ongoing'
                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                      : selectedCamp.status === 'upcoming'
                        ? 'bg-sky-50 text-sky-800 border border-sky-200'
                        : 'bg-slate-100 text-slate-700 border border-slate-200'
                  }`}
                >
                  {selectedCamp.status}
                </span>
              </div>
              <h2 className="text-xl font-bold text-slate-900">{selectedCamp.campTitle}</h2>
              <p className="text-sm text-slate-700">
                Organized by <strong>{selectedCamp.doctorName}</strong> · {selectedCamp.hospitalName}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setSelectedCamp(null);
                setRsvpMsg(null);
              }}
              aria-label="Close camp details"
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
              <p className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                Date & Hours
              </p>
              <p className="font-semibold text-slate-900 font-mono">{selectedCamp.campDate}</p>
              <p className="text-xs text-slate-600 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5" />
                {selectedCamp.startTime} – {selectedCamp.endTime}
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
              <p className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-rose-600" />
                Venue & Location
              </p>
              <p className="font-semibold text-slate-900">{selectedCamp.venue}</p>
              <p className="text-xs text-slate-600">
                {selectedCamp.city} · Pin {selectedCamp.pincode} · ({selectedCamp.lat.toFixed(3)}, {selectedCamp.lng.toFixed(3)})
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-1.5">
              <p className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-emerald-600" />
                Helpline & Target
              </p>
              <p className="font-semibold text-slate-900">{selectedCamp.helplinePhone}</p>
              <p className="text-xs text-slate-600">
                Target: <span className="font-mono font-semibold">{selectedCamp.targetUnits}</span> units · Needed: {selectedCamp.bloodGroupsNeeded}
              </p>
            </div>
          </div>

          {selectedCamp.notes && (
            <p className="text-xs text-slate-700 bg-indigo-50/60 border border-indigo-100 rounded-xl px-4 py-3 leading-relaxed">
              {selectedCamp.notes}
            </p>
          )}

          {/* Share / Notify Actions */}
          {(() => {
            const shareMsg = buildBloodCampMessage(selectedCamp);
            return (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <a
                  href={buildWhatsAppUrl(selectedCamp.helplinePhone, shareMsg)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg whitespace-nowrap"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  WhatsApp Camp Info
                </a>
                <a
                  href={buildSmsUrl(selectedCamp.helplinePhone, shareMsg)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-sky-600 hover:bg-sky-700 rounded-lg whitespace-nowrap"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  Normal SMS
                </a>
                <button
                  type="button"
                  onClick={() =>
                    onNotifyEmergency({
                      title: `Blood Camp Reminder: ${selectedCamp.campTitle}`,
                      message: shareMsg,
                      phone: selectedCamp.helplinePhone,
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
                >
                  <BellRing className="w-3.5 h-3.5" />
                  Send App Notification
                </button>
              </div>
            );
          })()}

          {/* Donor Slot RSVP Section */}
          {(selectedCamp.status === 'upcoming' || selectedCamp.status === 'ongoing') && (
            <div className="pt-4 border-t border-slate-100 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-indigo-700" />
                  Reserve Donor Slot at This Camp
                </h3>
                <span className="text-xs text-slate-500">
                  Eligibility: Age {MIN_DONOR_AGE}+ · Once every 2 years
                </span>
              </div>

              {!user ? (
                <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-slate-700">
                    Sign in with Google to reserve your blood donation slot at this camp.
                  </p>
                  <button
                    type="button"
                    onClick={onSignIn}
                    className="px-3.5 py-1.5 text-xs font-medium text-white bg-indigo-700 hover:bg-indigo-800 rounded-lg cursor-pointer"
                  >
                    Sign In to Book Slot
                  </button>
                </div>
              ) : (
                <form
                  onSubmit={handleRsvpSubmit}
                  className="bg-slate-50 border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end"
                >
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Donor Name
                    </label>
                    <input
                      type="text"
                      required
                      value={rsvpName}
                      onChange={(e) => setRsvpName(e.target.value)}
                      disabled={Boolean(myRsvp)}
                      placeholder="Your full name"
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">
                      Blood Group
                    </label>
                    <select
                      value={rsvpBloodGroup}
                      disabled={Boolean(myRsvp)}
                      onChange={(e) => setRsvpBloodGroup(e.target.value as BloodGroup)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white font-mono disabled:bg-slate-100"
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
                      Preferred Time Slot
                    </label>
                    <select
                      value={rsvpSlot}
                      onChange={(e) => setRsvpSlot(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                    >
                      {TIME_SLOTS.map((slot) => (
                        <option key={slot} value={slot}>
                          {slot}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={savingRsvp || !canRsvpEligible}
                      className="flex-1 px-4 py-2 text-xs font-semibold text-white bg-indigo-700 hover:bg-indigo-800 disabled:opacity-50 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      {savingRsvp
                        ? 'Saving...'
                        : myRsvp
                          ? 'Update Slot'
                          : 'Book Donor Slot'}
                    </button>
                    {myRsvp && myRsvp.status === 'registered' && (
                      <button
                        type="button"
                        onClick={handleCancelRsvp}
                        disabled={savingRsvp}
                        className="px-3 py-2 text-xs font-medium text-rose-700 bg-white hover:bg-rose-50 border border-rose-200 rounded-lg cursor-pointer"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                </form>
              )}

              {rsvpMsg && (
                <p className="text-xs font-medium text-indigo-900 bg-indigo-50 border border-indigo-200 rounded-lg px-3 py-2">
                  {rsvpMsg}
                </p>
              )}
              {myRsvp && (
                <p className="text-xs text-emerald-800 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  Your status: <strong className="capitalize">{myRsvp.status.replace('_', ' ')}</strong> · Slot {myRsvp.preferredSlot} ({myRsvp.bloodGroup})
                </p>
              )}

              {/* Organizer Roster */}
              {user && selectedCamp.ownerUid === user.uid && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <p className="text-xs font-semibold text-slate-800">
                    Registered Donors ({campRegistrations.length})
                  </p>
                  {campRegistrations.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No donors have reserved slots for this camp yet.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {campRegistrations.map((reg) => (
                        <div
                          key={reg.id}
                          className="bg-white border border-slate-200 rounded-lg px-3 py-2 flex items-center justify-between gap-2 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-slate-900">
                              {reg.donorName} ({reg.bloodGroup})
                            </p>
                            <p className="text-slate-500">
                              Slot {reg.preferredSlot} · {reg.status}
                            </p>
                          </div>
                          {reg.status === 'registered' && (
                            <button
                              type="button"
                              onClick={() => handleMarkCheckedIn(reg)}
                              className="px-2.5 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded cursor-pointer"
                            >
                              Check In
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* Camps Directory Grid */}
      {sortedAndFilteredCamps.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
          <h2 className="text-base font-semibold text-slate-900">
            No blood donation camps match this filter
          </h2>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            {camps.length === 0
              ? 'Post a new upcoming blood donation camp organized by a doctor or hospital, or load the sample upcoming camps.'
              : 'Clear your search box or switch the organizer/status filter to view more camps.'}
          </p>
          <div className="flex flex-wrap justify-center gap-2.5 pt-1">
            {missingSampleCamps.length > 0 && (
              <button
                type="button"
                onClick={handleLoadSampleCamps}
                disabled={seeding}
                className="px-4 py-2 text-xs font-medium text-white bg-indigo-700 hover:bg-indigo-800 rounded-lg cursor-pointer"
              >
                {seeding ? 'Loading Camps...' : 'Load Sample Doctor & Hospital Camps'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowPostForm(true)}
              className="px-4 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Post New Blood Camp
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {sortedAndFilteredCamps.map((camp) => {
            const isOwner = Boolean(user && camp.ownerUid === user.uid);
            const campMsg = buildBloodCampMessage(camp);
            const isSelected = selectedCamp?.id === camp.id;

            return (
              <article
                key={camp.id}
                className={`bg-white rounded-2xl p-5 border flex flex-col justify-between gap-4 transition-colors ${
                  isSelected
                    ? 'border-indigo-600 ring-2 ring-indigo-600/15'
                    : 'border-slate-200 hover:border-indigo-300'
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold rounded-md ${
                          camp.organizerType === 'doctor'
                            ? 'bg-rose-50 text-rose-800 border border-rose-200'
                            : 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                        }`}
                      >
                        {camp.organizerType === 'doctor' ? (
                          <Stethoscope className="w-3 h-3" />
                        ) : (
                          <Building2 className="w-3 h-3" />
                        )}
                        {camp.organizerType === 'doctor' ? 'Doctor-Led' : 'Hospital Camp'}
                      </span>
                      <span
                        className={`px-2 py-1 text-[11px] font-semibold uppercase rounded-md ${
                          camp.status === 'ongoing'
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : camp.status === 'upcoming'
                              ? 'bg-sky-50 text-sky-800 border border-sky-200'
                              : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {camp.status}
                      </span>
                    </div>

                    <div className="text-right shrink-0">
                      <p className="text-xs font-mono font-semibold text-indigo-700">
                        {camp.campDate}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {camp.startTime} – {camp.endTime}
                      </p>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-base font-bold text-slate-900 leading-snug">
                      {camp.campTitle}
                    </h3>
                    <p className="text-xs text-slate-700 mt-1">
                      <strong>{camp.doctorName}</strong> · {camp.hospitalName}
                    </p>
                  </div>

                  <div className="bg-slate-50 border border-slate-100 rounded-xl p-3 space-y-1 text-xs text-slate-600">
                    <p className="flex items-start gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-rose-600 shrink-0 mt-0.5" />
                      <span>
                        {camp.venue}, {camp.city} ({camp.pincode})
                      </span>
                    </p>
                    <p className="flex items-center justify-between gap-2 pt-1">
                      <span>Needed: <strong className="text-slate-800">{camp.bloodGroupsNeeded}</strong></span>
                      <span className="font-mono font-semibold text-slate-800">
                        Goal: {camp.targetUnits} units
                      </span>
                    </p>
                  </div>

                  {camp.notes && (
                    <p className="text-xs text-slate-600 line-clamp-2">{camp.notes}</p>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCamp(camp);
                        setRsvpMsg(null);
                      }}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-indigo-700 hover:bg-indigo-800 rounded-lg whitespace-nowrap cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      View Details & Book Slot
                    </button>

                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <a
                        href={buildWhatsAppUrl(camp.helplinePhone, campMsg)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-lg whitespace-nowrap"
                      >
                        <MessageCircle className="w-3 h-3" />
                        WhatsApp
                      </a>
                      <a
                        href={buildSmsUrl(camp.helplinePhone, campMsg)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg whitespace-nowrap"
                      >
                        <MessageSquare className="w-3 h-3" />
                        SMS
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          onNotifyEmergency({
                            title: `Upcoming Blood Camp: ${camp.campTitle}`,
                            message: campMsg,
                            phone: camp.helplinePhone,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
                      >
                        <BellRing className="w-3 h-3" />
                        Notify
                      </button>
                    </div>
                  </div>

                  {isOwner && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
                      <span className="text-slate-500">Organizer actions:</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {camp.status === 'upcoming' && (
                          <button
                            type="button"
                            onClick={() => handleUpdateCampStatus(camp, 'ongoing')}
                            className="px-2.5 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded cursor-pointer"
                          >
                            Mark Ongoing
                          </button>
                        )}
                        {(camp.status === 'upcoming' || camp.status === 'ongoing') && (
                          <button
                            type="button"
                            onClick={() => handleUpdateCampStatus(camp, 'completed')}
                            className="px-2.5 py-1 font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                          >
                            Mark Completed
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeleteCamp(camp.id)}
                          aria-label={`Delete ${camp.campTitle}`}
                          className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
        </>
      )}
    </div>
  );
}
