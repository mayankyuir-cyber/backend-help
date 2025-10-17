import sanitizeHtml from 'sanitize-html'

export const sanitizeArticleHtml = (html: string) =>
  sanitizeHtml(html, {
    allowedTags: [
      'h1','h2','h3','h4','h5','h6',
      'blockquote','p','a','ul','ol','nl','li','b','i','strong','em','strike','code','hr','br','div','span','pre',
      'img','table','thead','tbody','tr','th','td'
    ],
    allowedAttributes: {
      a: ['href','name','target','rel'],
      img: ['src','alt','title','width','height'],
      '*': ['class']
    },
    // Ensure links are safe
    transformTags: {
      'a': (tagName, attribs) => ({
        tagName: 'a',
        attribs: { ...attribs, rel: 'noopener noreferrer', target: '_blank' }
      }),
    },
    // Disallow javascript: URLs
    allowProtocolRelative: false,
    allowedSchemes: ['http','https','mailto'],
  })
