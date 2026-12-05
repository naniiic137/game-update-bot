// patchping.pages.dev -> the patchping Worker (same request, same address)
export default { fetch: (req, env) => env.SITE.fetch(req) };
