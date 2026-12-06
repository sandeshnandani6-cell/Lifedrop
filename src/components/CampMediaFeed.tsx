import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  Building2,
  Camera,
  Film,
  Heart,
  Image as ImageIcon,
  MessageCircle,
  MessageSquare,
  Plus,
  Search,
  Send,
  Square,
  Stethoscope,
  Trash2,
  User as UserIcon,
  Video,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import {
  CITY_PRESETS,
  SAMPLE_CAMP_POSTS,
  type BloodCamp,
  type CampPost,
  type CampPostComment,
  type CampPostLike,
  type CampPostMediaType,
  type UserAccount,
} from '../types/blood';
import {
  clampStr,
  db,
  handleFirestoreError,
  OperationType,
} from '../lib/firebase';
import {
  compressImageFileToDataUrl,
  isSafeMediaUrl,
  parseVideoEmbedUrl,
  readShortVideoFileToDataUrl,
} from '../lib/mediaUtils';
import {
  buildCampPostMessage,
  buildSmsUrl,
  buildWhatsAppUrl,
} from '../lib/messaging';

interface CampMediaFeedProps {
  user: User | null;
  userAccount: UserAccount | null;
  camps: BloodCamp[];
  campPosts: CampPost[];
  campPostLikes: CampPostLike[];
  campPostComments: CampPostComment[];
  onSignIn: () => void;
  onNotifyEmergency: (payload: {
    title: string;
    message: string;
    phone?: string;
  }) => void;
  initialComposeOpen?: boolean;
}

const CURATED_CAMP_PHOTOS = [
  {
    label: 'Doctor Briefing Desk',
    url: '/src/assets/images/doctor_camp_briefing_1796305892583.jpg',
  },
  {
    label: 'Community Donation Hall',
    url: '/src/assets/images/blood_camp_community_1796305891938.jpg',
  },
  {
    label: 'Blood Drop Symbol',
    url: '/src/assets/images/single_blood_drop_backdrop_1796298066329.jpg',
  },
];

function getTimestampMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'object' && ts !== null && 'toMillis' in ts) {
    const fn = (ts as { toMillis?: () => number }).toMillis;
    if (typeof fn === 'function') return fn();
  }
  return 0;
}

function formatTimeAgo(ts: unknown): string {
  const ms = getTimestampMillis(ts);
  if (!ms) return 'Just now';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Just now';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(ms).toLocaleDateString();
}

