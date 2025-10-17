export function toSlug(input: string) {
  return input
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')   // remove diacritics
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
    .slice(0, 120)
}

export async function uniqueSlug(base: string, exists: (slug: string) => Promise<boolean>) {
  let slug = toSlug(base)
  if (!(await exists(slug))) return slug
  let i = 2
  while (await exists(`${slug}-${i}`)) i++
  return `${slug}-${i}`
}
