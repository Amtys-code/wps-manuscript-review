export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

// Account membership is always determined by /models. These fallbacks describe
// the documented parameter support of known model families, not account access.
export function reasoningEfforts(model) {
  const advertised = model.supported_reasoning_efforts || model.supported_reasoning_levels;
  if (Array.isArray(advertised)) return [...new Set(advertised.map((item) => typeof item === 'string' ? item : item?.effort || item?.reasoning_effort).filter((effort) => REASONING_EFFORTS.includes(effort)))];
  const slug = model.slug || '';
  if (/^gpt-6(?:\.1)?-(?:astra|sol|luna)(?:$|-)/.test(slug)) return [...(/^gpt-6-(?:sol|luna)(?:$|-)/.test(slug) ? ['none'] : []), 'low', 'medium', 'high', 'xhigh', 'max'];
  if (/^gpt-5\.[245]-pro(?:$|-)/.test(slug)) return ['medium', 'high', 'xhigh'];
  if (/^gpt-5\.[245](?:$|-)/.test(slug)) return ['none', 'low', 'medium', 'high', 'xhigh'];
  return [];
}
