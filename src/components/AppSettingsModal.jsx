import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';

import {
  Settings,
  X,
  Sun,
  Moon,
  Globe,
  Languages,
  Ruler,
  LockKeyhole,
  Lock,
  LogOut,
  Trash2,
  Dumbbell,
  RefreshCw,
  ShieldCheck,
  Shield,
  HeartPulse,
  Compass,
  Download,
  Eye,
  EyeOff,
} from 'lucide-react';

import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useProgramCooldown } from '@/lib/programCooldown';
import { normalizeWorkoutProgram } from '@/lib/expandMicrocycles';

import {
  useAppSettings,
} from '@/lib/AppSettingsContext';

import {
  COUNTRIES,
  LANGUAGES,
  getCountryDefaults,
} from '@/lib/countries';

import { cn } from '@/lib/utils';
import { supabase, readNativeSupabaseStorageSession } from '@/lib/supabase';
import { supabaseApi } from '@/lib/supabaseApi';
import { useAuth } from '@/lib/AuthContext';
import { markQuickStartCompleted, openQuickStartTutorial } from '@/lib/quickStartTutorial';
import { toast } from 'sonner';


function SearchableDropdown({
  value,
  onChange,
  options,
  placeholder,
}) {
  const [open, setOpen] =
    useState(false);

  const [search, setSearch] =
    useState('');

  const filtered =
    options
      .filter((option) =>
        option
          .toLowerCase()
          .includes(
            search.toLowerCase()
          )
      )
      .slice(
        0,
        200
      );

  return (
    <div className="relative">

      <button
        type="button"
        onClick={() => {
          setOpen(
            (current) =>
              !current
          );

          setSearch('');
        }}
        className="
          w-full
          h-11
          px-3
          rounded-xl
          border
          border-border
          bg-muted/50
          text-sm
          text-left
          flex
          items-center
          justify-between
          hover:border-primary/40
          transition-all
          pointer-events-auto
          touch-manipulation
        "
      >

        <span
          data-no-translate="true"
          className={
            value
              ? 'text-foreground'
              : 'text-muted-foreground'
          }
        >
          {
            value ||
            placeholder
          }
        </span>

        <span className="
          text-muted-foreground
          text-xs
        ">
          ▾
        </span>

      </button>


      {open && (
        <div className="
          absolute
          z-[10020]
          top-full
          left-0
          mt-1
          w-full
          bg-card
          border
          border-border
          rounded-xl
          shadow-2xl
          overflow-hidden
        ">

          <div className="
            p-2
            border-b
            border-border
          ">

            <input
              autoFocus
              value={
                search
              }
              onChange={(event) =>
                setSearch(
                  event.target.value
                )
              }
              placeholder="Search..."
              className="
                w-full
                h-8
                px-3
                text-sm
                bg-muted
                rounded-lg
                outline-none
                border-0
              "
            />

          </div>


          <div
            data-no-translate="true"
            className="
              max-h-52
              overflow-y-auto
            "
          >

            {filtered.map(
              (option) => (

                <button
                  key={
                    option
                  }
                  type="button"
                  onClick={() => {
                    onChange(
                      option
                    );

                    setOpen(
                      false
                    );

                    setSearch('');
                  }}
                  className={cn(
                    `
                      w-full
                      px-3
                      py-2
                      text-sm
                      text-left
                      hover:bg-muted/80
                      transition-all
                      pointer-events-auto
                    `,
                    option ===
                      value &&
                      `
                        bg-primary/10
                        text-primary
                        font-semibold
                      `
                  )}
                >
                  {
                    option
                  }
                </button>

              )
            )}


            {filtered.length ===
              0 && (
              <p className="
                px-3
                py-3
                text-xs
                text-muted-foreground
              ">
                No results
              </p>
            )}

          </div>

        </div>
      )}

    </div>
  );
}