export function CampMediaFeed({
  user,
  userAccount,
  camps,
  campPosts,
  campPostLikes,
  campPostComments,
  onSignIn,
  onNotifyEmergency,
  initialComposeOpen = false,
}: CampMediaFeedProps) {
  const [composerOpen, setComposerOpen] = useState(initialComposeOpen);
  const [mediaFilter, setMediaFilter] = useState<'all' | CampPostMediaType>('all');
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (initialComposeOpen) {
      setComposerOpen(true);
    }
  }, [initialComposeOpen]);

  // Composer state
  const [mediaType, setMediaType] = useState<CampPostMediaType>('photo');
  const [authorName, setAuthorName] = useState(
    userAccount?.displayName || user?.displayName || ''
  );
  const [authorRole, setAuthorRole] = useState<'doctor' | 'hospital' | 'donor'>(
    userAccount?.role === 'hospital' ? 'hospital' : 'donor'
  );
  const [selectedCampId, setSelectedCampId] = useState<string>('');
  const [campTitle, setCampTitle] = useState(
    camps[0]?.campTitle || 'Bengaluru Mega Voluntary Blood Donation Camp'
  );
  const [hospitalName, setHospitalName] = useState(
    camps[0]?.hospitalName || "St. John's Medical College Blood Centre"
  );
  const [city, setCity] = useState(camps[0]?.city || userAccount?.city || 'Bengaluru');
  const [mediaUrl, setMediaUrl] = useState<string>(
    '/src/assets/images/doctor_camp_briefing_1796305892583.jpg'
  );
  const [caption, setCaption] = useState('');
  const [tags, setTags] = useState('#BloodDonationCamp #DonateBlood #SaveLives');

  const [processingMedia, setProcessingMedia] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [seedingPosts, setSeedingPosts] = useState(false);
  const [postError, setPostError] = useState<string | null>(null);
  const [postStatus, setPostStatus] = useState<string | null>(null);

  // Live Camera Short Vlog Recorder
  const [isRecordingVlog, setIsRecordingVlog] = useState(false);
  const [recordSecondsLeft, setRecordSecondsLeft] = useState(0);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const timerRef = useRef<number | null>(null);

  // Per-post comment UI state
  const [openCommentsPostId, setOpenCommentsPostId] = useState<string | null>(null);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [savingCommentFor, setSavingCommentFor] = useState<string | null>(null);

  useEffect(() => {
    if (!authorName && (userAccount?.displayName || user?.displayName)) {
      setAuthorName(userAccount?.displayName || user?.displayName || '');
    }
  }, [userAccount, user, authorName]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const stopCameraStream = () => {
    if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setIsRecordingVlog(false);
    setRecordSecondsLeft(0);
  };

  const handleStartLiveVlogRecord = async () => {
    setPostError(null);
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setPostError(
        'Camera vlog recording is unavailable in this browser. Upload a short MP4/WebM clip or paste a YouTube/video link.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 480, height: 360, facingMode: 'user' },
        audio: true,
      });
      streamRef.current = stream;
      if (previewVideoRef.current) {
        previewVideoRef.current.srcObject = stream;
        void previewVideoRef.current.play();
      }

      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
        ? 'video/webm;codecs=vp8,opus'
        : 'video/webm';

      const recorder = new MediaRecorder(stream, {
        mimeType,
        videoBitsPerSecond: 320000,
        audioBitsPerSecond: 48000,
      });
      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: 'video/webm' });
        const reader = new FileReader();
        reader.onload = () => {
          const dataUrl = String(reader.result || '');
          if (dataUrl.length > 720000) {
            setPostError(
              'Recorded vlog exceeded 720 KB limit. Try a 4-5 second clip or paste a video URL.'
            );
          } else {
            setMediaUrl(dataUrl);
            setMediaType('vlog');
          }
          stopCameraStream();
        };
        reader.readAsDataURL(blob);
      };

      recorderRef.current = recorder;
      recorder.start();
      setIsRecordingVlog(true);
      setRecordSecondsLeft(6);

      timerRef.current = window.setInterval(() => {
        setRecordSecondsLeft((prev) => {
          if (prev <= 1) {
            if (recorderRef.current && recorderRef.current.state === 'recording') {
              recorderRef.current.stop();
            }
            return 0;
          }
          return prev - 1;
        });
      }, 1000);
    } catch {
      stopCameraStream();
      setPostError(
        'Unable to access camera/microphone. Please upload a short video clip or paste a YouTube/MP4 URL.'
      );
    }
  };

  const handleStopLiveVlogRecord = () => {
    if (recorderRef.current && recorderRef.current.state === 'recording') {
      recorderRef.current.stop();
    } else {
      stopCameraStream();
    }
  };

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProcessingMedia(true);
    setPostError(null);
    try {
      const compressed = await compressImageFileToDataUrl(file);
      setMediaUrl(compressed);
      setMediaType('photo');
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Unable to process image.');
    } finally {
      setProcessingMedia(false);
    }
  };

  const handleVideoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setProcessingMedia(true);
    setPostError(null);
    try {
      const dataUrl = await readShortVideoFileToDataUrl(file);
      setMediaUrl(dataUrl);
    } catch (err) {
      setPostError(err instanceof Error ? err.message : 'Unable to process video clip.');
    } finally {
      setProcessingMedia(false);
    }
  };

  const missingSamplePosts = useMemo(() => {
    return SAMPLE_CAMP_POSTS.filter(
      (preset) => !campPosts.some((p) => p.caption === preset.caption)
    );
  }, [campPosts]);

  const handleLoadSamplePosts = async () => {
    if (!user) {
      onSignIn();
      return;
    }
    setSeedingPosts(true);
    setPostError(null);
    setPostStatus(null);
    try {
      for (const preset of missingSamplePosts) {
        const postId = `post_${preset.slug}_${user.uid.slice(0, 8)}`;
        await setDoc(doc(db, 'campPosts', postId), {
          ownerUid: user.uid,
          authorName: preset.authorName,
          authorRole: preset.authorRole,
          campId: '',
          campTitle: preset.campTitle,
          hospitalName: preset.hospitalName,
          city: preset.city,
          mediaType: preset.mediaType,
          mediaUrl: preset.mediaUrl,
          caption: preset.caption,
          tags: preset.tags,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setPostStatus(`Loaded ${missingSamplePosts.length} blood camp feed posts.`);
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, 'campPosts');
      } catch (wrapped) {
        setPostError(wrapped instanceof Error ? wrapped.message : 'Unable to load sample posts.');
      }
    } finally {
      setSeedingPosts(false);
    }
  };

  const handlePublishPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }
    setPostError(null);
    setPostStatus(null);

    const cleanAuthor = clampStr(authorName, 80);
    const cleanCamp = clampStr(campTitle, 120);
    const cleanHospital = clampStr(hospitalName, 100);
    const cleanCity = clampStr(city, 60);
    const cleanCaption = clampStr(caption, 500);
    const cleanTags = clampStr(tags, 120);
    const cleanUrl = mediaUrl.trim();

    if (
      cleanAuthor.length < 2 ||
      cleanCamp.length < 2 ||
      cleanHospital.length < 2 ||
      cleanCity.length < 2 ||
      cleanCaption.length < 2
    ) {
      setPostError('Please fill author name, camp title, hospital, city, and caption.');
      return;
    }

    if (!isSafeMediaUrl(cleanUrl)) {
      setPostError(
        'Please upload a photo/short video or enter a valid https:// image, YouTube, Vimeo, or MP4 URL.'
      );
      return;
    }

    setPublishing(true);
    const postId = `post_${Date.now()}_${user.uid.slice(0, 6)}`;

    try {
      await setDoc(doc(db, 'campPosts', postId), {
        ownerUid: user.uid,
        authorName: cleanAuthor,
        authorRole,
        campId: selectedCampId,
        campTitle: cleanCamp,
        hospitalName: cleanHospital,
        city: cleanCity,
        mediaType,
        mediaUrl: cleanUrl,
        caption: cleanCaption,
        tags: cleanTags,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const shareMsg = buildCampPostMessage({
        authorName: cleanAuthor,
        campTitle: cleanCamp,
        hospitalName: cleanHospital,
        city: cleanCity,
        mediaType,
        caption: cleanCaption,
      });

      setCaption('');
      setComposerOpen(false);
      setPostStatus(`Published your ${mediaType} post to the Blood Camp Feed!`);
      onNotifyEmergency({
        title: `New Blood Camp ${mediaType === 'vlog' ? 'Vlog' : mediaType === 'video' ? 'Video' : 'Photo'} Posted`,
        message: shareMsg,
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, `campPosts/${postId}`);
      } catch (wrapped) {
        setPostError(wrapped instanceof Error ? wrapped.message : 'Unable to publish camp post.');
      }
    } finally {
      setPublishing(false);
    }
  };

  const handleDeletePost = async (postId: string) => {
    if (!user) return;
    try {
      await deleteDoc(doc(db, 'campPosts', postId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `campPosts/${postId}`);
    }
  };

  const likesByPostId = useMemo(() => {
    const map: Record<string, { count: number; likedByMe: boolean }> = {};
    for (const like of campPostLikes) {
      if (!map[like.postId]) {
        map[like.postId] = { count: 0, likedByMe: false };
      }
      map[like.postId].count += 1;
      if (user && like.userUid === user.uid) {
        map[like.postId].likedByMe = true;
      }
    }
    return map;
  }, [campPostLikes, user]);

  const commentsByPostId = useMemo(() => {
    const map: Record<string, CampPostComment[]> = {};
    for (const comment of campPostComments) {
      if (!map[comment.postId]) map[comment.postId] = [];
      map[comment.postId].push(comment);
    }
    for (const list of Object.values(map)) {
      list.sort((a, b) => getTimestampMillis(a.createdAt) - getTimestampMillis(b.createdAt));
    }
    return map;
  }, [campPostComments]);

  const handleToggleLike = async (post: CampPost) => {
    if (!user) {
      onSignIn();
      return;
    }
    const likeId = `${post.id}_${user.uid}`;
    const alreadyLiked = Boolean(likesByPostId[post.id]?.likedByMe);
    try {
      if (alreadyLiked) {
        await deleteDoc(doc(db, 'campPostLikes', likeId));
      } else {
        await setDoc(doc(db, 'campPostLikes', likeId), {
          postId: post.id,
          userUid: user.uid,
          createdAt: serverTimestamp(),
        });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `campPostLikes/${likeId}`);
    }
  };

  const handleAddComment = async (e: React.FormEvent, post: CampPost) => {
    e.preventDefault();
    if (!user) {
      onSignIn();
      return;
    }
    const text = clampStr(commentDrafts[post.id] || '', 240);
    if (!text) return;

    setSavingCommentFor(post.id);
    const commentId = `cmt_${Date.now()}_${user.uid.slice(0, 6)}`;
    const role: 'doctor' | 'hospital' | 'donor' | 'patient' =
      userAccount?.role === 'hospital'
        ? 'hospital'
        : userAccount?.role === 'donor'
          ? 'donor'
          : 'patient';

    try {
      await setDoc(doc(db, 'campPostComments', commentId), {
        postId: post.id,
        authorUid: user.uid,
        authorName: clampStr(userAccount?.displayName || user.displayName || 'Community Member', 80),
        authorRole: role,
        text,
        createdAt: serverTimestamp(),
      });
      setCommentDrafts((prev) => ({ ...prev, [post.id]: '' }));
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `campPostComments/${commentId}`);
    } finally {
      setSavingCommentFor(null);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (!user) return;
    try {
      await deleteDoc(doc(db, 'campPostComments', commentId));
    } catch (err) {
      handleFirestoreError(err, OperationType.DELETE, `campPostComments/${commentId}`);
    }
  };

  const filteredPosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return [...campPosts]
      .filter((p) => {
        if (mediaFilter !== 'all' && p.mediaType !== mediaFilter) return false;
        if (q) {
          const hit =
            p.authorName.toLowerCase().includes(q) ||
            p.campTitle.toLowerCase().includes(q) ||
            p.hospitalName.toLowerCase().includes(q) ||
            p.city.toLowerCase().includes(q) ||
            p.caption.toLowerCase().includes(q) ||
            p.tags.toLowerCase().includes(q);
          if (!hit) return false;
        }
        return true;
      })
      .sort((a, b) => getTimestampMillis(b.createdAt) - getTimestampMillis(a.createdAt));
  }, [campPosts, mediaFilter, searchQuery]);

  const previewEmbedUrl =
    mediaType !== 'photo' ? parseVideoEmbedUrl(mediaUrl) : null;

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-lg font-bold text-slate-900">
            Blood Camp Moments, Videos & Vlogs Feed
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Share camp photos, doctor video briefings, and donor vlogs just like an Instagram feed — react, comment, and share via WhatsApp or SMS.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {missingSamplePosts.length > 0 && (
            <button
              type="button"
              onClick={handleLoadSamplePosts}
              disabled={seedingPosts}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap cursor-pointer"
            >
              <ImageIcon className="w-3.5 h-3.5 text-rose-700" />
              {seedingPosts
                ? 'Loading Posts...'
                : `Load Sample Camp Posts (${missingSamplePosts.length})`}
            </button>
          )}
          <button
            type="button"
            onClick={() => setComposerOpen((prev) => !prev)}
            className="inline-flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-xl whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            {composerOpen ? 'Close Post Studio' : 'Post Photo / Video / Vlog'}
          </button>
        </div>
      </div>

      {postError && (
        <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-xl px-4 py-3">
          {postError}
        </p>
      )}
      {postStatus && (
        <p className="text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">
          {postStatus}
        </p>
      )}

      {/* Instagram-Style Post Composer */}
      {composerOpen && (
        <form
          onSubmit={handlePublishPost}
          className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Create Blood Camp Post
              </h3>
              <p className="text-xs text-slate-500">
                Choose Photo, Video, or Doctor/Donor Vlog and share updates from the blood donation camp
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                stopCameraStream();
                setComposerOpen(false);
              }}
              aria-label="Close post composer"
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {!user && (
            <div className="bg-rose-50 border border-rose-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-rose-900">
                Sign in with Google to publish photos, videos, or vlogs to the community feed.
              </p>
              <button
                type="button"
                onClick={onSignIn}
                className="px-3.5 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
              >
                Sign In Now
              </button>
            </div>
          )}

          {/* Format Selector Tabs */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'photo', label: 'Photo Post', icon: Camera },
                { id: 'video', label: 'Camp Video', icon: Video },
                { id: 'vlog', label: 'Doctor / Donor Vlog', icon: Film },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = mediaType === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setMediaType(tab.id);
                    setPostError(null);
                    if (tab.id !== 'photo' && mediaUrl.startsWith('/src/assets/')) {
                      setMediaUrl('');
                    } else if (tab.id === 'photo' && !mediaUrl) {
                      setMediaUrl('/src/assets/images/doctor_camp_briefing_1796305892583.jpg');
                    }
                  }}
                  className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-xl border transition-colors cursor-pointer ${
                    active
                      ? 'bg-rose-700 text-white border-rose-700'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Left: Form Inputs */}
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Posted By (Name)
                  </label>
                  <input
                    type="text"
                    required
                    value={authorName}
                    onChange={(e) => setAuthorName(e.target.value)}
                    placeholder="e.g. Dr. Kavitha Rao"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Creator Role
                  </label>
                  <select
                    value={authorRole}
                    onChange={(e) =>
                      setAuthorRole(e.target.value as 'doctor' | 'hospital' | 'donor')
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
                  >
                    <option value="doctor">Doctor</option>
                    <option value="hospital">Hospital / Blood Bank</option>
                    <option value="donor">Blood Donor / Volunteer</option>
                  </select>
                </div>
              </div>

              {camps.length > 0 && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Link to Scheduled Camp (Optional)
                  </label>
                  <select
                    value={selectedCampId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedCampId(id);
                      const found = camps.find((c) => c.id === id);
                      if (found) {
                        setCampTitle(found.campTitle);
                        setHospitalName(found.hospitalName);
                        setCity(found.city);
                      }
                    }}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
                  >
                    <option value="">Custom Camp / General Drive</option>
                    {camps.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.campTitle} ({c.city} · {c.campDate})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Camp Name
                  </label>
                  <input
                    type="text"
                    required
                    value={campTitle}
                    onChange={(e) => setCampTitle(e.target.value)}
                    placeholder="e.g. Bengaluru Mega Blood Camp"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    City
                  </label>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
                  >
                    {CITY_PRESETS.map((c) => (
                      <option key={c.city} value={c.city}>
                        {c.city}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hospital / Medical Partner
                </label>
                <input
                  type="text"
                  required
                  value={hospitalName}
                  onChange={(e) => setHospitalName(e.target.value)}
                  placeholder="e.g. St. John's Medical College Blood Centre"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              {/* Media Upload / URL / Camera Controls */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <p className="text-xs font-semibold text-slate-800">
                  {mediaType === 'photo'
                    ? 'Upload Camp Photo or Paste Image Link'
                    : mediaType === 'vlog'
                      ? 'Record Short Vlog, Upload Clip (<= 520 KB), or Paste YouTube / MP4 Link'
                      : 'Upload Short Video (<= 520 KB) or Paste YouTube / Vimeo / MP4 Link'}
                </p>

                <div className="flex flex-wrap items-center gap-2">
                  {mediaType === 'photo' ? (
                    <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer">
                      <Camera className="w-3.5 h-3.5" />
                      {processingMedia ? 'Compressing...' : 'Upload Photo'}
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handlePhotoUpload}
                        className="sr-only"
                      />
                    </label>
                  ) : (
                    <>
                      <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer">
                        <Video className="w-3.5 h-3.5" />
                        {processingMedia ? 'Reading Clip...' : 'Upload Short Clip'}
                        <input
                          type="file"
                          accept="video/mp4,video/webm"
                          onChange={handleVideoUpload}
                          className="sr-only"
                        />
                      </label>
                      {!isRecordingVlog ? (
                        <button
                          type="button"
                          onClick={handleStartLiveVlogRecord}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-800 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg cursor-pointer"
                        >
                          <Film className="w-3.5 h-3.5" />
                          Record 6s Camera Vlog
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleStopLiveVlogRecord}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
                        >
                          <Square className="w-3 h-3 fill-current" />
                          Stop Recording ({recordSecondsLeft}s)
                        </button>
                      )}
                    </>
                  )}
                </div>

                {mediaType === 'photo' && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <span className="text-[11px] text-slate-500 mr-1">Sample photos:</span>
                    {CURATED_CAMP_PHOTOS.map((preset) => (
                      <button
                        key={preset.url}
                        type="button"
                        onClick={() => setMediaUrl(preset.url)}
                        className={`px-2 py-1 text-[11px] rounded border cursor-pointer ${
                          mediaUrl === preset.url
                            ? 'bg-rose-50 text-rose-800 border-rose-300 font-semibold'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    {mediaType === 'photo'
                      ? 'Or paste image URL (https://...)'
                      : 'Or paste YouTube / Shorts / Vimeo / direct MP4 URL'}
                  </label>
                  <input
                    type="text"
                    value={mediaUrl.startsWith('data:') ? '' : mediaUrl}
                    onChange={(e) => setMediaUrl(e.target.value)}
                    placeholder={
                      mediaType === 'photo'
                        ? 'https://example.com/blood-camp-photo.jpg'
                        : 'https://www.youtube.com/watch?v=... or https://example.com/vlog.mp4'
                    }
                    className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
                  />
                  {mediaUrl.startsWith('data:') && (
                    <p className="text-[11px] text-emerald-700 mt-1">
                      Media file attached cleanly ({Math.round(mediaUrl.length / 1024)} KB) and ready to publish.
                    </p>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Caption & Story
                </label>
                <textarea
                  rows={3}
                  required
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="Share donor turnout, doctor instructions, eligibility tips, or highlights from the camp..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hashtags
                </label>
                <input
                  type="text"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder="#BloodDonationCamp #DonateBlood #SaveLives"
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                />
              </div>
            </div>

            {/* Right: Live Post Card Preview */}
            <div className="space-y-2">
              <p className="text-xs font-medium text-slate-600">Live Post Preview</p>
              <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white shadow-xs">
                <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-slate-100">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-rose-100 text-rose-800 flex items-center justify-center font-semibold text-xs shrink-0">
                      {(authorName || 'VB').slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900 truncate">
                        {authorName || 'Camp Organizer'}
                      </p>
                      <p className="text-[11px] text-slate-500 truncate">
                        {campTitle} · {city}
                      </p>
                    </div>
                  </div>
                  <span className="px-2 py-0.5 text-[10px] font-semibold uppercase rounded bg-slate-100 text-slate-700">
                    {mediaType}
                  </span>
                </div>

                <div className="aspect-[4/3] bg-slate-950 flex items-center justify-center overflow-hidden relative">
                  {isRecordingVlog ? (
                    <video
                      ref={previewVideoRef}
                      muted
                      playsInline
                      className="w-full h-full object-cover"
                    />
                  ) : !mediaUrl || !isSafeMediaUrl(mediaUrl) ? (
                    <div className="text-center p-6 text-slate-400 space-y-2">
                      {mediaType === 'photo' ? (
                        <Camera className="w-8 h-8 mx-auto opacity-60" />
                      ) : (
                        <Film className="w-8 h-8 mx-auto opacity-60" />
                      )}
                      <p className="text-xs">
                        Upload a file, record a 6s vlog, or paste a valid URL to preview
                      </p>
                    </div>
                  ) : mediaType === 'photo' ? (
                    <img
                      src={mediaUrl}
                      alt={campTitle}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : previewEmbedUrl ? (
                    <iframe
                      src={previewEmbedUrl}
                      title="Camp video preview"
                      className="w-full h-full border-0"
                      allowFullScreen
                    />
                  ) : (
                    <video
                      src={mediaUrl}
                      controls
                      playsInline
                      className="w-full h-full object-cover"
                    />
                  )}
                </div>

                <div className="p-4 space-y-1.5">
                  <p className="text-xs text-slate-800 leading-relaxed">
                    <strong className="mr-1.5">{authorName || 'Organizer'}</strong>
                    {caption || 'Your camp update caption will appear here...'}
                  </p>
                  {tags && <p className="text-[11px] font-medium text-rose-700">{tags}</p>}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => {
                stopCameraStream();
                setComposerOpen(false);
              }}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={publishing || processingMedia}
              className="px-5 py-2.5 text-sm font-semibold text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-xl whitespace-nowrap cursor-pointer"
            >
              {publishing ? 'Publishing Post...' : 'Publish to Camp Feed'}
            </button>
          </div>
        </form>
      )}

      {/* Filter & Search Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search posts by doctor, hospital, camp, city, or #hashtag..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg text-xs font-medium">
          {(
            [
              { id: 'all', label: `All (${campPosts.length})` },
              { id: 'photo', label: 'Photos' },
              { id: 'video', label: 'Videos' },
              { id: 'vlog', label: 'Vlogs' },
            ] as const
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setMediaFilter(f.id)}
              className={`px-3 py-1.5 rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mediaFilter === f.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Instagram-Style Feed Cards */}
      {filteredPosts.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center space-y-3">
          <h3 className="text-base font-semibold text-slate-900">
            No blood camp photos, videos, or vlogs yet
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Post a photo, video update, or short doctor/donor vlog from a blood donation camp, or load sample community camp posts.
          </p>
          <div className="flex flex-wrap justify-center gap-2.5 pt-1">
            {missingSamplePosts.length > 0 && (
              <button
                type="button"
                onClick={handleLoadSamplePosts}
                disabled={seedingPosts}
                className="px-4 py-2 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-lg cursor-pointer"
              >
                {seedingPosts ? 'Loading Posts...' : 'Load Sample Camp Posts'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setComposerOpen(true)}
              className="px-4 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              Create First Camp Post
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {filteredPosts.map((post) => {
            const isOwner = Boolean(user && post.ownerUid === user.uid);
            const likeStats = likesByPostId[post.id] || { count: 0, likedByMe: false };
            const comments = commentsByPostId[post.id] || [];
            const commentsExpanded = openCommentsPostId === post.id;
            const embedUrl =
              post.mediaType !== 'photo' ? parseVideoEmbedUrl(post.mediaUrl) : null;
            const shareMsg = buildCampPostMessage(post);

            return (
              <article
                key={post.id}
                className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col justify-between shadow-xs"
              >
                {/* Card Header (Instagram Profile Bar) */}
                <div>
                  <div className="px-4 py-3.5 flex items-center justify-between gap-3 border-b border-slate-100">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                          post.authorRole === 'doctor'
                            ? 'bg-rose-100 text-rose-800'
                            : post.authorRole === 'hospital'
                              ? 'bg-indigo-100 text-indigo-800'
                              : 'bg-emerald-100 text-emerald-800'
                        }`}
                      >
                        {post.authorRole === 'doctor' ? (
                          <Stethoscope className="w-5 h-5" />
                        ) : post.authorRole === 'hospital' ? (
                          <Building2 className="w-5 h-5" />
                        ) : (
                          <UserIcon className="w-5 h-5" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-sm font-semibold text-slate-900 truncate">
                            {post.authorName}
                          </p>
                          <span className="px-1.5 py-0.5 text-[10px] font-semibold uppercase rounded bg-slate-100 text-slate-600 shrink-0">
                            {post.authorRole}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 truncate">
                          {post.campTitle} · {post.city} · {formatTimeAgo(post.createdAt)}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold uppercase rounded-md ${
                          post.mediaType === 'vlog'
                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                            : post.mediaType === 'video'
                              ? 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                              : 'bg-rose-50 text-rose-800 border border-rose-200'
                        }`}
                      >
                        {post.mediaType === 'vlog' ? (
                          <Film className="w-3 h-3" />
                        ) : post.mediaType === 'video' ? (
                          <Video className="w-3 h-3" />
                        ) : (
                          <Camera className="w-3 h-3" />
                        )}
                        {post.mediaType}
                      </span>
                      {isOwner && (
                        <button
                          type="button"
                          onClick={() => handleDeletePost(post.id)}
                          aria-label={`Delete post by ${post.authorName}`}
                          className="p-1.5 text-slate-400 hover:text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Media Showcase */}
                  <div className="aspect-[4/3] bg-slate-950 overflow-hidden flex items-center justify-center">
                    {!isSafeMediaUrl(post.mediaUrl) ? (
                      <p className="text-xs text-slate-400 px-4">Media URL unavailable</p>
                    ) : post.mediaType === 'photo' ? (
                      <img
                        src={post.mediaUrl}
                        alt={post.campTitle}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : embedUrl ? (
                      <iframe
                        src={embedUrl}
                        title={`${post.campTitle} video`}
                        className="w-full h-full border-0"
                        allowFullScreen
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <video
                        src={post.mediaUrl}
                        controls
                        playsInline
                        preload="metadata"
                        className="w-full h-full object-cover"
                      />
                    )}
                  </div>
                </div>

                {/* Interaction Row, Caption & Comments */}
                <div className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => handleToggleLike(post)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold rounded-lg border transition-colors cursor-pointer ${
                          likeStats.likedByMe
                            ? 'bg-rose-50 text-rose-700 border-rose-200'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        <Heart
                          className={`w-4 h-4 ${
                            likeStats.likedByMe ? 'fill-rose-600 text-rose-600' : ''
                          }`}
                        />
                        <span className="font-mono">{likeStats.count}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          setOpenCommentsPostId((prev) => (prev === post.id ? null : post.id))
                        }
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
                      >
                        <MessageCircle className="w-4 h-4" />
                        <span className="font-mono">{comments.length}</span>
                        <span>Comments</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5 text-xs">
                      <a
                        href={buildWhatsAppUrl(null, shareMsg)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2 py-1 font-medium text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded-md whitespace-nowrap"
                      >
                        WhatsApp
                      </a>
                      <a
                        href={buildSmsUrl(null, shareMsg)}
                        className="inline-flex items-center gap-1 px-2 py-1 font-medium text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-md whitespace-nowrap"
                      >
                        <MessageSquare className="w-3 h-3" />
                        SMS
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          onNotifyEmergency({
                            title: `Blood Camp Post: ${post.campTitle}`,
                            message: shareMsg,
                          })
                        }
                        aria-label="Send in-app notification for post"
                        className="p-1.5 text-slate-600 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-md cursor-pointer"
                      >
                        <BellRing className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Caption & Hospital Location */}
                  <div className="space-y-1">
                    <p className="text-xs font-medium text-slate-500">
                      {post.hospitalName} · {post.city}
                    </p>
                    <p className="text-sm text-slate-800 leading-relaxed">
                      <strong className="mr-1.5 text-slate-900">{post.authorName}</strong>
                      {post.caption}
                    </p>
                    {post.tags && (
                      <p className="text-xs font-medium text-rose-700">{post.tags}</p>
                    )}
                  </div>

                  {/* Comments Drawer */}
                  {commentsExpanded && (
                    <div className="pt-3 border-t border-slate-100 space-y-3">
                      {comments.length === 0 ? (
                        <p className="text-xs text-slate-400">
                          No comments yet — encourage donors or ask about camp timings.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                          {comments.map((cmt) => (
                            <div
                              key={cmt.id}
                              className="bg-slate-50 border border-slate-100 rounded-lg px-3 py-2 flex items-start justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-semibold text-slate-900 mr-1.5">
                                  {cmt.authorName}
                                </span>
                                <span className="text-slate-700 break-words">{cmt.text}</span>
                              </div>
                              {user && cmt.authorUid === user.uid && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteComment(cmt.id)}
                                  aria-label="Delete comment"
                                  className="text-slate-400 hover:text-rose-700 shrink-0 cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {user ? (
                        <form
                          onSubmit={(e) => handleAddComment(e, post)}
                          className="flex items-center gap-2"
                        >
                          <input
                            type="text"
                            value={commentDrafts[post.id] || ''}
                            onChange={(e) =>
                              setCommentDrafts((prev) => ({
                                ...prev,
                                [post.id]: e.target.value,
                              }))
                            }
                            placeholder="Write a comment or camp question..."
                            maxLength={240}
                            className="flex-1 px-3 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
                          />
                          <button
                            type="submit"
                            disabled={savingCommentFor === post.id}
                            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-50 rounded-lg cursor-pointer"
                          >
                            <Send className="w-3 h-3" />
                            Post
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={onSignIn}
                          className="text-xs font-medium text-rose-700 hover:text-rose-800 cursor-pointer"
                        >
                          Sign in to like or leave a comment
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
