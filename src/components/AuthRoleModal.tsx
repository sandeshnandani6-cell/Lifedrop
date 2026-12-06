import React, { useState, useEffect } from 'react';
import { X, LogOut } from 'lucide-react';
import type { User } from 'firebase/auth';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db, clampStr, handleFirestoreError, OperationType, signOutUser } from '../lib/firebase';
import { CITY_PRESETS, type UserAccount, type UserRole } from '../types/blood';

interface AuthRoleModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: User;
  userAccount: UserAccount | null;
  onAccountSaved: () => void;
}

export function AuthRoleModal({
  isOpen,
  onClose,
  user,
  userAccount,
  onAccountSaved,
}: AuthRoleModalProps) {
  const [displayName, setDisplayName] = useState(userAccount?.displayName || user.displayName || '');
  const [phone, setPhone] = useState(userAccount?.phone || '+91 98765 43210');
  const [role, setRole] = useState<UserRole>(userAccount?.role || 'patient');
  const [city, setCity] = useState(userAccount?.city || 'Bengaluru');
  const [pincode, setPincode] = useState(userAccount?.pincode || '560001');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setDisplayName(userAccount?.displayName || user.displayName || 'Community Member');
      setPhone(userAccount?.phone || '+91 98765 43210');
      setRole(userAccount?.role || 'patient');
      setCity(userAccount?.city || 'Bengaluru');
      setPincode(userAccount?.pincode || '560001');
      setErrorMsg(null);
    }
  }, [isOpen, userAccount, user]);

  if (!isOpen) return null;

  const handleCitySelect = (selectedCity: string) => {
    setCity(selectedCity);
    const preset = CITY_PRESETS.find((c) => c.city === selectedCity);
    if (preset) {
      setPincode(preset.pincode);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = clampStr(displayName, 80);
    const cleanCity = clampStr(city, 60);
    const cleanPincode = clampStr(pincode, 12);
    const cleanPhone = clampStr(phone, 24);

    if (cleanName.length < 2 || cleanCity.length < 2 || cleanPincode.length < 4) {
      setErrorMsg('Please enter a valid name, city, and pin code.');
      return;
    }

    setSaving(true);
    setErrorMsg(null);

    const path = `users/${user.uid}`;
    const payload = {
      uid: user.uid,
      displayName: cleanName,
      email: clampStr(user.email || 'user@example.com', 120),
      phone: cleanPhone,
      role,
      city: cleanCity,
      pincode: cleanPincode,
      createdAt: userAccount?.createdAt ? userAccount.createdAt : serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await setDoc(doc(db, 'users', user.uid), payload, { merge: false });
      onAccountSaved();
      onClose();
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.WRITE, path);
      } catch (wrapped) {
        setErrorMsg(wrapped instanceof Error ? wrapped.message : 'Unable to save profile.');
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 shadow-lg">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h2 id="account-modal-title" className="text-lg font-semibold text-slate-900">
              Account & Role Profile
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              {user.email}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account modal"
            className="p-2 text-slate-500 hover:text-slate-800 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              Portal Role
            </label>
            <div className="grid grid-cols-3 gap-2 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'patient', label: 'Patient' },
                  { id: 'donor', label: 'Blood Donor' },
                  { id: 'hospital', label: 'Hospital' },
                ] as const
              ).map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setRole(option.id)}
                  className={`py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    role === option.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Full Name
              </label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-rose-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Contact Phone
              </label>
              <input
                type="text"
                maxLength={24}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-rose-700"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                City
              </label>
              <select
                value={city}
                onChange={(e) => handleCitySelect(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-rose-700"
              >
                {CITY_PRESETS.map((preset) => (
                  <option key={preset.city} value={preset.city}>
                    {preset.city}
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
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:border-rose-700"
              />
            </div>
          </div>

          {errorMsg && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
              {errorMsg}
            </p>
          )}

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={async () => {
                await signOutUser();
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-sm font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-60 rounded-lg cursor-pointer"
              >
                {saving ? 'Saving...' : 'Save Profile'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