function CountryDropdown({
  value,
  onChange,
}) {
  const [open, setOpen] =
    useState(false);

  const [search, setSearch] =
    useState('');

  const selected =
    COUNTRIES.find(
      (country) =>
        country.code ===
        value
    );

  const filtered =
    COUNTRIES.filter(
      (country) =>
        country.name
          .toLowerCase()
          .includes(
            search.toLowerCase()
          )
    );

  return (
    <div className="relative">

      <button
        type="button"
        onClick={() => {
          setOpen(
            (current) =>
              !current
          );

          setSearch('');
        }}
        className="
          w-full
          h-11
          px-3
          rounded-xl
          border
          border-border
          bg-muted/50
          text-sm
          text-left
          flex
          items-center
          justify-between
          hover:border-primary/40
          transition-all
          pointer-events-auto
          touch-manipulation
        "
      >

        <span
          data-no-translate="true"
          className={
            selected
              ? 'text-foreground'
              : 'text-muted-foreground'
          }
        >
          {
            selected?.name ||
            'Select country…'
          }
        </span>

        <span className="
          text-muted-foreground
          text-xs
        ">
          ▾
        </span>

      </button>


      {open && (
        <div className="
          absolute
          z-[10020]
          top-full
          left-0
          mt-1
          w-full
          bg-card
          border
          border-border
          rounded-xl
          shadow-2xl
          overflow-hidden
        ">

          <div className="
            p-2
            border-b
            border-border
          ">

            <input
              autoFocus
              value={
                search
              }
              onChange={(event) =>
                setSearch(
                  event.target.value
                )
              }
              placeholder="Search country..."
              className="
                w-full
                h-8
                px-3
                text-sm
                bg-muted
                rounded-lg
                outline-none
                border-0
              "
            />

          </div>


          <div
            data-no-translate="true"
            className="
              max-h-52
              overflow-y-auto
            "
          >

            {filtered.map(
              (country) => (

                <button
                  key={
                    country.code
                  }
                  type="button"
                  onClick={() => {
                    onChange(
                      country.code
                    );

                    setOpen(
                      false
                    );

                    setSearch('');
                  }}
                  className={cn(
                    `
                      w-full
                      px-3
                      py-2
                      text-sm
                      text-left
                      hover:bg-muted/80
                      transition-all
                      pointer-events-auto
                    `,
                    country.code ===
                      value &&
                      `
                        bg-primary/10
                        text-primary
                        font-semibold
                      `
                  )}
                >
                  {
                    country.name
                  }
                </button>

              )
            )}


            {filtered.length ===
              0 && (
              <p className="
                px-3
                py-3
                text-xs
                text-muted-foreground
              ">
                No results
              </p>
            )}

          </div>

        </div>
      )}

    </div>
  );
}


