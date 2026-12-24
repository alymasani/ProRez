/**
 * Age conditions ("must be 18 years or older", "18 years of age", "minimum age of 18") state years but never years of
 * experience. Every reader of an experience requirement removes them first.
 */
const AGE = /\b\d{1,2}\s*\+?\s*(?:years?|yrs?)[\s-]+(?:old|of age|(?:or|and)\s+(?:older|over|above))\b(?:\s+of age\b)?(?!\s+(?:of\s+)?(?:[\w-]+\s+){0,2}experience)|\b(?:minimum age|legal age|age)(?:\s+(?:of|is))?\s*:?\s*\d{1,2}\b(?:\s*\+)?(?:\s*(?:years?|yrs?)\b)?/gi;

export const withoutAgeLimits = (text: string) => text.replace(AGE, " ");
