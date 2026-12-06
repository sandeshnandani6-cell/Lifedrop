import { useEffect, useMemo, useState } from 'react';
import { APIProvider } from '@vis.gl/react-google-maps';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import {
  AlertTriangle,
  BellRing,
  Droplet,
  MessageCircle,
  MessageSquare,
  Palette,
  X,
} from 'lucide-react';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  signInWithGoogle,
} from './lib/firebase';
import {
  buildGoogleMapsPlaceUrl,
  buildSmsUrl,
  buildWhatsAppUrl,
  triggerBrowserNotification,
  triggerSmsDispatch,
} from './lib/messaging';
import {
  COMPATIBLE_DONORS,
  computeCooldownStatus,
  isDonorAgeEligible,
  type AvailableDbDonor,
  type BloodBank,
  type BloodCamp,
  type BloodGroup,
  type BloodTransaction,
  type CampPost,
  type CampPostComment,
  type CampPostLike,
  type DonationRecord,
  type DonorPrivateContact,
  type DonorProfile,
  type DonorRecord,
  type EmergencyAlert,
  type HospitalDirectoryRecord,
  type NavSection,
  type RecipientRecord,
  type UserAccount,
} from './types/blood';
import { Header } from './components/Header';
import { AuthRoleModal } from './components/AuthRoleModal';
import { BloodAvailabilityView } from './components/BloodAvailabilityView';
import { DonorsRecipientsView } from './components/DonorsRecipientsView';
import { BloodCampsView } from './components/BloodCampsView';
import { EmergencyAlertsView } from './components/EmergencyAlertsView';
import { HospitalConsoleView } from './components/HospitalConsoleView';
import { DonorCertificatesView } from './components/DonorCertificatesView';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined) || '';

interface BackgroundPreset {
  id: string;
  label: string;
  hex: string;
}

const BACKGROUND_PRESETS: BackgroundPreset[] = [
  { id: 'donor-rose', label: 'Donor Rose', hex: '#ffe4e6' },
  { id: 'coral-mist', label: 'Coral Mist', hex: '#ffedd5' },
  { id: 'warm-sand', label: 'Warm Sand', hex: '#fef3c7' },
  { id: 'clinical-mint', label: 'Clinical Mint', hex: '#d1fae5' },
  { id: 'sky-ward', label: 'Sky Ward', hex: '#dbeafe' },
  { id: 'soft-lavender', label: 'Soft Lavender', hex: '#ede9fe' },
  { id: 'ruby-velvet', label: 'Ruby Velvet', hex: '#7f1d1d' },
  { id: 'burgundy-night', label: 'Burgundy Night', hex: '#3b0a18' },
  { id: 'emerald-night', label: 'Emerald Night', hex: '#064e3b' },
  { id: 'midnight-slate', label: 'Midnight Slate', hex: '#0f172a' },
];

