import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  getLanguageIsoCode,
  isRtlLanguage,
  normalizeAppLanguage,
} from '@/lib/i18n';

const SETTINGS_KEY = 'washek_app_settings';

const defaultSettings = {
  country: 'US',
  language: 'English',
  unit: 'imperial',
  theme: 'dark',
  manualRestDays: {},
};

function normalizeTheme(value) {
  return value === 'light' ? 'light' : 'dark';
}

function normalizeAppSettings(raw = {}, fallback = defaultSettings) {
  const safeObj = raw && typeof raw === 'object' ? raw : {};
  return {
    ...fallback,
    ...safeObj,
    theme: normalizeTheme(safeObj?.theme ?? fallback.theme),
  };
}

function applyTheme(theme) {
  const normalizedTheme = normalizeTheme(theme);

  if (typeof document === 'undefined') {
    return;
  }

  const root = document.documentElement;

  // Explicitly control the two classes.
  root.classList.remove('light', 'dark');
  root.classList.add(normalizedTheme);

  // Prevent the browser's own color preference from overriding the app.
  root.style.colorScheme = normalizedTheme;

  // Keep this available for any components that want to inspect it.
  root.dataset.theme = normalizedTheme;

  // Also update browser UI color where supported.
  const themeColor =
    normalizedTheme === 'light'
      ? '#ffffff'
      : '#05070b';

  let meta = document.querySelector(
    'meta[name="theme-color"]'
  );

  if (!meta) {
    meta = document.createElement('meta');
    meta.setAttribute('name', 'theme-color');
    document.head.appendChild(meta);
  }

  meta.setAttribute('content', themeColor);
}

function applyLanguageAttributes(language) {
  if (typeof document === 'undefined') {
    return;
  }
  const normalizedLang = normalizeAppLanguage(language);
  const root = document.documentElement;
  root.lang = getLanguageIsoCode(normalizedLang);
  root.dir = isRtlLanguage(normalizedLang) ? 'rtl' : 'ltr';
  root.dataset.language = normalizedLang;
}

function getInitialSettings() {
  const fallback = {
    ...defaultSettings,
  };

  if (typeof window === 'undefined') {
    return fallback;
  }

  try {
    const raw = window.localStorage.getItem(
      SETTINGS_KEY
    );

    if (!raw) {
      applyTheme(fallback.theme);
      return fallback;
    }

    const parsed = JSON.parse(raw);

    const settings = normalizeAppSettings(parsed, fallback);

    applyTheme(settings.theme);

    return settings;
  } catch {
    applyTheme(fallback.theme);
    return fallback;
  }
}

function saveSettings(settings) {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify(settings)
    );
  } catch {
    // Never allow local-storage problems to break settings.
  }
}

// Apply the saved theme before React renders.
if (
  typeof window !== 'undefined' &&
  typeof document !== 'undefined'
) {
  try {
    const raw = window.localStorage.getItem(
      SETTINGS_KEY
    );

    let theme = defaultSettings.theme;
    let language = defaultSettings.language;

    if (raw) {
      const parsed = JSON.parse(raw);

      if (parsed?.theme === 'light') {
        theme = 'light';
      } else if (parsed?.theme === 'dark') {
        theme = 'dark';
      }
      if (parsed?.language) {
        language = parsed.language;
      }
    }

    applyTheme(theme);
    applyLanguageAttributes(language);
  } catch {
    applyTheme(defaultSettings.theme);
    applyLanguageAttributes(defaultSettings.language);
  }
}

const AppSettingsContext = createContext(null);

