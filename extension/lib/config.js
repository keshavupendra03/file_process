export const DEFAULTS = {
  // 'gemini' = automatic via Gemini API; 'chatgpt-manual' = you upload to chatgpt.com and paste the reply
  provider: 'gemini',
  apiKey: '',
  // '' = automatic: newest stable Gemini Flash model available to the key (re-picked if Google retires it).
  model: '',
  // Prepended to the AI's accident description (your existing answers start like this).
  accidentPrefix: 'AS MENTIONED IN CLAIM FORM ',
  uppercase: true,
  // SAFETY: the CRM is live. While false, the panel only previews — nothing is written to the CRM.
  allowWrite: false,
};

export async function getConfig() {
  const stored = await chrome.storage.local.get(Object.keys(DEFAULTS));
  return { ...DEFAULTS, ...stored };
}

export const SECTIONS = {
  claimForm: 'DULY COMPLETE CLAIM FORM',
  dl: 'VERIFIED DRIVING LICENSE',
};
