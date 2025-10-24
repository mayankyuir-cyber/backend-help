// back/src/lib/sanitizeHtml.ts
import sanitizeHtmlLib from 'sanitize-html'

const allowedTags = [
  'a','abbr','b','blockquote','br','code','del','em','h1','h2','h3','h4','h5','h6',
  'hr','i','img','li','ol','p','pre','s','strong','sub','sup','u','ul','table','thead','tbody','tr','th','td'
]

const allowedAttributes: Record<string, string[]> = {
  a: ['href', 'name', 'target', 'rel'],
  img: ['src', 'alt', 'title', 'width', 'height'],
  '*': ['id', 'class', 'title', 'aria-*', 'data-*'],
}

const allowedSchemes = ['http', 'https', 'mailto', 'data'] // data only for images where needed

export function sanitizeHtml(html: string): string {
  return sanitizeHtmlLib(html, {
    allowedTags,
    allowedAttributes,
    allowedSchemes,
    allowProtocolRelative: false,
    // prevent target=_blank tabnabbing; add rel
    transformTags: {
      'a': (tagName, attribs) => {
        const rel = (attribs.rel || '').split(/\s+/)
        if (!rel.includes('noopener')) rel.push('noopener')
        if (!rel.includes('noreferrer')) rel.push('noreferrer')
        return { tagName, attribs: { ...attribs, rel: rel.join(' ').trim() } }
      },
    },
    // disallow inline event handlers, style blocks, iframes, scripts, etc. by default
    nonTextTags: ['style', 'script', 'textarea', 'noscript'],
  })
}
