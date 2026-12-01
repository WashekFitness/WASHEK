export const LEGAL_VERSION = '2026-12-01';

export const LEGAL_CONFIG = {
  brandName: 'WASHEK',
  entityName:
    (import.meta?.env?.VITE_LEGAL_ENTITY_NAME || '').trim() ||
    'WASHEK Fitness',
  mailingAddress:
    (import.meta?.env?.VITE_LEGAL_MAILING_ADDRESS || '').trim() ||
    'Available upon written legal notice via support email',
  governingLaw:
    (import.meta?.env?.VITE_LEGAL_GOVERNING_LAW || '').trim() ||
    'the State of Delaware, United States',
  venue:
    (import.meta?.env?.VITE_LEGAL_VENUE || '').trim() ||
    'New Castle County, Delaware',
  contactEmail:
    (import.meta?.env?.VITE_LEGAL_CONTACT_EMAIL || '').trim() ||
    'washekfitness@gmail.com',
  lastUpdated: 'December 2026',
  minimumAge: 13,
  adultAge: 18,
};