export default function AppSettingsModal({ triggerClassName, iconClassName } = {}) {
  const {
    settings,
    updateSettings,
  } = useAppSettings();

  const { logout, user, setUser, deleteAccount, changePassword } = useAuth();
  const navigate = useNavigate();
  const { isLocked: isProgramLocked, remainingDays: programRemainingDays } = useProgramCooldown(user);

  const userKey = user?.id || user?.uid || user?.email;
  const { data: programs = [] } = useQuery({
    queryKey: ['settings-active-program', userKey],
    queryFn: () =>
      supabaseApi.entities.WorkoutProgram.filter(
        { status: 'active' },
        '-created_at',
        1
      ),
    enabled: Boolean(userKey),
  });
  const activeProgram = programs[0] ? normalizeWorkoutProgram(programs[0]) : null;

  const [open, setOpen] =
    useState(false);

  const [local, setLocal] =
    useState(
      settings
    );

  const [showChangePassword, setShowChangePassword] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [exportingData, setExportingData] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteConfirmPassword, setDeleteConfirmPassword] = useState('');
  const [showDeletePassword, setShowDeletePassword] = useState(false);
  const [deletePasswordError, setDeletePasswordError] = useState('');
  const [loggingOut, setLoggingOut] = useState(false);

  const openConfirmDelete = () => {
    setDeleteConfirmPassword('');
    setShowDeletePassword(false);
    setDeletePasswordError('');
    setConfirmDeleteOpen(true);
  };

  const closeConfirmDelete = () => {
    setConfirmDeleteOpen(false);
    setDeleteConfirmPassword('');
    setShowDeletePassword(false);
    setDeletePasswordError('');
  };

  // Training program regeneration state
  const [confirmRegenerateOpen, setConfirmRegenerateOpen] = useState(false);
  const [isRegeneratingProgram, setIsRegeneratingProgram] = useState(false);
  const [selectedTrainingType, setSelectedTrainingType] = useState(null);
  const [userProfile, setUserProfile] = useState(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    let mounted = true;
    supabaseApi.auth
      .me()
      .then((p) => {
        if (mounted && p) {
          setUserProfile(p);
          if (!selectedTrainingType && p.training_type) {
            setSelectedTrainingType(p.training_type);
          }
        }
      })
      .catch((err) => {
        console.debug('[AppSettingsModal] me sync note:', err);
      });
    return () => {
      mounted = false;
    };
  }, [open]);

  const currentTrainingType =
    selectedTrainingType ||
    userProfile?.training_type ||
    user?.training_type ||
    user?.user_metadata?.training_type ||
    'calisthenics';

  const handleProceedToOnboarding = () => {
    if (isProgramLocked) {
      toast.error(
        `Workout program generation is locked. You can generate a new program in ${programRemainingDays} day${programRemainingDays === 1 ? '' : 's'}.`
      );
      setConfirmRegenerateOpen(false);
      return;
    }
    if (user) {
      markQuickStartCompleted(user);
    }
    setConfirmRegenerateOpen(false);
    closeModal();
    navigate('/onboarding');
  };

  const handleOpenQuickStart = () => {
    closeModal();
    openQuickStartTutorial();
  };


  const openModal = () => {
    setLocal(
      settings
    );

    setOpen(
      true
    );
  };


  const closeModal = () => {
    setLocal(
      settings
    );

    setOpen(
      false
    );
  };


  const handleCountryChange = (
    code
  ) => {
    const defaults =
      getCountryDefaults(
        code
      );

    setLocal(
      (previous) => ({
        ...previous,

        country:
          code,

        language:
          defaults.language,

        unit:
          defaults.unit,
      })
    );
  };


  const closeChangePassword = () => {
    setShowChangePassword(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmNewPassword('');
  };

  const handleChangePassword = async (event) => {
    event.preventDefault();

    if (newPassword.length < 6) {
      toast.error('Password must be at least 6 characters.');
      return;
    }

    if (newPassword !== confirmNewPassword) {
      toast.error('Passwords do not match.');
      return;
    }

    setChangingPassword(true);

    try {
      if (changePassword) {
        await changePassword({
          newPassword,
          currentPassword: currentPassword || undefined,
          email: user?.email,
        });
      } else {
        const token = localStorage.getItem('washek_auth_token') || '';
        const res = await fetch('/api/auth/change-password', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            newPassword,
            currentPassword: currentPassword || undefined,
            email: user?.email,
            accessToken: token || undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data?.success) {
          throw new Error(data?.error || 'Unable to update password.');
        }
      }

      closeChangePassword();
    } catch (error) {
      toast.error(error?.message || 'Unable to change your password.');
    } finally {
      setChangingPassword(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      closeModal();
      await logout();
      try {
        await supabaseApi.auth.logout();
      } catch (err) {
        // Safe fallback
      }
      window.location.assign('/login');
    } catch (error) {
      console.error(
        '[SETTINGS] Logout failed:',
        error
      );
      closeModal();
      window.location.assign('/login');
    } finally {
      setLoggingOut(false);
    }
  };


  const handleDeleteAccount = async (event) => {
    if (event?.preventDefault) {
      event.preventDefault();
    }
    if (deletingAccount) {
      return;
    }

    if (!deleteConfirmPassword) {
      setDeletePasswordError('Please enter your current password to delete your account.');
      return;
    }

    setDeletingAccount(true);
    setDeletePasswordError('');

    try {
      if (!deleteAccount) {
        throw new Error('Account deletion is unavailable right now. Please try again.');
      }

      await deleteAccount({ password: deleteConfirmPassword });

      closeConfirmDelete();
      closeModal();

      window.location.assign('/login');
    } catch (error) {
      const code = error?.code || '';
      if (
        error?.reauthRequired ||
        code === 'auth/password-required' ||
        code === 'auth/invalid-password' ||
        code === 'auth/reauth-required' ||
        code === 'auth/reauth-failed' ||
        code === 'auth/rate-limited'
      ) {
        setDeletePasswordError(
          error?.message || 'Incorrect password. Your account was not deleted. Please try again.'
        );
        return;
      }

      console.error(
        '[SETTINGS] Account deletion failed:',
        error
      );

      setDeletePasswordError(
        error?.message || 'Failed to delete your account. Please try again.'
      );
      toast.error(
        error?.message ||
          'Failed to delete your account. Please try again.'
      );
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleExportData = async () => {
    if (exportingData) return;
    setExportingData(true);
    try {
      let accessToken = '';
      let refreshToken = '';
      let srvToken = '';
      let uid = user?.id || '';
      let email = user?.email || '';

      try {
        const nativeSess = readNativeSupabaseStorageSession();
        accessToken =
          localStorage.getItem('washek_auth_token') ||
          nativeSess?.access_token ||
          '';
        refreshToken =
          localStorage.getItem('washek_refresh_token') ||
          nativeSess?.refresh_token ||
          '';
        srvToken = localStorage.getItem('washek_srv_session') || '';
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          accessToken = sessionData.session.access_token;
        }
        if (sessionData?.session?.refresh_token) {
          refreshToken = sessionData.session.refresh_token;
        }
        if (sessionData?.session?.user) {
          uid = sessionData.session.user.id || uid;
          email = sessionData.session.user.email || email;
        }
      } catch {
        // ignore storage/session lookup failure
      }

      const response = await fetch('/api/user/export-data', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          ...(refreshToken ? { 'x-washek-refresh-token': refreshToken } : {}),
          ...(srvToken ? { 'x-washek-server-session': srvToken } : {}),
        },
        body: JSON.stringify({
          userId: uid || undefined,
          email: email || undefined,
          refreshToken: refreshToken || undefined,
          serverSessionToken: srvToken || undefined,
        }),
      });

      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload?.success) {
        throw new Error(payload?.error || 'Unable to export your account data right now.');
      }

      const jsonText = JSON.stringify(payload.exportData || payload, null, 2);
      const blob = new Blob([jsonText], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      const dateStr = new Date().toISOString().slice(0, 10);
      anchor.href = url;
      anchor.download = `washek-data-export-${dateStr}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast.success('Your data export has downloaded.');
    } catch (exportErr) {
      toast.error(exportErr?.message || 'Unable to export your data right now.');
    } finally {
      setExportingData(false);
    }
  };


  const save = () => {
    const nowIso = new Date().toISOString();
    const nextSettings = {
      ...local,
      language: local.language || 'English',
      settings_updated_at: nowIso,
    };

    updateSettings(nextSettings);

    try {
      const rawUser = localStorage.getItem('washek_user');
      if (rawUser) {
        const parsed = JSON.parse(rawUser);
        const merged = {
          ...parsed,
          theme: nextSettings.theme,
          country: nextSettings.country,
          language: nextSettings.language,
          unit: nextSettings.unit,
          settings_updated_at: nowIso,
        };
        localStorage.setItem('washek_user', JSON.stringify(merged));
        setUser?.((prev) => (prev ? { ...prev, ...merged } : prev));
      }
    } catch {
      // ignore storage sync fallback error
    }

    supabaseApi.auth
      .updateMe({
        theme: nextSettings.theme,
        country: nextSettings.country,
        language: nextSettings.language,
        unit: nextSettings.unit,
        settings_updated_at: nowIso,
      })
      .catch(() => {});

    setOpen(false);
  };


  const modal =
    open &&
    typeof document !==
      'undefined'
      ? createPortal(
          <div
            className="
              fixed
              inset-0
              z-[10000]
              flex
              items-center
              justify-center
              p-0
              sm:p-4
              pointer-events-auto
            "
            role="dialog"
            aria-modal="true"
            aria-label="App Settings"
          >

            {/* Backdrop */}

            <button
              type="button"
              aria-label="Close settings"
              onClick={
                closeModal
              }
              className="
                absolute
                inset-0
                z-0
                bg-black/60
                backdrop-blur-sm
                pointer-events-auto
                cursor-default
              "
            />


            {/* Panel */}

            <section
              className="
                relative
                z-10
                flex
                flex-col
                w-full
                max-w-sm
                max-h-[calc(100dvh-1rem)]
                sm:max-h-[90vh]
                overflow-hidden
                rounded-3xl
                border
                border-border
                bg-card
                shadow-2xl
                pointer-events-auto
              "
              style={{
                marginBottom:
                  'env(safe-area-inset-bottom)',
              }}
            >

              {/* Header */}

              <header className="
                shrink-0
                flex
                items-center
                justify-between
                px-5
                pt-[max(1rem,env(safe-area-inset-top))]
                pb-4
                border-b
                border-border
                bg-card
              ">

                <h2 className="
                  font-heading
                  font-bold
                  text-lg
                ">
                  App Settings
                </h2>


                <button
                  type="button"
                  onClick={
                    closeModal
                  }
                  aria-label="Close settings"
                  className="
                    w-9
                    h-9
                    rounded-xl
                    bg-muted
                    flex
                    items-center
                    justify-center
                    pointer-events-auto
                    touch-manipulation
                  "
                >

                  <X className="
                    w-4
                    h-4
                  " />

                </button>

              </header>


              {/* Scrollable settings */}

              <div className="
                flex-1
                min-h-0
                overflow-y-auto
                overscroll-contain
                px-5
                py-4
                space-y-5
              ">

                {/* Appearance */}

                <div>

                  <p className="
                    text-xs
                    font-bold
                    uppercase
                    tracking-wider
                    text-muted-foreground
                    mb-2
                  ">
                    Appearance
                  </p>


                  <div className="
                    grid
                    grid-cols-2
                    gap-2
                  ">

                    {[
                      {
                        value:
                          'dark',
                        label:
                          'Dark',
                        icon:
                          Moon,
                      },

                      {
                        value:
                          'light',
                        label:
                          'Light',
                        icon:
                          Sun,
                      },
                    ].map(
                      ({
                        value,
                        label,
                        icon:
                          Icon,
                      }) => (

                        <button
                          key={
                            value
                          }
                          type="button"
                          onClick={() =>
                            setLocal(
                              (
                                previous
                              ) => ({
                                ...previous,
                                theme:
                                  value,
                              })
                            )
                          }
                          className={cn(
                            `
                              h-12
                              rounded-xl
                              border-2
                              flex
                              items-center
                              justify-center
                              gap-2
                              text-sm
                              font-semibold
                              pointer-events-auto
                              touch-manipulation
                            `,
                            local.theme ===
                              value
                              ? `
                                border-primary
                                bg-primary/10
                                text-foreground
                              `
                              : `
                                border-border
                                bg-muted/30
                                text-muted-foreground
                              `
                          )}
                        >

                          <Icon className="
                            w-4
                            h-4
                          " />

                          {
                            label
                          }

                        </button>

                      )
                    )}

                  </div>

                </div>


                {/* Country */}

                <div>

                  <p className="
                    text-xs
                    font-bold
                    uppercase
                    tracking-wider
                    text-muted-foreground
                    mb-2
                    flex
                    items-center
                    gap-1.5
                  ">

                    <Globe className="w-3 h-3" />

                    Country

                  </p>


                  <CountryDropdown
                    value={
                      local.country
                    }
                    onChange={
                      handleCountryChange
                    }
                  />

                </div>


                {/* Language */}

                <div>

                  <div className="flex items-center justify-between mb-2">
                    <p className="
                      text-xs
                      font-bold
                      uppercase
                      tracking-wider
                      text-muted-foreground
                      flex
                      items-center
                      gap-1.5
                    ">

                      <Languages className="w-3 h-3" />

                      Language

                    </p>

                    {local.language && local.language !== 'English' && (
                      <button
                        type="button"
                        data-no-translate="true"
                        onClick={() =>
                          setLocal((previous) => ({
                            ...previous,
                            language: 'English',
                          }))
                        }
                        className="text-[11px] font-semibold text-primary hover:underline pointer-events-auto touch-manipulation"
                      >
                        English
                      </button>
                    )}
                  </div>


                  <SearchableDropdown
                    value={
                      local.language
                    }
                    onChange={
                      (value) =>
                        setLocal(
                          (
                            previous
                          ) => ({
                            ...previous,
                            language:
                              value,
                          })
                        )
                    }
                    options={
                      LANGUAGES
                    }
                    placeholder="Select language…"
                  />

                </div>


                {/* Units */}

                <div>

                  <p className="
                    text-xs
                    font-bold
                    uppercase
                    tracking-wider
                    text-muted-foreground
                    mb-2
                    flex
                    items-center
                    gap-1.5
                  ">

                    <Ruler className="w-3 h-3" />

                    Measurement System

                  </p>


                  <div className="
                    grid
                    grid-cols-2
                    gap-2
                  ">

                    {[
                      {
                        value:
                          'metric',
                        label:
                          'Metric (kg, cm)',
                      },

                      {
                        value:
                          'imperial',
                        label:
                          'Imperial (lbs, ft)',
                      },
                    ].map(
                      ({
                        value,
                        label,
                      }) => (

                        <button
                          key={
                            value
                          }
                          type="button"
                          onClick={() =>
                            setLocal(
                              (
                                previous
                              ) => ({
                                ...previous,
                                unit:
                                  value,
                              })
                            )
                          }
                          className={cn(
                            `
                              h-12
                              rounded-xl
                              border-2
                              px-2
                              text-xs
                              font-semibold
                              pointer-events-auto
                              touch-manipulation
                            `,
                            local.unit ===
                              value
                              ? `
                                border-primary
                                bg-primary/10
                                text-foreground
                              `
                              : `
                                border-border
                                bg-muted/30
                                text-muted-foreground
                              `
                          )}
                        >
                          {
                            label
                          }
                        </button>

                      )
                    )}

                  </div>

                </div>

                {/* Training Program */}
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
                    <Dumbbell className="w-3 h-3 text-primary" />
                    Training Program
                  </p>

                  <button
                    type="button"
                    disabled={isProgramLocked}
                    onClick={() => {
                      if (isProgramLocked) {
                        toast.error(
                          `Program generation is locked. You can generate a new program in ${programRemainingDays} day${programRemainingDays === 1 ? '' : 's'}.`
                        );
                        return;
                      }
                      setConfirmRegenerateOpen(true);
                    }}
                    className={cn(
                      `
                      w-full
                      h-12
                      rounded-xl
                      border
                      text-sm
                      font-semibold
                      transition-all
                      pointer-events-auto
                      touch-manipulation
                      flex
                      items-center
                      justify-center
                      gap-2
                      `,
                      isProgramLocked
                        ? 'border-border/60 bg-muted/20 text-muted-foreground/60 cursor-not-allowed opacity-60'
                        : 'border-border bg-muted/30 hover:border-primary/40 hover:bg-muted text-foreground'
                    )}
                  >
                    {isProgramLocked ? (
                      <Lock className="w-4 h-4 text-muted-foreground/70" />
                    ) : (
                      <RefreshCw className="w-4 h-4 text-primary" />
                    )}
                    <span>
                      {isProgramLocked
                        ? `Generate New Program (Locked · ${programRemainingDays}d)`
                        : 'Generate New Program'}
                    </span>
                  </button>
                  <p className="text-[11px] text-muted-foreground mt-1.5 px-0.5 leading-normal">
                    {isProgramLocked
                      ? `Locked for 7 days to preserve your periodized training progression. Available in ${programRemainingDays} day${programRemainingDays === 1 ? '' : 's'}.`
                      : 'Return to onboarding to update your goals and create a new plan. All photos, chats, and logs remain safe.'}
                  </p>
                </div>

                {/* App Guide / Quick Start Tutorial */}
                <div>
                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
                    <Compass className="w-3 h-3 text-primary" />
                    App Guide
                  </p>

                  <button
                    type="button"
                    onClick={handleOpenQuickStart}
                    className="w-full h-12 rounded-xl border border-border bg-muted/30 text-sm font-semibold hover:border-primary/40 hover:bg-muted transition-all pointer-events-auto touch-manipulation flex items-center justify-center gap-2"
                  >
                    <Compass className="w-4 h-4 text-primary" />
                    <span>Quick Start Tutorial</span>
                  </button>
                  <p className="text-[11px] text-muted-foreground mt-1.5 px-0.5 leading-normal">
                    Review how to use the app and where workouts, Coach Kael, nutrition, and tools live.
                  </p>
                </div>

                {/* Change Password */}

                <div>

                  <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground mb-2 flex items-center gap-1.5">
                    <LockKeyhole className="w-3 h-3" />
                    Security
                  </p>

                  <button
                    type="button"
                    onClick={() => setShowChangePassword(true)}
                    className="w-full h-12 rounded-xl border border-border bg-muted/30 text-sm font-semibold hover:border-primary/40 hover:bg-muted transition-all pointer-events-auto touch-manipulation"
                  >
                    Change Password
                  </button>

                </div>


                {/* Account Actions */}

                <div>

                  <p className="
                    text-xs
                    font-bold
                    uppercase
                    tracking-wider
                    text-muted-foreground
                    mb-2
                    flex
                    items-center
                    gap-1.5
                  ">
                    Account
                  </p>


                  <div className="
                    space-y-2
                  ">

                    <button
                      type="button"
                      onClick={handleLogout}
                      disabled={deletingAccount || loggingOut}
                      className="
                        w-full
                        h-12
                        rounded-xl
                        border
                        border-border
                        bg-muted/30
                        text-sm
                        font-semibold
                        hover:border-primary/40
                        hover:bg-muted
                        transition-all
                        pointer-events-auto
                        touch-manipulation
                        flex
                        items-center
                        justify-center
                        gap-2
                      "
                    >
                      {loggingOut ? (
                        <>
                          <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                          <span>Logging out...</span>
                        </>
                      ) : (
                        <>
                          <LogOut className="w-4 h-4" />
                          <span>Log Out</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={handleExportData}
                      disabled={exportingData || deletingAccount}
                      className="
                        w-full
                        h-12
                        rounded-xl
                        border
                        border-border
                        bg-muted/30
                        text-sm
                        font-semibold
                        hover:border-primary/40
                        hover:bg-muted
                        transition-all
                        pointer-events-auto
                        touch-manipulation
                        flex
                        items-center
                        justify-center
                        gap-2
                      "
                    >
                      {exportingData ? (
                        <>
                          <div className="w-4 h-4 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                          <span>Preparing Data Export...</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-4 h-4 text-primary" />
                          <span>Export My Data (JSON)</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={openConfirmDelete}
                      disabled={deletingAccount}
                      className="
                        w-full
                        h-12
                        rounded-xl
                        border
                        border-border
                        bg-muted/30
                        text-sm
                        font-semibold
                        text-destructive/70
                        hover:border-destructive/40
                        hover:bg-muted
                        hover:text-destructive
                        transition-all
                        pointer-events-auto
                        touch-manipulation
                        flex
                        items-center
                        justify-center
                        gap-2
                      "
                    >
                      <Trash2 className="w-4 h-4" />
                      Delete Account
                    </button>

                    <div className="flex items-center justify-center gap-4 pt-1 text-xs text-muted-foreground">
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          navigate('/terms');
                        }}
                        className="hover:text-foreground underline underline-offset-4 transition-colors pointer-events-auto touch-manipulation"
                      >
                        Terms of Service
                      </button>
                      <span aria-hidden="true" className="text-border">•</span>
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          navigate('/privacy');
                        }}
                        className="hover:text-foreground underline underline-offset-4 transition-colors pointer-events-auto touch-manipulation"
                      >
                        Privacy Policy
                      </button>
                    </div>

                  </div>

                </div>


              </div>


              {/* =================================================
                  FIXED / NON-SCROLLING SAVE FOOTER
                  ================================================= */}

              <footer
                className="
                  shrink-0
                  border-t
                  border-border
                  bg-card
                  px-5
                  pt-3
                "
                style={{
                  paddingBottom:
                    'max(0.875rem, env(safe-area-inset-bottom))',
                }}
              >

                <Button
                  type="button"
                  onClick={
                    save
                  }
                  className="
                    w-full
                    h-12
                    min-h-12
                    font-heading
                    font-semibold
                    pointer-events-auto
                    touch-manipulation
                  "
                >
                  Save Settings
                </Button>

              </footer>

            </section>

          </div>,

          document.body
        )
      : null;


  const changePasswordModal =
    showChangePassword &&
    typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[11000] flex items-center justify-center p-6 bg-black/60 backdrop-blur-sm"
            role="dialog"
            aria-modal="true"
            aria-label="Change Password"
          >
            <section className="relative w-full max-w-sm rounded-3xl border border-border bg-card p-6 shadow-2xl">
              <div className="flex items-center justify-between mb-5">
                <h2 className="font-heading font-bold text-lg">Change Password</h2>
                <button
                  type="button"
                  onClick={closeChangePassword}
                  aria-label="Close change password"
                  className="w-9 h-9 rounded-xl bg-muted flex items-center justify-center"
                  disabled={changingPassword}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <form onSubmit={handleChangePassword} className="space-y-4">
                <Input
                  type="password"
                  placeholder="Current password (optional)"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                  autoComplete="current-password"
                />

                <Input
                  type="password"
                  placeholder="New password (min 6 chars)"
                  value={newPassword}
                  onChange={(event) => setNewPassword(event.target.value)}
                  minLength={6}
                  autoComplete="new-password"
                  required
                />

                <Input
                  type="password"
                  placeholder="Confirm new password"
                  value={confirmNewPassword}
                  onChange={(event) => setConfirmNewPassword(event.target.value)}
                  minLength={6}
                  autoComplete="new-password"
                  required
                />

                <Button
                  type="submit"
                  className="w-full h-12"
                  disabled={changingPassword}
                >
                  {changingPassword ? 'Updating…' : 'Update Password'}
                </Button>
              </form>
            </section>
          </div>,
          document.body
        )
      : null;

  const confirmRegenerateModal =
    confirmRegenerateOpen &&
    typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[11000] flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
            role="dialog"
            aria-modal="true"
            aria-label="Generate New Program Confirmation"
          >
            <section className="relative w-full max-w-md max-h-[92vh] overflow-y-auto rounded-3xl border border-border bg-card p-6 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-primary/10 text-primary border border-primary/20">
                    <Dumbbell className="w-3.5 h-3.5" />
                    <span>New Program Onboarding</span>
                  </div>
                  <h2 className="font-heading font-bold text-xl text-foreground">
                    Generate a New Program?
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmRegenerateOpen(false)}
                  aria-label="Close dialog"
                  className="w-9 h-9 rounded-xl bg-muted hover:bg-muted/80 flex items-center justify-center shrink-0 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-sm text-muted-foreground leading-relaxed">
                This will send you back to onboarding so if your goals change, you can update all your new preferences, experience, and training style just like when you started out.
              </p>

              {/* Data Safety Card */}
              <div className="rounded-2xl border border-primary/20 bg-primary/5 p-4 text-xs space-y-2">
                <p className="font-bold text-primary flex items-center gap-1.5 text-xs">
                  <ShieldCheck className="w-4 h-4 shrink-0 text-primary" />
                  Your existing data is completely safe and untouched:
                </p>
                <ul className="space-y-1.5 text-muted-foreground list-disc list-inside text-xs leading-relaxed">
                  <li>
                    <strong className="text-foreground">Progress photos</strong>, custom labels, and date tags remain exactly where they are
                  </li>
                  <li>
                    <strong className="text-foreground">Coach Kael</strong> chat history and guidance memory stay fully preserved
                  </li>
                  <li>
                    <strong className="text-foreground">Past workout logs</strong> and nutrition tracking remain intact
                  </li>
                  <li>
                    <strong className="text-foreground">Profile &amp; stats</strong> stay as they were before
                  </li>
                </ul>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setConfirmRegenerateOpen(false)}
                  className="w-full sm:w-1/2 h-12 rounded-xl text-xs font-semibold order-2 sm:order-1"
                >
                  Keep Current Program
                </Button>
                <Button
                  type="button"
                  disabled={isProgramLocked}
                  onClick={handleProceedToOnboarding}
                  className={cn(
                    "w-full sm:w-1/2 h-12 rounded-xl font-heading font-semibold text-xs shadow-md order-1 sm:order-2",
                    isProgramLocked && "opacity-60 cursor-not-allowed"
                  )}
                >
                  {isProgramLocked ? (
                    <>
                      <Lock className="w-4 h-4 mr-2" />
                      Locked ({programRemainingDays}d)
                    </>
                  ) : (
                    <>
                      <Dumbbell className="w-4 h-4 mr-2" />
                      Continue to Onboarding
                    </>
                  )}
                </Button>
              </div>
            </section>
          </div>,
          document.body
        )
      : null;

  const confirmDeleteModal =
    confirmDeleteOpen &&
    typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[99999] isolate flex items-center justify-center p-4 bg-black/80 backdrop-blur-md"
            role="dialog"
            aria-modal="true"
            aria-label="Delete Account Confirmation"
          >
            {/* Backdrop click to dismiss */}
            <div
              className="absolute inset-0 bg-black/70"
              onClick={() => {
                if (!deletingAccount) closeConfirmDelete();
              }}
            />

            <section className="relative z-10 w-full max-w-sm rounded-3xl border border-destructive/30 bg-card p-6 shadow-2xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-10 h-10 rounded-2xl bg-destructive/15 border border-destructive/25 flex items-center justify-center text-destructive shrink-0">
                    <Trash2 className="w-5 h-5" />
                  </div>
                  <div>
                    <h2 className="font-heading font-bold text-lg text-foreground">
                      Delete Account
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Permanent and irreversible
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={closeConfirmDelete}
                  disabled={deletingAccount}
                  aria-label="Close dialog"
                  className="w-8 h-8 rounded-xl bg-muted hover:bg-muted/80 flex items-center justify-center shrink-0 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <p className="text-xs text-muted-foreground leading-relaxed">
                This will permanently delete your account and all associated data including your workout programs, logs, nutrition entries, Coach Kael chats, and progress photos.
              </p>

              <div className="p-3 rounded-2xl bg-destructive/10 border border-destructive/20 text-[11px] text-destructive-foreground/90 space-y-1">
                <span className="font-semibold text-foreground flex items-center gap-1.5">
                  <Shield className="w-3.5 h-3.5 text-primary" /> Automatic Subscription Cancellation
                </span>
                <p className="text-muted-foreground leading-normal">
                  If you have an active paid subscription (Progress, Performance, or Elite), it will be automatically canceled with Stripe immediately. You will not be billed again.
                </p>
              </div>

              <form onSubmit={handleDeleteAccount} className="space-y-3">
                <div className="p-3.5 rounded-2xl bg-muted/60 border border-border space-y-2.5">
                  <div className="space-y-0.5">
                    <label
                      htmlFor="delete-account-password"
                      className="text-xs font-semibold text-foreground flex items-center gap-1.5"
                    >
                      <Lock className="w-3.5 h-3.5 text-primary" />
                      Confirm your password to delete
                    </label>
                    <p className="text-[11px] text-muted-foreground leading-normal">
                      {user?.email
                        ? `Enter the password for ${user.email} to confirm this permanent action.`
                        : 'Enter your current account password to confirm this permanent action.'}
                    </p>
                  </div>
                  <div className="relative">
                    <Input
                      id="delete-account-password"
                      type={showDeletePassword ? 'text' : 'password'}
                      placeholder="Enter your password"
                      value={deleteConfirmPassword}
                      onChange={(e) => {
                        setDeleteConfirmPassword(e.target.value);
                        if (deletePasswordError) setDeletePasswordError('');
                      }}
                      autoComplete="current-password"
                      autoFocus
                      required
                      disabled={deletingAccount}
                      aria-invalid={Boolean(deletePasswordError)}
                      className="h-10 pr-10 text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowDeletePassword((prev) => !prev)}
                      disabled={deletingAccount}
                      aria-label={showDeletePassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {showDeletePassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  {deletePasswordError && (
                    <p
                      role="alert"
                      className="text-[11px] font-medium text-destructive leading-snug"
                    >
                      {deletePasswordError}
                    </p>
                  )}
                </div>

                <div className="flex flex-col sm:flex-row gap-2 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={closeConfirmDelete}
                    disabled={deletingAccount}
                    className="w-full sm:w-1/2 h-11 rounded-xl text-xs font-semibold order-2 sm:order-1"
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    disabled={deletingAccount || !deleteConfirmPassword}
                    className="w-full sm:w-1/2 h-11 rounded-xl text-xs font-semibold bg-destructive text-destructive-foreground hover:bg-destructive/90 order-1 sm:order-2 disabled:opacity-50"
                  >
                    {deletingAccount ? 'Verifying & Deleting...' : 'Delete Account'}
                  </Button>
                </div>
              </form>
            </section>
          </div>,
          document.body
        )
      : null;


  return (
    <>

      {/* Header trigger */}

      <button
        type="button"
        onClick={
          openModal
        }
        aria-label="App Settings"
        className={cn(
          `
            relative
            z-[110]
            flex
            items-center
            justify-center
            w-11
            h-11
            min-w-11
            min-h-11
            rounded-xl
            bg-card
            border
            border-border
            shadow-lg
            hover:bg-muted
            active:bg-muted
            transition-all
            pointer-events-auto
            touch-manipulation
            shrink-0
          `,
          triggerClassName
        )}
      >

        <Settings className={cn("w-5 h-5 text-muted-foreground pointer-events-none", iconClassName)} />

      </button>


      {modal}
      {changePasswordModal}
      {confirmRegenerateModal}
      {confirmDeleteModal}

    </>
  );
}
