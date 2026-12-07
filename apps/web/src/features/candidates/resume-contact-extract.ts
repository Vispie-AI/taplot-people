export type ExtractedResumeContacts = {
  email?: string;
  phone?: string;
};

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const CN_MOBILE_RE = /(?<!\d)(?:\+?86[\s-]?)?(1[3-9]\d[\s-]?\d{4}[\s-]?\d{4})(?!\d)/;
const LABELED_PHONE_RE =
  /(?:手机|电话|联系电话|联系方式|tel|phone|mobile)\s*[:：]\s*(\+?\d[\d\s().-]{6,18}\d)/i;
const INTL_PHONE_RE =
  /(?<!\d)(\+[1-9]\d{0,2}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4})(?!\d)/;

const DATE_LIKE_RE =
  /^(?:19|20)\d{2}[./-]\d{1,2}(?:[./-]\d{1,2})?(?:\s*[-–—~至]\s*(?:19|20)\d{2}[./-]\d{1,2}(?:[./-]\d{1,2})?)?$/;

const IGNORED_EMAIL_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|pdf|docx?)$/i;

function normalizeEmail(raw: string): string | undefined {
  const email = raw.trim().replace(/[.,;:!?)]+$/, "").toLowerCase();
  if (!email || email.length > 320) return undefined;
  if (email.endsWith("@boss.invalid")) return undefined;
  if (IGNORED_EMAIL_EXTENSIONS.test(email)) return undefined;
  if (!/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) return undefined;
  return email;
}

function normalizePhone(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/\s+/g, " ");
  if (!trimmed || trimmed.length > 64) return undefined;
  if (DATE_LIKE_RE.test(trimmed)) return undefined;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return undefined;
  return trimmed;
}

/**
 * Best-effort extraction of email and phone number from plain resume text.
 * Prioritizes Chinese mobile numbers and labeled contact fields while ignoring
 * placeholder `@boss.invalid` addresses and date ranges (e.g. `2021.09-2025.06`).
 */
export function extractResumeContactDetails(
  text: string,
): ExtractedResumeContacts {
  if (!text) return {};

  let email: string | undefined;
  for (const match of text.matchAll(EMAIL_RE)) {
    const candidate = normalizeEmail(match[0]);
    if (candidate) {
      email = candidate;
      break;
    }
  }

  let phone: string | undefined;
  const cnMatch = text.match(CN_MOBILE_RE);
  if (cnMatch) {
    phone = normalizePhone(cnMatch[0]);
  }
  if (!phone) {
    const labeledMatch = text.match(LABELED_PHONE_RE);
    if (labeledMatch?.[1]) {
      phone = normalizePhone(labeledMatch[1]);
    }
  }
  if (!phone) {
    const intlMatch = text.match(INTL_PHONE_RE);
    if (intlMatch?.[1]) {
      phone = normalizePhone(intlMatch[1]);
    }
  }

  return {
    ...(email ? { email } : {}),
    ...(phone ? { phone } : {}),
  };
}