function isHexDark(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  if ([r, g, b].some((v) => Number.isNaN(v))) return false;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum < 0.45;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [activeSection, setActiveSection] = useState<NavSection>('availability');
  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Google Maps Demo Key quota state (Section 8 Case A)
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  // In-app + browser emergency notification state
  const [inAppNotice, setInAppNotice] = useState<{
    title: string;
    message: string;
    whatsappUrl: string;
    smsUrl: string;
    browserStatus: string;
  } | null>(null);

  // Page background color & blood donor visual backdrop state
  const [bgColor, setBgColor] = useState<string>(() => {
    try {
      return localStorage.getItem('vitalis_bg_color_v2') || '#ffe4e6';
    } catch {
      return '#ffe4e6';
    }
  });
  const [showDonorBackdrop, setShowDonorBackdrop] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('vitalis_donor_backdrop');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const isDarkBg = useMemo(() => isHexDark(bgColor), [bgColor]);

  useEffect(() => {
    document.documentElement.style.setProperty('--page-bg', bgColor);
    document.documentElement.classList.toggle('dark', isDarkBg);
    try {
      localStorage.setItem('vitalis_bg_color_v2', bgColor);
    } catch {
      // Ignore storage write errors in restricted frames
    }
  }, [bgColor, isDarkBg]);

  useEffect(() => {
    try {
      localStorage.setItem('vitalis_donor_backdrop', String(showDonorBackdrop));
    } catch {
      // Ignore storage write errors
    }
  }, [showDonorBackdrop]);

  // Real-time Firestore state
  const [bloodBanks, setBloodBanks] = useState<BloodBank[]>([]);
  const [loadingBanks, setLoadingBanks] = useState(true);
  const [availableDonors, setAvailableDonors] = useState<DonorProfile[]>([]);
  const [publicDonorRecords, setPublicDonorRecords] = useState<DonorRecord[]>([]);
  const [myDonorRecords, setMyDonorRecords] = useState<DonorRecord[]>([]);
  const [publicRecipients, setPublicRecipients] = useState<RecipientRecord[]>([]);
  const [myRecipients, setMyRecipients] = useState<RecipientRecord[]>([]);
  const [userAccount, setUserAccount] = useState<UserAccount | null>(null);
  const [myDonorProfile, setMyDonorProfile] = useState<DonorProfile | null>(null);
  const [myPrivateContact, setMyPrivateContact] =
    useState<DonorPrivateContact | null>(null);
  const [activeAlerts, setActiveAlerts] = useState<EmergencyAlert[]>([]);
  const [myCreatedAlerts, setMyCreatedAlerts] = useState<EmergencyAlert[]>([]);
  const [donorDonations, setDonorDonations] = useState<DonationRecord[]>([]);
  const [hospitalDonations, setHospitalDonations] = useState<DonationRecord[]>([]);
  const [bloodTransactions, setBloodTransactions] = useState<BloodTransaction[]>([]);
  const [publicBloodCamps, setPublicBloodCamps] = useState<BloodCamp[]>([]);
  const [myBloodCamps, setMyBloodCamps] = useState<BloodCamp[]>([]);
  const [campPosts, setCampPosts] = useState<CampPost[]>([]);
  const [campPostLikes, setCampPostLikes] = useState<CampPostLike[]>([]);
  const [campPostComments, setCampPostComments] = useState<CampPostComment[]>([]);
  const [hospitalDirectory, setHospitalDirectory] = useState<HospitalDirectoryRecord[]>([]);

  // Cross-view prefill when clicking Request on a specific Blood Bank or Hospital Directory record
  const [preselectedBank, setPreselectedBank] = useState<BloodBank | null>(null);
  const [preselectedDirectoryHospital, setPreselectedDirectoryHospital] =
    useState<HospitalDirectoryRecord | null>(null);
  const [preselectedBloodGroup, setPreselectedBloodGroup] =
    useState<BloodGroup | null>(null);

  useEffect(() => {
    const handleQuota = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuota);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuota);
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // Public active blood banks stream
  useEffect(() => {
    const q = query(collection(db, 'bloodBanks'), where('isActive', '==', true));
    const unsub = onSnapshot(
      q,
      (snap) => {
        const items: BloodBank[] = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<BloodBank, 'id'>),
        }));
        setBloodBanks(items);
        setLoadingBanks(false);
      },
      (err) => {
        setLoadingBanks(false);
        handleFirestoreError(err, OperationType.LIST, 'bloodBanks');
      }
    );
    return () => unsub();
  }, []);

  // Public upcoming/ongoing/completed blood donation camps stream
  useEffect(() => {
    const q = query(
      collection(db, 'bloodCamps'),
      where('status', 'in', ['upcoming', 'ongoing', 'completed'])
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        setPublicBloodCamps(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BloodCamp, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'bloodCamps')
    );
    return () => unsub();
  }, []);

  // Public Instagram-style blood camp posts & comments streams
  useEffect(() => {
    const postsQuery = query(
      collection(db, 'campPosts'),
      where('mediaType', 'in', ['photo', 'video', 'vlog'])
    );
    const unsubPosts = onSnapshot(
      postsQuery,
      (snap) => {
        setCampPosts(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CampPost, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'campPosts')
    );

    const unsubComments = onSnapshot(
      collection(db, 'campPostComments'),
      (snap) => {
        setCampPostComments(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CampPostComment, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'campPostComments')
    );

    return () => {
      unsubPosts();
      unsubComments();
    };
  }, []);

  // Centralized Bengaluru Hospital Database stream for emergency alert routing
  const shouldListenDirectory =
    Boolean(user) || activeSection === 'alerts';

  useEffect(() => {
    if (!shouldListenDirectory) {
      return;
    }
    const dirQuery = query(
      collection(db, 'hospitalDirectory'),
      where('registrationStatus', 'in', ['registered', 'not_registered'])
    );
    const unsubDir = onSnapshot(
      dirQuery,
      (snap) => {
        setHospitalDirectory(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<HospitalDirectoryRecord, 'id'>),
          }))
        );
      },
      (err) => {
        handleFirestoreError(err, OperationType.LIST, 'hospitalDirectory');
      }
    );

    return () => {
      unsubDir();
    };
  }, [shouldListenDirectory]);

  // Authenticated user streams
  useEffect(() => {
    if (!authReady || !user) {
      setAvailableDonors([]);
      setPublicDonorRecords([]);
      setMyDonorRecords([]);
      setPublicRecipients([]);
      setMyRecipients([]);
      setUserAccount(null);
      setMyDonorProfile(null);
      setMyPrivateContact(null);
      setActiveAlerts([]);
      setMyCreatedAlerts([]);
      setDonorDonations([]);
      setHospitalDonations([]);
      setBloodTransactions([]);
      setMyBloodCamps([]);
      setCampPostLikes([]);
      return;
    }

    const unsubUser = onSnapshot(
      doc(db, 'users', user.uid),
      (snap) => {
        setUserAccount(snap.exists() ? (snap.data() as UserAccount) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${user.uid}`)
    );

    const unsubMyDonor = onSnapshot(
      doc(db, 'donors', user.uid),
      (snap) => {
        setMyDonorProfile(snap.exists() ? (snap.data() as DonorProfile) : null);
      },
      (err) => handleFirestoreError(err, OperationType.GET, `donors/${user.uid}`)
    );

    const unsubMyContact = onSnapshot(
      doc(db, 'donors', user.uid, 'private', 'contact'),
      (snap) => {
        setMyPrivateContact(
          snap.exists() ? (snap.data() as DonorPrivateContact) : null
        );
      },
      (err) =>
        handleFirestoreError(
          err,
          OperationType.GET,
          `donors/${user.uid}/private/contact`
        )
    );

    const donorsQuery = query(
      collection(db, 'donors'),
      where('isAvailable', '==', true),
      where('healthEligible', '==', true)
    );
    const unsubDonors = onSnapshot(
      donorsQuery,
      (snap) => {
        setAvailableDonors(
          snap.docs.map((d) => d.data() as DonorProfile)
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'donors')
    );

    const activeAlertsQuery = query(
      collection(db, 'emergencyAlerts'),
      where('status', '==', 'active')
    );
    const unsubAlerts = onSnapshot(
      activeAlertsQuery,
      (snap) => {
        setActiveAlerts(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<EmergencyAlert, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'emergencyAlerts')
    );

    const myAlertsQuery = query(
      collection(db, 'emergencyAlerts'),
      where('creatorUid', '==', user.uid)
    );
    const unsubMyAlerts = onSnapshot(
      myAlertsQuery,
      (snap) => {
        setMyCreatedAlerts(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<EmergencyAlert, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'emergencyAlerts')
    );

    const donorDonationsQuery = query(
      collection(db, 'donations'),
      where('donorUid', '==', user.uid)
    );
    const unsubDonorDonations = onSnapshot(
      donorDonationsQuery,
      (snap) => {
        setDonorDonations(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<DonationRecord, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'donations')
    );

    const hospitalDonationsQuery = query(
      collection(db, 'donations'),
      where('hospitalOwnerUid', '==', user.uid)
    );
    const unsubHospitalDonations = onSnapshot(
      hospitalDonationsQuery,
      (snap) => {
        setHospitalDonations(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<DonationRecord, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'donations')
    );

    const publicDonorRecordsQuery = query(
      collection(db, 'donorRecords'),
      where('isAvailable', '==', true),
      where('healthEligible', '==', true)
    );
    const unsubPublicDonorRecords = onSnapshot(
      publicDonorRecordsQuery,
      (snap) => {
        setPublicDonorRecords(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<DonorRecord, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'donorRecords')
    );

    const myDonorRecordsQuery = query(
      collection(db, 'donorRecords'),
      where('ownerUid', '==', user.uid)
    );
    const unsubMyDonorRecords = onSnapshot(
      myDonorRecordsQuery,
      (snap) => {
        setMyDonorRecords(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<DonorRecord, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'donorRecords')
    );

    const publicRecipientsQuery = query(
      collection(db, 'recipients'),
      where('status', 'in', ['open', 'matched'])
    );
    const unsubPublicRecipients = onSnapshot(
      publicRecipientsQuery,
      (snap) => {
        setPublicRecipients(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<RecipientRecord, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'recipients')
    );

    const myRecipientsQuery = query(
      collection(db, 'recipients'),
      where('ownerUid', '==', user.uid)
    );
    const unsubMyRecipients = onSnapshot(
      myRecipientsQuery,
      (snap) => {
        setMyRecipients(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<RecipientRecord, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'recipients')
    );

    const hospitalTxQuery = query(
      collection(db, 'bloodTransactions'),
      where('hospitalOwnerUid', '==', user.uid)
    );
    const unsubHospitalTx = onSnapshot(
      hospitalTxQuery,
      (snap) => {
        setBloodTransactions(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BloodTransaction, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'bloodTransactions')
    );

    const myCampsQuery = query(
      collection(db, 'bloodCamps'),
      where('ownerUid', '==', user.uid)
    );
    const unsubMyCamps = onSnapshot(
      myCampsQuery,
      (snap) => {
        setMyBloodCamps(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<BloodCamp, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'bloodCamps')
    );

    const unsubLikes = onSnapshot(
      collection(db, 'campPostLikes'),
      (snap) => {
        setCampPostLikes(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CampPostLike, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'campPostLikes')
    );

    return () => {
      unsubUser();
      unsubMyDonor();
      unsubMyContact();
      unsubDonors();
      unsubAlerts();
      unsubMyAlerts();
      unsubDonorDonations();
      unsubHospitalDonations();
      unsubPublicDonorRecords();
      unsubMyDonorRecords();
      unsubPublicRecipients();
      unsubMyRecipients();
      unsubHospitalTx();
      unsubMyCamps();
      unsubLikes();
    };
  }, [authReady, user]);

  // Merge active alerts + user's own archived alerts cleanly
  const combinedAlerts = useMemo(() => {
    const merged: Record<string, EmergencyAlert> = {};
    for (const a of activeAlerts) merged[a.id] = a;
    for (const a of myCreatedAlerts) merged[a.id] = a;
    return Object.values(merged);
  }, [activeAlerts, myCreatedAlerts]);

  const combinedDonorRecords = useMemo(() => {
    const merged: Record<string, DonorRecord> = {};
    for (const r of publicDonorRecords) merged[r.id] = r;
    for (const r of myDonorRecords) merged[r.id] = r;
    return Object.values(merged);
  }, [publicDonorRecords, myDonorRecords]);

  const combinedRecipients = useMemo(() => {
    const merged: Record<string, RecipientRecord> = {};
    for (const r of publicRecipients) merged[r.id] = r;
    for (const r of myRecipients) merged[r.id] = r;
    return Object.values(merged);
  }, [publicRecipients, myRecipients]);

  const combinedBloodCamps = useMemo(() => {
    const merged: Record<string, BloodCamp> = {};
    for (const c of publicBloodCamps) merged[c.id] = c;
    for (const c of myBloodCamps) merged[c.id] = c;
    return Object.values(merged);
  }, [publicBloodCamps, myBloodCamps]);

  const allAlertMatchDonors = useMemo(() => {
    const mapped: DonorProfile[] = combinedDonorRecords.map((r) => ({
      uid: r.id,
      displayName: r.donorName,
      bloodGroup: r.bloodGroup,
      city: r.city,
      pincode: r.pincode,
      lat: r.lat,
      lng: r.lng,
      healthEligible: r.healthEligible,
      isAvailable: r.isAvailable,
      lastDonationDate: r.lastDonationDate,
      totalDonations: 0,
      age: r.age,
      dateOfBirth: r.dateOfBirth,
      photoUrl: r.photoUrl,
      whatsappConsent: r.whatsappConsent ?? true,
      locationConsent: r.locationConsent ?? true,
    }));
    return [...availableDonors, ...mapped];
  }, [availableDonors, combinedDonorRecords]);

  const availableDbDonors = useMemo<AvailableDbDonor[]>(() => {
    const selfList: AvailableDbDonor[] = availableDonors
      .filter((d) => {
        const cooldown = computeCooldownStatus(d.lastDonationDate);
        return (
          d.isAvailable &&
          d.healthEligible &&
          isDonorAgeEligible(d.age, d.dateOfBirth) &&
          cooldown.isCooldownClear
        );
      })
      .map((d) => ({
        key: `self_${d.uid}`,
        source: 'self',
        docId: d.uid,
        ownerUid: d.uid,
        donorUidForCert: d.uid,
        displayName: d.displayName,
        bloodGroup: d.bloodGroup,
        city: d.city,
        pincode: d.pincode,
        lat: d.lat,
        lng: d.lng,
        lastDonationDate: d.lastDonationDate,
        totalDonations: d.totalDonations,
        age: d.age,
        dateOfBirth: d.dateOfBirth,
        healthEligible: d.healthEligible,
        isAvailable: d.isAvailable,
        photoUrl: d.photoUrl,
      }));

    const regList: AvailableDbDonor[] = combinedDonorRecords
      .filter((r) => {
        const cooldown = computeCooldownStatus(r.lastDonationDate);
        return (
          r.isAvailable &&
          r.healthEligible &&
          isDonorAgeEligible(r.age, r.dateOfBirth) &&
          cooldown.isCooldownClear
        );
      })
      .map((r) => ({
        key: `reg_${r.id}`,
        source: 'registry',
        docId: r.id,
        ownerUid: r.ownerUid,
        donorUidForCert: r.ownerUid,
        displayName: r.donorName,
        bloodGroup: r.bloodGroup,
        city: r.city,
        area: r.area,
        pincode: r.pincode,
        lat: r.lat,
        lng: r.lng,
        lastDonationDate: r.lastDonationDate,
        totalDonations: 0,
        age: r.age,
        dateOfBirth: r.dateOfBirth,
        healthEligible: r.healthEligible,
        isAvailable: r.isAvailable,
        photoUrl: r.photoUrl,
      }));

    return [...selfList, ...regList];
  }, [availableDonors, combinedDonorRecords]);

  // In-app urgent notification banner for matching eligible donors
  const matchingAlertForUser = useMemo(() => {
    if (!user || !myDonorProfile) return null;
    const cooldown = computeCooldownStatus(myDonorProfile.lastDonationDate);
    if (
      !myDonorProfile.isAvailable ||
      !myDonorProfile.healthEligible ||
      !isDonorAgeEligible(myDonorProfile.age, myDonorProfile.dateOfBirth) ||
      !cooldown.isCooldownClear
    ) {
      return null;
    }
    return (
      activeAlerts.find(
        (a) =>
          a.creatorUid !== user.uid &&
          COMPATIBLE_DONORS[a.bloodGroup].includes(myDonorProfile.bloodGroup)
      ) || null
    );
  }, [user, myDonorProfile, activeAlerts]);

  const handleSignIn = async () => {
    setAuthError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Unable to complete Google sign-in.'
      );
    }
  };

  const handleRaiseUrgentForBank = (
    bank: BloodBank,
    bloodGroup: BloodGroup | 'ALL'
  ) => {
    setPreselectedDirectoryHospital(null);
    setPreselectedBank(bank);
    setPreselectedBloodGroup(bloodGroup === 'ALL' ? 'O-' : bloodGroup);
    setActiveSection('alerts');
  };

  const handleEscalateRecipientToAlert = (recipient: RecipientRecord) => {
    const matchedBank = bloodBanks.find((b) => b.name === recipient.hospitalName);
    setPreselectedBank(
      matchedBank || {
        id: 'recipient_loc',
        ownerUid: recipient.ownerUid,
        name: recipient.hospitalName,
        licenseNumber: 'REG',
        city: recipient.city,
        pincode: recipient.pincode,
        address: `${recipient.area}, ${recipient.city}`,
        contactPhone: '',
        lat: recipient.lat,
        lng: recipient.lng,
        isActive: true,
        inventory: {
          'A+': 0,
          'A-': 0,
          'B+': 0,
          'B-': 0,
          'AB+': 0,
          'AB-': 0,
          'O+': 0,
          'O-': 0,
        },
      }
    );
    setPreselectedBloodGroup(recipient.bloodGroup);
    setActiveSection('alerts');
  };

  const handleNotifyEmergency = async (payload: {
    title: string;
    message: string;
    phone?: string;
  }) => {
    const status = await triggerBrowserNotification(payload.title, payload.message);
    setInAppNotice({
      title: payload.title,
      message: payload.message,
      whatsappUrl: buildWhatsAppUrl(payload.phone, payload.message),
      smsUrl: buildSmsUrl(payload.phone, payload.message),
      browserStatus:
        status === 'sent'
          ? 'In-app & browser notification delivered'
          : 'In-app notification active (WhatsApp & SMS links ready)',
    });
  };

  const content = (
    <div
      className="relative min-h-screen flex flex-col text-[var(--page-text)] transition-colors duration-200"
      style={{ backgroundColor: bgColor }}
    >
      {/* Ambient Single Blood Drop Visual Backdrop */}
      <div
        aria-hidden="true"
        className="no-print pointer-events-none fixed inset-0 z-0 overflow-hidden"
      >
        {showDonorBackdrop && (
          <img
            src="/src/assets/images/single_blood_drop_backdrop_1796298066329.jpg"
            alt=""
            referrerPolicy="no-referrer"
            className={`w-full h-full object-cover object-center transition-opacity duration-300 ${
              isDarkBg ? 'opacity-25' : 'opacity-35 mix-blend-multiply'
            }`}
          />
        )}
        <div
          className="absolute inset-0 transition-colors duration-200"
          style={{
            background: showDonorBackdrop
              ? `radial-gradient(circle at 50% 45%, ${bgColor}26 0%, ${bgColor}8c 60%, ${bgColor}d9 100%)`
              : bgColor,
          }}
        />
      </div>

      {mapsQuotaExceeded && (
        <div className="no-print relative z-50 bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <Header
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        user={user}
        onSignIn={handleSignIn}
        onOpenAccountModal={() => setAccountModalOpen(true)}
        activeAlertsCount={activeAlerts.length}
      />

      {authError && (
        <div className="no-print relative z-10 bg-rose-50 border-b border-rose-200 px-4 py-2.5 text-xs text-rose-800 text-center">
          {authError}
        </div>
      )}

      {matchingAlertForUser && activeSection !== 'alerts' && (
        <div className="no-print relative z-10 bg-rose-700 text-white px-4 py-2.5">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                Urgent {matchingAlertForUser.bloodGroup} match at{' '}
                <strong>{matchingAlertForUser.hospitalName}</strong> ({matchingAlertForUser.city}) ·{' '}
                {matchingAlertForUser.unitsNeeded} unit(s) needed
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(() => {
                const bannerMapsUrl =
                  matchingAlertForUser.googleMapsUrl ||
                  buildGoogleMapsPlaceUrl(matchingAlertForUser.lat, matchingAlertForUser.lng);
                const bannerText = `URGENT BLOOD MATCH: ${matchingAlertForUser.bloodGroup} (${matchingAlertForUser.unitsNeeded} unit(s)) needed at ${matchingAlertForUser.hospitalName}, ${matchingAlertForUser.city} (${matchingAlertForUser.pincode}). Google Maps Location: ${bannerMapsUrl}`;
                const waNum =
                  myPrivateContact?.whatsappPhone || myPrivateContact?.phone || userAccount?.phone;
                const smsNum = myPrivateContact?.phone || userAccount?.phone;
                return (
                  <>
                    <a
                      href={buildWhatsAppUrl(waNum, bannerText)}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => triggerSmsDispatch(smsNum, bannerText)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-md whitespace-nowrap"
                    >
                      <MessageCircle className="w-3.5 h-3.5" />
                      WhatsApp + Location + SMS
                    </a>
                    <a
                      href={buildSmsUrl(smsNum, bannerText)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-rose-900 hover:bg-rose-950 text-white rounded-md whitespace-nowrap"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      SMS
                    </a>
                  </>
                );
              })()}
              <button
                type="button"
                onClick={() => setActiveSection('alerts')}
                className="px-3 py-1 text-xs font-semibold bg-white text-rose-800 hover:bg-rose-50 rounded-md whitespace-nowrap cursor-pointer"
              >
                Respond Now
              </button>
            </div>
          </div>
        </div>
      )}

      {inAppNotice && (
        <div className="no-print relative z-20 bg-slate-900 text-white border-b border-slate-800 px-4 py-3">
          <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-start gap-2.5 min-w-0">
              <BellRing className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <p className="font-semibold text-white">
                  {inAppNotice.title} · <span className="font-normal text-slate-300">{inAppNotice.browserStatus}</span>
                </p>
                <p className="text-slate-200 mt-0.5 break-words">{inAppNotice.message}</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <a
                href={inAppNotice.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => triggerSmsDispatch(null, inAppNotice.message)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg whitespace-nowrap"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                Send WhatsApp + SMS
              </a>
              <a
                href={inAppNotice.smsUrl}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium bg-sky-600 hover:bg-sky-500 text-white rounded-lg whitespace-nowrap"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                Normal SMS
              </a>
              <button
                type="button"
                onClick={() => setInAppNotice(null)}
                aria-label="Dismiss notification"
                className="p-1 text-slate-400 hover:text-white rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Workspace Role & Background Appearance Bar */}
      <div className="no-print relative z-10 bg-white/90 backdrop-blur-sm border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
          <div className="flex flex-wrap items-center gap-2">
            {user ? (
              <>
                <span>
                  Signed in as <strong className="text-slate-900">{userAccount?.displayName || user.displayName}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span className="capitalize">
                  Role: {userAccount?.role || 'Patient'}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {userAccount?.city || 'Bengaluru'} ({userAccount?.pincode || '560001'})
                </span>
                {userAccount?.phone && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono text-slate-900">{userAccount.phone}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => setAccountModalOpen(true)}
                  className="text-xs font-medium text-rose-700 hover:text-rose-800 cursor-pointer whitespace-nowrap"
                >
                  Switch Role / Edit Profile
                </button>
              </>
            ) : (
              <span>Blood Donor Coordination Portal · Choose backdrop & theme color</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span className="inline-flex items-center gap-1 text-slate-500 whitespace-nowrap">
              <Palette className="w-3.5 h-3.5" />
              Background:
            </span>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Background color presets">
              {BACKGROUND_PRESETS.map((preset) => {
                const isSelected = bgColor.toLowerCase() === preset.hex.toLowerCase();
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => setBgColor(preset.hex)}
                    title={preset.label}
                    aria-label={`Set background to ${preset.label}`}
                    aria-pressed={isSelected}
                    className={`w-6 h-6 rounded-full border transition-transform cursor-pointer focus-visible:outline-2 focus-visible:outline-rose-700 ${
                      isSelected
                        ? 'ring-2 ring-rose-700 ring-offset-1 border-slate-900 scale-105'
                        : 'border-slate-300 hover:scale-105'
                    }`}
                    style={{ backgroundColor: preset.hex }}
                  />
                );
              })}
              <label
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-medium text-slate-700 cursor-pointer whitespace-nowrap"
                title="Pick custom background color"
              >
                <input
                  type="color"
                  value={bgColor}
                  onChange={(e) => setBgColor(e.target.value)}
                  aria-label="Pick custom background color"
                  className="w-4 h-4 p-0 border-0 bg-transparent cursor-pointer"
                />
                <span>Custom</span>
              </label>
            </div>

            <button
              type="button"
              onClick={() => setShowDonorBackdrop((prev) => !prev)}
              aria-pressed={showDonorBackdrop}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                showDonorBackdrop
                  ? 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                  : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Droplet className="w-3.5 h-3.5" />
              {showDonorBackdrop ? 'Blood Drop Backdrop: On' : 'Blood Drop Backdrop: Off'}
            </button>
          </div>
        </div>
      </div>

      <main className="relative z-10 flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8">
        {activeSection === 'availability' && (
          <BloodAvailabilityView
            user={user}
            userAccount={userAccount}
            bloodBanks={bloodBanks}
            donors={availableDonors}
            donorRecords={combinedDonorRecords}
            recipients={combinedRecipients}
            loadingData={loadingBanks}
            onSignIn={handleSignIn}
            onNavigate={(sec) => setActiveSection(sec)}
            onRaiseUrgentForBank={handleRaiseUrgentForBank}
            onNotifyEmergency={handleNotifyEmergency}
            hasMapsKey={Boolean(MAPS_API_KEY)}
          />
        )}

        {activeSection === 'donors-recipients' && (
          <DonorsRecipientsView
            user={user}
            userAccount={userAccount}
            bloodBanks={bloodBanks}
            selfDonors={availableDonors}
            donorRecords={combinedDonorRecords}
            recipients={combinedRecipients}
            onSignIn={handleSignIn}
            onOpenAvailability={() => setActiveSection('availability')}
            onEscalateRecipientToAlert={handleEscalateRecipientToAlert}
            onNotifyEmergency={handleNotifyEmergency}
          />
        )}

        {activeSection === 'camps' && (
          <BloodCampsView
            user={user}
            userAccount={userAccount}
            donorProfile={myDonorProfile}
            bloodBanks={bloodBanks}
            camps={combinedBloodCamps}
            campPosts={campPosts}
            campPostLikes={campPostLikes}
            campPostComments={campPostComments}
            onSignIn={handleSignIn}
            onNotifyEmergency={handleNotifyEmergency}
          />
        )}

        {activeSection === 'alerts' && (
          <EmergencyAlertsView
            user={user}
            userAccount={userAccount}
            donorProfile={myDonorProfile}
            donorPrivateContact={myPrivateContact}
            bloodBanks={bloodBanks}
            hospitalDirectory={hospitalDirectory}
            donors={allAlertMatchDonors}
            alerts={combinedAlerts}
            preselectedBank={preselectedBank}
            preselectedDirectoryHospital={preselectedDirectoryHospital}
            preselectedBloodGroup={preselectedBloodGroup}
            hasMapsKey={Boolean(MAPS_API_KEY)}
            onSignIn={handleSignIn}
            onNotifyEmergency={handleNotifyEmergency}
          />
        )}

        {activeSection === 'hospital' && (
          <HospitalConsoleView
            user={user}
            userAccount={userAccount}
            bloodBanks={bloodBanks}
            hospitalDonations={hospitalDonations}
            availableDbDonors={availableDbDonors}
            matchDonors={allAlertMatchDonors}
            donorRecords={combinedDonorRecords}
            recipients={combinedRecipients}
            activeAlerts={activeAlerts}
            bloodTransactions={bloodTransactions}
            onSignIn={handleSignIn}
            onOpenAccountModal={() => setAccountModalOpen(true)}
            onNotifyEmergency={handleNotifyEmergency}
            onOpenUrgentAlerts={(bank, bg) => {
              if (bank) handleRaiseUrgentForBank(bank, bg || 'O-');
              else setActiveSection('alerts');
            }}
          />
        )}

        {activeSection === 'certificates' && (
          <DonorCertificatesView
            user={user}
            userAccount={userAccount}
            donorProfile={myDonorProfile}
            donorPrivateContact={myPrivateContact}
            bloodBanks={bloodBanks}
            donorDonations={donorDonations}
            onSignIn={handleSignIn}
          />
        )}
      </main>

      <footer className="no-print relative z-10 border-t border-slate-200 bg-white/95 backdrop-blur-sm mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-500">
          <span>
            Vitalis Blood Network · Real-Time Blood Bank & Donor Registry (SDG 3)
          </span>
          <span>
            Maps integration subject to Google Maps Platform Terms of Service
          </span>
        </div>
      </footer>

      {user && (
        <AuthRoleModal
          isOpen={accountModalOpen}
          onClose={() => setAccountModalOpen(false)}
          user={user}
          userAccount={userAccount}
          onAccountSaved={() => {}}
        />
      )}
    </div>
  );

  if (MAPS_API_KEY) {
    return (
      <APIProvider
        apiKey={MAPS_API_KEY}
        libraries={['marker']}
        language="en"
        region="IN"
      >
        {content}
      </APIProvider>
    );
  }

  return content;
}
