// Node module hook: maps the Workers-only "cloudflare:workers" import to a tiny local stub
export async function resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') {
    return { url: new URL('./cf-workers-stub.mjs', import.meta.url).href, shortCircuit: true };
  }
  return next(specifier, context);
}
