export const LEGAL_VERSION = '2026-12-08';

export const LEGAL_CONFIG = {
  brandName: 'WASHEK',
  entityName:
    (import.meta?.env?.VITE_LEGAL_ENTITY_NAME || '').trim() ||
    'WASHEK',
  mailingAddress:
    (import.meta?.env?.VITE_LEGAL_MAILING_ADDRESS || '').trim() ||
    'Available upon written legal notice via support email',
  governingLaw:
    (import.meta?.env?.VITE_LEGAL_GOVERNING_LAW || '').trim() ||
    'the State of Ohio, United States',
  venue:
    (import.meta?.env?.VITE_LEGAL_VENUE || '').trim() ||
    'the State of Ohio, United States',
  contactEmail:
    (import.meta?.env?.VITE_LEGAL_CONTACT_EMAIL || '').trim() ||
    'washekfitness@gmail.com',
  lastUpdated: 'December 2026',
  minimumAge: 13,
  adultAge: 18,
};