export function AppSettingsProvider({ children }) {
  const [settings, setSettings] = useState(
    getInitialSettings
  );

  useEffect(() => {
    applyTheme(settings.theme);
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    applyLanguageAttributes(settings.language);
  }, [settings.language]);

  // Keep settings synchronized if another tab/window
  // changes the saved preference.
  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }

    const handleStorage = (event) => {
      if (event.key !== SETTINGS_KEY) {
        return;
      }

      try {
        if (!event.newValue) {
          setSettings({
            ...defaultSettings,
          });
          return;
        }

        const parsed = JSON.parse(event.newValue);

        setSettings(normalizeAppSettings(parsed, defaultSettings));
      } catch {
        // Ignore malformed storage events.
      }
    };

    const handleExternalSync = (event) => {
      if (!event?.detail || typeof event.detail !== 'object') return;
      const next = normalizeAppSettings(event.detail, defaultSettings);
      saveSettings(next);
      setSettings(next);
    };

    let bc = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('washek_app_settings_bc');
        bc.onmessage = (event) => {
          if (event?.data?.type === 'SETTINGS_UPDATED' && event.data?.settings) {
            const next = normalizeAppSettings(event.data.settings, defaultSettings);
            saveSettings(next);
            setSettings(next);
          }
        };
      }
    } catch {
      // ignore BroadcastChannel errors
    }

    window.addEventListener(
      'storage',
      handleStorage
    );
    window.addEventListener(
      'washek_app_settings_sync',
      handleExternalSync
    );

    return () => {
      window.removeEventListener(
        'storage',
        handleStorage
      );
      window.removeEventListener(
        'washek_app_settings_sync',
        handleExternalSync
      );
      bc?.close();
    };
  }, []);

  const broadcastAppSettings = useCallback((nextSettings) => {
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('washek_app_settings_bc');
        bc.postMessage({ type: 'SETTINGS_UPDATED', settings: nextSettings });
        bc.close();
      }
    } catch {
      // ignore BroadcastChannel failures
    }
  }, []);

  const updateSettings = useCallback((patch = {}, { fromRemote = false } = {}) => {
    const nowIso = patch?.settings_updated_at || (fromRemote ? undefined : new Date().toISOString());
    setSettings((previous) => {
      const next = normalizeAppSettings(
        {
          ...previous,
          ...patch,
          ...(nowIso ? { settings_updated_at: nowIso } : {}),
          ...(!fromRemote && 'language' in patch ? { languageExplicitlySet: true } : {}),
          theme:
            patch.theme === 'light' || patch.theme === 'dark'
              ? patch.theme
              : normalizeTheme(previous.theme),
        },
        previous
      );

      saveSettings(next);
      if (!fromRemote) {
        broadcastAppSettings(next);
      }
      return next;
    });
  }, [broadcastAppSettings]);

  const toggleManualRestDay = useCallback((dateKey) => {
    if (!dateKey) return;
    const nowIso = new Date().toISOString();
    let syncedMap = null;
    setSettings((previous) => {
      const currentMap = previous?.manualRestDays || {};
      const nextMap = { ...currentMap };
      if (nextMap[dateKey]) {
        delete nextMap[dateKey];
      } else {
        nextMap[dateKey] = true;
      }
      syncedMap = nextMap;
      const next = {
        ...previous,
        manualRestDays: nextMap,
        settings_updated_at: nowIso,
      };
      saveSettings(next);
      broadcastAppSettings(next);
      return next;
    });
    if (syncedMap) {
      import('@/lib/supabaseApi')
        .then(({ supabaseApi }) =>
          supabaseApi.auth.updateMe({
            manual_rest_days: syncedMap,
            settings_updated_at: nowIso,
          })
        )
        .catch(() => {});
    }
  }, [broadcastAppSettings]);

  const isRestDayMarked = useCallback(
    (dateKey) => {
      if (!dateKey) return false;
      return Boolean(settings?.manualRestDays?.[dateKey]);
    },
    [settings?.manualRestDays]
  );

  const contextValue = useMemo(
    () => ({
      settings,
      updateSettings,
      toggleManualRestDay,
      isRestDayMarked,
    }),
    [settings, updateSettings, toggleManualRestDay, isRestDayMarked]
  );

  return (
    <AppSettingsContext.Provider value={contextValue}>
      {children}
    </AppSettingsContext.Provider>
  );
}

export function useAppSettings() {
  return useContext(AppSettingsContext);
}

// ── Unit display helpers ──────────────────────────────────

export function displayWeight(value, unit) {
  if (!value && value !== 0) {
    return '—';
  }

  if (unit === 'metric') {
    return `${(
      parseFloat(value) * 0.453592
    ).toFixed(1)} kg`;
  }

  return `${value} lbs`;
}

export function inputWeightToLbs(value, unit) {
  const numeric = parseFloat(value);

  if (!Number.isFinite(numeric)) {
    return null;
  }

  if (unit === 'metric') {
    return (numeric / 0.453592).toFixed(1);
  }

  return numeric;
}

export function lbsToInputWeight(lbs, unit) {
  const numeric = parseFloat(lbs);

  if (!Number.isFinite(numeric)) {
    return '';
  }

  if (unit === 'metric') {
    return (numeric * 0.453592).toFixed(1);
  }

  return numeric;
}

export function displayHeight(inches, unit) {
  if (!inches && inches !== 0) {
    return '—';
  }

  const numeric = parseFloat(inches);

  if (!Number.isFinite(numeric)) {
    return '—';
  }

  if (unit === 'metric') {
    return `${(numeric * 2.54).toFixed(0)} cm`;
  }

  const ft = Math.floor(numeric / 12);
  const inch = Math.round(numeric % 12);

  return `${ft}'${inch}"`;
}

export function weightUnit(unit) {
  return unit === 'metric' ? 'kg' : 'lbs';
}

export function heightUnit(unit) {
  return unit === 'metric' ? 'cm' : 'ft / in';
}
